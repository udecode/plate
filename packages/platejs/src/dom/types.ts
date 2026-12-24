import type {
  ChunkDiffSpan,
  ChunkedList,
  Descendant,
  DOMElementSpecHint,
  DOMLeafSpecHint,
  Editor,
  ElementNode,
  NodeKey,
  Path,
  Point,
  Selection,
  TextNode,
} from '../core';

/** Bitmask flag indicating a mounted block slot has no pending updates. */
export const SLOT_DIRTY_NONE = 0;
/** Bitmask flag indicating a block slot's text content changed. */
export const SLOT_DIRTY_TEXT = 1 << 0;
/** Bitmask flag indicating a block slot's inline marks changed. */
export const SLOT_DIRTY_MARKS = 1 << 1;
/** Bitmask flag indicating a block slot's element attributes changed. */
export const SLOT_DIRTY_ATTRS = 1 << 2;
/** Bitmask flag indicating a block slot's layout or height changed. */
export const SLOT_DIRTY_LAYOUT = 1 << 3;
/** Bitmask flag indicating a block slot's widget holes changed. */
export const SLOT_DIRTY_WIDGET = 1 << 4;
/** Bitmask combining all dirty flags for a full block slot re-render. */
export const SLOT_DIRTY_ALL =
  SLOT_DIRTY_TEXT |
  SLOT_DIRTY_MARKS |
  SLOT_DIRTY_ATTRS |
  SLOT_DIRTY_LAYOUT |
  SLOT_DIRTY_WIDGET;

/** Reason keeping a virtualized block slot pinned in the DOM. */
export type SlotPinReason = 'composition' | 'selection' | 'widget';

/** Spec callbacks mapping document elements and text leaves to DOM rendering hints. */
export interface DOMSpec {
  readonly decorateTextLeaf?: import('../core').HtmlRenderSpec['decorateTextLeaf'];
  readonly element?: (
    element: ElementNode,
    path: Path
  ) => DOMElementSpecHint | null | undefined;
  readonly leaf?: (
    marks: Readonly<Record<string, unknown>>,
    text: TextNode,
    path: Path
  ) => DOMLeafSpecHint;
  readonly renderDecoratedLeaf?: (
    doc: Document,
    text: string,
    spans: ReadonlyArray<import('../core').LeafDecorationSpan>,
    ids: Set<string>,
    emptyBlock?: boolean
  ) => DocumentFragment;
}

/** Descriptor for a mounted widget portal container and optional content host. */
export interface WidgetHoleInfo {
  readonly container: HTMLElement;
  readonly contentDOM: HTMLElement | null;
  readonly key: NodeKey;
  readonly node: ElementNode;
}

/** Lifecycle callbacks connecting the DOM reconciler to custom framework widget portals. */
export interface WidgetHoleTracker {
  readonly activeHoles: Map<NodeKey, WidgetHoleInfo>;
  readonly clearHoles: () => boolean;
  readonly emitHolesSynced: (force?: boolean) => void;
  readonly removeHolesInSubtree: (
    rootEl: HTMLElement,
    preservePortals?: boolean
  ) => boolean;
  readonly syncHolesInSubtree: (
    rootEl: HTMLElement,
    modelNode: Descendant,
    resolveKey: (n: Descendant) => NodeKey
  ) => boolean;
}

