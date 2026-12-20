import {
  type Descendant,
  type Editor,
  type ElementNode,
  extractSlice,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  pathEquals,
  type Point,
  type TextSelection,
  type Transaction,
} from '../../core';
import {
  stripReviewMarks,
  comparePoints,
  isCollapsedSelection,
  orderedSelectionPoints,
  codePointStep,
  sameTextLeafMarks,
  findFirstLeafPath,
  findLastLeafPoint,
  isInlineTypeName,
} from '../input-helpers';
import {
  modifyDOMSelection,
  writeDOMSelectionPoints,
} from '../selection-writes';
import type { InputHandlers } from './handler-types';
import type { InputKeydownAdvancedContext } from './keyboard-types';

export function textBlockPath(
  path: Path,
  readNode: (path: Path) => Descendant | null | undefined,
  isInline: (type: string) => boolean
): Path {
  let parent = path.slice(0, -1);
  while (parent.length > 1) {
    const node = readNode(parent);
    if (node && isElementNode(node) && !isInlineTypeName(node.type, isInline)) {
      break;
    }
    parent = parent.slice(0, -1);
  }
  return parent;
}

/** Let the browser determine word boundaries, but never consume a preceding soft break. */
export function deletionTarget(
  target: TextSelection | null,
  type: string,
  readNode: (path: Path) => Descendant | null | undefined
) {
  if (!target || isCollapsedSelection(target)) return null;
  const [from, to] = orderedSelectionPoints(target);
  if (
    type.endsWith('LineBackward') &&
    pathEquals(from.path, to.path) &&
    to.offset - from.offset > 1
  ) {
    const leaf = readNode(from.path);
    if (
      leaf &&
      isTextNode(leaf) &&
      leaf.text.slice(from.offset, to.offset).includes('\n')
    ) {
      return null;
    }
  }
  return target;
}

export function wordDeleteOffset(
  text: string,
  offset: number,
  forward: boolean
): number {
  let i = offset;
  if (forward) {
    while (i < text.length && /\s/.test(text[i])) i += 1;
    while (i < text.length && !/\s/.test(text[i])) i += 1;
  } else {
    while (i > 0 && /\s/.test(text[i - 1])) i -= 1;
    while (i > 0 && !/\s/.test(text[i - 1])) i -= 1;
  }
  return i;
}

export const handleRichCharDeletePre: InputHandlers['handleRichCharDeletePre'] =
  (ctx, activeSel, origin) => {
    const {
      commitCollapsedSelection,
      editor,
      isTableCellNode,
      isTableGridNode,
      isTableRowNode,
      isVoidBlock,
      ps,
      readNode,
      root,
      runTx,
      syncSelectionToDOM,
    } = ctx;
    const clickedPath = ps.tripleClickedBlockPath;
    if (!clickedPath) return false;
    ps.tripleClickedBlockPath = null;
    const clickedNode = readNode(clickedPath);
    if (
      !clickedNode ||
      !isElementNode(clickedNode) ||
      isTableCellNode(clickedNode) ||
      isTableRowNode(clickedNode) ||
      isTableGridNode(clickedNode) ||
      clickedNode.type === 'summary' ||
      clickedNode.type === 'detailsSummary'
    ) {
      return false;
    }
    const [fromPt, toPt] =
      comparePoints(activeSel.anchor, activeSel.focus) <= 0
        ? [activeSel.anchor, activeSel.focus]
        : [activeSel.focus, activeSel.anchor];
    const blockStart: Point = {
      offset: 0,
      path: findFirstLeafPath(clickedNode.children, clickedPath),
    };
    const blockEnd = findLastLeafPoint(clickedNode, clickedPath);
    const parentPath = clickedPath.slice(0, -1);
    const blockIdx = clickedPath.at(-1) ?? 0;
    const parentChildren =
      parentPath.length === 0
        ? editor.read.children(root)
        : (() => {
            const p = readNode(parentPath);
            return p && isElementNode(p) ? p.children : [];
          })();
    const nextSibling =
      blockIdx + 1 < parentChildren.length
        ? parentChildren[blockIdx + 1]
        : null;
    if (
      comparePoints(fromPt, blockStart) === 0 &&
      comparePoints(toPt, blockEnd) === 0 &&
      nextSibling &&
      !isTableGridNode(nextSibling) &&
      !isTableRowNode(nextSibling) &&
      !isTableCellNode(nextSibling) &&
      !(isElementNode(nextSibling) && isVoidBlock(nextSibling))
    ) {
      runTx((tx) => {
        tx.removeNodes(parentPath, blockIdx, 1, root);
        const nextBlock = getNodeAtDoc(tx.getValue(), clickedPath, root);
        const nextCaret: Point = nextBlock
          ? {
              offset: 0,
              path: isElementNode(nextBlock)
                ? findFirstLeafPath(nextBlock.children, clickedPath)
                : clickedPath,
            }
          : { offset: 0, path: [0, 0] };
        commitCollapsedSelection(tx, nextCaret);
      }, origin);
      syncSelectionToDOM();
      return true;
    }
    return false;
  };

