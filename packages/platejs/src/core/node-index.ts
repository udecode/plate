import { getDocMainChunks, getRootChunks } from './chunk-list';
import { getNodeAt } from './clone';
import { type EditorSurfaceRuntime, getDocRootNodes } from './commit-pipeline';
import type { EditorRead } from './editor-types';
import { isNumber, isString } from './plugin-utils';
import { countWork } from './ports';
import type { InternalSession } from './session';
import type {
  Descendant,
  DocumentValue,
  ElementNode,
  Path,
  ReadView,
} from './types';
import { isElementNode } from './types';

const INDEX_THRESHOLD = 128;
type NodeEntry = readonly [Descendant, Path];

interface RootNodeLookupIndex {
  byProp?: Map<string, Map<unknown, readonly [ElementNode, Path]>>;
  kids: readonly Descendant[];
  positions?: ReturnType<typeof indexPositions>;
}

// Store a parent ordinal and sibling offset per node. A path is only allocated
// when a lookup hits, even for deeply nested documents.
function indexPositions(
  kids: readonly Descendant[],
  session: InternalSession,
  names: 'key' | 'id' | undefined
) {
  countWork('snapshot.index');
  countWork('read.nodes', kids.length);
  const byRef = new WeakMap<Descendant, number>();
  let byKey = names === 'key' ? new Map<string, number>() : undefined;
  let byId = names === 'id' ? new Map<string, number>() : undefined;
  let slots = new Int32Array(Math.max(INDEX_THRESHOLD, kids.length * 2) * 2);
  let length = 0;
  const indexName = (
    node: Descendant,
    slot: number,
    mode: 'key' | 'id',
    map: Map<string, number>
  ) => {
    const key =
      mode === 'key'
        ? session.getNodeKey(node)
        : isElementNode(node)
          ? node.id
          : undefined;
    if (isString(key) && key && !map.has(key)) map.set(key, slot);
  };
  const walk = (list: readonly Descendant[], parent: number) => {
    for (let i = 0; i < list.length; i++) {
      const node = list[i];
      if (length === slots.length) {
        const grown = new Int32Array(length * 2);
        grown.set(slots);
        slots = grown;
      }
      const slot = length;
      slots[slot] = parent;
      slots[slot + 1] = i;
      length += 2;
      if (!byRef.has(node)) byRef.set(node, slot);
      if (byKey) indexName(node, slot, 'key', byKey);
      if (byId) indexName(node, slot, 'id', byId);
      if (isElementNode(node)) walk(node.children, slot);
    }
  };
  walk(kids, -1);

  const indexNames = (
    list: readonly Descendant[],
    mode: 'key' | 'id',
    map: Map<string, number>
  ) => {
    for (const node of list) {
      const slot = byRef.get(node);
      if (slot !== undefined) indexName(node, slot, mode, map);
      if (isElementNode(node)) indexNames(node.children, mode, map);
    }
  };

  return {
    find(
      list: readonly Descendant[],
      target: Descendant | string,
      mode: 'key' | 'id'
    ): NodeEntry | undefined {
      let slot: number | undefined;
      if (isString(target)) {
        if (mode === 'id') {
          if (!byId) indexNames(list, mode, (byId = new Map()));
          slot = byId.get(target);
        } else {
          if (!byKey) indexNames(list, mode, (byKey = new Map()));
          slot = byKey.get(target);
        }
      } else {
        slot = byRef.get(target);
      }
      if (slot === undefined) return undefined;
      const path: number[] = [];
      while (slot >= 0) {
        path.push(slots[slot + 1]);
        slot = slots[slot];
      }
      path.reverse();
      const node = getNodeAt(list, path);
      return node ? [node, path] : undefined;
    },
    replace(before: Descendant, after: Descendant) {
      const slot = byRef.get(before);
      if (slot === undefined) return;
      byRef.delete(before);
      byRef.set(after, slot);
      if (byKey && session.getNodeKey(before) !== session.getNodeKey(after)) {
        byKey = undefined;
      }
    },
  };
}

