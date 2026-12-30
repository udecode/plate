import {
  createContext,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from 'react';

import type { NodeKey } from '../../../core';
import { getOrInit } from '../../../core/plugin-utils';
import { getEditableElement, mountedOf } from '../../../dom';
import { useOptionalEditor } from '../../../react/context';

const useIsoLayoutEffect =
  typeof window === 'undefined' ? useEffect : useLayoutEffect;

export function useEditableRef(): RefObject<HTMLElement | null> {
  const editor = useOptionalEditor();
  const ref = useRef<HTMLElement | null>(null);
  useIsoLayoutEffect(() => {
    ref.current = editor
      ? (mountedOf(editor)?.host ?? getEditableElement(editor))
      : null;
  });
  return ref;
}

const NOOP = () => {};
const GET_NULL = () => null;

export type PaginationLayoutBlockLocation = Readonly<{
  displayPageNumber: number | null;
  endDisplayPageNumber: number | null;
  endPageIndex: number;
  pageIndex: number;
  sectionIndex: number;
  sectionPageIndex: number;
}>;

export type PaginationLayoutIntrospector = Readonly<{
  converged: boolean;
  getDisplayPageNumber: (pageIndex: number) => number | null;
  getPageOfBlock: (key: string) => PaginationLayoutBlockLocation | null;
  getRunningMarker: (
    pageIndex: number,
    kind: string,
    policy?: 'first' | 'last'
  ) => string | null;
  iterations: number;
  pageCount: number;
}>;

export type PaginationLayoutContextValue = Readonly<{
  hostRef: RefObject<HTMLElement | null>;
  introspector: PaginationLayoutIntrospector | null;
  layout: unknown;
}>;

type Listener = () => void;

export type HostLayoutStore = {
  introspector: PaginationLayoutIntrospector | null;
  introspectorListeners: Set<Listener>;
  keyListeners: Map<string, Set<Listener>>;
  listeners: Set<Listener>;
  markerListeners: Set<Listener>;
  snapshot: unknown;
};

export type RefWatcher = {
  key?: string;
  kind: 'introspector' | 'key' | 'marker' | 'snapshot';
  listener: Listener;
  ref: RefObject<HTMLElement | null>;
};

export const HOST_LAYOUT_STORES = new WeakMap<HTMLElement, HostLayoutStore>();
export const ALL_REF_WATCHERS = new Set<RefWatcher>();
export const PaginationLayoutContext =
  createContext<PaginationLayoutContextValue | null>(null);

const samePaginationBlockLocation = (
  a: PaginationLayoutBlockLocation | null | undefined,
  b: PaginationLayoutBlockLocation | null | undefined
): boolean =>
  a === b ||
  Boolean(
    a &&
    b &&
    a.pageIndex === b.pageIndex &&
    a.endPageIndex === b.endPageIndex &&
    a.displayPageNumber === b.displayPageNumber &&
    a.endDisplayPageNumber === b.endDisplayPageNumber &&
    a.sectionIndex === b.sectionIndex &&
    a.sectionPageIndex === b.sectionPageIndex
  );

export const getHostLayoutStore = (host: HTMLElement): HostLayoutStore =>
  getOrInit(HOST_LAYOUT_STORES, host, () => ({
    introspector: null,
    introspectorListeners: new Set(),
    keyListeners: new Map(),
    listeners: new Set(),
    markerListeners: new Set(),
    snapshot: null,
  }));

export function publishHostLayoutUpdate(
  host: HTMLElement,
  nextSnapshot: unknown,
  nextIntrospector: PaginationLayoutIntrospector | null,
  snapshotChanged: boolean,
  introspectorChanged: boolean
): void {
  if (!snapshotChanged && !introspectorChanged) return;
  const store = getHostLayoutStore(host);
  const prev = store.introspector;
  if (snapshotChanged) store.snapshot = nextSnapshot;
  if (introspectorChanged) store.introspector = nextIntrospector;
  const seen = new Set<Listener>();
  const ping = (fn: Listener) => {
    if (!seen.has(fn)) {
      seen.add(fn);
      fn();
    }
  };
  const blockMoved = (k: string) =>
    !samePaginationBlockLocation(
      prev?.getPageOfBlock(k),
      nextIntrospector?.getPageOfBlock(k)
    );
  if (snapshotChanged) store.listeners.forEach(ping);
  if (introspectorChanged) {
    store.introspectorListeners.forEach(ping);
    store.markerListeners.forEach(ping);
    for (const [k, subs] of store.keyListeners) {
      if (blockMoved(k)) subs.forEach(ping);
    }
  }
  for (const w of ALL_REF_WATCHERS) {
    if (nextSnapshot !== null && w.ref.current !== host) continue;
    if (
      (w.kind === 'snapshot' && snapshotChanged) ||
      (introspectorChanged &&
        (w.kind === 'introspector' ||
          w.kind === 'marker' ||
          (w.kind === 'key' && Boolean(w.key && blockMoved(w.key)))))
    ) {
      ping(w.listener);
    }
  }
}

type RefEntry = {
  listeners: Set<Listener>;
  refs: Array<RefObject<HTMLElement | null>>;
};
const PRIMARY_REFS = new WeakMap<object, RefEntry>();
const EMPTY_REF: RefObject<HTMLElement | null> = { current: null };
const GET_EMPTY_REF = () => EMPTY_REF;

const unwrapEd = (ed: object): object => ed;
const getPrimaryEntry = (ed: object): RefEntry =>
  getOrInit(PRIMARY_REFS, unwrapEd(ed), () => ({
    listeners: new Set(),
    refs: [],
  }));

export function registerPrimaryEditableRef(
  editor: object,
  ref: RefObject<HTMLElement | null>
): () => void {
  const e = getPrimaryEntry(editor);
  e.refs = [...e.refs.filter((r) => r !== ref), ref];
  e.listeners.forEach((fn) => fn());
  return () => {
    const next = e.refs.filter((r) => r !== ref);
    if (next.length !== e.refs.length) {
      e.refs = next;
      e.listeners.forEach((fn) => fn());
    }
  };
}

export const notifyPrimaryEditableRefListeners = (ed: object | null): void => {
  if (ed) PRIMARY_REFS.get(unwrapEd(ed))?.listeners.forEach((fn) => fn());
};

export function useResolvedPaginationEditableRef(
  editableRef?: RefObject<HTMLElement | null>
): RefObject<HTMLElement | null> | undefined {
  const ctxHost = useContext(PaginationLayoutContext)?.hostRef;
  const editor = useOptionalEditor();
  const edRef = useEditableRef();
  const sub = useCallback(
    (fn: Listener) => {
      if (editableRef || ctxHost || !editor) return NOOP;
      const { listeners } = getPrimaryEntry(editor);
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    [ctxHost, editableRef, editor]
  );
  const snap = useCallback(
    () =>
      editableRef ??
      ctxHost ??
      (editor
        ? (PRIMARY_REFS.get(unwrapEd(editor))?.refs.at(-1) ?? EMPTY_REF)
        : EMPTY_REF),
    [ctxHost, editableRef, editor]
  );
  const primary = useSyncExternalStore(sub, snap, GET_EMPTY_REF);
  return (
    editableRef ??
    ctxHost ??
    (primary !== EMPTY_REF ? primary : editor ? edRef : undefined)
  );
}

function usePaginationStoreValue<T>(
  kind: 'introspector' | 'key' | 'snapshot',
  editableRef?: RefObject<HTMLElement | null>,
  keyStr = ''
): T | null {
  const ctx = useContext(PaginationLayoutContext);
  const targetRef = useResolvedPaginationEditableRef(editableRef);
  const active = kind !== 'key' || Boolean(keyStr);
  const sub = useCallback(
    (fn: Listener) => {
      if (!active || !targetRef) return NOOP;
      const w: RefWatcher =
        kind === 'key'
          ? { key: keyStr, kind, listener: fn, ref: targetRef }
          : { kind, listener: fn, ref: targetRef };
      ALL_REF_WATCHERS.add(w);
      const store = targetRef.current
        ? getHostLayoutStore(targetRef.current)
        : null;
      const subs = store
        ? kind === 'snapshot'
          ? store.listeners
          : kind === 'introspector'
            ? store.introspectorListeners
            : getOrInit(store.keyListeners, keyStr, () => new Set())
        : undefined;
      subs?.add(fn);
      return () => {
        ALL_REF_WATCHERS.delete(w);
        subs?.delete(fn);
        if (kind === 'key' && store && !subs?.size) {
          store.keyListeners.delete(keyStr);
        }
      };
    },
    [active, keyStr, kind, targetRef]
  );
  const snap = useCallback((): T | null => {
    if (!active) return null;
    const host = targetRef?.current;
    const store = host ? HOST_LAYOUT_STORES.get(host) : undefined;
    if (kind === 'snapshot') {
      return ((host ? store?.snapshot : editableRef ? null : ctx?.layout) ??
        null) as T | null;
    }
    const intro = host
      ? store?.introspector
      : editableRef
        ? null
        : ctx?.introspector;
    return ((kind === 'introspector' ? intro : intro?.getPageOfBlock(keyStr)) ??
      null) as T | null;
  }, [active, ctx, editableRef, keyStr, kind, targetRef]);
  return useSyncExternalStore(sub, snap, GET_NULL);
}

export const usePaginationLayoutSnapshot = <TSnapshot = unknown>(
  editableRef?: RefObject<HTMLElement | null>
): TSnapshot | null =>
  usePaginationStoreValue<TSnapshot>('snapshot', editableRef);

export const usePaginationLayoutIntrospector = <
  TIntrospector extends PaginationLayoutIntrospector =
    PaginationLayoutIntrospector,
>(
  editableRef?: RefObject<HTMLElement | null>
): TIntrospector | null =>
  usePaginationStoreValue<TIntrospector>('introspector', editableRef);

export const usePaginationBlockLocation = (
  key?: NodeKey | string | null,
  editableRef?: RefObject<HTMLElement | null>
): PaginationLayoutBlockLocation | null =>
  usePaginationStoreValue<PaginationLayoutBlockLocation>(
    'key',
    editableRef,
    key != null ? String(key) : ''
  );