export const handleRichCharDeleteJoin: InputHandlers['handleRichCharDeleteJoin'] =
  (ctx, params) => {
    const {
      commitCollapsedSelection,
      editor,
      isCodeBlockType,
      isIsolatingBlock,
      isSchemaInline,
      isTableCellNode,
      isTableGridNode,
      isTableRowNode,
      isVoidBlock,
      root,
      runTx,
    } = ctx;
    const {
      canJoin,
      forward,
      joinTarget,
      leftBlock,
      leftPath,
      origin,
      rightBlock,
      rightPath,
    } = params;

    if (!canJoin) {
      const isInlineContentBlock = (el: ElementNode): boolean =>
        !isVoidBlock(el) &&
        !isTableGridNode(el) &&
        !isTableRowNode(el) &&
        !isTableCellNode(el) &&
        !isIsolatingBlock(el) &&
        el.children.every(
          (ch) =>
            isTextNode(ch) ||
            (isElementNode(ch) && isInlineTypeName(ch.type, isSchemaInline))
        );
      if (
        isInlineContentBlock(rightBlock) &&
        !isInlineContentBlock(leftBlock)
      ) {
        const deepPath: number[] = [...leftPath];
        let deepNode: ElementNode = leftBlock;
        while (
          !isInlineContentBlock(deepNode) &&
          deepNode.children.length > 0 &&
          !isVoidBlock(deepNode) &&
          !isIsolatingBlock(deepNode) &&
          !isTableGridNode(deepNode) &&
          !isTableRowNode(deepNode) &&
          !isTableCellNode(deepNode)
        ) {
          const lastChildIdx = deepNode.children.length - 1;
          const lastChild = deepNode.children[lastChildIdx];
          if (!lastChild || !isElementNode(lastChild)) break;
          deepPath.push(lastChildIdx);
          deepNode = lastChild;
        }
        if (isInlineContentBlock(deepNode)) {
          const targetJoinPt = findLastLeafPoint(deepNode, deepPath);
          const rightChildren = rightBlock.children;
          const isRightSingleEmpty =
            rightChildren.length === 1 &&
            isTextNode(rightChildren[0]) &&
            rightChildren[0].text.length === 0;
          const lastTargetIdx = deepNode.children.length - 1;
          const lastTargetChild = deepNode.children[lastTargetIdx];
          const isTargetSingleEmpty =
            deepNode.children.length === 1 &&
            lastTargetChild &&
            isTextNode(lastTargetChild) &&
            lastTargetChild.text.length === 0;
          runTx((tx) => {
            if (!isRightSingleEmpty) {
              if (
                lastTargetChild &&
                isTextNode(lastTargetChild) &&
                isTextNode(rightChildren[0]) &&
                sameTextLeafMarks(lastTargetChild, rightChildren[0])
              ) {
                if (rightChildren[0].text.length > 0) {
                  tx.insertText(
                    [...deepPath, lastTargetIdx],
                    lastTargetChild.text.length,
                    rightChildren[0].text,
                    root
                  );
                }
                if (rightChildren.length > 1) {
                  tx.insertNodes(
                    deepPath,
                    lastTargetIdx + 1,
                    rightChildren.slice(1).map((n) => stripReviewMarks(n)),
                    root
                  );
                }
              } else if (isTargetSingleEmpty) {
                tx.insertNodes(
                  deepPath,
                  1,
                  rightChildren.map((n) => stripReviewMarks(n)),
                  root
                );
                tx.removeNodes(deepPath, 0, 1, root);
              } else {
                tx.insertNodes(
                  deepPath,
                  deepNode.children.length,
                  rightChildren.map((n) => stripReviewMarks(n)),
                  root
                );
              }
            }
            tx.removeNodes(
              rightPath.slice(0, -1),
              rightPath.at(-1) ?? 0,
              1,
              root
            );
            commitCollapsedSelection(tx, targetJoinPt);
          }, `${origin}Join`);
          return true;
        }
      }
      return false;
    }

    if (
      forward &&
      isCodeBlockType(rightBlock.type) &&
      rightBlock.children.length > 0 &&
      isTextNode(rightBlock.children[0])
    ) {
      const firstLeaf = rightBlock.children[0];
      const nl = firstLeaf.text.indexOf('\n');
      if (nl !== -1) {
        const lineText = firstLeaf.text.slice(0, nl);
        runTx((tx) => {
          if (lineText.length > 0) {
            tx.insertText(joinTarget.path, joinTarget.offset, lineText, root);
          }
          tx.deleteText([...rightPath, 0], 0, nl + 1, root);
          commitCollapsedSelection(tx, joinTarget);
        }, `${origin}Join`);
        return true;
      }
    }

    const isEmptyPlainBlock = (el: ElementNode): boolean =>
      el.children.length > 0 &&
      el.children.every((ch) => isTextNode(ch) && ch.text.length === 0);
    if (!forward && isEmptyPlainBlock(leftBlock)) {
      let explicitDecision: boolean | undefined;
      for (const entry of editor.kit.pluginsOrdered) {
        const spec = entry.handle.spec as unknown as {
          readonly node?: { readonly type?: string };
          readonly options?: {
            readonly rules?: {
              readonly merge?: { readonly removeEmpty?: unknown };
            };
          };
          readonly rules?: {
            readonly merge?: { readonly removeEmpty?: unknown };
          };
        };
        const entryOpts = (
          entry as unknown as {
            readonly options?: {
              readonly rules?: {
                readonly merge?: { readonly removeEmpty?: unknown };
              };
            };
          }
        ).options;
        const matchesType =
          entry.handle.key === leftBlock.type ||
          spec.node?.type === leftBlock.type;
        if (!matchesType) continue;
        const rule =
          entryOpts?.rules?.merge?.removeEmpty ??
          spec.options?.rules?.merge?.removeEmpty ??
          spec.rules?.merge?.removeEmpty;
        if (typeof rule === 'boolean') {
          explicitDecision = rule;
        } else if (typeof rule === 'function') {
          const res = (
            rule as (ctx: {
              readonly editor: Editor;
              readonly node: ElementNode;
              readonly path: Path;
            }) => unknown
          )({ editor, node: leftBlock, path: leftPath });
          if (typeof res === 'boolean') explicitDecision = res;
        }
      }
      const shouldRemove =
        explicitDecision !== undefined
          ? explicitDecision
          : leftBlock.type === 'heading' || /^h[1-6]$/.test(leftBlock.type);
      if (shouldRemove) {
        const nextCaret: Point = {
          offset: 0,
          path: findFirstLeafPath(rightBlock.children, leftPath),
        };
        runTx((tx) => {
          tx.removeNodes(leftPath.slice(0, -1), leftPath.at(-1) ?? 0, 1, root);
          commitCollapsedSelection(tx, nextCaret);
        }, `${origin}RemoveEmpty`);
        return true;
      }
    }
    return false;
  };

