import {
  createContext,
  type RefObject,
  useCallback,
  useContext,
  useSyncExternalStore,
} from 'react';

import type { Editor, NodeKey } from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import { useOptionalEditor } from './controller';
import { useEditableRef } from './refs';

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

type PaginationLayoutRunningMarkerPolicy = 'first' | 'last';

export type PaginationLayoutIntrospector = Readonly<{
  converged: boolean;
  getDisplayPageNumber: (pageIndex: number) => number | null;
  getPageOfBlock: (key: string) => PaginationLayoutBlockLocation | null;
  getRunningMarker: (
    pageIndex: number,
    kind: string,
    policy?: PaginationLayoutRunningMarkerPolicy
  ) => string | null;
  iterations: number;
  pageCount: number;
}>;

export type PaginationLayoutContextValue = Readonly<{
  hostRef: RefObject<HTMLElement | null>;
  introspector: PaginationLayoutIntrospector | null;
  layout: unknown;
}>;

type LayoutListener = () => void;

export type HostLayoutStore = {
  introspector: PaginationLayoutIntrospector | null;
  introspectorListeners: Set<LayoutListener>;
  keyListeners: Map<string, Set<LayoutListener>>;
  listeners: Set<LayoutListener>;
  markerListeners: Set<LayoutListener>;
  snapshot: unknown;
};

export type RefWatcher = {
  key?: string;
  kind: 'introspector' | 'key' | 'marker' | 'snapshot';
  listener: LayoutListener;
  ref: RefObject<HTMLElement | null>;
};

export const HOST_LAYOUT_STORES = new WeakMap<HTMLElement, HostLayoutStore>();
export const ALL_REF_WATCHERS = new Set<RefWatcher>();

export function samePaginationBlockLocation(
  a: PaginationLayoutBlockLocation | null | undefined,
  b: PaginationLayoutBlockLocation | null | undefined
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.pageIndex === b.pageIndex &&
    a.endPageIndex === b.endPageIndex &&
    a.displayPageNumber === b.displayPageNumber &&
    a.endDisplayPageNumber === b.endDisplayPageNumber &&
    a.sectionIndex === b.sectionIndex &&
    a.sectionPageIndex === b.sectionPageIndex
  );
}

export function getHostLayoutStore(host: HTMLElement): HostLayoutStore {
  let store = HOST_LAYOUT_STORES.get(host);
  if (!store) {
    store = {
      introspector: null,
      introspectorListeners: new Set(),
      keyListeners: new Map(),
      listeners: new Set(),
      markerListeners: new Set(),
      snapshot: null,
    };
    HOST_LAYOUT_STORES.set(host, store);
  }
  return store;
}

export function publishHostLayoutUpdate(
  host: HTMLElement,
  nextSnapshot: unknown,
  nextIntrospector: PaginationLayoutIntrospector | null,
  snapshotChanged: boolean,
  introspectorChanged: boolean
): void {
  if (!snapshotChanged && !introspectorChanged) return;

  const store = getHostLayoutStore(host);
  const prevIntrospector = store.introspector;

  if (snapshotChanged) {
    store.snapshot = nextSnapshot;
  }
  if (introspectorChanged) {
    store.introspector = nextIntrospector;
  }

  const notified = new Set<LayoutListener>();
  const notifyOnce = (listener: LayoutListener) => {
    if (notified.has(listener)) return;
    notified.add(listener);
    listener();
  };

  const blockLocChanged = (key: string) =>
    !samePaginationBlockLocation(
      prevIntrospector?.getPageOfBlock(key) ?? null,
      nextIntrospector?.getPageOfBlock(key) ?? null
    );

  if (snapshotChanged) store.listeners.forEach(notifyOnce);
  if (introspectorChanged) {
    store.introspectorListeners.forEach(notifyOnce);
    store.markerListeners.forEach(notifyOnce);
    for (const [key, keySubs] of store.keyListeners) {
      if (blockLocChanged(key)) keySubs.forEach(notifyOnce);
    }
  }

  for (const watcher of ALL_REF_WATCHERS) {
    if (nextSnapshot !== null && watcher.ref.current !== host) continue;
    const hit =
      (watcher.kind === 'snapshot' && snapshotChanged) ||
      (introspectorChanged &&
        (watcher.kind === 'introspector' ||
          watcher.kind === 'marker' ||
          (watcher.kind === 'key' &&
            Boolean(watcher.key && blockLocChanged(watcher.key)))));
    if (hit) notifyOnce(watcher.listener);
  }
}

export const PaginationLayoutContext =
  createContext<PaginationLayoutContextValue | null>(null);

type PrimaryEditableRefEntry = {
  listeners: Set<() => void>;
  refs: Array<RefObject<HTMLElement | null>>;
};

const PRIMARY_EDITABLE_REFS = new WeakMap<object, PrimaryEditableRefEntry>();
const EMPTY_EDITABLE_REF: RefObject<HTMLElement | null> = {
  current: null,
};
const GET_EMPTY_EDITABLE_REF = () => EMPTY_EDITABLE_REF;

function unwrapPrimaryEditableEditor(editor: object): object {
  let cur = editor;
  for (let depth = 0; depth < 16; depth += 1) {
    const parent = EDITOR_INTERNALS.get(cur as Editor)?.parentEditor;
    if (!parent || parent === cur) break;
    cur = parent;
  }
  return cur;
}

function getPrimaryEditableRefEntry(editor: object): PrimaryEditableRefEntry {
  const key = unwrapPrimaryEditableEditor(editor);
  let entry = PRIMARY_EDITABLE_REFS.get(key);
  if (!entry) {
    entry = { listeners: new Set(), refs: [] };
    PRIMARY_EDITABLE_REFS.set(key, entry);
  }
  return entry;
}

