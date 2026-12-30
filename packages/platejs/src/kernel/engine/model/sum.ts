import { type Chunks, type Run, CHUNK, chunksOf } from './chunks';
import type { Core } from './core';
import { type Part, type Proposal, isOn } from './dependencies';
import { must } from './loom-helpers';
import {
  type Leaf,
  type NodeJSON,
  type Props,
  type Tree,
  isContainer,
  keptContent,
} from './tree';

/**
 * A checksum of a document in two lanes, about 56 bits as sent. It covers every property, text, order, nesting and leaf
 * border, and every edit that a pending suggestion holds. It does not depend on how a tree is cut into pages. Pages do
 * not change, so each is read once and an edit costs its own path. It has no key: it finds copies that drifted apart,
 * not an attacker.
 */
type Lanes = readonly [number, number];
/** The prime 2^31 - 1. */
const PRIME = 0x7f_ff_ff_ff;
const BASES: Lanes = [1_812_433_253 % PRIME, 1_664_525_671];
const mod = (value: number): number => {
  const high = Math.floor(value / 0x80_00_00_00);
  const folded = value - high * 0x80_00_00_00 + high;
  return folded >= PRIME ? folded - PRIME : folded;
};
/** `a * b` modulo the prime. Halves of `b` keep each product exact. */
const times = (a: number, b: number): number =>
  mod(mod(a * (b >>> 16)) * 65_536 + a * (b & 0xff_ff));
const add = (a: Lanes, b: Lanes): Lanes => [mod(a[0] + b[0]), mod(a[1] + b[1])];
/** Above any character, and small enough that a step stays exact without halves. */
const TEXT_BASES: Lanes = [1_000_003, 786_433];
/** Characters read so far. */
let read = 0;
/** The sum of a joined text follows from the sums of its parts, wherever it is cut. */
function textSum(text: string, seed: number): Lanes {
  read += text.length;
  let [low, high] = [seed, seed];
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i) + 1;
    low = mod(low * TEXT_BASES[0] + code);
    high = mod(high * TEXT_BASES[1] + code);
  }
  return [low, high];
}
const EMPTY: Run = [0, 0, 1, 1];
const joined = (a: Run, b: Run): Run => [
  mod(times(a[0], b[2]) + b[0]),
  mod(times(a[1], b[3]) + b[1]),
  times(a[2], b[2]),
  times(a[3], b[3]),
];
const shifts: Lanes[] = [[1, 1]];
function shiftOf(size: number): Lanes {
  for (let last = shifts.at(-1); last && shifts.length <= size;) {
    last = [mod(last[0] * TEXT_BASES[0]), mod(last[1] * TEXT_BASES[1])];
    shifts.push(last);
  }
  return must(shifts[size]);
}
function chunkSum(chunks: Chunks, text: string, at: number): Run {
  if (chunks.sum) return chunks.sum;
  let sum = EMPTY;
  if (chunks.height) {
    let start = at;
    for (const item of chunks.items) {
      sum = joined(sum, chunkSum(item, text, start));
      start += item.size;
    }
  } else {
    const shift = shiftOf(chunks.size);
    const [low, high] = textSum(text.slice(at, at + chunks.size), 1);
    sum = [mod(low + PRIME - shift[0]), mod(high + PRIME - shift[1]), ...shift];
  }
  chunks.sum = sum;
  return sum;
}
/** `textSum(node.text, 1)`, from the chunks that are already read. */
function longSum(node: { readonly text: string }): Lanes {
  const [low, high] = joined(
    [1, 1, 1, 1],
    chunkSum(chunksOf(node), node.text, 0)
  );
  return [low, high];
}
/** Mixes numbers into one pair, by place. */
function mixed(...parts: readonly number[]): Lanes {
  let [a, b] = [parts.length, 7];
  for (const part of parts) {
    a = mod(times(a, BASES[0]) + part);
    b = mod(times(b, BASES[1]) + part);
  }
  const [c, d] = [
    Math.imul(a ^ (a >>> 15), 0x2c_1b_3c_6d),
    Math.imul(b ^ (b >>> 15), 0x29_7a_2d_39),
  ];
  return [((c ^ (d >>> 12)) >>> 0) % PRIME, ((d ^ (c >>> 13)) >>> 0) % PRIME];
}
/** Values that took a while. */
const objects = new WeakMap<object, Lanes>();
const HEAVY = 256;
function valueSum(value: unknown): Lanes {
  if (typeof value === 'string') return textSum(value, 1);
  if (typeof value !== 'object' || value === null) {
    return textSum(String(value), 2);
  }
  let sum = objects.get(value);
  if (!sum) {
    const start = read;
    sum = Array.isArray(value)
      ? value.reduce<Lanes>(
          (all, item, i) => mixed(...all, ...valueSum(item), i),
          [3, 3]
        )
      : mixed(...propsSum(value as Props), 4);
    if (read - start > HEAVY) objects.set(value, sum);
  }
  return sum;
}
/** The order of properties does not count, and one without a value is not there. */
function propsSum(props: Props): Lanes {
  let sum: Lanes = [0, 0];
  for (const [name, value] of Object.entries(props)) {
    if (name === 'children' || value === undefined) continue;
    const own =
      name === 'text' && typeof value === 'string' && value.length > CHUNK
        ? longSum(props as { readonly text: string })
        : valueSum(value);
    sum = add(sum, mixed(...textSum(name, 5), ...own));
  }
  return sum;
}