const resetWholeRootAfterDelete: InputHandlers['resetWholeRootAfterDelete'] = (
  tx,
  root,
  params
) => {
  const valAfter = tx.getValue();
  const rootNodesAfter = root
    ? valAfter.roots && Object.hasOwn(valAfter.roots, root)
      ? valAfter.roots[root]
      : []
    : valAfter.children;
  if (rootNodesAfter.length !== 1) return { nextPt: null, reset: false };
  let reset = false;
  while (true) {
    const top = getNodeAtDoc(tx.getValue(), [0], root);
    if (
      !top ||
      !isElementNode(top) ||
      params.isVoidBlock(top) ||
      params.isTableGridNode(top) ||
      top.children.length !== 1 ||
      !isElementNode(top.children[0]) ||
      isInlineTypeName(top.children[0].type, params.isSchemaInline) ||
      params.isVoidBlock(top.children[0])
    ) {
      break;
    }
    tx.nodes.unwrap({ at: [0], ...(root ? { root } : {}) });
    reset = true;
  }
  const kept = getNodeAtDoc(tx.getValue(), [0], root);
  if (
    kept &&
    isElementNode(kept) &&
    !params.isVoidBlock(kept) &&
    !params.isTableGridNode(kept) &&
    kept.children.every((c) => isTextNode(c) && c.text.length === 0)
  ) {
    const defaultType = params.getDefaultParagraphType();
    const patch: Record<string, unknown> = {};
    if (kept.type !== defaultType) patch.type = defaultType;
    for (const k of Object.keys(kept)) {
      if (k !== 'children' && k !== 'id' && k !== 'type') {
        patch[k] = undefined;
      }
    }
    if (Object.keys(patch).length > 0) {
      tx.setNodeProps([0], patch, root);
      reset = true;
    }
    return { nextPt: { offset: 0, path: [0, 0] }, reset };
  }
  return { nextPt: null, reset };
};

