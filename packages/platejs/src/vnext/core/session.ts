import { AnchorRegistry } from './anchors';
import { cloneValue } from './clone';
import type {
  CapabilityInstance,
  CapabilitySlot,
  PortToken,
  SessionHost,
} from './ports';
import type { Descendant, DocumentValue, NodeKey, Selection } from './types';

let globalSessionCounter = 0;

const SESSION_BRAND = Symbol('platejs.vnext.documentSession');

/** Opaque resumable document session owning value, anchors, and capabilities. */
export interface DocumentSession {
  readonly detach: () => void;
  readonly destroy: () => void;
  readonly epoch: number;
  readonly id: string;
  readonly value: () => DocumentValue;
}

/** Internal session state backing live editor mutations and NodeKey tracking. */
export interface InternalSession extends DocumentSession {
  readonly [SESSION_BRAND]: true;
  readonly anchors: AnchorRegistry;
  readonly capabilityInstances: Map<symbol, CapabilityInstance<unknown>>;
  destroyed: boolean;
  detached: boolean;
  docVersion: number;
  epochValue: number;
  readonly getActiveHost: () => SessionHost | null;
  readonly getNodeKey: (node: object) => NodeKey;
  readonly getPort: <T>(token: PortToken<T>) => T | undefined;
  readonly invalidateRead: () => void;
  readonly mountCapabilities: (
    slots: readonly CapabilitySlot[],
    host: SessionHost,
    replaceExisting?: boolean
  ) => void;
  readonly ports: Map<symbol, unknown>;
  readonly preserveNodeKey: (prevNode: object, nextNode: object) => void;
  readEpoch: number;
  readonly registerPort: <T>(token: PortToken<T>, impl: T) => void;
  readonly resume: (
    slots: readonly CapabilitySlot[],
    host: SessionHost
  ) => void;
  selection: Selection | null;
  selectionVersion: number;
  storedMarks: Readonly<Record<string, unknown>> | null;
  valueRef: DocumentValue;
  version: number;
}

/** Normalizes an initial block array or DocumentValue into a valid root value. */
export function normalizeInitialValue(
  initial: DocumentValue | readonly Descendant[]
): DocumentValue {
  if (Array.isArray(initial)) {
    return {
      children:
        initial.length > 0
          ? cloneValue(initial)
          : [{ children: [{ text: '' }], type: 'paragraph' }],
    };
  }
  const v = initial as DocumentValue;
  return {
    children:
      v.children.length > 0
        ? cloneValue(v.children)
        : [{ children: [{ text: '' }], type: 'paragraph' }],
    ...(v.roots ? { roots: cloneValue(v.roots) } : {}),
    ...(v.records ? { records: cloneValue(v.records) } : {}),
    ...(v.meta ? { meta: cloneValue(v.meta) } : {}),
  };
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
  let nextKeyId = 1;
  let activeHost: SessionHost | null = null;

  const getNodeKey = (node: object): NodeKey => {
    let key = nodeToKey.get(node);
    if (key === undefined) {
      key = nextKeyId as NodeKey;
      nextKeyId += 1;
      nodeToKey.set(node, key);
    }
    return key;
  };

  const preserveNodeKey = (prevNode: object, nextNode: object): void => {
    if (prevNode === nextNode) return;
    const key = getNodeKey(prevNode);
    nodeToKey.set(nextNode, key);
  };

  // Session-owned indirect host delegate so resumed capabilities always route to the active editor.
  const proxyHost: SessionHost = {
    applySteps: (steps, meta) => {
      if (!activeHost || session.destroyed || session.detached) return null;
      return activeHost.applySteps(steps, meta);
    },
    getPort: (token) => session.getPort(token),
    getValue: () => session.valueRef,
    invalidateRead: () => {
      session.invalidateRead();
      activeHost?.invalidateRead?.();
    },
    registerPort: (token, impl) => session.registerPort(token, impl),
    get userId() {
      return activeHost?.userId;
    },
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

  const session: InternalSession = {
    [SESSION_BRAND]: true,
    anchors,
    capabilityInstances: new Map(),
    destroy: () => {
      if (session.destroyed) return;
      session.destroyed = true;
      session.detached = true;
      session.epochValue += 1;
      session.readEpoch += 1;
      try {
        runLifecycleHook('onDestroy');
      } finally {
        activeHost = null;
        session.capabilityInstances.clear();
        session.ports.clear();
        anchors.clear();
      }
    },
    destroyed: false,
    detach: () => {
      if (session.detached || session.destroyed) return;
      session.detached = true;
      session.epochValue += 1;
      session.readEpoch += 1;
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
    id,
    invalidateRead: () => {
      session.readEpoch += 1;
    },
    mountCapabilities: (slots, host, replaceExisting = false) => {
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
      activeHost = host;
      for (const slot of slots) {
        if (replaceExisting || !session.capabilityInstances.has(slot.id)) {
          const prev = session.capabilityInstances.get(slot.id);
          if (prev && replaceExisting) {
            try {
              prev.onDestroy?.();
            } catch {
              // ignore cleanup errors during reconfigure
            }
          }
          const inst = slot.createSessionState(proxyHost);
          session.capabilityInstances.set(slot.id, inst);
        }
      }
    },
    ports: new Map(),
    preserveNodeKey,
    readEpoch: 0,
    registerPort: <T>(token: PortToken<T>, impl: T) => {
      session.ports.set(token.id, impl);
    },
    resume: (slots, host) => {
      if (session.destroyed) {
        throw new Error(`Cannot resume destroyed DocumentSession "${id}"`);
      }
      if (activeHost !== null && activeHost !== host && !session.detached) {
        throw new Error(
          `DocumentSession "${id}" is already attached to another editor; detach() it first`
        );
      }
      activeHost = host;
      session.detached = false;
      session.epochValue += 1;
      session.readEpoch += 1;
      session.mountCapabilities(slots, host);
      runLifecycleHook('onResume');
    },
    selection: null,
    selectionVersion: 0,
    storedMarks: null,
    value: () => session.valueRef,
    valueRef: normalizeInitialValue(initial),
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