const nodeRun = (sum: Run, [low, high]: Lanes): Run =>
  joined(sum, [low, high, ...BASES]);
function nodeSum(node: NodeJSON): Lanes {
  const head = propsSum(node);
  if (!isContainer(node)) return mixed(...head, 1);
  const kept = keptContent(node);
  const content = kept
    ? treeSum(kept)
    : (node.children ?? []).reduce(
        (sum, child) => nodeRun(sum, nodeSum(child)),
        EMPTY
      );
  return mixed(...head, ...content);
}
function treeSum(tree: Tree): Run {
  if (tree.sum) return tree.sum;
  let sum = EMPTY;
  if (tree.height) {
    for (const item of tree.items) sum = joined(sum, treeSum(item as Tree));
  } else {
    const page = tree as Leaf;
    page.sums ??= page.items.flatMap(() => [Number.NaN, Number.NaN]);
    const { sums } = page;
    for (const [i, item] of page.items.entries()) {
      const low = must(sums[i * 2]);
      const own: Lanes = Number.isNaN(low)
        ? nodeSum(item)
        : [low, must(sums[i * 2 + 1])];
      [sums[i * 2], sums[i * 2 + 1]] = own;
      sum = nodeRun(sum, own);
    }
  }
  tree.sum = sum;
  return sum;
}
const records = new WeakMap<object, Lanes>();
const proposals = new WeakMap<object, Lanes>();
const states = new WeakMap<Proposal, Lanes>();
const parts = new WeakMap<Part, Lanes>();
const memo = <K extends object>(
  map: WeakMap<K, Lanes>,
  key: K,
  make: () => Lanes
): Lanes => {
  const known = map.get(key);
  if (known) return known;
  const sum = make();
  map.set(key, sum);
  return sum;
};
export type Sum = string;
/** The checksum as fourteen hexadecimal digits. */
export function sumOf({
  doc,
  ops,
  proposals: all,
}: Pick<Core, 'doc' | 'ops' | 'proposals'>): Sum {
  let sum = memo(records, doc.records, () => propsSum(doc.records));
  for (const [name, tree] of Object.entries(doc.roots)) {
    sum = add(sum, mixed(...textSum(name, 6), ...treeSum(tree)));
  }
  sum = add(
    sum,
    memo(proposals, all, () => {
      let open: Lanes = [0, 0];
      for (const each of all) {
        if (each.status !== 'pending') continue;
        // A checkpoint forgets what was taken back, so that cannot count before it either.
        const make = (): Lanes => {
          let held: Lanes = [0, 0];
          for (const part of each.parts) {
            if (isOn({ ops }, part)) {
              held = add(
                held,
                memo(parts, part, () =>
                  mixed(...textSum(part.by, 7), ...textSum(each.id, 8))
                )
              );
            }
          }
          return held;
        };
        open = add(open, memo(states, each, make));
      }
      return open;
    })
  );
  return sum
    .map((lane) => (lane & 0xf_ff_ff_ff).toString(16).padStart(7, '0'))
    .join('');
}
export const SUM_BYTES = 7;
export const sumBytes = (sum: Sum): Uint8Array =>
  Uint8Array.from({ length: SUM_BYTES }, (_, i) =>
    Number.parseInt(sum.slice(i * 2, i * 2 + 2), 16)
  );
export const sumFrom = (bytes: Uint8Array): Sum =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
