import {
  type BucketIndexSpec,
  type EditorBucketIndex,
  type EditorIndex,
  EditorIndexCycleError,
  type EditorKeyedIndex,
  type IndexReadContext,
  type KeyedIndexSpec,
  type SingletonIndexSpec,
} from '../interfaces/index-engine';
import type { RecordSetHandle, SchemaRecordSet } from '../interfaces/schema';
import { isRecordSetHandle } from './record-schema';

export { EditorIndexCycleError };

export type InternalSingletonIndexDef = Readonly<{
  compute: (ctx: IndexReadContext) => unknown;
  equals: (previous: unknown, next: unknown) => boolean;
  kind: 'singleton';
  name: string;
}>;

export type InternalKeyedIndexDef = Readonly<{
  compute: (ctx: IndexReadContext, key: string | number) => unknown;
  equals: (previous: unknown, next: unknown) => boolean;
  kind: 'keyed';
  maxEntries: number;
  name: string;
  onCycle?: (
    ctx: IndexReadContext,
    key: string | number,
    cycle: readonly string[]
  ) => unknown;
}>;

export type InternalBucketIndexDef = Readonly<{
  from: RecordSetHandle;
  keys: (
    record: Readonly<Record<string, unknown>>,
    id: string
  ) => ReadonlyArray<string | number>;
  kind: 'bucket';
  name: string;
  order: 'id' | 'record-order';
}>;

export type InternalRecordFoldChange = Readonly<{
  id: string;
  record: Readonly<Record<string, unknown>> | undefined;
}>;

export type InternalRecordFoldIndexDef = Readonly<{
  apply: (
    state: unknown,
    changes: readonly InternalRecordFoldChange[]
  ) => boolean;
  from: RecordSetHandle;
  init: (
    entries: ReadonlyArray<readonly [string, Readonly<Record<string, unknown>>]>
  ) => unknown;
  kind: 'record-fold';
  name: string;
  snapshot: (state: unknown) => unknown;
}>;

export type InternalIndexDef =
  | InternalBucketIndexDef
  | InternalKeyedIndexDef
  | InternalRecordFoldIndexDef
  | InternalSingletonIndexDef;

export type InternalAnyIndexHandle =
  | EditorBucketIndex<string | number>
  | EditorIndex
  | EditorKeyedIndex<string | number>;

const DEFAULT_MAX_KEYED_ENTRIES = 10_000;

const INDEX_DEFS = new WeakMap<object, InternalIndexDef>();

const SINGLETON_KEYS = new Set(['compute', 'equals']);
const KEYED_KEYS = new Set([
  'compute',
  'equals',
  'keyed',
  'maxEntries',
  'onCycle',
]);
const BUCKET_KEYS = new Set(['from', 'keys', 'order']);

const assertKnownKeys = (
  spec: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  mode: string
) => {
  for (const key of Object.keys(spec)) {
    if (!allowed.has(key)) {
      throw new TypeError(`Unknown defineIndex (${mode}) option "${key}".`);
    }
  }
};

