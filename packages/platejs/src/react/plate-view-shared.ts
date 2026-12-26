import React, { createContext, createElement, useMemo } from 'react';

import {
  type Descendant,
  type DOMLeafSpecHint,
  type Editor,
  type ElementNode,
  facet,
  isElementNode,
  type NodeKey,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  type Selection,
  slotFacet,
} from '../core';
import { isSafeObjectKey } from '../core/clone';
import { editOnly } from '../core/edit-only';
import { getOrInit, isFunction, isObj, isString } from '../core/plugin-utils';
import {
  extractComponentDomSpec,
  forEachInjectProp,
  isReactComponentLike,
  isUnsafeReactAttr,
  mergeClassName,
  sanitizeReactStyle,
  sanitizeUrlAttrValue,
} from '../core/render-spec';
import { normalizeRoot } from '../core/step-validate';
import type {
  DOMSpec,
  HighlightRange,
  MountedEditorHandle,
  MountOptions,
} from '../dom';
import { getFlatTreeParentElement } from '../dom/clip-rect';
import { domLocatePath as nodesPath } from '../dom/doc-read';
import { isIdleEl, syncAttr } from '../dom/dom-tree';
import {
  type ContentRootViewport,
  getDocumentSelection,
  notifySetSafe,
  subscribeSet,
} from '../dom/roots/state';
import { writeDOMSelectionPoints } from '../dom/selection-writes';
import type { WidgetHoleInfo } from '../dom/types';
import type { ViewFeature } from './view-features';
import type {
  BoundWidgetConfig,
  NodeViewSpec,
  WidgetComponentProps,
} from './widgets';

export { runtimeDecoratorOps } from '../dom/mount-decorators';
export * from '../dom/roots/state';
export { normalizeRoot, syncAttr };

type WidgetComp = React.ComponentType<WidgetComponentProps<any>>;
type AnyComp = React.ComponentType<any>;
type AnyFn = (...args: any[]) => any;
type Rec = Readonly<Record<string, unknown>>;
type Unsub = () => void;
type SubFn = (listener: () => void) => Unsub;
type OverlayHostLike = Readonly<{
  readonly DecoratedBlockPortal: AnyComp;
  readonly OverlayLayer: AnyComp;
  readonly createPlateRuntimeDecorateTextLeaf: AnyFn;
  readonly runtimeDecoratorOps?: MountOptions['runtimeDecoratorOps'];
  readonly [key: string]: unknown;
}>;

/** Explicit React components keyed by element type. Native nodes use DOMSpec. */
export interface RegistryWidgetAdapterOptions {
  readonly components?: Readonly<Record<string, AnyComp>>;
  readonly externalTextLabels?: Readonly<Record<string, string>>;
}

export type SyncRegistryHostFn = (
  hole: WidgetHoleInfo,
  hostEl: HTMLElement,
  keyStr: string,
  isInlineHost: boolean,
  isVoidHost: boolean
) => void;

export interface OverlayStateLike {
  readonly compiledDecorations: CompiledStructuralDecorations;
  readonly decorateDomSpec: AnyFn;
  readonly decorateTextLeaf: DOMSpec['decorateTextLeaf'];
  readonly getBlockDeco: AnyFn;
  readonly hasMarkDecoSources?: boolean;
  readonly isPagedVirtualized?: boolean;
  readonly isPagedVirtualizedRef?: React.RefObject<boolean>;
  readonly mount: AnyFn;
  readonly onCompositionEnd: AnyFn;
  readonly overlayHost: OverlayHostLike;
  readonly pagedRetainedIndexes: readonly number[];
  readonly promotedPagedIndexes: ReadonlySet<number>;
  readonly refreshDocument: (commit?: import('../core').Commit) => void;
  readonly renderBridgeSync: () => React.ReactNode;
  readonly renderInactive: (editable: HTMLElement | null) => React.ReactNode;
  readonly setPromotedPagedIndexes: React.Dispatch<
    React.SetStateAction<ReadonlySet<number>>
  >;
  readonly syncDom: (
    el: HTMLElement,
    readOnly: boolean,
    handle: MountedEditorHandle | null
  ) => void;
}
export interface TableViewHostLike {
  readonly attachTableWidgetDetachEffect: AnyFn;
  readonly detachTableHoleIfMounted: AnyFn;
  readonly renderTableRowsRange: AnyFn;
  readonly shouldSkipTableChildWidgetHole: AnyFn;
  readonly shouldSkipTableInlineChildHole: AnyFn;
  readonly skipHole?: AnyFn;
}

interface ExternalTextHostModuleLike {
  readonly EditableExternalText: AnyComp;
  readonly ExternalTextRuntime: new (editor: Editor, root?: string) => any;
  readonly ExternalTextRuntimeContext: React.Context<any>;
}

