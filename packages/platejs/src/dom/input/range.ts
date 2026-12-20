import {
  type Editor,
  type Descendant,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  pathEquals,
  type Point,
  type TextNode,
  type TextSelection,
  type Transaction,
} from '../../core';
import { getTxDraft } from '../../core/tx';
import {
  comparePoints,
  orderedSelectionPoints,
  sameTextLeafMarks,
  findFirstLeafPath,
  findLastLeafPoint,
  isInlineTypeName,
} from '../input-helpers';
import { inputFeatures } from './features';
import type { InputHandlers } from './handler-types';

const TABLE_TYPES_RICH = new Set(['table']);
const TABLE_CELL_TYPES_RICH = new Set([
  'table-cell',
  'tableCell',
  'tableHeader',
  'tableHeaderCell',
  'td',
  'th',
]);

export const deleteSelectedRangeRich: InputHandlers['deleteSelectedRangeRich'] =
  (
    tx,
    sel,
    root,
    isCellPred,
    isGridPred,
    isInlinePred,
    isVoidPred,
    mode,
    isIsolatingPred,
    defaultParagraphType,
    isSkippedHiddenPath,
    rootPrefixLen,
    isSuggesting,
    helpers
  ) => {
    const { canJoinElements } = helpers;
    let [from, to] = orderedSelectionPoints(sel);
    const getCurNode = (path: Path) => getNodeAtDoc(tx.getValue(), path, root);
    const isVoidBranch = (node: Descendant | null): boolean =>
      Boolean(node && isElementNode(node) && isVoidPred?.(node.type) === true);
    const isCell =
      isCellPred ?? ((el: ElementNode) => TABLE_CELL_TYPES_RICH.has(el.type));
    const isGrid =
      isGridPred ?? ((el: ElementNode) => TABLE_TYPES_RICH.has(el.type));
    const getRootNodes = () => {
      const val = tx.getValue();
      return root
        ? val.roots && Object.hasOwn(val.roots, root)
          ? val.roots[root]
          : []
        : val.children;
    };
    const removeSpanRespectingSkip = (
      parentPath: Path,
      startIdx: number,
      endExclusive: number
    ): number => {
      let skipped = 0;
      if (isSkippedHiddenPath) {
        for (let idx = endExclusive - 1; idx >= startIdx; idx -= 1) {
          if (isSkippedHiddenPath([...parentPath, idx])) skipped += 1;
          else tx.removeNodes(parentPath, idx, 1, root);
        }
      } else if (endExclusive > startIdx) {
        tx.removeNodes(parentPath, startIdx, endExclusive - startIdx, root);
      }
      return skipped;
    };
    const recurseSelf = (
      t: Transaction,
      s: TextSelection,
      r?: string,
      c?: (el: ElementNode) => boolean,
      g?: (el: ElementNode) => boolean,
      inl?: (t: string) => boolean,
      vd?: (t: string) => boolean,
      m: 'delete' | 'replace' = 'delete',
      iso?: (el: ElementNode) => boolean,
      defPara = 'paragraph',
      skip?: (path: Path) => boolean,
      prefLen = 0,
      sug = false
    ): Point =>
      deleteSelectedRangeRich(
        t,
        s,
        r,
        c,
        g,
        inl,
        vd,
        m,
        iso,
        defPara,
        skip,
        prefLen,
        sug,
        helpers
      );

    if (pathEquals(from.path, to.path)) {
      const len = to.offset - from.offset;
      const prevLeaf = getCurNode(from.path);
      const prevLen =
        prevLeaf && isTextNode(prevLeaf) ? prevLeaf.text.length : 0;
      if (len > 0) tx.deleteText(from.path, from.offset, len, root);
      if (mode === 'replace') return from;
      if (len > 0 && from.path.length >= 3) {
        const parentPath = from.path.slice(0, -1);
        const parentNode = getCurNode(parentPath);
        if (
          parentNode &&
          isElementNode(parentNode) &&
          isInlineTypeName(parentNode.type, isInlinePred)
        ) {
          const blockPath = parentPath.slice(0, -1);
          const inlineIdx = parentPath.at(-1) ?? 0;
          const leafIdx = from.path.at(-1) ?? 0;
          const atStartEdge = from.offset === 0 && leafIdx === 0;
          const atEndEdge =
            to.offset >= prevLen && leafIdx === parentNode.children.length - 1;
          if (atStartEdge && atEndEdge && parentNode.children.length === 1) {
            return { offset: 0, path: from.path };
          }
          if (atStartEdge && inlineIdx > 0) {
            const prevSib = getCurNode([...blockPath, inlineIdx - 1]);
            if (prevSib && isTextNode(prevSib)) {
              return {
                offset: prevSib.text.length,
                path: [...blockPath, inlineIdx - 1],
              };
            }
          } else if (atEndEdge) {
            const nextSib = getCurNode([...blockPath, inlineIdx + 1]);
            if (nextSib && isTextNode(nextSib)) {
              return { offset: 0, path: [...blockPath, inlineIdx + 1] };
            }
          }
        }
      }
      return from;
    }

    const owner = getTxDraft(tx).params.editor as Editor | undefined;
    const tableMod = owner && inputFeatures(owner).table;
    if (tableMod) {
      const tableResult = tableMod.deleteSelectedTableRange(
        tx,
        from,
        to,
        root,
        isCell,
        isGrid,
        isInlinePred,
        isVoidPred,
        mode,
        isIsolatingPred,
        defaultParagraphType,
        isSkippedHiddenPath,
        rootPrefixLen,
        isSuggesting,
        recurseSelf,
        findFirstLeafPath,
        findLastLeafPoint,
        comparePoints,
        isInlineTypeName
      );
      if (tableResult) return tableResult;
    }

    if (from.offset === 0 && to.offset === 0 && (to.path.at(-1) ?? 0) === 0) {
      const rootChildren = getRootNodes();
      const lastRootChild = rootChildren.at(-1);
      const docEndPt = lastRootChild
        ? findLastLeafPoint(lastRootChild, [rootChildren.length - 1])
        : null;
      const toIsDocEnd = docEndPt !== null && comparePoints(to, docEndPt) === 0;
      const hasVoidAncestor = (p: Path) => {
        for (let d = 1; d < p.length; d += 1) {
          if (isVoidBranch(getCurNode(p.slice(0, d)))) return true;
        }
        return false;
      };
      if (!hasVoidAncestor(from.path) && !hasVoidAncestor(to.path)) {
        if (
          isSuggesting &&
          mode === 'delete' &&
          !pathEquals(from.path.slice(0, -1), to.path.slice(0, -1))
        ) {
          tx.text.delete({
            at: {
              anchor: from,
              focus: to,
              ...(root !== undefined ? { root } : {}),
            },
            ...(root !== undefined ? { root } : {}),
          });
          const afterSel = tx.selection();
          if (afterSel?.kind === 'text') {
            return {
              offset: afterSel.anchor.offset,
              path: afterSel.anchor.path,
            };
          }
          return to;
        }
        if (!toIsDocEnd) {
          let curPath = to.path;
          let prevPt: Point | null = null;
          while (curPath.length > 0) {
            const idx = curPath.at(-1) ?? 0;
            const parentP = curPath.slice(0, -1);
            if (idx > 0) {
              const prevSibPath = [...parentP, idx - 1];
              const prevSib = getCurNode(prevSibPath);
              if (prevSib) {
                prevPt = findLastLeafPoint(prevSib, prevSibPath);
                break;
              }
            }
            curPath = parentP;
          }
          if (prevPt && comparePoints(prevPt, from) > 0) {
            to = prevPt;
            if (pathEquals(from.path, to.path)) {
              const len = to.offset - from.offset;
              if (len > 0) tx.deleteText(from.path, from.offset, len, root);
              return from;
            }
          }
        }
      }
    }

    let lcaDepth = 0;
    while (
      lcaDepth < from.path.length - 1 &&
      lcaDepth < to.path.length - 1 &&
      from.path[lcaDepth] === to.path[lcaDepth]
    ) {
      lcaDepth += 1;
    }
    const lcaPath = from.path.slice(0, lcaDepth);
    const fromBranchIdx = from.path[lcaDepth];
    const toBranchIdx = to.path[lcaDepth];
    const lcaNodeBefore = lcaPath.length > 0 ? getCurNode(lcaPath) : null;
    const hadMultiChildContainer = Boolean(
      mode === 'delete' &&
      lcaNodeBefore &&
      isElementNode(lcaNodeBefore) &&
      lcaNodeBefore.children.length > 1 &&
      !isGrid(lcaNodeBefore) &&
      !isCell(lcaNodeBefore) &&
      !isInlineTypeName(lcaNodeBefore.type, isInlinePred) &&
      !isVoidBranch(lcaNodeBefore) &&
      !isIsolatingPred?.(lcaNodeBefore)
    );
    const fromBranchNode =
      fromBranchIdx !== undefined
        ? getCurNode([...lcaPath, fromBranchIdx])
        : null;
    const toBranchNode =
      toBranchIdx !== undefined ? getCurNode([...lcaPath, toBranchIdx]) : null;
    const fromIsVoid = isVoidBranch(fromBranchNode);
    const toIsVoid = isVoidBranch(toBranchNode);

    if (
      mode === 'delete' &&
      fromIsVoid &&
      fromBranchIdx !== undefined &&
      toBranchIdx !== undefined &&
      toBranchIdx > fromBranchIdx &&
      from.offset === 0 &&
      to.offset === 0 &&
      !toIsVoid &&
      fromBranchNode &&
      isElementNode(fromBranchNode) &&
      !isInlineTypeName(fromBranchNode.type, isInlinePred) &&
      toBranchNode &&
      isElementNode(toBranchNode) &&
      !isInlineTypeName(toBranchNode.type, isInlinePred) &&
      pathEquals(
        from.path,
        findFirstLeafPath(fromBranchNode.children, [...lcaPath, fromBranchIdx])
      ) &&
      pathEquals(
        to.path,
        findFirstLeafPath(toBranchNode.children, [...lcaPath, toBranchIdx])
      )
    ) {
      const getLcaLen = (): number => {
        if (lcaPath.length === 0) return getRootNodes().length;
        const pNode = getCurNode(lcaPath);
        return pNode && isElementNode(pNode) ? pNode.children.length : 0;
      };
      const lenBefore = getLcaLen();
      removeSpanRespectingSkip(lcaPath, fromBranchIdx, toBranchIdx);
      const removedCount = Math.max(0, lenBefore - getLcaLen());
      const survivingToPath = [...lcaPath, toBranchIdx - removedCount];
      const survivingTo = getCurNode(survivingToPath);
      if (survivingTo && isElementNode(survivingTo)) {
        return {
          offset: 0,
          path: findFirstLeafPath(survivingTo.children, survivingToPath),
        };
      }
      return from;
    }

    if (!toIsVoid) {
      if (to.offset > 0) tx.deleteText(to.path, 0, to.offset, root);
      for (let d = to.path.length - 1; d > lcaDepth; d -= 1) {
        if (to.path[d] > 0) {
          removeSpanRespectingSkip(to.path.slice(0, d), 0, to.path[d]);
        }
      }
    }
    const skippedIntermediateCount =
      toBranchIdx > fromBranchIdx + 1
        ? removeSpanRespectingSkip(lcaPath, fromBranchIdx + 1, toBranchIdx)
        : 0;
    if (!fromIsVoid) {
      for (let d = from.path.length - 1; d > lcaDepth; d -= 1) {
        const parentPath = from.path.slice(0, d);
        const parentNode = getCurNode(parentPath);
        if (parentNode && isElementNode(parentNode)) {
          removeSpanRespectingSkip(
            parentPath,
            from.path[d] + 1,
            parentNode.children.length
          );
        }
      }
      const fromLeaf = getCurNode(from.path);
      if (
        fromLeaf &&
        isTextNode(fromLeaf) &&
        fromLeaf.text.length > from.offset
      ) {
        tx.deleteText(
          from.path,
          from.offset,
          fromLeaf.text.length - from.offset,
          root
        );
      }
    }

    if (skippedIntermediateCount > 0) return from;
    const nextToBranchIdx = fromBranchIdx + 1;
    if (toIsVoid || fromIsVoid) {
      if (toIsVoid) tx.removeNodes(lcaPath, nextToBranchIdx, 1, root);
      if (fromIsVoid) {
        tx.removeNodes(lcaPath, fromBranchIdx, 1, root);
        if (lcaPath.length === 0 && getRootNodes().length === 0) {
          tx.insertNodes(
            [],
            0,
            [{ children: [{ text: '' }], type: 'paragraph' }],
            root
          );
          return { offset: 0, path: [0, 0] };
        }
        const nextAtFrom = getCurNode([...lcaPath, fromBranchIdx]);
        if (nextAtFrom) {
          return {
            offset: 0,
            path: isElementNode(nextAtFrom)
              ? findFirstLeafPath(nextAtFrom.children, [
                  ...lcaPath,
                  fromBranchIdx,
                ])
              : [...lcaPath, fromBranchIdx],
          };
        }
        if (fromBranchIdx > 0) {
          const prevNode = getCurNode([...lcaPath, fromBranchIdx - 1]);
          if (prevNode) {
            return findLastLeafPoint(prevNode, [...lcaPath, fromBranchIdx - 1]);
          }
        }
      }
      return from;
    }

    const isEmptyBranch = (node: Descendant): boolean => {
      if (isTextNode(node)) return node.text.length === 0;
      if (isVoidPred?.(node.type) === true) return false;
      return node.children.length === 1 && isEmptyBranch(node.children[0]);
    };
    const mergeAdjacentLeaves = (
      parentP: Path,
      leftIdx: number,
      rightIdx: number,
      leftLeaf: TextNode,
      rightLeaf: TextNode
    ) => {
      const leftPath = [...parentP, leftIdx];
      if (sameTextLeafMarks(leftLeaf, rightLeaf)) {
        if (rightLeaf.text.length > 0) {
          tx.insertText(leftPath, leftLeaf.text.length, rightLeaf.text, root);
        }
        tx.removeNodes(parentP, rightIdx, 1, root);
      } else if (leftLeaf.text.length === 0 && rightLeaf.text.length > 0) {
        const pAfter = getCurNode(parentP);
        if (pAfter && isElementNode(pAfter) && pAfter.children.length > 1) {
          tx.removeNodes(parentP, leftIdx, 1, root);
          if (pathEquals(from.path, leftPath)) {
            from = { offset: 0, path: leftPath };
          }
        }
      } else if (rightLeaf.text.length === 0) {
        const pAfter = getCurNode(parentP);
        if (pAfter && isElementNode(pAfter) && pAfter.children.length > 1) {
          tx.removeNodes(parentP, rightIdx, 1, root);
        }
      }
    };

    const leftBranch = getCurNode([...lcaPath, fromBranchIdx]);
    const rightBranch = getCurNode([...lcaPath, nextToBranchIdx]);
    if (
      leftBranch &&
      rightBranch &&
      isElementNode(leftBranch) &&
      isElementNode(rightBranch) &&
      canJoinElements(leftBranch, rightBranch, isInlinePred, isVoidPred)
    ) {
      const isProtectedRootPrefix =
        lcaPath.length === 0 &&
        (root === undefined || root === 'main') &&
        fromBranchIdx < rootPrefixLen;
      if (
        !isProtectedRootPrefix &&
        from.offset === 0 &&
        leftBranch.type !== rightBranch.type &&
        isEmptyBranch(leftBranch)
      ) {
        tx.removeNodes(lcaPath, fromBranchIdx, 1, root);
        const nextAtFrom = getCurNode([...lcaPath, fromBranchIdx]);
        if (nextAtFrom) {
          return {
            offset: 0,
            path: isElementNode(nextAtFrom)
              ? findFirstLeafPath(nextAtFrom.children, [
                  ...lcaPath,
                  fromBranchIdx,
                ])
              : [...lcaPath, fromBranchIdx],
          };
        }
        return from;
      }
      const leftChildCountBeforeJoin = leftBranch.children.length;
      tx.joinNodes([...lcaPath, nextToBranchIdx], root);
      const joinedBranch = getCurNode([...lcaPath, fromBranchIdx]);
      if (
        joinedBranch &&
        isElementNode(joinedBranch) &&
        leftChildCountBeforeJoin > 0 &&
        leftChildCountBeforeJoin < joinedBranch.children.length
      ) {
        const leftLeaf = joinedBranch.children[leftChildCountBeforeJoin - 1];
        const rightLeaf = joinedBranch.children[leftChildCountBeforeJoin];
        if (
          leftLeaf &&
          rightLeaf &&
          isTextNode(leftLeaf) &&
          isTextNode(rightLeaf)
        ) {
          mergeAdjacentLeaves(
            [...lcaPath, fromBranchIdx],
            leftChildCountBeforeJoin - 1,
            leftChildCountBeforeJoin,
            leftLeaf,
            rightLeaf
          );
        }
      }
    } else if (
      leftBranch &&
      rightBranch &&
      isTextNode(leftBranch) &&
      isTextNode(rightBranch)
    ) {
      mergeAdjacentLeaves(
        lcaPath,
        fromBranchIdx,
        nextToBranchIdx,
        leftBranch,
        rightBranch
      );
    }

    if (hadMultiChildContainer && lcaPath.length > 0) {
      const lcaAfter = getCurNode(lcaPath);
      if (lcaAfter && isElementNode(lcaAfter) && isEmptyBranch(lcaAfter)) {
        const containerParent = lcaPath.slice(0, -1);
        const containerIdx = lcaPath.at(-1) ?? 0;
        tx.removeNodes(containerParent, containerIdx, 1, root);
        tx.insertNodes(
          containerParent,
          containerIdx,
          [{ children: [{ text: '' }], type: defaultParagraphType }],
          root
        );
        return { offset: 0, path: [...lcaPath, 0] };
      }
    }

    return from;
  };
