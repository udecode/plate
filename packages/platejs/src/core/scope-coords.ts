import { normalizeRoot } from './step-validate';
import type { RecordCollectionRef, Transaction } from './tx-types';
import type {
  Descendant,
  DocumentValue,
  Path,
  Point,
  Selection,
  Step,
} from './types';

declare const RAW: unique symbol;

/** Branded document path guaranteed to refer to raw canonical coordinates. Minted only inside `core/scope*.ts`. */
export type RawPath = Path & { readonly [RAW]: true };

/** Branded text point guaranteed to refer to raw canonical coordinates and raw offset. Minted only inside `core/scope*.ts`. */
export type RawPoint = Point & {
  readonly path: RawPath;
  readonly [RAW]: true;
};

type RawReadonlyRec = Readonly<Record<string, unknown>>;

/** Canonical step payload whose document paths are compiler-branded `RawPath`s. */
export type RawStep =
  | {
      readonly insert: string;
      readonly kind: 'spliceText';
      readonly offset: number;
      readonly path: RawPath;
      readonly removed: string;
      readonly root?: string;
    }
  | {
      readonly kind: 'setLeafMarks';
      readonly next: RawReadonlyRec;
      readonly path: RawPath;
      readonly prev: RawReadonlyRec;
      readonly root?: string;
    }
  | {
      readonly kind: 'setProps';
      readonly next: RawReadonlyRec;
      readonly path: RawPath;
      readonly prev: RawReadonlyRec;
      readonly root?: string;
    }
  | {
      readonly index: number;
      readonly insert: readonly Descendant[];
      readonly kind: 'spliceChildren';
      readonly path: RawPath;
      readonly removed: readonly Descendant[];
      readonly root?: string;
    }
  | {
      readonly from: RawPath;
      readonly fromRoot?: string;
      readonly kind: 'moveNode';
      readonly to: RawPath;
      readonly toRoot?: string;
    }
  | {
      readonly kind: 'splitNode';
      readonly path: RawPath;
      readonly position: number;
      readonly props: RawReadonlyRec;
      readonly root?: string;
    }
  | {
      readonly kind: 'joinNodes';
      readonly path: RawPath;
      readonly position: number;
      readonly prevProps: RawReadonlyRec;
      readonly root?: string;
    }
  | Extract<
      Step,
      { readonly kind: 'recordOp' | 'rootOp' | 'setMeta' | 'setSelection' }
    >
  | Extract<Step, { readonly kind?: undefined }>;

type BrandCoord<V> = [V] extends [Path]
  ? RawPath
  : [V] extends [Point]
    ? RawPoint
    : V extends Path
      ? RawPath | Exclude<V, Path>
      : V extends Point
        ? RawPoint | Exclude<V, Point>
        : V;

/** Preserves raw coordinate branding across `toRawOpts` / `resolveScopeOpts`. */
export type RawOpts<T> = T extends undefined
  ? undefined
  : T extends Record<string, unknown>
    ? {
        readonly [K in keyof T]: K extends 'after' | 'at' | 'before' | 'to'
          ? BrandCoord<T[K]>
          : T[K];
      } & { readonly [RAW]?: true }
    : T;

/** Scope coordinate resolver attached to scoped/lensed transactions. */
export interface TxScopeResolver {
  readonly assertSubtreeFullyVisible: (rawPath: RawPath, root?: string) => void;
  readonly canJoinAt: (viewPath: Path, root?: string) => boolean;
  readonly defaultRoot: string | undefined;
  readonly findRawPathForNode: (
    node: unknown,
    root?: string
  ) => RawPath | undefined;
  readonly findViewEntry: (
    target: unknown,
    root: string | undefined,
    matchOrigin: boolean
  ) => readonly [Descendant, Path, string | undefined] | undefined;
  readonly getViewChildren: (root?: string) => readonly Descendant[];
  readonly getViewDoc: () => DocumentValue;
  readonly getViewSelection: () => Selection | null;
  readonly getViewStoredMarks: () => Readonly<Record<string, unknown>> | null;
  readonly hasInsertProjection: boolean;
  readonly isProjected: boolean;
  readonly prepareInsertBlock: (node: Descendant) => Descendant;
  readonly readViewRecord: (col: RecordCollectionRef, id?: string) => unknown;
  readonly resolveRoot: (root?: string) => string | undefined;
  readonly toRawAt: (
    at: unknown,
    root?: string,
    insertRoot?: boolean
  ) => unknown;
  readonly toRawLeafPath: (path: Path, root?: string) => RawPath;
  readonly toRawMovePaths: (
    from: Path,
    to: Path,
    fromRoot?: string,
    toRoot?: string,
    postRemoval?: boolean
  ) => readonly [RawPath, RawPath];
  readonly toRawOpts: <T extends Record<string, unknown> | undefined>(
    opts: T,
    insertRoot?: boolean
  ) => RawOpts<T>;
  readonly toRawPath: (
    path: Path,
    use?: 'insert' | 'node',
    root?: string
  ) => RawPath;
  readonly toRawPoint: (
    point: Point,
    root?: string,
    deleteLen?: number
  ) => RawPoint;
  readonly toRawSelection: (sel: Selection | null) => Selection | null;
  readonly toRawTextPoint: (
    path: Path,
    offset: number,
    root?: string,
    deleteLen?: number
  ) => RawPoint;
  readonly txEditor?: import('./editor-types').Editor;
}

