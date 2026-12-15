import { isComposingKeyEvent } from '../../dom';
import { isAuthoredPreview } from '../../facade';
import type { CompiledPlateShortcut } from '../../internal/plugin/compilePlateShortcuts';
import type { Editor } from '../../lib/editor';

export const dispatchPlateShortcut = (
  editor: Editor,
  event: KeyboardEvent,
  shortcutTable: readonly CompiledPlateShortcut[]
) => {
  if (isComposingKeyEvent(event, editor)) {
    return false;
  }

  const isViewerOnly =
    editor.read.view.isBlocksReadOnly() || isAuthoredPreview(editor);

  for (const { handler, match, readOnly } of shortcutTable) {
    if (event.defaultPrevented) return false;
    if (isViewerOnly && !readOnly) continue;
    if (!match(event)) continue;
    if (handler({ editor, event }) === false) continue;

    // native-override: Claimed plugin shortcut suppresses the browser default keydown action.
    event.preventDefault();
    event.stopPropagation();

    return true;
  }

  return false;
};
