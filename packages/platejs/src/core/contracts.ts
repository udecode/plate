import type { Descendant, ElementNode, NodeKey, Path, Point } from './types';

/** Monotonic document revision counter for opaque ChangeSet boundaries. */
export type Revision = number & { readonly __revision?: unique symbol };

/** Branded durable block or inline element identity for ID-addressed or implicit ops. */
export type NodeId = string & { readonly __nodeId?: unique symbol };

/** Sibling insertion gap addressed by parent and preceding sibling identity. */
export interface Gap {
  readonly after: NodeId | null;
  readonly parent: NodeId;
}

/** Insertion mapping bias across concurrent edits (`-1`/`before` or `1`/`after`). */
export type Bias = -1 | 1 | 'after' | 'before';

/** Immutable cached reader epoch preventing per-block state allocation on mount. */
export interface Epoch {
  readonly readOnly: boolean;
  readonly revision: Revision;
  readonly schemaId?: string;
  readonly version: number;
}

/** Lazy ordered node sequence avoiding O(N) flat array materialization on live state. */
export interface NodeSeq<T = Descendant> extends Iterable<T> {
  readonly at: (index: number) => T | undefined;
  readonly length: number;
  readonly slice: (start?: number, end?: number) => readonly T[];
}

/** Live document snapshot backed by lazy NodeSeq containers instead of flat arrays. */
export interface DocumentTree {
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly revision: Revision;
  readonly root: NodeSeq;
  readonly roots: Readonly<Record<string, NodeSeq>>;
}

/** Local coordinate span in its declared owner and unit for exact commit effects. */
export interface EffectSpan {
  readonly from: number;
  readonly owner: NodeKey | string;
  readonly root: string;
  readonly to: number;
}

/** Exact transaction-recorded delta captured during apply without post-hoc path guesses. */
export type ExactEffect =
  | Readonly<{
      readonly after: EffectSpan | null;
      readonly before: EffectSpan | null;
      readonly owner: NodeKey | string;
      readonly tombstones?: readonly NodeKey[];
      readonly unit: 'children' | 'props' | 'utf16';
    }>
  | Readonly<{
      readonly from: EffectSpan;
      readonly key: NodeKey;
      readonly to: EffectSpan;
      readonly unit: 'move';
    }>
  | Readonly<{
      readonly key: string;
      readonly unit: 'field';
    }>
  | Readonly<{
      readonly collection: string;
      readonly ids: readonly string[];
      readonly unit: 'record';
    }>
  | Readonly<{
      readonly root: string;
      readonly unit: 'reset' | 'root' | 'selection';
    }>;

/**
 * Sealed opaque document change boundary decoupling View, Input, React, Codecs,
 * Table, Kits, and Pagination from whether core uses ID-addressed Ops or rooted Steps.
 */
export interface ChangeSet {
  readonly effects: readonly ExactEffect[];
  readonly from: Revision;
  readonly invert: () => ChangeSet;
  readonly mapPoint: (point: Point, bias?: Bias) => Point | null;
  readonly mapPos: (pos: number, bias?: Bias) => number;
  readonly to: Revision;
  readonly toWireJSON: () => unknown;
}

/** Stable local cursor yielded by OrderTree summary seeks. */
export interface OrderCursor<T, S> {
  readonly index: number;
  readonly item: T;
  readonly prefix: S;
}

/** Persistent balanced order-statistic tree parameterized by item and associative summary. */
export interface OrderTree<T, S> {
  readonly at: (index: number) => T | undefined;
  readonly length: number;
  readonly prefix: (index: number) => S;
  readonly range: (start: number, end: number) => Iterable<T>;
  readonly replace: (
    start: number,
    deleteCount: number,
    inserted: readonly T[]
  ) => OrderTree<T, S>;
  readonly seek: (
    predicate: (prefix: S, item: T) => boolean
  ) => OrderCursor<T, S> | null;
  readonly summary: S;
}

/** Range entry stored inside a ChunkedRangeSet. */
export interface ChunkedRangeEntry<T> {
  readonly from: number;
  readonly to: number;
  readonly value: T;
}

/** Chunked relative-offset range index enabling O(N/chunk) mapping across edits. */
export interface ChunkedRangeSet<T> {
  readonly between: (
    from: number,
    to: number,
    visit: (from: number, to: number, value: T) => boolean | void
  ) => void;
  readonly map: (changes: ChangeSet) => ChunkedRangeSet<T>;
  readonly size: number;
  readonly update: (options: {
    readonly add?: ReadonlyArray<ChunkedRangeEntry<T>>;
    readonly filter?: (from: number, to: number, value: T) => boolean;
  }) => ChunkedRangeSet<T>;
}

/** Disjoint child splice entry executed inside a single CoW BatchSpliceGroup. */
export interface BatchSpliceOp {
  readonly deleteCount: number;
  readonly index: number;
  readonly inserted: readonly Descendant[];
  readonly parentPath: Path;
}

/** Atomic batch of disjoint splices copying the shared ancestor spine once. */
export interface BatchSpliceGroup {
  readonly atomic: true;
  readonly ops: readonly BatchSpliceOp[];
  readonly ownerPath: Path;
  readonly root: string;
}

/** Safe static attribute value allowed in a compiled TileSpec. */
export type TileAttrValue = boolean | number | string | undefined;

/** Static wrapper element surrounding a compiled TileSpec shell. */
export interface TileWrapperSpec {
  readonly attrs?: Readonly<Record<string, TileAttrValue>>;
  readonly className?: string;
  readonly style?: Readonly<Record<string, string | number | undefined>>;
  readonly tag: string;
}

/** Named inert control slot declared beside editable content in a TileSpec. */
export interface TileSlotSpec {
  readonly name: string;
  readonly position: 'after' | 'before' | 'overlay';
}

/** Path-free static props bag passed to pure block tile compilers. */
export type BlockProps = Readonly<Record<string, unknown>> & {
  readonly type: string;
};

/**
 * Path-free pure DOM tile specification consumed by DOM, React, Static, and HTML codecs.
 * Never takes a document Path so prototypes compile once per type and clone safely.
 */
export interface TileSpec {
  readonly attrs?: Readonly<Record<string, TileAttrValue>>;
  readonly className?: string;
  readonly dependsOn?: readonly string[];
  readonly plainTextEligible?: boolean;
  readonly slots?: readonly TileSlotSpec[];
  readonly style?: Readonly<Record<string, string | number | undefined>>;
  readonly tag: string;
  readonly void?: boolean;
  readonly wrappers?: readonly TileWrapperSpec[];
}

/** Pure path-free block spec compiler taking only block props (never a Path). */
export type BlockSpecFn<TProps extends BlockProps = BlockProps> = (
  props: TProps
) => TileSpec;

/** Read-only element projection passed to path-free block queries. */
export type ReadonlyBlockNode = Readonly<ElementNode>;
