import { MountedSurfacesPlugin } from '../../core/input-surfaces';
import { fromDOMPoint } from '../../dom/input';
import { createEditingStages } from '../../dom/input/editing';
import type { Features } from '../../dom/input/features';
import { domHost } from '../../dom/input/host';
import { patchInputCommit } from '../../dom/input/updates';
import { createLinearSlotView, toDOMPoint } from '../../dom/reconciler';
import { isSuggestingModeActive } from './input/authored-input';
import { createInputPointerDragController } from './input/dnd-pointer';
import { createInputClipboardController } from './input/html-clipboard';

export const editing = {
  stages: createEditingStages,
  features: {
    clipboard: createInputClipboardController,
    pointer: createInputPointerDragController,
    isSuggesting: isSuggestingModeActive,
  },
  host: domHost,
  points: { fromDOMPoint, toDOMPoint },
  linear: createLinearSlotView,
  patchCommit: patchInputCommit,
  surfaces: MountedSurfacesPlugin,
};

export function inputSlots(handlers: Features) {
  return { domEditing: editing, inputHandlers: handlers };
}

export { findEnclosingBlockEl } from '../../dom/input-helpers';
export type { RichDragDropCtx } from '../../dom/input/handler-types';
