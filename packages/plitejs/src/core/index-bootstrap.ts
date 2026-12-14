import type {
  BucketIndexSpec,
  EditorBucketIndex,
  EditorIndex,
  EditorKeyedIndex,
  KeyedIndexSpec,
  SingletonIndexSpec,
} from '../interfaces/index-engine';
import type { SchemaRecordSet } from '../interfaces/schema';
import { registerKernelIndexReader } from '../kernel/editor-kernel';
import { ensureCoreEditorHydrated } from './create-core-editor';
import {
  createIndexHandle,
  defineRecordFoldIndex as defineRecordFoldIndexRaw,
  EditorIndexCycleError,
  type InternalAnyIndexHandle,
} from './index-definition';
import {
  pinIndexTarget,
  readEditorIndex,
  verifyIndexChangeToken,
} from './index-engine';
import { registerIndexRuntimeHost } from './index-host';

export { EditorIndexCycleError };

let registered = false;

const ensureIndexRuntimeHost = (): void => {
  if (registered) return;
  registered = true;
  registerIndexRuntimeHost({
    pinIndexTarget,
    readEditorIndex,
    verifyIndexChangeToken,
  });
  registerKernelIndexReader((editor, handle, key) => {
    ensureCoreEditorHydrated(editor);

    return readEditorIndex(editor, handle, key);
  });
};

/**
 * Define a standalone, demand-driven reactive index handle.
 *
 * Registers the index-engine runtime host idempotently on first call so
 * tree-shaking bundlers omit `index-engine` when no indexes are defined.
 */
export function defineIndex<TValue>(
  name: string,
  spec: SingletonIndexSpec<TValue>
): EditorIndex<TValue>;
export function defineIndex<TValue, TKey extends string | number = string>(
  name: string,
  spec: KeyedIndexSpec<TValue, TKey>
): EditorKeyedIndex<TKey, TValue>;
export function defineIndex<
  TSpec extends SchemaRecordSet,
  TKey extends string | number = string,
>(name: string, spec: BucketIndexSpec<TSpec, TKey>): EditorBucketIndex<TKey>;
export function defineIndex(
  name: string,
  spec:
    | BucketIndexSpec<SchemaRecordSet, string | number>
    | KeyedIndexSpec<unknown, string | number>
    | SingletonIndexSpec<unknown>
): InternalAnyIndexHandle {
  ensureIndexRuntimeHost();

  return createIndexHandle(name, spec);
}

/** @internal */
export const defineRecordFoldIndex: typeof defineRecordFoldIndexRaw = (
  name,
  spec
) => {
  ensureIndexRuntimeHost();

  return defineRecordFoldIndexRaw(name, spec);
};
