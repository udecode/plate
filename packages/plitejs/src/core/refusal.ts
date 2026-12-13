import type { AnyEditor as Editor } from '../interfaces/editor';
import { getEditorRuntimeOwner } from './editor-runtime';
import { notifyObservers } from './lifecycle-error';
import { isEditorDryRun } from './owner-store';
import { withoutUpdateTagContext } from './update-context';

/**
 * Input the editor declines whole, not a fault: thrown to roll an update
 * back, then reported by the outermost update instead of rethrown.
 *
 * @internal
 */
export class EditorRefusalError extends Error {
  override name = 'EditorRefusalError';
  readonly refusal: unknown;

  constructor(refusal: unknown, message: string) {
    super(message);
    this.refusal = refusal;
  }
}

/**
 * Thrown when a write targets a read-only editor, view, or preview mode.
 *
 * @internal
 */
export class EditorReadOnlyError extends Error {
  override name = 'EditorReadOnlyError';
}

const LISTENERS = new WeakMap<object, Set<(refusal: unknown) => void>>();
const PUBLISHED_ERRORS = new WeakSet<EditorRefusalError>();

/**
 * Hear each refusal an update of `editor`'s document reports, after its
 * rollback.
 *
 * @internal
 */
export const subscribeEditorRefusals = (
  editor: Editor,
  listener: (refusal: unknown) => void
) => {
  const owner = getEditorRuntimeOwner(editor);
  const listeners = LISTENERS.get(owner) ?? new Set();

  listeners.add(listener);
  LISTENERS.set(owner, listeners);

  return () => {
    listeners.delete(listener);
  };
};

/** @internal */
export const publishEditorRefusal = (editor: Editor, refusal: unknown) => {
  if (isEditorDryRun(editor)) return;

  withoutUpdateTagContext(editor, () =>
    notifyObservers(
      editor,
      LISTENERS.get(getEditorRuntimeOwner(editor)),
      'commit-listener',
      (listener) => listener(refusal)
    )
  );
};

/** @internal */
export const publishEditorRefusalOnce = (
  editor: Editor,
  error: EditorRefusalError
) => {
  if (PUBLISHED_ERRORS.has(error)) return;
  PUBLISHED_ERRORS.add(error);
  publishEditorRefusal(editor, error.refusal);
};