interface RegistryHostModuleLike {
  readonly DefaultPromotedWidget: WidgetComp;
  readonly WrapDispatcher?: React.ComponentType<{
    readonly children?: React.ReactNode;
    readonly editor: Editor;
    readonly root?: string;
  }>;
  readonly adaptUnknownWidget: AnyFn;
  readonly adaptVoidComponent: AnyFn;
  readonly buildElementSpecFn: AnyFn;
  readonly clearStatic?: (container: HTMLElement) => void;
  readonly createPortalViewDispatcher: (...args: any[]) => PortalViewDispatcher;
  readonly detachHiddenTableWrapper: AnyFn;
  readonly detachTableHoleIfMounted?: AnyFn;
  readonly hasAnyNodeWrappers?: (editor: Editor) => boolean;
  readonly hasDynamicDomSpecRegistryComponent: AnyFn;
  readonly hasRegistryComponent: AnyFn;
  readonly isRegistryHole: AnyFn;
  readonly isRegistryWidgetElement: AnyFn;
  readonly mergeComponentsIntoWidgetMap: AnyFn;
  readonly ownsPlaceholder: (component: object) => boolean;
  readonly resolveFallbackWidget: AnyFn;
  readonly shouldSkipTableInlineChildHole?: AnyFn;
  readonly subscribeWrappers?: (
    editor: Editor,
    onCleanup: (fn: () => void) => void,
    flush: () => void
  ) => void;
  readonly syncPortalMountSelection: AnyFn;
  readonly syncRegistryHost: SyncRegistryHostFn;
  readonly tableView?: TableViewHostLike;
  readonly widgetHost?: Partial<import('../dom/types').WidgetHoleHooks>;
}

export interface ResolvedViewProps
  extends PlateViewProps, RegistryWidgetAdapterOptions {
  readonly applyWidgetStaticContent?: import('../dom/types').WidgetHoleHooks['applyStaticFallback'];
  readonly boundaryController?: (ctx: any) => {
    readonly cleanup: Unsub;
    readonly getCtrl: () => any;
    readonly handleCommit: (commit: any) => void;
    readonly resetOmittedChildren: Unsub;
  };
  readonly createHiddenBoundaryRegistry?: typeof createHiddenBoundaryRegistry;
  readonly externalTextHost?: ExternalTextHostModuleLike;
  readonly interactions?: (ctx: any) => {
    readonly afterDestroy: Unsub;
    readonly attach?: (handle: MountedEditorHandle) => void;
    readonly dispose: Unsub;
    readonly onCommit: (commit: any) => void;
    readonly onCompositionEnd?: Unsub;
    readonly pagedMountOpts?: Partial<MountOptions>;
    readonly sharedCtx?: Record<string, unknown>;
    readonly sync?: Unsub;
    readonly syncInjects?: (syncKeyed?: boolean) => void;
  };
  readonly nestedRoots?: MountOptions['nestedRoots'];
  readonly overlayHost?: OverlayHostLike;
  readonly registry?: RegistryHostModuleLike;
  readonly rootComponent?: AnyComp;
  readonly tableView?: TableViewHostLike;
  readonly widgetConfigs?: ReadonlyMap<string, BoundWidgetConfig<any>>;
}

export interface ExternalTextDecorationLike {
  readonly attributes?: Rec;
  readonly end: number;
  readonly key?: string;
  readonly start: number;
  readonly [key: string]: unknown;
}

export interface StructuralDecorationItem {
  readonly anchor?: Point;
  readonly as?: 'div' | 'li' | 'span' | 'tr';
  readonly at?: Path | Point;
  readonly atomic?: boolean;
  readonly attributes?: Rec;
  readonly block?: boolean;
  readonly copyPolicy?: 'exclude' | 'model';
  readonly focus?: Point;
  readonly from?: Path;
  readonly key?: string;
  readonly kind?: 'mark' | 'node' | 'replace' | 'widget';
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
  }) => Unsub | void;
  readonly read: (ctx: {
    readonly editor: Editor;
    readonly entry: readonly [Descendant, Path];
  }) => readonly StructuralDecorationItem[] | void;
  readonly subscribe?: SubFn;
}

export const NOOP = () => {};

export function assignRef<T>(
  ref: React.Ref<T> | undefined,
  node: T | null
): (() => void) | void {
  if (typeof ref === 'function') return ref(node);
  if (ref) (ref as { current: T | null }).current = node;
}

export function recoverFocusedSpacer(el: HTMLElement): void {
  const a = el.ownerDocument.activeElement;
  if (
    a instanceof HTMLElement &&
    a !== el &&
    el.contains(a) &&
    a.hasAttribute('data-editor-spacer')
  ) {
    a.removeAttribute('contenteditable');
    el.focus({ preventScroll: true });
  }
}

export const isTargetInEl = (
  host: HTMLElement | null | undefined,
  target: Node | null | undefined
): boolean => Boolean(host && target && host.contains(target));