function scanNodes(
  list: readonly Descendant[],
  target: Descendant | string,
  mode: 'id' | 'key',
  session: InternalSession,
  budget = INDEX_THRESHOLD
): [Descendant, number[]] | number {
  let remaining = budget - list.length;
  if (remaining <= 0) return 0;
  for (let i = 0; i < list.length; i++) {
    const node = list[i];
    if (
      node === target ||
      (isString(target) &&
        (mode === 'key'
          ? session.hasNodeKey(node) && session.getNodeKey(node) === target
          : isElementNode(node) && node.id === target))
    ) {
      return [node, [i]];
    }
    if (isElementNode(node)) {
      const result = scanNodes(node.children, target, mode, session, remaining);
      if (typeof result === 'number') {
        if (result === 0) return 0;
        remaining = result;
      } else {
        result[1].unshift(i);
        return result;
      }
    }
  }
  return remaining;
}

export function createNodeLookup(rt: EditorSurfaceRuntime, read: EditorRead) {
  const { scopedRoot } = rt;
  let cachedIndexValueRef: object | null = null;
  let cachedIndexDoc: DocumentValue | null = null;
  let cachedIndexSession: object | null = null;
  let rootNodeLookupCache: Map<string, RootNodeLookupIndex> | undefined;

  const tryPatchLookupCacheForNonStructuralCommit = (
    session: ReturnType<typeof rt.getSession>,
    valueRef: object
  ): boolean => {
    if (
      !rootNodeLookupCache?.size ||
      cachedIndexSession !== session ||
      cachedIndexDoc === null ||
      rt.isProjected() ||
      rt.hasReadMiddleware('children')
    ) {
      return false;
    }
    const lastCommit = rt.getLastCommit();
    if (
      !lastCommit ||
      lastCommit.before !== cachedIndexDoc ||
      lastCommit.after !== session.valueRef
    ) {
      return false;
    }
    const pathSteps: Array<{ readonly path: Path; readonly root?: string }> =
      [];
    for (const step of lastCommit.steps) {
      switch (step.kind) {
        case 'recordOp':
        case 'setMeta':
        case 'setSelection': {
          break;
        }
        case 'setLeafMarks':
        case 'spliceText': {
          pathSteps.push({ path: step.path, root: step.root });
          break;
        }
        case 'setProps': {
          if (
            Object.hasOwn(step.prev, 'id') ||
            Object.hasOwn(step.next, 'id')
          ) {
            return false;
          }
          pathSteps.push({ path: step.path, root: step.root });
          break;
        }
        default: {
          return false;
        }
      }
    }

    const beforeDoc = lastCommit.before;
    const afterDoc = lastCommit.after;
    for (const { path, root: stepRoot } of pathSteps) {
      const rKey = stepRoot ?? 'main';
      const entry = rootNodeLookupCache.get(rKey);
      if (!entry) continue;
      let oldList = getDocRootNodes(beforeDoc, stepRoot);
      const afterRootKids = getDocRootNodes(afterDoc, stepRoot);
      let newList = afterRootKids;
      for (let d = 0; d < path.length; d += 1) {
        const idx = path[d];
        const oldNode = oldList[idx];
        const newNode = newList[idx];
        if (!oldNode || !newNode) return false;
        if (oldNode !== newNode) {
          entry.positions?.replace(oldNode, newNode);
          if (entry.byProp) {
            for (const [property, values] of entry.byProp) {
              if (oldNode[property] !== newNode[property]) {
                entry.byProp.delete(property);
              } else {
                const previous = values.get(oldNode[property]);
                if (
                  previous &&
                  previous[0] === oldNode &&
                  isElementNode(newNode)
                ) {
                  values.set(newNode[property], [newNode, previous[1]]);
                }
              }
            }
          }
        }
        if (d + 1 < path.length) {
          if (!isElementNode(oldNode) || !isElementNode(newNode)) return false;
          oldList = oldNode.children;
          newList = newNode.children;
        }
      }
      entry.kids = afterRootKids;
    }

    cachedIndexValueRef = valueRef;
    cachedIndexDoc = afterDoc;
    return true;
  };

  const getRootNodeLookupIndex = (
    rootName: string | undefined,
    session: InternalSession,
    kids: readonly Descendant[] = read.children(rootName)
  ): RootNodeLookupIndex => {
    const { valueRef } = session;
    if (
      (cachedIndexValueRef !== valueRef || cachedIndexSession !== session) &&
      !tryPatchLookupCacheForNonStructuralCommit(session, valueRef)
    ) {
      rootNodeLookupCache?.clear();
      cachedIndexValueRef = valueRef;
      cachedIndexDoc = rt.isProjected() ? null : session.valueRef;
      cachedIndexSession = session;
    }
    const rootKey = rootName ?? scopedRoot ?? 'main';
    const cached = rootNodeLookupCache?.get(rootKey);
    if (cached?.kids === kids) return cached;
    const fresh: RootNodeLookupIndex = { kids };
    (rootNodeLookupCache ??= new Map()).set(rootKey, fresh);
    return fresh;
  };

  const ensurePropMap = (
    index: RootNodeLookupIndex,
    property: string
  ): Map<unknown, readonly [ElementNode, Path]> => {
    index.byProp ??= new Map();
    const { byProp } = index;
    let propMap = byProp.get(property);
    if (propMap !== undefined) return propMap;
    propMap = new Map();
    const walk = (nodes: readonly Descendant[], prefix: Path, offset = 0) => {
      for (let i = 0; i < nodes.length; i += 1) {
        const item = nodes[i];
        if (!isElementNode(item)) continue;
        const p = [...prefix, offset + i];
        if (Object.hasOwn(item, property)) {
          const val = (item as Readonly<Record<string, unknown>>)[property];
          if (val !== undefined && !propMap.has(val)) {
            propMap.set(val, [item, p]);
          }
        }
        if (
          item.children.length > 0 &&
          !(item.children.length === 1 && !isElementNode(item.children[0]))
        ) {
          walk(item.children, p);
        }
      }
    };
    countWork('snapshot.index');
    countWork('read.nodes', index.kids.length);
    const doc = rt.getSession().valueRef;
    const pages =
      index.kids === doc.children
        ? getDocMainChunks(doc)
        : getRootChunks(index.kids);
    countWork('identity.pageExamined', pages.chunks.length);
    for (const [page, nodes] of pages.chunks.entries()) {
      walk(nodes, [], pages.offsets[page]);
    }
    byProp.set(property, propMap);
    return propMap;
  };

  const findByKeyOrRefWithRoot = (
    at: unknown,
    root?: string,
    idOnly = false
  ):
    | { readonly entry: readonly [Descendant, Path]; readonly root?: string }
    | undefined => {
    const byKey = isNumber(at) || isString(at);
    if (
      !byKey &&
      (!at || typeof at !== 'object' || !('text' in at || 'children' in at))
    ) {
      return undefined;
    }
    const session = rt.getSession();
    const target = byKey ? String(at) : (at as Descendant);
    const scanRoot = (
      rootName?: string,
      mode: 'id' | 'key' = 'key'
    ):
      | { readonly entry: readonly [Descendant, Path]; readonly root?: string }
      | undefined => {
      let entry: NodeEntry | undefined;
      const kids = read.children(rootName);
      if (
        kids.length < INDEX_THRESHOLD &&
        !rootNodeLookupCache?.get(rootName ?? scopedRoot ?? 'main')?.positions
      ) {
        const result = scanNodes(kids, target, mode, session);
        if (typeof result === 'number') {
          if (result > 0) return undefined;
        } else entry = result;
      }
      if (!entry) {
        const index = getRootNodeLookupIndex(rootName, session, kids);
        index.positions ??= indexPositions(
          index.kids,
          session,
          byKey ? mode : undefined
        );
        entry = index.positions.find(index.kids, target, mode);
      }
      return entry
        ? { entry, ...(rootName !== undefined ? { root: rootName } : {}) }
        : undefined;
    };
    let roots: ReadView['roots'] | undefined;
    let names: string[] | undefined;
    const search = (mode: 'id' | 'key') => {
      const direct = scanRoot(root, mode);
      if (direct || root !== undefined) return direct;
      roots ??= rt.getProjectedRead().roots;
      names ??= Object.keys(roots);
      for (const name of names) {
        if (!Object.hasOwn(roots, name)) continue;
        const found = scanRoot(name, mode);
        if (found) return found;
      }
      return undefined;
    };
    return (
      search(idOnly ? 'id' : 'key') ??
      (byKey && !idOnly ? search('id') : undefined)
    );
  };

  const findByKeyOrRef = (
    at: unknown,
    root?: string
  ): readonly [Descendant, Path] | undefined =>
    findByKeyOrRefWithRoot(at, root)?.entry;

  return {
    findByKeyOrRefWithRoot,
    findByKeyOrRef,
    getRootNodeLookupIndex,
    ensurePropMap,
  };
}
