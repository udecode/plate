import type {
  EditorDocumentValue,
  EditorElementEntry,
  EditorRootEntry,
  EditorStateField,
  EditorStateSchemaApi,
  NamedRootKey,
  NodeKey,
  PluginReference,
  ReadValue,
} from './editor';
import type { Element, ReadElement } from './element';
import type { EditorJsonValue } from './json';
import type { Descendant, Node, ReadNode } from './node';
import type { Path } from './path';
import type {
  RecordSetHandle,
  RecordValueOfSpec,
  SchemaRecordSet,
} from './schema';

/** Element entry returned by `ctx.nodes.byType(...)` without path tracking. */
export type IndexElementEntry<TElement extends Element = Element> = Readonly<{
  key: NodeKey;
  node: TElement;
}>;

/** Element entry returned by `ctx.nodes.byType(..., { paths: true })` with path tracking. */
export type IndexElementPathEntry<TElement extends Element = Element> =
  Readonly<{
    key: NodeKey;
    node: TElement;
    path: Path;
  }>;

/** Pure, schema-revision-tracked schema inspection view exposed inside `defineIndex`. */
export type IndexSchemaView = Readonly<{
  allowsElementType: EditorStateSchemaApi['allowsElementType'];
  element: EditorStateSchemaApi['element'];
  /** Return the configured element type string for an installed plugin descriptor or name, or `undefined`. */
  elementType: (plugin: PluginReference | string) => string | undefined;
  getElementBehavior: EditorStateSchemaApi['getElementBehavior'];
  getElementContentRoots: EditorStateSchemaApi['getElementContentRoots'];
  getElementSlicePolicy: EditorStateSchemaApi['getElementSlicePolicy'];
  getProperty: EditorStateSchemaApi['getProperty'];
  getVocabulary: EditorStateSchemaApi['getVocabulary'];
  hasContentRoots: EditorStateSchemaApi['hasContentRoots'];
  identity: EditorStateSchemaApi['identity'];
  isAtom: EditorStateSchemaApi['isAtom'];
  isBlock: EditorStateSchemaApi['isBlock'];
  isElementTypeInGroup: EditorStateSchemaApi['isElementTypeInGroup'];
  isInline: EditorStateSchemaApi['isInline'];
  /** Return whether `plugin` is currently installed on this editor. */
  isInstalled: (plugin: PluginReference | string) => boolean;
  isIsolating: EditorStateSchemaApi['isIsolating'];
  isMarkableVoid: EditorStateSchemaApi['isMarkableVoid'];
  isObject: EditorStateSchemaApi['isObject'];
  isReadOnly: EditorStateSchemaApi['isReadOnly'];
  isSelectable: EditorStateSchemaApi['isSelectable'];
  isVoid: EditorStateSchemaApi['isVoid'];
  property: EditorStateSchemaApi['property'];
}>;

/** Tracked node read API exposed inside `defineIndex` compute callbacks. */
export type IndexReadNodesApi = Readonly<{
  /** Return ancestor elements of `key` from outermost to immediate parent (tracked per ancestor). */
  ancestors: (key: NodeKey, root?: NamedRootKey) => readonly ReadElement[];
  /** Lookup one element across all roots by its stored `id` (tracks both hits and `null` misses). */
  byId: (id: string) => EditorElementEntry | null;
  /** Query elements of one or more persisted types in document order via `Topology` in O(K log N). */
  byType: {
    (
      types: string | readonly string[],
      options: Readonly<{ paths: true; root?: NamedRootKey }>
    ): readonly IndexElementPathEntry[];
    (
      types: string | readonly string[],
      options?: Readonly<{ paths?: false; root?: NamedRootKey }>
    ): readonly IndexElementEntry[];
  };
  /** Read root children for the active root or an explicit named root (tracks that root's tree). */
  children: (root?: NamedRootKey) => ReadValue;
  /** Read whether a node is active content under the current authored projection (tracks authored verdicts). */
  isContent: (node: Node) => boolean;
  /** Read one node by `NodeKey` without tracking its path (tracks node content and presence). */
  node: (key: NodeKey, root?: NamedRootKey) => ReadNode | undefined;
  /** Read the current `Path` of one `NodeKey` (tracks presence and root structure). */
  path: (key: NodeKey, root?: NamedRootKey) => Path | undefined;
}>;

/** Tracked record read API exposed inside `defineIndex` compute callbacks. */
export type IndexReadRecordsApi = Readonly<{
  count: (set: string | RecordSetHandle) => number;
  entries: <THandle extends RecordSetHandle | string>(
    set: THandle
  ) => ReadonlyArray<
    readonly [
      string,
      THandle extends RecordSetHandle
        ? RecordValueOfSpec<THandle['spec']>
        : Readonly<Record<string, EditorJsonValue>>,
    ]
  >;
  get: <THandle extends RecordSetHandle | string>(
    set: THandle,
    id: string
  ) =>
    | (THandle extends RecordSetHandle
        ? RecordValueOfSpec<THandle['spec']>
        : Readonly<Record<string, EditorJsonValue>>)
    | undefined;
  getField: {
    <
      THandle extends RecordSetHandle,
      TField extends Extract<keyof RecordValueOfSpec<THandle['spec']>, string>,
    >(
      set: THandle,
      id: string,
      field: TField
    ): RecordValueOfSpec<THandle['spec']>[TField] | undefined;
    (set: string, id: string, field: string): EditorJsonValue | undefined;
  };
  has: (set: string | RecordSetHandle, id: string) => boolean;
  ids: (set: string | RecordSetHandle) => readonly string[];
  ordered: <THandle extends RecordSetHandle | string>(
    set: THandle
  ) => ReadonlyArray<
    readonly [
      string,
      THandle extends RecordSetHandle
        ? RecordValueOfSpec<THandle['spec']>
        : Readonly<Record<string, EditorJsonValue>>,
    ]
  >;
}>;

