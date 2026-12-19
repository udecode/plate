import React, {
  cloneElement,
  Component,
  createContext,
  createElement,
  Fragment,
  isValidElement,
  memo,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';

import {
  type Commit,
  type CompiledKit,
  type Descendant,
  type DOMElementSpecHint,
  DOMHostPort,
  type DOMLeafSpecHint,
  type Editor,
  type ElementNode,
  HistoryReplayPort,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  sanitizeHtmlFragment,
  type Selection,
  subscribeEditorViewState,
  type TextNode,
} from '../core';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import {
  createCoreEditorView,
  getEditorViewAuthored,
  reviveEditorView,
  setEditorViewComposing,
} from '../core/editor-view';
import { mapSelection } from '../core/step-mapping';
import {
  BROWSER_HANDLE_KEY,
  createForeignSurfaceRegistry,
  type DOMSpec,
  fromDOMPoint,
  getActiveElement,
  getMountedViewsForEditor,
  type HighlightRange,
  isComposingKeyEvent,
  isHotkey,
  type MountedBlockSlotView,
  mountEditor,
  type MountedEditorHandle,
  type MountEditorOptions,
  renderNodesBatchHtml,
  type WidgetHoleInfo,
} from '../dom';
import { writeDataTransferFragment } from '../dom/input';
import { toDOMPoint } from '../dom/reconciler';
import {
  clearDOMSelection,
  readDOMSelectionRange,
  writeDOMSelectionPoints,
  writeDOMSelectionRange,
  writeEditableDOMSelection,
} from '../dom/selection-writes';
import {
  bindEditorPresentation,
  EditorContext,
  useEditor,
  useEditorPresentation,
  usePlateEditableRef,
} from './context';
import {
  EditableExternalText,
  type ExternalTextDecoration,
  type ExternalTextOptions,
  ExternalTextRuntime,
  ExternalTextRuntimeContext,
  probeExternalTextSlot,
  renderExternalTextStaticPlaceholder,
} from './external-text-host';
import {
  type PaginationViewportBridge,
  PaginationViewportBridgeContext,
} from './pagination-bridge';
import {
  type BoundWidgetConfig,
  getBoundWidgetMap,
  type WidgetComponentProps,
} from './widgets';

interface StructuralDecorationItem {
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

interface StructuralDecorationSource {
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

/** React context value providing the current element node, path, key, and root. */
export interface ElementContextValue {
  readonly element: ElementNode;
  readonly nodeKey?: NodeKey | null;
  readonly path: Path;
  readonly root?: string;
}

/** React context exposing the enclosing editor element's metadata to custom components. */
export const ElementContext = createContext<ElementContextValue | null>(null);

interface ContentRootViewport {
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

const EMPTY_HOLES: ReadonlyMap<NodeKey, WidgetHoleInfo> = new Map();
const EMPTY_ACTIVATED: ReadonlyMap<NodeKey, HTMLElement> = new Map();
const EMPTY_REDRAW_KEY_GENS: ReadonlyMap<string, number> = new Map();
const RESOLVE_EVENT_RANGE_BY_EDITABLE = new WeakMap<
  HTMLElement,
  (event: unknown) => unknown
>();
const AUTHORED_WIDGET_HOST_ATTRS = [
  'data-editor-authored-change',
  'data-editor-authored-kind',
  'data-editor-authored-groups',
  'data-editor-authored-author',
] as const;
export const ViewEditableContext = createContext<HTMLElement | null>(null);
export const EditorReadOnlyContext = createContext<boolean | undefined>(
  undefined
);
const PortalReadOnlyContext = createContext(false);
const PortalContainerContext = createContext<HTMLElement | null>(null);
const PortalPlaceholderContext = createContext<
  PlaceholderSlotConfig | undefined
>(undefined);
const ADAPTED_REGISTRY_WIDGETS = new WeakSet<object>();
const CROSS_ROOT_HISTORY_VIEW_SELECTIONS = new WeakMap<
  Editor,
  {
    readonly redo: Array<ProjectedViewSelection | null>;
    readonly undo: Array<ProjectedViewSelection | null>;
  }
>();
const RESTORED_HISTORY_VIEW_SEL_VERSION = new WeakMap<Editor, number>();
const REACT_EL = Symbol.for('react.element');
const REACT_TRANSITIONAL_EL = Symbol.for('react.transitional.element');
const REGISTRY_ADAPTER_CACHE = new WeakMap<
  object,
  React.ComponentType<WidgetComponentProps<any>>
>();
const REGISTRY_SLICE_ADAPTER_CACHE = new WeakMap<
  object,
  React.ComponentType<WidgetComponentProps<any>>
>();
const INTERACT_EVENTS = [
  ['pointerenter', true],
  ['pointerdown', true],
  ['focusin', false],
] as const;

const setCE = (el: Element, readOnly: boolean): void => {
  const val = readOnly ? 'false' : 'true';
  if (el.getAttribute('contenteditable') !== val) {
    el.setAttribute('contenteditable', val);
  }
};

const assignRef = (
  ref: React.Ref<HTMLDivElement> | undefined,
  el: HTMLDivElement | null
): void => {
  if (typeof ref === 'function') ref(el);
  else if (ref && typeof ref === 'object') ref.current = el;
};

const isLazyWidget = (
  cfg: BoundWidgetConfig<any> | undefined
): cfg is BoundWidgetConfig<any> & {
  readonly renderStatic: NonNullable<BoundWidgetConfig<any>['renderStatic']>;
} => Boolean(cfg && !cfg.eager && cfg.renderStatic);

const renderStaticWidget = (
  map: ReadonlyMap<string, BoundWidgetConfig<any>>,
  el: ElementNode,
  childrenHtml: string,
  includeEager = false
): string | undefined => {
  const cfg = map.get(el.type);
  if (!cfg?.renderStatic) return undefined;
  return includeEager || isLazyWidget(cfg)
    ? cfg.renderStatic(el, childrenHtml)
    : undefined;
};

const sameHole = (a: WidgetHoleInfo | undefined, b: WidgetHoleInfo): boolean =>
  Boolean(
    a &&
    a.container === b.container &&
    a.contentDOM === b.contentDOM &&
    a.node === b.node
  );

class WidgetErrorBoundary extends Component<
  { readonly children?: React.ReactNode },
  { readonly failed: boolean }
> {
  static getDerivedStateFromError() {
    return { failed: true };
  }

  state = { failed: false };

  render(): React.ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

const REACT_MEMO_TYPE = Symbol.for('react.memo');
const REACT_FORWARD_REF_TYPE = Symbol.for('react.forward_ref');
const LEAF_CHILD_SENTINEL = Symbol('editor.leaf.child');

function setElementDisplay(el: HTMLElement, value: string): void {
  el.style.display = value;
}

function linkWidgetContentDOM(
  contentDOM: HTMLElement,
  restoreParent: HTMLElement
): void {
  (contentDOM as { __edLogicalParent?: HTMLElement | null }).__edLogicalParent =
    restoreParent;
  (
    restoreParent as { __edWidgetContent?: HTMLElement | null }
  ).__edWidgetContent = contentDOM;
}

function clearWidgetContentDOMLogicalParent(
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

const SHARED_RESIZE_OBSERVERS = new WeakMap<
  typeof ResizeObserver,
  {
    readonly callbacks: Map<Element, Set<() => void>>;
    readonly observer: ResizeObserver;
  }
>();

function observeElementResize(el: Element, callback: () => void): () => void {
  const win = el.ownerDocument?.defaultView;
  const ResizeObserverCtor =
    win && typeof win.ResizeObserver === 'function'
      ? win.ResizeObserver
      : typeof globalThis.ResizeObserver === 'function'
        ? globalThis.ResizeObserver
        : null;
  if (!ResizeObserverCtor) return () => {};
  let pool = SHARED_RESIZE_OBSERVERS.get(ResizeObserverCtor);
  if (!pool) {
    const callbacks = new Map<Element, Set<() => void>>();
    const observer = new ResizeObserverCtor((entries) => {
      for (const entry of entries) {
        const set = callbacks.get(entry.target);
        if (!set) continue;
        for (const fn of Array.from(set)) fn();
      }
    });
    pool = { callbacks, observer };
    SHARED_RESIZE_OBSERVERS.set(ResizeObserverCtor, pool);
  }
  let set = pool.callbacks.get(el);
  if (!set) {
    set = new Set();
    pool.callbacks.set(el, set);
    pool.observer.observe(el);
  }
  set.add(callback);
  return () => {
    const currentSet = pool.callbacks.get(el);
    if (!currentSet) return;
    currentSet.delete(callback);
    if (currentSet.size === 0) {
      pool.callbacks.delete(el);
      pool.observer.unobserve(el);
    }
  };
}

function createNativePlaceholderHostElement(
  editable: HTMLElement
): HTMLSpanElement {
  const host = editable.ownerDocument.createElement('span');
  host.setAttribute('contenteditable', 'false');
  host.setAttribute('data-editor-placeholder-anchor', 'true');
  host.setAttribute('data-foreign-surface', 'placeholder');
  host.style.position = 'absolute';
  host.style.pointerEvents = 'none';
  host.style.userSelect = 'none';
  host.style.display = 'block';
  return host;
}

function attachNativePlaceholderHostToBlock(
  firstBlock: HTMLElement,
  host: HTMLSpanElement
): () => void {
  const win = firstBlock.ownerDocument.defaultView;
  const cs = win?.getComputedStyle?.(firstBlock);
  const prevPosition = firstBlock.style.position;
  const changedPosition = cs?.position === 'static';
  if (changedPosition) {
    firstBlock.style.position = 'relative';
  }
  host.style.top = cs?.paddingTop || '0px';
  host.style.left = cs?.paddingLeft || '0px';
  host.style.right = cs?.paddingRight || '0px';
  firstBlock.appendChild(host);
  return () => {
    host.remove();
    if (changedPosition) {
      if (prevPosition) firstBlock.style.position = prevPosition;
      else firstBlock.style.removeProperty('position');
    }
  };
}

function readLegacyCaretRangeFromPoint(
  doc: Document
): ((x: number, y: number) => globalThis.Range | null) | null {
  const fn: unknown = Reflect.get(doc, 'caretRangeFromPoint');
  return typeof fn === 'function'
    ? (fn as (x: number, y: number) => globalThis.Range | null)
    : null;
}
const EXPLICIT_CONTENT_BOUNDARY_DOMS = new WeakSet<HTMLElement>();
const HIDDEN_BOUNDARY_DETACH_COUNTS = new WeakMap<HTMLElement, number>();
const HIDDEN_BOUNDARY_RESTORE_INFO = new WeakMap<
  HTMLElement,
  {
    readonly nextSibling: ChildNode | null;
    readonly parent: ParentNode;
    readonly target?: HTMLElement;
  }
>();

interface HiddenBoundaryEntry {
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

interface HiddenBoundaryRegistry {
  readonly entries: Map<string, HiddenBoundaryEntry>;
  readonly register: (key: string, entry: HiddenBoundaryEntry) => () => void;
  readonly subscribe: (listener: () => void) => () => void;
}

const HiddenBoundaryRegistryContext =
  createContext<HiddenBoundaryRegistry | null>(null);

interface ContentBoundaryOwnerContextValue {
  readonly childCount: number;
  readonly contentDOM: HTMLElement | null;
  readonly ownerPath: Path;
  readonly renderChildrenRange: (range?: {
    readonly from?: number;
    readonly to?: number;
  }) => React.ReactNode;
  readonly wrappedContentSlot: React.ReactElement | null;
}

const ContentBoundaryOwnerContext =
  createContext<ContentBoundaryOwnerContextValue | null>(null);

function createHiddenBoundaryRegistry(): HiddenBoundaryRegistry {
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

const FORWARDED_DOM_PORT_READONLY_GETTER = new WeakMap<object, () => boolean>();

function detachHiddenTableWrapper(contentDOM: HTMLElement): void {
  const rawParent = contentDOM.parentNode;
  if (
    !(rawParent instanceof HTMLElement) ||
    rawParent.tagName !== 'TABLE' ||
    !rawParent.parentElement?.hasAttribute('data-widget-key')
  ) {
    return;
  }
  const widgetHost = rawParent.parentElement;
  if (!HIDDEN_BOUNDARY_RESTORE_INFO.has(contentDOM)) {
    HIDDEN_BOUNDARY_RESTORE_INFO.set(contentDOM, {
      nextSibling: rawParent.nextSibling,
      parent: widgetHost,
      target: rawParent,
    });
  }
  (contentDOM as { __edLogicalParent?: HTMLElement | null }).__edLogicalParent =
    widgetHost;
  (widgetHost as { __edWidgetContent?: HTMLElement | null }).__edWidgetContent =
    contentDOM;
  rawParent.remove();
}

function retainHiddenContentDOMDetach(contentDOM: HTMLElement): () => void {
  const count = (HIDDEN_BOUNDARY_DETACH_COUNTS.get(contentDOM) ?? 0) + 1;
  HIDDEN_BOUNDARY_DETACH_COUNTS.set(contentDOM, count);
  EXPLICIT_CONTENT_BOUNDARY_DOMS.add(contentDOM);
  const rawParent = contentDOM.parentNode;
  const existingRestore = HIDDEN_BOUNDARY_RESTORE_INFO.get(contentDOM);
  const alreadyDetachedViaWrapper =
    existingRestore?.target !== undefined &&
    existingRestore.target === rawParent &&
    !existingRestore.target.parentNode;
  if (rawParent && !alreadyDetachedViaWrapper) {
    const isTableWrapper =
      rawParent instanceof HTMLElement &&
      rawParent.tagName === 'TABLE' &&
      rawParent.parentElement !== null &&
      rawParent.parentElement.hasAttribute('data-widget-key');
    const detachTarget = isTableWrapper ? rawParent : contentDOM;
    const widgetHost = isTableWrapper
      ? rawParent.parentElement
      : rawParent instanceof HTMLElement &&
          rawParent.hasAttribute('data-widget-key')
        ? rawParent
        : null;
    if (widgetHost) {
      if (!HIDDEN_BOUNDARY_RESTORE_INFO.has(contentDOM)) {
        HIDDEN_BOUNDARY_RESTORE_INFO.set(contentDOM, {
          nextSibling: detachTarget.nextSibling,
          parent: widgetHost,
          target: detachTarget,
        });
      }
      (
        contentDOM as { __edLogicalParent?: HTMLElement | null }
      ).__edLogicalParent = widgetHost;
      (
        widgetHost as { __edWidgetContent?: HTMLElement | null }
      ).__edWidgetContent = contentDOM;
    }
    detachTarget.remove();
  }
  return () => {
    const next = (HIDDEN_BOUNDARY_DETACH_COUNTS.get(contentDOM) ?? 1) - 1;
    if (next > 0) {
      HIDDEN_BOUNDARY_DETACH_COUNTS.set(contentDOM, next);
      return;
    }
    HIDDEN_BOUNDARY_DETACH_COUNTS.delete(contentDOM);
    EXPLICIT_CONTENT_BOUNDARY_DOMS.delete(contentDOM);
    const info = HIDDEN_BOUNDARY_RESTORE_INFO.get(contentDOM);
    HIDDEN_BOUNDARY_RESTORE_INFO.delete(contentDOM);
    const sliceState = (
      contentDOM as {
        readonly __edSliceState?: { readonly slices: ReadonlySet<unknown> };
      }
    ).__edSliceState;
    const restoreTarget = info?.target ?? contentDOM;
    if (
      !restoreTarget.parentNode &&
      !(sliceState && sliceState.slices.size > 0) &&
      info &&
      info.parent instanceof HTMLElement &&
      info.parent.isConnected
    ) {
      if (
        info.nextSibling &&
        info.nextSibling.parentNode === info.parent &&
        'before' in info.nextSibling
      ) {
        info.nextSibling.before(restoreTarget);
      } else {
        info.parent.appendChild(restoreTarget);
      }
    }
  };
}
const VOID_HISTORY_TEXT_INPUT_TYPES = new Set([
  'email',
  'number',
  'password',
  'search',
  'tel',
  'text',
  'url',
]);
const PLACEHOLDER_CONTAINER_STYLE: React.CSSProperties = Object.freeze({
  display: 'block',
  inlineSize: '100%',
  maxInlineSize: '100%',
  verticalAlign: 'top',
});
const PLACEHOLDER_ANCHOR_STYLE: React.CSSProperties = Object.freeze({
  display: 'block',
  inlineSize: '100%',
  maxInlineSize: '100%',
  position: 'relative',
  verticalAlign: 'top',
});
const PLACEHOLDER_STYLE: React.CSSProperties = Object.freeze({
  display: 'block',
  left: 0,
  maxWidth: '100%',
  overflowWrap: 'break-word',
  pointerEvents: 'none',
  position: 'absolute',
  right: 0,
  textDecoration: 'none',
  top: 0,
  userSelect: 'none',
  width: '100%',
});

function isNativeTextControlElement(el: HTMLElement): boolean {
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

function isContentDOMMounted(contentDOM: HTMLElement): boolean {
  if (EXPLICIT_CONTENT_BOUNDARY_DOMS.has(contentDOM)) return true;
  const parent = contentDOM.parentElement;
  if (
    parent &&
    parent.isConnected &&
    parent.getAttribute('data-editor-content-host') === 'true'
  ) {
    return true;
  }
  const sliceState = (
    contentDOM as {
      readonly __edSliceState?: { readonly slices: ReadonlySet<unknown> };
    }
  ).__edSliceState;
  return Boolean(sliceState && sliceState.slices.size > 0);
}

interface PlateViewRenderersContextValue {
  readonly renderElement?: (props: any) => React.ReactNode;
  readonly renderLeaf?: (props: any) => React.ReactNode;
  readonly renderPlaceholder?: (props: any) => React.ReactNode;
  readonly renderText?: (props: any) => React.ReactNode;
  readonly renderUnknownElement?: (props: any) => React.ReactNode;
  readonly renderVoid?: (props: any) => React.ReactNode;
  readonly root?: string;
  readonly widgets?: PlateViewProps['widgets'];
}

const PlateViewRenderersContext =
  React.createContext<PlateViewRenderersContextValue>({});

interface CompiledMarkSpan {
  readonly anchorOffset: number;
  readonly attrs?: Readonly<Record<string, string | undefined>>;
  readonly className?: string;
  readonly focusOffset: number;
}

interface CompiledBlockWidget {
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly blockIndex: number;
  readonly key: string;
  readonly render: () => React.ReactNode;
  readonly side: number;
}

interface CompiledBlockFold {
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly copyPolicy: 'exclude' | 'model';
  readonly fromIndex: number;
  readonly key: string;
  readonly render?: () => React.ReactNode;
  readonly toIndex: number;
}

interface CompiledInlineWidget {
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly key: string;
  readonly offset: number;
  readonly path: Path;
  readonly render: () => React.ReactNode;
  readonly side: number;
}

interface CompiledInlineReplace {
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly endOffset: number;
  readonly key: string;
  readonly path: Path;
  readonly render?: () => React.ReactNode;
  readonly startOffset: number;
}

interface BlockDecorationBundle {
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

interface CompiledStructuralDecorations {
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

const EMPTY_MARK_SPANS: ReadonlyMap<string, readonly CompiledMarkSpan[]> =
  new Map();
const EMPTY_EXTERNAL_DECORATIONS: ReadonlyMap<
  string,
  readonly ExternalTextDecoration[]
> = new Map();

const EMPTY_STRUCTURAL_DECORATIONS: CompiledStructuralDecorations = {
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

function hasUnknownPreservePolicy(editor: Editor): boolean {
  const schemaRec = editor.kit.schema as Record<string, unknown> | undefined;
  if (schemaRec?.unknown === 'preserve') return true;
  const kitRec = editor.kit as unknown as Record<string, unknown>;
  const schemaConfig = kitRec.schemaConfig as
    | Record<string, unknown>
    | undefined;
  if (schemaConfig?.unknown === 'preserve') return true;
  for (const entry of editor.kit.pluginsOrdered) {
    const rawSchema = entry.handle.spec.schema as
      | Record<string, unknown>
      | undefined;
    if (
      rawSchema &&
      typeof rawSchema === 'object' &&
      rawSchema.unknown === 'preserve'
    ) {
      return true;
    }
  }
  return false;
}

function isDeclaredSchemaElement(editor: Editor, type: string): boolean {
  if (editor.kit.schema.element(type)) return true;
  for (const entry of editor.kit.pluginsOrdered) {
    const rawSchema = entry.handle.spec.schema as
      | Record<string, unknown>
      | undefined;
    if (
      rawSchema &&
      typeof rawSchema === 'object' &&
      rawSchema.elements &&
      typeof rawSchema.elements === 'object' &&
      Object.hasOwn(rawSchema.elements, type)
    ) {
      return true;
    }
  }
  return false;
}

function isUnknownPreservedElement(editor: Editor, el: ElementNode): boolean {
  return (
    hasUnknownPreservePolicy(editor) &&
    !isDeclaredSchemaElement(editor, el.type)
  );
}

const RUNTIME_STRUCTURAL_DECO_ADAPTERS = new WeakMap<
  object,
  StructuralDecorationSource
>();

function mergeDecoratorAttrRecords(
  base: Readonly<Record<string, unknown>> | undefined,
  override: Readonly<Record<string, unknown>> | undefined
): Record<string, unknown> | undefined {
  if (!base) return override ? { ...override } : undefined;
  if (!override) return { ...base };
  const merged: Record<string, unknown> = { ...base, ...override };
  const baseClass =
    typeof base.className === 'string' ? base.className.trim() : '';
  const overrideClass =
    typeof override.className === 'string' ? override.className.trim() : '';
  if (baseClass && overrideClass) {
    merged.className = `${baseClass} ${overrideClass}`;
  } else if (baseClass || overrideClass) {
    merged.className = overrideClass || baseClass;
  }
  if (
    base.style &&
    override.style &&
    typeof base.style === 'object' &&
    typeof override.style === 'object'
  ) {
    merged.style = {
      ...(base.style as Record<string, unknown>),
      ...(override.style as Record<string, unknown>),
    };
  }
  return merged;
}

function collectPluginDecoratorAttrs(
  editor: Editor
): Map<string, Readonly<Record<string, unknown>>> {
  const byPlugin = new Map<string, Record<string, unknown>>();
  const runtimeDecorators = editor._runtimeDecorators ?? [];
  for (const entry of runtimeDecorators) {
    if (!entry) continue;
    const dec = entry.decorate as
      | { readonly attributes?: Readonly<Record<string, unknown>> }
      | undefined;
    if (
      dec &&
      typeof dec === 'object' &&
      dec.attributes &&
      typeof dec.attributes === 'object'
    ) {
      const merged = mergeDecoratorAttrRecords(
        byPlugin.get(entry.pluginKey),
        dec.attributes
      );
      if (merged) byPlugin.set(entry.pluginKey, merged);
    }
  }
  for (const [pluginKey, pluginEntry] of editor.kit.pluginsByKey) {
    const optDec = (
      pluginEntry.options as
        | {
            readonly decorate?: {
              readonly attributes?: Readonly<Record<string, unknown>>;
            };
          }
        | undefined
    )?.decorate;
    if (
      optDec &&
      typeof optDec === 'object' &&
      optDec.attributes &&
      typeof optDec.attributes === 'object'
    ) {
      const merged = mergeDecoratorAttrRecords(
        byPlugin.get(pluginKey),
        optDec.attributes
      );
      if (merged) byPlugin.set(pluginKey, merged);
    }
  }
  return byPlugin;
}

function formatCssStyleObject(
  style: Readonly<Record<string, unknown>>
): string {
  return Object.entries(style)
    .filter(([, sv]) => sv !== undefined && sv !== null && sv !== '')
    .map(
      ([sk, sv]) =>
        `${sk.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}:${String(sv)}`
    )
    .join(';');
}

function readMergedRuntimeLeafDecorations(
  editor: Editor,
  leaf: TextNode,
  path: Path,
  root?: string
): ReadonlyArray<{
  readonly anchorOffset: number;
  readonly attrs?: Readonly<Record<string, string | undefined>>;
  readonly className?: string;
  readonly focusOffset: number;
  readonly key?: string;
  readonly rawAttributes?: Readonly<Record<string, unknown>>;
}> {
  const runtimeDecorators = editor._runtimeDecorators ?? [];
  if (runtimeDecorators.length === 0) return [];
  const pluginAttrsMap = collectPluginDecoratorAttrs(editor);
  const out: Array<{
    readonly anchorOffset: number;
    readonly attrs?: Readonly<Record<string, string | undefined>>;
    readonly className?: string;
    readonly focusOffset: number;
    readonly key?: string;
    readonly rawAttributes?: Readonly<Record<string, unknown>>;
  }> = [];

  let ancestorEntries: Array<readonly [ElementNode, Path]> | null = null;
  const getAncestorEntries = (): ReadonlyArray<
    readonly [ElementNode, Path]
  > => {
    if (ancestorEntries) return ancestorEntries;
    ancestorEntries = [];
    for (let len = 1; len < path.length; len += 1) {
      const ancPath = path.slice(0, len);
      const ancNode = editor.read.node(ancPath, root);
      if (ancNode && isElementNode(ancNode)) {
        ancestorEntries.push([ancNode, ancPath]);
      }
    }
    return ancestorEntries;
  };

  for (const entry of runtimeDecorators) {
    if (!entry) continue;
    const dec = entry.decorate as
      | ((node: Descendant, p: Path, ctx: unknown) => readonly unknown[])
      | {
          readonly attributes?: Readonly<Record<string, unknown>>;
          readonly read?: (ctx: {
            readonly editor: Editor;
            readonly entry: readonly [Descendant, Path];
          }) => readonly unknown[];
        };
    const evalEntry = (
      targetNode: Descendant,
      targetPath: Path
    ): readonly unknown[] | undefined => {
      try {
        if (typeof dec === 'function') {
          return dec(targetNode, targetPath, { editor });
        }
        if (dec && typeof dec.read === 'function') {
          return dec.read({ editor, entry: [targetNode, targetPath] });
        }
      } catch {
        return undefined;
      }
      return undefined;
    };

    const rawBatches: Array<readonly unknown[]> = [];
    const leafRanges = evalEntry(leaf, path);
    if (Array.isArray(leafRanges) && leafRanges.length > 0) {
      rawBatches.push(leafRanges);
    }
    if (entry.pluginKey !== 'code-highlight' && path.length > 1) {
      for (const [ancNode, ancPath] of getAncestorEntries()) {
        const ancRanges = evalEntry(ancNode, ancPath);
        if (Array.isArray(ancRanges) && ancRanges.length > 0) {
          rawBatches.push(ancRanges);
        }
      }
    }
    if (rawBatches.length === 0) continue;

    const specAttrs = mergeDecoratorAttrRecords(
      pluginAttrsMap.get(entry.pluginKey),
      dec &&
        typeof dec === 'object' &&
        dec.attributes &&
        typeof dec.attributes === 'object'
        ? dec.attributes
        : undefined
    );
    const seenInEntry = rawBatches.length > 1 ? new Set<string>() : null;

    for (const rawRanges of rawBatches) {
      for (const item of rawRanges) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        if (
          rec.block === true ||
          rec.kind === 'widget' ||
          rec.kind === 'replace'
        ) {
          continue;
        }
        const range = (rec.range ?? rec) as {
          readonly anchor?: { readonly offset?: number; readonly path?: Path };
          readonly focus?: { readonly offset?: number; readonly path?: Path };
        };
        if (
          !range.anchor ||
          !range.focus ||
          typeof range.anchor.offset !== 'number' ||
          typeof range.focus.offset !== 'number'
        ) {
          continue;
        }
        const aPath = range.anchor.path;
        const fPath = range.focus.path;
        let anchorOffset = range.anchor.offset;
        let focusOffset = range.focus.offset;
        if (Array.isArray(aPath) && Array.isArray(fPath)) {
          let lo: number;
          let hi: number;
          if (pathEquals(aPath, path) && pathEquals(fPath, path)) {
            lo = Math.max(
              0,
              Math.min(anchorOffset, focusOffset, leaf.text.length)
            );
            hi = Math.max(
              0,
              Math.min(Math.max(anchorOffset, focusOffset), leaf.text.length)
            );
          } else {
            const aPt: Point = { offset: anchorOffset, path: aPath };
            const fPt: Point = { offset: focusOffset, path: fPath };
            const [startPt, endPt] =
              comparePoints(aPt, fPt) <= 0 ? [aPt, fPt] : [fPt, aPt];
            if (
              pathCompare(path, startPt.path) < 0 ||
              pathCompare(path, endPt.path) > 0
            ) {
              continue;
            }
            lo = pathEquals(path, startPt.path)
              ? Math.max(0, Math.min(startPt.offset, leaf.text.length))
              : 0;
            hi = pathEquals(path, endPt.path)
              ? Math.max(0, Math.min(endPt.offset, leaf.text.length))
              : leaf.text.length;
          }
          if (hi <= lo) continue;
          anchorOffset = lo;
          focusOffset = hi;
        }
        const itemAttrs =
          (rec.attributes as Record<string, unknown> | undefined) ??
          (rec.attrs as Record<string, unknown> | undefined);
        const mergedAttrs = mergeDecoratorAttrRecords(specAttrs, itemAttrs);
        const specClassName =
          typeof mergedAttrs?.className === 'string' &&
          mergedAttrs.className.trim().length > 0
            ? mergedAttrs.className.trim()
            : undefined;
        const recClassName =
          typeof rec.className === 'string' && rec.className.trim().length > 0
            ? rec.className.trim()
            : undefined;
        const className =
          specClassName && recClassName
            ? `${specClassName} ${recClassName}`
            : (recClassName ?? specClassName);

        let cleanAttrs: Record<string, string | undefined> | undefined;
        if (mergedAttrs) {
          for (const [k, v] of Object.entries(mergedAttrs)) {
            if (
              k === 'className' ||
              v === undefined ||
              v === null ||
              v === false
            ) {
              continue;
            }
            if (k === 'style' && typeof v === 'object') {
              const css = formatCssStyleObject(v as Record<string, unknown>);
              if (css) {
                cleanAttrs ??= {};
                cleanAttrs.style = css;
              }
            } else if (
              typeof v === 'string' ||
              typeof v === 'number' ||
              typeof v === 'boolean'
            ) {
              cleanAttrs ??= {};
              cleanAttrs[k] = v === true ? 'true' : String(v);
            }
          }
        }

        if (seenInEntry) {
          const dedupeKey =
            typeof rec.key === 'string'
              ? `k:${rec.key}:${anchorOffset}:${focusOffset}`
              : `r:${anchorOffset}:${focusOffset}:${className ?? ''}:${cleanAttrs ? JSON.stringify(cleanAttrs) : ''}`;
          if (seenInEntry.has(dedupeKey)) continue;
          seenInEntry.add(dedupeKey);
        }

        const rawAttributes =
          className && !(mergedAttrs && 'className' in mergedAttrs)
            ? { ...mergedAttrs, className }
            : mergedAttrs;

        out.push({
          anchorOffset,
          ...(cleanAttrs ? { attrs: cleanAttrs } : {}),
          ...(className ? { className } : {}),
          focusOffset,
          ...(typeof rec.key === 'string' ? { key: rec.key } : {}),
          ...(rawAttributes ? { rawAttributes } : {}),
        });
      }
    }
  }

  return out;
}

function createPlateRuntimeDecorateTextLeaf(
  editor: Editor,
  root?: string
): NonNullable<DOMSpec['decorateTextLeaf']> | undefined {
  const runtimeDecorators = editor._runtimeDecorators ?? [];
  if (runtimeDecorators.length === 0) return undefined;
  return (leaf: TextNode, path: Path) =>
    readMergedRuntimeLeafDecorations(editor, leaf, path, root);
}

function createExternalRuntimeDecorationReader(
  editor: Editor,
  root?: string
): (leaf: TextNode, path: Path) => readonly ExternalTextDecoration[] {
  return (leaf, path) => {
    const spans = readMergedRuntimeLeafDecorations(editor, leaf, path, root);
    if (spans.length === 0) return [];
    const out: ExternalTextDecoration[] = [];
    for (const span of spans) {
      const start = Math.min(span.anchorOffset, span.focusOffset);
      const end = Math.max(span.anchorOffset, span.focusOffset);
      if (end <= start) continue;
      const raw = span.rawAttributes;
      if (raw && 'data-editor-view-selection' in raw) {
        continue;
      }
      out.push({
        ...(raw ? { attributes: raw } : {}),
        end,
        ...(span.key !== undefined ? { key: span.key } : {}),
        start,
      });
    }
    return out;
  };
}

function syncInactiveSelectionDomAttrs(el: HTMLElement | null): void {
  if (!el) return;
  for (const span of el.querySelectorAll<HTMLElement>(
    '[data-inactive-selection]'
  )) {
    if (!span.hasAttribute('data-editor-inactive-selection')) {
      span.setAttribute('data-editor-inactive-selection', '');
    }
  }
}

function adaptRuntimeBlockDecorator(
  decorate: unknown
): StructuralDecorationSource | null {
  if (
    !decorate ||
    (typeof decorate !== 'object' && typeof decorate !== 'function')
  ) {
    return null;
  }
  const keyObj = decorate;
  const cached = RUNTIME_STRUCTURAL_DECO_ADAPTERS.get(keyObj);
  if (cached) return cached;
  const dec = decorate as
    | ((
        node: Descendant,
        path: Path,
        ctx: { readonly editor: Editor }
      ) => readonly StructuralDecorationItem[] | void)
    | {
        readonly observe?: StructuralDecorationSource['observe'];
        readonly read?: StructuralDecorationSource['read'];
        readonly subscribe?: StructuralDecorationSource['subscribe'];
      };
  const hasRead = typeof dec === 'function' || typeof dec.read === 'function';
  if (!hasRead) return null;
  const adapted: StructuralDecorationSource = {
    ...(typeof dec === 'object' && typeof dec.observe === 'function'
      ? { observe: dec.observe }
      : {}),
    read: ({ editor, entry }) => {
      if (entry[1].length !== 1) return undefined;
      const items =
        typeof dec === 'function'
          ? dec(entry[0], entry[1], { editor })
          : dec.read?.({ editor, entry });
      if (!Array.isArray(items) || items.length === 0) return undefined;
      const blockItems = items.filter(
        (item): item is StructuralDecorationItem =>
          Boolean(
            item &&
            typeof item === 'object' &&
            item.block === true &&
            (item.kind === 'replace' || item.kind === 'widget')
          )
      );
      return blockItems.length > 0 ? blockItems : undefined;
    },
    ...(typeof dec === 'object' && typeof dec.subscribe === 'function'
      ? { subscribe: dec.subscribe }
      : {}),
  };
  RUNTIME_STRUCTURAL_DECO_ADAPTERS.set(keyObj, adapted);
  return adapted;
}

function isStaticSsrFallbackNode(node: ChildNode): boolean {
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

function isInsideNonEditableDescendant(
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

function comparePoints(a: Point, b: Point): number {
  const cmp = pathCompare(a.path, b.path);
  return cmp !== 0 ? cmp : a.offset - b.offset;
}

function compileStructuralDecorations(
  editor: Editor,
  root: string | undefined,
  sources: readonly StructuralDecorationSource[],
  version: number
): CompiledStructuralDecorations {
  if (sources.length === 0) return EMPTY_STRUCTURAL_DECORATIONS;
  const children = editor.read.children(root);
  const beforeMap = new Map<number, CompiledBlockWidget[]>();
  const afterMap = new Map<number, CompiledBlockWidget[]>();
  const foldByBlockIndex = new Map<number, CompiledBlockFold>();
  const inlineWidgetsByBlock = new Map<
    number,
    Map<string, CompiledInlineWidget[]>
  >();
  const inlineReplacesByBlock = new Map<
    number,
    Map<string, CompiledInlineReplace[]>
  >();
  const atomicIntervals: CompiledInlineReplace[] = [];
  const decoratedBlockIndices = new Set<number>();
  const markSpansByLeafPath = new Map<string, CompiledMarkSpan[]>();
  const externalDecorationsByLeafPath = new Map<
    string,
    ExternalTextDecoration[]
  >();
  const pendingCrossLeafMarks: Array<{
    readonly attrs?: Readonly<Record<string, string | undefined>>;
    readonly className?: string;
    readonly end: Point;
    readonly key?: string;
    readonly rawAttributes?: Readonly<Record<string, unknown>>;
    readonly start: Point;
  }> = [];
  const visitedLeaves: Array<{
    readonly length: number;
    readonly path: Path;
    readonly pathKey: string;
  }> = [];

  let autoKey = 0;
  const nextAutoKey = (prefix: string) => {
    const id = autoKey;
    autoKey += 1;
    return `${prefix}-${id}`;
  };

  const addMarkSpan = (pathKey: string, span: CompiledMarkSpan) => {
    let list = markSpansByLeafPath.get(pathKey);
    if (!list) {
      list = [];
      markSpansByLeafPath.set(pathKey, list);
    }
    list.push(span);
  };

  const addExternalDecoration = (
    pathKey: string,
    deco: ExternalTextDecoration
  ) => {
    const raw = deco.attributes;
    if (raw && 'data-editor-view-selection' in raw) {
      return;
    }
    let list = externalDecorationsByLeafPath.get(pathKey);
    if (!list) {
      list = [];
      externalDecorationsByLeafPath.set(pathKey, list);
    }
    list.push(deco);
  };

  const extractMarkAttrs = (
    item: StructuralDecorationItem
  ): {
    readonly attrs?: Readonly<Record<string, string | undefined>>;
    readonly className?: string;
  } => {
    const rawAttrs = item.attributes;
    let className: string | undefined;
    let attrs: Record<string, string | undefined> | undefined;
    if (rawAttrs && typeof rawAttrs === 'object') {
      for (const [k, v] of Object.entries(rawAttrs)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === 'className' && typeof v === 'string') {
          if (v.trim()) className = className ? `${className} ${v}` : v;
          continue;
        }
        if (
          typeof v === 'string' ||
          typeof v === 'number' ||
          typeof v === 'boolean'
        ) {
          attrs ??= {};
          attrs[k] = v === true ? 'true' : String(v);
        }
      }
    }
    if (typeof item.className === 'string' && item.className.trim()) {
      className = className ? `${className} ${item.className}` : item.className;
    }
    return { attrs, className };
  };

  const addBlockWidget = (blockIndex: number, widget: CompiledBlockWidget) => {
    const map = widget.side < 0 ? beforeMap : afterMap;
    let list = map.get(blockIndex);
    if (!list) {
      list = [];
      map.set(blockIndex, list);
    }
    list.push(widget);
    decoratedBlockIndices.add(blockIndex);
  };

  const addInlineWidget = (blockIndex: number, w: CompiledInlineWidget) => {
    let byRel = inlineWidgetsByBlock.get(blockIndex);
    if (!byRel) {
      byRel = new Map();
      inlineWidgetsByBlock.set(blockIndex, byRel);
    }
    const relKey = w.path.slice(1).join(',');
    let list = byRel.get(relKey);
    if (!list) {
      list = [];
      byRel.set(relKey, list);
    }
    list.push(w);
    decoratedBlockIndices.add(blockIndex);
  };

  const addInlineReplace = (blockIndex: number, r: CompiledInlineReplace) => {
    let byRel = inlineReplacesByBlock.get(blockIndex);
    if (!byRel) {
      byRel = new Map();
      inlineReplacesByBlock.set(blockIndex, byRel);
    }
    const relKey = r.path.slice(1).join(',');
    let list = byRel.get(relKey);
    if (!list) {
      list = [];
      byRel.set(relKey, list);
    }
    list.push(r);
    atomicIntervals.push(r);
    decoratedBlockIndices.add(blockIndex);
  };

  const visit = (node: Descendant, path: Path) => {
    for (const source of sources) {
      if (typeof source.read !== 'function') continue;
      let items: readonly StructuralDecorationItem[] | void;
      try {
        items = source.read({ editor, entry: [node, path] });
      } catch {
        continue;
      }
      if (!Array.isArray(items) || items.length === 0) continue;
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const { kind } = item;
        if (kind === 'widget' && item.block === true) {
          const atPath = Array.isArray(item.at) ? item.at : path;
          if (atPath.length !== 1 || typeof item.render !== 'function') {
            continue;
          }
          const blockIdx = atPath[0];
          if (blockIdx < 0 || blockIdx >= children.length) continue;
          addBlockWidget(blockIdx, {
            attributes: item.attributes,
            blockIndex: blockIdx,
            key: item.key ?? nextAutoKey('bw'),
            render: item.render,
            side: typeof item.side === 'number' ? item.side : 1,
          });
        } else if (kind === 'replace' && item.block === true) {
          const fromPath = Array.isArray(item.from)
            ? item.from
            : item.range?.anchor?.path;
          const toPath = Array.isArray(item.to)
            ? item.to
            : item.range?.focus?.path;
          if (!fromPath?.length || !toPath?.length) continue;
          const fromIndex = Math.max(0, Math.min(fromPath[0], toPath[0]));
          const toIndex = Math.min(
            children.length - 1,
            Math.max(fromPath[0], toPath[0])
          );
          if (fromIndex > toIndex) continue;
          const fold: CompiledBlockFold = {
            attributes: item.attributes,
            copyPolicy: item.copyPolicy === 'exclude' ? 'exclude' : 'model',
            fromIndex,
            key: item.key ?? nextAutoKey('fold'),
            render: item.render,
            toIndex,
          };
          for (let idx = fromIndex; idx <= toIndex; idx += 1) {
            if (!foldByBlockIndex.has(idx)) {
              foldByBlockIndex.set(idx, fold);
              decoratedBlockIndices.add(idx);
            }
          }
        } else if (kind === 'widget' && !item.block) {
          const atPt =
            item.at && !Array.isArray(item.at) && 'path' in item.at
              ? item.at
              : item.range?.anchor;
          if (
            !atPt ||
            !Array.isArray(atPt.path) ||
            atPt.path.length < 2 ||
            typeof atPt.offset !== 'number' ||
            typeof item.render !== 'function'
          ) {
            continue;
          }
          const blockIdx = atPt.path[0];
          if (blockIdx < 0 || blockIdx >= children.length) continue;
          addInlineWidget(blockIdx, {
            attributes: item.attributes,
            key: item.key ?? nextAutoKey('iw'),
            offset: atPt.offset,
            path: atPt.path,
            render: item.render,
            side: typeof item.side === 'number' ? item.side : 1,
          });
        } else if (kind === 'replace' && !item.block) {
          const { range } = item;
          if (!range?.anchor || !range?.focus) continue;
          const [start, end] =
            comparePoints(range.anchor, range.focus) <= 0
              ? [range.anchor, range.focus]
              : [range.focus, range.anchor];
          if (
            !pathEquals(start.path, end.path) ||
            start.path.length < 2 ||
            end.offset <= start.offset
          ) {
            continue;
          }
          const blockIdx = start.path[0];
          if (blockIdx < 0 || blockIdx >= children.length) continue;
          addInlineReplace(blockIdx, {
            attributes: item.attributes,
            endOffset: end.offset,
            key: item.key ?? nextAutoKey('ir'),
            path: start.path,
            render: item.render,
            startOffset: start.offset,
          });
        } else if (kind === undefined || kind === 'mark') {
          const range =
            item.range ??
            (item.anchor && item.focus
              ? { anchor: item.anchor, focus: item.focus }
              : undefined);
          if (!range?.anchor || !range?.focus) continue;
          const [start, end] =
            comparePoints(range.anchor, range.focus) <= 0
              ? [range.anchor, range.focus]
              : [range.focus, range.anchor];
          if (!Array.isArray(start.path) || !Array.isArray(end.path)) continue;
          const { attrs, className } = extractMarkAttrs(item);
          const hasRawAttrs = Boolean(
            item.attributes &&
            typeof item.attributes === 'object' &&
            Object.keys(item.attributes).length > 0
          );
          if (!attrs && !className && !hasRawAttrs) continue;
          if (pathEquals(start.path, end.path)) {
            if (end.offset > start.offset) {
              const leafKey = start.path.join(',');
              if (attrs || className) {
                addMarkSpan(leafKey, {
                  anchorOffset: start.offset,
                  ...(attrs ? { attrs } : {}),
                  ...(className ? { className } : {}),
                  focusOffset: end.offset,
                });
              }
              const externalAttrs =
                item.className &&
                !(
                  item.attributes &&
                  typeof item.attributes === 'object' &&
                  'className' in item.attributes
                )
                  ? { ...item.attributes, className: item.className }
                  : item.attributes;
              addExternalDecoration(leafKey, {
                ...(externalAttrs ? { attributes: externalAttrs } : {}),
                end: end.offset,
                ...(item.key !== undefined ? { key: item.key } : {}),
                start: start.offset,
              });
            }
          } else {
            pendingCrossLeafMarks.push({
              attrs,
              className,
              end,
              key: item.key,
              rawAttributes: item.attributes,
              start,
            });
          }
        }
      }
    }
    if (isTextNode(node)) {
      visitedLeaves.push({
        length: node.text.length,
        path,
        pathKey: path.join(','),
      });
    } else if (isElementNode(node)) {
      for (let i = 0; i < node.children.length; i += 1) {
        visit(node.children[i], [...path, i]);
      }
    }
  };

  for (let i = 0; i < children.length; i += 1) {
    visit(children[i], [i]);
  }

  for (const mark of pendingCrossLeafMarks) {
    for (const leaf of visitedLeaves) {
      if (
        pathCompare(leaf.path, mark.start.path) < 0 ||
        pathCompare(leaf.path, mark.end.path) > 0
      ) {
        continue;
      }
      const aOff = pathEquals(leaf.path, mark.start.path)
        ? mark.start.offset
        : 0;
      const fOff = pathEquals(leaf.path, mark.end.path)
        ? mark.end.offset
        : leaf.length;
      if (fOff > aOff) {
        if (mark.attrs || mark.className) {
          addMarkSpan(leaf.pathKey, {
            anchorOffset: aOff,
            ...(mark.attrs ? { attrs: mark.attrs } : {}),
            ...(mark.className ? { className: mark.className } : {}),
            focusOffset: fOff,
          });
        }
        const externalMarkAttrs =
          mark.className &&
          !(
            mark.rawAttributes &&
            typeof mark.rawAttributes === 'object' &&
            'className' in mark.rawAttributes
          )
            ? { ...mark.rawAttributes, className: mark.className }
            : mark.rawAttributes;
        addExternalDecoration(leaf.pathKey, {
          ...(externalMarkAttrs ? { attributes: externalMarkAttrs } : {}),
          end: fOff,
          ...(mark.key !== undefined ? { key: mark.key } : {}),
          start: aOff,
        });
      }
    }
  }

  if (
    decoratedBlockIndices.size === 0 &&
    markSpansByLeafPath.size === 0 &&
    externalDecorationsByLeafPath.size === 0
  ) {
    return EMPTY_STRUCTURAL_DECORATIONS;
  }

  let markSignature = '';
  if (markSpansByLeafPath.size > 0) {
    const parts: string[] = [];
    for (const [leafKey, spans] of markSpansByLeafPath) {
      for (const s of spans) {
        const attrSig = s.attrs
          ? Object.entries(s.attrs)
              .map(([k, v]) => `${k}=${v ?? ''}`)
              .join(',')
          : '';
        parts.push(
          `${leafKey}:${s.anchorOffset}-${s.focusOffset}:${s.className ?? ''}:${attrSig}`
        );
      }
    }
    markSignature = parts.join('|');
  }

  const blockBundles = new Map<number, BlockDecorationBundle>();
  for (const blockIndex of decoratedBlockIndices) {
    const beforeWidgets = (beforeMap.get(blockIndex) ?? []).sort(
      (a, b) => a.side - b.side
    );
    const afterWidgets = (afterMap.get(blockIndex) ?? []).sort(
      (a, b) => a.side - b.side
    );
    const fold = foldByBlockIndex.get(blockIndex) ?? null;
    const wMap = inlineWidgetsByBlock.get(blockIndex);
    const rMap = inlineReplacesByBlock.get(blockIndex);
    const inlineByRelPath = new Map<
      string,
      {
        readonly replaces: readonly CompiledInlineReplace[];
        readonly widgets: readonly CompiledInlineWidget[];
      }
    >();
    const allRelKeys = new Set<string>([
      ...(wMap ? wMap.keys() : []),
      ...(rMap ? rMap.keys() : []),
    ]);
    for (const relKey of allRelKeys) {
      const sortedReplaces = [...(rMap?.get(relKey) ?? [])].sort(
        (a, b) => a.startOffset - b.startOffset || a.endOffset - b.endOffset
      );
      const nonOverlapping: CompiledInlineReplace[] = [];
      let cursor = -1;
      for (const rep of sortedReplaces) {
        if (rep.startOffset >= cursor) {
          nonOverlapping.push(rep);
          cursor = rep.endOffset;
        }
      }
      const sortedWidgets = [...(wMap?.get(relKey) ?? [])].sort(
        (a, b) => a.offset - b.offset || a.side - b.side
      );
      inlineByRelPath.set(relKey, {
        replaces: nonOverlapping,
        widgets: sortedWidgets,
      });
    }
    blockBundles.set(blockIndex, {
      afterWidgets,
      beforeWidgets,
      fold,
      hasInline: inlineByRelPath.size > 0,
      inlineByRelPath,
      version,
    });
  }

  return {
    atomicIntervals,
    blockBundles,
    decoratedBlockIndices,
    externalDecorationsByLeafPath,
    foldByBlockIndex,
    hasAny: decoratedBlockIndices.size > 0,
    markSignature,
    markSpansByLeafPath,
    version,
  };
}

function renderDecoratedLeafPieces(
  text: string,
  relPathStr: string,
  replaces: readonly CompiledInlineReplace[],
  widgets: readonly CompiledInlineWidget[]
): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const emitWidgetsAt = (pos: number, sideFilter: 'after' | 'before') => {
    for (const w of widgets) {
      if (w.offset !== pos) continue;
      if (sideFilter === 'before' ? w.side < 0 : w.side >= 0) {
        out.push(
          createElement(
            'span',
            {
              contentEditable: false,
              'data-editor-decoration-key': w.key,
              'data-editor-decoration-offset': w.offset,
              'data-editor-decoration-side': w.side,
              'data-editor-decoration-widget': 'true',
              'data-editor-leaf-rel-path': relPathStr,
              'data-foreign-surface': 'foreign-widget',
              key: `iw-${w.key}`,
              suppressContentEditableWarning: true,
            },
            w.render()
          )
        );
      }
    }
  };

  if (text.length === 0) {
    emitWidgetsAt(0, 'before');
    out.push(
      createElement(
        'span',
        {
          'data-editor-leaf-rel-path': relPathStr,
          'data-editor-leaf-slice': '0:0',
          key: `sl-${relPathStr}-0`,
        },
        createElement('br', { 'data-editor-br': 'true' })
      )
    );
    emitWidgetsAt(0, 'after');
    return out;
  }

  let pos = 0;
  let repIdx = 0;
  while (pos < text.length) {
    emitWidgetsAt(pos, 'before');
    const rep =
      repIdx < replaces.length && replaces[repIdx].startOffset === pos
        ? replaces[repIdx]
        : null;
    if (rep) {
      repIdx += 1;
      out.push(
        createElement(
          'span',
          {
            contentEditable: false,
            'data-editor-decoration-key': rep.key,
            'data-editor-decoration-replace': 'true',
            'data-editor-leaf-rel-path': relPathStr,
            'data-editor-replace-end': rep.endOffset,
            'data-editor-replace-start': rep.startOffset,
            'data-foreign-surface': 'foreign-widget',
            key: `ir-${rep.key}`,
            suppressContentEditableWarning: true,
          },
          rep.render ? rep.render() : null
        )
      );
      pos = Math.min(text.length, rep.endOffset);
      if (pos < text.length) emitWidgetsAt(pos, 'after');
      continue;
    }

    let nextBoundary = text.length;
    if (repIdx < replaces.length && replaces[repIdx].startOffset > pos) {
      nextBoundary = Math.min(nextBoundary, replaces[repIdx].startOffset);
    }
    for (const w of widgets) {
      if (w.offset > pos && w.offset < nextBoundary) {
        nextBoundary = w.offset;
      }
    }
    if (nextBoundary > pos) {
      out.push(
        createElement(
          'span',
          {
            'data-editor-leaf-rel-path': relPathStr,
            'data-editor-leaf-slice': `${pos}:${nextBoundary}`,
            key: `sl-${relPathStr}-${pos}-${nextBoundary}`,
          },
          text.slice(pos, nextBoundary)
        )
      );
      pos = nextBoundary;
      if (pos < text.length) emitWidgetsAt(pos, 'after');
    } else {
      break;
    }
  }
  emitWidgetsAt(text.length, 'before');
  emitWidgetsAt(text.length, 'after');
  return out;
}

function renderBlockWidgetEl(w: CompiledBlockWidget): React.ReactElement {
  return createElement(
    'div',
    {
      ...w.attributes,
      contentEditable: false,
      'data-editor-decoration-block': 'true',
      'data-editor-decoration-key': w.key,
      'data-editor-decoration-side': w.side,
      'data-editor-decoration-widget': 'true',
      'data-foreign-surface': 'foreign-widget',
      key: `bw-${w.key}`,
      suppressContentEditableWarning: true,
    },
    w.render()
  );
}

function DecoratedBlockPortal({
  blockDeco,
  blockIndex,
  editor,
  hole,
  readOnly,
  redrawGen: _redrawGen,
  WidgetComponent,
}: {
  readonly blockDeco: BlockDecorationBundle;
  readonly blockIndex: number;
  readonly editor: Editor;
  readonly hole: WidgetHoleInfo;
  readonly readOnly: boolean;
  readonly redrawGen?: number;
  readonly WidgetComponent: React.ComponentType<WidgetComponentProps<any>>;
}): React.ReactNode {
  const { fold, hasInline } = blockDeco;
  const { contentDOM } = hole;
  const hostEl = hole.container.parentElement;
  const isFoldContinuation = Boolean(fold && blockIndex > fold.fromIndex);
  const detachContent = Boolean(fold || hasInline);

  useLayoutEffect(() => {
    if (!detachContent) return undefined;
    const isDetachableContent = Boolean(
      contentDOM &&
      contentDOM.getAttribute('data-editor-decorated-content') !== 'true'
    );
    const prevParent = isDetachableContent
      ? (contentDOM?.parentNode ?? null)
      : null;
    const prevNext = isDetachableContent
      ? (contentDOM?.nextSibling ?? null)
      : null;
    if (isDetachableContent && contentDOM && prevParent) {
      contentDOM.remove();
    }
    let prevDisplay = '';
    if (hostEl) {
      if (fold) {
        hostEl.setAttribute('data-editor-void', 'true');
        hostEl.setAttribute('contenteditable', 'false');
        if (isFoldContinuation) {
          prevDisplay = hostEl.style.display;
          setElementDisplay(hostEl, 'none');
        }
      } else if (hasInline) {
        hostEl.setAttribute('data-editor-decorated-block', 'true');
      }
    }
    return () => {
      if (hostEl) {
        if (fold) {
          hostEl.removeAttribute('data-editor-void');
          hostEl.removeAttribute('contenteditable');
          if (isFoldContinuation) {
            setElementDisplay(hostEl, prevDisplay);
          }
        } else if (hasInline) {
          hostEl.removeAttribute('data-editor-decorated-block');
        }
      }
      if (contentDOM && prevParent && !contentDOM.parentNode) {
        if (prevNext && prevNext.parentNode === prevParent) {
          prevNext.before(contentDOM);
        } else {
          prevParent.appendChild(contentDOM);
        }
      }
    };
  }, [contentDOM, detachContent, fold, hasInline, hostEl, isFoldContinuation]);

  if (fold) {
    if (isFoldContinuation) return null;
    return createElement(
      Fragment,
      null,
      ...blockDeco.beforeWidgets.map(renderBlockWidgetEl),
      createElement(
        'div',
        {
          ...fold.attributes,
          contentEditable: false,
          'data-editor-decoration-block': 'true',
          'data-editor-decoration-key': fold.key,
          'data-editor-decoration-replace': 'true',
          'data-foreign-surface': 'foreign-widget',
          key: `fold-${fold.key}`,
          suppressContentEditableWarning: true,
        },
        fold.render ? fold.render() : null
      ),
      ...blockDeco.afterWidgets.map(renderBlockWidgetEl)
    );
  }

  if (hasInline) {
    const inlineChildren: React.ReactNode[] = [];
    const renderDescendant = (child: Descendant, relPath: Path) => {
      const relKey = relPath.join(',');
      if (isTextNode(child)) {
        const entry = blockDeco.inlineByRelPath.get(relKey);
        inlineChildren.push(
          ...renderDecoratedLeafPieces(
            child.text,
            relKey,
            entry?.replaces ?? [],
            entry?.widgets ?? []
          )
        );
      } else if (isElementNode(child)) {
        for (let j = 0; j < child.children.length; j += 1) {
          renderDescendant(child.children[j], [...relPath, j]);
        }
      }
    };
    for (let i = 0; i < hole.node.children.length; i += 1) {
      renderDescendant(hole.node.children[i], [i]);
    }
    return createElement(
      Fragment,
      null,
      ...blockDeco.beforeWidgets.map(renderBlockWidgetEl),
      createElement(
        'div',
        {
          className:
            hole.node.type === 'paragraph' ? 'editor-paragraph' : undefined,
          contentEditable: readOnly ? 'false' : undefined,
          'data-editor-decorated-content': 'true',
          'data-widget-content': 'true',
          suppressContentEditableWarning: true,
        },
        ...inlineChildren
      ),
      ...blockDeco.afterWidgets.map(renderBlockWidgetEl)
    );
  }

  return createElement(
    Fragment,
    null,
    ...blockDeco.beforeWidgets.map(renderBlockWidgetEl),
    createElement(WidgetComponent, {
      contentDOM: hole.contentDOM,
      editor,
      node: hole.node,
      nodeKey: hole.key,
    }),
    ...blockDeco.afterWidgets.map(renderBlockWidgetEl)
  );
}

function adaptUnknownElementComponent(
  renderUnknownElement: (props: any) => React.ReactNode,
  root: string | undefined
): React.ComponentType<WidgetComponentProps<any>> {
  const UnknownElementWidget: React.ComponentType<
    WidgetComponentProps<any>
  > = ({ contentDOM, editor, node, nodeKey }) => {
    const portalContainer = useContext(PortalContainerContext);
    const path = editor.read.nodes.path(node, root) ??
      editor.read.nodes.path(nodeKey, root) ?? [0];
    let inline = false;
    if (path.length > 1) {
      const parent = editor.read.node(path.slice(0, -1), root);
      if (parent && isElementNode(parent) && parent.children.some(isTextNode)) {
        inline = true;
      }
    }

    useLayoutEffect(() => {
      const hostEl =
        portalContainer?.parentElement ??
        (contentDOM?.closest?.('[data-widget-key]') as HTMLElement | null) ??
        null;
      const prevContentDisplay = contentDOM?.style.display ?? '';
      if (contentDOM) {
        setElementDisplay(contentDOM, 'none');
        contentDOM.setAttribute('contenteditable', 'false');
        contentDOM.setAttribute('aria-hidden', 'true');
      }
      const prevHostDisplay = hostEl?.style.display ?? '';
      const prevPortalDisplay = portalContainer?.style.display ?? '';
      if (hostEl) {
        hostEl.setAttribute('contenteditable', 'false');
        hostEl.setAttribute('data-editor-void', 'true');
        if (inline) setElementDisplay(hostEl, 'inline');
      }
      if (portalContainer && inline) {
        setElementDisplay(portalContainer, 'inline');
      }
      return () => {
        if (contentDOM) {
          setElementDisplay(contentDOM, prevContentDisplay);
          contentDOM.removeAttribute('aria-hidden');
        }
        if (hostEl) {
          hostEl.removeAttribute('contenteditable');
          hostEl.removeAttribute('data-editor-void');
          if (inline) setElementDisplay(hostEl, prevHostDisplay);
        }
        if (portalContainer && inline) {
          setElementDisplay(portalContainer, prevPortalDisplay);
        }
      };
    }, [contentDOM, inline, portalContainer]);

    const attributes: Record<string, unknown> = {
      contentEditable: false,
      ...(inline ? { 'data-editor-inline': true } : {}),
      'data-editor-node': 'element',
      'data-editor-node-key': String(nodeKey),
      'data-editor-void': 'true',
      'data-node-key': String(nodeKey),
      'data-node-type': node.type,
      'data-unknown-element': node.type,
    };

    return createElement(
      ElementContext.Provider,
      { value: { element: node, nodeKey, path, root } },
      createElement(
        Fragment,
        null,
        renderUnknownElement({
          attributes,
          children: null,
          element: node,
          inline,
        })
      )
    );
  };
  return UnknownElementWidget;
}

function isSetContentRootSlot(
  editor: Editor,
  ownerType: string,
  slotName: string
): boolean {
  const isSlotSet = (cr: unknown): boolean => {
    if (!cr || typeof cr !== 'object' || Array.isArray(cr)) return false;
    const slotSpec = (cr as Record<string, unknown>)[slotName];
    if (!slotSpec || typeof slotSpec !== 'object') return false;
    const { structure } = slotSpec as { readonly structure?: unknown };
    return Boolean(
      structure &&
      typeof structure === 'object' &&
      (structure as { readonly kind?: unknown }).kind === 'set'
    );
  };
  const elDef = editor.kit.schema.element(ownerType);
  if (isSlotSet(elDef?.contentRoots)) return true;
  if (isSlotSet(editor.kit.schema.getElementContentRoots?.(ownerType))) {
    return true;
  }
  for (const entry of editor.kit.pluginsOrdered) {
    const rawSchema = entry.handle.spec.schema as
      | {
          readonly elements?: Record<
            string,
            { readonly contentRoots?: unknown }
          >;
        }
      | undefined;
    if (
      rawSchema?.elements &&
      Object.hasOwn(rawSchema.elements, ownerType) &&
      isSlotSet(rawSchema.elements[ownerType]?.contentRoots)
    ) {
      return true;
    }
  }
  return false;
}

interface ContentRootSlotOptions {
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

interface ProjectedViewSelectionOwner {
  readonly childRoot: string;
  readonly ownerPath: Path;
  readonly ownerRoot: string;
  readonly slot?: string;
}

interface ProjectedViewSelectionEndpoint {
  readonly owner?: ProjectedViewSelectionOwner;
  readonly point: Point;
}

interface ProjectedViewSelection {
  readonly anchor: ProjectedViewSelectionEndpoint;
  readonly focus: ProjectedViewSelectionEndpoint;
  readonly preferredX?: number;
  readonly segments: { readonly backward: boolean };
  readonly viewportBacked?: boolean;
}

interface ViewSelectionBusEntry {
  readonly listeners: Set<() => void>;
  value: unknown;
}

function getViewSelectionBus(): WeakMap<Editor, ViewSelectionBusEntry> {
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

function compareProjectedEndpoints(
  a: ProjectedViewSelectionEndpoint,
  b: ProjectedViewSelectionEndpoint
): number {
  const aOuterIdx = a.owner
    ? (a.owner.ownerPath[0] ?? 0)
    : (a.point.path[0] ?? 0);
  const bOuterIdx = b.owner
    ? (b.owner.ownerPath[0] ?? 0)
    : (b.point.path[0] ?? 0);
  if (aOuterIdx !== bOuterIdx) return aOuterIdx < bOuterIdx ? -1 : 1;
  if (Boolean(a.owner) !== Boolean(b.owner)) {
    return a.owner ? 1 : -1;
  }
  if (a.owner && b.owner) {
    const ownerPathCmp = pathCompare(a.owner.ownerPath, b.owner.ownerPath);
    if (ownerPathCmp !== 0) return ownerPathCmp;
  }
  return comparePoints(a.point, b.point);
}

function getEditorScopedRoot(editor: Editor): string | undefined {
  const root = EDITOR_INTERNALS.get(editor)?.getViewFlags().root;
  return root && root !== 'main' ? root : undefined;
}

function resolveEditorForRoot(
  editor: Editor,
  targetRoot: string | undefined
): Editor {
  const normTarget = targetRoot === 'main' ? undefined : targetRoot;
  const scopedRoot = getEditorScopedRoot(editor);
  if (scopedRoot !== undefined && scopedRoot !== normTarget) {
    return unwrapModelEditorForRootFocus(editor);
  }
  return editor;
}

function resolveMultiRootEditor(editor: Editor): Editor {
  return getEditorScopedRoot(editor) !== undefined
    ? unwrapModelEditorForRootFocus(editor)
    : editor;
}

function getModelOwnedSelectAllRoot(editor: Editor): string | null {
  const model = unwrapModelEditorForRootFocus(editor);
  return (
    (
      model as unknown as {
        readonly __modelOwnedSelectAllRoot?: string | null;
      }
    ).__modelOwnedSelectAllRoot ?? null
  );
}

function setModelOwnedSelectAllRoot(editor: Editor, next: string | null): void {
  const model = unwrapModelEditorForRootFocus(editor);
  (
    model as unknown as {
      __modelOwnedSelectAllRoot?: string | null;
    }
  ).__modelOwnedSelectAllRoot = next;
}

function setProjectedViewSelectionMarker(editor: Editor, next: unknown): void {
  const model = unwrapModelEditorForRootFocus(editor);
  (
    model as unknown as {
      __projectedViewSelection?: unknown;
    }
  ).__projectedViewSelection = next;
  if (editor !== model) {
    (
      editor as unknown as {
        __projectedViewSelection?: unknown;
      }
    ).__projectedViewSelection = next;
  }
  const mountedViews = MOUNTED_ROOT_VIEWS.get(model);
  if (mountedViews) {
    for (const view of mountedViews.values()) {
      if (view !== model) {
        (
          view as unknown as {
            __projectedViewSelection?: unknown;
          }
        ).__projectedViewSelection = next;
      }
    }
  }
}

function readProjectedViewSelection(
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
          backward: compareProjectedEndpoints(rec.anchor, rec.focus) > 0,
        },
      };
    }
  }
  return null;
}

function writeProjectedViewSelection(
  editor: Editor,
  next: ProjectedViewSelection | null
): void {
  const model = unwrapModelEditorForRootFocus(editor);
  const bus = getViewSelectionBus();
  let entry = bus.get(model);
  if (!entry) {
    entry = { listeners: new Set(), value: null };
    bus.set(model, entry);
  }
  entry.value = next;
  setProjectedViewSelectionMarker(editor, next);
  for (const listener of entry.listeners) {
    try {
      listener();
    } catch {
      // isolate view selection listener errors
    }
  }
}

function subscribeProjectedViewSelection(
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

const MOUNTED_ROOT_EDITABLES = new WeakMap<
  Editor,
  Map<string, Set<HTMLElement>>
>();
const MOUNTED_ROOT_VIEWS = new WeakMap<Editor, Map<string, Editor>>();
const MOUNTED_ROOT_VIEWPORTS = new WeakMap<
  Editor,
  Map<string, () => ContentRootViewport | undefined>
>();
const NESTED_ROOT_VIEWS_CACHE = new WeakMap<Editor, Map<string, Editor>>();
const MOUNTED_ROOT_LISTENERS = new WeakMap<Editor, Set<() => void>>();
const ROOT_FOCUS_LISTENERS = new WeakMap<Editor, Set<() => void>>();
const NODE_SELECTION_FOCUS_BY_EDITABLE = new WeakMap<
  HTMLElement,
  () => HTMLElement | null
>();

function unwrapModelEditorForRootFocus(editor: Editor): Editor {
  let cur = editor;
  for (let depth = 0; depth < 16; depth += 1) {
    const parent = EDITOR_INTERNALS.get(cur)?.parentEditor;
    if (!parent || parent === cur) break;
    cur = parent;
  }
  return cur;
}

function resolveNodeSelectionFocusElement(
  spec: PlateViewProps['nodeSelectionFocus']
): HTMLElement | null {
  if (!spec) return null;
  if ('current' in spec) return spec.current;
  return spec;
}

function notifyRootFocusListeners(editor: Editor): void {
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

const KEEP_SELECTION_VISIBLE_ATTR = 'data-editor-keep-selection-visible';

interface InactiveSelectionStore {
  readonly getSnapshot: () => boolean;
  readonly hasSelection: () => boolean;
  readonly setVisible: (visible: boolean) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

interface InactiveSelectionCoordinator {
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

const DOCUMENT_TO_INACTIVE_SEL_COORDINATOR = new WeakMap<
  Document,
  InactiveSelectionCoordinator
>();

function getFlatTreeParentForClip(el: Element): Element | null {
  if (el.assignedSlot) return el.assignedSlot;
  if (el.parentElement) return el.parentElement;
  const root = el.getRootNode();
  if (root && root.nodeType === 11 && 'host' in root) {
    return (root as ShadowRoot).host;
  }
  return null;
}

function keepsSelectionVisibleTarget(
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

function createInactiveSelectionStore(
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

function getInactiveSelectionCoordinator(
  doc: Document
): InactiveSelectionCoordinator {
  const existing = DOCUMENT_TO_INACTIVE_SEL_COORDINATOR.get(doc);
  if (existing) return existing;

  let activeStore: InactiveSelectionStore | null = null;
  let pendingStore: InactiveSelectionStore | null = null;
  let lastStore: InactiveSelectionStore | null = null;
  let pendingFocusOutVersion = 0;
  let pressingMarkedControl = false;
  let pressingEditable: Element | null = null;
  let deferredEditableClearTimer: ReturnType<typeof setTimeout> | null = null;
  let registrations = 0;

  const isTransientBlurTarget = (target: EventTarget | null) =>
    target === null || target === doc.body || target === doc.documentElement;
  const cancelPendingFocusOut = () => {
    pendingFocusOutVersion += 1;
  };
  const cancelDeferredEditableClear = () => {
    if (deferredEditableClearTimer !== null) {
      clearTimeout(deferredEditableClearTimer);
      deferredEditableClearTimer = null;
    }
    pressingEditable = null;
  };
  const keepsAfterBlur = (relatedTarget: EventTarget | null) =>
    keepsSelectionVisibleTarget(relatedTarget) ||
    (isTransientBlurTarget(relatedTarget) && pressingMarkedControl);
  const clear = () => {
    cancelPendingFocusOut();
    const store = activeStore;
    activeStore = null;
    pendingStore = null;
    lastStore = null;
    store?.setVisible(false);
  };
  const flushDeferredEditableClear = () => {
    const wasPressing = pressingEditable !== null;
    cancelDeferredEditableClear();
    if (wasPressing && !pressingMarkedControl) {
      clear();
    }
  };
  const activate = (store: InactiveSelectionStore) => {
    cancelPendingFocusOut();
    const prev = activeStore;
    activeStore = store;
    pendingStore = null;
    lastStore = store;
    if (prev !== store) prev?.setVisible(false);
    store.setVisible(true);
  };
  const defer = (store: InactiveSelectionStore) => {
    cancelPendingFocusOut();
    const prev = activeStore;
    activeStore = null;
    pendingStore = store;
    lastStore = store;
    prev?.setVisible(false);
    if (prev !== store) store.setVisible(false);
  };
  const onFocusIn = (event: FocusEvent) => {
    const path = event.composedPath();
    if (!path.some(keepsSelectionVisibleTarget)) {
      if (pressingEditable && path.includes(pressingEditable)) {
        return;
      }
      cancelDeferredEditableClear();
      if (
        pressingMarkedControl ||
        event.target === doc.body ||
        event.target === doc.documentElement
      ) {
        const store = activeStore ?? pendingStore;
        if (store) {
          defer(store);
          return;
        }
      }
      clear();
      return;
    }
    if (pendingStore) activate(pendingStore);
    else if (activeStore) activate(activeStore);
    else if (lastStore?.hasSelection()) activate(lastStore);
    else cancelPendingFocusOut();
  };
  const onFocusOut = (event: FocusEvent) => {
    if (keepsAfterBlur(event.relatedTarget)) return;
    if (pressingEditable) return;
    const store = activeStore;
    if (!store) return;
    if (!isTransientBlurTarget(event.relatedTarget)) {
      defer(store);
      return;
    }
    const targetEl = event.target instanceof HTMLElement ? event.target : null;
    const targetHidden = Boolean(
      targetEl &&
      (!targetEl.isConnected ||
        doc.defaultView?.getComputedStyle?.(targetEl)?.visibility === 'hidden')
    );
    pendingFocusOutVersion += 1;
    const version = pendingFocusOutVersion;
    const checkActive = (allowFrameRetry: boolean) => {
      if (pendingFocusOutVersion !== version) return;
      const active = doc.activeElement;
      if (keepsSelectionVisibleTarget(active)) return;
      if (allowFrameRetry && isTransientBlurTarget(active)) {
        const win = doc.defaultView;
        if (win && typeof win.requestAnimationFrame === 'function') {
          win.requestAnimationFrame(() => checkActive(false));
        } else {
          setTimeout(() => checkActive(false), 0);
        }
        return;
      }
      if (activeStore === store) defer(store);
    };
    queueMicrotask(() => checkActive(!targetHidden));
  };
  const onPointerDown = (event: PointerEvent) => {
    pressingMarkedControl = false;
    if (!event.isPrimary || event.button !== 0) return;
    const path = event.composedPath();
    if (path.some(keepsSelectionVisibleTarget)) {
      pressingMarkedControl = true;
      return;
    }
    const editable = path.find(
      (target): target is Element =>
        target instanceof Node &&
        target.nodeType === 1 &&
        (target as Element).hasAttribute('contenteditable')
    );
    if (
      editable?.getAttribute('contenteditable') === 'false' &&
      !editable.hasAttribute('data-editor')
    ) {
      return;
    }
    if (editable && editable.getAttribute('contenteditable') !== 'false') {
      cancelDeferredEditableClear();
      pressingEditable = editable;
      deferredEditableClearTimer = setTimeout(flushDeferredEditableClear, 0);
      return;
    }
    cancelDeferredEditableClear();
    clear();
  };
  const onPointerEnd = () => {
    pressingMarkedControl = false;
    if (pressingEditable) {
      flushDeferredEditableClear();
    }
  };
  const onWindowBlur = () => {
    cancelDeferredEditableClear();
    clear();
  };

  const coordinator: InactiveSelectionCoordinator = {
    register(store) {
      if (registrations === 0) {
        doc.addEventListener('pointerdown', onPointerDown, true);
        doc.addEventListener('pointerup', onPointerEnd, true);
        doc.addEventListener('pointercancel', onPointerEnd, true);
        doc.addEventListener('focusin', onFocusIn, true);
        doc.addEventListener('focusout', onFocusOut, true);
        doc.defaultView?.addEventListener('blur', onWindowBlur);
      }
      registrations += 1;
      let registered = true;
      return () => {
        if (!registered) return;
        registered = false;
        registrations -= 1;
        if (lastStore === store) lastStore = null;
        if (activeStore === store || pendingStore === store) clear();
        if (registrations === 0) {
          cancelDeferredEditableClear();
          doc.removeEventListener('pointerdown', onPointerDown, true);
          doc.removeEventListener('pointerup', onPointerEnd, true);
          doc.removeEventListener('pointercancel', onPointerEnd, true);
          doc.removeEventListener('focusin', onFocusIn, true);
          doc.removeEventListener('focusout', onFocusOut, true);
          doc.defaultView?.removeEventListener('blur', onWindowBlur);
          DOCUMENT_TO_INACTIVE_SEL_COORDINATOR.delete(doc);
        }
      };
    },
    resolveBlur(store, relatedTarget) {
      if (keepsAfterBlur(relatedTarget)) {
        if (activeStore && activeStore !== store) return;
        activate(store);
        return;
      }
      if (pressingEditable) return;
      defer(store);
    },
    setVisible(store, visible) {
      if (!visible) {
        if (pressingEditable) {
          return;
        }
        if (pressingMarkedControl) {
          if (activeStore === store) {
            defer(store);
          }
          return;
        }
        if (activeStore === store) {
          cancelPendingFocusOut();
          activeStore = null;
        }
        if (pendingStore === store) pendingStore = null;
        store.setVisible(false);
        return;
      }
      activate(store);
    },
  };
  DOCUMENT_TO_INACTIVE_SEL_COORDINATOR.set(doc, coordinator);
  return coordinator;
}

interface OverlayBoxRect {
  readonly bottom: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly width: number;
}

const PV_CLIPPING_OVERFLOW_RE = /^(auto|clip|hidden|overlay|scroll)$/;
const PV_POSITIONED_RE = /^(absolute|fixed|relative|sticky)$/;
const PV_CONTAIN_RE = /\b(content|layout|paint|strict)\b/;
const PV_WILL_CHANGE_RE = /\b(filter|perspective|transform)\b/;

function computeEditableOverlayClipRect(
  editable: HTMLElement
): OverlayBoxRect | null {
  const doc = editable.ownerDocument;
  const win = doc.defaultView;
  if (!win || typeof win.getComputedStyle !== 'function') return null;

  const isCssSet = (v: string | undefined) => Boolean(v && v !== 'none');
  const isContaining = (s: CSSStyleDeclaration) =>
    isCssSet(s.transform) ||
    isCssSet(s.perspective) ||
    isCssSet(s.filter) ||
    isCssSet(s.getPropertyValue('backdrop-filter')) ||
    PV_CONTAIN_RE.test(s.contain ?? '') ||
    PV_WILL_CHANGE_RE.test(s.willChange ?? '');
  const clipsAxes = (s: CSSStyleDeclaration) => {
    const ok = s.display !== 'contents' && s.display !== 'inline';
    return {
      x: ok && PV_CLIPPING_OVERFLOW_RE.test(s.overflowX || s.overflow || ''),
      y: ok && PV_CLIPPING_OVERFLOW_RE.test(s.overflowY || s.overflow || ''),
    };
  };

  const ownStyle = win.getComputedStyle(editable);
  if (ownStyle.display === 'none') return null;
  let { position } = ownStyle;
  const boxes: Array<{
    readonly el: Element;
    readonly x: boolean;
    readonly y: boolean;
  }> = [];
  const ownAxes = clipsAxes(ownStyle);
  if (ownAxes.x || ownAxes.y) boxes.push({ el: editable, ...ownAxes });

  let parent = getFlatTreeParentForClip(editable);
  while (parent && parent !== doc.body && parent !== doc.documentElement) {
    const next = getFlatTreeParentForClip(parent);
    const style = win.getComputedStyle(parent);
    if (style.display === 'none') return null;
    const escapes =
      (position === 'fixed' ||
        (position === 'absolute' && !PV_POSITIONED_RE.test(style.position))) &&
      !isContaining(style);
    if (!escapes) {
      const axes = clipsAxes(style);
      if (axes.x || axes.y) boxes.push({ el: parent, ...axes });
      ({ position } = style);
    }
    parent = next;
  }

  const docEl = doc.documentElement;
  let left = 0;
  let top = 0;
  let right = docEl.clientWidth || win.innerWidth;
  let bottom = docEl.clientHeight || win.innerHeight;
  for (const box of boxes) {
    const clip = box.el.getBoundingClientRect();
    const htmlEl = box.el as HTMLElement;
    const scaleX = htmlEl.offsetWidth ? clip.width / htmlEl.offsetWidth : 1;
    const scaleY = htmlEl.offsetHeight ? clip.height / htmlEl.offsetHeight : 1;
    if (box.x) {
      const clipLeft = clip.left + box.el.clientLeft * scaleX;
      left = Math.max(left, clipLeft);
      right = Math.min(right, clipLeft + box.el.clientWidth * scaleX);
    }
    if (box.y) {
      const clipTop = clip.top + box.el.clientTop * scaleY;
      top = Math.max(top, clipTop);
      bottom = Math.min(bottom, clipTop + box.el.clientHeight * scaleY);
    }
  }
  if (right <= left || bottom <= top) return null;
  return {
    bottom,
    height: bottom - top,
    left,
    right,
    top,
    width: right - left,
  };
}

function isRectVisibleInClip(
  rect: OverlayBoxRect,
  clip: OverlayBoxRect
): boolean {
  if (clip.bottom <= clip.top || clip.right <= clip.left) return false;
  const outY =
    rect.top === rect.bottom
      ? rect.top < clip.top || rect.top > clip.bottom
      : rect.bottom <= clip.top || rect.top >= clip.bottom;
  const outX =
    rect.left === rect.right
      ? rect.left < clip.left || rect.left > clip.right
      : rect.right <= clip.left || rect.left >= clip.right;
  return !outY && !outX;
}

function clipOverlayPath(
  origin: { readonly left: number; readonly top: number },
  area: OverlayBoxRect
): string {
  return `inset(${area.top - origin.top}px calc(100% - ${area.right - origin.left}px) calc(100% - ${area.bottom - origin.top}px) ${area.left - origin.left}px)`;
}

function InactiveSelectionOverlay({
  editable,
  editor,
  root,
}: {
  readonly editable: HTMLElement;
  readonly editor: Editor;
  readonly root: string | undefined;
}): React.ReactElement | null {
  const portalHost = useMemo(() => {
    const host = editable.ownerDocument.createElement('span');
    host.setAttribute('aria-hidden', 'true');
    host.setAttribute('contenteditable', 'false');
    host.setAttribute('data-editor-inactive-selection-host', 'true');
    host.setAttribute('data-editor-root-chrome-ignore', 'true');
    host.style.display = 'contents';
    return host;
  }, [editable]);
  const [state, setState] = useState<{
    readonly clipRect: OverlayBoxRect;
    readonly collapsed: boolean;
    readonly rects: readonly OverlayBoxRect[];
  } | null>(null);

  useLayoutEffect(() => {
    editable.appendChild(portalHost);
    return () => {
      portalHost.remove();
    };
  }, [editable, portalHost]);

  useLayoutEffect(() => {
    const normRoot = root === 'main' ? undefined : root;
    const measure = () => {
      if (!editable.isConnected) {
        setState(null);
        return;
      }
      const sel = editor.read.selection();
      if (!sel || sel.kind !== 'text') {
        setState(null);
        return;
      }
      const selRoot = sel.root === 'main' ? undefined : sel.root;
      if (selRoot !== normRoot) {
        setState(null);
        return;
      }
      const clipRect = computeEditableOverlayClipRect(editable);
      if (!clipRect) {
        setState(null);
        return;
      }
      const handle = MOUNTED_HANDLE_BY_EDITABLE.get(editable);
      const slotView = {
        getBlockElement: (idx: number) =>
          handle
            ? handle.getBlockElement(idx)
            : ((editable.children[idx] as HTMLElement | undefined) ?? null),
      } as unknown as MountedBlockSlotView;
      const getBlock = (idx: number) => editor.read.blockAt(idx, normRoot);
      const cmp = comparePoints(sel.anchor, sel.focus);
      const collapsed = cmp === 0;
      const startPt = cmp <= 0 ? sel.anchor : sel.focus;
      const endPt = cmp <= 0 ? sel.focus : sel.anchor;
      const aDom = toDOMPoint(slotView, startPt, null, getBlock);
      const fDom = collapsed
        ? aDom
        : toDOMPoint(slotView, endPt, null, getBlock);
      if (
        !aDom ||
        !fDom ||
        !aDom[0].isConnected ||
        !fDom[0].isConnected ||
        !editable.contains(aDom[0]) ||
        !editable.contains(fDom[0])
      ) {
        setState(null);
        return;
      }
      const doc = editable.ownerDocument;
      const range = doc.createRange();
      try {
        range.setStart(aDom[0], aDom[1]);
        range.setEnd(fDom[0], fDom[1]);
      } catch {
        setState(null);
        return;
      }
      const rawRects: OverlayBoxRect[] = [];
      if (collapsed) {
        const raw =
          Array.from(range.getClientRects()).find(
            (r) => r.height > 0 || r.width > 0
          ) ?? range.getBoundingClientRect();
        if (raw && (raw.height > 0 || raw.width > 0)) {
          const box: OverlayBoxRect = {
            bottom: raw.bottom,
            height: raw.height,
            left: raw.left,
            right: raw.right,
            top: raw.top,
            width: raw.width,
          };
          if (isRectVisibleInClip(box, clipRect)) {
            rawRects.push(box);
          }
        } else {
          const hostEl =
            aDom[0].nodeType === 1
              ? (aDom[0] as HTMLElement)
              : aDom[0].parentElement;
          const hostRect = hostEl?.getBoundingClientRect();
          if (hostRect && hostRect.height > 0) {
            const box: OverlayBoxRect = {
              bottom: hostRect.bottom,
              height: hostRect.height,
              left: hostRect.left,
              right: hostRect.left,
              top: hostRect.top,
              width: 0,
            };
            if (isRectVisibleInClip(box, clipRect)) {
              rawRects.push(box);
            }
          }
        }
      } else {
        const list = Array.from(range.getClientRects()).filter(
          (r) => r.width > 0 && r.height > 0
        );
        const source =
          list.length > 0
            ? list
            : (() => {
                const br = range.getBoundingClientRect();
                return br.width > 0 && br.height > 0 ? [br] : [];
              })();
        for (const r of source) {
          const box: OverlayBoxRect = {
            bottom: r.bottom,
            height: r.height,
            left: r.left,
            right: r.right,
            top: r.top,
            width: r.width,
          };
          if (isRectVisibleInClip(box, clipRect)) {
            rawRects.push(box);
          }
        }
      }
      setState(
        rawRects.length > 0 ? { clipRect, collapsed, rects: rawRects } : null
      );
    };

    measure();
    const doc = editable.ownerDocument;
    const win = doc.defaultView;
    const unsub = editor.subscribe(() => measure());
    const onScrollOrResize = () => measure();
    doc.addEventListener('scroll', onScrollOrResize, {
      capture: true,
      passive: true,
    });
    win?.addEventListener('resize', onScrollOrResize, { passive: true });
    let ro: ResizeObserver | null = null;
    if (win && typeof win.ResizeObserver === 'function') {
      ro = new win.ResizeObserver(onScrollOrResize);
      let anc: Element | null = editable;
      while (anc) {
        ro.observe(anc);
        if (anc === doc.documentElement) break;
        anc = getFlatTreeParentForClip(anc);
      }
    }
    return () => {
      unsub();
      doc.removeEventListener('scroll', onScrollOrResize, true);
      win?.removeEventListener('resize', onScrollOrResize);
      ro?.disconnect();
    };
  }, [editable, editor, root]);

  if (!portalHost || !state || state.rects.length === 0) return null;

  if (!state.collapsed) {
    // Expanded inactive selections are rendered as text leaf decorations so
    // `[data-editor-inactive-selection]` carries the exact selected text.
    return null;
  }

  const rect = state.rects[0];
  return createPortal(
    React.createElement('span', {
      'aria-hidden': 'true',
      contentEditable: false,
      'data-editor-inactive-selection-caret': '',
      'data-editor-root-chrome-ignore': 'true',
      style: {
        clipPath: clipOverlayPath(rect, state.clipRect),
        height: Math.max(rect.height, 1),
        left: rect.left,
        pointerEvents: 'none',
        position: 'fixed',
        top: rect.top,
      },
    }),
    portalHost,
    'inactive-selection-caret'
  );
}
const MOUNTED_HANDLE_BY_EDITABLE = new WeakMap<
  HTMLElement,
  MountedEditorHandle
>();
const LAST_FOCUSED_ROOT_EDITABLE = new WeakMap<
  Editor,
  { readonly editable: HTMLElement; readonly rootKey: string }
>();
let LAST_FOCUSED_MODEL_EDITOR: Editor | null = null;
const LAST_FOCUSED_MODEL_EDITOR_LISTENERS = new Set<() => void>();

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
const LAST_FOCUSED_EDITABLE_BY_ROOT = new WeakMap<
  Editor,
  Map<string, HTMLElement>
>();
interface PendingFocusRestoreRequest {
  readonly ownerPath?: readonly number[];
  readonly ownerRoot?: string;
  readonly rootKey: string;
  readonly slot?: string;
  readonly targetEl: HTMLElement | null;
}
const PENDING_HISTORY_FOCUS_RESTORE = new WeakMap<
  Editor,
  PendingFocusRestoreRequest
>();
const SAVED_ROOT_SELECTIONS = new WeakMap<Editor, Map<string, Selection>>();

interface FocusedContentRootCopyRecord {
  readonly childRoot?: string;
  readonly ownerPath?: readonly number[];
  readonly ownerRoot?: string;
  readonly slot?: string;
}

function getFocusedContentRootCopy(
  editor: Editor
): FocusedContentRootCopyRecord | null | undefined {
  const model = unwrapModelEditorForRootFocus(editor);
  const fromModel = (
    model as unknown as {
      readonly __focusedContentRootCopy?: FocusedContentRootCopyRecord | null;
    }
  ).__focusedContentRootCopy;
  if (fromModel !== undefined) return fromModel;
  return (
    editor as unknown as {
      readonly __focusedContentRootCopy?: FocusedContentRootCopyRecord | null;
    }
  ).__focusedContentRootCopy;
}

function recordFocusedContentRootCopy(
  editor: Editor,
  rootKey: string,
  editable: HTMLElement
): void {
  const model = unwrapModelEditorForRootFocus(editor);
  let byRoot = LAST_FOCUSED_EDITABLE_BY_ROOT.get(model);
  if (!byRoot) {
    byRoot = new Map();
    LAST_FOCUSED_EDITABLE_BY_ROOT.set(model, byRoot);
  }
  byRoot.set(rootKey, editable);
  const holder = editor as unknown as {
    __focusedContentRootCopy?: FocusedContentRootCopyRecord | null;
  };
  const modelHolder = model as unknown as {
    __focusedContentRootCopy?: FocusedContentRootCopyRecord | null;
  };
  if (rootKey === 'main') {
    holder.__focusedContentRootCopy = null;
    modelHolder.__focusedContentRootCopy = null;
    return;
  }
  const identity = findChildRootOwnerInEditor(model, rootKey, editable);
  const record = identity
    ? {
        childRoot: identity.childRoot,
        ownerPath: identity.ownerPath,
        ownerRoot: identity.ownerRoot,
        ...(identity.slot ? { slot: identity.slot } : {}),
      }
    : null;
  holder.__focusedContentRootCopy = record;
  modelHolder.__focusedContentRootCopy = record;
}

function getPreferredMountedRootEditable(
  editor: Editor,
  rootKey: string,
  owner?: {
    readonly ownerPath?: readonly number[];
    readonly ownerRoot?: string;
    readonly slot?: string;
  } | null
): HTMLElement | null {
  const model = unwrapModelEditorForRootFocus(editor);
  const byRoot = LAST_FOCUSED_EDITABLE_BY_ROOT.get(model)?.get(rootKey);
  if (
    byRoot &&
    byRoot.isConnected &&
    (byRoot.getAttribute('data-editor-root') ?? 'main') === rootKey
  ) {
    if (!owner?.ownerPath || owner.ownerPath.length === 0) {
      return byRoot;
    }
    const ident = readEditableOwnerIdentity(editor, byRoot, rootKey);
    if (
      ident &&
      ident.ownerRoot === (owner.ownerRoot ?? 'main') &&
      pathEquals(ident.ownerPath, owner.ownerPath)
    ) {
      return byRoot;
    }
  }
  return getMountedRootEditable(
    editor,
    rootKey,
    owner
      ? {
          ownerPath: owner.ownerPath ? [...owner.ownerPath] : undefined,
          ownerRoot: owner.ownerRoot,
          slot: owner.slot,
        }
      : null
  );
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
  recordFocusedContentRootCopy(model, rootKey, editable);
  setLastFocusedModelEditor(model);
}

export function getLastFocusedRootEditable(
  editor: Editor
): { readonly editable: HTMLElement; readonly rootKey: string } | null {
  const model = unwrapModelEditorForRootFocus(editor);
  const rec =
    LAST_FOCUSED_ROOT_EDITABLE.get(model) ??
    LAST_FOCUSED_ROOT_EDITABLE.get(editor);
  if (rec && rec.editable.isConnected) return rec;
  const map =
    MOUNTED_ROOT_EDITABLES.get(model) ?? MOUNTED_ROOT_EDITABLES.get(editor);
  if (!map) return null;
  for (const [rootKey, set] of map) {
    for (const el of set) {
      if (!el.isConnected) continue;
      const active = el.ownerDocument?.activeElement;
      if (active && (active === el || el.contains(active))) {
        return { editable: el, rootKey };
      }
    }
  }
  return null;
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

export function getSavedRootSelection(
  editor: Editor,
  rootKey: string
): Selection | null {
  const model = unwrapModelEditorForRootFocus(editor);
  return SAVED_ROOT_SELECTIONS.get(model)?.get(rootKey) ?? null;
}

export function getRootBoundaryPoint(
  editor: Editor,
  rootKey: string,
  edge: 'end' | 'start'
): Point | null {
  const normRoot = rootKey === 'main' ? undefined : rootKey;
  const targetEditor = resolveEditorForRoot(editor, normRoot);
  const children = targetEditor.read.children(normRoot);
  if (children.length === 0) return null;
  if (edge === 'start') {
    const firstPath = findFirstLeafPath(children, []);
    return firstPath ? { offset: 0, path: firstPath } : null;
  }
  return findLastLeafPoint(children, []);
}

function clampPointToRoot(
  editor: Editor,
  normRoot: string | undefined,
  pt: Point
): Point | null {
  const targetEditor = resolveEditorForRoot(editor, normRoot);
  const node = targetEditor.read.node(pt.path, normRoot);
  if (!node || !isTextNode(node)) return null;
  const offset = Math.max(0, Math.min(pt.offset, node.text.length));
  return { offset, path: pt.path };
}

export function clampSelectionToRoot(
  editor: Editor,
  rootKey: string,
  sel: Selection | null
): Selection | null {
  if (!sel || sel.kind !== 'text') return null;
  const normRoot = rootKey === 'main' ? undefined : rootKey;
  const anchor = clampPointToRoot(editor, normRoot, sel.anchor);
  const focus = clampPointToRoot(editor, normRoot, sel.focus);
  if (!anchor || !focus) return null;
  return {
    anchor,
    focus,
    kind: 'text',
    ...(normRoot !== undefined ? { root: normRoot } : {}),
  };
}

export function resolveLineEdgePointInEditable(
  editor: Editor,
  rootKey: string,
  editable: HTMLElement,
  clientX: number,
  clientY: number
): Point | null {
  const normRoot = rootKey === 'main' ? undefined : rootKey;
  const doc = editable.ownerDocument;
  type TextLineEntry = {
    readonly firstRect: DOMRect;
    readonly lastRect: DOMRect;
    readonly rect: DOMRect;
    readonly textNode: globalThis.Text;
  };
  const entries: TextLineEntry[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      const textNode = node as globalThis.Text;
      if (textNode.data.length === 0) return;
      const range = doc.createRange();
      range.selectNodeContents(textNode);
      const rects = Array.from(range.getClientRects()).filter(
        (r) => r.height > 0 || r.width > 0
      );
      if (rects.length === 0) return;
      const firstRect = rects[0];
      const lastRect = rects.at(-1) ?? firstRect;
      for (const rect of rects) {
        entries.push({ firstRect, lastRect, rect, textNode });
      }
      return;
    }
    if (node.nodeType === 1) {
      const el = node as HTMLElement;
      if (
        el !== editable &&
        (el.getAttribute('data-editor') === 'true' ||
          el.hasAttribute('data-foreign-surface') ||
          el.hasAttribute('data-editor-view-selection'))
      ) {
        return;
      }
      for (const ch of Array.from(el.childNodes)) walk(ch);
    }
  };
  walk(editable);

  const targetEditor = resolveEditorForRoot(editor, normRoot);
  const getBlock = (idx: number) => targetEditor.read.blockAt(idx, normRoot);

  if (entries.length === 0) {
    const rect = editable.getBoundingClientRect();
    return getRootBoundaryPoint(
      editor,
      rootKey,
      clientX <= rect.left + rect.width / 2 ? 'start' : 'end'
    );
  }

  let bestDist = Infinity;
  let bestMidY = 0;
  for (const e of entries) {
    const dist =
      clientY < e.rect.top
        ? e.rect.top - clientY
        : clientY > e.rect.bottom
          ? clientY - e.rect.bottom
          : 0;
    if (dist < bestDist) {
      bestDist = dist;
      bestMidY = (e.rect.top + e.rect.bottom) / 2;
    }
  }

  const lineEntries = entries.filter(
    (e) => bestMidY >= e.rect.top - 4 && bestMidY <= e.rect.bottom + 4
  );
  const candidates = lineEntries.length > 0 ? lineEntries : [entries[0]];
  let leftmost = candidates[0];
  let rightmost = candidates[0];
  for (const e of candidates) {
    if (e.rect.left < leftmost.rect.left) leftmost = e;
    if (e.rect.right > rightmost.rect.right) rightmost = e;
  }

  let domNode: Node | null = null;
  let domOffset = 0;

  if (clientX <= leftmost.rect.left) {
    domNode = leftmost.textNode;
    if (leftmost.rect === leftmost.firstRect) {
      domOffset = 0;
    } else {
      domOffset = 0;
      const len = leftmost.textNode.data.length;
      const range = doc.createRange();
      for (let i = 0; i < len; i += 1) {
        range.setStart(leftmost.textNode, i);
        range.setEnd(leftmost.textNode, i + 1);
        const r = range.getBoundingClientRect();
        const mid = (r.top + r.bottom) / 2;
        if (mid >= leftmost.rect.top - 2 && mid <= leftmost.rect.bottom + 2) {
          domOffset = i;
          break;
        }
      }
    }
  } else if (clientX >= rightmost.rect.right) {
    domNode = rightmost.textNode;
    if (rightmost.rect === rightmost.lastRect) {
      domOffset = rightmost.textNode.data.length;
    } else {
      domOffset = rightmost.textNode.data.length;
      const len = rightmost.textNode.data.length;
      const range = doc.createRange();
      for (let i = len - 1; i >= 0; i -= 1) {
        range.setStart(rightmost.textNode, i);
        range.setEnd(rightmost.textNode, i + 1);
        const r = range.getBoundingClientRect();
        const mid = (r.top + r.bottom) / 2;
        if (mid >= rightmost.rect.top - 2 && mid <= rightmost.rect.bottom + 2) {
          domOffset = i + 1;
          break;
        }
      }
    }
  } else {
    const extDoc = doc as Document & {
      caretPositionFromPoint?: (
        x: number,
        y: number
      ) => { offset: number; offsetNode: Node } | null;
    };
    const pos = extDoc.caretPositionFromPoint?.(clientX, bestMidY) ?? null;
    if (pos?.offsetNode && editable.contains(pos.offsetNode)) {
      domNode = pos.offsetNode;
      domOffset = pos.offset;
    } else {
      const caretRangeFromPointFn = readLegacyCaretRangeFromPoint(doc);
      const r = caretRangeFromPointFn?.call(doc, clientX, bestMidY) ?? null;
      if (r?.startContainer && editable.contains(r.startContainer)) {
        domNode = r.startContainer;
        domOffset = r.startOffset;
      }
    }
  }

  if (domNode && editable.contains(domNode)) {
    const pt = fromDOMPoint(editable, getBlock, domNode, domOffset);
    if (pt) return pt;
  }
  return getRootBoundaryPoint(
    editor,
    rootKey,
    clientX <= leftmost.rect.left ? 'start' : 'end'
  );
}

export function writeSelectionToMountedEditable(
  editor: Editor,
  rootKey: string,
  editable: HTMLElement,
  sel: Selection | null
): boolean {
  if (!sel || sel.kind !== 'text' || !editable.isConnected) return false;
  const selRoot = sel.root ?? 'main';
  if (selRoot !== rootKey) return false;
  const normRoot = rootKey === 'main' ? undefined : rootKey;
  const targetEditor = resolveEditorForRoot(editor, normRoot);
  const domSel = getDocumentSelection(editable.ownerDocument);
  if (!domSel) return false;
  const handle = MOUNTED_HANDLE_BY_EDITABLE.get(editable);
  const modelSel = targetEditor.read.selection();
  const matchesModel = Boolean(
    modelSel &&
    modelSel.kind === 'text' &&
    (modelSel.root ?? 'main') === selRoot &&
    pathEquals(modelSel.anchor.path, sel.anchor.path) &&
    modelSel.anchor.offset === sel.anchor.offset &&
    pathEquals(modelSel.focus.path, sel.focus.path) &&
    modelSel.focus.offset === sel.focus.offset
  );
  const handleSync = handle?.syncSelectionToDOM;
  const activeProjectedVs = readProjectedViewSelection(targetEditor);
  const bypassSyncForCollapsedProjected = Boolean(
    activeProjectedVs &&
    compareProjectedEndpoints(
      activeProjectedVs.anchor,
      activeProjectedVs.focus
    ) === 0
  );
  if (
    typeof handleSync === 'function' &&
    !bypassSyncForCollapsedProjected &&
    !(editable as HTMLElement & { __edVirtualHideSuppress?: boolean })
      .__edVirtualHideSuppress
  ) {
    handleSync(undefined, true, matchesModel ? undefined : sel);
    return true;
  }
  if (
    matchesModel &&
    !bypassSyncForCollapsedProjected &&
    !(editable as HTMLElement & { __edVirtualHideSuppress?: boolean })
      .__edVirtualHideSuppress
  ) {
    const mountedView = getMountedViewsForEditor(targetEditor).find(
      (entry) => entry.editable === editable
    );
    if (mountedView && typeof mountedView.syncSelectionToDOM === 'function') {
      (
        mountedView.syncSelectionToDOM as (
          track?: undefined,
          forceResetRanges?: boolean
        ) => void
      )(undefined, true);
      return true;
    }
  }
  const slotView = {
    getBlockElement: (idx: number) =>
      handle
        ? handle.getBlockElement(idx)
        : ((editable.children[idx] as HTMLElement | undefined) ?? null),
  } as unknown as MountedBlockSlotView;
  const getBlock = (idx: number) => targetEditor.read.blockAt(idx, normRoot);
  const aDom = toDOMPoint(slotView, sel.anchor, null, getBlock);
  const fDom = toDOMPoint(slotView, sel.focus, null, getBlock);
  if (
    !aDom ||
    !fDom ||
    !aDom[0].isConnected ||
    !fDom[0].isConnected ||
    !editable.contains(aDom[0]) ||
    !editable.contains(fDom[0])
  ) {
    return false;
  }
  try {
    const wrote = writeEditableDOMSelection(
      editable,
      aDom[0],
      aDom[1],
      fDom[0],
      fDom[1],
      {
        backward: comparePoints(sel.anchor, sel.focus) > 0,
        foreignSurfaces: handle?.foreignSurfaces,
        resetRanges: true,
      }
    );
    if (wrote) return true;
    writeDOMSelectionPoints(domSel, aDom[0], aDom[1], fDom[0], fDom[1], {
      backward: comparePoints(sel.anchor, sel.focus) > 0,
      doc: editable.ownerDocument,
    });
    return true;
  } catch {
    return false;
  }
}

interface VirtualHideSuppressState {
  activeDepth: number;
  clearEarly: (() => void) | null;
  prev: boolean | undefined;
  timer: ReturnType<typeof globalThis.setTimeout> | null;
  token: number;
}

const VIRTUAL_HIDE_SUPPRESS_STATES = new WeakMap<
  HTMLElement,
  VirtualHideSuppressState
>();

const cancelPendingVirtualHideClear = (
  state: VirtualHideSuppressState
): void => {
  if (state.timer !== null) {
    globalThis.clearTimeout(state.timer);
    state.timer = null;
  }
  if (state.clearEarly) {
    state.clearEarly();
    state.clearEarly = null;
  }
};

export function acquireVirtualHideSuppress(
  elements: readonly HTMLElement[],
  deferMs = 80
): () => void {
  const entries: Array<{
    el: HTMLElement & { __edVirtualHideSuppress?: boolean };
    state: VirtualHideSuppressState;
  }> = [];
  for (const rawEl of elements) {
    const el = rawEl as HTMLElement & { __edVirtualHideSuppress?: boolean };
    let state = VIRTUAL_HIDE_SUPPRESS_STATES.get(el);
    if (!state) {
      state = {
        activeDepth: 0,
        clearEarly: null,
        prev: el.__edVirtualHideSuppress,
        timer: null,
        token: 0,
      };
      VIRTUAL_HIDE_SUPPRESS_STATES.set(el, state);
    } else {
      cancelPendingVirtualHideClear(state);
    }
    state.activeDepth += 1;
    state.token += 1;
    el.__edVirtualHideSuppress = true;
    entries.push({ el, state });
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const { el, state } of entries) {
      state.activeDepth -= 1;
      if (state.activeDepth > 0) continue;
      state.token += 1;
      const myToken = state.token;
      const finish = () => {
        if (state.token !== myToken) return;
        cancelPendingVirtualHideClear(state);
        el.__edVirtualHideSuppress = state.prev;
        VIRTUAL_HIDE_SUPPRESS_STATES.delete(el);
      };
      const onEarlyInteract = () => finish();
      el.addEventListener('keydown', onEarlyInteract, {
        capture: true,
        once: true,
      });
      el.addEventListener('pointerdown', onEarlyInteract, {
        capture: true,
        once: true,
      });
      state.clearEarly = () => {
        el.removeEventListener('keydown', onEarlyInteract, true);
        el.removeEventListener('pointerdown', onEarlyInteract, true);
      };
      state.timer = globalThis.setTimeout(finish, deferMs);
    }
  };
}

function commitTouchesRoot(commit: Commit, targetRootKey: string): boolean {
  for (const step of commit.steps) {
    if (step.kind === 'setSelection' || step.kind === 'setMeta') {
      continue;
    }
    const stepRec = step as unknown as {
      readonly name?: string;
      readonly root?: string;
    };
    const rawRoot = stepRec.root ?? stepRec.name;
    const stepRoot =
      typeof rawRoot === 'string' && rawRoot.length > 0 ? rawRoot : 'main';
    if (stepRoot === targetRootKey) return true;
  }
  return false;
}

function isOwnFocusedEditable(editableEl: HTMLElement): boolean {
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

function notifyMountedRoots(editor: Editor): void {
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
  const model = unwrapModelEditorForRootFocus(editor);
  return MOUNTED_ROOT_VIEWS.get(model)?.get(rootKey) ?? null;
}

function getMountedRootViewport(
  editor: Editor,
  rootKey: string
): ContentRootViewport | undefined {
  const model = unwrapModelEditorForRootFocus(editor);
  return MOUNTED_ROOT_VIEWPORTS.get(model)?.get(rootKey)?.();
}

function getOrCreateNestedRootView(editor: Editor, rootKey: string): Editor {
  let cache = NESTED_ROOT_VIEWS_CACHE.get(editor);
  if (!cache) {
    cache = new Map();
    NESTED_ROOT_VIEWS_CACHE.set(editor, cache);
  }
  let view = cache.get(rootKey);
  if (!view) {
    view = createCoreEditorView(editor, { root: rootKey });
    cache.set(rootKey, view);
  } else {
    reviveEditorView(view);
  }
  return view;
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

function registerMountedRootEditable(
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
  if (editor !== model) {
    let viewMap = MOUNTED_ROOT_VIEWS.get(model);
    if (!viewMap) {
      viewMap = new Map();
      MOUNTED_ROOT_VIEWS.set(model, viewMap);
    }
    viewMap.set(rootKey, editor);
    if (editor !== model) {
      const modelProjected = (
        model as unknown as { readonly __projectedViewSelection?: unknown }
      ).__projectedViewSelection;
      if (modelProjected != null) {
        (
          editor as unknown as { __projectedViewSelection?: unknown }
        ).__projectedViewSelection = modelProjected;
      }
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
    const cur = map?.get(rootKey);
    if (cur?.delete(el)) {
      if (cur.size === 0) {
        map?.delete(rootKey);
        if (MOUNTED_ROOT_VIEWS.get(model)?.get(rootKey) === editor) {
          MOUNTED_ROOT_VIEWS.get(model)?.delete(rootKey);
        }
      }
      notifyMountedRoots(model);
    }
  };
}

function elementReferencesChildRoot(
  node: Descendant | null | undefined,
  targetChildRoot: string
): string | null {
  if (!node || !isElementNode(node)) return null;
  const rec = node as Record<string, unknown>;
  for (const field of ['childRoots', 'contentRoots'] as const) {
    const map = rec[field];
    if (map && typeof map === 'object' && !Array.isArray(map)) {
      for (const [slot, val] of Object.entries(
        map as Record<string, unknown>
      )) {
        if (val === targetChildRoot) return slot;
      }
    }
  }
  if (rec.childRoot === targetChildRoot) return 'default';
  return null;
}

function readEditableOwnerIdentity(
  editor: Editor,
  el: HTMLElement | null | undefined,
  childRoot: string
): ProjectedViewSelectionOwner | null {
  if (!el) return null;
  const wrapper = el.closest('[data-editor-content-root-owner-root]');
  const ownerRoot =
    el.getAttribute('data-editor-owner-root') ??
    wrapper?.getAttribute('data-editor-content-root-owner-root') ??
    'main';
  const slot =
    el.getAttribute('data-editor-owner-slot') ??
    wrapper?.getAttribute('data-editor-content-root-slot') ??
    undefined;
  const ownerRootNorm = ownerRoot === 'main' ? undefined : ownerRoot;

  // Prefer live model path via the enclosing owner element's node key so edits
  // above a synced block never leave stale copy coordinates.
  const ownerNodeEl = el.parentElement?.closest(
    '[data-editor-node-key], [data-widget-key]'
  );
  const ownerNodeKey =
    ownerNodeEl?.getAttribute('data-editor-node-key') ??
    ownerNodeEl?.getAttribute('data-widget-key');
  if (ownerNodeKey) {
    const ownerEditor = resolveEditorForRoot(editor, ownerRootNorm);
    const livePath = ownerEditor.read.nodes.path(ownerNodeKey, ownerRootNorm);
    if (livePath) {
      const liveNode = ownerEditor.read.node(livePath, ownerRootNorm);
      const matchedSlot = elementReferencesChildRoot(liveNode, childRoot);
      if (matchedSlot !== null) {
        return {
          childRoot,
          ownerPath: livePath,
          ownerRoot,
          ...((slot ?? matchedSlot) ? { slot: slot ?? matchedSlot } : {}),
        };
      }
    }
  }

  const rawPath =
    el.getAttribute('data-editor-owner-path') ??
    el
      .closest('[data-editor-content-root-owner-path]')
      ?.getAttribute('data-editor-content-root-owner-path');
  if (!rawPath) return null;
  const ownerPath = rawPath
    .split(',')
    .map((part) => Number.parseInt(part, 10))
    .filter((n) => Number.isInteger(n));
  if (ownerPath.length === 0) return null;
  return {
    childRoot,
    ownerPath,
    ownerRoot,
    ...(slot ? { slot } : {}),
  };
}

export function getMountedRootEditable(
  editor: Editor,
  rootKey: string,
  owner?: {
    readonly ownerPath?: Path;
    readonly ownerRoot?: string;
    readonly slot?: string;
  } | null
): HTMLElement | null {
  const model = unwrapModelEditorForRootFocus(editor);
  const set =
    MOUNTED_ROOT_EDITABLES.get(model)?.get(rootKey) ??
    MOUNTED_ROOT_EDITABLES.get(editor)?.get(rootKey);
  if (!set || set.size === 0) return null;
  const targetOwnerRoot = owner?.ownerRoot ?? 'main';
  if (owner?.ownerPath && owner.ownerPath.length > 0) {
    for (const el of set) {
      if (!el.isConnected) continue;
      const ident = readEditableOwnerIdentity(editor, el, rootKey);
      if (
        ident &&
        ident.ownerRoot === targetOwnerRoot &&
        pathEquals(ident.ownerPath, owner.ownerPath) &&
        (!owner.slot || !ident.slot || ident.slot === owner.slot)
      ) {
        return el;
      }
    }
  }
  let firstConnected: HTMLElement | null = null;
  let last: HTMLElement | null = null;
  for (const el of set) {
    last = el;
    if (!el.isConnected) continue;
    const active = el.ownerDocument?.activeElement;
    if (active && (active === el || el.contains(active))) {
      return el;
    }
    if (!firstConnected) firstConnected = el;
  }
  return firstConnected ?? last;
}

function getFirstChildRootOfElement(node: Descendant): string | null {
  if (!isElementNode(node)) return null;
  const rec = node as Record<string, unknown>;
  for (const field of ['childRoots', 'contentRoots'] as const) {
    const map = rec[field];
    if (map && typeof map === 'object' && !Array.isArray(map)) {
      for (const val of Object.values(map as Record<string, unknown>)) {
        if (typeof val === 'string' && val.length > 0) return val;
      }
    }
  }
  return typeof rec.childRoot === 'string' && rec.childRoot.length > 0
    ? rec.childRoot
    : null;
}

function findChildRootOwnerInEditor(
  editor: Editor,
  targetChildRoot: string,
  editableEl?: HTMLElement | null
): ProjectedViewSelectionOwner | null {
  if (editableEl) {
    const fromDom = readEditableOwnerIdentity(
      editor,
      editableEl,
      targetChildRoot
    );
    if (fromDom) return fromDom;
  }
  const docVal = resolveMultiRootEditor(editor).read.value();
  const scan = (
    nodes: readonly Descendant[],
    ownerRoot: string,
    prefix: Path = []
  ): ProjectedViewSelectionOwner | null => {
    for (let i = 0; i < nodes.length; i += 1) {
      const n = nodes[i];
      if (!isElementNode(n)) continue;
      const p = [...prefix, i];
      const matchedSlot = elementReferencesChildRoot(n, targetChildRoot);
      if (matchedSlot !== null) {
        return {
          childRoot: targetChildRoot,
          ownerPath: p,
          ownerRoot,
          slot: matchedSlot,
        };
      }
      if (n.children.length > 0) {
        const hit = scan(n.children, ownerRoot, p);
        if (hit) return hit;
      }
    }
    return null;
  };
  const inMain = scan(docVal.children, 'main');
  if (inMain) return inMain;
  if (docVal.roots) {
    for (const [rKey, rNodes] of Object.entries(docVal.roots)) {
      if (!Array.isArray(rNodes)) continue;
      const hit = scan(rNodes, rKey);
      if (hit) return hit;
    }
  }
  return null;
}

function collectBlockTextClientRects(blockEl: HTMLElement): DOMRect[] {
  const doc = blockEl.ownerDocument;
  const rects: DOMRect[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      const textNode = node as globalThis.Text;
      if (textNode.data.length === 0) return;
      const range = doc.createRange();
      range.selectNodeContents(textNode);
      for (const r of Array.from(range.getClientRects())) {
        if (r.height > 0 || r.width > 0) rects.push(r);
      }
      return;
    }
    if (node.nodeType === 1) {
      const el = node as HTMLElement;
      if (
        el.getAttribute('data-editor') === 'true' ||
        el.hasAttribute('data-foreign-surface')
      ) {
        return;
      }
      for (const ch of Array.from(el.childNodes)) walk(ch);
    }
  };
  walk(blockEl);
  return rects;
}

function getCollapsedCaretClientRect(doc: Document): DOMRect | null {
  const sel = doc.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  if (sel.focusNode) {
    try {
      let focusNode: Node = sel.focusNode;
      let { focusOffset } = sel;
      if (focusNode.nodeType === 1) {
        const elNode = focusNode as Element;
        const childCount = elNode.childNodes.length;
        const childIdx =
          focusOffset < childCount ? focusOffset : Math.max(0, childCount - 1);
        const child = elNode.childNodes[childIdx] ?? null;
        if (child) {
          const walker = doc.createTreeWalker(child, NodeFilter.SHOW_TEXT);
          let resolved: globalThis.Text | null =
            child.nodeType === 3
              ? (child as globalThis.Text)
              : (walker.nextNode() as globalThis.Text | null);
          if (focusOffset >= childCount && child.nodeType !== 3) {
            let lastText = resolved;
            let next = walker.nextNode();
            while (next) {
              lastText = next as globalThis.Text;
              next = walker.nextNode();
            }
            resolved = lastText;
          }
          if (resolved) {
            focusNode = resolved;
            focusOffset = focusOffset >= childCount ? resolved.data.length : 0;
          }
        }
      }
      const focusRange = doc.createRange();
      focusRange.setStart(focusNode, focusOffset);
      focusRange.collapse(true);
      const focusRects = focusRange.getClientRects();
      if (
        focusRects.length > 0 &&
        (focusRects[0].height > 0 || focusRects[0].width > 0)
      ) {
        return focusRects[0];
      }
      const focusRect = focusRange.getBoundingClientRect();
      if (focusRect.height > 0 || focusRect.width > 0) {
        return focusRect;
      }
    } catch {
      // fall back to active range
    }
  }
  const range = readDOMSelectionRange(sel);
  if (!range) return null;
  const rects = range.getClientRects();
  if (rects.length > 0) {
    const isForward =
      !sel.isCollapsed &&
      sel.anchorNode === range.startContainer &&
      sel.anchorOffset === range.startOffset;
    const picked = isForward ? rects.item(rects.length - 1) : rects.item(0);
    if (picked && (picked.height > 0 || picked.width > 0)) {
      return picked;
    }
  }
  const rect = range.getBoundingClientRect();
  return rect.height > 0 || rect.width > 0 ? rect : null;
}

function isCaretOnBlockVerticalBoundary(
  blockEl: HTMLElement | null,
  caretRect: DOMRect | null,
  isBottom: boolean
): boolean {
  if (!blockEl || !caretRect) return true;
  const rects = collectBlockTextClientRects(blockEl);
  if (rects.length === 0) return true;
  let minTop = Infinity;
  let maxBottom = -Infinity;
  for (const r of rects) {
    if (r.top < minTop) minTop = r.top;
    if (r.bottom > maxBottom) maxBottom = r.bottom;
  }
  if (!Number.isFinite(minTop) || !Number.isFinite(maxBottom)) return true;
  return isBottom
    ? caretRect.bottom >= maxBottom - 4
    : caretRect.top <= minTop + 4;
}

function resolvePointAtVisualColumn(
  targetEditable: HTMLElement,
  editor: Editor,
  targetRoot: string | undefined,
  blockIdx: number,
  targetX: number,
  fromBottom: boolean
): Point | null {
  const doc = targetEditable.ownerDocument;
  const blockEl = targetEditable.children[blockIdx] as HTMLElement | undefined;
  const normRoot = targetRoot === 'main' ? undefined : targetRoot;
  const targetEditor = resolveEditorForRoot(editor, normRoot);
  const fallback = (): Point | null => {
    const block = targetEditor.read.blockAt(blockIdx, normRoot);
    if (!block) return null;
    if (fromBottom) {
      return isElementNode(block)
        ? findLastLeafPoint(block.children, [blockIdx])
        : { offset: block.text.length, path: [blockIdx] };
    }
    const p = findFirstLeafPath(
      isElementNode(block) ? block.children : [block],
      [blockIdx]
    );
    return p ? { offset: 0, path: p } : null;
  };
  if (!blockEl) return fallback();
  const rects = collectBlockTextClientRects(blockEl);
  if (rects.length === 0) return fallback();
  let boundaryVal = fromBottom ? -Infinity : Infinity;
  for (const r of rects) {
    boundaryVal = fromBottom
      ? Math.max(boundaryVal, r.bottom)
      : Math.min(boundaryVal, r.top);
  }
  const lineRects = rects.filter((r) =>
    fromBottom
      ? Math.abs(r.bottom - boundaryVal) <= 6
      : Math.abs(r.top - boundaryVal) <= 6
  );
  if (lineRects.length === 0) return fallback();
  let lineLeft = Infinity;
  let lineRight = -Infinity;
  let lineTop = Infinity;
  let lineBottom = -Infinity;
  for (const r of lineRects) {
    if (r.left < lineLeft) lineLeft = r.left;
    if (r.right > lineRight) lineRight = r.right;
    if (r.top < lineTop) lineTop = r.top;
    if (r.bottom > lineBottom) lineBottom = r.bottom;
  }
  const clampedX = Math.max(lineLeft + 1, Math.min(targetX, lineRight - 1));
  const targetY = (lineTop + lineBottom) / 2;
  let domNode: Node | null = null;
  let domOffset = 0;
  const docAny = doc as Document & {
    readonly caretPositionFromPoint?: (
      x: number,
      y: number
    ) => { readonly offset: number; readonly offsetNode: Node } | null;
  };
  const caretRangeFromPointFn = readLegacyCaretRangeFromPoint(doc);
  if (caretRangeFromPointFn) {
    const r = caretRangeFromPointFn.call(doc, clampedX, targetY);
    if (r) {
      domNode = r.startContainer;
      domOffset = r.startOffset;
    }
  } else if (typeof docAny.caretPositionFromPoint === 'function') {
    const pos = docAny.caretPositionFromPoint(clampedX, targetY);
    if (pos) {
      domNode = pos.offsetNode;
      domOffset = pos.offset;
    }
  }
  if (domNode && targetEditable.contains(domNode)) {
    const pt = fromDOMPoint(
      targetEditable,
      (idx) => targetEditor.read.blockAt(idx, normRoot),
      domNode,
      domOffset,
      blockIdx
    );
    if (pt && pt.path[0] === blockIdx) {
      return pt;
    }
  }
  return fallback();
}

function dispatchNestedPluginEvent(
  editor: Editor,
  handlerName: string,
  ev: Event
): boolean {
  const plugins = editor.kit?.pluginsOrdered;
  if (!plugins || plugins.length === 0) return false;
  let propagationStopped = false;
  const capturedCurrentTarget = ev.currentTarget;
  const synth = new Proxy(ev, {
    get(target, prop) {
      switch (prop) {
        case 'currentTarget': {
          return target.currentTarget ?? capturedCurrentTarget;
        }
        case 'isDefaultPrevented': {
          return () => target.defaultPrevented;
        }
        case 'isPropagationStopped': {
          return () => propagationStopped;
        }
        case 'nativeEvent': {
          return target;
        }
        case 'persist': {
          return () => {};
        }
        case 'preventDefault': {
          return () => {
            // native-override: forward synthetic event preventDefault call from plugin handler to native event
            target.preventDefault();
          };
        }
        case 'stopPropagation': {
          return () => {
            propagationStopped = true;
            target.stopPropagation();
          };
        }
        default: {
          const value = Reflect.get(target, prop, target);
          return typeof value === 'function' ? value.bind(target) : value;
        }
      }
    },
  });
  const wasDefaultPrevented = ev.defaultPrevented;
  const collectHandlers = (
    map: Readonly<Record<string, unknown>> | undefined,
    out: Array<
      (ctx: {
        readonly api: unknown;
        readonly editor: Editor;
        readonly event: Event;
      }) => unknown
    >,
    seen: Set<unknown>
  ) => {
    const raw = map?.[handlerName];
    if (typeof raw === 'function') {
      if (!seen.has(raw)) {
        seen.add(raw);
        out.push(
          raw as (ctx: {
            readonly api: unknown;
            readonly editor: Editor;
            readonly event: Event;
          }) => unknown
        );
      }
    } else if (Array.isArray(raw)) {
      for (const item of raw) {
        if (typeof item === 'function' && !seen.has(item)) {
          seen.add(item);
          out.push(
            item as (ctx: {
              readonly api: unknown;
              readonly editor: Editor;
              readonly event: Event;
            }) => unknown
          );
        }
      }
    }
  };
  for (const entry of plugins) {
    const handlers: Array<
      (ctx: {
        readonly api: unknown;
        readonly editor: Editor;
        readonly event: Event;
      }) => unknown
    > = [];
    const seen = new Set<unknown>();
    collectHandlers(
      (
        entry.options as Readonly<{
          on?: Readonly<Record<string, unknown>>;
        }>
      )?.on,
      handlers,
      seen
    );
    let handleCursor:
      | {
          readonly base?: unknown;
          readonly spec?: {
            readonly on?: Readonly<Record<string, unknown>>;
          };
        }
      | undefined = entry.handle as {
      readonly base?: unknown;
      readonly spec?: { readonly on?: Readonly<Record<string, unknown>> };
    };
    const visitedHandles = new Set<unknown>();
    while (handleCursor && !visitedHandles.has(handleCursor)) {
      visitedHandles.add(handleCursor);
      collectHandlers(handleCursor.spec?.on, handlers, seen);
      handleCursor =
        handleCursor.base && typeof handleCursor.base === 'object'
          ? handleCursor.base
          : undefined;
    }
    if (handlers.length === 0) continue;
    const pluginApi = editor.plugin(entry.handle).api;
    for (const fn of handlers) {
      const res = fn({
        api: pluginApi,
        editor,
        event: synth,
      });
      if (res === true) {
        // native-override: plugin handler returned true to claim event and cancel default browser behavior
        ev.preventDefault();
        if (
          handlerName === 'keyDown' &&
          (ev as KeyboardEvent).key === 'Escape'
        ) {
          ev.stopPropagation();
        }
        return true;
      }
      if (propagationStopped) return true;
      if (!wasDefaultPrevented && ev.defaultPrevented) return true;
    }
  }
  return false;
}

function NestedContentRootSlot({
  attrs,
  editor,
  inheritedRenderers,
  ownerPath,
  ownerRoot,
  rootKey,
  rootOpts,
  slotName,
}: {
  readonly attrs: Record<string, string | undefined>;
  readonly editor: Editor;
  readonly inheritedRenderers: PlateViewRenderersContextValue;
  readonly ownerPath?: Path;
  readonly ownerRoot?: string;
  readonly rootKey: string;
  readonly rootOpts?: ContentRootSlotOptions;
  readonly slotName: string;
}): React.ReactElement {
  const rootView = useMemo(
    () => getOrCreateNestedRootView(editor, rootKey),
    [editor, rootKey]
  );
  const editableRef = useRef<HTMLDivElement | null>(null);
  const [mountSeq, setMountSeq] = useState(0);
  const handleMounted = useCallback((h: MountedEditorHandle | null) => {
    if (h) setMountSeq((n) => n + 1);
  }, []);

  useEffect(() => {
    const el = editableRef.current;
    if (!el) return undefined;
    const isOwnedTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof Node)) return true;
      let cur: HTMLElement | null =
        target instanceof HTMLElement ? target : target.parentElement;
      while (cur && cur !== el) {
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
    };
    const onKeyDownCapture: EventListener = (ev) => {
      if (ev.defaultPrevented || !isOwnedTarget(ev.target)) return;
      dispatchNestedPluginEvent(rootView, 'keyDown', ev);
    };
    const onMouseDownCapture: EventListener = (ev) => {
      if (!isOwnedTarget(ev.target)) return;
      dispatchNestedPluginEvent(rootView, 'mouseDownCapture', ev);
    };
    const onClick: EventListener = (ev) => {
      if (!isOwnedTarget(ev.target)) return;
      dispatchNestedPluginEvent(rootView, 'click', ev);
    };
    const onMouseMove: EventListener = (ev) => {
      if (!isOwnedTarget(ev.target)) return;
      dispatchNestedPluginEvent(rootView, 'mouseMove', ev);
    };
    const onMouseLeave: EventListener = (ev) => {
      if (!isOwnedTarget(ev.target)) return;
      dispatchNestedPluginEvent(rootView, 'mouseLeave', ev);
    };
    el.addEventListener('keydown', onKeyDownCapture, true);
    el.addEventListener('mousedown', onMouseDownCapture, true);
    el.addEventListener('click', onClick);
    el.addEventListener('mousemove', onMouseMove);
    el.addEventListener('mouseleave', onMouseLeave);
    return () => {
      el.removeEventListener('keydown', onKeyDownCapture, true);
      el.removeEventListener('mousedown', onMouseDownCapture, true);
      el.removeEventListener('click', onClick);
      el.removeEventListener('mousemove', onMouseMove);
      el.removeEventListener('mouseleave', onMouseLeave);
    };
  }, [mountSeq, rootView]);

  const viewEl = React.createElement(
    EditorContext.Provider,
    { value: rootView },
    React.createElement(PlateView, {
      attributes: Object.keys(attrs).length > 0 ? attrs : undefined,
      autoFocus: rootOpts?.autoFocus,
      className: rootOpts?.className,
      editableRef,
      isNestedContentRoot: true,
      key: `root-${slotName}`,
      nodeSelectionFocus: rootOpts?.nodeSelectionFocus,
      onMounted: handleMounted,
      placeholder: rootOpts?.placeholder,
      readOnly: rootOpts?.readOnly,
      renderElement: inheritedRenderers.renderElement,
      renderLeaf: inheritedRenderers.renderLeaf,
      renderPlaceholder: inheritedRenderers.renderPlaceholder,
      renderText: inheritedRenderers.renderText,
      renderUnknownElement: inheritedRenderers.renderUnknownElement,
      renderVoid: inheritedRenderers.renderVoid,
      root: rootKey,
      tabIndex: rootOpts?.tabIndex,
      viewport: rootOpts?.viewport,
      widgets: inheritedRenderers.widgets,
    })
  );
  return React.createElement(
    'div',
    {
      contentEditable: false,
      'data-editor-content-root-key': rootKey,
      ...(ownerPath
        ? { 'data-editor-content-root-owner-path': ownerPath.join(',') }
        : {}),
      'data-editor-content-root-owner-root': ownerRoot ?? 'main',
      'data-editor-content-root-slot': slotName,
      key: `slot-${slotName}`,
      suppressContentEditableWarning: true,
    },
    viewEl
  );
}

function createContentRootSlot(
  editor: Editor,
  node: ElementNode,
  inheritedRenderers: PlateViewRenderersContextValue,
  fallbackSlot: React.ReactNode,
  ownerPath?: Path,
  ownerRoot?: string
) {
  return (slotName?: string, rootOpts?: ContentRootSlotOptions) => {
    if (!slotName) return fallbackSlot;
    const nodeRec = node as Record<string, unknown>;
    const childRoots =
      nodeRec.childRoots && typeof nodeRec.childRoots === 'object'
        ? (nodeRec.childRoots as Record<string, unknown>)
        : undefined;
    const contentRoots =
      nodeRec.contentRoots && typeof nodeRec.contentRoots === 'object'
        ? (nodeRec.contentRoots as Record<string, unknown>)
        : undefined;
    const rootKey =
      (childRoots &&
      Object.hasOwn(childRoots, slotName) &&
      typeof childRoots[slotName] === 'string'
        ? childRoots[slotName]
        : undefined) ??
      (contentRoots &&
      Object.hasOwn(contentRoots, slotName) &&
      typeof contentRoots[slotName] === 'string'
        ? contentRoots[slotName]
        : undefined) ??
      (slotName === 'default' && typeof nodeRec.childRoot === 'string'
        ? nodeRec.childRoot
        : undefined) ??
      slotName;
    const isSetRoot = isSetContentRootSlot(editor, node.type, slotName);
    const attrs: Record<string, string | undefined> = {};
    if (rootOpts?.ariaLabel) attrs['aria-label'] = rootOpts.ariaLabel;
    if (rootOpts?.id) attrs.id = rootOpts.id;
    if (isSetRoot) attrs['data-editor-root-structure'] = 'set';
    if (ownerPath) attrs['data-editor-owner-path'] = ownerPath.join(',');
    attrs['data-editor-owner-root'] = ownerRoot ?? 'main';
    attrs['data-editor-owner-slot'] = slotName;
    return React.createElement(NestedContentRootSlot, {
      attrs,
      editor,
      inheritedRenderers,
      key: `slot-${slotName}`,
      ownerPath,
      ownerRoot,
      rootKey,
      rootOpts,
      slotName,
    });
  };
}

function isPathCoveredBySelectionInRoot(
  path: Path,
  root: string | undefined,
  sel: import('../core').Selection | null
): boolean {
  if (!sel || sel.kind === 'record') return false;
  const selRoot = sel.root === 'main' ? undefined : sel.root;
  const targetRoot = root === 'main' ? undefined : root;
  if (selRoot !== targetRoot) return false;
  if (sel.kind === 'node') return sel.paths.some((p) => pathEquals(p, path));
  if (sel.kind === 'text') {
    const cmp = pathCompare(sel.anchor.path, sel.focus.path);
    const startPath = cmp <= 0 ? sel.anchor.path : sel.focus.path;
    const endPath = cmp <= 0 ? sel.focus.path : sel.anchor.path;
    return (
      pathCompare(startPath.slice(0, path.length), path) <= 0 &&
      pathCompare(path, endPath.slice(0, path.length)) <= 0
    );
  }
  if (sel.kind === 'multi-range') {
    return sel.ranges.some((r) =>
      isPathCoveredBySelectionInRoot(path, root, {
        anchor: r.anchor,
        focus: r.focus,
        kind: 'text',
        ...(sel.root !== undefined ? { root: sel.root } : {}),
      })
    );
  }
  return false;
}

function adaptVoidComponent(
  renderVoid: (props: any) => React.ReactNode,
  root: string | undefined
): React.ComponentType<WidgetComponentProps<any>> {
  const VoidElementWidget: React.ComponentType<WidgetComponentProps<any>> = ({
    contentDOM,
    editor,
    node,
    nodeKey,
  }) => {
    const inheritedRenderers = useContext(PlateViewRenderersContext);
    const portalContainer = useContext(PortalContainerContext);
    const readOnly = useContext(PortalReadOnlyContext);
    const subscribeSel = useCallback(
      (onChange: () => void) => editor.subscribe(onChange),
      [editor]
    );
    const livePathKey = useSyncExternalStore(
      subscribeSel,
      () =>
        (
          editor.read.nodes.path(node, root) ??
          editor.read.nodes.path(nodeKey, root) ?? [0]
        ).join(','),
      () => '0'
    );
    const path = useMemo(
      () => livePathKey.split(',').map(Number),
      [livePathKey]
    );
    const inline = editor.kit.schema.isInline(node.type);

    const subscribeFocus = useCallback(
      (onChange: () => void) => {
        const unsubView = subscribeEditorViewState(editor, onChange);
        const unsubEd = editor.subscribe(onChange);
        return () => {
          unsubView();
          unsubEd();
        };
      },
      [editor]
    );
    const focused = useSyncExternalStore(
      subscribeFocus,
      () => Boolean(editor.api?.dom?.isFocused?.()),
      () => false
    );
    const selected = useSyncExternalStore(
      subscribeSel,
      () => isPathCoveredBySelectionInRoot(path, root, editor.read.selection()),
      () => false
    );

    useLayoutEffect(() => {
      const hostEl =
        portalContainer?.parentElement ??
        (contentDOM?.closest?.('[data-widget-key]') as HTMLElement | null) ??
        null;
      const prevHostDisplay = hostEl?.style.display ?? '';
      const prevPortalDisplay = portalContainer?.style.display ?? '';
      let onHostPointerDownCapture: ((event: PointerEvent) => void) | null =
        null;
      if (hostEl) {
        if (inline || readOnly) {
          hostEl.setAttribute('contenteditable', 'false');
        } else if (hostEl.hasAttribute('contenteditable')) {
          hostEl.removeAttribute('contenteditable');
        }
        hostEl.setAttribute('data-editor-void', 'true');
        if (inline) {
          setElementDisplay(hostEl, 'inline');
          if (hostEl.hasAttribute('draggable')) {
            hostEl.removeAttribute('draggable');
          }
        } else if (!readOnly) {
          hostEl.setAttribute('draggable', 'true');
          onHostPointerDownCapture = (event: PointerEvent) => {
            const { target } = event;
            const pressInEditable =
              target instanceof HTMLElement &&
              (isNativeTextControlElement(target) ||
                Boolean(target.closest('input, textarea, select')) ||
                Boolean(
                  target.isContentEditable &&
                  (() => {
                    const nearestEd = target.closest('[data-editor="true"]');
                    return (
                      nearestEd !== null &&
                      nearestEd !== hostEl &&
                      hostEl.contains(nearestEd)
                    );
                  })()
                ));
            hostEl.style.setProperty(
              '-webkit-user-drag',
              pressInEditable ? 'none' : ''
            );
          };
          hostEl.addEventListener(
            'pointerdown',
            onHostPointerDownCapture,
            true
          );
        } else if (hostEl.hasAttribute('draggable')) {
          hostEl.removeAttribute('draggable');
        }
      }
      if (portalContainer && inline) {
        setElementDisplay(portalContainer, 'inline');
      }
      return () => {
        if (hostEl) {
          if (onHostPointerDownCapture) {
            hostEl.removeEventListener(
              'pointerdown',
              onHostPointerDownCapture,
              true
            );
            hostEl.style.removeProperty('-webkit-user-drag');
          }
          if (inline) setElementDisplay(hostEl, prevHostDisplay);
          else if (hostEl.hasAttribute('draggable')) {
            hostEl.removeAttribute('draggable');
          }
        }
        if (portalContainer && inline) {
          setElementDisplay(portalContainer, prevPortalDisplay);
        }
      };
    }, [contentDOM, inline, portalContainer, readOnly]);

    const handleVoidPointerDownCapture = useCallback(
      (event: React.PointerEvent<HTMLElement>) => {
        if (readOnly || inline) return;
        const { target } = event;
        const pressInEditable =
          target instanceof HTMLElement &&
          (isNativeTextControlElement(target) || target.isContentEditable);
        event.currentTarget.style.setProperty(
          '-webkit-user-drag',
          pressInEditable ? 'none' : ''
        );
      },
      [inline, readOnly]
    );

    const attributes: Record<string, unknown> = {
      contentEditable: false,
      ...(inline
        ? { 'data-editor-inline': true }
        : {
            draggable: !readOnly,
            onPointerDownCapture: handleVoidPointerDownCapture,
          }),
      'data-editor-void': 'true',
      'data-node-key': String(nodeKey),
      'data-node-type': node.type,
      suppressContentEditableWarning: true,
    };

    const slots = {
      contentRoot: createContentRootSlot(
        editor,
        node,
        inheritedRenderers,
        null,
        path,
        root
      ),
    };

    const rendered = renderVoid({
      attributes,
      children: null,
      editor,
      element: node,
      focused,
      path,
      selected,
      slots,
    });

    if (rendered === null || rendered === undefined) return null;

    const renderedProps = React.isValidElement(rendered)
      ? (rendered.props as Record<string, unknown> | null)
      : null;
    const hasVoidAttr = Boolean(
      renderedProps &&
      (renderedProps['data-editor-void'] === 'true' ||
        renderedProps['data-node-key'] === String(nodeKey))
    );

    const body = hasVoidAttr
      ? rendered
      : createElement(inline ? 'span' : 'div', attributes, rendered);

    return createElement(
      ElementContext.Provider,
      { value: { element: node, nodeKey, path, root } },
      body
    );
  };
  return VoidElementWidget;
}

const SKIP_LEAF_ATTRS = new Set([
  'children',
  'dangerouslySetInnerHTML',
  'data-editor-dom-sync',
  'data-editor-dom-sync-reason',
  'data-editor-leaf',
  'data-editor-node',
  'data-editor-node-key',
  'key',
  'ref',
  'suppressContentEditableWarning',
]);

function containsLeafSentinel(node: unknown, depth = 0): boolean {
  if (node === LEAF_CHILD_SENTINEL) return true;
  if (depth > 16 || !node || typeof node !== 'object') return false;
  if (Array.isArray(node)) {
    return node.some((item) => containsLeafSentinel(item, depth + 1));
  }
  if (React.isValidElement(node)) {
    if (
      containsLeafSentinel(
        (node.props as { readonly children?: unknown } | null)?.children,
        depth + 1
      )
    ) {
      return true;
    }
    if (typeof node.type !== 'string') {
      const unwrapped = unwrapReactElement(node, depth);
      if (unwrapped !== null && unwrapped !== undefined) {
        return containsLeafSentinel(unwrapped, depth + 1);
      }
    }
  }
  return false;
}

interface ExtractedTagLayer {
  readonly attrs?: Record<string, string | undefined>;
  readonly className?: string;
  readonly style?: Record<string, string | number | undefined>;
  readonly tag: string;
}

function unwrapReactElement(
  el: React.ReactElement,
  depth: number
): React.ReactNode {
  if (depth > 16) return null;
  const elType = el.type as unknown;
  if (elType === Fragment) {
    return (el.props as { readonly children?: React.ReactNode }).children;
  }
  if (typeof elType === 'function') {
    if (
      (elType as { prototype?: { isReactComponent?: unknown } }).prototype
        ?.isReactComponent
    ) {
      return null;
    }
    try {
      return (elType as (p: unknown) => React.ReactNode)(el.props);
    } catch {
      return null;
    }
  }
  if (elType && typeof elType === 'object') {
    const rec = elType as {
      readonly $$typeof?: symbol;
      readonly render?: (props: unknown, ref: unknown) => React.ReactNode;
      readonly type?: unknown;
    };
    if (rec.$$typeof === REACT_MEMO_TYPE && typeof rec.type === 'function') {
      try {
        return (rec.type as (p: unknown) => React.ReactNode)(el.props);
      } catch {
        return null;
      }
    }
    if (
      rec.$$typeof === REACT_FORWARD_REF_TYPE &&
      typeof rec.render === 'function'
    ) {
      try {
        return rec.render(el.props, null);
      } catch {
        return null;
      }
    }
  }
  return null;
}

function extractLeafChain(
  node: unknown,
  out: ExtractedTagLayer[],
  depth = 0
): void {
  if (depth > 20 || node === LEAF_CHILD_SENTINEL || !node) return;
  if (Array.isArray(node)) {
    for (const child of node) {
      if (containsLeafSentinel(child)) {
        extractLeafChain(child, out, depth + 1);
        return;
      }
    }
    return;
  }
  if (!React.isValidElement(node)) return;
  if (typeof node.type !== 'string') {
    const unwrapped = unwrapReactElement(node, depth);
    if (unwrapped !== null && unwrapped !== undefined) {
      extractLeafChain(unwrapped, out, depth + 1);
    }
    return;
  }
  const props = (node.props ?? {}) as Record<string, unknown>;
  let className: string | undefined;
  let style: Record<string, string | number | undefined> | undefined;
  let attrs: Record<string, string | undefined> | undefined;
  for (const [k, v] of Object.entries(props)) {
    if (
      SKIP_LEAF_ATTRS.has(k) ||
      v === undefined ||
      v === null ||
      v === false
    ) {
      continue;
    }
    if (k === 'className' && typeof v === 'string') {
      if (v.trim()) className = v.trim();
      continue;
    }
    if (k === 'style' && typeof v === 'object' && !Array.isArray(v)) {
      for (const [sk, sv] of Object.entries(v as Record<string, unknown>)) {
        if (typeof sv === 'string' || typeof sv === 'number') {
          style ??= {};
          style[sk] = sv;
        }
      }
      continue;
    }
    if (/^on[A-Z]/.test(k)) continue;
    if (
      typeof v === 'string' ||
      typeof v === 'number' ||
      typeof v === 'boolean'
    ) {
      attrs ??= {};
      attrs[k] = v === true ? 'true' : String(v);
    }
  }
  out.push({
    ...(attrs ? { attrs } : {}),
    ...(className ? { className } : {}),
    ...(style ? { style } : {}),
    tag: node.type.toLowerCase(),
  });
  extractLeafChain(props.children, out, depth + 1);
}

function extractLeafSpecFromRenderers(
  leaf: TextNode,
  path: Path,
  renderLeaf?: (props: any) => React.ReactNode,
  renderText?: (props: any) => React.ReactNode
): DOMLeafSpecHint {
  let tree: React.ReactNode = LEAF_CHILD_SENTINEL as unknown as React.ReactNode;
  try {
    let current: React.ReactNode = tree;
    if (typeof renderLeaf === 'function') {
      current = renderLeaf({
        attributes: { 'data-editor-leaf': true },
        children: current,
        leaf,
        path,
        text: leaf,
      });
    }
    if (typeof renderText === 'function') {
      current = renderText({
        attributes: { 'data-editor-node': 'text' },
        children: current,
        text: leaf,
      });
    }
    tree = current;
  } catch {
    return {};
  }

  const chain: ExtractedTagLayer[] = [];
  extractLeafChain(tree, chain);
  if (chain.length === 0) return {};

  let className = '';
  let style: Record<string, string | number | undefined> | undefined;
  let attrs: Record<string, string | undefined> | undefined;
  let firstNonSpanIdx = 0;

  while (
    firstNonSpanIdx < chain.length &&
    chain[firstNonSpanIdx].tag === 'span'
  ) {
    const layer = chain[firstNonSpanIdx];
    if (layer.className) {
      className = className
        ? `${className} ${layer.className}`
        : layer.className;
    }
    if (layer.style) {
      style = Object.assign(style ?? {}, layer.style);
    }
    if (layer.attrs) {
      attrs = Object.assign(attrs ?? {}, layer.attrs);
    }
    firstNonSpanIdx += 1;
  }

  const innerLayers = chain.slice(firstNonSpanIdx);
  const tags: Array<
    | string
    | {
        readonly attrs?: Readonly<Record<string, string | undefined>>;
        readonly className?: string;
        readonly style?: Readonly<Record<string, string | number | undefined>>;
        readonly tag: string;
      }
  > = [];
  for (let i = innerLayers.length - 1; i >= 0; i -= 1) {
    const layer = innerLayers[i];
    if (!layer.attrs && !layer.className && !layer.style) {
      tags.push(layer.tag);
    } else {
      tags.push({
        ...(layer.attrs ? { attrs: layer.attrs } : {}),
        ...(layer.className ? { className: layer.className } : {}),
        ...(layer.style ? { style: layer.style } : {}),
        tag: layer.tag,
      });
    }
  }

  return {
    ...(attrs ? { attrs } : {}),
    ...(className ? { className } : {}),
    ...(style ? { style } : {}),
    ...(tags.length > 0 ? { tags } : {}),
  };
}

const ELEMENT_CHILD_SENTINEL = Symbol('editor.element.child');
const ELEMENT_PROBE_ATTR = 'data-editor-element-probe';
const ELEMENT_PROBE_ABORT = new Error('editor.element.probe.abort');
const EDITOR_ELEMENT_WRAPPER_SYMBOL = Symbol.for('editor.element.wrapper');
const NON_NATIVE_ELEMENT_TAGS = new Set([
  'audio',
  'br',
  'button',
  'canvas',
  'embed',
  'hr',
  'iframe',
  'img',
  'input',
  'select',
  'svg',
  'table',
  'tbody',
  'td',
  'textarea',
  'tfoot',
  'th',
  'thead',
  'tr',
  'video',
]);
const TABLE_WIDGET_TYPES = new Set([
  'table',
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
const SKIP_ELEMENT_PROBE_ATTRS = new Set([
  'children',
  'data-editor-node',
  'data-editor-node-key',
  'data-node-key',
  'data-node-type',
  ELEMENT_PROBE_ATTR,
  'key',
  'suppressContentEditableWarning',
]);

function canProbeRenderElementPurely(
  renderElement: ((props: any) => React.ReactNode) | undefined
): renderElement is (props: any) => React.ReactNode {
  if (typeof renderElement !== 'function') return false;
  if (
    (renderElement as { prototype?: { isReactComponent?: unknown } }).prototype
      ?.isReactComponent
  ) {
    return false;
  }
  return Boolean(
    (renderElement as { readonly __platePureSpec?: boolean }).__platePureSpec
  );
}

function getRenderElementDomSpecFn(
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

function resolveRenderElementStaticSpec(
  el: ElementNode,
  path: Path,
  renderElement: ((props: any) => React.ReactNode) | undefined,
  editor: Editor
): DOMElementSpecHint | null {
  const domSpecFn = getRenderElementDomSpecFn(renderElement);
  if (domSpecFn) {
    try {
      const spec = domSpecFn({ editor, element: el, path });
      return spec ?? null;
    } catch {
      return null;
    }
  }
  return extractStaticElementSpec(el, path, renderElement, editor);
}

const UNITLESS_CSS_PROPS = new Set([
  'animationIterationCount',
  'aspectRatio',
  'borderImageOutset',
  'borderImageSlice',
  'borderImageWidth',
  'boxFlex',
  'boxFlexGroup',
  'boxOrdinalGroup',
  'columnCount',
  'columns',
  'fillOpacity',
  'flex',
  'flexGrow',
  'flexNegative',
  'flexOrder',
  'flexPositive',
  'flexShrink',
  'floodOpacity',
  'fontWeight',
  'gridArea',
  'gridColumn',
  'gridColumnEnd',
  'gridColumnSpan',
  'gridColumnStart',
  'gridRow',
  'gridRowEnd',
  'gridRowSpan',
  'gridRowStart',
  'lineClamp',
  'lineHeight',
  'opacity',
  'order',
  'orphans',
  'scale',
  'stopOpacity',
  'strokeDashoffset',
  'strokeMiterlimit',
  'strokeOpacity',
  'strokeWidth',
  'tabSize',
  'widows',
  'zIndex',
  'zoom',
]);

function isEditorElementWrapperComponent(
  fn: (...args: any[]) => unknown
): boolean {
  return (
    fn.name === 'EditorElement' ||
    (fn as unknown as Record<symbol, unknown>)[
      EDITOR_ELEMENT_WRAPPER_SYMBOL
    ] === true
  );
}

function extractStaticElementSpec(
  el: ElementNode,
  path: Path,
  renderElement: ((props: any) => React.ReactNode) | undefined,
  editor: Editor
): DOMElementSpecHint | null {
  if (
    !canProbeRenderElementPurely(renderElement) ||
    editor.kit.schema.isVoid(el.type) ||
    TABLE_WIDGET_TYPES.has(el.type)
  ) {
    return null;
  }
  const probeSlots = new Proxy(
    {
      children: (range?: { readonly from?: number; readonly to?: number }) => {
        if (range && (range.from !== undefined || range.to !== undefined)) {
          throw ELEMENT_PROBE_ABORT;
        }
        return ELEMENT_CHILD_SENTINEL;
      },
    },
    {
      get(target, prop) {
        if (prop === 'children') return target.children;
        throw ELEMENT_PROBE_ABORT;
      },
    }
  );
  let tree: React.ReactNode;
  try {
    tree = (() => {
      let out: React.ReactNode = renderElement({
        attributes: {
          'data-editor-node': 'element',
          [ELEMENT_PROBE_ATTR]: '1',
        },
        children: ELEMENT_CHILD_SENTINEL,
        editor,
        element: el,
        node: el,
        path,
        slots: probeSlots,
      });
      let depth = 0;
      while (
        React.isValidElement(out) &&
        typeof out.type === 'function' &&
        depth < 4
      ) {
        const fn = out.type as ((props: any) => React.ReactNode) & {
          readonly prototype?: { readonly isReactComponent?: unknown };
        };
        if (fn.prototype?.isReactComponent) return null;
        if (isEditorElementWrapperComponent(fn)) {
          const wp = (out.props ?? {}) as Record<string, unknown>;
          if (
            wp.ref !== undefined ||
            wp.children !== ELEMENT_CHILD_SENTINEL ||
            !wp.attributes ||
            typeof wp.attributes !== 'object'
          ) {
            return null;
          }
          const asTag =
            typeof wp.as === 'string' && wp.as.length > 0 ? wp.as : 'div';
          const attrObj = wp.attributes as Record<string, unknown>;
          const nextProps: Record<string, unknown> = { ...attrObj };
          for (const [wk, wv] of Object.entries(wp)) {
            if (
              wk === 'as' ||
              wk === 'attributes' ||
              wk === 'children' ||
              wk === 'className' ||
              wk === 'editor' ||
              wk === 'element' ||
              wk === 'inline' ||
              wk === 'node' ||
              wk === 'nodeKey' ||
              wk === 'nodeProps' ||
              wk === 'path' ||
              wk === 'plugin' ||
              wk === 'ref' ||
              wk === 'slots' ||
              wk === 'style'
            ) {
              continue;
            }
            nextProps[wk] = wv;
          }
          const typeClass = `editor-${el.type.replace(/_/g, '-')}`;
          const mergedCls = [
            typeClass,
            typeof attrObj.className === 'string'
              ? attrObj.className
              : undefined,
            typeof wp.className === 'string' ? wp.className : undefined,
          ]
            .filter((c): c is string => typeof c === 'string' && c.length > 0)
            .join(' ');
          if (mergedCls) nextProps.className = mergedCls;
          const attrStyle =
            attrObj.style &&
            typeof attrObj.style === 'object' &&
            !Array.isArray(attrObj.style)
              ? (attrObj.style as Record<string, unknown>)
              : undefined;
          const wpStyle =
            wp.style && typeof wp.style === 'object' && !Array.isArray(wp.style)
              ? (wp.style as Record<string, unknown>)
              : undefined;
          if (attrStyle && wpStyle) {
            nextProps.style = { ...attrStyle, ...wpStyle };
          } else if (wpStyle ?? attrStyle) {
            nextProps.style = wpStyle ?? attrStyle;
          }
          out = createElement(
            asTag,
            nextProps,
            ELEMENT_CHILD_SENTINEL as unknown as React.ReactNode
          );
          depth += 1;
          continue;
        }
        out = fn(out.props);
        depth += 1;
      }
      return out;
    })();
  } catch {
    return null;
  }
  if (!React.isValidElement(tree) || typeof tree.type !== 'string') {
    return null;
  }
  const tag = tree.type.toLowerCase();
  if (NON_NATIVE_ELEMENT_TAGS.has(tag)) return null;
  const props = (tree.props ?? {}) as Record<string, unknown>;
  if (
    props[ELEMENT_PROBE_ATTR] !== '1' ||
    props.children !== ELEMENT_CHILD_SENTINEL
  ) {
    return null;
  }
  let className: string | undefined;
  let style: Record<string, string | number | undefined> | undefined;
  let attrs: Record<string, string | undefined> | undefined;
  for (const [k, v] of Object.entries(props)) {
    if (SKIP_ELEMENT_PROBE_ATTRS.has(k) || v === undefined || v === null) {
      continue;
    }
    if (k === 'ref' || k === 'dangerouslySetInnerHTML' || /^on[A-Z]/.test(k)) {
      return null;
    }
    if (k === 'contentEditable') {
      if (v === false || v === 'false') return null;
      continue;
    }
    if (k === 'className') {
      if (typeof v !== 'string') return null;
      const trimmed = v.trim();
      if (trimmed) className = trimmed;
      continue;
    }
    if (k === 'style') {
      if (typeof v !== 'object' || Array.isArray(v)) return null;
      for (const [sk, sv] of Object.entries(v as Record<string, unknown>)) {
        if (sv === undefined || sv === null) continue;
        if (typeof sv === 'string') {
          style ??= {};
          style[sk] = sv;
          continue;
        }
        if (typeof sv === 'number' && Number.isFinite(sv)) {
          style ??= {};
          style[sk] =
            sv === 0 || sk.startsWith('--') || UNITLESS_CSS_PROPS.has(sk)
              ? sv
              : `${sv}px`;
          continue;
        }
        return null;
      }
      continue;
    }
    if (
      typeof v === 'string' ||
      typeof v === 'number' ||
      typeof v === 'boolean'
    ) {
      if (v === false && k !== 'spellCheck' && k !== 'draggable') continue;
      const attrName =
        k === 'spellCheck' ? 'spellcheck' : k === 'tabIndex' ? 'tabindex' : k;
      attrs ??= {};
      attrs[attrName] = v === true ? 'true' : String(v);
      continue;
    }
    return null;
  }
  return {
    ...(attrs ? { attrs } : {}),
    ...(className ? { className } : {}),
    ...(style ? { style } : {}),
    tag,
  };
}

function mergeLeafSpecs(
  a: DOMLeafSpecHint,
  b: DOMLeafSpecHint
): DOMLeafSpecHint {
  const tags =
    a.tags || b.tags ? [...(a.tags ?? []), ...(b.tags ?? [])] : undefined;
  const className =
    a.className && b.className
      ? `${a.className} ${b.className}`
      : (a.className ?? b.className);
  const attrs = a.attrs || b.attrs ? { ...a.attrs, ...b.attrs } : undefined;
  const style = a.style || b.style ? { ...a.style, ...b.style } : undefined;
  return {
    ...(attrs ? { attrs } : {}),
    ...(className ? { className } : {}),
    ...(style ? { style } : {}),
    ...(tags ? { tags } : {}),
  };
}

function isSingleEmptyDefaultBlock(
  editor: Editor,
  root: string | undefined
): boolean {
  const children = editor.read.children(root);
  if (children.length !== 1) return false;
  const first = children[0];
  if (!first || !isElementNode(first)) return false;
  if (editor.kit.schema.isVoid(first.type)) return false;
  if (getFirstChildRootOfElement(first)) return false;
  return (
    first.children.length > 0 &&
    first.children.every((ch) => isTextNode(ch) && ch.text.length === 0)
  );
}

function defaultRenderPlaceholder({
  attributes,
  children,
}: {
  readonly attributes?: Record<string, unknown>;
  readonly children?: React.ReactNode;
}): React.ReactElement {
  const baseStyle =
    attributes &&
    typeof attributes.style === 'object' &&
    attributes.style !== null
      ? (attributes.style as React.CSSProperties)
      : undefined;
  return React.createElement(
    'span',
    {
      ...attributes,
      style: {
        ...baseStyle,
        opacity: 0.333,
      },
    },
    children
  );
}

function findFirstLeafPath(
  nodes: readonly Descendant[],
  prefix: Path = []
): Path | null {
  for (let i = 0; i < nodes.length; i += 1) {
    const ch = nodes[i];
    const p = [...prefix, i];
    if (isTextNode(ch)) return p;
    if (isElementNode(ch)) {
      const nested = findFirstLeafPath(ch.children, p);
      if (nested) return nested;
    }
  }
  return null;
}

function findLastLeafPoint(
  nodes: readonly Descendant[],
  prefix: Path = []
): Point | null {
  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    const ch = nodes[i];
    const p = [...prefix, i];
    if (isTextNode(ch)) return { offset: ch.text.length, path: p };
    if (isElementNode(ch)) {
      const nested = findLastLeafPoint(ch.children, p);
      if (nested) return nested;
    }
  }
  return null;
}

function extractModelPlainTextForRange(
  children: readonly Descendant[],
  from: Point,
  to: Point,
  foldByBlockIndex: ReadonlyMap<number, CompiledBlockFold>
): string {
  const startBlock = Math.max(0, from.path[0] ?? 0);
  const endBlock = Math.min(
    children.length - 1,
    to.path[0] ?? children.length - 1
  );
  const blockTexts: string[] = [];
  for (let b = startBlock; b <= endBlock; b += 1) {
    if (foldByBlockIndex.get(b)?.copyPolicy === 'exclude') continue;
    const block = children[b];
    if (!block) continue;
    let buf = '';
    const walk = (node: Descendant, path: Path) => {
      if (isTextNode(node)) {
        if (
          pathCompare(path, from.path) < 0 ||
          pathCompare(path, to.path) > 0
        ) {
          return;
        }
        const s = pathEquals(path, from.path) ? from.offset : 0;
        const e = pathEquals(path, to.path) ? to.offset : node.text.length;
        buf += node.text.slice(s, e);
      } else if (isElementNode(node)) {
        for (let i = 0; i < node.children.length; i += 1) {
          walk(node.children[i], [...path, i]);
        }
      }
    };
    walk(block, [b]);
    blockTexts.push(buf);
  }
  return blockTexts.join('\n');
}

interface PlaceholderSlotConfig {
  readonly disableDefaultStyles?: boolean;
  readonly placeholder?: string;
  readonly renderPlaceholder: (props: any) => React.ReactNode;
  readonly showPlaceholder: boolean;
}

function samePlaceholderConfig(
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

function PlaceholderPortalWrapper({
  children,
  disableDefaultStyles,
  placeholder,
  renderPlaceholder,
  showPlaceholder,
}: {
  readonly children?: React.ReactNode;
  readonly disableDefaultStyles?: boolean;
  readonly placeholder?: string;
  readonly renderPlaceholder: (props: any) => React.ReactNode;
  readonly showPlaceholder: boolean;
}) {
  const containerRef = useRef<HTMLSpanElement | null>(null);
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const unobserveRef = useRef<(() => void) | null>(null);
  const measuredElRef = useRef<HTMLElement | null>(null);

  const detachObserver = useCallback(() => {
    unobserveRef.current?.();
    unobserveRef.current = null;
    measuredElRef.current = null;
    containerRef.current?.style.removeProperty('min-height');
  }, []);

  const attachMeasure = useCallback(
    (placeholderEl: HTMLElement | null) => {
      detachObserver();
      if (!placeholderEl || disableDefaultStyles) return;
      const container = containerRef.current;
      if (!container) return;
      measuredElRef.current = placeholderEl;
      const measure = () => {
        const nextHeight = placeholderEl.getBoundingClientRect().height;
        if (nextHeight > 0) {
          container.style.minHeight = `${nextHeight}px`;
        } else {
          container.style.removeProperty('min-height');
        }
      };
      measure();
      unobserveRef.current = observeElementResize(placeholderEl, measure);
    },
    [detachObserver, disableDefaultStyles]
  );

  useLayoutEffect(() => {
    if (!showPlaceholder) {
      detachObserver();
      return undefined;
    }
    if (!measuredElRef.current && anchorRef.current) {
      const found = anchorRef.current.querySelector<HTMLElement>(
        '[data-editor-placeholder="true"]'
      );
      if (found) attachMeasure(found);
    }
    return detachObserver;
  }, [attachMeasure, detachObserver, placeholder, showPlaceholder]);

  return (
    <span
      ref={containerRef}
      style={PLACEHOLDER_CONTAINER_STYLE}
      data-editor-placeholder-container={showPlaceholder ? 'true' : undefined}
    >
      <span
        ref={anchorRef}
        style={PLACEHOLDER_ANCHOR_STYLE}
        data-editor-placeholder-anchor={showPlaceholder ? 'true' : undefined}
      >
        {children}
        {showPlaceholder && placeholder ? (
          <span
            style={{
              display: 'contents',
              pointerEvents: 'none',
              userSelect: 'none',
            }}
            contentEditable={false}
            data-foreign-surface="placeholder"
            suppressContentEditableWarning
          >
            {/* oxlint-disable-next-line react/refs -- renderPlaceholder attaches the ref callback to its returned element and never invokes it during render */}
            {renderPlaceholder({
              attributes: {
                'aria-hidden': true as const,
                contentEditable: false as const,
                'data-editor-placeholder': true as const,
                ref: attachMeasure,
                style: PLACEHOLDER_STYLE,
                suppressContentEditableWarning: true,
              },
              children: placeholder,
            })}
          </span>
        ) : null}
      </span>
    </span>
  );
}

function NativeBlockPlaceholderPortal({
  disableDefaultStyles,
  editable,
  placeholder,
  renderPlaceholder,
}: {
  readonly disableDefaultStyles?: boolean;
  readonly editable: HTMLElement;
  readonly placeholder: string;
  readonly renderPlaceholder: (props: any) => React.ReactNode;
}) {
  const portalHost = useMemo(
    () => createNativePlaceholderHostElement(editable),
    [editable]
  );
  const blockElRef = useRef<HTMLElement | null>(null);
  const unobserveRef = useRef<(() => void) | null>(null);
  const prevMinHeightRef = useRef<string>('');

  const detachObserver = useCallback(() => {
    unobserveRef.current?.();
    unobserveRef.current = null;
    const blockEl = blockElRef.current;
    if (blockEl) {
      if (prevMinHeightRef.current) {
        blockEl.style.minHeight = prevMinHeightRef.current;
      } else {
        blockEl.style.removeProperty('min-height');
      }
    }
  }, []);

  const attachMeasure = useCallback(
    (placeholderEl: HTMLElement | null) => {
      detachObserver();
      if (!placeholderEl || disableDefaultStyles) return;
      const blockEl = blockElRef.current;
      if (!blockEl) return;
      const win = blockEl.ownerDocument.defaultView;
      const measure = () => {
        const nextHeight = placeholderEl.getBoundingClientRect().height;
        if (nextHeight > 0) {
          const cs = win?.getComputedStyle?.(blockEl);
          const padTop = cs ? Number.parseFloat(cs.paddingTop) || 0 : 0;
          const padBottom = cs ? Number.parseFloat(cs.paddingBottom) || 0 : 0;
          const borderBox = cs?.boxSizing === 'border-box';
          const target = borderBox
            ? nextHeight + padTop + padBottom
            : nextHeight;
          blockEl.style.minHeight = `${target}px`;
        } else if (prevMinHeightRef.current) {
          blockEl.style.minHeight = prevMinHeightRef.current;
        } else {
          blockEl.style.removeProperty('min-height');
        }
      };
      measure();
      unobserveRef.current = observeElementResize(placeholderEl, measure);
    },
    [detachObserver, disableDefaultStyles]
  );

  useLayoutEffect(() => {
    const firstBlock =
      editable.querySelector<HTMLElement>(
        ':scope > [data-editor-node="element"], :scope > [data-editor-widget="element"]'
      ) ??
      (editable.firstElementChild instanceof HTMLElement
        ? editable.firstElementChild
        : null);
    if (!firstBlock || !firstBlock.isConnected) {
      blockElRef.current = null;
      portalHost.remove();
      return undefined;
    }
    blockElRef.current = firstBlock;
    prevMinHeightRef.current = firstBlock.style.minHeight;
    const detachHost = attachNativePlaceholderHostToBlock(
      firstBlock,
      portalHost
    );
    const found =
      portalHost.querySelector<HTMLElement>(
        '[data-editor-placeholder="true"]'
      ) ??
      (portalHost.firstElementChild instanceof HTMLElement
        ? portalHost.firstElementChild
        : null);
    if (found) attachMeasure(found);

    return () => {
      detachObserver();
      detachHost();
      blockElRef.current = null;
    };
  }, [attachMeasure, detachObserver, editable, placeholder, portalHost]);

  return createPortal(
    // oxlint-disable-next-line react/refs -- renderPlaceholder attaches the ref callback to its returned element and never invokes it during render
    renderPlaceholder({
      attributes: {
        'aria-hidden': true as const,
        contentEditable: false as const,
        'data-editor-placeholder': true as const,
        ref: attachMeasure,
        style: PLACEHOLDER_STYLE,
        suppressContentEditableWarning: true,
      },
      children: placeholder,
    }),
    portalHost
  );
}

const PORTAL_CONTAINER_IDS = new WeakMap<HTMLElement, number>();
let nextPortalContainerId = 1;

function getPortalContainerId(container: HTMLElement): number {
  let id = PORTAL_CONTAINER_IDS.get(container);
  if (id === undefined) {
    id = nextPortalContainerId;
    nextPortalContainerId += 1;
    PORTAL_CONTAINER_IDS.set(container, id);
  }
  return id;
}

function isPortalWalkBoundary(el: Element): boolean {
  return (
    el.hasAttribute('data-widget-key') ||
    el.hasAttribute('data-widget-content') ||
    el.hasAttribute('data-editor') ||
    el.hasAttribute('data-editor-content-host') ||
    el.hasAttribute('data-editor-content-slice') ||
    el.hasAttribute('data-editor-dom-coverage-boundary') ||
    el.hasAttribute('data-editor-root') ||
    el.hasAttribute('data-foreign-surface')
  );
}

function findPrimaryPortalElement(
  container: HTMLElement,
  keyStr: string
): Element | null {
  const stack: Element[] = Array.from(container.children).reverse();
  let fallbackElem: Element | null = null;
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || isPortalWalkBoundary(cur)) {
      continue;
    }
    const curNodeType = cur.getAttribute('data-editor-node');
    const curNodeKey = cur.getAttribute('data-editor-node-key');
    if (curNodeType !== 'text' && curNodeKey === keyStr) {
      return cur;
    }
    if (
      fallbackElem === null &&
      curNodeType === 'element' &&
      (curNodeKey === null || curNodeKey === keyStr)
    ) {
      fallbackElem = cur;
    }
    for (let i = cur.children.length - 1; i >= 0; i -= 1) {
      stack.push(cur.children[i]);
    }
  }
  return fallbackElem;
}

function stripStrayPortalElementAttrs(
  container: HTMLElement,
  keyStr: string,
  preserveEl: Element | null = null
): void {
  const stack: Element[] = Array.from(container.children);
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || isPortalWalkBoundary(cur)) {
      continue;
    }
    if (cur !== preserveEl) {
      const curNodeType = cur.getAttribute('data-editor-node');
      const curNodeKey = cur.getAttribute('data-editor-node-key');
      if (
        curNodeType === 'element' &&
        (curNodeKey === null || curNodeKey === keyStr)
      ) {
        cur.removeAttribute('data-editor-node');
      }
      if (curNodeType !== 'text' && curNodeKey === keyStr) {
        cur.removeAttribute('data-editor-node-key');
      }
    }
    for (let i = cur.children.length - 1; i >= 0; i -= 1) {
      stack.push(cur.children[i]);
    }
  }
}

const PRIMARY_PORTAL_ELEMENTS = new WeakMap<
  HTMLElement,
  { readonly el: Element; readonly key: string }
>();

const WIDGET_HOST_TYPE_CLASS = new WeakMap<HTMLElement, string>();

function syncWidgetHostElementAttr(
  hole: WidgetHoleInfo,
  editor?: Editor
): void {
  const hostEl = hole.container.parentElement;
  if (!hostEl || !hostEl.hasAttribute('data-widget-key')) return;
  const keyStr = String(hole.key);
  const nodeType = hole.node.type;
  const isVoidHost =
    editor !== undefined
      ? editor.kit.schema.isVoid(nodeType)
      : hostEl.getAttribute('data-editor-void') === 'true';
  const isInlineHost =
    editor !== undefined
      ? editor.kit.schema.isInline(nodeType)
      : hostEl.getAttribute('data-editor-inline') === 'true';

  if (hostEl.getAttribute('data-editor-widget') !== 'element') {
    hostEl.setAttribute('data-editor-widget', 'element');
  }
  if (nodeType && hostEl.getAttribute('data-node-type') !== nodeType) {
    hostEl.setAttribute('data-node-type', nodeType);
  }
  if (isVoidHost) {
    if (hostEl.getAttribute('data-editor-void') !== 'true') {
      hostEl.setAttribute('data-editor-void', 'true');
    }
  } else if (editor !== undefined && hostEl.hasAttribute('data-editor-void')) {
    hostEl.removeAttribute('data-editor-void');
  }
  if (isInlineHost) {
    if (hostEl.getAttribute('data-editor-inline') !== 'true') {
      hostEl.setAttribute('data-editor-inline', 'true');
    }
  } else if (
    editor !== undefined &&
    hostEl.hasAttribute('data-editor-inline')
  ) {
    hostEl.removeAttribute('data-editor-inline');
  }

  let portalInnerEl = findPrimaryPortalElement(hole.container, keyStr);
  if (portalInnerEl) {
    PRIMARY_PORTAL_ELEMENTS.set(hole.container, {
      el: portalInnerEl,
      key: keyStr,
    });
  } else {
    const cached = PRIMARY_PORTAL_ELEMENTS.get(hole.container);
    if (cached && cached.key === keyStr && hole.container.contains(cached.el)) {
      portalInnerEl = cached.el;
    }
  }

  const prevTypeClass = WIDGET_HOST_TYPE_CLASS.get(hostEl);
  if (prevTypeClass) {
    hostEl.classList.remove(prevTypeClass);
    WIDGET_HOST_TYPE_CLASS.delete(hostEl);
  }

  if (portalInnerEl && !(isInlineHost && isVoidHost)) {
    if (portalInnerEl.getAttribute('data-editor-node') !== 'element') {
      portalInnerEl.setAttribute('data-editor-node', 'element');
    }
    if (portalInnerEl.getAttribute('data-editor-node-key') !== keyStr) {
      portalInnerEl.setAttribute('data-editor-node-key', keyStr);
    }
    if (isVoidHost) {
      if (portalInnerEl.getAttribute('data-editor-void') !== 'true') {
        portalInnerEl.setAttribute('data-editor-void', 'true');
      }
    } else if (
      editor !== undefined &&
      portalInnerEl.hasAttribute('data-editor-void')
    ) {
      portalInnerEl.removeAttribute('data-editor-void');
    }
    stripStrayPortalElementAttrs(hole.container, keyStr, portalInnerEl);
    if (hostEl.hasAttribute('data-editor-node')) {
      hostEl.removeAttribute('data-editor-node');
    }
    if (hostEl.hasAttribute('data-editor-node-key')) {
      hostEl.removeAttribute('data-editor-node-key');
    }
    if (hostEl.hasAttribute('data-node-key')) {
      hostEl.removeAttribute('data-node-key');
    }
    for (const attrName of AUTHORED_WIDGET_HOST_ATTRS) {
      if (hostEl.hasAttribute(attrName)) {
        hostEl.removeAttribute(attrName);
      }
    }
  } else {
    stripStrayPortalElementAttrs(hole.container, keyStr, null);
    if (hostEl.getAttribute('data-editor-node') !== 'element') {
      hostEl.setAttribute('data-editor-node', 'element');
    }
    if (hostEl.getAttribute('data-editor-node-key') !== keyStr) {
      hostEl.setAttribute('data-editor-node-key', keyStr);
    }
    if (hostEl.getAttribute('data-node-key') !== keyStr) {
      hostEl.setAttribute('data-node-key', keyStr);
    }
  }

  let innerEl: Element | null = portalInnerEl;
  if (!innerEl) {
    for (const child of Array.from(hole.container.children)) {
      if (child.getAttribute('data-node-key') === keyStr) {
        innerEl = child;
        break;
      }
    }
  }
  if (!innerEl) {
    const safeKey =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(keyStr)
        : keyStr.replace(/["\\]/g, '\\$&');
    innerEl =
      hole.container.querySelector(`[data-node-key="${safeKey}"]`) ??
      hole.container.firstElementChild;
  }
  if (!innerEl) return;

  for (const attrName of [
    'data-probe-read-only',
    'data-node-selection-highlight',
    'data-editor-selected',
    'data-editor-selection-mode',
  ] as const) {
    const value = innerEl.getAttribute(attrName);
    if (value !== null) {
      if (hostEl.getAttribute(attrName) !== value) {
        hostEl.setAttribute(attrName, value);
      }
    } else if (hostEl.hasAttribute(attrName)) {
      hostEl.removeAttribute(attrName);
    }
  }

  if (
    !portalInnerEl &&
    (innerEl.hasAttribute('data-editor-authored-change') ||
      innerEl.hasAttribute('data-editor-authored-kind'))
  ) {
    for (const attrName of AUTHORED_WIDGET_HOST_ATTRS) {
      if (hostEl.hasAttribute(attrName)) {
        hostEl.removeAttribute(attrName);
      }
    }
  }
}

function PortalSlotInner({
  blockDeco,
  blockIndex,
  editor,
  hole,
  kit: _kit,
  mountedPortalContainers,
  onPortalMountChange,
  placeholderConfig,
  readOnly,
  redrawGen,
  WidgetComponent,
}: {
  readonly blockDeco?: BlockDecorationBundle;
  readonly blockIndex?: number;
  readonly editor: Editor;
  readonly hole: WidgetHoleInfo;
  readonly kit?: CompiledKit;
  readonly mountedPortalContainers?: WeakSet<HTMLElement>;
  readonly onPortalMountChange?: () => void;
  readonly placeholderConfig?: PlaceholderSlotConfig;
  readonly readOnly: boolean;
  readonly redrawGen?: number;
  readonly WidgetComponent: React.ComponentType<WidgetComponentProps<any>>;
}) {
  const { container } = hole;
  useLayoutEffect(() => {
    mountedPortalContainers?.add(container);
    onPortalMountChange?.();
    return () => {
      mountedPortalContainers?.delete(container);
      onPortalMountChange?.();
    };
  }, [container, mountedPortalContainers, onPortalMountChange]);

  useLayoutEffect(() => {
    syncWidgetHostElementAttr(hole, editor);
  });

  const widgetContent = blockDeco
    ? createElement(DecoratedBlockPortal, {
        blockDeco,
        blockIndex: blockIndex ?? 0,
        editor,
        hole,
        readOnly,
        redrawGen,
        WidgetComponent,
      })
    : createElement(WidgetComponent, {
        contentDOM: hole.contentDOM,
        editor,
        node: hole.node,
        nodeKey: hole.key,
      });
  const widgetOwnsPlaceholder = ADAPTED_REGISTRY_WIDGETS.has(WidgetComponent);
  const inner =
    placeholderConfig && !widgetOwnsPlaceholder
      ? createElement(
          PlaceholderPortalWrapper,
          {
            disableDefaultStyles: placeholderConfig.disableDefaultStyles,
            placeholder: placeholderConfig.placeholder,
            renderPlaceholder: placeholderConfig.renderPlaceholder,
            showPlaceholder: placeholderConfig.showPlaceholder,
          },
          widgetContent
        )
      : widgetContent;
  return createPortal(
    createElement(
      EditorReadOnlyContext.Provider,
      { value: readOnly },
      createElement(
        PortalReadOnlyContext.Provider,
        { value: readOnly },
        createElement(
          PortalContainerContext.Provider,
          { value: hole.container },
          createElement(
            PortalPlaceholderContext.Provider,
            { value: widgetOwnsPlaceholder ? placeholderConfig : undefined },
            createElement(
              WidgetErrorBoundary,
              null,
              createElement(Suspense, { fallback: null }, inner)
            )
          )
        )
      )
    ),
    hole.container,
    `${String(hole.key)}:${getPortalContainerId(hole.container)}`
  );
}

const PortalSlot = memo(
  PortalSlotInner,
  (prev, next) =>
    prev.WidgetComponent === next.WidgetComponent &&
    prev.editor === next.editor &&
    prev.kit === next.kit &&
    prev.mountedPortalContainers === next.mountedPortalContainers &&
    prev.onPortalMountChange === next.onPortalMountChange &&
    prev.readOnly === next.readOnly &&
    prev.hole.key === next.hole.key &&
    prev.blockDeco === next.blockDeco &&
    prev.blockIndex === next.blockIndex &&
    prev.redrawGen === next.redrawGen &&
    samePlaceholderConfig(prev.placeholderConfig, next.placeholderConfig) &&
    sameHole(prev.hole, next.hole)
);
PortalSlot.displayName = 'PortalSlot';

interface SavedDOMSelection {
  readonly anchorNode: Node;
  readonly anchorOffset: number;
  readonly focusNode: Node;
  readonly focusOffset: number;
}

function getDocumentSelection(doc: Document): globalThis.Selection | null {
  return doc.defaultView?.getSelection?.() ?? doc.getSelection?.() ?? null;
}

function snapshotDOMSelectionInSubtree(
  rootEl: HTMLElement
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
  if (
    !rootEl.contains(domSel.anchorNode) &&
    !rootEl.contains(domSel.focusNode)
  ) {
    return null;
  }
  return {
    anchorNode: domSel.anchorNode,
    anchorOffset: domSel.anchorOffset,
    focusNode: domSel.focusNode,
    focusOffset: domSel.focusOffset,
  };
}

function restoreDOMSelectionIfDisturbed(
  doc: Document,
  saved: SavedDOMSelection | null
): boolean {
  if (!saved || !saved.anchorNode.isConnected || !saved.focusNode.isConnected) {
    return false;
  }
  const domSel = getDocumentSelection(doc);
  if (!domSel) return false;
  if (
    domSel.rangeCount === 1 &&
    domSel.anchorNode === saved.anchorNode &&
    domSel.anchorOffset === saved.anchorOffset &&
    domSel.focusNode === saved.focusNode &&
    domSel.focusOffset === saved.focusOffset
  ) {
    return false;
  }
  const activeEl = doc.activeElement;
  const anchorEl =
    saved.anchorNode.nodeType === 1
      ? (saved.anchorNode as HTMLElement)
      : saved.anchorNode.parentElement;
  const editableHost = anchorEl?.closest?.('[data-editor="true"]') ?? null;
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

function isEditableFocusedElement(editable: HTMLElement | null): boolean {
  if (!editable) return false;
  const activeEl = editable.ownerDocument.activeElement;
  if (activeEl === editable) return true;
  if (!activeEl || !editable.contains(activeEl)) return false;
  if (activeEl.closest('[data-editor="true"]') !== editable) return false;
  if (isInsideNonEditableDescendant(editable, activeEl)) return false;
  if (activeEl.closest('[data-foreign-surface]')) return false;
  return !(
    activeEl instanceof HTMLElement && isNativeTextControlElement(activeEl)
  );
}

function isPathPrefix(prefix: Path, target: Path): boolean {
  if (prefix.length > target.length) return false;
  for (let i = 0; i < prefix.length; i += 1) {
    if (prefix[i] !== target[i]) return false;
  }
  return true;
}

function syncContentDOMEditable(
  host: HTMLElement | null,
  contentDOM: HTMLElement,
  readOnly: boolean
): void {
  if (readOnly) {
    setCE(contentDOM, true);
    return;
  }
  if (contentDOM.hasAttribute('data-editor-spacer')) {
    if (contentDOM.hasAttribute('contenteditable')) {
      contentDOM.removeAttribute('contenteditable');
    }
    return;
  }
  let insideNonEditable = false;
  for (
    let p = host?.parentElement ?? null;
    p && p.getAttribute('data-editor') !== 'true';
    p = p.parentElement
  ) {
    const ce = p.getAttribute('contenteditable');
    if (ce === 'false') {
      insideNonEditable = true;
      break;
    }
    if (ce === 'true' || ce === '') break;
  }
  if (insideNonEditable) {
    setCE(contentDOM, false);
  } else if (contentDOM.hasAttribute('contenteditable')) {
    contentDOM.removeAttribute('contenteditable');
  }
}

function stripRedundantSpacerContentEditable(
  editableEl: HTMLElement,
  readOnly: boolean
): void {
  if (readOnly) return;
  for (const spacer of editableEl.querySelectorAll<HTMLElement>(
    '[data-editor-spacer="true"][contenteditable="true"]'
  )) {
    spacer.removeAttribute('contenteditable');
  }
}

interface SlicedContentEntry {
  childKey?: string;
  from: number;
  readonly host: HTMLElement;
  logicalParent?: HTMLElement | null;
  stripNodeKey?: boolean;
  to: number;
}

function ensureSlicedContentState(contentDOM: HTMLElement): {
  ordered: HTMLElement[];
  readonly reslice: () => void;
  readonly restore: () => void;
  readonly slices: Set<SlicedContentEntry>;
} {
  const host = contentDOM as HTMLElement & {
    __edSliceState?: {
      ordered: HTMLElement[];
      readonly reslice: () => void;
      readonly restore: () => void;
      readonly slices: Set<SlicedContentEntry>;
    };
  };
  if (host.__edSliceState) return host.__edSliceState;
  const slices = new Set<SlicedContentEntry>();
  const initialDisplay = contentDOM.style.display;
  const isSlicePlaceholder = (ch: Element): boolean =>
    ch.getAttribute('data-foreign-surface') === 'sliced-slot';
  const placeholdersByChild = new WeakMap<HTMLElement, HTMLSpanElement>();
  const getSlicePlaceholder = (child: HTMLElement): HTMLSpanElement => {
    let ph = placeholdersByChild.get(child);
    if (!ph) {
      ph = contentDOM.ownerDocument.createElement('span');
      ph.setAttribute('data-editor-node', 'element');
      ph.setAttribute('data-foreign-surface', 'sliced-slot');
      ph.style.display = 'none';
      placeholdersByChild.set(child, ph);
    }
    return ph;
  };
  const state = {
    ordered: Array.from(contentDOM.children).filter(
      (ch): ch is HTMLElement =>
        ch instanceof HTMLElement &&
        !isSlicePlaceholder(ch) &&
        (ch.getAttribute('data-editor-node') === 'element' ||
          ch.hasAttribute('data-widget-key'))
    ),
    reslice: () => {
      const domSel = getDocumentSelection(contentDOM.ownerDocument);
      const savedSel =
        domSel &&
        domSel.rangeCount > 0 &&
        domSel.anchorNode &&
        domSel.focusNode &&
        (contentDOM.contains(domSel.anchorNode) ||
          contentDOM.contains(domSel.focusNode) ||
          state.ordered.some(
            (ch) =>
              ch.contains(domSel.anchorNode) || ch.contains(domSel.focusNode)
          ))
          ? {
              anchorNode: domSel.anchorNode,
              anchorOffset: domSel.anchorOffset,
              focusNode: domSel.focusNode,
              focusOffset: domSel.focusOffset,
            }
          : null;
      if (slices.size > 0) {
        if (contentDOM.parentNode) {
          const parent = contentDOM.parentNode;
          const detachFromParent =
            (parent instanceof HTMLElement &&
              parent.hasAttribute('data-widget-key')) ||
            contentDOM.hasAttribute('data-widget-content');
          if (detachFromParent) {
            if (!HIDDEN_BOUNDARY_RESTORE_INFO.has(contentDOM)) {
              HIDDEN_BOUNDARY_RESTORE_INFO.set(contentDOM, {
                nextSibling: contentDOM.nextSibling,
                parent,
              });
            }
            if (
              parent instanceof HTMLElement &&
              parent.hasAttribute('data-widget-key')
            ) {
              (
                contentDOM as { __edLogicalParent?: HTMLElement | null }
              ).__edLogicalParent = parent;
              (
                parent as { __edWidgetContent?: HTMLElement | null }
              ).__edWidgetContent = contentDOM;
            }
            contentDOM.remove();
          }
        }
        contentDOM.style.display = 'none';
      } else {
        contentDOM.style.display = initialDisplay;
      }
      const claimed = new Set<HTMLElement>();
      for (const slice of slices) {
        const start = Math.max(0, slice.from);
        const end = Math.min(state.ordered.length - 1, slice.to);
        const desired: HTMLElement[] = [];
        if (slice.childKey !== undefined && start === end) {
          const matched = state.ordered.find(
            (ch) =>
              ch.getAttribute('data-widget-key') === slice.childKey ||
              ch.getAttribute('data-editor-node-key') === slice.childKey ||
              String((ch as { readonly __edKey?: unknown }).__edKey) ===
                slice.childKey
          );
          if (matched) {
            claimed.add(matched);
            desired.push(matched);
          }
        }
        if (desired.length === 0) {
          for (let i = start; i <= end; i += 1) {
            const child = state.ordered[i];
            if (!child) continue;
            claimed.add(child);
            desired.push(child);
          }
        }
        for (const child of desired) {
          if (slice.logicalParent) {
            (
              child as { __edLogicalParent?: HTMLElement | null }
            ).__edLogicalParent = slice.logicalParent;
          }
          if (slice.stripNodeKey) {
            if (child.hasAttribute('data-editor-node-key')) {
              child.removeAttribute('data-editor-node-key');
            }
            if (child.hasAttribute('data-node-key')) {
              child.removeAttribute('data-node-key');
            }
          }
        }
        let sliceInOrder = true;
        let idxInHost = 0;
        for (const ch of slice.host
          .children as unknown as Iterable<HTMLElement>) {
          if (desired[idxInHost] === ch) {
            idxInHost += 1;
          } else if (claimed.has(ch)) {
            sliceInOrder = false;
            break;
          }
        }
        if (!sliceInOrder || idxInHost !== desired.length) {
          for (const child of desired) {
            if (child !== slice.host && !child.contains(slice.host)) {
              slice.host.appendChild(child);
            }
          }
        }
      }
      const expectedContent: HTMLElement[] = [];
      for (const child of state.ordered) {
        if (claimed.has(child)) {
          if (slices.size > 0) {
            expectedContent.push(getSlicePlaceholder(child));
          }
        } else {
          expectedContent.push(child);
        }
      }
      let contentInOrder =
        contentDOM.children.length === expectedContent.length;
      if (contentInOrder) {
        for (let i = 0; i < expectedContent.length; i += 1) {
          if (contentDOM.children[i] !== expectedContent[i]) {
            contentInOrder = false;
            break;
          }
        }
      }
      if (!contentInOrder) {
        for (const ch of Array.from(contentDOM.children)) {
          if (
            isSlicePlaceholder(ch) &&
            !expectedContent.includes(ch as HTMLElement) &&
            ch.parentNode === contentDOM
          ) {
            ch.remove();
          }
        }
        for (const child of expectedContent) {
          if (child !== contentDOM && !child.contains(contentDOM)) {
            contentDOM.appendChild(child);
          }
        }
      }
      restoreDOMSelectionIfDisturbed(contentDOM.ownerDocument, savedSel);
    },
    restore: () => {
      const domSel = getDocumentSelection(contentDOM.ownerDocument);
      const savedSel =
        domSel &&
        domSel.rangeCount > 0 &&
        domSel.anchorNode &&
        domSel.focusNode &&
        (contentDOM.contains(domSel.anchorNode) ||
          contentDOM.contains(domSel.focusNode) ||
          state.ordered.some(
            (ch) =>
              ch.contains(domSel.anchorNode) || ch.contains(domSel.focusNode)
          ))
          ? {
              anchorNode: domSel.anchorNode,
              anchorOffset: domSel.anchorOffset,
              focusNode: domSel.focusNode,
              focusOffset: domSel.focusOffset,
            }
          : null;
      const ordered = state.ordered.filter(
        (ch) =>
          !isSlicePlaceholder(ch) &&
          (ch.getAttribute('data-editor-node') === 'element' ||
            ch.getAttribute('data-editor-widget') === 'element' ||
            ch.hasAttribute('data-widget-key'))
      );
      state.ordered = ordered;
      for (const ch of Array.from(contentDOM.children)) {
        if (isSlicePlaceholder(ch) && ch.parentNode === contentDOM) {
          ch.remove();
        }
      }
      let inOrder = contentDOM.children.length === ordered.length;
      if (inOrder) {
        for (let i = 0; i < ordered.length; i += 1) {
          if (contentDOM.children[i] !== ordered[i]) {
            inOrder = false;
            break;
          }
        }
      }
      if (!inOrder) {
        for (const child of ordered) {
          if (child !== contentDOM && !child.contains(contentDOM)) {
            contentDOM.appendChild(child);
          }
        }
      }
      restoreDOMSelectionIfDisturbed(contentDOM.ownerDocument, savedSel);
    },
    slices,
  };
  host.__edSliceState = state;
  return state;
}

function DirectCellContentHost({
  childCount,
  contentDOM,
}: {
  readonly childCount: number;
  readonly contentDOM: HTMLElement | null;
}): React.ReactElement | null {
  const markerRef = useRef<HTMLSpanElement | null>(null);
  const entryRef = useRef<{
    readonly contentDOM: HTMLElement;
    readonly entry: SlicedContentEntry;
    readonly state: ReturnType<typeof ensureSlicedContentState>;
  } | null>(null);

  useLayoutEffect(() => {
    const marker = markerRef.current;
    const cellEl = marker?.parentElement ?? null;
    if (!cellEl || !contentDOM) return undefined;
    const state = ensureSlicedContentState(contentDOM);
    const entry: SlicedContentEntry = {
      from: 0,
      host: cellEl,
      to: Number.MAX_SAFE_INTEGER,
    };
    state.slices.add(entry);
    entryRef.current = { contentDOM, entry, state };
    return () => {
      if (entryRef.current?.entry === entry) {
        entryRef.current = null;
      }
      state.slices.delete(entry);
      state.reslice();
    };
  }, [contentDOM]);

  useLayoutEffect(() => {
    const active = entryRef.current;
    if (!active || active.contentDOM !== contentDOM) return;
    const { state } = active;
    if (state.ordered.length !== childCount) {
      const seen = new Set(state.ordered);
      for (const ch of contentDOM.children as unknown as Iterable<HTMLElement>) {
        if (
          ch.getAttribute('data-foreign-surface') !== 'sliced-slot' &&
          (ch.getAttribute('data-editor-node') === 'element' ||
            ch.getAttribute('data-editor-widget') === 'element' ||
            ch.hasAttribute('data-widget-key')) &&
          !seen.has(ch)
        ) {
          state.ordered.push(ch);
          seen.add(ch);
        }
      }
    }
    state.reslice();
  }, [childCount, contentDOM]);

  if (!contentDOM) return null;
  return React.createElement('span', {
    'data-editor-cell-slice-marker': 'true',
    ref: markerRef,
    style: { display: 'none' },
  });
}

function ContentDOMSliceHost({
  childCount,
  childKey,
  contentDOM,
  from,
  logicalParent,
  stripNodeKey,
  to,
}: {
  readonly childCount: number;
  readonly childKey?: string;
  readonly contentDOM: HTMLElement | null;
  readonly from: number;
  readonly logicalParent?: HTMLElement | null;
  readonly stripNodeKey?: boolean;
  readonly to: number;
}): React.ReactElement | null {
  const hostRef = useRef<HTMLSpanElement | null>(null);
  const entryRef = useRef<{
    readonly contentDOM: HTMLElement;
    readonly entry: SlicedContentEntry;
    readonly state: ReturnType<typeof ensureSlicedContentState>;
  } | null>(null);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host || !contentDOM) return undefined;
    const state = ensureSlicedContentState(contentDOM);
    const entry: SlicedContentEntry = {
      ...(childKey !== undefined ? { childKey } : {}),
      from,
      host,
      ...(logicalParent !== undefined ? { logicalParent } : {}),
      ...(stripNodeKey ? { stripNodeKey: true } : {}),
      to,
    };
    state.slices.add(entry);
    entryRef.current = { contentDOM, entry, state };
    return () => {
      if (entryRef.current?.entry === entry) {
        entryRef.current = null;
      }
      state.slices.delete(entry);
      state.reslice();
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Only register/unregister slice entry on mount/contentDOM change; next effect updates range fields in place.
  }, [contentDOM]);

  useLayoutEffect(() => {
    const active = entryRef.current;
    if (!active || active.contentDOM !== contentDOM) return;
    const { entry, state } = active;
    // Sync any newly added direct children from contentDOM into ordered list
    if (state.ordered.length !== childCount) {
      const seen = new Set(state.ordered);
      for (const ch of contentDOM.children as unknown as Iterable<HTMLElement>) {
        if (
          ch.getAttribute('data-foreign-surface') !== 'sliced-slot' &&
          (ch.getAttribute('data-editor-node') === 'element' ||
            ch.getAttribute('data-editor-widget') === 'element' ||
            ch.hasAttribute('data-widget-key')) &&
          !seen.has(ch)
        ) {
          state.ordered.push(ch);
          seen.add(ch);
        }
      }
    }
    entry.from = from;
    entry.to = to;
    entry.childKey = childKey;
    entry.logicalParent = logicalParent;
    entry.stripNodeKey = stripNodeKey ? true : undefined;
    state.reslice();
  }, [childCount, childKey, contentDOM, from, logicalParent, stripNodeKey, to]);
  if (!contentDOM) return null;
  return React.createElement('span', {
    'data-editor-content-slice': `${from}-${to}`,
    ref: hostRef,
    style: { display: 'contents' },
  });
}

function ContentDOMHost({
  contentDOM,
  nodeType,
  path,
}: {
  readonly contentDOM: HTMLElement | null;
  readonly nodeType?: string;
  readonly path?: Path;
}): React.ReactElement | null {
  const hostRef = useRef<HTMLElement | null>(null);
  const readOnly = useContext(PortalReadOnlyContext);
  const editor = useEditor();
  const elementCtx = useContext(ElementContext);
  const effectivePath = path ?? elementCtx?.path;
  const root = elementCtx?.root;
  const readOnlyRef = useRef(readOnly);
  const pathRef = useRef(effectivePath);
  const rootRef = useRef(root);

  useLayoutEffect(() => {
    readOnlyRef.current = readOnly;
    pathRef.current = effectivePath;
    rootRef.current = root;
  });

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host || !contentDOM) return undefined;
    const prevParent = contentDOM.parentNode;
    const prevNextSibling = contentDOM.nextSibling;
    const restoreParent =
      prevParent && prevParent !== host
        ? prevParent
        : contentDOM.closest?.('[data-widget-key]');
    const editable = host.isConnected
      ? host.closest<HTMLElement>('[data-editor="true"]')
      : null;
    const wasEditableFocused = isEditableFocusedElement(editable);
    const savedSel =
      host.isConnected && prevParent !== host
        ? snapshotDOMSelectionInSubtree(contentDOM)
        : null;
    if (
      restoreParent instanceof HTMLElement &&
      restoreParent.hasAttribute('data-widget-key')
    ) {
      linkWidgetContentDOM(contentDOM, restoreParent);
    }
    if (prevParent !== host) host.appendChild(contentDOM);
    const isInlineCodeHost =
      nodeType === 'codeBlock' ||
      nodeType === 'code_block' ||
      host.parentElement?.tagName === 'CODE';
    const prevDisplay = contentDOM.style.display;
    let changedDisplay = false;
    if (isInlineCodeHost && contentDOM.style.display === 'contents') {
      setElementDisplay(contentDOM, 'inline');
      changedDisplay = true;
    }
    syncContentDOMEditable(host, contentDOM, readOnlyRef.current);
    const restored = host.isConnected
      ? restoreDOMSelectionIfDisturbed(contentDOM.ownerDocument, savedSel)
      : false;
    const isFocused =
      host.isConnected &&
      (wasEditableFocused || isEditableFocusedElement(editable));
    if (isFocused && !readOnlyRef.current && editable) {
      const sel = editor.read.selection();
      const viewRoot = rootRef.current === 'main' ? undefined : rootRef.current;
      const selRoot =
        sel && 'root' in sel
          ? sel.root === 'main'
            ? undefined
            : sel.root
          : undefined;
      const widgetPath = pathRef.current;
      const anchorInWidget = Boolean(
        sel?.kind === 'text' &&
        selRoot === viewRoot &&
        widgetPath &&
        isPathPrefix(widgetPath, sel.anchor.path)
      );
      const focusInWidget = Boolean(
        sel?.kind === 'text' &&
        selRoot === viewRoot &&
        widgetPath &&
        isPathPrefix(widgetPath, sel.focus.path)
      );
      if (anchorInWidget || focusInWidget) {
        const domSel = getDocumentSelection(contentDOM.ownerDocument);
        const domMatchesWidget = Boolean(
          domSel &&
          domSel.rangeCount > 0 &&
          domSel.anchorNode &&
          domSel.focusNode &&
          (!anchorInWidget || contentDOM.contains(domSel.anchorNode)) &&
          (!focusInWidget || contentDOM.contains(domSel.focusNode))
        );
        if (restored || changedDisplay || !domMatchesWidget) {
          const domHost = editor.getPort(DOMHostPort);
          if (domHost?.editable() === editable) {
            domHost.focus({ preventScroll: true });
          }
          if (sel) {
            writeSelectionToMountedEditable(
              editor,
              viewRoot ?? 'main',
              editable,
              sel
            );
          }
        }
      }
    }
    return () => {
      if (changedDisplay) {
        setElementDisplay(contentDOM, prevDisplay);
      }
      if (
        contentDOM.parentNode === host &&
        restoreParent &&
        restoreParent !== host
      ) {
        const cleanupSavedSel = snapshotDOMSelectionInSubtree(contentDOM);
        clearWidgetContentDOMLogicalParent(contentDOM, restoreParent);
        if (
          prevNextSibling?.parentNode === restoreParent &&
          'before' in prevNextSibling
        ) {
          prevNextSibling.before(contentDOM);
        } else {
          restoreParent.appendChild(contentDOM);
        }
        if (restoreParent.isConnected) {
          restoreDOMSelectionIfDisturbed(
            contentDOM.ownerDocument,
            cleanupSavedSel
          );
        }
      }
    };
  }, [contentDOM, editor, nodeType]);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!contentDOM) return;
    syncContentDOMEditable(host, contentDOM, readOnly);
  }, [contentDOM, readOnly]);

  if (!contentDOM) return null;
  const isCodeHost = nodeType === 'codeBlock' || nodeType === 'code_block';
  const isMediaCaptionHost =
    nodeType === 'image' ||
    nodeType === 'video' ||
    nodeType === 'audio' ||
    nodeType === 'file' ||
    nodeType === 'mediaEmbed';
  const hostTag = nodeType === 'ul' || nodeType === 'ol' ? 'li' : 'span';
  return React.createElement(hostTag, {
    contentEditable: readOnly ? 'false' : undefined,
    'data-editor-content-host': 'true',
    ref: hostRef,
    style:
      isCodeHost || isMediaCaptionHost ? undefined : { display: 'contents' },
    suppressContentEditableWarning: true,
  });
}

interface ContentBoundarySlotProps {
  readonly boundaryId?: string;
  readonly children?: React.ReactNode;
  readonly copyPolicy?: 'exclude' | 'model' | (string & {});
  readonly mounted?: boolean;
  readonly onMaterialize?: HiddenBoundaryEntry['onMaterialize'];
  readonly renderPlaceholder?: () => React.ReactNode;
  readonly scope?: {
    readonly from?: number;
    readonly to?: number;
    readonly type?: 'children' | 'self';
  };
  readonly selectionPolicy?: 'materialize' | 'model' | 'skip' | (string & {});
}

function ContentBoundaryHost({
  boundaryId,
  childCount: propChildCount,
  children,
  contentDOM: propContentDOM,
  copyPolicy,
  mounted,
  onMaterialize,
  ownerPath: propOwnerPath,
  renderChildrenRange: propRenderChildrenRange,
  renderPlaceholder,
  scope,
  selectionPolicy,
  wrappedContentSlot: propWrappedContentSlot,
}: ContentBoundarySlotProps & {
  readonly childCount: number;
  readonly contentDOM: HTMLElement | null;
  readonly ownerPath: Path;
  readonly renderChildrenRange: (range?: {
    readonly from?: number;
    readonly to?: number;
  }) => React.ReactNode;
  readonly wrappedContentSlot: React.ReactElement | null;
}): React.ReactElement | null {
  const registry = useContext(HiddenBoundaryRegistryContext);
  const ownerCtx = useContext(ContentBoundaryOwnerContext);
  const childCount = ownerCtx?.childCount ?? propChildCount;
  const contentDOM = ownerCtx?.contentDOM ?? propContentDOM;
  const ownerPath = ownerCtx?.ownerPath ?? propOwnerPath;
  const renderChildrenRange =
    ownerCtx?.renderChildrenRange ?? propRenderChildrenRange;
  const wrappedContentSlot =
    ownerCtx?.wrappedContentSlot ?? propWrappedContentSlot;
  const isHidden = mounted === false;
  const scopeType = scope?.type ?? 'self';
  const fromIdx =
    scopeType === 'children' ? Math.max(0, scope?.from ?? 0) : undefined;
  const toIdx =
    scopeType === 'children'
      ? Math.max(
          fromIdx ?? 0,
          Math.min(
            Math.max(0, childCount - 1),
            scope?.to ?? scope?.from ?? Math.max(0, childCount - 1)
          )
        )
      : undefined;
  const resolvedBoundaryId =
    boundaryId ??
    `boundary:${ownerPath.join('.')}:${
      scopeType === 'children' ? `${fromIdx}-${toIdx}` : 'self'
    }`;
  const explicitCopyPolicy: 'exclude' | 'model' | undefined =
    copyPolicy === 'exclude'
      ? 'exclude'
      : copyPolicy === 'model'
        ? 'model'
        : undefined;
  const resolvedCopyPolicy: 'exclude' | 'model' =
    copyPolicy === 'exclude' ? 'exclude' : 'model';
  const resolvedSelectionPolicy: 'materialize' | 'model' | 'skip' =
    selectionPolicy === 'materialize'
      ? 'materialize'
      : selectionPolicy === 'model'
        ? 'model'
        : 'skip';
  const onMaterializeRef = useRef(onMaterialize);
  onMaterializeRef.current = onMaterialize;
  const ownerPathKey = ownerPath.join(',');

  useLayoutEffect(() => {
    if (!isHidden || !contentDOM) return undefined;
    return retainHiddenContentDOMDetach(contentDOM);
  }, [contentDOM, isHidden]);

  useLayoutEffect(() => {
    if (!isHidden || !registry) return undefined;
    const basePath =
      ownerPathKey.length > 0 ? ownerPathKey.split(',').map(Number) : [];
    const fromPath =
      scopeType === 'children' && fromIdx !== undefined
        ? [...basePath, fromIdx]
        : basePath;
    const toPath =
      scopeType === 'children' && toIdx !== undefined
        ? [...basePath, toIdx]
        : basePath;
    const regKey = `${resolvedBoundaryId}:${ownerPathKey}:${fromIdx ?? ''}:${toIdx ?? ''}`;
    return registry.register(regKey, {
      boundaryId: resolvedBoundaryId,
      copyPolicy: resolvedCopyPolicy,
      fromPath,
      onMaterialize: (payload) => onMaterializeRef.current?.(payload),
      ownerPath: basePath,
      selectionPolicy: resolvedSelectionPolicy,
      toPath,
    });
  }, [
    fromIdx,
    isHidden,
    ownerPathKey,
    registry,
    resolvedBoundaryId,
    resolvedCopyPolicy,
    resolvedSelectionPolicy,
    scopeType,
    toIdx,
  ]);

  if (isHidden) {
    const baseFrom = fromIdx ?? 0;
    const slotCount =
      scopeType === 'children' && fromIdx !== undefined && toIdx !== undefined
        ? Math.max(0, toIdx - fromIdx + 1)
        : 0;
    const hiddenSlots: React.ReactElement[] = [];
    for (let i = 0; i < slotCount; i += 1) {
      hiddenSlots.push(
        React.createElement('span', {
          'data-editor-hidden-slot': 'true',
          'data-editor-node': 'element',
          key: `hs-${baseFrom + i}`,
          style: { display: 'none' },
        })
      );
    }
    return React.createElement(
      'span',
      {
        contentEditable: false,
        'data-editor-dom-coverage-boundary': resolvedBoundaryId,
        ...(explicitCopyPolicy
          ? { 'data-editor-dom-coverage-copy-policy': explicitCopyPolicy }
          : {}),
        'data-editor-dom-coverage-edge':
          scopeType === 'self' ? 'owner' : 'anchor',
        suppressContentEditableWarning: true,
      },
      ...hiddenSlots,
      typeof renderPlaceholder === 'function' ? renderPlaceholder() : null
    );
  }
  if (children !== undefined) {
    return React.createElement(Fragment, null, children);
  }
  if (scopeType === 'children') {
    return React.createElement(
      Fragment,
      null,
      renderChildrenRange({ from: scope?.from, to: scope?.to })
    );
  }
  return wrappedContentSlot;
}

function isValidReactComponent(
  value: unknown
): value is React.ComponentType<any> {
  if (typeof value === 'function') return true;
  if (typeof value !== 'object' || value === null || !('$$typeof' in value)) {
    return false;
  }
  const tag = (value as { readonly $$typeof?: unknown }).$$typeof;
  return tag !== REACT_EL && tag !== REACT_TRANSITIONAL_EL;
}

interface NodeWrapperDescriptor {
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

function collectNodeWrapperDescriptors(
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
    const runtimeSlots = editor.plugin(entry.handle).slots as
      | Readonly<Record<string, unknown>>
      | undefined;
    addRaw(runtimeSlots?.[slotName], entry.key);
  }
  return out;
}

function subscribePluginAndEditor(
  editor: Editor,
  pluginKey: string,
  onChange: () => void
): () => void {
  const entry = editor.kit.pluginsByKey.get(pluginKey);
  const unsubStore = entry
    ? editor.use(entry.handle).state.subscribe(onChange)
    : () => {};
  const unsubEd = editor.subscribe(onChange);
  return () => {
    unsubStore();
    unsubEd();
  };
}

function StableNodeWrapperProxy({
  __wrapperImpl: Impl,
  ...innerProps
}: any): React.ReactNode {
  return Impl ? Impl(innerProps) : innerProps.children;
}

function ensureBlockVoidZeroWidthText(contentDOM: HTMLElement): void {
  const doc = contentDOM.ownerDocument;
  contentDOM.textContent = '';
  const textSpan = doc.createElement('span');
  textSpan.setAttribute('data-editor-node', 'text');
  const zw = doc.createElement('span');
  zw.setAttribute('data-editor-zero-width', 'z');
  zw.textContent = '\uFEFF';
  textSpan.appendChild(zw);
  contentDOM.appendChild(textSpan);
}

const DEFAULT_CONTENT_BOUNDARY_OWNER_PROPS = {
  childCount: 0,
  contentDOM: null as HTMLElement | null,
  ownerPath: [] as Path,
  renderChildrenRange: () => null as React.ReactNode,
  wrappedContentSlot: null as React.ReactElement | null,
};

const stableContentBoundarySlot = (opts?: ContentBoundarySlotProps) =>
  React.createElement(ContentBoundaryHost, {
    ...DEFAULT_CONTENT_BOUNDARY_OWNER_PROPS,
    ...opts,
  });

function getTableChildContainer(el: HTMLElement | null): HTMLElement | null {
  if (!el) return null;
  const tracked = (el as { readonly __edWidgetContent?: HTMLElement | null })
    .__edWidgetContent;
  if (tracked) return tracked;
  for (const ch of el.children as unknown as Iterable<HTMLElement>) {
    if (ch.getAttribute('data-widget-content') === 'true') return ch;
  }
  const tableBody = el.querySelector<HTMLElement>(
    ':scope > table > tbody[data-widget-content="true"]'
  );
  if (tableBody) return tableBody;
  return el;
}

function getDirectTableDomChildren(parent: HTMLElement | null): HTMLElement[] {
  if (!parent) return [];
  const sliceState = (
    parent as {
      readonly __edSliceState?: { readonly ordered: HTMLElement[] };
    }
  ).__edSliceState;
  if (sliceState && sliceState.ordered.length > 0) {
    const seen = new Set(sliceState.ordered);
    for (const ch of parent.children as unknown as Iterable<HTMLElement>) {
      if (
        ch.getAttribute('data-foreign-surface') !== 'sliced-slot' &&
        (ch.getAttribute('data-editor-node') === 'element' ||
          ch.hasAttribute('data-widget-key')) &&
        !seen.has(ch)
      ) {
        sliceState.ordered.push(ch);
        seen.add(ch);
      }
    }
    return sliceState.ordered;
  }
  const out: HTMLElement[] = [];
  for (const ch of parent.children as unknown as Iterable<HTMLElement>) {
    if (
      ch.getAttribute('data-foreign-surface') !== 'sliced-slot' &&
      (ch.getAttribute('data-editor-node') === 'element' ||
        ch.hasAttribute('data-widget-key'))
    ) {
      out.push(ch);
    }
  }
  return out;
}

function observeDecorationSources(
  decorationSources: readonly StructuralDecorationSource[],
  editor: Editor,
  triggerRefresh: () => void
): () => void {
  const cleanups: Array<() => void> = [];
  let hasObserver = false;
  for (const source of decorationSources) {
    if (typeof source.observe === 'function') {
      try {
        hasObserver = true;
        const dispose = source.observe({ editor, refresh: triggerRefresh });
        if (typeof dispose === 'function') cleanups.push(dispose);
      } catch {
        // isolate observer errors
      }
    }
    if (typeof source.subscribe === 'function') {
      try {
        hasObserver = true;
        const dispose = source.subscribe(triggerRefresh);
        if (typeof dispose === 'function') cleanups.push(dispose);
      } catch {
        // isolate subscriber errors
      }
    }
  }
  if (hasObserver) {
    triggerRefresh();
  }
  return () => {
    for (const dispose of cleanups) {
      try {
        dispose();
      } catch {
        // ignore cleanup errors
      }
    }
  };
}

function NodeWrapperApplier({
  children,
  descriptor,
  editor,
  node,
  nodeKey,
  path,
  root,
  slots,
}: {
  readonly children: React.ReactElement;
  readonly descriptor: NodeWrapperDescriptor;
  readonly editor: Editor;
  readonly node: ElementNode;
  readonly nodeKey: NodeKey;
  readonly path: Path;
  readonly root?: string;
  readonly slots?: Readonly<Record<string, unknown>>;
}): React.ReactElement {
  const subscribe = useCallback(
    (onChange: () => void) =>
      subscribePluginAndEditor(editor, descriptor.pluginKey, onChange),
    [descriptor.pluginKey, editor]
  );
  const subscribeEd = useCallback(
    (onChange: () => void) => editor.subscribe(onChange),
    [editor]
  );
  const getSnapshot = () => {
    const entry = editor.kit.pluginsByKey.get(descriptor.pluginKey);
    return entry ? editor.use(entry.handle).state.snapshot() : null;
  };
  const wrapSnapshot = useSyncExternalStore(
    subscribe,
    getSnapshot,
    getSnapshot
  );
  if (wrapSnapshot === undefined) {
    // keep snapshot read live for React Compiler
  }
  const fallbackPathKey = path.join(',');
  const livePathKey = useSyncExternalStore(
    subscribeEd,
    () =>
      (
        editor.read.nodes.path(node, root) ??
        editor.read.nodes.path(nodeKey, root) ??
        path
      ).join(','),
    () => fallbackPathKey
  );
  const livePath = useMemo(
    () => livePathKey.split(',').map(Number),
    [livePathKey]
  );

  if (descriptor.match) {
    try {
      if (
        !descriptor.match({
          editor,
          element: node,
          node,
          path: livePath,
          renderPath: livePath,
        })
      ) {
        return children;
      }
    } catch {
      return children;
    }
  }
  const wrapperProps = {
    children,
    editor,
    element: node,
    node,
    nodeKey,
    path: livePath,
    renderPath: livePath,
    ...(slots ? { slots } : {}),
  };
  let out: React.ReactElement = children;
  if (descriptor.isFactory && typeof descriptor.component === 'function') {
    const res = (descriptor.component as (p: typeof wrapperProps) => unknown)(
      wrapperProps
    );
    if (typeof res === 'function') {
      const rawListType = (node as Record<string, unknown>).listType;
      const listTypeKey =
        typeof rawListType === 'string' ||
        typeof rawListType === 'number' ||
        typeof rawListType === 'boolean'
          ? String(rawListType)
          : '';
      out = React.createElement(
        StableNodeWrapperProxy,
        {
          ...wrapperProps,
          __wrapperImpl: res as (props: any) => React.ReactNode,
          key: `factory:${res.name || 'anon'}:${listTypeKey}`,
        },
        children
      );
    } else if (React.isValidElement(res)) {
      out = res;
    }
  } else {
    const Wrapper = descriptor.component;
    out = React.createElement(Wrapper, wrapperProps, children);
  }
  return createElement(
    ElementContext.Provider,
    { value: { element: node, nodeKey, path: livePath, root } },
    out
  );
}

function matchesInjectTargetPlugin(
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

function applyInjectNodeProps(
  editor: Editor,
  node: ElementNode,
  path: readonly number[],
  attrs: Record<string, unknown>
): void {
  if (!editor.kit.injects || editor.kit.injects.length === 0) return;
  for (const entry of editor.kit.injects) {
    const rawInject = entry.inject;
    const targetPlugins =
      entry.targetPlugins ??
      (rawInject.targetPlugins as readonly unknown[] | undefined);
    if (!matchesInjectTargetPlugin(targetPlugins, node.type)) {
      continue;
    }
    const nodePropsCfg = rawInject.nodeProps as
      | {
          readonly nodeKey?: string;
          readonly query?: (ctx: Record<string, unknown>) => boolean;
          readonly transformProps?: (ctx: Record<string, unknown>) => unknown;
        }
      | undefined;
    if (typeof nodePropsCfg?.transformProps !== 'function') continue;
    const propKey =
      typeof nodePropsCfg.nodeKey === 'string'
        ? nodePropsCfg.nodeKey
        : undefined;
    const nodeValue = propKey !== undefined ? node[propKey] : undefined;
    if (propKey !== undefined && nodeValue === undefined) continue;
    const injectCtx = {
      editor,
      element: node,
      node,
      nodeProps: { ...attrs, element: node, node, path },
      nodeValue,
      ...(entry.options ? { options: entry.options } : {}),
      path,
      props: attrs,
    };
    if (typeof nodePropsCfg.query === 'function') {
      let matched = false;
      try {
        matched = Boolean(nodePropsCfg.query(injectCtx));
      } catch {
        matched = false;
      }
      if (!matched) continue;
    }
    try {
      const extra = nodePropsCfg.transformProps(injectCtx);
      if (extra && typeof extra === 'object') {
        for (const [k, v] of Object.entries(extra as Record<string, unknown>)) {
          if (v === undefined) continue;
          if (
            k === 'style' &&
            v &&
            typeof v === 'object' &&
            !Array.isArray(v)
          ) {
            attrs.style = {
              ...(attrs.style && typeof attrs.style === 'object'
                ? attrs.style
                : undefined),
              ...(v as Record<string, unknown>),
            };
          } else if (k === 'className' && typeof v === 'string') {
            const prev =
              typeof attrs.className === 'string' ? attrs.className : '';
            attrs.className = !prev
              ? v
              : v === prev || v.startsWith(`${prev} `)
                ? v
                : prev.includes(v)
                  ? prev
                  : `${prev} ${v}`;
          } else {
            attrs[k] = v;
          }
        }
      }
    } catch {
      // Isolate third-party transformProps errors
    }
  }
}

function adaptRegistryComponent(
  TargetComponent: React.ComponentType<any>,
  sliceBlockChildren = false
): React.ComponentType<WidgetComponentProps<any>> {
  const cache = sliceBlockChildren
    ? REGISTRY_SLICE_ADAPTER_CACHE
    : REGISTRY_ADAPTER_CACHE;
  const cached = cache.get(TargetComponent as object);
  if (cached) return cached;

  const AdaptedComponent: React.ComponentType<WidgetComponentProps<any>> = ({
    contentDOM,
    editor,
    node,
    nodeKey,
  }) => {
    const inheritedRenderers = React.useContext(PlateViewRenderersContext);
    const portalContainer = useContext(PortalContainerContext);
    const placeholderConfig = useContext(PortalPlaceholderContext);
    const readOnly = useContext(PortalReadOnlyContext);
    const { root } = inheritedRenderers;
    const subscribeLivePath = useCallback(
      (onChange: () => void) => editor.subscribe(onChange),
      [editor]
    );
    const livePathKey = useSyncExternalStore(
      subscribeLivePath,
      () =>
        (
          editor.read.nodes.path(node, root) ??
          editor.read.nodes.path(nodeKey, root) ?? [0]
        ).join(','),
      () => '0'
    );
    const path = useMemo(
      () => livePathKey.split(',').map(Number),
      [livePathKey]
    );
    const [preservedContentDOM, setPreservedContentDOM] =
      useState<HTMLElement | null>(contentDOM);
    if (contentDOM && contentDOM !== preservedContentDOM) {
      setPreservedContentDOM(contentDOM);
    }
    const effectiveContentDOM = contentDOM ?? preservedContentDOM;
    const isVoid = editor.kit.schema.isVoid(node.type);
    const isInline = editor.kit.schema.isInline(node.type);
    const isBlockVoid = isVoid && !isInline;
    const hasInjects = Boolean(
      editor.kit.injects && editor.kit.injects.length > 0
    );
    const isEmptyBlock =
      !isVoid &&
      !isInline &&
      node.children.length === 1 &&
      isTextNode(node.children[0]) &&
      node.children[0].text.length === 0;
    const [injectTick, bumpInjectTick] = useReducer((t: number) => t + 1, 0);
    useLayoutEffect(() => {
      if (!hasInjects || !isEmptyBlock) return undefined;
      const bump = () => bumpInjectTick();
      const unsubCommit = editor.subscribe((commit) => {
        if (commit.selectionChanged || commit.docChanged) bump();
      });
      const unsubFlags = subscribeEditorViewState(editor, bump);
      const unsubFocus = subscribeRootFocus(editor, bump);
      return () => {
        unsubCommit();
        unsubFlags();
        unsubFocus();
      };
    }, [editor, hasInjects, isEmptyBlock]);
    useLayoutEffect(() => {
      const hostEl =
        portalContainer?.parentElement ??
        (contentDOM?.closest?.('[data-widget-key]') as HTMLElement | null) ??
        null;
      let onHostPointerDownCapture: ((event: PointerEvent) => void) | null =
        null;
      if (hostEl) {
        if (isVoid) {
          if (hostEl.getAttribute('data-editor-void') !== 'true') {
            hostEl.setAttribute('data-editor-void', 'true');
          }
        } else if (hostEl.hasAttribute('data-editor-void')) {
          hostEl.removeAttribute('data-editor-void');
        }
        if (isBlockVoid && !readOnly) {
          if (hostEl.getAttribute('draggable') !== 'true') {
            hostEl.setAttribute('draggable', 'true');
          }
          onHostPointerDownCapture = (event: PointerEvent) => {
            const { target } = event;
            const pressInEditable =
              target instanceof HTMLElement &&
              (isNativeTextControlElement(target) ||
                Boolean(target.closest('input, textarea, select')) ||
                Boolean(
                  target.isContentEditable &&
                  (() => {
                    const nearestEd = target.closest('[data-editor="true"]');
                    return (
                      nearestEd !== null &&
                      nearestEd !== hostEl &&
                      hostEl.contains(nearestEd)
                    );
                  })()
                ));
            hostEl.style.setProperty(
              '-webkit-user-drag',
              pressInEditable ? 'none' : ''
            );
          };
          hostEl.addEventListener(
            'pointerdown',
            onHostPointerDownCapture,
            true
          );
        } else if (hostEl.hasAttribute('draggable')) {
          hostEl.removeAttribute('draggable');
        }
      }
      if (isVoid && contentDOM && isBlockVoid) {
        const hasEditableContent =
          (contentDOM.textContent ?? '').replaceAll('\uFEFF', '').length > 0 ||
          contentDOM.querySelector(
            '[data-editor-node="element"], [data-widget-key]'
          ) !== null;
        if (!hasEditableContent) {
          const existingZw = contentDOM.querySelector<HTMLElement>(
            '[data-editor-zero-width]'
          );
          if (
            !existingZw ||
            existingZw.getAttribute('data-editor-zero-width') !== 'z' ||
            existingZw.querySelector('br') !== null
          ) {
            ensureBlockVoidZeroWidthText(contentDOM);
          }
        }
      }
      return () => {
        if (hostEl && onHostPointerDownCapture) {
          hostEl.removeEventListener(
            'pointerdown',
            onHostPointerDownCapture,
            true
          );
          hostEl.style.removeProperty('-webkit-user-drag');
        }
      };
    }, [contentDOM, isBlockVoid, isVoid, portalContainer, readOnly]);
    const rawContentSlot =
      isVoid && isInline
        ? null
        : React.createElement(ContentDOMHost, {
            contentDOM: effectiveContentDOM,
            nodeType: node.type,
            path,
          });
    const contentSlot =
      !isVoid && placeholderConfig
        ? React.createElement(
            PlaceholderPortalWrapper,
            {
              disableDefaultStyles: placeholderConfig.disableDefaultStyles,
              placeholder: placeholderConfig.placeholder,
              renderPlaceholder: placeholderConfig.renderPlaceholder,
              showPlaceholder: placeholderConfig.showPlaceholder,
            },
            rawContentSlot
          )
        : rawContentSlot;
    const baseAttrs: Record<string, unknown> = {
      ...(isVoid
        ? {
            contentEditable: false,
            ...(isInline ? { 'data-editor-inline': true } : {}),
            suppressContentEditableWarning: true,
          }
        : {}),
      'data-node-key': String(nodeKey),
      'data-node-type': node.type,
    };

    if (injectTick >= 0) {
      applyInjectNodeProps(editor, node, path, baseAttrs);
    }

    const pluginEntry = editor.kit.pluginsByKey.get(node.type);
    const plugin = pluginEntry ? editor.plugin(pluginEntry.handle) : undefined;
    const earlyChildWrapperSlots = {
      contentBoundary: stableContentBoundarySlot,
      contentRoot: createContentRootSlot(
        editor,
        node,
        inheritedRenderers,
        contentSlot,
        path,
        root
      ),
    };
    const childWrappers = isVoid
      ? []
      : collectNodeWrapperDescriptors(editor, 'wrapNodeChildren');
    let wrappedContentSlot: React.ReactElement | null = contentSlot;
    for (
      let i = childWrappers.length - 1;
      i >= 0 && wrappedContentSlot;
      i -= 1
    ) {
      wrappedContentSlot = (
        <NodeWrapperApplier
          key={`wnc-${childWrappers[i].pluginKey}-${i}`}
          descriptor={childWrappers[i]}
          editor={editor}
          node={node}
          nodeKey={nodeKey}
          path={path}
          root={root}
          slots={earlyChildWrapperSlots}
        >
          {wrappedContentSlot}
        </NodeWrapperApplier>
      );
    }
    const isTableWidget =
      node.type === 'table' &&
      contentDOM !== null &&
      Array.isArray(node.children) &&
      node.children.length > 0;

    const tablePathRef = useRef(path);
    const tableReadOnlyRef = useRef(readOnly);
    useLayoutEffect(() => {
      tablePathRef.current = path;
      tableReadOnlyRef.current = readOnly;
    }, [path, readOnly]);
    useLayoutEffect(() => {
      if (!isTableWidget || !contentDOM) return undefined;
      const release = retainHiddenContentDOMDetach(contentDOM);
      const sel = editor.read.selection();
      if (
        sel?.kind === 'text' &&
        !tableReadOnlyRef.current &&
        isPathPrefix(tablePathRef.current, sel.anchor.path)
      ) {
        const domHost = editor.getPort(DOMHostPort);
        const editableEl = domHost?.editable?.() ?? null;
        if (
          editableEl instanceof HTMLElement &&
          isEditableFocusedElement(editableEl)
        ) {
          domHost?.focus?.({ preventScroll: true });
        }
      }
      return release;
    }, [contentDOM, editor, isTableWidget]);

    const resolveTableComp = (
      type: string
    ): React.ComponentType<any> | undefined => {
      const comps = editor.kit.components;
      if (!comps) return undefined;
      const direct = comps.get(type);
      if (isValidReactComponent(direct)) return direct;
      if (type === 'tableRow' || type === 'table-row') {
        const alias = comps.get('tr');
        if (isValidReactComponent(alias)) return alias;
      }
      if (
        type === 'tableCell' ||
        type === 'table-cell' ||
        type === 'th' ||
        type === 'tableHeaderCell' ||
        type === 'tableHeader'
      ) {
        const alias = comps.get('td');
        if (isValidReactComponent(alias)) return alias;
      }
      return undefined;
    };

    const renderTableRowsRange = (
      from: number,
      to: number
    ): React.ReactNode => {
      if (!contentDOM) return null;
      const rowDoms = getDirectTableDomChildren(contentDOM);
      const fallbackRenderElement = isValidReactComponent(
        inheritedRenderers.renderElement
      )
        ? (inheritedRenderers.renderElement as React.ComponentType<any>)
        : undefined;
      const defaultRowComp = resolveTableComp('tr') ?? fallbackRenderElement;
      const defaultCellComp = resolveTableComp('td') ?? fallbackRenderElement;
      const rowPluginEntry = editor.kit.pluginsByKey.get('tr');
      const rowPlugin = rowPluginEntry
        ? editor.plugin(rowPluginEntry.handle)
        : undefined;
      const cellPluginEntry = editor.kit.pluginsByKey.get('td');
      const cellPlugin = cellPluginEntry
        ? editor.plugin(cellPluginEntry.handle)
        : undefined;
      const rowsOut: React.ReactElement[] = [];
      const start = Math.max(0, from);
      const end = Math.min(node.children.length - 1, to);
      for (let r = start; r <= end; r += 1) {
        const rowNode = node.children[r];
        if (!isElementNode(rowNode)) continue;
        const rowPath = [...path, r];
        const rowKey = editor.read.key(rowNode) ?? (r as unknown as NodeKey);
        const rowDom = rowDoms[r] ?? null;
        const rowContainer = getTableChildContainer(rowDom);
        const cellDoms = getDirectTableDomChildren(rowContainer);
        const RowComp = resolveTableComp(rowNode.type) ?? defaultRowComp;
        const cellsOut: React.ReactElement[] = [];
        for (let c = 0; c < rowNode.children.length; c += 1) {
          const cellNode = rowNode.children[c];
          if (!isElementNode(cellNode)) continue;
          const cellPath = [...rowPath, c];
          const cellKey =
            editor.read.key(cellNode) ?? (c as unknown as NodeKey);
          const cellDom = cellDoms[c] ?? null;
          const cellContent = getTableChildContainer(cellDom);
          const CellComp = resolveTableComp(cellNode.type) ?? defaultCellComp;
          const cellHasBlockChildren =
            cellContent !== null &&
            cellNode.children.length > 0 &&
            cellNode.children.every(
              (ch: Descendant) =>
                isElementNode(ch) && !editor.kit.schema.isInline(ch.type)
            );
          const cellSlot = cellHasBlockChildren
            ? React.createElement(DirectCellContentHost, {
                childCount: cellNode.children.length,
                contentDOM: cellContent,
              })
            : rowContainer !== null &&
                cellDom !== null &&
                cellContent === cellDom
              ? React.createElement(ContentDOMSliceHost, {
                  childCount: rowNode.children.length,
                  childKey: String(cellKey),
                  contentDOM: rowContainer,
                  from: c,
                  logicalParent: contentDOM,
                  stripNodeKey: true,
                  to: c,
                })
              : React.createElement(ContentDOMHost, {
                  contentDOM: cellContent,
                  nodeType: cellNode.type,
                  path: cellPath,
                });
          const cellAttrs: Record<string, unknown> = {
            'data-editor-node': 'element',
            'data-editor-node-key': String(cellKey),
            'data-node-key': String(cellKey),
            'data-node-type': cellNode.type,
          };
          applyInjectNodeProps(editor, cellNode, cellPath, cellAttrs);
          const cellTag =
            cellNode.header === true ||
            cellNode.type === 'th' ||
            cellNode.type === 'tableHeaderCell'
              ? 'th'
              : 'td';
          if (CellComp) {
            cellsOut.push(
              React.createElement(
                CellComp,
                {
                  attributes: cellAttrs,
                  editor,
                  element: cellNode,
                  key: `tc-${String(cellKey)}`,
                  node: cellNode,
                  nodeKey: cellKey,
                  nodeProps: cellAttrs,
                  path: cellPath,
                  plugin: cellPlugin,
                  slots: {
                    children: () => cellSlot,
                    contentBoundary: () => cellSlot,
                    contentRoot: () => cellSlot,
                    externalText: <TConfig = undefined,>(
                      opts: ExternalTextOptions<TConfig>
                    ) =>
                      React.createElement(EditableExternalText<TConfig>, {
                        adapter: opts.adapter,
                        ariaLabel: opts.ariaLabel,
                        config: (opts as { readonly config?: TConfig })
                          .config as TConfig,
                        contentDOM: cellContent,
                        editor,
                        element: cellNode,
                        elementKey: cellKey,
                        fallback: opts.fallback,
                        path: cellPath,
                        renderFallbackChildren: () => cellSlot,
                        root,
                      }),
                  },
                },
                cellSlot
              )
            );
          } else {
            cellsOut.push(
              React.createElement(
                cellTag,
                { ...cellAttrs, key: `tc-${String(cellKey)}` },
                cellSlot
              )
            );
          }
        }
        const rowAttrs: Record<string, unknown> = {
          'data-editor-node': 'element',
          'data-editor-node-key': String(rowKey),
          'data-node-key': String(rowKey),
          'data-node-type': rowNode.type,
        };
        applyInjectNodeProps(editor, rowNode, rowPath, rowAttrs);
        if (RowComp) {
          rowsOut.push(
            React.createElement(
              RowComp,
              {
                attributes: rowAttrs,
                editor,
                element: rowNode,
                key: `tr-${String(rowKey)}`,
                node: rowNode,
                nodeKey: rowKey,
                nodeProps: rowAttrs,
                path: rowPath,
                plugin: rowPlugin,
                slots: {
                  children: () => cellsOut,
                  contentBoundary: () => cellsOut,
                  contentRoot: () => cellsOut,
                  externalText: <TConfig = undefined,>(
                    opts: ExternalTextOptions<TConfig>
                  ) =>
                    React.createElement(EditableExternalText<TConfig>, {
                      adapter: opts.adapter,
                      ariaLabel: opts.ariaLabel,
                      config: (opts as { readonly config?: TConfig })
                        .config as TConfig,
                      contentDOM: rowContainer,
                      editor,
                      element: rowNode,
                      elementKey: rowKey,
                      fallback: opts.fallback,
                      path: rowPath,
                      renderFallbackChildren: () => cellsOut,
                      root,
                    }),
                },
              },
              cellsOut
            )
          );
        } else {
          rowsOut.push(
            React.createElement(
              'tr',
              { ...rowAttrs, key: `tr-${String(rowKey)}` },
              cellsOut
            )
          );
        }
      }
      return rowsOut;
    };

    const childCount = Array.isArray(node.children) ? node.children.length : 0;
    const renderChildrenRange = (range?: {
      readonly from?: number;
      readonly to?: number;
    }): React.ReactNode => {
      if (isTableWidget) {
        const from = range?.from ?? 0;
        const to = range?.to ?? Math.max(0, childCount - 1);
        if (to < from || childCount === 0) return null;
        return renderTableRowsRange(from, to);
      }
      if (!range || (range.from === undefined && range.to === undefined)) {
        return wrappedContentSlot;
      }
      const from = range.from ?? 0;
      const to = range.to ?? Math.max(0, childCount - 1);
      if (to < from || childCount === 0) return null;
      return React.createElement(ContentDOMSliceHost, {
        childCount,
        contentDOM,
        from,
        key: `slice-${from}`,
        to,
      });
    };

    const boundaryOwnerCtx = {
      childCount,
      contentDOM: effectiveContentDOM,
      ownerPath: path,
      renderChildrenRange,
      wrappedContentSlot,
    };

    const slots = {
      children: renderChildrenRange,
      contentBoundary: stableContentBoundarySlot,
      contentRoot: createContentRootSlot(
        editor,
        node,
        inheritedRenderers,
        wrappedContentSlot,
        path,
        root
      ),
      externalText: <TConfig = undefined,>(
        opts: ExternalTextOptions<TConfig>
      ) =>
        React.createElement(EditableExternalText<TConfig>, {
          adapter: opts.adapter,
          ariaLabel: opts.ariaLabel,
          config: (opts as { readonly config?: TConfig }).config as TConfig,
          contentDOM: effectiveContentDOM,
          editor,
          element: node,
          elementKey: nodeKey,
          fallback: opts.fallback,
          path,
          renderFallbackChildren: () => wrappedContentSlot,
          root,
        }),
    };

    const shouldSliceChildren =
      sliceBlockChildren &&
      !isVoid &&
      !isTableWidget &&
      contentDOM !== null &&
      childWrappers.length === 0 &&
      childCount > 1 &&
      node.children.every(
        (ch: Descendant) =>
          isElementNode(ch) && !editor.kit.schema.isInline(ch.type)
      );
    const renderedChildren = isTableWidget
      ? renderTableRowsRange(0, Math.max(0, childCount - 1))
      : shouldSliceChildren
        ? node.children.map((ch: Descendant, idx: number) => {
            const chKey = editor.read.key(ch, root);
            return React.createElement(ContentDOMSliceHost, {
              childCount,
              ...(chKey !== null ? { childKey: String(chKey) } : {}),
              contentDOM,
              from: idx,
              key: `ch-${String(chKey ?? idx)}`,
              to: idx,
            });
          })
        : wrappedContentSlot;

    let rendered: React.ReactElement = React.createElement(
      TargetComponent,
      {
        attributes: baseAttrs,
        editor,
        element: node,
        node,
        nodeKey,
        nodeProps: baseAttrs,
        path,
        plugin,
        slots,
      },
      renderedChildren
    );

    const nodeWrappers = collectNodeWrapperDescriptors(editor, 'wrapNode');
    for (let i = nodeWrappers.length - 1; i >= 0; i -= 1) {
      rendered = (
        <NodeWrapperApplier
          key={`wn-${nodeWrappers[i].pluginKey}-${i}`}
          descriptor={nodeWrappers[i]}
          editor={editor}
          node={node}
          nodeKey={nodeKey}
          path={path}
          root={root}
          slots={slots}
        >
          {rendered}
        </NodeWrapperApplier>
      );
    }

    return createElement(
      ContentBoundaryOwnerContext.Provider,
      { value: boundaryOwnerCtx },
      createElement(
        ElementContext.Provider,
        { value: { element: node, nodeKey, path, root } },
        rendered
      )
    );
  };
  ADAPTED_REGISTRY_WIDGETS.add(AdaptedComponent);
  cache.set(TargetComponent as object, AdaptedComponent);
  return AdaptedComponent;
}

const DefaultPromotedElement: React.ComponentType<any> = ({
  attributes,
  children,
}) =>
  React.createElement(
    'div',
    {
      ...attributes,
      style: {
        display: 'contents',
        ...(attributes?.style && typeof attributes.style === 'object'
          ? attributes.style
          : undefined),
      },
    },
    children
  );

const DefaultPromotedWidget = adaptRegistryComponent(DefaultPromotedElement);

function hasMatchingNodeWrapper(
  editor: Editor,
  element: ElementNode,
  path: Path
): boolean {
  const wrappers = collectNodeWrapperDescriptors(editor, 'wrapNode');
  for (const desc of wrappers) {
    if (!desc.match) return true;
    try {
      if (
        desc.match({
          editor,
          element,
          node: element,
          path,
          renderPath: path,
        })
      ) {
        return true;
      }
    } catch {
      // ignore predicate errors
    }
  }
  const childWrappers = collectNodeWrapperDescriptors(
    editor,
    'wrapNodeChildren'
  );
  for (const desc of childWrappers) {
    const domSpecFn = (
      desc.component as unknown as {
        readonly domSpec?: (ctx: {
          readonly editor: Editor;
          readonly element: ElementNode;
          readonly path: Path;
        }) => unknown;
      }
    )?.domSpec;
    if (typeof domSpecFn === 'function') {
      try {
        if (domSpecFn({ editor, element, path }) === null) return true;
      } catch {
        // ignore domSpec errors
      }
      continue;
    }
    if (!desc.match) return true;
    try {
      if (
        desc.match({
          editor,
          element,
          node: element,
          path,
          renderPath: path,
        })
      ) {
        return true;
      }
    } catch {
      // ignore predicate errors
    }
  }
  return false;
}

const TABLE_ROW_TYPES = new Set(['table-row', 'tableRow', 'tr']);

const TABLE_INLINE_CHILD_TYPES = new Set([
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

function shouldSkipTableChildWidgetHole(
  editor: Editor,
  el: ElementNode,
  path: Path | null | undefined,
  root: string | undefined,
  hasTableWidget: boolean
): boolean {
  if (
    !hasTableWidget ||
    !TABLE_INLINE_CHILD_TYPES.has(el.type) ||
    !hasModelTableAncestorPath(editor, path, root)
  ) {
    return false;
  }
  if (TABLE_ROW_TYPES.has(el.type)) {
    return true;
  }
  return (
    el.children.length > 0 &&
    el.children.every(
      (ch: Descendant) =>
        isElementNode(ch) && !editor.kit.schema.isInline(ch.type)
    )
  );
}

function hasLogicalTableAncestor(node: HTMLElement | null): boolean {
  let cur: HTMLElement | null = node;
  let depth = 0;
  while (cur && depth < 64) {
    if (
      cur.tagName === 'TABLE' ||
      cur.getAttribute('data-node-type') === 'table'
    ) {
      return true;
    }
    cur =
      cur.parentElement ??
      (cur as { readonly __edLogicalParent?: HTMLElement | null })
        .__edLogicalParent ??
      null;
    depth += 1;
  }
  return false;
}

function hasModelTableAncestorPath(
  editor: Editor,
  path: Path | null | undefined,
  root: string | undefined
): boolean {
  if (!path || path.length <= 1) return false;
  for (let len = path.length - 1; len >= 1; len -= 1) {
    const ancestor = editor.read.node(path.slice(0, len), root);
    if (ancestor && isElementNode(ancestor) && ancestor.type === 'table') {
      return true;
    }
  }
  return false;
}

function hasModelTableAncestor(
  editor: Editor,
  hole: WidgetHoleInfo,
  root: string | undefined
): boolean {
  const holePath =
    editor.read.nodes.path(hole.node, root) ??
    editor.read.nodes.path(hole.key, root);
  return hasModelTableAncestorPath(editor, holePath, root);
}

function shouldSkipTableInlineChildHole(
  editor: Editor,
  hole: WidgetHoleInfo,
  root: string | undefined
): boolean {
  return (
    TABLE_INLINE_CHILD_TYPES.has(hole.node.type) &&
    (hasLogicalTableAncestor(hole.container) ||
      hasModelTableAncestor(editor, hole, root))
  );
}

function hasPureStaticRegistryComponent(kit: CompiledKit): boolean {
  if (!kit.components?.size) return false;
  for (const [type, rawComp] of kit.components) {
    if (
      !TABLE_INLINE_CHILD_TYPES.has(type) &&
      !kit.schema.isVoid(type) &&
      isValidReactComponent(rawComp) &&
      typeof (rawComp as { readonly domSpec?: unknown }).domSpec !==
        'function' &&
      canProbeRenderElementPurely(rawComp as any)
    ) {
      return true;
    }
  }
  return false;
}

function probeRegistryStaticElementSpec(
  el: ElementNode,
  path: Path,
  editor: Editor
): DOMElementSpecHint | null {
  if (
    TABLE_INLINE_CHILD_TYPES.has(el.type) ||
    editor.kit.schema.isVoid(el.type)
  ) {
    return null;
  }
  const rawComp = editor.kit.components?.get(el.type);
  if (
    !isValidReactComponent(rawComp) ||
    typeof (rawComp as { readonly domSpec?: unknown }).domSpec === 'function' ||
    !canProbeRenderElementPurely(rawComp as any)
  ) {
    return null;
  }
  return extractStaticElementSpec(
    el,
    path,
    rawComp as (props: any) => React.ReactNode,
    editor
  );
}

function compileWidgetMap(
  kit: CompiledKit,
  widgets?: PlateViewProps['widgets']
): ReadonlyMap<string, BoundWidgetConfig<any>> {
  const kitMap = getBoundWidgetMap(kit);
  const widgetEntries = widgets ? Object.entries(widgets) : [];
  if (widgetEntries.length === 0 && !kit.components?.size) return kitMap;

  const merged = new Map<string, BoundWidgetConfig<any>>(kitMap);
  if (kit.components?.size) {
    for (const [type, rawComp] of kit.components) {
      if (
        merged.has(type) ||
        !isValidReactComponent(rawComp) ||
        typeof (rawComp as { readonly domSpec?: unknown }).domSpec ===
          'function' ||
        (!TABLE_INLINE_CHILD_TYPES.has(type) &&
          !kit.schema.isVoid(type) &&
          canProbeRenderElementPurely(rawComp as any))
      ) {
        continue;
      }
      const kitStatic = kit.renderStaticByType.get(type);
      merged.set(type, {
        component: adaptRegistryComponent(rawComp),
        eager: true,
        ...(kitStatic
          ? {
              renderStatic: (el: ElementNode, childrenHtml: string) =>
                kitStatic.render(el, childrenHtml, kitStatic.options),
            }
          : {}),
      });
    }
    const trCfg = merged.get('tr') ?? merged.get('tableRow');
    if (trCfg) {
      if (!merged.has('tableRow')) merged.set('tableRow', trCfg);
      if (!merged.has('tr')) merged.set('tr', trCfg);
    }
    const tdCfg = merged.get('td') ?? merged.get('tableCell');
    if (tdCfg) {
      if (!merged.has('tableCell')) merged.set('tableCell', tdCfg);
      if (!merged.has('td')) merged.set('td', tdCfg);
      if (!merged.has('th')) merged.set('th', tdCfg);
      if (!merged.has('tableHeaderCell')) merged.set('tableHeaderCell', tdCfg);
    }
    const imgCfg = merged.get('image') ?? merged.get('img');
    if (imgCfg) {
      if (!merged.has('image')) merged.set('image', imgCfg);
      if (!merged.has('img')) merged.set('img', imgCfg);
    }
  }
  for (const [type, component] of widgetEntries) {
    const existing = merged.get(type);
    merged.set(type, {
      component,
      eager: existing?.eager ?? true,
      renderStatic: existing?.renderStatic,
    });
  }
  return merged;
}

function shallowEqualWidgets(
  a: PlateViewProps['widgets'],
  b: PlateViewProps['widgets']
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const aKeys = Object.keys(a);
  return (
    aKeys.length === Object.keys(b).length &&
    aKeys.every((k) => Object.hasOwn(b, k) && a[k] === b[k])
  );
}

const attachInteract = (el: HTMLElement, fn: (ev: Event) => void) => {
  for (const [t, c] of INTERACT_EVENTS) {
    el.addEventListener(t, fn, { capture: c, passive: true });
  }
  return () => {
    for (const [t, c] of INTERACT_EVENTS) el.removeEventListener(t, fn, c);
  };
};

function renderInitialEditableHtml(
  editor: Editor,
  root: string | undefined,
  virtualize: boolean,
  domSpec: DOMSpec | undefined,
  widgetMap: ReadonlyMap<string, BoundWidgetConfig<any>>,
  renderElement?: (props: any) => React.ReactNode,
  hasBaseElementSpec = false,
  readOnly = false,
  hasUnknownRenderer = false,
  decoratedBlockIndices?: ReadonlySet<number>,
  hasRenderVoid = false,
  hasRenderPlaceholder = false
): { readonly __html: string } {
  if (virtualize) return { __html: '' };
  const hasFallbackRenderElement = isValidReactComponent(renderElement);
  const hasStaticRegistryComponent =
    !hasBaseElementSpec && hasPureStaticRegistryComponent(editor.kit);
  const children = editor.read.children(root);
  const hasWrapNode =
    collectNodeWrapperDescriptors(editor, 'wrapNode').length > 0 ||
    collectNodeWrapperDescriptors(editor, 'wrapNodeChildren').length > 0;
  const hasDecoratedBlocks = Boolean(
    decoratedBlockIndices && decoratedBlockIndices.size > 0
  );
  const runtimeDecorateTextLeaf = domSpec?.decorateTextLeaf
    ? undefined
    : createPlateRuntimeDecorateTextLeaf(editor, root);
  const effectiveDomSpec = runtimeDecorateTextLeaf
    ? { ...domSpec, decorateTextLeaf: runtimeDecorateTextLeaf }
    : domSpec;
  const widgetTypes: ReadonlySet<string> | undefined =
    !hasFallbackRenderElement &&
    !hasStaticRegistryComponent &&
    !hasRenderVoid &&
    !hasRenderPlaceholder &&
    !hasWrapNode &&
    !hasUnknownRenderer &&
    !hasDecoratedBlocks &&
    widgetMap.size > 0
      ? new Set(widgetMap.keys())
      : undefined;
  const resolveKey = (n: Descendant) =>
    editor.read.key(n, root) ?? (0 as unknown as NodeKey);
  const ssrExternalMarkers: Array<{
    readonly html: string;
    readonly marker: string;
  }> = [];
  const canProbeSsrExternal = canProbeRenderElementPurely(renderElement);
  const widgetHooks =
    widgetMap.size > 0 ||
    hasFallbackRenderElement ||
    hasStaticRegistryComponent ||
    hasRenderVoid ||
    hasRenderPlaceholder ||
    hasWrapNode ||
    hasUnknownRenderer ||
    hasDecoratedBlocks
      ? {
          hasWidgetComponent: (el: ElementNode) =>
            hasFallbackRenderElement ||
            hasRenderPlaceholder ||
            (hasRenderVoid && editor.kit.schema.isVoid(el.type)) ||
            hasDecoratedBlocks ||
            widgetMap.has(el.type) ||
            (hasUnknownRenderer && isUnknownPreservedElement(editor, el)) ||
            isValidReactComponent(editor.kit.components?.get(el.type)),
          hasWidgets: () => true,
          isWidgetElement:
            hasFallbackRenderElement ||
            hasStaticRegistryComponent ||
            hasRenderVoid ||
            hasRenderPlaceholder ||
            hasWrapNode ||
            hasUnknownRenderer ||
            hasDecoratedBlocks
              ? (el: ElementNode, path: Path) => {
                  if (
                    shouldSkipTableChildWidgetHole(
                      editor,
                      el,
                      path,
                      root,
                      widgetMap.has('table') || hasFallbackRenderElement
                    )
                  ) {
                    return false;
                  }
                  if (
                    widgetMap.has(el.type) ||
                    (hasRenderVoid && editor.kit.schema.isVoid(el.type)) ||
                    (hasRenderPlaceholder &&
                      path.length === 1 &&
                      path[0] === 0 &&
                      isSingleEmptyDefaultBlock(editor, root) &&
                      !el.children.some(isElementNode)) ||
                    (hasUnknownRenderer &&
                      isUnknownPreservedElement(editor, el)) ||
                    (hasDecoratedBlocks &&
                      path.length === 1 &&
                      Boolean(decoratedBlockIndices?.has(path[0]))) ||
                    (hasWrapNode && hasMatchingNodeWrapper(editor, el, path))
                  ) {
                    return true;
                  }
                  const regComp = editor.kit.components?.get(el.type);
                  if (
                    !TABLE_INLINE_CHILD_TYPES.has(el.type) &&
                    !editor.kit.schema.isVoid(el.type) &&
                    isValidReactComponent(regComp) &&
                    typeof (regComp as { readonly domSpec?: unknown })
                      .domSpec !== 'function' &&
                    canProbeRenderElementPurely(regComp as any)
                  ) {
                    return (
                      extractStaticElementSpec(
                        el,
                        path,
                        regComp as (props: any) => React.ReactNode,
                        editor
                      ) === null
                    );
                  }
                  if (!hasFallbackRenderElement) return false;
                  if (hasBaseElementSpec) return true;
                  return (
                    resolveRenderElementStaticSpec(
                      el,
                      path,
                      renderElement,
                      editor
                    ) === null
                  );
                }
              : undefined,
          renderWidgetStatic: (el: ElementNode, childrenHtml: string) => {
            const fromMap = renderStaticWidget(
              widgetMap,
              el,
              childrenHtml,
              true
            );
            if (fromMap !== undefined) return fromMap;
            if (canProbeSsrExternal) {
              const elPath = editor.read.nodes.path(el, root) ?? [0];
              let probed: ReturnType<typeof probeExternalTextSlot> = null;
              try {
                probed = probeExternalTextSlot(
                  el,
                  elPath,
                  renderElement,
                  editor
                );
              } catch {
                probed = null;
              }
              if (probed) {
                const markerId = String(ssrExternalMarkers.length);
                const marker = `<span data-ext-ssr="${markerId}"></span>`;
                ssrExternalMarkers.push({
                  html: renderExternalTextStaticPlaceholder(
                    probed.ariaLabel,
                    elPath
                  ).replace('<span ', '<span data-widget-static="true" '),
                  marker,
                });
                return marker;
              }
            }
            return undefined;
          },
          widgetTypes: () => widgetTypes,
        }
      : undefined;
  let renderedHtml = renderNodesBatchHtml(
    children,
    0,
    effectiveDomSpec,
    widgetHooks,
    resolveKey,
    editor.kit.schema,
    editor.kit,
    readOnly,
    editor
  );
  for (const item of ssrExternalMarkers) {
    renderedHtml = renderedHtml.replace(item.marker, item.html);
  }
  return {
    __html: renderedHtml,
  };
}

const restoreStaticHole = (
  hole: WidgetHoleInfo,
  cfg: BoundWidgetConfig<any>,
  key: NodeKey,
  toKey: WeakMap<Element, NodeKey>,
  observed: Set<Element>,
  io: IntersectionObserver | null,
  mountedPortalContainers?: WeakSet<HTMLElement>
) => {
  if (
    !hole.container.isConnected ||
    !isLazyWidget(cfg) ||
    mountedPortalContainers?.has(hole.container) ||
    (hole.contentDOM && hole.container.contains(hole.contentDOM))
  ) {
    return;
  }
  hole.container.innerHTML = sanitizeHtmlFragment(
    cfg.renderStatic(hole.node, '')
  );
  toKey.set(hole.container, key);
  if (io) {
    observed.add(hole.container);
    io.observe(hole.container);
  }
};

const SLOT_COMPONENT_IDS = new WeakMap<object, number>();
let nextSlotComponentId = 1;

function getSlotComponentId(comp: unknown): number {
  if (!comp || (typeof comp !== 'object' && typeof comp !== 'function')) {
    return 0;
  }
  let id = SLOT_COMPONENT_IDS.get(comp);
  if (id === undefined) {
    id = nextSlotComponentId;
    nextSlotComponentId += 1;
    SLOT_COMPONENT_IDS.set(comp, id);
  }
  return id;
}

function normalizeSlotRenderOutput(output: React.ReactNode): React.ReactNode {
  if (!Array.isArray(output)) return output;
  const keyed: React.ReactNode[] = [];
  for (let i = 0; i < output.length; i += 1) {
    const item = output[i];
    if (isValidElement(item) && item.key == null) {
      keyed.push(cloneElement(item, { key: `slot-item-${i}` }));
    } else if (Array.isArray(item)) {
      keyed.push(
        createElement(
          Fragment,
          { key: `slot-arr-${i}` },
          normalizeSlotRenderOutput(item)
        )
      );
    } else {
      keyed.push(item);
    }
  }
  return keyed;
}

function SlotComponentHost({
  Comp,
  editableRef,
  editor,
}: {
  readonly Comp: React.ComponentType<any>;
  readonly editableRef: React.RefObject<HTMLDivElement | null>;
  readonly editor: Editor;
}): React.ReactNode {
  const isPlainFunctionComponent =
    typeof Comp === 'function' &&
    !(Comp as { readonly prototype?: { readonly isReactComponent?: unknown } })
      .prototype?.isReactComponent;
  if (isPlainFunctionComponent) {
    const out = (Comp as (props: Record<string, unknown>) => React.ReactNode)({
      editableRef,
      editor,
    });
    return normalizeSlotRenderOutput(out);
  }
  return createElement(Comp, {
    editableRef,
    editor,
  });
}

const registerViewDecorationMarker = (editor: Editor): (() => void) => {
  const marker = {
    decorate: {},
    pluginKey: '__editor_view_decorations__',
  };
  const carrier = editor as Editor & {
    _runtimeDecorators?: Array<{
      readonly decorate: unknown;
      readonly pluginKey: string;
    }>;
  };
  let createdOwn = false;
  let list = carrier._runtimeDecorators;
  if (!Array.isArray(list)) {
    list = [];
    try {
      Object.defineProperty(carrier, '_runtimeDecorators', {
        configurable: true,
        enumerable: false,
        value: list,
        writable: true,
      });
      createdOwn = true;
    } catch {
      return () => {};
    }
  }
  list.push(marker);
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    const idx = list.indexOf(marker);
    if (idx !== -1) list.splice(idx, 1);
    if (createdOwn && list.length === 0) {
      try {
        delete (carrier as { _runtimeDecorators?: unknown })._runtimeDecorators;
      } catch {
        // ignore non-configurable cleanup
      }
    }
  };
};

/**
 * 4-lane DOM-first React 19 view:
 * - React owns `<div contentEditable>` with frozen SSR editable HTML adoption (`adopt: true`)
 *   and React 19 ref callback with cleanup (zero blank useEffect frame, React Compiler safe).
 * - Viewport/interaction-gated NodeKey portal pool with per-slot ErrorBoundary + Suspense
 *   and compiled O(1) `Map<type, BoundWidgetConfig>` (zero one-widget cliff).
 */
function PaginationBridgeSync({
  onBridgeChange,
}: Readonly<{
  onBridgeChange: (bridge: PaginationViewportBridge | null) => void;
}>): null {
  const bridge = useContext(PaginationViewportBridgeContext);
  useLayoutEffect(() => {
    onBridgeChange(bridge);
  }, [bridge, onBridgeChange]);
  useLayoutEffect(
    () => () => {
      onBridgeChange(null);
    },
    [onBridgeChange]
  );
  return null;
}

const EMPTY_RETAINED_INDEXES: readonly number[] = Object.freeze([]);

/** React component that mounts and reconciles the interactive Plate editable DOM surface. */
export function PlateView(props: PlateViewProps): React.ReactElement {
  const {
    attributes,
    className,
    decorations,
    disableDefaultStyles,
    domSpec,
    isNestedContentRoot = false,
    nodeSelectionFocus,
    onBlur,
    onDragLeave,
    onDragOver,
    onDrop,
    onFocus,
    onKeyDown,
    onPasteResult,
    onSemanticClick,
    placeholder,
    readOnly,
    renderElement,
    renderLeaf,
    renderPlaceholder,
    renderText,
    renderUnknownElement,
    renderVoid,
    root,
    scrollContainer,
    spellCheck,
    style,
    tabIndex,
    viewportHeightPx,
    virtualize = false,
    widgets,
  } = props;

  const [isPrinting, setIsPrinting] = useState(() => {
    if (
      typeof window === 'undefined' ||
      typeof window.matchMedia !== 'function'
    ) {
      return false;
    }
    return window.matchMedia('print').matches;
  });
  useEffect(() => {
    if (!virtualize || typeof window === 'undefined') return undefined;
    const mql =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('print')
        : null;
    const syncPrint = () => {
      setIsPrinting(Boolean(mql?.matches));
    };
    const onBeforePrint = () => setIsPrinting(true);
    const onAfterPrint = () => setIsPrinting(false);
    syncPrint();
    if (mql) {
      if (typeof mql.addEventListener === 'function') {
        mql.addEventListener('change', syncPrint);
      } else {
        const legacyAdd: unknown = Reflect.get(mql, 'addListener');
        if (typeof legacyAdd === 'function') {
          (legacyAdd as (cb: () => void) => void).call(mql, syncPrint);
        }
      }
    }
    window.addEventListener('beforeprint', onBeforePrint);
    window.addEventListener('afterprint', onAfterPrint);
    return () => {
      if (mql) {
        if (typeof mql.removeEventListener === 'function') {
          mql.removeEventListener('change', syncPrint);
        } else {
          const legacyRemove: unknown = Reflect.get(mql, 'removeListener');
          if (typeof legacyRemove === 'function') {
            (legacyRemove as (cb: () => void) => void).call(mql, syncPrint);
          }
        }
      }
      window.removeEventListener('beforeprint', onBeforePrint);
      window.removeEventListener('afterprint', onAfterPrint);
    };
  }, [virtualize]);
  const effectiveVirtualize = Boolean(virtualize && !isPrinting);

  const highlightDecorations =
    typeof decorations === 'function' ? decorations : undefined;
  const rawDecorationSources = Array.isArray(decorations)
    ? (decorations as readonly StructuralDecorationSource[])
    : null;
  const hasPropDecorationSources = Boolean(
    rawDecorationSources && rawDecorationSources.length > 0
  );
  const prevDecorationSourcesRef = useRef<
    readonly StructuralDecorationSource[]
  >([]);
  const hasCustomLeafRenderer = Boolean(renderLeaf || renderText);
  const hasStaticRenderElement =
    !domSpec?.element &&
    (getRenderElementDomSpecFn(renderElement) !== null ||
      canProbeRenderElementPurely(renderElement));
  const hasRenderPlaceholder =
    typeof renderPlaceholder === 'function' ||
    (typeof placeholder === 'string' && placeholder.length > 0);
  const effectiveRenderPlaceholder =
    typeof renderPlaceholder === 'function'
      ? renderPlaceholder
      : hasRenderPlaceholder
        ? defaultRenderPlaceholder
        : undefined;

  const editor = useEditor();
  const presentationStore = useEditorPresentation();
  if (isNestedContentRoot && presentationStore) {
    bindEditorPresentation(editor, presentationStore);
  }
  useLayoutEffect(() => {
    if (!isNestedContentRoot || !presentationStore || !root) return undefined;
    return presentationStore.registerNested(editor, root);
  }, [editor, isNestedContentRoot, presentationStore, root]);
  const externalTextRuntime = useMemo(
    () => new ExternalTextRuntime(editor, root),
    [editor, root]
  );
  const hiddenBoundaryRegistry = useMemo(
    () => createHiddenBoundaryRegistry(),
    []
  );
  const inactiveSelectionStore = useMemo(
    () =>
      createInactiveSelectionStore(() => {
        const sel = editor.read.selection();
        if (!sel || sel.kind !== 'text') return false;
        const normRoot = root === 'main' ? undefined : root;
        const selRoot = sel.root === 'main' ? undefined : sel.root;
        if (selRoot !== normRoot) return false;
        return comparePoints(sel.anchor, sel.focus) !== 0;
      }),
    [editor, root]
  );
  const inactiveSelectionVisible = useSyncExternalStore(
    inactiveSelectionStore.subscribe,
    inactiveSelectionStore.getSnapshot,
    () => false
  );
  const handleRef = useRef<MountedEditorHandle | null>(null);
  const syncNativeInjectNodePropsRef = useRef<
    ((syncKeyed?: boolean) => void) | null
  >(null);
  const internalEditableRef = useRef<HTMLDivElement | null>(null);
  const sharedEditableRef = usePlateEditableRef();
  const sharedEditableRefRef = useRef(sharedEditableRef);
  const observerRef = useRef<IntersectionObserver | null>(null);
  const observerRootRef = useRef<HTMLElement | null>(null);
  const observedContainersRef = useRef<Set<Element>>(new Set());
  const containerToKeyRef = useRef<WeakMap<Element, NodeKey>>(new WeakMap());
  const activatedKeysRef = useRef<Set<NodeKey>>(new Set());
  const clearedPendingRef = useRef<Map<NodeKey, HTMLElement>>(new Map());
  const clearedEagerContainersRef = useRef<WeakSet<HTMLElement>>(new WeakSet());
  const mountedPortalContainersRef = useRef<WeakSet<HTMLElement>>(
    new WeakSet()
  );
  const prevActivatedRef =
    useRef<ReadonlyMap<NodeKey, HTMLElement>>(EMPTY_ACTIVATED);
  const propsRef = useRef(props);
  const isComposingRef = useRef(false);
  const pendingDecoRefreshRef = useRef(false);

  const [mountedEditable, setMountedEditable] = useState<HTMLElement | null>(
    null
  );
  const [paginationBridge, setPaginationBridge] =
    useState<PaginationViewportBridge | null>(null);
  const paginationBridgeRef = useRef<PaginationViewportBridge | null>(null);
  paginationBridgeRef.current = paginationBridge;
  const handlePaginationBridgeChange = useCallback(
    (next: PaginationViewportBridge | null) => {
      paginationBridgeRef.current = next;
      setPaginationBridge((prev) => (prev === next ? prev : next));
    },
    []
  );
  const normRootForBridge = root === 'main' ? undefined : root;
  const isPagedVirtualized = Boolean(
    effectiveVirtualize &&
    !isNestedContentRoot &&
    normRootForBridge === undefined &&
    paginationBridge?.enabled
  );
  const isPagedVirtualizedRef = useRef(isPagedVirtualized);
  isPagedVirtualizedRef.current = isPagedVirtualized;
  const detachedPagedScrollerRef = useRef<HTMLDivElement | null>(null);
  const pagedWidgetPinsRef = useRef<Set<number>>(new Set());
  const [promotedPagedIndexes, setPromotedPagedIndexes] = useState<
    readonly number[]
  >(EMPTY_RETAINED_INDEXES);
  const [pagedSelectionRetained, setPagedSelectionRetained] = useState<
    readonly number[]
  >(EMPTY_RETAINED_INDEXES);
  const pagedRetainedIndexes = useMemo<readonly number[]>(() => {
    if (!isPagedVirtualized) return EMPTY_RETAINED_INDEXES;
    if (
      pagedSelectionRetained.length === 0 &&
      promotedPagedIndexes.length === 0
    ) {
      return EMPTY_RETAINED_INDEXES;
    }
    const merged = new Set<number>();
    for (const idx of pagedSelectionRetained) merged.add(idx);
    for (const idx of promotedPagedIndexes) merged.add(idx);
    return Array.from(merged).sort((a, b) => a - b);
  }, [isPagedVirtualized, pagedSelectionRetained, promotedPagedIndexes]);

  const [prevPagedVirtualized, setPrevPagedVirtualized] =
    useState(isPagedVirtualized);
  if (prevPagedVirtualized !== isPagedVirtualized) {
    setPrevPagedVirtualized(isPagedVirtualized);
    if (!isPagedVirtualized) {
      setPagedSelectionRetained(EMPTY_RETAINED_INDEXES);
      setPromotedPagedIndexes(EMPTY_RETAINED_INDEXES);
    }
  }

  useEffect(() => {
    if (!isPagedVirtualized) {
      return undefined;
    }
    const computeRetained = (): readonly number[] => {
      const next = new Set<number>();
      const resolveOwnerIdx = (childRoot: string): number | null => {
        let curRoot = childRoot;
        const seen = new Set<string>();
        while (curRoot && curRoot !== 'main' && !seen.has(curRoot)) {
          seen.add(curRoot);
          const owner = findChildRootOwnerInEditor(editor, curRoot);
          if (!owner || owner.ownerPath.length === 0) return null;
          if (owner.ownerRoot === 'main') return owner.ownerPath[0] ?? null;
          curRoot = owner.ownerRoot;
        }
        return null;
      };
      const sel = editor.read.selection();
      if (sel) {
        const selRoot =
          'root' in sel && typeof sel.root === 'string' && sel.root !== 'main'
            ? sel.root
            : undefined;
        if (selRoot !== undefined) {
          const ownerIdx = resolveOwnerIdx(selRoot);
          if (ownerIdx !== null) next.add(ownerIdx);
        } else if (sel.kind === 'text') {
          if (typeof sel.anchor.path[0] === 'number') {
            next.add(sel.anchor.path[0]);
          }
          if (typeof sel.focus.path[0] === 'number') {
            next.add(sel.focus.path[0]);
          }
        } else if (sel.kind === 'node') {
          for (const p of sel.paths) {
            if (typeof p[0] === 'number') next.add(p[0]);
          }
        }
      }
      const doc = mountedEditable?.ownerDocument;
      const activeEl = doc?.activeElement;
      if (
        activeEl instanceof HTMLElement &&
        mountedEditable?.contains(activeEl)
      ) {
        const nestedRootEl =
          activeEl.closest<HTMLElement>('[data-editor-root]');
        const nestedRootName = nestedRootEl?.getAttribute('data-editor-root');
        if (nestedRootName && nestedRootName !== 'main') {
          const ownerIdx = resolveOwnerIdx(nestedRootName);
          if (ownerIdx !== null) next.add(ownerIdx);
        }
      }
      if (next.size === 0) return EMPTY_RETAINED_INDEXES;
      return Array.from(next).sort((a, b) => a - b);
    };
    const syncRetained = () => {
      const next = computeRetained();
      setPagedSelectionRetained((prev) =>
        prev.length === next.length && prev.every((v, i) => v === next[i])
          ? prev
          : next
      );
    };
    syncRetained();
    const unsubCommit = editor.subscribe(() => syncRetained());
    const doc = mountedEditable?.ownerDocument;
    doc?.addEventListener('focusin', syncRetained, true);
    return () => {
      unsubCommit();
      doc?.removeEventListener('focusin', syncRetained, true);
    };
  }, [editor, isPagedVirtualized, mountedEditable]);

  const bridgeRegisterRef = useRef<
    PaginationViewportBridge['registerVirtualizedChild'] | null
  >(null);
  useLayoutEffect(() => {
    const register =
      effectiveVirtualize &&
      !isNestedContentRoot &&
      normRootForBridge === undefined &&
      paginationBridge?.enabled
        ? paginationBridge.registerVirtualizedChild
        : null;
    if (bridgeRegisterRef.current && bridgeRegisterRef.current !== register) {
      bridgeRegisterRef.current(null);
    }
    bridgeRegisterRef.current = register;
    if (!register) return undefined;
    register({
      estimatedBlockSize: props.estimatedBlockSize ?? 40,
      overscan: props.overscan ?? 4,
      printing: isPrinting,
      retainedIndexes: pagedRetainedIndexes,
      rootElement: mountedEditable,
      scrollElement: scrollContainer ?? null,
    });
    return undefined;
  }, [
    effectiveVirtualize,
    isNestedContentRoot,
    isPrinting,
    mountedEditable,
    normRootForBridge,
    pagedRetainedIndexes,
    paginationBridge,
    props.estimatedBlockSize,
    props.overscan,
    scrollContainer,
  ]);
  useLayoutEffect(
    () => () => {
      bridgeRegisterRef.current?.(null);
      bridgeRegisterRef.current = null;
    },
    []
  );

  useLayoutEffect(() => {
    const handle = handleRef.current;
    const bridge = paginationBridgeRef.current;
    if (!isPagedVirtualized || !handle || !bridge?.pagedViewportPlan) {
      return;
    }
    const nextIndexes = bridge.pagedViewportPlan.indexes;
    const nextSet = new Set<number>(nextIndexes);
    const prevSet = pagedWidgetPinsRef.current;
    let mutated = false;
    for (const prevIdx of prevSet) {
      if (!nextSet.has(prevIdx)) {
        handle.unpinBlock?.(prevIdx, 'widget');
        prevSet.delete(prevIdx);
        mutated = true;
      }
    }
    for (const idx of nextIndexes) {
      if (!prevSet.has(idx)) {
        handle.pinBlock?.(idx, 'widget');
        prevSet.add(idx);
        mutated = true;
      }
    }
    if (mutated) {
      bridge.notifyMountedBlocksChanged();
    }
  }, [isPagedVirtualized, paginationBridge?.pagedViewportPlan]);
  const [renderTick, bumpRender] = useState(0);
  const [decoVersion, bumpDecoVersion] = useState(0);
  const inactiveSelectionDecorationSource =
    useMemo<StructuralDecorationSource>(() => {
      const normRoot = root === 'main' ? undefined : root;
      return {
        id: '__editor_inactive_selection__',
        observe: ({ refresh }) => {
          const unsubStore = inactiveSelectionStore.subscribe(() => {
            refresh();
          });
          const unsubEditor = editor.subscribe((commit) => {
            if (
              inactiveSelectionStore.getSnapshot() &&
              (commit.selectionChanged || commit.docChanged)
            ) {
              refresh();
            }
          });
          return () => {
            unsubStore();
            unsubEditor();
          };
        },
        read: ({ entry: [node, path] }) => {
          if (!inactiveSelectionStore.getSnapshot()) return [];
          const sel = editor.read.selection();
          if (!sel || sel.kind !== 'text') return [];
          const selRoot = sel.root === 'main' ? undefined : sel.root;
          if (selRoot !== normRoot) return [];
          const cmp = comparePoints(sel.anchor, sel.focus);
          if (cmp === 0) return [];
          const start = cmp <= 0 ? sel.anchor : sel.focus;
          const end = cmp <= 0 ? sel.focus : sel.anchor;
          if (!isTextNode(node)) return [];
          if (
            pathCompare(path, start.path) < 0 ||
            pathCompare(path, end.path) > 0
          ) {
            return [];
          }
          const aOff = pathEquals(path, start.path) ? start.offset : 0;
          const fOff = pathEquals(path, end.path)
            ? end.offset
            : node.text.length;
          if (fOff <= aOff) return [];
          return [
            {
              attributes: {
                'data-editor-inactive-selection': '',
                'data-inactive-selection': '',
              },
              key: `__editor_inactive_selection__:${path.join(',')}`,
              range: {
                anchor: { offset: aOff, path },
                focus: { offset: fOff, path },
              },
            },
          ];
        },
      };
    }, [editor, inactiveSelectionStore, root]);

  const decorationSources = useMemo<
    readonly StructuralDecorationSource[]
  >(() => {
    void renderTick;
    const next: StructuralDecorationSource[] = rawDecorationSources
      ? [...rawDecorationSources]
      : [];
    const runtimeDecorators = editor._runtimeDecorators;
    if (Array.isArray(runtimeDecorators) && runtimeDecorators.length > 0) {
      for (const entry of runtimeDecorators) {
        if (!entry) continue;
        const adapted = adaptRuntimeBlockDecorator(entry.decorate);
        if (adapted) next.push(adapted);
      }
    }
    if (inactiveSelectionVisible) {
      next.push(inactiveSelectionDecorationSource);
    }
    const prev = prevDecorationSourcesRef.current;
    if (
      prev.length === next.length &&
      prev.every((source, idx) => source === next[idx])
    ) {
      return prev;
    }
    return next;
  }, [
    editor,
    inactiveSelectionDecorationSource,
    inactiveSelectionVisible,
    rawDecorationSources,
    renderTick,
  ]);
  const hasRuntimeDecorators = Boolean(
    Array.isArray(editor._runtimeDecorators) &&
    editor._runtimeDecorators.some(
      (entry) => entry && entry.pluginKey !== '__editor_view_decorations__'
    )
  );
  const hasMarkDecoSources = Boolean(
    hasPropDecorationSources || inactiveSelectionVisible || hasRuntimeDecorators
  );
  const decorationSourcesRef = useRef(decorationSources);
  const subscribeEmptyForPlaceholder = useCallback(
    (onChange: () => void) => {
      if (!hasRenderPlaceholder) return () => {};
      return editor.subscribe((commit) => {
        if (commit.docChanged || commit.sessionSwapped) {
          onChange();
        }
      });
    },
    [editor, hasRenderPlaceholder]
  );
  const getEmptyForPlaceholderSnapshot = () =>
    hasRenderPlaceholder ? isSingleEmptyDefaultBlock(editor, root) : false;
  const isEmptyForPlaceholder = useSyncExternalStore(
    subscribeEmptyForPlaceholder,
    getEmptyForPlaceholderSnapshot,
    getEmptyForPlaceholderSnapshot
  );
  const [isComposingPlaceholder, setIsComposingPlaceholder] = useState(false);
  const mountGenRef = useRef(0);
  const [portalState, setPortalState] = useState<{
    readonly activatedLru: ReadonlyMap<NodeKey, HTMLElement>;
    readonly editor: Editor;
    readonly map: ReadonlyMap<NodeKey, WidgetHoleInfo>;
    readonly redrawAllGen: number;
    readonly redrawKeyGens: ReadonlyMap<string, number>;
  }>(() => ({
    activatedLru: EMPTY_ACTIVATED,
    editor,
    map: EMPTY_HOLES,
    redrawAllGen: 0,
    redrawKeyGens: EMPTY_REDRAW_KEY_GENS,
  }));
  const portalStateRef = useRef(portalState);
  portalStateRef.current = portalState;
  const latestSyncedHolesRef = useRef<{
    readonly editor: Editor;
    readonly map: ReadonlyMap<NodeKey, WidgetHoleInfo>;
  }>({ editor, map: EMPTY_HOLES });
  const syncPortalReadyAttr = useCallback(
    (
      el: HTMLElement | null,
      holes: ReadonlyMap<NodeKey, WidgetHoleInfo>,
      liveWidgetMap: ReadonlyMap<string, BoundWidgetConfig<any>>
    ) => {
      if (!el) return;
      let hasPending = false;
      const mountedContainers = mountedPortalContainersRef.current;
      const hasUnknownWidget = Boolean(propsRef.current.renderUnknownElement);
      const hasVoidWidget = Boolean(propsRef.current.renderVoid);
      for (const hole of holes.values()) {
        if (shouldSkipTableInlineChildHole(editor, hole, root)) {
          continue;
        }
        const isUnknown =
          hasUnknownWidget && isUnknownPreservedElement(editor, hole.node);
        const isVoidNode =
          !isUnknown &&
          hasVoidWidget &&
          editor.kit.schema.isVoid(hole.node.type);
        const cfg =
          isUnknown || isVoidNode
            ? undefined
            : liveWidgetMap.get(hole.node.type);
        if (isLazyWidget(cfg)) continue;
        if (
          hole.container.isConnected &&
          !mountedContainers.has(hole.container)
        ) {
          hasPending = true;
          break;
        }
      }
      if (hasPending) {
        if (el.getAttribute('data-editor-portals-pending') !== 'true') {
          el.setAttribute('data-editor-portals-pending', 'true');
        }
        el.removeAttribute('data-editor-portals-ready');
      } else {
        el.removeAttribute('data-editor-portals-pending');
        if (el.getAttribute('data-editor-portals-ready') !== 'true') {
          el.setAttribute('data-editor-portals-ready', 'true');
        }
      }
    },
    [editor, root]
  );
  const pointerDownInEditableRef = useRef(false);
  const prevInactiveSelectionVisibleRef = useRef(inactiveSelectionVisible);

  const activeKit = renderTick >= 0 ? editor.kit : editor.kit;
  const hasStaticRegistryComponent =
    !domSpec?.element && hasPureStaticRegistryComponent(activeKit);
  const widgetMap = useMemo(
    () => compileWidgetMap(activeKit, widgets),
    [activeKit, widgets]
  );
  const widgetMapRef = useRef(widgetMap);
  const onPortalMountChange = useCallback(() => {
    const el = internalEditableRef.current;
    if (!el) return;
    const holes =
      latestSyncedHolesRef.current.editor === editor
        ? latestSyncedHolesRef.current.map
        : portalStateRef.current.editor === editor
          ? portalStateRef.current.map
          : EMPTY_HOLES;
    syncPortalReadyAttr(el, holes, widgetMapRef.current);
    const activeEl = el.ownerDocument?.activeElement;
    if (
      !pointerDownInEditableRef.current &&
      activeEl &&
      (activeEl === el ||
        (el.contains(activeEl) &&
          activeEl.closest('[data-editor="true"]') === el))
    ) {
      const curSel = editor.read.selection();
      const targetRootKey = root ?? 'main';
      if (
        curSel &&
        curSel.kind === 'text' &&
        (curSel.root ?? 'main') === targetRootKey &&
        (!pathEquals(curSel.anchor.path, curSel.focus.path) ||
          curSel.anchor.offset !== curSel.focus.offset)
      ) {
        const domSel = el.ownerDocument.getSelection();
        const hasValidExpandedDom = Boolean(
          domSel &&
          domSel.rangeCount > 0 &&
          !domSel.isCollapsed &&
          domSel.anchorNode &&
          domSel.focusNode &&
          el.contains(domSel.anchorNode) &&
          el.contains(domSel.focusNode)
        );
        if (!hasValidExpandedDom) {
          writeSelectionToMountedEditable(editor, targetRootKey, el, curSel);
        }
      }
    }
  }, [editor, root, syncPortalReadyAttr]);
  const fallbackRenderElementWidget = useMemo(
    () =>
      isValidReactComponent(renderElement)
        ? adaptRegistryComponent(
            renderElement as React.ComponentType<any>,
            true
          )
        : null,
    [renderElement]
  );
  const voidWidget = useMemo(
    () =>
      typeof renderVoid === 'function'
        ? adaptVoidComponent(renderVoid, root)
        : null,
    [renderVoid, root]
  );
  const unknownElementWidget = useMemo(
    () =>
      typeof renderUnknownElement === 'function'
        ? adaptUnknownElementComponent(renderUnknownElement, root)
        : null,
    [renderUnknownElement, root]
  );
  const docVersionForDecos =
    decorationSources.length > 0 ? editor.read.docVersion() : 0;
  const compiledDecorations = useMemo(() => {
    void docVersionForDecos;
    return compileStructuralDecorations(
      editor,
      root,
      decorationSources,
      decoVersion
    );
  }, [decoVersion, decorationSources, docVersionForDecos, editor, root]);
  const compiledDecorationsRef = useRef(compiledDecorations);

  // Sync latest props in layout effect (zero ref writes during render -> React Compiler safe)
  useLayoutEffect(() => {
    propsRef.current = props;
    widgetMapRef.current = widgetMap;
    sharedEditableRefRef.current = sharedEditableRef;
    prevDecorationSourcesRef.current = decorationSources;
    decorationSourcesRef.current = decorationSources;
    compiledDecorationsRef.current = compiledDecorations;
  });

  useEffect(() => {
    if (decorationSources.length === 0) return undefined;
    const triggerRefresh = () => {
      if (isComposingRef.current) {
        pendingDecoRefreshRef.current = true;
        return;
      }
      bumpDecoVersion((v) => v + 1);
    };
    return observeDecorationSources(decorationSources, editor, triggerRefresh);
  }, [decorationSources, editor]);

  useLayoutEffect(() => {
    if (!hasMarkDecoSources) return undefined;
    return registerViewDecorationMarker(editor);
  }, [editor, hasMarkDecoSources]);

  const prevDecoBlocksKeyRef = useRef<string | null>(null);
  const prevMarkSigRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    const inactiveSelectionJustCleared =
      prevInactiveSelectionVisibleRef.current && !inactiveSelectionVisible;
    prevInactiveSelectionVisibleRef.current = inactiveSelectionVisible;
    compiledDecorationsRef.current = compiledDecorations;
    externalTextRuntime.setDecorations(
      compiledDecorations.externalDecorationsByLeafPath
    );
    externalTextRuntime.refreshDecorations();
    if (inactiveSelectionStore.getSnapshot() || inactiveSelectionVisible) {
      syncInactiveSelectionDomAttrs(internalEditableRef.current);
    }
    const nextKey = Array.from(compiledDecorations.decoratedBlockIndices)
      .sort((a, b) => a - b)
      .join(',');
    const nextMarkSig = compiledDecorations.markSignature;
    if (prevDecoBlocksKeyRef.current === null) {
      prevDecoBlocksKeyRef.current = nextKey;
      prevMarkSigRef.current = nextMarkSig;
      if (nextKey === '' && nextMarkSig === '') return undefined;
    } else {
      const blocksChanged = nextKey !== prevDecoBlocksKeyRef.current;
      const marksChanged = nextMarkSig !== prevMarkSigRef.current;
      if (!blocksChanged && !marksChanged) return undefined;
      prevDecoBlocksKeyRef.current = nextKey;
      prevMarkSigRef.current = nextMarkSig;
    }
    if (isComposingRef.current) return undefined;
    const el = internalEditableRef.current;
    const handle = handleRef.current;
    const normRoot = root === 'main' ? undefined : root;
    const docVersionBefore = editor.read.docVersion();
    const rawModelSelBefore = editor.read.selection();
    const modelSelBefore =
      rawModelSelBefore?.kind === 'text' &&
      (rawModelSelBefore.root === 'main'
        ? undefined
        : rawModelSelBefore.root) === normRoot
        ? rawModelSelBefore
        : null;
    const inactiveSelectionActive =
      inactiveSelectionVisible || inactiveSelectionStore.getSnapshot();
    const preferLiveDomSelection =
      pointerDownInEditableRef.current || inactiveSelectionJustCleared;
    let savedAnchor: Point | null = null;
    let savedFocus: Point | null = null;
    if (el && handle && !inactiveSelectionActive) {
      const domSel = getDocumentSelection(el.ownerDocument);
      if (
        domSel &&
        domSel.rangeCount > 0 &&
        domSel.anchorNode &&
        domSel.focusNode &&
        el.contains(domSel.anchorNode) &&
        el.contains(domSel.focusNode)
      ) {
        const getBlock = (idx: number) => editor.read.blockAt(idx, normRoot);
        const domAnchor = fromDOMPoint(
          el,
          getBlock,
          domSel.anchorNode,
          domSel.anchorOffset
        );
        const domFocus = fromDOMPoint(
          el,
          getBlock,
          domSel.focusNode,
          domSel.focusOffset
        );
        if (preferLiveDomSelection && domAnchor && domFocus) {
          savedAnchor = domAnchor;
          savedFocus = domFocus;
        } else if (modelSelBefore) {
          // Never preserve a stale pre-flush DOM selection over a newer model
          // selection (e.g. convertSelectionToCodeBlock updating 0..68 before flush).
          const domMatchesModel = Boolean(
            domAnchor &&
            domFocus &&
            pathEquals(domAnchor.path, modelSelBefore.anchor.path) &&
            domAnchor.offset === modelSelBefore.anchor.offset &&
            pathEquals(domFocus.path, modelSelBefore.focus.path) &&
            domFocus.offset === modelSelBefore.focus.offset
          );
          if (domMatchesModel) {
            savedAnchor = domAnchor;
            savedFocus = domFocus;
          } else {
            savedAnchor = modelSelBefore.anchor;
            savedFocus = modelSelBefore.focus;
          }
        } else {
          savedAnchor = domAnchor;
          savedFocus = domFocus;
        }
      } else if (
        modelSelBefore &&
        el.ownerDocument.activeElement === el &&
        !pointerDownInEditableRef.current
      ) {
        savedAnchor = modelSelBefore.anchor;
        savedFocus = modelSelBefore.focus;
      }
    }
    handle?.flush?.();
    syncNativeInjectNodePropsRef.current?.(true);
    if (inactiveSelectionStore.getSnapshot()) {
      syncInactiveSelectionDomAttrs(el);
    }
    const restoreDisturbedSelection = () => {
      if (
        !el ||
        !handle ||
        !savedAnchor ||
        !savedFocus ||
        inactiveSelectionVisible ||
        inactiveSelectionStore.getSnapshot()
      ) {
        return;
      }
      const activeEl = el.ownerDocument.activeElement;
      if (
        el.ownerDocument.hasFocus() &&
        (!activeEl || !el.contains(activeEl))
      ) {
        return;
      }
      if (editor.read.docVersion() !== docVersionBefore) return;
      const curModelSel = editor.read.selection();
      if (
        curModelSel?.kind === 'text' &&
        (curModelSel.root === 'main' ? undefined : curModelSel.root) ===
          normRoot
      ) {
        const modelMatchesSaved =
          pathEquals(curModelSel.anchor.path, savedAnchor.path) &&
          curModelSel.anchor.offset === savedAnchor.offset &&
          pathEquals(curModelSel.focus.path, savedFocus.path) &&
          curModelSel.focus.offset === savedFocus.offset;
        const modelUnchangedFromBefore = Boolean(
          modelSelBefore &&
          pathEquals(curModelSel.anchor.path, modelSelBefore.anchor.path) &&
          curModelSel.anchor.offset === modelSelBefore.anchor.offset &&
          pathEquals(curModelSel.focus.path, modelSelBefore.focus.path) &&
          curModelSel.focus.offset === modelSelBefore.focus.offset
        );
        if (
          !modelMatchesSaved &&
          !(preferLiveDomSelection && modelUnchangedFromBefore)
        ) {
          return;
        }
      }
      const afterSel = getDocumentSelection(el.ownerDocument);
      if (!afterSel) return;
      const getBlock = (idx: number) => editor.read.blockAt(idx, normRoot);
      const afterInEl = Boolean(
        afterSel.rangeCount > 0 &&
        afterSel.anchorNode &&
        afterSel.focusNode &&
        el.contains(afterSel.anchorNode) &&
        el.contains(afterSel.focusNode)
      );
      const afterAnchor =
        afterInEl && afterSel.anchorNode
          ? fromDOMPoint(
              el,
              getBlock,
              afterSel.anchorNode,
              afterSel.anchorOffset
            )
          : null;
      const afterFocus =
        afterInEl && afterSel.focusNode
          ? fromDOMPoint(el, getBlock, afterSel.focusNode, afterSel.focusOffset)
          : null;
      const disturbed =
        !afterAnchor ||
        !afterFocus ||
        !pathEquals(afterAnchor.path, savedAnchor.path) ||
        afterAnchor.offset !== savedAnchor.offset ||
        !pathEquals(afterFocus.path, savedFocus.path) ||
        afterFocus.offset !== savedFocus.offset;
      if (!disturbed) return;
      const slotView = {
        getBlockElement: (idx: number) => handle.getBlockElement(idx),
      } as unknown as MountedBlockSlotView;
      const aDom = toDOMPoint(slotView, savedAnchor, null, getBlock);
      const fDom = toDOMPoint(slotView, savedFocus, null, getBlock);
      if (
        aDom &&
        fDom &&
        aDom[0].isConnected &&
        fDom[0].isConnected &&
        el.contains(aDom[0]) &&
        el.contains(fDom[0])
      ) {
        writeDOMSelectionPoints(afterSel, aDom[0], aDom[1], fDom[0], fDom[1], {
          backward: comparePoints(savedAnchor, savedFocus) > 0,
          doc: el.ownerDocument,
        });
      }
    };
    restoreDisturbedSelection();
    if (!savedAnchor || !savedFocus) return undefined;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) restoreDisturbedSelection();
    });
    return () => {
      cancelled = true;
    };
  }, [
    compiledDecorations,
    decoVersion,
    editor,
    externalTextRuntime,
    inactiveSelectionStore,
    inactiveSelectionVisible,
    root,
  ]);

  const prevLeafRenderersRef = useRef<{
    readonly renderElement: PlateViewProps['renderElement'];
    readonly renderLeaf: PlateViewProps['renderLeaf'];
    readonly renderText: PlateViewProps['renderText'];
    readonly renderVoid: PlateViewProps['renderVoid'];
  } | null>(null);
  useLayoutEffect(() => {
    const prev = prevLeafRenderersRef.current;
    prevLeafRenderersRef.current = {
      renderElement,
      renderLeaf,
      renderText,
      renderVoid,
    };
    if (!prev) return;
    if (
      !isComposingRef.current &&
      (prev.renderLeaf !== renderLeaf ||
        prev.renderText !== renderText ||
        prev.renderVoid !== renderVoid ||
        (prev.renderElement !== renderElement && hasStaticRenderElement))
    ) {
      handleRef.current?.flush?.();
    }
  }, [
    hasStaticRenderElement,
    renderElement,
    renderLeaf,
    renderText,
    renderVoid,
  ]);

  useLayoutEffect(
    () =>
      subscribeEditorViewState(editor, () => {
        externalTextRuntime.refreshAll();
        bumpRender((v) => v + 1);
      }),
    [editor, externalTextRuntime]
  );

  const isAuthoredPreviewView = Boolean(
    renderTick >= 0 &&
    (() => {
      const va = getEditorViewAuthored(editor);
      return va && 'preview' in va && va.preview !== undefined;
    })()
  );
  const ownDomHostPortRef = useRef<unknown>(null);
  const editorControls = EDITOR_INTERNALS.get(editor);
  const editorIsReadOnly = editorControls?.isReadOnly
    ? editorControls.isReadOnly(ownDomHostPortRef.current ?? undefined)
    : editor.read.readOnly() || editor.read.view.isReadOnly();
  const effectiveReadOnly =
    renderTick >= 0 &&
    Boolean(
      readOnly ||
      ((editorIsReadOnly || editor.read.view.isViewing()) &&
        !isAuthoredPreviewView)
    );
  const isPreviewOnly = !effectiveReadOnly && isAuthoredPreviewView;
  const effectiveReadOnlyRef = useRef(effectiveReadOnly);
  const isPreviewOnlyRef = useRef(isPreviewOnly);
  const preRenderedHolesRef = useRef<{
    editor: Editor | null;
    holes: Map<NodeKey, WidgetHoleInfo>;
    root: string | undefined;
  }>({ editor: null, holes: new Map(), root: undefined });
  const preservedPageGapsRef = useRef<Map<string, string> | null>(null);
  const preservedActivityHolesRef = useRef<{
    editor: Editor | null;
    holes: Map<NodeKey, WidgetHoleInfo>;
    root: string | undefined;
  }>({ editor: null, holes: new Map(), root: undefined });
  useLayoutEffect(() => {
    effectiveReadOnlyRef.current = effectiveReadOnly;
    isPreviewOnlyRef.current = isPreviewOnly;
    externalTextRuntime.setReadOnly(effectiveReadOnly || isPreviewOnly);
    (
      globalThis as {
        readonly __EDITOR_REACT_RENDER_PROFILER__?: {
          readonly record?: (e: { readonly kind: string }) => void;
        };
      }
    ).__EDITOR_REACT_RENDER_PROFILER__?.record?.({ kind: 'editable' });
  });

  const buildInitialDomSpec = (): DOMSpec | undefined => {
    if (
      !domSpec &&
      !hasCustomLeafRenderer &&
      !hasMarkDecoSources &&
      !hasStaticRenderElement &&
      !hasStaticRegistryComponent
    ) {
      return undefined;
    }
    const baseElement = domSpec?.element;
    const baseLeaf = domSpec?.leaf;
    const baseDeco = domSpec?.decorateTextLeaf;
    const runtimeDeco = createPlateRuntimeDecorateTextLeaf(editor, root);
    const elementFn: DOMSpec['element'] =
      hasStaticRenderElement || hasStaticRegistryComponent
        ? (el, path) =>
            probeRegistryStaticElementSpec(el, path, editor) ??
            resolveRenderElementStaticSpec(el, path, renderElement, editor) ??
            editor.kit.domElementSpecs.get(el.type)?.(el, path) ?? {
              tag: editor.kit.schema.isInline(el.type) ? 'span' : 'div',
            }
        : baseElement;
    const leafFn: DOMSpec['leaf'] = hasCustomLeafRenderer
      ? (marks, text, path) => {
          const fromReact = extractLeafSpecFromRenderers(
            text,
            path,
            renderLeaf,
            renderText
          );
          return baseLeaf
            ? mergeLeafSpecs(baseLeaf(marks, text, path), fromReact)
            : fromReact;
        }
      : baseLeaf;
    const decorateFn: DOMSpec['decorateTextLeaf'] = hasMarkDecoSources
      ? (leaf, path) => {
          const markSpans = compiledDecorations.markSpansByLeafPath.get(
            path.join(',')
          );
          const extraBase = baseDeco ? baseDeco(leaf, path) : undefined;
          const extraRuntime =
            !baseDeco && runtimeDeco ? runtimeDeco(leaf, path) : undefined;
          const inherited = extraBase ?? extraRuntime;
          if (!markSpans || markSpans.length === 0) return inherited ?? [];
          if (!inherited || inherited.length === 0) return markSpans;
          return [...inherited, ...markSpans];
        }
      : baseDeco;
    return {
      ...domSpec,
      ...(decorateFn ? { decorateTextLeaf: decorateFn } : {}),
      ...(elementFn ? { element: elementFn } : {}),
      ...(leafFn ? { leaf: leafFn } : {}),
    };
  };

  const makeFrozen = () => ({
    editor,
    markup: renderInitialEditableHtml(
      editor,
      root,
      effectiveVirtualize,
      buildInitialDomSpec(),
      widgetMap,
      renderElement,
      Boolean(domSpec?.element),
      effectiveReadOnly,
      Boolean(unknownElementWidget),
      compiledDecorations.decoratedBlockIndices,
      Boolean(voidWidget),
      hasRenderPlaceholder
    ),
    root,
    virtualize: effectiveVirtualize,
  });
  const [frozenMarkup, setFrozenMarkup] = useState(makeFrozen);
  if (
    frozenMarkup.editor !== editor ||
    frozenMarkup.root !== root ||
    frozenMarkup.virtualize !== effectiveVirtualize
  ) {
    setFrozenMarkup(makeFrozen());
  }

  const activateLazyKey = useCallback(
    (key: NodeKey, container: HTMLElement) => {
      observerRef.current?.unobserve?.(container);
      observedContainersRef.current.delete(container);
      // Clear static fallback HTML outside React state updater so concurrent/StrictMode renders stay pure
      if (
        !activatedKeysRef.current.has(key) &&
        !mountedPortalContainersRef.current.has(container) &&
        container.childNodes.length > 0
      ) {
        container.textContent = '';
        clearedPendingRef.current.set(key, container);
      }
      activatedKeysRef.current.add(key);
      setPortalState((prevState) => {
        const cap = Math.max(1, propsRef.current.maxActivePortals ?? 128);
        const prev = prevState.activatedLru;
        if (prev.get(key) === container) {
          let lastKey: NodeKey | undefined;
          for (const k of prev.keys()) lastKey = k;
          if (lastKey === key) return prevState;
        }
        const next = new Map(prev);
        next.delete(key);
        next.set(key, container);
        while (next.size > cap) {
          const oldest = next.keys().next().value;
          if (oldest === undefined || oldest === key) break;
          next.delete(oldest);
        }
        return { ...prevState, activatedLru: next };
      });
    },
    []
  );

  // Restore sanitized renderStatic fallback HTML whenever a lazy portal is evicted from the LRU (or batch-evicted before commit)
  useLayoutEffect(() => {
    const prev = prevActivatedRef.current;
    const cur = portalState.activatedLru;
    const clearedPending = clearedPendingRef.current;
    activatedKeysRef.current = new Set(cur.keys());

    for (const src of prev !== cur
      ? [prev, clearedPending]
      : [clearedPending]) {
      for (const [evictedKey, prevContainer] of src) {
        if (cur.has(evictedKey)) continue;
        const hole = portalState.map.get(evictedKey);
        if (!hole || hole.container !== prevContainer) continue;
        if (mountedPortalContainersRef.current.has(hole.container)) continue;
        const cfg = widgetMap.get(hole.node.type);
        if (cfg) {
          restoreStaticHole(
            hole,
            cfg,
            evictedKey,
            containerToKeyRef.current,
            observedContainersRef.current,
            observerRef.current,
            mountedPortalContainersRef.current
          );
        }
      }
    }
    clearedPending.clear();
    prevActivatedRef.current = cur;
  }, [portalState.activatedLru, portalState.map, widgetMap]);

  // React 19 ref callback with cleanup: mounts synchronously on commit (zero blank frame)
  const editableRefCallback = useCallback(
    (el: HTMLDivElement | null) => {
      internalEditableRef.current = el;
      setMountedEditable(el);
      const isMainRootView = root === undefined || root === 'main';
      const sharedRef = sharedEditableRefRef.current;
      if (sharedRef && isMainRootView) sharedRef.current = el;
      assignRef(propsRef.current.editableRef, el);
      if (!el) return undefined;
      mountGenRef.current += 1;
      const mountGen = mountGenRef.current;

      let cachedLiveKit: CompiledKit | null = null;
      let cachedLiveWidgets: PlateViewProps['widgets'];
      let cachedLiveMap: ReadonlyMap<
        string,
        BoundWidgetConfig<any>
      > = new Map();
      let cachedLiveTypes: ReadonlySet<string> | undefined;

      const getLiveWidgetMap = () => {
        const curWidgets = propsRef.current.widgets;
        if (cachedLiveKit === editor.kit && cachedLiveWidgets === curWidgets) {
          return cachedLiveMap;
        }
        cachedLiveKit = editor.kit;
        cachedLiveWidgets = curWidgets;
        cachedLiveMap = compileWidgetMap(cachedLiveKit, curWidgets);
        cachedLiveTypes =
          cachedLiveMap.size > 0 ? new Set(cachedLiveMap.keys()) : undefined;
        return cachedLiveMap;
      };

      const IOCtor = (
        globalThis as { IntersectionObserver?: typeof IntersectionObserver }
      ).IntersectionObserver;
      const initialIoRoot = propsRef.current.scrollContainer ?? null;
      const io =
        typeof IOCtor === 'function'
          ? new IOCtor(
              (entries) => {
                for (const entry of entries) {
                  if (!entry.isIntersecting) continue;
                  const key = containerToKeyRef.current.get(entry.target);
                  if (key !== undefined) {
                    activateLazyKey(key, entry.target as HTMLElement);
                  }
                }
              },
              { root: initialIoRoot, rootMargin: '200px 0px' }
            )
          : null;
      observerRef.current = io;
      observerRootRef.current = initialIoRoot;

      const unobserveEl = (c: Element) => {
        observerRef.current?.unobserve?.(c);
        observedContainersRef.current.delete(c);
        containerToKeyRef.current.delete(c);
      };
      const clearObservedContainers = () => {
        for (const c of observedContainersRef.current) unobserveEl(c);
      };

      const adoptPreRenderedHole = (hole: WidgetHoleInfo): WidgetHoleInfo => {
        const preserved =
          preservedActivityHolesRef.current.editor === editor &&
          preservedActivityHolesRef.current.root === root
            ? preservedActivityHolesRef.current.holes.get(hole.key)
            : undefined;
        if (preserved) {
          preservedActivityHolesRef.current.holes.delete(hole.key);
          if (
            preserved.container !== hole.container &&
            hole.container.parentNode
          ) {
            hole.container.replaceWith(preserved.container);
            (hole as { container: HTMLElement }).container =
              preserved.container;
          }
          clearedEagerContainersRef.current.add(preserved.container);
          return hole;
        }
        const pre =
          preRenderedHolesRef.current.editor === editor &&
          preRenderedHolesRef.current.root === root
            ? preRenderedHolesRef.current.holes.get(hole.key)
            : undefined;
        if (
          pre &&
          pre.container !== hole.container &&
          hole.container.parentNode
        ) {
          preRenderedHolesRef.current.holes.delete(hole.key);
          hole.container.replaceWith(pre.container);
          (hole as { container: HTMLElement }).container = pre.container;
          clearedEagerContainersRef.current.add(pre.container);
        }
        return hole;
      };

      const syncWidgetHostAttrs = (hole: WidgetHoleInfo) => {
        const hostEl = hole.container.parentElement;
        if (!hostEl || !hostEl.hasAttribute('data-widget-key')) return;
        const isVoidNode = editor.kit.schema.isVoid(hole.node.type);
        const isInlineNode = editor.kit.schema.isInline(hole.node.type);
        if (isVoidNode) {
          if (hostEl.getAttribute('data-editor-void') !== 'true') {
            hostEl.setAttribute('data-editor-void', 'true');
          }
        } else if (hostEl.hasAttribute('data-editor-void')) {
          hostEl.removeAttribute('data-editor-void');
        }
        if (isInlineNode) {
          if (hostEl.getAttribute('data-editor-inline') !== 'true') {
            hostEl.setAttribute('data-editor-inline', 'true');
          }
        } else if (hostEl.hasAttribute('data-editor-inline')) {
          hostEl.removeAttribute('data-editor-inline');
        }
        if (isVoidNode && !isInlineNode && !effectiveReadOnlyRef.current) {
          if (hostEl.getAttribute('draggable') !== 'true') {
            hostEl.setAttribute('draggable', 'true');
          }
        } else if (hostEl.hasAttribute('draggable')) {
          hostEl.removeAttribute('draggable');
        }
        syncWidgetHostElementAttr(hole, editor);
      };

      const handleHole = (rawHole: WidgetHoleInfo, isUpdate = false) => {
        const hole = adoptPreRenderedHole(rawHole);
        syncWidgetHostAttrs(hole);
        const cfg = getLiveWidgetMap().get(hole.node.type);
        if (!isLazyWidget(cfg)) {
          if (
            hole.node.type === 'table' &&
            hole.contentDOM &&
            hole.node.children.length > 0 &&
            (mountedPortalContainersRef.current.has(hole.container) ||
              (HIDDEN_BOUNDARY_DETACH_COUNTS.get(hole.contentDOM) ?? 0) > 0)
          ) {
            detachHiddenTableWrapper(hole.contentDOM);
          }
          if (
            !isUpdate &&
            !clearedEagerContainersRef.current.has(hole.container) &&
            !mountedPortalContainersRef.current.has(hole.container) &&
            hole.container.childNodes.length > 0 &&
            !(hole.contentDOM && hole.container.contains(hole.contentDOM))
          ) {
            if (hole.container.getAttribute('data-widget-static') === 'true') {
              hole.container.textContent = '';
              hole.container.removeAttribute('data-widget-static');
            } else {
              for (const child of Array.from(hole.container.childNodes)) {
                if (isStaticSsrFallbackNode(child)) {
                  child.remove();
                }
              }
            }
          }
          clearedEagerContainersRef.current.add(hole.container);
          return;
        }
        const activeIo = observerRef.current;
        if (!activeIo) {
          activateLazyKey(hole.key, hole.container);
        } else {
          containerToKeyRef.current.set(hole.container, hole.key);
          observedContainersRef.current.add(hole.container);
          activeIo.observe(hole.container);
        }
      };

      const onInteract = (ev: Event) => {
        const w = (ev.target as HTMLElement | null)?.closest?.(
          '[data-widget-key]'
        ) as HTMLElement | null;
        const rawKey = w?.getAttribute('data-widget-key');
        const type = w?.getAttribute('data-node-type');
        const portal =
          rawKey && type && isLazyWidget(getLiveWidgetMap().get(type))
            ? (w?.querySelector?.(
                '[data-widget-portal="true"]'
              ) as HTMLElement | null)
            : null;
        if (portal && rawKey) {
          const parsedNum = Number(rawKey);
          const key = (Number.isFinite(parsedNum) &&
          String(parsedNum) === rawKey
            ? parsedNum
            : rawKey) as unknown as NodeKey;
          activateLazyKey(key, portal);
        }
      };

      const detachInteract = attachInteract(el, onInteract);

      const hasLivePlaceholderUi = () =>
        Boolean(
          propsRef.current.renderPlaceholder ||
          (typeof propsRef.current.placeholder === 'string' &&
            propsRef.current.placeholder.length > 0)
        );

      let prevEmptyForPlaceholder = isSingleEmptyDefaultBlock(editor, root);
      let pendingPlaceholderFlush = false;

      const onDecoCompositionStart = () => {
        isComposingRef.current = true;
        setEditorViewComposing(editor, true);
        if (hasLivePlaceholderUi()) {
          setIsComposingPlaceholder(true);
        }
      };
      const onDecoCompositionEnd = () => {
        isComposingRef.current = false;
        setEditorViewComposing(editor, false);
        if (hasLivePlaceholderUi()) {
          setIsComposingPlaceholder(false);
        }
        if (pendingPlaceholderFlush) {
          pendingPlaceholderFlush = false;
          queueMicrotask(() => {
            if (!isComposingRef.current && handleRef.current === handle) {
              handle.flush();
              syncNativeInjectNodePropsRef.current?.(true);
            }
          });
        }
        if (isPreviewOnlyRef.current) {
          queueMicrotask(() => {
            if (handleRef.current === handle) {
              handle.flush();
              syncNativeInjectNodePropsRef.current?.(true);
            }
          });
        }
        if (pendingDecoRefreshRef.current) {
          pendingDecoRefreshRef.current = false;
          setTimeout(() => {
            if (!isComposingRef.current && handleRef.current === handle) {
              bumpDecoVersion((v) => v + 1);
            }
          }, 0);
        }
      };
      const onPreviewWriteGuard = (rawEv: Event) => {
        if (
          !isPreviewOnlyRef.current ||
          !isEventOwnedByThisEditable(rawEv.target)
        ) {
          return;
        }
        if (rawEv.type === 'keydown') {
          const ev = rawEv as KeyboardEvent;
          const { key } = ev;
          const lower = key.toLowerCase();
          const hasMod = ev.metaKey || ev.ctrlKey;
          if (key === 'Backspace' || key === 'Delete' || key === 'Enter') {
            // native-override: block structural editing keys while document is in preview-only mode
            ev.preventDefault();
            ev.stopImmediatePropagation();
            return;
          }
          if (
            ev.ctrlKey &&
            !ev.metaKey &&
            !ev.altKey &&
            (lower === 'h' ||
              lower === 'd' ||
              lower === 'k' ||
              lower === 'o' ||
              lower === 't')
          ) {
            // native-override: block readline editing control shortcuts while document is in preview-only mode
            ev.preventDefault();
            ev.stopImmediatePropagation();
            return;
          }
          if (hasMod && !ev.altKey) {
            if (lower === 'x' || lower === 'v') {
              // native-override: block clipboard cut and paste shortcuts while document is in preview-only mode
              ev.preventDefault();
              ev.stopImmediatePropagation();
            }
            return;
          }
          if (key.length === 1 && !ev.metaKey && !ev.ctrlKey) {
            // native-override: block printable character typing while document is in preview-only mode
            ev.preventDefault();
            ev.stopImmediatePropagation();
          }
          return;
        }
        if (rawEv.type === 'beforeinput') {
          const ie = rawEv as InputEvent;
          if (
            ie.inputType === 'historyUndo' ||
            ie.inputType === 'historyRedo'
          ) {
            return;
          }
          if (ie.cancelable) {
            // native-override: block mutating beforeinput events while document is in preview-only mode
            ie.preventDefault();
            ie.stopImmediatePropagation();
          }
          return;
        }
        if (
          rawEv.type === 'paste' ||
          rawEv.type === 'cut' ||
          rawEv.type === 'drop'
        ) {
          // native-override: block paste, cut, and drop mutations while document is in preview-only mode
          rawEv.preventDefault();
          rawEv.stopImmediatePropagation();
        }
      };

      const isStruckAuthoredNode = (
        n: Descendant | null | undefined
      ): boolean => {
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
      };

      const isEmptyOrVoidOnlyDoc = (): boolean => {
        const blocks = editor.read.children(root);
        if (blocks.length === 0) return true;
        return blocks.every(
          (b) =>
            (isElementNode(b) && editor.kit.schema.isVoid(b.type)) ||
            isStruckAuthoredNode(b)
        );
      };

      const insertIntoEmptyOrVoidOnlyDoc = (
        text: string,
        origin: string
      ): void => {
        if (!text) return;
        const normRoot = root === 'main' ? undefined : root;
        editor.tx(
          (tx) => {
            tx.text.insert(text, { root: normRoot });
            const after = tx.children(normRoot);
            if (after.length === 0) {
              tx.insertNodes(
                [],
                0,
                [{ children: [{ text }], type: 'paragraph' }],
                normRoot
              );
              const pt: Point = { offset: text.length, path: [0, 0] };
              tx.setSelection({
                anchor: pt,
                focus: pt,
                kind: 'text',
                ...(normRoot !== undefined ? { root: normRoot } : {}),
              });
            }
          },
          { origin }
        );
      };

      const onEmptyDocBeforeInput = (rawEv: Event) => {
        if (
          rawEv.defaultPrevented ||
          effectiveReadOnlyRef.current ||
          isPreviewOnlyRef.current ||
          isComposingRef.current ||
          !isEventOwnedByThisEditable(rawEv.target)
        ) {
          return;
        }
        const ie = rawEv as InputEvent;
        if (
          ie.inputType !== 'insertText' ||
          typeof ie.data !== 'string' ||
          ie.data.length === 0
        ) {
          return;
        }
        if (!isEmptyOrVoidOnlyDoc()) return;
        // native-override: route text insertion into empty or void-only document through model transaction
        ie.preventDefault();
        ie.stopImmediatePropagation();
        insertIntoEmptyOrVoidOnlyDoc(ie.data, 'input:insertText');
      };

      const onEmptyDocPaste = (rawEv: Event) => {
        if (
          rawEv.defaultPrevented ||
          effectiveReadOnlyRef.current ||
          isPreviewOnlyRef.current ||
          !isEventOwnedByThisEditable(rawEv.target)
        ) {
          return;
        }
        if (!isEmptyOrVoidOnlyDoc()) return;
        const ce = rawEv as ClipboardEvent;
        const html = ce.clipboardData?.getData('text/html') ?? '';
        if (html.includes('data-editor-fragment=')) return;
        const plain = ce.clipboardData?.getData('text/plain') ?? '';
        if (!plain) return;
        // native-override: route plain-text paste into empty or void-only document through model transaction
        ce.preventDefault();
        insertIntoEmptyOrVoidOnlyDoc(plain, 'clipboard:paste');
      };

      const onAuthoredNavKeyDown = (rawEv: Event) => {
        if (
          rawEv.defaultPrevented ||
          isComposingRef.current ||
          !isEventOwnedByThisEditable(rawEv.target)
        ) {
          return;
        }
        const ev = rawEv as KeyboardEvent;
        const sel = editor.read.selection();
        if (!sel || sel.kind !== 'text') return;
        const normRoot = root === 'main' ? undefined : root;
        const selRoot =
          'root' in sel && typeof sel.root === 'string'
            ? sel.root === 'main'
              ? undefined
              : sel.root
            : undefined;
        if (selRoot !== normRoot) return;

        if (
          ev.ctrlKey &&
          !ev.metaKey &&
          !ev.altKey &&
          (ev.key === 'Home' || ev.key === 'End')
        ) {
          const children = editor.read.children(normRoot);
          const firstPath =
            ev.key === 'Home' ? findFirstLeafPath(children) : null;
          const edge: Point | null =
            ev.key === 'Home'
              ? firstPath
                ? { offset: 0, path: firstPath }
                : null
              : findLastLeafPoint(children);
          if (edge) {
            // native-override: move selection to document start or end in model on Ctrl+Home/End
            ev.preventDefault();
            ev.stopImmediatePropagation();
            editor.tx(
              (tx) => {
                tx.setSelection({
                  anchor: ev.shiftKey ? sel.anchor : edge,
                  focus: edge,
                  kind: 'text',
                  ...(normRoot !== undefined ? { root: normRoot } : {}),
                });
              },
              { origin: 'input:docEdgeNav', save: false }
            );
          }
          return;
        }

        if (
          !ev.shiftKey &&
          !ev.metaKey &&
          !ev.ctrlKey &&
          !ev.altKey &&
          (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft')
        ) {
          const isExpanded =
            !pathEquals(sel.anchor.path, sel.focus.path) ||
            sel.anchor.offset !== sel.focus.offset;
          if (!isExpanded) return;
          const [startPt, endPt] =
            comparePoints(sel.anchor, sel.focus) <= 0
              ? [sel.anchor, sel.focus]
              : [sel.focus, sel.anchor];
          if (ev.key === 'ArrowRight' && endPt.offset === 0) {
            const leafIdx = endPt.path.at(-1) ?? 0;
            if (leafIdx > 0) {
              const prevLeaf = editor.read.node(
                [...endPt.path.slice(0, -1), leafIdx - 1],
                normRoot
              );
              if (isStruckAuthoredNode(prevLeaf)) {
                // native-override: collapse expanded selection past preceding deleted authored node via model
                ev.preventDefault();
                ev.stopImmediatePropagation();
                editor.tx(
                  (tx) => {
                    tx.setSelection({
                      anchor: endPt,
                      focus: endPt,
                      kind: 'text',
                      ...(normRoot !== undefined ? { root: normRoot } : {}),
                    });
                  },
                  { origin: 'input:collapseStruck', save: false }
                );
              }
            }
          } else if (ev.key === 'ArrowLeft') {
            const startLeaf = editor.read.node(startPt.path, normRoot);
            if (
              startLeaf &&
              isTextNode(startLeaf) &&
              startPt.offset === startLeaf.text.length
            ) {
              const leafIdx = startPt.path.at(-1) ?? 0;
              const nextLeaf = editor.read.node(
                [...startPt.path.slice(0, -1), leafIdx + 1],
                normRoot
              );
              if (isStruckAuthoredNode(nextLeaf)) {
                // native-override: collapse expanded selection before following deleted authored node via model
                ev.preventDefault();
                ev.stopImmediatePropagation();
                editor.tx(
                  (tx) => {
                    tx.setSelection({
                      anchor: startPt,
                      focus: startPt,
                      kind: 'text',
                      ...(normRoot !== undefined ? { root: normRoot } : {}),
                    });
                  },
                  { origin: 'input:collapseStruck', save: false }
                );
              }
            }
          }
        }
      };
      const onDecoCopy = (rawEv: Event) => {
        if (rawEv.defaultPrevented) return;
        const decos = compiledDecorationsRef.current;
        if (!decos.hasAny) return;
        const sel = editor.read.selection();
        if (!sel || sel.kind !== 'text') return;
        if (
          pathEquals(sel.anchor.path, sel.focus.path) &&
          sel.anchor.offset === sel.focus.offset
        ) {
          return;
        }
        const [from, to] =
          comparePoints(sel.anchor, sel.focus) <= 0
            ? [sel.anchor, sel.focus]
            : [sel.focus, sel.anchor];
        const plain = extractModelPlainTextForRange(
          editor.read.children(root),
          from,
          to,
          decos.foldByBlockIndex
        );
        const ev = rawEv as ClipboardEvent;
        if (ev.clipboardData) {
          ev.clipboardData.setData('text/plain', plain);
          // native-override: supply model plain text for copy when structural decorations fold blocks
          ev.preventDefault();
        }
      };
      const onDecoKeyDown = (rawEv: Event) => {
        if (isComposingRef.current) return;
        if (
          rawEv.target instanceof Element &&
          rawEv.target.closest('[data-foreign-surface="external-text"]')
        ) {
          return;
        }
        const decos = compiledDecorationsRef.current;
        if (!decos.hasAny) return;
        const ev = rawEv as KeyboardEvent;
        if (ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey) return;
        const sel = editor.read.selection();
        if (!sel || sel.kind !== 'text') return;
        if (
          !pathEquals(sel.anchor.path, sel.focus.path) ||
          sel.anchor.offset !== sel.focus.offset
        ) {
          return;
        }
        const pt = sel.focus;
        const setCaret = (nextPt: Point, origin: string) => {
          editor.tx(
            (tx) => {
              tx.setSelection({
                anchor: nextPt,
                focus: nextPt,
                kind: 'text',
                ...(root ? { root } : {}),
              });
            },
            { origin, save: false }
          );
        };

        if (ev.key === 'ArrowRight') {
          const hit = decos.atomicIntervals.find(
            (iv) => pathEquals(iv.path, pt.path) && iv.startOffset === pt.offset
          );
          if (hit) {
            // native-override: step caret atomically past inline replacement decoration on ArrowRight
            ev.preventDefault();
            ev.stopImmediatePropagation();
            setCaret(
              { offset: hit.endOffset, path: hit.path },
              'input:decoArrowRight'
            );
            return;
          }
        }
        if (ev.key === 'ArrowLeft') {
          const hit = decos.atomicIntervals.find(
            (iv) => pathEquals(iv.path, pt.path) && iv.endOffset === pt.offset
          );
          if (hit) {
            // native-override: step caret atomically before inline replacement decoration on ArrowLeft
            ev.preventDefault();
            ev.stopImmediatePropagation();
            setCaret(
              { offset: hit.startOffset, path: hit.path },
              'input:decoArrowLeft'
            );
            return;
          }
        }
        if (ev.key === 'Backspace' && !effectiveReadOnlyRef.current) {
          const hit = decos.atomicIntervals.find(
            (iv) => pathEquals(iv.path, pt.path) && iv.endOffset === pt.offset
          );
          if (hit) {
            // native-override: delete entire atomic inline decoration range on Backspace via model
            ev.preventDefault();
            ev.stopImmediatePropagation();
            editor.tx(
              (tx) => {
                tx.deleteText(
                  hit.path,
                  hit.startOffset,
                  hit.endOffset - hit.startOffset,
                  root
                );
                const caret: Point = {
                  offset: hit.startOffset,
                  path: hit.path,
                };
                tx.setSelection({
                  anchor: caret,
                  focus: caret,
                  kind: 'text',
                  ...(root ? { root } : {}),
                });
              },
              { origin: 'input:decoBackspaceAtomic' }
            );
            return;
          }
          const curBlockIdx = pt.path[0] ?? 0;
          if (pt.offset === 0 && curBlockIdx > 0) {
            const curBlock = editor.read.blockAt(curBlockIdx, root);
            const firstLeaf =
              curBlock && isElementNode(curBlock)
                ? findFirstLeafPath(curBlock.children, [curBlockIdx])
                : null;
            const prevFold = decos.foldByBlockIndex.get(curBlockIdx - 1);
            if (prevFold && firstLeaf && pathEquals(firstLeaf, pt.path)) {
              // native-override: remove preceding folded block range on Backspace at block start via model
              ev.preventDefault();
              ev.stopImmediatePropagation();
              const deleteCount = prevFold.toIndex - prevFold.fromIndex + 1;
              editor.tx(
                (tx) => {
                  tx.removeNodes([], prevFold.fromIndex, deleteCount, root);
                  const nextPt: Point = {
                    offset: 0,
                    path: [prevFold.fromIndex, ...pt.path.slice(1)],
                  };
                  tx.setSelection({
                    anchor: nextPt,
                    focus: nextPt,
                    kind: 'text',
                    ...(root ? { root } : {}),
                  });
                },
                { origin: 'input:decoBackspaceFold' }
              );
              return;
            }
          }
        }
        if (ev.key === 'Delete' && !effectiveReadOnlyRef.current) {
          const hit = decos.atomicIntervals.find(
            (iv) => pathEquals(iv.path, pt.path) && iv.startOffset === pt.offset
          );
          if (hit) {
            // native-override: delete entire atomic inline decoration range on Delete via model
            ev.preventDefault();
            ev.stopImmediatePropagation();
            editor.tx(
              (tx) => {
                tx.deleteText(
                  hit.path,
                  hit.startOffset,
                  hit.endOffset - hit.startOffset,
                  root
                );
                const caret: Point = {
                  offset: hit.startOffset,
                  path: hit.path,
                };
                tx.setSelection({
                  anchor: caret,
                  focus: caret,
                  kind: 'text',
                  ...(root ? { root } : {}),
                });
              },
              { origin: 'input:decoDeleteAtomic' }
            );
            return;
          }
        }
        if (ev.key === 'ArrowDown') {
          const curBlockIdx = pt.path[0] ?? 0;
          const nextFold = decos.foldByBlockIndex.get(curBlockIdx + 1);
          if (nextFold) {
            let targetIdx = nextFold.toIndex + 1;
            const total = editor.read.blockCount(root);
            while (targetIdx < total && decos.foldByBlockIndex.has(targetIdx)) {
              const f = decos.foldByBlockIndex.get(targetIdx);
              if (!f) break;
              targetIdx = f.toIndex + 1;
            }
            if (targetIdx < total) {
              const targetBlock = editor.read.blockAt(targetIdx, root);
              const targetLeaf =
                targetBlock && isElementNode(targetBlock)
                  ? findFirstLeafPath(targetBlock.children, [targetIdx])
                  : [targetIdx, 0];
              if (targetLeaf) {
                // native-override: skip folded block range when navigating down with ArrowDown via model
                ev.preventDefault();
                ev.stopImmediatePropagation();
                setCaret(
                  { offset: 0, path: targetLeaf },
                  'input:decoArrowDownFold'
                );
                return;
              }
            }
          }
        }
        if (ev.key === 'ArrowUp') {
          const curBlockIdx = pt.path[0] ?? 0;
          const prevFold =
            curBlockIdx > 0
              ? decos.foldByBlockIndex.get(curBlockIdx - 1)
              : undefined;
          if (prevFold) {
            let targetIdx = prevFold.fromIndex - 1;
            while (targetIdx >= 0 && decos.foldByBlockIndex.has(targetIdx)) {
              const f = decos.foldByBlockIndex.get(targetIdx);
              if (!f) break;
              targetIdx = f.fromIndex - 1;
            }
            if (targetIdx >= 0) {
              const targetBlock = editor.read.blockAt(targetIdx, root);
              const targetPt =
                targetBlock && isElementNode(targetBlock)
                  ? findLastLeafPoint(targetBlock.children, [targetIdx])
                  : { offset: 0, path: [targetIdx, 0] };
              if (targetPt) {
                // native-override: skip folded block range when navigating up with ArrowUp via model
                ev.preventDefault();
                ev.stopImmediatePropagation();
                setCaret(targetPt, 'input:decoArrowUpFold');
              }
            }
          }
        }
      };

      const onVoidHistoryKeyDown = (rawEv: Event) => {
        if (rawEv.defaultPrevented || effectiveReadOnlyRef.current) return;
        const ev = rawEv as KeyboardEvent;
        if (isComposingKeyEvent(ev)) return;
        const isRedo = isHotkey(['mod+shift+z', 'mod+y'], ev);
        const isUndo = !isRedo && isHotkey('mod+z', ev);
        if (!isUndo && !isRedo) return;
        const rawTarget = rawEv.target;
        if (!(rawTarget instanceof Node)) return;
        const activeTarget = getActiveElement(el.ownerDocument);
        if (activeTarget && activeTarget !== el) {
          let activeCur: Element | null = activeTarget;
          while (activeCur && activeCur !== el) {
            if (activeCur.getAttribute('data-editor') === 'true') return;
            if (
              activeCur instanceof HTMLElement &&
              isNativeTextControlElement(activeCur)
            ) {
              return;
            }
            if (
              activeCur.getAttribute('data-foreign-surface') === 'external-text'
            ) {
              return;
            }
            const ce = activeCur.getAttribute('contenteditable')?.toLowerCase();
            if (ce === 'true' || ce === 'plaintext-only') return;
            if (activeCur.parentElement) {
              activeCur = activeCur.parentElement;
            } else {
              const rootNode = activeCur.getRootNode();
              activeCur =
                typeof ShadowRoot !== 'undefined' &&
                rootNode instanceof ShadowRoot &&
                rootNode.host instanceof Element
                  ? rootNode.host
                  : null;
            }
          }
        }
        let cur: HTMLElement | null =
          rawTarget instanceof HTMLElement
            ? rawTarget
            : rawTarget.parentElement;
        let insideVoidOrPortal = false;
        while (cur && cur !== el) {
          if (cur.getAttribute('data-editor') === 'true') return;
          if (isNativeTextControlElement(cur)) return;
          if (cur.getAttribute('data-foreign-surface') === 'external-text') {
            return;
          }
          const ce = cur.getAttribute('contenteditable')?.toLowerCase();
          if (ce === 'true' || ce === 'plaintext-only') return;
          if (
            ce === 'false' ||
            cur.hasAttribute('data-editor-void') ||
            cur.hasAttribute('data-widget-portal')
          ) {
            insideVoidOrPortal = true;
          }
          cur = cur.parentElement;
        }
        if (!insideVoidOrPortal) return;
        const historyPort = editor.getPort(HistoryReplayPort);
        if (!historyPort) return;
        // native-override: non-text controls (e.g. radio/button) inside editable voids replay editor history
        ev.preventDefault();
        ev.stopPropagation();
        if (isRedo) historyPort.redo();
        else historyPort.undo();
        const selAfter = editor.read.selection();
        if (selAfter) {
          const targetRootKey = selAfter.root ?? 'main';
          const isButtonTarget = Boolean(
            rawTarget instanceof Element &&
            rawTarget.closest('button, [role="button"]')
          );
          if (targetRootKey !== 'main' || isButtonTarget) {
            const focusedCopy = getFocusedContentRootCopy(editor);
            const preferredOwner =
              focusedCopy && focusedCopy.childRoot === targetRootKey
                ? focusedCopy
                : null;
            const targetEl = getPreferredMountedRootEditable(
              editor,
              targetRootKey,
              preferredOwner
            );
            if (targetEl && targetEl.isConnected) {
              const applyRestore = () => {
                if (contractDisposed || !targetEl.isConnected) return;
                const latestSel = editor.read.selection();
                if (
                  !latestSel ||
                  (latestSel.root ?? 'main') !== targetRootKey
                ) {
                  return;
                }
                recordFocusedRootEditable(editor, targetRootKey, targetEl);
                targetEl.focus({ preventScroll: true });
                writeSelectionToMountedEditable(
                  editor,
                  targetRootKey,
                  targetEl,
                  latestSel
                );
              };
              applyRestore();
              queueMicrotask(applyRestore);
            }
          }
        }
      };

      const viewRootKey = root ?? 'main';
      const normViewRoot = root === 'main' ? undefined : root;
      const unregisterRootEditable = registerMountedRootEditable(
        editor,
        viewRootKey,
        el
      );

      let suppressProjectedSelChange = false;
      const clearNativeSelectionInEditable = () => {
        const domSel = getDocumentSelection(el.ownerDocument);
        if (
          !domSel ||
          domSel.rangeCount === 0 ||
          ((!domSel.anchorNode || !el.contains(domSel.anchorNode)) &&
            (!domSel.focusNode || !el.contains(domSel.focusNode)))
        ) {
          return;
        }
        suppressProjectedSelChange = true;
        try {
          clearDOMSelection(domSel);
        } finally {
          suppressProjectedSelChange = false;
        }
      };

      const trackedViewSelWrappers: HTMLElement[] = [];
      const trackedViewSelStamped: Array<{
        readonly bg: string;
        readonly color: string;
        readonly el: HTMLElement;
      }> = [];
      let savedCaretColor: string | null = null;
      const hideCaretForViewSelection = () => {
        if (savedCaretColor === null) {
          savedCaretColor = el.style.caretColor;
        }
        el.style.caretColor = 'transparent';
      };
      const clearViewSelectionOverlay = () => {
        if (savedCaretColor !== null) {
          el.style.caretColor = savedCaretColor;
          savedCaretColor = null;
        }
        for (const item of trackedViewSelStamped) {
          item.el.removeAttribute('data-editor-view-selection');
          item.el.style.backgroundColor = item.bg;
          item.el.style.color = item.color;
        }
        trackedViewSelStamped.length = 0;
        const parentsToNormalize = new Set<Node>();
        for (const wrap of trackedViewSelWrappers) {
          const parent = wrap.parentNode;
          if (!parent) continue;
          while (wrap.firstChild) {
            wrap.before(wrap.firstChild);
          }
          wrap.remove();
          parentsToNormalize.add(parent);
        }
        trackedViewSelWrappers.length = 0;
        const domSelForNormalize = getDocumentSelection(el.ownerDocument);
        for (const parent of parentsToNormalize) {
          if (!parent.isConnected) continue;
          const selInParent = Boolean(
            domSelForNormalize &&
            ((domSelForNormalize.anchorNode &&
              parent.contains(domSelForNormalize.anchorNode)) ||
              (domSelForNormalize.focusNode &&
                parent.contains(domSelForNormalize.focusNode)))
          );
          if (!selInParent) parent.normalize();
        }
      };

      const paintViewSelectionRange = (startPt: Point, endPt: Point) => {
        if (comparePoints(startPt, endPt) >= 0) return;
        const startBlock = startPt.path[0] ?? 0;
        const endBlock = endPt.path[0] ?? startBlock;
        const doc = el.ownerDocument;
        let linearIdx = 0;
        for (const rawChild of Array.from(el.children)) {
          const child = rawChild as HTMLElement & { __edBlockIdx?: number };
          if (
            child.hasAttribute('data-virtual-spacer') ||
            child.hasAttribute('data-editor-viewport-boundary') ||
            child.style.display === 'none'
          ) {
            continue;
          }
          let blockIdx: number;
          if (typeof child.__edBlockIdx === 'number') {
            blockIdx = child.__edBlockIdx;
          } else if (child.hasAttribute('data-index')) {
            const parsed = Number.parseInt(
              child.getAttribute('data-index') ?? '',
              10
            );
            blockIdx = Number.isInteger(parsed) ? parsed : linearIdx;
          } else {
            const bk =
              child.getAttribute('data-editor-node-key') ??
              child.getAttribute('data-widget-key') ??
              child.getAttribute('data-node-key');
            const bp = bk
              ? editor.read.nodes.path(bk, normViewRoot)
              : undefined;
            blockIdx = bp && bp.length > 0 ? bp[0] : linearIdx;
          }
          linearIdx += 1;
          if (blockIdx < startBlock || blockIdx > endBlock) continue;

          const textHosts = Array.from(
            child.querySelectorAll<HTMLElement>('[data-editor-node="text"]')
          ).filter((th) => {
            if (
              th.closest('[data-editor="true"]') !== el ||
              th.closest('[data-foreign-surface]') ||
              th.closest('[data-editor-hidden-slot="true"]')
            ) {
              return false;
            }
            const ceFalse = th.closest('[contenteditable="false"]');
            return !ceFalse || ceFalse === el || !el.contains(ceFalse);
          });
          for (const textHost of textHosts) {
            const directPath = textHost.getAttribute('data-editor-path');
            let leafPath: Path | null = null;
            if (directPath) {
              const parsed = directPath
                .split(',')
                .map((p) => Number.parseInt(p, 10));
              if (parsed.every(Number.isInteger)) leafPath = parsed;
            } else {
              const nk = textHost.getAttribute('data-editor-node-key');
              if (nk) {
                leafPath = editor.read.nodes.path(nk, normViewRoot) ?? null;
              } else if (textHosts.length === 1) {
                leafPath = [blockIdx, 0];
              }
            }
            if (!leafPath) continue;
            const cmpStart = pathCompare(leafPath, startPt.path);
            const cmpEnd = pathCompare(leafPath, endPt.path);
            if (cmpStart < 0 || cmpEnd > 0) continue;
            const leafNode = editor.read.node(leafPath, normViewRoot);
            if (
              !leafNode ||
              !isTextNode(leafNode) ||
              leafNode.text.length === 0
            ) {
              continue;
            }
            const selStart =
              cmpStart === 0
                ? Math.max(0, Math.min(startPt.offset, leafNode.text.length))
                : 0;
            const selEnd =
              cmpEnd === 0
                ? Math.max(0, Math.min(endPt.offset, leafNode.text.length))
                : leafNode.text.length;
            if (selEnd <= selStart) continue;

            const slices: Array<{
              readonly hi: number;
              readonly lo: number;
              readonly tn: globalThis.Text;
            }> = [];
            const walker = doc.createTreeWalker(textHost, NodeFilter.SHOW_TEXT);
            let pos = 0;
            let cur = walker.nextNode();
            while (cur) {
              const tn = cur as globalThis.Text;
              const parentEl = tn.parentElement;
              if (
                parentEl &&
                !parentEl.closest('[data-editor-zero-width]') &&
                tn.data.length > 0
              ) {
                const len = tn.data.length;
                const nodeStart = pos;
                const nodeEnd = pos + len;
                pos = nodeEnd;
                const lo = Math.max(selStart, nodeStart) - nodeStart;
                const hi = Math.min(selEnd, nodeEnd) - nodeStart;
                if (hi > lo) {
                  slices.push({ hi, lo, tn });
                }
              }
              cur = walker.nextNode();
            }

            for (const { hi, lo, tn } of slices) {
              const parentEl = tn.parentElement;
              if (
                lo === 0 &&
                hi === tn.data.length &&
                parentEl &&
                parentEl.tagName === 'SPAN' &&
                parentEl.childNodes.length === 1 &&
                parentEl !== textHost &&
                !parentEl.hasAttribute('data-editor-view-selection')
              ) {
                trackedViewSelStamped.push({
                  bg: parentEl.style.backgroundColor,
                  color: parentEl.style.color,
                  el: parentEl,
                });
                parentEl.setAttribute('data-editor-view-selection', 'true');
                parentEl.style.backgroundColor = 'Highlight';
                parentEl.style.color = 'HighlightText';
                continue;
              }
              if (hi < tn.data.length) {
                tn.splitText(hi);
              }
              const targetTextNode = lo > 0 ? tn.splitText(lo) : tn;
              const wrap = doc.createElement('span');
              wrap.setAttribute('data-editor-view-selection', 'true');
              wrap.setAttribute('data-editor-string', 'true');
              wrap.setAttribute('data-editor-view-sel-wrap', 'true');
              wrap.style.backgroundColor = 'Highlight';
              wrap.style.color = 'HighlightText';
              targetTextNode.parentNode?.insertBefore(wrap, targetTextNode);
              wrap.appendChild(targetTextNode);
              trackedViewSelWrappers.push(wrap);
            }
          }
        }
      };

      const sameViewSelectionOwner = (
        a: ProjectedViewSelectionOwner | undefined,
        b: ProjectedViewSelectionOwner | null | undefined
      ): boolean =>
        Boolean(
          a &&
          b &&
          a.childRoot === b.childRoot &&
          a.ownerRoot === b.ownerRoot &&
          pathEquals(a.ownerPath, b.ownerPath) &&
          (!a.slot || !b.slot || a.slot === b.slot)
        );

      const getRootFirstPoint = (r: string | undefined): Point | null => {
        const ch = resolveEditorForRoot(editor, r).read.children(r);
        const firstPath = findFirstLeafPath(ch, []);
        return firstPath ? { offset: 0, path: firstPath } : null;
      };

      const getRootLastPoint = (r: string | undefined): Point | null =>
        findLastLeafPoint(resolveEditorForRoot(editor, r).read.children(r), []);

      const getBlockFirstPoint = (
        blockIdx: number,
        r: string | undefined
      ): Point | null => {
        const blk = resolveEditorForRoot(editor, r).read.blockAt(blockIdx, r);
        if (!blk) return null;
        const p = isElementNode(blk)
          ? findFirstLeafPath(blk.children, [blockIdx])
          : [blockIdx];
        return p ? { offset: 0, path: p } : null;
      };

      const getBlockLastPoint = (
        blockIdx: number,
        r: string | undefined
      ): Point | null => {
        const blk = resolveEditorForRoot(editor, r).read.blockAt(blockIdx, r);
        if (!blk) return null;
        return isElementNode(blk)
          ? findLastLeafPoint(blk.children, [blockIdx])
          : { offset: blk.text.length, path: [blockIdx] };
      };

      const syncViewSelectionOverlay = () => {
        clearViewSelectionOverlay();
        const vs = readProjectedViewSelection(editor);
        if (vs) {
          setProjectedViewSelectionMarker(editor, vs);
          setModelOwnedSelectAllRoot(editor, null);
        } else if (!getModelOwnedSelectAllRoot(editor)) {
          setProjectedViewSelectionMarker(editor, null);
        }
        if (!vs) {
          const selectAllRoot = getModelOwnedSelectAllRoot(editor);
          if (!selectAllRoot) return;
          if (viewRootKey === selectAllRoot) {
            hideCaretForViewSelection();
            const rStart = getRootFirstPoint(normViewRoot);
            const rEnd = getRootLastPoint(normViewRoot);
            if (rStart && rEnd && comparePoints(rStart, rEnd) < 0) {
              paintViewSelectionRange(rStart, rEnd);
            }
            return;
          }
          if (normViewRoot !== undefined) {
            const myIdentity = findChildRootOwnerInEditor(
              editor,
              normViewRoot,
              el
            );
            if (myIdentity && myIdentity.ownerRoot === selectAllRoot) {
              hideCaretForViewSelection();
              const rStart = getRootFirstPoint(normViewRoot);
              const rEnd = getRootLastPoint(normViewRoot);
              if (rStart && rEnd && comparePoints(rStart, rEnd) < 0) {
                paintViewSelectionRange(rStart, rEnd);
              }
            }
          }
          return;
        }

        if (vs.viewportBacked) {
          const vsRoot =
            vs.anchor.point.root === 'main' ? undefined : vs.anchor.point.root;
          if (vsRoot !== normViewRoot) return;
          hideCaretForViewSelection();
          const cmp = comparePoints(vs.anchor.point, vs.focus.point);
          if (cmp === 0) return;
          const [startPt, endPt] =
            cmp <= 0
              ? [vs.anchor.point, vs.focus.point]
              : [vs.focus.point, vs.anchor.point];
          paintViewSelectionRange(startPt, endPt);
          return;
        }

        if (compareProjectedEndpoints(vs.anchor, vs.focus) === 0) return;
        hideCaretForViewSelection();

        const outerRootKey =
          vs.anchor.owner?.ownerRoot ??
          vs.focus.owner?.ownerRoot ??
          vs.anchor.point.root ??
          vs.focus.point.root ??
          'main';
        const outerRootNorm =
          outerRootKey === 'main' ? undefined : outerRootKey;
        const [startEp, endEp] = vs.segments.backward
          ? [vs.focus, vs.anchor]
          : [vs.anchor, vs.focus];

        if (viewRootKey === outerRootKey) {
          const startOwner =
            startEp.owner && startEp.owner.ownerRoot === viewRootKey
              ? startEp.owner
              : null;
          const endOwner =
            endEp.owner && endEp.owner.ownerRoot === viewRootKey
              ? endEp.owner
              : null;
          const startBlockIdx = startOwner
            ? (startOwner.ownerPath[0] ?? 0) + 1
            : (startEp.point.path[0] ?? 0);
          const endBlockIdx = endOwner
            ? (endOwner.ownerPath[0] ?? 0) - 1
            : (endEp.point.path[0] ?? 0);
          const outerStart = startOwner
            ? getBlockFirstPoint(startBlockIdx, outerRootNorm)
            : startEp.point;
          const outerEnd = endOwner
            ? getBlockLastPoint(endBlockIdx, outerRootNorm)
            : endEp.point;
          if (
            outerStart &&
            outerEnd &&
            comparePoints(outerStart, outerEnd) < 0
          ) {
            paintViewSelectionRange(outerStart, outerEnd);
          }
          return;
        }

        if (normViewRoot === undefined) return;
        const myIdentity = findChildRootOwnerInEditor(editor, normViewRoot, el);
        if (!myIdentity) return;

        const isStartCopy = sameViewSelectionOwner(startEp.owner, myIdentity);
        const isEndCopy = sameViewSelectionOwner(endEp.owner, myIdentity);
        const myBlockIdx = myIdentity.ownerPath[0] ?? -1;
        const startBlockIdx = startEp.owner
          ? (startEp.owner.ownerPath[0] ?? -1)
          : (startEp.point.path[0] ?? -1);
        const endBlockIdx = endEp.owner
          ? (endEp.owner.ownerPath[0] ?? -1)
          : (endEp.point.path[0] ?? -1);

        let childStart: Point | null = null;
        let childEnd: Point | null = null;
        if (isStartCopy && isEndCopy) {
          childStart = startEp.point;
          childEnd = endEp.point;
        } else if (isStartCopy) {
          childStart = startEp.point;
          childEnd = getRootLastPoint(normViewRoot);
        } else if (isEndCopy) {
          childStart = getRootFirstPoint(normViewRoot);
          childEnd = endEp.point;
        } else if (
          myIdentity.ownerRoot === outerRootKey &&
          myBlockIdx > startBlockIdx &&
          myBlockIdx < endBlockIdx
        ) {
          childStart = getRootFirstPoint(normViewRoot);
          childEnd = getRootLastPoint(normViewRoot);
        }
        if (childStart && childEnd && comparePoints(childStart, childEnd) < 0) {
          paintViewSelectionRange(childStart, childEnd);
        }
      };
      const unsubViewSelection = subscribeProjectedViewSelection(
        editor,
        syncViewSelectionOverlay
      );

      const focusAndSelectRoot = (
        targetRootKey: string,
        pt: Point,
        targetOwner?: {
          readonly ownerPath?: Path;
          readonly ownerRoot?: string;
          readonly slot?: string;
        } | null,
        explicitTargetEl?: HTMLElement | null
      ) => {
        const normTargetRoot =
          targetRootKey === 'main' ? undefined : targetRootKey;
        const targetEl =
          explicitTargetEl ??
          getPreferredMountedRootEditable(editor, targetRootKey, targetOwner);
        const pointWithRoot: Point =
          normTargetRoot !== undefined ? { ...pt, root: normTargetRoot } : pt;
        const nextSel: Selection = {
          anchor: pointWithRoot,
          focus: pointWithRoot,
          kind: 'text',
          ...(normTargetRoot !== undefined ? { root: normTargetRoot } : {}),
        };
        const targetEditor = resolveEditorForRoot(editor, normTargetRoot);
        targetEditor.tx(
          (tx) => {
            tx.setSelection(nextSel);
          },
          { origin: 'input:crossRootMove', save: false }
        );
        if (targetEl) {
          recordFocusedRootEditable(editor, targetRootKey, targetEl);
          targetEl.focus({ preventScroll: true });
          writeSelectionToMountedEditable(
            targetEditor,
            targetRootKey,
            targetEl,
            nextSel
          );
        }
      };

      const isEventOwnedByThisEditable = (
        target: EventTarget | null
      ): boolean => {
        if (!(target instanceof Node)) return true;
        const nearest = (
          target instanceof HTMLElement ? target : target.parentElement
        )?.closest?.('[data-editor="true"]');
        return !nearest || nearest === el;
      };

      const isSetStructuredRoot = (
        block: Descendant | null,
        childRootKey: string,
        owner?: {
          readonly ownerPath?: Path;
          readonly ownerRoot?: string;
          readonly slot?: string;
        } | null
      ): boolean => {
        if (!block || !isElementNode(block)) return false;
        const elementsMap = editor.kit?.schema?.elements as
          | Readonly<
              Record<
                string,
                {
                  readonly contentRoots?: Readonly<
                    Record<
                      string,
                      { readonly structure?: { readonly kind?: string } }
                    >
                  >;
                }
              >
            >
          | undefined;
        const elDef = elementsMap?.[block.type];
        if (elDef?.contentRoots) {
          const childRootsMap = (
            block as { readonly childRoots?: Readonly<Record<string, unknown>> }
          ).childRoots;
          for (const [slotName, slotSpec] of Object.entries(
            elDef.contentRoots
          )) {
            if (
              slotSpec?.structure?.kind === 'set' &&
              (!childRootsMap || childRootsMap[slotName] === childRootKey)
            ) {
              return true;
            }
          }
        }
        const childEl = getMountedRootEditable(editor, childRootKey, owner);
        return childEl?.getAttribute('data-editor-root-structure') === 'set';
      };

      const rootHasFlowContentRoots = (r: string | undefined): boolean => {
        const blocks = resolveEditorForRoot(editor, r).read.children(r);
        for (const blk of blocks) {
          const ck = getFirstChildRootOfElement(blk);
          if (ck && !isSetStructuredRoot(blk, ck)) return true;
        }
        return false;
      };

      const hasFlowContentRootBetween = (
        r: string | undefined,
        blockA: number,
        blockB: number
      ): boolean => {
        const targetEditor = resolveEditorForRoot(editor, r);
        const lo = Math.min(blockA, blockB);
        const hi = Math.max(blockA, blockB);
        for (let bi = lo + 1; bi < hi; bi += 1) {
          const blk = targetEditor.read.blockAt(bi, r);
          const ck = blk ? getFirstChildRootOfElement(blk) : null;
          if (ck && !isSetStructuredRoot(blk, ck)) return true;
        }
        return false;
      };

      const collectRootLeaves = (
        r: string | undefined
      ): Array<{ readonly path: Path; readonly text: string }> => {
        const out: Array<{ readonly path: Path; readonly text: string }> = [];
        const walk = (nodes: readonly Descendant[], prefix: Path) => {
          for (let i = 0; i < nodes.length; i += 1) {
            const n = nodes[i];
            const p = [...prefix, i];
            if (isTextNode(n)) {
              out.push({ path: p, text: n.text });
            } else if (isElementNode(n)) {
              walk(n.children, p);
            }
          }
        };
        walk(resolveEditorForRoot(editor, r).read.children(r), []);
        return out;
      };

      const extractRangeTextInRoot = (
        r: string | undefined,
        startPt: Point,
        endPt: Point
      ): string => {
        if (comparePoints(startPt, endPt) >= 0) return '';
        const leaves = collectRootLeaves(r);
        let text = '';
        let lastBlockIdx: number | null = null;
        for (const leaf of leaves) {
          const cmpS = pathCompare(leaf.path, startPt.path);
          const cmpE = pathCompare(leaf.path, endPt.path);
          if (cmpS < 0 || cmpE > 0) continue;
          const bIdx = leaf.path[0] ?? 0;
          if (lastBlockIdx !== null && bIdx !== lastBlockIdx) {
            text += '\n';
          }
          lastBlockIdx = bIdx;
          const s = cmpS === 0 ? startPt.offset : 0;
          const e = cmpE === 0 ? endPt.offset : leaf.text.length;
          text += leaf.text.slice(s, e);
        }
        return text;
      };

      const extractCrossRootViewSelectionText = (
        vs: ProjectedViewSelection
      ): string => {
        const outerRootKey =
          vs.anchor.owner?.ownerRoot ??
          vs.focus.owner?.ownerRoot ??
          vs.anchor.point.root ??
          vs.focus.point.root ??
          'main';
        const outerRootNorm =
          outerRootKey === 'main' ? undefined : outerRootKey;
        const [startEp, endEp] = vs.segments.backward
          ? [vs.focus, vs.anchor]
          : [vs.anchor, vs.focus];
        const parts: string[] = [];
        const startOuterIdx = startEp.owner
          ? (startEp.owner.ownerPath[0] ?? 0)
          : (startEp.point.path[0] ?? 0);
        const endOuterIdx = endEp.owner
          ? (endEp.owner.ownerPath[0] ?? 0)
          : (endEp.point.path[0] ?? 0);
        const outerEditor = resolveEditorForRoot(editor, outerRootNorm);
        for (let bIdx = startOuterIdx; bIdx <= endOuterIdx; bIdx += 1) {
          const blk = outerEditor.read.blockAt(bIdx, outerRootNorm);
          if (!blk) continue;
          const childRootKey = getFirstChildRootOfElement(blk);
          if (childRootKey && !isSetStructuredRoot(blk, childRootKey)) {
            const cStart =
              startEp.owner && (startEp.owner.ownerPath[0] ?? -1) === bIdx
                ? startEp.point
                : getRootFirstPoint(childRootKey);
            const cEnd =
              endEp.owner && (endEp.owner.ownerPath[0] ?? -1) === bIdx
                ? endEp.point
                : getRootLastPoint(childRootKey);
            if (cStart && cEnd && comparePoints(cStart, cEnd) < 0) {
              const t = extractRangeTextInRoot(childRootKey, cStart, cEnd);
              if (t.length > 0) parts.push(t);
            }
          } else {
            const bStart =
              !startEp.owner && bIdx === startOuterIdx
                ? startEp.point
                : getBlockFirstPoint(bIdx, outerRootNorm);
            const bEnd =
              !endEp.owner && bIdx === endOuterIdx
                ? endEp.point
                : getBlockLastPoint(bIdx, outerRootNorm);
            if (bStart && bEnd && comparePoints(bStart, bEnd) < 0) {
              const t = extractRangeTextInRoot(outerRootNorm, bStart, bEnd);
              if (t.length > 0) parts.push(t);
            }
          }
        }
        return parts.join('\n');
      };

      const replaceCrossRootViewSelection = (
        curVs: ProjectedViewSelection,
        insertStr: string,
        txMeta?: Parameters<Editor['tx']>[1]
      ): boolean => {
        if (curVs.viewportBacked) return false;
        const outerRootKey =
          curVs.anchor.owner?.ownerRoot ??
          curVs.focus.owner?.ownerRoot ??
          curVs.anchor.point.root ??
          curVs.focus.point.root ??
          'main';
        const outerRootNorm =
          outerRootKey === 'main' ? undefined : outerRootKey;
        const [startEp, endEp] = curVs.segments.backward
          ? [curVs.focus, curVs.anchor]
          : [curVs.anchor, curVs.focus];

        let targetFocusRootKey = outerRootKey;
        let targetFocusOwner: ProjectedViewSelectionOwner | null = null;
        const txEditor = resolveMultiRootEditor(editor);

        txEditor.tx(
          (tx) => {
            if (!startEp.owner && endEp.owner) {
              const ownerBlockIdx = endEp.owner.ownerPath[0] ?? 0;
              const prevEnd = tx.points.end(
                [Math.max(0, ownerBlockIdx - 1)],
                outerRootNorm
              );
              if (prevEnd && comparePoints(startEp.point, prevEnd) < 0) {
                tx.text.delete({
                  at: { anchor: startEp.point, focus: prevEnd },
                  root: outerRootNorm,
                });
              }
              const childRootKey = endEp.owner.childRoot;
              const childStart = tx.points.start([], childRootKey);
              if (childStart && comparePoints(childStart, endEp.point) < 0) {
                tx.text.delete({
                  at: { anchor: childStart, focus: endEp.point },
                  root: childRootKey,
                });
              }
              if (insertStr.length > 0) {
                tx.insertText(
                  startEp.point.path,
                  startEp.point.offset,
                  insertStr,
                  outerRootNorm
                );
              }
              const caretAfter: Point = {
                offset: startEp.point.offset + insertStr.length,
                path: startEp.point.path,
              };
              tx.setSelection({
                anchor: caretAfter,
                focus: caretAfter,
                kind: 'text',
                ...(outerRootNorm !== undefined ? { root: outerRootNorm } : {}),
              });
              targetFocusRootKey = outerRootKey;
              targetFocusOwner = null;
              return;
            }

            if (startEp.owner && !endEp.owner) {
              const ownerBlockIdx = startEp.owner.ownerPath[0] ?? 0;
              const childRootKey = startEp.owner.childRoot;
              const childEnd = tx.points.end([], childRootKey);
              if (childEnd && comparePoints(startEp.point, childEnd) < 0) {
                tx.text.delete({
                  at: { anchor: startEp.point, focus: childEnd },
                  root: childRootKey,
                });
              }
              const nextStart = tx.points.start(
                [ownerBlockIdx + 1],
                outerRootNorm
              );
              if (nextStart && comparePoints(nextStart, endEp.point) < 0) {
                tx.text.delete({
                  at: { anchor: nextStart, focus: endEp.point },
                  root: outerRootNorm,
                });
              }
              if (insertStr.length > 0) {
                tx.insertText(
                  startEp.point.path,
                  startEp.point.offset,
                  insertStr,
                  childRootKey
                );
              }
              const caretAfter: Point = {
                offset: startEp.point.offset + insertStr.length,
                path: startEp.point.path,
                root: childRootKey,
              };
              tx.setSelection({
                anchor: caretAfter,
                focus: caretAfter,
                kind: 'text',
                root: childRootKey,
              });
              targetFocusRootKey = childRootKey;
              targetFocusOwner = startEp.owner;
              return;
            }

            if (!startEp.owner && !endEp.owner) {
              const sIdx = startEp.point.path[0] ?? 0;
              const eIdx = endEp.point.path[0] ?? 0;
              if (
                comparePoints(startEp.point, endEp.point) < 0 &&
                hasFlowContentRootBetween(outerRootNorm, sIdx, eIdx)
              ) {
                const rangesToDelete: Array<{
                  readonly anchor: Point;
                  readonly focus: Point;
                }> = [];
                let segStart: Point | null = null;
                for (let bi = sIdx; bi <= eIdx; bi += 1) {
                  const blk = tx.children(outerRootNorm)[bi] ?? null;
                  const ck = blk ? getFirstChildRootOfElement(blk) : null;
                  const isSynced = Boolean(ck && !isSetStructuredRoot(blk, ck));
                  if (isSynced) {
                    if (segStart) {
                      const prevEnd = tx.points.end([bi - 1], outerRootNorm);
                      if (prevEnd && comparePoints(segStart, prevEnd) < 0) {
                        rangesToDelete.push({
                          anchor: segStart,
                          focus: prevEnd,
                        });
                      }
                      segStart = null;
                    }
                  } else if (!segStart) {
                    segStart =
                      bi === sIdx
                        ? startEp.point
                        : (tx.points.start([bi], outerRootNorm) ?? null);
                  }
                }
                if (segStart && comparePoints(segStart, endEp.point) < 0) {
                  rangesToDelete.push({
                    anchor: segStart,
                    focus: endEp.point,
                  });
                }
                for (let i = rangesToDelete.length - 1; i >= 0; i -= 1) {
                  tx.text.delete({
                    at: rangesToDelete[i],
                    root: outerRootNorm,
                  });
                }
              } else if (comparePoints(startEp.point, endEp.point) < 0) {
                tx.text.delete({
                  at: { anchor: startEp.point, focus: endEp.point },
                  root: outerRootNorm,
                });
              }
              if (insertStr.length > 0) {
                tx.insertText(
                  startEp.point.path,
                  startEp.point.offset,
                  insertStr,
                  outerRootNorm
                );
              }
              const caretAfter: Point = {
                offset: startEp.point.offset + insertStr.length,
                path: startEp.point.path,
              };
              tx.setSelection({
                anchor: caretAfter,
                focus: caretAfter,
                kind: 'text',
                ...(outerRootNorm !== undefined ? { root: outerRootNorm } : {}),
              });
              targetFocusRootKey = outerRootKey;
              targetFocusOwner = null;
              return;
            }

            if (startEp.owner && endEp.owner) {
              if (sameViewSelectionOwner(startEp.owner, endEp.owner)) {
                const cRoot = startEp.owner.childRoot;
                if (comparePoints(startEp.point, endEp.point) < 0) {
                  tx.text.delete({
                    at: { anchor: startEp.point, focus: endEp.point },
                    root: cRoot,
                  });
                }
                if (insertStr.length > 0) {
                  tx.insertText(
                    startEp.point.path,
                    startEp.point.offset,
                    insertStr,
                    cRoot
                  );
                }
                const caretAfter: Point = {
                  offset: startEp.point.offset + insertStr.length,
                  path: startEp.point.path,
                  root: cRoot,
                };
                tx.setSelection({
                  anchor: caretAfter,
                  focus: caretAfter,
                  kind: 'text',
                  root: cRoot,
                });
                targetFocusRootKey = cRoot;
                targetFocusOwner = startEp.owner;
                return;
              }
              const startChildRoot = startEp.owner.childRoot;
              const endChildRoot = endEp.owner.childRoot;
              const startChildEnd = tx.points.end([], startChildRoot);
              if (
                startChildEnd &&
                comparePoints(startEp.point, startChildEnd) < 0
              ) {
                tx.text.delete({
                  at: { anchor: startEp.point, focus: startChildEnd },
                  root: startChildRoot,
                });
              }
              const endChildStart = tx.points.start([], endChildRoot);
              if (
                endChildStart &&
                comparePoints(endChildStart, endEp.point) < 0
              ) {
                tx.text.delete({
                  at: { anchor: endChildStart, focus: endEp.point },
                  root: endChildRoot,
                });
              }
              if (insertStr.length > 0) {
                tx.insertText(
                  startEp.point.path,
                  startEp.point.offset,
                  insertStr,
                  startChildRoot
                );
              }
              const caretAfter: Point = {
                offset: startEp.point.offset + insertStr.length,
                path: startEp.point.path,
                root: startChildRoot,
              };
              tx.setSelection({
                anchor: caretAfter,
                focus: caretAfter,
                kind: 'text',
                root: startChildRoot,
              });
              targetFocusRootKey = startChildRoot;
              targetFocusOwner = startEp.owner;
            }
          },
          txMeta ?? { origin: 'input:crossRootReplace' }
        );
        const historyModel = unwrapModelEditorForRootFocus(editor);
        const historyStack = (() => {
          let s = CROSS_ROOT_HISTORY_VIEW_SELECTIONS.get(historyModel);
          if (!s) {
            s = { redo: [], undo: [] };
            CROSS_ROOT_HISTORY_VIEW_SELECTIONS.set(historyModel, s);
          }
          return s;
        })();
        historyStack.undo.push(curVs);
        historyStack.redo.length = 0;
        writeProjectedViewSelection(editor, null);
        const focusEl = getMountedRootEditable(
          editor,
          targetFocusRootKey,
          targetFocusOwner
        );
        if (focusEl) {
          if (focusEl.ownerDocument.activeElement !== focusEl) {
            focusEl.focus({ preventScroll: true });
          }
          const latestSel = txEditor.read.selection();
          if (latestSel) {
            writeSelectionToMountedEditable(
              txEditor,
              targetFocusRootKey,
              focusEl,
              latestSel
            );
          }
        }
        return true;
      };

      const stepProjectedEndpoint = (
        curEp: ProjectedViewSelectionEndpoint,
        outerRootKey: string,
        key: 'ArrowDown' | 'ArrowLeft' | 'ArrowRight' | 'ArrowUp',
        preferredX?: number
      ): ProjectedViewSelectionEndpoint | null => {
        const outerRootNorm =
          outerRootKey === 'main' ? undefined : outerRootKey;
        const outerEditor = resolveEditorForRoot(editor, outerRootNorm);
        const enterBlockFromTop = (
          bIdx: number,
          preferredOffset: number
        ): ProjectedViewSelectionEndpoint | null => {
          const blk = outerEditor.read.blockAt(bIdx, outerRootNorm);
          if (!blk) return null;
          const childRootKey = getFirstChildRootOfElement(blk);
          if (childRootKey && !isSetStructuredRoot(blk, childRootKey)) {
            const childEditor = resolveEditorForRoot(editor, childRootKey);
            const owner: ProjectedViewSelectionOwner = {
              childRoot: childRootKey,
              ownerPath: [bIdx],
              ownerRoot: outerRootKey,
            };
            if (preferredX !== undefined && key === 'ArrowDown') {
              const childEl = getMountedRootEditable(
                editor,
                childRootKey,
                owner
              );
              const visualPt = childEl
                ? resolvePointAtVisualColumn(
                    childEl,
                    childEditor,
                    childRootKey,
                    0,
                    preferredX,
                    false
                  )
                : null;
              if (visualPt) {
                return {
                  owner,
                  point: { ...visualPt, root: childRootKey },
                };
              }
            }
            const firstPt = getBlockFirstPoint(0, childRootKey);
            if (!firstPt) return null;
            const leaf = childEditor.read.node(firstPt.path, childRootKey);
            const maxOff = leaf && isTextNode(leaf) ? leaf.text.length : 0;
            const off = Math.max(0, Math.min(preferredOffset, maxOff));
            return {
              owner,
              point: { offset: off, path: firstPt.path, root: childRootKey },
            };
          }
          if (preferredX !== undefined && key === 'ArrowDown') {
            const outerEl = getMountedRootEditable(editor, outerRootKey);
            const visualPt = outerEl
              ? resolvePointAtVisualColumn(
                  outerEl,
                  outerEditor,
                  outerRootKey,
                  bIdx,
                  preferredX,
                  false
                )
              : null;
            if (visualPt) {
              return {
                point:
                  outerRootNorm !== undefined
                    ? { ...visualPt, root: outerRootNorm }
                    : visualPt,
              };
            }
          }
          const firstPt = getBlockFirstPoint(bIdx, outerRootNorm);
          if (!firstPt) return null;
          const leaf = outerEditor.read.node(firstPt.path, outerRootNorm);
          const maxOff = leaf && isTextNode(leaf) ? leaf.text.length : 0;
          const off = Math.max(0, Math.min(preferredOffset, maxOff));
          return {
            point: {
              offset: off,
              path: firstPt.path,
              ...(outerRootNorm !== undefined ? { root: outerRootNorm } : {}),
            },
          };
        };

        const enterBlockFromBottom = (
          bIdx: number,
          preferredOffset: number | null
        ): ProjectedViewSelectionEndpoint | null => {
          const blk = outerEditor.read.blockAt(bIdx, outerRootNorm);
          if (!blk) return null;
          const childRootKey = getFirstChildRootOfElement(blk);
          if (childRootKey && !isSetStructuredRoot(blk, childRootKey)) {
            const childEditor = resolveEditorForRoot(editor, childRootKey);
            const childBlocks = childEditor.read.children(childRootKey);
            const lastIdx = childBlocks.length - 1;
            const owner: ProjectedViewSelectionOwner = {
              childRoot: childRootKey,
              ownerPath: [bIdx],
              ownerRoot: outerRootKey,
            };
            if (preferredX !== undefined && key === 'ArrowUp') {
              const childEl = getMountedRootEditable(
                editor,
                childRootKey,
                owner
              );
              const visualPt = childEl
                ? resolvePointAtVisualColumn(
                    childEl,
                    childEditor,
                    childRootKey,
                    lastIdx,
                    preferredX,
                    true
                  )
                : null;
              if (visualPt) {
                return {
                  owner,
                  point: { ...visualPt, root: childRootKey },
                };
              }
            }
            const lastPt =
              preferredOffset === null
                ? getBlockLastPoint(lastIdx, childRootKey)
                : getBlockFirstPoint(lastIdx, childRootKey);
            if (!lastPt) return null;
            const leaf = childEditor.read.node(lastPt.path, childRootKey);
            const maxOff = leaf && isTextNode(leaf) ? leaf.text.length : 0;
            const off =
              preferredOffset === null
                ? maxOff
                : Math.max(0, Math.min(preferredOffset, maxOff));
            return {
              owner,
              point: { offset: off, path: lastPt.path, root: childRootKey },
            };
          }
          if (preferredX !== undefined && key === 'ArrowUp') {
            const outerEl = getMountedRootEditable(editor, outerRootKey);
            const visualPt = outerEl
              ? resolvePointAtVisualColumn(
                  outerEl,
                  outerEditor,
                  outerRootKey,
                  bIdx,
                  preferredX,
                  true
                )
              : null;
            if (visualPt) {
              return {
                point:
                  outerRootNorm !== undefined
                    ? { ...visualPt, root: outerRootNorm }
                    : visualPt,
              };
            }
          }
          const pt =
            preferredOffset === null
              ? getBlockLastPoint(bIdx, outerRootNorm)
              : getBlockFirstPoint(bIdx, outerRootNorm);
          if (!pt) return null;
          const leaf = outerEditor.read.node(pt.path, outerRootNorm);
          const maxOff = leaf && isTextNode(leaf) ? leaf.text.length : 0;
          const off =
            preferredOffset === null
              ? maxOff
              : Math.max(0, Math.min(preferredOffset, maxOff));
          return {
            point: {
              offset: off,
              path: pt.path,
              ...(outerRootNorm !== undefined ? { root: outerRootNorm } : {}),
            },
          };
        };

        if (curEp.owner) {
          const childRootKey = curEp.owner.childRoot;
          const childEditor = resolveEditorForRoot(editor, childRootKey);
          const childChildren = childEditor.read.children(childRootKey);
          const curBlockIdx = curEp.point.path[0] ?? 0;
          if (key === 'ArrowDown') {
            if (curBlockIdx + 1 < childChildren.length) {
              if (preferredX !== undefined) {
                const childEl = getMountedRootEditable(
                  editor,
                  childRootKey,
                  curEp.owner
                );
                const visualPt = childEl
                  ? resolvePointAtVisualColumn(
                      childEl,
                      childEditor,
                      childRootKey,
                      curBlockIdx + 1,
                      preferredX,
                      false
                    )
                  : null;
                if (visualPt) {
                  return {
                    owner: curEp.owner,
                    point: { ...visualPt, root: childRootKey },
                  };
                }
              }
              const nextFirst = getBlockFirstPoint(
                curBlockIdx + 1,
                childRootKey
              );
              if (!nextFirst) return null;
              const leaf = childEditor.read.node(nextFirst.path, childRootKey);
              const maxOff = leaf && isTextNode(leaf) ? leaf.text.length : 0;
              return {
                owner: curEp.owner,
                point: {
                  offset: Math.min(curEp.point.offset, maxOff),
                  path: nextFirst.path,
                  root: childRootKey,
                },
              };
            }
            return enterBlockFromTop(
              (curEp.owner.ownerPath[0] ?? 0) + 1,
              curEp.point.offset
            );
          }
          if (key === 'ArrowUp') {
            if (curBlockIdx - 1 >= 0) {
              if (preferredX !== undefined) {
                const childEl = getMountedRootEditable(
                  editor,
                  childRootKey,
                  curEp.owner
                );
                const visualPt = childEl
                  ? resolvePointAtVisualColumn(
                      childEl,
                      childEditor,
                      childRootKey,
                      curBlockIdx - 1,
                      preferredX,
                      true
                    )
                  : null;
                if (visualPt) {
                  return {
                    owner: curEp.owner,
                    point: { ...visualPt, root: childRootKey },
                  };
                }
              }
              const prevFirst = getBlockFirstPoint(
                curBlockIdx - 1,
                childRootKey
              );
              if (!prevFirst) return null;
              const leaf = childEditor.read.node(prevFirst.path, childRootKey);
              const maxOff = leaf && isTextNode(leaf) ? leaf.text.length : 0;
              return {
                owner: curEp.owner,
                point: {
                  offset: Math.min(curEp.point.offset, maxOff),
                  path: prevFirst.path,
                  root: childRootKey,
                },
              };
            }
            return enterBlockFromBottom(
              (curEp.owner.ownerPath[0] ?? 0) - 1,
              curEp.point.offset
            );
          }
          const leaves = collectRootLeaves(childRootKey);
          const leafIdx = leaves.findIndex((l) =>
            pathEquals(l.path, curEp.point.path)
          );
          if (leafIdx === -1) return null;
          if (key === 'ArrowRight') {
            if (curEp.point.offset < leaves[leafIdx].text.length) {
              return {
                owner: curEp.owner,
                point: {
                  offset: curEp.point.offset + 1,
                  path: curEp.point.path,
                  root: childRootKey,
                },
              };
            }
            if (leafIdx + 1 < leaves.length) {
              return {
                owner: curEp.owner,
                point: {
                  offset: 0,
                  path: leaves[leafIdx + 1].path,
                  root: childRootKey,
                },
              };
            }
            return enterBlockFromTop((curEp.owner.ownerPath[0] ?? 0) + 1, 0);
          }
          if (key === 'ArrowLeft') {
            if (curEp.point.offset > 0) {
              return {
                owner: curEp.owner,
                point: {
                  offset: curEp.point.offset - 1,
                  path: curEp.point.path,
                  root: childRootKey,
                },
              };
            }
            if (leafIdx - 1 >= 0) {
              return {
                owner: curEp.owner,
                point: {
                  offset: leaves[leafIdx - 1].text.length,
                  path: leaves[leafIdx - 1].path,
                  root: childRootKey,
                },
              };
            }
            return enterBlockFromBottom(
              (curEp.owner.ownerPath[0] ?? 0) - 1,
              null
            );
          }
          return null;
        }

        const curBlockIdx = curEp.point.path[0] ?? 0;
        if (key === 'ArrowDown') {
          return enterBlockFromTop(curBlockIdx + 1, curEp.point.offset);
        }
        if (key === 'ArrowUp') {
          return enterBlockFromBottom(curBlockIdx - 1, curEp.point.offset);
        }
        const curLeafNode = outerEditor.read.node(
          curEp.point.path,
          outerRootNorm
        );
        const curLeafLen =
          curLeafNode && isTextNode(curLeafNode) ? curLeafNode.text.length : 0;
        if (key === 'ArrowRight') {
          if (curEp.point.offset < curLeafLen) {
            return {
              point: {
                offset: curEp.point.offset + 1,
                path: curEp.point.path,
                ...(outerRootNorm !== undefined ? { root: outerRootNorm } : {}),
              },
            };
          }
          return enterBlockFromTop(curBlockIdx + 1, 0);
        }
        if (key === 'ArrowLeft') {
          if (curEp.point.offset > 0) {
            return {
              point: {
                offset: curEp.point.offset - 1,
                path: curEp.point.path,
                ...(outerRootNorm !== undefined ? { root: outerRootNorm } : {}),
              },
            };
          }
          return enterBlockFromBottom(curBlockIdx - 1, null);
        }
        return null;
      };

      const computeWordOffsetInText = (
        text: string,
        offset: number,
        dir: 'backward' | 'forward'
      ): number => {
        if (dir === 'forward') {
          const rest = text.slice(offset);
          const m = /^\s*\w+/u.exec(rest) ?? /^\s*\S+/u.exec(rest);
          return m ? offset + m[0].length : text.length;
        }
        const before = text.slice(0, offset);
        const m = /\w+\s*$/u.exec(before) ?? /\S+\s*$/u.exec(before);
        return m ? Math.max(0, offset - m[0].length) : 0;
      };

      const stepProjectedEndpointWord = (
        curEp: ProjectedViewSelectionEndpoint,
        outerRootKey: string,
        key: 'ArrowLeft' | 'ArrowRight'
      ): ProjectedViewSelectionEndpoint | null => {
        const outerRootNorm =
          outerRootKey === 'main' ? undefined : outerRootKey;
        const curRoot = curEp.owner ? curEp.owner.childRoot : outerRootNorm;
        const leafNode = resolveEditorForRoot(editor, curRoot).read.node(
          curEp.point.path,
          curRoot
        );
        const leafText = leafNode && isTextNode(leafNode) ? leafNode.text : '';
        if (key === 'ArrowRight') {
          if (curEp.point.offset < leafText.length) {
            const nextOff = computeWordOffsetInText(
              leafText,
              curEp.point.offset,
              'forward'
            );
            return {
              ...(curEp.owner ? { owner: curEp.owner } : {}),
              point: {
                offset: nextOff,
                path: curEp.point.path,
                ...(curEp.owner
                  ? { root: curEp.owner.childRoot }
                  : outerRootNorm !== undefined
                    ? { root: outerRootNorm }
                    : {}),
              },
            };
          }
          const entered = stepProjectedEndpoint(
            curEp,
            outerRootKey,
            'ArrowRight'
          );
          if (!entered) return null;
          const nextRoot = entered.owner
            ? entered.owner.childRoot
            : outerRootNorm;
          const nextLeaf = resolveEditorForRoot(editor, nextRoot).read.node(
            entered.point.path,
            nextRoot
          );
          const nextText =
            nextLeaf && isTextNode(nextLeaf) ? nextLeaf.text : '';
          const wordEnd = computeWordOffsetInText(nextText, 0, 'forward');
          return {
            ...(entered.owner ? { owner: entered.owner } : {}),
            point: {
              ...entered.point,
              offset: wordEnd,
            },
          };
        }
        if (curEp.point.offset > 0) {
          const prevOff = computeWordOffsetInText(
            leafText,
            curEp.point.offset,
            'backward'
          );
          return {
            ...(curEp.owner ? { owner: curEp.owner } : {}),
            point: {
              offset: prevOff,
              path: curEp.point.path,
              ...(curEp.owner
                ? { root: curEp.owner.childRoot }
                : outerRootNorm !== undefined
                  ? { root: outerRootNorm }
                  : {}),
            },
          };
        }
        const entered = stepProjectedEndpoint(curEp, outerRootKey, 'ArrowLeft');
        if (!entered) return null;
        const prevRoot = entered.owner
          ? entered.owner.childRoot
          : outerRootNorm;
        const prevLeaf = resolveEditorForRoot(editor, prevRoot).read.node(
          entered.point.path,
          prevRoot
        );
        const prevText = prevLeaf && isTextNode(prevLeaf) ? prevLeaf.text : '';
        const wordStart = computeWordOffsetInText(
          prevText,
          prevText.length,
          'backward'
        );
        return {
          ...(entered.owner ? { owner: entered.owner } : {}),
          point: {
            ...entered.point,
            offset: wordStart,
          },
        };
      };

      const getModelOwnedSelectAllViewSelection =
        (): ProjectedViewSelection | null => {
          const selectAllRoot = getModelOwnedSelectAllRoot(editor);
          if (!selectAllRoot || selectAllRoot !== viewRootKey) return null;
          const firstPt = getRootFirstPoint(normViewRoot);
          const lastPt = getRootLastPoint(normViewRoot);
          if (!firstPt || !lastPt) return null;
          return {
            anchor: {
              point:
                normViewRoot !== undefined
                  ? { ...firstPt, root: normViewRoot }
                  : firstPt,
            },
            focus: {
              point:
                normViewRoot !== undefined
                  ? { ...lastPt, root: normViewRoot }
                  : lastPt,
            },
            segments: { backward: false },
          };
        };

      const onCrossRootCopy = (rawEv: Event) => {
        if (
          rawEv.defaultPrevented ||
          !isEventOwnedByThisEditable(rawEv.target)
        ) {
          return;
        }
        const curVs = readProjectedViewSelection(editor);
        const selectAllVs =
          !curVs || curVs.viewportBacked
            ? getModelOwnedSelectAllViewSelection()
            : null;
        const activeVs = curVs && !curVs.viewportBacked ? curVs : selectAllVs;
        if (!activeVs) return;
        const ev = rawEv as ClipboardEvent;
        // native-override: cross-root projected view selection spans separate roots with no native range
        ev.preventDefault();
        const dt = ev.clipboardData;
        if (dt) {
          if (selectAllVs) {
            const domClip = (
              editor as unknown as {
                readonly api?: {
                  readonly dom?: {
                    readonly clipboard?: {
                      readonly writeSelection?: (
                        dataTransfer?: Pick<DataTransfer, 'setData'>
                      ) => unknown;
                    };
                  };
                };
              }
            ).api?.dom?.clipboard;
            if (typeof domClip?.writeSelection === 'function') {
              domClip.writeSelection(dt);
            } else {
              dt.setData(
                'text/plain',
                extractCrossRootViewSelectionText(activeVs)
              );
            }
          } else {
            const text = extractCrossRootViewSelectionText(activeVs);
            const lines = text.split('\n');
            const content: ElementNode[] = lines.map((line) => ({
              children: [{ text: line }],
              type: 'paragraph',
            }));
            writeDataTransferFragment(editor, dt, {
              content,
              toJSON: () => ({
                content,
                openEnd: 1,
                openStart: 1,
              }),
            });
            dt.setData('text/plain', text);
          }
        }
        queueMicrotask(() => {
          if (contractDisposed) return;
          if (
            readProjectedViewSelection(editor) ||
            getModelOwnedSelectAllRoot(editor)
          ) {
            clearNativeSelectionInEditable();
          }
        });
      };

      const onCrossRootCut = (rawEv: Event) => {
        if (
          rawEv.defaultPrevented ||
          effectiveReadOnlyRef.current ||
          !isEventOwnedByThisEditable(rawEv.target)
        ) {
          return;
        }
        const curVs = readProjectedViewSelection(editor);
        const selectAllVs =
          !curVs || curVs.viewportBacked
            ? getModelOwnedSelectAllViewSelection()
            : null;
        const activeVs = curVs && !curVs.viewportBacked ? curVs : selectAllVs;
        if (!activeVs) return;
        const ev = rawEv as ClipboardEvent;
        // native-override: cross-root projected view selection spans separate roots with no native range
        ev.preventDefault();
        const dt = ev.clipboardData;
        if (selectAllVs) {
          if (dt) {
            const domClip = (
              editor as unknown as {
                readonly api?: {
                  readonly dom?: {
                    readonly clipboard?: {
                      readonly writeSelection?: (
                        dataTransfer?: Pick<DataTransfer, 'setData'>
                      ) => unknown;
                    };
                  };
                };
              }
            ).api?.dom?.clipboard;
            if (typeof domClip?.writeSelection === 'function') {
              domClip.writeSelection(dt);
            } else {
              dt.setData(
                'text/plain',
                extractCrossRootViewSelectionText(activeVs)
              );
            }
          }
          setModelOwnedSelectAllRoot(editor, null);
          writeProjectedViewSelection(editor, null);
          editor.tx(
            (tx) => {
              tx.text.delete({
                at: {
                  anchor: selectAllVs.anchor.point,
                  focus: selectAllVs.focus.point,
                },
                root: normViewRoot,
              });
            },
            { origin: 'input:cut' }
          );
          syncViewSelectionOverlay();
          if (el.ownerDocument.activeElement !== el) {
            el.focus({ preventScroll: true });
          }
          const latestSel = editor.read.selection();
          if (latestSel) {
            writeSelectionToMountedEditable(editor, viewRootKey, el, latestSel);
          }
          return;
        }
        if (dt) {
          const text = extractCrossRootViewSelectionText(activeVs);
          const lines = text.split('\n');
          const content: ElementNode[] = lines.map((line) => ({
            children: [{ text: line }],
            type: 'paragraph',
          }));
          writeDataTransferFragment(editor, dt, {
            content,
            toJSON: () => ({
              content,
              openEnd: 1,
              openStart: 1,
            }),
          });
          dt.setData('text/plain', text);
        }
        replaceCrossRootViewSelection(activeVs, '', { origin: 'input:cut' });
      };

      const onCrossRootPaste = (rawEv: Event) => {
        if (
          rawEv.defaultPrevented ||
          effectiveReadOnlyRef.current ||
          !isEventOwnedByThisEditable(rawEv.target)
        ) {
          return;
        }
        const curVs = readProjectedViewSelection(editor);
        if (!curVs || curVs.viewportBacked) return;
        const ev = rawEv as ClipboardEvent;
        const plain = ev.clipboardData?.getData('text/plain') ?? '';
        // native-override: cross-root projected view selection spans separate roots so model owns paste replacement
        ev.preventDefault();
        replaceCrossRootViewSelection(curVs, plain, {
          origin: 'input:paste',
          tags: ['paste'],
        });
      };

      const onCrossRootKeyDown = (rawEv: Event) => {
        if (rawEv.defaultPrevented || isComposingRef.current) return;
        if (
          rawEv.target instanceof Element &&
          rawEv.target.closest('[data-foreign-surface="external-text"]')
        ) {
          return;
        }
        if (!isEventOwnedByThisEditable(rawEv.target)) return;
        const ev = rawEv as KeyboardEvent;
        if (isComposingKeyEvent(ev)) return;
        const { key } = ev;

        const curVs = readProjectedViewSelection(editor);
        const selectAllVs =
          !curVs || curVs.viewportBacked
            ? getModelOwnedSelectAllViewSelection()
            : null;
        if (
          (curVs || selectAllVs) &&
          (ev.metaKey || ev.ctrlKey) &&
          !ev.altKey
        ) {
          const lower = key.toLowerCase();
          if (lower === 'c' || lower === 'x' || lower === 'v') {
            const wasViewportBacked = Boolean(curVs?.viewportBacked);
            const domSel = getDocumentSelection(el.ownerDocument);
            if (domSel && (domSel.rangeCount === 0 || domSel.isCollapsed)) {
              suppressProjectedSelChange = true;
              try {
                const range = el.ownerDocument.createRange();
                const walker = el.ownerDocument.createTreeWalker(
                  el,
                  NodeFilter.SHOW_TEXT
                );
                let firstText: globalThis.Text | null = null;
                let cur = walker.nextNode();
                while (cur) {
                  const tn = cur as globalThis.Text;
                  if (tn.data.length > 0 && isEventOwnedByThisEditable(tn)) {
                    firstText = tn;
                    break;
                  }
                  cur = walker.nextNode();
                }
                if (firstText) {
                  range.setStart(firstText, 0);
                  range.setEnd(firstText, 1);
                } else {
                  range.selectNodeContents(el);
                }
                writeDOMSelectionRange(domSel, range);
              } catch {
                // ignore detached editable
              } finally {
                suppressProjectedSelChange = false;
              }
            }
            if (lower === 'c' && wasViewportBacked) {
              queueMicrotask(() => {
                if (contractDisposed) return;
                if (readProjectedViewSelection(editor)?.viewportBacked) {
                  clearNativeSelectionInEditable();
                }
              });
            }
            return;
          }
        }

        if (curVs && !curVs.viewportBacked) {
          const outerRootKey =
            curVs.anchor.owner?.ownerRoot ??
            curVs.focus.owner?.ownerRoot ??
            curVs.anchor.point.root ??
            curVs.focus.point.root ??
            'main';
          const outerRootNorm =
            outerRootKey === 'main' ? undefined : outerRootKey;
          const isWordMod =
            (ev.altKey && !ev.metaKey && !ev.ctrlKey) ||
            (ev.ctrlKey && !ev.metaKey && !ev.altKey);

          if (
            ev.metaKey &&
            !ev.ctrlKey &&
            !ev.altKey &&
            (key === 'ArrowUp' || key === 'ArrowDown')
          ) {
            // native-override: jump or extend cross-root projected selection to document boundary on Meta+Arrow
            ev.preventDefault();
            ev.stopImmediatePropagation();
            const docEdgePt =
              key === 'ArrowUp'
                ? getRootFirstPoint(undefined)
                : getRootLastPoint(undefined);
            if (!docEdgePt) return;
            if (!ev.shiftKey) {
              writeProjectedViewSelection(editor, null);
              focusAndSelectRoot('main', docEdgePt);
              return;
            }
            const nextFocus: ProjectedViewSelectionEndpoint = {
              point: docEdgePt,
            };
            const cmp = compareProjectedEndpoints(curVs.anchor, nextFocus);
            writeProjectedViewSelection(editor, {
              anchor: curVs.anchor,
              focus: nextFocus,
              segments: { backward: cmp > 0 },
            });
            clearNativeSelectionInEditable();
            return;
          }

          if (
            (ev.metaKey &&
              !ev.ctrlKey &&
              !ev.altKey &&
              ev.shiftKey &&
              (key === 'ArrowRight' || key === 'ArrowLeft')) ||
            (!ev.metaKey &&
              !ev.ctrlKey &&
              !ev.altKey &&
              ev.shiftKey &&
              (key === 'End' || key === 'Home'))
          ) {
            const toEnd = key === 'ArrowRight' || key === 'End';
            const focusRoot = curVs.focus.owner
              ? curVs.focus.owner.childRoot
              : outerRootNorm;
            const focusBlkIdx = curVs.focus.point.path[0] ?? 0;
            const edgePt = toEnd
              ? getBlockLastPoint(focusBlkIdx, focusRoot)
              : getBlockFirstPoint(focusBlkIdx, focusRoot);
            if (!edgePt) return;
            // native-override: extend cross-root projected selection to line boundary via model
            ev.preventDefault();
            ev.stopImmediatePropagation();
            const nextFocus: ProjectedViewSelectionEndpoint = {
              ...(curVs.focus.owner ? { owner: curVs.focus.owner } : {}),
              point: curVs.focus.owner
                ? { ...edgePt, root: curVs.focus.owner.childRoot }
                : edgePt,
            };
            const cmp = compareProjectedEndpoints(curVs.anchor, nextFocus);
            writeProjectedViewSelection(editor, {
              anchor: curVs.anchor,
              focus: nextFocus,
              segments: { backward: cmp > 0 },
            });
            clearNativeSelectionInEditable();
            return;
          }

          if (isWordMod && (key === 'ArrowLeft' || key === 'ArrowRight')) {
            // native-override: collapse or step cross-root projected selection by word boundary via model
            ev.preventDefault();
            ev.stopImmediatePropagation();
            if (!ev.shiftKey) {
              const [startEp, endEp] = curVs.segments.backward
                ? [curVs.focus, curVs.anchor]
                : [curVs.anchor, curVs.focus];
              const edgeEp = key === 'ArrowLeft' ? startEp : endEp;
              writeProjectedViewSelection(editor, null);
              if (edgeEp.owner) {
                focusAndSelectRoot(
                  edgeEp.owner.childRoot,
                  edgeEp.point,
                  edgeEp.owner
                );
              } else {
                focusAndSelectRoot(outerRootKey, edgeEp.point);
              }
              return;
            }
            const nextFocus = stepProjectedEndpointWord(
              curVs.focus,
              outerRootKey,
              key
            );
            if (!nextFocus) return;
            const cmp = compareProjectedEndpoints(curVs.anchor, nextFocus);
            writeProjectedViewSelection(editor, {
              anchor: curVs.anchor,
              focus: nextFocus,
              segments: { backward: cmp > 0 },
            });
            clearNativeSelectionInEditable();
            return;
          }

          if (ev.metaKey || ev.ctrlKey || ev.altKey) return;

          if (
            !effectiveReadOnlyRef.current &&
            (key === 'Backspace' || key === 'Delete')
          ) {
            // native-override: cross-root projected view selection spans multiple roots so model owns delete
            ev.preventDefault();
            ev.stopImmediatePropagation();
            replaceCrossRootViewSelection(curVs, '');
            return;
          }

          if (!effectiveReadOnlyRef.current && key === 'Enter') {
            // native-override: split block after replacing cross-root projected selection on Enter via model
            ev.preventDefault();
            ev.stopImmediatePropagation();
            const [startEp] = curVs.segments.backward
              ? [curVs.focus, curVs.anchor]
              : [curVs.anchor, curVs.focus];
            const splitRoot = startEp.owner
              ? startEp.owner.childRoot
              : outerRootNorm;
            const splitRootKey = splitRoot ?? 'main';
            replaceCrossRootViewSelection(curVs, '', {
              origin: 'input:crossRootEnter',
            });
            const splitEditor = resolveEditorForRoot(editor, splitRoot);
            splitEditor.tx(
              (tx) => {
                const curSel = tx.selection();
                const curPath =
                  curSel?.kind === 'text'
                    ? curSel.anchor.path
                    : startEp.point.path;
                const blockPath =
                  curPath.length >= 2 ? curPath.slice(0, -1) : [0];
                const nextBlockPath: Path = [
                  ...blockPath.slice(0, -1),
                  (blockPath.at(-1) ?? 0) + 1,
                ];
                tx.break.insert({ root: splitRoot });
                const nextBlockStart = tx.points.start(
                  nextBlockPath,
                  splitRoot
                ) ?? {
                  offset: 0,
                  path: [...nextBlockPath, 0],
                };
                const nextPt: Point =
                  splitRoot !== undefined
                    ? { ...nextBlockStart, root: splitRoot }
                    : nextBlockStart;
                tx.setSelection({
                  anchor: nextPt,
                  focus: nextPt,
                  kind: 'text',
                  ...(splitRoot !== undefined ? { root: splitRoot } : {}),
                });
              },
              { merge: true, origin: 'input:crossRootEnter' }
            );
            const focusEl = getMountedRootEditable(
              editor,
              splitRootKey,
              startEp.owner ?? null
            );
            if (focusEl) {
              if (focusEl.ownerDocument.activeElement !== focusEl) {
                focusEl.focus({ preventScroll: true });
              }
              const latestSel = splitEditor.read.selection();
              if (latestSel) {
                writeSelectionToMountedEditable(
                  splitEditor,
                  splitRootKey,
                  focusEl,
                  latestSel
                );
              }
            }
            return;
          }

          if (!effectiveReadOnlyRef.current && key.length === 1) {
            // native-override: cross-root projected view selection spans multiple roots so model owns text replace
            ev.preventDefault();
            ev.stopImmediatePropagation();
            replaceCrossRootViewSelection(curVs, key);
            return;
          }

          if (
            key === 'ArrowLeft' ||
            key === 'ArrowRight' ||
            key === 'ArrowUp' ||
            key === 'ArrowDown'
          ) {
            // native-override: cross-root projected view selection navigates across nested content roots via model
            ev.preventDefault();
            ev.stopImmediatePropagation();
            if (!ev.shiftKey) {
              const [startEp, endEp] = curVs.segments.backward
                ? [curVs.focus, curVs.anchor]
                : [curVs.anchor, curVs.focus];
              const edgeEp =
                key === 'ArrowLeft' || key === 'ArrowUp' ? startEp : endEp;
              writeProjectedViewSelection(editor, null);
              if (edgeEp.owner) {
                focusAndSelectRoot(
                  edgeEp.owner.childRoot,
                  edgeEp.point,
                  edgeEp.owner
                );
              } else {
                focusAndSelectRoot(outerRootKey, edgeEp.point);
              }
              return;
            }
            const stepPreferredX =
              key === 'ArrowUp' || key === 'ArrowDown'
                ? curVs.preferredX
                : undefined;
            const nextFocus = stepProjectedEndpoint(
              curVs.focus,
              outerRootKey,
              key,
              stepPreferredX
            );
            if (!nextFocus) return;
            const cmp = compareProjectedEndpoints(curVs.anchor, nextFocus);
            const candidateVs: ProjectedViewSelection = {
              anchor: curVs.anchor,
              focus: nextFocus,
              ...(stepPreferredX !== undefined
                ? { preferredX: stepPreferredX }
                : {}),
              segments: { backward: cmp > 0 },
            };
            const isCrossRootCandidate =
              Boolean(curVs.anchor.owner) !== Boolean(nextFocus.owner) ||
              curVs.anchor.owner?.childRoot !== nextFocus.owner?.childRoot ||
              Boolean(
                curVs.anchor.owner &&
                nextFocus.owner &&
                !pathEquals(
                  curVs.anchor.owner.ownerPath,
                  nextFocus.owner.ownerPath
                )
              );
            if (
              cmp === 0 ||
              (isCrossRootCandidate &&
                extractCrossRootViewSelectionText(candidateVs).length === 0)
            ) {
              writeProjectedViewSelection(editor, {
                anchor: curVs.anchor,
                focus: curVs.anchor,
                ...(stepPreferredX !== undefined
                  ? { preferredX: stepPreferredX }
                  : {}),
                segments: { backward: false },
              });
              if (curVs.anchor.owner) {
                focusAndSelectRoot(
                  curVs.anchor.owner.childRoot,
                  curVs.anchor.point,
                  curVs.anchor.owner
                );
              } else {
                focusAndSelectRoot(outerRootKey, curVs.anchor.point);
              }
              return;
            }
            if (!curVs.anchor.owner && !nextFocus.owner) {
              const lo = Math.min(
                curVs.anchor.point.path[0] ?? 0,
                nextFocus.point.path[0] ?? 0
              );
              const hi = Math.max(
                curVs.anchor.point.path[0] ?? 0,
                nextFocus.point.path[0] ?? 0
              );
              let spansSynced = false;
              const outerEditor = resolveEditorForRoot(editor, outerRootNorm);
              for (let bi = lo; bi <= hi; bi += 1) {
                const blk = outerEditor.read.blockAt(bi, outerRootNorm);
                const ck = blk ? getFirstChildRootOfElement(blk) : null;
                if (ck && !isSetStructuredRoot(blk, ck)) {
                  spansSynced = true;
                  break;
                }
              }
              if (!spansSynced) {
                writeProjectedViewSelection(editor, null);
                outerEditor.tx(
                  (tx) => {
                    tx.setSelection({
                      anchor: curVs.anchor.point,
                      focus: nextFocus.point,
                      kind: 'text',
                      ...(outerRootNorm !== undefined
                        ? { root: outerRootNorm }
                        : {}),
                    });
                  },
                  { origin: 'input:crossRootMove', save: false }
                );
                return;
              }
            }
            writeProjectedViewSelection(editor, {
              anchor: curVs.anchor,
              focus: nextFocus,
              ...(stepPreferredX !== undefined
                ? { preferredX: stepPreferredX }
                : {}),
              segments: { backward: cmp > 0 },
            });
            clearNativeSelectionInEditable();
            return;
          }
          return;
        }

        // ControlOrMeta+A in a root containing flow content roots: model-owned select-all
        if (
          (ev.metaKey || ev.ctrlKey) &&
          !ev.altKey &&
          !ev.shiftKey &&
          key.toLowerCase() === 'a' &&
          normViewRoot === undefined &&
          rootHasFlowContentRoots(normViewRoot)
        ) {
          const curSel = editor.read.selection();
          const curSelRoot =
            curSel && 'root' in curSel
              ? curSel.root === 'main'
                ? undefined
                : curSel.root
              : undefined;
          if (!curSel || curSelRoot === normViewRoot) {
            const firstPt = getRootFirstPoint(normViewRoot);
            const lastPt = getRootLastPoint(normViewRoot);
            if (firstPt && lastPt) {
              // native-override: apply model-owned select-all across main root and nested flow content roots
              ev.preventDefault();
              ev.stopImmediatePropagation();
              setModelOwnedSelectAllRoot(editor, viewRootKey);
              setProjectedViewSelectionMarker(editor, {
                anchor: { point: firstPt },
                focus: { point: lastPt },
                modelOwned: true,
              });
              editor.tx(
                (tx) => {
                  tx.setSelection({
                    anchor: firstPt,
                    focus: lastPt,
                    kind: 'text',
                  });
                },
                { origin: 'input:selectAll', save: false }
              );
              clearNativeSelectionInEditable();
              const busEntry = getViewSelectionBus().get(
                unwrapModelEditorForRootFocus(editor)
              );
              if (busEntry) {
                for (const listener of busEntry.listeners) {
                  try {
                    listener();
                  } catch {
                    // isolate listener errors
                  }
                }
              }
              queueMicrotask(() => {
                if (!contractDisposed && getModelOwnedSelectAllRoot(editor)) {
                  clearNativeSelectionInEditable();
                }
              });
              return;
            }
          }
        }

        if (
          key !== 'ArrowLeft' &&
          key !== 'ArrowRight' &&
          key !== 'ArrowUp' &&
          key !== 'ArrowDown'
        ) {
          return;
        }

        const isMetaJump =
          ev.metaKey &&
          !ev.ctrlKey &&
          !ev.altKey &&
          (key === 'ArrowUp' || key === 'ArrowDown');
        const isWordNav =
          ((ev.altKey && !ev.metaKey && !ev.ctrlKey) ||
            (ev.ctrlKey && !ev.metaKey && !ev.altKey)) &&
          (key === 'ArrowLeft' || key === 'ArrowRight');

        if (
          (ev.metaKey || ev.ctrlKey || ev.altKey) &&
          !isMetaJump &&
          !isWordNav
        ) {
          return;
        }

        const sel = editor.read.selection();
        if (!sel || sel.kind !== 'text') return;
        const selRoot = sel.root === 'main' ? undefined : sel.root;

        // When outer editable receives a key while selection is in a mounted child root,
        // delegate to that child root's boundary logic using its active focused copy.
        let activeRoot: string | undefined = normViewRoot;
        let activeEl: HTMLElement = el;
        if (selRoot !== normViewRoot) {
          if (normViewRoot === undefined && selRoot !== undefined) {
            const focusedCopy = getFocusedContentRootCopy(editor);
            const childEl = getPreferredMountedRootEditable(
              editor,
              selRoot,
              focusedCopy && focusedCopy.childRoot === selRoot
                ? focusedCopy
                : null
            );
            if (!childEl || !el.contains(childEl)) return;
            activeRoot = selRoot;
            activeEl = childEl;
          } else {
            return;
          }
        }

        // Meta+ArrowUp/Down & Meta+Shift+ArrowUp/Down across content roots
        if (isMetaJump) {
          if (ev.shiftKey) {
            const hasBoundShortcut = (
              [`Mod+Shift+${key}`, `Meta+Shift+${key}`] as const
            ).some(
              (combo) =>
                (editor.kit.shortcuts.get(combo)?.length ?? 0) > 0 ||
                (editor._runtimeShortcuts?.get(combo)?.length ?? 0) > 0
            );
            if (hasBoundShortcut) return;
          }
          const activeOwnerForJump =
            activeRoot !== undefined
              ? findChildRootOwnerInEditor(editor, activeRoot, activeEl)
              : null;
          const jumpOwnerRootNorm =
            activeOwnerForJump?.ownerRoot === 'main'
              ? undefined
              : activeOwnerForJump?.ownerRoot;
          const ownerBlockForJump = activeOwnerForJump
            ? resolveEditorForRoot(editor, jumpOwnerRootNorm).read.node(
                activeOwnerForJump.ownerPath,
                jumpOwnerRootNorm
              )
            : null;
          const inContentRoot = Boolean(
            activeOwnerForJump &&
            activeRoot !== undefined &&
            activeEl.getAttribute('data-editor-root-structure') !== 'set' &&
            !isSetStructuredRoot(
              ownerBlockForJump,
              activeRoot,
              activeOwnerForJump
            )
          );
          const mainHasFlow =
            activeRoot === undefined && rootHasFlowContentRoots(undefined);
          if (!inContentRoot && !mainHasFlow) return;
          const docEdgePt =
            key === 'ArrowUp'
              ? getRootFirstPoint(undefined)
              : getRootLastPoint(undefined);
          if (!docEdgePt) return;
          // native-override: jump or extend selection across flow content roots on Meta+Arrow via model
          ev.preventDefault();
          ev.stopImmediatePropagation();
          if (!ev.shiftKey) {
            writeProjectedViewSelection(editor, null);
            focusAndSelectRoot('main', docEdgePt);
            return;
          }
          const activeOwner =
            activeRoot !== undefined
              ? findChildRootOwnerInEditor(editor, activeRoot, activeEl)
              : null;
          const anchorEp: ProjectedViewSelectionEndpoint = activeOwner
            ? {
                owner: activeOwner,
                point: { ...sel.anchor, root: activeRoot },
              }
            : { point: sel.anchor };
          const focusEp: ProjectedViewSelectionEndpoint = { point: docEdgePt };
          const cmp = compareProjectedEndpoints(anchorEp, focusEp);
          writeProjectedViewSelection(editor, {
            anchor: anchorEp,
            focus: focusEp,
            segments: { backward: cmp > 0 },
          });
          clearNativeSelectionInEditable();
          return;
        }

        const activeRootKey = activeRoot ?? 'main';
        const caretRect = getCollapsedCaretClientRect(el.ownerDocument);

        if (activeRoot !== undefined) {
          const owner = findChildRootOwnerInEditor(
            editor,
            activeRoot,
            activeEl
          );
          if (owner) {
            const ownerRootNorm =
              owner.ownerRoot === 'main' ? undefined : owner.ownerRoot;
            const childChildren = resolveEditorForRoot(
              editor,
              activeRoot
            ).read.children(activeRoot);
            const firstLeafPath = findFirstLeafPath(childChildren, []);
            const lastLeafPt = findLastLeafPoint(childChildren, []);
            const isAtStart = Boolean(
              firstLeafPath &&
              pathEquals(sel.focus.path, firstLeafPath) &&
              sel.focus.offset === 0
            );
            const isAtEnd = Boolean(
              lastLeafPt &&
              pathEquals(sel.focus.path, lastLeafPt.path) &&
              sel.focus.offset === lastLeafPt.offset
            );
            const focusBlockIdx = sel.focus.path[0] ?? 0;
            const totalBlocks = childChildren.length;
            const onFirstLine =
              focusBlockIdx === 0 &&
              isCaretOnBlockVerticalBoundary(
                activeEl.children[0] as HTMLElement | null,
                caretRect,
                false
              );
            const onLastLine =
              focusBlockIdx === totalBlocks - 1 &&
              isCaretOnBlockVerticalBoundary(
                activeEl.children[totalBlocks - 1] as HTMLElement | null,
                caretRect,
                true
              );
            const parentEditable =
              activeEl.parentElement?.closest<HTMLElement>(
                '[data-editor="true"]'
              ) ?? null;
            const outerEl =
              parentEditable &&
              parentEditable.getAttribute('data-editor-root') ===
                owner.ownerRoot
                ? parentEditable
                : getMountedRootEditable(editor, owner.ownerRoot);

            if (
              (key === 'ArrowLeft' && isAtStart) ||
              (key === 'ArrowUp' && !isWordNav && onFirstLine)
            ) {
              let exitOwner: ProjectedViewSelectionOwner | null = owner;
              let exitOuterEl: HTMLElement | null = outerEl;
              let prevOuterIdx = -1;
              let prevOuterRootNorm: string | undefined = ownerRootNorm;
              let prevOuterBlock: Descendant | null = null;
              while (exitOwner) {
                const candidateNorm =
                  exitOwner.ownerRoot === 'main'
                    ? undefined
                    : exitOwner.ownerRoot;
                const candidateIdx = (exitOwner.ownerPath[0] ?? 0) - 1;
                if (candidateIdx >= 0) {
                  const candidateBlk = resolveEditorForRoot(
                    editor,
                    candidateNorm
                  ).read.blockAt(candidateIdx, candidateNorm);
                  if (candidateBlk) {
                    prevOuterIdx = candidateIdx;
                    prevOuterRootNorm = candidateNorm;
                    prevOuterBlock = candidateBlk;
                    break;
                  }
                }
                if (exitOwner.ownerRoot === 'main') {
                  exitOwner = null;
                  break;
                }
                const ancestorOwner = findChildRootOwnerInEditor(
                  editor,
                  exitOwner.ownerRoot,
                  exitOuterEl
                );
                if (!ancestorOwner) {
                  exitOwner = null;
                  break;
                }
                const ancestorParentEl =
                  exitOuterEl?.parentElement?.closest<HTMLElement>(
                    '[data-editor="true"]'
                  ) ?? null;
                exitOuterEl =
                  ancestorParentEl &&
                  ancestorParentEl.getAttribute('data-editor-root') ===
                    ancestorOwner.ownerRoot
                    ? ancestorParentEl
                    : getMountedRootEditable(editor, ancestorOwner.ownerRoot);
                exitOwner = ancestorOwner;
              }
              if (exitOwner && prevOuterBlock && prevOuterIdx >= 0) {
                const exitParentIdentity =
                  exitOwner.ownerRoot !== 'main'
                    ? findChildRootOwnerInEditor(
                        editor,
                        exitOwner.ownerRoot,
                        exitOuterEl
                      )
                    : null;
                const prevOuterLastPt = isElementNode(prevOuterBlock)
                  ? findLastLeafPoint(prevOuterBlock.children, [prevOuterIdx])
                  : {
                      offset: prevOuterBlock.text.length,
                      path: [prevOuterIdx],
                    };
                if (prevOuterLastPt) {
                  // native-override: exit nested content root backward into preceding outer block via model
                  ev.preventDefault();
                  ev.stopImmediatePropagation();
                  const prevLeaf = resolveEditorForRoot(
                    editor,
                    prevOuterRootNorm
                  ).read.node(prevOuterLastPt.path, prevOuterRootNorm);
                  const prevText =
                    prevLeaf && isTextNode(prevLeaf) ? prevLeaf.text : '';
                  if (!ev.shiftKey) {
                    const targetPt = isWordNav
                      ? {
                          offset: computeWordOffsetInText(
                            prevText,
                            prevText.length,
                            'backward'
                          ),
                          path: prevOuterLastPt.path,
                        }
                      : key === 'ArrowUp' && exitOuterEl && caretRect
                        ? (resolvePointAtVisualColumn(
                            exitOuterEl,
                            editor,
                            exitOwner.ownerRoot,
                            prevOuterIdx,
                            caretRect.left,
                            true
                          ) ?? prevOuterLastPt)
                        : prevOuterLastPt;
                    focusAndSelectRoot(
                      exitOwner.ownerRoot,
                      targetPt,
                      exitParentIdentity,
                      exitOuterEl
                    );
                    return;
                  }
                  let outerFocusPt = isWordNav
                    ? {
                        offset: computeWordOffsetInText(
                          prevText,
                          prevText.length,
                          'backward'
                        ),
                        path: prevOuterLastPt.path,
                      }
                    : key === 'ArrowUp' && exitOuterEl && caretRect
                      ? (resolvePointAtVisualColumn(
                          exitOuterEl,
                          editor,
                          exitOwner.ownerRoot,
                          prevOuterIdx,
                          caretRect.left,
                          true
                        ) ?? prevOuterLastPt)
                      : {
                          offset: Math.max(0, prevOuterLastPt.offset - 1),
                          path: prevOuterLastPt.path,
                        };
                  if (
                    key === 'ArrowUp' &&
                    pathEquals(outerFocusPt.path, prevOuterLastPt.path) &&
                    outerFocusPt.offset >= prevOuterLastPt.offset &&
                    prevOuterLastPt.offset > 0
                  ) {
                    const prevOuterFirstPath = isElementNode(prevOuterBlock)
                      ? findFirstLeafPath(prevOuterBlock.children, [
                          prevOuterIdx,
                        ])
                      : [prevOuterIdx];
                    outerFocusPt = {
                      offset: 0,
                      path: prevOuterFirstPath ?? outerFocusPt.path,
                    };
                  }
                  const anchorEp: ProjectedViewSelectionEndpoint = {
                    owner,
                    point: {
                      offset: sel.anchor.offset,
                      path: sel.anchor.path,
                      root: activeRoot,
                    },
                  };
                  const focusEp: ProjectedViewSelectionEndpoint = {
                    ...(exitParentIdentity
                      ? { owner: exitParentIdentity }
                      : {}),
                    point:
                      prevOuterRootNorm !== undefined
                        ? { ...outerFocusPt, root: prevOuterRootNorm }
                        : outerFocusPt,
                  };
                  writeProjectedViewSelection(editor, {
                    anchor: anchorEp,
                    focus: focusEp,
                    ...(key === 'ArrowUp' && caretRect
                      ? { preferredX: caretRect.left }
                      : {}),
                    segments: {
                      backward:
                        compareProjectedEndpoints(anchorEp, focusEp) > 0,
                    },
                  });
                  clearNativeSelectionInEditable();
                  return;
                }
              }
            }

            if (
              (key === 'ArrowRight' && isAtEnd) ||
              (key === 'ArrowDown' && !isWordNav && onLastLine)
            ) {
              let exitOwner: ProjectedViewSelectionOwner | null = owner;
              let exitOuterEl: HTMLElement | null = outerEl;
              let nextOuterIdx = -1;
              let nextOuterRootNorm: string | undefined = ownerRootNorm;
              let nextOuterBlock: Descendant | null = null;
              while (exitOwner) {
                const candidateNorm =
                  exitOwner.ownerRoot === 'main'
                    ? undefined
                    : exitOwner.ownerRoot;
                const candidateIdx = (exitOwner.ownerPath[0] ?? 0) + 1;
                const candidateBlk = resolveEditorForRoot(
                  editor,
                  candidateNorm
                ).read.blockAt(candidateIdx, candidateNorm);
                if (candidateBlk) {
                  nextOuterIdx = candidateIdx;
                  nextOuterRootNorm = candidateNorm;
                  nextOuterBlock = candidateBlk;
                  break;
                }
                if (exitOwner.ownerRoot === 'main') {
                  exitOwner = null;
                  break;
                }
                const ancestorOwner = findChildRootOwnerInEditor(
                  editor,
                  exitOwner.ownerRoot,
                  exitOuterEl
                );
                if (!ancestorOwner) {
                  exitOwner = null;
                  break;
                }
                const ancestorParentEl =
                  exitOuterEl?.parentElement?.closest<HTMLElement>(
                    '[data-editor="true"]'
                  ) ?? null;
                exitOuterEl =
                  ancestorParentEl &&
                  ancestorParentEl.getAttribute('data-editor-root') ===
                    ancestorOwner.ownerRoot
                    ? ancestorParentEl
                    : getMountedRootEditable(editor, ancestorOwner.ownerRoot);
                exitOwner = ancestorOwner;
              }
              if (exitOwner && nextOuterBlock && nextOuterIdx >= 0) {
                const exitParentIdentity =
                  exitOwner.ownerRoot !== 'main'
                    ? findChildRootOwnerInEditor(
                        editor,
                        exitOwner.ownerRoot,
                        exitOuterEl
                      )
                    : null;
                const nextOuterFirstPath = isElementNode(nextOuterBlock)
                  ? findFirstLeafPath(nextOuterBlock.children, [nextOuterIdx])
                  : [nextOuterIdx];
                if (nextOuterFirstPath) {
                  const nextOuterFirstLeaf = resolveEditorForRoot(
                    editor,
                    nextOuterRootNorm
                  ).read.node(nextOuterFirstPath, nextOuterRootNorm);
                  const nextOuterFirstText =
                    nextOuterFirstLeaf && isTextNode(nextOuterFirstLeaf)
                      ? nextOuterFirstLeaf.text
                      : '';
                  const nextOuterFirstLen = nextOuterFirstText.length;
                  const nextOuterFirstPt: Point = {
                    offset: 0,
                    path: nextOuterFirstPath,
                  };
                  // native-override: exit nested content root forward into following outer block via model
                  ev.preventDefault();
                  ev.stopImmediatePropagation();
                  if (!ev.shiftKey) {
                    const targetPt = isWordNav
                      ? {
                          offset: computeWordOffsetInText(
                            nextOuterFirstText,
                            0,
                            'forward'
                          ),
                          path: nextOuterFirstPath,
                        }
                      : key === 'ArrowDown' && exitOuterEl && caretRect
                        ? (resolvePointAtVisualColumn(
                            exitOuterEl,
                            editor,
                            exitOwner.ownerRoot,
                            nextOuterIdx,
                            caretRect.left,
                            false
                          ) ?? nextOuterFirstPt)
                        : nextOuterFirstPt;
                    focusAndSelectRoot(
                      exitOwner.ownerRoot,
                      targetPt,
                      exitParentIdentity,
                      exitOuterEl
                    );
                    return;
                  }
                  let outerFocusPt = isWordNav
                    ? {
                        offset: computeWordOffsetInText(
                          nextOuterFirstText,
                          0,
                          'forward'
                        ),
                        path: nextOuterFirstPath,
                      }
                    : key === 'ArrowDown' && exitOuterEl && caretRect
                      ? (resolvePointAtVisualColumn(
                          exitOuterEl,
                          editor,
                          exitOwner.ownerRoot,
                          nextOuterIdx,
                          caretRect.left,
                          false
                        ) ?? nextOuterFirstPt)
                      : {
                          offset: Math.min(nextOuterFirstLen, 1),
                          path: nextOuterFirstPath,
                        };
                  if (
                    key === 'ArrowDown' &&
                    pathEquals(outerFocusPt.path, nextOuterFirstPath) &&
                    outerFocusPt.offset === 0 &&
                    nextOuterFirstLen > 0
                  ) {
                    outerFocusPt = {
                      offset: 1,
                      path: nextOuterFirstPath,
                    };
                  }
                  const anchorEp: ProjectedViewSelectionEndpoint = {
                    owner,
                    point: {
                      offset: sel.anchor.offset,
                      path: sel.anchor.path,
                      root: activeRoot,
                    },
                  };
                  const focusEp: ProjectedViewSelectionEndpoint = {
                    ...(exitParentIdentity
                      ? { owner: exitParentIdentity }
                      : {}),
                    point:
                      nextOuterRootNorm !== undefined
                        ? { ...outerFocusPt, root: nextOuterRootNorm }
                        : outerFocusPt,
                  };
                  writeProjectedViewSelection(editor, {
                    anchor: anchorEp,
                    focus: focusEp,
                    ...(key === 'ArrowDown' && caretRect
                      ? { preferredX: caretRect.left }
                      : {}),
                    segments: {
                      backward:
                        compareProjectedEndpoints(anchorEp, focusEp) > 0,
                    },
                  });
                  clearNativeSelectionInEditable();
                  return;
                }
              }
            }
          }
        }

        const focusBlockIdx = sel.focus.path[0] ?? 0;
        const activeRootEditor = resolveEditorForRoot(editor, activeRoot);
        const focusBlock = activeRootEditor.read.blockAt(
          focusBlockIdx,
          activeRoot
        );
        if (!focusBlock || !isElementNode(focusBlock)) return;
        const blockFirstPath = findFirstLeafPath(focusBlock.children, [
          focusBlockIdx,
        ]);
        const blockLastPt = findLastLeafPoint(focusBlock.children, [
          focusBlockIdx,
        ]);
        const isAtBlockStart = Boolean(
          blockFirstPath &&
          pathEquals(sel.focus.path, blockFirstPath) &&
          sel.focus.offset === 0
        );
        const isAtBlockEnd = Boolean(
          blockLastPt &&
          pathEquals(sel.focus.path, blockLastPt.path) &&
          sel.focus.offset === blockLastPt.offset
        );
        const focusBlockEl = activeEl.children[
          focusBlockIdx
        ] as HTMLElement | null;
        const onBottomLine = isCaretOnBlockVerticalBoundary(
          focusBlockEl,
          caretRect,
          true
        );
        const onTopLine = isCaretOnBlockVerticalBoundary(
          focusBlockEl,
          caretRect,
          false
        );
        const selfOwner =
          activeRoot !== undefined
            ? findChildRootOwnerInEditor(editor, activeRoot, activeEl)
            : null;

        if (
          (key === 'ArrowRight' && isAtBlockEnd) ||
          (key === 'ArrowDown' && !isWordNav && onBottomLine)
        ) {
          const nextIdx = focusBlockIdx + 1;
          const nextBlock = activeRootEditor.read.blockAt(nextIdx, activeRoot);
          const childRootKey = nextBlock
            ? getFirstChildRootOfElement(nextBlock)
            : null;
          const owner: ProjectedViewSelectionOwner | null = childRootKey
            ? {
                childRoot: childRootKey,
                ownerPath: [nextIdx],
                ownerRoot: activeRootKey,
              }
            : null;
          if (
            !childRootKey ||
            !owner ||
            isSetStructuredRoot(nextBlock, childRootKey, owner)
          ) {
            return;
          }
          const childEditor = resolveEditorForRoot(editor, childRootKey);
          const childChildren = childEditor.read.children(childRootKey);
          const childFirstPath = findFirstLeafPath(childChildren, []);
          if (!childFirstPath) return;
          const childFirstLeaf = childEditor.read.node(
            childFirstPath,
            childRootKey
          );
          const childFirstText =
            childFirstLeaf && isTextNode(childFirstLeaf)
              ? childFirstLeaf.text
              : '';
          const childFirstLen = childFirstText.length;
          const childFirstPt: Point = { offset: 0, path: childFirstPath };
          const childEl = getMountedRootEditable(editor, childRootKey, owner);
          // native-override: enter following flow content root from outer block boundary via model
          ev.preventDefault();
          ev.stopImmediatePropagation();
          if (!ev.shiftKey) {
            const targetPt = isWordNav
              ? {
                  offset: computeWordOffsetInText(childFirstText, 0, 'forward'),
                  path: childFirstPath,
                }
              : key === 'ArrowDown' && childEl && caretRect
                ? (resolvePointAtVisualColumn(
                    childEl,
                    editor,
                    childRootKey,
                    0,
                    caretRect.left,
                    false
                  ) ?? childFirstPt)
                : childFirstPt;
            focusAndSelectRoot(childRootKey, targetPt, owner, childEl);
            return;
          }
          const childFocusBase = isWordNav
            ? {
                offset: computeWordOffsetInText(childFirstText, 0, 'forward'),
                path: childFirstPath,
              }
            : key === 'ArrowDown' && childEl && caretRect
              ? (resolvePointAtVisualColumn(
                  childEl,
                  editor,
                  childRootKey,
                  0,
                  caretRect.left,
                  false
                ) ?? childFirstPt)
              : {
                  offset: Math.min(childFirstLen, 1),
                  path: childFirstPath,
                };
          const anchorEp: ProjectedViewSelectionEndpoint = selfOwner
            ? { owner: selfOwner, point: { ...sel.anchor, root: activeRoot } }
            : { point: sel.anchor };
          const focusEp: ProjectedViewSelectionEndpoint = {
            owner,
            point: { ...childFocusBase, root: childRootKey },
          };
          writeProjectedViewSelection(editor, {
            anchor: anchorEp,
            focus: focusEp,
            ...(key === 'ArrowDown' && caretRect
              ? { preferredX: caretRect.left }
              : {}),
            segments: {
              backward: compareProjectedEndpoints(anchorEp, focusEp) > 0,
            },
          });
          clearNativeSelectionInEditable();
          return;
        }

        if (
          (key === 'ArrowLeft' && isAtBlockStart) ||
          (key === 'ArrowUp' && !isWordNav && onTopLine)
        ) {
          const prevIdx = focusBlockIdx - 1;
          if (prevIdx < 0) return;
          const prevBlock = activeRootEditor.read.blockAt(prevIdx, activeRoot);
          const childRootKey = prevBlock
            ? getFirstChildRootOfElement(prevBlock)
            : null;
          const owner: ProjectedViewSelectionOwner | null = childRootKey
            ? {
                childRoot: childRootKey,
                ownerPath: [prevIdx],
                ownerRoot: activeRootKey,
              }
            : null;
          if (
            !childRootKey ||
            !owner ||
            isSetStructuredRoot(prevBlock, childRootKey, owner)
          ) {
            return;
          }
          const childEditor = resolveEditorForRoot(editor, childRootKey);
          const childChildren = childEditor.read.children(childRootKey);
          const childLastPt = findLastLeafPoint(childChildren, []);
          if (!childLastPt) return;
          const childLastLeaf = childEditor.read.node(
            childLastPt.path,
            childRootKey
          );
          const childLastText =
            childLastLeaf && isTextNode(childLastLeaf)
              ? childLastLeaf.text
              : '';
          const childEl = getMountedRootEditable(editor, childRootKey, owner);
          // native-override: enter preceding flow content root from outer block boundary via model
          ev.preventDefault();
          ev.stopImmediatePropagation();
          if (!ev.shiftKey) {
            const targetPt = isWordNav
              ? {
                  offset: computeWordOffsetInText(
                    childLastText,
                    childLastText.length,
                    'backward'
                  ),
                  path: childLastPt.path,
                }
              : key === 'ArrowUp' && childEl && caretRect
                ? (resolvePointAtVisualColumn(
                    childEl,
                    editor,
                    childRootKey,
                    childChildren.length - 1,
                    caretRect.left,
                    true
                  ) ?? childLastPt)
                : childLastPt;
            focusAndSelectRoot(childRootKey, targetPt, owner, childEl);
            return;
          }
          const childFocusBase = isWordNav
            ? {
                offset: computeWordOffsetInText(
                  childLastText,
                  childLastText.length,
                  'backward'
                ),
                path: childLastPt.path,
              }
            : key === 'ArrowUp' && childEl && caretRect
              ? (resolvePointAtVisualColumn(
                  childEl,
                  editor,
                  childRootKey,
                  childChildren.length - 1,
                  caretRect.left,
                  true
                ) ?? childLastPt)
              : {
                  offset: Math.max(0, childLastPt.offset - 1),
                  path: childLastPt.path,
                };
          const anchorEp: ProjectedViewSelectionEndpoint = selfOwner
            ? { owner: selfOwner, point: { ...sel.anchor, root: activeRoot } }
            : { point: sel.anchor };
          const focusEp: ProjectedViewSelectionEndpoint = {
            owner,
            point: { ...childFocusBase, root: childRootKey },
          };
          writeProjectedViewSelection(editor, {
            anchor: anchorEp,
            focus: focusEp,
            ...(key === 'ArrowUp' && caretRect
              ? { preferredX: caretRect.left }
              : {}),
            segments: {
              backward: compareProjectedEndpoints(anchorEp, focusEp) > 0,
            },
          });
          clearNativeSelectionInEditable();
        }
      };

      type CrossRootResolvedHit = {
        readonly editable: HTMLElement;
        readonly endpoint: ProjectedViewSelectionEndpoint;
        readonly fromChrome?: boolean;
        readonly isRightOfLine?: boolean;
      };
      type CrossRootDragSession = {
        readonly anchorHit: CrossRootResolvedHit;
        readonly pendingCollapseOnClick: CrossRootResolvedHit | null;
        startedProjected: boolean;
        readonly startX: number;
        readonly startY: number;
      };
      let activeCrossRootDrag: CrossRootDragSession | null = null;

      const isCoordsRightOfTextLine = (
        targetEditable: HTMLElement,
        clientX: number,
        clientY: number
      ): boolean => {
        for (const ch of Array.from(targetEditable.children)) {
          if (!(ch instanceof HTMLElement)) continue;
          const rect = ch.getBoundingClientRect();
          if (rect.height === 0 && rect.width === 0) continue;
          if (clientY >= rect.top - 4 && clientY <= rect.bottom + 4) {
            const textRects = collectBlockTextClientRects(ch);
            if (textRects.length === 0) return false;
            let bestY = textRects[0].top + textRects[0].height / 2;
            let bestD = Math.abs(clientY - bestY);
            for (const r of textRects) {
              const cy = r.top + r.height / 2;
              const d = Math.abs(clientY - cy);
              if (d < bestD) {
                bestD = d;
                bestY = cy;
              }
            }
            let maxRight = -Infinity;
            for (const r of textRects) {
              const cy = r.top + r.height / 2;
              if (Math.abs(cy - bestY) <= 8 && r.right > maxRight) {
                maxRight = r.right;
              }
            }
            return Number.isFinite(maxRight) && clientX > maxRight + 4;
          }
        }
        return false;
      };

      const resolveCrossRootHitFromCoords = (
        clientX: number,
        clientY: number
      ): CrossRootResolvedHit | null => {
        const doc = el.ownerDocument as Document & {
          caretPositionFromPoint?: (
            cx: number,
            cy: number
          ) => { readonly offset: number; readonly offsetNode: Node } | null;
        };
        const hitEl = doc.elementFromPoint?.(clientX, clientY) ?? null;
        let domNode: Node | null = null;
        let domOff = 0;
        const caretRangeFromPointFn = readLegacyCaretRangeFromPoint(doc);
        if (caretRangeFromPointFn) {
          const r = caretRangeFromPointFn.call(doc, clientX, clientY);
          if (r) {
            domNode = r.startContainer;
            domOff = r.startOffset;
          }
        } else if (typeof doc.caretPositionFromPoint === 'function') {
          const pos = doc.caretPositionFromPoint(clientX, clientY);
          if (pos) {
            domNode = pos.offsetNode;
            domOff = pos.offset;
          }
        }
        const hitEditor =
          (hitEl instanceof Element
            ? hitEl.closest<HTMLElement>('[data-editor="true"]')
            : null) ??
          (domNode
            ? ((domNode instanceof HTMLElement
                ? domNode
                : domNode.parentElement
              )?.closest<HTMLElement>('[data-editor="true"]') ?? null)
            : null);

        if (hitEditor && hitEditor !== el && el.contains(hitEditor)) {
          const childRootKey = hitEditor.getAttribute('data-editor-root');
          if (
            childRootKey &&
            childRootKey !== 'main' &&
            hitEditor.getAttribute('data-editor-root-structure') !== 'set'
          ) {
            const owner = findChildRootOwnerInEditor(
              editor,
              childRootKey,
              hitEditor
            );
            if (owner) {
              let pt: Point | null = null;
              if (domNode && hitEditor.contains(domNode)) {
                pt = fromDOMPoint(
                  hitEditor,
                  (idx) => editor.read.blockAt(idx, childRootKey),
                  domNode,
                  domOff
                );
              }
              if (!pt) {
                pt = resolveLineEdgePointInEditable(
                  editor,
                  childRootKey,
                  hitEditor,
                  clientX,
                  clientY
                );
              }
              if (pt) {
                return {
                  editable: hitEditor,
                  endpoint: {
                    owner,
                    point: { ...pt, root: childRootKey },
                  },
                  isRightOfLine: isCoordsRightOfTextLine(
                    hitEditor,
                    clientX,
                    clientY
                  ),
                };
              }
            }
          }
        }

        // Check if coords hit synced-block chrome (outside the child editable)
        const hitOwnerWrapper =
          hitEl instanceof Element
            ? hitEl.closest<HTMLElement>(
                '[data-editor-node="element"], [data-widget-key]'
              )
            : null;
        if (hitOwnerWrapper && el.contains(hitOwnerWrapper)) {
          const slotWrap = hitOwnerWrapper.querySelector<HTMLElement>(
            '[data-editor-content-root-key]'
          );
          const slotEditable = slotWrap?.querySelector<HTMLElement>(
            '[data-editor="true"]'
          );
          const slotRootKey = slotWrap?.getAttribute(
            'data-editor-content-root-key'
          );
          if (
            slotWrap &&
            slotEditable &&
            slotRootKey &&
            slotEditable.getAttribute('data-editor-root-structure') !== 'set' &&
            !slotEditable.contains(hitEl)
          ) {
            const owner = findChildRootOwnerInEditor(
              editor,
              slotRootKey,
              slotEditable
            );
            const slotRect = slotEditable.getBoundingClientRect();
            if (owner && clientY < slotRect.top) {
              const ownerBlockIdx = owner.ownerPath[0] ?? 0;
              for (let bi = ownerBlockIdx - 1; bi >= 0; bi -= 1) {
                const blk = editor.read.blockAt(bi, normViewRoot);
                const ck = blk ? getFirstChildRootOfElement(blk) : null;
                if (!ck) {
                  const prevEnd = getBlockLastPoint(bi, normViewRoot);
                  if (prevEnd) {
                    return {
                      editable: el,
                      endpoint: { point: prevEnd },
                      fromChrome: true,
                    };
                  }
                }
              }
            }
            if (owner) {
              const pt =
                clientY > slotRect.bottom
                  ? getRootLastPoint(slotRootKey)
                  : clientY >= slotRect.top
                    ? resolveLineEdgePointInEditable(
                        editor,
                        slotRootKey,
                        slotEditable,
                        clientX,
                        clientY
                      )
                    : getRootFirstPoint(slotRootKey);
              if (pt) {
                return {
                  editable: slotEditable,
                  endpoint: {
                    owner,
                    point: { ...pt, root: slotRootKey },
                  },
                  fromChrome: true,
                };
              }
            }
          }
        }

        // Direct hit in outer editable `el`
        if (
          domNode &&
          el.contains(domNode) &&
          isEventOwnedByThisEditable(domNode)
        ) {
          const pt = fromDOMPoint(
            el,
            (idx) => editor.read.blockAt(idx, normViewRoot),
            domNode,
            domOff
          );
          if (pt) {
            const blk = editor.read.blockAt(pt.path[0] ?? 0, normViewRoot);
            if (!blk || !getFirstChildRootOfElement(blk)) {
              return {
                editable: el,
                endpoint: { point: pt },
                isRightOfLine: isCoordsRightOfTextLine(el, clientX, clientY),
              };
            }
          }
        }

        // Fallback: find nearest non-content-root block or child editable by Y
        let bestChildEl: HTMLElement | null = null;
        let bestChildDist = Infinity;
        for (const candidate of Array.from(
          el.querySelectorAll<HTMLElement>('[data-editor="true"]')
        )) {
          if (candidate.getAttribute('data-editor-root-structure') === 'set') {
            continue;
          }
          const r = candidate.getBoundingClientRect();
          if (r.height === 0 && r.width === 0) continue;
          const d =
            clientY < r.top
              ? r.top - clientY
              : clientY > r.bottom
                ? clientY - r.bottom
                : 0;
          if (d < bestChildDist) {
            bestChildDist = d;
            bestChildEl = candidate;
          }
        }
        let bestOuterIdx = -1;
        let bestOuterDist = Infinity;
        let idx = 0;
        for (const ch of Array.from(el.children)) {
          const child = ch as HTMLElement & { __edBlockIdx?: number };
          if (
            child.hasAttribute('data-virtual-spacer') ||
            child.hasAttribute('data-editor-viewport-boundary') ||
            child.style.display === 'none'
          ) {
            continue;
          }
          const bIdx =
            typeof child.__edBlockIdx === 'number' ? child.__edBlockIdx : idx;
          idx += 1;
          const blk = editor.read.blockAt(bIdx, normViewRoot);
          if (blk && getFirstChildRootOfElement(blk)) continue;
          const r = child.getBoundingClientRect();
          if (r.height === 0 && r.width === 0) continue;
          const d =
            clientY < r.top
              ? r.top - clientY
              : clientY > r.bottom
                ? clientY - r.bottom
                : 0;
          if (d < bestOuterDist) {
            bestOuterDist = d;
            bestOuterIdx = bIdx;
          }
        }
        if (bestChildEl && bestChildDist < bestOuterDist) {
          const childRootKey = bestChildEl.getAttribute('data-editor-root');
          const owner = childRootKey
            ? findChildRootOwnerInEditor(editor, childRootKey, bestChildEl)
            : null;
          if (childRootKey && owner) {
            const pt = resolveLineEdgePointInEditable(
              editor,
              childRootKey,
              bestChildEl,
              clientX,
              clientY
            );
            if (pt) {
              return {
                editable: bestChildEl,
                endpoint: { owner, point: { ...pt, root: childRootKey } },
                isRightOfLine: isCoordsRightOfTextLine(
                  bestChildEl,
                  clientX,
                  clientY
                ),
              };
            }
          }
        }
        if (bestOuterIdx >= 0) {
          const blockEl = el.children[bestOuterIdx] as HTMLElement | undefined;
          const rect = blockEl?.getBoundingClientRect();
          const pt =
            rect && clientX <= rect.left + 2
              ? getBlockFirstPoint(bestOuterIdx, normViewRoot)
              : resolvePointAtVisualColumn(
                  el,
                  editor,
                  viewRootKey,
                  bestOuterIdx,
                  clientX,
                  clientY > (rect ? rect.top + rect.height / 2 : clientY)
                );
          if (pt) {
            return {
              editable: el,
              endpoint: { point: pt },
              isRightOfLine: isCoordsRightOfTextLine(el, clientX, clientY),
            };
          }
        }
        return null;
      };

      const onCrossRootPointerDown = (rawEv: Event) => {
        if (normViewRoot !== undefined) return;
        const ev = rawEv as MouseEvent;
        if (ev.defaultPrevented || ev.button !== 0) return;
        if (!rootHasFlowContentRoots(normViewRoot)) return;
        const targetEl =
          ev.target instanceof Element
            ? ev.target
            : ev.target instanceof Node
              ? ev.target.parentElement
              : null;
        if (
          targetEl?.closest(
            'button, input, textarea, select, a, [role="button"], [data-foreign-surface]'
          )
        ) {
          return;
        }
        const hit = resolveCrossRootHitFromCoords(ev.clientX, ev.clientY);
        if (!hit) return;

        if (ev.shiftKey && !ev.altKey && !ev.ctrlKey && !ev.metaKey) {
          const isDirectTextTarget = Boolean(
            targetEl?.closest(
              '[data-editor-node="text"], [data-editor-string], [data-editor-leaf]'
            )
          );
          const isRightOfLine =
            !isDirectTextTarget && Boolean(hit.isRightOfLine);
          const activeElEd =
            el.ownerDocument.activeElement instanceof Element
              ? (el.ownerDocument.activeElement.closest(
                  '[data-editor="true"]'
                ) as HTMLElement | null)
              : null;
          const activeEd =
            activeElEd ?? getLastFocusedRootEditable(editor)?.editable ?? null;
          const prevSel = editor.read.selection();

          // R10 & R88: Shift+click right of a line in another root or another copy collapses there
          if (isRightOfLine && activeEd && activeEd !== hit.editable) {
            // native-override: collapse selection on Shift+click past line end in another root via model
            ev.preventDefault();
            writeProjectedViewSelection(editor, null);
            const targetRoot = hit.endpoint.owner?.childRoot ?? viewRootKey;
            focusAndSelectRoot(
              targetRoot,
              hit.endpoint.point,
              hit.endpoint.owner ?? null,
              hit.editable
            );
            activeCrossRootDrag = null;
            return;
          }

          // R30: Shift+press right of a line in main across a synced block holder:
          // collapse on click, or drag-project from the held anchor in main if moved
          if (
            isRightOfLine &&
            hit.editable === el &&
            prevSel?.kind === 'text' &&
            (prevSel.root ?? 'main') === 'main' &&
            hasFlowContentRootBetween(
              normViewRoot,
              prevSel.anchor.path[0] ?? 0,
              hit.endpoint.point.path[0] ?? 0
            )
          ) {
            // native-override: defer Shift+click across synced block holder to click-collapse or drag-project
            ev.preventDefault();
            activeCrossRootDrag = {
              anchorHit: {
                editable: el,
                endpoint: { point: prevSel.anchor },
              },
              pendingCollapseOnClick: hit,
              startedProjected: false,
              startX: ev.clientX,
              startY: ev.clientY,
            };
            return;
          }

          // L3029: Shift+click on text across a synced block holder in main
          if (
            isDirectTextTarget &&
            hit.editable === el &&
            prevSel?.kind === 'text' &&
            (prevSel.root ?? 'main') === 'main' &&
            hasFlowContentRootBetween(
              normViewRoot,
              prevSel.anchor.path[0] ?? 0,
              hit.endpoint.point.path[0] ?? 0
            )
          ) {
            // native-override: project cross-root Shift+click selection across synced block holder via model
            ev.preventDefault();
            const anchorPt = prevSel.anchor;
            const focusPt = hit.endpoint.point;
            const backward = comparePoints(anchorPt, focusPt) > 0;
            writeProjectedViewSelection(editor, {
              anchor: { point: anchorPt },
              focus: { point: focusPt },
              segments: { backward },
            });
            editor.tx(
              (tx) => {
                tx.setSelection({
                  anchor: anchorPt,
                  focus: focusPt,
                  kind: 'text',
                });
              },
              { origin: 'input:shiftClick', save: false }
            );
            clearNativeSelectionInEditable();
            activeCrossRootDrag = {
              anchorHit: {
                editable: el,
                endpoint: { point: anchorPt },
              },
              pendingCollapseOnClick: null,
              startedProjected: true,
              startX: ev.clientX,
              startY: ev.clientY,
            };
            return;
          }
          return;
        }

        // Plain pointerdown: clear stale projected view selection & start tracking cross-root drag
        if (readProjectedViewSelection(editor)) {
          writeProjectedViewSelection(editor, null);
        }
        activeCrossRootDrag = {
          anchorHit: hit,
          pendingCollapseOnClick: null,
          startedProjected: false,
          startX: ev.clientX,
          startY: ev.clientY,
        };
      };

      const onCrossRootPointerMove = (rawEv: Event) => {
        if (!activeCrossRootDrag) return;
        const ev = rawEv as PointerEvent;
        if (ev.buttons === 0) {
          activeCrossRootDrag = null;
          return;
        }
        if (
          !activeCrossRootDrag.startedProjected &&
          Math.hypot(
            ev.clientX - activeCrossRootDrag.startX,
            ev.clientY - activeCrossRootDrag.startY
          ) < 4
        ) {
          return;
        }
        const curHit = resolveCrossRootHitFromCoords(ev.clientX, ev.clientY);
        if (!curHit) return;
        const { anchorHit } = activeCrossRootDrag;
        const crossesRoot = anchorHit.editable !== curHit.editable;
        const spansSyncedInOuter =
          anchorHit.editable === el &&
          curHit.editable === el &&
          hasFlowContentRootBetween(
            normViewRoot,
            anchorHit.endpoint.point.path[0] ?? 0,
            curHit.endpoint.point.path[0] ?? 0
          );
        if (
          !activeCrossRootDrag.startedProjected &&
          !crossesRoot &&
          !spansSyncedInOuter
        ) {
          return;
        }
        activeCrossRootDrag.startedProjected = true;
        // native-override: replace native drag selection with projected cross-root selection during pointer drag
        ev.preventDefault();
        const cmp = compareProjectedEndpoints(
          anchorHit.endpoint,
          curHit.endpoint
        );
        writeProjectedViewSelection(editor, {
          anchor: anchorHit.endpoint,
          focus: curHit.endpoint,
          segments: { backward: cmp > 0 },
        });
        clearNativeSelectionInEditable();
      };

      const finishCrossRootDrag = () => {
        const drag = activeCrossRootDrag;
        if (!drag) return;
        activeCrossRootDrag = null;
        if (drag.pendingCollapseOnClick && !drag.startedProjected) {
          const hit = drag.pendingCollapseOnClick;
          writeProjectedViewSelection(editor, null);
          const targetRoot = hit.endpoint.owner?.childRoot ?? viewRootKey;
          focusAndSelectRoot(
            targetRoot,
            hit.endpoint.point,
            hit.endpoint.owner ?? null,
            hit.editable
          );
          return;
        }
        if (drag.startedProjected) {
          clearNativeSelectionInEditable();
          queueMicrotask(() => {
            if (!contractDisposed && readProjectedViewSelection(editor)) {
              clearNativeSelectionInEditable();
            }
          });
        }
      };

      const onCrossRootSelectionChange = (rawEv: Event) => {
        if (normViewRoot !== undefined) return;
        if (activeCrossRootDrag?.startedProjected) {
          clearNativeSelectionInEditable();
          rawEv.stopImmediatePropagation();
          return;
        }
        const domSel = el.ownerDocument.getSelection();
        if (
          !domSel?.anchorNode ||
          !domSel.focusNode ||
          !el.contains(domSel.anchorNode) ||
          !el.contains(domSel.focusNode)
        ) {
          return;
        }
        const findNearestEditorEl = (node: Node): HTMLElement | null =>
          (node instanceof HTMLElement ? node : node.parentElement)?.closest?.(
            '[data-editor="true"]'
          ) ?? null;
        const anchorEditorEl = findNearestEditorEl(domSel.anchorNode);
        const focusEditorEl = findNearestEditorEl(domSel.focusNode);
        if (
          !anchorEditorEl ||
          !focusEditorEl ||
          anchorEditorEl === focusEditorEl
        ) {
          return;
        }
        if (anchorEditorEl === el) {
          const childRootKey = focusEditorEl.getAttribute('data-editor-root');
          if (!childRootKey || childRootKey === 'main') return;
          const outerPt = fromDOMPoint(
            el,
            (idx) => editor.read.blockAt(idx, normViewRoot),
            domSel.anchorNode,
            domSel.anchorOffset
          );
          const childPt = fromDOMPoint(
            focusEditorEl,
            (idx) => editor.read.blockAt(idx, childRootKey),
            domSel.focusNode,
            domSel.focusOffset
          );
          const owner = findChildRootOwnerInEditor(
            editor,
            childRootKey,
            focusEditorEl
          );
          if (!outerPt || !childPt || !owner) return;
          const anchorEp: ProjectedViewSelectionEndpoint = { point: outerPt };
          const focusEp: ProjectedViewSelectionEndpoint = {
            owner,
            point: { ...childPt, root: childRootKey },
          };
          writeProjectedViewSelection(editor, {
            anchor: anchorEp,
            focus: focusEp,
            segments: {
              backward: compareProjectedEndpoints(anchorEp, focusEp) > 0,
            },
          });
          clearNativeSelectionInEditable();
          rawEv.stopImmediatePropagation();
          return;
        }
        if (focusEditorEl === el) {
          const childRootKey = anchorEditorEl.getAttribute('data-editor-root');
          if (!childRootKey || childRootKey === 'main') return;
          const childPt = fromDOMPoint(
            anchorEditorEl,
            (idx) => editor.read.blockAt(idx, childRootKey),
            domSel.anchorNode,
            domSel.anchorOffset
          );
          const outerPt = fromDOMPoint(
            el,
            (idx) => editor.read.blockAt(idx, normViewRoot),
            domSel.focusNode,
            domSel.focusOffset
          );
          const owner = findChildRootOwnerInEditor(
            editor,
            childRootKey,
            anchorEditorEl
          );
          if (!outerPt || !childPt || !owner) return;
          const anchorEp: ProjectedViewSelectionEndpoint = {
            owner,
            point: { ...childPt, root: childRootKey },
          };
          const focusEp: ProjectedViewSelectionEndpoint = { point: outerPt };
          writeProjectedViewSelection(editor, {
            anchor: anchorEp,
            focus: focusEp,
            segments: {
              backward: compareProjectedEndpoints(anchorEp, focusEp) > 0,
            },
          });
          clearNativeSelectionInEditable();
          rawEv.stopImmediatePropagation();
        }
      };

      const onCrossRootBeforeInput = (rawEv: Event) => {
        if (rawEv.defaultPrevented || effectiveReadOnlyRef.current) return;
        if (!isEventOwnedByThisEditable(rawEv.target)) return;
        const curVs = readProjectedViewSelection(editor);
        if (!curVs || curVs.viewportBacked) return;
        const ev = rawEv as InputEvent;
        if (
          ev.inputType !== 'insertText' &&
          !ev.inputType.startsWith('delete')
        ) {
          return;
        }
        const insertStr =
          ev.inputType === 'insertText' && typeof ev.data === 'string'
            ? ev.data
            : '';
        // native-override: replace cross-root projected view selection on beforeinput through model transaction
        ev.preventDefault();
        ev.stopImmediatePropagation();
        replaceCrossRootViewSelection(curVs, insertStr);
      };

      // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- React 19 ref callback returns cleanup removing all attached listeners on unmount
      el.addEventListener('compositionstart', onDecoCompositionStart, true);
      el.addEventListener('keydown', onPreviewWriteGuard, true);
      el.addEventListener('beforeinput', onPreviewWriteGuard, true);
      el.addEventListener('beforeinput', onEmptyDocBeforeInput, true);
      el.addEventListener('paste', onPreviewWriteGuard, true);
      el.addEventListener('paste', onEmptyDocPaste, true);
      el.addEventListener('cut', onPreviewWriteGuard, true);
      el.addEventListener('drop', onPreviewWriteGuard, true);
      el.addEventListener('keydown', onAuthoredNavKeyDown, true);
      el.addEventListener('copy', onCrossRootCopy, true);
      el.addEventListener('cut', onCrossRootCut, true);
      el.addEventListener('paste', onCrossRootPaste, true);
      el.addEventListener('copy', onDecoCopy, true);
      el.addEventListener('keydown', onCrossRootKeyDown, true);
      el.addEventListener('keydown', onDecoKeyDown, true);
      el.addEventListener('keydown', onVoidHistoryKeyDown);
      el.addEventListener('beforeinput', onCrossRootBeforeInput, true);
      el.addEventListener('mousedown', onCrossRootPointerDown, true);
      const winForCrossRoot = el.ownerDocument.defaultView;
      winForCrossRoot?.addEventListener(
        'pointermove',
        onCrossRootPointerMove,
        true
      );
      winForCrossRoot?.addEventListener('pointerup', finishCrossRootDrag, true);
      winForCrossRoot?.addEventListener(
        'pointercancel',
        finishCrossRootDrag,
        true
      );
      winForCrossRoot?.addEventListener('blur', finishCrossRootDrag);
      el.ownerDocument.addEventListener(
        'selectionchange',
        onCrossRootSelectionChange
      );

      const runtimeDecorateTextLeaf = createPlateRuntimeDecorateTextLeaf(
        editor,
        root
      );
      const hasAnyDecoProp = propsRef.current.decorations !== undefined;
      const combinedDecorateTextLeaf: NonNullable<
        DOMSpec['decorateTextLeaf']
      > = (leaf, path) => {
        if (externalTextRuntime.hasEntryAtLeafPath(path)) {
          return [];
        }
        const markSpans =
          compiledDecorationsRef.current.markSpansByLeafPath.get(
            path.join(',')
          );
        const baseDeco = propsRef.current.domSpec?.decorateTextLeaf;
        const inherited = baseDeco
          ? baseDeco(leaf, path)
          : runtimeDecorateTextLeaf
            ? runtimeDecorateTextLeaf(leaf, path)
            : undefined;
        if (!markSpans || markSpans.length === 0) {
          return inherited ?? [];
        }
        if (!inherited || inherited.length === 0) {
          return markSpans;
        }
        return [...inherited, ...markSpans];
      };
      const liveDomSpecBase: DOMSpec = {
        ...propsRef.current.domSpec,
        ...((hasStaticRenderElement || hasStaticRegistryComponent) &&
        !propsRef.current.domSpec?.element
          ? {
              element: (elNode, path) =>
                probeRegistryStaticElementSpec(elNode, path, editor) ??
                resolveRenderElementStaticSpec(
                  elNode,
                  path,
                  propsRef.current.renderElement,
                  editor
                ) ??
                editor.kit.domElementSpecs.get(elNode.type)?.(elNode, path) ?? {
                  tag: editor.kit.schema.isInline(elNode.type) ? 'span' : 'div',
                },
            }
          : {}),
        ...(hasCustomLeafRenderer
          ? {
              leaf: (marks, text, path) => {
                const baseLeaf = propsRef.current.domSpec?.leaf;
                const curRenderLeaf = propsRef.current.renderLeaf;
                const curRenderText = propsRef.current.renderText;
                const fromReact =
                  curRenderLeaf || curRenderText
                    ? extractLeafSpecFromRenderers(
                        text,
                        path,
                        curRenderLeaf,
                        curRenderText
                      )
                    : {};
                return baseLeaf
                  ? mergeLeafSpecs(baseLeaf(marks, text, path), fromReact)
                  : fromReact;
              },
            }
          : {}),
      };
      // Lazy getter keeps reconciler fast-lane active when no mark spans or
      // custom leaf decorators are active, while allowing dynamic inactive
      // selection spans to paint on demand without remounting.
      Object.defineProperty(liveDomSpecBase, 'decorateTextLeaf', {
        configurable: true,
        enumerable: true,
        get: () => {
          if (
            hasAnyDecoProp ||
            compiledDecorationsRef.current.markSpansByLeafPath.size > 0 ||
            Boolean(propsRef.current.domSpec?.decorateTextLeaf) ||
            Boolean(runtimeDecorateTextLeaf)
          ) {
            return combinedDecorateTextLeaf;
          }
          return undefined;
        },
      });
      const liveDomSpec: DOMSpec | undefined = liveDomSpecBase;

      const foreignSurfaces = createForeignSurfaceRegistry();
      const detachExternalText = externalTextRuntime.attach(
        el,
        foreignSurfaces
      );
      externalTextRuntime.setReadOnly(effectiveReadOnlyRef.current);
      externalTextRuntime.setRuntimeDecorationReader(
        createExternalRuntimeDecorationReader(editor, root)
      );
      externalTextRuntime.setDecorations(
        compiledDecorationsRef.current.externalDecorationsByLeafPath
      );

      const unregisterDecoMarker =
        propsRef.current.decorations !== undefined
          ? registerViewDecorationMarker(editor)
          : null;

      const isScrollableOverflow = (ov: string | undefined): boolean =>
        ov === 'auto' || ov === 'scroll' || ov === 'overlay';
      const findNearestScrollAncestor = (): HTMLElement | undefined => {
        const win = el.ownerDocument.defaultView;
        if (!win?.getComputedStyle) return undefined;
        let cur: HTMLElement | null = el.parentElement;
        while (
          cur &&
          cur !== el.ownerDocument.body &&
          cur !== el.ownerDocument.documentElement
        ) {
          if (isScrollableOverflow(win.getComputedStyle(cur).overflowY)) {
            return cur;
          }
          cur = cur.parentElement;
        }
        return undefined;
      };
      const computedOvY =
        el.ownerDocument.defaultView?.getComputedStyle?.(el)?.overflowY;
      const propScrollContainer = propsRef.current.scrollContainer;
      const nearestScrollAncestor =
        propScrollContainer === undefined
          ? findNearestScrollAncestor()
          : undefined;
      const isElScrollable =
        isScrollableOverflow(computedOvY) &&
        (el.scrollHeight > el.clientHeight || !nearestScrollAncestor);
      const resolvedScrollContainer =
        propScrollContainer !== undefined
          ? propScrollContainer
          : isElScrollable
            ? el
            : effectiveVirtualize
              ? nearestScrollAncestor
              : undefined;

      if (
        preservedActivityHolesRef.current.editor === editor &&
        preservedActivityHolesRef.current.root === root &&
        reviveEditorView(editor)
      ) {
        const controls = EDITOR_INTERNALS.get(editor);
        const editorRo = controls?.isReadOnly
          ? controls.isReadOnly(ownDomHostPortRef.current ?? undefined)
          : editor.read.readOnly() || editor.read.view.isReadOnly();
        effectiveReadOnlyRef.current = Boolean(
          propsRef.current.readOnly ||
          ((editorRo || editor.read.view.isViewing()) &&
            !isPreviewOnlyRef.current)
        );
        bumpRender((v) => v + 1);
      }

      let mountScrollContainer: HTMLElement | null | undefined;
      if (isPagedVirtualized) {
        detachedPagedScrollerRef.current ??=
          el.ownerDocument.createElement('div');
        mountScrollContainer = detachedPagedScrollerRef.current;
      } else {
        mountScrollContainer = resolvedScrollContainer;
      }

      const handle = mountEditor(el, editor, {
        ...propsRef.current,
        adopt: true,
        decorations:
          typeof propsRef.current.decorations === 'function'
            ? propsRef.current.decorations
            : undefined,
        domSpec: liveDomSpec,
        foreignSurfaces,
        ...(isPagedVirtualized ? { overscan: 0, viewportHeightPx: 1 } : {}),
        placeholder: hasLivePlaceholderUi()
          ? undefined
          : propsRef.current.placeholder,
        readOnly: effectiveReadOnlyRef.current,
        root,
        scrollContainer: mountScrollContainer,
        virtualize: effectiveVirtualize,
        widgetHooks: {
          hasWidgetComponent: (nodeEl) =>
            Boolean(
              propsRef.current.renderElement ||
              hasLivePlaceholderUi() ||
              (propsRef.current.renderVoid &&
                editor.kit.schema.isVoid(nodeEl.type)) ||
              compiledDecorationsRef.current.decoratedBlockIndices.size > 0 ||
              getLiveWidgetMap().has(nodeEl.type) ||
              (propsRef.current.renderUnknownElement &&
                isUnknownPreservedElement(editor, nodeEl)) ||
              isValidReactComponent(editor.kit.components?.get(nodeEl.type))
            ),
          hasWidgets: () =>
            getLiveWidgetMap().size > 0 ||
            Boolean(editor.kit.components?.size) ||
            Boolean(propsRef.current.renderElement) ||
            hasLivePlaceholderUi() ||
            Boolean(propsRef.current.renderVoid) ||
            Boolean(propsRef.current.renderUnknownElement) ||
            compiledDecorationsRef.current.decoratedBlockIndices.size > 0 ||
            collectNodeWrapperDescriptors(editor, 'wrapNode').length > 0 ||
            collectNodeWrapperDescriptors(editor, 'wrapNodeChildren').length >
              0,
          isWidgetElement: (nodeEl, path) => {
            const resolvedPath = path ?? [0];
            if (
              shouldSkipTableChildWidgetHole(
                editor,
                nodeEl,
                resolvedPath,
                root,
                getLiveWidgetMap().has('table') ||
                  Boolean(propsRef.current.renderElement)
              )
            ) {
              return false;
            }
            if (
              getLiveWidgetMap().has(nodeEl.type) ||
              (hasLivePlaceholderUi() &&
                resolvedPath.length === 1 &&
                resolvedPath[0] === 0 &&
                isSingleEmptyDefaultBlock(editor, root) &&
                !nodeEl.children.some(isElementNode)) ||
              (propsRef.current.renderVoid &&
                editor.kit.schema.isVoid(nodeEl.type)) ||
              (propsRef.current.renderUnknownElement &&
                isUnknownPreservedElement(editor, nodeEl)) ||
              (resolvedPath.length === 1 &&
                compiledDecorationsRef.current.decoratedBlockIndices.has(
                  resolvedPath[0]
                )) ||
              hasMatchingNodeWrapper(editor, nodeEl, resolvedPath)
            ) {
              return true;
            }
            const regComp = editor.kit.components?.get(nodeEl.type);
            if (
              !TABLE_INLINE_CHILD_TYPES.has(nodeEl.type) &&
              !editor.kit.schema.isVoid(nodeEl.type) &&
              isValidReactComponent(regComp) &&
              typeof (regComp as { readonly domSpec?: unknown }).domSpec !==
                'function' &&
              canProbeRenderElementPurely(regComp as any)
            ) {
              return (
                extractStaticElementSpec(
                  nodeEl,
                  resolvedPath,
                  regComp as (props: any) => React.ReactNode,
                  editor
                ) === null
              );
            }
            const curRenderEl = propsRef.current.renderElement;
            if (!curRenderEl) return false;
            if (propsRef.current.domSpec?.element) return true;
            return (
              resolveRenderElementStaticSpec(
                nodeEl,
                resolvedPath,
                curRenderEl,
                editor
              ) === null
            );
          },
          onHoleAdded: (hole) => {
            handleHole(hole, false);
          },
          onHoleRemoved: (key) => {
            activatedKeysRef.current.delete(key);
            clearedPendingRef.current.delete(key);
            preRenderedHolesRef.current.holes.delete(key);
            setPortalState((prev) => {
              const c =
                prev.activatedLru.get(key) ?? prev.map.get(key)?.container;
              if (c) unobserveEl(c);
              if (!prev.activatedLru.has(key)) return prev;
              const next = new Map(prev.activatedLru);
              next.delete(key);
              return { ...prev, activatedLru: next };
            });
          },
          onHoleUpdated: (hole) => {
            handleHole(hole, true);
          },
          onSyncHoles: (nextHoles) => {
            for (const hole of nextHoles.values()) {
              adoptPreRenderedHole(hole);
              syncWidgetHostAttrs(hole);
            }
            const snapshot = new Map(nextHoles);
            latestSyncedHolesRef.current = { editor, map: snapshot };
            syncPortalReadyAttr(el, snapshot, getLiveWidgetMap());
            stripRedundantSpacerContentEditable(
              el,
              effectiveReadOnlyRef.current
            );
            setPortalState((prevState) => {
              const prev =
                prevState.editor === editor ? prevState.map : EMPTY_HOLES;
              const merged = new Map<NodeKey, WidgetHoleInfo>();
              let changed =
                prevState.editor !== editor || prev.size !== nextHoles.size;
              for (const [k, v] of nextHoles) {
                const p = prev.get(k);
                if (p && sameHole(p, v)) merged.set(k, p);
                else {
                  changed = true;
                  merged.set(k, v);
                }
              }
              return changed
                ? { ...prevState, editor, map: merged }
                : prevState;
            });
          },
          renderWidgetStatic: (node, childrenHtml) =>
            renderStaticWidget(getLiveWidgetMap(), node, childrenHtml),
          widgetTypes: () => {
            if (
              propsRef.current.renderElement ||
              (!propsRef.current.domSpec?.element &&
                hasPureStaticRegistryComponent(editor.kit)) ||
              hasLivePlaceholderUi() ||
              propsRef.current.renderVoid ||
              propsRef.current.renderUnknownElement ||
              compiledDecorationsRef.current.decoratedBlockIndices.size > 0 ||
              collectNodeWrapperDescriptors(editor, 'wrapNode').length > 0 ||
              collectNodeWrapperDescriptors(editor, 'wrapNodeChildren').length >
                0
            ) {
              return undefined;
            }
            getLiveWidgetMap();
            return cachedLiveTypes;
          },
        },
      });
      syncPortalReadyAttr(
        el,
        latestSyncedHolesRef.current.editor === editor
          ? latestSyncedHolesRef.current.map
          : EMPTY_HOLES,
        getLiveWidgetMap()
      );
      stripRedundantSpacerContentEditable(el, effectiveReadOnlyRef.current);
      if (preservedPageGapsRef.current) {
        const gaps = preservedPageGapsRef.current;
        preservedPageGapsRef.current = null;
        for (const child of Array.from(el.children)) {
          if (!(child instanceof HTMLElement)) continue;
          const k =
            child.getAttribute('data-editor-node-key') ??
            child.getAttribute('data-widget-key') ??
            child.getAttribute('data-node-key');
          const gap = k ? gaps.get(k) : undefined;
          if (gap !== undefined) {
            child.setAttribute('data-editor-page-gap', gap);
          }
        }
      }
      if (
        preRenderedHolesRef.current.editor === editor &&
        preRenderedHolesRef.current.root === root
      ) {
        preRenderedHolesRef.current.holes.clear();
      }
      if (
        preservedActivityHolesRef.current.editor === editor &&
        preservedActivityHolesRef.current.root === root
      ) {
        preservedActivityHolesRef.current.holes.clear();
      }
      // Register compositionend in bubble phase after mountEditor so dom/input.ts commits composition first
      el.addEventListener('compositionend', onDecoCompositionEnd, false);

      const activateLazyWidgetsAtSelection = () => {
        const sel = editor.read.selection();
        if (!sel || sel.kind !== 'text' || sel.root !== root) return;
        const liveMap = getLiveWidgetMap();
        const holes = liveMap.size > 0 ? handle.getActiveHoles?.() : undefined;
        if (!holes || holes.size === 0) return;
        const checkPath = (p: readonly number[]) => {
          for (let len = 1; len <= p.length; len += 1) {
            const node = editor.read.node(p.slice(0, len), root);
            if (
              !node ||
              !isElementNode(node) ||
              !isLazyWidget(liveMap.get(node.type))
            ) {
              continue;
            }
            const key = editor.read.key(node, root);
            if (key === null) continue;
            const hole = holes.get(key);
            if (hole) activateLazyKey(key, hole.container);
          }
        };
        checkPath(sel.anchor.path);
        if (sel.focus !== sel.anchor) checkPath(sel.focus.path);
      };

      type OmittedChildCandidate = {
        readonly childKey: NodeKey;
        readonly childPath: Path;
        readonly parentPath: Path;
        readonly parentType: string;
      };
      const reportedOmittedChildren = new Set<NodeKey>();
      const pendingContractProbes: Path[] = [];
      const activeContractCancels = new Set<() => void>();
      let firstLookCancel: (() => void) | null = null;
      let contractDisposed = false;

      const scheduleFrameThenMacrotask = (fn: () => void): (() => void) => {
        let rafId: number | null = null;
        let timerId: ReturnType<typeof setTimeout> | null = null;
        let cancelled = false;
        const cancel = () => {
          cancelled = true;
          if (rafId !== null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(rafId);
            rafId = null;
          }
          if (timerId !== null) {
            clearTimeout(timerId);
            timerId = null;
          }
          activeContractCancels.delete(cancel);
        };
        activeContractCancels.add(cancel);
        const runMacrotask = () => {
          rafId = null;
          if (cancelled || contractDisposed) return;
          timerId = setTimeout(() => {
            timerId = null;
            activeContractCancels.delete(cancel);
            if (!cancelled && !contractDisposed) fn();
          }, 0);
        };
        if (typeof requestAnimationFrame === 'function') {
          rafId = requestAnimationFrame(runMacrotask);
        } else {
          runMacrotask();
        }
        return cancel;
      };

      const isPathInHiddenBoundary = (
        path: Path,
        entry: HiddenBoundaryEntry
      ): boolean => {
        if (path.length < entry.fromPath.length) return false;
        const prefix = path.slice(0, entry.fromPath.length);
        return (
          pathCompare(prefix, entry.fromPath) >= 0 &&
          pathCompare(prefix, entry.toPath) <= 0
        );
      };

      const findHiddenBoundaryForPath = (
        path: Path
      ): HiddenBoundaryEntry | null => {
        if (hiddenBoundaryRegistry.entries.size === 0) return null;
        for (const entry of hiddenBoundaryRegistry.entries.values()) {
          if (isPathInHiddenBoundary(path, entry)) return entry;
        }
        return null;
      };

      const findOmittedChildCandidate = (
        probePath: Path
      ): OmittedChildCandidate | null => {
        if (
          typeof propsRef.current.renderElement !== 'function' ||
          probePath.length < 2
        ) {
          return null;
        }
        if (findHiddenBoundaryForPath(probePath)) return null;
        const holes = handle.getActiveHoles?.();
        if (!holes || holes.size === 0) return null;
        const liveMap = getLiveWidgetMap();
        for (let depth = 1; depth < probePath.length; depth += 1) {
          const parentPath = probePath.slice(0, depth);
          const childPath = probePath.slice(0, depth + 1);
          const parentNode = editor.read.node(parentPath, root);
          const childNode = editor.read.node(childPath, root);
          if (!parentNode || !isElementNode(parentNode) || !childNode) {
            return null;
          }
          if (
            editor.kit.schema.isVoid(parentNode.type) ||
            parentNode.type === 'table' ||
            parentNode.type === 'table-row' ||
            parentNode.type === 'tr' ||
            parentNode.type === 'tableRow' ||
            liveMap.has(parentNode.type) ||
            (propsRef.current.renderUnknownElement &&
              isUnknownPreservedElement(editor, parentNode))
          ) {
            continue;
          }
          const blockDeco =
            depth === 1
              ? compiledDecorationsRef.current.blockBundles.get(parentPath[0])
              : undefined;
          if (blockDeco && (blockDeco.fold || blockDeco.hasInline)) continue;
          const parentKey = editor.read.key(parentNode, root);
          if (parentKey === null) continue;
          if (externalTextRuntime.hasEntry(parentKey)) continue;
          const hole = holes.get(parentKey);
          if (!hole?.contentDOM) continue;
          if (!isContentDOMMounted(hole.contentDOM)) {
            const childKey = editor.read.key(childNode, root);
            if (childKey === null) return null;
            return {
              childKey,
              childPath,
              parentPath,
              parentType: parentNode.type,
            };
          }
        }
        return null;
      };

      const reportOmittedChild = (candidate: OmittedChildCandidate) => {
        const message = `Editor render-element selection-export check failed: renderElement for "${candidate.parentType}" at ${candidate.parentPath.join('.')} omitted editable child ${candidate.childPath.join('.')} without a DOM coverage boundary. Render children or register a DOMCoverage boundary.`;
        const err = new Error(message);
        const reportFn = (
          globalThis as { readonly reportError?: (e: unknown) => void }
        ).reportError;
        if (typeof reportFn === 'function') {
          try {
            reportFn(err);
            return;
          } catch {
            // fall through to console.error
          }
        }
        globalThis.console?.error(err);
      };

      const runFirstRenderContractLook = () => {
        firstLookCancel = null;
        if (contractDisposed || isComposingRef.current) return;
        const probes = pendingContractProbes.splice(0);
        const remembered: Array<{
          readonly candidate: OmittedChildCandidate;
          readonly probePath: Path;
        }> = [];
        const seenChildKeys = new Set<NodeKey>();
        for (const probePath of probes) {
          const candidate = findOmittedChildCandidate(probePath);
          if (
            !candidate ||
            reportedOmittedChildren.has(candidate.childKey) ||
            seenChildKeys.has(candidate.childKey)
          ) {
            continue;
          }
          seenChildKeys.add(candidate.childKey);
          remembered.push({ candidate, probePath });
        }
        if (remembered.length === 0) return;
        scheduleFrameThenMacrotask(() => {
          if (contractDisposed || isComposingRef.current) return;
          for (const { candidate, probePath } of remembered) {
            if (reportedOmittedChildren.has(candidate.childKey)) continue;
            const latest = findOmittedChildCandidate(probePath);
            if (!latest || latest.childKey !== candidate.childKey) continue;
            reportedOmittedChildren.add(latest.childKey);
            reportOmittedChild(latest);
          }
        });
      };

      const nominateRenderContractSelection = () => {
        if (typeof propsRef.current.renderElement !== 'function') return;
        const sel = editor.read.selection();
        if (!sel || sel.kind !== 'text') return;
        const selRoot = sel.root === 'main' ? undefined : sel.root;
        const viewRoot = root === 'main' ? undefined : root;
        if (selRoot !== viewRoot) return;
        const endpoints: Path[] = [sel.anchor.path];
        if (!pathEquals(sel.anchor.path, sel.focus.path)) {
          endpoints.push(sel.focus.path);
        }
        let added = false;
        for (const ep of endpoints) {
          if (ep.length >= 2) {
            pendingContractProbes.push(ep);
            added = true;
          }
        }
        if (added && !firstLookCancel) {
          firstLookCancel = scheduleFrameThenMacrotask(
            runFirstRenderContractLook
          );
        }
      };

      const collectOrderedLeaves = (): Array<{
        readonly length: number;
        readonly path: Path;
        readonly text: string;
      }> => {
        const out: Array<{
          readonly length: number;
          readonly path: Path;
          readonly text: string;
        }> = [];
        const walk = (nodes: readonly Descendant[], prefix: Path) => {
          for (let i = 0; i < nodes.length; i += 1) {
            const ch = nodes[i];
            const p = [...prefix, i];
            if (isTextNode(ch)) {
              out.push({ length: ch.text.length, path: p, text: ch.text });
            } else if (isElementNode(ch)) {
              walk(ch.children, p);
            }
          }
        };
        walk(editor.read.children(normViewRoot), []);
        return out;
      };

      const resolveMountedPointDOM = (
        pt: Point
      ): readonly [Node, number] | null => {
        if (findHiddenBoundaryForPath(pt.path)) return null;
        const domHost = editor.getPort(DOMHostPort);
        const raw = (domHost?.resolveDOMPoint?.(pt) ?? null) as
          | readonly [Node, number]
          | { readonly node: Node; readonly offset: number }
          | null;
        let node: Node | null = null;
        let offset = 0;
        if (Array.isArray(raw) && raw.length >= 2) {
          [node, offset] = raw;
        } else if (
          raw &&
          typeof raw === 'object' &&
          'node' in raw &&
          'offset' in raw
        ) {
          ({ node, offset } = raw);
        }
        if (!node || !node.isConnected || !el.contains(node)) {
          const slotView = {
            getBlockElement: (idx: number) => handle.getBlockElement(idx),
          } as unknown as MountedBlockSlotView;
          const fallback = toDOMPoint(slotView, pt, null, (idx) =>
            editor.read.blockAt(idx, normViewRoot)
          );
          if (!fallback) return null;
          [node, offset] = fallback;
        }
        if (!node.isConnected || !el.contains(node)) return null;
        const hostEl =
          node.nodeType === 1 ? (node as HTMLElement) : node.parentElement;
        if (hostEl?.closest('[data-editor-hidden-slot="true"]')) return null;
        return [node, offset];
      };

      const isPointMountedInView = (pt: Point): boolean =>
        resolveMountedPointDOM(pt) !== null;

      const hasUnmountedBlocksBetween = (
        anchor: Point,
        focus: Point
      ): boolean => {
        const aIdx = anchor.path[0] ?? 0;
        const fIdx = focus.path[0] ?? 0;
        const lo = Math.min(aIdx, fIdx);
        const hi = Math.max(aIdx, fIdx);
        for (let i = lo; i <= hi; i += 1) {
          if (!handle.getBlockElement(i)) return true;
        }
        return false;
      };

      pagedWidgetPinsRef.current.clear();
      if (isPagedVirtualized) {
        el.removeAttribute('data-editor-virtualized');
        el.setAttribute('data-editor-paged-virtualized', 'true');
        const initialPlan = paginationBridgeRef.current?.pagedViewportPlan;
        if (initialPlan) {
          for (const idx of initialPlan.indexes) {
            handle.pinBlock?.(idx, 'widget');
            pagedWidgetPinsRef.current.add(idx);
          }
          paginationBridgeRef.current?.notifyMountedBlocksChanged();
        }
      } else {
        el.removeAttribute('data-editor-paged-virtualized');
      }

      const pinHandle = handle as MountedEditorHandle & {
        readonly clearPins?: (reason: 'composition' | 'selection') => void;
        readonly pinBlock?: (
          index: number,
          reason: 'composition' | 'selection'
        ) => void;
        readonly slotView?: {
          readonly clearPins?: (reason: 'composition' | 'selection') => void;
          readonly pinBlock?: (
            index: number,
            reason: 'composition' | 'selection'
          ) => void;
          readonly unpinBlock?: (
            index: number,
            reason: 'composition' | 'selection'
          ) => void;
        };
        readonly unpinBlock?: (
          index: number,
          reason: 'composition' | 'selection'
        ) => void;
      };
      const pinnedSelectionIndices = new Set<number>();
      const syncSelectionPins = (nextIndices: readonly number[]) => {
        const pinFn = pinHandle.slotView?.pinBlock ?? pinHandle.pinBlock;
        const unpinFn = pinHandle.slotView?.unpinBlock ?? pinHandle.unpinBlock;
        const nextSet = new Set(nextIndices);
        for (const prev of pinnedSelectionIndices) {
          if (!nextSet.has(prev)) {
            unpinFn?.(prev, 'selection');
            pinnedSelectionIndices.delete(prev);
          }
        }
        for (const idx of nextSet) {
          if (!pinnedSelectionIndices.has(idx)) {
            pinFn?.(idx, 'selection');
            pinnedSelectionIndices.add(idx);
          }
        }
      };

      let projectedUnmountedSel: {
        readonly anchorNode: Node | null;
        readonly anchorOffset: number;
        readonly focusNode: Node | null;
        readonly focusOffset: number;
        readonly modelAnchor: Point;
        readonly modelFocus: Point;
        readonly viewportBacked?: boolean;
      } | null = null;
      let activeTouchPointer = false;
      let recentTouchEndUntil = 0;
      let activeNonShiftPointer = false;
      let activeShiftDrag: {
        readonly anchor: Point;
        moved: boolean;
        readonly startX: number;
        readonly startY: number;
      } | null = null;
      let activeVirtualPointerDrag: {
        readonly anchor: Point;
        enteredViewportBacked: boolean;
        readonly startX: number;
        readonly startY: number;
      } | null = null;
      let forceViewportBackedMode = false;
      let preferPinnedNativeForSelection = false;
      let virtualShiftPreferredX: number | null = null;

      const findVisibleEdgeDOMPoint = (
        towardStart: boolean,
        sameBlockIdx: number | null,
        mountedNode: Node
      ): readonly [Node, number] | null => {
        let searchRoot: HTMLElement = el;
        if (sameBlockIdx !== null) {
          const mountedEl =
            mountedNode.nodeType === 1
              ? (mountedNode as HTMLElement)
              : mountedNode.parentElement;
          const sliceHost = mountedEl?.closest<HTMLElement>(
            '[data-editor-content-slice]'
          );
          if (sliceHost && el.contains(sliceHost)) {
            searchRoot = sliceHost;
          }
        }
        const doc = el.ownerDocument;
        const walker = doc.createTreeWalker(searchRoot, NodeFilter.SHOW_TEXT);
        let first: globalThis.Text | null = null;
        let last: globalThis.Text | null = null;
        let cur = walker.nextNode();
        while (cur) {
          const tn = cur as globalThis.Text;
          const p = tn.parentElement;
          if (
            p &&
            !p.closest('[data-editor-dom-coverage-boundary]') &&
            !p.closest('[data-editor-hidden-slot="true"]') &&
            !p.closest('[data-foreign-surface]') &&
            !p.closest('[contenteditable="false"]')
          ) {
            if (!first) first = tn;
            last = tn;
          }
          cur = walker.nextNode();
        }
        if (towardStart && first) return [first, 0];
        if (!towardStart && last) return [last, last.data.length];
        return null;
      };

      const clearViewportBackedSelectionState = () => {
        if (el.hasAttribute('data-editor-viewport-selection')) {
          el.removeAttribute('data-editor-viewport-selection');
        }
        const curVs = readProjectedViewSelection(editor);
        if (curVs?.viewportBacked) {
          const vsRoot =
            curVs.anchor.point.root === 'main'
              ? undefined
              : curVs.anchor.point.root;
          if (vsRoot === normViewRoot) {
            writeProjectedViewSelection(editor, null);
          }
        }
      };

      const applyNativeDomSelection = (
        anchorDom: readonly [Node, number],
        focusDom: readonly [Node, number],
        backward: boolean
      ): globalThis.Selection | null => {
        const domSel = getDocumentSelection(el.ownerDocument);
        if (!domSel) return null;
        suppressProjectedSelChange = true;
        try {
          writeDOMSelectionPoints(
            domSel,
            anchorDom[0],
            anchorDom[1],
            focusDom[0],
            focusDom[1],
            { backward, doc: el.ownerDocument }
          );
        } finally {
          suppressProjectedSelChange = false;
        }
        return domSel;
      };

      const resolveMainOwnerBlockIndex = (childRoot: string): number | null => {
        let curRoot = childRoot;
        const seen = new Set<string>();
        while (curRoot && curRoot !== 'main' && !seen.has(curRoot)) {
          seen.add(curRoot);
          const owner = findChildRootOwnerInEditor(editor, curRoot);
          if (!owner || owner.ownerPath.length === 0) return null;
          if (owner.ownerRoot === 'main') return owner.ownerPath[0] ?? null;
          curRoot = owner.ownerRoot;
        }
        return null;
      };

      const projectVisibleSelectionForUnmounted = () => {
        const sel = editor.read.selection();
        const selRoot =
          sel && 'root' in sel && typeof sel.root === 'string'
            ? sel.root === 'main'
              ? undefined
              : sel.root
            : undefined;
        if (normViewRoot === undefined && selRoot !== undefined) {
          const ownerBlockIdx = resolveMainOwnerBlockIndex(selRoot);
          syncSelectionPins(ownerBlockIdx !== null ? [ownerBlockIdx] : []);
          forceViewportBackedMode = false;
          preferPinnedNativeForSelection = false;
          projectedUnmountedSel = null;
          clearViewportBackedSelectionState();
          return;
        }
        if (!sel || sel.kind !== 'text') {
          syncSelectionPins([]);
          forceViewportBackedMode = false;
          preferPinnedNativeForSelection = false;
          projectedUnmountedSel = null;
          clearViewportBackedSelectionState();
          return;
        }
        if (selRoot !== normViewRoot) {
          syncSelectionPins([]);
          forceViewportBackedMode = false;
          preferPinnedNativeForSelection = false;
          projectedUnmountedSel = null;
          clearViewportBackedSelectionState();
          return;
        }
        if (
          externalTextRuntime.hasEntryAtLeafPath(sel.anchor.path) ||
          externalTextRuntime.hasEntryAtLeafPath(sel.focus.path)
        ) {
          syncSelectionPins([]);
          forceViewportBackedMode = false;
          preferPinnedNativeForSelection = false;
          projectedUnmountedSel = null;
          clearViewportBackedSelectionState();
          return;
        }
        const isVirtualizedEditable =
          el.getAttribute('data-editor-virtualized') === 'true' ||
          el.getAttribute('data-editor-paged-virtualized') === 'true';

        if (isVirtualizedEditable) {
          const totalBlocks = editor.read.blockCount(normViewRoot);
          const anchorIdx = sel.anchor.path[0] ?? 0;
          const focusIdx = sel.focus.path[0] ?? 0;
          const isCollapsed =
            pathEquals(sel.anchor.path, sel.focus.path) &&
            sel.anchor.offset === sel.focus.offset;
          if (isCollapsed) {
            syncSelectionPins([]);
            forceViewportBackedMode = false;
            preferPinnedNativeForSelection = false;
            const wasViewportBacked =
              el.getAttribute('data-editor-viewport-selection') ===
                'viewport-backed' ||
              Boolean(readProjectedViewSelection(editor)?.viewportBacked);
            clearViewportBackedSelectionState();
            const collapsedDom = resolveMountedPointDOM(sel.anchor);
            if (
              wasViewportBacked &&
              collapsedDom &&
              el.ownerDocument.activeElement === el
            ) {
              applyNativeDomSelection(collapsedDom, collapsedDom, false);
            }
            projectedUnmountedSel = null;
            return;
          }

          const lastOrigin = editor.lastCommit()?.meta?.origin ?? '';
          const unmountedBetween = hasUnmountedBlocksBetween(
            sel.anchor,
            sel.focus
          );
          const isSelectAll =
            lastOrigin === 'input:selectAll' ||
            (Math.min(anchorIdx, focusIdx) === 0 &&
              Math.max(anchorIdx, focusIdx) === totalBlocks - 1 &&
              unmountedBetween);
          const usePinnedNative =
            !forceViewportBackedMode &&
            !isSelectAll &&
            (totalBlocks < 1000 || preferPinnedNativeForSelection);

          if (usePinnedNative) {
            syncSelectionPins([anchorIdx, focusIdx]);
          } else {
            syncSelectionPins([]);
          }

          const anchorDom = resolveMountedPointDOM(sel.anchor);
          const focusDom = resolveMountedPointDOM(sel.focus);

          if (usePinnedNative && anchorDom && focusDom) {
            const wasViewportBacked =
              el.getAttribute('data-editor-viewport-selection') ===
                'viewport-backed' ||
              Boolean(readProjectedViewSelection(editor)?.viewportBacked);
            clearViewportBackedSelectionState();
            const domSel = getDocumentSelection(el.ownerDocument);
            const alreadyMatches = Boolean(
              domSel &&
              domSel.rangeCount > 0 &&
              domSel.anchorNode === anchorDom[0] &&
              domSel.anchorOffset === anchorDom[1] &&
              domSel.focusNode === focusDom[0] &&
              domSel.focusOffset === focusDom[1]
            );
            if (
              el.ownerDocument.activeElement === el &&
              (wasViewportBacked || (unmountedBetween && !alreadyMatches))
            ) {
              applyNativeDomSelection(
                anchorDom,
                focusDom,
                comparePoints(sel.anchor, sel.focus) > 0
              );
            }
            if (unmountedBetween) {
              const liveDomSel = getDocumentSelection(el.ownerDocument);
              projectedUnmountedSel = {
                anchorNode: liveDomSel?.anchorNode ?? anchorDom[0],
                anchorOffset: liveDomSel?.anchorOffset ?? anchorDom[1],
                focusNode: liveDomSel?.focusNode ?? focusDom[0],
                focusOffset: liveDomSel?.focusOffset ?? focusDom[1],
                modelAnchor: sel.anchor,
                modelFocus: sel.focus,
                viewportBacked: false,
              };
            } else {
              projectedUnmountedSel = null;
            }
            return;
          }

          if (
            anchorDom &&
            focusDom &&
            !unmountedBetween &&
            !isSelectAll &&
            !forceViewportBackedMode
          ) {
            const wasViewportBacked =
              el.getAttribute('data-editor-viewport-selection') ===
                'viewport-backed' ||
              Boolean(readProjectedViewSelection(editor)?.viewportBacked);
            clearViewportBackedSelectionState();
            if (wasViewportBacked && el.ownerDocument.activeElement === el) {
              applyNativeDomSelection(
                anchorDom,
                focusDom,
                comparePoints(sel.anchor, sel.focus) > 0
              );
            }
            projectedUnmountedSel = null;
            return;
          }

          syncSelectionPins([]);
          el.setAttribute('data-editor-viewport-selection', 'viewport-backed');
          const backward = comparePoints(sel.anchor, sel.focus) > 0;
          const anchorWithRoot: Point =
            normViewRoot !== undefined
              ? { ...sel.anchor, root: normViewRoot }
              : sel.anchor;
          const focusWithRoot: Point =
            normViewRoot !== undefined
              ? { ...sel.focus, root: normViewRoot }
              : sel.focus;
          clearNativeSelectionInEditable();
          writeProjectedViewSelection(editor, {
            anchor: { point: anchorWithRoot },
            focus: { point: focusWithRoot },
            segments: { backward },
            viewportBacked: true,
          });
          projectedUnmountedSel = {
            anchorNode: null,
            anchorOffset: 0,
            focusNode: null,
            focusOffset: 0,
            modelAnchor: sel.anchor,
            modelFocus: sel.focus,
            viewportBacked: true,
          };
          return;
        }

        const anchorDom = resolveMountedPointDOM(sel.anchor);
        const focusDom = resolveMountedPointDOM(sel.focus);

        if (anchorDom && focusDom) {
          const wasViewportBacked =
            el.getAttribute('data-editor-viewport-selection') ===
              'viewport-backed' ||
            Boolean(readProjectedViewSelection(editor)?.viewportBacked);
          clearViewportBackedSelectionState();
          if (wasViewportBacked && el.ownerDocument.activeElement === el) {
            applyNativeDomSelection(
              anchorDom,
              focusDom,
              comparePoints(sel.anchor, sel.focus) > 0
            );
          }
          let hasNonSkipHiddenBetween = false;
          if (
            hiddenBoundaryRegistry.entries.size > 0 &&
            (!pathEquals(sel.anchor.path, sel.focus.path) ||
              sel.anchor.offset !== sel.focus.offset)
          ) {
            const [lo, hi] =
              comparePoints(sel.anchor, sel.focus) <= 0
                ? [sel.anchor, sel.focus]
                : [sel.focus, sel.anchor];
            for (const entry of hiddenBoundaryRegistry.entries.values()) {
              if (entry.selectionPolicy === 'skip') continue;
              if (
                pathCompare(entry.fromPath, lo.path) > 0 &&
                pathCompare(entry.toPath, hi.path) < 0
              ) {
                hasNonSkipHiddenBetween = true;
                break;
              }
            }
          }
          if (!hasNonSkipHiddenBetween) {
            projectedUnmountedSel = null;
            return;
          }
          const anchorIsBefore = comparePoints(sel.anchor, sel.focus) < 0;
          const edgeDom = findVisibleEdgeDOMPoint(
            anchorIsBefore,
            sel.focus.path[0] ?? null,
            focusDom[0]
          );
          if (!edgeDom) {
            projectedUnmountedSel = null;
            return;
          }
          const domSel = applyNativeDomSelection(
            edgeDom,
            focusDom,
            !anchorIsBefore
          );
          if (!domSel) return;
          projectedUnmountedSel = {
            anchorNode: domSel.anchorNode ?? edgeDom[0],
            anchorOffset: domSel.anchorOffset,
            focusNode: domSel.focusNode ?? focusDom[0],
            focusOffset: domSel.focusOffset,
            modelAnchor: sel.anchor,
            modelFocus: sel.focus,
          };
          return;
        }

        const mountedDom = focusDom ?? anchorDom;
        if (!mountedDom) {
          projectedUnmountedSel = null;
          return;
        }
        const mountedPt = focusDom ? sel.focus : sel.anchor;
        const unmountedPt = focusDom ? sel.anchor : sel.focus;
        const unmountedIsBefore = comparePoints(unmountedPt, mountedPt) < 0;
        const sameBlockIdx =
          unmountedPt.path[0] === mountedPt.path[0] ? mountedPt.path[0] : null;
        const edgeDom = findVisibleEdgeDOMPoint(
          unmountedIsBefore,
          sameBlockIdx,
          mountedDom[0]
        );
        if (!edgeDom) {
          projectedUnmountedSel = null;
          return;
        }
        const domSel = getDocumentSelection(el.ownerDocument);
        if (!domSel) return;
        const projAnchor = focusDom ? edgeDom : mountedDom;
        const projFocus = focusDom ? mountedDom : edgeDom;
        suppressProjectedSelChange = true;
        try {
          writeDOMSelectionPoints(
            domSel,
            projAnchor[0],
            projAnchor[1],
            projFocus[0],
            projFocus[1],
            {
              backward: Boolean(focusDom) !== unmountedIsBefore,
              doc: el.ownerDocument,
            }
          );
          projectedUnmountedSel = {
            anchorNode: domSel.anchorNode ?? projAnchor[0],
            anchorOffset: domSel.anchorOffset,
            focusNode: domSel.focusNode ?? projFocus[0],
            focusOffset: domSel.focusOffset,
            modelAnchor: sel.anchor,
            modelFocus: sel.focus,
          };
        } finally {
          suppressProjectedSelChange = false;
        }
      };

      const resolveCoordsToModelPoint = (
        clientX: number,
        clientY: number
      ): Point | null => {
        const doc = el.ownerDocument as Document & {
          caretPositionFromPoint?: (
            cx: number,
            cy: number
          ) => { readonly offset: number; readonly offsetNode: Node } | null;
        };
        const probeAt = (
          x: number,
          y: number,
          hintIdx?: number
        ): Point | null => {
          let domNode: Node | null = null;
          let domOff = 0;
          const caretRangeFromPointFn = readLegacyCaretRangeFromPoint(doc);
          if (caretRangeFromPointFn) {
            const r = caretRangeFromPointFn.call(doc, x, y);
            if (r) {
              domNode = r.startContainer;
              domOff = r.startOffset;
            }
          } else if (typeof doc.caretPositionFromPoint === 'function') {
            const pos = doc.caretPositionFromPoint(x, y);
            if (pos) {
              domNode = pos.offsetNode;
              domOff = pos.offset;
            }
          }
          if (!domNode || !el.contains(domNode)) return null;
          if (!isEventOwnedByThisEditable(domNode)) return null;
          return fromDOMPoint(
            el,
            (idx) => editor.read.blockAt(idx, normViewRoot),
            domNode,
            domOff,
            hintIdx
          );
        };

        let targetBlockEl: (HTMLElement & { __edBlockIdx?: number }) | null =
          null;
        let bestDist = Infinity;
        for (const ch of el.children as unknown as Iterable<
          HTMLElement & { __edBlockIdx?: number }
        >) {
          if (typeof ch.__edBlockIdx !== 'number') continue;
          const rect = ch.getBoundingClientRect();
          if (rect.height === 0 && rect.width === 0) continue;
          if (clientY >= rect.top && clientY <= rect.bottom) {
            targetBlockEl = ch;
            bestDist = 0;
            break;
          }
          const dist =
            clientY < rect.top ? rect.top - clientY : clientY - rect.bottom;
          if (dist < bestDist) {
            bestDist = dist;
            targetBlockEl = ch;
          }
        }

        if (targetBlockEl && typeof targetBlockEl.__edBlockIdx === 'number') {
          const blockIdx = targetBlockEl.__edBlockIdx;
          const rects = collectBlockTextClientRects(targetBlockEl);
          if (rects.length > 0) {
            let bestLineY = rects[0].top + rects[0].height / 2;
            let bestLineDist = Math.abs(clientY - bestLineY);
            for (const r of rects) {
              const cy = r.top + r.height / 2;
              const d = Math.abs(clientY - cy);
              if (d < bestLineDist) {
                bestLineDist = d;
                bestLineY = cy;
              }
            }
            let lineLeft = Infinity;
            let lineRight = -Infinity;
            for (const r of rects) {
              const cy = r.top + r.height / 2;
              if (Math.abs(cy - bestLineY) <= 6) {
                if (r.left < lineLeft) lineLeft = r.left;
                if (r.right > lineRight) lineRight = r.right;
              }
            }
            if (Number.isFinite(lineLeft) && Number.isFinite(lineRight)) {
              if (clientX > lineLeft + 1 && clientX < lineRight - 1) {
                const rawPt = probeAt(clientX, clientY, blockIdx);
                if (rawPt && rawPt.path[0] === blockIdx) return rawPt;
              }
              if (clientX >= lineRight - 1) {
                const maxBottom = Math.max(...rects.map((r) => r.bottom));
                if (bestLineY >= maxBottom - 10) {
                  const blk = editor.read.blockAt(blockIdx, normViewRoot);
                  if (blk) {
                    const lastPt = isElementNode(blk)
                      ? findLastLeafPoint(blk.children, [blockIdx])
                      : { offset: blk.text.length, path: [blockIdx] };
                    if (lastPt) return lastPt;
                  }
                }
                const rightPt = probeAt(lineRight - 1, bestLineY, blockIdx);
                if (rightPt && rightPt.path[0] === blockIdx) return rightPt;
              }
              const clampedX = Math.max(
                lineLeft + 1,
                Math.min(clientX, lineRight - 1)
              );
              const linePt = probeAt(clampedX, bestLineY, blockIdx);
              if (linePt && linePt.path[0] === blockIdx) return linePt;
            }
          }
        }
        return probeAt(clientX, clientY);
      };

      const onUnmountedShiftMouseDown = (rawEv: Event) => {
        if (rawEv.defaultPrevented) return;
        const ev = rawEv as MouseEvent;
        if (ev.button !== 0 || !isEventOwnedByThisEditable(ev.target)) {
          return;
        }
        virtualShiftPreferredX = null;
        const isVirtualizedEditable =
          el.getAttribute('data-editor-virtualized') === 'true' ||
          el.getAttribute('data-editor-paged-virtualized') === 'true';

        if (!ev.shiftKey) {
          activeNonShiftPointer = true;
          activeShiftDrag = null;
          forceViewportBackedMode = false;
          preferPinnedNativeForSelection = false;
          if (
            isVirtualizedEditable &&
            !ev.altKey &&
            !ev.ctrlKey &&
            !ev.metaKey
          ) {
            const anchorPt = resolveCoordsToModelPoint(ev.clientX, ev.clientY);
            activeVirtualPointerDrag = anchorPt
              ? {
                  anchor: anchorPt,
                  enteredViewportBacked: false,
                  startX: ev.clientX,
                  startY: ev.clientY,
                }
              : null;
          } else {
            activeVirtualPointerDrag = null;
          }
          return;
        }
        if (ev.altKey || ev.ctrlKey || ev.metaKey) return;
        activeVirtualPointerDrag = null;
        const sel = editor.read.selection();
        if (!sel || sel.kind !== 'text') return;
        const selRoot =
          'root' in sel && typeof sel.root === 'string'
            ? sel.root === 'main'
              ? undefined
              : sel.root
            : undefined;
        if (selRoot !== normViewRoot) return;
        const clickedPt = resolveCoordsToModelPoint(ev.clientX, ev.clientY);
        if (!clickedPt) return;
        const anchorMounted = isPointMountedInView(sel.anchor);
        const unmountedBetween =
          isVirtualizedEditable &&
          hasUnmountedBlocksBetween(sel.anchor, clickedPt);
        if (anchorMounted && !unmountedBetween) return;
        // native-override: extend selection to clicked point across unmounted virtualized blocks via model
        ev.preventDefault();
        ev.stopImmediatePropagation();
        if (el.ownerDocument.activeElement !== el) {
          el.focus({ preventScroll: true });
        }
        activeShiftDrag = {
          anchor: sel.anchor,
          moved: false,
          startX: ev.clientX,
          startY: ev.clientY,
        };
        const totalBlocks = editor.read.blockCount(normViewRoot);
        if (isVirtualizedEditable) {
          forceViewportBackedMode = false;
          preferPinnedNativeForSelection = totalBlocks < 1000;
          if (preferPinnedNativeForSelection) {
            syncSelectionPins([
              sel.anchor.path[0] ?? 0,
              clickedPt.path[0] ?? 0,
            ]);
          }
        }
        editor.tx(
          (tx) => {
            tx.setSelection({
              anchor: sel.anchor,
              focus: clickedPt,
              kind: 'text',
              ...(normViewRoot !== undefined ? { root: normViewRoot } : {}),
            });
          },
          { origin: 'dom:shift-click', save: false }
        );
        projectVisibleSelectionForUnmounted();
      };

      const onShiftDragMouseMove = (rawEv: Event) => {
        const ev = rawEv as MouseEvent;
        if (activeShiftDrag) {
          if ((ev.buttons & 1) === 0) {
            activeShiftDrag = null;
            return;
          }
          if (
            !activeShiftDrag.moved &&
            Math.hypot(
              ev.clientX - activeShiftDrag.startX,
              ev.clientY - activeShiftDrag.startY
            ) < 4
          ) {
            return;
          }
          const nextPt = resolveCoordsToModelPoint(ev.clientX, ev.clientY);
          if (!nextPt) return;
          activeShiftDrag.moved = true;
          forceViewportBackedMode = true;
          preferPinnedNativeForSelection = false;
          // native-override: extend Shift+drag selection across unmounted virtualized blocks via model
          ev.preventDefault();
          const { anchor } = activeShiftDrag;
          editor.tx(
            (tx) => {
              tx.setSelection({
                anchor,
                focus: nextPt,
                kind: 'text',
                ...(normViewRoot !== undefined ? { root: normViewRoot } : {}),
              });
            },
            { origin: 'dom:shift-drag', save: false }
          );
          projectVisibleSelectionForUnmounted();
          return;
        }
        if (activeVirtualPointerDrag) {
          if ((ev.buttons & 1) === 0) {
            activeVirtualPointerDrag = null;
            return;
          }
          if (
            !activeVirtualPointerDrag.enteredViewportBacked &&
            Math.hypot(
              ev.clientX - activeVirtualPointerDrag.startX,
              ev.clientY - activeVirtualPointerDrag.startY
            ) < 4
          ) {
            return;
          }
          const nextPt = resolveCoordsToModelPoint(ev.clientX, ev.clientY);
          if (!nextPt) return;
          const { anchor } = activeVirtualPointerDrag;
          const needsViewportBacked =
            activeVirtualPointerDrag.enteredViewportBacked ||
            !isPointMountedInView(anchor) ||
            hasUnmountedBlocksBetween(anchor, nextPt);
          if (!needsViewportBacked) return;
          activeVirtualPointerDrag.enteredViewportBacked = true;
          forceViewportBackedMode = true;
          preferPinnedNativeForSelection = false;
          // native-override: update viewport-backed virtualized pointer drag selection in model
          ev.preventDefault();
          editor.tx(
            (tx) => {
              tx.setSelection({
                anchor,
                focus: nextPt,
                kind: 'text',
                ...(normViewRoot !== undefined ? { root: normViewRoot } : {}),
              });
            },
            { origin: 'dom:virtual-drag', save: false }
          );
          projectVisibleSelectionForUnmounted();
        }
      };

      const onShiftDragMouseUp = () => {
        activeNonShiftPointer = false;
        activeShiftDrag = null;
        activeVirtualPointerDrag = null;
      };

      const onUnmountedTouchPointerDown = (rawEv: Event) => {
        const ev = rawEv as PointerEvent;
        if (ev.pointerType === 'touch') activeTouchPointer = true;
        else recentTouchEndUntil = 0;
      };
      const onUnmountedTouchPointerEnd = (rawEv: Event) => {
        const ev = rawEv as PointerEvent;
        if (ev.pointerType === 'touch') {
          activeTouchPointer = false;
          recentTouchEndUntil = performance.now() + 150;
        }
      };

      let pendingMaterializeSel: {
        readonly anchor: Point;
        readonly expiresAt: number;
        readonly focus: Point;
      } | null = null;

      const tryApplyPendingMaterializeSelection = () => {
        if (!pendingMaterializeSel) return;
        if (performance.now() > pendingMaterializeSel.expiresAt) {
          pendingMaterializeSel = null;
          return;
        }
        const focusDom = resolveMountedPointDOM(pendingMaterializeSel.focus);
        if (!focusDom) return;
        const target = pendingMaterializeSel;
        pendingMaterializeSel = null;
        const curSel = editor.read.selection();
        const needsModelRestore =
          !curSel ||
          curSel.kind !== 'text' ||
          !pathEquals(curSel.anchor.path, target.anchor.path) ||
          curSel.anchor.offset !== target.anchor.offset ||
          !pathEquals(curSel.focus.path, target.focus.path) ||
          curSel.focus.offset !== target.focus.offset;
        if (needsModelRestore) {
          editor.tx(
            (tx) => {
              tx.setSelection({
                anchor: target.anchor,
                focus: target.focus,
                kind: 'text',
                ...(normViewRoot !== undefined ? { root: normViewRoot } : {}),
              });
            },
            { origin: 'dom:boundary-nav', save: false }
          );
        }
        const anchorDom = resolveMountedPointDOM(target.anchor);
        if (anchorDom) {
          const domSel = getDocumentSelection(el.ownerDocument);
          if (domSel) {
            suppressProjectedSelChange = true;
            try {
              writeDOMSelectionPoints(
                domSel,
                anchorDom[0],
                anchorDom[1],
                focusDom[0],
                focusDom[1],
                {
                  backward: comparePoints(target.anchor, target.focus) > 0,
                  doc: el.ownerDocument,
                }
              );
            } finally {
              suppressProjectedSelChange = false;
            }
          }
        }
        projectVisibleSelectionForUnmounted();
      };

      const unsubBoundaryRegistry = hiddenBoundaryRegistry.subscribe(() => {
        if (!contractDisposed) {
          queueMicrotask(() => {
            if (!contractDisposed) tryApplyPendingMaterializeSelection();
          });
        }
      });

      const isTouchWordRangeSelection = (
        domSel: globalThis.Selection | null
      ): boolean =>
        Boolean(
          (activeTouchPointer || performance.now() <= recentTouchEndUntil) &&
          domSel &&
          !domSel.isCollapsed &&
          domSel.anchorNode &&
          domSel.focusNode &&
          el.contains(domSel.anchorNode) &&
          el.contains(domSel.focusNode)
        );

      const shouldGuardProjectedSelection = (
        domSel: globalThis.Selection | null
      ): boolean => {
        if (suppressProjectedSelChange) return true;
        if (
          pendingMaterializeSel &&
          performance.now() <= pendingMaterializeSel.expiresAt
        ) {
          return true;
        }
        if (!projectedUnmountedSel) return false;
        const isTouchWordRange = isTouchWordRangeSelection(domSel);
        if (projectedUnmountedSel.viewportBacked) {
          if (!domSel || domSel.rangeCount === 0) return true;
          const isPointerCollapsing =
            (activeNonShiftPointer &&
              !activeVirtualPointerDrag?.enteredViewportBacked) ||
            isTouchWordRange;
          return !isPointerCollapsing;
        }
        if (!domSel || domSel.rangeCount === 0) {
          return activeTouchPointer;
        }
        if (
          domSel.anchorNode === projectedUnmountedSel.anchorNode &&
          domSel.anchorOffset === projectedUnmountedSel.anchorOffset &&
          domSel.focusNode === projectedUnmountedSel.focusNode &&
          domSel.focusOffset === projectedUnmountedSel.focusOffset
        ) {
          return true;
        }
        if (activeTouchPointer && !isTouchWordRange) {
          return true;
        }
        return false;
      };

      const onUnmountedSelectionGuard = (rawEv: Event) => {
        if (suppressProjectedSelChange) {
          rawEv.stopImmediatePropagation();
          return;
        }
        if (pendingMaterializeSel) {
          if (performance.now() <= pendingMaterializeSel.expiresAt) {
            if (!resolveMountedPointDOM(pendingMaterializeSel.focus)) {
              rawEv.stopImmediatePropagation();
              return;
            }
            tryApplyPendingMaterializeSelection();
            rawEv.stopImmediatePropagation();
            return;
          }
          pendingMaterializeSel = null;
        }
        if (!projectedUnmountedSel) return;
        const domSel = getDocumentSelection(el.ownerDocument);
        if (!domSel || domSel.rangeCount === 0) {
          if (activeTouchPointer || projectedUnmountedSel.viewportBacked) {
            rawEv.stopImmediatePropagation();
            return;
          }
          projectedUnmountedSel = null;
          return;
        }
        const selInEditable = Boolean(
          (domSel.anchorNode && el.contains(domSel.anchorNode)) ||
          (domSel.focusNode && el.contains(domSel.focusNode))
        );
        const isTouchWordRange = isTouchWordRangeSelection(domSel);
        const isNonShiftPointerCollapsing =
          (activeNonShiftPointer &&
            !activeVirtualPointerDrag?.enteredViewportBacked) ||
          activeTouchPointer ||
          isTouchWordRange;
        if (
          projectedUnmountedSel.viewportBacked &&
          !isNonShiftPointerCollapsing
        ) {
          if (selInEditable) {
            rawEv.stopImmediatePropagation();
            clearNativeSelectionInEditable();
          }
          return;
        }
        const sameProjected =
          !projectedUnmountedSel.viewportBacked &&
          domSel.anchorNode === projectedUnmountedSel.anchorNode &&
          domSel.anchorOffset === projectedUnmountedSel.anchorOffset &&
          domSel.focusNode === projectedUnmountedSel.focusNode &&
          domSel.focusOffset === projectedUnmountedSel.focusOffset;
        if (sameProjected) {
          rawEv.stopImmediatePropagation();
          return;
        }
        if (activeTouchPointer && !isTouchWordRange) {
          rawEv.stopImmediatePropagation();
          return;
        }
        projectedUnmountedSel = null;
        clearViewportBackedSelectionState();
      };

      const applyUnmountedTextEdit = (
        sel: { readonly anchor: Point; readonly focus: Point },
        kind: 'break' | 'delete' | 'insert',
        insertStr: string
      ) => {
        syncSelectionPins([]);
        forceViewportBackedMode = false;
        preferPinnedNativeForSelection = false;
        projectedUnmountedSel = null;
        clearViewportBackedSelectionState();
        const startPt =
          comparePoints(sel.anchor, sel.focus) <= 0 ? sel.anchor : sel.focus;
        editor.tx(
          (tx) => {
            tx.text.delete({ root: normViewRoot });
            const after = tx.selection();
            if (
              !after ||
              after.kind !== 'text' ||
              !pathEquals(after.anchor.path, after.focus.path) ||
              after.anchor.offset !== after.focus.offset
            ) {
              tx.setSelection({
                anchor: startPt,
                focus: startPt,
                kind: 'text',
                ...(normViewRoot !== undefined ? { root: normViewRoot } : {}),
              });
            }
            if (insertStr.length > 0) {
              tx.text.insert(insertStr, { root: normViewRoot });
            } else if (kind === 'break') {
              tx.nodes.split({ root: normViewRoot });
            }
          },
          {
            origin:
              kind === 'insert'
                ? 'input:insertText'
                : kind === 'break'
                  ? 'input:insertBreak'
                  : 'input:delete',
          }
        );
      };

      const onUnmountedBeforeInput = (rawEv: Event) => {
        if (
          rawEv.defaultPrevented ||
          effectiveReadOnlyRef.current ||
          isComposingRef.current ||
          !isEventOwnedByThisEditable(rawEv.target)
        ) {
          return;
        }
        const isVirtualizedEditable =
          el.getAttribute('data-editor-virtualized') === 'true' ||
          el.getAttribute('data-editor-paged-virtualized') === 'true';
        if (!projectedUnmountedSel && !isVirtualizedEditable) {
          return;
        }
        const sel = editor.read.selection();
        if (!sel || sel.kind !== 'text') {
          projectedUnmountedSel = null;
          clearViewportBackedSelectionState();
          return;
        }
        const selRoot =
          'root' in sel && typeof sel.root === 'string'
            ? sel.root === 'main'
              ? undefined
              : sel.root
            : undefined;
        const unmountedBetween =
          isVirtualizedEditable &&
          hasUnmountedBlocksBetween(sel.anchor, sel.focus);
        if (
          selRoot !== normViewRoot ||
          (isPointMountedInView(sel.anchor) &&
            isPointMountedInView(sel.focus) &&
            !unmountedBetween)
        ) {
          if (projectedUnmountedSel) {
            projectedUnmountedSel = null;
            clearViewportBackedSelectionState();
          }
          return;
        }
        const ev = rawEv as InputEvent;
        const { inputType } = ev;
        const isInsert = inputType === 'insertText';
        const isBreak =
          inputType === 'insertParagraph' || inputType === 'insertLineBreak';
        const isDelete =
          inputType === 'deleteContentBackward' ||
          inputType === 'deleteContentForward' ||
          inputType === 'deleteByCut';
        if (!isInsert && !isBreak && !isDelete) return;
        // native-override: apply text edit across unmounted virtualized selection through model transaction
        ev.preventDefault();
        ev.stopImmediatePropagation();
        const insertStr =
          isInsert && typeof ev.data === 'string' ? ev.data : '';
        applyUnmountedTextEdit(
          sel,
          isInsert ? 'insert' : isBreak ? 'break' : 'delete',
          insertStr
        );
      };

      const stepVirtualizedVerticalFocus = (
        curPt: Point,
        dir: 'down' | 'up',
        preferredX: number | null
      ): { readonly point: Point; readonly x: number | null } | null => {
        const totalBlocks = editor.read.blockCount(normViewRoot);
        if (totalBlocks === 0) return null;
        const curBlockIdx = curPt.path[0] ?? 0;
        const doc = el.ownerDocument as Document & {
          readonly caretPositionFromPoint?: (
            cx: number,
            cy: number
          ) => { readonly offset: number; readonly offsetNode: Node } | null;
        };
        interface VisualLine {
          bottom: number;
          cy: number;
          left: number;
          right: number;
          top: number;
        }
        const probeInBlock = (
          x: number,
          targetLine: VisualLine,
          blockEl: HTMLElement,
          blockIdx: number
        ): Point | null => {
          let domNode: Node | null = null;
          let domOff = 0;
          const caretRangeFromPointFn = readLegacyCaretRangeFromPoint(doc);
          if (caretRangeFromPointFn) {
            const r = caretRangeFromPointFn.call(doc, x, targetLine.cy);
            if (r) {
              domNode = r.startContainer;
              domOff = r.startOffset;
            }
          } else if (typeof doc.caretPositionFromPoint === 'function') {
            const pos = doc.caretPositionFromPoint(x, targetLine.cy);
            if (pos) {
              domNode = pos.offsetNode;
              domOff = pos.offset;
            }
          }
          if (domNode && el.contains(domNode)) {
            const pt = fromDOMPoint(
              el,
              (idx) => editor.read.blockAt(idx, normViewRoot),
              domNode,
              domOff,
              blockIdx
            );
            if (pt && pt.path[0] === blockIdx) return pt;
          }

          const measureOffset = (
            textNode: globalThis.Text,
            off: number
          ): { readonly cy: number; readonly left: number } | null => {
            const len = textNode.data.length;
            try {
              const r = doc.createRange();
              r.setStart(textNode, off);
              r.collapse(true);
              const collapsed =
                r.getClientRects()[0] ?? r.getBoundingClientRect();
              if (collapsed && (collapsed.height > 0 || collapsed.width > 0)) {
                const cy = collapsed.top + collapsed.height / 2;
                if (Math.abs(cy - targetLine.cy) <= 6) {
                  return { cy, left: collapsed.left };
                }
                if (off < len) {
                  r.setStart(textNode, off);
                  r.setEnd(textNode, off + 1);
                  const ch = r.getClientRects()[0] ?? r.getBoundingClientRect();
                  if (ch && (ch.height > 0 || ch.width > 0)) {
                    const chCy = ch.top + ch.height / 2;
                    if (Math.abs(chCy - targetLine.cy) <= 6) {
                      return { cy: chCy, left: ch.left };
                    }
                  }
                }
                return { cy, left: collapsed.left };
              }
              if (off < len) {
                r.setStart(textNode, off);
                r.setEnd(textNode, off + 1);
                const ch = r.getClientRects()[0] ?? r.getBoundingClientRect();
                if (ch && (ch.height > 0 || ch.width > 0)) {
                  return { cy: ch.top + ch.height / 2, left: ch.left };
                }
              } else if (len > 0) {
                r.setStart(textNode, len - 1);
                r.setEnd(textNode, len);
                const ch = r.getClientRects()[0] ?? r.getBoundingClientRect();
                if (ch && (ch.height > 0 || ch.width > 0)) {
                  return { cy: ch.top + ch.height / 2, left: ch.right };
                }
              }
            } catch {
              // ignore range measurement failure
            }
            return null;
          };

          const best: {
            dist: number;
            node: globalThis.Text | null;
            offset: number;
          } = { dist: Infinity, node: null, offset: 0 };

          const probeTextNode = (textNode: globalThis.Text) => {
            const len = textNode.data.length;
            if (len === 0) return;
            let onTargetLine = false;
            try {
              const r = doc.createRange();
              r.selectNodeContents(textNode);
              for (const rect of Array.from(r.getClientRects())) {
                if (
                  (rect.height > 0 || rect.width > 0) &&
                  Math.abs(rect.top + rect.height / 2 - targetLine.cy) <= 6
                ) {
                  onTargetLine = true;
                  break;
                }
              }
            } catch {
              return;
            }
            if (!onTargetLine) return;

            let lo = 0;
            let hi = len;
            while (lo <= hi) {
              const mid = (lo + hi) >> 1;
              const m = measureOffset(textNode, mid);
              if (!m) break;
              if (m.cy < targetLine.cy - 6) {
                lo = mid + 1;
              } else if (m.cy > targetLine.cy + 6) {
                hi = mid - 1;
              } else {
                const dist = Math.abs(m.left - x);
                if (dist < best.dist) {
                  best.dist = dist;
                  best.node = textNode;
                  best.offset = mid;
                }
                if (m.left < x) {
                  lo = mid + 1;
                } else {
                  hi = mid - 1;
                }
              }
            }
          };

          const walk = (node: Node) => {
            if (node.nodeType === 3) {
              probeTextNode(node as globalThis.Text);
              return;
            }
            if (node.nodeType === 1) {
              const nodeEl = node as HTMLElement;
              if (
                nodeEl.getAttribute('data-editor') === 'true' ||
                nodeEl.hasAttribute('data-foreign-surface')
              ) {
                return;
              }
              for (const ch of Array.from(nodeEl.childNodes)) walk(ch);
            }
          };
          walk(blockEl);
          if (!best.node) return null;
          const fallbackPt = fromDOMPoint(
            el,
            (idx) => editor.read.blockAt(idx, normViewRoot),
            best.node,
            best.offset,
            blockIdx
          );
          return fallbackPt && fallbackPt.path[0] === blockIdx
            ? fallbackPt
            : null;
        };
        const groupVisualLines = (blockEl: HTMLElement) => {
          const rects = collectBlockTextClientRects(blockEl);
          const lines: VisualLine[] = [];
          for (const r of rects) {
            const cy = r.top + r.height / 2;
            const existing = lines.find((l) => Math.abs(l.cy - cy) <= 6);
            if (existing) {
              existing.left = Math.min(existing.left, r.left);
              existing.right = Math.max(existing.right, r.right);
              existing.top = Math.min(existing.top, r.top);
              existing.bottom = Math.max(existing.bottom, r.bottom);
              existing.cy = (existing.top + existing.bottom) / 2;
            } else {
              lines.push({
                bottom: r.bottom,
                cy,
                left: r.left,
                right: r.right,
                top: r.top,
              });
            }
          }
          lines.sort((a, b) => a.top - b.top);
          return lines;
        };

        let caretX = preferredX;
        let curCaretY: number | null = null;
        const curDom = resolveMountedPointDOM(curPt);
        if (curDom) {
          try {
            const r = doc.createRange();
            r.setStart(curDom[0], curDom[1]);
            r.collapse(true);
            const rect = r.getClientRects()[0] ?? r.getBoundingClientRect();
            if (rect && (rect.height > 0 || rect.width > 0 || rect.left > 0)) {
              if (caretX === null) caretX = rect.left;
              curCaretY = rect.top + rect.height / 2;
            }
          } catch {
            // ignore collapsed caret measurement failure
          }
        }

        const curBlockEl = handle.getBlockElement(curBlockIdx);
        if (curBlockEl && curCaretY !== null && caretX !== null) {
          const lines = groupVisualLines(curBlockEl);
          if (lines.length > 1) {
            let curLineIdx = 0;
            let bestDist = Infinity;
            for (let i = 0; i < lines.length; i += 1) {
              const d = Math.abs(lines[i].cy - curCaretY);
              if (d < bestDist) {
                bestDist = d;
                curLineIdx = i;
              }
            }
            const nextLineIdx =
              dir === 'down' ? curLineIdx + 1 : curLineIdx - 1;
            if (nextLineIdx >= 0 && nextLineIdx < lines.length) {
              const targetLine = lines[nextLineIdx];
              const clampedX = Math.max(
                targetLine.left + 1,
                Math.min(caretX, targetLine.right - 1)
              );
              const inBlockPt = probeInBlock(
                clampedX,
                targetLine,
                curBlockEl,
                curBlockIdx
              );
              if (
                inBlockPt &&
                ((dir === 'down' && comparePoints(inBlockPt, curPt) > 0) ||
                  (dir === 'up' && comparePoints(inBlockPt, curPt) < 0))
              ) {
                return { point: inBlockPt, x: caretX };
              }
            }
          }
        }

        const nextBlockIdx = dir === 'down' ? curBlockIdx + 1 : curBlockIdx - 1;
        if (nextBlockIdx < 0) {
          const startPt = getRootFirstPoint(normViewRoot);
          return startPt ? { point: startPt, x: caretX } : null;
        }
        if (nextBlockIdx >= totalBlocks) {
          const endPt = getRootLastPoint(normViewRoot);
          return endPt ? { point: endPt, x: caretX } : null;
        }

        if (!handle.getBlockElement(nextBlockIdx)) {
          editor.getPort(DOMHostPort)?.reveal?.([nextBlockIdx]);
        }
        const nextBlockEl = handle.getBlockElement(nextBlockIdx);
        if (nextBlockEl && caretX !== null) {
          const lines = groupVisualLines(nextBlockEl);
          if (lines.length > 0) {
            const targetLine =
              dir === 'down' ? lines[0] : (lines.at(-1) ?? lines[0]);
            if (caretX >= targetLine.right - 1 && dir === 'up') {
              const lastPt = getBlockLastPoint(nextBlockIdx, normViewRoot);
              if (lastPt) return { point: lastPt, x: caretX };
            }
            if (caretX <= targetLine.left + 1 && dir === 'down') {
              const firstPt = getBlockFirstPoint(nextBlockIdx, normViewRoot);
              if (firstPt) return { point: firstPt, x: caretX };
            }
            const clampedX = Math.max(
              targetLine.left + 1,
              Math.min(caretX, targetLine.right - 1)
            );
            const probed = probeInBlock(
              clampedX,
              targetLine,
              nextBlockEl,
              nextBlockIdx
            );
            if (probed) return { point: probed, x: caretX };
          }
        }

        const fallbackPt =
          dir === 'down'
            ? getBlockFirstPoint(nextBlockIdx, normViewRoot)
            : getBlockLastPoint(nextBlockIdx, normViewRoot);
        if (!fallbackPt) return null;
        const leaf = editor.read.node(fallbackPt.path, normViewRoot);
        const maxOff = leaf && isTextNode(leaf) ? leaf.text.length : 0;
        const offset = Math.max(0, Math.min(curPt.offset, maxOff));
        return {
          point: { offset, path: fallbackPt.path },
          x: caretX,
        };
      };

      const onUnmountedKeyDown = (rawEv: Event) => {
        recentTouchEndUntil = 0;
        if (
          rawEv.defaultPrevented ||
          isComposingRef.current ||
          !isEventOwnedByThisEditable(rawEv.target)
        ) {
          return;
        }
        const ev = rawEv as KeyboardEvent;
        if (
          ev.key !== 'Shift' &&
          ev.key !== 'ArrowDown' &&
          ev.key !== 'ArrowUp'
        ) {
          virtualShiftPreferredX = null;
        }
        if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
        const sel = editor.read.selection();
        if (!sel || sel.kind !== 'text') return;
        const selRoot =
          'root' in sel && typeof sel.root === 'string'
            ? sel.root === 'main'
              ? undefined
              : sel.root
            : undefined;
        if (selRoot !== normViewRoot) return;
        const isVirtualizedEditable =
          el.getAttribute('data-editor-virtualized') === 'true' ||
          el.getAttribute('data-editor-paged-virtualized') === 'true';

        if (
          isVirtualizedEditable &&
          ev.shiftKey &&
          (ev.key === 'ArrowDown' || ev.key === 'ArrowUp')
        ) {
          const isViewportBacked = Boolean(
            projectedUnmountedSel?.viewportBacked
          );
          const unmountedEndpoints =
            !isPointMountedInView(sel.anchor) ||
            !isPointMountedInView(sel.focus) ||
            hasUnmountedBlocksBetween(sel.anchor, sel.focus);
          const totalBlocks = editor.read.blockCount(normViewRoot);
          const focusIdx = sel.focus.path[0] ?? 0;
          const nextBlockIdx =
            ev.key === 'ArrowDown'
              ? Math.min(totalBlocks - 1, focusIdx + 1)
              : Math.max(0, focusIdx - 1);
          const nextBlockUnmounted = !handle.getBlockElement(nextBlockIdx);
          if (
            isViewportBacked ||
            unmountedEndpoints ||
            nextBlockUnmounted ||
            totalBlocks >= 1000
          ) {
            const stepped = stepVirtualizedVerticalFocus(
              sel.focus,
              ev.key === 'ArrowDown' ? 'down' : 'up',
              virtualShiftPreferredX
            );
            if (!stepped) return;
            // native-override: extend virtualized Shift+ArrowUp/Down selection across unmounted blocks via model
            ev.preventDefault();
            ev.stopImmediatePropagation();
            if (totalBlocks >= 1000) {
              forceViewportBackedMode = true;
            }
            virtualShiftPreferredX = stepped.x;
            editor.tx(
              (tx) => {
                tx.setSelection({
                  anchor: sel.anchor,
                  focus: stepped.point,
                  kind: 'text',
                  ...(normViewRoot !== undefined ? { root: normViewRoot } : {}),
                });
              },
              { origin: 'dom:selection', save: false }
            );
            const targetIdx = stepped.point.path[0] ?? 0;
            if (!handle.getBlockElement(targetIdx)) {
              editor.getPort(DOMHostPort)?.reveal?.([targetIdx]);
            }
            const scrollHost = resolvedScrollContainer ?? el;
            const targetDom = resolveMountedPointDOM(stepped.point);
            let scrolledCaret = false;
            if (
              targetDom &&
              scrollHost.scrollHeight > scrollHost.clientHeight
            ) {
              try {
                const caretRange = el.ownerDocument.createRange();
                caretRange.setStart(targetDom[0], targetDom[1]);
                caretRange.collapse(true);
                const caretRect =
                  caretRange.getClientRects()[0] ??
                  caretRange.getBoundingClientRect();
                const viewRect = scrollHost.getBoundingClientRect();
                if (
                  caretRect &&
                  (caretRect.height > 0 || caretRect.width > 0) &&
                  viewRect.height > 0
                ) {
                  scrolledCaret = true;
                  if (caretRect.top < viewRect.top) {
                    scrollHost.scrollTop += caretRect.top - viewRect.top;
                  } else if (caretRect.bottom > viewRect.bottom) {
                    scrollHost.scrollTop += caretRect.bottom - viewRect.bottom;
                  }
                }
              } catch {
                // ignore collapsed caret scroll measurement failure
              }
            }
            if (!scrolledCaret) {
              const targetEl = handle.getBlockElement(targetIdx);
              targetEl?.scrollIntoView?.({ block: 'nearest' });
            }
            projectVisibleSelectionForUnmounted();
            return;
          }
        }

        if (
          projectedUnmountedSel?.viewportBacked &&
          !ev.shiftKey &&
          (ev.key === 'ArrowLeft' ||
            ev.key === 'ArrowRight' ||
            ev.key === 'ArrowUp' ||
            ev.key === 'ArrowDown')
        ) {
          const [startPt, endPt] =
            comparePoints(sel.anchor, sel.focus) <= 0
              ? [sel.anchor, sel.focus]
              : [sel.focus, sel.anchor];
          const edgePt =
            ev.key === 'ArrowLeft' || ev.key === 'ArrowUp' ? startPt : endPt;
          // native-override: collapse viewport-backed virtualized selection on arrow key via model
          ev.preventDefault();
          ev.stopImmediatePropagation();
          forceViewportBackedMode = false;
          preferPinnedNativeForSelection = false;
          editor.tx(
            (tx) => {
              tx.setSelection({
                anchor: edgePt,
                focus: edgePt,
                kind: 'text',
                ...(normViewRoot !== undefined ? { root: normViewRoot } : {}),
              });
            },
            { origin: 'dom:selection', save: false }
          );
          editor.getPort(DOMHostPort)?.reveal?.([edgePt.path[0] ?? 0]);
          projectVisibleSelectionForUnmounted();
          return;
        }

        if (
          effectiveReadOnlyRef.current ||
          !projectedUnmountedSel?.viewportBacked
        ) {
          return;
        }
        const unmountedBetween =
          isVirtualizedEditable &&
          hasUnmountedBlocksBetween(sel.anchor, sel.focus);
        if (
          isPointMountedInView(sel.anchor) &&
          isPointMountedInView(sel.focus) &&
          !unmountedBetween
        ) {
          return;
        }
        if (ev.key === 'Backspace' || ev.key === 'Delete') {
          // native-override: virtualized viewport-backed selection spans unmounted blocks so model owns delete
          ev.preventDefault();
          ev.stopImmediatePropagation();
          applyUnmountedTextEdit(sel, 'delete', '');
          return;
        }
        if (ev.key === 'Enter') {
          // native-override: virtualized viewport-backed selection spans unmounted blocks so model owns line break
          ev.preventDefault();
          ev.stopImmediatePropagation();
          applyUnmountedTextEdit(sel, 'break', '');
          return;
        }
        if (ev.key.length === 1) {
          // native-override: virtualized viewport-backed selection spans unmounted blocks so model owns text replace
          ev.preventDefault();
          ev.stopImmediatePropagation();
          applyUnmountedTextEdit(sel, 'insert', ev.key);
        }
      };

      const onBoundaryKeyDown = (rawEv: Event) => {
        if (
          rawEv.defaultPrevented ||
          isComposingRef.current ||
          hiddenBoundaryRegistry.entries.size === 0 ||
          !isEventOwnedByThisEditable(rawEv.target)
        ) {
          return;
        }
        const ev = rawEv as KeyboardEvent;
        const isWordExtend = Boolean(
          ev.shiftKey &&
          (ev.ctrlKey || ev.altKey) &&
          !ev.metaKey &&
          (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft')
        );
        if ((ev.metaKey || ev.ctrlKey || ev.altKey) && !isWordExtend) return;
        const isForward = ev.key === 'ArrowRight' || ev.key === 'ArrowDown';
        const isBackward = ev.key === 'ArrowLeft' || ev.key === 'ArrowUp';
        if (!isForward && !isBackward) return;
        const sel = editor.read.selection();
        if (!sel || sel.kind !== 'text') return;
        const selRoot =
          'root' in sel && typeof sel.root === 'string'
            ? sel.root === 'main'
              ? undefined
              : sel.root
            : undefined;
        if (selRoot !== normViewRoot) return;
        const leaves = collectOrderedLeaves();
        const curIdx = leaves.findIndex((l) =>
          pathEquals(l.path, sel.focus.path)
        );
        if (curIdx === -1) return;
        const curLeaf = leaves[curIdx];
        const curBoundary = findHiddenBoundaryForPath(curLeaf.path);
        const horizontal = ev.key === 'ArrowRight' || ev.key === 'ArrowLeft';

        const computeWordStepAcross = (
          leafPath: Path,
          leafLen: number,
          dir: 'backward' | 'forward'
        ): number => {
          const leafNode = editor.read.node(leafPath, normViewRoot);
          const text = leafNode && isTextNode(leafNode) ? leafNode.text : '';
          if (dir === 'forward') {
            const m = /^\s*\w+/u.exec(text) ?? /^\s*\S+/u.exec(text);
            return m ? m[0].length : Math.min(1, leafLen);
          }
          const m = /\w+\s*$/u.exec(text) ?? /\S+\s*$/u.exec(text);
          return m
            ? Math.max(0, leafLen - m[0].length)
            : Math.max(0, leafLen - 1);
        };

        const computeWithinLeafStep = (
          leafPath: Path,
          offset: number,
          leafLen: number,
          dir: 'backward' | 'forward'
        ): number => {
          if (!isWordExtend) {
            return dir === 'forward'
              ? Math.min(leafLen, offset + 1)
              : Math.max(0, offset - 1);
          }
          const leafNode = editor.read.node(leafPath, normViewRoot);
          const text = leafNode && isTextNode(leafNode) ? leafNode.text : '';
          if (dir === 'forward') {
            const rest = text.slice(offset);
            const m = /^\s*\w+/u.exec(rest) ?? /^\s*\S+/u.exec(rest);
            return m ? offset + m[0].length : leafLen;
          }
          const before = text.slice(0, offset);
          const m = /\w+\s*$/u.exec(before) ?? /\S+\s*$/u.exec(before);
          return m ? Math.max(0, offset - m[0].length) : 0;
        };

        const hasProjectedOrUnmountedAnchor = Boolean(
          ev.shiftKey &&
          (!isPointMountedInView(sel.anchor) || projectedUnmountedSel !== null)
        );
        const isExpanded =
          !pathEquals(sel.anchor.path, sel.focus.path) ||
          sel.anchor.offset !== sel.focus.offset;
        if (
          horizontal &&
          !ev.shiftKey &&
          isExpanded &&
          !curBoundary &&
          !findHiddenBoundaryForPath(sel.anchor.path)
        ) {
          return;
        }

        let targetPt: Point | null = null;
        let targetBoundary: HiddenBoundaryEntry | null = null;

        if (horizontal) {
          if (isForward) {
            if (
              (curBoundary || hasProjectedOrUnmountedAnchor) &&
              sel.focus.offset < curLeaf.length
            ) {
              targetPt = {
                offset: computeWithinLeafStep(
                  curLeaf.path,
                  sel.focus.offset,
                  curLeaf.length,
                  'forward'
                ),
                path: curLeaf.path,
              };
              targetBoundary = curBoundary;
            } else if (sel.focus.offset >= curLeaf.length) {
              let nextIdx = curIdx + 1;
              while (nextIdx < leaves.length) {
                const candidate = leaves[nextIdx];
                const b = findHiddenBoundaryForPath(candidate.path);
                if (!b) {
                  if (curBoundary || nextIdx > curIdx + 1) {
                    const nextOff = isWordExtend
                      ? computeWordStepAcross(
                          candidate.path,
                          candidate.length,
                          'forward'
                        )
                      : ev.shiftKey && nextIdx > curIdx + 1
                        ? Math.min(1, candidate.length)
                        : 0;
                    targetPt = { offset: nextOff, path: candidate.path };
                  }
                  break;
                }
                if (b.selectionPolicy === 'skip') {
                  nextIdx += 1;
                  continue;
                }
                targetPt = { offset: 0, path: candidate.path };
                targetBoundary = b;
                break;
              }
              if (
                !targetPt &&
                nextIdx >= leaves.length &&
                curIdx + 1 < leaves.length
              ) {
                const immediate = findHiddenBoundaryForPath(
                  leaves[curIdx + 1].path
                );
                if (immediate?.selectionPolicy === 'skip') {
                  // native-override: block ArrowRight into trailing skipped hidden boundary without moving caret
                  ev.preventDefault();
                  ev.stopImmediatePropagation();
                  return;
                }
              }
            }
          } else if (
            (curBoundary || hasProjectedOrUnmountedAnchor) &&
            sel.focus.offset > 0
          ) {
            targetPt = {
              offset: computeWithinLeafStep(
                curLeaf.path,
                sel.focus.offset,
                curLeaf.length,
                'backward'
              ),
              path: curLeaf.path,
            };
            targetBoundary = curBoundary;
          } else if (sel.focus.offset <= 0) {
            let prevIdx = curIdx - 1;
            while (prevIdx >= 0) {
              const candidate = leaves[prevIdx];
              const b = findHiddenBoundaryForPath(candidate.path);
              if (!b) {
                if (curBoundary || prevIdx < curIdx - 1) {
                  const prevOff = isWordExtend
                    ? computeWordStepAcross(
                        candidate.path,
                        candidate.length,
                        'backward'
                      )
                    : ev.shiftKey && prevIdx < curIdx - 1
                      ? Math.max(0, candidate.length - 1)
                      : candidate.length;
                  targetPt = {
                    offset: prevOff,
                    path: candidate.path,
                  };
                }
                break;
              }
              if (b.selectionPolicy === 'skip') {
                prevIdx -= 1;
                continue;
              }
              targetPt = { offset: candidate.length, path: candidate.path };
              targetBoundary = b;
              break;
            }
            if (!targetPt && prevIdx < 0 && curIdx - 1 >= 0) {
              const immediate = findHiddenBoundaryForPath(
                leaves[curIdx - 1].path
              );
              if (immediate?.selectionPolicy === 'skip') {
                // native-override: block ArrowLeft into leading skipped hidden boundary without moving caret
                ev.preventDefault();
                ev.stopImmediatePropagation();
                return;
              }
            }
          }
        } else {
          const curBlockIdx = curLeaf.path[0] ?? 0;
          const step = isForward ? 1 : -1;
          const nextIdx = isForward
            ? leaves.findIndex(
                (l, i) => i > curIdx && (l.path[0] ?? 0) !== curBlockIdx
              )
            : (() => {
                for (let i = curIdx - 1; i >= 0; i -= 1) {
                  if ((leaves[i].path[0] ?? 0) !== curBlockIdx) return i;
                }
                return -1;
              })();
          if (nextIdx >= 0) {
            const firstB = findHiddenBoundaryForPath(leaves[nextIdx].path);
            if (curBoundary || firstB) {
              let scanIdx = nextIdx;
              while (scanIdx >= 0 && scanIdx < leaves.length) {
                const candidate = leaves[scanIdx];
                const b = findHiddenBoundaryForPath(candidate.path);
                if (!b) {
                  targetPt = {
                    offset: isForward ? 0 : candidate.length,
                    path: candidate.path,
                  };
                  break;
                }
                if (b.selectionPolicy === 'skip') {
                  scanIdx += step;
                  continue;
                }
                targetPt = {
                  offset: isForward ? 0 : candidate.length,
                  path: candidate.path,
                };
                targetBoundary = b;
                break;
              }
            }
          }
        }

        if (!targetPt) {
          if (
            curBoundary &&
            (ev.shiftKey || isForward || isBackward) &&
            !horizontal
          ) {
            // native-override: hold vertical navigation inside hidden boundary when no sibling target exists
            ev.preventDefault();
            ev.stopImmediatePropagation();
          }
          return;
        }
        // native-override: move selection across hidden coverage boundary via model transaction
        ev.preventDefault();
        ev.stopImmediatePropagation();
        const nextAnchor = ev.shiftKey ? sel.anchor : targetPt;
        const nextRange = { anchor: nextAnchor, focus: targetPt };
        editor.tx(
          (tx) => {
            tx.setSelection({
              anchor: nextAnchor,
              focus: targetPt,
              kind: 'text',
              ...(normViewRoot !== undefined ? { root: normViewRoot } : {}),
            });
          },
          { origin: 'dom:boundary-nav', save: false }
        );
        if (
          targetBoundary &&
          targetBoundary.selectionPolicy === 'materialize'
        ) {
          pendingMaterializeSel = {
            anchor: nextAnchor,
            expiresAt: performance.now() + 1000,
            focus: targetPt,
          };
          targetBoundary.onMaterialize?.({
            boundary: { boundaryId: targetBoundary.boundaryId },
            range: nextRange,
            rangeRole: 'focus',
            reason: 'selection',
          });
        }
        queueMicrotask(() => {
          if (!contractDisposed) {
            tryApplyPendingMaterializeSelection();
            projectVisibleSelectionForUnmounted();
          }
        });
      };

      const extractFilteredPlainTextForHiddenBoundaries = (): {
        readonly handled: boolean;
        readonly text: string;
      } => {
        if (hiddenBoundaryRegistry.entries.size === 0) {
          return { handled: false, text: '' };
        }
        let hasExclude = false;
        for (const entry of hiddenBoundaryRegistry.entries.values()) {
          if (entry.copyPolicy === 'exclude') {
            hasExclude = true;
            break;
          }
        }
        if (!hasExclude) return { handled: false, text: '' };
        const sel = editor.read.selection();
        if (!sel || sel.kind !== 'text') return { handled: false, text: '' };
        const selRoot =
          'root' in sel && typeof sel.root === 'string'
            ? sel.root === 'main'
              ? undefined
              : sel.root
            : undefined;
        if (selRoot !== normViewRoot) return { handled: false, text: '' };
        const [from, to] =
          comparePoints(sel.anchor, sel.focus) <= 0
            ? [sel.anchor, sel.focus]
            : [sel.focus, sel.anchor];
        const leaves = collectOrderedLeaves();
        let sawExcluded = false;
        const blockChunks = new Map<number, string>();
        for (const leaf of leaves) {
          if (
            pathCompare(leaf.path, from.path) < 0 ||
            pathCompare(leaf.path, to.path) > 0
          ) {
            continue;
          }
          const b = findHiddenBoundaryForPath(leaf.path);
          if (b && b.copyPolicy === 'exclude') {
            sawExcluded = true;
            continue;
          }
          const s = pathEquals(leaf.path, from.path) ? from.offset : 0;
          const e = pathEquals(leaf.path, to.path) ? to.offset : leaf.length;
          if (e > s) {
            const bIdx = leaf.path[0] ?? 0;
            blockChunks.set(
              bIdx,
              (blockChunks.get(bIdx) ?? '') + leaf.text.slice(s, e)
            );
          }
        }
        if (!sawExcluded) return { handled: false, text: '' };
        const orderedBlocks = Array.from(blockChunks.entries())
          .sort((a, b) => a[0] - b[0])
          .map(([, chunk]) => chunk);
        return { handled: true, text: orderedBlocks.join('\n') };
      };

      const onBoundaryCopy = (rawEv: Event) => {
        if (rawEv.defaultPrevented) return;
        const filtered = extractFilteredPlainTextForHiddenBoundaries();
        if (!filtered.handled) return;
        const ev = rawEv as ClipboardEvent;
        if (ev.clipboardData) {
          ev.clipboardData.setData('text/plain', filtered.text);
          // native-override: write clipboard plain text excluding hidden boundaries with exclude copy policy
          ev.preventDefault();
          ev.stopImmediatePropagation();
        }
      };

      const domClipboardForBoundaries = (
        editor as unknown as {
          readonly api?: {
            readonly dom?: {
              readonly clipboard?: {
                writeSelection?: (
                  dataTransfer?: Pick<DataTransfer, 'setData'>
                ) => unknown;
              };
            };
          };
        }
      ).api?.dom?.clipboard;
      const origBoundaryWriteSelection =
        domClipboardForBoundaries?.writeSelection;
      const wrappedBoundaryWriteSelection = (
        dataTransfer?: Pick<DataTransfer, 'setData'>
      ): unknown => {
        const filtered = extractFilteredPlainTextForHiddenBoundaries();
        if (filtered.handled) {
          if (filtered.text.length > 0) {
            dataTransfer?.setData('text/plain', filtered.text);
          }
          return null;
        }
        return origBoundaryWriteSelection?.(dataTransfer);
      };
      if (
        domClipboardForBoundaries &&
        typeof origBoundaryWriteSelection === 'function'
      ) {
        domClipboardForBoundaries.writeSelection =
          wrappedBoundaryWriteSelection;
      }

      const scrollTargetForUnmounted: EventTarget =
        resolvedScrollContainer ?? el.ownerDocument.defaultView ?? el;
      const onScrollProjectUnmounted = () => {
        if (
          projectedUnmountedSel ||
          el.getAttribute('data-editor-virtualized') === 'true' ||
          el.getAttribute('data-editor-paged-virtualized') === 'true'
        ) {
          projectVisibleSelectionForUnmounted();
        }
      };
      let savedEditableSelection: Selection | null = null;
      const isSharedRootMultiView = (): boolean => {
        const model = unwrapModelEditorForRootFocus(editor);
        return (
          (MOUNTED_ROOT_EDITABLES.get(model)?.get(viewRootKey)?.size ?? 0) > 1
        );
      };
      const onRootFocusRecord = () => {
        if (isOwnFocusedEditable(el)) {
          recordFocusedRootEditable(editor, viewRootKey, el);
          if (
            !pointerDownInEditableRef.current &&
            savedEditableSelection &&
            savedEditableSelection.kind === 'text' &&
            isSharedRootMultiView()
          ) {
            const clamped = clampSelectionToRoot(
              editor,
              viewRootKey,
              savedEditableSelection
            );
            if (clamped && clamped.kind === 'text') {
              const curSel = editor.read.selection();
              const differs =
                !curSel ||
                curSel.kind !== 'text' ||
                (curSel.root ?? 'main') !== viewRootKey ||
                !pathEquals(curSel.anchor.path, clamped.anchor.path) ||
                curSel.anchor.offset !== clamped.anchor.offset ||
                !pathEquals(curSel.focus.path, clamped.focus.path) ||
                curSel.focus.offset !== clamped.focus.offset;
              if (differs) {
                editor.tx(
                  (tx) => {
                    tx.setSelection(clamped);
                  },
                  { origin: 'dom:view-focus-restore', save: false }
                );
              }
              writeSelectionToMountedEditable(editor, viewRootKey, el, clamped);
              savedEditableSelection = clamped;
            }
          } else if (!pointerDownInEditableRef.current) {
            const curSel = editor.read.selection();
            if (
              curSel &&
              curSel.kind === 'text' &&
              (curSel.root ?? 'main') === viewRootKey
            ) {
              const isExpanded =
                !pathEquals(curSel.anchor.path, curSel.focus.path) ||
                curSel.anchor.offset !== curSel.focus.offset;
              const domSel = el.ownerDocument.getSelection();
              const domInThisEditable = Boolean(
                domSel &&
                domSel.rangeCount > 0 &&
                domSel.anchorNode &&
                domSel.focusNode &&
                el.contains(domSel.anchorNode) &&
                el.contains(domSel.focusNode)
              );
              if (
                (isExpanded && (!domInThisEditable || domSel?.isCollapsed)) ||
                !domInThisEditable
              ) {
                writeSelectionToMountedEditable(
                  editor,
                  viewRootKey,
                  el,
                  curSel
                );
                if (isExpanded) {
                  queueMicrotask(() => {
                    if (contractDisposed || !isOwnFocusedEditable(el)) return;
                    const latestSel = editor.read.selection();
                    if (
                      latestSel &&
                      latestSel.kind === 'text' &&
                      (latestSel.root ?? 'main') === viewRootKey &&
                      (!pathEquals(
                        latestSel.anchor.path,
                        latestSel.focus.path
                      ) ||
                        latestSel.anchor.offset !== latestSel.focus.offset)
                    ) {
                      const liveDomSel = el.ownerDocument.getSelection();
                      if (
                        !liveDomSel ||
                        liveDomSel.rangeCount === 0 ||
                        liveDomSel.isCollapsed ||
                        !liveDomSel.anchorNode ||
                        !el.contains(liveDomSel.anchorNode)
                      ) {
                        writeSelectionToMountedEditable(
                          editor,
                          viewRootKey,
                          el,
                          latestSel
                        );
                      }
                    }
                  });
                }
              }
            }
          }
        }
      };
      const onRootPointerDownRecord = (rawEv: Event) => {
        const ev = rawEv as PointerEvent;
        if (ev.shiftKey) return;
        if (!isEventOwnedByThisEditable(rawEv.target)) return;
        const targetEl =
          rawEv.target instanceof Element
            ? rawEv.target
            : rawEv.target instanceof Node
              ? rawEv.target.parentElement
              : null;
        if (
          targetEl?.closest(
            'button, input, textarea, select, a, [role="button"], [data-foreign-surface]'
          )
        ) {
          return;
        }
        const ceFalse = targetEl?.closest('[contenteditable="false"]');
        if (ceFalse && ceFalse !== el && el.contains(ceFalse)) {
          return;
        }
        recordFocusedRootEditable(editor, viewRootKey, el);
      };
      const onRootBlurSaveSelection = () => {
        const curSel = editor.read.selection();
        if (curSel && (curSel.root ?? 'main') === viewRootKey) {
          saveRootSelection(editor, viewRootKey, curSel);
          savedEditableSelection = curSel;
        }
      };
      const onContentRootOwnerChromeMouseDown = (rawEv: Event) => {
        const ev = rawEv as MouseEvent;
        if (
          ev.defaultPrevented ||
          ev.button !== 0 ||
          effectiveReadOnlyRef.current
        ) {
          return;
        }
        const rawTarget = ev.target;
        const target =
          rawTarget instanceof Element
            ? rawTarget
            : rawTarget instanceof Node
              ? rawTarget.parentElement
              : null;
        if (!target || !el.contains(target)) return;
        if (
          target.closest(
            'button, input, textarea, select, a, [role="button"], [data-foreign-surface]'
          )
        ) {
          return;
        }
        const nearestEditor = target.closest('[data-editor="true"]');
        if (nearestEditor !== el) return;
        if (
          target.closest(
            '[data-editor-node="text"], [data-editor-string], [data-editor-leaf]'
          )
        ) {
          return;
        }
        let ownerEl: HTMLElement | null = target.closest<HTMLElement>(
          '[data-editor-node="element"], [data-widget-key]'
        );
        let slotWrapper: HTMLElement | null = null;
        while (ownerEl && ownerEl !== el && el.contains(ownerEl)) {
          const candidate = ownerEl.querySelector<HTMLElement>(
            '[data-editor-content-root-key]'
          );
          if (candidate) {
            const candidateOwner =
              candidate.parentElement?.closest<HTMLElement>(
                '[data-editor-node="element"], [data-widget-key]'
              );
            if (
              candidateOwner === ownerEl ||
              (candidateOwner && ownerEl.contains(candidateOwner))
            ) {
              slotWrapper = candidate;
              break;
            }
          }
          ownerEl =
            ownerEl.parentElement?.closest<HTMLElement>(
              '[data-editor-node="element"], [data-widget-key]'
            ) ?? null;
        }
        if (!slotWrapper) return;
        const slotRootKey = slotWrapper.getAttribute(
          'data-editor-content-root-key'
        );
        const slotEditable = slotWrapper.querySelector<HTMLElement>(
          '[data-editor="true"]'
        );
        if (
          !slotRootKey ||
          !slotEditable ||
          !slotEditable.isContentEditable ||
          slotEditable.getAttribute('data-editor-root-structure') === 'set' ||
          slotEditable.closest('[data-board]')
        ) {
          return;
        }
        // native-override: focus nested flow content root editable when clicking its outer owner chrome
        ev.preventDefault();
        slotEditable.focus({ preventScroll: true });
        const slotRect = slotEditable.getBoundingClientRect();
        const pt =
          ev.clientY > slotRect.bottom
            ? getRootBoundaryPoint(editor, slotRootKey, 'end')
            : ev.clientY >= slotRect.top && ev.clientY <= slotRect.bottom
              ? resolveLineEdgePointInEditable(
                  editor,
                  slotRootKey,
                  slotEditable,
                  ev.clientX,
                  ev.clientY
                )
              : getRootBoundaryPoint(editor, slotRootKey, 'start');
        recordFocusedRootEditable(editor, slotRootKey, slotEditable);
        if (pt) {
          const nextSel: Selection = {
            anchor: pt,
            focus: pt,
            kind: 'text',
            ...(slotRootKey !== 'main' ? { root: slotRootKey } : {}),
          };
          const slotEditor = resolveEditorForRoot(
            editor,
            slotRootKey === 'main' ? undefined : slotRootKey
          );
          slotEditor.tx(
            (tx) => {
              tx.setSelection(nextSel);
            },
            { origin: 'input:content-root-chrome', save: false }
          );
          saveRootSelection(editor, slotRootKey, nextSel);
          writeSelectionToMountedEditable(
            slotEditor,
            slotRootKey,
            slotEditable,
            nextSel
          );
        }
      };

      const winForShift = el.ownerDocument.defaultView;
      MOUNTED_HANDLE_BY_EDITABLE.set(el, handle);
      if (isOwnFocusedEditable(el)) {
        recordFocusedRootEditable(editor, viewRootKey, el);
      }
      // Consume pending history/fork focus restore if this PlateView just switched to the target root
      const pendingRestoreModel = unwrapModelEditorForRootFocus(editor);
      const pendingRestore =
        PENDING_HISTORY_FOCUS_RESTORE.get(pendingRestoreModel);
      if (pendingRestore && pendingRestore.rootKey === viewRootKey) {
        const matchesEl =
          pendingRestore.targetEl === el ||
          (!pendingRestore.targetEl &&
            (!pendingRestore.ownerPath ||
              (() => {
                const ident = readEditableOwnerIdentity(
                  editor,
                  el,
                  viewRootKey
                );
                return Boolean(
                  ident && pathEquals(ident.ownerPath, pendingRestore.ownerPath)
                );
              })()));
        if (matchesEl) {
          PENDING_HISTORY_FOCUS_RESTORE.delete(pendingRestoreModel);
          queueMicrotask(() => {
            if (contractDisposed || !el.isConnected) return;
            const latestSel = editor.read.selection();
            if (latestSel && (latestSel.root ?? 'main') === viewRootKey) {
              recordFocusedRootEditable(editor, viewRootKey, el);
              el.focus({ preventScroll: true });
              writeSelectionToMountedEditable(
                editor,
                viewRootKey,
                el,
                latestSel
              );
            }
          });
        }
      }
      el.addEventListener('focus', onRootFocusRecord);
      el.addEventListener('pointerdown', onRootPointerDownRecord, true);
      el.addEventListener('blur', onRootBlurSaveSelection);
      el.addEventListener('mousedown', onContentRootOwnerChromeMouseDown, true);
      el.addEventListener('mousedown', onUnmountedShiftMouseDown, true);
      el.addEventListener('pointerdown', onUnmountedTouchPointerDown, true);
      el.addEventListener('pointerup', onUnmountedTouchPointerEnd, true);
      el.addEventListener('pointercancel', onUnmountedTouchPointerEnd, true);
      el.addEventListener('beforeinput', onUnmountedBeforeInput, true);
      el.addEventListener('keydown', onUnmountedKeyDown, true);
      el.addEventListener('keydown', onBoundaryKeyDown, true);
      el.addEventListener('copy', onBoundaryCopy, true);
      (
        el as {
          __edShouldGuardProjectedSelection?: (
            domSel: globalThis.Selection | null
          ) => boolean;
        }
      ).__edShouldGuardProjectedSelection = shouldGuardProjectedSelection;
      el.ownerDocument.addEventListener(
        'selectionchange',
        onUnmountedSelectionGuard,
        true
      );
      scrollTargetForUnmounted.addEventListener(
        'scroll',
        onScrollProjectUnmounted,
        { passive: true }
      );
      winForShift?.addEventListener('mousemove', onShiftDragMouseMove, true);
      winForShift?.addEventListener('mouseup', onShiftDragMouseUp, true);

      activateLazyWidgetsAtSelection();
      externalTextRuntime.setHandle(handle);

      // Register nodeSelectionFocus + inactive-selection + root focus tracking + DOMHostPort external-text/nodeSelectionFocus bridges
      NODE_SELECTION_FOCUS_BY_EDITABLE.set(el, () =>
        resolveNodeSelectionFocusElement(propsRef.current.nodeSelectionFocus)
      );
      const inactiveCoordinator = getInactiveSelectionCoordinator(
        el.ownerDocument
      );
      const unregisterInactiveSel = inactiveCoordinator.register(
        inactiveSelectionStore
      );
      const isNonEditableOrEmbeddedControl = (targetEl: Element): boolean => {
        if (targetEl === el) return false;
        if (isInsideNonEditableDescendant(el, targetEl)) return true;
        if (keepsSelectionVisibleTarget(targetEl)) return true;
        const matchedControl = targetEl.closest(
          'button, input, textarea, select, [role="button"], [role="option"], [data-editor-ai-menu-host]'
        );
        return Boolean(
          matchedControl && matchedControl !== el && el.contains(matchedControl)
        );
      };
      const isTargetWithinThisEditable = (
        target: EventTarget | null
      ): boolean => {
        if (!(target instanceof Node)) return false;
        const targetEl =
          target instanceof Element ? target : target.parentElement;
        if (!targetEl) return false;
        const nsf = resolveNodeSelectionFocusElement(
          propsRef.current.nodeSelectionFocus
        );
        if (nsf && (targetEl === nsf || nsf.contains(targetEl))) {
          return true;
        }
        if (
          targetEl === el ||
          (el.contains(targetEl) &&
            targetEl.closest('[data-editor="true"]') === el &&
            !isNonEditableOrEmbeddedControl(targetEl))
        ) {
          return true;
        }
        return false;
      };
      type AppliedNativeInjectRecord = {
        readonly addedClasses: string[];
        readonly prevAttrs: Map<string, string | null>;
        readonly prevStyles: Map<string, string>;
      };
      const appliedNativeDynamicInjects = new Map<
        HTMLElement,
        AppliedNativeInjectRecord
      >();
      const appliedNativeKeyedInjects = new Map<
        HTMLElement,
        AppliedNativeInjectRecord
      >();
      const restoreNativeInjectMap = (
        map: Map<HTMLElement, AppliedNativeInjectRecord>
      ) => {
        for (const [domEl, rec] of map) {
          for (const cls of rec.addedClasses) {
            domEl.classList.remove(cls);
          }
          for (const [attr, prev] of rec.prevAttrs) {
            if (prev === null) domEl.removeAttribute(attr);
            else domEl.setAttribute(attr, prev);
          }
          for (const [prop, prev] of rec.prevStyles) {
            if (prev) domEl.style.setProperty(prop, prev);
            else domEl.style.removeProperty(prop);
          }
        }
        map.clear();
      };
      const restoreNativeInjects = () => {
        restoreNativeInjectMap(appliedNativeDynamicInjects);
        restoreNativeInjectMap(appliedNativeKeyedInjects);
      };
      const resolveNativeInjectDomNode = (
        candNode: ElementNode,
        candPath: Path
      ): HTMLElement | null => {
        const candKey = editor.read.key(candNode, root);
        const domNode =
          (candPath.length === 1
            ? handle.getBlockElement(candPath[0])
            : null) ??
          (editor.api?.dom?.resolveDOMNode?.(candPath) as
            | HTMLElement
            | null
            | undefined) ??
          (candKey !== null && candKey !== undefined
            ? el.querySelector<HTMLElement>(
                `[data-editor-node-key="${String(candKey)}"]`
              )
            : null);
        if (
          !domNode ||
          !(domNode instanceof HTMLElement) ||
          !domNode.isConnected ||
          !el.contains(domNode) ||
          domNode.hasAttribute('data-editor-widget')
        ) {
          return null;
        }
        return domNode;
      };
      const applyNativeInjectEntries = (
        targetMap: Map<HTMLElement, AppliedNativeInjectRecord>,
        domNode: HTMLElement,
        candNode: ElementNode,
        candPath: Path,
        entries: CompiledKit['injects']
      ) => {
        const accProps: Record<string, unknown> = {};
        for (const entry of entries) {
          const rawInject = entry.inject;
          const targetPlugins =
            entry.targetPlugins ??
            (rawInject.targetPlugins as readonly unknown[] | undefined);
          if (!matchesInjectTargetPlugin(targetPlugins, candNode.type)) {
            continue;
          }
          const nodePropsCfg = rawInject.nodeProps as {
            readonly nodeKey?: string;
            readonly query?: (ctx: Record<string, unknown>) => boolean;
            readonly transformProps: (ctx: Record<string, unknown>) => unknown;
          };
          const propKey =
            typeof nodePropsCfg.nodeKey === 'string'
              ? nodePropsCfg.nodeKey
              : undefined;
          const nodeValue =
            propKey !== undefined ? candNode[propKey] : undefined;
          if (propKey !== undefined && nodeValue === undefined) continue;
          const injectCtx = {
            editor,
            element: candNode,
            node: candNode,
            nodeProps: {
              ...accProps,
              element: candNode,
              node: candNode,
              path: candPath,
            },
            nodeValue,
            ...(entry.options ? { options: entry.options } : {}),
            path: candPath,
            props: accProps,
          };
          if (typeof nodePropsCfg.query === 'function') {
            let matched = false;
            try {
              matched = Boolean(nodePropsCfg.query(injectCtx));
            } catch {
              matched = false;
            }
            if (!matched) continue;
          }
          let extra: unknown;
          try {
            extra = nodePropsCfg.transformProps(injectCtx);
          } catch {
            continue;
          }
          if (!extra || typeof extra !== 'object') continue;
          Object.assign(accProps, extra as Record<string, unknown>);
          let rec = targetMap.get(domNode);
          if (!rec) {
            rec = {
              addedClasses: [],
              prevAttrs: new Map(),
              prevStyles: new Map(),
            };
            targetMap.set(domNode, rec);
          }
          for (const [k, v] of Object.entries(
            extra as Record<string, unknown>
          )) {
            if (v === undefined || v === null || v === false) continue;
            if (k === 'className' && typeof v === 'string') {
              for (const token of v.trim().split(/\s+/)) {
                if (token && !domNode.classList.contains(token)) {
                  domNode.classList.add(token);
                  rec.addedClasses.push(token);
                }
              }
            } else if (
              k === 'style' &&
              typeof v === 'object' &&
              !Array.isArray(v)
            ) {
              for (const [sk, sv] of Object.entries(
                v as Record<string, unknown>
              )) {
                if (
                  typeof sv !== 'string' &&
                  typeof sv !== 'number' &&
                  typeof sv !== 'boolean'
                ) {
                  continue;
                }
                const cssProp = sk.startsWith('--')
                  ? sk
                  : sk.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
                const nextStyleVal = String(sv);
                if (domNode.style.getPropertyValue(cssProp) === nextStyleVal) {
                  continue;
                }
                if (!rec.prevStyles.has(cssProp)) {
                  rec.prevStyles.set(
                    cssProp,
                    domNode.style.getPropertyValue(cssProp)
                  );
                }
                domNode.style.setProperty(cssProp, nextStyleVal);
              }
            } else if (
              typeof v === 'string' ||
              typeof v === 'number' ||
              typeof v === 'boolean'
            ) {
              const nextAttrVal = v === true ? '' : String(v);
              if (domNode.getAttribute(k) === nextAttrVal) continue;
              if (!rec.prevAttrs.has(k)) {
                rec.prevAttrs.set(k, domNode.getAttribute(k));
              }
              domNode.setAttribute(k, nextAttrVal);
            }
          }
        }
      };
      const syncNativeInjectNodeProps = (syncKeyed = false) => {
        restoreNativeInjectMap(appliedNativeDynamicInjects);
        const { injects } = editor.kit;
        if (!injects || injects.length === 0) {
          if (syncKeyed) restoreNativeInjectMap(appliedNativeKeyedInjects);
          return;
        }
        if (syncKeyed) {
          restoreNativeInjectMap(appliedNativeKeyedInjects);
          const keyedEntries = injects.filter((entry) => {
            const cfg = entry.inject.nodeProps as
              | {
                  readonly nodeKey?: string;
                  readonly transformProps?: unknown;
                }
              | undefined;
            return (
              typeof cfg?.transformProps === 'function' &&
              typeof cfg.nodeKey === 'string' &&
              cfg.nodeKey.length > 0
            );
          });
          if (keyedEntries.length > 0) {
            const visit = (nodes: readonly Descendant[], parentPath: Path) => {
              for (let i = 0; i < nodes.length; i += 1) {
                const child = nodes[i];
                if (!isElementNode(child)) continue;
                const candPath = [...parentPath, i];
                const matchingEntries = keyedEntries.filter((entry) => {
                  const cfg = entry.inject.nodeProps as {
                    readonly nodeKey: string;
                  };
                  if (child[cfg.nodeKey] === undefined) return false;
                  const targetPlugins =
                    entry.targetPlugins ??
                    (entry.inject.targetPlugins as
                      | readonly unknown[]
                      | undefined);
                  return matchesInjectTargetPlugin(targetPlugins, child.type);
                });
                if (matchingEntries.length > 0) {
                  const domNode = resolveNativeInjectDomNode(child, candPath);
                  if (domNode) {
                    applyNativeInjectEntries(
                      appliedNativeKeyedInjects,
                      domNode,
                      child,
                      candPath,
                      matchingEntries
                    );
                  }
                }
                if (child.children.length > 0) {
                  visit(child.children, candPath);
                }
              }
            };
            visit(editor.read.children(root), []);
          }
        }
        const dynamicEntries = injects.filter((entry) => {
          const cfg = entry.inject.nodeProps as
            | {
                readonly nodeKey?: string;
                readonly transformProps?: unknown;
              }
            | undefined;
          return (
            typeof cfg?.transformProps === 'function' &&
            cfg.nodeKey === undefined
          );
        });
        if (dynamicEntries.length === 0) return;
        const sel = editor.read.selection();
        if (!sel || sel.kind !== 'text') return;
        const selRootKey = sel.root ?? 'main';
        if (selRootKey !== viewRootKey) return;
        const anchorBlockPath = sel.anchor.path.slice(0, -1);
        if (anchorBlockPath.length === 0) return;
        for (let len = anchorBlockPath.length; len >= 1; len -= 1) {
          const candPath = anchorBlockPath.slice(0, len);
          const candNode = editor.read.node(candPath, root);
          if (!candNode || !isElementNode(candNode)) continue;
          const domNode = resolveNativeInjectDomNode(candNode, candPath);
          if (!domNode) continue;
          applyNativeInjectEntries(
            appliedNativeDynamicInjects,
            domNode,
            candNode,
            candPath,
            dynamicEntries
          );
        }
      };

      let hadOwnFocus = el.ownerDocument.activeElement === el;
      const onOwnFocusIn = (rawEv: Event) => {
        if (!isTargetWithinThisEditable(rawEv.target)) return;
        const focusEl =
          rawEv.target instanceof Element
            ? rawEv.target
            : rawEv.target instanceof Node
              ? rawEv.target.parentElement
              : null;
        const nsf = resolveNodeSelectionFocusElement(
          propsRef.current.nodeSelectionFocus
        );
        const isNsfTarget = Boolean(
          focusEl && nsf && (focusEl === nsf || nsf.contains(focusEl))
        );
        const isNonEditableOrControl = Boolean(
          !isNsfTarget && focusEl && isNonEditableOrEmbeddedControl(focusEl)
        );
        if (!isNonEditableOrControl) {
          inactiveCoordinator.setVisible(inactiveSelectionStore, false);
          hadOwnFocus = true;
          recordFocusedRootEditable(editor, viewRootKey, el);
        }
        notifyRootFocusListeners(editor);
        syncNativeInjectNodeProps();
      };
      const onOwnFocusOut = (rawEv: Event) => {
        const ev = rawEv as FocusEvent;
        if (!isTargetWithinThisEditable(ev.target)) return;
        if (!isTargetWithinThisEditable(ev.relatedTarget)) {
          if (!(ev.target instanceof Node) || ev.target.isConnected) {
            hadOwnFocus = false;
          }
          inactiveCoordinator.resolveBlur(
            inactiveSelectionStore,
            ev.relatedTarget
          );
        }
        notifyRootFocusListeners(editor);
        syncNativeInjectNodeProps();
      };
      const onDocNodeFocusIn = (rawEv: Event) => {
        const nsf = resolveNodeSelectionFocusElement(
          propsRef.current.nodeSelectionFocus
        );
        if (
          !nsf ||
          !(rawEv.target instanceof Node) ||
          (rawEv.target !== nsf && !nsf.contains(rawEv.target))
        ) {
          return;
        }
        hadOwnFocus = true;
        inactiveCoordinator.setVisible(inactiveSelectionStore, false);
        recordFocusedRootEditable(editor, viewRootKey, el);
        notifyRootFocusListeners(editor);
      };
      const onDocNodeFocusOut = (rawEv: Event) => {
        const nsf = resolveNodeSelectionFocusElement(
          propsRef.current.nodeSelectionFocus
        );
        if (
          !nsf ||
          !(rawEv.target instanceof Node) ||
          (rawEv.target !== nsf && !nsf.contains(rawEv.target))
        ) {
          return;
        }
        const ev = rawEv as FocusEvent;
        if (!isTargetWithinThisEditable(ev.relatedTarget)) {
          if (!(ev.target instanceof Node) || ev.target.isConnected) {
            hadOwnFocus = false;
          }
          inactiveCoordinator.resolveBlur(
            inactiveSelectionStore,
            ev.relatedTarget
          );
        }
        notifyRootFocusListeners(editor);
      };
      const onEditablePointerDownTrack = (rawEv: Event) => {
        if (isTargetWithinThisEditable(rawEv.target)) {
          pointerDownInEditableRef.current = true;
        }
      };
      const onDocPointerUpTrack = () => {
        pointerDownInEditableRef.current = false;
      };
      el.addEventListener('pointerdown', onEditablePointerDownTrack, true);
      el.addEventListener('mousedown', onEditablePointerDownTrack, true);
      el.ownerDocument.addEventListener('pointerup', onDocPointerUpTrack, true);
      el.ownerDocument.addEventListener(
        'pointercancel',
        onDocPointerUpTrack,
        true
      );
      el.ownerDocument.addEventListener('mouseup', onDocPointerUpTrack, true);
      el.addEventListener('focusin', onOwnFocusIn);
      el.addEventListener('focusout', onOwnFocusOut);
      syncNativeInjectNodeProps(true);
      syncNativeInjectNodePropsRef.current = syncNativeInjectNodeProps;
      el.ownerDocument.addEventListener('focusin', onDocNodeFocusIn, true);
      el.ownerDocument.addEventListener('focusout', onDocNodeFocusOut, true);

      const domPortObj = editor.getPort(DOMHostPort) as
        | {
            blur?: () => void;
            editable?: () => HTMLElement | null;
            findEventRange?: (event: unknown) => unknown;
            focus?: (opts?: {
              readonly preventScroll?: boolean;
              readonly root?: string;
            }) => boolean;
            isFocused?: () => boolean;
            redrawBlocks?: (keys?: ReadonlyArray<string | number>) => void;
            resolveEventRange?: (event: unknown) => unknown;
            reveal?: (target: unknown, options?: unknown) => boolean;
            root?: () => HTMLElement | null;
            scrollIntoView?: (
              target?: unknown,
              opts?: {
                readonly scrollMargin?: { readonly top?: number };
              }
            ) => () => void;
          }
        | undefined;
      if (
        domPortObj &&
        (domPortObj.root?.() === el || domPortObj.editable?.() === el)
      ) {
        ownDomHostPortRef.current = domPortObj;
      }
      const origPortBlur = domPortObj?.blur;
      const origPortFindEventRange = domPortObj?.findEventRange;
      const origPortFocus = domPortObj?.focus;
      const origPortIsFocused = domPortObj?.isFocused;
      const origPortRedrawBlocks = domPortObj?.redrawBlocks;
      const origPortResolveEventRange = domPortObj?.resolveEventRange;
      const origPortReveal = domPortObj?.reveal;
      const origPortScrollIntoView = domPortObj?.scrollIntoView;
      const resolveLocalEventRange = (rawEvent: unknown): Selection | null => {
        const ev = rawEvent as {
          readonly clientX?: unknown;
          readonly clientY?: unknown;
          readonly target?: unknown;
        } | null;
        const toRootedRange = (pt: Point): Selection => {
          const rooted: Point =
            normViewRoot !== undefined ? { ...pt, root: normViewRoot } : pt;
          return {
            anchor: rooted,
            focus: rooted,
            kind: 'text',
            ...(normViewRoot !== undefined ? { root: normViewRoot } : {}),
          };
        };
        const getLocalBlock = (idx: number) =>
          editor.read.blockAt(idx, normViewRoot);
        const hasCoords =
          typeof ev?.clientX === 'number' &&
          typeof ev?.clientY === 'number' &&
          Number.isFinite(ev.clientX) &&
          Number.isFinite(ev.clientY);
        if (hasCoords) {
          const x = ev.clientX;
          const y = ev.clientY;
          const doc = el.ownerDocument;
          const blockCount = editor.read.blockCount(normViewRoot);
          let blockAtYIdx = -1;
          let blockAtYEl: HTMLElement | null = null;
          let firstIdx = -1;
          let firstEl: HTMLElement | null = null;
          let firstTop = Number.POSITIVE_INFINITY;
          let lastIdx = -1;
          let lastEl: HTMLElement | null = null;
          let lastBottom = Number.NEGATIVE_INFINITY;
          for (let i = 0; i < blockCount; i += 1) {
            const bEl = handle.getBlockElement(i);
            if (!bEl || !bEl.isConnected) continue;
            const bRect = bEl.getBoundingClientRect();
            if (bRect.height <= 0 && bRect.width <= 0) continue;
            if (firstIdx === -1) {
              firstIdx = i;
              firstEl = bEl;
              firstTop = bRect.top;
            }
            lastIdx = i;
            lastEl = bEl;
            lastBottom = bRect.bottom;
            if (y >= bRect.top - 2 && y <= bRect.bottom + 2) {
              blockAtYIdx = i;
              blockAtYEl = bEl;
              break;
            }
          }
          if (blockAtYIdx === -1) {
            if (firstEl && y < firstTop) {
              blockAtYIdx = firstIdx;
              blockAtYEl = firstEl;
            } else if (lastEl && y > lastBottom) {
              blockAtYIdx = lastIdx;
              blockAtYEl = lastEl;
            }
          }
          let probeX = x;
          let lineMinLeft: number | null = null;
          const blockNode =
            blockAtYIdx >= 0 ? getLocalBlock(blockAtYIdx) : null;
          const isNonVoidBlock = Boolean(
            blockNode &&
            isElementNode(blockNode) &&
            !editor.kit.schema.isVoid(blockNode.type)
          );
          if (blockAtYEl && blockNode && isNonVoidBlock) {
            const lastPt = findLastLeafPoint(
              isElementNode(blockNode) ? blockNode.children : [blockNode],
              [blockAtYIdx]
            ) ?? { offset: 0, path: [blockAtYIdx, 0] };
            let lineMaxRight: number | null = null;
            let hasLineBelow = false;
            const considerRect = (r: DOMRect | null | undefined) => {
              if (!r || (r.width <= 0 && r.height <= 0)) return;
              if (y >= r.top - 4 && y <= r.bottom + 4) {
                if (lineMaxRight === null || r.right > lineMaxRight) {
                  lineMaxRight = r.right;
                }
                if (lineMinLeft === null || r.left < lineMinLeft) {
                  lineMinLeft = r.left;
                }
              } else if (r.top > y + 4) {
                hasLineBelow = true;
              }
            };
            try {
              const contentRange = doc.createRange();
              contentRange.selectNodeContents(blockAtYEl);
              for (const r of Array.from(contentRange.getClientRects())) {
                considerRect(r);
              }
            } catch {
              // ignore range measurement errors
            }
            for (const inlineEl of blockAtYEl.querySelectorAll<HTMLElement>(
              '[data-editor-inline="true"], [data-editor-void="true"]'
            )) {
              considerRect(inlineEl.getBoundingClientRect());
            }
            if (lineMaxRight !== null && x >= lineMaxRight - 1) {
              if (!hasLineBelow) {
                return toRootedRange(lastPt);
              }
              const bRect = blockAtYEl.getBoundingClientRect();
              probeX = Math.max(bRect.left + 1, lineMaxRight - 1);
            }
          }
          const docAny = doc as Document & {
            caretPositionFromPoint?: (
              cx: number,
              cy: number
            ) => { readonly offset: number; readonly offsetNode: Node } | null;
          };
          let domNode: Node | null = null;
          let domOff = 0;
          if (typeof docAny.caretPositionFromPoint === 'function') {
            const pos = docAny.caretPositionFromPoint(probeX, y);
            if (pos?.offsetNode && el.contains(pos.offsetNode)) {
              domNode = pos.offsetNode;
              domOff = pos.offset;
            }
          }
          if (!domNode) {
            const caretRangeFromPointFn = readLegacyCaretRangeFromPoint(doc);
            const r = caretRangeFromPointFn?.call(doc, probeX, y) ?? null;
            if (r?.startContainer && el.contains(r.startContainer)) {
              domNode = r.startContainer;
              domOff = r.startOffset;
            }
          }
          if (domNode) {
            const domEl =
              domNode instanceof Element ? domNode : domNode.parentElement;
            const inlineVoidEl = domEl?.closest<HTMLElement>(
              '[data-editor-inline="true"][data-editor-void="true"]'
            );
            if (
              inlineVoidEl &&
              blockAtYEl &&
              blockNode &&
              isNonVoidBlock &&
              blockAtYEl.contains(inlineVoidEl)
            ) {
              const vRect = inlineVoidEl.getBoundingClientRect();
              if (x >= vRect.left + vRect.width / 2) {
                const nextSib = inlineVoidEl.nextSibling;
                const nextPt = nextSib
                  ? fromDOMPoint(
                      el,
                      getLocalBlock,
                      nextSib,
                      0,
                      blockAtYIdx >= 0 ? blockAtYIdx : undefined
                    )
                  : null;
                const fallbackLast = findLastLeafPoint(
                  isElementNode(blockNode) ? blockNode.children : [blockNode],
                  [blockAtYIdx]
                ) ?? { offset: 0, path: [blockAtYIdx, 0] };
                return toRootedRange(nextPt ?? fallbackLast);
              }
            }
            const resolved = fromDOMPoint(
              el,
              getLocalBlock,
              domNode,
              domOff,
              blockAtYIdx >= 0 ? blockAtYIdx : undefined
            );
            if (resolved) return toRootedRange(resolved);
          }
          if (blockNode && blockAtYIdx >= 0) {
            const childrenOfBlock = isElementNode(blockNode)
              ? blockNode.children
              : [blockNode];
            const edgePt =
              lineMinLeft !== null && x <= lineMinLeft
                ? {
                    offset: 0,
                    path: findFirstLeafPath(childrenOfBlock, [blockAtYIdx]) ?? [
                      blockAtYIdx,
                      0,
                    ],
                  }
                : (findLastLeafPoint(childrenOfBlock, [blockAtYIdx]) ?? {
                    offset: 0,
                    path: [blockAtYIdx, 0],
                  });
            return toRootedRange(edgePt);
          }
        }
        const targetNode = ev?.target instanceof Node ? ev.target : null;
        if (targetNode && el.contains(targetNode)) {
          const resolved = fromDOMPoint(el, getLocalBlock, targetNode, 0);
          if (resolved) return toRootedRange(resolved);
        }
        return null;
      };
      RESOLVE_EVENT_RANGE_BY_EDITABLE.set(el, resolveLocalEventRange);
      const tryRevealExternalText = (
        target: unknown,
        opts?: { readonly scrollMargin?: { readonly top?: number } }
      ): boolean => {
        let targetPath: Path | null = null;
        let extSel: { readonly anchor: number; readonly focus: number } | null =
          null;
        if (Array.isArray(target) && typeof target[0] === 'number') {
          targetPath = target as Path;
          extSel = { anchor: 0, focus: 0 };
        } else if (target && typeof target === 'object') {
          const rec = target as Record<string, unknown>;
          if (
            rec.anchor &&
            rec.focus &&
            typeof rec.anchor === 'object' &&
            typeof rec.focus === 'object'
          ) {
            const a = rec.anchor as Point & { readonly root?: string };
            const f = rec.focus as Point & { readonly root?: string };
            const rawTargetRoot =
              typeof rec.root === 'string'
                ? rec.root
                : typeof a.root === 'string'
                  ? a.root
                  : typeof f.root === 'string'
                    ? f.root
                    : undefined;
            const tRoot = rawTargetRoot === 'main' ? undefined : rawTargetRoot;
            if (tRoot === normViewRoot && Array.isArray(a.path)) {
              if (Array.isArray(f.path) && pathEquals(a.path, f.path)) {
                targetPath = a.path;
                extSel = { anchor: a.offset, focus: f.offset };
              } else if (externalTextRuntime.hasEntryAtLeafPath(a.path)) {
                targetPath = a.path;
                extSel = { anchor: a.offset, focus: a.offset };
              }
            }
          } else if (
            Array.isArray(rec.path) &&
            typeof rec.offset === 'number'
          ) {
            targetPath = rec.path as Path;
            extSel = { anchor: rec.offset, focus: rec.offset };
          }
        }
        if (!targetPath || !extSel || targetPath.length === 0) return false;
        if (
          !externalTextRuntime.hasEntryAtLeafPath(targetPath) &&
          !(
            targetPath.length === 1 &&
            externalTextRuntime.hasEntryAtLeafPath([targetPath[0], 0])
          )
        ) {
          return false;
        }
        origPortReveal?.([targetPath[0]]);
        const rect = externalTextRuntime.scrollIntoView(targetPath, extSel);
        if (rect) {
          const win = el.ownerDocument.defaultView;
          const marginTop = opts?.scrollMargin?.top ?? 0;
          let curTop = rect.top;
          let curBottom = rect.bottom;
          const scrollers: HTMLElement[] = [];
          const seen = new Set<HTMLElement>();
          if (
            resolvedScrollContainer &&
            resolvedScrollContainer !== el.ownerDocument.documentElement
          ) {
            scrollers.push(resolvedScrollContainer);
            seen.add(resolvedScrollContainer);
          }
          if (win?.getComputedStyle) {
            let cur: HTMLElement | null = el;
            while (
              cur &&
              cur !== el.ownerDocument.body &&
              cur !== el.ownerDocument.documentElement
            ) {
              if (
                !seen.has(cur) &&
                isScrollableOverflow(win.getComputedStyle(cur).overflowY) &&
                cur.scrollHeight > cur.clientHeight + 1
              ) {
                scrollers.push(cur);
                seen.add(cur);
              }
              cur = cur.parentElement;
            }
          }
          for (const scroller of scrollers) {
            const sr = scroller.getBoundingClientRect();
            const visTop = sr.top + scroller.clientTop + marginTop;
            const visBot = sr.top + scroller.clientTop + scroller.clientHeight;
            let delta = 0;
            if (curTop < visTop) {
              delta = -(visTop - curTop + 8);
            } else if (curBottom > visBot) {
              delta = curBottom - visBot + 8;
            }
            if (delta !== 0) {
              const prevScrollTop = scroller.scrollTop;
              scroller.scrollTop = Math.max(0, prevScrollTop + delta);
              const actualDelta = scroller.scrollTop - prevScrollTop;
              curTop -= actualDelta;
              curBottom -= actualDelta;
            }
          }
          if (win) {
            const visTop = marginTop;
            const visBot = win.innerHeight;
            if (curTop < visTop) {
              win.scrollBy(0, -(visTop - curTop + 8));
            } else if (curBottom > visBot) {
              win.scrollBy(0, curBottom - visBot + 8);
            }
          }
        }
        return true;
      };
      const extractTargetRootForReveal = (
        target: unknown
      ): string | undefined => {
        if (!target || typeof target !== 'object') return undefined;
        const rec = target as Record<string, unknown>;
        const raw =
          typeof rec.root === 'string'
            ? rec.root
            : typeof (rec.anchor as { readonly root?: unknown } | undefined)
                  ?.root === 'string'
              ? (rec.anchor as { readonly root?: string }).root
              : typeof (rec.focus as { readonly root?: unknown } | undefined)
                    ?.root === 'string'
                ? (rec.focus as { readonly root?: string }).root
                : undefined;
        return raw === 'main' ? undefined : raw;
      };
      const viewportGetter = () => propsRef.current.viewport;
      const modelEditorForViewport = unwrapModelEditorForRootFocus(editor);
      let viewportMapForModel = MOUNTED_ROOT_VIEWPORTS.get(
        modelEditorForViewport
      );
      if (!viewportMapForModel) {
        viewportMapForModel = new Map();
        MOUNTED_ROOT_VIEWPORTS.set(modelEditorForViewport, viewportMapForModel);
      }
      viewportMapForModel.set(viewRootKey, viewportGetter);
      const extractTargetPathForReveal = (target: unknown): Path | null => {
        if (Array.isArray(target)) return target as Path;
        if (target && typeof target === 'object') {
          const rec = target as Record<string, unknown>;
          if (
            rec.anchor &&
            typeof rec.anchor === 'object' &&
            Array.isArray((rec.anchor as { readonly path?: unknown }).path)
          ) {
            return (rec.anchor as { readonly path: Path }).path;
          }
          if (Array.isArray(rec.path)) {
            return rec.path as Path;
          }
        }
        return null;
      };
      const tryRevealHiddenBoundary = (target: unknown): boolean => {
        if (hiddenBoundaryRegistry.entries.size === 0) return false;
        const targetPath = extractTargetPathForReveal(target);
        if (!targetPath || targetPath.length === 0) return false;
        let materialized = false;
        for (const entry of hiddenBoundaryRegistry.entries.values()) {
          if (isPathInHiddenBoundary(targetPath, entry)) {
            entry.onMaterialize?.({
              boundary: { boundaryId: entry.boundaryId },
              reason: 'reveal',
            });
            materialized = true;
          }
        }
        return materialized;
      };
      const isSubView =
        Boolean(EDITOR_INTERNALS.get(editor)?.parentEditor) &&
        !isNestedContentRoot;
      if (domPortObj) {
        if (origPortFocus) {
          const focusEditableWithSuppress = (
            targetEl: HTMLElement | null,
            selRoot: string,
            selToRestore: Selection | null,
            focusAction: () => boolean
          ): boolean => {
            const suppressEls =
              targetEl && targetEl !== el
                ? [targetEl, el]
                : targetEl
                  ? [targetEl]
                  : [el];
            const releaseSuppress = acquireVirtualHideSuppress(suppressEls);
            let focused = false;
            try {
              focused = focusAction();
              if (targetEl && targetEl.isConnected) {
                recordFocusedRootEditable(editor, selRoot, targetEl);
                notifyRootFocusListeners(editor);
                if (selToRestore && selToRestore.kind === 'text') {
                  writeSelectionToMountedEditable(
                    editor,
                    selRoot,
                    targetEl,
                    selToRestore
                  );
                }
              }
            } finally {
              releaseSuppress();
            }
            return focused;
          };
          domPortObj.focus = (focusOpts) => {
            if (isSubView) {
              return origPortFocus(focusOpts);
            }
            const reqRoot =
              focusOpts && typeof focusOpts.root === 'string'
                ? focusOpts.root
                : undefined;
            const curSel = editor.read.selection();
            const selRootKey = curSel ? (curSel.root ?? 'main') : null;
            const targetRootKey = reqRoot ?? selRootKey ?? viewRootKey;
            const targetEditable =
              targetRootKey === viewRootKey
                ? el
                : getMountedRootEditable(editor, targetRootKey);
            const targetSel =
              curSel && selRootKey === targetRootKey
                ? curSel
                : getSavedRootSelection(editor, targetRootKey);
            const nsf = targetEditable
              ? NODE_SELECTION_FOCUS_BY_EDITABLE.get(targetEditable)?.()
              : null;
            const useNodeFocus =
              Boolean(nsf && nsf.isConnected) &&
              ((curSel?.kind === 'node' && selRootKey === targetRootKey) ||
                (targetEditable?.getAttribute('data-editor-root-structure') ===
                  'set' &&
                  (!curSel ||
                    curSel.kind !== 'text' ||
                    selRootKey !== targetRootKey)));
            if (useNodeFocus && nsf) {
              nsf.focus({ preventScroll: focusOpts?.preventScroll ?? true });
              if (targetEditable) {
                recordFocusedRootEditable(
                  editor,
                  targetRootKey,
                  targetEditable
                );
              }
              notifyRootFocusListeners(editor);
              const active = el.ownerDocument.activeElement;
              return active === nsf || nsf.contains(active);
            }
            activateLazyWidgetsAtSelection();
            if (targetRootKey !== viewRootKey) {
              const targetView = getMountedRootView(editor, targetRootKey);
              const targetDomPort = targetView?.getPort(DOMHostPort) as
                | {
                    readonly focus?: (opts?: {
                      readonly preventScroll?: boolean;
                      readonly root?: string;
                    }) => boolean;
                  }
                | undefined;
              const targetFocus = targetDomPort?.focus;
              if (
                targetDomPort &&
                targetDomPort !== domPortObj &&
                typeof targetFocus === 'function'
              ) {
                return focusEditableWithSuppress(
                  targetEditable,
                  targetRootKey,
                  targetSel,
                  () =>
                    targetFocus.call(targetDomPort, {
                      ...focusOpts,
                      root: targetRootKey,
                    })
                );
              }
              if (targetEditable && targetEditable.isConnected) {
                return focusEditableWithSuppress(
                  targetEditable,
                  targetRootKey,
                  targetSel,
                  () => {
                    targetEditable.focus({
                      preventScroll: focusOpts?.preventScroll ?? false,
                    });
                    const active = targetEditable.ownerDocument.activeElement;
                    return Boolean(
                      active &&
                      (active === targetEditable ||
                        targetEditable.contains(active))
                    );
                  }
                );
              }
              return focusEditableWithSuppress(
                targetEditable,
                targetRootKey,
                targetSel,
                () =>
                  origPortFocus({
                    ...focusOpts,
                    root: targetRootKey,
                  })
              );
            }
            return focusEditableWithSuppress(el, viewRootKey, targetSel, () =>
              origPortFocus(focusOpts)
            );
          };
        }
        if (origPortBlur) {
          domPortObj.blur = () => {
            const active = el.ownerDocument.activeElement;
            const nsf = resolveNodeSelectionFocusElement(
              propsRef.current.nodeSelectionFocus
            );
            if (nsf && active && (active === nsf || nsf.contains(active))) {
              if (active instanceof HTMLElement) active.blur();
              else nsf.blur();
              notifyRootFocusListeners(editor);
              return;
            }
            origPortBlur();
          };
        }
        if (origPortIsFocused) {
          domPortObj.isFocused = () => {
            if (isSubView) {
              return origPortIsFocused();
            }
            const active = el.ownerDocument.activeElement;
            if (
              active &&
              active !== el &&
              el.contains(active) &&
              isInsideNonEditableDescendant(el, active)
            ) {
              const nsf = resolveNodeSelectionFocusElement(
                propsRef.current.nodeSelectionFocus
              );
              if (!(nsf && (active === nsf || nsf.contains(active)))) {
                return false;
              }
            }
            return (
              origPortIsFocused() || isAnyMountedRootEditableFocused(editor)
            );
          };
        }
        if (origPortReveal) {
          domPortObj.reveal = (target, scrollOpts) => {
            const shouldScroll = !(
              scrollOpts &&
              typeof scrollOpts === 'object' &&
              (scrollOpts as { readonly scroll?: unknown }).scroll === false
            );
            if (tryRevealExternalText(target)) return true;
            if (tryRevealHiddenBoundary(target)) return true;
            const targetPath = extractTargetPathForReveal(target);
            const ownViewport = propsRef.current.viewport;
            if (
              ownViewport &&
              typeof ownViewport.reveal === 'function' &&
              targetPath &&
              targetPath.length > 0 &&
              ownViewport.reveal(targetPath, 'auto')
            ) {
              return true;
            }
            const pagedPlan = isPagedVirtualizedRef.current
              ? paginationBridgeRef.current?.pagedViewportPlan
              : null;
            if (normViewRoot === undefined) {
              const targetRoot = extractTargetRootForReveal(target);
              if (targetRoot !== undefined) {
                const ownerIdx = resolveMainOwnerBlockIndex(targetRoot);
                if (ownerIdx !== null) {
                  if (pagedPlan) {
                    setPromotedPagedIndexes([ownerIdx]);
                    handle.pinBlock?.(ownerIdx, 'widget');
                    pagedWidgetPinsRef.current.add(ownerIdx);
                    if (shouldScroll) {
                      pagedPlan.scrollToPath([ownerIdx], 'center', 72);
                    }
                    paginationBridgeRef.current?.notifyMountedBlocksChanged();
                  } else {
                    syncSelectionPins([ownerIdx]);
                    origPortReveal([ownerIdx], scrollOpts);
                  }
                }
                const nestedViewport = getMountedRootViewport(
                  editor,
                  targetRoot
                );
                if (
                  nestedViewport &&
                  typeof nestedViewport.reveal === 'function' &&
                  targetPath &&
                  targetPath.length > 0 &&
                  nestedViewport.reveal(targetPath, 'auto')
                ) {
                  return true;
                }
                if (pagedPlan && ownerIdx !== null) {
                  return true;
                }
              }
              if (
                pagedPlan &&
                targetPath &&
                targetPath.length > 0 &&
                typeof targetPath[0] === 'number'
              ) {
                const targetIdx = targetPath[0];
                setPromotedPagedIndexes([targetIdx]);
                handle.pinBlock?.(targetIdx, 'widget');
                pagedWidgetPinsRef.current.add(targetIdx);
                if (shouldScroll) {
                  pagedPlan.scrollToPath([targetIdx], 'center', 72);
                }
                paginationBridgeRef.current?.notifyMountedBlocksChanged();
                return true;
              }
            }
            return origPortReveal(target, scrollOpts);
          };
        }
        if (origPortScrollIntoView) {
          domPortObj.scrollIntoView = (target, opts) => {
            if (tryRevealExternalText(target, opts)) return () => {};
            tryRevealHiddenBoundary(target);
            const blockOpt = (opts as { readonly block?: unknown } | undefined)
              ?.block;
            const revealAlign: 'auto' | 'center' | 'end' | 'start' =
              blockOpt === 'start' ||
              blockOpt === 'center' ||
              blockOpt === 'end'
                ? blockOpt
                : 'auto';
            const targetPath = extractTargetPathForReveal(target);
            const ownViewport = propsRef.current.viewport;
            if (
              ownViewport &&
              typeof ownViewport.reveal === 'function' &&
              targetPath &&
              targetPath.length > 0
            ) {
              ownViewport.reveal(targetPath, revealAlign);
            }
            const pagedPlan = isPagedVirtualizedRef.current
              ? paginationBridgeRef.current?.pagedViewportPlan
              : null;
            if (normViewRoot === undefined) {
              const targetRoot = extractTargetRootForReveal(target);
              if (targetRoot !== undefined) {
                const ownerIdx = resolveMainOwnerBlockIndex(targetRoot);
                if (ownerIdx !== null) {
                  if (pagedPlan) {
                    setPromotedPagedIndexes([ownerIdx]);
                    handle.pinBlock?.(ownerIdx, 'widget');
                    pagedWidgetPinsRef.current.add(ownerIdx);
                    pagedPlan.scrollToPath(
                      [ownerIdx],
                      'auto',
                      opts?.scrollMargin?.top ?? 0
                    );
                    paginationBridgeRef.current?.notifyMountedBlocksChanged();
                  } else {
                    syncSelectionPins([ownerIdx]);
                    origPortReveal?.([ownerIdx]);
                  }
                }
                const nestedViewport = getMountedRootViewport(
                  editor,
                  targetRoot
                );
                if (
                  nestedViewport &&
                  typeof nestedViewport.reveal === 'function' &&
                  targetPath &&
                  targetPath.length > 0
                ) {
                  nestedViewport.reveal(targetPath, revealAlign);
                }
                if (pagedPlan) return () => {};
              }
              if (
                pagedPlan &&
                targetPath &&
                targetPath.length > 0 &&
                typeof targetPath[0] === 'number'
              ) {
                const targetIdx = targetPath[0];
                setPromotedPagedIndexes([targetIdx]);
                handle.pinBlock?.(targetIdx, 'widget');
                pagedWidgetPinsRef.current.add(targetIdx);
                pagedPlan.scrollToPath(
                  [targetIdx],
                  'auto',
                  opts?.scrollMargin?.top ?? 0
                );
                paginationBridgeRef.current?.notifyMountedBlocksChanged();
                return () => {};
              }
            }
            return origPortScrollIntoView(target, opts);
          };
        }
        const delegateEventRange = (
          origFn: (event: unknown) => unknown,
          rawEvent: unknown
        ) => {
          const target = (rawEvent as { readonly target?: unknown } | null)
            ?.target;
          if (target instanceof Node) {
            const targetEl =
              target instanceof Element ? target : target.parentElement;
            const targetEditable =
              targetEl?.closest<HTMLElement>('[data-editor="true"]') ?? null;
            if (targetEditable && targetEditable !== el) {
              const resolver =
                RESOLVE_EVENT_RANGE_BY_EDITABLE.get(targetEditable);
              if (resolver) return resolver(rawEvent);
            }
          }
          return origFn(rawEvent);
        };
        if (origPortFindEventRange) {
          domPortObj.findEventRange = (rawEvent) =>
            delegateEventRange(origPortFindEventRange, rawEvent);
        }
        if (origPortResolveEventRange) {
          domPortObj.resolveEventRange = (rawEvent) =>
            delegateEventRange(origPortResolveEventRange, rawEvent);
        }
        if (origPortRedrawBlocks) {
          domPortObj.redrawBlocks = (keys) => {
            origPortRedrawBlocks(keys);
            setPortalState((prev) => {
              if (Array.isArray(keys) && keys.length > 0) {
                const keySet = new Set(keys.map(String));
                const nextGens = new Map(prev.redrawKeyGens);
                for (const ks of keySet) {
                  nextGens.set(ks, (nextGens.get(ks) ?? 0) + 1);
                }
                for (const [holeKey, hole] of prev.map) {
                  const holeKeyStr = String(holeKey);
                  if (keySet.has(holeKeyStr)) continue;
                  let cur: HTMLElement | null = hole.container.parentElement;
                  while (cur && cur !== el) {
                    const curKey =
                      cur.getAttribute('data-editor-node-key') ??
                      cur.getAttribute('data-widget-key') ??
                      cur.getAttribute('data-node-key');
                    if (curKey && keySet.has(curKey)) {
                      nextGens.set(
                        holeKeyStr,
                        (nextGens.get(holeKeyStr) ?? 0) + 1
                      );
                      break;
                    }
                    cur = cur.parentElement;
                  }
                }
                return { ...prev, redrawKeyGens: nextGens };
              }
              return { ...prev, redrawAllGen: prev.redrawAllGen + 1 };
            });
          };
        }
      }

      const parentEditorOfView = (editor as { readonly editor?: Editor })
        .editor;
      const isProjectedView =
        typeof editor.read.view.isProjected === 'function'
          ? Boolean(editor.read.view.isProjected())
          : false;
      const parentSessionForDomPort =
        parentEditorOfView &&
        parentEditorOfView !== editor &&
        (root === undefined || root === 'main') &&
        !isProjectedView
          ? (parentEditorOfView.getSession() as {
              readonly getPort?: (
                token: typeof DOMHostPort
              ) => { readonly isReadOnly?: () => boolean } | undefined;
              readonly replacePort?: (
                token: typeof DOMHostPort,
                impl: unknown
              ) => void;
              readonly unregisterPort?: (
                token: typeof DOMHostPort,
                impl: unknown
              ) => void;
            })
          : null;
      let forwardedParentDomPort: object | null = null;
      if (
        parentSessionForDomPort &&
        domPortObj &&
        typeof parentSessionForDomPort.getPort === 'function' &&
        typeof parentSessionForDomPort.replacePort === 'function'
      ) {
        const existingParentPort = parentSessionForDomPort.getPort(DOMHostPort);
        const existingParentReadOnly = Boolean(
          existingParentPort?.isReadOnly?.() ||
          (existingParentPort &&
            typeof existingParentPort === 'object' &&
            FORWARDED_DOM_PORT_READONLY_GETTER.get(existingParentPort)?.())
        );
        if (
          !existingParentPort ||
          (existingParentReadOnly && !effectiveReadOnlyRef.current)
        ) {
          forwardedParentDomPort = new Proxy(domPortObj, {
            get(target, prop) {
              if (prop === 'isReadOnly') return () => false;
              const value = Reflect.get(target, prop, target);
              return typeof value === 'function' ? value.bind(target) : value;
            },
          });
          FORWARDED_DOM_PORT_READONLY_GETTER.set(
            forwardedParentDomPort,
            () => effectiveReadOnlyRef.current
          );
          parentSessionForDomPort.replacePort(
            DOMHostPort,
            forwardedParentDomPort
          );
        }
      }

      const browserHandleObj = (
        el as unknown as Record<string, Record<string, unknown> | undefined>
      )[BROWSER_HANDLE_KEY];
      const prevGetExternalTextMetrics =
        browserHandleObj?.getExternalTextMetrics;
      if (browserHandleObj && typeof browserHandleObj === 'object') {
        browserHandleObj.getExternalTextMetrics = () =>
          externalTextRuntime.metrics();
      }
      const unsubEditor = editor.subscribeCommit((commit) => {
        externalTextRuntime.commit(commit);
        if (inactiveSelectionStore.getSnapshot()) {
          syncInactiveSelectionDomAttrs(el);
        }
        const commitOrigin = commit.meta?.origin ?? '';
        const isHistoryCommit =
          commitOrigin === 'history:undo' || commitOrigin === 'history:redo';
        const selNow = editor.read.selection();
        if (
          commit.selectionChanged &&
          selNow?.kind === 'node' &&
          (selNow.root ?? 'main') === viewRootKey
        ) {
          const nsf = resolveNodeSelectionFocusElement(
            propsRef.current.nodeSelectionFocus
          );
          if (nsf && nsf.isConnected) {
            const active = el.ownerDocument.activeElement;
            if (
              active &&
              (active === el ||
                (el.contains(active) &&
                  active.closest('[data-editor="true"]') === el))
            ) {
              nsf.focus({ preventScroll: true });
              try {
                clearDOMSelection(el.ownerDocument.getSelection());
              } catch {
                // ignore selection clear errors
              }
            }
          }
        }

        const historyModel = unwrapModelEditorForRootFocus(editor);
        if (normViewRoot === undefined) {
          const historyStack =
            CROSS_ROOT_HISTORY_VIEW_SELECTIONS.get(historyModel);
          if (historyStack) {
            if (commitOrigin === 'history:undo') {
              const entry = historyStack.undo.pop();
              if (entry !== undefined) {
                historyStack.redo.push(entry);
                if (entry) {
                  RESTORED_HISTORY_VIEW_SEL_VERSION.set(
                    historyModel,
                    commit.version
                  );
                  writeProjectedViewSelection(editor, entry);
                  clearNativeSelectionInEditable();
                }
              }
            } else if (commitOrigin === 'history:redo') {
              const entry = historyStack.redo.pop();
              if (entry !== undefined) {
                historyStack.undo.push(entry);
                if (entry) {
                  writeProjectedViewSelection(editor, null);
                }
              }
            } else if (
              commit.docChanged &&
              commitOrigin !== 'input:crossRootReplace' &&
              commitOrigin !== 'input:crossRootEnter' &&
              commitOrigin !== 'input:cut' &&
              commitOrigin !== 'input:paste'
            ) {
              historyStack.undo.push(null);
              historyStack.redo.length = 0;
            }
          }
        }

        // Clear model-owned select-all marker once selection changes away from full-root select-all
        if (commit.selectionChanged || commit.docChanged) {
          const isRestoredHistoryViewSelCommit =
            commitOrigin === 'history:undo' &&
            RESTORED_HISTORY_VIEW_SEL_VERSION.get(historyModel) ===
              commit.version;
          if (
            getModelOwnedSelectAllRoot(editor) &&
            commitOrigin !== 'input:selectAll'
          ) {
            setModelOwnedSelectAllRoot(editor, null);
            if (!isRestoredHistoryViewSelCommit) {
              writeProjectedViewSelection(editor, null);
            }
            syncViewSelectionOverlay();
          }
          if (
            commit.selectionChanged &&
            commitOrigin !== 'input:shiftClick' &&
            commitOrigin !== 'input:selectAll' &&
            !commitOrigin.startsWith('input:crossRoot') &&
            !isRestoredHistoryViewSelCommit
          ) {
            const curVs = readProjectedViewSelection(editor);
            if (curVs && !curVs.viewportBacked) {
              writeProjectedViewSelection(editor, null);
            }
          }
        }

        const selRootKey = selNow ? (selNow.root ?? 'main') : null;
        const isContentRootHistoryJump = Boolean(
          selRootKey &&
          (selRootKey !== 'main'
            ? findChildRootOwnerInEditor(editor, selRootKey) !== null
            : viewRootKey !== 'main' &&
              (el.hasAttribute('data-editor-owner-root') ||
                findChildRootOwnerInEditor(editor, viewRootKey, el) !== null))
        );
        const createdRoots = new Set<string>();
        const deletedRoots = new Set<string>();
        const forkRootMap = new Map<string, string>();
        for (const step of commit.steps) {
          if (step.kind === 'rootOp') {
            if (step.op === 'create') createdRoots.add(step.root);
            else if (step.op === 'delete') deletedRoots.add(step.root);
          } else if (step.kind === 'setProps') {
            const prevRoots = step.prev?.childRoots;
            const nextRoots = step.next?.childRoots;
            if (
              prevRoots &&
              typeof prevRoots === 'object' &&
              !Array.isArray(prevRoots) &&
              nextRoots &&
              typeof nextRoots === 'object' &&
              !Array.isArray(nextRoots)
            ) {
              for (const [slotName, nextVal] of Object.entries(
                nextRoots as Record<string, unknown>
              )) {
                const prevVal = Object.hasOwn(prevRoots, slotName)
                  ? (prevRoots as Record<string, unknown>)[slotName]
                  : undefined;
                if (
                  typeof prevVal === 'string' &&
                  typeof nextVal === 'string' &&
                  prevVal !== nextVal
                ) {
                  forkRootMap.set(prevVal, nextVal);
                }
              }
            }
          }
        }
        if (createdRoots.size === 1 && deletedRoots.size === 1) {
          const [onlyCreated] = createdRoots;
          const [onlyDeleted] = deletedRoots;
          if (!forkRootMap.has(onlyDeleted)) {
            forkRootMap.set(onlyDeleted, onlyCreated);
          }
        }
        const hasRootForkStep = createdRoots.size > 0 || deletedRoots.size > 0;

        const restoreFocusToSelectionRoot = (targetRootKey: string) => {
          if (!selNow) return;
          const preferredByRoot =
            LAST_FOCUSED_EDITABLE_BY_ROOT.get(historyModel)?.get(
              targetRootKey
            ) ?? null;
          const focusedCopy = getFocusedContentRootCopy(editor);
          let preferredOwner: FocusedContentRootCopyRecord | null = null;
          if (focusedCopy) {
            const remappedOwnerRoot =
              focusedCopy.ownerRoot !== undefined
                ? (forkRootMap.get(focusedCopy.ownerRoot) ??
                  focusedCopy.ownerRoot)
                : undefined;
            const remappedChildRoot =
              focusedCopy.childRoot !== undefined
                ? (forkRootMap.get(focusedCopy.childRoot) ??
                  focusedCopy.childRoot)
                : undefined;
            if (focusedCopy.childRoot === targetRootKey) {
              preferredOwner =
                remappedOwnerRoot !== focusedCopy.ownerRoot
                  ? { ...focusedCopy, ownerRoot: remappedOwnerRoot }
                  : focusedCopy;
            } else if (
              remappedChildRoot === targetRootKey &&
              (!preferredByRoot || !preferredByRoot.isConnected)
            ) {
              preferredOwner = {
                ...focusedCopy,
                childRoot: targetRootKey,
                ownerRoot: remappedOwnerRoot,
              };
            }
          }

          if (
            preferredByRoot &&
            preferredByRoot.isConnected &&
            (preferredByRoot.getAttribute('data-editor-root') ?? 'main') !==
              targetRootKey
          ) {
            // The target editable is about to update its `root` prop in-place on the next React commit.
            PENDING_HISTORY_FOCUS_RESTORE.set(historyModel, {
              ...(preferredOwner?.ownerPath
                ? { ownerPath: preferredOwner.ownerPath }
                : {}),
              ...(preferredOwner?.ownerRoot
                ? { ownerRoot: preferredOwner.ownerRoot }
                : {}),
              ...(preferredOwner?.slot ? { slot: preferredOwner.slot } : {}),
              rootKey: targetRootKey,
              targetEl: preferredByRoot,
            });
            return;
          }

          let targetEl = getPreferredMountedRootEditable(
            editor,
            targetRootKey,
            preferredOwner
          );
          if (
            targetEl &&
            preferredOwner?.ownerPath &&
            preferredOwner.ownerPath.length > 0
          ) {
            const targetIdent = readEditableOwnerIdentity(
              editor,
              targetEl,
              targetRootKey
            );
            const ownerRootMatch =
              !preferredOwner.ownerRoot ||
              targetIdent?.ownerRoot === preferredOwner.ownerRoot;
            const ownerPathMatch = Boolean(
              targetIdent &&
              pathEquals(targetIdent.ownerPath, preferredOwner.ownerPath)
            );
            if (
              !ownerRootMatch ||
              !ownerPathMatch ||
              (targetEl.getAttribute('data-editor-root') ?? 'main') !==
                targetRootKey
            ) {
              targetEl = null;
            }
          }
          if (targetEl && targetEl.isConnected) {
            PENDING_HISTORY_FOCUS_RESTORE.delete(historyModel);
            const targetEditor = resolveEditorForRoot(
              editor,
              targetRootKey === 'main' ? undefined : targetRootKey
            );
            const applyFocus = () => {
              if (contractDisposed || !targetEl.isConnected) return;
              const latestSel = targetEditor.read.selection();
              if (!latestSel || (latestSel.root ?? 'main') !== targetRootKey) {
                return;
              }
              recordFocusedRootEditable(editor, targetRootKey, targetEl);
              targetEl.focus({ preventScroll: true });
              writeSelectionToMountedEditable(
                targetEditor,
                targetRootKey,
                targetEl,
                latestSel
              );
            };
            applyFocus();
            queueMicrotask(applyFocus);
          } else {
            PENDING_HISTORY_FOCUS_RESTORE.set(historyModel, {
              ...(preferredOwner?.ownerPath
                ? { ownerPath: preferredOwner.ownerPath }
                : {}),
              ...(preferredOwner?.ownerRoot
                ? { ownerRoot: preferredOwner.ownerRoot }
                : {}),
              ...(preferredOwner?.slot ? { slot: preferredOwner.slot } : {}),
              rootKey: targetRootKey,
              targetEl: null,
            });
          }
        };

        if (
          isHistoryCommit &&
          isOwnFocusedEditable(el) &&
          selNow &&
          selRootKey &&
          selRootKey !== viewRootKey
        ) {
          if (isContentRootHistoryJump) {
            restoreFocusToSelectionRoot(selRootKey);
          } else if (!commitTouchesRoot(commit, viewRootKey)) {
            const savedForFocused = getSavedRootSelection(editor, viewRootKey);
            const clamped = clampSelectionToRoot(
              editor,
              viewRootKey,
              savedForFocused
            );
            if (clamped) {
              editor.tx(
                (tx) => {
                  tx.setSelection(clamped);
                },
                { origin: 'history:preserve-root-selection', save: false }
              );
              writeSelectionToMountedEditable(editor, viewRootKey, el, clamped);
            }
          }
        } else if (
          hasRootForkStep &&
          normViewRoot === undefined &&
          selNow &&
          selRootKey &&
          selRootKey !== 'main'
        ) {
          const activeEl = el.ownerDocument.activeElement;
          const activeIsInteractiveControl = Boolean(
            activeEl instanceof Element &&
            activeEl.closest(
              'button, input, textarea, select, a, [role="button"]'
            )
          );
          const selIsNewlyCreatedRoot = createdRoots.has(selRootKey);
          if (!activeIsInteractiveControl || selIsNewlyCreatedRoot) {
            queueMicrotask(() => {
              if (contractDisposed) return;
              const latestSel = editor.read.selection();
              if (!latestSel || (latestSel.root ?? 'main') !== selRootKey) {
                return;
              }
              const curActive = el.ownerDocument.activeElement;
              const alreadyFocusedInTarget = Boolean(
                curActive instanceof HTMLElement &&
                curActive.getAttribute('data-editor') === 'true' &&
                (curActive.getAttribute('data-editor-root') ?? 'main') ===
                  selRootKey
              );
              if (!alreadyFocusedInTarget) {
                restoreFocusToSelectionRoot(selRootKey);
              }
            });
          }
        } else if (
          (commit.selectionChanged || commit.docChanged) &&
          selNow &&
          (selNow.root ?? 'main') === viewRootKey
        ) {
          saveRootSelection(editor, viewRootKey, selNow);
        }
        if (isOwnFocusedEditable(el)) {
          if (selNow && (selNow.root ?? 'main') === viewRootKey) {
            savedEditableSelection = selNow;
          }
        } else if (
          commit.docChanged &&
          commit.steps.length > 0 &&
          savedEditableSelection &&
          savedEditableSelection.kind === 'text'
        ) {
          let rebased: Selection | null = savedEditableSelection;
          for (const step of commit.steps) {
            if (!rebased) break;
            rebased = mapSelection(rebased, step);
          }
          if (rebased && rebased.kind === 'text') {
            savedEditableSelection = rebased;
          }
        }
        if (
          isHistoryCommit &&
          !effectiveReadOnlyRef.current &&
          selNow &&
          (selNow.root ?? 'main') === viewRootKey
        ) {
          const curActive = el.ownerDocument.activeElement;
          if (
            (hadOwnFocus &&
              (curActive === el.ownerDocument.body ||
                curActive === el.ownerDocument.documentElement)) ||
            (curActive instanceof HTMLElement &&
              el.contains(curActive) &&
              curActive !== el &&
              curActive.hasAttribute('data-editor-spacer'))
          ) {
            el.focus({ preventScroll: true });
          }
        }
        stripRedundantSpacerContentEditable(el, effectiveReadOnlyRef.current);
        if (commit.sessionSwapped) {
          clearObservedContainers();
          clearedPendingRef.current.clear();
          reportedOmittedChildren.clear();
        }
        if (commit.kitChanged) bumpRender((v) => v + 1);
        if (
          hasLivePlaceholderUi() &&
          (commit.docChanged || commit.sessionSwapped)
        ) {
          const nextEmpty = isSingleEmptyDefaultBlock(editor, root);
          if (nextEmpty !== prevEmptyForPlaceholder) {
            prevEmptyForPlaceholder = nextEmpty;
            if (isComposingRef.current) {
              pendingPlaceholderFlush = true;
            } else if (handleRef.current === handle) {
              handle.flush();
              syncNativeInjectNodePropsRef.current?.(true);
            }
          }
        }
        if (
          decorationSourcesRef.current.length > 0 &&
          (commit.docChanged || commit.sessionSwapped)
        ) {
          if (isComposingRef.current) {
            pendingDecoRefreshRef.current = true;
          } else {
            bumpDecoVersion((v) => v + 1);
          }
        }
        if (
          commit.selectionChanged ||
          commit.docChanged ||
          commit.kitChanged ||
          commit.sessionSwapped
        ) {
          activateLazyWidgetsAtSelection();
          nominateRenderContractSelection();
          syncNativeInjectNodeProps(
            Boolean(
              commit.docChanged || commit.kitChanged || commit.sessionSwapped
            )
          );
          if (
            commit.selectionChanged &&
            commit.meta?.origin !== 'dom:boundary-nav' &&
            commit.meta?.origin !== 'dom:selection' &&
            hiddenBoundaryRegistry.entries.size > 0
          ) {
            const selAfter = editor.read.selection();
            if (selAfter?.kind === 'text') {
              const selRoot =
                'root' in selAfter && typeof selAfter.root === 'string'
                  ? selAfter.root === 'main'
                    ? undefined
                    : selAfter.root
                  : undefined;
              if (selRoot === normViewRoot) {
                const focusBoundary = findHiddenBoundaryForPath(
                  selAfter.focus.path
                );
                if (
                  focusBoundary &&
                  focusBoundary.selectionPolicy === 'materialize'
                ) {
                  pendingMaterializeSel = {
                    anchor: selAfter.anchor,
                    expiresAt: performance.now() + 1000,
                    focus: selAfter.focus,
                  };
                  focusBoundary.onMaterialize?.({
                    boundary: { boundaryId: focusBoundary.boundaryId },
                    range: { anchor: selAfter.anchor, focus: selAfter.focus },
                    rangeRole: 'focus',
                    reason: 'selection',
                  });
                }
              }
            }
          }
          queueMicrotask(() => {
            if (!contractDisposed) projectVisibleSelectionForUnmounted();
          });
        }
      });

      const unsubWrapStores: Array<() => void> = [];
      let wrapFlushScheduled = false;
      const scheduleWrapFlush = () => {
        if (wrapFlushScheduled) return;
        wrapFlushScheduled = true;
        queueMicrotask(() => {
          wrapFlushScheduled = false;
          if (isComposingRef.current) {
            pendingPlaceholderFlush = true;
            return;
          }
          if (handleRef.current === handle) {
            handle.flush();
            syncNativeInjectNodePropsRef.current?.(true);
          }
        });
      };
      const seenWrapKeys = new Set<string>();
      for (const desc of collectNodeWrapperDescriptors(editor, 'wrapNode')) {
        if (seenWrapKeys.has(desc.pluginKey)) continue;
        seenWrapKeys.add(desc.pluginKey);
        const entry = editor.kit.pluginsByKey.get(desc.pluginKey);
        if (entry) {
          unsubWrapStores.push(
            editor.use(entry.handle).state.subscribe(scheduleWrapFlush)
          );
        }
      }

      const onExternalDrop = (rawEv: Event) => {
        if (
          rawEv.defaultPrevented ||
          effectiveReadOnlyRef.current ||
          !isEventOwnedByThisEditable(rawEv.target)
        ) {
          return;
        }
        const ev = rawEv as DragEvent;
        const dt = ev.dataTransfer;
        if (!dt) return;
        if (dt.files && dt.files.length > 0) return;
        const html = dt.getData('text/html') ?? '';
        const text = dt.getData('text/plain') ?? '';
        if (!html && !text) return;
        // native-override: handle external drag-and-drop HTML or text insertion through model pipeline
        ev.preventDefault();
        if (normViewRoot !== undefined) ev.stopPropagation();

        const doc = el.ownerDocument as Document & {
          caretPositionFromPoint?: (
            cx: number,
            cy: number
          ) => { readonly offset: number; readonly offsetNode: Node } | null;
        };
        let dropPt: Point | null = null;
        if (
          typeof ev.clientX === 'number' &&
          typeof ev.clientY === 'number' &&
          (ev.clientX !== 0 || ev.clientY !== 0)
        ) {
          let domNode: Node | null = null;
          let domOff = 0;
          const caretRangeFromPointFn = readLegacyCaretRangeFromPoint(doc);
          if (caretRangeFromPointFn) {
            const range = caretRangeFromPointFn.call(
              doc,
              ev.clientX,
              ev.clientY
            );
            if (range) {
              domNode = range.startContainer;
              domOff = range.startOffset;
            }
          } else if (typeof doc.caretPositionFromPoint === 'function') {
            const pos = doc.caretPositionFromPoint(ev.clientX, ev.clientY);
            if (pos) {
              domNode = pos.offsetNode;
              domOff = pos.offset;
            }
          }
          if (
            domNode &&
            el.contains(domNode) &&
            isEventOwnedByThisEditable(domNode)
          ) {
            dropPt = fromDOMPoint(
              el,
              (idx) => editor.read.blockAt(idx, normViewRoot),
              domNode,
              domOff
            );
          }
        }
        const curSel = editor.read.selection();
        const curSelRoot =
          curSel && 'root' in curSel
            ? curSel.root === 'main'
              ? undefined
              : curSel.root
            : undefined;
        const matchingTextSel =
          curSel?.kind === 'text' && curSelRoot === normViewRoot
            ? curSel
            : null;
        const targetPt: Point = dropPt ??
          matchingTextSel?.anchor ?? { offset: 0, path: [0, 0] };
        const boundSel =
          dropPt !== null
            ? {
                anchor: dropPt,
                focus: dropPt,
                kind: 'text' as const,
                ...(normViewRoot !== undefined ? { root: normViewRoot } : {}),
              }
            : matchingTextSel;
        const boundSession = editor.getSession();
        const boundEpoch = boundSession.epoch;
        const boundDocVersion = editor.read.docVersion();

        const insertData = (
          editor.api as
            | {
                readonly dom?: {
                  readonly clipboard?: {
                    readonly insertData?: (
                      dataTransfer: DataTransfer
                    ) => unknown;
                  };
                };
              }
            | undefined
        )?.dom?.clipboard?.insertData;
        if (typeof insertData === 'function') {
          const prevActive = el.ownerDocument.activeElement;
          if (
            prevActive instanceof HTMLElement &&
            prevActive !== el &&
            el.contains(prevActive)
          ) {
            prevActive.blur();
          }
          if (el.ownerDocument.activeElement !== el) {
            el.focus({ preventScroll: true });
          }
          if (dropPt !== null) {
            editor.tx(
              (tx) => {
                tx.setSelection({
                  anchor: dropPt,
                  focus: dropPt,
                  kind: 'text',
                  ...(normViewRoot !== undefined ? { root: normViewRoot } : {}),
                });
              },
              { origin: 'dom:drop', save: false }
            );
          }
          const versionBeforeInsert = editor.read.docVersion();
          const inserted = insertData(dt);
          if (
            inserted === true ||
            editor.read.docVersion() !== versionBeforeInsert
          ) {
            if (el.ownerDocument.activeElement !== el) {
              el.focus({ preventScroll: true });
            }
            queueMicrotask(() => {
              if (el.isConnected && el.ownerDocument.activeElement !== el) {
                el.focus({ preventScroll: true });
              }
            });
            return;
          }
        }

        const commitDropText = (plain: string) => {
          if (!plain || effectiveReadOnlyRef.current) return;
          const prevActive = el.ownerDocument.activeElement;
          if (
            prevActive instanceof HTMLElement &&
            prevActive !== el &&
            el.contains(prevActive)
          ) {
            prevActive.blur();
          }
          if (el.ownerDocument.activeElement !== el) {
            el.focus({ preventScroll: true });
          }
          editor.tx(
            (tx) => {
              tx.insertText(
                targetPt.path,
                targetPt.offset,
                plain,
                normViewRoot
              );
              const nextPt = {
                offset: targetPt.offset + plain.length,
                path: targetPt.path,
              };
              tx.setSelection({
                anchor: nextPt,
                focus: nextPt,
                kind: 'text',
                ...(normViewRoot !== undefined ? { root: normViewRoot } : {}),
              });
            },
            { origin: 'dom:drop', tags: ['drop'] }
          );
          if (el.ownerDocument.activeElement !== el) {
            el.focus({ preventScroll: true });
          }
          queueMicrotask(() => {
            if (el.isConnected && el.ownerDocument.activeElement !== el) {
              el.focus({ preventScroll: true });
            }
          });
        };

        if (html && /<[a-z!/]/i.test(html)) {
          void import('../dom/clipboard-rich').then((mod) => {
            const res = mod.applyRichHtmlPasteInPlace({
              boundDocVersion,
              boundEpoch,
              boundSelection: boundSel,
              boundSession,
              deleteRange: (tx, sel, r) => {
                tx.text.delete({
                  at: { anchor: sel.anchor, focus: sel.focus },
                  root: r,
                });
                const after = editor.read.selection();
                return after?.kind === 'text' ? after.anchor : sel.anchor;
              },
              editor,
              fallbackPoint: targetPt,
              html,
              isCancelled: () =>
                contractDisposed || effectiveReadOnlyRef.current,
              root: normViewRoot,
            });
            if (!res.applied && !res.cancelled && !res.vetoed && text) {
              commitDropText(text);
            }
          });
          return;
        }
        commitDropText(text);
      };

      const stopChildRootBubble = (rawEv: Event) => {
        if (normViewRoot !== undefined) {
          rawEv.stopPropagation();
        }
      };

      el.addEventListener('drop', onExternalDrop, false);
      if (normViewRoot !== undefined) {
        for (const evType of ['paste', 'drop', 'beforeinput'] as const) {
          el.addEventListener(evType, stopChildRootBubble, false);
        }
      }

      handleRef.current = handle;
      propsRef.current.onMounted?.(handle);

      return () => {
        const snapshotGaps = new Map<string, string>();
        for (const child of Array.from(el.children)) {
          if (!(child instanceof HTMLElement)) continue;
          const gapVal = child.getAttribute('data-editor-page-gap');
          if (gapVal === null) continue;
          const k =
            child.getAttribute('data-editor-node-key') ??
            child.getAttribute('data-widget-key') ??
            child.getAttribute('data-node-key');
          if (k) snapshotGaps.set(k, gapVal);
        }
        preservedPageGapsRef.current =
          snapshotGaps.size > 0 ? snapshotGaps : null;
        contractDisposed = true;
        firstLookCancel = null;
        for (const cancel of Array.from(activeContractCancels)) cancel();
        activeContractCancels.clear();
        el.removeEventListener('focus', onRootFocusRecord);
        el.removeEventListener('pointerdown', onRootPointerDownRecord, true);
        el.removeEventListener('blur', onRootBlurSaveSelection);
        el.removeEventListener(
          'mousedown',
          onContentRootOwnerChromeMouseDown,
          true
        );
        el.removeEventListener('mousedown', onUnmountedShiftMouseDown, true);
        el.removeEventListener(
          'pointerdown',
          onUnmountedTouchPointerDown,
          true
        );
        el.removeEventListener('pointerup', onUnmountedTouchPointerEnd, true);
        el.removeEventListener(
          'pointercancel',
          onUnmountedTouchPointerEnd,
          true
        );
        el.removeEventListener('beforeinput', onUnmountedBeforeInput, true);
        el.removeEventListener('keydown', onUnmountedKeyDown, true);
        el.removeEventListener('keydown', onBoundaryKeyDown, true);
        el.removeEventListener('copy', onBoundaryCopy, true);
        delete (
          el as {
            __edShouldGuardProjectedSelection?: (
              domSel: globalThis.Selection | null
            ) => boolean;
          }
        ).__edShouldGuardProjectedSelection;
        el.ownerDocument.removeEventListener(
          'selectionchange',
          onUnmountedSelectionGuard,
          true
        );
        scrollTargetForUnmounted.removeEventListener(
          'scroll',
          onScrollProjectUnmounted
        );
        winForShift?.removeEventListener(
          'mousemove',
          onShiftDragMouseMove,
          true
        );
        winForShift?.removeEventListener('mouseup', onShiftDragMouseUp, true);
        if (
          domClipboardForBoundaries &&
          domClipboardForBoundaries.writeSelection ===
            wrappedBoundaryWriteSelection
        ) {
          domClipboardForBoundaries.writeSelection = origBoundaryWriteSelection;
        }
        el.removeEventListener('drop', onExternalDrop, false);
        if (normViewRoot !== undefined) {
          for (const evType of ['paste', 'drop', 'beforeinput'] as const) {
            el.removeEventListener(evType, stopChildRootBubble, false);
          }
        }
        el.removeEventListener(
          'compositionstart',
          onDecoCompositionStart,
          true
        );
        el.removeEventListener('compositionend', onDecoCompositionEnd, false);
        el.removeEventListener('keydown', onPreviewWriteGuard, true);
        el.removeEventListener('beforeinput', onPreviewWriteGuard, true);
        el.removeEventListener('beforeinput', onEmptyDocBeforeInput, true);
        el.removeEventListener('paste', onPreviewWriteGuard, true);
        el.removeEventListener('paste', onEmptyDocPaste, true);
        el.removeEventListener('cut', onPreviewWriteGuard, true);
        el.removeEventListener('drop', onPreviewWriteGuard, true);
        el.removeEventListener('keydown', onAuthoredNavKeyDown, true);
        el.removeEventListener('copy', onCrossRootCopy, true);
        el.removeEventListener('cut', onCrossRootCut, true);
        el.removeEventListener('paste', onCrossRootPaste, true);
        el.removeEventListener('copy', onDecoCopy, true);
        unsubBoundaryRegistry();
        el.removeEventListener('keydown', onCrossRootKeyDown, true);
        el.removeEventListener('keydown', onDecoKeyDown, true);
        el.removeEventListener('keydown', onVoidHistoryKeyDown);
        el.removeEventListener('beforeinput', onCrossRootBeforeInput, true);
        el.removeEventListener('mousedown', onCrossRootPointerDown, true);
        winForCrossRoot?.removeEventListener(
          'pointermove',
          onCrossRootPointerMove,
          true
        );
        winForCrossRoot?.removeEventListener(
          'pointerup',
          finishCrossRootDrag,
          true
        );
        winForCrossRoot?.removeEventListener(
          'pointercancel',
          finishCrossRootDrag,
          true
        );
        winForCrossRoot?.removeEventListener('blur', finishCrossRootDrag);
        el.ownerDocument.removeEventListener(
          'selectionchange',
          onCrossRootSelectionChange
        );
        clearViewSelectionOverlay();
        syncSelectionPins([]);
        clearViewportBackedSelectionState();
        unsubViewSelection();
        unregisterRootEditable();
        el.removeEventListener('pointerdown', onEditablePointerDownTrack, true);
        el.removeEventListener('mousedown', onEditablePointerDownTrack, true);
        el.ownerDocument.removeEventListener(
          'pointerup',
          onDocPointerUpTrack,
          true
        );
        el.ownerDocument.removeEventListener(
          'pointercancel',
          onDocPointerUpTrack,
          true
        );
        el.ownerDocument.removeEventListener(
          'mouseup',
          onDocPointerUpTrack,
          true
        );
        pointerDownInEditableRef.current = false;
        el.removeEventListener('focusin', onOwnFocusIn);
        el.removeEventListener('focusout', onOwnFocusOut);
        el.ownerDocument.removeEventListener('focusin', onDocNodeFocusIn, true);
        el.ownerDocument.removeEventListener(
          'focusout',
          onDocNodeFocusOut,
          true
        );
        if (
          MOUNTED_ROOT_VIEWPORTS.get(modelEditorForViewport)?.get(
            viewRootKey
          ) === viewportGetter
        ) {
          MOUNTED_ROOT_VIEWPORTS.get(modelEditorForViewport)?.delete(
            viewRootKey
          );
        }
        unregisterInactiveSel();
        NODE_SELECTION_FOCUS_BY_EDITABLE.delete(el);
        if (forwardedParentDomPort && parentSessionForDomPort) {
          parentSessionForDomPort.unregisterPort?.(
            DOMHostPort,
            forwardedParentDomPort
          );
        }
        if (
          RESOLVE_EVENT_RANGE_BY_EDITABLE.get(el) === resolveLocalEventRange
        ) {
          RESOLVE_EVENT_RANGE_BY_EDITABLE.delete(el);
        }
        if (ownDomHostPortRef.current === domPortObj) {
          ownDomHostPortRef.current = null;
        }
        if (domPortObj) {
          if (origPortBlur) domPortObj.blur = origPortBlur;
          if (origPortFindEventRange) {
            domPortObj.findEventRange = origPortFindEventRange;
          }
          if (origPortFocus) domPortObj.focus = origPortFocus;
          if (origPortIsFocused) domPortObj.isFocused = origPortIsFocused;
          if (origPortRedrawBlocks) {
            domPortObj.redrawBlocks = origPortRedrawBlocks;
          }
          if (origPortResolveEventRange) {
            domPortObj.resolveEventRange = origPortResolveEventRange;
          }
          if (origPortReveal) domPortObj.reveal = origPortReveal;
          if (origPortScrollIntoView) {
            domPortObj.scrollIntoView = origPortScrollIntoView;
          }
        }
        notifyRootFocusListeners(editor);
        for (const unsub of unsubWrapStores) unsub();
        setMountedEditable((prev) => (prev === el ? null : prev));
        const curSharedRef = sharedEditableRefRef.current;
        if (curSharedRef && curSharedRef.current === el) {
          curSharedRef.current = null;
        }
        assignRef(propsRef.current.editableRef, null);
        unsubEditor();
        detachInteract();
        clearObservedContainers();
        observerRef.current?.disconnect();
        if (io && io !== observerRef.current) io.disconnect();
        observerRef.current = null;
        observerRootRef.current = null;
        handleRef.current = null;
        const preserveForActivity = el.isConnected;
        if (!preserveForActivity) {
          activatedKeysRef.current.clear();
          clearedPendingRef.current.clear();
          prevActivatedRef.current = EMPTY_ACTIVATED;
        } else {
          const curPortalState = portalStateRef.current;
          preservedActivityHolesRef.current = {
            editor,
            holes:
              curPortalState.editor === editor
                ? new Map(curPortalState.map)
                : new Map(),
            root,
          };
        }
        propsRef.current.onMounted?.(null);
        if (browserHandleObj && typeof browserHandleObj === 'object') {
          browserHandleObj.getExternalTextMetrics = prevGetExternalTextMetrics;
        }
        detachExternalText();
        syncNativeInjectNodePropsRef.current = null;
        restoreNativeInjects();
        handle.destroy();
        pagedWidgetPinsRef.current.clear();
        unregisterDecoMarker?.();
        el.removeAttribute('data-editor-virtualized');
        el.removeAttribute('data-editor-paged-virtualized');
        el.removeAttribute('data-editor-viewport-selection');
        el.removeAttribute('data-editor-portals-pending');
        el.removeAttribute('data-editor-portals-ready');
        if (!preserveForActivity) {
          latestSyncedHolesRef.current = { editor, map: EMPTY_HOLES };
          setPortalState((prev) =>
            mountGenRef.current === mountGen
              ? {
                  activatedLru: EMPTY_ACTIVATED,
                  editor,
                  map: EMPTY_HOLES,
                  redrawAllGen: 0,
                  redrawKeyGens: EMPTY_REDRAW_KEY_GENS,
                }
              : prev
          );
        }
      };
    },
    [
      activateLazyKey,
      editor,
      effectiveVirtualize,
      externalTextRuntime,
      hasCustomLeafRenderer,
      hasStaticRegistryComponent,
      hasStaticRenderElement,
      hiddenBoundaryRegistry,
      inactiveSelectionStore,
      isNestedContentRoot,
      isPagedVirtualized,
      root,
      syncPortalReadyAttr,
    ]
  );

  useLayoutEffect(() => {
    const nextRoot = scrollContainer ?? null;
    if (!internalEditableRef.current || observerRootRef.current === nextRoot) {
      return undefined;
    }
    const IOCtor = (
      globalThis as { IntersectionObserver?: typeof IntersectionObserver }
    ).IntersectionObserver;
    observerRef.current?.disconnect();
    observerRootRef.current = nextRoot;
    if (typeof IOCtor !== 'function') {
      observerRef.current = null;
      return undefined;
    }
    const nextIo = new IOCtor(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const key = containerToKeyRef.current.get(entry.target);
          if (key !== undefined) {
            activateLazyKey(key, entry.target as HTMLElement);
          }
        }
      },
      { root: nextRoot, rootMargin: '200px 0px' }
    );
    observerRef.current = nextIo;
    for (const c of observedContainersRef.current) {
      nextIo.observe(c);
    }
    return () => {
      if (observerRef.current === nextIo) {
        nextIo.disconnect();
        observerRef.current = null;
        observerRootRef.current = null;
      }
    };
  }, [activateLazyKey, scrollContainer]);

  // Sync reactive props synchronously before paint (covers simultaneous editor/root + prop changes too)
  useLayoutEffect(() => {
    handleRef.current?.updateOptions?.({
      attributes,
      className,
      decorations: highlightDecorations,
      nodeSelectionFocus,
      onPasteResult,
      onSemanticClick,
      placeholder: hasRenderPlaceholder ? undefined : placeholder,
      readOnly: effectiveReadOnly,
      spellCheck,
    });
  }, [
    attributes,
    className,
    editor,
    effectiveReadOnly,
    effectiveVirtualize,
    hasRenderPlaceholder,
    highlightDecorations,
    nodeSelectionFocus,
    onPasteResult,
    onSemanticClick,
    placeholder,
    readOnly,
    root,
    spellCheck,
  ]);

  const prevWidgetsRef = useRef(widgets);
  useLayoutEffect(() => {
    if (!shallowEqualWidgets(prevWidgetsRef.current, widgets)) {
      prevWidgetsRef.current = widgets;
      handleRef.current?.flush?.();
    }
  }, [widgets]);

  useLayoutEffect(() => {
    const el = mountedEditable ?? internalEditableRef.current;
    if (!el) return;
    const holes =
      latestSyncedHolesRef.current.editor === editor
        ? latestSyncedHolesRef.current.map
        : portalState.editor === editor
          ? portalState.map
          : EMPTY_HOLES;
    syncPortalReadyAttr(el, holes, widgetMap);
  }, [editor, mountedEditable, portalState, syncPortalReadyAttr, widgetMap]);

  const activeHoles = (() => {
    if (portalState.editor === editor && portalState.map.size > 0) {
      return portalState.map;
    }
    if (
      typeof document !== 'undefined' &&
      typeof renderElement === 'function' &&
      !effectiveVirtualize &&
      !hasStaticRenderElement
    ) {
      const blocks = editor.read.children(root);
      if (blocks.length > 0 && blocks.length <= 64) {
        if (
          preRenderedHolesRef.current.editor !== editor ||
          preRenderedHolesRef.current.root !== root
        ) {
          const map = new Map<NodeKey, WidgetHoleInfo>();
          for (const node of blocks) {
            if (!isElementNode(node)) continue;
            const key = editor.read.key(node, root);
            if (key === null) continue;
            const container = document.createElement('span');
            container.setAttribute('data-widget-portal', 'true');
            container.style.display = 'contents';
            map.set(key, {
              container,
              contentDOM: null,
              key,
              node,
            });
          }
          preRenderedHolesRef.current = { editor, holes: map, root };
        }
        return preRenderedHolesRef.current.holes;
      }
    }
    return portalState.editor === editor ? portalState.map : EMPTY_HOLES;
  })();
  const firstRootBlock =
    hasRenderPlaceholder || Boolean(placeholder)
      ? editor.read.children(root)[0]
      : undefined;
  const firstRootBlockKey = firstRootBlock
    ? editor.read.key(firstRootBlock, root)
    : null;
  const resolvedRenderPlaceholder =
    effectiveRenderPlaceholder ??
    (placeholder ? defaultRenderPlaceholder : undefined);
  const showCustomPlaceholder = Boolean(
    placeholder && isEmptyForPlaceholder && !isComposingPlaceholder
  );
  const portals: React.ReactElement[] = [];
  let placeholderMountedInHole = false;
  for (const [key, hole] of activeHoles) {
    if (shouldSkipTableInlineChildHole(editor, hole, root)) {
      continue;
    }
    const isUnknown =
      unknownElementWidget !== null &&
      isUnknownPreservedElement(editor, hole.node);
    const isVoidNode =
      !isUnknown &&
      voidWidget !== null &&
      activeKit.schema.isVoid(hole.node.type);
    const cfg =
      isUnknown || isVoidNode ? undefined : widgetMap.get(hole.node.type);
    const rawFallbackComp =
      !isUnknown && !isVoidNode && !cfg
        ? activeKit.components?.get(hole.node.type)
        : undefined;
    const WidgetComponent = isUnknown
      ? unknownElementWidget
      : isVoidNode
        ? voidWidget
        : (cfg?.component ??
          (isValidReactComponent(rawFallbackComp)
            ? adaptRegistryComponent(rawFallbackComp)
            : fallbackRenderElementWidget) ??
          DefaultPromotedWidget);
    if (!WidgetComponent) continue;
    if (isLazyWidget(cfg) && !portalState.activatedLru.has(key)) continue;
    let blockDeco: BlockDecorationBundle | undefined;
    let blockIndex: number | undefined;
    if (compiledDecorations.hasAny) {
      const holePath =
        editor.read.nodes.path(hole.node, root) ??
        editor.read.nodes.path(key, root);
      if (holePath && holePath.length === 1) {
        blockIndex = holePath[0];
        blockDeco = compiledDecorations.blockBundles.get(holePath[0]);
      }
    }
    const isPlaceholderHost = Boolean(
      (hasRenderPlaceholder || Boolean(placeholder)) &&
      firstRootBlock &&
      ((firstRootBlockKey !== null && key === firstRootBlockKey) ||
        hole.node === firstRootBlock)
    );
    if (isPlaceholderHost && resolvedRenderPlaceholder) {
      placeholderMountedInHole = true;
    }
    const placeholderConfig: PlaceholderSlotConfig | undefined =
      isPlaceholderHost && resolvedRenderPlaceholder
        ? {
            disableDefaultStyles,
            placeholder,
            renderPlaceholder: resolvedRenderPlaceholder,
            showPlaceholder: showCustomPlaceholder,
          }
        : undefined;
    const redrawGen =
      portalState.redrawAllGen +
      (portalState.redrawKeyGens.get(String(key)) ?? 0);
    portals.push(
      createElement(PortalSlot, {
        blockDeco,
        blockIndex,
        editor,
        hole,
        key: `${String(key)}:${getPortalContainerId(hole.container)}`,
        kit: activeKit,
        mountedPortalContainers: mountedPortalContainersRef.current,
        onPortalMountChange,
        placeholderConfig,
        readOnly: effectiveReadOnly,
        redrawGen,
        WidgetComponent,
      })
    );
  }
  if (
    showCustomPlaceholder &&
    !placeholderMountedInHole &&
    mountedEditable &&
    placeholder &&
    resolvedRenderPlaceholder
  ) {
    portals.push(
      createElement(NativeBlockPlaceholderPortal, {
        disableDefaultStyles,
        editable: mountedEditable,
        key: '__native-block-placeholder__',
        placeholder,
        renderPlaceholder: resolvedRenderPlaceholder,
      })
    );
  }

  const collectSlots = (slotName: string): React.ReactElement[] => {
    const out: React.ReactElement[] = [];
    const seen = new Set<unknown>();
    const addSlot = (Comp: unknown, key: string) => {
      if (!isValidReactComponent(Comp) || seen.has(Comp)) return;
      seen.add(Comp);
      out.push(
        createElement(
          WidgetErrorBoundary,
          { key },
          createElement(SlotComponentHost, {
            Comp,
            editableRef: internalEditableRef,
            editor,
            key: `${key}:${getSlotComponentId(Comp)}`,
          })
        )
      );
    };
    const fromKit = activeKit.slots?.get(slotName) ?? [];
    for (let i = 0; i < fromKit.length; i += 1) {
      addSlot(
        fromKit[i].component,
        `slot-${slotName}-${fromKit[i].pluginKey}-${i}`
      );
    }
    for (const entry of activeKit.pluginsOrdered) {
      const runtimeSlots = editor.plugin(entry.handle).slots as
        | Readonly<Record<string, unknown>>
        | undefined;
      addSlot(runtimeSlots?.[slotName], `slot-rt-${slotName}-${entry.key}`);
    }
    return out;
  };

  const beforeEditableSlots = !isNestedContentRoot
    ? collectSlots('beforeEditable')
    : [];
  const afterEditableSlots = !isNestedContentRoot
    ? collectSlots('afterEditable')
    : [];
  const caretSlots = !isNestedContentRoot ? collectSlots('caret') : [];
  const wrapContentComponents: Array<{
    readonly comp: React.ComponentType<any>;
    readonly key: string;
  }> = [];
  if (!isNestedContentRoot) {
    const seenWrap = new Set<unknown>();
    const fromKit = activeKit.slots?.get('wrapContent') ?? [];
    const kitWrapByPlugin = new Map<
      string,
      Array<{ readonly component: unknown; readonly index: number }>
    >();
    for (let i = 0; i < fromKit.length; i += 1) {
      const entry = fromKit[i];
      const list = kitWrapByPlugin.get(entry.pluginKey);
      if (list) {
        list.push({ component: entry.component, index: i });
      } else {
        kitWrapByPlugin.set(entry.pluginKey, [
          { component: entry.component, index: i },
        ]);
      }
    }
    const handledPluginKeys = new Set<string>();
    for (const entry of activeKit.pluginsOrdered) {
      handledPluginKeys.add(entry.key);
      const runtimeSlots = editor.plugin(entry.handle).slots as
        | Readonly<Record<string, unknown>>
        | undefined;
      if (runtimeSlots && Object.hasOwn(runtimeSlots, 'wrapContent')) {
        const comp = runtimeSlots.wrapContent;
        if (!isValidReactComponent(comp) || seenWrap.has(comp)) continue;
        seenWrap.add(comp);
        wrapContentComponents.push({
          comp,
          key: `slot-rt-wrapContent-${entry.key}`,
        });
        continue;
      }
      const kitEntries = kitWrapByPlugin.get(entry.key);
      if (!kitEntries) continue;
      for (const item of kitEntries) {
        const comp = item.component;
        if (!isValidReactComponent(comp) || seenWrap.has(comp)) continue;
        seenWrap.add(comp);
        wrapContentComponents.push({
          comp,
          key: `slot-wrapContent-${entry.key}-${item.index}`,
        });
      }
    }
    for (let i = 0; i < fromKit.length; i += 1) {
      if (handledPluginKeys.has(fromKit[i].pluginKey)) continue;
      const comp = fromKit[i].component;
      if (!isValidReactComponent(comp) || seenWrap.has(comp)) continue;
      seenWrap.add(comp);
      wrapContentComponents.push({
        comp,
        key: `slot-wrapContent-${fromKit[i].pluginKey}-${i}`,
      });
    }
  }

  const mergedStyle: React.CSSProperties | undefined =
    effectiveVirtualize &&
    !scrollContainer &&
    wrapContentComponents.length === 0
      ? {
          maxHeight: `${viewportHeightPx ?? 600}px`,
          overflowY: 'auto',
          position: 'relative',
          ...style,
        }
      : style;

  const mergedClassName = className
    ? className.split(/\s+/).includes('editor-editor')
      ? className
      : `editor-editor ${className}`
    : 'editor-editor';

  const resolvedTabIndex =
    typeof tabIndex === 'number'
      ? tabIndex
      : attributes?.tabIndex !== undefined
        ? Number(attributes.tabIndex)
        : undefined;
  const isEditorFocused = Boolean(
    editor.api?.dom?.isFocused?.() ||
    (nodeSelectionFocus &&
      (() => {
        const nsf = resolveNodeSelectionFocusElement(nodeSelectionFocus);
        const active = nsf?.ownerDocument?.activeElement;
        return Boolean(
          nsf && active && (active === nsf || nsf.contains(active))
        );
      })())
  );

  useLayoutEffect(() => {
    const el = mountedEditable ?? internalEditableRef.current;
    if (!el || effectiveReadOnly || !isEditorFocused) return;
    const active = el.ownerDocument.activeElement;
    if (
      active instanceof HTMLElement &&
      active !== el &&
      el.contains(active) &&
      active.hasAttribute('data-editor-spacer')
    ) {
      active.removeAttribute('contenteditable');
      el.focus({ preventScroll: true });
    }
  }, [effectiveReadOnly, isEditorFocused, mountedEditable]);

  let editableNode: React.ReactElement = React.createElement('div', {
    ...attributes,
    'aria-multiline':
      attributes && 'aria-multiline' in attributes
        ? attributes['aria-multiline']
        : 'true',
    'aria-readonly': effectiveReadOnly ? 'true' : undefined,
    className: mergedClassName,
    contentEditable: effectiveReadOnly ? 'false' : 'true',
    // oxlint-disable-next-line react/no-danger -- [P0 behavior-boundary] Renders sanitized editable initial HTML from platejs/core for zero-blank-frame SSR adoption; React never reconciles inner contenteditable fibers.
    dangerouslySetInnerHTML: frozenMarkup.markup,
    'data-editor': 'true',
    'data-editor-focused': isEditorFocused ? 'true' : 'false',
    'data-editor-paged-virtualized': isPagedVirtualized ? 'true' : undefined,
    'data-editor-root': root ?? 'main',
    'data-editor-virtualized':
      effectiveVirtualize && !isPagedVirtualized ? 'true' : undefined,
    'data-placeholder': hasRenderPlaceholder ? undefined : placeholder,
    onBlur,
    onDragLeave,
    onDragOver,
    onDrop,
    onFocus,
    onKeyDown,
    ref: editableRefCallback,
    role: attributes?.role ?? 'textbox',
    spellCheck,
    style: mergedStyle,
    suppressHydrationWarning: true,
    ...(resolvedTabIndex !== undefined && Number.isFinite(resolvedTabIndex)
      ? { tabIndex: resolvedTabIndex }
      : {}),
  });

  editableNode = React.createElement(
    Fragment,
    null,
    editableNode,
    !isNestedContentRoot && normRootForBridge === undefined
      ? React.createElement(PaginationBridgeSync, {
          onBridgeChange: handlePaginationBridgeChange,
        })
      : null
  );

  for (const { comp: Wrapper, key } of wrapContentComponents) {
    editableNode = React.createElement(Wrapper, { key }, editableNode);
  }

  const rendererContextValue = useMemo(
    () => ({
      renderElement,
      renderLeaf,
      renderPlaceholder,
      renderText,
      renderUnknownElement,
      renderVoid,
      root,
      widgets,
    }),
    [
      renderElement,
      renderLeaf,
      renderPlaceholder,
      renderText,
      renderUnknownElement,
      renderVoid,
      root,
      widgets,
    ]
  );

  return React.createElement(
    ViewEditableContext.Provider,
    { value: mountedEditable },
    React.createElement(
      HiddenBoundaryRegistryContext.Provider,
      { value: hiddenBoundaryRegistry },
      React.createElement(
        ExternalTextRuntimeContext.Provider,
        { value: externalTextRuntime },
        React.createElement(
          PlateViewRenderersContext.Provider,
          { value: rendererContextValue },
          ...beforeEditableSlots,
          editableNode,
          inactiveSelectionVisible && mountedEditable
            ? React.createElement(InactiveSelectionOverlay, {
                editable: mountedEditable,
                editor,
                root,
              })
            : null,
          ...afterEditableSlots,
          ...caretSlots,
          React.createElement(
            PaginationViewportBridgeContext.Provider,
            { value: null },
            ...portals
          )
        )
      )
    )
  );
}
