import type { CapabilityRuntime } from './capability-runtime';
import {
  chunkedFromArray,
  createChunkedDocValue,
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
import { invertSteps } from './step-invert';
import { mapPath, mapPoint, mapSelection } from './step-mapping';
import { applyStep, type NodeLiveTracker } from './steps';
import {
  type AnchorHandle,
  AnchorRegistry,
  type RangeAnchorHandle,
} from './storage/anchor-store';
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

/** Detached document state container holding immutable nodes, anchors, and capabilities. */
export interface DocumentSession {
  readonly destroy: () => void;
  readonly detach: () => void;
  readonly epoch: number;
  readonly id: string;
  readonly value: () => DocumentValue;
}

/** Staged transaction tracker recording live node identity and key preservation before commit. */
export interface StagedNodeTracker extends NodeLiveTracker {
  readonly commit: () => void;
  readonly getNodeKey: (node: object) => NodeKey;
}

const EMPTY_CHILDREN: readonly Descendant[] =
  /*#__PURE__*/
  freeze([]);
export const DESTROYED_DOC_VALUE: DocumentValue =
  /*#__PURE__*/
  freeze({ children: EMPTY_CHILDREN });

export const bestEffort = (fn: () => void) => {
  try {
    fn();
  } catch {
    // Isolate teardown errors.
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

/** Internal session contract exposing capability slots, ports, and node key tracking. */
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

/** Allocates a monotonic session-local fallback element ID. */
export const allocateElementId = (): string =>
  `el_t${(seqEl += 1).toString(36)}`;

function cloneFast(nodes: readonly Descendant[]): Descendant[] {
  const len = nodes.length;
  countWork('session.cloneNode', len);
  const out = new Array<Descendant>(len);
  for (let i = 0; i < len; i += 1) {
    const n = nodes[i] as Record<string, unknown>;
    let cl: Descendant;
    if (isString(n.text)) {
      cl = objKeys(n).length === 1 ? { text: n.text } : (cloneValue(n) as any);
    } else if (Array.isArray(n.children)) {
      const kids = cloneFast(n.children as readonly Descendant[]);
      const ks = objKeys(n);
      if (ks.length === 2 && isString(n.type)) {
        cl = { children: kids, type: n.type };
      } else {
        const cp: Record<string, unknown> = {};
        for (const k of ks) {
          if (isSafeObjectKey(k)) {
            cp[k] = k === 'children' ? kids : cloneValue(n[k]);
          }
        }
        cl = cp as unknown as Descendant;
      }
    } else cl = cloneValue(n) as any;
    out[i] = freeze(cl);
  }
  return out;
}

/** Normalizes a root array, envelope, or document object into a frozen `DocumentValue`. */
export function normalizeInitialValue(
  initial: DocumentValue | readonly Descendant[]
): DocumentValue {
  const rec = isPlainObj(initial) ? initial : null;
  const u =
    rec && !Array.isArray(rec.children) && isPlainObj(rec.document)
      ? (rec.document as unknown as DocumentValue)
      : initial;
  if (!isPlainObj(u)) {
    return createChunkedDocValue(
      chunkedFromArray(
        cloneFast(
          Array.isArray(u) && u.length
            ? u
            : [{ children: [{ text: '' }], type: 'paragraph' }]
        )
      )
    );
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
  const mv = v.meta ?? (isObj(v.metadata) ? v.metadata : undefined);
  return createChunkedDocValue(
    chunkedFromArray(cloneFast(Array.isArray(v.children) ? v.children : [])),
    roots,
    v.records ? cloneRecords(v.records) : undefined,
    mv ? cloneValue(mv) : undefined
  );
}

const walkTree = (fn: (n: object) => void) => {
  const w = (n: Descendant): void => {
    fn(n);
    if (isElementNode(n)) for (const c of n.children) w(c);
  };
  return w;
};

function inCurrentDoc(s: CoreSession, node: object): boolean {
  const { _x: x } = s;
  if (x.dn?.has(node)) return false;
  if (x.ln?.has(node)) return true;
  const scan = (list: readonly Descendant[]): boolean =>
    list.some(
      (n) =>
        n === node ||
        (isElementNode(n) && n.children.length > 0 && scan(n.children))
    );
  const doc = s.valueRef;
  const hit =
    scan(doc.children) ||
    Boolean(doc.roots && Object.values(doc.roots).some(scan));
  if (hit) (x.ln ??= new WeakSet()).add(node);
  return hit;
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
  if (s.ports.has(token.id)) {
    failErr(
      `Port "${token.description}" is already registered on session "${s.id}"`
    );
  }
  s.ports.set(token.id, impl);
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

function makeStagedTracker(s: CoreSession): StagedNodeTracker {
  const { _x: x } = s;
  const sk = new Map<object, NodeKey>();
  const sl = new Map<object, boolean>();
  const so = new Map<NodeKey, object | null>();
  const keyOf = (n: object) => sk.get(n) ?? x.nk?.get(n);
  const ownerOf = (k: NodeKey) => (so.has(k) ? so.get(k) : x.ko?.get(k));
  const stage = (n: object, live: boolean) => {
    sl.set(n, live);
    const k = keyOf(n);
    if (k !== undefined && (live || ownerOf(k) === n)) {
      so.set(k, live ? n : null);
    }
  };
  const unmark = (n: object) => stage(n, false);
  return {
    commit: () => {
      if (sk.size) {
        x.nk ??= new WeakMap();
        const { nk } = x;
        for (const [n, k] of sk) nk.set(n, k);
      }
      if (sl.size) {
        x.ln ??= new WeakSet();
        x.dn ??= new WeakSet();
        const { dn, ln } = x;
        for (const [n, live] of sl) {
          (live ? ln : dn).add(n);
          (live ? dn : ln).delete(n);
        }
      }
      if (so.size) {
        x.ko ??= new Map();
        const { ko } = x;
        for (const [k, o] of so) {
          if (o) ko.set(k, o);
          else ko.delete(k);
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
  ko?: Map<NodeKey, object>;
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
    x.nk ??= new WeakMap();
    const k = getOrInit(x.nk, node, nextKey);
    if (!x.dn?.has(node)) {
      x.ko ??= new Map();
      const { ko } = x;
      if (!ko.has(k)) ko.set(k, node);
    }
    return k;
  }
  hasNodeKey(node: object) {
    return Boolean(this._x.nk?.has(node));
  }
  getLiveNodeByKey(key: NodeKey) {
    return this._x.ko?.get(key);
  }
  copyNodeKey(prev: object, next: object) {
    if (prev !== next) {
      this._x.nk ??= new WeakMap();
      this._x.nk.set(next, this.getNodeKey(prev));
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
    if (slots.length) {
      capRun?.mountSessionCapabilities(this, slots, rep, {
        applyStep,
        invertSteps,
        mapPath,
        mapPoint,
        mapSelection,
      });
    }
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
    const [ph, pd] = [this._h, this.detached];
    this._h = host;
    this.detached = false;
    bump(this);
    try {
      if (slots.length) {
        capRun?.mountSessionCapabilities(this, slots, false, {
          applyStep,
          invertSteps,
          mapPath,
          mapPoint,
          mapSelection,
        });
      }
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

/** Creates a detached `DocumentSession` initialized from `initial`. */
export const createDocumentSession = (
  initial: DocumentValue | readonly Descendant[],
  options?: { readonly id?: string }
): DocumentSession => new CoreSession(initial, options?.id);

/** Returns true when `value` is a branded Plate `DocumentSession`. */
export const isDocumentSession = (value: unknown): value is InternalSession =>
  isObj(value) &&
  SESSION_BRAND in value &&
  Boolean((value as unknown as InternalSession)[SESSION_BRAND]);
