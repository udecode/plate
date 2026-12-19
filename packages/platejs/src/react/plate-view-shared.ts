import React, { createContext, useEffect, useState } from 'react';

import {
  type Descendant,
  type DOMElementSpecHint,
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  pathCompare,
  type Point,
  type Selection,
} from '../core';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import { getEditorRuntimePluginSlots } from '../core/editor-plugins';
import type {
  DOMSpec,
  HighlightRange,
  MountedEditorHandle,
  MountEditorOptions,
} from '../dom';
import { writeDOMSelectionPoints } from '../dom/selection-writes';
import type { ExternalTextDecoration } from './external-text-host';
import type { WidgetComponentProps } from './widgets';

export interface StructuralDecorationItem {
  readonly anchor?: Point;
  readonly as?: 'div' | 'li' | 'span' | 'tr';
  readonly at?: Path | Point;
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly block?: boolean;
  readonly copyPolicy?: 'exclude' | 'model';
  readonly focus?: Point;
  readonly from?: Path;
  readonly key?: string;
  readonly kind?: 'atomic' | 'mark' | 'node' | 'replace' | 'widget';
  readonly range?: { readonly anchor: Point; readonly focus: Point };
  readonly render?: () => React.ReactNode;
  readonly side?: number;
  readonly to?: Path;
  readonly value?: unknown;
  readonly [key: string]: unknown;
}

export interface StructuralDecorationSource {
  readonly id?: string;
  readonly observe?: (ctx: {
    readonly editor: Editor;
    readonly refresh: (opts?: unknown) => void;
  }) => (() => void) | void;
  readonly read: (ctx: {
    readonly editor: Editor;
    readonly entry: readonly [Descendant, Path];
  }) => readonly StructuralDecorationItem[] | void;
  readonly subscribe?: (listener: () => void) => () => void;
}

export interface ContentRootViewport {
  readonly mountedKeys?: ReadonlySet<NodeKey>;
  readonly reveal?: (
    path: readonly number[],
    align?: 'auto' | 'center' | 'end' | 'start'
  ) => boolean;
}

/** Props configuring the mounted `PlateView` editable surface component. */
export interface PlateViewProps {
  readonly attributes?: Readonly<Record<string, string | undefined>>;
  readonly autoFocus?: boolean;
  readonly className?: string;
  readonly decorations?:
    | ((editor: Editor) => readonly HighlightRange[])
    | readonly StructuralDecorationSource[];
  readonly disableDefaultStyles?: boolean;
  readonly domSpec?: DOMSpec;
  readonly editableRef?: React.Ref<HTMLDivElement>;
  readonly isNestedContentRoot?: boolean;
  readonly maxActivePortals?: number;
  readonly nodeSelectionFocus?:
    | React.RefObject<HTMLElement | null>
    | HTMLElement
    | null;
  readonly onBlur?: React.FocusEventHandler<HTMLDivElement>;
  readonly onDragLeave?: React.DragEventHandler<HTMLDivElement>;
  readonly onDragOver?: React.DragEventHandler<HTMLDivElement>;
  readonly onDrop?: React.DragEventHandler<HTMLDivElement>;
  readonly onFocus?: React.FocusEventHandler<HTMLDivElement>;
  readonly onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>;
  readonly onMounted?: (handle: MountedEditorHandle | null) => void;
  readonly onPasteResult?: MountEditorOptions['onPasteResult'];
  readonly onSemanticClick?: MountEditorOptions['onSemanticClick'];
  readonly placeholder?: string;
  readonly readOnly?: boolean;
  readonly renderElement?: (props: any) => React.ReactNode;
  readonly renderLeaf?: (props: any) => React.ReactNode;
  readonly renderPlaceholder?: (props: any) => React.ReactNode;
  readonly renderText?: (props: any) => React.ReactNode;
  readonly renderUnknownElement?: (props: any) => React.ReactNode;
  readonly renderVoid?: (props: any) => React.ReactNode;
  readonly root?: string;
  readonly scrollContainer?: HTMLElement | null;
  readonly spellCheck?: boolean;
  readonly estimatedBlockSize?: number;
  readonly overscan?: number;
  readonly style?: React.CSSProperties;
  readonly tabIndex?: number;
  readonly viewport?: ContentRootViewport;
  readonly viewportHeightPx?: number;
  readonly virtualize?: boolean;
  readonly widgets?: Readonly<
    Record<string, React.ComponentType<WidgetComponentProps<any>>>
  >;
}

export const HIDDEN_BOUNDARY_DETACH_COUNTS =
  /*#__PURE__*/
  new WeakMap<HTMLElement, number>();
