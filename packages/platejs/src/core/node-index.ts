import { getDocMainChunks, getRootChunks } from './chunk-list';
import { getNodeAt } from './clone';
import { type EditorSurfaceRuntime, getDocRootNodes } from './commit-pipeline';
import { getOrInit, isNumber, isObj, isString } from './plugin-utils';
import { countWork } from './ports';
import type { InternalSession } from './session';
import type { TxDraft } from './tx-types';
import { optRoot } from './tx-utils';
import type {
  Descendant,
  DocumentValue,
  ElementNode,
  Path,
  Step,
} from './types';
import { isElementNode } from './types';

const INDEX_THRESHOLD = 128;
type NodeEntry = readonly [Descendant, Path];
type NameMode = 'id' | 'key';

interface RootNodeLookupIndex {
  byProp?: Map<string, Map<unknown, readonly [ElementNode, Path]>>;
  kids: readonly Descendant[];
  positions?: ReturnType<typeof indexPositions>;
}

function indexPositions(
  kids: readonly Descendant[],
  session: InternalSession,
  initialMode: NameMode | undefined
) {
  countWork('snapshot.index');
  countWork('read.nodes', kids.length);
  const byRef = new WeakMap<Descendant, number>();
  const initialMap = initialMode ? new Map<string, number>() : undefined;
  const nameMaps: Partial<Record<NameMode, Map<string, number>>> = initialMode
    ? { [initialMode]: initialMap }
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
  const visit = (
    list: readonly Descendant[],
    parent: number,
    mode?: NameMode,
    map?: Map<string, number>
  ) => {
    for (let i = 0; i < list.length; i++) {
      const node = list[i];
      let slot: number | undefined;
      if (parent >= -1) {
        if (length === slots.length) {
          const grown = new Int32Array(length * 2);
          grown.set(slots);
          slots = grown;
        }
        slot = length;
        slots[slot] = parent;
        slots[slot + 1] = i;
        length += 2;
        if (!byRef.has(node)) byRef.set(node, slot);
      } else slot = byRef.get(node);
      if (mode && map && slot !== undefined) recordName(node, slot, mode, map);
      if (isElementNode(node)) {
        visit(node.children, parent >= -1 ? (slot as number) : -2, mode, map);
      }
    }
  };
  visit(kids, -1, initialMode, initialMap);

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
          map = new Map<string, number>();
          nameMaps[mode] = map;
          visit(list, -2, mode, map);
        }
        slot = map.get(target);
      } else slot = byRef.get(target);
      if (slot === undefined) return undefined;
      const path: number[] = [];
      for (; slot >= 0; slot = slots[slot]) path.push(slots[slot + 1]);
      const node = getNodeAt(list, path.reverse());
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
  const byStr = isString(target);
  const idOnly = byStr && mode === 'id';
  for (let i = 0; i < list.length; i++) {
    const node = list[i];
    if (
      idOnly
        ? isElementNode(node) && node.id === target
        : node === target ||
          (byStr &&
            session.hasNodeKey(node) &&
            session.getNodeKey(node) === target)
    ) {
      return [node, [i]];
    }
    if (isElementNode(node) && node.children.length) {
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

const isNoopStep = (step: Step) =>
  step.kind === 'recordOp' ||
  step.kind === 'setMeta' ||
  step.kind === 'setSelection';

const isPatchableStep = (
  step: Step
): step is Extract<
  Step,
  { readonly kind: 'setLeafMarks' | 'setProps' | 'spliceText' }
> =>
  step.kind === 'setLeafMarks' ||
  step.kind === 'spliceText' ||
  (step.kind === 'setProps' &&
    !Object.hasOwn(step.prev, 'id') &&
    !Object.hasOwn(step.next, 'id'));

function walkPatchNodes(
  beforeDoc: DocumentValue,
  afterDoc: DocumentValue,
  path: Path,
  root: string | undefined,
  onReplace: (oldNode: Descendant, newNode: Descendant) => void
): readonly Descendant[] | null {
  let oldList = getDocRootNodes(beforeDoc, root);
  const afterRootKids = getDocRootNodes(afterDoc, root);
  let newList = afterRootKids;
  for (let d = 0; d < path.length; d += 1) {
    const oldNode = oldList[path[d]];
    const newNode = newList[path[d]];
    if (!oldNode || !newNode) return null;
    if (oldNode !== newNode) onReplace(oldNode, newNode);
    if (d + 1 < path.length) {
      if (!isElementNode(oldNode) || !isElementNode(newNode)) return null;
      oldList = oldNode.children;
      newList = newNode.children;
    }
  }
  return afterRootKids;
}

const NO_KEY_SCOPE = Object.freeze({});
const SNAPSHOT_INDEX_CACHE =
  /*#__PURE__*/
  new WeakMap<
    object,
    WeakMap<readonly Descendant[], ReturnType<typeof indexPositions>>
  >();

export type TxNodeIndexMap = Map<string, ReturnType<typeof indexPositions>>;

const makeKeySession = (
  getNodeKey?: (node: object) => string,
  hasNodeKey?: (node: object) => boolean
) =>
  ({
    getNodeKey: (node: object) => String(getNodeKey?.(node) ?? ''),
    hasNodeKey: (node: object) =>
      hasNodeKey ? hasNodeKey(node) : Boolean(getNodeKey?.(node)),
  }) as unknown as InternalSession;

const wrapHit = (entry: NodeEntry | undefined, root?: string) =>
  entry ? { entry, ...optRoot(root) } : undefined;

/** Shared multi-root key/ref/id entry search used by editor, Tx, and snapshot queries. */
export function searchNodeEntries(
  at: unknown,
  root: string | undefined,
  idOnly: boolean,
  getRootNames: () => readonly string[],
  scanRoot: (
    rootName: string | undefined,
    target: Descendant | string,
    mode: NameMode
  ) =>
    | { readonly entry: readonly [Descendant, Path]; readonly root?: string }
    | undefined,
  skipExtraRoots = false
):
  | { readonly entry: readonly [Descendant, Path]; readonly root?: string }
  | undefined {
  const byKey = isNumber(at) || isString(at);
  if (!byKey && (!isObj(at) || !('text' in at || 'children' in at))) {
    return undefined;
  }
  const target = byKey ? String(at) : (at as Descendant);
  let names: readonly string[] | undefined;
  const search = (mode: NameMode) => {
    const direct = scanRoot(root, target, mode);
    if (direct || root !== undefined || skipExtraRoots) return direct;
    names ??= getRootNames();
    for (const name of names) {
      const hit = scanRoot(name, target, mode);
      if (hit) return hit;
    }
    return undefined;
  };
  return (
    search(idOnly ? 'id' : 'key') ??
    (byKey && !idOnly ? search('id') : undefined)
  );
}

const lookupIndexed = (
  kids: readonly Descendant[],
  target: Descendant | string,
  mode: NameMode,
  sess: InternalSession,
  getPos: () => ReturnType<typeof indexPositions> | undefined,
  setPos: (pos: ReturnType<typeof indexPositions>) => void,
  unlimitedScan = false
): NodeEntry | undefined => {
  let pos = getPos();
  if (!pos && (unlimitedScan || kids.length < INDEX_THRESHOLD)) {
    const res = scanNodes(
      kids,
      target,
      mode,
      sess,
      unlimitedScan ? Number.POSITIVE_INFINITY : INDEX_THRESHOLD
    );
    if (typeof res !== 'number') return res;
    if (res > 0 || unlimitedScan) return undefined;
  }
  if (!pos) {
    setPos(
      (pos = indexPositions(kids, sess, isString(target) ? mode : undefined))
    );
  }
  return pos.find(kids, target, mode);
};

/** Indexed lookup over a standalone root child list (reused by snapshot/Tx queries). */
export function findInRootList(
  kids: readonly Descendant[],
  target: Descendant | string,
  mode: NameMode,
  getNodeKey?: (node: object) => string
): NodeEntry | undefined {
  const scope = getNodeKey ?? NO_KEY_SCOPE;
  let byKids = SNAPSHOT_INDEX_CACHE.get(scope);
  return lookupIndexed(
    kids,
    target,
    mode,
    makeKeySession(getNodeKey),
    () => byKids?.get(kids),
    (pos) => {
      if (!byKids) SNAPSHOT_INDEX_CACHE.set(scope, (byKids = new WeakMap()));
      byKids.set(kids, pos);
    }
  );
}

/** Incrementally patches a live transaction node index after a single step is applied. */
export function patchTxNodeIndex(
  index: TxNodeIndexMap,
  beforeDoc: DocumentValue,
  afterDoc: DocumentValue,
  step: Step
): void {
  if (isNoopStep(step)) return;
  if (isPatchableStep(step)) {
    const rootKey = step.root ?? 'main';
    const pos = index.get(rootKey);
    if (
      pos &&
      !walkPatchNodes(beforeDoc, afterDoc, step.path, step.root, (a, b) =>
        pos.replace(a, b)
      )
    ) {
      index.delete(rootKey);
    }
  } else if (step.kind === 'moveNode') {
    index.delete(step.fromRoot ?? 'main');
    index.delete(step.toRoot ?? 'main');
  } else if ('root' in step) index.delete(step.root ?? 'main');
  else index.clear();
}

export const EDITOR_NODE_LOOKUPS =
  /*#__PURE__*/
  new WeakMap<
    object,
    (
      at: unknown,
      root?: string,
      idOnly?: boolean
    ) =>
      | { readonly entry: readonly [Descendant, Path]; readonly root?: string }
      | undefined
  >();

/** Fast lookup for non-projected transactions that reuses editor index when unedited and maintains an incremental index across edits. */
export function findInTxDraft(
  draft: TxDraft,
  at: unknown,
  root?: string,
  idOnly = false
):
  | { readonly entry: readonly [Descendant, Path]; readonly root?: string }
  | undefined {
  if (
    !draft.recordedSteps.length &&
    draft.curValue === draft.params.beforeValue
  ) {
    const ed = draft.params.editor as object | undefined;
    const lookup = ed ? EDITOR_NODE_LOOKUPS.get(ed) : undefined;
    if (lookup) return lookup(at, root, idOnly);
  }
  const useDirect = !draft.txLookupCount;
  draft.txLookupCount = (draft.txLookupCount ?? 0) + 1;
  const sess = makeKeySession(draft.params.getNodeKey, draft.params.hasNodeKey);
  return searchNodeEntries(
    at,
    root,
    idOnly,
    () => Object.keys(draft.curValue.roots ?? {}),
    (r, target, mode) => {
      const normR = r === 'main' ? undefined : r;
      const rootKey = normR ?? 'main';
      return wrapHit(
        lookupIndexed(
          getDocRootNodes(draft.curValue, normR),
          target,
          mode,
          sess,
          () => draft.txNodeIndex?.get(rootKey),
          (pos) => {
            draft.patchTxNodeIndex ??= patchTxNodeIndex;
            (draft.txNodeIndex ??= new Map()).set(rootKey, pos);
          },
          useDirect
        ),
        r
      );
    }
  );
}

export function createNodeLookup(
  rt: EditorSurfaceRuntime,
  getChildren: (rootName?: string) => readonly Descendant[]
) {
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
      !lastCommit ||
      lastCommit.before !== cachedIndexDoc ||
      lastCommit.after !== session.valueRef
    ) {
      return false;
    }
    const pathSteps: Array<{ readonly path: Path; readonly root?: string }> =
      [];
    for (const step of lastCommit.steps) {
      if (isNoopStep(step)) continue;
      if (isPatchableStep(step)) pathSteps.push(step);
      else return false;
    }
    const { after: afterDoc, before: beforeDoc } = lastCommit;
    for (const { path, root: stepRoot } of pathSteps) {
      const entry = rootNodeLookupCache.get(stepRoot ?? 'main');
      if (!entry) continue;
      const afterRootKids = walkPatchNodes(
        beforeDoc,
        afterDoc,
        path,
        stepRoot,
        (oldNode, newNode) => {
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
      );
      if (!afterRootKids) return false;
      entry.kids = afterRootKids;
    }
    cachedIndexValueRef = valueRef;
    cachedIndexDoc = afterDoc;
    return true;
  };

  const getRootNodeLookupIndex = (
    rootName: string | undefined,
    session: InternalSession,
    kids: readonly Descendant[] = getChildren(rootName)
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
  ): Map<unknown, readonly [ElementNode, Path]> =>
    getOrInit((index.byProp ??= new Map()), property, () => {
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
      pages.chunks.forEach((nodes, page) =>
        walk(nodes, [], pages.offsets[page])
      );
      return propMap;
    });

  const findByKeyOrRefWithRoot = (
    at: unknown,
    root?: string,
    idOnly = false
  ) => {
    const session = rt.getSession();
    return searchNodeEntries(
      at,
      root,
      idOnly,
      () => Object.keys(rt.getProjectedRead().roots),
      (rootName, target, mode) => {
        const kids = getChildren(rootName);
        let idx: RootNodeLookupIndex | undefined;
        const getIdx = () =>
          (idx ??= getRootNodeLookupIndex(rootName, session, kids));
        return wrapHit(
          lookupIndexed(
            kids,
            target,
            mode,
            session,
            () => getIdx().positions,
            (pos) => {
              getIdx().positions = pos;
            }
          ),
          rootName
        );
      }
    );
  };

  return {
    ensurePropMap,
    findByKeyOrRefWithRoot,
    getRootNodeLookupIndex,
  };
}