export const probeDomLineStartForBackwardDelete: InputHandlers['probeDomLineStartForBackwardDelete'] =
  (ctx, pt, blockPath, softLineStartInLeaf) => {
    const domSel = ctx.getDomSel();
    if (
      !domSel?.anchorNode ||
      !domSel.focusNode ||
      !ctx.inEditable(domSel.focusNode) ||
      ctx.isForeign(domSel.focusNode)
    ) {
      return null;
    }
    const origAnchorNode = domSel.anchorNode;
    const origAnchorOffset = domSel.anchorOffset;
    const origFocusNode = domSel.focusNode;
    const origFocusOffset = domSel.focusOffset;
    let modified = false;
    let lineStartPt: Point | null = null;
    ctx.ps.suppressSelectionSync = true;
    try {
      modified = modifyDOMSelection(domSel, 'move', 'backward', 'lineboundary');
      if (
        modified &&
        domSel.focusNode &&
        ctx.inEditable(domSel.focusNode) &&
        !ctx.isForeign(domSel.focusNode)
      ) {
        const cand = ctx.fromDOMPoint(
          ctx.editable,
          ctx.getBlock,
          domSel.focusNode,
          domSel.focusOffset,
          pt.path[0]
        );
        if (
          cand &&
          cand.path.length >= blockPath.length &&
          blockPath.every((part, idx) => cand.path[idx] === part) &&
          comparePoints(cand, pt) < 0
        ) {
          lineStartPt =
            pathEquals(cand.path, pt.path) && cand.offset < softLineStartInLeaf
              ? { offset: softLineStartInLeaf, path: pt.path }
              : cand;
        }
      }
    } catch {
      // Fall through to model-level line boundary resolution.
    } finally {
      try {
        if (
          modified &&
          origAnchorNode.isConnected &&
          origFocusNode.isConnected
        ) {
          writeDOMSelectionPoints(
            domSel,
            origAnchorNode,
            origAnchorOffset,
            origFocusNode,
            origFocusOffset,
            { doc: ctx.doc }
          );
        }
      } catch {
        // Ignore selection restore failures on detached nodes.
      }
      ctx.ps.suppressSelectionSync = false;
    }
    return lineStartPt;
  };

export const isCrossCellSelection = (
  ctx: Pick<InputKeydownAdvancedContext, 'findEnclosingTableCellPath'>,
  sel: TextSelection | null
): boolean => {
  if (!sel || isCollapsedSelection(sel)) return false;
  const aCell = ctx.findEnclosingTableCellPath(sel.anchor.path);
  const fCell = ctx.findEnclosingTableCellPath(sel.focus.path);
  if (!aCell && !fCell) return false;
  return !(aCell && fCell && pathEquals(aCell, fCell));
};
export const removeInlineAndMergeSiblings = (
  { root }: Pick<InputKeydownAdvancedContext, 'root'>,
  tx: Transaction,
  enclosingPath: Path,
  inlineIdx: number,
  fallbackPt: Point,
  fallbackFirstLeaf = false
): Point => {
  tx.removeNodes(enclosingPath, inlineIdx, 1, root);
  const afterBlock = getNodeAtDoc(tx.getValue(), enclosingPath, root);
  if (afterBlock && isElementNode(afterBlock)) {
    const prevIdx = inlineIdx - 1;
    const prevSib = prevIdx >= 0 ? afterBlock.children[prevIdx] : undefined;
    const nextSib = afterBlock.children[inlineIdx];
    if (
      prevSib &&
      nextSib &&
      isTextNode(prevSib) &&
      isTextNode(nextSib) &&
      sameTextLeafMarks(prevSib, nextSib)
    ) {
      const mergeOff = prevSib.text.length;
      if (nextSib.text.length > 0) {
        tx.insertText(
          [...enclosingPath, prevIdx],
          mergeOff,
          nextSib.text,
          root
        );
      }
      tx.removeNodes(enclosingPath, inlineIdx, 1, root);
      return { offset: mergeOff, path: [...enclosingPath, prevIdx] };
    }
    if (prevSib && isTextNode(prevSib)) {
      return {
        offset: prevSib.text.length,
        path: [...enclosingPath, prevIdx],
      };
    }
    if (nextSib && isTextNode(nextSib)) {
      return { offset: 0, path: [...enclosingPath, inlineIdx] };
    }
    if (fallbackFirstLeaf) {
      return {
        offset: 0,
        path: findFirstLeafPath(afterBlock.children, enclosingPath),
      };
    }
  }
  return fallbackPt;
};

