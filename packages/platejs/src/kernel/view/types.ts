import type {
  Anchor,
  Doc,
  DocumentSession,
  DOMSpec,
  EditorState,
  Ledger,
  Lens,
  Mapping,
  NodeJSON,
  NodeKey,
  Point,
  Selection,
  Slice,
  Span,
  Transaction,
} from '../model';

/** Transient visual overlay painted by the DOM view without mutating document state. */
export type Decoration =
  /** With `all` it holds the widgets in its range, and the places for a caret, as well as the text. */
  | Readonly<{ kind: 'mark'; range: Span; spec: DOMSpec; all?: true }>
  | Readonly<{
      kind: 'node';
      node: NodeKey;
      attrs: Readonly<Record<string, string>>;
    }>
  | Readonly<{ kind: 'widget'; at: Point; key: string; block: boolean }>
  | Readonly<{
      kind: 'replace';
      range: Span;
      key: string;
      block: boolean;
      atomic?: boolean;
    }>
  | Readonly<{
      kind: 'find' | 'review';
      range: Span;
      key: string;
      highlight?: string;
    }>
  /** `highlight` names the entry of `CSS.highlights` that paints it. Without one that is its kind. */
  | Readonly<{
      kind: 'remote' | 'inactive';
      selection: Selection;
      key: string;
      highlight?: string;
    }>;
/**
 * Content that a user puts in or takes out, whatever it came through: a key, an input method, the clipboard or a drop.
 * The selection of the transaction is what it replaces.
 */
export type InputIntent =
  | Readonly<{ kind: 'insert'; text: string }>
  | Readonly<{ kind: 'break'; soft: boolean }>
  /** `backward` says which way to delete from a caret, and `by` is the input type that says how much. */
  | Readonly<{ kind: 'delete'; backward: boolean; by?: string }>
  /** `parts` is what each of several ranges copied, in order. Null is a caret, which copied nothing. */
  | Readonly<{
      kind: 'paste';
      slice: Slice;
      parts?: ReadonlyArray<Slice | null> | null;
    }>;
export interface NodeView {
  readonly key: NodeKey | Readonly<{ widget: string }>;
  readonly host: HTMLElement;
  readonly contentDOM: HTMLElement | null;
  readonly root?: string;
}
/** Finds text that is drawn away from its line box. Browsers look for the line at its box. */
export interface Aim {
  /** A place on a letter to ask the browser about instead of this one, or null when the browser is right itself. */
  at(
    x: number,
    y: number
  ): readonly [x: number, y: number, ...unknown[]] | null;
  /** What the press that goes on selects, or null when the browser is right itself. */
  selection(): Span | null;
  /**
   * What goes on from the text at a place stays between these lines on the screen, and lies `aside` to the right of the
   * element of its block.
   */
  area?(at: Point): Readonly<{ top: number; bottom: number; aside: number }>;
}
/** Edits at several carets. A view without it edits at the primary one. */
export interface MultiCursor {
  /** Makes the edit at each range. `at` is what it replaces at the primary one, and `put` makes a single one. */
  edit(
    tx: Transaction,
    intent: InputIntent,
    at: Span | null,
    put: (intent: InputIntent, range: Span) => void
  ): void;
  /** Places whose rows stay on the page in a virtual view. */
  pins(selection: Selection): readonly Point[];
}
export interface ViewHooks {
  aim?(): Aim | undefined;
  readonly multi?: MultiCursor | undefined;
  review?(): Readonly<{ ledger: Ledger; lens: Lens; into?: string }>;
  /** Depends on the node alone. Anything else that changes how it looks is a decoration, or needs `invalidate`. */
  spec(node: NodeJSON, key: NodeKey): DOMSpec;
  /** Types of the elements that `portal` hears of, besides widgets. All of them when omitted. */
  readonly drawn?: ReadonlySet<string> | undefined;
  /** `update` runs when the row of the slot is drawn again. */
  portal(
    slot: NodeView
  ): Readonly<{ update(state: EditorState): void; destroy(): void }> | null;
  decorations(
    state: EditorState,
    visible: readonly Span[]
  ): Iterable<Decoration>;
  /**
   * Returns true when it made the edit. The view makes it otherwise, but only the host knows what to do with input over
   * selected nodes or cells.
   */
  beforeInput?(intent: InputIntent, tx: Transaction): boolean;
  /** Keys, presses, drags, and browser commands that `beforeInput` has no intent for, such as undo from a menu. */
  intent(
    event: KeyboardEvent | InputEvent | PointerEvent | DragEvent,
    at: Point | null,
    tx: Transaction
  ): boolean;
  readonly transfer?: Transfer;
  /** What keeps the rows of the view. Without it, every row is on the page. */
  readonly viewport?: VirtualRows;
  readonly foreign: ForeignSurfaceRegistry;
  readOnly(): boolean;
}
export interface Transfer {
  encode(
    slice: Slice,
    operation: 'copy' | 'cut' | 'drag'
  ): Readonly<{
    data: ReadonlyMap<string, string>;
    finish(written: boolean): void;
  }>;
  decode(
    data: ReadonlyMap<string, string>,
    files: readonly File[],
    at: Anchor
  ): Slice | null | Promise<Slice | null>;
  allow(
    operation: 'copy' | 'cut' | 'paste' | 'move' | 'drop',
    target: Mapping
  ): boolean;
  /** What selected cells copy. The view copies text and nodes itself. */
  cells?(state: EditorState): Slice | null;
}
export interface Coverage {
  readonly range: Span;
  readonly reason: 'mounted' | 'virtualized' | 'app-collapse';
  readonly selectionPolicy: 'native' | 'reveal' | 'skip';
  readonly copyPolicy: 'model' | 'exclude';
}
/** Which rows of a view are on the page. Only the kernel makes one. */
export interface RowKeeper {
  readonly host: HTMLElement;
  readonly counts: RowCounts;
}
/** Makes that for a view. `virtual` returns one. */
export type VirtualRows = (
  host: HTMLElement,
  root: string | undefined
) => RowKeeper;
/**
 * The view fills the viewport itself, from the heights of the rows on the page. A policy adds rows, collapses rows and
 * hears heights.
 */
