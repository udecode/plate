import { getOrInit } from '../core/plugin-utils';
import {
  readShadowAwareSelectionPoints,
  type ShadowAwareSelectionPoints,
} from './foreign-surface';
import {
  getSelectionForEditable,
  sameDOMSelectionPoints,
  writeEditableDOMSelection,
} from './selection-writes';
import type { ForeignSurfaceRegistry } from './types';

export type EditableDomMutationListener = (
  records: readonly MutationRecord[],
  fromReconciler: boolean
) => void;

export interface EditableDomMutationSubscribeOptions {
  readonly attributeFilter?: readonly string[];
}

interface DOMObserverConnectOptions {
  readonly onMutations?: (records: readonly MutationRecord[]) => void;
}

export interface DOMObserver {
  readonly connect: (
    host: HTMLElement,
    options?: DOMObserverConnectOptions
  ) => void;
  readonly disconnect: () => void;
  readonly ignore: <T>(fn: () => T) => T;
  readonly isIgnoring: () => boolean;
  readonly isSpuriousFocusReset: (
    next: ShadowAwareSelectionPoints | null
  ) => boolean;
  readonly noteFocus: () => void;
  readonly readSelection: (pre?: ShadowAwareSelectionPoints | null) => boolean;
  readonly sample: () => ShadowAwareSelectionPoints | null;
  readonly takeMutations: () => MutationRecord[];
  readonly writeSelection: (
    anchorNode: Node,
    anchorOffset: number,
    focusNode: Node,
    focusOffset: number,
    options?: {
      readonly assoc?: -1 | 1;
      readonly backward?: boolean;
      readonly force?: boolean | 'repaint';
      readonly foreignSurfaces?: ForeignSurfaceRegistry;
    }
  ) => boolean;
}

const OBSERVE_OPTIONS: MutationObserverInit = {
  characterData: true,
  characterDataOldValue: true,
  childList: true,
  subtree: true,
};

interface EditableWatchListenerEntry {
  readonly attrSet?: ReadonlySet<string>;
  readonly fn: EditableDomMutationListener;
}

interface EditableWatchEntry {
  attrFilterKey?: string;
  attrObserver?: MutationObserver;
  readonly listeners: Map<
    EditableDomMutationListener,
    EditableWatchListenerEntry
  >;
  standalone?: MutationObserver;
}

const EDITABLE_WATCH =
  /*#__PURE__*/
  new WeakMap<HTMLElement, EditableWatchEntry>();

const EDITABLE_OBSERVERS =
  /*#__PURE__*/
  new WeakMap<HTMLElement, DOMObserver>();

const getMutationObserverCtor = (host: HTMLElement) =>
  host.ownerDocument.defaultView?.MutationObserver ??
  (typeof MutationObserver === 'function' ? MutationObserver : null);

const notifyEditableListeners = (
  host: HTMLElement | null,
  records: readonly MutationRecord[],
  fromReconciler: boolean
): void => {
  const listeners = host ? EDITABLE_WATCH.get(host)?.listeners : undefined;
  if (!listeners?.size) return;
  for (const { fn } of [...listeners.values()]) {
    try {
      fn(records, fromReconciler);
    } catch {
      // Listener errors must never break DOM observation or reconciliation.
    }
  }
};

const notifyAttributeListeners = (
  host: HTMLElement | null,
  records: readonly MutationRecord[],
  fromReconciler: boolean
): void => {
  const listeners = host ? EDITABLE_WATCH.get(host)?.listeners : undefined;
  if (!listeners?.size || !records.length) return;
  for (const { attrSet, fn } of [...listeners.values()]) {
    if (!attrSet) continue;
    const matched = records.filter(
      (r) =>
        r.type === 'attributes' &&
        r.attributeName !== null &&
        attrSet.has(r.attributeName)
    );
    if (!matched.length) continue;
    try {
      fn(matched, fromReconciler);
    } catch {
      // Listener errors must never break DOM observation or reconciliation.
    }
  }
};

