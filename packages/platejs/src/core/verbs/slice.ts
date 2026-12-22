import { cloneValue, isSafeObjectKey } from '../clone';
import type { Editor } from '../editor-types';
import { collectNodeText } from '../node-query';
import { isNumber, isObj } from '../plugin-utils';
import { replaceGridSliceRich } from '../plugins-rich';
import { extractSlice } from '../schema';
import {
  getTxScope,
  HIDDEN_VIEW_SEL,
  mintRawPath,
  rawChild,
  rawParent,
  resolveVerbOpts,
  type RawPath,
} from '../scope-coords';
import { explicitRootOf, trySelectionRoot } from '../selection-root';
import { allocateElementId } from '../session';
import { normalizeRoot } from '../step-validate';
import { isPointLike, isRangeLike } from '../tx-delete';
import { getTxDraft, isTxIntercepted } from '../tx-internal';
import {
  canInsertNodesAt,
  getNode,
  getRootChildren,
  isSharedChildRootSlot,
} from '../tx-operations';
import { selectEdge } from '../tx-selection';
import type { Transaction } from '../tx-types';
import {
  dedupeNodeSelectionPaths,
  optRoot,
  reserveRootKey,
  visitAllRootRefs,
} from '../tx-utils';
import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Point,
  type Selection,
} from '../types';
import { deleteAndCollapse } from './delete';
import { coalesceAdjacentLeaves } from './marks';
import { removeSelectedPaths } from './remove';
import { rootsCreate } from './roots';
import {
  applyCopyPropertyPolicies,
  mapChildRootRefs,
  sliceTransformHooks,
  syncProp,
} from './slice-hooks';
import { replaceTextSelectionSlice } from './slice-text';
import { beginSuggestion, rootTextLength, textString } from './text-helpers';

export const sliceDelete = (
  tx: Transaction,
  opts?: Record<string, unknown>
) => {
  const draft = getTxDraft(tx);
  const effectiveOpts = resolveVerbOpts(tx, draft, opts);
  if (effectiveOpts === HIDDEN_VIEW_SEL) return;
  if (isTxIntercepted(draft, sliceDelete)) {
    draft.txHandle.slice.delete(effectiveOpts);
    return;
  }
  const rawTx = draft.txHandle;
  const targetSel =
    (effectiveOpts?.at as Selection | undefined) ?? draft.curSel;
  if (!targetSel) return;
  if (targetSel.kind === 'text' || isRangeLike(targetSel)) {
    const textSel = targetSel as {
      readonly anchor: Point & { readonly root?: string };
      readonly focus: Point & { readonly root?: string };
      readonly root?: string;
    };
    const root = normalizeRoot(
      explicitRootOf(textSel) ?? trySelectionRoot(textSel)
    );
    deleteAndCollapse(draft, textSel, root, true, true, true, true);
  } else if (targetSel.kind === 'node') {
    removeSelectedPaths(
      draft,
      dedupeNodeSelectionPaths(targetSel.paths),
      explicitRootOf(targetSel)
    );
    rawTx.setSelection(null);
  }
};

export const sliceGet = (tx: Transaction) => {
  const draft = getTxDraft(tx);
  const scope = getTxScope(tx);
  if (scope?.isProjected) {
    const viewSel = scope.getViewSelection();
    if (!viewSel || viewSel.kind !== 'text') {
      return { content: [], openEnd: 0, openStart: 0 };
    }
    const viewChildren = scope.getViewChildren(viewSel.root);
    const s = extractSlice(viewChildren, viewSel.anchor, viewSel.focus);
    return { content: s.fragment, openEnd: s.openEnd, openStart: s.openStart };
  }
  const editor = draft.params.editor as Editor | undefined;
  const sel = scope ? scope.getViewSelection() : draft.curSel;
  return editor && sel
    ? editor.read.slice.export({ at: sel })
    : { content: [], openEnd: 0, openStart: 0 };
};

