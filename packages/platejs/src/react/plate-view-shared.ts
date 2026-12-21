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
import { getFlatTreeParentElement } from '../dom/clip-rect';
import { syncAttr } from '../dom/dom-tree';
import {
  type ContentRootViewport,
  getDocumentSelection,
  isFocusedSpacerIn,
  notifySetSafe,
  subscribeSet,
} from '../dom/roots/state';
import { writeDOMSelectionPoints } from '../dom/selection-writes';
import type { ExternalTextDecoration } from './external-text-host';
import type {
  PlateViewStage,
  RegistryWidgetAdapterOptions,
} from './view-stages';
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

export * from '../dom/roots/state';

export function assignRef<T>(
  ref: React.Ref<T> | undefined,
  node: T | null
): void {
  if (typeof ref === 'function') ref(node);
  else if (isObj(ref)) (ref as { current: T | null }).current = node;
}

export function recoverFocusedSpacer(el: HTMLElement): void {
  const active = el.ownerDocument.activeElement;
  if (isFocusedSpacerIn(el, active)) {
    active.removeAttribute('contenteditable');
    el.focus({ preventScroll: true });
  }
}

export function isTargetInEl(
  host: HTMLElement | null | undefined,
  target: Node | null | undefined
): boolean {
  return Boolean(host && target && host.contains(target));
}

/** Supplies an inspector for every editable surface in this React subtree. */
export const EditorInspectorContext =
  /*#__PURE__*/
  createContext<MountOptions['inspect']>(undefined);

/** Props configuring the mounted `PlateView` editable surface component. */
export interface PlateViewProps extends Pick<
  MountOptions,
  'localReadOnly' | 'toroidal' | 'highlights' | 'peerViews' | 'dragRuntime'
