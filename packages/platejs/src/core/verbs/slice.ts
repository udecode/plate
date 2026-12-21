import { cloneValue, isSafeObjectKey } from '../clone';
import type { Editor } from '../editor-types';
import { collectNodeText } from '../node-query';
import { isNumber, isObj, isString, nonEmptyString } from '../plugin-utils';
import { createDefaultChildForElement, isInline } from '../repair';
import { gridPaths } from '../selected-cells';
import { explicitRootOf, trySelectionRoot } from '../selection-root';
import { allocateElementId } from '../session';
import { normalizeRoot } from '../step-validate';
import { getTxDraft } from '../tx';
import { isPointLike, isRangeExpanded, isRangeLike } from '../tx-delete';
import {
  canInsertNodesAt,
  createRoot,
  getDefaultBlockType,
  getNode,
  getRootChildren,
  isSharedChildRootSlot,
} from '../tx-operations';
import type { Transaction, TxDraft } from '../tx-types';
import {
  dedupeNodeSelectionPaths,
  optRoot,
  readRootSafe,
  remapShapeIdsInRoot,
  reserveRootKey,
  visitAllRootRefs,
} from '../tx-utils';
import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
  type Selection,
} from '../types';
import {
  beginSuggestion,
  coversWholeRoot,
  deleteAndCollapse,
  insertInlineSliceAtPoint,
  resetWholeRootBlock,
  splitForInsertion,
} from './delete';
import { coalesceAdjacentLeaves } from './marks';
import {
  collapseExpandedRange,
  nodesReplace,
  removeSelectedPaths,
} from './nodes';
import { pointsEnd, pointsStart } from './points';
import { applyCopyPropertyPolicies, rootsCreate } from './roots';
import { selectEdge, setCollapsedSelection } from './selection';
import { insertTextAtSelection, rootTextLength, textString } from './text';

const syncProp = (
  dst: Record<string, unknown>,
  src: Record<string, unknown>,
  k: string
) => {
  if (src[k] !== undefined) dst[k] = src[k];
  else delete dst[k];
};

const getListKind = (
  el: ElementNode
): 'bulleted' | 'numbered' | 'task' | null => {
  if (/^(?:bulleted|numbered|task)$/.test(String(el.listType))) {
    return el.listType as 'bulleted' | 'numbered' | 'task';
  }
  const s = nonEmptyString(el.listStyleType)?.toLowerCase();
  return !s
    ? null
    : s === 'todo' || s === 'task'
      ? 'task'
      : /^(?:disc|circle|square|bulleted)$/.test(s)
        ? 'bulleted'
        : 'numbered';
};

const getListDepth = (el: Descendant): number =>
  isNumber(el.indent) && el.indent >= 1 ? Math.floor(el.indent) : 1;

const mapChildRootRefs = (
  list: readonly Descendant[],
  resolveRef: (
    ref: string,
    node: ElementNode,
    slot: string
  ) => string | undefined,
  transformEl?: (node: ElementNode) => ElementNode
): Descendant[] =>
  list.map((item) => {
    if (!isElementNode(item)) return transformEl ? cloneValue(item) : item;
    const node = transformEl ? transformEl(cloneValue(item)) : item;
    let nextCr: Record<string, string | undefined> | undefined;
    if (isObj(node.childRoots)) {
      for (const [slot, ref] of Object.entries(node.childRoots)) {
        const mapped = isString(ref) ? resolveRef(ref, node, slot) : undefined;
        if (mapped !== undefined) {
          (nextCr ??= { ...node.childRoots })[slot] = mapped;
        }
      }
    }
    const nextChildren = mapChildRootRefs(
      node.children,
      resolveRef,
      transformEl
    );
    return transformEl || nextCr || nextChildren !== node.children
      ? {
          ...node,
          ...(nextCr ? { childRoots: nextCr } : {}),
          children: nextChildren,
        }
      : node;
  });

export const acceptsMarks = (draft: TxDraft, path: Path, root?: string) => {
  const parent = getNode(draft, path.slice(0, -1), root);
  return (
    !isElementNode(parent) ||
    draft.activeSchema.nodes.get(parent.type)?.marks?.length !== 0
  );
};