function getActivePrimaryEditableRef(
  editor: object | null
): RefObject<HTMLElement | null> {
  if (!editor) return EMPTY_EDITABLE_REF;
  const refs = PRIMARY_EDITABLE_REFS.get(
    unwrapPrimaryEditableEditor(editor)
  )?.refs;
  return refs && refs.length > 0
    ? (refs.at(-1) ?? EMPTY_EDITABLE_REF)
    : EMPTY_EDITABLE_REF;
}

export function registerPrimaryEditableRef(
  editor: object,
  ref: RefObject<HTMLElement | null>
): () => void {
  const entry = getPrimaryEditableRefEntry(editor);
  entry.refs = entry.refs.filter((existing) => existing !== ref);
  entry.refs.push(ref);
  entry.listeners.forEach((listener) => listener());
  return () => {
    const nextRefs = entry.refs.filter((existing) => existing !== ref);
    if (nextRefs.length !== entry.refs.length) {
      entry.refs = nextRefs;
      entry.listeners.forEach((listener) => listener());
    }
  };
}

export function notifyPrimaryEditableRefListeners(editor: object | null): void {
  if (!editor) return;
  PRIMARY_EDITABLE_REFS.get(
    unwrapPrimaryEditableEditor(editor)
  )?.listeners.forEach((listener) => listener());
}

export function useResolvedPaginationEditableRef(
  editableRef?: RefObject<HTMLElement | null>
): RefObject<HTMLElement | null> | undefined {
  const ctx = useContext(PaginationLayoutContext);
  const editor = useOptionalEditor();
  const editorEditableRef = useEditableRef();

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (editableRef || ctx?.hostRef || !editor) return NOOP;
      const entry = getPrimaryEditableRefEntry(editor);
      entry.listeners.add(onStoreChange);
      return () => {
        entry.listeners.delete(onStoreChange);
      };
    },
    [ctx?.hostRef, editableRef, editor]
  );

  const getSnapshot = useCallback(
    (): RefObject<HTMLElement | null> =>
      editableRef ??
      ctx?.hostRef ??
      (editor ? getActivePrimaryEditableRef(editor) : EMPTY_EDITABLE_REF),
    [ctx?.hostRef, editableRef, editor]
  );

  const primaryRef = useSyncExternalStore(
    subscribe,
    getSnapshot,
    GET_EMPTY_EDITABLE_REF
  );

  if (editableRef) return editableRef;
  if (ctx?.hostRef) return ctx.hostRef;
  if (primaryRef !== EMPTY_EDITABLE_REF) return primaryRef;
  return editor ? editorEditableRef : undefined;
}

function usePaginationStoreValue<T>(
  kind: 'introspector' | 'key' | 'snapshot',
  editableRef?: RefObject<HTMLElement | null>,
  keyStr = ''
): T | null {
  const ctx = useContext(PaginationLayoutContext);
  const targetRef = useResolvedPaginationEditableRef(editableRef);
  const active = kind !== 'key' || Boolean(keyStr);

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!active || !targetRef) return NOOP;
      const watcher: RefWatcher =
        kind === 'key'
          ? { key: keyStr, kind, listener: onStoreChange, ref: targetRef }
          : { kind, listener: onStoreChange, ref: targetRef };
      ALL_REF_WATCHERS.add(watcher);
      const host = targetRef.current;
      const store = host ? getHostLayoutStore(host) : null;
      let subs: Set<LayoutListener> | undefined;
      if (store) {
        if (kind === 'snapshot') subs = store.listeners;
        else if (kind === 'introspector') subs = store.introspectorListeners;
        else {
          subs = store.keyListeners.get(keyStr);
          if (!subs) {
            subs = new Set();
            store.keyListeners.set(keyStr, subs);
          }
        }
        subs.add(onStoreChange);
      }
      return () => {
        ALL_REF_WATCHERS.delete(watcher);
        subs?.delete(onStoreChange);
        if (kind === 'key' && store && subs?.size === 0) {
          store.keyListeners.delete(keyStr);
        }
      };
    },
    [active, keyStr, kind, targetRef]
  );

  const getSnapshot = useCallback((): T | null => {
    if (!active) return null;
    const host = targetRef?.current;
    if (kind === 'snapshot') {
      return (
        ((host
          ? HOST_LAYOUT_STORES.get(host)?.snapshot
          : editableRef
            ? null
            : ctx?.layout) as T | null) ?? null
      );
    }
    const introspector = host
      ? HOST_LAYOUT_STORES.get(host)?.introspector
      : editableRef
        ? null
        : ctx?.introspector;
    return (
      ((kind === 'introspector'
        ? introspector
        : introspector?.getPageOfBlock(keyStr)) as T | null) ?? null
    );
  }, [active, ctx, editableRef, keyStr, kind, targetRef]);

  return useSyncExternalStore(subscribe, getSnapshot, GET_NULL);
}

export function usePaginationLayoutSnapshot<TSnapshot = unknown>(
  editableRef?: RefObject<HTMLElement | null>
): TSnapshot | null {
  return usePaginationStoreValue<TSnapshot>('snapshot', editableRef);
}

export function usePaginationLayoutIntrospector<
  TIntrospector extends PaginationLayoutIntrospector =
    PaginationLayoutIntrospector,
>(editableRef?: RefObject<HTMLElement | null>): TIntrospector | null {
  return usePaginationStoreValue<TIntrospector>('introspector', editableRef);
}

export function usePaginationBlockLocation(
  key?: NodeKey | string | null,
  editableRef?: RefObject<HTMLElement | null>
): PaginationLayoutBlockLocation | null {
  return usePaginationStoreValue<PaginationLayoutBlockLocation>(
    'key',
    editableRef,
    key !== undefined && key !== null ? String(key) : ''
  );
}
