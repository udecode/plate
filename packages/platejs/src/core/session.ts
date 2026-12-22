import {
  chunkedFromArray,
  createChunkedDocValue,
  getRootChunks,
  isOwnedSequence,
} from './chunk-list';
import { cloneRecords, cloneValue, isSafeObjectKey } from './clone';
import { getOrInit, isObj, isString } from './plugin-utils';
import type { StateStore } from './plugins';
import {
  type CapabilityInstance,
  type CapabilitySlot,
  countWork,
  type PortToken,
  type SessionHost,
} from './ports';
import type { SchemaIdentity } from './schema';
import { isCrossRootMovedPath } from './step-mapping';
import {
  applyStep,
  invertSteps,
  mapPath,
  mapPoint,
  mapSelection,
  type NodeLiveTracker,
} from './steps';
import { bindHostToSession } from './trusted-remote';
import {
  type Descendant,
  type DocumentValue,
  isElementNode,
  type NodeKey,
  type Point,
  type Selection,
  type Step,
} from './types';

/** Live document point anchor that tracks edits across commits. */
export interface AnchorHandle {
  readonly destroy: () => void;
  readonly id: number;
  readonly read: () => Point | null;
  readonly root?: string;
}

/** Live document range anchor tracking anchor and focus points across edits. */
export interface RangeAnchorHandle {
  readonly destroy: () => void;
  readonly id: number;
  readonly read: () => { readonly anchor: Point; readonly focus: Point } | null;
  readonly root?: string;
}

interface AnchorEntry {
  anchor: Point | null;
  focus: Point | null | undefined;
  root?: string;
}

const invalidateAnchor = (e: AnchorEntry) => {
  e.anchor = null;
  e.focus = null;
};

/** Session-owned registry updating point and range anchors on commit. */
export class AnchorRegistry {
  private nextId = 1;
  private readonly entries = new Map<number, AnchorEntry>();

  private register<T>(
    anchor: Point,
    focus: Point | null | undefined,
    root: string | undefined,
    read: (entry: AnchorEntry) => T
  ) {
    const id = this.nextId;
    this.nextId += 1;
    const entry: AnchorEntry = {
      anchor: cloneValue(anchor),
      focus: focus && cloneValue(focus),
      root,
    };
    this.entries.set(id, entry);
    return {
      destroy: () => {
        invalidateAnchor(entry);
        this.entries.delete(id);
      },
      id,
      read: () => read(entry),
      get root() {
        return entry.root;
      },
    };
  }

  createPoint(point: Point, root?: string): AnchorHandle {
    return this.register(point, undefined, root, (e) =>
      e.anchor ? cloneValue(e.anchor) : null
    );
  }

  createRange(anchor: Point, focus: Point, root?: string): RangeAnchorHandle {
    return this.register(anchor, focus ?? null, root, (e) =>
      e.anchor && e.focus
        ? { anchor: cloneValue(e.anchor), focus: cloneValue(e.focus) }
        : null
    );
  }

  mapSteps(steps: readonly Step[]): void {
    if (!this.entries.size) return;
    for (const step of steps) {
      for (const [id, e] of this.entries) {
        const { anchor, focus, root } = e;
        const moved = anchor
          ? isCrossRootMovedPath(anchor.path, step, root)
          : false;
        if (
          anchor &&
          focus !== null &&
          (!focus || moved === isCrossRootMovedPath(focus.path, step, root)) &&
          (e.anchor = mapPoint(anchor, step, root)) &&
          (!focus || (e.focus = mapPoint(focus, step, root)) !== null)
        ) {
          if (moved && step.kind === 'moveNode') e.root = step.toRoot;
          continue;
        }
        invalidateAnchor(e);
        this.entries.delete(id);
      }
    }
  }

  clear(): void {
    for (const e of this.entries.values()) invalidateAnchor(e);
    this.entries.clear();
  }
}

export const sessionSteps = {
  applyStep,
  invertSteps,
  mapPath,
  mapPoint,
  mapSelection,
};

let globalSessionCounter = 0;
let globalNodeCounter = 0;
let elementIdSeq = 0;

const allocateNodeKey = (): NodeKey => String((globalNodeCounter += 1));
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
  readonly commit: () => void;
  readonly getNodeKey: (node: object) => NodeKey;
}