export interface ViewportPolicy {
  /** Rows kept on the page above and below the viewport. */
  readonly overscan?: number;
  /** Height of a row before any was measured. */
  readonly estimate?: number;
  /** Rows to collapse, and rows to keep on the page. */
  readonly visible?: (
    doc: Doc,
    viewport: DOMRectReadOnly,
    pins: readonly NodeKey[]
  ) => readonly Coverage[];
  readonly measured?: (key: NodeKey, box: DOMRectReadOnly) => void;
  readonly reveal?: (at: Point) => void;
  /**
   * For a layout that knows where all rows lie, as pages do: the first and the last row to draw for a part of the
   * screen, and others to keep. Null leaves it to the heights that the view knows. `first` is the row that the reader
   * sees first, and where its top will be from the top of that part.
   */
  readonly window?: (
    doc: Doc,
    top: number,
    bottom: number,
    first: { readonly key?: NodeKey | undefined; readonly y: number }
  ) => readonly [first: NodeKey, last: NodeKey, ...others: NodeKey[]] | null;
  /** Gives what stands for rows between others its height. False leaves that to the heights that the view knows. */
  readonly gaps?: (els: readonly HTMLElement[]) => boolean;
  /**
   * Watches the first thing in a row below a line of the screen. It tells how far that has moved, or null when it is
   * gone. The top of the row when omitted.
   */
  readonly mark?: (
    row: HTMLElement,
    top: number
  ) => (() => number | null) | null;
  /** Gets what the view observes the sizes of rows with, and the elements that it observes, after each draw. */
  readonly watch?: (sizes: ResizeObserver, els: Iterable<Element>) => void;
}
/** The rows on the page, by why they are there. */
export interface RowCounts {
  readonly visible: number;
  readonly overscan: number;
  readonly pinned: number;
}
/** An element that draws some children of a block, from one index up to another. */
export interface ContentSlice {
  readonly host: HTMLElement;
  readonly from: number;
  readonly to: number;
}
export interface ForeignSurfaceRegistry {
  register(host: Element, owner: NodeKey): () => void;
  owns(path: readonly EventTarget[]): boolean;
  /** Blocks that stay on the page since a surface of theirs, such as a menu, has the focus somewhere else. */
  active?(): Iterable<NodeKey>;
}
export interface MountedView {
  readonly host: HTMLElement;
  readonly composing: boolean;
  readonly rows: RowCounts;
  /** The first and the last top block in the viewport, without those that only a caret or a focus keeps on the page. */
  readonly visibleRange: readonly [start: number, end: number] | null;
  /** The element of a node, or null when it is not on the page. */
  elementOf(key: NodeKey): HTMLElement | null;
  toDOM(at: Point): readonly [Node, number] | null;
  fromDOM(node: Node, offset: number, assoc: -1 | 1): Point | null;
  hit(x: number, y: number): Point | null;
  rects(range: Span): readonly DOMRectReadOnly[];
  coverage(range: Span): readonly Coverage[];
  reveal(at: Point): Promise<boolean>;
  focus(): void;
  /** Makes an edit where the selection is, as input in the view does. False when nothing changed. */
  enter(intent: InputIntent): boolean;
  /** Reads every hook again and draws all rows. */
  invalidate(): void;
  /** Reads the decorations again. Rows that look the same with them stay as they are. */
  decorate(): void;
  /** Moves the content of a block into the component that draws it, with the caret in it. */
  adopt(into: HTMLElement, content: HTMLElement): void;
  /** Draws the children of a block in several places of its component. None puts them back in one. */
  slice(content: HTMLElement, slices: readonly ContentSlice[]): void;
  flush(): void;
  subscribe(onGeometry: () => void): () => void;
  destroy(): void;
}
/** Root name and layout kind options passed when mounting a kernel DOM view. */
export interface MountOptions {
  readonly root?: string;
  /** The blocks of a `set` lie next to each other in no order, as on a board, so text never goes between them. */
  readonly rootKind?: 'blocks' | 'set';
}
export type Mount = (
  session: DocumentSession,
  host: HTMLElement,
  hooks: ViewHooks,
  options?: MountOptions
) => MountedView;
