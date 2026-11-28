import type {
  AnyEditor as Editor,
  EditorCommitListener,
  Value,
} from '../interfaces/editor';

const COMMIT_LISTENERS = new WeakMap<Editor, Set<EditorCommitListener>>();
const RUNTIME_LISTENERS = new WeakMap<Editor, Set<EditorCommitListener>>();
const FENCE_LISTENERS = new WeakMap<Editor, Set<EditorCommitListener>>();

export const initializeListenerState = (editor: Editor) => {
  COMMIT_LISTENERS.set(editor, new Set());
  RUNTIME_LISTENERS.set(editor, new Set());
  FENCE_LISTENERS.set(editor, new Set());
};

export const getCommitListeners = (editor: Editor) =>
  COMMIT_LISTENERS.get(editor);

export const getRuntimeListeners = (editor: Editor) =>
  RUNTIME_LISTENERS.get(editor);

export const getFenceListeners = (editor: Editor) =>
  FENCE_LISTENERS.get(editor);

const registerListener = <V extends Value>(
  registry: WeakMap<Editor, Set<EditorCommitListener>>,
  editor: Editor<V>,
  listener: EditorCommitListener<V>
) => {
  const typedListener = listener as EditorCommitListener;
  const listeners = registry.get(editor) ?? new Set<EditorCommitListener>();

  listeners.add(typedListener);
  registry.set(editor, listeners);

  return () => {
    listeners.delete(typedListener);
  };
};

export const subscribe = <V extends Value>(
  editor: Editor<V>,
  listener: EditorCommitListener<V>
) => registerListener(RUNTIME_LISTENERS, editor, listener);

export const subscribeCommit = <V extends Value>(
  editor: Editor<V>,
  listener: EditorCommitListener<V>
) => registerListener(COMMIT_LISTENERS, editor, listener);

export const subscribeFence = <V extends Value>(
  editor: Editor<V>,
  listener: EditorCommitListener<V>
) => registerListener(FENCE_LISTENERS, editor, listener);
