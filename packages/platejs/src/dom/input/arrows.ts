import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
  pathEquals,
  type Point,
} from '../../core';
import {
  nextSiblingPath,
  comparePoints,
  findFirstLeafPath,
  findLastLeafPoint,
  isInlineTypeName,
} from '../input-helpers';
import { toDOMPoint } from '../reconciler';
import { getCaretViewportRect } from '../selection-writes';
import type { InputHandlers, RichSetRootArrowCtx } from './handler-types';
import type { InputKeydownAdvancedContext } from './keyboard-types';

export function isCaptionElementVisible(
  doc: Document,
  editable: HTMLElement,
  captionEl: HTMLElement | null,
  stopAt: HTMLElement | null
): boolean {
  if (!captionEl || !captionEl.isConnected) return false;
  const win = doc.defaultView;
  let cur: HTMLElement | null = captionEl;
  while (cur && cur !== stopAt && cur !== editable) {
    if (cur.hidden || cur.hasAttribute('hidden')) return false;
    if (typeof win?.getComputedStyle === 'function') {
      const cs = win.getComputedStyle(cur);
      if (
        cs.display === 'none' ||
        cs.visibility === 'hidden' ||
        cs.contentVisibility === 'hidden'
      ) {
        return false;
      }
    }
    cur = cur.parentElement;
  }
  if (typeof win?.getComputedStyle === 'function') {
    const cs = win.getComputedStyle(captionEl);
    if (cs.position !== 'fixed') {
      const rect = captionEl.getBoundingClientRect?.();
      if (rect && rect.width === 0 && rect.height === 0) {
        const hostRect = (stopAt ?? editable).getBoundingClientRect?.();
        if (hostRect && (hostRect.width > 0 || hostRect.height > 0)) {
          return false;
        }
      }
    }
  }
  return true;
}

export function handleSetRootMemberArrow(
  ctx: RichSetRootArrowCtx,
  event: KeyboardEvent
): boolean {
  const domSel = ctx.getDomSel();
  const hintIdx = ctx.getSelectionHintIdx();
  const liveAnchor =
    domSel?.anchorNode &&
    ctx.inEditable(domSel.anchorNode) &&
    !ctx.isForeign(domSel.anchorNode)
      ? ctx.fromDOMPoint(
          ctx.editable,
          ctx.getBlock,
          domSel.anchorNode,
          domSel.anchorOffset,
          hintIdx
        )
      : (ctx.getActiveSelection()?.anchor ?? null);
  const liveFocus =
    domSel?.focusNode &&
    ctx.inEditable(domSel.focusNode) &&
    !ctx.isForeign(domSel.focusNode)
      ? ctx.fromDOMPoint(
          ctx.editable,
          ctx.getBlock,
          domSel.focusNode,
          domSel.focusOffset,
          liveAnchor?.path[0] ?? hintIdx
        )
      : (ctx.getActiveSelection()?.focus ?? null);
  if (!liveAnchor || !liveFocus) return false;
  const memberIdx = liveAnchor.path[0];
  const memberStart = ctx.getMemberEdgePoint(memberIdx, false);
  const memberEnd = ctx.getMemberEdgePoint(memberIdx, true);
  const collapsed = comparePoints(liveAnchor, liveFocus) === 0;
  const isBackwardKey =
    event.key === 'ArrowUp' ||
    event.key === 'ArrowLeft' ||
    event.key === 'PageUp';
  const isForwardKey =
    event.key === 'ArrowDown' ||
    event.key === 'ArrowRight' ||
    event.key === 'PageDown';
  if (
    memberStart &&
    isBackwardKey &&
    comparePoints(liveFocus, memberStart) <= 0 &&
    (event.shiftKey || collapsed)
  ) {
    // native-override: clamp backward arrow navigation at isolated member start boundary
    event.preventDefault();
    ctx.ps.pendingKeyNavClamp = null;
    return true;
  }
  if (
    memberEnd &&
    isForwardKey &&
    comparePoints(liveFocus, memberEnd) >= 0 &&
    (event.shiftKey || collapsed)
  ) {
    // native-override: clamp forward arrow navigation at isolated member end boundary
    event.preventDefault();
    ctx.ps.pendingKeyNavClamp = null;
    return true;
  }
  ctx.ps.pendingKeyNavClamp = {
    anchor: liveAnchor,
    memberIdx,
    shiftKey: event.shiftKey,
  };
  return false;
}