export const copyWithRoots = (
  draft: TxDraft,
  nodes: readonly Descendant[],
  fork?: Map<string, string>
): Descendant[] => {
  const used = new Set([
    ...Object.keys(draft.curValue.roots ?? {}),
    ...(fork?.values() ?? []),
  ]);
  const copies: Array<readonly [string, Descendant[]]> = [];
  const retained = fork
    ? undefined
    : new Set(nodes.filter(isElementNode).map((n) => n.listId));
  const nestedLists = new Map<string, string>();
  const copyList = (list: readonly Descendant[]): Descendant[] =>
    mapChildRootRefs(
      list,
      (ref, node, slot) => {
        if (
          !isSafeObjectKey(ref) ||
          isSharedChildRootSlot(draft, node.type, slot)
        ) {
          return undefined;
        }
        const source = readRootSafe(draft.curValue.roots, ref);
        if (!source) return undefined;
        let key = fork?.get(ref);
        if (!key) {
          key = reserveRootKey(used, ref);
          fork?.set(ref, key);
          const children = applyCopyPropertyPolicies(draft, copyList(source));
          copies.push([key, fork ? children : remapShapeIdsInRoot(children)]);
        }
        return key;
      },
      (copy) => {
        if (retained && isString(copy.listId) && !retained.has(copy.listId)) {
          const id =
            nestedLists.get(copy.listId) ?? `list_${allocateElementId()}`;
          nestedLists.set(copy.listId, id);
          return { ...copy, listId: id };
        }
        return copy;
      }
    );
  const result = applyCopyPropertyPolicies(draft, copyList(nodes));
  for (const [key, children] of copies) createRoot(draft, key, children);
  return result;
};

export const sliceDelete = (
  tx: Transaction,
  opts?: Record<string, unknown>
) => {
  const draft = getTxDraft(tx);
  const targetSel = (opts?.at as Selection | undefined) ?? draft.curSel;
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
    const whole = coversWholeRoot(draft, textSel.anchor, textSel.focus, root);
    deleteAndCollapse(draft, textSel, root);
    if (whole) resetWholeRootBlock(draft, root);
  } else if (targetSel.kind === 'node') {
    removeSelectedPaths(
      draft,
      dedupeNodeSelectionPaths(targetSel.paths),
      explicitRootOf(targetSel)
    );
    tx.setSelection(null);
  }
};

export const sliceGet = (tx: Transaction) => {
  const draft = getTxDraft(tx);
  const editor = draft.params.editor as Editor | undefined;
  return editor && draft.curSel
    ? editor.read.slice.export({ at: draft.curSel })
    : { content: [], openEnd: 0, openStart: 0 };
};

