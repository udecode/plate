import {
  type Editor,
  type NodeKey,
  type Path,
  pathCompare,
  type Point,
  type Selection,
} from '../../core';
import {
  EDITOR_INTERNALS,
  unwrapParentEditor,
} from '../../core/commit-pipeline';
import { getOrInit } from '../../core/plugin-utils';
import { clearDOMSelection } from '../selection-writes';
import type { MountedEditorHandle } from '../types';

export { comparePoints } from '../input-helpers';

export interface ProjectedViewSelectionOwner {
  readonly childRoot: string;
  readonly ownerPath: Path;
  readonly ownerRoot: string;
  readonly slot?: string;
}
export interface ProjectedViewSelectionEndpoint {
  readonly owner?: ProjectedViewSelectionOwner;
  readonly point: Point;
}
export interface ProjectedViewSelection {
  readonly anchor: ProjectedViewSelectionEndpoint;
  readonly focus: ProjectedViewSelectionEndpoint;
  readonly preferredX?: number;
  readonly segments: { readonly backward: boolean };
  readonly viewportBacked?: boolean;
}
export interface ContentRootViewport {
  readonly mountedKeys?: ReadonlySet<NodeKey>;
  readonly reveal?: (
    path: readonly number[],
    align?: 'auto' | 'center' | 'end' | 'start'
  ) => boolean;
}
export interface FocusedContentRootCopyRecord {
  readonly childRoot?: string;
  readonly ownerPath?: readonly number[];
  readonly ownerRoot?: string;
  readonly slot?: string;
}
export interface ViewSelectionBusEntry {
  readonly listeners: Set<() => void>;
  value: unknown;
}

type Ed = Editor;
type El = HTMLElement;
type Fn = () => void;
type Sel = Selection;
type VpGet = () => ContentRootViewport | undefined;
const BUS = Symbol.for('platejs.vnext.viewSelectionBus');

export const initW = getOrInit as <K extends object, V>(
  m: WeakMap<K, V>,
  k: K,
  init: () => V
) => V;
export const subscribeSet = (s: Set<Fn>, fn: Fn) => {
  s.add(fn);
  return () => {
    s.delete(fn);
  };
};
export const notifySetSafe = (s: ReadonlySet<Fn> | undefined) => {
  for (const fn of s ? [...s] : []) {
    try {
      fn();
    } catch {
      // isolate listener errors
    }
  }
};
export const getViewSelectionBus = () =>
  ((globalThis as Record<symbol, unknown>)[BUS] ??= new WeakMap()) as WeakMap<
    Ed,
    ViewSelectionBusEntry
  >;

export { unwrapParentEditor };
const mOf = unwrapParentEditor;
const SAVED_SEL =
  /*#__PURE__*/
  new WeakMap<Ed, Map<string, Sel>>();
export const RESTORED_VER =
  /*#__PURE__*/
  new WeakMap<Ed, number>();
export const ROOT_ELS =
  /*#__PURE__*/
  new WeakMap<Ed, Map<string, Set<El>>>();
export const ROOT_VIEWS =
  /*#__PURE__*/
  new WeakMap<Ed, Map<string, Ed>>();
export const MOUNTED_ROOT_VIEWPORTS =
  /*#__PURE__*/
  new WeakMap<Ed, Map<string, VpGet>>();
export const NODE_SELECTION_FOCUS_BY_EDITABLE =
  /*#__PURE__*/
  new WeakMap<El, () => El | null>();
export const MOUNTED_HANDLE_BY_EDITABLE =
  /*#__PURE__*/
  new WeakMap<El, MountedEditorHandle>();
export const LAST_FOCUS =
  /*#__PURE__*/
  new WeakMap<Ed, { readonly editable: El; readonly rootKey: string }>();
export const LAST_BY_ROOT =
  /*#__PURE__*/
  new WeakMap<Ed, Map<string, El>>();
const MOUNTED_LS =
  /*#__PURE__*/
  new WeakMap<Ed, Set<Fn>>();
const FOCUS_LS =
  /*#__PURE__*/
  new WeakMap<Ed, Set<Fn>>();
const LAST_MODEL =
  /*#__PURE__*/
  new WeakMap<Document, Ed>();
const LAST_MODEL_LS =
  /*#__PURE__*/
  new Set<Fn>();