const TX_SCOPE_RESOLVERS =
  /*#__PURE__*/
  new WeakMap<object, TxScopeResolver>();

/** Branded empty raw root path. */
export const RAW_ROOT_PATH: RawPath = Object.freeze([]) as unknown as RawPath;

/** Internal minter used exclusively inside `core/scope*.ts` after coordinate validation/projection. */
export const mintRawPath = (path: Path): RawPath => path as RawPath;

/** Internal minter used exclusively inside `core/scope*.ts` after coordinate validation/projection. */
export const mintRawPoint = (point: Point): RawPoint => point as RawPoint;

/** Derives a parent `RawPath` from an already-validated `RawPath`. */
export const rawParent = (path: RawPath): RawPath =>
  mintRawPath(path.slice(0, -1));

/** Derives a child `RawPath` from an already-validated `RawPath`. */
export const rawChild = (path: RawPath, ...indices: number[]): RawPath =>
  mintRawPath([...path, ...indices]);

/** Slices a prefix of an already-validated `RawPath`. */
export const rawSlice = (
  path: RawPath,
  start?: number,
  end?: number
): RawPath => mintRawPath(path.slice(start, end));

/** Splits an already-validated `RawPath` into `[parentRawPath, lastIndex]`. */
export const rawParentAndIndex = (path: RawPath): readonly [RawPath, number] =>
  [mintRawPath(path.slice(0, -1)), path.at(-1) ?? 0] as const;

/** Derives a branded `RawPoint` from an already-validated `RawPath` and offset. */
export const makeRawPoint = (
  path: RawPath,
  offset: number,
  root?: string
): RawPoint =>
  (root !== undefined ? { offset, path, root } : { offset, path }) as RawPoint;

export const TX_FORWARD_TARGET = Symbol('tx-forward-target');

/** Attaches a scope coordinate resolver to a scoped transaction handle. */
export function attachTxScope(tx: object, resolver: TxScopeResolver): void {
  TX_SCOPE_RESOLVERS.set(tx, resolver);
}

/** Reads the active scope coordinate resolver for a transaction handle, if scoped. */
export function getTxScope(tx: object): TxScopeResolver | undefined {
  const direct = TX_SCOPE_RESOLVERS.get(tx);
  if (direct) return direct;
  const forwarded = (tx as Record<symbol, object | undefined>)[
    TX_FORWARD_TARGET
  ];
  return forwarded ? TX_SCOPE_RESOLVERS.get(forwarded) : undefined;
}

/** Resolves a view root name under the transaction's active scope. */
export function resolveScopeRoot(
  tx: Transaction,
  root?: string
): string | undefined {
  const scope = getTxScope(tx);
  return scope ? scope.resolveRoot(root) : normalizeRoot(root);
}

/** Resolves a view path to a compiler-branded `RawPath` through the active scope. */
export function resolveScopePath(
  tx: Transaction,
  path: Path,
  use: 'insert' | 'node' = 'node',
  root?: string
): RawPath {
  const scope = getTxScope(tx);
  return scope ? scope.toRawPath(path, use, root) : mintRawPath(path);
}

/** Resolves a view leaf or node path to a compiler-branded `RawPath` through the active scope. */
export function resolveScopeLeafPath(
  tx: Transaction,
  path: Path,
  root?: string
): RawPath {
  const scope = getTxScope(tx);
  return scope ? scope.toRawLeafPath(path, root) : mintRawPath(path);
}

/** Resolves a view `(path, offset)` text location as one unit to a compiler-branded `RawPoint`. */
export function resolveScopeTextPoint(
  tx: Transaction,
  path: Path,
  offset: number,
  root?: string,
  deleteLen = 0
): RawPoint {
  const scope = getTxScope(tx);
  return scope
    ? scope.toRawTextPoint(path, offset, root, deleteLen)
    : mintRawPoint({ offset, path });
}

/** Resolves a view selection to raw canonical coordinates through the active scope. */
export function resolveScopeSelection(
  tx: Transaction,
  sel: Selection | null
): Selection | null {
  const scope = getTxScope(tx);
  return scope ? scope.toRawSelection(sel) : sel;
}

/** Resolves a view options bag (`at`, `before`, `after`, `to`, `root`, `match`) to raw coordinates. */
export function resolveScopeOpts<T extends Record<string, unknown> | undefined>(
  tx: Transaction,
  opts: T,
  insertRoot = false
): RawOpts<T> {
  const scope = getTxScope(tx);
  return scope ? scope.toRawOpts(opts, insertRoot) : (opts as RawOpts<T>);
}

export const HIDDEN_VIEW_SEL = Symbol('hidden-view-sel');

/** Resolves verb options to raw coordinates, returning `HIDDEN_VIEW_SEL` when an implicit selection is hidden by the active lens. */
export function resolveVerbOpts<T extends Record<string, unknown> | undefined>(
  tx: Transaction,
  draft: { readonly curSel: Selection | null },
  opts: T,
  insertRoot = false
): RawOpts<T> | typeof HIDDEN_VIEW_SEL {
  const scope = getTxScope(tx);
  if (!scope) return opts as RawOpts<T>;
  if (
    scope.isProjected &&
    opts?.at === undefined &&
    draft.curSel !== null &&
    !scope.getViewSelection()
  ) {
    return HIDDEN_VIEW_SEL;
  }
  return scope.toRawOpts(opts, insertRoot);
}