> {
  readonly stages?: readonly PlateViewStage[];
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
  readonly renderPlaceholder?: (props: any) => React.ReactNode;
  readonly unknownWidget?: (props: any) => React.ReactNode;
  readonly unknownWidgetAdapter?: (
    unknownWidget: (props: any) => React.ReactNode,
    root: string | undefined
  ) => React.ComponentType<WidgetComponentProps<any>>;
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

export { normalizeRoot } from '../core/step-validate';
export { syncAttr };

export const HiddenBoundaryRegistryContext =
  /*#__PURE__*/
  createContext<HiddenBoundaryRegistry | null>(null);

const widgetPaths =
  /*#__PURE__*/
  new WeakMap<readonly Descendant[], Map<NodeKey, Path>>();

export function resolveNodePath(
  editor: Editor,
  node: ElementNode,
  nodeKey: NodeKey,
  root: string | undefined
): Path | null {
  const { nodes } = editor.read;
  if (nodes) return nodes.path(node, root) ?? nodes.path(nodeKey, root);
  const children = editor.read.children(root);
  let paths = widgetPaths.get(children);
  if (!paths) {
    const map = new Map<NodeKey, Path>();
    const visit = (items: readonly Descendant[], parent: Path) =>
      items.forEach((item, i) => {
        if (!isElementNode(item)) return;
        const path = [...parent, i];
        const key = editor.read.key(item, root);
        if (key !== null) map.set(key, path);
        visit(item.children, path);
      });
    visit(children, []);
    widgetPaths.set(children, map);
    paths = map;
  }
  return paths.get(nodeKey) ?? null;
}

export function isBlockElementNode(
  editor: Editor,
  node: Descendant
): node is ElementNode {
  return isElementNode(node) && !editor.kit.schema.isInline(node.type);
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

export interface PlateViewRenderersContextValue extends RegistryWidgetAdapterOptions {
  readonly domSpec?: PlateViewProps['domSpec'];
  readonly drivers?: Pick<
    PlateViewProps,
    'stages' | 'highlights' | 'peerViews' | 'toroidal' | 'dragRuntime'
  >;
  readonly PlateViewComponent?: React.ComponentType<PlateViewProps>;
  readonly rootComponent?: ContentRootSlotOptions['rootComponent'];
  readonly renderPlaceholder?: (props: any) => React.ReactNode;
  readonly unknownWidget?: PlateViewProps['unknownWidget'];
  readonly root?: string;
  readonly widgets?: PlateViewProps['widgets'];
}

export const PlateViewRenderersContext =
  /*#__PURE__*/
  React.createContext<PlateViewRenderersContextValue>({});

export const ViewAttributesContext =
  /*#__PURE__*/
  createContext<ReadonlyMap<NodeKey, Record<string, unknown>> | null>(null);

export const viewRangeDecorations =
  /*#__PURE__*/
  new WeakMap<
    Editor,
    NonNullable<DOMSpec['decorateTextLeaf']> & {
      readonly render?: DOMSpec['renderDecoratedLeaf'];
    }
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
  readonly rootComponent?: typeof import('../view-stages/cross-root-runtime').NestedContentRootSlot;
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
  if (children.length !== 1) return false;
  let cur = children[0];
  while (isElementNode(cur) && !editor.kit.schema.isVoid(cur.type)) {
    if (
      cur.childRoot ||
      [cur.childRoots, cur.contentRoots].some(
        (m) => isObj(m) && Object.values(m).some((k) => isString(k) && k)
      )
    ) {
      return false;
    }
    const items = cur.children;
    if (items.length !== 1 || !isElementNode(items[0])) {
      return (
        items.length > 0 && items.every((ch) => isTextNode(ch) && !ch.text)
      );
    }
    cur = items[0];
  }
  return false;
}

export function isStaticSsrFallbackNode(node: ChildNode): boolean {
  return (
    node instanceof HTMLElement &&
    (node.getAttribute('data-widget-static') === 'true' ||
      node.hasAttribute('data-ext-ssr') ||
      (node.tagName === 'SPAN' &&
        node.hasAttribute('data-editor-external-text') &&
        node.getAttribute('data-foreign-surface') === 'external-text' &&
        !node.childNodes.length &&
        !Object.keys(node).some((k) => /^__react(?:Fiber|Props)/.test(k))))
  );
}

export const isStruckAuthoredNode = (
  n: Descendant | null | undefined
): boolean =>
  isObj(n) &&
  Array.isArray(n.authored) &&
  n.authored.some((m) => isObj(m) && m.kind === 'delete');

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

export function keepsSelectionVisibleTarget(
  target: EventTarget | null | undefined
): boolean {
  if (!(target instanceof Node)) return false;
  let el: Element | null =
    target.nodeType === 1 ? (target as Element) : target.parentElement;
  while (el) {
    if (el.hasAttribute(KEEP_SELECTION_VISIBLE_ATTR)) return true;
    el = getFlatTreeParentElement(el);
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
export const ElementIdentity =
  /*#__PURE__*/
  createContext<Pick<ElementContextValue, 'nodeKey' | 'root'> | null>(null);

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

type ComponentDomSpec = (ctx: {
  readonly editor: Editor;
  readonly element: ElementNode;
  readonly path: Path;
}) => DOMElementSpecHint | null | undefined;

export function componentDomSpec(raw: unknown): ComponentDomSpec | null {
  if (!isValidReactComponent(raw)) return null;
  const component = raw as {
    readonly $$typeof?: symbol;
    readonly domSpec?: ComponentDomSpec | null;
    readonly render?: unknown;
    readonly type?: unknown;
  };
  if ('domSpec' in component) {
    return typeof component.domSpec === 'function' ? component.domSpec : null;
  }
  if (component.$$typeof === Symbol.for('react.memo')) {
    return componentDomSpec(component.type);
  }
  if (component.$$typeof === Symbol.for('react.forward_ref')) {
    return componentDomSpec(component.render);
  }
  return null;
}

export const isValidReactComponent = (
  v: unknown
): v is React.ComponentType<any> =>
  typeof v === 'function' ||
  (isObj(v) &&
    '$$typeof' in v &&
    v.$$typeof !== REACT_EL &&
    v.$$typeof !== REACT_TRANSITIONAL_EL);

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
  readonly real: import('./external-text-host').ExternalTextRuntime | null;
}

export const LazyExternalTextBridgeContext =
  /*#__PURE__*/
  createContext<ExternalTextBridgeLike | null>(null);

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
  if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
  if (el.tagName !== 'INPUT') return false;
  const rawType = (el as HTMLInputElement).type;
  return VOID_HISTORY_TEXT_INPUT_TYPES.has(
    isString(rawType) && rawType ? rawType.toLowerCase() : 'text'
  );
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
  if (!Array.isArray(targetPlugins) || !targetPlugins.length) return true;
  return targetPlugins.some((target) => {
    if (isString(target)) return target === nodeType;
    const rec = target as { key?: unknown; node?: { type?: unknown } } | null;
    return Boolean(
      rec && (rec.node?.type === nodeType || rec.key === nodeType)
    );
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
  const rec = contentDOM as { __edLogicalParent?: HTMLElement | null };
  if (rec.__edLogicalParent === restoreParent) rec.__edLogicalParent = null;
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
  if (!domSel?.rangeCount || !domSel.anchorNode || !domSel.focusNode) {
    return null;
  }
  const { anchorNode, anchorOffset, focusNode, focusOffset } = domSel;
  const hit = (el: HTMLElement) =>
    el.contains(anchorNode) || el.contains(focusNode);
  return hit(rootEl) || extraEls?.some(hit)
    ? { anchorNode, anchorOffset, focusNode, focusOffset }
    : null;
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
