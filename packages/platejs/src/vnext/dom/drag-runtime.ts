import type { Editor } from '../core';

export interface DragRuntimeHandle {
  readonly destroy: () => void;
  readonly handleDragStart: (event: DragEvent) => void;
}

const DRAG_INDEX_MIME = 'application/x-editor-block-index';

function resolveTopLevelBlockIndex(
  editable: HTMLElement,
  target: EventTarget | null
): number {
  if (!target || typeof target !== 'object' || !('nodeType' in target)) {
    return -1;
  }
  let cur: Node | null = target as Node;
  while (cur && cur.parentNode !== editable) {
    cur = cur.parentNode;
  }
  if (!cur || cur.parentNode !== editable) return -1;
  const kids = editable.children;
  for (let i = 0; i < kids.length; i += 1) {
    if (kids[i] === cur) return i;
  }
  return -1;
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
  let indicatorEl: HTMLElement | null = null;

  const clearIndicator = () => {
    if (indicatorEl) {
      indicatorEl.removeAttribute('data-editor-drop-edge');
      indicatorEl = null;
    }
  };

  const setIndicator = (idx: number, after: boolean) => {
    const el = editable.children[idx] as HTMLElement | undefined;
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
    const idx = resolveTopLevelBlockIndex(editable, event.target);
    if (idx < 0) return;
    draggedIdx = idx;
    event.dataTransfer?.setData(DRAG_INDEX_MIME, String(idx));
    editable.setAttribute('data-editor-dragging', 'true');
  };

  const onDragOver = (event: DragEvent) => {
    if (draggedIdx < 0 || options.isReadOnly()) return;
    const idx = resolveTopLevelBlockIndex(editable, event.target);
    if (idx < 0) return;
    // native-override: allow block drop target inside contenteditable without browser text drag
    event.preventDefault();
    const el = editable.children[idx] as HTMLElement | undefined;
    const rect = el?.getBoundingClientRect?.();
    const after = rect ? event.clientY > rect.top + rect.height / 2 : false;
    setIndicator(idx, after);
  };

  const onDrop = (event: DragEvent) => {
    if (options.isReadOnly()) return;
    const raw = event.dataTransfer?.getData(DRAG_INDEX_MIME);
    const fromIdx = raw ? Number(raw) : draggedIdx;
    draggedIdx = -1;
    editable.removeAttribute('data-editor-dragging');
    const idx = resolveTopLevelBlockIndex(editable, event.target);
    const after =
      indicatorEl?.getAttribute('data-editor-drop-edge') === 'after';
    clearIndicator();
    if (fromIdx >= 0 && idx >= 0) {
      // native-override: commit structural block reorder transaction instead of browser drop insertion
      event.preventDefault();
      commitBlockMove(fromIdx, idx, after);
    }
  };

  const onDragEnd = () => {
    draggedIdx = -1;
    editable.removeAttribute('data-editor-dragging');
    clearIndicator();
  };

  editable.addEventListener('dragover', onDragOver);
  editable.addEventListener('drop', onDrop);
  editable.addEventListener('dragend', onDragEnd);

  return {
    destroy: () => {
      clearIndicator();
      editable.removeEventListener('dragover', onDragOver);
      editable.removeEventListener('drop', onDrop);
      editable.removeEventListener('dragend', onDragEnd);
    },
    handleDragStart,
  };
}
