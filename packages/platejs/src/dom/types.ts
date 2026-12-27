import type * as C from '../core';
import type {
  HtmlRenderSpec,
  LeafDecorationSpan,
} from '../core/dom-html-shared';
import type {
  createHighlightDecorationDriver,
  DecorationSourceLike,
} from './decorations';
import type { DragRuntimeHandle, MountedViewEntry } from './drag-registry';
import type { attachDrawCursorLayer, DrawCursorOptions } from './drawcursor';
import type { peerViews } from './options';
import type { InputStage } from './stages';

/** Bitmask flag indicating a block slot's inline marks changed. */
export const SLOT_DIRTY_MARKS = 1 << 1;
/** Bitmask combining all dirty flags for a full block slot re-render. */
export const SLOT_DIRTY_ALL = 31;

/** Reason keeping a virtualized block slot pinned in the DOM. */
export type SlotPinReason = 'composition' | 'selection' | 'widget';

/** Spec callbacks mapping document elements and text leaves to DOM rendering hints. */
export interface DOMSpec {
  readonly decorateTextLeaf?: HtmlRenderSpec['decorateTextLeaf'];
  readonly element?: (
    element: C.ElementNode,
    path: C.Path
  ) => C.DOMElementSpecHint | null | undefined;
  readonly leaf?: (
    marks: Readonly<Record<string, unknown>>,
    text: C.TextNode,
    path: C.Path
  ) => C.DOMLeafSpecHint;
  readonly renderDecoratedLeaf?: (
    doc: Document,
    text: string,
    spans: readonly LeafDecorationSpan[],
    ids: Set<string>,
    emptyBlock?: boolean
  ) => DocumentFragment;
}

/** Descriptor for a mounted widget portal container and optional content host. */
export interface WidgetHoleInfo {
  readonly container: HTMLElement;
  readonly contentDOM: HTMLElement | null;
  readonly key: C.NodeKey;
  readonly node: C.ElementNode;
}

/** Lifecycle callbacks connecting the DOM reconciler to custom framework widget portals. */
export interface WidgetHoleTracker {
  readonly activeHoles: Map<C.NodeKey, WidgetHoleInfo>;
  readonly clearHoles: () => boolean;
  readonly emitHolesSynced: (force?: boolean) => void;
  readonly removeHolesInSubtree: (
    rootEl: HTMLElement,
    preservePortals?: boolean
  ) => boolean;
  readonly syncHolesInSubtree: (
    rootEl: HTMLElement,
    modelNode: C.Descendant,
    resolveKey: (n: C.Descendant) => C.NodeKey
  ) => boolean;
}

