import type {
  AnyEditor as Editor,
  EditorCommitListener,
  Value,
} from '../interfaces/editor';
import { getOwnerStore, peekOwnerStore } from './owner-store';

export const initializeListenerState = (editor: Editor) => {
  const store = getOwnerStore(editor);

  store.commitListeners = new Set();
  store.runtimeListeners = new Set();
  store.fenceListeners = new Set();
};

export const getCommitListeners = (editor: Editor) =>
  peekOwnerStore(editor)?.commitListeners;

export const getRuntimeListeners = (editor: Editor) =>
  peekOwnerStore(editor)?.runtimeListeners;

export const getFenceListeners = (editor: Editor) =>
  peekOwnerStore(editor)?.fenceListeners;

const registerListener = <V extends Value>(
  slot: 'commitListeners' | 'fenceListeners' | 'runtimeListeners',
  editor: Editor<V>,
  listener: EditorCommitListener<V>
) => {
  const typedListener = listener as EditorCommitListener;
  const store = getOwnerStore(editor);
  const listeners = store[slot] ?? new Set<EditorCommitListener>();

  listeners.add(typedListener);
  store[slot] = listeners;

  return () => {
    listeners.delete(typedListener);
  };
};

export const subscribe = <V extends Value>(
  editor: Editor<V>,
  listener: EditorCommitListener<V>
) => registerListener('runtimeListeners', editor, listener);

export const subscribeCommit = <V extends Value>(
  editor: Editor<V>,
  listener: EditorCommitListener<V>
) => registerListener('commitListeners', editor, listener);

export const subscribeFence = <V extends Value>(
  editor: Editor<V>,
  listener: EditorCommitListener<V>
) => registerListener('fenceListeners', editor, listener);
