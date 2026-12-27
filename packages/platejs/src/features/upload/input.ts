import { blockAt, nodeKey } from '../../core';
import type { FileDropContext } from '../../dom/input/features';

export function handleDroppedFilesUpload(
  ctx: FileDropContext,
  rawEvent: Event,
  event: DragEvent,
  coords: {
    readonly clientX: number;
    readonly clientY: number;
    readonly target?: EventTarget | null;
  },
  droppedFiles: FileList
): boolean {
  const submitFn = ctx.getUploadSubmitFn?.(ctx.editor);
  if (!submitFn) return false;
  // native-override: editor upload plugin consumes dropped files instead of browser navigating to dropped file
  event.preventDefault();
  const doc = ctx.editable.ownerDocument;
  const view = doc.defaultView;
  const hintIdx = ctx.getActiveSelection()?.focus.path[0];
  const targetNode =
    view && coords.target instanceof view.Node
      ? coords.target
      : view && rawEvent.target instanceof view.Node
        ? rawEvent.target
        : null;
  let blockEl = targetNode
    ? (ctx.findEnclosingBlockEl?.(ctx.editable, targetNode, hintIdx) ?? null)
    : null;
  if (!blockEl) {
    const fromPoint = doc.elementFromPoint?.(coords.clientX, coords.clientY);
    if (fromPoint && ctx.inEditable(fromPoint)) {
      blockEl =
        ctx.findEnclosingBlockEl?.(ctx.editable, fromPoint, hintIdx) ?? null;
    }
  }
  let submitOpts: Record<string, unknown> = {};
  if (blockEl && typeof blockEl.__edBlockIdx === 'number') {
    const targetBlock = blockAt(ctx.editor, blockEl.__edBlockIdx, ctx.root);
    const blockKey = targetBlock
      ? nodeKey(ctx.editor, targetBlock, ctx.root)
      : null;
    if (blockKey !== null) {
      const rect = blockEl.getBoundingClientRect();
      const isAfter = coords.clientY > rect.top + rect.height / 2;
      submitOpts = isAfter
        ? { after: blockKey, replaceEmpty: true }
        : { before: blockKey };
    }
  }
  submitFn(droppedFiles, submitOpts);
  return true;
}
