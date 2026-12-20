import { attachDragRuntime } from '../../dom/drag-runtime';

/** Mount the file target resolver before the first external dragover. */
export const fileDragSlots = { dragRuntime: attachDragRuntime };