/** Context providing an inspector hook to mounted PlateView instances. */
export const EditorInspectorContext =
  /*#__PURE__*/
  createContext<MountOptions['inspect']>(undefined);

export type EditableChromeAdapter = readonly [
  attachEmptyDocInsert: AnyFn,
  cleanupActivity: AnyFn,
  defaultRenderPlaceholder: (props: any) => React.ReactElement,
  isSingleEmptyDefaultBlock: (editor: Editor, root?: string) => boolean,
  registerMountedRootEditable: (
    editor: Editor,
    rootKey: string,
    handle: MountedEditorHandle
  ) => Unsub,
  resolveScrollContainer: (
    el: HTMLElement,
    explicit: HTMLElement | null | undefined,
    virtualize: boolean
  ) => HTMLElement | null | undefined,
  reviveEditorView: (editor: Editor) => boolean,
  ChromeSync: AnyComp,
  PlaceholderPortalWrapper?: AnyComp,
  notifyRootFocusListeners?: (editor: Editor) => void,
  observePrintMedia?: (
    win: Window,
    onChange: (printing: boolean) => void
  ) => Unsub,
  stripStaticFallback?: (container: HTMLElement) => void,
];

export type ChromeStateBridge = readonly [
  readonly React.ReactElement[],
  readonly React.ReactElement[],
  readonly React.ReactElement[],
  ReadonlyArray<{ readonly component: AnyComp; readonly key: string }>,
  boolean,
  boolean,
  (active: boolean) => void,
  () => React.ReactElement | null,
  (
    key: NodeKey,
    node: unknown,
    ownsPh: boolean
  ) => PlaceholderSlotConfig | undefined,
];

/** Event payload emitted when undo or redo replays on an editor surface. */
export interface ContentHistoryReplayEvent {
  readonly direction: 'redo' | 'undo';
  readonly result?: { readonly reason?: string; readonly status: string };
}

type DivEv<E> = (event: E, context?: any) => any;

type PlateViewOwnProps = Partial<
  Record<
    'onBlur' | 'onClick' | 'onFocus' | 'onInput' | 'onKeyDown',
    DivEv<any>
  > &
    Record<
      'onCopy' | 'onCut' | 'onPaste',
      DivEv<React.ClipboardEvent<HTMLDivElement>>
    > &
    Record<
      'onDragEnd' | 'onDragLeave' | 'onDragOver' | 'onDragStart' | 'onDrop',
      DivEv<React.DragEvent<HTMLDivElement>>
    >
> & {
  readonly attributes?: Readonly<Record<string, string | undefined>>;
  readonly autoComplete?: string;
  readonly autoFocus?: boolean;
  readonly autoFocusOnEditable?: boolean;
  readonly className?: string;
  readonly decorations?:
    | ((editor: Editor) => readonly HighlightRange[])
    | readonly StructuralDecorationSource[];
  readonly disableDefaultStyles?: boolean;
  readonly disabled?: boolean;
  readonly domSpec?: DOMSpec;
  readonly editableChrome?: EditableChromeAdapter;
  readonly editableRef?: React.Ref<HTMLDivElement>;
  readonly estimatedBlockSize?: number;
  readonly features?: readonly ViewFeature[];
  readonly inspect?: MountOptions['inspect'];
  readonly isNestedContentRoot?: boolean;
  readonly maxActivePortals?: number;
  readonly nodeSelectionFocus?:
    | HTMLElement
    | React.RefObject<HTMLElement | null>
    | null;
  readonly nodeViews?: ReadonlyArray<NodeViewSpec<any>>;
  readonly onAutoFocusEditable?: () => void;
  readonly onDOMBeforeInput?: DivEv<InputEvent>;
  readonly onHistoryReplay?: (event: ContentHistoryReplayEvent) => void;
  readonly onMounted?: (handle: MountedEditorHandle | null) => void;
  readonly onPasteResult?: MountOptions['onPasteResult'];
  readonly onPointerSelectionEnd?: (selection: import('../core').Range) => void;
  readonly onSemanticClick?: MountOptions['onSemanticClick'];
  readonly overscan?: number;
  readonly placeholder?: string;
  readonly readOnly?: boolean;
  readonly ref?: React.Ref<HTMLDivElement>;
  readonly renderPlaceholder?: (props: any) => React.ReactNode;
  readonly root?: string;
  readonly scrollContainer?: HTMLElement | null;
  readonly spellCheck?: boolean;
  readonly style?: React.CSSProperties;
  readonly tabIndex?: number;
  readonly unknownWidget?: (props: any) => React.ReactNode;
  readonly unknownWidgetAdapter?: (
    unknownWidget: (props: any) => React.ReactNode,
    root: string | undefined
  ) => WidgetComp;
  readonly viewport?: ContentRootViewport;
  readonly viewportHeightPx?: number;
  readonly virtualize?: boolean;
  readonly virtualized?:
    | boolean
    | Readonly<{
        readonly estimatedBlockSize?: number;
        readonly overscan?: number;
        readonly [key: string]: unknown;
      }>;
  readonly widgets?: Readonly<Record<string, WidgetComp>>;
};

