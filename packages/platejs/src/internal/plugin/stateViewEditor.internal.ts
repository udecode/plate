import { getActiveCommandEditor } from '../../facade';
import type { Editor } from '../../lib/editor';
import { getPlateRuntimeOwner } from './plateRuntime';

const PLATE_STATE_VIEW_EDITORS = new WeakMap<object, Editor>();

export const registerPlateStateViewEditor = (state: object, editor: Editor) => {
  PLATE_STATE_VIEW_EDITORS.set(state, editor);
};

export const getPlateStateViewEditor = (
  state: object | null | undefined
): Editor | undefined => {
  if (state && typeof state === 'object') {
    const direct = PLATE_STATE_VIEW_EDITORS.get(state);

    if (direct) return direct;

    const { nodes, schema } = state as { nodes?: unknown; schema?: unknown };

    if (nodes && typeof nodes === 'object') {
      const fromNodes = PLATE_STATE_VIEW_EDITORS.get(nodes);

      if (fromNodes) return fromNodes;
    }

    if (schema && typeof schema === 'object') {
      const fromSchema = PLATE_STATE_VIEW_EDITORS.get(schema);

      if (fromSchema) return fromSchema;
    }
  }

  try {
    const active = getActiveCommandEditor();

    return getPlateRuntimeOwner(active) as unknown as Editor;
  } catch {
    return undefined;
  }
};
