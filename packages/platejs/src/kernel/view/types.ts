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
  | Readonly<{ kind: 'mark'; range: Span; spec: DOMSpec }>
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
  /** `backward` says which way to delete from a caret. */
  | Readonly<{ kind: 'delete'; backward: boolean }>
  | Readonly<{ kind: 'paste'; slice: Slice }>;
export interface NodeView {
  readonly key: NodeKey | Readonly<{ widget: string }>;
  readonly host: HTMLElement;
  readonly contentDOM: HTMLElement | null;
  readonly root?: string;
}
export interface ViewHooks {
  review?(): Readonly<{ ledger: Ledger; lens: Lens; into?: string }>;
  /** Depends on the node alone. Anything else that changes how it looks is a decoration, or needs `invalidate`. */
  spec(node: NodeJSON, key: NodeKey): DOMSpec;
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
  /** With a policy, only the rows near the viewport are on the page. */
  readonly viewport?: ViewportPolicy;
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
  visible?(
    doc: Doc,
    viewport: DOMRectReadOnly,
    pins: readonly NodeKey[]
  ): readonly Coverage[];
  /** Blocks that must stay for a reason the view cannot see, such as a menu of theirs with focus somewhere else. */
  held?(): Iterable<NodeKey>;
  measured?(key: NodeKey, box: DOMRectReadOnly): void;
  reveal?(at: Point): void;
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
}
export interface MountedView {
  readonly host: HTMLElement;
  readonly composing: boolean;
  readonly rows: RowCounts;
  toDOM(at: Point): readonly [Node, number] | null;
  fromDOM(node: Node, offset: number, assoc: -1 | 1): Point | null;
  hit(x: number, y: number): Point | null;
  rects(range: Span): readonly DOMRectReadOnly[];
  coverage(range: Span): readonly Coverage[];
  reveal(at: Point): Promise<boolean>;
  focus(): void;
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
