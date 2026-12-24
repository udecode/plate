import { pathIsAncestor, pathStartsWith } from '../clone';
import {
  extractFilterNodeTypes,
  findAncestor,
  intersectsRange,
  isEmptyNode,
  queryBounds,
  walkNodeEntries,
} from '../node-query';
import { isFunction, isNumber, isObj, isString } from '../plugin-utils';
import { countWork } from '../ports';
import { type Reader, readStateOf } from '../reader';
import { gridPaths, validPaths } from '../selected-cells';
import { explicitRootOf, trySelectionRoot } from '../selection-root';
import { normalizeMappedRoot } from '../step-mapping';
import { commonPathLength, isPointLike, isRangeLike } from '../tx-delete';
import { TX_DRAFT } from '../tx-internal';
import { optRoot } from '../tx-utils';
import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  type Point,
  type Selection,
  type TextNode,
} from '../types';
import {
  blockAt,
  blockCount,
  childrenGet,
  edgePointAtPath,
  findNodeEntryWithRoot,
  nodeGet,
  nodeKey,
  nodesPath,
  resolveEdgePoint,
  rootGet,
  rootsGet,
  valueGet,
} from './roots';

type ExtractPluginNode<P> = P extends { readonly __nodeType?: infer N }
  ? N extends ElementNode
    ? N
    : ElementNode
  : ElementNode;

export {
  blockAt,
  blockCount,
  childrenGet,
  edgePointAtPath,
  findNodeEntryWithRoot,
  nodeGet,
  nodeKey,
  nodesPath,
  resolveEdgePoint,
  rootGet,
  rootsGet,
  valueGet,
};

/** Filter and traversal options for `nodesEntries`, `nodesFind`, `nodesSome`, and `nodesAbove`. */
export interface QueryNodesOptions {
  readonly at?: any;
  readonly match?: (node: Descendant, path: Path) => boolean;
  readonly mode?: 'all' | 'highest' | 'lowest';
  readonly reverse?: boolean;
  readonly root?: string | null;
  readonly type?: unknown;
  readonly voids?: boolean;
  readonly [key: string]: unknown;
}

/** Filter and traversal options for `nodesBlocks` and `nodesBlock`. */
export interface QueryBlocksOptions {
  readonly at?: any;
  readonly coverage?: string;
  readonly match?: (node: ElementNode, path: Path) => boolean;
  readonly mode?: 'all' | 'highest' | 'lowest';
  readonly root?: string | null;
  readonly type?: unknown;
}

/** Finds a single `[node, path]` entry by path, point, selection, node reference, key, or id. */
export function nodesGet<T extends Descendant>(
  reader: Reader,
  at: Path | Descendant | NodeKey | Point | Selection | string | undefined,
  opts: {
    readonly match: (node: Descendant, path: Path) => node is T;
    readonly root?: string | null;
  }
): readonly [T, Path] | undefined;
export function nodesGet<P extends { readonly key: string }>(
  reader: Reader,
  at: Path | Descendant | NodeKey | Point | Selection | string | undefined,
  opts: Record<string, unknown> & { readonly type: P }
): readonly [ExtractPluginNode<P> & Record<string, unknown>, Path] | undefined;
export function nodesGet<T extends ElementNode>(
  reader: Reader,
  at: T,
  opts?: string | Record<string, unknown> | null
): readonly [T, Path] | undefined;
export function nodesGet(
  reader: Reader,
  at?: Path | Descendant | NodeKey | Point | Selection | string,
  opts?: string | Record<string, unknown> | null
): readonly [Descendant, Path] | undefined;
export function nodesGet(
  reader: Reader,
  at?: Path | Descendant | NodeKey | Point | Selection | string,
  opts?: string | Record<string, unknown> | null
): readonly [Descendant, Path] | undefined {
  const root = isString(opts) ? opts : explicitRootOf(opts);
  const locPath = Array.isArray(at)
    ? at
    : isPointLike(at)
      ? at.path
      : isRangeLike(at)
        ? at.anchor.path
        : null;
  let found: readonly [Descendant, Path] | undefined;
  if (locPath) {
    const effRoot = root ?? (isObj(at) ? explicitRootOf(at) : undefined);
    const node = nodeGet(reader, locPath, effRoot);
    if (node) found = [node, locPath];
  } else found = findNodeEntryWithRoot(reader, at, root)?.entry;
  if (!found || !isObj(opts)) return found;
  const types = extractFilterNodeTypes(opts.type);
  return (types && (!isElementNode(found[0]) || !types.has(found[0].type))) ||
    (isFunction(opts.match) && !(opts.match as any)(found[0], found[1]))
    ? undefined
    : found;
}

