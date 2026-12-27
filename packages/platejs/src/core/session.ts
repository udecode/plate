import type { CapabilityRuntime } from './capability-runtime';
import {
  chunkedFromArray,
  createChunkedDocValue,
  getDocMainChunks,
  getRootChunks,
  isOwnedSequence,
} from './chunk-list';
import { cloneRecords, cloneValue, isSafeObjectKey } from './clone';
import {
  failErr,
  getOrInit,
  isObj,
  isPlainObj,
  isString,
} from './plugin-utils';
import {
  type CapabilityInstance,
  type CapabilitySlot,
  countWork,
  type PortToken,
  type SessionHost,
} from './ports';
import type { SchemaIdentity } from './schema';
import type { NodeLiveTracker } from './steps';
import {
  type AnchorHandle,
  AnchorRegistry,
  type RangeAnchorHandle,
} from './storage/anchor-store';
import {
  ensureTreeIndexed,
  locateTreeObject,
} from './storage/tree-object-index';
import {
  type Descendant,
  type DocumentValue,
  isElementNode,
  type NodeKey,
  type Selection,
  type Step,
} from './types';

export { sessionSteps } from './steps';
export { type AnchorHandle, AnchorRegistry, type RangeAnchorHandle };

let seqSession = 0;
let seqNode = 0;
let seqEl = 0;

const { entries: objEntries, freeze, keys: objKeys } = Object;
const nextKey = (): NodeKey => String((seqNode += 1));
const SESSION_BRAND = Symbol('platejs.vnext.documentSession');

/** Opaque resumable document session owning value, anchors, and capabilities. */
export interface DocumentSession {
  readonly destroy: () => void;
  readonly detach: () => void;
  readonly epoch: number;
  readonly id: string;
  readonly value: () => DocumentValue;
}

/** Internal buffered node tracker whose mutations flush atomically on commit publish. */
export interface StagedNodeTracker extends NodeLiveTracker {
  readonly assignNodeKey?: (node: object, key: NodeKey) => void;
  readonly commit: () => void;
  readonly getNodeKey: (node: object) => NodeKey;
}

const EMPTY_CHILDREN: readonly Descendant[] =
  /*#__PURE__*/
  freeze([]);
export const DESTROYED_DOC_VALUE: DocumentValue =
  /*#__PURE__*/
  freeze({
    children: EMPTY_CHILDREN,
  });

export const bestEffort = (fn: () => void) => {
  try {
    fn();
  } catch {
    // Isolate best-effort teardown errors.
  }
};

export const runCollectingFirstError = <T>(
  items: Iterable<T>,
  invoke: (item: T) => void,
  wrapError = false
): void => {
  let first: unknown;
  let failed = false;
  for (const item of items) {
    try {
      invoke(item);
    } catch (error) {
      if (!failed) {
        failed = true;
        first =
          wrapError && !(error instanceof Error)
            ? new Error(String(error))
            : error;
      }
    }
  }
  if (failed) throw first;
};

export type InternalSessionHost = Omit<
  SessionHost,
  'getPort' | 'getSelection' | 'getValue' | 'registerPort' | 'steps'
> & {
  readonly getSchemaIdentity?: () => SchemaIdentity | undefined;
};

