import { getDocMainChunks, getRootChunks } from './chunk-list';
import { getNodeAt } from './clone';
import { type EditorSurfaceRuntime, getDocRootNodes } from './commit-pipeline';
import type { EditorRead } from './editor-types';
import { isNumber, isString } from './plugin-utils';
import { countWork } from './ports';
import type { InternalSession } from './session';
import type { Descendant, DocumentValue, ElementNode, Path } from './types';
import { isElementNode } from './types';

const INDEX_THRESHOLD = 128;
type NodeEntry = readonly [Descendant, Path];
type NameMode = 'id' | 'key';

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
  initialMode: NameMode | undefined
) {
  countWork('snapshot.index');
  countWork('read.nodes', kids.length);
  const byRef = new WeakMap<Descendant, number>();
  const nameMaps: Partial<Record<NameMode, Map<string, number>>> = initialMode
    ? { [initialMode]: new Map() }
    : {};
  let slots = new Int32Array(Math.max(INDEX_THRESHOLD, kids.length * 2) * 2);
  let length = 0;
  const recordName = (
    node: Descendant,
    slot: number,
    mode: NameMode,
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
      if (initialMode) {
        const initialMap = nameMaps[initialMode];
        if (initialMap) recordName(node, slot, initialMode, initialMap);
      }
      if (isElementNode(node)) walk(node.children, slot);
    }
  };
  walk(kids, -1);

  const indexNames = (
    list: readonly Descendant[],
    mode: NameMode,
    map: Map<string, number>
  ) => {
    for (const node of list) {
      const slot = byRef.get(node);
      if (slot !== undefined) recordName(node, slot, mode, map);
      if (isElementNode(node)) indexNames(node.children, mode, map);
    }
  };

  return {
    find(
      list: readonly Descendant[],
      target: Descendant | string,
      mode: NameMode
    ): NodeEntry | undefined {
      let slot: number | undefined;
      if (isString(target)) {
        let map = nameMaps[mode];
        if (!map) {
          map = new Map();
          nameMaps[mode] = map;
          indexNames(list, mode, map);
        }
        slot = map.get(target);
      } else slot = byRef.get(target);
      if (slot === undefined) return undefined;
      const path: number[] = [];
      for (; slot >= 0; slot = slots[slot]) path.push(slots[slot + 1]);
      path.reverse();
      const node = getNodeAt(list, path);
      return node ? [node, path] : undefined;
    },
    replace(before: Descendant, after: Descendant) {
      const slot = byRef.get(before);
      if (slot === undefined) return;
      byRef.delete(before);
      byRef.set(after, slot);
      if (
        nameMaps.key &&
        session.getNodeKey(before) !== session.getNodeKey(after)
      ) {
        nameMaps.key = undefined;
      }
    },
  };
}

function scanNodes(
  list: readonly Descendant[],
  target: Descendant | string,
  mode: NameMode,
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

  const tryPatchLookupCache = (
    session: InternalSession,
    valueRef: object
  ): boolean => {
    const lastCommit = rt.getLastCommit();
    if (
      !rootNodeLookupCache?.size ||
      cachedIndexSession !== session ||
      cachedIndexDoc === null ||
      rt.isProjected() ||
      rt.hasReadMiddleware('children') ||
      !lastCommit ||
      lastCommit.before !== cachedIndexDoc ||
      lastCommit.after !== session.valueRef
    ) {
      return false;
    }
    const pathSteps: Array<{ readonly path: Path; readonly root?: string }> =
      [];
    for (const step of lastCommit.steps) {
      if (
        step.kind === 'recordOp' ||
        step.kind === 'setMeta' ||
        step.kind === 'setSelection'
      ) {
        continue;
      }
      if (
        step.kind === 'setLeafMarks' ||
        step.kind === 'spliceText' ||
        (step.kind === 'setProps' &&
          !Object.hasOwn(step.prev, 'id') &&
          !Object.hasOwn(step.next, 'id'))
      ) {
        pathSteps.push(step);
      } else return false;
    }
    const { after: afterDoc, before: beforeDoc } = lastCommit;
    for (const { path, root: stepRoot } of pathSteps) {
      const entry = rootNodeLookupCache.get(stepRoot ?? 'main');
      if (!entry) continue;
      let oldList = getDocRootNodes(beforeDoc, stepRoot);
      const afterRootKids = getDocRootNodes(afterDoc, stepRoot);
      let newList = afterRootKids;
      for (let d = 0; d < path.length; d += 1) {
        const oldNode = oldList[path[d]];
        const newNode = newList[path[d]];
        if (!oldNode || !newNode) return false;
        if (oldNode !== newNode) {
          entry.positions?.replace(oldNode, newNode);
          if (entry.byProp) {
            for (const [prop, values] of entry.byProp) {
              if (oldNode[prop] !== newNode[prop]) entry.byProp.delete(prop);
              else {
                const prev = values.get(oldNode[prop]);
                if (prev?.[0] === oldNode && isElementNode(newNode)) {
                  values.set(newNode[prop], [newNode, prev[1]]);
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
      !tryPatchLookupCache(session, valueRef)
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
    let { byProp } = index;
    if (!byProp) {
      byProp = new Map();
      index.byProp = byProp;
    }
    const existing = byProp.get(property);
    if (existing) return existing;
    const propMap = new Map<unknown, readonly [ElementNode, Path]>();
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
    pages.chunks.forEach((nodes, page) => walk(nodes, [], pages.offsets[page]));
    byProp.set(property, propMap);
    return propMap;
  };

  const findByKeyOrRefWithRoot = (
    at: unknown,
    root?: string,
    idOnly = false
  ) => {
    const byKey = isNumber(at) || isString(at);
    if (
      !byKey &&
      (!at || typeof at !== 'object' || !('text' in at || 'children' in at))
    ) {
      return undefined;
    }
    const session = rt.getSession();
    const target = byKey ? String(at) : (at as Descendant);
    const scanRoot = (rootName?: string, mode: NameMode = 'key') => {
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
    let names: string[] | undefined;
    const search = (mode: NameMode) => {
      const direct = scanRoot(root, mode);
      if (direct || root !== undefined) return direct;
      names ??= Object.keys(rt.getProjectedRead().roots);
      for (const name of names) {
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

  return {
    ensurePropMap,
    findByKeyOrRef: (at: unknown, root?: string) =>
      findByKeyOrRefWithRoot(at, root)?.entry,
    findByKeyOrRefWithRoot,
    getRootNodeLookupIndex,
  };
}
