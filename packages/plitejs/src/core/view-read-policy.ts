import type { EditorDocumentValue } from '../interfaces/editor';

export const EMPTY_LENS_FIELD_DOC: EditorDocumentValue = Object.freeze({
  children: Object.freeze([]),
});

/**
 * Schema methods whose result depends on the active document/root view
 * projection. Shared between `view.read.schema` and lens `tx.schema`.
 */
export const VIEW_SCHEMA_READ_METHODS = new Set<string>([
  'canPlace',
  'canWrap',
  'copy',
  'createDefaultChild',
]);

/**
 * Shared generator-stepping helper so view read wrappers and lens transaction
 * read wrappers keep lazy iterators confined to their active projection frame.
 */
export const isIterableIterator = (
  value: unknown
): value is IterableIterator<unknown> =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as Iterator<unknown>).next === 'function' &&
  typeof (value as Iterable<unknown>)[Symbol.iterator] === 'function';

export const stepIteratorInFrame = <T>(
  iterator: Iterator<T>,
  runStep: <TResult>(fn: () => TResult) => TResult
): Generator<T, void, undefined> =>
  (function* iterateInFrame() {
    let done = false;

    try {
      while (true) {
        const result = runStep(() => iterator.next());

        if (result.done) {
          done = true;

          return;
        }
        yield result.value;
      }
    } finally {
      if (!done) runStep(() => iterator.return?.());
    }
  })();