/** Internal session state backing live editor mutations and NodeKey tracking. */
export interface InternalSession extends DocumentSession {
  readonly [SESSION_BRAND]: true;
  readonly anchors: AnchorRegistry;
  readonly capabilityInstances: Map<symbol, CapabilityInstance<unknown>>;
  readonly copyNodeKey: (prevNode: object, nextNode: object) => void;
  readonly createStagedTracker: () => StagedNodeTracker;
  destroyed: boolean;
  detached: boolean;
  docVersion: number;
  epochValue: number;
  readonly getActiveHost: () => InternalSessionHost | null;
  readonly getLiveNodeByKey?: (key: NodeKey) => object | undefined;
  readonly getNodeKey: (node: object) => NodeKey;
  readonly getPort: <T>(token: PortToken<T>) => T | undefined;
  readonly hasNodeKey: (node: object) => boolean;
  readonly host: InternalSessionHost | null;
  readonly invalidateRead: () => void;
  readonly mapAnchorSteps?: (steps: readonly Step[]) => void;
  readonly mountCapabilities: (
    slots: readonly CapabilitySlot[],
    host: InternalSessionHost,
    replaceExisting?: boolean,
    capRun?: CapabilityRuntime
  ) => void;
  readonly ports: Map<symbol, unknown>;
  readEpoch: number;
  readonly regOwnedPort: <T>(owner: symbol, t: PortToken<T>, impl: T) => void;
  readonly registerPort: <T>(token: PortToken<T>, impl: T) => void;
  readonly removeCapability: (capId: symbol) => void;
  readonly replacePort: <T>(token: PortToken<T>, impl: T) => void;
  readonly restoreOwnedPorts: (
    owner: symbol,
    saved: ReadonlyArray<readonly [symbol, unknown]>
  ) => void;
  readonly resume: (
    slots: readonly CapabilitySlot[],
    host: InternalSessionHost,
    capRun?: CapabilityRuntime
  ) => void;
  readonly rmOwnedPorts: (
    owner: symbol,
    saved?: Array<readonly [symbol, unknown]>
  ) => void;
  selection: Selection | null;
  selectionVersion: number;
  readonly stateFields: Map<object, unknown>;
  storedMarks: Readonly<Record<string, unknown>> | null;
  readonly unregisterPort: <T>(token: PortToken<T>, expectedImpl?: T) => void;
  valueRef: DocumentValue;
  version: number;
}

/** Allocates a unique persistent editor element node id deterministically (SSR safe). */
export const allocateElementId = (): string =>
  `el_t${(seqEl += 1).toString(36)}`;

function cloneFast(nodes: readonly Descendant[]): Descendant[] {
  const len = nodes.length;
  countWork('session.cloneNode', len);
  const out = new Array<Descendant>(len);
  for (let i = 0; i < len; i += 1) {
    const n = nodes[i] as Record<string, unknown>;
    let cloned: Descendant;
    if (isString(n.text)) {
      cloned =
        objKeys(n).length === 1
          ? { text: n.text }
          : (cloneValue(n) as unknown as Descendant);
    } else if (Array.isArray(n.children)) {
      const kids = cloneFast(n.children as readonly Descendant[]);
      const keys = objKeys(n);
      if (keys.length === 2 && isString(n.type)) {
        cloned = { children: kids, type: n.type };
      } else {
        const copy: Record<string, unknown> = {};
        for (const k of keys) {
          if (isSafeObjectKey(k)) {
            copy[k] = k === 'children' ? kids : cloneValue(n[k]);
          }
        }
        cloned = copy as unknown as Descendant;
      }
    } else cloned = cloneValue(n) as unknown as Descendant;
    out[i] = freeze(cloned);
  }
  return out;
}

/** Normalizes an initial block array, DocumentValue, or PersistedDocument into a valid root value. */
export function normalizeInitialValue(
  initial: DocumentValue | readonly Descendant[]
): DocumentValue {
  const rec = isPlainObj(initial) ? initial : null;
  const u =
    rec && !Array.isArray(rec.children) && isPlainObj(rec.document)
      ? (rec.document as unknown as DocumentValue)
      : initial;
  if (!isPlainObj(u)) {
    const nodes =
      Array.isArray(u) && u.length
        ? u
        : [{ children: [{ text: '' }], type: 'paragraph' }];
    return createChunkedDocValue(chunkedFromArray(cloneFast(nodes)));
  }
  const v = u as DocumentValue & {
    readonly metadata?: Readonly<Record<string, unknown>>;
  };
  let roots: Record<string, readonly Descendant[]> | undefined;
  if (isObj(v.roots)) {
    roots = {};
    for (const [rk, rv] of objEntries(v.roots)) {
      if (!isSafeObjectKey(rk) || rk === 'main' || !Array.isArray(rv)) continue;
      const ch = cloneFast(rv);
      getRootChunks(ch);
      roots[rk] = ch;
    }
  }
  const metaVal = v.meta ?? (isObj(v.metadata) ? v.metadata : undefined);
  return createChunkedDocValue(
    chunkedFromArray(cloneFast(Array.isArray(v.children) ? v.children : [])),
    roots,
    v.records ? cloneRecords(v.records) : undefined,
    metaVal ? cloneValue(metaVal) : undefined
  );
}

