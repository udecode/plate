import { sliceRebaseFacet } from '../facets';
import { collectNodeText } from '../node-query';
import { isNumber } from '../plugin-utils';
import { pointsEnd, pointsStart } from '../queries/points';
import { isInline } from '../repair';
import { mintRawPath, rawChild, rawParent } from '../scope-coords';
import { trySelectionRoot } from '../selection-root';
import { normalizeRoot } from '../step-validate';
import { isRangeExpanded } from '../tx-delete';
import { getNode, getRootChildren } from '../tx-operations';
import { selectEdge, setCollapsedSelection } from '../tx-selection';
import type { Transaction, TxDraft } from '../tx-types';
import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Point,
} from '../types';
import { coversWholeRoot, resetWholeRootBlock } from './delete';
import { collapseExpandedRange } from './insert';
import { nodesReplace, nodesReplaceChildren } from './set';
import { insertTextAtSelection } from './text';
import { textInsertAt } from './text-at';
import { insertInlineAtPoint, splitForInsertion } from './text-helpers';

const insertInlineSliceAtPoint = (
  draft: TxDraft,
  pt: Point,
  nodes: readonly Descendant[],
  root?: string
) => insertInlineAtPoint(draft, pt, nodes, normalizeRoot(root));

export const replaceTextSelectionSlice = (
  rawTx: Transaction,
  draft: TxDraft,
  slice: any,
  nodes: readonly Descendant[],
  textSel: {
    readonly anchor: Point & { readonly root?: string };
    readonly focus: Point & { readonly root?: string };
    readonly root?: string;
  },
  selRoot: string | undefined,
  proposing: boolean,
  originalCount: number
): boolean => {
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
      rawTx,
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
    pt = pointsStart(rawTx, [0], root) ?? pt;
  }

  if (nodes.every(isTextNode)) {
    const combined = nodes.map((n) => n.text).join('');
    if (combined) {
      if (activeStoredMarks !== null) {
        setCollapsedSelection(draft, pt, root);
        rawTx.setStoredMarks(activeStoredMarks);
        insertTextAtSelection(draft, combined, { root });
      } else {
        textInsertAt(
          rawTx,
          { offset: pt.offset, path: pt.path },
          combined,
          root
        );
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

  const blockPath = mintRawPath(
    pt.path.length > 1 ? pt.path.slice(0, -1) : [pt.path[0] ?? 0]
  );
  const parentPath = rawParent(blockPath);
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
      rawTx.insertNodes(blockPath, idx, inlineNodes, root);
      selectEdge(
        draft,
        rawChild(blockPath, idx + inlineNodes.length - 1),
        root
      );
    }
    return true;
  }

  const rootPrefixLen =
    !parentPath.length && (!root || root === 'main')
      ? (schema.rootConstraint?.prefix.length ?? 0)
      : 0;
  const inPrefix = rootPrefixLen > 0 && blockIdx < rootPrefixLen;

  const rebaseHandlers = draft.params.plugins?.getFacet(sliceRebaseFacet) ?? [];
  const isRebaseableListNode = (el: ElementNode): boolean =>
    Boolean(el.listType || el.listStyleType);

  const rebaseList = (
    sliceNodes: readonly Descendant[],
    target: Descendant | null | undefined,
    outside = false
  ): readonly Descendant[] => {
    let cur = sliceNodes;
    for (const handler of rebaseHandlers) {
      const next = handler(
        draft,
        target as ElementNode,
        outside ? rawParent(parentPath) : rawChild(parentPath, blockIdx),
        cur,
        isEmptyBlock && !inPrefix && !outside,
        root
      );
      if (next) cur = next;
    }
    return cur;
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
    isRebaseableListNode(first) &&
    !schema.canPlace(nodes, { parent, replace: true })
  ) {
    const at = (parentPath.at(-1) ?? 0) + 1;
    const outer = rawParent(parentPath);
    const landed = rebaseList(nodes, null, true);
    if (
      !outer.length &&
      landed.some(
        (n) => isElementNode(n) && !schema.allowsElementType('root', n.type)
      )
    ) {
      return false;
    }
    rawTx.insertNodes(outer, at, landed, root);
    selectEdge(draft, rawChild(outer, at + landed.length - 1), root);
    return true;
  }

  const rebased = [...rebaseList(nodes, curBlock)];
  const head = rebased[0];
  const listHead = isElementNode(head) && isRebaseableListNode(head);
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
    (isEmptyPara || (isEmptyBlock && (startsNonText || listHead || keepTarget)))
  ) {
    if (violatesRoot(rebased.length - 1)) return false;
    if (keepTarget && isElementNode(head)) {
      nodesReplaceChildren(rawTx, head.children, { at: blockPath, root });
      if (rebased.length > 1) {
        rawTx.insertNodes(parentPath, blockIdx + 1, rebased.slice(1), root);
      }
    } else {
      nodesReplace(rawTx, rebased, { at: blockPath, root });
    }
    selectEdge(
      draft,
      rawChild(parentPath, blockIdx + rebased.length - 1),
      root
    );
    return true;
  }

  if (
    !inPrefix &&
    isMergeable(curBlock) &&
    (rebased.length > 1 || !isMergeable(rebased[0]))
  ) {
    const atEdge = (edge: Point | null) =>
      Boolean(edge && !isRangeExpanded(pt, edge));
    const atStart = atEdge(pointsStart(rawTx, blockPath, root));
    const atEnd = atEdge(pointsEnd(rawTx, blockPath, root));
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
      if (split) rawTx.splitNode(pt.path, pt.offset, undefined, root);
      if (mergeFirst) {
        const end = split ? pointsEnd(rawTx, blockPath, root) : pt;
        if (end) insertInlineSliceAtPoint(draft, end, head.children, root);
      }
      const index = blockIdx + (split || mergeFirst ? 1 : 0);
      if (middle.length) rawTx.insertNodes(parentPath, index, middle, root);
      const right = index + middle.length;
      if (mergeLast) {
        const start = pointsStart(rawTx, rawChild(parentPath, right), root);
        if (start) {
          insertInlineSliceAtPoint(draft, start, last.children, root);
        }
      } else selectEdge(draft, rawChild(parentPath, right - 1), root);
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
  rawTx.insertNodes(parentPath, insertIdx, rebased, root);
  selectEdge(draft, rawChild(parentPath, insertIdx + rebased.length - 1), root);
  return true;
};