export const sliceReplace = (
  tx: Transaction,
  slice: any,
  opts?: Record<string, unknown>
): boolean => {
  const draft = getTxDraft(tx);
  if (!isObj(slice)) return false;
  let rawNodes: readonly Descendant[] = Array.isArray(slice.content)
    ? slice.content
    : Array.isArray(slice.fragment)
      ? slice.fragment
      : [];
  const rawAt = opts?.at;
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
    explicitRootOf(opts) ??
    explicitRootOf(targetSel) ??
    (targetSel && 'anchor' in targetSel
      ? explicitRootOf(targetSel.anchor)
      : undefined);

  if (draft.params.maxLength !== undefined) {
    const released =
      targetSel?.kind === 'node'
        ? dedupeNodeSelectionPaths(targetSel.paths).reduce(
            (s, p) => s + textString(tx, p, selRoot).length,
            0
          )
        : targetSel?.kind === 'text'
          ? textString(tx, targetSel, selRoot).length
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
        if (!isElementNode(node) || !isString(node.shapeId)) return node;
        const copy = { ...node };
        for (const k of ['start', 'end'] as const) {
          const e = node[k];
          if (
            isObj(e) &&
            isString(e.shape) &&
            incomplete.has(e.shape) &&
            'x' in e &&
            'y' in e
          ) {
            copy[k] = { x: e.x, y: e.y };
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
    for (const [key, rootNodes] of Object.entries(sliceRoots)) {
      if (!isSafeObjectKey(key) || !Array.isArray(rootNodes)) continue;
      if ((!listSlice || shared.has(key)) && !used.has(key)) {
        used.add(key);
        toCreate.push([key, rootNodes]);
      } else if (!shared.has(key)) {
        const fresh = reserveRootKey(
          used,
          listSlice
            ? `${key}:copy`
            : rootNodes.some((n) => isString(n?.shapeId))
              ? `${key}:${allocateElementId()}`
              : key,
          listSlice ? 1 : 2,
          reserved
        );
        rootKeyMap.set(key, fresh);
        toCreate.push([fresh, rootNodes]);
      }
    }
    for (const [key, rootNodes] of toCreate) {
      rootsCreate(tx, key, rewrite(rootNodes));
    }
  }
  if (!rawNodes.length) return false;
  const nodes = coalesceAdjacentLeaves(rewrite(rawNodes));
  const proposing = beginSuggestion(draft);
  const schema = draft.activeSchema;
  const isInlineOrText = (n: Descendant): boolean =>
    isTextNode(n) || isInline(draft, n);
  const isMergeable = (
    n: Descendant | null | undefined,
    allowObj = false
  ): n is ElementNode =>
    Boolean(
      isElementNode(n) &&
      !schema.isVoid(n.type) &&
      !schema.isInline(n.type) &&
      (allowObj || !schema.isObject(n.type)) &&
      n.children.length > 0 &&
      n.children.every(isInlineOrText)
    );

  if (targetSel && (targetSel.kind === 'text' || isRangeLike(targetSel))) {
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
    if (isExpanded) {
      const collapsed = collapseExpandedRange(
        tx,
        draft,
        textSel,
        root,
        proposing
      );
      if (proposing && !collapsed) return false;
      pt = collapsed ?? pt;
    }
    if (wasWholeRoot) {
      resetWholeRootBlock(draft, root);
      pt = pointsStart(tx, [0], root) ?? pt;
    }

    if (nodes.every(isTextNode)) {
      const combined = nodes.map((n) => n.text).join('');
      if (combined) {
        if (activeStoredMarks !== null) {
          setCollapsedSelection(draft, pt, root);
          tx.setStoredMarks(activeStoredMarks);
          insertTextAtSelection(draft, combined, { root });
        } else {
          tx.insertText(pt.path, pt.offset, combined, root);
          setCollapsedSelection(
            draft,
            { offset: pt.offset + combined.length, path: pt.path },
            root
          );
        }
      }
      return true;
    }
    if (nodes.every(isInlineOrText)) {
      insertInlineSliceAtPoint(draft, pt, nodes, root);
      return true;
    }

    const blockPath =
      pt.path.length > 1 ? pt.path.slice(0, -1) : [pt.path[0] ?? 0];
    const parentPath = blockPath.slice(0, -1);
    const blockIdx = blockPath.at(-1) ?? 0;
    const curBlock = getNode(draft, blockPath, root);
    const isEmptyBlock =
      isElementNode(curBlock) &&
      !schema.isVoid(curBlock.type) &&
      !schema.isInline(curBlock.type) &&
      curBlock.children.length === 1 &&
      isTextNode(curBlock.children[0]) &&
      !curBlock.children[0].text.length;
    const isEmptyPara =
      isEmptyBlock && (curBlock.type === 'paragraph' || curBlock.type === 'p');
    const first = nodes[0];
    const openStart = isNumber(slice.openStart) ? slice.openStart : 0;
    const openEnd = isNumber(slice.openEnd) ? slice.openEnd : 0;
    const single = nodes.length === 1 && isElementNode(first) ? first : null;

    if (single && isMergeable(single, true)) {
      const openBlock =
        (openStart > 0 || openEnd > 0) &&
        (!isEmptyPara || (single.listType && originalCount === 1)) &&
        !schema.isObject(single.type);
      const plainPara =
        (single.type === 'paragraph' || single.type === 'p') &&
        Object.keys(single).every(
          (k) =>
            k === 'type' ||
            k === 'children' ||
            k === 'id' ||
            single[k] === undefined
        ) &&
        isElementNode(curBlock) &&
        !isEmptyBlock &&
        curBlock.children.every(isInlineOrText);
      if (openBlock || plainPara) {
        insertInlineSliceAtPoint(draft, pt, single.children, root);
        return true;
      }
    }
    if (
      proposing &&
      single?.type === 'paragraph' &&
      single.children.every(isTextNode) &&
      !isEmptyPara &&
      isElementNode(curBlock) &&
      curBlock.type === 'paragraph'
    ) {
      const inlineNodes = single.children.filter(
        (c) => isTextNode(c) && c.text.length > 0
      );
      if (inlineNodes.length) {
        const idx = splitForInsertion(draft, pt, root);
        tx.insertNodes(blockPath, idx, inlineNodes, root);
        selectEdge(draft, [...blockPath, idx + inlineNodes.length - 1], root);
      }
      return true;
    }

    const rootPrefixLen =
      !parentPath.length && (!root || root === 'main')
        ? (schema.rootConstraint?.prefix.length ?? 0)
        : 0;
    const inPrefix = rootPrefixLen > 0 && blockIdx < rootPrefixLen;

    const rebaseList = (
      sliceNodes: readonly Descendant[],
      target: Descendant | null | undefined,
      outside = false
    ): readonly Descendant[] => {
      if (!sliceNodes.some((n) => isElementNode(n) && getListKind(n))) {
        return sliceNodes;
      }
      const head = sliceNodes[0];
      const prev =
        !outside && blockIdx > 0 && isEmptyBlock
          ? getNode(draft, [...parentPath, blockIdx - 1], root)
          : null;
      const cand = isElementNode(target) && getListKind(target) ? target : prev;
      const headKind = isElementNode(head) ? getListKind(head) : null;
      const targetEl =
        isElementNode(cand) &&
        isElementNode(head) &&
        headKind &&
        getListKind(cand) === headKind &&
        (cand.type !== 'heading' || head.type === 'heading') &&
        !inPrefix
          ? cand
          : null;
      const targetKind = targetEl ? getListKind(targetEl) : null;
      const landDepth = targetEl ? getListDepth(targetEl) : 1;
      const ancs: Array<readonly [number, number]> = [];
      let firstId: string | null | undefined;
      const remapped = new Map<string, string>();
      return sliceNodes.map((n) => {
        const kind = isElementNode(n) ? getListKind(n) : null;
        if (!kind) {
          ancs.length = 0;
          return n;
        }
        const src = getListDepth(n);
        while ((ancs.at(-1)?.[1] ?? -1) >= src) ancs.pop();
        const anc = ancs.at(-1);
        const landed = anc ? anc[0] + src - anc[1] : landDepth;
        ancs.push([landed, src]);
        const srcId = nonEmptyString(n.listId) ?? null;
        const joinedHead = firstId === undefined;
        if (joinedHead) firstId = srcId;
        const next: Record<string, unknown> = { ...n, indent: landed };
        if (targetEl && srcId === firstId) {
          syncProp(next, { listId: nonEmptyString(targetEl.listId) }, 'listId');
          syncProp(next, targetEl, 'listLevels');
          if (landed === landDepth && kind === targetKind) {
            syncProp(next, targetEl, 'listStyle');
          }
          if (joinedHead && targetEl === target && isEmptyBlock) {
            for (const k of ['listRestart', 'listStart'] as const) {
              if (targetEl[k] !== undefined) next[k] = targetEl[k];
            }
          }
        } else {
          const sk = srcId ?? `__anon_${kind}`;
          const minted = remapped.get(sk) ?? `list_${allocateElementId()}`;
          remapped.set(sk, minted);
          next.listId = minted;
          const delta = landed - src;
          if (delta && isObj(n.listLevels)) {
            const levels: Record<string, unknown> = {};
            for (const [k, rule] of Object.entries(n.listLevels)) {
              const d = Number(k) + delta;
              if (d > 0) {
                levels[d] =
                  isObj(rule) && isNumber(rule.restartAfter)
                    ? {
                        ...rule,
                        restartAfter: rule.restartAfter
                          ? Math.max(0, rule.restartAfter + delta)
                          : 0,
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

    if (
      isEmptyBlock &&
      openStart &&
      nodes.length === 1 &&
      originalCount > 1 &&
      isElementNode(first) &&
      !schema.isObject(first.type) &&
      !collectNodeText(first)
    ) {
      return false;
    }
    const parent = parentPath.length
      ? getNode(draft, parentPath, root)
      : undefined;
    if (
      isEmptyBlock &&
      isElementNode(parent) &&
      isElementNode(first) &&
      getListKind(first) &&
      !schema.canPlace(nodes, { parent, replace: true })
    ) {
      const at = (parentPath.at(-1) ?? 0) + 1;
      const outer = parentPath.slice(0, -1);
      const landed = rebaseList(nodes, null, true);
      if (
        !outer.length &&
        landed.some(
          (n) => isElementNode(n) && !schema.allowsElementType('root', n.type)
        )
      ) {
        return false;
      }
      tx.insertNodes(outer, at, landed, root);
      selectEdge(draft, [...outer, at + landed.length - 1], root);
      return true;
    }

    const rebased = [...rebaseList(nodes, curBlock)];
    const head = rebased[0];
    const listHead = isElementNode(head) && Boolean(getListKind(head));
    const keepTarget =
      isEmptyBlock &&
      isElementNode(curBlock) &&
      isElementNode(head) &&
      openStart > 0 &&
      head.children.every(isInlineOrText) &&
      (inPrefix ||
        (!parentPath.length && !schema.allowsElementType('root', head.type)) ||
        !listHead ||
        (Boolean(head.childRoots) && !slice.roots));
    if (keepTarget) rebased[0] = { ...curBlock, children: head.children };
    else if (
      listHead &&
      isEmptyBlock &&
      isElementNode(curBlock) &&
      !head.id &&
      curBlock.id
    ) {
      rebased[0] = {
        ...head,
        id: curBlock.id,
        ...(curBlock.textAlign ? { textAlign: curBlock.textAlign } : {}),
      };
    }

    const violatesRoot = (delta: number) =>
      !parentPath.length &&
      (!root || root === 'main') &&
      (rebased.some(
        (n) => isElementNode(n) && !schema.allowsElementType('root', n.type)
      ) ||
        (isNumber(schema.rootMax) &&
          getRootChildren(draft, root).length + delta > schema.rootMax));

    const startsNonText =
      isElementNode(first) &&
      !schema.isInline(first.type) &&
      (schema.isVoid(first.type) ||
        schema.isObject(first.type) ||
        first.type === 'image' ||
        first.type === 'img' ||
        !first.children.every(isInlineOrText));

    if (
      (keepTarget || !inPrefix) &&
      (isEmptyPara ||
        (isEmptyBlock && (startsNonText || listHead || keepTarget)))
    ) {
      if (violatesRoot(rebased.length - 1)) return false;
      nodesReplace(tx, rebased, { at: blockPath, root });
      selectEdge(draft, [...parentPath, blockIdx + rebased.length - 1], root);
      return true;
    }

    if (
      !inPrefix &&
      isMergeable(curBlock) &&
      (rebased.length > 1 || !isMergeable(rebased[0]))
    ) {
      const atEdge = (edge: Point | null) =>
        Boolean(edge && !isRangeExpanded(pt, edge));
      const atStart = atEdge(pointsStart(tx, blockPath, root));
      const atEnd = atEdge(pointsEnd(tx, blockPath, root));
      const split = !atStart && !atEnd;
      const last = rebased.at(-1);
      const multi = rebased.length > 1;
      const mergeLast = multi && (atStart || split) && isMergeable(last);
      const mergeFirst =
        multi &&
        (split || (atEnd && !mergeLast)) &&
        isMergeable(head) &&
        (split ||
          openStart ||
          !isElementNode(last) ||
          !schema.getElementSlicePolicy?.(last.type)?.endMatter);
      if (mergeFirst || mergeLast || (split && !multi)) {
        const middle = multi
          ? rebased.slice(mergeFirst ? 1 : 0, mergeLast ? -1 : undefined)
          : rebased;
        if (violatesRoot(middle.length + (split ? 1 : 0))) return false;
        if (split) tx.splitNode(pt.path, pt.offset, undefined, root);
        if (mergeFirst) {
          const end = split ? pointsEnd(tx, blockPath, root) : pt;
          if (end) {
            insertInlineSliceAtPoint(draft, end, head.children, root);
          }
        }
        const index = blockIdx + (split || mergeFirst ? 1 : 0);
        if (middle.length) tx.insertNodes(parentPath, index, middle, root);
        const right = index + middle.length;
        if (mergeLast) {
          const start = pointsStart(tx, [...parentPath, right], root);
          if (start) {
            insertInlineSliceAtPoint(draft, start, last.children, root);
          }
        } else selectEdge(draft, [...parentPath, right - 1], root);
        return true;
      }
    }

    if (violatesRoot(rebased.length)) return false;
    const insertIdx = inPrefix
      ? Math.max(blockIdx + 1, rootPrefixLen)
      : pt.offset === 0 &&
          pt.path.at(-1) === 0 &&
          !isEmptyBlock &&
          !openStart &&
          !openEnd
        ? blockIdx
        : blockIdx + 1;
    tx.insertNodes(parentPath, insertIdx, rebased, root);
    selectEdge(draft, [...parentPath, insertIdx + rebased.length - 1], root);
    return true;
  }

  if (targetSel?.kind === 'grid') {
    const cellPaths = gridPaths(targetSel);
    if (cellPaths.length) {
      for (const cellPath of cellPaths) {
        const cell = getNode(draft, cellPath, selRoot);
        if (!isElementNode(cell)) continue;
        const defChild = createDefaultChildForElement(draft, cell.type);
        const defType = isElementNode(defChild)
          ? defChild.type
          : getDefaultBlockType(draft);
        const blocks: Descendant[] = [];
        let buf: Descendant[] = [];
        const flush = () => {
          if (buf.length) {
            blocks.push({
              children: coalesceAdjacentLeaves(buf),
              type: defType,
            });
            buf = [];
          }
        };
        const visit = (list: readonly Descendant[]) => {
          for (const item of list) {
            if (isInlineOrText(item)) {
              buf.push(item);
              continue;
            }
            flush();
            if (!isElementNode(item)) continue;
            if (schema.allowsElementType(cell.type, item.type)) {
              blocks.push(item);
            } else {
              visit(item.children);
              flush();
            }
          }
        };
        visit(cloneValue(nodes));
        flush();
        if (cell.children.length) {
          tx.removeNodes(cellPath, 0, cell.children.length, selRoot);
        }
        tx.insertNodes(
          cellPath,
          0,
          blocks.length ? blocks : [defChild],
          selRoot
        );
      }
      return true;
    }
  }

  if (targetSel?.kind === 'node' && targetSel.paths.length) {
    const deduped = dedupeNodeSelectionPaths(targetSel.paths);
    if (!deduped.length) return false;
    const firstPath = deduped[0];
    const parentPath = firstPath.slice(0, -1);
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
    let targetPath: Path = parentPath;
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
      tx.removeNodes(firstPath, 0, dest.children.length, selRoot);
      targetPath = firstPath;
      at = 0;
    } else {
      removeSelectedPaths(draft, deduped, selRoot);
    }
    tx.insertNodes(targetPath, at, inserted, selRoot);
    selectEdge(draft, [...targetPath, at + inserted.length - 1], selRoot);
    return true;
  }

  tx.insertNodes([], getRootChildren(draft, selRoot).length, nodes, selRoot);
  return true;
};
