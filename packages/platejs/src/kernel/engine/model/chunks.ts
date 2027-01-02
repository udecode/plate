import { must } from './loom-helpers';

/**
 * How a long text is cut into chunks, as a tree of their sizes. Text that comes from an edit takes the chunks of the text
 * it came from, so a checksum reads again only the chunks that the edit touched.
 */
export interface Chunks {
  readonly size: number;
  readonly height: number;
  /** None for a single chunk. */
  readonly items: readonly Chunks[];
  /** The checksum of its text, once it was read. */
  sum: Run | null;
}
/** The sum of a run of siblings or characters, and how far it moves what stands before it. */
export type Run = readonly [
  low: number,
  high: number,
  lowShift: number,
  highShift: number,
];
interface Text {
  readonly text: string;
}
/** Text up to this size is one chunk. */
export const CHUNK = 256;
const WIDTH = 32;
const CHUNKS = Symbol('chunks');

const chunk = (size: number): Chunks => ({
  size,
  height: 0,
  items: [],
  sum: null,
});
const page = (items: readonly Chunks[]): Chunks => ({
  size: items.reduce((size, item) => size + item.size, 0),
  height: must(items[0]).height + 1,
  items,
  sum: null,
});
const pack = (items: readonly Chunks[]): readonly Chunks[] => {
  if (items.length <= WIDTH) return [page(items)];
  const half = items.length >> 1;
  return [page(items.slice(0, half)), page(items.slice(half))];
};
const top = (items: readonly Chunks[]): Chunks => {
  let root = items.length > 1 ? page(items) : must(items[0]);
  while (root.items.length === 1) root = must(root.items[0]);
  return root;
};
function split(size: number): Chunks {
  let level = Array.from({ length: Math.ceil(size / CHUNK) }, (_, i) =>
    chunk(Math.min(CHUNK, size - i * CHUNK))
  );
  while (level.length > 1) {
    level = Array.from({ length: Math.ceil(level.length / WIDTH) }, (_, i) =>
      page(level.slice(i * WIDTH, (i + 1) * WIDTH))
    );
  }
  return must(level[0]);
}
function cut(chunks: Chunks, from: number, to: number): Chunks {
  if (from <= 0 && to >= chunks.size) return chunks;
  if (!chunks.height) {
    return chunk(Math.min(to, chunks.size) - Math.max(from, 0));
  }
  const kept: Chunks[] = [];
  let at = 0;
  for (const item of chunks.items) {
    const end = at + item.size;
    if (at < to && end > from) kept.push(cut(item, from - at, to - at));
    at = end;
  }
  return page(kept);
}
/** One or two trees as high as the higher one. Small chunks that meet become one. */
function joined(a: Chunks, b: Chunks): readonly Chunks[] {
  if (!a.height && !b.height) {
    return a.size + b.size > CHUNK ? [a, b] : [chunk(a.size + b.size)];
  }
  const isLeft = a.height >= b.height;
  const isRight = b.height >= a.height;
  return pack([
    ...(isLeft ? a.items.slice(0, -1) : []),
    ...joined(
      isLeft ? must(a.items.at(-1)) : a,
      isRight ? must(b.items[0]) : b
    ),
    ...(isRight ? b.items.slice(1) : []),
  ]);
}
export const chunksOf = (node: Text): Chunks =>
  (node as { [CHUNKS]?: Chunks })[CHUNKS] ?? split(node.text.length);
/** Only a long text keeps its chunks. */
const sealed = <T extends Text>(node: T, chunks: () => Chunks): Readonly<T> =>
  Object.freeze(
    node.text.length > CHUNK
      ? Object.defineProperty(node, CHUNKS, { value: chunks() })
      : node
  );
export function ownText<T extends Text>(node: T): Readonly<T> {
  if (node.text.length <= CHUNK || CHUNKS in node) return Object.freeze(node);
  const own = Object.isExtensible(node) ? node : { ...node };
  return sealed(own, () => split(own.text.length));
}
/** `node` from `from` to `to`. */
export const cutText = <T extends Text>(node: T, from: number, to: number): T =>
  sealed({ ...node, text: node.text.slice(from, to) }, () =>
    top([cut(chunksOf(node), from, to)])
  );
/** `a` with the text of `b` after its own. */
export const joinText = <T extends Text>(a: T, b: Text): T =>
  sealed({ ...a, text: a.text + b.text }, () =>
    a.text && b.text
      ? top(joined(chunksOf(a), chunksOf(b)))
      : chunksOf(a.text ? a : b)
  );
