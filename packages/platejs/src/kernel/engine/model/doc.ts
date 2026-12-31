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
  elementId,
  isText,
  sizeOf,
  toArray,
  treeOf,
  typeOf,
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
export const isShell = (piece: Piece): piece is Open | Close =>
  typeOf(piece as NodeJSON) === undefined;
export const isOpen = (piece: Piece): piece is Open =>
  isShell(piece) && 'open' in piece;
export const isClose = (piece: Piece): piece is Close =>
  isShell(piece) && 'close' in piece;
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
      const { children } = piece as ElementJSON;
      found.push([elementId(piece), at]);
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
export function rangeError(message: string): never {
  throw new RangeError(message);
}
export const isInt = (
  value: unknown,
  min = 0,
  max = Number.POSITIVE_INFINITY
): boolean =>
  Number.isSafeInteger(value) &&
  (value as number) >= min &&
  (value as number) <= max;
export const MAIN: RootId = 'main';
export const isName = (name: unknown): name is string =>
  typeof name === 'string' && name !== '' && !(name in Object.prototype);
export const rootOf = (doc: Doc, root: RootId = MAIN): Tree =>
  (Object.hasOwn(doc.roots, root) ? doc.roots[root] : undefined) ??
  rangeError(`No root "${root}"`);
const RECORD_PREFIX = '\0rec:';
export const recordKey = (collection: string, id: string) =>
  `${RECORD_PREFIX + encodeURIComponent(collection)}:${encodeURIComponent(id)}`;
export function parseRecordKey(key: string): readonly [string, string] | null {
  if (!key.startsWith(RECORD_PREFIX)) return null;
  const [col, id] = key.slice(5).split(':');
  return id === undefined
    ? null
    : [decodeURIComponent(must(col)), decodeURIComponent(id)];
}
export const dict = <T = unknown>(
  from?: Readonly<Record<string, T>>
): Record<string, T> => Object.assign(Object.create(null), from);
export const recordBuckets = new WeakMap<
  object,
  Readonly<Record<string, Readonly<Record<string, unknown>>>>
>();
export function indexedRecords(
  source: Doc['records']
): Readonly<Record<string, Readonly<Record<string, unknown>>>> {
  let records = recordBuckets.get(source);
  if (!records) {
    const built = dict<Record<string, unknown>>();
    for (const [k, v] of Object.entries(source)) {
      const pair = parseRecordKey(k);
      if (pair && v != null) (built[pair[0]] ??= dict())[pair[1]] = v;
    }
    recordBuckets.set(source, (records = deepFreeze(built)));
  }
  return records;
}
export function withKey<T>(
  map: Readonly<Record<string, T>>,
  key: string,
  value: T | undefined
): Readonly<Record<string, T>> {
  const next: Record<string, T> = Object.getPrototypeOf(map)
    ? { ...map }
    : dict(map);
  if (value === undefined) delete next[key];
  else next[key] = value;
  const prev = recordBuckets.get(map);
  if (prev) {
    const pair = parseRecordKey(key);
    let buckets = prev;
    if (pair) {
      const bucket = withKey<unknown>(prev[pair[0]] ?? dict(), pair[1], value);
      buckets = withKey(
        prev,
        pair[0],
        Object.keys(bucket).length ? bucket : undefined
      );
    }
    recordBuckets.set(next, buckets);
  }
  return Object.freeze(next);
}
export function docOf(
  roots: Readonly<Record<RootId, Tree>>,
  raw?: Readonly<Record<string, unknown>>
): Doc {
  const prev = raw && recordBuckets.get(raw);
  const records = prev ? raw : deepFreeze({ ...raw });
  if (!prev) indexedRecords(records);
  return Object.freeze({ roots: Object.freeze(roots), records });
}
export function fromJSON(json: DocumentJSON): Doc {
  const load = (children: readonly NodeJSON[]): Tree =>
    treeOf(children.map(adopt));
  const roots: Record<RootId, Tree> = { [MAIN]: load(json.children) };
  for (const [id, children] of Object.entries(json.roots ?? {})) {
    if (!isName(id)) rangeError(`Bad root name "${id as string}"`);
    roots[id] = load(children);
  }
  return docOf(roots, json.records);
}
/** A document for a room or a file, with every id written out. */
export function toJSON({ roots, records }: Doc): DocumentJSON {
  const write = (node: NodeJSON): NodeJSON => {
    if (isText(node)) return node;
    const head = headOf(node) as ElementJSON;
    const { children } = node;
    return children ? { ...head, children: children.map(write) } : head;
  };
  const { [MAIN]: main, ...rest } = Object.fromEntries(
    Object.entries(roots).map(([id, tree]) => [id, toArray(tree).map(write)])
  );
  return {
    children: must(main),
    ...(Object.keys(rest).length > 0 && { roots: rest }),
    ...(Object.keys(records).length > 0 && { records }),
  };
}
function pathTo(root: Tree, pos: Pos): readonly Frame[] {
  if (!isInt(pos, 0, root.size)) {
    rangeError(`Position ${pos} is outside [0, ${root.size}]`);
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
  if (to <= 0 || from >= size) return;
  if (from <= 0 && to >= size) out.push(piece);
  else if (isText(piece as NodeJSON)) {
    out.push(cutText(piece as TextJSON, Math.max(from, 0), to));
  } else {
    const node = piece as ElementJSON;
    if (from <= 0) out.push({ open: headOf(node) });
    sliceTree(contentOf(node), from - 1, to - 1, out);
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
  eachChild(tree, from, to, (node, start) =>
    slicePiece(node, from - start, to - start, out)
  );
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
    slicePiece(piece, from - start, to - start, out);
    start += pieceSize(piece);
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
  /** With `separate`, a text does not join the one before it. */
  piece(piece: Piece, separate = false): void {
    if (isOpen(piece)) {
      this.#stack.push({ head: piece.open, items: this.#items });
      this.#items = [];
    } else if (isClose(piece)) {
      const outer = this.#stack.pop();
      if (!outer) unbalanced();
      const content = treeOf(this.settle?.(this.#items) ?? this.#items);
      this.#items = outer.items;
      this.#items.push(element(outer.head, content));
    } else if (separate || !isText(piece)) this.#items.push(piece);
    else if (piece.text) addPieces(this.#items, [piece]);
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