export const EXPLICIT_CONTENT_BOUNDARY_DOMS =
  /*#__PURE__*/
  new WeakSet<HTMLElement>();
export const HIDDEN_BOUNDARY_RESTORE_INFO =
  /*#__PURE__*/
  new WeakMap<
    HTMLElement,
    {
      readonly nextSibling: ChildNode | null;
      readonly parent: ParentNode;
      readonly target?: HTMLElement;
    }
  >();

export interface ContentBoundaryOwnerContextValue {
  readonly childCount: number;
  readonly contentDOM: HTMLElement | null;
  readonly ownerPath: Path;
  readonly renderChildrenRange: (range?: {
    readonly from?: number;
    readonly to?: number;
  }) => React.ReactNode;
  readonly wrappedContentSlot: React.ReactElement | null;
}

export const ContentBoundaryOwnerContext =
  /*#__PURE__*/
  createContext<ContentBoundaryOwnerContextValue | null>(null);

export interface HiddenBoundaryEntry {
  readonly boundaryId: string;
  readonly copyPolicy: 'exclude' | 'model';
  readonly fromPath: Path;
  readonly onMaterialize?: (payload: {
    readonly boundary: { readonly boundaryId: string };
    readonly range?: { readonly anchor: Point; readonly focus: Point };
    readonly rangeRole?: 'anchor' | 'focus';
    readonly reason: 'input' | 'reveal' | 'selection';
  }) => void;
  readonly ownerPath: Path;
  readonly selectionPolicy: 'materialize' | 'model' | 'skip';
  readonly toPath: Path;
}

export interface HiddenBoundaryRegistry {
  readonly entries: Map<string, HiddenBoundaryEntry>;
  readonly register: (key: string, entry: HiddenBoundaryEntry) => () => void;
  readonly subscribe: (listener: () => void) => () => void;
}

export const HiddenBoundaryRegistryContext =
  /*#__PURE__*/
  createContext<HiddenBoundaryRegistry | null>(null);

function getOrInitWeak<K extends object, V>(
  map: WeakMap<K, V>,
  key: K,
  init: () => V
): V {
  let val = map.get(key);
  if (!val) {
    val = init();
    map.set(key, val);
  }
  return val;
}

export function subscribeSet(
  set: Set<() => void>,
  listener: () => void
): () => void {
  set.add(listener);
  return () => {
    set.delete(listener);
  };
}

function notifySetSafe(set: ReadonlySet<() => void> | undefined): void {
  if (!set || set.size === 0) return;
  for (const listener of [...set]) {
    try {
      listener();
    } catch {
      // isolate listener errors
    }
  }
}

export function normalizeRoot(
  root: string | null | undefined
): string | undefined {
  return root === 'main' || root === null ? undefined : root;
}

export function resolveNodePath(
  editor: Editor,
  node: ElementNode,
  nodeKey: NodeKey,
  root: string | undefined
): Path | null {
  return (
    editor.read.nodes.path(node, root) ?? editor.read.nodes.path(nodeKey, root)
  );
}

