import type { Editor, NodeKey, Path, Point, Selection } from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import { getOrInit, isObj } from '../../core/plugin-utils';
import { comparePoints } from '../input-helpers';
import { clearDOMSelection } from '../selection-writes';
import type { MountedEditorHandle } from '../types';

export interface ContentRootViewport {
  readonly mountedKeys?: ReadonlySet<NodeKey>;
  readonly reveal?: (
    path: readonly number[],
    align?: 'auto' | 'center' | 'end' | 'start'
  ) => boolean;
}

export const getOrInitWeak = getOrInit as <K extends object, V>(
  map: WeakMap<K, V>,
  key: K,
  init: () => V
) => V;

export function subscribeSet(
  set: Set<() => void>,
  listener: () => void
): () => void {
  set.add(listener);
  return () => {
    set.delete(listener);
  };
}

export function notifySetSafe(set: ReadonlySet<() => void> | undefined): void {
  if (!set || set.size === 0) return;
  for (const listener of [...set]) {
    try {
      listener();
    } catch {
      // isolate listener errors
    }
  }
}

export function isOwnEditableActive(
  el: HTMLElement,
  active: Element | null | undefined
): boolean {
  return Boolean(
    active &&
    (active === el ||
      (el.contains(active) && active.closest?.('[data-editor="true"]') === el))
  );
}

export function isInsideNonEditableDescendant(
  rootEl: HTMLElement,
  active: Element
): boolean {
  const nearestCE = active.closest?.('[contenteditable]');
  return Boolean(
    nearestCE &&
    nearestCE !== rootEl &&
    nearestCE.getAttribute('contenteditable') === 'false'
  );
}

export { comparePoints };

const VIEW_SELECTION_BUS_SYMBOL =
  /*#__PURE__*/
  Symbol.for('platejs.vnext.viewSelectionBus');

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

export interface ViewSelectionBusEntry {
  readonly listeners: Set<() => void>;
  value: unknown;
}

export function getViewSelectionBus(): WeakMap<Editor, ViewSelectionBusEntry> {
  const g = globalThis as Record<symbol, unknown>;
  let map = g[VIEW_SELECTION_BUS_SYMBOL] as
    | WeakMap<Editor, ViewSelectionBusEntry>
    | undefined;
  if (!map) {
    map = new WeakMap<Editor, ViewSelectionBusEntry>();
    g[VIEW_SELECTION_BUS_SYMBOL] = map;
  }
  return map;
}

export function hasProjectedViewSelection(editor: Editor): boolean {
  const raw = getViewSelectionBus().get(
    unwrapModelEditorForRootFocus(editor)
  )?.value;
  return Boolean(
    raw &&
    typeof raw === 'object' &&
    'anchor' in raw &&
    'focus' in raw &&
    (raw as { anchor?: unknown }).anchor &&
    (raw as { focus?: unknown }).focus
  );
}

export function readProjectedViewSelection(
  editor: Editor
): ProjectedViewSelection | null {
  const raw = getViewSelectionBus().get(
    unwrapModelEditorForRootFocus(editor)
  )?.value;
  if (!isObj(raw)) return null;
  const rec = raw as {
    readonly anchor?: ProjectedViewSelectionEndpoint;
    readonly focus?: ProjectedViewSelectionEndpoint;
    readonly segments?: { readonly backward: boolean };
    readonly viewportBacked?: boolean;
  };
  if (
    !rec.anchor ||
    typeof rec.anchor !== 'object' ||
    !('point' in rec.anchor) ||
    !rec.focus ||
    typeof rec.focus !== 'object' ||
    !('point' in rec.focus)
  ) {
    return null;
  }
  return rec.segments && typeof rec.segments === 'object'
    ? (rec as ProjectedViewSelection)
    : ({
        ...rec,
        segments: {
          backward: comparePoints(rec.anchor.point, rec.focus.point) > 0,
        },
      } as ProjectedViewSelection);
}

export function subscribeProjectedViewSelection(
  editor: Editor,
  listener: () => void
): () => void {
  const entry = getOrInitWeak(
    getViewSelectionBus(),
    unwrapModelEditorForRootFocus(editor),
    () => ({ listeners: new Set<() => void>(), value: null })
  );
  return subscribeSet(entry.listeners, listener);
}

export const MOUNTED_ROOT_EDITABLES =
  /*#__PURE__*/
  new WeakMap<Editor, Map<string, Set<HTMLElement>>>();
export const MOUNTED_ROOT_VIEWS =
  /*#__PURE__*/
  new WeakMap<Editor, Map<string, Editor>>();
export const MOUNTED_ROOT_VIEWPORTS =
  /*#__PURE__*/
  new WeakMap<Editor, Map<string, () => ContentRootViewport | undefined>>();
const MOUNTED_ROOT_LISTENERS =
  /*#__PURE__*/
  new WeakMap<Editor, Set<() => void>>();
const ROOT_FOCUS_LISTENERS =
  /*#__PURE__*/
  new WeakMap<Editor, Set<() => void>>();
