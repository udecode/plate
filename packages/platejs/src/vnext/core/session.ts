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

export interface DocumentSession {
  readonly detach: () => void;
  readonly destroy: () => void;
  readonly epoch: number;
  readonly id: string;
  readonly value: () => DocumentValue;
}

export interface InternalSession extends DocumentSession {
  readonly anchors: AnchorRegistry;
  readonly capabilityInstances: Map<symbol, CapabilityInstance<unknown>>;
  destroyed: boolean;
  detached: boolean;
  docVersion: number;
  epochValue: number;
  readonly getNodeKey: (node: object) => NodeKey;
  readonly getPort: <T>(token: PortToken<T>) => T | undefined;
  readonly mountCapabilities: (
    slots: readonly CapabilitySlot[],
    host: SessionHost
  ) => void;
  readonly ports: Map<symbol, unknown>;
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

export function createDocumentSession(
  initial: DocumentValue | readonly Descendant[],
  options?: { readonly id?: string }
): DocumentSession {
  globalSessionCounter += 1;
  const id = options?.id ?? `session_${globalSessionCounter}`;
  const anchors = new AnchorRegistry();
  const nodeToKey = new WeakMap<object, NodeKey>();
  let nextKeyId = 1;

  const getNodeKey = (node: object): NodeKey => {
    let key = nodeToKey.get(node);
    if (key === undefined) {
      key = nextKeyId as NodeKey;
      nextKeyId += 1;
      nodeToKey.set(node, key);
    }
    return key;
  };

  const session: InternalSession = {
    anchors,
    capabilityInstances: new Map(),
    destroy: () => {
      if (session.destroyed) return;
      session.destroyed = true;
      session.epochValue += 1;
      for (const inst of session.capabilityInstances.values()) {
        inst.onDestroy?.();
      }
      session.capabilityInstances.clear();
      session.ports.clear();
      anchors.clear();
    },
    destroyed: false,
    detach: () => {
      if (session.detached || session.destroyed) return;
      session.detached = true;
      session.epochValue += 1;
      for (const inst of session.capabilityInstances.values()) {
        inst.onDetach?.();
      }
    },
    detached: false,
    docVersion: 0,
    get epoch() {
      return session.epochValue;
    },
    epochValue: 1,
    getNodeKey,
    getPort: <T>(token: PortToken<T>): T | undefined =>
      session.ports.get(token.id) as T | undefined,
    id,
    mountCapabilities: (slots, host) => {
      for (const slot of slots) {
        if (!session.capabilityInstances.has(slot.id)) {
          const inst = slot.createSessionState(host);
          session.capabilityInstances.set(slot.id, inst);
        }
      }
    },
    ports: new Map(),
    registerPort: <T>(token: PortToken<T>, impl: T) => {
      session.ports.set(token.id, impl);
    },
    resume: (slots, host) => {
      if (session.destroyed) {
        throw new Error(`Cannot resume destroyed DocumentSession "${id}"`);
      }
      session.detached = false;
      session.epochValue += 1;
      session.mountCapabilities(slots, host);
      for (const inst of session.capabilityInstances.values()) {
        inst.onResume?.();
      }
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

export function isDocumentSession(value: unknown): value is InternalSession {
  return (
    typeof value === 'object' &&
    value !== null &&
    'epoch' in value &&
    'detach' in value &&
    'destroy' in value &&
    'value' in value &&
    typeof (value as DocumentSession).value === 'function'
  );
}