/**
 * Define a standalone, demand-driven reactive index handle.
 *
 * Nominal by object identity (`name` is diagnostic only). Supports three modes:
 * - Singleton derived query: `{ compute(ctx), equals? }`
 * - Keyed Salsa DAG query: `{ keyed: true, compute(ctx, key), equals?, onCycle?, maxEntries? }`
 * - Incremental O(delta) record bucket index: `{ from, keys(record, id), order? }`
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
  if (typeof name !== 'string' || name.trim().length === 0) {
    throw new TypeError('defineIndex name must be a non-empty string.');
  }
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new TypeError('defineIndex spec must be an object.');
  }

  const raw = spec as Record<string, unknown>;
  const hasFrom = Object.hasOwn(raw, 'from') && raw.from !== undefined;
  const hasCompute = Object.hasOwn(raw, 'compute') && raw.compute !== undefined;
  const isKeyed = raw.keyed === true;

  if (hasFrom) {
    if (hasCompute || isKeyed) {
      throw new TypeError(
        `defineIndex("${name}") bucket mode ("from") cannot combine with "compute" or "keyed".`
      );
    }
    assertKnownKeys(raw, BUCKET_KEYS, 'bucket');
    if (!isRecordSetHandle(raw.from)) {
      throw new TypeError(
        `defineIndex("${name}") "from" must be a RecordSetHandle created with defineRecordSet.`
      );
    }
    if (typeof raw.keys !== 'function') {
      throw new TypeError(
        `defineIndex("${name}") bucket mode requires a "keys" function.`
      );
    }
    if (
      raw.order !== undefined &&
      raw.order !== 'id' &&
      raw.order !== 'record-order'
    ) {
      throw new TypeError(
        `defineIndex("${name}") "order" must be "id" or "record-order".`
      );
    }
    if (raw.order === 'record-order' && !raw.from.spec.orderField) {
      throw new TypeError(
        `defineIndex("${name}") order "record-order" requires "${raw.from.name}" to declare an orderField.`
      );
    }

    const order: 'id' | 'record-order' =
      raw.order === 'id'
        ? 'id'
        : raw.order === 'record-order' || Boolean(raw.from.spec.orderField)
          ? 'record-order'
          : 'id';

    const handle: EditorBucketIndex<string | number> = Object.freeze({
      kind: 'bucket' as const,
      name,
      '~index.handle': true as const,
    });

    INDEX_DEFS.set(
      handle,
      Object.freeze({
        from: raw.from,
        keys: raw.keys as InternalBucketIndexDef['keys'],
        kind: 'bucket' as const,
        name,
        order,
      })
    );

    return handle;
  }

  if (typeof raw.compute !== 'function') {
    throw new TypeError(
      `defineIndex("${name}") requires either "compute" or "from".`
    );
  }
  if (raw.equals !== undefined && typeof raw.equals !== 'function') {
    throw new TypeError(`defineIndex("${name}") "equals" must be a function.`);
  }

  if (isKeyed) {
    assertKnownKeys(raw, KEYED_KEYS, 'keyed');
    if (raw.onCycle !== undefined && typeof raw.onCycle !== 'function') {
      throw new TypeError(
        `defineIndex("${name}") "onCycle" must be a function.`
      );
    }
    if (
      raw.maxEntries !== undefined &&
      (typeof raw.maxEntries !== 'number' ||
        !Number.isInteger(raw.maxEntries) ||
        raw.maxEntries < 1)
    ) {
      throw new TypeError(
        `defineIndex("${name}") "maxEntries" must be a positive integer.`
      );
    }

    const handle: EditorKeyedIndex<string | number> = Object.freeze({
      kind: 'keyed' as const,
      name,
      '~index.handle': true as const,
    });

    INDEX_DEFS.set(
      handle,
      Object.freeze({
        compute: raw.compute as InternalKeyedIndexDef['compute'],
        equals:
          (raw.equals as (a: unknown, b: unknown) => boolean) ?? Object.is,
        kind: 'keyed' as const,
        maxEntries: raw.maxEntries ?? DEFAULT_MAX_KEYED_ENTRIES,
        name,
        ...(raw.onCycle
          ? { onCycle: raw.onCycle as InternalKeyedIndexDef['onCycle'] }
          : {}),
      })
    );

    return handle;
  }

  if (raw.keyed !== undefined && raw.keyed !== false) {
    throw new TypeError(
      `defineIndex("${name}") "keyed" must be true or omitted.`
    );
  }
  assertKnownKeys(raw, SINGLETON_KEYS, 'singleton');

  const handle: EditorIndex = Object.freeze({
    kind: 'singleton' as const,
    name,
    '~index.handle': true as const,
  });

  INDEX_DEFS.set(
    handle,
    Object.freeze({
      compute: raw.compute as InternalSingletonIndexDef['compute'],
      equals: (raw.equals as (a: unknown, b: unknown) => boolean) ?? Object.is,
      kind: 'singleton' as const,
      name,
    })
  );

  return handle;
}

/**
 * Define an internal incremental `#2` record-fold index returning a standard
 * `EditorIndex<TValue>`. Committed reads maintain `TState` in O(delta) with
 * early cutoff when `apply` returns `false`; ephemeral draft, lens, and frozen
 * reads evaluate cleanly from the active projected record store.
 *
 * @internal
 */
export function defineRecordFoldIndex<
  TSpec extends SchemaRecordSet,
  TState,
  TValue,
>(
  name: string,
  spec: Readonly<{
    apply: (
      state: TState,
      changes: ReadonlyArray<
        Readonly<{
          id: string;
          record: Readonly<Record<string, unknown>> | undefined;
        }>
      >
    ) => boolean;
    from: RecordSetHandle<string, TSpec>;
    init: (
      entries: ReadonlyArray<
        readonly [string, Readonly<Record<string, unknown>>]
      >
    ) => TState;
    snapshot: (state: TState) => TValue;
  }>
): EditorIndex<TValue> {
  if (typeof name !== 'string' || name.trim().length === 0) {
    throw new TypeError(
      'defineRecordFoldIndex name must be a non-empty string.'
    );
  }
  if (!isRecordSetHandle(spec.from)) {
    throw new TypeError(
      'defineRecordFoldIndex requires a `from` RecordSetHandle created by defineRecordSet.'
    );
  }
  if (
    typeof spec.init !== 'function' ||
    typeof spec.apply !== 'function' ||
    typeof spec.snapshot !== 'function'
  ) {
    throw new TypeError(
      'defineRecordFoldIndex requires `init`, `apply`, and `snapshot` functions.'
    );
  }

  const handle: EditorIndex<TValue> = Object.freeze({
    kind: 'singleton' as const,
    name,
    '~index.handle': true as const,
  });

  INDEX_DEFS.set(
    handle,
    Object.freeze({
      apply: spec.apply as InternalRecordFoldIndexDef['apply'],
      from: spec.from,
      init: spec.init,
      kind: 'record-fold' as const,
      name,
      snapshot: spec.snapshot as InternalRecordFoldIndexDef['snapshot'],
    })
  );

  return handle;
}

export const isEditorIndex = (
  value: unknown
): value is InternalAnyIndexHandle =>
  typeof value === 'object' && value !== null && INDEX_DEFS.has(value);

export const getIndexDefinition = (handle: unknown): InternalIndexDef => {
  if (typeof handle !== 'object' || handle === null) {
    throw new TypeError('Expected a defineIndex handle.');
  }
  const def = INDEX_DEFS.get(handle);

  if (!def) {
    throw new TypeError(
      'Unknown index handle; create indexes with defineIndex.'
    );
  }

  return def;
};

export const isValidIndexKey = (value: unknown): value is string | number =>
  typeof value === 'string' ||
  (typeof value === 'number' && Number.isFinite(value));

export const indexKeyTag = (key: string | number): string =>
  typeof key === 'number' ? `n:${String(key)}` : `s:${key}`;
