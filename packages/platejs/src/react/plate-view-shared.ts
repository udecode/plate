import React, { createContext, createElement, useMemo } from 'react';

import {
  type Descendant,
  type DOMElementSpecHint,
  type Editor,
  type ElementNode,
  facet,
  isElementNode,
  type NodeKey,
  nodesPath,
  type Path,
  type Point,
  slotFacet,
} from '../core';
import { editOnly } from '../core/edit-only';
import { isObj, isString } from '../core/plugin-utils';
import type {
  DOMSpec,
  HighlightRange,
  MountedEditorHandle,
  MountOptions,
  WidgetHoleInfo,
} from '../dom';
import { getFlatTreeParentElement } from '../dom/clip-rect';
import { syncAttr } from '../dom/dom-tree';
import {
  type ContentRootViewport,
  getDocumentSelection,
  notifySetSafe,
  subscribeSet,
} from '../dom/roots/state';
import { writeDOMSelectionPoints } from '../dom/selection-writes';
import type { InputStage } from '../dom/stages';
import type { ViewFeature } from './view-features';
import type {
  BoundWidgetConfig,
  NodeViewSpec,
  WidgetComponentProps,
} from './widgets';

export * from '../dom/roots/state';
export { normalizeRoot } from '../core/step-validate';
export { syncAttr };

type WidgetComp = React.ComponentType<WidgetComponentProps<any>>;
type AnyComp = React.ComponentType<any>;
type AnyFn = (...args: any[]) => any;
type Rec = Readonly<Record<string, unknown>>;
type Unsub = () => void;
type SubFn = (listener: () => void) => Unsub;

