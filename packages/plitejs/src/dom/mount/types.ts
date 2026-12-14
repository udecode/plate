import type {
  AnyEditor,
  Descendant,
  Element,
  NodeKey,
  Path,
  Point,
  Selection,
  Text,
} from '../../interfaces';

/** 32-bit dirty bitflags per mounted block slot (Wordgard pattern). */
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

export interface DOMStyleRecord {
  readonly [property: string]: string | number | undefined;
}

export interface DOMElementWrapperSpec {
  readonly attrs?: Readonly<Record<string, string | undefined>>;
  readonly className?: string;
  readonly style?: DOMStyleRecord;
  readonly tag: string;
}

export interface DOMElementSpec {
  readonly attrs?: Readonly<Record<string, string | undefined>>;
  readonly className?: string;
  readonly style?: DOMStyleRecord;
  readonly tag: string;
  readonly void?: boolean;
  readonly widget?: boolean;
  readonly wrappers?: readonly DOMElementWrapperSpec[];
}

export type DOMLeafTagSpec =
  | string
  | Readonly<{
      attrs?: Readonly<Record<string, string | undefined>>;
      className?: string;
      style?: DOMStyleRecord;
      tag: string;
    }>;

export interface DOMLeafSpec {
  readonly attrs?: Readonly<Record<string, string | undefined>>;
  readonly className?: string;
  readonly style?: DOMStyleRecord;
  readonly tags?: readonly DOMLeafTagSpec[];
}

export interface DOMSpec {
  readonly element?: (element: Element, path: Path) => DOMElementSpec;
  readonly leaf?: (
    marks: Readonly<Record<string, unknown>>,
    text: Text,
    path: Path
  ) => DOMLeafSpec;
}

export interface MountedWidgetSlotDescriptor {
  readonly blockIndex: number;
  readonly contentDOM: HTMLElement | null;
  readonly dirtyFlags: number;
  readonly element: HTMLElement;
  readonly node: Descendant;
}

/**
 * Imperative `contentDOM` widget-hole hooks shared across linear and toroidal
 * slot views so framework adapters (e.g. Stage 2 `plitejs/react` portals) mount
 * into `mountEditor` with zero extra DOM wrappers and zero renders on scroll/typing.
 */
export interface MountedWidgetHoleHooks {
  readonly isWidgetBlock?: (node: Descendant, index: number) => boolean;
  readonly onMountWidgetSlot?: (
    slot: MountedWidgetSlotDescriptor
  ) => HTMLElement | null | void;
  readonly onUnmountWidgetSlot?: (
    slot: Readonly<{
      blockIndex: number;
      element: HTMLElement;
      node: Descendant;
    }>
  ) => void;
  readonly onUpdateWidgetSlot?: (slot: MountedWidgetSlotDescriptor) => void;
}

/**
 * Block-slot viewport boundary shared by default linear DOM and opt-in
 * zero-detach toroidal `translate3d` virtualized DOM.
 */
export interface MountedBlockSlotView {
  readonly attach?: (
    editable: HTMLElement,
    scrollContainer?: HTMLElement | null
  ) => void;
  readonly clearPins?: (reason: SlotPinReason) => void;
  readonly destroy?: () => void;
  readonly ensureBlockMounted?: (index: number) => EditorDomElement | null;
  readonly getBlockElement: (index: number) => EditorDomElement | null;
  readonly getBlockIndex: (el: HTMLElement) => number;
  readonly getMountedBlockRange?: () => Readonly<{
    end: number;
    start: number;
  }> | null;
  readonly getMountedCount: () => number;
  readonly getTotalCount: () => number;
  readonly isVirtualized: boolean;
  readonly mountAll: (children: readonly Descendant[]) => void;
  readonly onViewportChange?: (listener: () => void) => () => void;
  readonly patchBlock: (
    index: number,
    node: Descendant,
    dirtyFlags?: number
  ) => void;
  readonly pinBlock?: (index: number, reason: SlotPinReason) => void;
  readonly setChildrenProvider?: (
    getChildren: () => readonly Descendant[]
  ) => void;
  readonly spliceBlocks: (
    index: number,
    deleteCount: number,
    inserted: readonly Descendant[],
    removed?: readonly Descendant[]
  ) => void;
  readonly unpinBlock?: (index: number, reason: SlotPinReason) => void;
}

export type MountedBlockSlotViewFactory = (
  editable: HTMLElement,
  domSpec?: DOMSpec,
  widgetHooks?: MountedWidgetHoleHooks
) => MountedBlockSlotView;

/**
 * Decoration renderer boundary so Cut 2 (CSS.highlights StaticRange layer)
 * drops straight into mountEditor over both linear and virtualized slot views.
 */
export interface MountedDecorationDriver {
  readonly destroy: () => void;
  readonly prepareForCommit?: () => void;
  readonly sync: (
    editable: HTMLElement,
    editor: AnyEditor,
    view?: MountedViewController
  ) => void;
}

export interface MountEditorOptions {
  readonly attributes?: Readonly<Record<string, string | undefined>>;
  readonly autoFocus?: boolean;
  readonly className?: string;
  readonly decorationDriver?: MountedDecorationDriver;
  readonly domSpec?: DOMSpec;
  readonly onBeforeInput?: (event: InputEvent) => void;
  readonly onBlur?: (event: FocusEvent) => void;
  readonly onFocus?: (event: FocusEvent) => void;
  readonly onKeyDown?: (event: KeyboardEvent) => void;
  readonly placeholder?: string;
  readonly readOnly?: boolean;
  readonly scrollContainer?: HTMLElement | null;
  readonly slotView?: MountedBlockSlotView | MountedBlockSlotViewFactory;
  readonly spellCheck?: boolean;
  readonly widgetHooks?: MountedWidgetHoleHooks;
}

export interface MountedEditorHandle {
  readonly destroy: () => void;
  readonly dom: HTMLElement;
  readonly flush: () => void;
  readonly focus: (options?: { preventScroll?: boolean }) => void;
  readonly getBlockElement: (index: number) => HTMLElement | null;
}

export interface EditorDomElement extends HTMLElement {
  __edBlockIdx?: number;
  __edContentRoot?: HTMLElement;
  __edDirtyFlags?: number;
  __edIsWidget?: boolean;
  __edKey?: NodeKey;
  __edNode?: Descendant;
  __edTextNode?: TextNodeDom;
}

export interface TextNodeDom extends globalThis.Text {
  __edKey?: NodeKey;
  __edLeafRoot?: HTMLElement;
  __edNode?: Text;
}

export interface MountCommitLike {
  readonly changes?: Readonly<{ empty?: boolean }>;
  readonly selectionAfter?: Selection;
  readonly selectionBefore?: Selection;
  readonly selectionChanged?: boolean;
  readonly steps?: ReadonlyArray<import('../../kernel/steps').KernelStep>;
}

export interface MountedViewController {
  readonly editable: HTMLElement;
  readonly editor: AnyEditor;
  readonly getBlockElement: (index: number) => EditorDomElement | null;
  readonly matchesLastSyncedDOMSelection: () => boolean;
  readonly readDOMSelection: () => Selection;
  readonly resolveBlockIndex: (node: Node | null) => number;
  readonly slotView: MountedBlockSlotView;
  readonly syncDOMSelection: (selection: Selection, force?: boolean) => void;
  readonly toDOMNode: (
    nodeOrPath: Descendant | readonly number[]
  ) => HTMLElement | null;
  readonly toDOMPoint: (point: Point) => readonly [Node, number] | null;
  readonly toEditorPoint: (domNode: Node, domOffset: number) => Point | null;
}