/** Framework integration callbacks invoked by the DOM reconciler when mounting or updating widget holes. */
export interface WidgetHoleHooks {
  readonly adoptElement?: (ctx: {
    readonly el: EditorDomElement;
    readonly node: ElementNode;
    readonly path: Path;
    readonly resolveKey?: (node: Descendant) => NodeKey;
    readonly widget: boolean;
  }) => void;
  readonly applyStaticFallback?: (
    portal: HTMLElement,
    host: HTMLElement,
    contentDOM: HTMLElement | null,
    node: ElementNode,
    isVoid: boolean,
    readOnly: boolean,
    renderStatic: (
      node: ElementNode,
      childrenHtml: string
    ) => string | undefined
  ) => void;
  readonly canCrossStaticWidget?: (
    editable: HTMLElement,
    getBlockEl: (index: number) => HTMLElement | null,
    toDOM: (point: Point) => readonly [Node, number] | null,
    cur: Point,
    next: Point
  ) => boolean;
  readonly isStaticNodeHidden?: (node: Node, editable: HTMLElement) => boolean;
  readonly resolveStaticTextPoint?: (
    ownerDomEl: HTMLElement,
    ownerModel: ElementNode,
    ownerPath: Path,
    node: Text,
    offset: number
  ) => Point | null;
  readonly resolveVisibleStaticPoint?: (
    editable: HTMLElement,
    ownerDomEl: HTMLElement,
    ownerModel: ElementNode,
    ownerPath: Path,
    fromEnd?: boolean
  ) => Point | null | undefined;
  readonly createHoleTracker?: (ctx: {
    readonly getSchema: () => import('../core').CompiledSchema | undefined;
    readonly hooks: WidgetHoleHooks;
    readonly isReadOnly: () => boolean;
  }) => WidgetHoleTracker;
  readonly ensureVoidSpacer?: (
    isInline: boolean,
    readOnly: boolean,
    widgetEl: HTMLElement,
    portalEl: HTMLElement,
    existing: HTMLElement | null,
    modelNode: ElementNode,
    resolveKey: (node: Descendant) => NodeKey
  ) => HTMLElement | null;
  readonly externalTextLabels?: Readonly<Record<string, string>>;
  readonly hasWidgetComponent?: (element: ElementNode) => boolean;
  readonly hasWidgets?: () => boolean;
  readonly isCleanTextOnlyWidget?: (element: ElementNode) => boolean;
  readonly isFrameworkNode?: (node: Node) => boolean;
  readonly isWidgetElement?: (element: ElementNode, path: Path) => boolean;
  readonly onHoleAdded?: (hole: WidgetHoleInfo) => void;
  readonly onHoleRemoved?: (key: NodeKey) => void;
  readonly onHoleUpdated?: (hole: WidgetHoleInfo) => void;
  readonly onSyncHoles?: (holes: ReadonlyMap<NodeKey, WidgetHoleInfo>) => void;
  readonly openSliceCursor?: (
    target: HTMLElement,
    detach: (child: ChildNode) => void
  ) =>
    | {
        readonly finish: () => void;
        readonly place: (child: Node) => void;
        readonly take: (key: NodeKey) => EditorDomElement | undefined;
      }
    | undefined;
  readonly renderWidgetStatic?: (
    element: ElementNode,
    childrenHtml: string
  ) => string | undefined;
  readonly stripHostChildren?: (
    widgetEl: HTMLElement,
    portalEl: HTMLElement
  ) => void;
  readonly stripPortalText?: (
    portalEl: HTMLElement,
    contentDOM: HTMLElement | null
  ) => void;
  readonly syncContentReadOnly?: (
    editable: HTMLElement,
    ro: boolean,
    activeHoles?: ReadonlyMap<NodeKey, WidgetHoleInfo>,
    initialMount?: boolean
  ) => void;
  readonly syncStaticWidgetNav?: (
    editable: HTMLElement,
    getBlockEl: (index: number) => HTMLElement | null,
    blockIndex: number,
    step: -1 | 1
  ) => void;
  readonly widgetTypes?: () => ReadonlySet<string> | undefined;
}

/** Classification of an embedded foreign DOM surface inside an editable. */
export type ForeignSurfaceKind =
  | 'external-text'
  | 'foreign-widget'
  | 'nested-editor';

/** Registration entry describing a foreign DOM surface and its focus or reveal hooks. */
export interface ForeignSurfaceEntry {
  readonly element: HTMLElement;
  readonly kind: ForeignSurfaceKind;
  readonly nodeKey?: NodeKey;
  readonly onFocusRequest?: () => void;
  readonly onReveal?: (target: unknown) => unknown;
  readonly path?: Path;
  readonly reveal?: (target: unknown) => unknown;
  readonly scrollIntoView?: (target: unknown) => void;
}

/** Registry tracking foreign DOM surfaces embedded inside a mounted editor. */
export interface ForeignSurfaceRegistry {
  readonly contains: (target: EventTarget | null) => ForeignSurfaceEntry | null;
  readonly entries: () => readonly ForeignSurfaceEntry[];
  readonly register: (entry: ForeignSurfaceEntry) => () => void;
}

/** Named document range rendered as a CSS Custom Highlight decoration. */
export interface HighlightRange {
  readonly anchor: Point;
  readonly focus: Point;
  readonly name: string;
  readonly priority?: number;
  readonly type?: 'grammar-error' | 'highlight' | 'spelling-error';
}

