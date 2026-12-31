import { unbalanced } from './canonical';
import { cutText, joinText } from './chunks';
import { must } from './loom-helpers';
import {
  type ElementJSON,
  type Frame,
  type NodeJSON,
  type Props,
  type TextJSON,
  type Tree,
  adopt,
  childAt,
  contentOf,
  deepFreeze,
  eachChild,
  element,
  headOf,
  isText,
  sizeOf,
  toArray,
  treeOf,
} from './tree';

export type { Frame };
export type Pos = number;
export type RootId = string;
/** What an undo says about a shell that it puts back, like a `Fact` of a checkpoint. */
interface Kind {
  readonly wraps?: true;
  readonly extra?: true;
  readonly mates?: Readonly<Record<string, string>>;
}
export interface Open {
  readonly open: Props;
  readonly line?: string;
  readonly fact?: Kind;
}
export interface Close {
  readonly close: true;
  readonly line?: string;
  readonly fact?: Kind;
}
export type Piece = NodeJSON | Open | Close;
export const CLOSE: Close = Object.freeze({ close: true });
export const isOpen = (piece: Piece): piece is Open =>
  (piece as Open).open !== undefined && !(piece as ElementJSON).type;
export const isClose = (piece: Piece): piece is Close =>
  (piece as Close).close && !(piece as ElementJSON).type;
export const isShell = (piece: Piece): boolean =>
  isOpen(piece) || isClose(piece);
export const isTextPiece = (piece: Piece): boolean => isText(piece as NodeJSON);
/** A boundary has no children, so it is one place like an atom. */
export const pieceSize = sizeOf as (piece: Piece) => number;
export const piecesSize = (pieces: readonly Piece[]): number =>
  pieces.reduce((sum, piece) => sum + pieceSize(piece), 0);
export function elementsIn(
  pieces: readonly Piece[],
  start = 0,
  found: Array<readonly [id: string, at: number]> = []
): typeof found {
  let at = start;
  for (const piece of pieces) {
    if (isOpen(piece)) found.push([piece.open.id as string, at]);
    else if (!isClose(piece) && !isTextPiece(piece)) {
      const { id, children } = piece as ElementJSON;
      found.push([id, at]);
      if (children) elementsIn(children, at + 1, found);
    }
    at += pieceSize(piece);
  }
  return found;
}
export interface DocumentJSON {
  readonly children: readonly NodeJSON[];
  readonly roots?: Readonly<Record<RootId, readonly NodeJSON[]>>;
  readonly records?: Readonly<Record<string, unknown>>;
}
export interface Doc {
  readonly roots: Readonly<Record<RootId, Tree>>;
  readonly records: Readonly<Record<string, unknown>>;
}
export const MAIN: RootId = 'main';
export const isName = (name: unknown): name is string =>
  typeof name === 'string' && name !== '' && !(name in Object.prototype);
export const rootOf = (doc: Doc, root: RootId = MAIN): Tree => {
  const tree = Object.hasOwn(doc.roots, root) ? doc.roots[root] : undefined;
  if (!tree) throw new RangeError(`No root "${root}"`);
  return tree;
};
export function withKey<T>(
  map: Readonly<Record<string, T>>,
  key: string,
  value: T | undefined
): Readonly<Record<string, T>> {
  const next: Record<string, T> = { ...map };
  if (value === undefined) delete next[key];
  else next[key] = value;
  return Object.freeze(next);
}
export function fromJSON(json: DocumentJSON): Doc {
  const load = (children: readonly NodeJSON[]): Tree =>
    treeOf(children.map(adopt));
  const roots: Record<RootId, Tree> = { [MAIN]: load(json.children) };
  for (const [id, children] of Object.entries(json.roots ?? {})) {
    if (!isName(id)) throw new RangeError(`Bad root name "${id as string}"`);
    roots[id] = load(children);
  }
  return Object.freeze({
    roots: Object.freeze(roots),
    records: deepFreeze({ ...json.records }),
  });
}
export function toJSON({ roots, records }: Doc): DocumentJSON {
  const { [MAIN]: main, ...rest } = roots;
  const others = Object.entries(rest).map(([id, tree]) => [id, toArray(tree)]);
  return {
    children: toArray(must(main)),
    ...(others.length > 0 && { roots: Object.fromEntries(others) }),
    ...(Object.keys(records).length > 0 && { records }),
  };
}
function pathTo(root: Tree, pos: Pos): readonly Frame[] {
  if (!Number.isSafeInteger(pos) || pos < 0 || pos > root.size) {
    throw new RangeError(`Position ${pos} is outside [0, ${root.size}]`);
  }
  root.path ??= [];
  const { path } = root;
  let last = path.pop();
  while (last && (pos < last.start || pos > last.start + last.content.size)) {
    last = path.pop();
  }
  let { node, content, start } = last ?? {
    node: null,
    content: root,
    start: 0,
  };
  for (;;) {
    if (pos - start === content.size) {
      path.push({
        node,
        content,
        start,
        index: content.count,
        childStart: pos,
      });
      return path;
    }
    const { node: next, index, start: at } = childAt(content, pos - start);
    const childStart = start + at;
    path.push({ node, content, start, index, childStart });
    if (childStart === pos || isText(next)) return path;
    node = next;
    content = contentOf(next);
    start = childStart + 1;
  }
}
/** Every container around `pos`, outermost first. A position between tokens belongs to the gap before the next one. */
export const resolve = (root: Tree, pos: Pos): readonly Frame[] =>
  pathTo(root, pos).slice();
