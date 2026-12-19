import React, { createContext } from 'react';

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

export const HIDDEN_BOUNDARY_DETACH_COUNTS = new WeakMap<HTMLElement, number>();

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
  createContext<HiddenBoundaryRegistry | null>(null);

export function createHiddenBoundaryRegistry(): HiddenBoundaryRegistry {
  const entries = new Map<string, HiddenBoundaryEntry>();
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // isolate listener errors
      }
    }
  };
  return {
    entries,
    register: (key, entry) => {
      entries.set(key, entry);
      notify();
      return () => {
        if (entries.get(key) === entry) {
          entries.delete(key);
          notify();
        }
      };
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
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

export const VIEW_SELECTION_BUS_SYMBOL = Symbol.for(
  'platejs.vnext.viewSelectionBus'
);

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
  const model = unwrapModelEditorForRootFocus(editor);
  const bus = getViewSelectionBus();
  const raw = bus.get(model)?.value;
  if (raw && typeof raw === 'object' && 'anchor' in raw && 'focus' in raw) {
    const rec = raw as {
      readonly anchor: ProjectedViewSelectionEndpoint;
      readonly focus: ProjectedViewSelectionEndpoint;
      readonly segments?: { readonly backward: boolean };
      readonly viewportBacked?: boolean;
    };
    if (
      rec.anchor &&
      typeof rec.anchor === 'object' &&
      'point' in rec.anchor &&
      rec.focus &&
      typeof rec.focus === 'object' &&
      'point' in rec.focus
    ) {
      if (rec.segments && typeof rec.segments === 'object') {
        return rec as ProjectedViewSelection;
      }
      return {
        ...rec,
        segments: {
          backward: comparePoints(rec.anchor.point, rec.focus.point) > 0,
        },
      };
    }
  }
  return null;
}

export function subscribeProjectedViewSelection(
  editor: Editor,
  listener: () => void
): () => void {
  const model = unwrapModelEditorForRootFocus(editor);
  const bus = getViewSelectionBus();
  let entry = bus.get(model);
  if (!entry) {
    entry = { listeners: new Set(), value: null };
    bus.set(model, entry);
  }
  entry.listeners.add(listener);
  return () => {
    entry.listeners.delete(listener);
  };
}

export const MOUNTED_ROOT_EDITABLES = new WeakMap<
  Editor,
  Map<string, Set<HTMLElement>>
>();
export const MOUNTED_ROOT_VIEWS = new WeakMap<Editor, Map<string, Editor>>();
export const MOUNTED_ROOT_VIEWPORTS = new WeakMap<
  Editor,
  Map<string, () => ContentRootViewport | undefined>
>();
export const MOUNTED_ROOT_LISTENERS = new WeakMap<Editor, Set<() => void>>();
export const ROOT_FOCUS_LISTENERS = new WeakMap<Editor, Set<() => void>>();
export const NODE_SELECTION_FOCUS_BY_EDITABLE = new WeakMap<
  HTMLElement,
  () => HTMLElement | null
>();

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

export function notifyRootFocusListeners(editor: Editor): void {
  const targets = new Set<Editor>([
    editor,
    unwrapModelEditorForRootFocus(editor),
  ]);
  for (const target of targets) {
    const listeners = ROOT_FOCUS_LISTENERS.get(target);
    if (!listeners) continue;
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        // isolate root focus listener errors
      }
    }
  }
}