/** Returns the parent `[ElementNode, Path]` of `at`, or `undefined` at the top level. */
export function nodesParent(
  reader: Reader,
  at: Path | Descendant | NodeKey,
  root?: string | null
): readonly [ElementNode, Path] | undefined {
  const path = Array.isArray(at) ? at : nodesPath(reader, at, root);
  if (!path || path.length <= 1) return undefined;
  const parentPath = path.slice(0, -1);
  const parent = nodeGet(reader, parentPath, root);
  return isElementNode(parent) ? ([parent, parentPath] as const) : undefined;
}

/** Returns the child list of the element at `at`, or top-level children when omitted. */
export function nodesChildren(
  reader: Reader,
  at?: Path | Selection | string,
  root?: string | null
): readonly Descendant[] {
  if (isString(at)) return childrenGet(reader, at);
  if (!Array.isArray(at) || !at.length) return childrenGet(reader, root);
  const parent = nodeGet(reader, at, root);
  return isElementNode(parent) ? parent.children : [];
}

/** Lazily iterates `[node, path]` entries matching `opts` in visible document order. */
export function nodesEntries<T extends Descendant>(
  reader: Reader,
  opts: QueryNodesOptions & {
    readonly match: (node: Descendant, path: Path) => node is T;
  }
): IterableIterator<readonly [T, Path]>;
export function nodesEntries<P extends { readonly key: string }>(
  reader: Reader,
  opts: QueryNodesOptions & { readonly type: P }
): IterableIterator<
  readonly [ExtractPluginNode<P> & Record<string, unknown>, Path]
>;
export function nodesEntries(
  reader: Reader,
  opts: QueryNodesOptions & { readonly type: string }
): IterableIterator<readonly [ElementNode, Path]>;
export function nodesEntries(
  reader: Reader,
  opts?: QueryNodesOptions
): IterableIterator<readonly [Descendant, Path]>;
export function* nodesEntries(
  reader: Reader,
  opts?: QueryNodesOptions
): IterableIterator<readonly [Descendant, Path]> {
  const rawAt = opts?.at;
  let scopePath: Path | null = null;
  let bounds: readonly [Path, Path] | null = null;
  let root: string | undefined = opts?.root ?? undefined;
  if (Array.isArray(rawAt)) {
    scopePath = rawAt.length ? (rawAt as Path) : null;
  } else if (isString(rawAt) || isNumber(rawAt)) {
    const hit = findNodeEntryWithRoot(reader, rawAt, root);
    if (!hit) return;
    scopePath = hit.entry[1].length ? hit.entry[1] : null;
    ({ root } = hit);
  } else if (isObj(rawAt)) {
    root ??= explicitRootOf(rawAt);
    bounds = queryBounds(rawAt);
  }
  const it = walkNodeEntries(
    (p) => nodeGet(reader, p, root),
    blockCount(reader, root),
    (i) => blockAt(reader, i, root) ?? undefined,
    {
      bounds,
      match: opts?.match,
      onVisit: (checkRange) => {
        countWork('walkedSlots');
        if (checkRange) countWork('tokenRangeVisits');
      },
      scopePath,
      types: extractFilterNodeTypes(opts?.type),
    }
  );
  if (opts?.reverse) yield* [...it].reverse();
  else yield* it;
}

const withTextSelAt = (
  reader: Reader,
  opts: QueryNodesOptions | undefined,
  checkRoot = false
): QueryNodesOptions | undefined => {
  const sel = readStateOf(reader).selection;
  return opts?.at === undefined &&
    sel?.kind === 'text' &&
    (!checkRoot ||
      opts?.root === undefined ||
      normalizeMappedRoot(opts.root) === normalizeMappedRoot(sel.root))
    ? { ...opts, at: sel }
    : opts;
};

/** Collects all `[node, path]` entries matching `opts` into an array. */
export const nodesToArray = (
  reader: Reader,
  opts?: QueryNodesOptions
): Array<readonly [Descendant, Path]> => [...nodesEntries(reader, opts)];

/** Returns the first `[node, path]` matching `opts` (defaulting to the current selection). */
export const nodesFind = (reader: Reader, opts?: QueryNodesOptions) =>
  nodesEntries(reader, withTextSelAt(reader, opts, true)).next().value;

/** Returns true when at least one visible node matches `opts`. */
export const nodesSome = (reader: Reader, opts?: QueryNodesOptions): boolean =>
  !nodesEntries(reader, opts ? withTextSelAt(reader, opts) : opts).next().done;

type QueryAboveOptions = {
  readonly at?: unknown;
  readonly match?: (node: ElementNode, path: Path) => boolean;
  readonly root?: string;
  readonly type?: unknown;
  readonly [key: string]: unknown;
};

