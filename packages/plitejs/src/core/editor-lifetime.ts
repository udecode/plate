import {
  type EditorRuntimeCarrier,
  getEditorRuntimeOwner,
} from './editor-runtime';

export type EditorLifetime =
  | 'branch'
  | 'destroyed'
  | 'dormant'
  | 'live'
  | 'released';

const LIFETIMES = new WeakMap<object, EditorLifetime>();

export const getEditorLifetime = (
  editor: EditorRuntimeCarrier
): EditorLifetime => LIFETIMES.get(getEditorRuntimeOwner(editor)) ?? 'live';

/** Return true when `editor` is an isolated copy-on-write document branch. */
export const isBranchEditor = (editor: EditorRuntimeCarrier): boolean =>
  getEditorLifetime(editor) === 'branch';

export const setEditorLifetime = (
  editor: EditorRuntimeCarrier,
  lifetime: EditorLifetime
) => {
  LIFETIMES.set(getEditorRuntimeOwner(editor), lifetime);
};

export const assertEditorNotDestroyed = (editor: EditorRuntimeCarrier) => {
  if (getEditorLifetime(editor) === 'destroyed') {
    throw new Error('This editor was destroyed.');
  }
};