export const handleRichCharDeleteBoundary: InputHandlers['handleRichCharDeleteBoundary'] =
  (ctx, { forward, origin, parentNode, parentPath, pt }) => {
    const {
      commitCollapsedSelection,
      commitObjectNodeSelection,
      deleteTextTx,
      deleteVoidPaths,
      editor,
      hasHiddenCoverageBoundary,
      isIsolatingBlock,
      isObjectBlock,
      isReadOnlyElement,
      isSchemaInline,
      isTableCellNode,
      isTableGridNode,
      isTableRowNode,
      isVoidBlock,
      readNode,
      root,
      runTx,
      syncSelectionToDOM,
    } = ctx;
    const leafIdx = pt.path.at(-1) ?? 0;
    const leaf = readNode(pt.path);
    const step = forward ? 1 : -1;
    if (
      parentNode &&
      isInlineTypeName(parentNode.type, isSchemaInline) &&
      !isReadOnlyElement(parentNode) &&
      parentNode.children.length === 1 &&
      leaf &&
      isTextNode(leaf) &&
      leaf.text.length === 0 &&
      pt.offset === 0 &&
      parentPath.length >= 2
    ) {
      const enclosingPath = parentPath.slice(0, -1);
      const inlineIdx = parentPath.at(-1) ?? 0;
      runTx((tx: Transaction) => {
        commitCollapsedSelection(
          tx,
          removeInlineAndMergeSiblings(ctx, tx, enclosingPath, inlineIdx, {
            offset: 0,
            path: [...enclosingPath, inlineIdx],
          })
        );
      }, origin);
      syncSelectionToDOM();
      return { blockPath: parentPath, handled: true };
    }

    const deleteFromSiblings = (
      containerPath: Path,
      containerNode: ElementNode,
      fromIdx: number,
      removeEmptyInline: boolean
    ): boolean => {
      for (
        let sibIdx = fromIdx;
        forward ? sibIdx < containerNode.children.length : sibIdx >= 0;
        sibIdx += step
      ) {
        const sibPath = [...containerPath, sibIdx];
        const sib = containerNode.children[sibIdx];
        if (!sib) continue;
        if (isElementNode(sib) && isObjectBlock(sib)) {
          editor.tx(
            (tx: Transaction) => {
              commitObjectNodeSelection(tx, sibPath);
            },
            { origin, save: false }
          );
          syncSelectionToDOM();
          return true;
        }
        if (isElementNode(sib) && isVoidBlock(sib)) {
          deleteVoidPaths([sibPath], forward, origin);
          return true;
        }
        if (
          isElementNode(sib) &&
          isInlineTypeName(sib.type, isSchemaInline) &&
          isReadOnlyElement(sib)
        ) {
          runTx((tx: Transaction) => {
            commitCollapsedSelection(
              tx,
              removeInlineAndMergeSiblings(
                ctx,
                tx,
                containerPath,
                sibIdx,
                forward ? pt : { offset: 0, path: [...containerPath, sibIdx] }
              )
            );
          }, origin);
          syncSelectionToDOM();
          return true;
        }
        const targetPath = isTextNode(sib)
          ? sibPath
          : isElementNode(sib) && isInlineTypeName(sib.type, isSchemaInline)
            ? forward
              ? findFirstLeafPath(sib.children, sibPath)
              : findLastLeafPoint(sib, sibPath).path
            : null;
        if (!targetPath) return true;
        const targetLeaf = isTextNode(sib) ? sib : readNode(targetPath);
        if (
          targetLeaf &&
          isTextNode(targetLeaf) &&
          targetLeaf.text.length > 0
        ) {
          const delLen = codePointStep(
            targetLeaf.text,
            forward ? 0 : targetLeaf.text.length,
            forward
          );
          const delOff = forward ? 0 : targetLeaf.text.length - delLen;
          deleteTextTx(
            targetPath,
            delOff,
            delLen,
            forward ? pt : { offset: delOff, path: targetPath },
            origin,
            true
          );
          return true;
        }
        if (removeEmptyInline && isElementNode(sib)) {
          runTx((tx: Transaction) => {
            tx.removeNodes(containerPath, sibIdx, 1, root);
            commitCollapsedSelection(
              tx,
              forward ? pt : { offset: 0, path: [...containerPath, sibIdx] }
            );
          }, origin);
          return true;
        }
      }
      return false;
    };

    if (
      parentNode &&
      deleteFromSiblings(parentPath, parentNode, leafIdx + step, true)
    ) {
      return { blockPath: parentPath, handled: true };
    }

    let blockPath = parentPath;
    if (parentNode && isInlineTypeName(parentNode.type, isSchemaInline)) {
      const enclosingPath = parentPath.slice(0, -1);
      const enclosingBlock = readNode(enclosingPath);
      if (
        enclosingBlock &&
        isElementNode(enclosingBlock) &&
        deleteFromSiblings(
          enclosingPath,
          enclosingBlock,
          (parentPath.at(-1) ?? 0) + step,
          false
        )
      ) {
        return { blockPath: enclosingPath, handled: true };
      }
      blockPath = enclosingPath;
    }

    const startBlockNode = readNode(blockPath);
    if (isTableCellNode(startBlockNode)) return { blockPath, handled: true };
    if (isObjectBlock(startBlockNode)) {
      if (!forward) {
        editor.tx(
          (tx: Transaction) => {
            commitObjectNodeSelection(tx, blockPath);
          },
          { origin, save: false }
        );
        syncSelectionToDOM();
      }
      return { blockPath, handled: true };
    }
    if (!forward) {
      if (
        startBlockNode &&
        isElementNode(startBlockNode) &&
        (startBlockNode.type === 'heading' ||
          /^h[1-6]$/.test(startBlockNode.type) ||
          startBlockNode.type === 'blockquote' ||
          startBlockNode.type === 'callout' ||
          startBlockNode.type === 'todo' ||
          startBlockNode.type === 'check_list_item' ||
          Boolean(startBlockNode.listStyleType))
      ) {
        runTx((tx: Transaction) => {
          tx.setNodeProps(
            blockPath,
            {
              ...(startBlockNode.checked !== undefined
                ? { checked: undefined }
                : {}),
              ...(startBlockNode.level !== undefined
                ? { level: undefined }
                : {}),
              ...(startBlockNode.listStyleType !== undefined
                ? { listStyleType: undefined }
                : {}),
              type: 'paragraph',
            },
            root
          );
          commitCollapsedSelection(tx, pt);
        }, 'input:resetBlock');
        return { blockPath, handled: true };
      }
      while (blockPath.length > 1 && (blockPath.at(-1) ?? 0) === 0) {
        const upPath = blockPath.slice(0, -1);
        const upNode = readNode(upPath);
        if (
          isTableCellNode(upNode) ||
          isTableRowNode(upNode) ||
          isTableGridNode(upNode) ||
          isIsolatingBlock(upNode) ||
          hasHiddenCoverageBoundary(upPath)
        ) {
          return { blockPath, handled: true };
        }
        blockPath = upPath;
      }
    } else {
      while (blockPath.length > 1) {
        const upPath = blockPath.slice(0, -1);
        const upNode = readNode(upPath);
        if (!upNode || !isElementNode(upNode)) break;
        if ((blockPath.at(-1) ?? 0) < upNode.children.length - 1) break;
        if (
          isTableCellNode(upNode) ||
          isTableRowNode(upNode) ||
          isTableGridNode(upNode) ||
          isIsolatingBlock(upNode) ||
          hasHiddenCoverageBoundary(upPath)
        ) {
          return { blockPath, handled: true };
        }
        blockPath = upPath;
      }
    }
    return { blockPath, handled: false };
  };