/** Props configuring the mounted `PlateView` editable surface component. */
export interface PlateViewProps
  extends
    Pick<
      MountOptions,
      | 'dragRuntime'
      | 'highlights'
      | 'localReadOnly'
      | 'peerViews'
      | 'slotView'
      | 'toroidal'
    >,
    PlateViewOwnProps,
    Omit<React.HTMLAttributes<HTMLDivElement>, keyof PlateViewOwnProps> {}

export const HIDDEN_BOUNDARY_DETACH_COUNTS =
  /*#__PURE__*/
  new WeakMap<HTMLElement, number>();
export const EXPLICIT_CONTENT_BOUNDARY_DOMS =
  /*#__PURE__*/
  new WeakSet<HTMLElement>();

export const ContentBoundaryOwnerContext =
  /*#__PURE__*/
  createContext<{
    readonly childCount: number;
    readonly contentDOM: HTMLElement | null;
    readonly ownerPath: Path;
    readonly renderChildrenRange: (range?: {
      readonly from?: number;
      readonly to?: number;
    }) => React.ReactNode;
    readonly wrappedContentSlot: React.ReactElement | null;
  } | null>(null);

export interface HiddenBoundaryEntry {
  readonly boundaryId: string;
  readonly copyPolicy: 'exclude' | 'model';
  readonly fromPath: Path;
  readonly onMaterialize?: (payload: any) => void;
  readonly ownerPath: Path;
  readonly selectionPolicy: 'materialize' | 'model' | 'skip';
  readonly toPath: Path;
}

export interface HiddenBoundaryRegistry {
  readonly entries: Map<string, HiddenBoundaryEntry>;
  readonly register: (key: string, entry: HiddenBoundaryEntry) => Unsub;
  readonly subscribe: SubFn;
}
export const HiddenBoundaryRegistryContext =
  /*#__PURE__*/
  createContext<HiddenBoundaryRegistry | null>(null);

export const resolveNodePath = (
  editor: Editor,
  node: ElementNode,
  nodeKey: NodeKey,
  root: string | undefined
): Path | null =>
  nodesPath(editor, node, root) ?? nodesPath(editor, nodeKey, root);

export const isBlockElementNode = (
  editor: Editor,
  node: Descendant
): node is ElementNode =>
  isElementNode(node) && !editor.state.schema.isInline(node.type);

export function createHiddenBoundaryRegistry(): HiddenBoundaryRegistry {
  const entries = new Map<string, HiddenBoundaryEntry>();
  const ls = new Set<Unsub>();
  return {
    entries,
    register: (key, entry) => {
      entries.set(key, entry);
      notifySetSafe(ls);
      return () => {
        if (entries.get(key) === entry && entries.delete(key)) {
          notifySetSafe(ls);
        }
      };
    },
    subscribe: (l) => subscribeSet(ls, l),
  };
}

export interface PlateViewRenderersContextValue extends RegistryWidgetAdapterOptions {
  readonly PlateViewComponent?: React.ComponentType<PlateViewProps>;
  readonly domSpec?: PlateViewProps['domSpec'];
  readonly drivers?: Pick<
    PlateViewProps,
    'dragRuntime' | 'highlights' | 'peerViews' | 'toroidal'
  >;
  readonly renderPlaceholder?: (props: any) => React.ReactNode;
  readonly root?: string;
  readonly rootComponent?: AnyComp;
  readonly tableView?: TableViewHostLike;
  readonly unknownWidget?: PlateViewProps['unknownWidget'];
  readonly widgets?: PlateViewProps['widgets'];
}
export const PlateViewRenderersContext =
  /*#__PURE__*/
  createContext<PlateViewRenderersContextValue>({});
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

type DecoBase = Readonly<{
  attributes?: Rec;
  key: string;
  render?: () => React.ReactNode;
}>;
export type CompiledMarkSpan = import('../html/core-html').LeafDecorationSpan;
export type CompiledBlockWidget = DecoBase &
  Readonly<{ blockIndex: number; render: () => React.ReactNode; side: number }>;
export type CompiledBlockFold = DecoBase &
  Readonly<{
    copyPolicy: 'exclude' | 'model';
    fromIndex: number;
    toIndex: number;
  }>;
export type CompiledInlineWidget = DecoBase &
  Readonly<{
    offset: number;
    path: Path;
    render: () => React.ReactNode;
    side: number;
  }>;
export type CompiledInlineReplace = DecoBase &
  Readonly<{ endOffset: number; path: Path; startOffset: number }>;
