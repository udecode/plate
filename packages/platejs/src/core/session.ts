import { AnchorRegistry } from './anchors';
import {
  chunkedFromArray,
  createChunkedDocValue,
  getRootChunks,
  isOwnedSequence,
} from './chunk-list';
import { cloneRecords, cloneValue, isSafeObjectKey } from './clone';
import type { StateStore } from './plugins';
import { countWork } from './ports';
import type {
  CapabilityInstance,
  CapabilitySlot,
  PortToken,
  SessionHost,
} from './ports';
import type { SchemaIdentity } from './schema';
import { invertSteps, mapPath, mapPoint, mapSelection } from './steps';
import type { NodeLiveTracker } from './steps';
import { bindHostToSession } from './trusted-remote';
import type { Descendant, DocumentValue, NodeKey, Selection } from './types';
import { isElementNode } from './types';

export const sessionSteps = { invertSteps, mapPath, mapPoint, mapSelection };

let globalSessionCounter = 0;
let globalNodeCounter = 0;

function allocateNodeKey(): NodeKey {
  globalNodeCounter += 1;
  return String(globalNodeCounter);
}

const SESSION_BRAND = Symbol('platejs.vnext.documentSession');

/** Opaque resumable document session owning value, anchors, and capabilities. */
export interface DocumentSession {
  readonly detach: () => void;
  readonly destroy: () => void;
  readonly epoch: number;
  readonly id: string;
  readonly value: () => DocumentValue;
}

/** Internal buffered node tracker whose mutations flush atomically on commit publish. */
export interface StagedNodeTracker extends NodeLiveTracker {
  readonly commit: () => void;
  readonly getNodeKey: (node: object) => NodeKey;
}

const EMPTY_DESTROYED_VALUE: DocumentValue = Object.freeze({
  children: Object.freeze([]),
});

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

let elementIdSeq = 0;

/** Allocates a unique persistent editor element node id deterministically (SSR / Next.js Cache Components safe). */
export function allocateElementId(): string {
  elementIdSeq += 1;
  return `el_t${elementIdSeq.toString(36)}`;
}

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
    if (typeof n.text === 'string') {
      const keys = Object.keys(n);
      if (keys.length === 1) {
        cloned = { text: n.text };
      } else {
        cloned = cloneValue(n) as unknown as Descendant;
      }
    } else if (Array.isArray(n.children)) {
      const kids = cloneDocNodesFast(
        n.children as readonly Descendant[],
        liveNodes
      );
      const keys = Object.keys(n);
      if (keys.length === 2 && typeof n.type === 'string') {
        cloned = { children: kids, type: n.type };
      } else {
        const copy: Record<string, unknown> = {};
        for (const key of keys) {
          if (!isSafeObjectKey(key)) continue;
          if (key === 'children') {
            copy.children = kids;
            continue;
          }
          const v = n[key];
          copy[key] = v !== null && typeof v === 'object' ? cloneValue(v) : v;
        }
        cloned = copy as unknown as Descendant;
      }
    } else {
      cloned = cloneValue(n) as unknown as Descendant;
    }
    liveNodes?.add(cloned);
    out[i] = Object.freeze(cloned);
  }
  return out;
}

function unwrapInitialDocumentInput(
  initial: unknown
): DocumentValue | readonly Descendant[] | null {
  if (initial === null || initial === undefined) return null;
  if (Array.isArray(initial)) return initial as readonly Descendant[];
  if (typeof initial !== 'object') return null;
  const rec = initial as Record<string, unknown>;
  if (
    !Array.isArray(rec.children) &&
    rec.document &&
    typeof rec.document === 'object' &&
    !Array.isArray(rec.document)
  ) {
    return rec.document as DocumentValue;
  }
  return initial as DocumentValue;
}

