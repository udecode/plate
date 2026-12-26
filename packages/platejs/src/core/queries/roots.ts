import { chunkedGet, readChunkedRoot, snapshotDocument } from '../chunk-list';
import { getNodeAt, getOwn, isSafeObjectKey } from '../clone';
import { getDocRootNodes } from '../commit-pipeline';
import { findInTxDraft, searchDocEntries } from '../node-index';
import * as U from '../plugin-utils';
import { countWork } from '../ports';
import { type Reader, type ReadState, readStateOf } from '../reader';
import type { PersistentOrderTree } from '../storage/order-tree';
import { TX_DRAFT } from '../tx-internal';
import type { TxDraft } from '../tx-types';
import { visitAllRootRefs } from '../tx-utils';
import type * as T from '../types';

type N = T.Descendant;
type E = T.ElementNode;
type P = T.Path;
type Pt = T.Point;
type NK = T.NodeKey;
type R = Reader;
type OptR = string | null;
type ElList = ReadonlyArray<E & { readonly children: readonly any[] }>;
type DocEl = T.DocumentValue & {
  readonly children: readonly E[];
  readonly [k: string]: unknown;
};
type Entry = readonly [N, P];

const { isArray } = Array;
const { keys } = Object;

const live = (r: R) => {
  const s = readStateOf(r);
  return s.destroyed ? null : s;
};
const normR = (s: ReadState, root?: OptR) => {
  const r = root === null ? undefined : (root ?? s.root);
  return r === 'main' ? undefined : r;
};
const resolve = (r: R, root?: OptR) => {
  const s = live(r);
  if (!s) return null;
  const nr = normR(s, root);
  return [
    s,
    nr,
    nr === undefined && !s.isProjected ? s.getChunks?.(undefined) : null,
  ] as const;
};

/** Returns the visible `DocumentValue` from `reader` (projected when inside a lens or authored view). */
export const valueGet = (r: R): DocEl => {
  const s = live(r);
  return (s ? snapshotDocument(s.doc) : { children: [] }) as DocEl;
};

/** Returns the visible top-level children for `root` (defaults to the active root). */
export const childrenGet = (r: R, root?: OptR): ElList => {
  const x = resolve(r, root);
  return (
    x ? (x[2] ? readChunkedRoot(x[2]) : getDocRootNodes(x[0].doc, x[1])) : []
  ) as ElList;
};

/** Returns the visible children of a named root (or `'main'`), or `undefined` if absent. */
export const rootGet = (r: R, name: string): ElList =>
  (!isSafeObjectKey(name)
    ? undefined
    : name === 'main'
      ? childrenGet(r, 'main')
      : getOwn(live(r)?.doc.roots, name)) as unknown as ElList;

/** Lists all visible named roots along with their owning element references. */
export function rootsGet(r: R) {
  const s = live(r);
  const roots = s?.doc.roots;
  const names = roots ? keys(roots) : [];
  if (!s || !roots || !names.length) return [];
  countWork('orderedRoots', names.length);
  type Owner = {
    readonly key: NK;
    readonly path: P;
    readonly root: string;
    readonly slot: string;
  };
  const owners = new Map<string, Owner[]>(names.map((n) => [n, []]));
  const seen = new Set<string>();
  visitAllRootRefs(
    s.doc.children,
    roots,
    (target, n, slot, owner, path) => {
      countWork('ownerPathWalks');
      const list = owners.get(target);
      const root = owner ?? 'main';
      const sig = `${target}:${root}:${slot}:${path}`;
      if (list && !seen.has(sig)) {
        seen.add(sig);
        list.push({
          key: s.getNodeKey ? s.getNodeKey(n) : '',
          path,
          root,
          slot,
        });
      }
      return false;
    },
    true
  );
  return names.map((root) => ({ owners: owners.get(root) ?? [], root }));
}

/** Returns the visible top-level block at `index`, or `null` if out of bounds. */
export const blockAt = (r: R, i: number, root?: OptR): N | null => {
  const x = resolve(r, root);
  return (
    (x
      ? x[2]
        ? chunkedGet(x[2], i)
        : getDocRootNodes(x[0].doc, x[1])[i]
      : null) ?? null
  );
};

/** Returns the number of visible top-level blocks in `root`. */
export const blockCount = (r: R, root?: OptR): number => {
  const x = resolve(r, root);
  return x ? (x[2]?.length ?? getDocRootNodes(x[0].doc, x[1]).length) : 0;
};

/** Returns the visible descendant at `path`, or `null` if missing. */
export const nodeGet = (r: R, path: P, root?: OptR): N | null => {
  const x = path.length ? resolve(r, root) : null;
  if (!x) return null;
  if (x[2]) {
    const top = chunkedGet(x[2], path[0]);
    if (!top || path.length === 1) return top ?? null;
    return 'children' in top && isArray(top.children)
      ? getNodeAt(top.children, path.slice(1))
      : null;
  }
  return getNodeAt(getDocRootNodes(x[0].doc, x[1]), path);
};

/** Returns the runtime `NodeKey` for the node at `at`, or `null` if unavailable. */
export const nodeKey = (r: R, at: P | N | string, root?: OptR): NK | null => {
  const s = live(r);
  if (!s || U.isString(at) || !s.getNodeKey) return null;
  const t = isArray(at) ? nodeGet(r, at, root) : at;
  return t ? s.getNodeKey(t) : null;
};

export function findNodeEntryWithRoot(
  r: R,
  at: unknown,
  root?: OptR,
  idOnly = false
): { readonly entry: Entry; readonly root?: string } | undefined {
  const s = live(r);
  if (!s) return undefined;
  const nr = root ?? undefined;
  const resR = nr ?? (s.root === 'main' ? undefined : s.root);
  if (!s.isProjected && r && typeof r === 'object' && TX_DRAFT in r) {
    return findInTxDraft(
      (r as unknown as Record<symbol, TxDraft>)[TX_DRAFT],
      at,
      resR,
      idOnly
    );
  }
  if (s.findNodeEntry) return s.findNodeEntry(at, resR, idOnly);
  return searchDocEntries(s.doc, at, nr, idOnly, {
    chunks: s.getChunks?.(undefined) as
      | PersistentOrderTree<N>
      | null
      | undefined,
    keys: s.getNodeKey ? { getNodeKey: s.getNodeKey } : undefined,
    liveByKey: s.getLiveNodeByKey,
    projected: s.isProjected,
    scopedRoot: s.root,
    skipExtra: s.root !== undefined,
  });
}

/** Resolves the path of a node, runtime key, or id inside `reader`, or `null` if missing. */
export const nodesPath = (
  r: R,
  at: P | N | NK | Pt | string,
  root?: OptR
): P | null =>
  isArray(at) ? at : (findNodeEntryWithRoot(r, at, root)?.entry[1] ?? null);