export type BlockDecorationBundle = Readonly<{
  afterWidgets: readonly CompiledBlockWidget[];
  beforeWidgets: readonly CompiledBlockWidget[];
  fold: CompiledBlockFold | null;
  hasInline: boolean;
  inlineByRelPath: ReadonlyMap<
    string,
    Readonly<{
      replaces: readonly CompiledInlineReplace[];
      widgets: readonly CompiledInlineWidget[];
    }>
  >;
  version: number;
}>;
export type CompiledStructuralDecorations = Readonly<{
  atomicIntervals: readonly CompiledInlineReplace[];
  blockBundles: ReadonlyMap<number, BlockDecorationBundle>;
  decoratedBlockIndices: ReadonlySet<number>;
  externalDecorationsByLeafPath: ReadonlyMap<
    string,
    readonly ExternalTextDecorationLike[]
  >;
  foldByBlockIndex: ReadonlyMap<number, CompiledBlockFold>;
  hasAny: boolean;
  markSignature: string;
  markSpansByLeafPath: ReadonlyMap<string, readonly CompiledMarkSpan[]>;
  version: number;
}>;

export interface ContentRootSlotOptions {
  readonly ariaLabel?: string;
  readonly autoFocus?: boolean;
  readonly className?: string;
  readonly id?: string;
  readonly nodeSelectionFocus?: PlateViewProps['nodeSelectionFocus'];
  readonly placeholder?: string;
  readonly readOnly?: boolean;
  readonly rootComponent?: AnyComp;
  readonly tabIndex?: number;
  readonly viewport?: ContentRootViewport;
  readonly [key: string]: unknown;
}

export const resolveNodeSelectionFocusElement = (
  spec: PlateViewProps['nodeSelectionFocus']
): HTMLElement | null =>
  !spec ? null : 'current' in spec ? spec.current : spec;

export const VIEW_FACET_KIND =
  /*#__PURE__*/
  Symbol.for('platejs.react.viewFacetKind');

export const VIEW_HOST_FACET =
  /*#__PURE__*/
  Symbol.for('platejs.react.viewHost');

export const FULL_VIEW_HOOK: {
  core?: React.ComponentType<PlateViewProps>;
} = {};

export const ViewEditableContext =
  /*#__PURE__*/
  createContext<HTMLElement | null>(null);

export interface MarkHostSnapshot {
  readonly hosts: readonly HTMLElement[];
  readonly version: number;
}
export const EMPTY_MARK_HOSTS: MarkHostSnapshot = { hosts: [], version: -1 };
export const sameMarkHostSnap = (
  a: MarkHostSnapshot | undefined,
  hosts: readonly HTMLElement[],
  version: number
): boolean =>
  a?.version === version &&
  a.hosts.length === hosts.length &&
  hosts.every((h, i) => h === a.hosts[i]);

export interface MarkHostStoreLike {
  readonly getSnapshot: () => MarkHostSnapshot;
  readonly subscribe: SubFn;
}
export interface NativeHydrationControllerLike {
  readonly destroy: Unsub;
  readonly getSnapshot: () => number;
  readonly isHydrated: (hole: WidgetHoleInfo) => boolean;
  readonly onPortalMount: (container: HTMLElement) => void;
  readonly onPortalUnmount: (container: HTMLElement) => void;
  readonly subscribe: SubFn;
  readonly syncHoles: (holes: ReadonlyMap<NodeKey, WidgetHoleInfo>) => void;
  readonly updateEntries: (entries: ReadonlyMap<string, any>) => void;
}
export interface HydrationBridgeLike {
  readonly isHydrated: (hole: WidgetHoleInfo) => boolean;
  readonly onHoles: (holes: ReadonlyMap<NodeKey, WidgetHoleInfo>) => void;
  readonly onMount: (container: HTMLElement, mounted: boolean) => void;
  readonly sync?: Unsub;
}
export interface NativeViewFacetCtx {
  applyStatic?: import('../dom/types').WidgetHoleHooks['applyStaticFallback'];
  clearStatic?: (container: HTMLElement) => void;
  createHiddenBoundaryRegistry?: () => HiddenBoundaryRegistry;
  readonly dom: Record<string, (n: any, p: Path) => any>;
  readonly features: Array<ViewFeature & { readonly overlayKey?: unknown }>;
  hooks?: Partial<import('../dom/types').WidgetHoleHooks>;
  hydration?: {
    readonly Sync: AnyComp;
    readonly entries: ReadonlyMap<string, any>;
    readonly isHoleHydrated: AnyFn;
  };
  leaf?: DOMSpec['leaf'];
  readonly portals: Array<
    (ctx: {
      readonly editable: HTMLElement;
      readonly editor: Editor;
      readonly markHostStore: MarkHostStoreLike;
      readonly readOnly: boolean;
      readonly root?: string;
    }) => React.ReactNode
  >;
  registry?: RegistryHostModuleLike;
  tableView?: TableViewHostLike;
  readonly widgets: Map<string, BoundWidgetConfig<any>>;
}

