import { getDocMainChunks } from '../chunk-list';
import { cloneValue, isSafeObjectKey } from '../clone';
import type { Editor } from '../editor-types';
import { collectNodeText } from '../node-query';
import { isObj, isNumber, isString, nonEmptyString } from '../plugin-utils';
import { createDefaultChildForElement, isInline } from '../repair';
import { gridPaths } from '../selected-cells';
import { explicitRootOf, trySelectionRoot } from '../selection-root';
import { allocateElementId } from '../session';
import { normalizeRoot } from '../step-validate';
import { getTxDraft } from '../tx';
import { isPointLike, isRangeExpanded } from '../tx-delete';
import {
  isSharedChildRootSlot,
  getNode,
  getRootChildren,
  createRoot,
} from '../tx-operations';
import type { Transaction, TxDraft } from '../tx-types';
import {
  dedupeNodeSelectionPaths,
  TABLE_CELL_NODE_TYPES,
  readRootSafe,
  optRoot,
  visitAllRootRefs,
  reserveRootKey,
  remapShapeIdsInRoot,
} from '../tx-utils';
import {
  type Descendant,
  type ElementNode,
  type Path,
  type Point,
  type Selection,
  isElementNode,
  isTextNode,
} from '../types';
import {
  coversWholeRoot,
  resetWholeRootBlock,
  beginSuggestion,
  splitForInsertion,
  insertInlineSliceAtPoint,
  deleteAndCollapse,
  deletion,
} from './delete';
import { coalesceAdjacentLeaves } from './marks';
import { removeSelectedPaths, nodesReplace } from './nodes';
import { pointsEnd, pointsStart } from './points';
import { applyCopyPropertyPolicies, rootsCreate } from './roots';
import { setCollapsedSelection, selectEdge } from './selection';
import { rootTextLength, insertTextAtSelection, textString } from './text';

export const acceptsMarks = (draft: TxDraft, path: Path, root?: string) => {
  const parent = getNode(draft, path.slice(0, -1), root);
  return (
    !parent ||
    !isElementNode(parent) ||
    draft.activeSchema.nodes.get(parent.type)?.marks?.length !== 0
  );
};

export const copyWithRoots = (
  draft: TxDraft,
  nodes: readonly Descendant[],
  fork?: Map<string, string>
): Descendant[] => {
  const used = new Set(Object.keys(draft.curValue.roots ?? {}));
  if (fork) for (const key of fork.values()) used.add(key);
  const copies: Array<readonly [string, Descendant[]]> = [];
  const retainedLists = fork
    ? undefined
    : new Set(nodes.filter(isElementNode).map((node) => node.listId));
  const nestedLists = new Map<string, string>();
  const copyList = (list: readonly Descendant[]): Descendant[] =>
    list.map((item) => {
      if (!isElementNode(item)) return cloneValue(item);
      const copy = cloneValue(item);
      let { listId } = copy;
      if (retainedLists && isString(listId) && !retainedLists.has(listId)) {
        const id = nestedLists.get(listId) ?? `list_${allocateElementId()}`;
        nestedLists.set(listId, id);
        listId = id;
      }
      const refs = copy.childRoots;
      let childRoots: Record<string, string | undefined> | undefined;
      if (isObj(refs)) {
        for (const [slot, ref] of Object.entries(refs)) {
          if (
            !isString(ref) ||
            !isSafeObjectKey(ref) ||
            isSharedChildRootSlot(draft, copy.type, slot)
          ) {
            continue;
          }
          const source = readRootSafe(draft.curValue.roots, ref);
          if (!source) continue;
          let key = fork?.get(ref);
          if (!key) {
            key = reserveRootKey(used, ref);
            fork?.set(ref, key);
            const children = applyCopyPropertyPolicies(draft, copyList(source));
            copies.push([key, fork ? children : remapShapeIdsInRoot(children)]);
          }
          childRoots ??= { ...refs };
          childRoots[slot] = key;
        }
      }
      return {
        ...copy,
        ...(listId !== copy.listId ? { listId } : {}),
        ...(childRoots ? { childRoots } : {}),
        children: copyList(copy.children),
      };
    });
  const result = applyCopyPropertyPolicies(draft, copyList(nodes));
  for (const [key, children] of copies) createRoot(draft, key, children);
  return result;
};

