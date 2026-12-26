import type { Editor } from '../../core';
import {
  type ControllerOptions,
  type InputControllerHandle,
  InputHost,
} from '../input-host';
import type { ForeignSurfaceRegistry, MountedBlockSlotView } from '../types';

export type { InputControllerHandle } from '../input-host';
export { fromDOMPoint } from './points';

export function attachInputController(
  editable: HTMLElement,
  editor: Editor,
  slotView: MountedBlockSlotView,
  foreignSurfaces: ForeignSurfaceRegistry,
  options: ControllerOptions
): InputControllerHandle {
  return new InputHost(editable, editor, slotView, foreignSurfaces, options);
}