const syncAttributeObserver = (
  editable: HTMLElement,
  entry: EditableWatchEntry
): void => {
  const attrs = new Set<string>();
  for (const sub of entry.listeners.values()) {
    if (sub.attrSet) {
      for (const attr of sub.attrSet) attrs.add(attr);
    }
  }
  if (!attrs.size) {
    entry.attrObserver?.disconnect();
    entry.attrObserver = undefined;
    entry.attrFilterKey = undefined;
    return;
  }
  const sorted = [...attrs].sort();
  const nextKey = sorted.join('\0');
  if (entry.attrObserver && entry.attrFilterKey === nextKey) return;
  entry.attrObserver?.disconnect();
  const Ctor = getMutationObserverCtor(editable);
  if (!Ctor) {
    entry.attrObserver = undefined;
    entry.attrFilterKey = undefined;
    return;
  }
  const mo = new Ctor((records) => {
    if (records.length) {
      notifyAttributeListeners(
        editable,
        records,
        Boolean(EDITABLE_OBSERVERS.get(editable)?.isIgnoring())
      );
    }
  });
  mo.observe(editable, {
    attributeFilter: sorted,
    attributes: true,
    subtree: true,
  });
  entry.attrObserver = mo;
  entry.attrFilterKey = nextKey;
};

const ensureStandaloneObserver = (
  editable: HTMLElement,
  entry: EditableWatchEntry
): void => {
  if (EDITABLE_OBSERVERS.has(editable) || entry.standalone) return;
  const Ctor = getMutationObserverCtor(editable);
  if (!Ctor) return;
  const mo = new Ctor((records) => {
    if (records.length) notifyEditableListeners(editable, records, false);
  });
  mo.observe(editable, OBSERVE_OPTIONS);
  entry.standalone = mo;
};

/**
 * Subscribes to editable DOM mutations and reconciler flushes via the single shared DOMObserver.
 * Pass `attributeFilter` to lazily attach one shared attribute-filtered observer only while needed.
 */
export function subscribeEditableDomMutations(
  editable: HTMLElement,
  listener: EditableDomMutationListener,
  options?: EditableDomMutationSubscribeOptions
): () => void {
  const entry = getOrInit(EDITABLE_WATCH, editable, (): EditableWatchEntry => ({
    listeners: new Map(),
  }));
  const attrSet = options?.attributeFilter?.length
    ? new Set(options.attributeFilter)
    : undefined;
  entry.listeners.set(listener, { attrSet, fn: listener });
  ensureStandaloneObserver(editable, entry);
  syncAttributeObserver(editable, entry);
  return () => {
    entry.listeners.delete(listener);
    if (!entry.listeners.size) {
      entry.standalone?.disconnect();
      entry.attrObserver?.disconnect();
      EDITABLE_WATCH.delete(editable);
    } else {
      syncAttributeObserver(editable, entry);
    }
  };
}

/** Runs framework DOM mutations inside the owning editable's DOMObserver.ignore() when mounted. */
export function ignoreEditableDomMutations<T>(
  node: Node | null | undefined,
  fn: () => T
): T {
  const el =
    node && node.nodeType === 1
      ? (node as HTMLElement)
      : (node?.parentElement ?? null);
  const editable = el?.closest<HTMLElement>('[data-editor="true"]') ?? null;
  const obs = editable ? EDITABLE_OBSERVERS.get(editable) : undefined;
  return obs ? obs.ignore(fn) : fn();
}

export const getComposedEventTarget = (event: Event): EventTarget | null =>
  event.composedPath?.()[0] ?? event.target;

export function observePrintMedia(
  win: Window | null | undefined,
  cb: (printing: boolean) => void
): () => void {
  if (!win) return () => {};
  const media = win.matchMedia?.('print');
  const update = (e: Event) =>
    cb(
      e.type === 'beforeprint' ||
        (e.type === 'change' && Boolean(media?.matches))
    );
  const bind = (on: boolean) => {
    const m = on ? 'addEventListener' : 'removeEventListener';
    media?.[m]?.('change', update);
    win[m]('beforeprint', update);
    win[m]('afterprint', update);
  };
  cb(Boolean(media?.matches));
  bind(true);
  return () => bind(false);
}

