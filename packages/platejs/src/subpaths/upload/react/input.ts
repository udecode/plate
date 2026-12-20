import type { Editor } from '../../../core';
import { findEnclosingBlockEl } from '../../react/input-features';
import type { RichDragDropCtx } from '../../react/input-features';

export function getUploadSubmitFn(editor: Editor) {
  if (!editor.kit.pluginsByKey.has('upload')) return null;
  type UploadSubmitFn = (
    files: FileList | readonly File[],
    opts?: Record<string, unknown>
  ) => boolean;
  const edAny = editor as unknown as {
    readonly api?: { readonly upload?: { readonly submit?: UploadSubmitFn } };
    readonly plugin?: (key: string) => {
      readonly api?: { readonly submit?: UploadSubmitFn };
      readonly commands?: { readonly submit?: UploadSubmitFn };
      readonly update?: { readonly submit?: UploadSubmitFn };
    };
  };
  const uploadPlugin = edAny.plugin?.('upload');
  const fn =
    uploadPlugin?.update?.submit ??
    uploadPlugin?.commands?.submit ??
    uploadPlugin?.api?.submit ??
    edAny.api?.upload?.submit;
  return typeof fn === 'function' ? fn : null;
}

export function handleDroppedFilesUpload(
  ctx: RichDragDropCtx,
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
  const targetNode =
    coords.target instanceof Node
      ? coords.target
      : rawEvent.target instanceof Node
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