export const NODE_SELECTION_FOCUS_BY_EDITABLE =
  /*#__PURE__*/
  new WeakMap<HTMLElement, () => HTMLElement | null>();

export function unwrapModelEditorForRootFocus(editor: Editor): Editor {
  let cur = editor;
  for (let depth = 0; depth < 16; depth += 1) {
    const parent = EDITOR_INTERNALS.get(cur)?.parentEditor;
    if (!parent || parent === cur) break;
    cur = parent;
  }
  return cur;
}

function notifyEditorListeners(
  map: WeakMap<Editor, Set<() => void>>,
  editor: Editor
): void {
  const model = unwrapModelEditorForRootFocus(editor);
  notifySetSafe(map.get(editor));
  if (model !== editor) notifySetSafe(map.get(model));
}

function subscribeEditorListeners(
  map: WeakMap<Editor, Set<() => void>>,
  editor: Editor | null,
  listener: () => void
): () => void {
  if (!editor) return () => {};
  return subscribeSet(
    getOrInitWeak(
      map,
      unwrapModelEditorForRootFocus(editor),
      () => new Set<() => void>()
    ),
    listener
  );
}

export function notifyRootFocusListeners(editor: Editor): void {
  notifyEditorListeners(ROOT_FOCUS_LISTENERS, editor);
}

export function subscribeRootFocus(
  editor: Editor | null,
  listener: () => void
): () => void {
  return subscribeEditorListeners(ROOT_FOCUS_LISTENERS, editor, listener);
}

export function isAnyMountedRootEditableFocused(
  editor: Editor | null
): boolean {
  if (!editor) return false;
  const model = unwrapModelEditorForRootFocus(editor);
  for (const candidate of model === editor ? [editor] : [editor, model]) {
    const map = MOUNTED_ROOT_EDITABLES.get(candidate);
    if (!map) continue;
    for (const set of map.values()) {
      for (const el of set) {
        const active = el.isConnected ? el.ownerDocument?.activeElement : null;
        if (!active) continue;
        if (
          isOwnEditableActive(el, active) &&
          !isInsideNonEditableDescendant(el, active)
        ) {
          return true;
        }
        const nsf = NODE_SELECTION_FOCUS_BY_EDITABLE.get(el)?.();
        if (nsf?.isConnected && (active === nsf || nsf.contains(active))) {
          return true;
        }
      }
    }
  }
  return false;
}

export const MOUNTED_HANDLE_BY_EDITABLE =
  /*#__PURE__*/
  new WeakMap<HTMLElement, MountedEditorHandle>();
export const LAST_FOCUSED_ROOT_EDITABLE =
  /*#__PURE__*/
  new WeakMap<
    Editor,
    { readonly editable: HTMLElement; readonly rootKey: string }
  >();
const LAST_FOCUSED_MODEL_EDITOR =
  /*#__PURE__*/
  new WeakMap<Document, Editor>();
const LAST_FOCUSED_MODEL_EDITOR_LISTENERS =
  /*#__PURE__*/
  new Set<() => void>();

export function getLastFocusedModelEditor(doc?: Document): Editor | null {
  return doc ? (LAST_FOCUSED_MODEL_EDITOR.get(doc) ?? null) : null;
}

export function setLastFocusedModelEditor(
  editor: Editor | null,
  doc?: Document
): void {
  if (!doc) return;
  const model = editor ? unwrapModelEditorForRootFocus(editor) : null;
  if (getLastFocusedModelEditor(doc) === model) return;
  if (model) LAST_FOCUSED_MODEL_EDITOR.set(doc, model);
  else LAST_FOCUSED_MODEL_EDITOR.delete(doc);
  for (const listener of LAST_FOCUSED_MODEL_EDITOR_LISTENERS) listener();
}

export function subscribeLastFocusedModelEditor(
  listener: () => void
): () => void {
  return subscribeSet(LAST_FOCUSED_MODEL_EDITOR_LISTENERS, listener);
}
export const LAST_FOCUSED_EDITABLE_BY_ROOT =
  /*#__PURE__*/
  new WeakMap<Editor, Map<string, HTMLElement>>();
export const SAVED_ROOT_SELECTIONS =
  /*#__PURE__*/
  new WeakMap<Editor, Map<string, Selection>>();

export interface FocusedContentRootCopyRecord {
  readonly childRoot?: string;
  readonly ownerPath?: readonly number[];
  readonly ownerRoot?: string;
  readonly slot?: string;
}

export function saveRootSelection(
  editor: Editor,
  rootKey: string,
  sel: Selection
): void {
  getOrInitWeak(
    SAVED_ROOT_SELECTIONS,
    unwrapModelEditorForRootFocus(editor),
    () => new Map()
  ).set(rootKey, sel);
}

export function isOwnFocusedEditable(editableEl: HTMLElement): boolean {
  const active = editableEl.ownerDocument.activeElement;
  if (!active || (active !== editableEl && !editableEl.contains(active))) {
    return false;
  }
  for (
    let cur: HTMLElement | null =
      active instanceof HTMLElement ? active : active.parentElement;
    cur && cur !== editableEl;
    cur = cur.parentElement
  ) {
    if (
      cur.getAttribute('data-editor') === 'true' ||
      cur.hasAttribute('data-foreign-surface') ||
      /^(INPUT|TEXTAREA|SELECT)$/.test(cur.tagName)
    ) {
      return false;
    }
  }
  return true;
}