/** Creates the single MutationObserver-backed DOMObserver for one editable surface. */
export function createDOMObserver(): DOMObserver {
  let host: HTMLElement | null = null;
  let observer: MutationObserver | null = null;
  let onMutations: ((records: readonly MutationRecord[]) => void) | undefined;
  let queue: MutationRecord[] = [];
  let ignoredRecords: MutationRecord[] = [];
  let suppressDepth = 0;
  let focusMarkedAt = 0;
  let prev: ShadowAwareSelectionPoints | null = null;

  const sample = (): ShadowAwareSelectionPoints | null =>
    host
      ? readShadowAwareSelectionPoints(
          host,
          getSelectionForEditable(host),
          undefined,
          prev?.anchor ?? null
        )
      : null;

  const api: DOMObserver = {
    connect(targetHost, options) {
      if (host === targetHost && observer) {
        if (options?.onMutations) {
          ({ onMutations } = options);
        }
        return;
      }
      api.disconnect();
      const watch = EDITABLE_WATCH.get(targetHost);
      if (watch?.standalone) {
        watch.standalone.disconnect();
        watch.standalone = undefined;
      }
      host = targetHost;
      onMutations = options?.onMutations;
      EDITABLE_OBSERVERS.set(targetHost, api);
      const Ctor = getMutationObserverCtor(targetHost);
      if (Ctor) {
        observer = new Ctor((records) => {
          if (!records.length) return;
          if (suppressDepth > 0) {
            ignoredRecords.push(...records);
            return;
          }
          queue.push(...records);
          onMutations?.(records);
          notifyEditableListeners(host, records, false);
        });
        observer.observe(targetHost, OBSERVE_OPTIONS);
      }
    },
    disconnect() {
      const prevHost = host;
      observer?.disconnect();
      observer = null;
      queue = [];
      ignoredRecords = [];
      onMutations = undefined;
      if (prevHost && EDITABLE_OBSERVERS.get(prevHost) === api) {
        EDITABLE_OBSERVERS.delete(prevHost);
        const watch = EDITABLE_WATCH.get(prevHost);
        if (watch?.listeners.size) ensureStandaloneObserver(prevHost, watch);
      }
      host = null;
    },
    ignore<T>(fn: () => T): T {
      const watch = host ? EDITABLE_WATCH.get(host) : undefined;
      if (suppressDepth === 0) {
        const pre = observer?.takeRecords() ?? [];
        if (pre.length) queue.push(...pre);
        const preAttr = watch?.attrObserver?.takeRecords() ?? [];
        if (preAttr.length && host) {
          const targetHost = host;
          queueMicrotask(() =>
            notifyAttributeListeners(targetHost, preAttr, false)
          );
        }
      }
      suppressDepth += 1;
      try {
        return fn();
      } finally {
        const dropped = observer?.takeRecords() ?? [];
        if (dropped.length) ignoredRecords.push(...dropped);
        const attrDropped = watch?.attrObserver?.takeRecords() ?? [];
        suppressDepth -= 1;
        if (suppressDepth === 0) {
          const batch = ignoredRecords;
          ignoredRecords = [];
          if (batch.length && host) {
            const targetHost = host;
            queueMicrotask(() =>
              notifyEditableListeners(targetHost, batch, true)
            );
          }
        }
        if (attrDropped.length && host) {
          const targetHost = host;
          queueMicrotask(() =>
            notifyAttributeListeners(targetHost, attrDropped, true)
          );
        }
      }
    },
    isIgnoring: () => suppressDepth > 0,
    isSpuriousFocusReset(next) {
      if (!host || !next || !prev || Date.now() - focusMarkedAt > 200) {
        return false;
      }
      const [an, ao] = next.anchor;
      return (
        an === next.focus[0] &&
        !ao &&
        !next.focus[1] &&
        (an === host || an === host.firstChild) &&
        !sameDOMSelectionPoints(prev, next)
      );
    },
    noteFocus() {
      focusMarkedAt = Date.now();
    },
    readSelection(live = sample()) {
      if (!live || (prev && sameDOMSelectionPoints(prev, live))) return false;
      prev = live;
      return true;
    },
    sample,
    takeMutations() {
      const raw = observer?.takeRecords() ?? [];
      if (raw.length && host && EDITABLE_WATCH.get(host)?.listeners.size) {
        const targetHost = host;
        const stolen = raw.slice();
        queueMicrotask(() =>
          notifyEditableListeners(targetHost, stolen, false)
        );
      }
      if (!queue.length) return raw;
      const merged = raw.length ? [...queue, ...raw] : queue;
      queue = [];
      return merged;
    },
    writeSelection(aN, aO, fN, fO, options) {
      if (!host) return false;
      const win = host.ownerDocument.defaultView;
      const { scrollTop } = host;
      const prevY = win?.scrollY;
      const wrote = writeEditableDOMSelection(host, aN, aO, fN, fO, {
        ...options,
        resetRanges: options?.force,
      });
      if (host.scrollTop !== scrollTop) host.scrollTop = scrollTop;
      if (prevY !== undefined && win && win.scrollY !== prevY) {
        win.scrollTo?.({ behavior: 'instant' as ScrollBehavior, top: prevY });
      }
      if (wrote) prev = sample() ?? { anchor: [aN, aO], focus: [fN, fO] };
      return wrote;
    },
  };

  return api;
}
