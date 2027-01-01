import type {
  Anchor,
  Doc,
  DocumentSession,
  DOMPart,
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

/** A block on the page, with the blocks and the texts in it. */
export interface PageRow {
  readonly key: NodeKey;
  readonly value: NodeJSON;
  readonly parts: readonly DOMPart[];
  readonly start: number;
  readonly host: HTMLElement;
  /** The block around it. */
  readonly up: PageRow | undefined;
  readonly rows: readonly PageRow[];
  /** The ones of elements in the line come before the line itself. */
  readonly lines: ReadonlyArray<
    Readonly<{
      hole: HTMLElement;
      leaves: ReadonlyArray<
        Readonly<{ node: Text; start: number; end: number }>
      >;
    }>
  >;
}
/** What a view has on the page, for what colors the text of it without elements. */
export interface Page {
  readonly host: HTMLElement;
  readonly viewport: Readonly<{ rows: readonly PageRow[] }>;
  rowAt(key: NodeKey): PageRow | undefined;
}
/** Colors text without elements around it. The view calls it after each draw and scroll, and at each end of a composition. */
export interface Painter {
  show(
    page: Page,
    now: Readonly<{
      /** Whether the page has its layout, so that reading it costs nothing. */
      isLaidOut: boolean;
      /** The block that an input method writes in. Its text on the page is not the text of the document. */
      composing: PageRow | undefined;
    }>
  ): void;
  clear(): void;
}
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
  /**
   * Depends on the node alone. Anything else that changes how it looks is a decoration, or needs `invalidate`. The view
   * copies the elements of a spec that it gets again. A text can come without its key.
   */
  spec(node: NodeJSON, key?: NodeKey): DOMSpec;
  /** The view is about to draw all rows, so what `spec` read before no longer counts. */
  renew?(): void;
  /** Types of the elements that `portal` hears of, besides widgets. All of them when omitted. */
  readonly drawn?: ReadonlySet<string> | undefined;
  /** `update` runs when the row of the slot is drawn again. */
  portal(
    slot: NodeView
  ): Readonly<{ update(state: EditorState): void; destroy(): void }> | null;
  /** What a block in another one shows besides its content. The same list as long as nothing in it changes. */
  parts?(node: NodeJSON, key: NodeKey, up?: NodeJSON): readonly DOMPart[];
  readonly painter?: Painter | undefined;
  /**
   * Runs before each draw. Names the blocks that show something else although they are the same ones, or returns null for
   * all of them.
   */
  readonly stale?: (
    state: EditorState,
    visible: readonly Span[]
  ) => Iterable<NodeKey> | null;
  /** Makes the edit of an input where the selection is. Only the host knows its elements, so the view edits nothing itself. */
  beforeInput(intent: InputIntent, tx: Transaction): void;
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
  /** The innermost node of this view around something on the page, with its element. */
  closest(target: EventTarget | null): readonly [NodeKey, HTMLElement] | null;
  toDOM(at: Point): readonly [Node, number] | null;
  fromDOM(node: Node, offset: number, assoc: -1 | 1): Point | null;
  hit(x: number, y: number): Point | null;
  rects(range: Span): readonly DOMRectReadOnly[];
  /** The boxes of several ranges. It reads what can cut them off only once. */
  rectsBatch(spans: readonly Span[]): ReadonlyArray<readonly DOMRectReadOnly[]>;
  coverage(range: Span): readonly Coverage[];
  reveal(at: Point): Promise<boolean>;
  focus(): void;
  /** Makes an edit where the selection is, as input in the view does. False when nothing changed. */
  enter(intent: InputIntent): boolean;
  /** Reads every hook again and draws all rows. */
  invalidate(): void;
  /** Draws what changed. */
  decorate(): void;
  /** Asks again what some blocks and the ones in them show besides their content, or all. Those that show the same stay as they are. */
  refresh(blocks: Iterable<NodeKey> | null): void;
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
  readonly root?: string | undefined;
  /** The blocks of a `set` lie next to each other in no order, as on a board, so text never goes between them. */
  readonly rootKind?: 'blocks' | 'set' | undefined;
}
export type Mount = (
  session: DocumentSession,
  host: HTMLElement,
  hooks: ViewHooks,
  options?: MountOptions
) => MountedView;