/** Explicit React components keyed by element type. Native nodes use DOMSpec. */
export interface RegistryWidgetAdapterOptions {
  /** Empty accessible hosts for declared external text widgets during SSR. */
  readonly externalTextLabels?: Readonly<Record<string, string>>;
  readonly components?: Readonly<Record<string, AnyComp>>;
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

export interface ViewOverlaysHostStateLike {
  hadOwnFocus: boolean;
  handle: MountedEditorHandle | null;
  origPortReveal?: AnyFn;
  origPortScrollIntoView?: AnyFn;
  resolvedScrollContainer?: HTMLElement | null;
}

interface OverlayHostLike {
  readonly DecoratedBlockPortal: AnyComp;
  readonly InactiveSelectionOverlay: AnyComp;
  readonly OverlayLayer: AnyComp;
  readonly PaginationBridgeSync: AnyComp;
  readonly compileStructuralDecorations: AnyFn;
  readonly createExternalRuntimeDecorationReader: AnyFn;
  readonly createInactiveSelectionDecorationSource: AnyFn;
  readonly createPlateRuntimeDecorateTextLeaf: AnyFn;
  readonly createViewOverlaysHost: AnyFn;
  readonly observeDecorationSources: AnyFn;
  readonly renderDecoratedLeaf: AnyFn;
  readonly resolveDecorationSources: AnyFn;
  readonly resolveDecoratorRefreshBlocks?: AnyFn;
  readonly restorePageGaps: AnyFn;
  readonly runtimeDecoratorOps?: MountOptions['runtimeDecoratorOps'];
  readonly shouldBypassOverlayRefresh?: AnyFn;
  readonly shouldRefreshDecorationsOnCommit: AnyFn;
  readonly snapshotPageGaps: AnyFn;
  readonly subscribePagedRetainedIndexes: AnyFn;
  readonly syncCompiledDecorationsEffect: AnyFn;
  readonly syncPagedViewportPins: AnyFn;
}

interface RegistryHostModuleLike {
  readonly DefaultPromotedWidget: WidgetComp;
  readonly ReactMarkPortals: AnyComp;
  readonly adaptRegistryComponent: AnyFn;
  readonly adaptUnknownWidget: AnyFn;
  readonly adaptVoidComponent: AnyFn;
  readonly buildElementSpecFn: AnyFn;
  readonly buildLeafSpecFn: AnyFn;
  readonly createPortalViewDispatcher: (...args: any[]) => PortalViewDispatcher;
  readonly detachHiddenTableWrapper: AnyFn;
  readonly detachTableHoleIfMounted: AnyFn;
  readonly hasAnyNodeWrappers: (editor: Editor) => boolean;
  readonly hasDynamicDomSpecRegistryComponent: AnyFn;
  readonly hasMatchingNodeWrapper: AnyFn;
  readonly hasReactMarks: AnyFn;
  readonly hasRegistryComponent: AnyFn;
  readonly isCodeBoundary: AnyFn;
  readonly isRegistryHole: AnyFn;
  readonly isRegistryWidgetElement: AnyFn;
  readonly isUnknownPreservedElement: AnyFn;
  readonly mergeComponentsIntoWidgetMap: AnyFn;
  readonly ownsPlaceholder: (component: object) => boolean;
  readonly resolveFallbackWidget: AnyFn;
  readonly shouldSkipTableInlineChildHole: AnyFn;
  readonly subscribeWrappers: AnyFn;
  readonly syncPortalMountSelection: AnyFn;
  readonly syncRegistryHost: SyncRegistryHostFn;
  readonly widgetHost?: Partial<import('../dom').WidgetHoleHooks>;
}

interface BoundaryControllerHandleLike {
  readonly cleanup: Unsub;
  readonly getCtrl: () => any;
  readonly handleCommit: (commit: any) => void;
  readonly resetOmittedChildren: Unsub;
}

interface ViewInteractionsHandleLike {
  readonly afterDestroy: Unsub;
  readonly dispose: Unsub;
  readonly onCommit: (commit: any) => void;
}

interface ViewProviders extends RegistryWidgetAdapterOptions {
  readonly boundaryController?: (ctx: any) => BoundaryControllerHandleLike;
  readonly createHiddenBoundaryRegistry?: typeof createHiddenBoundaryRegistry;
  readonly editableChrome?: EditableChromeAdapter;
  readonly externalTextHost?: ExternalTextHostModuleLike;
  readonly highlights?: PlateViewProps['highlights'];
  readonly interactions?: (ctx: any) => ViewInteractionsHandleLike;
  readonly nestedRoots?: import('../dom/types').MountOptions['nestedRoots'];
  readonly overlayHost?: OverlayHostLike;
  readonly peerViews?: PlateViewProps['peerViews'];
  readonly registry?: RegistryHostModuleLike;
  readonly rootComponent?: AnyComp;
  readonly slotView?: import('../dom/types').MountOptions['slotView'];
  readonly toroidal?: import('../dom/types').MountOptions['toroidal'];
}

/** Input handlers and synchronous React providers installed for a view and its nested roots. */
export type PlateViewStage = InputStage | { readonly view: ViewProviders };

export interface ResolvedViewProps extends PlateViewProps, ViewProviders {
  readonly applyWidgetStaticContent?: import('../dom/types').WidgetHoleHooks['applyStaticFallback'];
  readonly stages?: readonly InputStage[];
  readonly viewStages?: readonly PlateViewStage[];
  readonly widgetConfigs?: ReadonlyMap<string, BoundWidgetConfig<any>>;
}

export function resolveViewStages(input: PlateViewProps['stages']) {
  const stages: InputStage[] = [];
  const providers: ViewProviders = {};
  for (const stage of input ?? []) {
    if ('view' in stage) Object.assign(providers, stage.view);
    else stages.push(stage);
  }
  return { providers, stages };
}

export interface ExternalTextDecorationLike {
  readonly attributes?: Rec;
  readonly end: number;
  readonly key?: string;
  readonly start: number;
  readonly [key: string]: unknown;
}
export type ExternalTextSelectionLike = Readonly<{
  anchor: number;
  focus: number;
}>;
export interface ExternalTextHostModuleLike {
  readonly EditableExternalText: AnyComp;
  readonly ExternalTextRuntime: new (
    editor: Editor,
    root?: string
  ) => {
    readonly attach: AnyFn;
    readonly commit: AnyFn;
    readonly destroy: Unsub;
    readonly hasEntry: (key: NodeKey) => boolean;
    readonly hasEntryAtLeafPath: (path: Path) => boolean;
    readonly refreshAll: Unsub;
    readonly scrollIntoView: (
      path: Path,
      selection?: ExternalTextSelectionLike
    ) => DOMRect | null;
    readonly setDecorations: (
      decorations: ReadonlyMap<NodeKey, readonly ExternalTextDecorationLike[]>
    ) => void;
    readonly setHandle: AnyFn;
    readonly setReadOnly: (readOnly: boolean) => void;
    readonly setRuntimeDecorationReader: AnyFn;
  };
  readonly ExternalTextRuntimeContext: React.Context<InstanceType<
    ExternalTextHostModuleLike['ExternalTextRuntime']
  > | null>;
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

export function assignRef<T>(
  ref: React.Ref<T> | undefined,
  node: T | null
): void {
  if (typeof ref === 'function') ref(node);
  else if (isObj(ref)) (ref as { current: T | null }).current = node;
}

export function recoverFocusedSpacer(el: HTMLElement): void {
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
}

export const isTargetInEl = (
  host: HTMLElement | null | undefined,
  target: Node | null | undefined
): boolean => Boolean(host && target && host.contains(target));

/** Supplies an inspector for every editable surface in this React subtree. */
export const EditorInspectorContext =
  /*#__PURE__*/
  createContext<MountOptions['inspect']>(undefined);

/** Optional placeholder and plugin-slot chrome supplied by EditorContent or view stages. */
export type EditableChromeAdapter = readonly [
  NativeBlockPlaceholderPortal: AnyComp,
  attachEmptyDocInsert: AnyFn,
  cleanupActivity: AnyFn,
  defaultRenderPlaceholder: (props: any) => React.ReactElement,
  isSingleEmptyDefaultBlock: (editor: Editor, root?: string) => boolean,
  registerMountedRootEditable: (
    editor: Editor,
    rootKey: string,
    handle: MountedEditorHandle
  ) => Unsub,
  renderPluginSlots: (
    editor: Editor,
    editableRef: React.RefObject<HTMLDivElement | null>
  ) => readonly [
    readonly React.ReactElement[],
    readonly React.ReactElement[],
    readonly React.ReactElement[],
    ReadonlyArray<{ readonly component: AnyComp; readonly key: string }>,
  ],
  resolveScrollContainer: (
    el: HTMLElement,
    explicit: HTMLElement | null | undefined,
    virtualize: boolean
  ) => HTMLElement | null | undefined,
  reviveEditorView: (editor: Editor) => boolean,
  PlaceholderPortalWrapper?: AnyComp,
  notifyRootFocusListeners?: (editor: Editor) => void,
  observePrintMedia?: (
    win: Window,
    onChange: (printing: boolean) => void
  ) => Unsub,
  stripStaticFallback?: (container: HTMLElement) => void,
];

/** Props configuring the mounted `PlateView` editable surface component. */
export interface PlateViewProps extends Pick<
  MountOptions,
  | 'dragRuntime'
  | 'highlights'
  | 'localReadOnly'
  | 'peerViews'
  | 'slotView'
  | 'toroidal'
> {
  readonly attributes?: Readonly<Record<string, string | undefined>>;
  readonly autoFocus?: boolean;
  readonly className?: string;
  readonly decorations?:
    | ((editor: Editor) => readonly HighlightRange[])
    | readonly StructuralDecorationSource[];
  readonly disableDefaultStyles?: boolean;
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
  readonly onBlur?: React.FocusEventHandler<HTMLDivElement>;
  readonly onDragLeave?: React.DragEventHandler<HTMLDivElement>;
  readonly onDragOver?: React.DragEventHandler<HTMLDivElement>;
  readonly onDrop?: React.DragEventHandler<HTMLDivElement>;
  readonly onFocus?: React.FocusEventHandler<HTMLDivElement>;
  readonly onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>;
  readonly onMounted?: (handle: MountedEditorHandle | null) => void;
  readonly onPasteResult?: MountOptions['onPasteResult'];
  readonly onSemanticClick?: MountOptions['onSemanticClick'];
  readonly overscan?: number;
  readonly placeholder?: string;
  readonly readOnly?: boolean;
  readonly renderPlaceholder?: (props: any) => React.ReactNode;
  readonly root?: string;
  readonly scrollContainer?: HTMLElement | null;
  readonly spellCheck?: boolean;
  readonly stages?: readonly PlateViewStage[];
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
  readonly widgets?: Readonly<Record<string, WidgetComp>>;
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
  const listeners = new Set<Unsub>();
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
  readonly PlateViewComponent?: React.ComponentType<PlateViewProps>;
  readonly domSpec?: PlateViewProps['domSpec'];
  readonly drivers?: Pick<
    PlateViewProps,
    'dragRuntime' | 'highlights' | 'peerViews' | 'stages' | 'toroidal'
  >;
  readonly renderPlaceholder?: (props: any) => React.ReactNode;
  readonly root?: string;
  readonly rootComponent?: AnyComp;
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
export type CompiledMarkSpan = import('../core').LeafDecorationSpan;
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

export const isInjectEntryDisabledInReadOnly = (
  editor: Editor,
  pluginKey: string
): boolean => editOnly(editor, pluginKey, 'inject');

export const isStruckAuthoredNode = (
  n: Descendant | null | undefined
): boolean =>
  isObj(n) &&
  Array.isArray(n.authored) &&
  n.authored.some((m) => isObj(m) && m.kind === 'delete');

export const VIEW_FACET_KIND =
  /*#__PURE__*/
  Symbol('platejs.react.viewFacetKind');

export interface MarkHostSnapshot {
  readonly hosts: readonly HTMLElement[];
  readonly version: number;
}

export const EMPTY_MARK_HOSTS: MarkHostSnapshot =
  /*#__PURE__*/
  Object.freeze({ hosts: Object.freeze([]), version: -1 });

export const sameMarkHostSnap = (
  a: MarkHostSnapshot | undefined,
  hosts: readonly HTMLElement[],
  version: number
): boolean =>
  Boolean(
    a &&
    a.version === version &&
    a.hosts.length === hosts.length &&
    hosts.every((h, i) => h === a.hosts[i])
  );

export interface MarkHostStoreLike {
  readonly getSnapshot: () => MarkHostSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
}

export interface NativeHydrationControllerLike {
  readonly destroy: () => void;
  readonly getSnapshot: () => number;
  readonly isHydrated: (hole: WidgetHoleInfo) => boolean;
  readonly onPortalMount: (container: HTMLElement) => void;
  readonly onPortalUnmount: (container: HTMLElement) => void;
  readonly subscribe: (listener: () => void) => () => void;
  readonly syncHoles: (holes: ReadonlyMap<NodeKey, WidgetHoleInfo>) => void;
  readonly updateEntries: (entries: ReadonlyMap<string, any>) => void;
}

export interface NativeViewFacetCtx {
  applyStatic?: import('../dom/types').WidgetHoleHooks['applyStaticFallback'];
  createHiddenBoundaryRegistry?: () => HiddenBoundaryRegistry;
  readonly dom: Record<string, (n: any, p: Path) => any>;
  readonly features: Array<{
    readonly createHiddenBoundaryRegistry?: () => HiddenBoundaryRegistry;
    readonly mount: (view: any) => () => void;
    readonly mountOptions?: Record<string, unknown>;
    readonly name?: string;
    readonly optionsKey?: string;
    readonly wrap?: React.ComponentType<{
      readonly children?: React.ReactNode;
    }>;
  }>;
  hooks?: Partial<import('../dom').WidgetHoleHooks>;
  hydration?: {
    readonly createController: (ctx: {
      readonly editable: HTMLElement;
      readonly editor: Editor;
      readonly entries: ReadonlyMap<string, any>;
      readonly isComposing: () => boolean;
      readonly root?: string;
      readonly scrollContainer?: HTMLElement | null;
    }) => NativeHydrationControllerLike | null;
    readonly entries: ReadonlyMap<string, any>;
    readonly isHoleHydrated: (
      ctrl: NativeHydrationControllerLike | null,
      entries: ReadonlyMap<string, any>,
      hole: WidgetHoleInfo
    ) => boolean;
  };
  leaf?: DOMSpec['leaf'];
  readonly nodeTypes: Set<string>;
  readonly overlays: Array<{
    readonly mount: (renderer: any, view: any) => () => void;
    readonly renderer: any;
  }>;
  readonly portals: Array<
    (ctx: {
      readonly editable: HTMLElement;
      readonly editor: Editor;
      readonly markHostStore: MarkHostStoreLike;
      readonly readOnly: boolean;
    }) => React.ReactNode
  >;
  readonly widgets: Map<string, BoundWidgetConfig<any>>;
}

export const PortalReadOnlyContext =
  /*#__PURE__*/
  createContext(false);
export const EditorReadOnlyContext =
  /*#__PURE__*/
  createContext<boolean | undefined>(undefined);
export const PortalContainerContext =
  /*#__PURE__*/
  createContext<HTMLElement | null>(null);

export const EMPTY_STRUCTURAL_DECORATIONS: CompiledStructuralDecorations = {
  atomicIntervals: [],
  blockBundles:
    /*#__PURE__*/
    new Map(),
  decoratedBlockIndices:
    /*#__PURE__*/
    new Set(),
  externalDecorationsByLeafPath:
    /*#__PURE__*/
    new Map(),
  foldByBlockIndex:
    /*#__PURE__*/
    new Map(),
  hasAny: false,
  markSignature: '',
  markSpansByLeafPath:
    /*#__PURE__*/
    new Map(),
  version: 0,
};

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
  if (!(target instanceof Node)) return false;
  for (
    let el: Element | null =
      target.nodeType === 1 ? (target as Element) : target.parentElement;
    el;
    el = getFlatTreeParentElement(el)
  ) {
    if (el.hasAttribute('data-editor-keep-selection-visible')) return true;
  }
  return false;
}

export function createInactiveSelectionStore(
  hasSelection: () => boolean = () => false
): InactiveSelectionStore {
  const listeners = new Set<Unsub>();
  let visible = false;
  return {
    getSnapshot: () => visible,
    hasSelection,
    setVisible(next) {
      if (visible === next) return;
      visible = next;
      for (const fn of listeners) fn();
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
const REACT_EL = Symbol.for('react.element');
const REACT_TRANSITIONAL_EL = Symbol.for('react.transitional.element');
export const TABLE_ROW_TYPES =
  /*#__PURE__*/
  new Set(['table-row', 'tableRow', 'tr']);
export const TABLE_INLINE_CHILD_TYPES =
  /*#__PURE__*/
  new Set([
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

type ComponentDomSpec = (ctx: {
  readonly editor: Editor;
  readonly element: ElementNode;
  readonly path: Path;
}) => DOMElementSpecHint | null | undefined;

export function componentDomSpec(raw: unknown): ComponentDomSpec | null {
  if (!isValidReactComponent(raw)) return null;
  const c = raw as {
    readonly $$typeof?: symbol;
    readonly domSpec?: ComponentDomSpec | null;
    readonly render?: unknown;
    readonly type?: unknown;
  };
  if ('domSpec' in c) return typeof c.domSpec === 'function' ? c.domSpec : null;
  if (c.$$typeof === Symbol.for('react.memo')) return componentDomSpec(c.type);
  if (c.$$typeof === Symbol.for('react.forward_ref')) {
    return componentDomSpec(c.render);
  }
  return null;
}

export const isValidReactComponent = (v: unknown): v is AnyComp =>
  typeof v === 'function' ||
  (isObj(v) &&
    '$$typeof' in v &&
    v.$$typeof !== REACT_EL &&
    v.$$typeof !== REACT_TRANSITIONAL_EL);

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
  const add = (raw: unknown, pluginKey: string) => {
    if (!raw || (readOnly && editOnly(editor, pluginKey, 'slots'))) {
      return;
    }
    const isDirect = isValidReactComponent(raw);
    const comp = isDirect
      ? raw
      : isObj(raw) && 'component' in raw
        ? raw.component
        : null;
    if (!isValidReactComponent(comp) || seen.has(comp)) return;
    seen.add(comp);
    const match = !isDirect
      ? (raw as { match?: NodeWrapperDescriptor['match'] }).match
      : undefined;
    out.push({
      component: comp,
      isFactory: isDirect && typeof raw === 'function',
      ...(typeof match === 'function' && { match }),
      pluginKey,
    });
  };
  for (const item of facet(editor, slotFacet).get(slotName) ?? []) {
    add(item.component, item.pluginKey);
  }
  return out;
}

export const hasAnyNodeWrappers = (editor: Editor): boolean =>
  collectNodeWrapperDescriptors(editor, 'wrapNode').length > 0 ||
  collectNodeWrapperDescriptors(editor, 'wrapNodeChildren').length > 0;

export interface ExternalTextBridgeLike {
  readonly host?: ExternalTextHostModuleLike;
  readonly real: InstanceType<
    ExternalTextHostModuleLike['ExternalTextRuntime']
  > | null;
}
export const LazyExternalTextBridgeContext =
  /*#__PURE__*/
  createContext<ExternalTextBridgeLike | null>(null);

export const syncAttrs = (
  el: Element,
  entries: ReadonlyArray<readonly [string, string | null]>
): void => {
  for (const [k, v] of entries) syncAttr(el, k, v);
};
export const clearAttrs = (el: Element, names: readonly string[]): void => {
  for (const k of names) syncAttr(el, k, null);
};

export const isUnknownPreservedElement = (
  editor: Editor,
  el: ElementNode
): boolean =>
  editor.state.schema.unknown === 'preserve' &&
  !editor.state.schema.nodes.has(el.type);

export function isNativeTextControlElement(el: HTMLElement): boolean {
  if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
  if (el.tagName !== 'INPUT') return false;
  const t = (el as HTMLInputElement).type;
  return /^(email|number|password|search|tel|text|url)$/.test(
    isString(t) && t ? t.toLowerCase() : 'text'
  );
}

export function isSetContentRootSlot(
  editor: Editor,
  ownerType: string,
  slotName: string
): boolean {
  const slot = editor.state.schema.getElementContentRoots(ownerType)[slotName];
  return isObj(slot) && isObj(slot.structure) && slot.structure.kind === 'set';
}

export const matchesInjectTargetPlugin = (
  targetPlugins: readonly unknown[] | undefined,
  nodeType: string
): boolean =>
  !Array.isArray(targetPlugins) ||
  !targetPlugins.length ||
  targetPlugins.some((target) => {
    if (isString(target)) return target === nodeType;
    const rec = target as { key?: unknown; node?: { type?: unknown } } | null;
    return Boolean(
      rec && (rec.node?.type === nodeType || rec.key === nodeType)
    );
  });

export const setElementDisplay = (el: HTMLElement, value: string): void => {
  el.style.display = value;
};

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
  saved: SavedDOMSelection | null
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
  const anchorEl =
    saved.anchorNode.nodeType === 1
      ? (saved.anchorNode as HTMLElement)
      : saved.anchorNode.parentElement;
  const host = anchorEl?.closest?.('[data-editor="true"]');
  if (
    active &&
    active !== doc.body &&
    active !== doc.documentElement &&
    host &&
    !host.contains(active)
  ) {
    return false;
  }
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
