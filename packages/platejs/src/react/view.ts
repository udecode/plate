import {
  createView as createCoreView,
  type Editor,
  type EditorView,
} from '../core';
import { anchorTrackingHooks, unwrapModelEditor } from './dom-state';
import type { EditorViewOptions } from './types';

const attachAnchorTracking = <T extends EditorView>(
  editor: Editor,
  view: T
): T => {
  anchorTrackingHooks.get(unwrapModelEditor(editor))?.(view);
  return view;
};

/** Creates a scoped editor view attached to the host editor's anchor tracking. */
export function createView(
  editor: Editor,
  options?: EditorViewOptions
): EditorView {
  return attachAnchorTracking(editor, createCoreView(editor, options as any));
}