export function handleRichShiftArrowKeyDown(
  ctx: InputKeydownAdvancedContext,
  event: KeyboardEvent,
  sel: { readonly anchor: Point; readonly focus: Point }
): { readonly handled: boolean; readonly nextFocus: Point | null } {
  const {
    doc,
    editor,
    findEnclosingVoidPath,
    getBlock,
    isPathInsideHiddenSkipBoundary,
    isSchemaInline,
    isSetRoot,
    isVoidBlock,
    readNode,
    resolveBlockPathForPoint,
    root,
    slotView,
  } = ctx;
  const isVertical = event.key === 'ArrowUp' || event.key === 'ArrowDown';
  const isForward = event.key === 'ArrowRight' || event.key === 'ArrowDown';
  const { focus } = sel;
  const leaf = readNode(focus.path);
  const parentPath = focus.path.slice(0, -1);
  const leafIdx = focus.path.at(-1) ?? 0;
  const parentNode = readNode(parentPath);
  let nextFocus: Point | null = null;
  const focusVoidPath = findEnclosingVoidPath(focus.path);
  if (focusVoidPath && focusVoidPath.length === 1 && !isSetRoot()) {
    const adjBlockIdx = focusVoidPath[0] + (isForward ? 1 : -1);
    const adjBlock = adjBlockIdx >= 0 ? getBlock(adjBlockIdx) : null;
    if (adjBlock) {
      nextFocus = isForward
        ? {
            offset: 0,
            path: isElementNode(adjBlock)
              ? findFirstLeafPath(adjBlock.children, [adjBlockIdx])
              : [adjBlockIdx],
          }
        : findLastLeafPoint(adjBlock, [adjBlockIdx]);
    }
  } else if (focusVoidPath && focusVoidPath.length > 1) {
    if (!isVertical) {
      const voidParentPath = focusVoidPath.slice(0, -1);
      const voidIdx = focusVoidPath.at(-1) ?? 0;
      const voidParentNode = readNode(voidParentPath);
      if (voidParentNode && isElementNode(voidParentNode)) {
        const adjIdx = voidIdx + (isForward ? 1 : -1);
        if (adjIdx >= 0 && adjIdx < voidParentNode.children.length) {
          const adjChild = voidParentNode.children[adjIdx];
          if (isTextNode(adjChild)) {
            nextFocus = {
              offset: isForward ? 0 : adjChild.text.length,
              path: [...voidParentPath, adjIdx],
            };
          } else if (isElementNode(adjChild)) {
            nextFocus =
              !isForward && !isVoidBlock(adjChild)
                ? findLastLeafPoint(adjChild, [...voidParentPath, adjIdx])
                : {
                    offset: 0,
                    path: findFirstLeafPath(adjChild.children, [
                      ...voidParentPath,
                      adjIdx,
                    ]),
                  };
          }
        } else if (voidParentPath.length === 1 && !isSetRoot()) {
          const adjBlockIdx = voidParentPath[0] + (isForward ? 1 : -1);
          const adjBlock = adjBlockIdx >= 0 ? getBlock(adjBlockIdx) : null;
          if (adjBlock) {
            nextFocus = isForward
              ? {
                  offset: 0,
                  path: isElementNode(adjBlock)
                    ? findFirstLeafPath(adjBlock.children, [adjBlockIdx])
                    : [adjBlockIdx],
                }
              : findLastLeafPoint(adjBlock, [adjBlockIdx]);
          }
        }
      }
    } else if (!isSetRoot()) {
      const adjBlockIdx = focusVoidPath[0] + (isForward ? 1 : -1);
      const adjBlock = adjBlockIdx >= 0 ? getBlock(adjBlockIdx) : null;
      if (adjBlock) {
        nextFocus = isForward
          ? {
              offset: 0,
              path: isElementNode(adjBlock)
                ? findFirstLeafPath(adjBlock.children, [adjBlockIdx])
                : [adjBlockIdx],
            }
          : findLastLeafPoint(adjBlock, [adjBlockIdx]);
      }
    }
  } else if (
    !isVertical &&
    leaf &&
    isTextNode(leaf) &&
    parentNode &&
    isElementNode(parentNode)
  ) {
    const atEdge = isForward
      ? focus.offset >= leaf.text.length
      : focus.offset <= 0;
    if (atEdge) {
      const adjIdx = leafIdx + (isForward ? 1 : -1);
      const adjSib = parentNode.children[adjIdx];
      if (adjSib && isElementNode(adjSib) && isVoidBlock(adjSib)) {
        nextFocus = {
          offset: 0,
          path: findFirstLeafPath(adjSib.children, [...parentPath, adjIdx]),
        };
      } else if (
        !isSetRoot() &&
        ((isForward && leafIdx === parentNode.children.length - 1) ||
          (!isForward && leafIdx === 0))
      ) {
        const blockIdx = focus.path[0] ?? 0;
        const adjBlockIdx = blockIdx + (isForward ? 1 : -1);
        const adjBlock = adjBlockIdx >= 0 ? getBlock(adjBlockIdx) : null;
        if (
          adjBlock &&
          isElementNode(adjBlock) &&
          isVoidBlock(adjBlock) &&
          !isInlineTypeName(adjBlock.type, isSchemaInline)
        ) {
          nextFocus = {
            offset: 0,
            path: findFirstLeafPath(adjBlock.children, [adjBlockIdx]),
          };
        }
      }
    }
  } else if (isVertical && !isSetRoot()) {
    const blockIdx = focus.path[0] ?? 0;
    const curBlock = getBlock(blockIdx);
    const adjBlockIdx = blockIdx + (isForward ? 1 : -1);
    const adjBlock = adjBlockIdx >= 0 ? getBlock(adjBlockIdx) : null;
    if (
      curBlock &&
      isElementNode(curBlock) &&
      adjBlock &&
      isElementNode(adjBlock) &&
      isVoidBlock(adjBlock) &&
      !isInlineTypeName(adjBlock.type, isSchemaInline)
    ) {
      const edgePt: Point = isForward
        ? findLastLeafPoint(curBlock, [blockIdx])
        : {
            offset: 0,
            path: findFirstLeafPath(curBlock.children, [blockIdx]),
          };
      let shouldEnterVoid = comparePoints(focus, edgePt) === 0;
      if (!shouldEnterVoid) {
        const focusDom = toDOMPoint(slotView, focus, null, getBlock);
        const edgeDom = toDOMPoint(slotView, edgePt, null, getBlock);
        if (!focusDom || !edgeDom) {
          shouldEnterVoid = true;
        } else {
          const focusRange = doc.createRange();
          focusRange.setStart(focusDom[0], focusDom[1]);
          focusRange.collapse(true);
          const focusRect =
            focusRange.getClientRects()[0] ??
            focusRange.getBoundingClientRect();
          const edgeRange = doc.createRange();
          edgeRange.setStart(edgeDom[0], edgeDom[1]);
          edgeRange.collapse(true);
          const edgeRect =
            edgeRange.getClientRects()[0] ?? edgeRange.getBoundingClientRect();
          if (
            !focusRect ||
            !edgeRect ||
            (focusRect.height === 0 && focusRect.width === 0) ||
            (edgeRect.height === 0 && edgeRect.width === 0)
          ) {
            shouldEnterVoid = true;
          } else {
            const tol = Math.max(4, (focusRect.height || 16) * 0.6);
            shouldEnterVoid = isForward
              ? Math.abs(focusRect.bottom - edgeRect.bottom) <= tol
              : Math.abs(focusRect.top - edgeRect.top) <= tol;
          }
        }
      }
      if (shouldEnterVoid) {
        nextFocus = {
          offset: 0,
          path: findFirstLeafPath(adjBlock.children, [adjBlockIdx]),
        };
      }
    }
  }
  if (!nextFocus && !isSetRoot()) {
    const rootChildren = editor.read.children(root);
    const readChildrenAt = (parentP: Path): readonly Descendant[] | null => {
      let list: readonly Descendant[] = rootChildren;
      for (const idx of parentP) {
        const child = list[idx];
        if (!child || !isElementNode(child)) return null;
        list = child.children;
      }
      return list;
    };
    const descendLeaf = (
      startNode: Descendant,
      startPath: Path,
      forward: boolean
    ): { readonly length: number; readonly path: Path } | null => {
      let cur: Descendant = startNode;
      const p = [...startPath];
      while (isElementNode(cur)) {
        if (cur.children.length === 0) return null;
        const idx = forward ? 0 : cur.children.length - 1;
        p.push(idx);
        cur = cur.children[idx];
      }
      return isTextNode(cur) ? { length: cur.text.length, path: p } : null;
    };
    const stepLeaf = (
      fromPath: Path,
      stepDir: 1 | -1
    ): { readonly length: number; readonly path: Path } | null => {
      for (let d = fromPath.length - 1; d >= 0; d -= 1) {
        const parentP = fromPath.slice(0, d);
        const siblings = readChildrenAt(parentP);
        if (!siblings) continue;
        for (
          let idx = fromPath[d] + stepDir;
          idx >= 0 && idx < siblings.length;
          idx += stepDir
        ) {
          const hit = descendLeaf(
            siblings[idx],
            [...parentP, idx],
            stepDir > 0
          );
          if (hit) return hit;
        }
      }
      return null;
    };
    if (leaf && isTextNode(leaf)) {
      const atHorizEdge =
        !isVertical &&
        (isForward ? focus.offset >= leaf.text.length : focus.offset <= 0);
      if (atHorizEdge || isVertical) {
        const stepDir: 1 | -1 = isForward ? 1 : -1;
        let cand = stepLeaf(focus.path, stepDir);
        if (isVertical) {
          const curBlockPath = resolveBlockPathForPoint(focus);
          while (
            cand &&
            pathEquals(
              resolveBlockPathForPoint({ offset: 0, path: cand.path }),
              curBlockPath
            )
          ) {
            cand = stepLeaf(cand.path, stepDir);
          }
        }
        if (cand && isPathInsideHiddenSkipBoundary(cand.path)) {
          while (cand && isPathInsideHiddenSkipBoundary(cand.path)) {
            cand = stepLeaf(cand.path, stepDir);
          }
          if (cand) {
            nextFocus = {
              offset: isVertical
                ? isForward
                  ? 0
                  : cand.length
                : isForward
                  ? Math.min(1, cand.length)
                  : Math.max(0, cand.length - 1),
              path: cand.path,
            };
          } else {
            // native-override: stop horizontal selection expansion cleanly at document boundary without native leak
            event.preventDefault();
            return { handled: true, nextFocus: null };
          }
        }
      }
    }
  }
  return { handled: false, nextFocus };
}