export function subscribeRootFocus(
  editor: Editor | null,
  listener: () => void
): () => void {
  if (!editor) return () => {};
  const model = unwrapModelEditorForRootFocus(editor);
  let set = ROOT_FOCUS_LISTENERS.get(model);
  if (!set) {
    set = new Set();
    ROOT_FOCUS_LISTENERS.set(model, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
  };
}

export function isAnyMountedRootEditableFocused(
  editor: Editor | null
): boolean {
  if (!editor) return false;
  const model = unwrapModelEditorForRootFocus(editor);
  const candidates = model === editor ? [editor] : [editor, model];
  for (const candidate of candidates) {
    const map = MOUNTED_ROOT_EDITABLES.get(candidate);
    if (!map) continue;
    for (const set of map.values()) {
      for (const el of set) {
        if (!el.isConnected) continue;
        const active = el.ownerDocument?.activeElement;
        if (active) {
          if (
            active === el ||
            (el.contains(active) &&
              active.closest?.('[data-editor="true"]') === el &&
              !isInsideNonEditableDescendant(el, active))
          ) {
            return true;
          }
          const nsf = NODE_SELECTION_FOCUS_BY_EDITABLE.get(el)?.();
          if (
            nsf &&
            nsf.isConnected &&
            (active === nsf || nsf.contains(active))
          ) {
            return true;
          }
        }
      }
    }
  }
  return false;
}

export const MOUNTED_HANDLE_BY_EDITABLE = new WeakMap<
  HTMLElement,
  MountedEditorHandle
>();
export const LAST_FOCUSED_ROOT_EDITABLE = new WeakMap<
  Editor,
  { readonly editable: HTMLElement; readonly rootKey: string }
>();
let LAST_FOCUSED_MODEL_EDITOR: Editor | null = null;
export const LAST_FOCUSED_MODEL_EDITOR_LISTENERS = new Set<() => void>();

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
  LAST_FOCUSED_MODEL_EDITOR_LISTENERS.add(listener);
  return () => {
    LAST_FOCUSED_MODEL_EDITOR_LISTENERS.delete(listener);
  };
}
export const LAST_FOCUSED_EDITABLE_BY_ROOT = new WeakMap<
  Editor,
  Map<string, HTMLElement>
>();
export const SAVED_ROOT_SELECTIONS = new WeakMap<
  Editor,
  Map<string, Selection>
>();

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
  LAST_FOCUSED_ROOT_EDITABLE.set(model, { editable, rootKey });
  if (model !== editor) {
    LAST_FOCUSED_ROOT_EDITABLE.set(editor, { editable, rootKey });
  }
  let byRoot = LAST_FOCUSED_EDITABLE_BY_ROOT.get(model);
  if (!byRoot) {
    byRoot = new Map();
    LAST_FOCUSED_EDITABLE_BY_ROOT.set(model, byRoot);
  }
  byRoot.set(rootKey, editable);
  if (rootKey === 'main') {
    (
      editor as unknown as {
        __focusedContentRootCopy?: FocusedContentRootCopyRecord | null;
      }
    ).__focusedContentRootCopy = null;
    (
      model as unknown as {
        __focusedContentRootCopy?: FocusedContentRootCopyRecord | null;
      }
    ).__focusedContentRootCopy = null;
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
  const model = unwrapModelEditorForRootFocus(editor);
  let map = SAVED_ROOT_SELECTIONS.get(model);
  if (!map) {
    map = new Map();
    SAVED_ROOT_SELECTIONS.set(model, map);
  }
  map.set(rootKey, sel);
}

export function isOwnFocusedEditable(editableEl: HTMLElement): boolean {
  const active = editableEl.ownerDocument.activeElement;
  if (!active) return false;
  if (active === editableEl) return true;
  if (!editableEl.contains(active)) return false;
  let cur: HTMLElement | null =
    active instanceof HTMLElement ? active : active.parentElement;
  while (cur && cur !== editableEl) {
    if (
      cur.getAttribute('data-editor') === 'true' ||
      cur.hasAttribute('data-foreign-surface') ||
      cur.tagName === 'INPUT' ||
      cur.tagName === 'TEXTAREA' ||
      cur.tagName === 'SELECT'
    ) {
      return false;
    }
    cur = cur.parentElement;
  }
  return true;
}

export function notifyMountedRoots(editor: Editor): void {
  const model = unwrapModelEditorForRootFocus(editor);
  const targets = model === editor ? [editor] : [editor, model];
  for (const target of targets) {
    const listeners = MOUNTED_ROOT_LISTENERS.get(target);
    if (!listeners || listeners.size === 0) continue;
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // isolate listener errors
      }
    }
  }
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

export function getMountedRootView(
  editor: Editor | null | undefined,
  rootKey: string
): Editor | null {
  if (!editor) return null;
  let cur: Editor | undefined = editor;
  for (let depth = 0; cur && depth < 16; depth += 1) {
    const hit = MOUNTED_ROOT_VIEWS.get(cur)?.get(rootKey);
    if (hit) return hit;
    const parent: Editor | undefined =
      (cur as { readonly editor?: Editor }).editor ??
      EDITOR_INTERNALS.get(cur)?.parentEditor;
    if (!parent || parent === cur) break;
    cur = parent;
  }
  const model = unwrapModelEditorForRootFocus(editor);
  return MOUNTED_ROOT_VIEWS.get(model)?.get(rootKey) ?? null;
}