export function getMountedRootKeys(editor: Editor): ReadonlySet<string> {
  const model = unwrapModelEditorForRootFocus(editor);
  return new Set(MOUNTED_ROOT_EDITABLES.get(model)?.keys());
}

export function subscribeMountedRoots(
  editor: Editor,
  listener: () => void
): () => void {
  return subscribeEditorListeners(MOUNTED_ROOT_LISTENERS, editor, listener);
}

export function getEditorViewOwners(editor: Editor, model: Editor): Editor[] {
  const directParent =
    (editor as { readonly editor?: Editor }).editor ??
    EDITOR_INTERNALS.get(editor)?.parentEditor;
  return directParent && directParent !== editor && directParent !== model
    ? [directParent, model]
    : [model];
}

export function registerMountedRootEditable(
  editor: Editor,
  rootKey: string,
  handle: MountedEditorHandle
): () => void {
  const el = handle.dom;
  MOUNTED_HANDLE_BY_EDITABLE.set(el, handle);
  const model = unwrapModelEditorForRootFocus(editor);
  const map = getOrInitWeak(MOUNTED_ROOT_EDITABLES, model, () => new Map());
  const set = getOrInit(map, rootKey, () => new Set<HTMLElement>());
  set.add(el);
  const registeredViewOwners =
    editor !== model ? getEditorViewOwners(editor, model) : [];
  if (editor !== model) {
    for (const owner of registeredViewOwners) {
      getOrInitWeak(MOUNTED_ROOT_VIEWS, owner, () => new Map()).set(
        rootKey,
        editor
      );
    }
    const modelProjected = (
      model as unknown as { readonly __projectedViewSelection?: unknown }
    ).__projectedViewSelection;
    if (modelProjected != null) {
      (
        editor as unknown as { __projectedViewSelection?: unknown }
      ).__projectedViewSelection = modelProjected;
    }
  }
  notifySetSafe(MOUNTED_ROOT_LISTENERS.get(model));
  return () => {
    MOUNTED_HANDLE_BY_EDITABLE.delete(el);
    const last = LAST_FOCUSED_EDITABLE_BY_ROOT.get(model);
    if (last?.get(rootKey) === el) last.delete(rootKey);
    for (const view of [model, editor]) {
      if (LAST_FOCUSED_ROOT_EDITABLE.get(view)?.editable === el) {
        LAST_FOCUSED_ROOT_EDITABLE.delete(view);
      }
    }
    for (const owner of registeredViewOwners) {
      if (MOUNTED_ROOT_VIEWS.get(owner)?.get(rootKey) === editor) {
        MOUNTED_ROOT_VIEWS.get(owner)?.delete(rootKey);
      }
    }
    set.delete(el);
    if (!set.size) map.delete(rootKey);
    notifySetSafe(MOUNTED_ROOT_LISTENERS.get(model));
  };
}

export function getDocumentSelection(
  doc: Document
): globalThis.Selection | null {
  return doc.defaultView?.getSelection?.() ?? doc.getSelection?.() ?? null;
}

export function isEventOwnedByEditable(
  el: HTMLElement,
  target: EventTarget | null
): boolean {
  if (!(target instanceof Node)) return true;
  const nearest = (
    target instanceof HTMLElement ? target : target.parentElement
  )?.closest?.('[data-editor="true"]');
  return !nearest || nearest === el;
}

export function hasDOMSelectionInEl(
  el: HTMLElement,
  requireNonCollapsed = false
): boolean {
  const domSel = getDocumentSelection(el.ownerDocument);
  return Boolean(
    domSel &&
    domSel.rangeCount > 0 &&
    (!requireNonCollapsed || !domSel.isCollapsed) &&
    domSel.anchorNode &&
    domSel.focusNode &&
    el.contains(domSel.anchorNode) &&
    el.contains(domSel.focusNode)
  );
}

export function getEventTargetElement(
  target: EventTarget | null
): Element | null {
  return target instanceof Element
    ? target
    : target instanceof Node
      ? target.parentElement
      : null;
}

export function isFocusedSpacerIn(
  el: HTMLElement,
  active: Element | null
): active is HTMLElement {
  return (
    active instanceof HTMLElement &&
    active !== el &&
    el.contains(active) &&
    active.hasAttribute('data-editor-spacer')
  );
}

export function clearRootSelection(
  el: HTMLElement,
  suppress: (next: boolean) => void
): void {
  const selection = getDocumentSelection(el.ownerDocument);
  if (
    !selection?.rangeCount ||
    (!el.contains(selection.anchorNode) && !el.contains(selection.focusNode))
  ) {
    return;
  }
  suppress(true);
  try {
    clearDOMSelection(selection);
  } finally {
    suppress(false);
  }
}