export function readProjectedViewSelection(
  e: Ed
): ProjectedViewSelection | null {
  const r = getViewSelectionBus().get(mOf(e))?.value as
    | Partial<ProjectedViewSelection>
    | undefined;
  const a = r?.anchor && 'point' in r.anchor ? r.anchor : null;
  const f = r?.focus && 'point' in r.focus ? r.focus : null;
  if (!a || !f) return null;
  if (r?.segments) return r as ProjectedViewSelection;
  const c = pathCompare(a.point.path, f.point.path);
  return {
    ...r,
    segments: { backward: (c || a.point.offset - f.point.offset) > 0 },
  } as ProjectedViewSelection;
}

export const subProj = (e: Ed, fn: Fn) =>
  subscribeSet(
    initW(getViewSelectionBus(), mOf(e), () => ({
      listeners: new Set<Fn>(),
      value: null,
    })).listeners,
    fn
  );
export const saveRootSelection = (e: Ed, k: string, s: Sel) => {
  initW(SAVED_SEL, mOf(e), () => new Map()).set(k, s);
};
export const getSavedRootSelection = (e: Ed, k: string) =>
  SAVED_SEL.get(mOf(e))?.get(k) ?? null;
export const getEditorViewOwners = (e: Ed, m: Ed): Ed[] => {
  const p =
    (e as { editor?: Ed }).editor ?? EDITOR_INTERNALS.get(e)?.parentEditor;
  return p && p !== e && p !== m ? [p, m] : [m];
};
export const isOwnEditableActive = (el: El, a: Element | null | undefined) =>
  Boolean(
    a &&
    (a === el || (el.contains(a) && a.closest('[data-editor="true"]') === el))
  );
export const isInsideNonEditableDescendant = (el: El, a: Element) => {
  const ce = a.closest('[contenteditable]');
  return Boolean(
    ce && ce !== el && ce.getAttribute('contenteditable') === 'false'
  );
};
export const notifyRootFocusListeners = (e: Ed) => {
  const m = mOf(e);
  notifySetSafe(FOCUS_LS.get(e));
  if (m !== e) notifySetSafe(FOCUS_LS.get(m));
};
export const subscribeRootFocus = (e: Ed | null, fn: Fn) =>
  e
    ? subscribeSet(
        initW(FOCUS_LS, mOf(e), () => new Set()),
        fn
      )
    : () => {};

export function isAnyMountedRootEditableFocused(e: Ed | null) {
  if (!e) return false;
  const m = mOf(e);
  for (const c of m === e ? [e] : [e, m]) {
    for (const set of ROOT_ELS.get(c)?.values() ?? []) {
      for (const el of set) {
        const a = el.isConnected ? el.ownerDocument?.activeElement : null;
        if (!a) continue;
        if (
          isOwnEditableActive(el, a) &&
          !isInsideNonEditableDescendant(el, a)
        ) {
          return true;
        }
        const n = NODE_SELECTION_FOCUS_BY_EDITABLE.get(el)?.();
        if (n?.isConnected && (a === n || n.contains(a))) return true;
      }
    }
  }
  return false;
}

export const getLastFocusedModelEditor = (d?: Document) =>
  d ? (LAST_MODEL.get(d) ?? null) : null;
export const setLastFocusedModelEditor = (e: Ed | null, d?: Document) => {
  if (!d) return;
  const m = e ? mOf(e) : null;
  if (getLastFocusedModelEditor(d) === m) return;
  if (m) LAST_MODEL.set(d, m);
  else LAST_MODEL.delete(d);
  for (const fn of LAST_MODEL_LS) fn();
};
export const subscribeLastFocusedModelEditor = (fn: Fn) =>
  subscribeSet(LAST_MODEL_LS, fn);

export function descOwned(el: El, t: EventTarget | null) {
  if (!(t instanceof Node)) return true;
  let c: El | null = t instanceof HTMLElement ? t : t.parentElement;
  for (; c && c !== el; c = c.parentElement) {
    if (
      c.getAttribute('data-editor') === 'true' ||
      c.hasAttribute('data-foreign-surface')
    ) {
      return false;
    }
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(c.tagName)) return false;
  }
  return true;
}

