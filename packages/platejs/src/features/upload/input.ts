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
  const submitFn = ctx.getUploadSubmitFn();
  if (!submitFn) return false;
  // native-override: editor upload plugin consumes dropped files instead of browser navigating to dropped file
  event.preventDefault();
  const { findEnclosingBlockEl } = ctx;
  const view = ctx.doc.defaultView;
  const targetNode =
    view && coords.target instanceof view.Node
      ? coords.target
      : view && rawEvent.target instanceof view.Node
        ? rawEvent.target
        : null;
  let blockEl = targetNode
    ? findEnclosingBlockEl(ctx.editable, targetNode, ctx.getSelectionHintIdx())
    : null;
  if (!blockEl) {
    const fromPoint = ctx.doc.elementFromPoint?.(
      coords.clientX,
      coords.clientY
    );
    if (fromPoint && ctx.inEditable(fromPoint)) {
      blockEl = findEnclosingBlockEl(
        ctx.editable,
        fromPoint,
        ctx.getSelectionHintIdx()
      );
    }
  }
  let submitOpts: Record<string, unknown> = {};
  if (blockEl && typeof blockEl.__edBlockIdx === 'number') {
    const targetBlock = ctx.getBlock(blockEl.__edBlockIdx);
    const blockKey = targetBlock
      ? ctx.editor.read.key(targetBlock, ctx.root)
      : null;
    if (blockKey !== null) {
      const rect = blockEl.getBoundingClientRect();
      const isAfter = coords.clientY > rect.top + rect.height / 2;
      submitOpts = isAfter ? { after: blockKey } : { before: blockKey };
    }
  }
  submitFn(droppedFiles, submitOpts);
  return true;
}
