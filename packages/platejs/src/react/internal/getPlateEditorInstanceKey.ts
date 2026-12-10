import { nanoid } from 'nanoid';

import { getPlateRuntimeOwner } from '../../internal/plugin/plateRuntime';
import type { EditorReference } from '../editor/Editor';

const EDITOR_TO_INSTANCE_KEY = new WeakMap<object, string>();

export const getPlateEditorInstanceKey = (editor: EditorReference): string => {
  const owner = getPlateRuntimeOwner(editor);
  let key = EDITOR_TO_INSTANCE_KEY.get(owner);

  if (!key) {
    key = nanoid();
    EDITOR_TO_INSTANCE_KEY.set(owner, key);
  }

  return key;
};