/** Highlight hit-test match pairing a highlight name with its browser range. */
export interface HighlightHitResult {
  readonly name: string;
  readonly range: AbstractRange;
}

/** Driver syncing editor highlight ranges with browser decoration rendering APIs. */
export interface DecorationDriver {
  readonly destroy: () => void;
  readonly highlightsAtPoint?: (
    x: number,
    y: number
  ) => readonly HighlightHitResult[];
  readonly sync: (
    editable: HTMLElement,
    ranges: readonly HighlightRange[],
    toDOMPoint: (point: Point) => readonly [Node, number] | null
  ) => void;
}

/** Wordgard/CM6 sync track recording whether the active caret DOM node was mutated. */
export interface DOMSyncTrack {
  node: Node | null;
  spans?: readonly ChunkDiffSpan[];
  structural?: boolean;
  written: boolean;
}

/** HTML element carrying internal editor block index, key, node, and text caches. */
export interface EditorDomElement extends HTMLElement {
  __edBlockIdx?: number;
  __edDecoRender?: () => unknown;
  __edKey?: NodeKey;
  __edNode?: Descendant;
  __edTextNode?: globalThis.Text;
  __edWidgetContent?: HTMLElement | null;
}

/** Abstraction over mounted top-level block elements, pinning, and widget holes. */
export interface MountedBlockSlotView {
  readonly adoptAll?: (
    children: readonly Descendant[],
    resolveKey?: (node: Descendant) => NodeKey,
    chunks?: ChunkedList<Descendant> | null
  ) => void;
  readonly attach?: (
    editable: HTMLElement,
    scrollContainer?: HTMLElement | null
  ) => void;
  readonly clearPins?: (reason: SlotPinReason) => void;
  readonly destroy?: () => void;
  readonly fastUpdateHole?: (
    widgetEl: HTMLElement,
    node: ElementNode,
    resolveKey: (node: Descendant) => NodeKey
  ) => boolean;
  readonly firstPin?: (reason: SlotPinReason) => number;
  readonly getActiveHoles?: () => ReadonlyMap<NodeKey, WidgetHoleInfo>;
  readonly getBlockElement: (index: number) => EditorDomElement | null;
  readonly getMountedBlockIndices?: () => Iterable<number>;
  readonly getMountedCount: () => number;
  readonly getPrevChildren?: () => readonly Descendant[];
  readonly getPrevChunks?: () => ChunkedList<Descendant> | null;
  readonly getTotalCount: () => number;
  readonly isPinned?: (index: number, reason: SlotPinReason) => boolean;
  readonly isVirtualized: boolean;
  readonly mountAll: (
    children: readonly Descendant[],
    resolveKey?: (node: Descendant) => NodeKey,
    chunks?: ChunkedList<Descendant> | null
  ) => void;
  readonly onViewportChange?: (listener: () => void) => () => void;
  readonly patchBlock: (
    index: number,
    node: Descendant,
    dirtyFlags?: number,
    resolveKey?: (node: Descendant) => NodeKey
  ) => void;
  readonly pinBlock?: (index: number, reason: SlotPinReason) => void;
  readonly reconcileRange?: (
    start: number,
    prevEnd: number,
    nextEnd: number,
    nextChildren: readonly Descendant[] | null,
    nextChunks: ChunkedList<Descendant> | null,
    resolveKey: (node: Descendant) => NodeKey,
    track?: DOMSyncTrack
  ) => boolean;
  readonly reconcileSpans?: (
    spans: readonly ChunkDiffSpan[],
    nextChildren: readonly Descendant[] | null,
    nextChunks: ChunkedList<Descendant> | null,
    resolveKey: (node: Descendant) => NodeKey,
    track?: DOMSyncTrack,
    deferComposingBlock?: (blockIndex: number) => void
  ) => boolean;
  readonly getBlockOffset?: (index: number) => {
    height: number;
    offset: number;
  };
  readonly getViewportMetrics?: () => {
    scrollTop: number;
    viewportHeight: number;
  };
  readonly navigateVertical?: (
    editor: Editor,
    el: HTMLElement,
    p: Point,
    forward: boolean,
    root: string | undefined,
    hitPoint: (x: number, y: number) => Point | null
  ) => Point | null;
  readonly revealBlock?: (index: number) => boolean;
  readonly scrollTo?: (scrollTop: number) => void;
  readonly setBlockAccess?: (
    getBlock: (index: number) => Descendant | null,
    getCount: () => number
  ) => void;
  readonly setChildrenProvider?: (
    getChildren: () => readonly Descendant[]
  ) => void;
  readonly setPrevSnapshot?: (
    children: readonly Descendant[] | null,
    chunks: ChunkedList<Descendant> | null
  ) => void;
  readonly spliceBlocks?: (
    index: number,
    deleteCount: number,
    inserted: readonly Descendant[],
    resolveKey?: (node: Descendant) => NodeKey
  ) => void;
  readonly unpinBlock?: (index: number, reason: SlotPinReason) => void;
  readonly runUpdate?: <T>(fn: () => T) => T;
  readonly updateBlockHeight?: (index: number, node: Descendant) => void;
  readonly updateViewportOptions?: (patch: {
    readonly estimatedBlockSize?: number;
    readonly overscan?: number;
    readonly viewportHeightPx?: number;
  }) => void;
}