export const sliceReplace = (
  tx: Transaction,
  slice: any,
  opts?: Record<string, unknown>
): boolean => {
  const draft = getTxDraft(tx);
  const effectiveOpts = resolveVerbOpts(tx, draft, opts);
  if (effectiveOpts === HIDDEN_VIEW_SEL) return false;
  if (isTxIntercepted(draft, sliceReplace)) {
    return Boolean(draft.txHandle.slice.replace(slice, effectiveOpts));
  }
  const rawTx = draft.txHandle;
  if (!isObj(slice)) return false;
  let rawNodes: readonly Descendant[] = Array.isArray(slice.content)
    ? slice.content
    : Array.isArray(slice.fragment)
      ? slice.fragment
      : [];
  const rawAt = effectiveOpts?.at;
  const targetSel: Selection | null | undefined =
    isPointLike(rawAt) && !('anchor' in rawAt) && !('kind' in rawAt)
      ? {
          anchor: { offset: rawAt.offset, path: rawAt.path },
          focus: { offset: rawAt.offset, path: rawAt.path },
          kind: 'text',
          ...optRoot(explicitRootOf(rawAt)),
        }
      : ((rawAt as Selection | undefined) ?? draft.curSel);
  const selRoot =
    explicitRootOf(effectiveOpts) ??
    explicitRootOf(targetSel) ??
    (targetSel && 'anchor' in targetSel
      ? explicitRootOf(targetSel.anchor)
      : undefined);

  if (draft.params.maxLength !== undefined) {
    const released =
      targetSel?.kind === 'node'
        ? dedupeNodeSelectionPaths(targetSel.paths).reduce(
            (s, p) => s + textString(rawTx, p, selRoot).length,
            0
          )
        : targetSel?.kind === 'text'
          ? textString(rawTx, targetSel, selRoot).length
          : 0;
    let rem = Math.max(
      0,
      draft.params.maxLength - rootTextLength(draft, selRoot) + released
    );
    const trim = (node: Descendant): Descendant[] => {
      if (isTextNode(node)) {
        const text = node.text.slice(0, rem);
        rem -= text.length;
        return text === node.text ? [node] : text ? [{ ...node, text }] : [];
      }
      if (!rem && collectNodeText(node).length) return [];
      const children = node.children.flatMap(trim);
      return children.length || !node.children.length
        ? [{ ...node, children }]
        : [];
    };
    const hooks = sliceTransformHooks(draft);
    const pairs: Array<readonly [Descendant, readonly Descendant[]]> = [];
    rawNodes = rawNodes.flatMap((node) => {
      const kept = trim(node);
      if (hooks.length) pairs.push([node, kept]);
      return kept;
    });
    for (const hook of hooks) {
      if (hook.onMaxLengthTrim) {
        rawNodes = hook.onMaxLengthTrim(pairs, rawNodes);
      }
    }
    if (!rawNodes.length) return false;
  }

  const originalCount = Array.isArray(slice.content)
    ? slice.content.length
    : rawNodes.length;
  if (
    isNumber(slice.openStart) &&
    slice.openStart > 1 &&
    rawNodes.length === 1 &&
    isElementNode(rawNodes[0]) &&
    rawNodes[0].type === 'blockquote' &&
    rawNodes[0].children.some((n) => isElementNode(n) && n.listType)
  ) {
    rawNodes = rawNodes[0].children;
  }

  const rootKeyMap = new Map<string, string>();
  const rewrite = (list: readonly Descendant[]) =>
    applyCopyPropertyPolicies(
      draft,
      rootKeyMap.size
        ? mapChildRootRefs(cloneValue(list), (ref) => rootKeyMap.get(ref))
        : cloneValue(list as Descendant[])
    );

  if (isObj(slice.roots)) {
    const sliceRoots = slice.roots;
    const listSlice =
      Array.isArray(slice.content) &&
      slice.content.some((n: Descendant) => isElementNode(n) && n.listType);
    const shared = new Set<string>();
    visitAllRootRefs(rawNodes, sliceRoots, (ref, node, slot) => {
      if (isSharedChildRootSlot(draft, node.type, slot)) shared.add(ref);
    });
    const used = new Set(Object.keys(draft.curValue.roots ?? {}));
    const reserved = new Set(Object.keys(sliceRoots));
    const toCreate: Array<readonly [string, readonly Descendant[]]> = [];
    const hooks = sliceTransformHooks(draft);
    for (const [key, rootNodes] of Object.entries(sliceRoots)) {
      if (!isSafeObjectKey(key) || !Array.isArray(rootNodes)) continue;
      if ((!listSlice || shared.has(key)) && !used.has(key)) {
        used.add(key);
        toCreate.push([key, rootNodes]);
      } else if (!shared.has(key)) {
        let prefix = listSlice ? `${key}:copy` : undefined;
        if (!prefix) {
          for (const hook of hooks) {
            prefix = hook.rootKeyPrefix?.(key, rootNodes, allocateElementId);
            if (prefix) break;
          }
        }
        const fresh = reserveRootKey(
          used,
          prefix ?? key,
          listSlice ? 1 : 2,
          reserved
        );
        rootKeyMap.set(key, fresh);
        toCreate.push([fresh, rootNodes]);
      }
    }
    for (const [key, rootNodes] of toCreate) {
      rootsCreate(rawTx, key, rewrite(rootNodes));
    }
  }
  if (!rawNodes.length) return false;
  const nodes = coalesceAdjacentLeaves(rewrite(rawNodes));
  const proposing = beginSuggestion(draft);
  const schema = draft.activeSchema;

  if (targetSel && (targetSel.kind === 'text' || isRangeLike(targetSel))) {
    return replaceTextSelectionSlice(
      rawTx,
      draft,
      slice,
      nodes,
      targetSel,
      selRoot,
      proposing,
      originalCount
    );
  }

  if (
    targetSel?.kind === 'grid' &&
    replaceGridSliceRich(
      rawTx,
      draft,
      targetSel,
      nodes,
      selRoot,
      coalesceAdjacentLeaves
    )
  ) {
    return true;
  }

  if (targetSel?.kind === 'node' && targetSel.paths.length) {
    const deduped = dedupeNodeSelectionPaths(targetSel.paths);
    if (!deduped.length) return false;
    const firstPath = mintRawPath(deduped[0]);
    const parentPath = rawParent(firstPath);
    const insertIdx = firstPath.at(-1) ?? 0;
    const dest = getNode(draft, firstPath, selRoot);
    const first = nodes[0];
    let inserted: readonly Descendant[] = nodes;
    if (isElementNode(dest) && isElementNode(first) && first.listType) {
      if (slice.openStart && nodes.length === 1 && !collectNodeText(dest)) {
        inserted = [{ ...dest, children: first.children }];
      } else if (dest.listType === first.listType) {
        const join = (n: Descendant): Descendant => {
          if (!isElementNode(n)) return n;
          const out: ElementNode & { listId?: unknown } = {
            ...n,
            children: n.children.map(join),
          };
          if (n.listType && n.listId === first.listId) {
            syncProp(out, dest, 'listId');
          }
          return out;
        };
        inserted = nodes.map(join);
      }
    }
    const parentNode = parentPath.length
      ? getNode(draft, parentPath, selRoot)
      : null;
    const allows = (type: string) =>
      inserted.every(
        (n) => !isElementNode(n) || schema.allowsElementType(type, n.type)
      );
    let targetPath: RawPath = parentPath;
    let at = insertIdx;
    if (isElementNode(parentNode) && !allows(parentNode.type)) {
      if (
        deduped.length !== 1 ||
        !isElementNode(dest) ||
        schema.isVoid(dest.type) ||
        !allows(dest.type)
      ) {
        return canInsertNodesAt(draft, parentPath, inserted, selRoot);
      }
      rawTx.removeNodes(firstPath, 0, dest.children.length, selRoot);
      targetPath = firstPath;
      at = 0;
    } else {
      removeSelectedPaths(draft, deduped, selRoot);
    }
    rawTx.insertNodes(targetPath, at, inserted, selRoot);
    selectEdge(draft, rawChild(targetPath, at + inserted.length - 1), selRoot);
    return true;
  }

  rawTx.insertNodes([], getRootChildren(draft, selRoot).length, nodes, selRoot);
  return true;
};