export const isOwnFocusedEditable = (el: El) => {
  const a = el.ownerDocument.activeElement;
  return Boolean(a && (a === el || el.contains(a)) && descOwned(el, a));
};
export const getMountedRootKeys = (e: Ed): ReadonlySet<string> =>
  new Set(ROOT_ELS.get(mOf(e))?.keys());
export const subscribeMountedRoots = (e: Ed, fn: Fn) =>
  subscribeSet(
    initW(MOUNTED_LS, mOf(e), () => new Set()),
    fn
  );

export function registerMountedRootEditable(
  ed: Ed,
  k: string,
  handle: MountedEditorHandle
): Fn {
  const el = handle.dom;
  if (MOUNTED_HANDLE_BY_EDITABLE.get(el) === handle) return () => {};
  const m = mOf(ed);
  MOUNTED_HANDLE_BY_EDITABLE.set(el, handle);
  const map = initW(ROOT_ELS, m, () => new Map());
  const set = getOrInit(map, k, () => new Set<El>());
  set.add(el);
  const owners = ed !== m ? getEditorViewOwners(ed, m) : [];
  if (ed !== m) {
    for (const o of owners) initW(ROOT_VIEWS, o, () => new Map()).set(k, ed);
    const p = (m as { __projectedViewSelection?: unknown })
      .__projectedViewSelection;
    if (p != null) Object.assign(ed, { __projectedViewSelection: p });
  }
  notifySetSafe(MOUNTED_LS.get(m));
  return () => {
    MOUNTED_HANDLE_BY_EDITABLE.delete(el);
    if (LAST_BY_ROOT.get(m)?.get(k) === el) LAST_BY_ROOT.get(m)?.delete(k);
    if (LAST_FOCUS.get(m)?.editable === el) LAST_FOCUS.delete(m);
    if (LAST_FOCUS.get(ed)?.editable === el) LAST_FOCUS.delete(ed);
    for (const o of owners) {
      if (ROOT_VIEWS.get(o)?.get(k) === ed) ROOT_VIEWS.get(o)?.delete(k);
    }
    set.delete(el);
    if (!set.size) map.delete(k);
    notifySetSafe(MOUNTED_LS.get(m));
  };
}

export const getDocumentSelection = (d: Document) =>
  d.defaultView?.getSelection?.() ?? d.getSelection?.() ?? null;
export const getEventTargetElement = (t: EventTarget | null) =>
  t instanceof Element ? t : t instanceof Node ? t.parentElement : null;
export const isEventOwnedByEditable = (el: El, t: EventTarget | null) => {
  if (!(t instanceof Node)) return true;
  const near = getEventTargetElement(t)?.closest('[data-editor="true"]');
  return !near || near === el;
};
export const hasDOMSelectionInEl = (el: El, nc = false) => {
  const s = getDocumentSelection(el.ownerDocument);
  if (!s?.rangeCount || (nc && s.isCollapsed)) return false;
  const { anchorNode: a, focusNode: f } = s;
  return Boolean(a && f && el.contains(a) && el.contains(f));
};
export const isFocusedSpacerIn = (el: El, a: Element | null): a is El =>
  a instanceof HTMLElement &&
  a !== el &&
  el.contains(a) &&
  a.hasAttribute('data-editor-spacer');

const inEl = (t: El, s: globalThis.Selection) =>
  Boolean(
    (s.anchorNode && t.contains(s.anchorNode)) ||
    (s.focusNode && t.contains(s.focusNode))
  );
function clearSel(
  d: Document,
  pred: (s: globalThis.Selection) => boolean,
  sup: (n: boolean) => void
) {
  const s = getDocumentSelection(d);
  if (!s?.rangeCount || !pred(s)) return;
  sup(true);
  try {
    clearDOMSelection(s);
  } finally {
    sup(false);
  }
}
export const clearRootSelection = (el: El, sup: (n: boolean) => void) =>
  clearSel(el.ownerDocument, (s) => inEl(el, s), sup);
export const clearModelSel = (ed: Ed, el: El, sup: (n: boolean) => void) =>
  clearSel(
    el.ownerDocument,
    (s) => {
      if (inEl(el, s)) return true;
      for (const set of ROOT_ELS.get(mOf(ed))?.values() ?? []) {
        for (const m of set) if (m.isConnected && inEl(m, s)) return true;
      }
      return false;
    },
    sup
  );