export const sliceDelete = (
  tx: Transaction,
  opts?: Record<string, unknown>
) => {
  const draft = getTxDraft(tx);
  const at = opts?.at as Selection | undefined;
  const targetSel = at ?? draft.curSel;
  if (!targetSel) return;
  if (
    targetSel.kind === 'text' ||
    ('anchor' in targetSel && 'focus' in targetSel)
  ) {
    const textSel = targetSel as {
      readonly anchor: Point & { readonly root?: string };
      readonly focus: Point & { readonly root?: string };
      readonly root?: string;
    };
    const resolvedRoot = normalizeRoot(
      explicitRootOf(textSel) ?? trySelectionRoot(textSel)
    );
    const wasWholeRoot = coversWholeRoot(
      draft,
      textSel.anchor,
      textSel.focus,
      resolvedRoot
    );
    deleteAndCollapse(draft, textSel, resolvedRoot);
    if (wasWholeRoot) {
      resetWholeRootBlock(draft, resolvedRoot);
    }
  } else if (targetSel.kind === 'node') {
    const deduped = dedupeNodeSelectionPaths(targetSel.paths);
    const nodeRoot = explicitRootOf(targetSel);
    removeSelectedPaths(draft, deduped, nodeRoot);
    tx.setSelection(null);
  }
};

export const sliceGet = (tx: Transaction) => {
  const draft = getTxDraft(tx);
  const editor = draft.params.editor as Editor | undefined;
  if (!editor || !draft.curSel) {
    return { content: [], openEnd: 0, openStart: 0 };
  }
  return editor.read.slice.export({ at: draft.curSel });
};

