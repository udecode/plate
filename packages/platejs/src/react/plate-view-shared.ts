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
  type Point,
} from '../core';
import { editOnly } from '../core/edit-only';
import { getEditorRuntimePluginSlots } from '../core/editor-plugins';
import { isObj, isString } from '../core/plugin-utils';
import type {
  DOMSpec,
  HighlightRange,
  MountedEditorHandle,
  MountOptions,
} from '../dom';
import {
  type ContentRootViewport,
  getDocumentSelection,
  notifySetSafe,
  subscribeSet,
} from '../dom/input/root-state';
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

export * from '../dom/input/root-state';

/** Supplies an inspector for every editable surface in this React subtree. */
export const EditorInspectorContext =
  /*#__PURE__*/
  createContext<MountOptions['inspect']>(undefined);

/** Props configuring the mounted `PlateView` editable surface component. */
export interface PlateViewProps extends Pick<
  MountOptions,
  | 'input'
  | 'points'
  | 'stages'
  | 'toroidal'
  | 'highlights'
  | 'peerViews'
  | 'dragRuntime'
> {
  readonly externalTextHost?: typeof import('./external-text-host');
  readonly boundaryController?: typeof import('./unmounted-boundary-runtime').attachUnmountedBoundaryController;
  readonly attributes?: Readonly<Record<string, string | undefined>>;
  readonly autoFocus?: boolean;
  readonly className?: string;
  readonly decorations?:
    | ((editor: Editor) => readonly HighlightRange[])
    | readonly StructuralDecorationSource[];
  readonly disableDefaultStyles?: boolean;
  readonly domSpec?: DOMSpec;
  readonly editableRef?: React.Ref<HTMLDivElement>;
  readonly inspect?: MountOptions['inspect'];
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
  readonly onPasteResult?: MountOptions['onPasteResult'];
  readonly onSemanticClick?: MountOptions['onSemanticClick'];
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
  readonly drivers?: Pick<
    PlateViewProps,
    | 'input'
    | 'points'
    | 'stages'
    | 'highlights'
    | 'peerViews'
    | 'toroidal'
    | 'dragRuntime'
    | 'externalTextHost'
    | 'boundaryController'
  >;
  readonly PlateViewComponent?: React.ComponentType<PlateViewProps>;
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

export const ViewAttributesContext = createContext<ReadonlyMap<
  NodeKey,
  Record<string, unknown>
> | null>(null);

export const viewRangeDecorations = new WeakMap<
  Editor,
  NonNullable<DOMSpec['decorateTextLeaf']>
>();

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

export interface ContentRootSlotOptions {
  readonly rootComponent?: typeof import('./cross-root-runtime').NestedContentRootSlot;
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

export function resolveNodeSelectionFocusElement(
  spec: PlateViewProps['nodeSelectionFocus']
): HTMLElement | null {
  if (!spec) return null;
  if ('current' in spec) return spec.current;
  return spec;
}

export function isInjectEntryDisabledInReadOnly(
  editor: Editor,
  pluginKey: string
): boolean {
  return editOnly(editor.kit.pluginsByKey.get(pluginKey), 'inject');
}

export function isSingleEmptyDefaultBlock(
  editor: Editor,
  root: string | undefined
): boolean {
  const children = editor.read.children(root);
  let first = children.length === 1 ? children[0] : null;
  while (
    first &&
    isElementNode(first) &&
    first.children.length === 1 &&
    isElementNode(first.children[0]) &&
    !editor.kit.schema.isVoid(first.type) &&
    !first.childRoots &&
    !first.contentRoots &&
    !first.childRoot
  ) {
    first = first.children[0];
  }
  if (!first || !isElementNode(first) || editor.kit.schema.isVoid(first.type)) {
    return false;
  }
  const rec = first as Record<string, unknown>;
  if (isString(rec.childRoot) && rec.childRoot) return false;
  for (const field of ['childRoots', 'contentRoots'] as const) {
    const map = rec[field];
    if (
      isObj(map) &&
      !Array.isArray(map) &&
      Object.values(map).some((v) => isString(v) && v)
    ) {
      return false;
    }
  }
  return (
    first.children.length > 0 &&
    first.children.every((ch) => isTextNode(ch) && ch.text.length === 0)
  );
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
  if (!isObj(n)) return false;
  const raw = (n as Record<string, unknown>).authored;
  return (
    Array.isArray(raw) &&
    raw.some(
      (m) => isObj(m) && (m as { readonly kind?: unknown }).kind === 'delete'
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

export class MissingElementError extends Error {
  override name = 'MissingElementError';
}
export const ElementIdentity = createContext<Pick<
  ElementContextValue,
  'nodeKey' | 'root'
> | null>(null);

export function ElementProvider({
  value,
  children,
}: {
  value: ElementContextValue;
  children?: React.ReactNode;
}) {
  const { nodeKey, root } = value;
  const identity = React.useMemo(() => ({ nodeKey, root }), [nodeKey, root]);
  return React.createElement(
    ElementIdentity.Provider,
    { value: identity },
    React.createElement(ElementContext.Provider, { value }, children)
  );
}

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

type RenderElementDomSpec = (ctx: {
  readonly editor: Editor;
  readonly element: ElementNode;
  readonly path: Path;
}) => DOMElementSpecHint | null | undefined;

export function getRenderElementDomSpecFn(
  renderElement: unknown
): RenderElementDomSpec | null {
  if (!isValidReactComponent(renderElement)) return null;
  const component = renderElement as {
    readonly $$typeof?: symbol;
    readonly domSpec?: RenderElementDomSpec | null;
    readonly render?: unknown;
    readonly type?: unknown;
  };
  if ('domSpec' in component) {
    return typeof component.domSpec === 'function' ? component.domSpec : null;
  }
  if (component.$$typeof === Symbol.for('react.memo')) {
    return getRenderElementDomSpecFn(component.type);
  }
  if (component.$$typeof === Symbol.for('react.forward_ref')) {
    return getRenderElementDomSpecFn(component.render);
  }
  return null;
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
  slotName: 'wrapNode' | 'wrapNodeChildren',
  readOnly = editor.read.view.isReadOnly()
): readonly NodeWrapperDescriptor[] {
  const out: NodeWrapperDescriptor[] = [];
  const seen = new Set<unknown>();
  const addRaw = (raw: unknown, pluginKey: string) => {
    if (!raw) return;
    if (readOnly && editOnly(editor.kit.pluginsByKey.get(pluginKey), 'slots')) {
      return;
    }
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

export interface ExternalTextBridgeLike {
  readonly host?: typeof import('./external-text-host');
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

export function isUnknownPreservedElement(
  editor: Editor,
  el: ElementNode
): boolean {
  const { schema } = editor.kit;
  return schema.unknown === 'preserve' && !schema.nodes.has(el.type);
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
      isString(rawType) && rawType.length > 0 ? rawType.toLowerCase() : 'text';
    return VOID_HISTORY_TEXT_INPUT_TYPES.has(type);
  }
  return false;
}

export function isSetContentRootSlot(
  editor: Editor,
  ownerType: string,
  slotName: string
): boolean {
  const slot = editor.kit.schema.getElementContentRoots(ownerType)[slotName];
  return isObj(slot) && isObj(slot.structure) && slot.structure.kind === 'set';
}

export function matchesInjectTargetPlugin(
  targetPlugins: readonly unknown[] | undefined,
  nodeType: string
): boolean {
  if (!Array.isArray(targetPlugins) || targetPlugins.length === 0) return true;
  return targetPlugins.some((target) => {
    if (isString(target)) return target === nodeType;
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
