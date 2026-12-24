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

type BrandStepPath<S> = S extends { readonly kind: 'moveNode' }
  ? Omit<S, 'from' | 'to'> & { readonly from: RawPath; readonly to: RawPath }
  : S extends { readonly path: Path }
    ? Omit<S, 'path'> & { readonly path: RawPath }
    : S;

/** Canonical step payload whose document paths are compiler-branded `RawPath`s. */
export type RawStep = BrandStepPath<Step>;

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

const TX_FORWARD_TARGET = Symbol('tx-forward-target');

export const attachTxScope = (tx: object, resolver: TxScopeResolver): void => {
  TX_SCOPE_RESOLVERS.set(tx, resolver);
};

export const getTxScope = (tx: object): TxScopeResolver | undefined => {
  const direct = TX_SCOPE_RESOLVERS.get(tx);
  if (direct) return direct;
  const fwd = (tx as Record<symbol, object | undefined>)[TX_FORWARD_TARGET];
  return fwd ? TX_SCOPE_RESOLVERS.get(fwd) : undefined;
};

export const resolveScopeRoot = (tx: Transaction, root?: string) =>
  getTxScope(tx)?.resolveRoot(root) ?? normalizeRoot(root);

export const resolveScopePath = (
  tx: Transaction,
  path: Path,
  use: 'insert' | 'node' = 'node',
  root?: string
): RawPath => getTxScope(tx)?.toRawPath(path, use, root) ?? mintRawPath(path);

export const resolveScopeLeafPath = (
  tx: Transaction,
  path: Path,
  root?: string
): RawPath => getTxScope(tx)?.toRawLeafPath(path, root) ?? mintRawPath(path);

export const resolveScopeTextPoint = (
  tx: Transaction,
  path: Path,
  offset: number,
  root?: string,
  deleteLen = 0
): RawPoint =>
  getTxScope(tx)?.toRawTextPoint(path, offset, root, deleteLen) ??
  mintRawPoint({ offset, path });

export const resolveScopeSelection = (
  tx: Transaction,
  sel: Selection | null
): Selection | null => {
  const scope = getTxScope(tx);
  return scope ? scope.toRawSelection(sel) : sel;
};

export const resolveScopeOpts = <T extends Record<string, unknown> | undefined>(
  tx: Transaction,
  opts: T,
  insertRoot = false
): RawOpts<T> =>
  getTxScope(tx)?.toRawOpts(opts, insertRoot) ?? (opts as RawOpts<T>);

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