const walkTree = (fn: (n: object) => void) => {
  const w = (n: Descendant): void => {
    fn(n);
    if (isElementNode(n)) {
      for (const child of n.children) w(child);
    }
  };
  return w;
};

function inCurrentDoc(s: CoreSession, node: object): boolean {
  const { _x: x } = s;
  if (x.dn?.has(node)) return false;
  if (x.ln?.has(node)) return true;
  const doc = s.valueRef;
  const check = (tr: ReturnType<typeof getDocMainChunks>) => {
    ensureTreeIndexed(tr);
    if (locateTreeObject(tr, node) === null) return false;
    (x.ln ??= new WeakSet()).add(node);
    return true;
  };
  if (check(getDocMainChunks(doc))) return true;
  if (doc.roots) {
    for (const list of Object.values(doc.roots)) {
      if (check(getRootChunks(list))) return true;
    }
  }
  return false;
}

const bump = (s: CoreSession) => {
  s.epochValue += 1;
  s.readEpoch += 1;
};

const assertAvail = (s: CoreSession, host: InternalSessionHost) => {
  if (s._h !== null && s._h !== host && !s.detached && !s.destroyed) {
    failErr(
      `DocumentSession "${s.id}" is already attached to another editor; detach() it first`
    );
  }
};

function regPort<T>(
  s: CoreSession,
  owner: symbol | null,
  token: PortToken<T>,
  impl: T
): void {
  const { ports } = s;
  if (ports.has(token.id)) {
    failErr(
      `Port "${token.description}" is already registered on session "${s.id}"`
    );
  }
  ports.set(token.id, impl);
  if (owner !== null) (s._x.po ??= new Map()).set(token.id, owner);
}

function rmOwnedPorts(
  s: CoreSession,
  owner: symbol,
  saved?: Array<readonly [symbol, unknown]>
): void {
  const { p, po } = s._x;
  if (!po?.size) return;
  for (const [pid, ow] of po) {
    if (ow === owner) {
      saved?.push([pid, p?.get(pid)]);
      po.delete(pid);
      p?.delete(pid);
    }
  }
}

const runHook = (
  s: CoreSession,
  name: 'onDestroy' | 'onDetach' | 'onResume'
) => {
  if (s._x.c?.size) {
    runCollectingFirstError(s._x.c.values(), (inst) => inst[name]?.(), true);
  }
};

const derefKo = (
  m: Map<NodeKey, WeakRef<object>> | undefined,
  k: NodeKey
): object | undefined => {
  const ref = m?.get(k);
  if (!ref) return undefined;
  const val = ref.deref();
  if (val === undefined) m?.delete(k);
  return val;
};