const EMPTY_DESTROYED_VALUE: DocumentValue =
  /*#__PURE__*/
  (() => Object.freeze({ children: Object.freeze([]) }))();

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
  readonly getActiveHost: () => SessionHost | null;
  readonly getNodeKey: (node: object) => NodeKey;
  readonly getPort: <T>(token: PortToken<T>) => T | undefined;
  readonly hasNodeKey: (node: object) => boolean;
  readonly invalidateRead: () => void;
  readonly isLiveNode: (node: object) => boolean;
  readonly markLiveTree: (node: Descendant) => void;
  readonly mountCapabilities: (
    slots: readonly CapabilitySlot[],
    host: SessionHost,
    replaceExisting?: boolean
  ) => void;
  readonly pluginStates: Map<symbol, StateStore<any>>;
  readonly pluginViewStores: Map<symbol, StateStore<Record<string, unknown>>>;
  readonly ports: Map<symbol, unknown>;
  readonly preserveNodeKey: (prevNode: object, nextNode: object) => void;
  readEpoch: number;
  readonly registerPort: <T>(token: PortToken<T>, impl: T) => void;
  readonly removeCapability: (capId: symbol) => void;
  readonly replacePort: <T>(token: PortToken<T>, impl: T) => void;
  readonly resume: (
    slots: readonly CapabilitySlot[],
    host: SessionHost
  ) => void;
  selection: Selection | null;
  selectionVersion: number;
  readonly stateFields: Map<object, unknown>;
  storedMarks: Readonly<Record<string, unknown>> | null;
  readonly unmarkLiveTree: (node: Descendant) => void;
  readonly unmarkNode: (node: object) => void;
  readonly unregisterPort: <T>(token: PortToken<T>, expectedImpl?: T) => void;
  valueRef: DocumentValue;
  version: number;
}

/** Allocates a unique persistent editor element node id deterministically (SSR / Next.js Cache Components safe). */
export const allocateElementId = (): string =>
  `el_t${(elementIdSeq += 1).toString(36)}`;

function cloneDocNodesFast(
  nodes: readonly Descendant[],
  liveNodes?: WeakSet<object>
): Descendant[] {
  const len = nodes.length;
  countWork('session.cloneNode', len);
  const out = new Array<Descendant>(len);
  for (let i = 0; i < len; i += 1) {
    const n = nodes[i] as Record<string, unknown>;
    let cloned: Descendant;
    if (isString(n.text)) {
      cloned =
        Object.keys(n).length === 1
          ? { text: n.text }
          : (cloneValue(n) as unknown as Descendant);
    } else if (Array.isArray(n.children)) {
      const kids = cloneDocNodesFast(
        n.children as readonly Descendant[],
        liveNodes
      );
      const keys = Object.keys(n);
      if (keys.length === 2 && isString(n.type)) {
        cloned = { children: kids, type: n.type };
      } else {
        const copy: Record<string, unknown> = {};
        for (const key of keys) {
          if (isSafeObjectKey(key)) {
            copy[key] = key === 'children' ? kids : cloneValue(n[key]);
          }
        }
        cloned = copy as unknown as Descendant;
      }
    } else cloned = cloneValue(n) as unknown as Descendant;
    liveNodes?.add(cloned);
    out[i] = Object.freeze(cloned);
  }
  return out;
}

/** Normalizes an initial block array, DocumentValue, or PersistedDocument into a valid root value. */
export function normalizeInitialValue(
  initial: DocumentValue | readonly Descendant[],
  liveNodes?: WeakSet<object>
): DocumentValue {
  const rec = isObj(initial) && !Array.isArray(initial) ? initial : null;
  const unwrapped =
    rec &&
    !Array.isArray(rec.children) &&
    isObj(rec.document) &&
    !Array.isArray(rec.document)
      ? (rec.document as unknown as DocumentValue)
      : initial;
  if (!isObj(unwrapped) || Array.isArray(unwrapped)) {
    const nodes =
      Array.isArray(unwrapped) && unwrapped.length
        ? unwrapped
        : [{ children: [{ text: '' }], type: 'paragraph' }];
    return createChunkedDocValue(
      chunkedFromArray(cloneDocNodesFast(nodes, liveNodes))
    );
  }
  const v = unwrapped as DocumentValue & {
    readonly metadata?: Readonly<Record<string, unknown>>;
  };
  const kids = cloneDocNodesFast(
    Array.isArray(v.children) ? v.children : [],
    liveNodes
  );
  let clonedRoots: Record<string, readonly Descendant[]> | undefined;
  if (isObj(v.roots)) {
    clonedRoots = {};
    for (const [rk, rv] of Object.entries(v.roots)) {
      if (!isSafeObjectKey(rk) || rk === 'main' || !Array.isArray(rv)) continue;
      const children = cloneDocNodesFast(rv, liveNodes);
      getRootChunks(children);
      clonedRoots[rk] = children;
    }
  }
  const metaVal = v.meta ?? v.metadata;
  return createChunkedDocValue(
    chunkedFromArray(kids),
    clonedRoots,
    v.records ? cloneRecords(v.records) : undefined,
    metaVal ? cloneValue(metaVal) : undefined
  );
}

