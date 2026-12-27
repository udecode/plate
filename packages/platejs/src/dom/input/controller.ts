import type { Editor } from '../../core';
import type { ForeignSurfaceRegistry, MountedBlockSlotView } from '../types';
import {
  type ControllerOptions,
  createInputEngine,
  type InputControllerHandle,
} from './engine';

export type { ControllerOptions, InputControllerHandle } from './engine';
export { fromDOMPoint } from './points';

export function attachInputController(
  editable: HTMLElement,
  editor: Editor,
  slotView: MountedBlockSlotView,
  foreignSurfaces: ForeignSurfaceRegistry,
  options: ControllerOptions
): InputControllerHandle {
  return createInputEngine(
    editable,
    editor,
    slotView,
    foreignSurfaces,
    options
  );
}