function makeStagedTracker(s: CoreSession): StagedNodeTracker {
  const { _x: x } = s;
  const sk = new Map<object, NodeKey>();
  const sl = new Map<object, boolean>();
  const so = new Map<NodeKey, object | null>();
  const keyOf = (n: object) => sk.get(n) ?? x.nk?.get(n);
  const ownerOf = (k: NodeKey) => (so.has(k) ? so.get(k) : derefKo(x.ko, k));
  const stage = (n: object, live: boolean) => {
    sl.set(n, live);
    const k = keyOf(n);
    if (k !== undefined && (live || ownerOf(k) === n)) {
      so.set(k, live ? n : null);
    }
  };
  const unmark = (n: object) => stage(n, false);
  return {
    assignNodeKey: (n, k) => {
      sk.set(n, k);
      sl.set(n, true);
      so.set(k, n);
    },
    commit: () => {
      if (sk.size) {
        x.nk ??= new WeakMap();
        for (const [n, k] of sk) x.nk.set(n, k);
      }
      if (sl.size) {
        x.ln ??= new WeakSet();
        x.dn ??= new WeakSet();
        for (const [n, live] of sl) {
          (live ? x.ln : x.dn).add(n);
          (live ? x.dn : x.ln).delete(n);
        }
      }
      if (so.size) {
        x.ko ??= new Map();
        for (const [k, o] of so) {
          if (o) x.ko.set(k, new WeakRef(o));
          else x.ko.delete(k);
        }
      }
    },
    getNodeKey: (n) => {
      let k = keyOf(n);
      if (k === undefined) {
        if (sl.get(n) !== true && inCurrentDoc(s, n)) return s.getNodeKey(n);
        k = nextKey();
        sk.set(n, k);
      }
      if (sl.get(n) === true && ownerOf(k) === undefined) so.set(k, n);
      return k;
    },
    hasNodeKey: (n) => sk.has(n) || Boolean(x.nk?.has(n)),
    isLiveNode: (n) => {
      const st = sl.get(n);
      if (st !== undefined) return st;
      if (inCurrentDoc(s, n)) return true;
      const k = keyOf(n);
      const o = k !== undefined ? ownerOf(k) : undefined;
      return Boolean(o && o !== n && inCurrentDoc(s, o));
    },
    markLiveTree: walkTree((n) => stage(n, true)),
    preserveNodeKey: (a, b) => {
      if (a === b) return;
      const k = sk.get(a) ?? s.getNodeKey(a);
      sk.set(b, k);
      sl.set(a, false);
      sl.set(b, true);
      so.set(k, b);
    },
    unmarkLiveTree: walkTree(unmark),
    unmarkNode: unmark,
  };
}

interface SessionBag {
  a?: AnchorRegistry;
  c?: Map<symbol, CapabilityInstance<unknown>>;
  dn?: WeakSet<object>;
  ko?: Map<NodeKey, WeakRef<object>>;
  ln?: WeakSet<object>;
  nk?: WeakMap<object, NodeKey>;
  p?: Map<symbol, unknown>;
  po?: Map<symbol, symbol>;
  sf?: Map<object, unknown>;
}

class CoreSession implements InternalSession {
  readonly [SESSION_BRAND] = true as const;
  readonly id: string;
  destroyed = false;
  detached = false;
  docVersion = 0;
  epochValue = 1;
  readEpoch = 0;
  selection: Selection | null = null;
  selectionVersion = 0;
  storedMarks: Readonly<Record<string, unknown>> | null = null;
  valueRef: DocumentValue;
  version = 0;
  _h: InternalSessionHost | null = null;
  readonly _x: SessionBag = {};