/** Tracked read context passed to `defineIndex` compute and `onCycle` callbacks. */
export type IndexReadContext = Readonly<{
  getField: <TValue>(field: EditorStateField<TValue>) => TValue;
  index: EditorIndexReader;
  key: (node: Descendant) => NodeKey;
  nodes: IndexReadNodesApi;
  records: IndexReadRecordsApi;
  root: NamedRootKey | undefined;
  roots: () => readonly EditorRootEntry[];
  schema: IndexSchemaView;
  text: Readonly<{
    /** Concatenate content text inside `node`, skipping void and non-content subtrees (tracks authored). */
    content: (node: Descendant) => string;
  }>;
  /** Read the complete stored document value across all roots and document records (tracks all roots, records, and state fields). */
  value: () => EditorDocumentValue<ReadValue>;
}>;

declare const indexKeyOutWitness: unique symbol;
declare const indexKeyInWitness: unique symbol;
declare const indexValueWitness: unique symbol;

/** Singleton derived index handle. Nominal by object identity (`name` is diagnostic only). */
export interface EditorIndex<out TValue = unknown> {
  readonly kind: 'singleton';
  readonly name: string;
  readonly '~index.handle': true;
  readonly [indexValueWitness]?: TValue;
}

/** Keyed Salsa DAG index handle. Nominal by object identity (`name` is diagnostic only). */
export interface EditorKeyedIndex<
  TKey extends string | number = string,
  out TValue = unknown,
> {
  readonly kind: 'keyed';
  readonly name: string;
  readonly '~index.handle': true;
  readonly [indexKeyInWitness]?: (key: TKey) => void;
  readonly [indexKeyOutWitness]?: TKey;
  readonly [indexValueWitness]?: TValue;
}

/**
 * Covariant string-key handle helper for `dependsOn` matching `string` and
 * string-literal-union keyed/bucket indexes while rejecting numeric keys.
 *
 * @internal
 */
export interface EditorStringKeyIndexHandle {
  readonly kind: 'bucket' | 'keyed';
  readonly name: string;
  readonly '~index.handle': true;
  readonly [indexKeyOutWitness]?: string;
}

/**
 * Covariant number-key handle helper for `dependsOn` matching `number` and
 * number-literal-union keyed/bucket indexes while rejecting string keys.
 *
 * @internal
 */
export interface EditorNumberKeyIndexHandle {
  readonly kind: 'bucket' | 'keyed';
  readonly name: string;
  readonly '~index.handle': true;
  readonly [indexKeyOutWitness]?: number;
}

/**
 * Contravariant key-acceptance handle helper for `dependsOn` matching ONLY mixed
 * `string | number` keyed and bucket indexes without admitting mismatched keys.
 *
 * @internal
 */
export interface EditorMixedKeyIndexHandle {
  readonly kind: 'bucket' | 'keyed';
  readonly name: string;
  readonly '~index.handle': true;
  readonly [indexKeyInWitness]?: (key: string | number) => void;
}

/** Incremental O(delta) inverted bucket index handle over a typed record set. */
export interface EditorBucketIndex<TKey extends string | number = string> {
  readonly kind: 'bucket';
  readonly name: string;
  readonly '~index.handle': true;
  readonly [indexKeyInWitness]?: (key: TKey) => void;
  readonly [indexKeyOutWitness]?: TKey;
  readonly [indexValueWitness]?: readonly string[];
}

/** Callable index reader exposed on `editor.read.index`, `state.index`, `tx.index`, and `ctx.index`. */
export type EditorIndexReader = {
  <TValue>(index: EditorIndex<TValue>): TValue;
  <TKey extends string | number, TValue>(
    index: EditorKeyedIndex<TKey, TValue>,
    key: NoInfer<TKey>
  ): TValue;
  <TKey extends string | number>(
    index: EditorBucketIndex<TKey>,
    key: NoInfer<TKey>
  ): readonly string[];
};

/** Specification for a singleton derived index. */
export type SingletonIndexSpec<TValue> = Readonly<{
  compute: (ctx: IndexReadContext) => TValue;
  equals?: (previous: TValue, next: TValue) => boolean;
  from?: never;
  keyed?: never;
}>;

/** Specification for a keyed Salsa DAG index. */
export type KeyedIndexSpec<
  TValue,
  TKey extends string | number = string,
> = Readonly<{
  compute: (ctx: IndexReadContext, key: TKey) => TValue;
  equals?: (previous: TValue, next: TValue) => boolean;
  from?: never;
  keyed: true;
  maxEntries?: number;
  onCycle?: (
    ctx: IndexReadContext,
    key: NoInfer<TKey>,
    cycle: readonly string[]
  ) => NoInfer<TValue>;
}>;

/** Specification for an incremental O(delta) record bucket index. */
export type BucketIndexSpec<
  TSpec extends SchemaRecordSet,
  TKey extends string | number = string,
> = Readonly<{
  compute?: never;
  from: RecordSetHandle<string, TSpec>;
  keyed?: never;
  keys: (
    record: RecordValueOfSpec<NoInfer<TSpec>>,
    id: string
  ) => readonly TKey[];
  order?: 'id' | 'record-order';
}>;

/** Error thrown when a derived index encounters a dependency cycle and no `onCycle` handler is defined. */
export class EditorIndexCycleError extends Error {
  readonly cycle: readonly string[];

  constructor(cycle: readonly string[]) {
    super(`Editor index cycle detected: ${cycle.join(' -> ')}`);
    this.name = 'EditorIndexCycleError';
    this.cycle = Object.freeze([...cycle]);
  }
}