/** Normalizes an initial block array, DocumentValue, or PersistedDocument into a valid root value. */
export function normalizeInitialValue(
  initial: DocumentValue | readonly Descendant[],
  liveNodes?: WeakSet<object>
): DocumentValue {
  const unwrapped = unwrapInitialDocumentInput(initial);
  if (unwrapped === null || Array.isArray(unwrapped)) {
    const nodes = unwrapped?.length
      ? unwrapped
      : [{ children: [{ text: '' }], type: 'paragraph' }];
    return createChunkedDocValue(
      chunkedFromArray(cloneDocNodesFast(nodes, liveNodes))
    );
  }
  const v = unwrapped as DocumentValue & {
    readonly metadata?: Readonly<Record<string, unknown>>;
  };
  const rawChildren = Array.isArray(v.children) ? v.children : [];
  const kids = cloneDocNodesFast(rawChildren, liveNodes);
  let clonedRoots: Record<string, readonly Descendant[]> | undefined;
  if (v.roots && typeof v.roots === 'object') {
    clonedRoots = {};
    for (const [rk, rv] of Object.entries(v.roots)) {
      if (!isSafeObjectKey(rk) || rk === 'main') continue;
      if (!Array.isArray(rv)) continue;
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

/** Creates a resumable DocumentSession initialized from a document value. */
export function createDocumentSession(
  initial: DocumentValue | readonly Descendant[],
  options?: { readonly id?: string }
): DocumentSession {
  globalSessionCounter += 1;
  const id = options?.id ?? `session_${globalSessionCounter}`;
  const anchors = new AnchorRegistry();
  const nodeToKey = new WeakMap<object, NodeKey>();
  const liveNodes = new WeakSet<object>();
  const liveKeyOwners = new Map<NodeKey, object>();
  let activeHost: SessionHost | null = null;

  const trackTree = (visit: (node: object) => void) => {
    const walk = (node: Descendant): void => {
      visit(node);
      if (isElementNode(node)) {
        for (const child of node.children) walk(child);
      }
    };
    return walk;
  };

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
    let key = nodeToKey.get(node);
    if (key === undefined) {
      key = allocateNodeKey();
      nodeToKey.set(node, key);
    }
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
    if (prevNode === nextNode) return;
    nodeToKey.set(nextNode, getNodeKey(prevNode));
  };

  const createStagedTracker = (): StagedNodeTracker => {
    const stagedKeys = new Map<object, NodeKey>();
    const stagedLiveness = new Map<object, boolean>();
    const stagedKeyOwners = new Map<NodeKey, object | null>();

    const resolveKey = (node: object): NodeKey | undefined =>
      stagedKeys.get(node) ?? nodeToKey.get(node);

    const ownerOf = (key: NodeKey) => {
      const owner = stagedKeyOwners.get(key);
      return owner === undefined ? liveKeyOwners.get(key) : owner;
    };

    const stageMarkNode = (node: object): void => {
      stagedLiveness.set(node, true);
      const key = resolveKey(node);
      if (key !== undefined) stagedKeyOwners.set(key, node);
    };

    const stageUnmarkNode = (node: object): void => {
      stagedLiveness.set(node, false);
      const key = resolveKey(node);
      if (key !== undefined && ownerOf(key) === node) {
        stagedKeyOwners.set(key, null);
      }
    };

    return {
      commit: () => {
        for (const [node, key] of stagedKeys) {
          nodeToKey.set(node, key);
        }
        for (const [node, live] of stagedLiveness) {
          if (live) liveNodes.add(node);
          else liveNodes.delete(node);
        }
        for (const [key, owner] of stagedKeyOwners) {
          if (owner) liveKeyOwners.set(key, owner);
          else liveKeyOwners.delete(key);
        }
      },
      getNodeKey: (node) => {
        const existing = resolveKey(node);
        if (existing !== undefined) return existing;
        if (liveNodes.has(node)) {
          return getNodeKey(node);
        }
        const key = allocateNodeKey();
        stagedKeys.set(node, key);
        return key;
      },
      hasNodeKey: (node) => stagedKeys.has(node) || nodeToKey.has(node),
      isLiveNode: (node) => {
        if (stagedLiveness.get(node) ?? liveNodes.has(node)) return true;
        const key = resolveKey(node);
        return key !== undefined && Boolean(ownerOf(key));
      },
      markLiveTree: trackTree(stageMarkNode),
      preserveNodeKey: (prevNode, nextNode) => {
        if (prevNode === nextNode) return;
        const key = stagedKeys.get(prevNode) ?? getNodeKey(prevNode);
        stagedKeys.set(nextNode, key);
        stagedLiveness.set(prevNode, false);
        stagedLiveness.set(nextNode, true);
        stagedKeyOwners.set(key, nextNode);
      },
      unmarkLiveTree: trackTree(stageUnmarkNode),
      unmarkNode: stageUnmarkNode,
    };
  };

  const shared =
    Array.isArray(initial) && initial.length && isOwnedSequence(initial);
  const initialValue = shared
    ? createChunkedDocValue(chunkedFromArray(initial))
    : normalizeInitialValue(initial, liveNodes);
  if (shared) for (const node of initialValue.children) markLiveTree(node);

  type SessionHostWithSchema = SessionHost & {
    readonly getSchemaIdentity?: () => SchemaIdentity | undefined;
  };
  const runLifecycleHook = (
    hookName: 'onDestroy' | 'onDetach' | 'onResume'
  ): void => {
    let firstError: Error | undefined;
    for (const inst of session.capabilityInstances.values()) {
      try {
        inst[hookName]?.();
      } catch (error) {
        if (firstError === undefined) {
          firstError =
            error instanceof Error ? error : new Error(String(error));
        }
      }
    }
    if (firstError !== undefined) throw firstError;
  };

  const portOwners = new Map<symbol, symbol>();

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
    if (ownerId !== null) {
      portOwners.set(token.id, ownerId);
    }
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
    // Session-owned indirect host delegate so resumed capabilities always route to the active editor.
    const slotHost: SessionHostWithSchema = {
      steps: sessionSteps,
      applySteps: (steps, meta) => {
        if (!activeHost || session.destroyed || session.detached) return null;
        return activeHost.applySteps(steps, meta);
      },
      canMutate: () =>
        !session.destroyed &&
        !session.detached &&
        (activeHost?.canMutate?.() ?? true),
      emitEffectCommit: (payload) => {
        if (!activeHost || session.destroyed || session.detached) return;
        activeHost.emitEffectCommit?.(payload);
      },
      getEditor: () => activeHost?.getEditor?.(),
      getPort: (token) => session.getPort(token),
      getSchemaIdentity: () => activeHost?.getSchemaIdentity?.(),
      getSelection: () => session.selection,
      getValue: () => session.valueRef,
      invalidateRead: () => {
        session.invalidateRead();
        activeHost?.invalidateRead?.();
      },
      isDryRun: () => activeHost?.isDryRun?.() ?? false,
      isInTransaction: () => Boolean(activeHost?.isInTransaction?.()),
      projectOtherReadCaps: (view, skipCapabilityId) =>
        activeHost?.projectOtherReadCaps
          ? activeHost.projectOtherReadCaps(view, skipCapabilityId)
          : view,
      registerPort: (token, impl) => registerOwnedPort(ownerId, token, impl),
      reportError: (error) => {
        activeHost?.reportError?.(error);
      },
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
        session.capabilityInstances.clear();
        session.pluginStates.clear();
        session.pluginViewStores.clear();
        session.stateFields.clear();
        session.ports.clear();
        portOwners.clear();
        liveKeyOwners.clear();
        anchors.clear();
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
    getPort: <T>(token: PortToken<T>): T | undefined =>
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
        if (replaceExisting || !session.capabilityInstances.has(slot.id)) {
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
      }
    },
    pluginStates: new Map(),
    pluginViewStores: new Map(),
    ports: new Map(),
    preserveNodeKey,
    readEpoch: 0,
    registerPort: <T>(token: PortToken<T>, impl: T) => {
      registerOwnedPort(null, token, impl);
    },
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
        expectedImpl !== undefined &&
        session.ports.get(token.id) !== expectedImpl
      ) {
        return;
      }
      session.ports.delete(token.id);
      portOwners.delete(token.id);
    },
    value: () => session.valueRef,
    valueRef: initialValue,
    version: 0,
  };

  return session;
}

/** Type guard identifying a genuine DocumentSession instance. */
export function isDocumentSession(value: unknown): value is InternalSession {
  return (
    typeof value === 'object' &&
    value !== null &&
    SESSION_BRAND in value &&
    (value as InternalSession)[SESSION_BRAND]
  );
}
