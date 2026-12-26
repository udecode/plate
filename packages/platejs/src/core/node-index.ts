import { getDocMainChunks, getRootChunks, readChunkedRoot } from './chunk-list';
import { type EditorSurfaceRuntime, getDocRootNodes } from './commit-pipeline';
import * as U from './plugin-utils';
import { countWork } from './ports';
import type { InternalSession } from './session';
import type { CountOrderTree } from './storage/count-tree';
import { hasTreeIdIndex, locateTreeById } from './storage/tree-id-index';
import type { TxDraft } from './tx-types';
import { optRoot } from './tx-utils';
import type {
  Descendant,
  DocumentValue,
  ElementNode,
  NodeKey,
  Path,
  Step,
} from './types';
import { isElementNode as isEl } from './types';

const THRESH = 128;
const { hasOwn, keys } = Object;
type N = Descendant;
type E = ElementNode;
type P = Path;
type Doc = DocumentValue;
type Entry = readonly [N, P];
type Mode = 'id' | 'key';
type Hit = { readonly entry: Entry; readonly root?: string };
type KeyFns = {
  readonly getNodeKey?: (n: object) => string;
  readonly hasNodeKey?: (n: object) => boolean;
};
type PropCache = Map<string, Map<unknown, readonly [E, P]>>;
export type TxNodeIndexMap = Map<string, unknown>;

function scanNodes(
  list: readonly N[],
  target: N | string,
  mode: Mode,
  kf?: KeyFns
): [N, number[]] | undefined {
  const byStr = U.isString(target);
  const idOnly = byStr && mode === 'id';
  for (let i = 0; i < list.length; i += 1) {
    const n = list[i];
    if (
      idOnly
        ? isEl(n) && n.id === target
        : n === target ||
          (byStr &&
            (kf?.hasNodeKey ? kf.hasNodeKey(n) : Boolean(kf?.getNodeKey)) &&
            kf?.getNodeKey?.(n) === target)
    ) {
      return [n, [i]];
    }
    if (isEl(n) && n.children.length) {
      const hit = scanNodes(n.children, target, mode, kf);
      if (hit) {
        hit[1].unshift(i);
        return hit;
      }
    }
  }
  return undefined;
}

function locateInOrderTree(
  tree: CountOrderTree<N, any>,
  target: N | string,
  mode: Mode,
  liveByKey?: (k: NodeKey) => object | undefined
): Entry | undefined {
  if (U.isString(target) && mode === 'id') {
    return hasTreeIdIndex(tree) || tree.length >= THRESH
      ? (locateTreeById(tree, target) ?? undefined)
      : undefined;
  }
  const obj = U.isString(target) ? liveByKey?.(target) : target;
  if (!obj) return undefined;
  if (!tree.indexed) {
    if (tree.length < THRESH) return undefined;
    tree.ensureIndexed();
  }
  const p = tree.locateObject(obj);
  return p ? [obj as N, p] : undefined;
}

export function searchDocEntries(
  doc: Doc,
  at: unknown,
  root: string | undefined,
  idOnly: boolean,
  o: {
    readonly authKey?: boolean;
    readonly chunks?: CountOrderTree<N, any> | null;
    readonly getKids?: (r?: string) => readonly N[];
    readonly keys?: KeyFns;
    readonly liveByKey?: (k: NodeKey) => object | undefined;
    readonly projected?: boolean;
    readonly rootNames?: () => readonly string[];
    readonly scopedRoot?: string;
    readonly skipExtra?: boolean;
  }
): Hit | undefined {
  const byKey = U.isNumber(at) || U.isString(at);
  if (!byKey && (!U.isObj(at) || !('text' in at || 'children' in at))) {
    return undefined;
  }
  const target = byKey ? String(at) : (at as N);
  let names: readonly string[] | undefined;
  const wrap = (entry: Entry | undefined, r?: string) =>
    entry ? { entry, ...optRoot(r) } : undefined;
  const tryTree = (
    tree: CountOrderTree<N, any>,
    mode: Mode,
    live?: (k: NodeKey) => object | undefined,
    auth = true
  ) =>
    locateInOrderTree(tree, target, mode, live) ??
    ((mode === 'id' && hasTreeIdIndex(tree)) ||
    (auth &&
      mode === 'key' &&
      tree.indexed &&
      (!U.isString(target) || Boolean(live)))
      ? null
      : undefined);
  const scanRoot = (r: string | undefined, mode: Mode): Hit | undefined => {
    const eff = r ?? o.scopedRoot;
    const isMain = eff === undefined || eff === 'main';
    let tree: CountOrderTree<N, any> | null = null;
    if (!o.projected) {
      tree = isMain
        ? (o.chunks ?? getDocMainChunks(doc))
        : doc.roots && Object.hasOwn(doc.roots, eff)
          ? getRootChunks(doc.roots[eff])
          : null;
      if (tree && 'locateObject' in tree) {
        const res = tryTree(tree, mode, o.liveByKey, o.authKey);
        if (res !== undefined) return res ? wrap(res, r) : undefined;
      }
    }
    const kids = tree
      ? readChunkedRoot(tree)
      : o.getKids
        ? o.getKids(r)
        : getDocRootNodes(doc, isMain ? undefined : eff);
    if (
      o.projected &&
      kids.length >= THRESH &&
      (mode === 'id' || !U.isString(target))
    ) {
      const res = tryTree(getRootChunks(kids), mode);
      if (res !== undefined) return res ? wrap(res, r) : undefined;
    }
    return wrap(scanNodes(kids, target, mode, o.keys), r);
  };
  const run = (mode: Mode) => {
    const hit = scanRoot(root, mode);
    if (hit || root !== undefined || o.skipExtra) return hit;
    for (const name of (names ??= o.rootNames?.() ?? keys(doc.roots ?? {}))) {
      const found = scanRoot(name, mode);
      if (found) return found;
    }
    return undefined;
  };
  return (
    run(idOnly ? 'id' : 'key') ?? (byKey && !idOnly ? run('id') : undefined)
  );
}