/** Context providing shared opt-in ViewFeature entries to PlateViews. */
export const EditorViewFeatures =
  /*#__PURE__*/
  createContext<readonly ViewFeature[] | undefined>(undefined);
export const PortalReadOnlyContext =
  /*#__PURE__*/
  createContext(false);
export const EditorReadOnlyContext =
  /*#__PURE__*/
  createContext<boolean | undefined>(undefined);
export const PortalContainerContext =
  /*#__PURE__*/
  createContext<HTMLElement | null>(null);

export interface InactiveSelectionStore {
  readonly getSnapshot: () => boolean;
  readonly hasSelection: () => boolean;
  readonly setVisible: (visible: boolean) => void;
  readonly subscribe: SubFn;
}
export interface InactiveSelectionCoordinator {
  readonly register: (store: InactiveSelectionStore) => Unsub;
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
  for (
    let el: Element | null =
      target instanceof Node
        ? target.nodeType === 1
          ? (target as Element)
          : target.parentElement
        : null;
    el;
    el = getFlatTreeParentElement(el)
  ) {
    if (el.hasAttribute('data-editor-keep-selection-visible')) return true;
  }
  return false;
}

export interface PlaceholderSlotConfig {
  readonly disableDefaultStyles?: boolean;
  readonly placeholder?: string;
  readonly renderPlaceholder?: (props: any) => React.ReactNode;
  readonly showPlaceholder: boolean;
}
/** Current element node, key, path, and root provided by ElementContext. */
export interface ElementContextValue {
  readonly element: ElementNode;
  readonly nodeKey?: NodeKey | null;
  readonly path: Path;
  readonly root?: string;
}
/** React context exposing the nearest rendered Plate element metadata. */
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
  children,
  value,
}: {
  children?: React.ReactNode;
  value: ElementContextValue;
}) {
  const { nodeKey, root } = value;
  const id = useMemo(() => ({ nodeKey, root }), [nodeKey, root]);
  return createElement(
    ElementIdentity.Provider,
    { value: id },
    createElement(ElementContext.Provider, { value }, children)
  );
}

