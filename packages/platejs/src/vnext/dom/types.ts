import type {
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
  readonly path: Path;
}

export interface WidgetHoleHooks {
  readonly hasWidgets?: () => boolean;
  readonly isWidgetElement?: (element: ElementNode, path: Path) => boolean;
  readonly onSyncHoles?: (holes: ReadonlyMap<NodeKey, WidgetHoleInfo>) => void;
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
  readonly path?: Path;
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
}

export interface DecorationDriver {
  readonly destroy: () => void;
  readonly sync: (
    editable: HTMLElement,
    ranges: readonly HighlightRange[],
    toDOMPoint: (point: Point) => readonly [Node, number] | null
  ) => void;
}

export interface EditorDomElement extends HTMLElement {
  __edBlockIdx?: number;
  __edKey?: NodeKey;
  __edNode?: Descendant;
  __edTextNode?: globalThis.Text;
}

export interface MountedBlockSlotView {
  readonly attach?: (
    editable: HTMLElement,
    scrollContainer?: HTMLElement | null
  ) => void;
  readonly clearPins?: (reason: SlotPinReason) => void;
  readonly destroy?: () => void;
  readonly getBlockElement: (index: number) => EditorDomElement | null;
  readonly getMountedCount: () => number;
  readonly getTotalCount: () => number;
  readonly isVirtualized: boolean;
  readonly mountAll: (
    children: readonly Descendant[],
    resolveKey?: (node: Descendant) => NodeKey
  ) => void;
  readonly onViewportChange?: (listener: () => void) => () => void;
  readonly patchBlock: (
    index: number,
    node: Descendant,
    dirtyFlags?: number,
    resolveKey?: (node: Descendant) => NodeKey
  ) => void;
  readonly pinBlock?: (index: number, reason: SlotPinReason) => void;
  readonly scrollTo?: (scrollTop: number) => void;
  readonly setChildrenProvider?: (
    getChildren: () => readonly Descendant[]
  ) => void;
  readonly spliceBlocks: (
    index: number,
    deleteCount: number,
    inserted: readonly Descendant[],
    resolveKey?: (node: Descendant) => NodeKey
  ) => void;
  readonly unpinBlock?: (index: number, reason: SlotPinReason) => void;
  readonly updateBlockHeight?: (index: number, node: Descendant) => void;
}

export interface MountEditorOptions {
  readonly attributes?: Readonly<Record<string, string | undefined>>;
  readonly autoFocus?: boolean;
  readonly className?: string;
  readonly decorations?: (editor: Editor) => readonly HighlightRange[];
  readonly domSpec?: DOMSpec;
  readonly foreignSurfaces?: ForeignSurfaceRegistry;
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
  readonly getBlockElement: (index: number) => HTMLElement | null;
  readonly getMountedCount: () => number;
  readonly getSelection: () => Selection | null;
  readonly scrollTo: (scrollTop: number) => void;
  readonly syncWidgets: () => void;
  readonly updateOptions?: (
    patch: Partial<
      Pick<
        MountEditorOptions,
        | 'attributes'
        | 'className'
        | 'decorations'
        | 'onSemanticClick'
        | 'placeholder'
        | 'readOnly'
        | 'spellCheck'
      >
    >
  ) => void;
}