/** Returns the nearest matching ancestor `[ElementNode, Path]` above `opts.at` (or selection). */
export function nodesAbove<T extends ElementNode>(
  reader: Reader,
  opts: QueryAboveOptions & {
    readonly match: (node: ElementNode, path: Path) => node is T;
  }
): readonly [T, Path] | undefined;
export function nodesAbove<P extends { readonly key: string }>(
  reader: Reader,
  opts: QueryAboveOptions & { readonly type: P }
): readonly [ExtractPluginNode<P> & Record<string, unknown>, Path] | undefined;
export function nodesAbove(
  reader: Reader,
  opts?: QueryAboveOptions
): readonly [ElementNode, Path] | undefined;
export function nodesAbove(
  reader: Reader,
  opts?: QueryAboveOptions
): readonly [ElementNode, Path] | undefined {
  const rawAt: any = opts?.at ?? readStateOf(reader).selection;
  if (
    !opts?.at &&
    opts?.root &&
    rawAt?.kind === 'text' &&
    (rawAt.root ?? 'main') !== opts.root
  ) {
    return undefined;
  }
  const isKey = isNumber(rawAt) || isString(rawAt);
  const hit = isKey
    ? findNodeEntryWithRoot(reader, rawAt, opts?.root)
    : undefined;
  const paths: readonly Path[] = Array.isArray(rawAt)
    ? [rawAt]
    : hit
      ? [hit.entry[1]]
      : isRangeLike(rawAt)
        ? TX_DRAFT in reader
          ? [rawAt.anchor.path]
          : [rawAt.anchor.path, rawAt.focus.path]
        : isObj(rawAt) && rawAt.kind === 'node' && Array.isArray(rawAt.paths)
          ? (rawAt.paths as readonly Path[])
          : isObj(rawAt) && Array.isArray(rawAt.path)
            ? [rawAt.path as Path]
            : [];
  const first = paths[0];
  if (!first) return undefined;
  let len = first.length;
  let allEq = true;
  for (let i = 1; i < paths.length; i += 1) {
    const shared = commonPathLength(first, paths[i]);
    if (shared !== first.length || shared !== paths[i].length) allEq = false;
    len = Math.min(len, shared);
  }
  return findAncestor(
    (p, r) => nodeGet(reader, p, r),
    first,
    isKey ? hit?.root : (opts?.root ?? explicitRootOf(rawAt)),
    extractFilterNodeTypes(opts?.type),
    opts?.match,
    allEq ? len - 1 : len
  );
}

/** Collects all visible block `[ElementNode, Path]` entries matching `opts`. */
export function nodesBlocks(
  reader: Reader,
  opts?: QueryBlocksOptions
): Array<readonly [ElementNode, Path]> {
  const { schema, selection } = readStateOf(reader);
  const at =
    opts?.at !== undefined
      ? opts.at
      : opts?.mode !== undefined || opts?.coverage !== undefined
        ? selection
        : undefined;
  const root =
    opts?.root ??
    (isObj(at)
      ? (explicitRootOf(at) ?? trySelectionRoot(at as any))
      : undefined);
  const mode = opts?.mode ?? 'all';
  const types = extractFilterNodeTypes(opts?.type);
  const match = opts?.match;
  const sel = isObj(at) && 'kind' in at ? (at as unknown as Selection) : null;
  const cells = sel?.kind === 'grid' ? gridPaths(sel) : null;
  const nodePaths = sel?.kind === 'node' ? validPaths(sel.paths) : null;
  const scope: Path | null = Array.isArray(at) && at.length ? at : null;
  const scopeNode = scope && nodeGet(reader, scope, root);
  const scopeBlock =
    isElementNode(scopeNode) && !schema.isInline(scopeNode.type);
  const bounds =
    !cells && !nodePaths?.length && !scope ? queryBounds(at) : null;
  const out: Array<readonly [ElementNode, Path]> = [];
  const walk = (nodes: readonly Descendant[], prefix: Path): boolean => {
    const start = out.length;
    for (let i = 0; i < nodes.length; i += 1) {
      const n = nodes[i];
      const p = [...prefix, i];
      if (!isElementNode(n) || schema.isInline(n.type)) continue;
      if (scope) {
        if (pathIsAncestor(p, scope) && scopeBlock) {
          walk(n.children, p);
          continue;
        }
        if (!pathStartsWith(p, scope) && !pathIsAncestor(p, scope)) continue;
      }
      if (
        (nodePaths?.length &&
          !nodePaths.some(
            (np) => pathStartsWith(p, np) || pathIsAncestor(p, np)
          )) ||
        !intersectsRange(p, bounds)
      ) {
        continue;
      }
      const ok = (!types || types.has(n.type)) && (!match || match(n, p));
      if (ok && mode !== 'lowest') out.push([n, p]);
      if (ok && mode === 'highest') continue;
      if (!walk(n.children, p) && ok && mode === 'lowest') out.push([n, p]);
    }
    return out.length > start;
  };
  if (cells !== null) {
    for (const cellPath of cells) {
      const cell = nodeGet(reader, cellPath, root);
      if (isElementNode(cell)) walk(cell.children, cellPath);
    }
  } else walk(childrenGet(reader, root), []);
  return out;
}