/** Access to the editable surface for the lifetime of a single mount. */
export interface MountInspection {
  readonly clearNonTextFocusGuard: () => void;
  readonly domSpec?: DOMSpec;
  readonly editable: HTMLElement;
  readonly editor: Editor;
  readonly flush: () => void;
  readonly foreignSurfaces: ForeignSurfaceRegistry;
  readonly hasPendingDOMSelectionImport: () => boolean;
  readonly registerTextHostRepair: (fn: (() => void) | null) => void;
  readonly root?: string;
  readonly slotView: MountedBlockSlotView;
  readonly syncSelectionToDOM: () => void;
}

/** Configuration options for mounting an editor instance into a DOM container. */
export interface MountOptions {
  readonly nestedRoots?: (opts: {
    readonly editor: Editor;
    readonly hadOwnFocus?: () => boolean;
    readonly handle: MountedEditorHandle;
    readonly isReadOnly: () => boolean;
    readonly isTargetWithinThisEditable: (t: EventTarget | null) => boolean;
    readonly nested?: boolean;
    readonly pointerDownInEditableRef?: { current: boolean };
    readonly port: import('../core').DOMHostPortApi;
    readonly root?: string;
    readonly setSuppressProjectedSelChange?: (next: boolean) => void;
  }) => () => void;
  readonly stages?: ReadonlyArray<import('./stages').InputStage>;
  /** Custom block slot-view factory (for example, viewport virtualization). */
  readonly slotView?: (
    editable: HTMLElement,
    domSpec?: DOMSpec,
    widgetHooks?: WidgetHoleHooks,
    options?: {
      readonly editor?: Editor;
      readonly estimatedBlockSize?: number;
      readonly isReadOnly?: () => boolean;
      readonly kit?: () => import('../core').CompiledKit;
      readonly overscan?: number;
      readonly schema?: import('../core').CompiledSchema;
      readonly viewportHeightPx?: number;
    }
  ) => MountedBlockSlotView;
  /** Legacy alias for `slotView`. */
  readonly toroidal?: (
    editable: HTMLElement,
    domSpec?: DOMSpec,
    widgetHooks?: WidgetHoleHooks,
    options?: {
      readonly editor?: Editor;
      readonly estimatedBlockSize?: number;
      readonly isReadOnly?: () => boolean;
      readonly kit?: () => import('../core').CompiledKit;
      readonly overscan?: number;
      readonly schema?: import('../core').CompiledSchema;
      readonly viewportHeightPx?: number;
    }
  ) => MountedBlockSlotView;
  readonly highlights?: typeof import('./highlights').createHighlightDecorationDriver;
  readonly peerViews?: ReturnType<
    typeof import('./options').peerViews
  >['peerViews'];
  readonly dragRuntime?: (
    editable: HTMLElement,
    editor: Editor,
    options: {
      readonly getBlockElement?: (index: number) => HTMLElement | null;
      readonly isReadOnly: () => boolean;
      readonly root?: string;
      readonly scrollContainer?: HTMLElement | null;
      readonly syncSelectionToDOM: (
        track?: DOMSyncTrack,
        forceResetRanges?: boolean
      ) => void;
      readonly view?: import('./drag-registry').MountedViewEntry;
    }
  ) => import('./drag-registry').DragRuntimeHandle;
  readonly adopt?: boolean;
  readonly runtimeDecoratorOps?: {
    readonly createNodeSync: typeof import('./mount-decorators').createRuntimeNodeDecoratorSync;
    readonly createTextLeaf: typeof import('./mount-decorators').createRuntimeDecorateTextLeaf;
    readonly observe: typeof import('./mount-decorators').observeRuntimeDecorators;
    readonly renderLeaf: typeof import('./mount-decorators').renderDecoratedLeaf;
  };
  readonly attributes?: Readonly<Record<string, string | undefined>>;
  readonly autoFocus?: boolean;
  readonly className?: string;
  readonly decorations?: (editor: Editor) => readonly HighlightRange[];
  readonly domSpec?: DOMSpec;
  /** Optional library-drawn cursor layer factory (`drawCursor()` from `platejs/dom`). */
  readonly drawCursor?: typeof import('./drawcursor').attachDrawCursorLayer;
  /** Options forwarded to the optional library-drawn cursor layer. */
  readonly drawCursorOptions?: import('./drawcursor').DrawCursorOptions;
  readonly foreignSurfaces?: ForeignSurfaceRegistry;
  /** Attaches an inspector and releases it on destroy. */
  readonly inspect?: (view: MountInspection) => () => void;
  readonly nodeSelectionFocus?: unknown;
  readonly onPasteResult?: (result: {
    readonly diagnostics: readonly unknown[];
    readonly inserted: boolean;
  }) => void;
  readonly onSemanticClick?: (info: {
    readonly attrName: string;
    readonly attrValue: string;
    readonly element: HTMLElement;
    readonly event: MouseEvent;
  }) => void;
  readonly placeholder?: string;
  /** Restrict input in this host while leaving programmatic writes to its source model available. */
  readonly localReadOnly?: boolean;
  readonly readOnly?: boolean;
  readonly root?: string;
  readonly scrollContainer?: HTMLElement | null;
  /** Isolate virtual slots when pagination owns the visible scroll container. */
  readonly slotScrollContainer?: HTMLElement;
  readonly spellCheck?: boolean;
  readonly estimatedBlockSize?: number;
  readonly overscan?: number;
  readonly viewport?: {
    readonly mountedKeys?: ReadonlySet<unknown>;
    readonly reveal?: (
      path: readonly number[],
      align?: 'auto' | 'center' | 'end' | 'start'
    ) => unknown;
  };
  readonly viewportHeightPx?: number;
  readonly virtualize?: boolean;
  readonly widgetHooks?: WidgetHoleHooks;
}