export function isBlockElementNode(
  editor: Editor,
  node: Descendant
): node is ElementNode {
  return isElementNode(node) && !editor.kit.schema.isInline(node.type);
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

export function useLazyModule<T>(
  getLoaded: () => T | null,
  load: () => Promise<T>
): T | null {
  const [mod, setMod] = useState<T | null>(getLoaded);
  useEffect(() => {
    if (mod) return undefined;
    let active = true;
    void load().then((loaded) => {
      if (active) setMod(loaded);
    });
    return () => {
      active = false;
    };
  }, [load, mod]);
  return mod;
}

export function createHiddenBoundaryRegistry(): HiddenBoundaryRegistry {
  const entries = new Map<string, HiddenBoundaryEntry>();
  const listeners = new Set<() => void>();
  return {
    entries,
    register: (key, entry) => {
      entries.set(key, entry);
      notifySetSafe(listeners);
      return () => {
        if (entries.get(key) === entry) {
          entries.delete(key);
          notifySetSafe(listeners);
        }
      };
    },
    subscribe: (listener) => subscribeSet(listeners, listener),
  };
}

export interface PlateViewRenderersContextValue {
  readonly renderElement?: (props: any) => React.ReactNode;
  readonly renderLeaf?: (props: any) => React.ReactNode;
  readonly renderPlaceholder?: (props: any) => React.ReactNode;
  readonly renderText?: (props: any) => React.ReactNode;
  readonly renderUnknownElement?: (props: any) => React.ReactNode;
  readonly renderVoid?: (props: any) => React.ReactNode;
  readonly root?: string;
  readonly widgets?: PlateViewProps['widgets'];
}

export const PlateViewRenderersContext =
  /*#__PURE__*/
  React.createContext<PlateViewRenderersContextValue>({});

export interface CompiledMarkSpan {
  readonly anchorOffset: number;
  readonly attrs?: Readonly<Record<string, string | undefined>>;
  readonly className?: string;
  readonly focusOffset: number;
}

export interface CompiledBlockWidget {
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly blockIndex: number;
  readonly key: string;
  readonly render: () => React.ReactNode;
  readonly side: number;
}

export interface CompiledBlockFold {
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly copyPolicy: 'exclude' | 'model';
  readonly fromIndex: number;
  readonly key: string;
  readonly render?: () => React.ReactNode;
  readonly toIndex: number;
}

export interface CompiledInlineWidget {
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly key: string;
  readonly offset: number;
  readonly path: Path;
  readonly render: () => React.ReactNode;
  readonly side: number;
}

export interface CompiledInlineReplace {
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly endOffset: number;
  readonly key: string;
  readonly path: Path;
  readonly render?: () => React.ReactNode;
  readonly startOffset: number;
}

export interface BlockDecorationBundle {
  readonly afterWidgets: readonly CompiledBlockWidget[];
  readonly beforeWidgets: readonly CompiledBlockWidget[];
  readonly fold: CompiledBlockFold | null;
  readonly hasInline: boolean;
  readonly inlineByRelPath: ReadonlyMap<
    string,
    {
      readonly replaces: readonly CompiledInlineReplace[];
      readonly widgets: readonly CompiledInlineWidget[];
    }
  >;
  readonly version: number;
}

export interface CompiledStructuralDecorations {
  readonly atomicIntervals: readonly CompiledInlineReplace[];
  readonly blockBundles: ReadonlyMap<number, BlockDecorationBundle>;
  readonly decoratedBlockIndices: ReadonlySet<number>;
  readonly externalDecorationsByLeafPath: ReadonlyMap<
    string,
    readonly ExternalTextDecoration[]
  >;
  readonly foldByBlockIndex: ReadonlyMap<number, CompiledBlockFold>;
  readonly hasAny: boolean;
  readonly markSignature: string;
  readonly markSpansByLeafPath: ReadonlyMap<
    string,
    readonly CompiledMarkSpan[]
  >;
  readonly version: number;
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

export function comparePoints(a: Point, b: Point): number {
  const cmp = pathCompare(a.path, b.path);
  return cmp !== 0 ? cmp : a.offset - b.offset;
}

export interface ContentRootSlotOptions {
  readonly ariaLabel?: string;
  readonly autoFocus?: boolean;
  readonly className?: string;
  readonly id?: string;
  readonly nodeSelectionFocus?:
    | React.RefObject<HTMLElement | null>
    | HTMLElement
    | null;
  readonly placeholder?: string;
  readonly readOnly?: boolean;
  readonly tabIndex?: number;
  readonly viewport?: ContentRootViewport;
  readonly [key: string]: unknown;
}

const VIEW_SELECTION_BUS_SYMBOL = Symbol.for('platejs.vnext.viewSelectionBus');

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

export function readProjectedViewSelection(
  editor: Editor
): ProjectedViewSelection | null {
  const raw = getViewSelectionBus().get(
    unwrapModelEditorForRootFocus(editor)
  )?.value;
  if (!raw || typeof raw !== 'object') return null;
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

export function resolveNodeSelectionFocusElement(
  spec: PlateViewProps['nodeSelectionFocus']
): HTMLElement | null {
  if (!spec) return null;
  if ('current' in spec) return spec.current;
  return spec;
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
let LAST_FOCUSED_MODEL_EDITOR: Editor | null = null;
const LAST_FOCUSED_MODEL_EDITOR_LISTENERS =
  /*#__PURE__*/
  new Set<() => void>();

export function getLastFocusedModelEditor(): Editor | null {
  return LAST_FOCUSED_MODEL_EDITOR;
}

export function setLastFocusedModelEditor(editor: Editor | null): void {
  const model = editor ? unwrapModelEditorForRootFocus(editor) : null;
  if (LAST_FOCUSED_MODEL_EDITOR === model) return;
  LAST_FOCUSED_MODEL_EDITOR = model;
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

let focusedContentRootCopyHook:
  | ((editor: Editor, rootKey: string, editable: HTMLElement) => void)
  | null = null;

export function registerFocusedContentRootCopyHook(
  fn: (editor: Editor, rootKey: string, editable: HTMLElement) => void
): void {
  focusedContentRootCopyHook = fn;
}

export function recordFocusedRootEditable(
  editor: Editor,
  rootKey: string,
  editable: HTMLElement
): void {
  const model = unwrapModelEditorForRootFocus(editor);
  const rec = { editable, rootKey };
  LAST_FOCUSED_ROOT_EDITABLE.set(model, rec);
  if (model !== editor) LAST_FOCUSED_ROOT_EDITABLE.set(editor, rec);
  getOrInitWeak(LAST_FOCUSED_EDITABLE_BY_ROOT, model, () => new Map()).set(
    rootKey,
    editable
  );
  if (rootKey === 'main') {
    for (const target of [editor, model]) {
      (
        target as unknown as {
          __focusedContentRootCopy?: FocusedContentRootCopyRecord | null;
        }
      ).__focusedContentRootCopy = null;
    }
  } else {
    focusedContentRootCopyHook?.(model, rootKey, editable);
  }
  setLastFocusedModelEditor(model);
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

function notifyMountedRoots(editor: Editor): void {
  notifyEditorListeners(MOUNTED_ROOT_LISTENERS, editor);
}

export function getMountedRootKeys(editor: Editor): ReadonlySet<string> {
  const model = unwrapModelEditorForRootFocus(editor);
  const map =
    MOUNTED_ROOT_EDITABLES.get(model) ?? MOUNTED_ROOT_EDITABLES.get(editor);
  if (!map || map.size === 0) return new Set();
  const out = new Set<string>();
  for (const [k, set] of map) {
    if (set.size > 0) out.add(k);
  }
  return out;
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
  el: HTMLElement
): () => void {
  const model = unwrapModelEditorForRootFocus(editor);
  const map = getOrInitWeak(MOUNTED_ROOT_EDITABLES, model, () => new Map());
  let set = map.get(rootKey);
  if (!set) {
    set = new Set();
    map.set(rootKey, set);
  }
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
  notifyMountedRoots(model);
  return () => {
    MOUNTED_HANDLE_BY_EDITABLE.delete(el);
    if (LAST_FOCUSED_ROOT_EDITABLE.get(model)?.editable === el) {
      LAST_FOCUSED_ROOT_EDITABLE.delete(model);
    }
    if (
      editor !== model &&
      LAST_FOCUSED_ROOT_EDITABLE.get(editor)?.editable === el
    ) {
      LAST_FOCUSED_ROOT_EDITABLE.delete(editor);
    }
    for (const owner of registeredViewOwners) {
      if (MOUNTED_ROOT_VIEWS.get(owner)?.get(rootKey) === editor) {
        MOUNTED_ROOT_VIEWS.get(owner)?.delete(rootKey);
      }
    }
    const cur = map?.get(rootKey);
    if (cur?.delete(el)) {
      if (cur.size === 0) {
        map?.delete(rootKey);
      }
      notifyMountedRoots(model);
    }
  };
}

export function isInjectEntryDisabledInReadOnly(
  editor: Editor,
  pluginKey: string
): boolean {
  const entry = editor.kit.pluginsByKey.get(pluginKey);
  if (!entry) return false;
  const optEditOnly = (
    entry.options as { readonly editOnly?: unknown } | undefined
  )?.editOnly;
  const specEditOnly = (
    entry.handle.spec as { readonly editOnly?: unknown } | undefined
  )?.editOnly;
  const editOnly = optEditOnly !== undefined ? optEditOnly : specEditOnly;
  if (editOnly === true) return true;
  if (editOnly && typeof editOnly === 'object') {
    return (editOnly as { readonly inject?: unknown }).inject === true;
  }
  return false;
}

export function isSingleEmptyDefaultBlock(
  editor: Editor,
  root: string | undefined
): boolean {
  const children = editor.read.children(root);
  const first = children.length === 1 ? children[0] : null;
  if (!first || !isElementNode(first) || editor.kit.schema.isVoid(first.type)) {
    return false;
  }
  const rec = first as Record<string, unknown>;
  if (typeof rec.childRoot === 'string' && rec.childRoot) return false;
  for (const field of ['childRoots', 'contentRoots'] as const) {
    const map = rec[field];
    if (
      map &&
      typeof map === 'object' &&
      !Array.isArray(map) &&
      Object.values(map).some((v) => typeof v === 'string' && v)
    ) {
      return false;
    }
  }
  return (
    first.children.length > 0 &&
    first.children.every((ch) => isTextNode(ch) && ch.text.length === 0)
  );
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

export function isStaticSsrFallbackNode(node: ChildNode): boolean {
  if (!(node instanceof HTMLElement)) return false;
  return (
    node.getAttribute('data-widget-static') === 'true' ||
    node.hasAttribute('data-ext-ssr') ||
    (node.tagName === 'SPAN' &&
      node.hasAttribute('data-editor-external-text') &&
      node.getAttribute('data-foreign-surface') === 'external-text' &&
      node.childNodes.length === 0 &&
      !Object.keys(node).some(
        (k) => k.startsWith('__reactFiber') || k.startsWith('__reactProps')
      ))
  );
}

export function isStruckAuthoredNode(
  n: Descendant | null | undefined
): boolean {
  if (!n || typeof n !== 'object') return false;
  const raw = (n as Record<string, unknown>).authored;
  return (
    Array.isArray(raw) &&
    raw.some(
      (m) =>
        m &&
        typeof m === 'object' &&
        (m as { readonly kind?: unknown }).kind === 'delete'
    )
  );
}

export const PortalReadOnlyContext =
  /*#__PURE__*/
  createContext(false);
export const PortalContainerContext =
  /*#__PURE__*/
  createContext<HTMLElement | null>(null);

const EMPTY_MARK_SPANS: ReadonlyMap<string, readonly CompiledMarkSpan[]> =
  /*#__PURE__*/
  new Map();
const EMPTY_EXTERNAL_DECORATIONS: ReadonlyMap<
  string,
  readonly ExternalTextDecoration[]
> =
  /*#__PURE__*/
  new Map();

export const EMPTY_STRUCTURAL_DECORATIONS: CompiledStructuralDecorations = {
  atomicIntervals: [],
  blockBundles:
    /*#__PURE__*/
    new Map(),
  decoratedBlockIndices:
    /*#__PURE__*/
    new Set(),
  externalDecorationsByLeafPath: EMPTY_EXTERNAL_DECORATIONS,
  foldByBlockIndex:
    /*#__PURE__*/
    new Map(),
  hasAny: false,
  markSignature: '',
  markSpansByLeafPath: EMPTY_MARK_SPANS,
  version: 0,
};

const KEEP_SELECTION_VISIBLE_ATTR = 'data-editor-keep-selection-visible';

export interface InactiveSelectionStore {
  readonly getSnapshot: () => boolean;
  readonly hasSelection: () => boolean;
  readonly setVisible: (visible: boolean) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

export interface InactiveSelectionCoordinator {
  readonly register: (store: InactiveSelectionStore) => () => void;
  readonly resolveBlur: (
    store: InactiveSelectionStore,
    relatedTarget: EventTarget | null
  ) => void;
  readonly setVisible: (
    store: InactiveSelectionStore,
    visible: boolean
  ) => void;
}

export function getFlatTreeParentForClip(el: Element): Element | null {
  if (el.assignedSlot) return el.assignedSlot;
  if (el.parentElement) return el.parentElement;
  const root = el.getRootNode();
  if (root && root.nodeType === 11 && 'host' in root) {
    return (root as ShadowRoot).host;
  }
  return null;
}

export function keepsSelectionVisibleTarget(
  target: EventTarget | null | undefined
): boolean {
  if (!(target instanceof Node)) return false;
  let el: Element | null =
    target.nodeType === 1 ? (target as Element) : target.parentElement;
  while (el) {
    if (el.hasAttribute(KEEP_SELECTION_VISIBLE_ATTR)) return true;
    el = getFlatTreeParentForClip(el);
  }
  return false;
}

export function createInactiveSelectionStore(
  hasSelection: () => boolean = () => false
): InactiveSelectionStore {
  const listeners = new Set<() => void>();
  let visible = false;
  return {
    getSnapshot: () => visible,
    hasSelection,
    setVisible(nextVisible: boolean) {
      if (visible === nextVisible) return;
      visible = nextVisible;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => subscribeSet(listeners, listener),
  };
}

export interface PlaceholderSlotConfig {
  readonly disableDefaultStyles?: boolean;
  readonly placeholder?: string;
  readonly renderPlaceholder?: (props: any) => React.ReactNode;
  readonly showPlaceholder: boolean;
}

export function samePlaceholderConfig(
  a: PlaceholderSlotConfig | undefined,
  b: PlaceholderSlotConfig | undefined
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.disableDefaultStyles === b.disableDefaultStyles &&
    a.placeholder === b.placeholder &&
    a.renderPlaceholder === b.renderPlaceholder &&
    a.showPlaceholder === b.showPlaceholder
  );
}

/** Context payload describing the enclosing rendered editor element. */
export interface ElementContextValue {
  readonly element: ElementNode;
  readonly nodeKey?: NodeKey | null;
  readonly path: Path;
  readonly root?: string;
}

/** React context exposing the enclosing editor element's metadata to custom components. */
export const ElementContext =
  /*#__PURE__*/
  createContext<ElementContextValue | null>(null);

export interface PortalViewDispatcher {
  readonly subscribeFocus: (listener: () => void) => () => void;
  readonly subscribeKey: (key: NodeKey, listener: () => void) => () => void;
  readonly subscribePath: (listener: () => void) => () => void;
  readonly subscribeSelectionForKey: (
    key: NodeKey,
    listener: () => void
  ) => () => void;
}

export const PortalViewDispatcherContext =
  /*#__PURE__*/
  createContext<PortalViewDispatcher | null>(null);

export const PortalPlaceholderContext =
  /*#__PURE__*/
  createContext<PlaceholderSlotConfig | undefined>(undefined);
export const ADAPTED_REGISTRY_WIDGETS =
  /*#__PURE__*/
  new WeakSet<object>();
const REACT_EL = Symbol.for('react.element');
const REACT_TRANSITIONAL_EL = Symbol.for('react.transitional.element');
export const TABLE_ROW_TYPES =
  /*#__PURE__*/
  new Set(['table-row', 'tableRow', 'tr']);

export const TABLE_INLINE_CHILD_TYPES =
  /*#__PURE__*/
  new Set(
    'table-cell table-row tableCell tableHeader tableHeaderCell tableRow td th tr'.split(
      ' '
    )
  );

export function getRenderElementDomSpecFn(
  renderElement: ((props: any) => React.ReactNode) | undefined
):
  | ((ctx: {
      readonly editor: Editor;
      readonly element: ElementNode;
      readonly path: Path;
    }) => DOMElementSpecHint | null | undefined)
  | null {
  if (typeof renderElement !== 'function') return null;
  const domSpecFn = (
    renderElement as {
      readonly domSpec?: (ctx: {
        readonly editor: Editor;
        readonly element: ElementNode;
        readonly path: Path;
      }) => DOMElementSpecHint | null | undefined;
    }
  ).domSpec;
  return typeof domSpecFn === 'function' ? domSpecFn : null;
}

export function isValidReactComponent(
  value: unknown
): value is React.ComponentType<any> {
  if (typeof value === 'function') return true;
  if (typeof value !== 'object' || value === null || !('$$typeof' in value)) {
    return false;
  }
  const tag = (value as { readonly $$typeof?: unknown }).$$typeof;
  return tag !== REACT_EL && tag !== REACT_TRANSITIONAL_EL;
}

export interface NodeWrapperDescriptor {
  readonly component: React.ComponentType<any>;
  readonly isFactory?: boolean;
  readonly match?: (ctx: {
    readonly editor: Editor;
    readonly element: ElementNode;
    readonly node: ElementNode;
    readonly path: Path;
    readonly renderPath: Path;
  }) => boolean;
  readonly pluginKey: string;
}

export function collectNodeWrapperDescriptors(
  editor: Editor,
  slotName: 'wrapNode' | 'wrapNodeChildren'
): readonly NodeWrapperDescriptor[] {
  const out: NodeWrapperDescriptor[] = [];
  const seen = new Set<unknown>();
  const addRaw = (raw: unknown, pluginKey: string) => {
    if (!raw) return;
    const isDirect = isValidReactComponent(raw);
    const comp = isDirect
      ? raw
      : typeof raw === 'object' && 'component' in raw
        ? (raw as { readonly component?: unknown }).component
        : null;
    if (!isValidReactComponent(comp) || seen.has(comp)) return;
    seen.add(comp);
    const match = !isDirect
      ? (raw as { readonly match?: NodeWrapperDescriptor['match'] }).match
      : undefined;
    out.push({
      component: comp,
      isFactory: isDirect && typeof raw === 'function',
      ...(typeof match === 'function' ? { match } : {}),
      pluginKey,
    });
  };
  for (const item of editor.kit.slots?.get(slotName) ?? []) {
    addRaw(item.component, item.pluginKey);
  }
  for (const entry of editor.kit.pluginsOrdered) {
    addRaw(getEditorRuntimePluginSlots(editor, entry)?.[slotName], entry.key);
  }
  return out;
}

export function hasAnyNodeWrappers(editor: Editor): boolean {
  return (
    collectNodeWrapperDescriptors(editor, 'wrapNode').length > 0 ||
    collectNodeWrapperDescriptors(editor, 'wrapNodeChildren').length > 0
  );
}

let registeredPlateViewComp: React.ComponentType<PlateViewProps> | null = null;
export function registerPlateViewComponent(
  comp: React.ComponentType<PlateViewProps>
): void {
  registeredPlateViewComp = comp;
}
export function getRegisteredPlateViewComponent(): React.ComponentType<PlateViewProps> | null {
  return registeredPlateViewComp;
}

export interface ExternalTextBridgeLike {
  readonly ensureLoaded: () => Promise<typeof import('./external-text-host')>;
  readonly getReal: () =>
    | import('./external-text-host').ExternalTextRuntime
    | null;
}

export const LazyExternalTextBridgeContext =
  /*#__PURE__*/
  createContext<ExternalTextBridgeLike | null>(null);

export function createCachedLoader<T>(importer: () => Promise<T>) {
  let loaded: T | null = null;
  let promise: Promise<T> | null = null;
  return {
    get: () => loaded,
    load: () => {
      if (loaded) return Promise.resolve(loaded);
      return (promise ??= importer().then((mod) => {
        loaded = mod;
        return mod;
      }));
    },
  };
}

const externalTextHostLoader =
  /*#__PURE__*/
  createCachedLoader(() => import('./external-text-host'));
export const getLoadedExternalTextHostModule = externalTextHostLoader.get;
export const loadExternalTextHostModule = externalTextHostLoader.load;

const crossRootLoader =
  /*#__PURE__*/
  createCachedLoader(() => import('./cross-root-runtime'));
export const getLoadedCrossRootRuntimeModule = crossRootLoader.get;
export const loadCrossRootRuntimeModule = crossRootLoader.load;

export function syncAttr(
  el: Element,
  name: string,
  value: string | null
): void {
  if (value === null) {
    if (el.hasAttribute(name)) el.removeAttribute(name);
  } else if (el.getAttribute(name) !== value) {
    el.setAttribute(name, value);
  }
}

export function syncAttrs(
  el: Element,
  entries: ReadonlyArray<readonly [string, string | null]>
): void {
  for (const [name, value] of entries) syncAttr(el, name, value);
}

export function clearAttrs(el: Element, names: readonly string[]): void {
  for (const name of names) syncAttr(el, name, null);
}

function somePluginRawSchema(
  editor: Editor,
  pred: (rawSchema: Record<string, unknown>) => boolean
): boolean {
  for (const entry of editor.kit.pluginsOrdered) {
    const rawSchema = entry.handle.spec.schema as
      | Record<string, unknown>
      | undefined;
    if (rawSchema && typeof rawSchema === 'object' && pred(rawSchema)) {
      return true;
    }
  }
  return false;
}

function hasUnknownPreservePolicy(editor: Editor): boolean {
  const schemaRec = editor.kit.schema as Record<string, unknown> | undefined;
  const schemaConfig = (editor.kit as unknown as Record<string, unknown>)
    .schemaConfig as Record<string, unknown> | undefined;
  return (
    schemaRec?.unknown === 'preserve' ||
    schemaConfig?.unknown === 'preserve' ||
    somePluginRawSchema(editor, (s) => s.unknown === 'preserve')
  );
}

function isDeclaredSchemaElement(editor: Editor, type: string): boolean {
  return (
    Boolean(editor.kit.schema.element(type)) ||
    somePluginRawSchema(
      editor,
      (s) =>
        Boolean(s.elements) &&
        typeof s.elements === 'object' &&
        Object.hasOwn(s.elements as object, type)
    )
  );
}

export function isUnknownPreservedElement(
  editor: Editor,
  el: ElementNode
): boolean {
  return (
    hasUnknownPreservePolicy(editor) &&
    !isDeclaredSchemaElement(editor, el.type)
  );
}

const VOID_HISTORY_TEXT_INPUT_TYPES =
  /*#__PURE__*/
  new Set(['email', 'number', 'password', 'search', 'tel', 'text', 'url']);

export function isNativeTextControlElement(el: HTMLElement): boolean {
  const tag = el.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const rawType = (el as HTMLInputElement).type;
    const type =
      typeof rawType === 'string' && rawType.length > 0
        ? rawType.toLowerCase()
        : 'text';
    return VOID_HISTORY_TEXT_INPUT_TYPES.has(type);
  }
  return false;
}

export function isSetContentRootSlot(
  editor: Editor,
  ownerType: string,
  slotName: string
): boolean {
  const isSlotSet = (cr: unknown): boolean =>
    Boolean(
      cr &&
      typeof cr === 'object' &&
      !Array.isArray(cr) &&
      (
        cr as Record<
          string,
          { readonly structure?: { readonly kind?: unknown } }
        >
      )[slotName]?.structure?.kind === 'set'
    );
  return (
    isSlotSet(editor.kit.schema.element(ownerType)?.contentRoots) ||
    isSlotSet(editor.kit.schema.getElementContentRoots?.(ownerType)) ||
    somePluginRawSchema(editor, (s) => {
      const els = s.elements as
        | Record<string, { readonly contentRoots?: unknown }>
        | undefined;
      return Boolean(
        els &&
        Object.hasOwn(els, ownerType) &&
        isSlotSet(els[ownerType]?.contentRoots)
      );
    })
  );
}

export function matchesInjectTargetPlugin(
  targetPlugins: readonly unknown[] | undefined,
  nodeType: string
): boolean {
  if (!Array.isArray(targetPlugins) || targetPlugins.length === 0) return true;
  return targetPlugins.some((target) => {
    if (typeof target === 'string') return target === nodeType;
    if (target && typeof target === 'object') {
      const rec = target as {
        readonly key?: unknown;
        readonly node?: { readonly type?: unknown };
      };
      return rec.node?.type === nodeType || rec.key === nodeType;
    }
    return false;
  });
}

export function setElementDisplay(el: HTMLElement, value: string): void {
  el.style.display = value;
}

export function linkWidgetContentDOM(
  contentDOM: HTMLElement,
  restoreParent: HTMLElement
): void {
  (contentDOM as { __edLogicalParent?: HTMLElement | null }).__edLogicalParent =
    restoreParent;
  (
    restoreParent as { __edWidgetContent?: HTMLElement | null }
  ).__edWidgetContent = contentDOM;
}

export function clearWidgetContentDOMLogicalParent(
  contentDOM: HTMLElement,
  restoreParent: HTMLElement | ParentNode
): void {
  if (
    (contentDOM as { __edLogicalParent?: HTMLElement | null })
      .__edLogicalParent === restoreParent
  ) {
    (
      contentDOM as { __edLogicalParent?: HTMLElement | null }
    ).__edLogicalParent = null;
  }
}

export interface SavedDOMSelection {
  readonly anchorNode: Node;
  readonly anchorOffset: number;
  readonly focusNode: Node;
  readonly focusOffset: number;
}

export function snapshotDOMSelectionInSubtree(
  rootEl: HTMLElement,
  extraEls?: readonly HTMLElement[]
): SavedDOMSelection | null {
  const domSel = getDocumentSelection(rootEl.ownerDocument);
  if (
    !domSel ||
    domSel.rangeCount === 0 ||
    !domSel.anchorNode ||
    !domSel.focusNode
  ) {
    return null;
  }
  const { anchorNode, focusNode } = domSel;
  if (
    !rootEl.contains(anchorNode) &&
    !rootEl.contains(focusNode) &&
    !extraEls?.some((ch) => ch.contains(anchorNode) || ch.contains(focusNode))
  ) {
    return null;
  }
  return {
    anchorNode,
    anchorOffset: domSel.anchorOffset,
    focusNode,
    focusOffset: domSel.focusOffset,
  };
}

export function restoreDOMSelectionIfDisturbed(
  doc: Document,
  saved: SavedDOMSelection | null
): boolean {
  if (!saved?.anchorNode.isConnected || !saved.focusNode.isConnected) {
    return false;
  }
  const domSel = getDocumentSelection(doc);
  if (
    !domSel ||
    (domSel.rangeCount === 1 &&
      domSel.anchorNode === saved.anchorNode &&
      domSel.anchorOffset === saved.anchorOffset &&
      domSel.focusNode === saved.focusNode &&
      domSel.focusOffset === saved.focusOffset)
  ) {
    return false;
  }
  const activeEl = doc.activeElement;
  const anchorEl =
    saved.anchorNode.nodeType === 1
      ? (saved.anchorNode as HTMLElement)
      : saved.anchorNode.parentElement;
  const editableHost = anchorEl?.closest?.('[data-editor="true"]');
  if (
    activeEl &&
    activeEl !== doc.body &&
    activeEl !== doc.documentElement &&
    editableHost &&
    !editableHost.contains(activeEl)
  ) {
    return false;
  }
  try {
    writeDOMSelectionPoints(
      domSel,
      saved.anchorNode,
      saved.anchorOffset,
      saved.focusNode,
      saved.focusOffset,
      { collapseWhenEqual: true, doc }
    );
    return true;
  } catch {
    return false;
  }
}