/** Returns the primary visible block `[ElementNode, Path]` matching `opts`. */
export function nodesBlock(
  reader: Reader,
  opts?: QueryBlocksOptions
): readonly [ElementNode, Path] | undefined {
  const state = readStateOf(reader);
  return nodesBlocks(reader, {
    ...(opts?.at === undefined && state.selection !== null
      ? { at: state.selection }
      : {}),
    mode: opts?.mode ?? 'lowest',
    ...opts,
  })[0];
}

/** Finds a visible element by its persistent `id`, returning `{ key, node, path, root? }` or `null`. */
export function nodesById(
  reader: Reader,
  id: string | undefined,
  root?: string | null
) {
  const state = readStateOf(reader);
  const hit = id ? findNodeEntryWithRoot(reader, id, root, true) : null;
  if (!hit || !isElementNode(hit.entry[0]) || hit.entry[0].id !== id) {
    return null;
  }
  const [node, path] = hit.entry;
  const effectiveRoot =
    hit.root ?? (state.root && state.root !== 'main' ? state.root : undefined);
  return {
    key: String(state.getNodeKey ? state.getNodeKey(node) : '') as NodeKey,
    node,
    path,
    ...optRoot(effectiveRoot),
  };
}

/** Returns all visible block elements whose `type` matches `type`. */
export const nodesByType = (
  reader: Reader,
  type: unknown,
  opts?: QueryNodesOptions
) =>
  extractFilterNodeTypes(type)?.size
    ? nodesBlocks(reader, { ...opts, match: undefined, type }).map(
        ([node, path]) => ({ node, path })
      )
    : [];

/** Returns the first visible `[node, path]` at `at` (or `[0]`), if present. */
export function nodesFirst(
  reader: Reader,
  at?: Path | Selection,
  root?: string
) {
  const p = Array.isArray(at) && at.length ? at : [0];
  const n = nodeGet(reader, p, root);
  return n ? ([n, p] as const) : undefined;
}

/** Returns the last top-level `[node, path]` in `root`, if present. */
export function nodesLast(reader: Reader, root?: string) {
  const kids = childrenGet(reader, root);
  const idx = kids.length - 1;
  return idx >= 0 ? ([kids[idx], [idx]] as const) : undefined;
}

/** Returns the `TextNode` at path `at`, or `null` when missing or non-text. */
export function nodesLeaf(
  reader: Reader,
  at?: Path | Selection,
  root?: string
): TextNode | null {
  const n = Array.isArray(at) ? nodeGet(reader, at, root) : null;
  return isTextNode(n) ? n : null;
}

/** Returns true when `at` (or the root) contains no non-void text content. */
export function nodesIsEmpty(
  reader: Reader,
  at?: Descendant | Path | Selection,
  root?: string
): boolean {
  if (!at) return !childrenGet(reader, root).length;
  const node = Array.isArray(at)
    ? nodeGet(reader, at, root)
    : 'children' in at || 'text' in at
      ? at
      : null;
  return (
    !node || isEmptyNode(node, (c) => readStateOf(reader).schema.isVoid(c.type))
  );
}

/** Returns true when `node` is an inline element in `reader`'s schema. */
export const nodesIsInline = (reader: Reader, node: Descendant) =>
  isElementNode(node) && readStateOf(reader).schema.isInline(node.type);

/** Returns true when `node` is a void element in `reader`'s schema. */
export const nodesIsVoid = (reader: Reader, node: Descendant) =>
  isElementNode(node) && readStateOf(reader).schema.isVoid(node.type);

/** Returns true when `node` is non-void and not authored-deleted. */
export function nodesIsContent(reader: Reader, node: Descendant): boolean {
  const raw = (node as Record<string, unknown>).authored;
  return (
    !(
      raw &&
      (Array.isArray(raw) ? raw : [raw]).some(
        (item) => isObj(item) && item.kind === 'delete'
      )
    ) && !nodesIsVoid(reader, node)
  );
}