export const deleteRangeTxRich: InputHandlers['deleteRangeTxRich'] = (
  ctx,
  sel,
  origin
) => {
  const {
    cleanupEmptiedLeaf,
    commitCollapsedSelection,
    deleteSelectionInTx,
    getDefaultParagraphType,
    isReadOnlyElement,
    isSchemaInline,
    isTableGridNode,
    isVoidBlock,
    root,
    runTx,
    setCachedDomSel,
    syncSelectionToDOM,
  } = ctx;
  const wasCrossCell = isCrossCellSelection(ctx, sel);
  runTx((tx: Transaction) => {
    const valBefore = tx.getValue();
    const rootNodesBefore = root
      ? valBefore.roots && Object.hasOwn(valBefore.roots, root)
        ? valBefore.roots[root]
        : []
      : valBefore.children;
    let wasWholeRoot = false;
    if (rootNodesBefore.length > 0) {
      const firstTop = rootNodesBefore[0];
      if (
        isElementNode(firstTop) &&
        !isVoidBlock(firstTop) &&
        !isTableGridNode(firstTop)
      ) {
        const [fromPt, toPt] =
          comparePoints(sel.anchor, sel.focus) <= 0
            ? [sel.anchor, sel.focus]
            : [sel.focus, sel.anchor];
        const firstPath = findFirstLeafPath(firstTop.children, [0]);
        const lastTopIdx = rootNodesBefore.length - 1;
        const lastPt = findLastLeafPoint(rootNodesBefore[lastTopIdx], [
          lastTopIdx,
        ]);
        if (
          pathEquals(fromPt.path, firstPath) &&
          fromPt.offset === 0 &&
          pathEquals(toPt.path, lastPt.path) &&
          toPt.offset >= lastPt.offset
        ) {
          wasWholeRoot = true;
        }
      }
    }
    let nextPt = deleteSelectionInTx(tx, sel);
    if (origin === 'clipboard:cut' || origin === 'input:deleteByCut') {
      const parentPath = nextPt.path.slice(0, -1);
      const parentNode = getNodeAtDoc(tx.getValue(), parentPath, root);
      if (
        parentNode &&
        isElementNode(parentNode) &&
        isInlineTypeName(parentNode.type, isSchemaInline) &&
        !isVoidBlock(parentNode) &&
        !isReadOnlyElement(parentNode) &&
        parentPath.length >= 2 &&
        parentNode.children.every((c) => isTextNode(c) && c.text.length === 0)
      ) {
        nextPt = removeInlineAndMergeSiblings(
          ctx,
          tx,
          parentPath.slice(0, -1),
          parentPath.at(-1) ?? 0,
          nextPt,
          true
        );
      }
    }
    const cleaned = cleanupEmptiedLeaf(tx, nextPt.path);
    if (cleaned) nextPt = cleaned.point;
    let resetWholeRootBlock = false;
    if (wasWholeRoot) {
      const res = resetWholeRootAfterDelete(tx, root, {
        getDefaultParagraphType,
        isSchemaInline,
        isTableGridNode,
        isVoidBlock,
      });
      if (res) {
        resetWholeRootBlock = res.reset;
        const { nextPt: resetNextPt } = res;
        if (resetNextPt) nextPt = resetNextPt;
      }
    }
    commitCollapsedSelection(tx, nextPt);
    if (
      cleaned?.marks &&
      !(wasWholeRoot && (rootNodesBefore.length > 1 || resetWholeRootBlock))
    ) {
      tx.setStoredMarks(cleaned.marks);
    }
  }, origin);
  if (wasCrossCell) {
    setCachedDomSel(null, 0, null, 0);
    syncSelectionToDOM(undefined, true);
  }
};

