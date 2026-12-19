import type {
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

export const SLOT_DIRTY_NONE = 0;
export const SLOT_DIRTY_TEXT = 1 << 0;
export const SLOT_DIRTY_MARKS = 1 << 1;
export const SLOT_DIRTY_ATTRS = 1 << 2;
export const SLOT_DIRTY_LAYOUT = 1 << 3;
export const SLOT_DIRTY_WIDGET = 1 << 4;
export const SLOT_DIRTY_ALL =
  SLOT_DIRTY_TEXT |
  SLOT_DIRTY_MARKS |
  SLOT_DIRTY_ATTRS |
  SLOT_DIRTY_LAYOUT |
  SLOT_DIRTY_WIDGET;

export type SlotPinReason = 'composition' | 'selection' | 'widget';

export interface DOMSpec {
  readonly decorateTextLeaf?: import('../core').HtmlRenderSpec['decorateTextLeaf'];
  readonly element?: (element: ElementNode, path: Path) => DOMElementSpecHint;
  readonly leaf?: (
    marks: Readonly<Record<string, unknown>>,
    text: TextNode,
    path: Path
  ) => DOMLeafSpecHint;
}

export interface WidgetHoleInfo {
  readonly container: HTMLElement;
  readonly contentDOM: HTMLElement | null;
  readonly key: NodeKey;
  readonly node: ElementNode;
}

export interface WidgetHoleHooks {
  readonly hasWidgetComponent?: (element: ElementNode) => boolean;
  readonly hasWidgets?: () => boolean;
  readonly isWidgetElement?: (element: ElementNode, path: Path) => boolean;
  readonly onHoleAdded?: (hole: WidgetHoleInfo) => void;
  readonly onHoleRemoved?: (key: NodeKey) => void;
  readonly onHoleUpdated?: (hole: WidgetHoleInfo) => void;
  readonly onSyncHoles?: (holes: ReadonlyMap<NodeKey, WidgetHoleInfo>) => void;
  readonly renderWidgetStatic?: (
    element: ElementNode,
    childrenHtml: string
  ) => string | undefined;
  readonly widgetTypes?: () => ReadonlySet<string> | undefined;
}

export type ForeignSurfaceKind =
  | 'external-text'
  | 'foreign-widget'
  | 'nested-editor';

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

export interface ForeignSurfaceRegistry {
  readonly contains: (target: EventTarget | null) => ForeignSurfaceEntry | null;
  readonly entries: () => readonly ForeignSurfaceEntry[];
  readonly register: (entry: ForeignSurfaceEntry) => () => void;
}

export interface HighlightRange {
  readonly anchor: Point;
  readonly focus: Point;
  readonly name: string;
  readonly priority?: number;
}

export interface HighlightHitResult {
  readonly name: string;
  readonly range: AbstractRange;
}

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
  structural?: boolean;
  written: boolean;
}

export interface EditorDomElement extends HTMLElement {
  __edBlockIdx?: number;
  __edKey?: NodeKey;
  __edNode?: Descendant;
  __edTextNode?: globalThis.Text;
}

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
  readonly updateBlockHeight?: (index: number, node: Descendant) => void;
}

export interface MountEditorOptions {
  readonly adopt?: boolean;
  readonly attributes?: Readonly<Record<string, string | undefined>>;
  readonly autoFocus?: boolean;
  readonly className?: string;
  readonly decorations?: (editor: Editor) => readonly HighlightRange[];
  readonly domSpec?: DOMSpec;
  readonly foreignSurfaces?: ForeignSurfaceRegistry;
  readonly nodeSelectionFocus?: unknown;
  readonly onSemanticClick?: (info: {
    readonly attrName: string;
    readonly attrValue: string;
    readonly element: HTMLElement;
    readonly event: MouseEvent;
  }) => void;
  readonly placeholder?: string;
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

export interface MountedEditorHandle {
  readonly destroy: () => void;
  readonly dom: HTMLElement;
  readonly flush: () => void;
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
        MountEditorOptions,
        | 'attributes'
        | 'className'
        | 'decorations'
        | 'nodeSelectionFocus'
        | 'onSemanticClick'
        | 'placeholder'
        | 'readOnly'
        | 'spellCheck'
        | 'viewport'
      >
    >
  ) => void;
}