export function handleRichArrowKeyDown(
  ctx: InputKeydownAdvancedContext,
  event: KeyboardEvent,
  stepCollapsedGrapheme: (
    pt: Point,
    isForward: boolean
  ) => { readonly handledBoundary: boolean; readonly nextPt: Point | null }
): boolean {
  const {
    commitCollapsedSelection,
    commitObjectNodeSelection,
    doc,
    editable,
    editor,
    findEnclosingVoidPath,
    getActiveSelection,
    getBlock,
    isObjectBlock,
    isSchemaInline,
    isSetRoot,
    isVoidBlock,
    readNode,
    resolveBlockPathForPoint,
    root,
    scheduleCaretReveal,
    slotView,
    syncSelectionToDOM,
  } = ctx;

  const isCollapsed = (sel: {
    readonly anchor: Point;
    readonly focus: Point;
  }) =>
    pathEquals(sel.anchor.path, sel.focus.path) &&
    sel.anchor.offset === sel.focus.offset;

  const findEnclosingObjectBlockPath = (path: Path): Path | null => {
    for (let len = 1; len <= path.length; len += 1) {
      const prefix = path.slice(0, len);
      if (isObjectBlock(readNode(prefix))) return prefix;
    }
    return null;
  };
  const getObjectBlockTextLength = (node: Descendant): number => {
    if (isTextNode(node)) return node.text.length;
    let total = 0;
    for (const ch of node.children) total += getObjectBlockTextLength(ch);
    return total;
  };
  const findElementDomForPath = (path: Path): HTMLElement | null => {
    if (path.length === 0) return null;
    const blockEl = slotView.getBlockElement(path[0]);
    if (!blockEl || path.length === 1) return blockEl;
    const node = readNode(path);
    const key = node ? editor.read.key(node, root) : null;
    if (key !== null) {
      const keyStr = String(key);
      const found = blockEl.querySelector<HTMLElement>(
        `[data-widget-key="${keyStr}"], [data-editor-node-key="${keyStr}"], [data-node-key="${keyStr}"]`
      );
      if (found) return found;
    }
    return blockEl;
  };
  const hasEnterableCaption = (
    blockPath: Path,
    blockNode: ElementNode
  ): boolean => {
    const blockEl = findElementDomForPath(blockPath);
    if (!blockEl) return getObjectBlockTextLength(blockNode) > 0;
    const captionEl =
      blockEl.querySelector<HTMLElement>('figcaption') ??
      blockEl.querySelector<HTMLElement>('[data-widget-content="true"]');
    if (!captionEl) return false;
    return isCaptionElementVisible(doc, editable, captionEl, blockEl);
  };
  const isBlockElementRtl = (el: HTMLElement | null): boolean => {
    if (!el) return false;
    const win = doc.defaultView;
    return typeof win?.getComputedStyle === 'function'
      ? win.getComputedStyle(el).direction === 'rtl'
      : false;
  };

  const rawNodeSel = editor.read.selection();
  if (rawNodeSel?.kind === 'node' && rawNodeSel.paths.length > 0) {
    const rawNodeRoot =
      'root' in rawNodeSel && typeof rawNodeSel.root === 'string'
        ? rawNodeSel.root === 'main'
          ? undefined
          : rawNodeSel.root
        : undefined;
    if (rawNodeRoot === root) {
      const objPath = rawNodeSel.paths[0];
      const objNode = readNode(objPath);
      if (objNode && isElementNode(objNode) && isObjectBlock(objNode)) {
        const isObjRtl = isBlockElementRtl(
          findElementDomForPath(objPath) ?? editable
        );
        const isBackward =
          event.key === 'ArrowUp' ||
          (isObjRtl ? event.key === 'ArrowRight' : event.key === 'ArrowLeft');
        if (!isBackward && hasEnterableCaption(objPath, objNode)) {
          const capStart: Point = {
            offset: 0,
            path: findFirstLeafPath(objNode.children, objPath),
          };
          // native-override: forward arrow from selected object enters editable caption instead of skipping node
          event.preventDefault();
          editor.tx(
            (tx) => {
              commitCollapsedSelection(tx, capStart);
            },
            { origin: 'input:arrowIntoCaption', save: false }
          );
          syncSelectionToDOM();
          return true;
        }
        const parentPath = objPath.slice(0, -1);
        const curIdx = objPath.at(-1) ?? 0;
        const adjIdx = curIdx + (isBackward ? -1 : 1);
        const adjPath: Path = [...parentPath, adjIdx];
        const adjNode = adjIdx >= 0 ? readNode(adjPath) : null;
        if (adjNode) {
          // native-override: arrow key from selected object moves selection to adjacent sibling block in model
          event.preventDefault();
          editor.tx(
            (tx) => {
              if (adjNode && isElementNode(adjNode) && isObjectBlock(adjNode)) {
                if (isBackward && hasEnterableCaption(adjPath, adjNode)) {
                  commitCollapsedSelection(
                    tx,
                    findLastLeafPoint(adjNode, adjPath)
                  );
                } else {
                  commitObjectNodeSelection(tx, adjPath);
                }
              } else if (isBackward) {
                commitCollapsedSelection(
                  tx,
                  findLastLeafPoint(adjNode, adjPath)
                );
              } else {
                commitCollapsedSelection(tx, {
                  offset: 0,
                  path: isElementNode(adjNode)
                    ? findFirstLeafPath(adjNode.children, adjPath)
                    : adjPath,
                });
              }
            },
            { origin: 'input:arrowOutOfObject', save: false }
          );
          syncSelectionToDOM();
          return true;
        }
        // native-override: keep object node selected at root edge when no adjacent sibling exists
        event.preventDefault();
        return true;
      }
    }
  }

  const sel = getActiveSelection();
  if (sel) {
    if (
      isCollapsed(sel) &&
      (event.key === 'ArrowRight' || event.key === 'ArrowDown') &&
      editable.hasAttribute('data-editor-owner-root')
    ) {
      const rootChildren = editor.read.children(root);
      const lastIdx = rootChildren.length - 1;
      const lastPt =
        lastIdx >= 0
          ? findLastLeafPoint(rootChildren[lastIdx], [lastIdx])
          : null;
      let atTrailingEnd = Boolean(
        lastPt && comparePoints(sel.anchor, lastPt) >= 0
      );
      if (
        !atTrailingEnd &&
        event.key === 'ArrowDown' &&
        lastPt &&
        sel.anchor.path[0] === lastIdx
      ) {
        const leaf = readNode(sel.anchor.path);
        if (
          !leaf ||
          !isTextNode(leaf) ||
          !leaf.text.slice(sel.anchor.offset).includes('\n')
        ) {
          atTrailingEnd = true;
        }
      }
      if (atTrailingEnd) {
        const ownerEditable =
          editable.parentElement?.closest<HTMLElement>(
            '[data-editor="true"]'
          ) ?? null;
        let hasFollowingEditable = false;
        if (ownerEditable) {
          let topChild: HTMLElement | null = editable;
          while (
            topChild &&
            topChild.parentElement &&
            topChild.parentElement !== ownerEditable
          ) {
            topChild = topChild.parentElement;
          }
          if (topChild && topChild.parentElement === ownerEditable) {
            for (
              let sib = topChild.nextElementSibling as HTMLElement | null;
              sib;
              sib = sib.nextElementSibling as HTMLElement | null
            ) {
              if (
                sib.hasAttribute('data-editor-spacer') ||
                sib.hasAttribute('data-virtual-spacer') ||
                sib.hasAttribute('data-editor-root-chrome-ignore') ||
                sib.hasAttribute('data-editor-drop-cursor') ||
                sib.hasAttribute('data-editor-view-selection')
              ) {
                continue;
              }
              hasFollowingEditable = true;
              break;
            }
          }
        }
        if (!hasFollowingEditable) {
          // native-override: block native arrow escape when no editable sibling follows current position
          event.preventDefault();
          return true;
        }
      }
    }
    const isBackward = event.key === 'ArrowLeft' || event.key === 'ArrowUp';
    if (!isCollapsed(sel)) {
      if (
        findEnclosingVoidPath(sel.anchor.path) ||
        findEnclosingVoidPath(sel.focus.path)
      ) {
        const cmp = comparePoints(sel.anchor, sel.focus);
        const targetPt = isBackward
          ? cmp <= 0
            ? sel.anchor
            : sel.focus
          : cmp >= 0
            ? sel.anchor
            : sel.focus;
        // native-override: collapse expanded selection to directional edge in model instead of browser collapse
        event.preventDefault();
        editor.tx(
          (tx) => {
            commitCollapsedSelection(tx, targetPt);
          },
          { origin: 'input:arrowVoidCollapse', save: false }
        );
        syncSelectionToDOM();
        return true;
      }
    } else {
      const voidPath = findEnclosingVoidPath(sel.anchor.path);
      const isHorizontalArrow =
        event.key === 'ArrowLeft' || event.key === 'ArrowRight';
      if (voidPath && voidPath.length === 1) {
        const blockIdx = voidPath[0];
        const adjBlockIdx = blockIdx + (isBackward ? -1 : 1);
        const adjBlock = adjBlockIdx >= 0 ? getBlock(adjBlockIdx) : null;
        if (adjBlock) {
          const targetPt: Point = isBackward
            ? findLastLeafPoint(adjBlock, [adjBlockIdx])
            : {
                offset: 0,
                path: isElementNode(adjBlock)
                  ? findFirstLeafPath(adjBlock.children, [adjBlockIdx])
                  : [adjBlockIdx],
              };
          // native-override: step caret across void block boundary into adjacent block in model
          event.preventDefault();
          editor.tx(
            (tx) => {
              commitCollapsedSelection(tx, targetPt);
            },
            { origin: 'input:arrowOutOfVoid', save: false }
          );
          syncSelectionToDOM();
          return true;
        }
      } else if (voidPath && voidPath.length > 1 && isHorizontalArrow) {
        const parentPath = voidPath.slice(0, -1);
        const voidIdx = voidPath.at(-1) ?? 0;
        const parentNode = readNode(parentPath);
        let targetPt: Point | null = null;
        if (parentNode && isElementNode(parentNode)) {
          const adjIdx = voidIdx + (isBackward ? -1 : 1);
          if (adjIdx >= 0 && adjIdx < parentNode.children.length) {
            const adjChild = parentNode.children[adjIdx];
            if (isTextNode(adjChild)) {
              targetPt = {
                offset: isBackward ? adjChild.text.length : 0,
                path: [...parentPath, adjIdx],
              };
            } else if (isElementNode(adjChild)) {
              targetPt =
                isBackward && !isVoidBlock(adjChild)
                  ? findLastLeafPoint(adjChild, [...parentPath, adjIdx])
                  : {
                      offset: 0,
                      path: findFirstLeafPath(adjChild.children, [
                        ...parentPath,
                        adjIdx,
                      ]),
                    };
            }
          } else if (parentPath.length === 1) {
            const adjBlockIdx = parentPath[0] + (isBackward ? -1 : 1);
            const adjBlock = adjBlockIdx >= 0 ? getBlock(adjBlockIdx) : null;
            if (adjBlock) {
              targetPt = isBackward
                ? findLastLeafPoint(adjBlock, [adjBlockIdx])
                : {
                    offset: 0,
                    path: isElementNode(adjBlock)
                      ? findFirstLeafPath(adjBlock.children, [adjBlockIdx])
                      : [adjBlockIdx],
                  };
            }
          }
        }
        if (targetPt) {
          const resolvedTarget = targetPt;
          // native-override: move caret past inline void or block boundary to computed target point in model
          event.preventDefault();
          editor.tx(
            (tx) => {
              commitCollapsedSelection(tx, resolvedTarget);
            },
            { origin: 'input:arrowOutOfVoid', save: false }
          );
          syncSelectionToDOM();
          return true;
        }
      } else if (!voidPath) {
        if (isHorizontalArrow && sel.anchor.path.length >= 2) {
          const leaf = readNode(sel.anchor.path);
          const parentPath = sel.anchor.path.slice(0, -1);
          const leafIdx = sel.anchor.path.at(-1) ?? 0;
          const parentNode = readNode(parentPath);
          if (
            leaf &&
            isTextNode(leaf) &&
            parentNode &&
            isElementNode(parentNode) &&
            (isBackward
              ? sel.anchor.offset <= 0
              : sel.anchor.offset >= leaf.text.length)
          ) {
            const adjIdx = leafIdx + (isBackward ? -1 : 1);
            const adjChild =
              adjIdx >= 0 && adjIdx < parentNode.children.length
                ? parentNode.children[adjIdx]
                : null;
            if (
              adjChild &&
              isElementNode(adjChild) &&
              isVoidBlock(adjChild) &&
              isInlineTypeName(adjChild.type, isSchemaInline)
            ) {
              const targetPt: Point = {
                offset: 0,
                path: findFirstLeafPath(adjChild.children, [
                  ...parentPath,
                  adjIdx,
                ]),
              };
              // native-override: step into adjacent inline element leaf in model without trapping browser caret
              event.preventDefault();
              editor.tx(
                (tx) => {
                  commitCollapsedSelection(tx, targetPt);
                },
                { origin: 'input:arrowIntoVoid', save: false }
              );
              syncSelectionToDOM();
              return true;
            }
          }
        }
        if (!isSetRoot()) {
          const isAtBlockVisualEdge = (
            blockNodeForEdge: ElementNode,
            blockPathForEdge: Path,
            edgeBackward: boolean
          ): boolean => {
            const edgePt: Point = edgeBackward
              ? {
                  offset: 0,
                  path: findFirstLeafPath(
                    blockNodeForEdge.children,
                    blockPathForEdge
                  ),
                }
              : findLastLeafPoint(blockNodeForEdge, blockPathForEdge);
            if (isHorizontalArrow || comparePoints(sel.anchor, edgePt) === 0) {
              return comparePoints(sel.anchor, edgePt) === 0;
            }
            const caretRect = getCaretViewportRect(editable);
            const edgeDom = toDOMPoint(slotView, edgePt, null, getBlock);
            if (!caretRect || !edgeDom) return true;
            const edgeRange = doc.createRange();
            edgeRange.setStart(edgeDom[0], edgeDom[1]);
            edgeRange.collapse(true);
            const edgeRect =
              edgeRange.getClientRects()[0] ??
              edgeRange.getBoundingClientRect();
            if (!edgeRect || (edgeRect.height === 0 && edgeRect.width === 0)) {
              return true;
            }
            const tol = Math.max(4, (caretRect.height || 16) * 0.6);
            return edgeBackward
              ? Math.abs(caretRect.top - edgeRect.top) <= tol
              : Math.abs(caretRect.bottom - edgeRect.bottom) <= tol;
          };

          const enclosingObjPath = findEnclosingObjectBlockPath(
            sel.anchor.path
          );
          if (enclosingObjPath) {
            const enclosingObj = readNode(enclosingObjPath);
            const enclosingBlockEl = findElementDomForPath(enclosingObjPath);
            const captionBackward = isHorizontalArrow
              ? isBlockElementRtl(enclosingBlockEl)
                ? event.key === 'ArrowRight'
                : event.key === 'ArrowLeft'
              : isBackward;
            if (
              enclosingObj &&
              isElementNode(enclosingObj) &&
              isObjectBlock(enclosingObj) &&
              isAtBlockVisualEdge(
                enclosingObj,
                enclosingObjPath,
                captionBackward
              )
            ) {
              if (captionBackward) {
                // native-override: backward arrow at caption start selects enclosing object node in model
                event.preventDefault();
                editor.tx(
                  (tx) => {
                    commitObjectNodeSelection(tx, enclosingObjPath);
                  },
                  { origin: 'input:arrowOutOfCaption', save: false }
                );
                syncSelectionToDOM();
                return true;
              }
              const nextAdjPath = nextSiblingPath(enclosingObjPath);
              const nextAdjNode = readNode(nextAdjPath);
              if (nextAdjNode) {
                // native-override: forward arrow at caption end exits object block to next sibling in model
                event.preventDefault();
                editor.tx(
                  (tx) => {
                    if (isObjectBlock(nextAdjNode)) {
                      commitObjectNodeSelection(tx, nextAdjPath);
                    } else {
                      commitCollapsedSelection(tx, {
                        offset: 0,
                        path: isElementNode(nextAdjNode)
                          ? findFirstLeafPath(nextAdjNode.children, nextAdjPath)
                          : nextAdjPath,
                      });
                    }
                  },
                  { origin: 'input:arrowOutOfCaption', save: false }
                );
                syncSelectionToDOM();
                return true;
              }
            }
          }

          const curBlockPath = resolveBlockPathForPoint(sel.anchor);
          const curParentPath = curBlockPath.slice(0, -1);
          const curSibIdx = curBlockPath.at(-1) ?? 0;
          const curBlock = readNode(curBlockPath);
          const curBlockEl = findElementDomForPath(curBlockPath);
          const blockMoveBackward = isHorizontalArrow
            ? isBlockElementRtl(curBlockEl)
              ? event.key === 'ArrowRight'
              : event.key === 'ArrowLeft'
            : isBackward;
          const adjSibIdx = curSibIdx + (blockMoveBackward ? -1 : 1);
          const adjBlockPath: Path = [...curParentPath, adjSibIdx];
          const adjBlock = adjSibIdx >= 0 ? readNode(adjBlockPath) : null;
          if (
            curBlock &&
            isElementNode(curBlock) &&
            adjBlock &&
            isElementNode(adjBlock) &&
            (isObjectBlock(adjBlock) ||
              (isVoidBlock(adjBlock) &&
                !isInlineTypeName(adjBlock.type, isSchemaInline))) &&
            isAtBlockVisualEdge(curBlock, curBlockPath, blockMoveBackward)
          ) {
            // native-override: select adjacent object or void block in model when crossing visual block edge
            event.preventDefault();
            if (isObjectBlock(adjBlock)) {
              editor.tx(
                (tx) => {
                  if (
                    blockMoveBackward &&
                    hasEnterableCaption(adjBlockPath, adjBlock)
                  ) {
                    commitCollapsedSelection(
                      tx,
                      findLastLeafPoint(adjBlock, adjBlockPath)
                    );
                  } else {
                    commitObjectNodeSelection(tx, adjBlockPath);
                  }
                },
                { origin: 'input:arrowIntoObject', save: false }
              );
            } else {
              editor.tx(
                (tx) => {
                  commitCollapsedSelection(tx, {
                    offset: 0,
                    path: findFirstLeafPath(adjBlock.children, adjBlockPath),
                  });
                },
                { origin: 'input:arrowIntoVoid', save: false }
              );
            }
            syncSelectionToDOM();
            return true;
          }
        }
      }
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const blockElForWm =
        slotView.getBlockElement(sel.focus.path[0] ?? 0) ?? editable;
      const cs = doc.defaultView?.getComputedStyle?.(blockElForWm);
      const wm = cs?.writingMode ?? '';
      if (wm.startsWith('vertical-') || wm.startsWith('sideways-')) {
        const inlineReversed =
          (wm === 'sideways-lr') !== (cs?.direction === 'rtl');
        const isForward = (event.key === 'ArrowDown') !== inlineReversed;
        let nextPt: Point | null = null;
        let handledBoundary = false;
        if (!isCollapsed(sel)) {
          nextPt =
            comparePoints(sel.anchor, sel.focus) <= 0
              ? isForward
                ? sel.focus
                : sel.anchor
              : isForward
                ? sel.anchor
                : sel.focus;
        } else {
          ({ handledBoundary, nextPt } = stepCollapsedGrapheme(
            sel.anchor,
            isForward
          ));
        }
        if (nextPt || handledBoundary) {
          // native-override: step across grapheme cluster or inline boundary in model so caret never splits emoji or escapes
          event.preventDefault();
          if (nextPt) {
            const resolvedNext = nextPt;
            editor.tx(
              (tx) => {
                commitCollapsedSelection(tx, resolvedNext);
              },
              { origin: 'dom:selection', save: false }
            );
            syncSelectionToDOM(undefined, true);
            scheduleCaretReveal();
          }
          return true;
        }
      }
    }
  }
  return false;
}