export const deleteVoidPathsRich: InputHandlers['deleteVoidPathsRich'] = (
  ctx,
  paths,
  forward,
  origin
) => {
  const {
    commitCollapsedSelection,
    editor,
    getDefaultParagraphType,
    isSchemaInline,
    readNode,
    root,
    runTx,
  } = ctx;
  const rawValid = paths
    .filter((p) => p.length > 0 && readNode(p) !== null)
    .sort((a, b) => {
      const len = Math.min(a.length, b.length);
      for (let i = 0; i < len; i += 1) {
        if (a[i] !== b[i]) return a[i] - b[i];
      }
      return a.length - b.length;
    });
  const deduped: Path[] = [];
  for (const p of rawValid) {
    const prev = deduped.at(-1);
    if (
      prev &&
      prev.length <= p.length &&
      prev.every((seg, i) => p[i] === seg)
    ) {
      continue;
    }
    deduped.push(p);
  }
  const validPaths = deduped.reverse();
  if (validPaths.length === 0) return false;
  const removedWereBlocks = new Map<string, boolean>();
  const affectedParentPaths: Path[] = [];
  const seenParents = new Set<string>();
  for (const p of validPaths) {
    const node = readNode(p);
    const pParent = p.slice(0, -1);
    const pKey = pParent.join(',');
    if (!seenParents.has(pKey)) {
      seenParents.add(pKey);
      affectedParentPaths.push(pParent);
    }
    if (
      node &&
      isElementNode(node) &&
      !isInlineTypeName(node.type, isSchemaInline)
    ) {
      removedWereBlocks.set(pKey, true);
    }
  }
  const defaultParaType = getDefaultParagraphType();
  const committed = runTx((tx) => {
    let lastParentPath: Path = [];
    let lastIdx = 0;
    for (const p of validPaths) {
      const parentPath = p.slice(0, -1);
      const idx = p.at(-1) ?? 0;
      tx.removeNodes(parentPath, idx, 1, root);
      lastParentPath = parentPath;
      lastIdx = idx;
    }
    const val = tx.getValue();
    const rootNodes = root
      ? val.roots && Object.hasOwn(val.roots, root)
        ? val.roots[root]
        : []
      : val.children;
    if (lastParentPath.length === 0) {
      if (rootNodes.length === 0) {
        if ((editor.kit.hookMask & 4) === 0) {
          tx.insertNodes(
            [],
            0,
            [{ children: [{ text: '' }], type: defaultParaType }],
            root
          );
        }
        commitCollapsedSelection(tx, { offset: 0, path: [0, 0] });
      } else if (!forward && lastIdx > 0) {
        const prevIdx = Math.min(lastIdx - 1, rootNodes.length - 1);
        commitCollapsedSelection(
          tx,
          findLastLeafPoint(rootNodes[prevIdx], [prevIdx])
        );
      } else {
        const nextIdx = Math.min(lastIdx, rootNodes.length - 1);
        const nextBlock = rootNodes[nextIdx];
        commitCollapsedSelection(tx, {
          offset: 0,
          path: isElementNode(nextBlock)
            ? findFirstLeafPath(nextBlock.children, [nextIdx])
            : [nextIdx],
        });
      }
      return;
    }
    for (const affParent of affectedParentPaths) {
      if (affParent.length === 0) continue;
      const containerNode = getNodeAtDoc(tx.getValue(), affParent, root);
      if (
        containerNode &&
        isElementNode(containerNode) &&
        containerNode.children.length === 0
      ) {
        tx.insertNodes(
          affParent,
          0,
          removedWereBlocks.get(affParent.join(',')) === true
            ? [{ children: [{ text: '' }], type: defaultParaType }]
            : [{ text: '' }],
          root
        );
      }
    }
    const parentAfter = getNodeAtDoc(tx.getValue(), lastParentPath, root);
    if (parentAfter && isElementNode(parentAfter)) {
      const deletedInline =
        removedWereBlocks.get(lastParentPath.join(',')) !== true;
      if (
        deletedInline &&
        lastIdx > 0 &&
        lastIdx < parentAfter.children.length
      ) {
        const prevSib = parentAfter.children[lastIdx - 1];
        const nextSib = parentAfter.children[lastIdx];
        if (
          isTextNode(prevSib) &&
          isTextNode(nextSib) &&
          sameTextLeafMarks(prevSib, nextSib)
        ) {
          const joinOffset = prevSib.text.length;
          if (nextSib.text.length > 0) {
            tx.insertText(
              [...lastParentPath, lastIdx - 1],
              joinOffset,
              nextSib.text,
              root
            );
          }
          tx.removeNodes(lastParentPath, lastIdx, 1, root);
          commitCollapsedSelection(tx, {
            offset: joinOffset,
            path: [...lastParentPath, lastIdx - 1],
          });
          return;
        }
      }
      if (
        !forward &&
        lastIdx > 0 &&
        lastIdx - 1 < parentAfter.children.length
      ) {
        const prevIdx = lastIdx - 1;
        commitCollapsedSelection(
          tx,
          findLastLeafPoint(parentAfter.children[prevIdx], [
            ...lastParentPath,
            prevIdx,
          ])
        );
      } else if (lastIdx < parentAfter.children.length) {
        const atSib = parentAfter.children[lastIdx];
        commitCollapsedSelection(
          tx,
          isTextNode(atSib)
            ? { offset: 0, path: [...lastParentPath, lastIdx] }
            : {
                offset: 0,
                path: findFirstLeafPath(atSib.children, [
                  ...lastParentPath,
                  lastIdx,
                ]),
              }
        );
      } else if (parentAfter.children.length > 0) {
        const prevIdx = parentAfter.children.length - 1;
        commitCollapsedSelection(
          tx,
          findLastLeafPoint(parentAfter.children[prevIdx], [
            ...lastParentPath,
            prevIdx,
          ])
        );
      }
    }
  }, origin);
  return committed !== null;
};