export const sliceReplace = (
  tx: Transaction,
  slice: any,
  opts?: Record<string, unknown>
): boolean => {
  const draft = getTxDraft(tx);
  if (!slice || typeof slice !== 'object') return false;
  let rawNodes = Array.isArray(slice.content)
    ? (slice.content as readonly Descendant[])
    : Array.isArray(slice.fragment)
      ? (slice.fragment as readonly Descendant[])
      : [];
  const rawAt = opts?.at;
  let normalizedAt: Selection | undefined;
  if (isPointLike(rawAt) && !('anchor' in rawAt) && !('kind' in rawAt)) {
    const pt: Point = {
      offset: rawAt.offset,
      path: rawAt.path,
    };
    normalizedAt = {
      anchor: pt,
      focus: pt,
      kind: 'text',
      ...optRoot(explicitRootOf(rawAt)),
    };
  } else {
    normalizedAt = rawAt as Selection | undefined;
  }
  const targetSel = normalizedAt ?? draft.curSel;
  const selRoot =
    explicitRootOf(opts) ??
    explicitRootOf(targetSel) ??
    (targetSel && 'anchor' in targetSel
      ? explicitRootOf(targetSel.anchor)
      : undefined);
  if (draft.params.maxLength !== undefined) {
    const used = rootTextLength(draft, selRoot);
    const released =
      targetSel?.kind === 'node'
        ? dedupeNodeSelectionPaths(targetSel.paths).reduce(
            (sum, path) => sum + textString(tx, path, selRoot).length,
            0
          )
        : targetSel?.kind === 'text'
          ? textString(tx, targetSel, selRoot).length
          : 0;
    let remaining = Math.max(0, draft.params.maxLength - used + released);
    const trim = (node: Descendant): Descendant[] => {
      if (isTextNode(node)) {
        const text = node.text.slice(0, remaining);
        remaining -= text.length;
        return text === node.text ? [node] : text ? [{ ...node, text }] : [];
      }
      if (!remaining && collectNodeText(node).length) return [];
      const children = node.children.flatMap(trim);
      return children.length || !node.children.length
        ? [{ ...node, children }]
        : [];
    };
    const incomplete = new Set<string>();
    rawNodes = rawNodes.flatMap((node) => {
      const kept = trim(node);
      if (
        isString(node.shapeId) &&
        (!kept.length ||
          collectNodeText(kept[0]).length < collectNodeText(node).length)
      ) {
        incomplete.add(node.shapeId);
      }
      return kept;
    });
    if (incomplete.size) {
      rawNodes = rawNodes.map((node) => {
        if (!isElementNode(node) || !isString(node.shapeId)) {
          return node;
        }
        const copy = { ...node };
        for (const key of ['start', 'end'] as const) {
          const end = node[key];
          if (
            isObj(end) &&
            'shape' in end &&
            isString(end.shape) &&
            incomplete.has(end.shape) &&
            'x' in end &&
            'y' in end
          ) {
            copy[key] = { x: end.x, y: end.y };
          }
        }
        return copy;
      });
    }
    if (!rawNodes.length) return false;
  }
  const originalCount = Array.isArray(slice.content)
    ? slice.content.length
    : rawNodes.length;
  if (
    slice.openStart > 1 &&
    rawNodes.length === 1 &&
    isElementNode(rawNodes[0]) &&
    rawNodes[0].type === 'blockquote' &&
    rawNodes[0].children.some((n) => isElementNode(n) && n.listType)
  ) {
    rawNodes = rawNodes[0].children;
  }
  const rootKeyMap = new Map<string, string>();
  const rewriteChildRoots = (
    list: Descendant[],
    remap: ReadonlyMap<string, string>
  ): Descendant[] => {
    if (remap.size === 0) return list;
    return list.map((node) => {
      if (!isElementNode(node)) return node;
      const cr = node.childRoots;
      let nextCr: Record<string, string | undefined> | undefined;
      if (isObj(cr)) {
        for (const [slot, refKey] of Object.entries(cr)) {
          if (isString(refKey) && remap.has(refKey)) {
            nextCr ??= { ...cr };
            nextCr[slot] = remap.get(refKey);
          }
        }
      }
      const nextChildren = rewriteChildRoots(
        node.children as Descendant[],
        remap
      );
      return nextCr || nextChildren !== node.children
        ? {
            ...node,
            ...(nextCr ? { childRoots: nextCr } : {}),
            children: nextChildren,
          }
        : node;
    });
  };
  if (slice.roots && typeof slice.roots === 'object') {
    const sliceRoots = slice.roots as Record<string, unknown>;
    const listSlice =
      Array.isArray(slice.content) &&
      slice.content.some((n: Descendant) => isElementNode(n) && n.listType);
    const sharedSliceRoots = new Set<string>();
    visitAllRootRefs(rawNodes, sliceRoots, (ref, node, slot) => {
      if (isSharedChildRootSlot(draft, node.type, slot)) {
        sharedSliceRoots.add(ref);
      }
    });
    const usedRootKeys = new Set<string>(
      Object.keys(draft.curValue.roots ?? {})
    );
    const reservedSliceKeys = new Set<string>(Object.keys(sliceRoots));
    const entriesToCreate: Array<readonly [string, readonly Descendant[]]> = [];
    for (const [rootKey, rootNodes] of Object.entries(sliceRoots)) {
      if (!isSafeObjectKey(rootKey) || !Array.isArray(rootNodes)) {
        continue;
      }
      if (
        (!listSlice || sharedSliceRoots.has(rootKey)) &&
        !usedRootKeys.has(rootKey)
      ) {
        usedRootKeys.add(rootKey);
        entriesToCreate.push([rootKey, rootNodes as readonly Descendant[]]);
      } else if (!sharedSliceRoots.has(rootKey)) {
        const freshKey = reserveRootKey(
          usedRootKeys,
          listSlice
            ? `${rootKey}:copy`
            : rootNodes.some((node) => isString(node?.shapeId))
              ? `${rootKey}:${allocateElementId()}`
              : rootKey,
          listSlice ? 1 : 2,
          reservedSliceKeys
        );
        rootKeyMap.set(rootKey, freshKey);
        entriesToCreate.push([freshKey, rootNodes as readonly Descendant[]]);
      }
    }
    for (const [targetKey, rootNodes] of entriesToCreate) {
      rootsCreate(
        tx,
        targetKey,
        applyCopyPropertyPolicies(
          draft,
          rewriteChildRoots(cloneValue(rootNodes as Descendant[]), rootKeyMap)
        )
      );
    }
  }
  if (rawNodes.length === 0) return false;
  const nodes = coalesceAdjacentLeaves(
    applyCopyPropertyPolicies(
      draft,
      rewriteChildRoots(cloneValue(rawNodes as Descendant[]), rootKeyMap)
    )
  );
  const proposing = beginSuggestion(draft);

  const allTextOnly = nodes.every((n) => isTextNode(n));
  const isInlineOrText = (n: Descendant): boolean =>
    isTextNode(n) || isInline(draft, n);
  if (
    targetSel &&
    (targetSel.kind === 'text' ||
      ('anchor' in targetSel && 'focus' in targetSel))
  ) {
    const textSel = targetSel as {
      readonly anchor: Point & { readonly root?: string };
      readonly focus: Point & { readonly root?: string };
      readonly root?: string;
    };
    const root = selRoot ?? textSel.root ?? trySelectionRoot(textSel);
    const activeStoredMarks = draft.curStoredMarks;
    const isExpanded = isRangeExpanded(textSel.anchor, textSel.focus);
    const wasWholeRoot =
      !proposing &&
      isExpanded &&
      coversWholeRoot(draft, textSel.anchor, textSel.focus, root);
    let pt = textSel.anchor;
    if (isExpanded && proposing) {
      tx.slice.delete({ at: { ...textSel, kind: 'text', root } });
      const collapsed = tx.selection();
      if (!collapsed || collapsed.kind !== 'text') return false;
      pt = collapsed.anchor;
    } else if (isExpanded) {
      pt =
        deletion(draft).deleteExpandedTextRange(
          textSel.anchor,
          textSel.focus,
          root
        ) ?? pt;
    }
    if (wasWholeRoot) {
      resetWholeRootBlock(draft, root);
      const resetStart = pointsStart(tx, [0], root);
      if (resetStart) pt = resetStart;
    }

    if (allTextOnly) {
      const combinedText = nodes
        .map((n) => (isTextNode(n) ? n.text : ''))
        .join('');
      if (combinedText.length > 0) {
        if (activeStoredMarks !== null) {
          setCollapsedSelection(draft, pt, root);
          tx.setStoredMarks(activeStoredMarks);
          insertTextAtSelection(draft, combinedText, { root });
          return true;
        }
        tx.insertText(pt.path, pt.offset, combinedText, root);
        const nextPt = {
          offset: pt.offset + combinedText.length,
          path: pt.path,
        };
        setCollapsedSelection(draft, nextPt, root);
      }
      return true;
    }

    const blockPath =
      pt.path.length > 1 ? pt.path.slice(0, -1) : [pt.path[0] ?? 0];
    const parentPath = blockPath.slice(0, -1);
    const blockIdx = blockPath.at(-1) ?? 0;
    const curBlock = getNode(draft, blockPath, root);
    if (nodes.every(isInlineOrText)) {
      insertInlineSliceAtPoint(draft, pt, nodes, root);
      return true;
    }
    const isEmptyTextBlock =
      isElementNode(curBlock) &&
      !draft.activeSchema.isVoid(curBlock.type) &&
      !draft.activeSchema.isInline(curBlock.type) &&
      curBlock.children.length === 1 &&
      isTextNode(curBlock.children[0]) &&
      curBlock.children[0].text.length === 0;
    const isEmptyParagraph =
      isEmptyTextBlock &&
      (curBlock.type === 'paragraph' || curBlock.type === 'p');
    const first = nodes[0];
    const startsWithNonTextBlock =
      isElementNode(first) &&
      !draft.activeSchema.isInline(first.type) &&
      (draft.activeSchema.isVoid(first.type) ||
        draft.activeSchema.isObject(first.type) ||
        first.type === 'image' ||
        first.type === 'img' ||
        !first.children.every(isInlineOrText));
    const openStart = isNumber(slice.openStart) ? slice.openStart : 0;
    const openEnd = isNumber(slice.openEnd) ? slice.openEnd : 0;
    const hasConflictingBlockProps = (el: ElementNode): boolean => {
      for (const k of Object.keys(el)) {
        if (k === 'type' || k === 'children' || k === 'id') continue;
        if ((el as Record<string, unknown>)[k] !== undefined) return true;
      }
      return false;
    };
    const single = nodes.length === 1 && isElementNode(first) ? first : null;
    if (
      single &&
      !draft.activeSchema.isInline(single.type) &&
      !draft.activeSchema.isVoid(single.type) &&
      single.children.length > 0 &&
      single.children.every(isInlineOrText)
    ) {
      const openBlock =
        (openStart > 0 || openEnd > 0) &&
        (!isEmptyParagraph || (single.listType && originalCount === 1)) &&
        !draft.activeSchema.isObject(single.type);
      const plainParagraph =
        (single.type === 'paragraph' || single.type === 'p') &&
        !hasConflictingBlockProps(single) &&
        isElementNode(curBlock) &&
        !isEmptyTextBlock &&
        curBlock.children.every(isInlineOrText);
      if (openBlock || plainParagraph) {
        insertInlineSliceAtPoint(draft, pt, single.children, root);
        return true;
      }
    }
    if (
      proposing &&
      single?.type === 'paragraph' &&
      single.children.every(isTextNode) &&
      !isEmptyParagraph &&
      isElementNode(curBlock) &&
      curBlock.type === 'paragraph'
    ) {
      const inlineNodes = single.children.filter(
        (c) => isTextNode(c) && c.text.length > 0
      );
      if (inlineNodes.length > 0) {
        const insertChildIdx = splitForInsertion(draft, pt, root);
        tx.insertNodes(blockPath, insertChildIdx, inlineNodes, root);
        const lastInsertedPath: Path = [
          ...blockPath,
          insertChildIdx + inlineNodes.length - 1,
        ];
        selectEdge(draft, lastInsertedPath, root);
      }
      return true;
    }

    const getListKind = (
      el: ElementNode
    ): 'bulleted' | 'numbered' | 'task' | null => {
      if (
        el.listType === 'bulleted' ||
        el.listType === 'numbered' ||
        el.listType === 'task'
      ) {
        return el.listType;
      }
      if (isString(el.listStyleType) && el.listStyleType.length > 0) {
        const t = el.listStyleType.toLowerCase();
        if (t === 'todo' || t === 'task') return 'task';
        if (
          t === 'disc' ||
          t === 'circle' ||
          t === 'square' ||
          t === 'bulleted'
        ) {
          return 'bulleted';
        }
        return 'numbered';
      }
      return null;
    };
    const getListDepth = (el: Descendant): number =>
      isNumber(el.indent) && el.indent >= 1 ? Math.floor(el.indent) : 1;
    const rebaseListSliceNodes = (
      sliceNodes: readonly Descendant[],
      target: Descendant | null | undefined,
      outside = false
    ): readonly Descendant[] => {
      const hasTopLevelList = sliceNodes.some(
        (n) => isElementNode(n) && getListKind(n) !== null
      );
      if (!hasTopLevelList) return sliceNodes;
      const head = sliceNodes[0];
      const previous =
        !outside && blockIdx > 0 && isEmptyTextBlock
          ? getNode(draft, [...parentPath, blockIdx - 1], root)
          : null;
      const candidate =
        isElementNode(target) && getListKind(target) ? target : previous;
      const targetEl =
        candidate &&
        isElementNode(candidate) &&
        isElementNode(head) &&
        getListKind(candidate) === getListKind(head) &&
        getListKind(head) &&
        (candidate.type !== 'heading' || head.type === 'heading') &&
        !inRequiredPrefix
          ? candidate
          : null;
      const targetKind = targetEl ? getListKind(targetEl) : null;
      const landingDepth = targetEl ? getListDepth(targetEl) : 1;
      const ancestors: Array<{
        readonly landed: number;
        readonly source: number;
      }> = [];
      let firstListSourceId: string | null | undefined;
      const remappedListIds = new Map<string, string>();
      const getRemappedListId = (srcKey: string): string => {
        let minted = remappedListIds.get(srcKey);
        if (!minted) {
          minted = `list_${allocateElementId()}`;
          remappedListIds.set(srcKey, minted);
        }
        return minted;
      };
      return sliceNodes.map((n) => {
        const kind = isElementNode(n) ? getListKind(n) : null;
        if (kind === null) {
          ancestors.length = 0;
          return n;
        }
        const source = getListDepth(n);
        while (ancestors.length > 0) {
          const top = ancestors.at(-1);
          if (!top || top.source < source) break;
          ancestors.pop();
        }
        const parent = ancestors.at(-1);
        const landed = parent
          ? parent.landed + source - parent.source
          : landingDepth;
        ancestors.push({ landed, source });
        const sourceId = nonEmptyString(n.listId) ?? null;
        const isJoinedHead = firstListSourceId === undefined;
        if (isJoinedHead) firstListSourceId = sourceId;
        const next: Record<string, unknown> = { ...n, indent: landed };
        if (targetEl && sourceId === firstListSourceId) {
          const targetId = nonEmptyString(targetEl.listId);
          if (targetId) {
            next.listId = targetId;
          } else {
            delete next.listId;
          }
          if (targetEl.listLevels !== undefined) {
            next.listLevels = targetEl.listLevels;
          } else {
            delete next.listLevels;
          }
          if (landed === landingDepth && kind === targetKind) {
            if (targetEl.listStyle !== undefined) {
              next.listStyle = targetEl.listStyle;
            } else {
              delete next.listStyle;
            }
          }
          if (isJoinedHead && targetEl === target && isEmptyTextBlock) {
            if (targetEl.listRestart !== undefined) {
              next.listRestart = targetEl.listRestart;
            }
            if (targetEl.listStart !== undefined) {
              next.listStart = targetEl.listStart;
            }
          }
        } else {
          next.listId = getRemappedListId(sourceId ?? `__anon_${kind}`);
          const delta = landed - source;
          if (delta && n.listLevels && typeof n.listLevels === 'object') {
            const levels: Record<string, unknown> = {};
            for (const [key, rule] of Object.entries(n.listLevels)) {
              const depth = Number(key) + delta;
              if (depth > 0) {
                levels[depth] = isNumber(rule?.restartAfter)
                  ? {
                      ...rule,
                      restartAfter:
                        rule.restartAfter === 0
                          ? 0
                          : Math.max(0, rule.restartAfter + delta),
                    }
                  : rule;
              }
            }
            next.listLevels = levels;
          }
        }
        return next as unknown as ElementNode;
      });
    };

    const rootPrefixLen =
      parentPath.length === 0 && (!root || root === 'main')
        ? (draft.activeSchema.rootConstraint?.prefix.length ?? 0)
        : 0;
    const inRequiredPrefix = rootPrefixLen > 0 && blockIdx < rootPrefixLen;

    if (
      isEmptyTextBlock &&
      openStart &&
      nodes.length === 1 &&
      originalCount > 1 &&
      isElementNode(nodes[0]) &&
      !draft.activeSchema.isObject(nodes[0].type) &&
      !collectNodeText(nodes[0])
    ) {
      return false;
    }
    const parent = parentPath.length
      ? getNode(draft, parentPath, root)
      : undefined;
    if (
      isEmptyTextBlock &&
      parent &&
      isElementNode(parent) &&
      isElementNode(nodes[0]) &&
      getListKind(nodes[0]) &&
      !draft.activeSchema.canPlace(nodes, { parent, replace: true })
    ) {
      const at = (parentPath.at(-1) ?? 0) + 1;
      const outer = parentPath.slice(0, -1);
      const landed = rebaseListSliceNodes(nodes, null, true);
      if (
        !outer.length &&
        landed.some(
          (n) =>
            isElementNode(n) &&
            !draft.activeSchema.allowsElementType('root', n.type)
        )
      ) {
        return false;
      }
      tx.insertNodes(outer, at, landed, root);
      selectEdge(draft, [...outer, at + landed.length - 1], root);
      return true;
    }
    const rebasedNodes = [...rebaseListSliceNodes(nodes, curBlock)];
    const head = rebasedNodes[0];
    const listHead = isElementNode(head) && !!getListKind(head);
    const keepTarget =
      isEmptyTextBlock &&
      isElementNode(curBlock) &&
      isElementNode(head) &&
      openStart > 0 &&
      head.children.every(isInlineOrText) &&
      (inRequiredPrefix ||
        (!parentPath.length &&
          !draft.activeSchema.allowsElementType('root', head.type)) ||
        !listHead ||
        (!!head.childRoots && !slice.roots));
    if (keepTarget) {
      rebasedNodes[0] = { ...curBlock, children: head.children };
    } else if (
      listHead &&
      isEmptyTextBlock &&
      isElementNode(curBlock) &&
      !head.id &&
      curBlock.id
    ) {
      rebasedNodes[0] = {
        ...head,
        id: curBlock.id,
        ...(curBlock.textAlign ? { textAlign: curBlock.textAlign } : {}),
      };
    }
    const violatesRootConstraints = (netDelta: number): boolean => {
      if (parentPath.length !== 0 || (root !== undefined && root !== 'main')) {
        return false;
      }
      for (const n of rebasedNodes) {
        if (
          isElementNode(n) &&
          !draft.activeSchema.allowsElementType('root', n.type)
        ) {
          return true;
        }
      }
      if (
        isNumber(draft.activeSchema.rootMax) &&
        getRootChildren(draft, root).length + netDelta >
          draft.activeSchema.rootMax
      ) {
        return true;
      }
      return false;
    };

    if (
      (keepTarget || !inRequiredPrefix) &&
      (isEmptyParagraph ||
        (isEmptyTextBlock &&
          (startsWithNonTextBlock || listHead || keepTarget)))
    ) {
      if (violatesRootConstraints(rebasedNodes.length - 1)) return false;
      nodesReplace(tx, rebasedNodes, { at: blockPath, root });
      selectEdge(
        draft,
        [...parentPath, blockIdx + rebasedNodes.length - 1],
        root
      );
      return true;
    }

    const isMergeableTextBlock = (
      n: Descendant | null | undefined
    ): n is ElementNode =>
      Boolean(
        n &&
        isElementNode(n) &&
        !draft.activeSchema.isVoid(n.type) &&
        !draft.activeSchema.isObject(n.type) &&
        !draft.activeSchema.isInline(n.type) &&
        n.children.length > 0 &&
        n.children.every(isInlineOrText)
      );

    if (
      !inRequiredPrefix &&
      isMergeableTextBlock(curBlock) &&
      (rebasedNodes.length > 1 || !isMergeableTextBlock(rebasedNodes[0]))
    ) {
      const atEdge = (edge: Point | null) =>
        !!edge && !isRangeExpanded(pt, edge);
      const atStart = atEdge(pointsStart(tx, blockPath, root));
      const atEnd = atEdge(pointsEnd(tx, blockPath, root));
      const split = !atStart && !atEnd;
      const firstNode = rebasedNodes[0];
      const last = rebasedNodes.at(-1);
      const multiple = rebasedNodes.length > 1;
      const mergeLast =
        multiple && (atStart || split) && isMergeableTextBlock(last);
      const mergeFirst =
        multiple &&
        (split || (atEnd && !mergeLast)) &&
        isMergeableTextBlock(firstNode) &&
        (split ||
          openStart ||
          !isElementNode(last) ||
          !draft.activeSchema.getElementSlicePolicy?.(last.type)?.endMatter);
      if (mergeFirst || mergeLast || (split && !multiple)) {
        const middle = multiple
          ? rebasedNodes.slice(mergeFirst ? 1 : 0, mergeLast ? -1 : undefined)
          : rebasedNodes;
        if (violatesRootConstraints(middle.length + (split ? 1 : 0))) {
          return false;
        }
        if (split) {
          tx.splitNode(pt.path, pt.offset, undefined, root);
        }
        if (mergeFirst) {
          const end = split ? pointsEnd(tx, blockPath, root) : pt;
          if (end) {
            insertInlineSliceAtPoint(draft, end, firstNode.children, root);
          }
        }
        const index = blockIdx + (split || mergeFirst ? 1 : 0);
        if (middle.length) {
          tx.insertNodes(parentPath, index, middle, root);
        }
        const right = index + middle.length;
        if (mergeLast) {
          const start = pointsStart(tx, [...parentPath, right], root);
          if (start) {
            insertInlineSliceAtPoint(draft, start, last.children, root);
          }
        } else {
          selectEdge(draft, [...parentPath, right - 1], root);
        }
        return true;
      }
    }

    if (violatesRootConstraints(rebasedNodes.length)) return false;
    const insertIdx = inRequiredPrefix
      ? Math.max(blockIdx + 1, rootPrefixLen)
      : pt.offset === 0 &&
          pt.path.at(-1) === 0 &&
          !isEmptyTextBlock &&
          !openStart &&
          !openEnd
        ? blockIdx
        : blockIdx + 1;
    tx.insertNodes(parentPath, insertIdx, rebasedNodes, root);
    selectEdge(
      draft,
      [...parentPath, insertIdx + rebasedNodes.length - 1],
      root
    );
    return true;
  }

  if (targetSel?.kind === 'grid') {
    const gridCellPaths = gridPaths(targetSel);
    if (gridCellPaths.length > 0) {
      const normalizeCellBlocks = (
        cellType: string,
        rawList: readonly Descendant[]
      ): Descendant[] => {
        const defaultChild = createDefaultChildForElement(draft, cellType);
        const defaultBlockType = isElementNode(defaultChild)
          ? defaultChild.type
          : draft.activeSchema.element('p') &&
              !draft.activeSchema.element('paragraph')
            ? 'p'
            : 'paragraph';
        const cellBlocks: Descendant[] = [];
        let inlineBuf: Descendant[] = [];
        const flushInline = () => {
          if (inlineBuf.length === 0) return;
          cellBlocks.push({
            children: coalesceAdjacentLeaves(inlineBuf),
            type: defaultBlockType,
          });
          inlineBuf = [];
        };
        const visit = (list: readonly Descendant[]) => {
          for (const item of list) {
            if (isInlineOrText(item)) {
              inlineBuf.push(item);
              continue;
            }
            flushInline();
            if (!isElementNode(item)) continue;
            if (draft.activeSchema.allowsElementType(cellType, item.type)) {
              cellBlocks.push(item);
            } else if (
              TABLE_CELL_NODE_TYPES.has(item.type) &&
              item.children.length > 0
            ) {
              visit(item.children);
            } else if (
              item.children.length > 0 &&
              item.children.every(isInlineOrText)
            ) {
              cellBlocks.push({
                children: coalesceAdjacentLeaves(item.children),
                type: defaultBlockType,
              });
            } else if (item.children.length > 0) {
              visit(item.children);
            }
          }
        };
        visit(rawList);
        flushInline();
        return cellBlocks.length > 0 ? cellBlocks : [defaultChild];
      };
      for (const cellPath of gridCellPaths) {
        const cellNode = getNode(draft, cellPath, selRoot);
        if (!isElementNode(cellNode)) continue;
        const cellBlocks = normalizeCellBlocks(
          cellNode.type,
          cloneValue(nodes)
        );
        if (cellNode.children.length > 0) {
          tx.removeNodes(cellPath, 0, cellNode.children.length, selRoot);
        }
        tx.insertNodes(cellPath, 0, cellBlocks, selRoot);
      }
      return true;
    }
  }

  if (targetSel?.kind === 'node' && targetSel.paths.length > 0) {
    const deduped = dedupeNodeSelectionPaths(targetSel.paths);
    if (deduped.length === 0) return false;
    const firstPath = deduped[0];
    const parentPath = firstPath.slice(0, -1);
    const insertIdx = firstPath.at(-1) ?? 0;
    const destination = getNode(draft, firstPath, selRoot);
    const first = nodes[0];
    let inserted: readonly Descendant[] = nodes;
    if (isElementNode(destination) && isElementNode(first) && first.listType) {
      if (
        slice.openStart &&
        nodes.length === 1 &&
        !collectNodeText(destination)
      ) {
        inserted = [{ ...destination, children: first.children }];
      } else if (destination.listType === first.listType) {
        const join = (n: Descendant): Descendant => {
          if (!isElementNode(n)) return n;
          const out: ElementNode & { listId?: unknown } = {
            ...n,
            children: n.children.map(join),
          };
          if (n.listType && n.listId === first.listId) {
            if (destination.listId === undefined) delete out.listId;
            else out.listId = destination.listId;
          }
          return out;
        };
        inserted = nodes.map(join);
      }
    }
    removeSelectedPaths(draft, deduped, selRoot);
    tx.insertNodes(parentPath, insertIdx, inserted, selRoot);
    selectEdge(draft, [...parentPath, insertIdx + nodes.length - 1], selRoot);
    return true;
  }

  const rootLen =
    selRoot &&
    draft.curValue.roots &&
    Object.hasOwn(draft.curValue.roots, selRoot)
      ? draft.curValue.roots[selRoot].length
      : getDocMainChunks(draft.curValue).length;
  tx.insertNodes([], rootLen, nodes, selRoot);
  return true;
};