const trackTree = (visit: (node: object) => void) => {
  const walk = (node: Descendant): void => {
    visit(node);
    if (isElementNode(node)) {
      for (const child of node.children) walk(child);
    }
  };
  return walk;
};

/** Creates a resumable DocumentSession initialized from a document value. */
export function createDocumentSession(
  initial: DocumentValue | readonly Descendant[],
  options?: { readonly id?: string }
): DocumentSession {
  const id = options?.id ?? `session_${(globalSessionCounter += 1)}`;
  const anchors = new AnchorRegistry();
  const nodeToKey = new WeakMap<object, NodeKey>();
  const liveNodes = new WeakSet<object>();
  const liveKeyOwners = new Map<NodeKey, object>();
  const portOwners = new Map<symbol, symbol>();
  let activeHost: SessionHost | null = null;

  const markLiveTree = trackTree((node) => {
    liveNodes.add(node);
    const key = nodeToKey.get(node);
    if (key !== undefined) liveKeyOwners.set(key, node);
  });
  const unmarkNode = (node: object) => {
    liveNodes.delete(node);
    const key = nodeToKey.get(node);
    if (key !== undefined && liveKeyOwners.get(key) === node) {
      liveKeyOwners.delete(key);
    }
  };
  const getNodeKey = (node: object): NodeKey => {
    const key = getOrInit(nodeToKey, node, allocateNodeKey);
    if (liveNodes.has(node) && !liveKeyOwners.has(key)) {
      liveKeyOwners.set(key, node);
    }
    return key;
  };
  const preserveNodeKey = (prevNode: object, nextNode: object): void => {
    if (prevNode === nextNode) return;
    const key = getNodeKey(prevNode);
    nodeToKey.set(nextNode, key);
    liveNodes.delete(prevNode);
    liveNodes.add(nextNode);
    liveKeyOwners.set(key, nextNode);
  };
  const copyNodeKey = (prevNode: object, nextNode: object): void => {
    if (prevNode !== nextNode) nodeToKey.set(nextNode, getNodeKey(prevNode));
  };

  const createStagedTracker = (): StagedNodeTracker => {
    const stagedKeys = new Map<object, NodeKey>();
    const stagedLiveness = new Map<object, boolean>();
    const stagedKeyOwners = new Map<NodeKey, object | null>();
    const resolveKey = (n: object) => stagedKeys.get(n) ?? nodeToKey.get(n);
    const ownerOf = (k: NodeKey) =>
      stagedKeyOwners.has(k) ? stagedKeyOwners.get(k) : liveKeyOwners.get(k);
    const stageMark = (node: object) => {
      stagedLiveness.set(node, true);
      const key = resolveKey(node);
      if (key !== undefined) stagedKeyOwners.set(key, node);
    };
    const stageUnmark = (node: object) => {
      stagedLiveness.set(node, false);
      const key = resolveKey(node);
      if (key !== undefined && ownerOf(key) === node) {
        stagedKeyOwners.set(key, null);
      }
    };
    return {
      commit: () => {
        for (const [n, k] of stagedKeys) nodeToKey.set(n, k);
        for (const [n, live] of stagedLiveness) {
          if (live) liveNodes.add(n);
          else liveNodes.delete(n);
        }
        for (const [k, owner] of stagedKeyOwners) {
          if (owner) liveKeyOwners.set(k, owner);
          else liveKeyOwners.delete(k);
        }
      },
      getNodeKey: (node) =>
        resolveKey(node) ??
        (liveNodes.has(node)
          ? getNodeKey(node)
          : getOrInit(stagedKeys, node, allocateNodeKey)),
      hasNodeKey: (node) => stagedKeys.has(node) || nodeToKey.has(node),
      isLiveNode: (node) => {
        if (stagedLiveness.get(node) ?? liveNodes.has(node)) return true;
        const key = resolveKey(node);
        return key !== undefined && Boolean(ownerOf(key));
      },
      markLiveTree: trackTree(stageMark),
      preserveNodeKey: (prevNode, nextNode) => {
        if (prevNode === nextNode) return;
        const key = stagedKeys.get(prevNode) ?? getNodeKey(prevNode);
        stagedKeys.set(nextNode, key);
        stagedLiveness.set(prevNode, false);
        stagedLiveness.set(nextNode, true);
        stagedKeyOwners.set(key, nextNode);
      },
      unmarkLiveTree: trackTree(stageUnmark),
      unmarkNode: stageUnmark,
    };
  };

  const shared =
    Array.isArray(initial) && initial.length && isOwnedSequence(initial);
  const initialValue = shared
    ? createChunkedDocValue(chunkedFromArray(initial))
    : normalizeInitialValue(initial, liveNodes);
  if (shared) for (const node of initialValue.children) markLiveTree(node);

  const runLifecycleHook = (
    hookName: 'onDestroy' | 'onDetach' | 'onResume'
  ): void => {
    let firstError: Error | undefined;
    for (const inst of session.capabilityInstances.values()) {
      try {
        inst[hookName]?.();
      } catch (error) {
        firstError ??=
          error instanceof Error ? error : new Error(String(error));
      }
    }
    if (firstError !== undefined) throw firstError;
  };
  const registerOwnedPort = <T>(
    ownerId: symbol | null,
    token: PortToken<T>,
    impl: T
  ): void => {
    if (session.ports.has(token.id)) {
      throw new Error(
        `Port "${token.description}" is already registered on session "${id}"`
      );
    }
    session.ports.set(token.id, impl);
    if (ownerId !== null) portOwners.set(token.id, ownerId);
  };
  const removeOwnedPorts = (
    ownerId: symbol,
    saved?: Array<readonly [symbol, unknown]>
  ): void => {
    for (const [portId, owner] of portOwners) {
      if (owner === ownerId) {
        saved?.push([portId, session.ports.get(portId)]);
        portOwners.delete(portId);
        session.ports.delete(portId);
      }
    }
  };
  const createSlotHost = (ownerId: symbol): SessionHost => {
    const slotHost: SessionHost & {
      readonly getSchemaIdentity?: () => SchemaIdentity | undefined;
    } = {
      applySteps: (steps, meta) =>
        session.detached || !activeHost
          ? null
          : activeHost.applySteps(steps, meta),
      canMutate: () => !session.detached && (activeHost?.canMutate?.() ?? true),
      emitEffectCommit: (payload) => {
        if (!session.detached) activeHost?.emitEffectCommit?.(payload);
      },
      getEditor: () => activeHost?.getEditor?.(),
      getPort: session.getPort,
      getSchemaIdentity: () => activeHost?.getSchemaIdentity?.(),
      getSelection: () => session.selection,
      getValue: () => session.valueRef,
      invalidateRead: () => {
        session.invalidateRead();
        activeHost?.invalidateRead?.();
      },
      isDryRun: () => activeHost?.isDryRun?.() ?? false,
      isInTransaction: () => Boolean(activeHost?.isInTransaction?.()),
      projectOtherReadCaps: (view, skipCapId) =>
        activeHost?.projectOtherReadCaps?.(view, skipCapId) ?? view,
      registerPort: (token, impl) => registerOwnedPort(ownerId, token, impl),
      reportError: (error) => activeHost?.reportError?.(error),
      steps: sessionSteps,
      get userId() {
        return activeHost?.userId;
      },
    };
    bindHostToSession(slotHost, session);
    return slotHost;
  };
  const advanceEpoch = () => {
    session.epochValue += 1;
    session.readEpoch += 1;
  };
  const assertAvailable = (host: SessionHost) => {
    if (
      activeHost !== null &&
      activeHost !== host &&
      !session.detached &&
      !session.destroyed
    ) {
      throw new Error(
        `DocumentSession "${id}" is already attached to another editor; detach() it first`
      );
    }
  };

  const session: InternalSession = {
    [SESSION_BRAND]: true,
    anchors,
    capabilityInstances: new Map(),
    copyNodeKey,
    createStagedTracker,
    destroy: () => {
      if (session.destroyed) return;
      session.destroyed = true;
      session.detached = true;
      advanceEpoch();
      try {
        runLifecycleHook('onDestroy');
      } finally {
        activeHost = null;
        session.valueRef = EMPTY_DESTROYED_VALUE;
        session.selection = null;
        session.storedMarks = null;
        for (const c of [
          session.capabilityInstances,
          session.pluginStates,
          session.pluginViewStores,
          session.stateFields,
          session.ports,
          portOwners,
          liveKeyOwners,
          anchors,
        ]) {
          c.clear();
        }
      }
    },
    destroyed: false,
    detach: () => {
      if (session.detached || session.destroyed) return;
      session.detached = true;
      advanceEpoch();
      try {
        runLifecycleHook('onDetach');
      } finally {
        activeHost = null;
      }
    },
    detached: false,
    docVersion: 0,
    get epoch() {
      return session.epochValue;
    },
    epochValue: 1,
    getActiveHost: () => activeHost,
    getNodeKey,
    getPort: <T>(token: PortToken<T>) =>
      session.ports.get(token.id) as T | undefined,
    hasNodeKey: (node) => nodeToKey.has(node),
    id,
    invalidateRead: () => {
      session.readEpoch += 1;
    },
    isLiveNode: (node) => liveNodes.has(node),
    markLiveTree,
    mountCapabilities: (slots, host, replaceExisting = false) => {
      assertAvailable(host);
      activeHost = host;
      for (const slot of slots) {
        if (!replaceExisting && session.capabilityInstances.has(slot.id)) {
          continue;
        }
        const prev = session.capabilityInstances.get(slot.id);
        const savedPorts: Array<readonly [symbol, unknown]> = [];
        if (prev && replaceExisting) removeOwnedPorts(slot.id, savedPorts);
        let inst: CapabilityInstance<unknown>;
        try {
          inst = slot.createSessionState(createSlotHost(slot.id));
        } catch (error) {
          removeOwnedPorts(slot.id);
          for (const [portId, impl] of savedPorts) {
            session.ports.set(portId, impl);
            portOwners.set(portId, slot.id);
          }
          throw error;
        }
        session.capabilityInstances.set(slot.id, inst);
        if (prev && replaceExisting) {
          try {
            prev.onDestroy?.();
          } catch {
            // ignore cleanup errors during reconfigure
          }
        }
      }
    },
    pluginStates: new Map(),
    pluginViewStores: new Map(),
    ports: new Map(),
    preserveNodeKey,
    readEpoch: 0,
    registerPort: <T>(token: PortToken<T>, impl: T) =>
      registerOwnedPort(null, token, impl),
    removeCapability: (capId: symbol) => {
      const inst = session.capabilityInstances.get(capId);
      session.capabilityInstances.delete(capId);
      removeOwnedPorts(capId);
      try {
        inst?.onDestroy?.();
      } catch {
        // isolate capability cleanup error
      }
    },
    replacePort: <T>(token: PortToken<T>, impl: T) => {
      session.ports.set(token.id, impl);
      portOwners.delete(token.id);
    },
    resume: (slots, host) => {
      if (session.destroyed) {
        throw new Error(`Cannot resume destroyed DocumentSession "${id}"`);
      }
      assertAvailable(host);
      const prevHost = activeHost;
      const prevDetached = session.detached;
      activeHost = host;
      session.detached = false;
      advanceEpoch();
      try {
        session.mountCapabilities(slots, host);
        runLifecycleHook('onResume');
      } catch (error) {
        activeHost = prevHost;
        session.detached = prevDetached;
        advanceEpoch();
        throw error;
      }
    },
    selection: null,
    selectionVersion: 0,
    stateFields: new Map(),
    storedMarks: null,
    unmarkLiveTree: trackTree(unmarkNode),
    unmarkNode,
    unregisterPort: <T>(token: PortToken<T>, expectedImpl?: T) => {
      if (
        expectedImpl === undefined ||
        session.ports.get(token.id) === expectedImpl
      ) {
        session.ports.delete(token.id);
        portOwners.delete(token.id);
      }
    },
    value: () => session.valueRef,
    valueRef: initialValue,
    version: 0,
  };
  return session;
}

/** Type guard identifying a genuine DocumentSession instance. */
export const isDocumentSession = (value: unknown): value is InternalSession =>
  isObj(value) &&
  SESSION_BRAND in value &&
  Boolean((value as unknown as InternalSession)[SESSION_BRAND]);