const WORD_CHAR_RE_RICH = /[\p{L}\p{N}_]/u;

function findWordBoundaryOffsetRich(
  text: string,
  offset: number,
  forward: boolean
): number {
  let i = Math.max(0, Math.min(offset, text.length));
  const step = forward ? 1 : -1;
  const charAt = (pos: number) => text[forward ? pos : pos - 1];
  const inBounds = (pos: number) => (forward ? pos < text.length : pos > 0);
  while (inBounds(i) && /\s/.test(charAt(i))) i += step;
  if (inBounds(i)) {
    const isWord = WORD_CHAR_RE_RICH.test(charAt(i));
    while (
      inBounds(i) &&
      (isWord
        ? WORD_CHAR_RE_RICH.test(charAt(i))
        : !/\s/.test(charAt(i)) && !WORD_CHAR_RE_RICH.test(charAt(i)))
    ) {
      i += step;
    }
  }
  return i;
}

export const handleWordAndParagraphArrowKeyDown: InputHandlers['handleWordAndParagraphArrowKeyDown'] =
  (ctx, event, isApple) => {
    const isHoriz =
      !event.metaKey &&
      (event.key === 'ArrowLeft' || event.key === 'ArrowRight') &&
      ((isApple && event.altKey && !event.ctrlKey) ||
        (event.ctrlKey && !event.altKey));
    const isVert =
      isApple &&
      event.altKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      (event.key === 'ArrowUp' || event.key === 'ArrowDown');
    if (!isHoriz && !isVert) return false;
    const sel = ctx.getActiveSelection();
    if (!sel) return false;
    const isForward = event.key === 'ArrowRight' || event.key === 'ArrowDown';
    const isCollapsed =
      pathEquals(sel.anchor.path, sel.focus.path) &&
      sel.anchor.offset === sel.focus.offset;
    const basePt =
      !event.shiftKey && !isCollapsed
        ? isForward
          ? comparePoints(sel.anchor, sel.focus) >= 0
            ? sel.anchor
            : sel.focus
          : comparePoints(sel.anchor, sel.focus) <= 0
            ? sel.anchor
            : sel.focus
        : sel.focus;
    const blockPath = ctx.resolveBlockPathForPoint(basePt);
    const blockNode = ctx.readNode(blockPath);
    if (!blockNode || !isElementNode(blockNode)) return false;

    let nextFocus: Point | null = null;
    if (isHoriz) {
      const leaves: Array<{
        readonly end: number;
        readonly path: Path;
        readonly start: number;
        readonly text: string;
      }> = [];
      let fullText = '';
      let curLeafEntry: (typeof leaves)[number] | undefined;
      const stack: Array<{
        readonly children: readonly Descendant[];
        idx: number;
      }> = [];
      let curChildren: readonly Descendant[] = blockNode.children;
      const curPath: number[] = [...blockPath];
      let curIdx = 0;
      for (;;) {
        if (curIdx < curChildren.length) {
          const childIdx = curIdx;
          curIdx += 1;
          const child = curChildren[childIdx];
          if (isTextNode(child)) {
            const start = fullText.length;
            fullText += child.text;
            const entry = {
              end: fullText.length,
              path: [...curPath, childIdx],
              start,
              text: child.text,
            };
            leaves.push(entry);
            if (!curLeafEntry && pathEquals(entry.path, basePt.path)) {
              curLeafEntry = entry;
            }
          } else if (isElementNode(child) && child.children.length > 0) {
            stack.push({ children: curChildren, idx: curIdx });
            curChildren = child.children;
            curPath.push(childIdx);
            curIdx = 0;
          }
        } else {
          const frame = stack.pop();
          if (!frame) break;
          curChildren = frame.children;
          curPath.pop();
          curIdx = frame.idx;
        }
      }
      if (curLeafEntry) {
        const globalOff = curLeafEntry.start + basePt.offset;
        const atBlockEdge = isForward
          ? globalOff >= fullText.length
          : globalOff <= 0;
        if (!atBlockEdge) {
          const targetOff = findWordBoundaryOffsetRich(
            fullText,
            globalOff,
            isForward
          );
          for (let i = 0; i < leaves.length; i += 1) {
            const entry = leaves[i];
            if (targetOff < entry.start || targetOff > entry.end) continue;
            if (
              isForward &&
              targetOff === entry.start &&
              i > 0 &&
              leaves[i - 1].end === targetOff
            ) {
              nextFocus = {
                offset: leaves[i - 1].text.length,
                path: leaves[i - 1].path,
              };
            } else if (
              !isForward &&
              targetOff === entry.end &&
              i + 1 < leaves.length &&
              leaves[i + 1].start === targetOff &&
              leaves[i + 1].text.length > 0
            ) {
              nextFocus = { offset: 0, path: leaves[i + 1].path };
            } else {
              nextFocus = { offset: targetOff - entry.start, path: entry.path };
            }
            break;
          }
        } else if (!ctx.isSetRoot()) {
          const adjIdx = (basePt.path[0] ?? 0) + (isForward ? 1 : -1);
          const adjBlock = adjIdx >= 0 ? ctx.getBlock(adjIdx) : null;
          if (!ctx.findEnclosingTableCellPath(basePt.path) && adjBlock) {
            nextFocus = isForward
              ? {
                  offset: 0,
                  path: isElementNode(adjBlock)
                    ? findFirstLeafPath(adjBlock.children, [adjIdx])
                    : [adjIdx],
                }
              : findLastLeafPoint(adjBlock, [adjIdx]);
          }
        }
      }
    } else {
      const edgePt: Point = isForward
        ? findLastLeafPoint(blockNode, blockPath)
        : {
            offset: 0,
            path: findFirstLeafPath(blockNode.children, blockPath),
          };
      if (comparePoints(basePt, edgePt) !== 0) {
        nextFocus = edgePt;
      } else if (!ctx.isSetRoot()) {
        const adjIdx = (basePt.path[0] ?? 0) + (isForward ? 1 : -1);
        const adjBlock = adjIdx >= 0 ? ctx.getBlock(adjIdx) : null;
        if (!ctx.findEnclosingTableCellPath(basePt.path) && adjBlock) {
          nextFocus = isForward
            ? findLastLeafPoint(adjBlock, [adjIdx])
            : {
                offset: 0,
                path: isElementNode(adjBlock)
                  ? findFirstLeafPath(adjBlock.children, [adjIdx])
                  : [adjIdx],
              };
        }
      }
    }
    // native-override: apply rich word or paragraph arrow navigation through model selection
    event.preventDefault();
    if (nextFocus) {
      const resolvedNext = nextFocus;
      const nextAnchor = event.shiftKey ? sel.anchor : resolvedNext;
      ctx.editor.tx(
        (tx) => {
          tx.setSelection({
            anchor: ctx.withRoot(nextAnchor),
            focus: ctx.withRoot(resolvedNext),
            kind: 'text',
            ...(ctx.root !== undefined ? { root: ctx.root } : {}),
          });
        },
        { origin: 'dom:selection', save: false }
      );
      ctx.syncSelectionToDOM(undefined, true);
      ctx.scheduleCaretReveal();
    }
    return true;
  };