export const handleBeforeInputWordLineDeleteRich: InputHandlers['handleBeforeInputWordLineDeleteRich'] =
  (
    ctx,
    event,
    inputType,
    activeSel,
    isRange,
    beforeInputTargetRange,
    runWithDeleteMw,
    deleteLineForwardAt,
    handleLineBackwardDelete
  ) => {
    const {
      deleteRangeTx,
      deleteTextTx,
      editor,
      getActiveTextPoint,
      markBeforeInputHandled,
      readNode,
      resolveBlockPathForPoint,
      root,
    } = ctx;
    // native-override: execute rich word/line deletion through model transaction instead of DOM
    event.preventDefault();
    const origin = `input:${inputType}`;
    const isForward =
      inputType === 'deleteWordForward' ||
      inputType === 'deleteSoftLineForward' ||
      inputType === 'deleteHardLineForward';
    const isLineForward =
      inputType === 'deleteSoftLineForward' ||
      inputType === 'deleteHardLineForward';
    const isLineBackward =
      inputType === 'deleteSoftLineBackward' ||
      inputType === 'deleteHardLineBackward';
    const runDefault = () => {
      if (isRange && activeSel) {
        deleteRangeTx(activeSel, origin);
        return;
      }
      if (inputType === 'deleteByCut') return;
      const target = deletionTarget(
        beforeInputTargetRange,
        inputType,
        readNode
      );
      if (target) {
        const [from, to] = orderedSelectionPoints(target);
        if (pathEquals(from.path, to.path)) {
          deleteTextTx(
            from.path,
            from.offset,
            to.offset - from.offset,
            from,
            origin,
            inputType === 'deleteWordBackward'
          );
          return;
        } else if (
          pathEquals(
            resolveBlockPathForPoint(from),
            resolveBlockPathForPoint(to)
          )
        ) {
          const hasNewline = (nodes: readonly Descendant[]): boolean =>
            nodes.some((n) =>
              isTextNode(n) ? n.text.includes('\n') : hasNewline(n.children)
            );
          if (
            !isLineBackward ||
            !hasNewline(
              extractSlice(editor.read.children(root), from, to).fragment
            )
          ) {
            deleteRangeTx(target, origin);
            return;
          }
        }
      }
      const pt = getActiveTextPoint();
      if (!pt) return;
      if (isForward) {
        if (isLineForward) {
          deleteLineForwardAt(pt, origin, true);
          return;
        }
        const leaf = readNode(pt.path);
        if (!leaf || !isTextNode(leaf) || pt.offset >= leaf.text.length) return;
        const endOff = wordDeleteOffset(leaf.text, pt.offset, true);
        if (endOff > pt.offset) {
          deleteTextTx(
            pt.path,
            pt.offset,
            endOff - pt.offset,
            pt,
            origin,
            false
          );
        }
        return;
      }
      if (isLineBackward) {
        handleLineBackwardDelete(origin, activeSel, isRange);
        return;
      }
      const leaf = readNode(pt.path);
      if (!leaf || !isTextNode(leaf) || pt.offset <= 0) return;
      const startOff = wordDeleteOffset(leaf.text, pt.offset, false);
      if (pt.offset > startOff) {
        deleteTextTx(
          pt.path,
          startOff,
          pt.offset - startOff,
          { offset: startOff, path: pt.path },
          origin,
          inputType === 'deleteWordBackward'
        );
      }
    };
    markBeforeInputHandled();
    if (inputType !== 'deleteByCut') {
      runWithDeleteMw(
        isForward ? 'forward' : 'backward',
        isLineForward || isLineBackward ? 'line' : 'word',
        origin,
        false,
        runDefault
      );
    } else {
      runDefault();
    }
  };
