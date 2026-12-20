import { isElementNode, type Path } from '../../core';
import { ATTR_NODE, ATTR_WIDGET_KEY, getAttr, hasAttr } from '../dom-tree';
import {
  findEnclosingBlockEl,
  isInsideNestedEditorRoot,
} from '../input-helpers';
import { clearDOMSelection } from '../selection-writes';
import { isCaptionElementVisible } from './arrows';
import type { InputPointerDragContext } from './pointer-types';

export function handleObjectBlockPointerDown(
  ctx: InputPointerDragContext,
  event: Event,
  mouseEv: MouseEvent,
  resolveVoidElementPath: (el: HTMLElement) => Path | null
): boolean {
  const {
    commitObjectNodeSelection,
    doc,
    editable,
    editor,
    foreignSurfaces,
    getBlock,
    getDomSel,
    getSelectionHintIdx,
    inEditable,
    isObjectBlock,
    ps,
    readNode,
    setCachedDomSel,
    syncSelectionToDOM,
  } = ctx;
  const clickTargetNode = event.target instanceof Node ? event.target : null;
  const clickTargetEl =
    clickTargetNode instanceof HTMLElement
      ? clickTargetNode
      : (clickTargetNode?.parentElement ?? null);
  if (
    !clickTargetEl ||
    !inEditable(clickTargetEl) ||
    isInsideNestedEditorRoot(editable, clickTargetEl) ||
    foreignSurfaces.contains(clickTargetEl)
  ) {
    return false;
  }
  const clickedBlockEl = findEnclosingBlockEl(
    editable,
    clickTargetEl,
    getSelectionHintIdx()
  );
  if (!clickedBlockEl || typeof clickedBlockEl.__edBlockIdx !== 'number') {
    return false;
  }
  const clickedBlockIdx = clickedBlockEl.__edBlockIdx;
  const clickedBlockNode = getBlock(clickedBlockIdx);
  let objBlockPath: Path | null = null;
  let objBlockEl: HTMLElement | null = null;
  if (isObjectBlock(clickedBlockNode)) {
    objBlockPath = [clickedBlockIdx];
    objBlockEl = clickedBlockEl;
  } else if (clickedBlockNode && isElementNode(clickedBlockNode)) {
    let scan: HTMLElement | null = clickTargetEl;
    while (scan && scan !== clickedBlockEl) {
      if (
        hasAttr(scan, ATTR_WIDGET_KEY) ||
        getAttr(scan, ATTR_NODE) === 'element'
      ) {
        const candPath = resolveVoidElementPath(scan);
        const candNode = candPath ? readNode(candPath) : null;
        if (candPath && isObjectBlock(candNode)) {
          objBlockPath = candPath;
          objBlockEl = scan;
          break;
        }
      }
      scan = scan.parentElement;
    }
  }
  if (!objBlockPath || !objBlockEl) return false;
  const captionEl =
    objBlockEl.querySelector<HTMLElement>('figcaption') ??
    objBlockEl.querySelector<HTMLElement>('[data-widget-content="true"]');
  const inVisibleCaption = Boolean(
    captionEl &&
    captionEl.contains(clickTargetEl) &&
    isCaptionElementVisible(doc, editable, captionEl, objBlockEl)
  );
  const isInteractiveControl = Boolean(
    clickTargetEl.closest(
      'button, input, textarea, select, a, [role="button"], [role="menuitem"], [data-toolbar]'
    )
  );
  const isMediaPlayer = Boolean(clickTargetEl.closest('audio, video'));
  const isResizeOrDraggable = Boolean(
    clickTargetEl.closest(
      '[data-resize-handle], [role="separator"], [draggable="true"]'
    )
  );
  if (inVisibleCaption || isInteractiveControl) return false;
  ps.pointerDownInEditable = true;
  ps.pointerDownSelectedObject = true;
  ps.objectSelectPointerEvent = event;
  ps.pendingKeyNavClamp = null;
  ps.focusNonTextGuardUntil = performance.now() + 300;
  const targetObjPath = objBlockPath;
  if (!isResizeOrDraggable || isMediaPlayer) {
    // native-override: clicking object block selects node in model without triggering native text caret or browser media focus steal
    mouseEv.preventDefault();
  }
  editor.tx(
    (tx) => {
      commitObjectNodeSelection(tx, targetObjPath);
    },
    { origin: 'dom:selection', save: false }
  );
  editable.focus({ preventScroll: true });
  const domSel = getDomSel();
  if (
    domSel &&
    domSel.rangeCount > 0 &&
    ((domSel.anchorNode && inEditable(domSel.anchorNode)) ||
      (domSel.focusNode && inEditable(domSel.focusNode)))
  ) {
    ps.suppressSelectionSync = true;
    try {
      clearDOMSelection(domSel);
      setCachedDomSel(null, 0, null, 0);
    } finally {
      ps.suppressSelectionSync = false;
    }
  }
  syncSelectionToDOM();
  return true;
}