export function getMountedRootViewport(
  editor: Editor,
  rootKey: string
): ContentRootViewport | undefined {
  let cur: Editor | undefined = editor;
  for (let depth = 0; cur && depth < 16; depth += 1) {
    const hit = MOUNTED_ROOT_VIEWPORTS.get(cur)?.get(rootKey)?.();
    if (hit !== undefined) return hit;
    const parent: Editor | undefined =
      (cur as { readonly editor?: Editor }).editor ??
      EDITOR_INTERNALS.get(cur)?.parentEditor;
    if (!parent || parent === cur) break;
    cur = parent;
  }
  const model = unwrapModelEditorForRootFocus(editor);
  return MOUNTED_ROOT_VIEWPORTS.get(model)?.get(rootKey)?.();
}

export function subscribeMountedRoots(
  editor: Editor,
  listener: () => void
): () => void {
  const model = unwrapModelEditorForRootFocus(editor);
  let listeners = MOUNTED_ROOT_LISTENERS.get(model);
  if (!listeners) {
    listeners = new Set();
    MOUNTED_ROOT_LISTENERS.set(model, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners?.delete(listener);
  };
}

export function registerMountedRootEditable(
  editor: Editor,
  rootKey: string,
  el: HTMLElement
): () => void {
  const model = unwrapModelEditorForRootFocus(editor);
  let map = MOUNTED_ROOT_EDITABLES.get(model);
  if (!map) {
    map = new Map();
    MOUNTED_ROOT_EDITABLES.set(model, map);
  }
  let set = map.get(rootKey);
  if (!set) {
    set = new Set();
    map.set(rootKey, set);
  }
  set.add(el);
  const registeredViewOwners: Editor[] = [];
  if (editor !== model) {
    const directParent =
      (editor as { readonly editor?: Editor }).editor ??
      EDITOR_INTERNALS.get(editor)?.parentEditor;
    const owners =
      directParent && directParent !== editor && directParent !== model
        ? [directParent, model]
        : [model];
    for (const owner of owners) {
      let viewMap = MOUNTED_ROOT_VIEWS.get(owner);
      if (!viewMap) {
        viewMap = new Map();
        MOUNTED_ROOT_VIEWS.set(owner, viewMap);
      }
      viewMap.set(rootKey, editor);
      registeredViewOwners.push(owner);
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
  if (children.length !== 1) return false;
  const first = children[0];
  if (!first || !isElementNode(first)) return false;
  if (editor.kit.schema.isVoid(first.type)) return false;
  const firstRec = first as Record<string, unknown>;
  if (typeof firstRec.childRoot === 'string' && firstRec.childRoot.length > 0) {
    return false;
  }
  for (const field of ['childRoots', 'contentRoots'] as const) {
    const map = firstRec[field];
    if (map && typeof map === 'object' && !Array.isArray(map)) {
      for (const val of Object.values(map as Record<string, unknown>)) {
        if (typeof val === 'string' && val.length > 0) return false;
      }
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
  if (
    node.getAttribute('data-widget-static') === 'true' ||
    node.hasAttribute('data-ext-ssr')
  ) {
    return true;
  }
  if (
    node.tagName === 'SPAN' &&
    node.hasAttribute('data-editor-external-text') &&
    node.getAttribute('data-foreign-surface') === 'external-text' &&
    node.childNodes.length === 0 &&
    !Object.keys(node).some(
      (k) => k.startsWith('__reactFiber') || k.startsWith('__reactProps')
    )
  ) {
    return true;
  }
  return false;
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

export const PortalReadOnlyContext = createContext(false);
export const PortalContainerContext = createContext<HTMLElement | null>(null);

export const EMPTY_MARK_SPANS: ReadonlyMap<
  string,
  readonly CompiledMarkSpan[]
> = new Map();
export const EMPTY_EXTERNAL_DECORATIONS: ReadonlyMap<
  string,
  readonly ExternalTextDecoration[]
> = new Map();

export const EMPTY_STRUCTURAL_DECORATIONS: CompiledStructuralDecorations = {
  atomicIntervals: [],
  blockBundles: new Map(),
  decoratedBlockIndices: new Set(),
  externalDecorationsByLeafPath: EMPTY_EXTERNAL_DECORATIONS,
  foldByBlockIndex: new Map(),
  hasAny: false,
  markSignature: '',
  markSpansByLeafPath: EMPTY_MARK_SPANS,
  version: 0,
};

export const KEEP_SELECTION_VISIBLE_ATTR = 'data-editor-keep-selection-visible';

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
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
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

export interface ElementContextValue {
  readonly element: ElementNode;
  readonly nodeKey?: NodeKey | null;
  readonly path: Path;
  readonly root?: string;
}

/** React context exposing the enclosing editor element's metadata to custom components. */
export const ElementContext = createContext<ElementContextValue | null>(null);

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
  createContext<PortalViewDispatcher | null>(null);

export const PortalPlaceholderContext = createContext<
  PlaceholderSlotConfig | undefined
>(undefined);
export const ADAPTED_REGISTRY_WIDGETS = new WeakSet<object>();
export const REACT_EL = Symbol.for('react.element');
export const REACT_TRANSITIONAL_EL = Symbol.for('react.transitional.element');
export const TABLE_ROW_TYPES = new Set(['table-row', 'tableRow', 'tr']);

export const TABLE_INLINE_CHILD_TYPES = new Set([
  'table-cell',
  'table-row',
  'tableCell',
  'tableHeader',
  'tableHeaderCell',
  'tableRow',
  'td',
  'th',
  'tr',
]);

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

export function resolveRenderElementDomSpec(
  el: ElementNode,
  path: Path,
  renderElement: ((props: any) => React.ReactNode) | undefined,
  editor: Editor
): DOMElementSpecHint | null {
  const domSpecFn = getRenderElementDomSpecFn(renderElement);
  if (!domSpecFn) return null;
  try {
    const spec = domSpecFn({ editor, element: el, path });
    return spec ?? null;
  } catch {
    return null;
  }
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
    if (isValidReactComponent(raw)) {
      if (seen.has(raw)) return;
      seen.add(raw);
      out.push({
        component: raw,
        isFactory: typeof raw === 'function',
        pluginKey,
      });
      return;
    }
    if (typeof raw === 'object' && 'component' in raw) {
      const desc = raw as {
        readonly component?: unknown;
        readonly match?: NodeWrapperDescriptor['match'];
      };
      if (!isValidReactComponent(desc.component) || seen.has(desc.component)) {
        return;
      }
      seen.add(desc.component);
      out.push({
        component: desc.component,
        isFactory: false,
        ...(typeof desc.match === 'function' ? { match: desc.match } : {}),
        pluginKey,
      });
    }
  };
  const fromKit = editor.kit.slots?.get(slotName) ?? [];
  for (const item of fromKit) {
    addRaw(item.component, item.pluginKey);
  }
  for (const entry of editor.kit.pluginsOrdered) {
    const runtimeSlots = getEditorRuntimePluginSlots(editor, entry);
    addRaw(runtimeSlots?.[slotName], entry.key);
  }
  return out;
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
  readonly subscribeReady: (listener: () => void) => () => void;
}

export const LazyExternalTextBridgeContext =
  createContext<ExternalTextBridgeLike | null>(null);

let sharedLoadedExtMod: typeof import('./external-text-host') | null = null;
let sharedLoadingExtPromise: Promise<
  typeof import('./external-text-host')
> | null = null;

export function getLoadedExternalTextHostModule():
  | typeof import('./external-text-host')
  | null {
  return sharedLoadedExtMod;
}

export function loadExternalTextHostModule(): Promise<
  typeof import('./external-text-host')
> {
  if (sharedLoadedExtMod) return Promise.resolve(sharedLoadedExtMod);
  if (!sharedLoadingExtPromise) {
    sharedLoadingExtPromise = import('./external-text-host').then((mod) => {
      sharedLoadedExtMod = mod;
      return mod;
    });
  }
  return sharedLoadingExtPromise;
}