/** Framework integration callbacks invoked by the DOM reconciler when mounting or updating widget holes. */
export interface WidgetHoleHooks {
  readonly isExternalText?: (path: C.Path) => boolean;
  readonly refreshDecorations?: () => void;
  readonly adoptElement?: (ctx: {
    readonly el: EditorDomElement;
    readonly node: C.ElementNode;
    readonly path: C.Path;
    readonly resolveKey?: (node: C.Descendant) => C.NodeKey;
    readonly widget: boolean;
  }) => void;
  readonly applyStaticFallback?: (
    portal: HTMLElement,
    host: HTMLElement,
    contentDOM: HTMLElement | null,
    node: C.ElementNode,
    isVoid: boolean,
    readOnly: boolean,
    renderStatic: (
      node: C.ElementNode,
      childrenHtml: string
    ) => string | undefined
  ) => void;
  readonly canCrossStaticWidget?: (
    editable: HTMLElement,
    getBlockEl: (index: number) => HTMLElement | null,
    toDOM: (point: C.Point) => readonly [Node, number] | null,
    cur: C.Point,
    next: C.Point
  ) => boolean;
  readonly isStaticNodeHidden?: (node: Node, editable: HTMLElement) => boolean;
  readonly resolveStaticTextPoint?: (
    ownerDomEl: HTMLElement,
    ownerModel: C.ElementNode,
    ownerPath: C.Path,
    node: Text,
    offset: number
  ) => C.Point | null;
  readonly resolveVisibleStaticPoint?: (
    editable: HTMLElement,
    ownerDomEl: HTMLElement,
    ownerModel: C.ElementNode,
    ownerPath: C.Path,
    fromEnd?: boolean
  ) => C.Point | null | undefined;
  readonly createHoleTracker?: (ctx: {
    readonly getSchema: () => C.CompiledSchema | undefined;
    readonly hooks: WidgetHoleHooks;
    readonly isReadOnly: () => boolean;
  }) => WidgetHoleTracker;
  readonly ensureVoidSpacer?: (
    isInline: boolean,
    readOnly: boolean,
    widgetEl: HTMLElement,
    portalEl: HTMLElement,
    existing: HTMLElement | null,
    modelNode: C.ElementNode,
    resolveKey: (node: C.Descendant) => C.NodeKey
  ) => HTMLElement | null;
  readonly externalTextLabels?: Readonly<Record<string, string>>;
  readonly hasWidgetComponent?: (element: C.ElementNode) => boolean;
  readonly hasWidgets?: () => boolean;
  readonly isFrameworkNode?: (node: Node) => boolean;
  readonly isWidgetElement?: (element: C.ElementNode, path: C.Path) => boolean;
  readonly onHoleAdded?: (hole: WidgetHoleInfo) => void;
  readonly onHoleRemoved?: (key: C.NodeKey) => void;
  readonly onHoleUpdated?: (hole: WidgetHoleInfo) => void;
  readonly onSyncHoles?: (
    holes: ReadonlyMap<C.NodeKey, WidgetHoleInfo>
  ) => void;
  readonly openSliceCursor?: (
    target: HTMLElement,
    detach: (child: ChildNode) => void
  ) =>
    | {
        readonly finish: () => void;
        readonly place: (child: Node) => void;
        readonly take: (key: C.NodeKey) => EditorDomElement | undefined;
      }
    | undefined;
  readonly renderWidgetStatic?: (
    element: C.ElementNode,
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
    activeHoles?: ReadonlyMap<C.NodeKey, WidgetHoleInfo>,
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
type ForeignSurfaceKind = 'external-text' | 'foreign-widget' | 'nested-editor';

/** Registration entry describing a foreign DOM surface and its focus or reveal hooks. */
export interface ForeignSurfaceEntry {
  readonly element: HTMLElement;
  readonly kind: ForeignSurfaceKind;
  readonly nodeKey?: C.NodeKey;
  readonly onFocusRequest?: () => void;
  readonly onReveal?: (target: unknown) => unknown;
  readonly path?: C.Path;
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
  readonly anchor: C.Point;
  readonly focus: C.Point;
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
    toDOMPoint: (point: C.Point) => readonly [Node, number] | null
  ) => void;
}

/** Wordgard/CM6 sync track recording whether the active caret DOM node was mutated. */
export interface DOMSyncTrack {
  node: Node | null;
  spans?: readonly C.ChunkDiffSpan[];
  structural?: boolean;
  written: boolean;
}

/** HTML element carrying internal editor block index, key, node, and text caches. */
export interface EditorDomElement extends HTMLElement {
  __edBlockIdx?: number;
  __edDr?: () => unknown;
  __edDrVer?: number;
  __edKey?: C.NodeKey;
  __edNode?: C.Descendant;
  __edTextNode?: globalThis.Text;
  __edWidgetContent?: HTMLElement | null;
}

/** Abstraction over mounted top-level block elements, pinning, and widget holes. */
export interface MountedBlockSlotView {
  readonly adoptAll?: (
    children: readonly C.Descendant[],
    resolveKey?: (node: C.Descendant) => C.NodeKey,
    chunks?: C.ChunkedList<C.Descendant> | null
  ) => void;
  readonly attach?: (
    editable: HTMLElement,
    scrollContainer?: HTMLElement | null
  ) => void;
  readonly clearPins?: (reason: SlotPinReason) => void;
  readonly destroy?: () => void;
  readonly fastUpdateHole?: (
    widgetEl: HTMLElement,
    node: C.ElementNode,
    resolveKey: (node: C.Descendant) => C.NodeKey
  ) => boolean;
  readonly firstPin?: (reason: SlotPinReason) => number;
  readonly getActiveHoles?: () => ReadonlyMap<C.NodeKey, WidgetHoleInfo>;
  readonly getBlockElement: (index: number) => EditorDomElement | null;
  readonly getMountedBlockIndices?: () => Iterable<number>;
  readonly getMountedCount: () => number;
  readonly getPrevChildren?: () => readonly C.Descendant[];
  readonly getPrevChunks?: () => C.ChunkedList<C.Descendant> | null;
  readonly getTotalCount: () => number;
  readonly isPinned?: (index: number, reason: SlotPinReason) => boolean;
  readonly isVirtualized: boolean;
  readonly mountAll: (
    children: readonly C.Descendant[],
    resolveKey?: (node: C.Descendant) => C.NodeKey,
    chunks?: C.ChunkedList<C.Descendant> | null
  ) => void;
  readonly onViewportChange?: (listener: () => void) => () => void;
  readonly patchBlock: (
    index: number,
    node: C.Descendant,
    dirtyFlags?: number,
    resolveKey?: (node: C.Descendant) => C.NodeKey
  ) => void;
  readonly pinBlock?: (index: number, reason: SlotPinReason) => void;
  readonly reconcileRange?: (
    start: number,
    prevEnd: number,
    nextEnd: number,
    nextChildren: readonly C.Descendant[] | null,
    nextChunks: C.ChunkedList<C.Descendant> | null,
    resolveKey: (node: C.Descendant) => C.NodeKey,
    track?: DOMSyncTrack
  ) => boolean;
  readonly reconcileSpans?: (
    spans: readonly C.ChunkDiffSpan[],
    nextChildren: readonly C.Descendant[] | null,
    nextChunks: C.ChunkedList<C.Descendant> | null,
    resolveKey: (node: C.Descendant) => C.NodeKey,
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
    editor: C.Editor,
    el: HTMLElement,
    p: C.Point,
    forward: boolean,
    root: string | undefined,
    hitPoint: (x: number, y: number) => C.Point | null
  ) => C.Point | null;
  readonly revealBlock?: (index: number) => boolean;
  readonly scrollTo?: (scrollTop: number) => void;
  readonly setBlockAccess?: (
    getBlock: (index: number) => C.Descendant | null,
    getCount: () => number
  ) => void;
  readonly setChildrenProvider?: (
    getChildren: () => readonly C.Descendant[]
  ) => void;
  readonly setPrevSnapshot?: (
    children: readonly C.Descendant[] | null,
    chunks: C.ChunkedList<C.Descendant> | null
  ) => void;
  readonly spliceBlocks?: (
    index: number,
    deleteCount: number,
    inserted: readonly C.Descendant[],
    resolveKey?: (node: C.Descendant) => C.NodeKey
  ) => void;
  readonly unpinBlock?: (index: number, reason: SlotPinReason) => void;
  readonly runUpdate?: <T>(fn: () => T) => T;
  readonly updateBlockHeight?: (index: number, node: C.Descendant) => void;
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
  readonly editor: C.Editor;
  readonly flush: () => void;
  readonly foreignSurfaces: ForeignSurfaceRegistry;
  readonly hasPendingDOMSelectionImport: () => boolean;
  readonly registerTextHostRepair: (fn: (() => void) | null) => void;
  readonly root?: string;
  readonly slotView: MountedBlockSlotView;
  readonly syncSelectionToDOM: () => void;
}

type SlotViewFactory = (
  editable: HTMLElement,
  domSpec?: DOMSpec,
  widgetHooks?: WidgetHoleHooks,
  options?: {
    readonly editor?: C.Editor;
    readonly estimatedBlockSize?: number;
    readonly isReadOnly?: () => boolean;
    readonly overscan?: number;
    readonly plugins?: () => C.CompiledPlugins;
    readonly schema?: C.CompiledSchema;
    readonly viewportHeightPx?: number;
  }
) => MountedBlockSlotView;

/** Configuration options for mounting an editor instance into a DOM container. */
export interface MountOptions {
  readonly nestedRoots?: (opts: {
    readonly editor: C.Editor;
    readonly hadOwnFocus?: () => boolean;
    readonly handle: MountedEditorHandle;
    readonly isReadOnly: () => boolean;
    readonly isTargetWithinThisEditable: (t: EventTarget | null) => boolean;
    readonly nested?: boolean;
    readonly pointerDownInEditableRef?: { current: boolean };
    readonly port: C.DOMHostPortApi;
    readonly root?: string;
    readonly setSuppressProjectedSelChange?: (next: boolean) => void;
  }) => () => void;
  readonly stages?: readonly InputStage[];
  /** Custom block slot-view factory (for example, viewport virtualization). */
  readonly slotView?: SlotViewFactory;
  readonly highlights?: typeof createHighlightDecorationDriver;
  readonly inactiveCaret?: (
    editable: HTMLElement,
    resolveDomPoint: (pt: C.Point) => readonly [Node, number] | null
  ) => {
    readonly clear: () => void;
    readonly sync: (anchor: C.Point | null) => void;
  };
  readonly peerViews?: ReturnType<typeof peerViews>['peerViews'];
  readonly dragRuntime?: (
    editable: HTMLElement,
    editor: C.Editor,
    options: {
      readonly getBlockElement?: (index: number) => HTMLElement | null;
      readonly isReadOnly: () => boolean;
      readonly root?: string;
      readonly scrollContainer?: HTMLElement | null;
      readonly syncSelectionToDOM: (
        track?: DOMSyncTrack,
        forceResetRanges?: boolean
      ) => void;
      readonly view?: MountedViewEntry;
    }
  ) => DragRuntimeHandle;
  readonly adopt?: boolean;
  readonly adoptDom?: typeof import('./adopt').adoptLinearDom;
  readonly attributes?: Readonly<Record<string, string | undefined>>;
  readonly autoFocus?: boolean;
  readonly className?: string;
  readonly decorations?:
    | ((editor: C.Editor) => readonly HighlightRange[])
    | readonly DecorationSourceLike[];
  readonly domSpec?: DOMSpec;
  /** Optional library-drawn cursor layer factory (`drawCursor()` from `platejs/dom`). */
  readonly drawCursor?: typeof attachDrawCursorLayer;
  /** Options forwarded to the optional library-drawn cursor layer. */
  readonly drawCursorOptions?: DrawCursorOptions;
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
  readonly getActiveHoles?: () => ReadonlyMap<C.NodeKey, WidgetHoleInfo>;
  readonly getBlockElement: (index: number) => HTMLElement | null;
  readonly getMountedCount: () => number;
  readonly getSelection: () => C.Selection | null;
  readonly highlightsAtPoint?: (
    x: number,
    y: number
  ) => readonly HighlightHitResult[];
  readonly pinBlock?: (index: number, reason: SlotPinReason) => void;
  readonly scrollTo: (scrollTop: number) => void;
  readonly syncSelectionToDOM?: (
    track?: DOMSyncTrack,
    forceResetRanges?: boolean,
    overrideSelection?: C.Selection | null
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
