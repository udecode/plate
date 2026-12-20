import type { Editor } from '../core/editor-types';

export type ViewAuthoredState =
  | Readonly<{ readonly intent: 'edit' | 'propose'; readonly preview?: never }>
  | Readonly<{
      readonly intent?: never;
      readonly preview: 'accepted' | 'proposed';
    }>;

interface ViewAuthoredController {
  readonly getView: () => ViewAuthoredState | undefined;
  readonly isProposeOnly: () => boolean;
  readonly setView: (next: ViewAuthoredState | undefined) => void;
}

export const VIEW_AUTHORED_CONTROLLERS = new WeakMap<
  object,
  ViewAuthoredController
>();

export function getEditorViewAuthored(
  editor: Editor
): ViewAuthoredState | undefined {
  return VIEW_AUTHORED_CONTROLLERS.get(editor)?.getView();
}

export function isEditorViewProposeOnly(editor: Editor): boolean {
  return VIEW_AUTHORED_CONTROLLERS.get(editor)?.isProposeOnly() ?? false;
}

export function setEditorViewAuthored(
  editor: Editor,
  next: ViewAuthoredState | undefined
): boolean {
  const ctrl = VIEW_AUTHORED_CONTROLLERS.get(editor);
  if (!ctrl) return false;
  ctrl.setView(next);
  return true;
}
