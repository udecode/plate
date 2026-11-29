import {
  getInternalEditorRuntimeOwner,
  type RuntimeAnyEditor,
} from '../../../facade';

const EDITOR_CLIPBOARD_FORMAT_KEYS = new WeakMap<object, string>();

export const setPlateClipboardFormatKey = (
  editor: RuntimeAnyEditor,
  clipboardFormatKey: string
) => {
  EDITOR_CLIPBOARD_FORMAT_KEYS.set(
    getInternalEditorRuntimeOwner(editor),
    clipboardFormatKey
  );
};

export const getPlateClipboardFormatKey = (editor: RuntimeAnyEditor) =>
  EDITOR_CLIPBOARD_FORMAT_KEYS.get(getInternalEditorRuntimeOwner(editor));
