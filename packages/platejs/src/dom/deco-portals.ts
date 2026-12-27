import type * as C from '../core';
import { getOrInit } from '../core/plugin-utils';
import type { DOMSpec } from './types';

export interface DecorationPortalHost {
  readonly host: HTMLElement;
  readonly key: string;
  readonly render: () => unknown;
  readonly version: number;
}

export interface EditableDecorationEngineHandle {
  readonly hasBlock: (i: number) => boolean;
  readonly onBlur: (t: EventTarget | null) => void;
  readonly setInactive: (v: boolean) => void;
}

const EMPTY_PORTAL_HOSTS: readonly DecorationPortalHost[] = [];

interface DecoPortalStoreEntry {
  readonly listeners: Set<() => void>;
  snapshot: readonly DecorationPortalHost[];
}

const DECO_PORTAL_STORES =
  /*#__PURE__*/
  new WeakMap<HTMLElement, DecoPortalStoreEntry>();

const EDITABLE_DECO_ENGINES =
  /*#__PURE__*/
  new WeakMap<HTMLElement, EditableDecorationEngineHandle>();

/** Transient view-only range decoration registry (used by navigation flash feedback). */
export const viewRangeDecorations =
  /*#__PURE__*/
  new WeakMap<
    C.Editor,
    NonNullable<DOMSpec['decorateTextLeaf']> & {
      readonly render?: DOMSpec['renderDecoratedLeaf'];
    }
  >();

const getPortalStore = (editable: HTMLElement): DecoPortalStoreEntry =>
  getOrInit(DECO_PORTAL_STORES, editable, () => ({
    listeners: new Set(),
    snapshot: EMPTY_PORTAL_HOSTS,
  }));

export const subscribeDecorationPortals = (
  editable: HTMLElement | null | undefined,
  listener: () => void
): (() => void) => {
  if (!editable) return () => {};
  const store = getPortalStore(editable);
  store.listeners.add(listener);
  return () => {
    store.listeners.delete(listener);
  };
};

export const getDecorationPortalHosts = (
  editable: HTMLElement | null | undefined
): readonly DecorationPortalHost[] =>
  (editable ? DECO_PORTAL_STORES.get(editable)?.snapshot : undefined) ??
  EMPTY_PORTAL_HOSTS;

export const publishDecorationPortals = (
  editable: HTMLElement,
  next: readonly DecorationPortalHost[]
): void => {
  const store = DECO_PORTAL_STORES.get(editable);
  if (!next.length && (!store || !store.snapshot.length)) return;
  const prev = store?.snapshot ?? EMPTY_PORTAL_HOSTS;
  const same =
    prev.length === next.length &&
    prev.every(
      (p, i) =>
        p.host === next[i].host &&
        p.key === next[i].key &&
        p.render === next[i].render &&
        p.version === next[i].version
    );
  if (same) return;
  const target = store ?? getPortalStore(editable);
  target.snapshot = next.length ? next : EMPTY_PORTAL_HOSTS;
  for (const fn of [...target.listeners]) {
    try {
      fn();
    } catch {
      // ignore subscriber errors
    }
  }
};

export const registerEditableDecorationEngine = (
  editable: HTMLElement,
  handle: EditableDecorationEngineHandle
): void => {
  EDITABLE_DECO_ENGINES.set(editable, handle);
};

export const unregisterEditableDecorationEngine = (
  editable: HTMLElement
): void => {
  EDITABLE_DECO_ENGINES.delete(editable);
};

export const hasEditableBlockDecoration = (
  el: HTMLElement | null | undefined,
  i: number
): boolean => Boolean(el && EDITABLE_DECO_ENGINES.get(el)?.hasBlock(i));

export const notifyEditableInactiveBlur = (
  el: HTMLElement | null | undefined,
  t: EventTarget | null
): void => {
  if (el) EDITABLE_DECO_ENGINES.get(el)?.onBlur(t);
};

export const setEditableInactiveSelectionVisible = (
  el: HTMLElement | null | undefined,
  v: boolean
): void => {
  if (el) EDITABLE_DECO_ENGINES.get(el)?.setInactive(v);
};
