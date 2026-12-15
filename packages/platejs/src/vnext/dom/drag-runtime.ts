import type { Editor } from '../core';
import type { EditorDomElement } from './types';

export interface DragRuntimeHandle {
  readonly destroy: () => void;
  readonly handleDragStart: (event: DragEvent) => void;
  readonly resetDrag: () => void;
}

const DRAG_INDEX_MIME = 'application/x-editor-block-index';

function resolveTopLevelBlock(
  editable: HTMLElement,
  target: EventTarget | null
): { readonly el: HTMLElement; readonly idx: number } | null {
  if (!target || typeof target !== 'object' || !('nodeType' in target)) {
    return null;
  }
  let cur: Node | null = target as Node;
  while (cur && cur.parentNode !== editable) {
    cur = cur.parentNode;
  }
  if (!cur || cur.parentNode !== editable || cur.nodeType !== 1) return null;
  const topEl = cur as HTMLElement;
  if (topEl.getAttribute('data-virtual-spacer') === 'true') return null;

  if (topEl.getAttribute('data-virtual-slot') === 'true') {
    const inner = topEl.firstElementChild as EditorDomElement | null;
    if (inner && typeof inner.__edBlockIdx === 'number') {
      return { el: inner, idx: inner.__edBlockIdx };
    }
    return null;
  }

  const blockEl = topEl as EditorDomElement;
  if (typeof blockEl.__edBlockIdx === 'number') {
    return { el: blockEl, idx: blockEl.__edBlockIdx };
  }
  const kids = editable.children;
  let ordinal = 0;
  for (const k of kids as unknown as Iterable<HTMLElement>) {
    if (k.getAttribute('data-virtual-spacer') === 'true') continue;
    if (k === topEl) return { el: topEl, idx: ordinal };
    ordinal += 1;
  }
  return null;
}

function isNativeTextSelectionDrag(
  editable: HTMLElement,
  target: EventTarget | null,
  blockEl: HTMLElement
): boolean {
  if (!target || typeof target !== 'object' || !('nodeType' in target)) {
    return false;
  }
  const node = target as Node;
  if (node.nodeType === 3) return true;
  if (node.nodeType === 1) {
    const el = node as HTMLElement;
    if (
      el.draggable ||
      el.getAttribute('draggable') === 'true' ||
      el.hasAttribute('data-drag-handle') ||
      el.closest?.('[draggable="true"],[data-drag-handle]')
    ) {
      return false;
    }
  }
  if (
    blockEl.draggable ||
    blockEl.getAttribute('draggable') === 'true' ||
    blockEl.hasAttribute('data-drag-handle')
  ) {
    return false;
  }
  const sel = editable.ownerDocument.defaultView?.getSelection?.();
  if (
    sel &&
    !sel.isCollapsed &&
    sel.anchorNode &&
    editable.contains(sel.anchorNode)
  ) {
    return true;
  }
  return false;
}

/** Lazy-loaded block drag-and-drop runtime (0 KB initial bundle). */
export function attachDragRuntime(
  editable: HTMLElement,
  editor: Editor,
  options: {
    readonly isReadOnly: () => boolean;
    readonly root?: string;
    readonly syncSelectionToDOM: () => void;
  }
): DragRuntimeHandle {
  let draggedIdx = -1;
  let draggedSession: object | null = null;
  let draggedEpoch = -1;
  let indicatorEl: HTMLElement | null = null;

  const clearIndicator = () => {
    if (indicatorEl) {
      indicatorEl.removeAttribute('data-editor-drop-edge');
      indicatorEl = null;
    }
  };

  const resetDrag = () => {
    draggedIdx = -1;
    draggedSession = null;
    draggedEpoch = -1;
    editable.removeAttribute('data-editor-dragging');
    clearIndicator();
  };

  const isBoundSessionValid = (): boolean => {
    if (!draggedSession) return false;
    const cur = editor.getSession();
    return cur === draggedSession && cur.epoch === draggedEpoch;
  };

  const setIndicator = (el: HTMLElement | null, after: boolean) => {
    if (!el) {
      clearIndicator();
      return;
    }
    if (indicatorEl && indicatorEl !== el) {
      indicatorEl.removeAttribute('data-editor-drop-edge');
    }
    indicatorEl = el;
    el.setAttribute('data-editor-drop-edge', after ? 'after' : 'before');
  };

  const commitBlockMove = (
    fromIdx: number,
    targetIdx: number,
    after: boolean
  ) => {
    if (options.isReadOnly()) return;
    const total = editor.read.blockCount(options.root);
    if (
      fromIdx < 0 ||
      fromIdx >= total ||
      targetIdx < 0 ||
      targetIdx >= total
    ) {
      return;
    }
    let toIdx = after ? targetIdx + 1 : targetIdx;
    if (fromIdx < toIdx) toIdx -= 1;
    toIdx = Math.max(0, Math.min(toIdx, total - 1));
    if (toIdx === fromIdx) return;
    editor.tx(
      (tx) => {
        tx.moveNode([fromIdx], [toIdx], options.root, options.root);
      },
      { merge: false, origin: 'dom:drag-drop' }
    );
    options.syncSelectionToDOM();
  };

  const handleDragStart = (event: DragEvent) => {
    if (options.isReadOnly()) return;
    const resolved = resolveTopLevelBlock(editable, event.target);
    if (!resolved) return;
    if (isNativeTextSelectionDrag(editable, event.target, resolved.el)) return;
    const curSession = editor.getSession();
    draggedIdx = resolved.idx;
    draggedSession = curSession;
    draggedEpoch = curSession.epoch;
    event.dataTransfer?.setData(DRAG_INDEX_MIME, String(resolved.idx));
    editable.setAttribute('data-editor-dragging', 'true');
  };

  const onDragOver = (event: DragEvent) => {
    if (draggedIdx < 0 || options.isReadOnly()) return;
    if (!isBoundSessionValid()) {
      resetDrag();
      return;
    }
    const resolved = resolveTopLevelBlock(editable, event.target);
    if (!resolved) return;
    // native-override: allow block drop target inside contenteditable without browser text drag
    event.preventDefault();
    const rect = resolved.el.getBoundingClientRect?.();
    const after = rect ? event.clientY > rect.top + rect.height / 2 : false;
    setIndicator(resolved.el, after);
  };

  const onDrop = (event: DragEvent) => {
    if (options.isReadOnly()) {
      resetDrag();
      return;
    }
    if (!isBoundSessionValid()) {
      resetDrag();
      return;
    }
    const raw = event.dataTransfer?.getData(DRAG_INDEX_MIME);
    const fromIdx = raw ? Number(raw) : draggedIdx;
    const after =
      indicatorEl?.getAttribute('data-editor-drop-edge') === 'after';
    resetDrag();
    const resolved = resolveTopLevelBlock(editable, event.target);
    if (fromIdx >= 0 && resolved && resolved.idx >= 0) {
      // native-override: commit structural block reorder transaction instead of browser drop insertion
      event.preventDefault();
      commitBlockMove(fromIdx, resolved.idx, after);
    }
  };

  const onDragEnd = () => {
    resetDrag();
  };

  editable.addEventListener('dragover', onDragOver);
  editable.addEventListener('drop', onDrop);
  editable.addEventListener('dragend', onDragEnd);

  return {
    destroy: () => {
      resetDrag();
      editable.removeEventListener('dragover', onDragOver);
      editable.removeEventListener('drop', onDrop);
      editable.removeEventListener('dragend', onDragEnd);
    },
    handleDragStart,
    resetDrag,
  };
}