/** Imperative handle returned after mounting an editor into the browser DOM. */
export interface MountedEditorHandle {
  readonly destroy: () => void;
  readonly dom: HTMLElement;
  readonly flush: (opts?: {
    readonly blockIndices?: readonly number[];
  }) => void;
  readonly focus: (options?: { readonly preventScroll?: boolean }) => void;
  readonly foreignSurfaces: ForeignSurfaceRegistry;
  readonly getActiveHoles?: () => ReadonlyMap<NodeKey, WidgetHoleInfo>;
  readonly getBlockElement: (index: number) => HTMLElement | null;
  readonly getMountedCount: () => number;
  readonly getSelection: () => Selection | null;
  readonly highlightsAtPoint?: (
    x: number,
    y: number
  ) => readonly HighlightHitResult[];
  readonly pinBlock?: (index: number, reason: SlotPinReason) => void;
  readonly scrollTo: (scrollTop: number) => void;
  readonly syncSelectionToDOM?: (
    track?: DOMSyncTrack,
    forceResetRanges?: boolean,
    overrideSelection?: Selection | null
  ) => void;
  readonly syncWidgets: () => void;
  readonly unpinBlock?: (index: number, reason: SlotPinReason) => void;
  readonly updateOptions?: (
    patch: Partial<
      Pick<
        MountOptions,
        | 'attributes'
        | 'className'
        | 'decorations'
        | 'estimatedBlockSize'
        | 'nodeSelectionFocus'
        | 'onPasteResult'
        | 'onSemanticClick'
        | 'overscan'
        | 'placeholder'
        | 'readOnly'
        | 'spellCheck'
        | 'stages'
        | 'viewport'
        | 'viewportHeightPx'
      >
    >
  ) => void;
}