export interface PortalViewDispatcher {
  readonly subscribeFocus: SubFn;
  readonly subscribeKey: (key: NodeKey, listener: Unsub) => Unsub;
  readonly subscribePath: SubFn;
  readonly subscribeSelectionForKey: (key: NodeKey, listener: Unsub) => Unsub;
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
export const TABLE_ROW_TYPES =
  /*#__PURE__*/
  new Set(['table-row', 'tableRow', 'tr']);
export { extractComponentDomSpec as componentDomSpec };
export const isValidReactComponent = isReactComponentLike as (
  v: unknown
) => v is AnyComp;

export interface NodeWrapperDescriptor {
  readonly component: AnyComp;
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
  readOnly = editor.state.readOnly
): readonly NodeWrapperDescriptor[] {
  const out: NodeWrapperDescriptor[] = [];
  const seen = new Set<unknown>();
  for (const { component: raw, pluginKey } of facet(editor, slotFacet).get(
    slotName
  ) ?? []) {
    if (readOnly && editOnly(editor, pluginKey, 'slots')) continue;
    const isDirect = isValidReactComponent(raw);
    const comp = isDirect
      ? raw
      : isObj(raw) && 'component' in raw
        ? raw.component
        : null;
    if (!isValidReactComponent(comp) || seen.has(comp)) continue;
    seen.add(comp);
    const match = !isDirect
      ? (raw as { match?: NodeWrapperDescriptor['match'] }).match
      : undefined;
    out.push({
      component: comp,
      isFactory: isDirect && isFunction(raw),
      ...(isFunction(match) && { match }),
      pluginKey,
    });
  }
  return out;
}

export const hasAnyNodeWrappers = (editor: Editor): boolean => {
  const s = facet(editor, slotFacet);
  return Boolean(
    s.get('wrapNode')?.length || s.get('wrapNodeChildren')?.length
  );
};

export const matchesWrapperDesc = (
  d: NodeWrapperDescriptor,
  editor: Editor,
  node: ElementNode,
  path: Path
): boolean => {
  try {
    return (
      !d.match ||
      Boolean(d.match({ editor, element: node, node, path, renderPath: path }))
    );
  } catch {
    return false;
  }
};

export const hasMatchingNodeWrapper = (
  editor: Editor,
  el: ElementNode,
  path: Path
): boolean =>
  (['wrapNode', 'wrapNodeChildren'] as const).some((slot) =>
    collectNodeWrapperDescriptors(editor, slot).some((d) => {
      const fn =
        slot === 'wrapNodeChildren' &&
        (d.component as { readonly domSpec?: (c: any) => unknown })?.domSpec;
      if (!isFunction(fn)) return matchesWrapperDesc(d, editor, el, path);
      try {
        return fn({ editor, element: el, path }) === null;
      } catch {
        return false;
      }
    })
  );

export const StableNodeWrapperProxy = ({
  impl,
  wrapperProps,
  ...extra
}: {
  readonly impl: (p: any) => React.ReactNode;
  readonly wrapperProps: Record<string, unknown>;
  readonly [key: string]: unknown;
}): React.ReactNode =>
  impl(
    Object.defineProperties(
      {},
      {
        ...Object.getOwnPropertyDescriptors(wrapperProps),
        ...Object.getOwnPropertyDescriptors(extra),
      }
    )
  );

export interface ExternalTextBridgeLike {
  readonly host?: ExternalTextHostModuleLike;
  readonly real: any;
}
export const LazyExternalTextBridgeContext =
  /*#__PURE__*/
  createContext<ExternalTextBridgeLike | null>(null);

export const syncAttrs = (
  el: Element,
  entries: ReadonlyArray<readonly [string, string | null]>
): void => entries.forEach(([k, v]) => syncAttr(el, k, v));
export const clearAttrs = (el: Element, names: readonly string[]): void =>
  names.forEach((k) => syncAttr(el, k, null));
export const isUnknownPreservedElement = (
  editor: Editor,
  el: ElementNode
): boolean =>
  editor.state.schema.unknown === 'preserve' &&
  !editor.state.schema.nodes.has(el.type);
export const isNativeTextControlElement = (el: HTMLElement): boolean =>
  el.tagName === 'TEXTAREA' ||
  el.tagName === 'SELECT' ||
  (el.tagName === 'INPUT' &&
    /^(email|number|password|search|tel|text|url)$/.test(
      (isString((el as HTMLInputElement).type) && (el as HTMLInputElement).type
        ? (el as HTMLInputElement).type
        : 'text'
      ).toLowerCase()
    ));
export const linkWidgetContentDOM = (
  contentDOM: HTMLElement,
  restoreParent: HTMLElement
): void => {
  (contentDOM as { __edLogicalParent?: HTMLElement | null }).__edLogicalParent =
    restoreParent;
  (
    restoreParent as { __edWidgetContent?: HTMLElement | null }
  ).__edWidgetContent = contentDOM;
};

const COMPOSED_REFS =
  /*#__PURE__*/
  new WeakMap<object, WeakMap<object, (n: unknown) => (() => void) | void>>();
const isRef = (v: unknown): v is ((n: unknown) => any) | { current: unknown } =>
  isFunction(v) || (isObj(v) && 'current' in v);
const composeRefs = (
  prev: ((n: unknown) => any) | { current: unknown },
  next: ((n: unknown) => any) | { current: unknown }
) =>
  getOrInit(
    getOrInit(COMPOSED_REFS, prev, () => new WeakMap()),
    next,
    () => (n: unknown) => {
      const ra = assignRef(prev, n);
      const rb = assignRef(next, n);
      if (isFunction(ra) || isFunction(rb)) {
        return () => {
          if (isFunction(rb)) rb();
          else assignRef(next, null);
          if (isFunction(ra)) ra();
          else assignRef(prev, null);
        };
      }
      return undefined;
    }
  );

const mergeAttr = (t: Record<string, unknown>, k: string, v: unknown): void => {
  if (v === undefined) return;
  const lo = k.toLowerCase();
  if (
    !isSafeObjectKey(lo) ||
    lo === 'dangerouslysetinnerhtml' ||
    lo === 'srcdoc' ||
    (lo.startsWith('on') && !isFunction(v))
  ) {
    return;
  }
  if (k === 'className' && isString(v)) {
    t.className = mergeClassName(isString(t.className) ? t.className : '', v);
  } else if (k === 'style' && isObj(v) && !Array.isArray(v)) {
    const safe = sanitizeReactStyle(v);
    if (Object.keys(safe).length) {
      t.style = isObj(t.style) ? { ...t.style, ...safe } : safe;
    }
  } else if (k === 'ref') {
    if (!isRef(v)) return;
    t.ref = isRef(t.ref) ? composeRefs(t.ref, v) : v;
  } else if (isString(v)) {
    const safe = sanitizeUrlAttrValue(lo, v);
    if (safe !== null) t[k] = safe;
  } else t[k] = v;
};

export const mergeNodeAttrs = (t: Record<string, unknown>, extra: unknown) => {
  if (isObj(extra)) {
    for (const [k, v] of Object.entries(extra)) mergeAttr(t, k, v);
  }
};

export const applyInjectNodeProps = (
  editor: Editor,
  node: ElementNode,
  path: readonly number[],
  attrs: Record<string, unknown>,
  readOnly?: boolean
): void =>
  forEachInjectProp(
    editor.state.plugins,
    editor.state.schema,
    node,
    path,
    true,
    Boolean(readOnly || editor.state.readOnly),
    editor,
    () => attrs,
    (k, v) => {
      if (!isUnsafeReactAttr(k)) mergeAttr(attrs, k, v);
    }
  );

export function revealStaticHiddenContentDOM(
  el: HTMLElement,
  allowSpacerBlock = false
): void {
  if (el.getAttribute('data-widget-static-hidden') !== 'true') return;
  el.hidden = false;
  const prev = el.getAttribute('data-widget-static-prev-display');
  clearAttrs(el, [
    'data-widget-static-hidden',
    'data-widget-static-prev-display',
  ]);
  if (el.style.display === 'none') {
    el.style.display =
      prev ??
      (allowSpacerBlock && el.hasAttribute('data-editor-spacer')
        ? 'block'
        : 'contents');
  }
}

type SavedSel = {
  readonly anchorNode: Node;
  readonly anchorOffset: number;
  readonly focusNode: Node;
  readonly focusOffset: number;
};

export function snapshotDOMSelectionInSubtree(
  rootEl: HTMLElement,
  extraEls?: readonly HTMLElement[]
): SavedSel | null {
  const s = getDocumentSelection(rootEl.ownerDocument);
  if (!s?.rangeCount || !s.anchorNode || !s.focusNode) return null;
  const { anchorNode, anchorOffset, focusNode, focusOffset } = s;
  const hit = (el: HTMLElement) =>
    el.contains(anchorNode) || el.contains(focusNode);
  return hit(rootEl) || extraEls?.some(hit)
    ? { anchorNode, anchorOffset, focusNode, focusOffset }
    : null;
}

export function restoreDOMSelectionIfDisturbed(
  doc: Document,
  saved: SavedSel | null
): boolean {
  if (!saved?.anchorNode.isConnected || !saved.focusNode.isConnected) {
    return false;
  }
  const s = getDocumentSelection(doc);
  if (
    !s ||
    (s.rangeCount === 1 &&
      s.anchorNode === saved.anchorNode &&
      s.anchorOffset === saved.anchorOffset &&
      s.focusNode === saved.focusNode &&
      s.focusOffset === saved.focusOffset)
  ) {
    return false;
  }
  const active = doc.activeElement;
  const host = (
    saved.anchorNode.nodeType === 1
      ? (saved.anchorNode as HTMLElement)
      : saved.anchorNode.parentElement
  )?.closest?.('[data-editor="true"]');
  if (!isIdleEl(active, doc) && host && !host.contains(active)) return false;
  try {
    writeDOMSelectionPoints(
      s,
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

const SKIP_LEAF_ATTRS =
  /*#__PURE__*/
  new Set(
    'children contentEditable dangerouslySetInnerHTML data-editor-dom-sync data-editor-dom-sync-reason data-editor-leaf data-editor-node data-editor-node-key key ref style suppressContentEditableWarning'.split(
      ' '
    )
  );

export function getPathSelectionKind(
  sel: Selection | null | undefined,
  path: Path,
  root: string | undefined,
  includeAll = true
): 'node' | 'text' | undefined {
  if (
    !sel ||
    sel.kind === 'record' ||
    normalizeRoot(sel.root ?? undefined) !== normalizeRoot(root)
  ) {
    return undefined;
  }
  if (sel.kind === 'node') {
    return sel.paths.some((p) => pathEquals(p, path)) ? 'node' : undefined;
  }
  if (sel.kind === 'grid') {
    return includeAll && pathEquals(sel.tablePath, path) ? 'node' : undefined;
  }
  const covers = (a: Path, f: Path) => {
    const [s, e] = pathCompare(a, f) <= 0 ? [a, f] : [f, a];
    return (
      pathCompare(s.slice(0, path.length), path) <= 0 &&
      pathCompare(path, e.slice(0, path.length)) <= 0
    );
  };
  if (sel.kind === 'text') {
    return covers(sel.anchor.path, sel.focus.path) ? 'text' : undefined;
  }
  return includeAll &&
    sel.kind === 'multi-range' &&
    sel.ranges.some((r) => covers(r.anchor.path, r.focus.path))
    ? 'text'
    : undefined;
}

export function toLeafSpecHint(
  props: Record<string, unknown>
): DOMLeafSpecHint {
  let attrs: Record<string, string> | undefined;
  for (const [k, v] of Object.entries(props)) {
    if (
      k !== 'className' &&
      !SKIP_LEAF_ATTRS.has(k) &&
      !/^on[A-Z]/.test(k) &&
      (isString(v) || typeof v === 'number' || v === true)
    ) {
      (attrs ??= {})[k] = String(v);
    }
  }
  const className = isString(props.className)
    ? props.className.trim() || undefined
    : undefined;
  const style =
    isObj(props.style) && Object.keys(props.style).length
      ? (props.style as DOMLeafSpecHint['style'])
      : undefined;
  return {
    ...(attrs && { attrs }),
    ...(className && { className }),
    ...(style && { style }),
  };
}