export function patchTxNodeIndex(
  _i: TxNodeIndexMap,
  _b: Doc,
  _a: Doc,
  _s: Step
): void {}

export const EDITOR_NODE_LOOKUPS = new WeakMap<
  object,
  (at: unknown, root?: string, idOnly?: boolean) => Hit | undefined
>();

export function findInTxDraft(
  draft: TxDraft,
  at: unknown,
  root?: string,
  idOnly = false
): Hit | undefined {
  if (
    !draft.recordedSteps.length &&
    draft.curValue === draft.params.beforeValue
  ) {
    const fn = draft.params.editor
      ? EDITOR_NODE_LOOKUPS.get(draft.params.editor)
      : undefined;
    if (fn) return fn(at, root, idOnly);
  }
  const s = draft.params.session;
  return searchDocEntries(draft.curValue, at, root, idOnly, {
    authKey: false,
    keys: draft.params,
    liveByKey: s ? (k) => s.getLiveNodeByKey?.(k) : undefined,
  });
}

export function createNodeLookup(
  rt: EditorSurfaceRuntime,
  getChildren: (r?: string) => readonly N[]
) {
  const byKids = new WeakMap<readonly N[], PropCache>();
  const getPropMap = (
    rootName: string | undefined,
    s: InternalSession,
    prop: string
  ) => {
    const rk = rootName ?? rt.scopedRoot ?? 'main';
    const kids =
      rk === 'main' && !rt.isProjected()
        ? readChunkedRoot(getDocMainChunks(s.valueRef))
        : getChildren(rootName);
    return U.getOrInit(
      U.getOrInit(byKids, kids, () => new Map()),
      prop,
      () => {
        const map = new Map<unknown, readonly [E, P]>();
        const walk = (nodes: readonly N[], pre: P, off = 0) => {
          for (let i = 0; i < nodes.length; i += 1) {
            const item = nodes[i];
            if (!isEl(item)) continue;
            const p = [...pre, off + i];
            const v = hasOwn(item, prop)
              ? (item as Readonly<Record<string, unknown>>)[prop]
              : undefined;
            if (v !== undefined && !map.has(v)) map.set(v, [item, p]);
            if (
              item.children.length &&
              !(item.children.length === 1 && !isEl(item.children[0]))
            ) {
              walk(item.children, p);
            }
          }
        };
        countWork('snapshot.index');
        countWork('read.nodes', kids.length);
        const doc = s.valueRef;
        const pages =
          kids === doc.children ? getDocMainChunks(doc) : getRootChunks(kids);
        countWork('identity.pageExamined', pages.chunks.length);
        pages.chunks.forEach((nodes, page) =>
          walk(nodes, [], pages.offsets[page])
        );
        return map;
      }
    );
  };
  const findByKeyOrRefWithRoot = (
    at: unknown,
    root?: string,
    idOnly = false
  ) => {
    const s = rt.getSession();
    const projected = rt.isProjected();
    return searchDocEntries(s.valueRef, at, root, idOnly, {
      getKids: getChildren,
      keys: s,
      liveByKey: (k) => s.getLiveNodeByKey?.(k),
      projected,
      rootNames: projected
        ? () => keys(rt.getProjectedRead().roots)
        : undefined,
      scopedRoot: rt.scopedRoot,
    });
  };
  return { findByKeyOrRefWithRoot, getPropMap };
}