  constructor(initial: DocumentValue | readonly Descendant[], id?: string) {
    this.id = id ?? `session_${(seqSession += 1)}`;
    this.valueRef =
      Array.isArray(initial) && initial.length > 0 && isOwnedSequence(initial)
        ? createChunkedDocValue(chunkedFromArray(initial))
        : normalizeInitialValue(initial);
  }
  get epoch() {
    return this.epochValue;
  }
  get host() {
    return this._h;
  }
  get anchors() {
    return (this._x.a ??= new AnchorRegistry());
  }
  get capabilityInstances() {
    return (this._x.c ??= new Map());
  }
  get ports() {
    return (this._x.p ??= new Map());
  }
  get stateFields() {
    return (this._x.sf ??= new Map());
  }
  mapAnchorSteps(steps: readonly Step[]) {
    this._x.a?.mapSteps(steps);
  }
  value() {
    return this.valueRef;
  }
  getActiveHost() {
    return this._h;
  }
  invalidateRead() {
    this.readEpoch += 1;
  }
  getNodeKey(node: object): NodeKey {
    const { _x: x } = this;
    const k = getOrInit((x.nk ??= new WeakMap()), node, nextKey);
    if (!x.dn?.has(node)) {
      x.ko ??= new Map();
      if (derefKo(x.ko, k) === undefined) x.ko.set(k, new WeakRef(node));
    }
    return k;
  }
  hasNodeKey(node: object) {
    return Boolean(this._x.nk?.has(node));
  }
  getLiveNodeByKey(key: NodeKey) {
    return derefKo(this._x.ko, key);
  }
  copyNodeKey(prev: object, next: object) {
    if (prev !== next) {
      (this._x.nk ??= new WeakMap()).set(next, this.getNodeKey(prev));
    }
  }
  createStagedTracker() {
    return makeStagedTracker(this);
  }
  getPort<T>(t: PortToken<T>) {
    return this._x.p?.get(t.id) as T | undefined;
  }
  registerPort<T>(t: PortToken<T>, impl: T) {
    regPort(this, null, t, impl);
  }
  regOwnedPort<T>(owner: symbol, t: PortToken<T>, impl: T) {
    regPort(this, owner, t, impl);
  }
  rmOwnedPorts(owner: symbol, saved?: Array<readonly [symbol, unknown]>) {
    rmOwnedPorts(this, owner, saved);
  }
  restoreOwnedPorts(
    owner: symbol,
    saved: ReadonlyArray<readonly [symbol, unknown]>
  ) {
    for (const [pid, impl] of saved) {
      this.ports.set(pid, impl);
      (this._x.po ??= new Map()).set(pid, owner);
    }
  }
  replacePort<T>(t: PortToken<T>, impl: T) {
    this.ports.set(t.id, impl);
    this._x.po?.delete(t.id);
  }
  unregisterPort<T>(t: PortToken<T>, exp?: T) {
    const { p, po } = this._x;
    if (p && (exp === undefined || p.get(t.id) === exp)) {
      p.delete(t.id);
      po?.delete(t.id);
    }
  }
  mountCapabilities(
    slots: readonly CapabilitySlot[],
    host: InternalSessionHost,
    rep = false,
    capRun?: CapabilityRuntime
  ) {
    assertAvail(this, host);
    this._h = host;
    if (slots.length) capRun?.mountSessionCapabilities(this, slots, rep);
  }
  removeCapability(id: symbol) {
    const inst = this._x.c?.get(id);
    this._x.c?.delete(id);
    rmOwnedPorts(this, id);
    bestEffort(() => inst?.onDestroy?.());
  }
  detach() {
    if (this.detached || this.destroyed) return;
    this.detached = true;
    bump(this);
    try {
      runHook(this, 'onDetach');
    } finally {
      this._h = null;
    }
  }
  resume(
    slots: readonly CapabilitySlot[],
    host: InternalSessionHost,
    capRun?: CapabilityRuntime
  ) {
    if (this.destroyed) {
      failErr(`Cannot resume destroyed DocumentSession "${this.id}"`);
    }
    assertAvail(this, host);
    const ph = this._h;
    const pd = this.detached;
    this._h = host;
    this.detached = false;
    bump(this);
    try {
      if (slots.length) capRun?.mountSessionCapabilities(this, slots, false);
      runHook(this, 'onResume');
    } catch (error) {
      this._h = ph;
      this.detached = pd;
      bump(this);
      throw error;
    }
  }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.detached = true;
    bump(this);
    try {
      runHook(this, 'onDestroy');
    } finally {
      this._h = null;
      this.valueRef = DESTROYED_DOC_VALUE;
      this.selection = null;
      this.storedMarks = null;
      const { _x: x } = this;
      for (const m of [x.c, x.sf, x.p, x.po, x.ko, x.a]) m?.clear();
    }
  }
}

/** Creates a resumable DocumentSession initialized from a document value. */
export const createDocumentSession = (
  initial: DocumentValue | readonly Descendant[],
  options?: { readonly id?: string }
): DocumentSession => new CoreSession(initial, options?.id);

/** Type guard identifying a genuine DocumentSession instance. */
export const isDocumentSession = (value: unknown): value is InternalSession =>
  isObj(value) &&
  SESSION_BRAND in value &&
  Boolean((value as unknown as InternalSession)[SESSION_BRAND]);
