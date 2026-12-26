import { chunkedGet, snapshotDocument } from '../chunk-list';
import { getNodeAt, getOwn, isSafeObjectKey } from '../clone';
import { getDocRootNodes } from '../commit-pipeline';
import {
  findInRootList,
  findInTxDraft,
  searchNodeEntries,
} from '../node-index';
import { findEdgeTextPointIn } from '../node-query';
import { isString } from '../plugin-utils';
import { countWork } from '../ports';
import { type Reader, type ReadState, readStateOf } from '../reader';
import { TX_DRAFT } from '../tx-internal';
import type { TxDraft } from '../tx-types';
import { optRoot, visitAllRootRefs } from '../tx-utils';
import type {
  Descendant,
  DocumentValue,
  ElementNode,
  NodeKey,
  Path,
  Point,
} from '../types';

const liveState = (reader: Reader): ReadState | null => {
  const s = readStateOf(reader);
  return s.destroyed ? null : s;
};

const queryRoot = (s: ReadState, root?: string | null): string | undefined => {
  const r = root === null ? undefined : (root ?? s.root);
  return r === 'main' ? undefined : r;
};

const mainChunks = (s: ReadState, r: string | undefined) =>
  r === undefined && !s.isProjected ? s.getChunks?.(undefined) : null;

/** Returns the visible `DocumentValue` from `reader` (projected when inside a lens or authored view). */
export const valueGet = (
  reader: Reader
): DocumentValue & {
  readonly children: readonly ElementNode[];
  readonly [key: string]: unknown;
} => {
  const s = liveState(reader);
  return (s ? snapshotDocument(s.doc) : { children: [] }) as DocumentValue & {
    readonly children: readonly ElementNode[];
    readonly [key: string]: unknown;
  };
};

/** Returns the visible top-level children for `root` (defaults to the active root). */
export const childrenGet = (
  reader: Reader,
  root?: string | null
): ReadonlyArray<ElementNode & { readonly children: readonly any[] }> => {
  const s = liveState(reader);
  return (s ? getDocRootNodes(s.doc, queryRoot(s, root)) : []) as ReadonlyArray<
    ElementNode & { readonly children: readonly any[] }
  >;
};

/** Returns the visible children of a named root (or `'main'`), or `undefined` if absent. */
export const rootGet = (
  reader: Reader,
  name: string
): ReadonlyArray<ElementNode & { readonly children: readonly any[] }> =>
  (!isSafeObjectKey(name)
    ? undefined
    : name === 'main'
      ? childrenGet(reader, 'main')
      : getOwn(liveState(reader)?.doc.roots, name)) as unknown as ReadonlyArray<
    ElementNode & { readonly children: readonly any[] }
  >;

/** Lists all visible named roots along with their owning element references. */
export function rootsGet(reader: Reader) {
  const state = liveState(reader);
  const roots = state?.doc.roots;
  const rootNames = roots ? Object.keys(roots) : [];
  if (!state || !roots || !rootNames.length) return [];
  countWork('orderedRoots', rootNames.length);
  const owners = new Map<
    string,
    Array<{
      readonly key: NodeKey;
      readonly path: Path;
      readonly root: string;
      readonly slot: string;
    }>
  >(rootNames.map((name) => [name, []]));
  const seen = new Set<string>();
  visitAllRootRefs(
    state.doc.children,
    roots,
    (target, n, slot, owner, p) => {
      countWork('ownerPathWalks');
      const list = owners.get(target);
      const ownerRoot = owner ?? 'main';
      const sig = `${target}:${ownerRoot}:${slot}:${p}`;
      if (list && !seen.has(sig)) {
        seen.add(sig);
        list.push({
          key: state.getNodeKey ? state.getNodeKey(n) : '',
          path: p,
          root: ownerRoot,
          slot,
        });
      }
      return false;
    },
    true
  );
  return rootNames.map((root) => ({ owners: owners.get(root) ?? [], root }));
}