/** The innermost of them. */
export const frameAt = (root: Tree, pos: Pos): Frame =>
  innermost(pathTo(root, pos));
export const innermost = (frames: readonly Frame[]): Frame =>
  must(frames.at(-1));
/** Position just after the container of `frame` closes. */
export const endOf = (frame: Frame): Pos =>
  frame.start + frame.content.size + 1;
/** How many leading frames two positions share. */
export function shared(a: readonly Frame[], b: readonly Frame[]): number {
  let depth = 0;
  while (
    depth < a.length &&
    depth < b.length &&
    must(a[depth]).start === must(b[depth]).start
  ) {
    depth += 1;
  }
  return depth;
}
function slicePiece(piece: Piece, from: number, to: number, out: Piece[]) {
  const size = pieceSize(piece);
  if (from <= 0 && to >= size) out.push(piece);
  else if (isText(piece as NodeJSON)) {
    out.push(cutText(piece as TextJSON, Math.max(from, 0), to));
  } else {
    const node = piece as ElementJSON;
    if (from <= 0) out.push({ open: headOf(node) });
    if (to > 1 && from < size - 1) {
      sliceTree(contentOf(node), from - 1, to - 1, out);
    }
    if (to >= size) out.push(CLOSE);
  }
}
/** Tokens in `[from, to)`, with whole children by reference. */
export function sliceTree(
  tree: Tree,
  from: number,
  to: number,
  out: Piece[] = []
): Piece[] {
  if (from >= to) return out;
  eachChild(tree, from, to, (node, start) => {
    if (start < to && start + sizeOf(node) > from) {
      slicePiece(node, from - start, to - start, out);
    }
  });
  return out;
}
export function slicePieces(
  pieces: readonly Piece[],
  from: number,
  to: number
): readonly Piece[] {
  const out: Piece[] = [];
  let start = 0;
  for (const piece of pieces) {
    const size = pieceSize(piece);
    if (start < to && start + size > from) {
      slicePiece(piece, from - start, to - start, out);
    }
    start += size;
  }
  return out;
}
/** Same marks, ignoring the text itself. */
export function sameMarks(a: Props, b: Props): boolean {
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => key === 'text' || same(a[key], b[key]))
  );
}
export const same = (a: unknown, b: unknown): boolean =>
  a === b || (typeof a === 'object' && JSON.stringify(a) === JSON.stringify(b));
/** Appends pieces. Text with equal marks joins. */
export function addPieces(out: Piece[], pieces: readonly Piece[]): void {
  for (const piece of pieces) {
    const last = out.at(-1) as Props | undefined;
    const joins =
      last !== undefined &&
      isTextPiece(piece) &&
      last.text !== undefined &&
      sameMarks(piece as Props, last);
    if (!joins) out.push(piece);
    else out[out.length - 1] = joinText(last as TextJSON, piece as TextJSON);
  }
}
/** Rebuilds a run of siblings from a token stream. Text with equal marks joins. */
export class Builder {
  /** Completes the children of an element that closes. */
  settle?: ((items: readonly NodeJSON[]) => readonly NodeJSON[]) | undefined;
  readonly #stack: Array<{ head: Props; items: NodeJSON[] }> = [];
  #items: NodeJSON[] = [];
  add(node: NodeJSON): void {
    const last = this.#items.at(-1);
    if (isText(node) && last && isText(last) && sameMarks(node, last)) {
      this.#items[this.#items.length - 1] = joinText(last, node);
    } else if (!isText(node) || node.text) this.#items.push(node);
  }
  piece(piece: Piece, separate = false): void {
    if (isOpen(piece)) this.#open(piece.open);
    else if (isClose(piece)) this.#close();
    else if (separate && isText(piece)) this.#items.push(piece);
    else this.add(piece);
  }
  #open(head: Props): void {
    this.#stack.push({ head, items: this.#items });
    this.#items = [];
  }
  #close(): void {
    const outer = this.#stack.pop();
    if (!outer) unbalanced();
    const content = treeOf(this.settle?.(this.#items) ?? this.#items);
    const node = element(outer.head, content);
    this.#items = outer.items;
    this.add(node);
  }
  copy(tree: Tree, from: number, to: number): void {
    if (from >= to) return;
    eachChild(tree, from, to, (node, start) => {
      const size = sizeOf(node);
      if (start >= to || start + size <= from) return;
      if (start >= from && start + size <= to) this.add(node);
      else if (isText(node)) {
        this.add(cutText(node, Math.max(from - start, 0), to - start));
      } else {
        if (start >= from) this.#open(headOf(node));
        const content = contentOf(node);
        this.copy(content, from - start - 1, to - start - 1);
        if (start + size <= to) this.#close();
      }
    });
  }
  done(): readonly NodeJSON[] {
    if (this.#stack.length) {
      unbalanced();
    }
    return this.#items;
  }
}
/**
 * Offsets of the closes without an open and the opens without a close in `pieces`, as pairs. The last close and the
 * first open of the innermost pair were one boundary, and so on outward.
 */
export function boundariesIn(
  pieces: readonly Piece[]
): Array<readonly [close: number, open: number]> {
  const closes: number[] = [];
  const opens: number[] = [];
  let at = 0;
  for (const piece of pieces) {
    if (isOpen(piece)) opens.push(at);
    else if (isClose(piece) && opens.pop() === undefined) closes.push(at);
    at += pieceSize(piece);
  }
  const count = Math.min(closes.length, opens.length);
  return closes
    .slice(0, count)
    .map((close, i) => [close, must(opens[opens.length - 1 - i])] as const);
}