/** Returns the visible top-level block at `index`, or `null` if out of bounds. */
export function blockAt(
  reader: Reader,
  index: number,
  root?: string | null
): Descendant | null {
  const s = liveState(reader);
  if (!s) return null;
  const r = queryRoot(s, root);
  const c = mainChunks(s, r);
  return (c ? chunkedGet(c, index) : getDocRootNodes(s.doc, r)[index]) ?? null;
}

/** Returns the number of visible top-level blocks in `root`. */
export function blockCount(reader: Reader, root?: string | null): number {
  const s = liveState(reader);
  if (!s) return 0;
  const r = queryRoot(s, root);
  return mainChunks(s, r)?.length ?? getDocRootNodes(s.doc, r).length;
}

/** Returns the visible descendant at `path`, or `null` if missing. */
export const nodeGet = (
  reader: Reader,
  path: Path,
  root?: string | null
): Descendant | null => {
  const s = liveState(reader);
  return s ? getNodeAt(getDocRootNodes(s.doc, queryRoot(s, root)), path) : null;
};

/** Returns the runtime `NodeKey` for the node at `at`, or `null` if unavailable. */
export function nodeKey(
  reader: Reader,
  at: Path | Descendant | string,
  root?: string | null
): NodeKey | null {
  const s = liveState(reader);
  if (!s || isString(at) || !s.getNodeKey) return null;
  const target = Array.isArray(at) ? nodeGet(reader, at, root) : at;
  return target ? s.getNodeKey(target) : null;
}

export function findNodeEntryWithRoot(
  reader: Reader,
  at: unknown,
  root?: string | null,
  idOnly = false
):
  | { readonly entry: readonly [Descendant, Path]; readonly root?: string }
  | undefined {
  const state = liveState(reader);
  if (!state) return undefined;
  const normR = root ?? undefined;
  const resolvedRoot =
    normR ?? (state.root === 'main' ? undefined : state.root);
  if (
    !state.isProjected &&
    reader &&
    typeof reader === 'object' &&
    TX_DRAFT in reader
  ) {
    return findInTxDraft(
      (reader as unknown as Record<symbol, TxDraft>)[TX_DRAFT],
      at,
      resolvedRoot,
      idOnly
    );
  }
  if (state.findNodeEntry) {
    return state.findNodeEntry(at, resolvedRoot, idOnly);
  }
  return searchNodeEntries(
    at,
    normR,
    idOnly,
    () => Object.keys(state.doc.roots ?? {}),
    (r, target, mode) => {
      const entry = findInRootList(
        getDocRootNodes(state.doc, queryRoot(state, r)),
        target,
        mode,
        state.getNodeKey
      );
      return entry ? { entry, ...optRoot(r) } : undefined;
    },
    state.root !== undefined
  );
}

/** Resolves the path of a node, runtime key, or id inside `reader`, or `null` if missing. */
export const nodesPath = (
  reader: Reader,
  at: Path | Descendant | NodeKey | Point | string,
  root?: string | null
): Path | null =>
  Array.isArray(at)
    ? at
    : (findNodeEntryWithRoot(reader, at, root)?.entry[1] ?? null);

export function edgePointAtPath(
  reader: Reader,
  last: boolean,
  path: Path,
  root?: string
): Point | null {
  const state = readStateOf(reader);
  return findEdgeTextPointIn(
    (p, r) => nodeGet(reader, p, r),
    (r) => childrenGet(reader, r),
    path,
    last,
    root,
    undefined,
    root === 'main' ? 'main' : (queryRoot(state, root) ?? null)
  );
}

export function resolveEdgePoint(
  reader: Reader,
  last: boolean,
  target?: Path | Descendant | NodeKey | string,
  root?: string
): Point | null {
  if (target === undefined || Array.isArray(target)) {
    return edgePointAtPath(reader, last, target ?? [], root);
  }
  const hit = findNodeEntryWithRoot(reader, target, root);
  return hit
    ? edgePointAtPath(reader, last, hit.entry[1], hit.root ?? root)
    : null;
}
