import {
  type Change,
  type Doc,
  ends,
  type NodeKey,
  span,
  type Step,
} from '../core';

/** A sibling block and the position it starts at. */
export interface PlacedBlock {
  readonly key: NodeKey;
  readonly pos: number;
}

/** The node at a path with its live key, or null when nothing there has a key. */
export function placedAt(
  doc: Doc,
  path: readonly number[],
  root: string | undefined
): PlacedBlock | null {
  const at = doc.point(path, 0, root);
  if (!at) return null;
  // The nodes around a place come before the one that starts there.
  for (const [key, { pos }] of doc.nodes(span(at.pos, at.pos + 1, root))) {
    if (pos === at.pos) return { key, pos };
  }
  return null;
}

/** What a step cuts out and how much it puts there, counted in the document before the step. */
type Splice = readonly [from: number, to: number, size: number];

function splicesOf(
  step: Step,
  back: Step | undefined,
  root: string | undefined
): readonly Splice[] {
  if (step.kind === 'split' || step.kind === 'join') {
    const { at, depth } = step;
    if (at.root !== root) return [];
    return step.kind === 'split'
      ? [[at.pos, at.pos, 2 * depth]]
      : [[at.pos - depth, at.pos + depth, 0]];
  }
  if (!('range' in step)) return [];
  const { from, root: own, to } = ends(step.range);
  if (own !== root) return [];
  switch (step.kind) {
    case 'replace': {
      // Fitting can change what goes in, so the inverse has the real size.
      const end = back && 'range' in back ? ends(back.range).to : to;
      return [[from, to, end - from]];
    }
    case 'wrap': {
      return [
        [from, from, 1],
        [to, to, 1],
      ];
    }
    case 'unwrap': {
      return [
        [from, from + 1, 0],
        [to - 1, to, 0],
      ];
    }
    default: {
      return [];
    }
  }
}

/** The blocks that a change picked up and put elsewhere, and the ones that it cut out and may have put back. */
export interface Handled {
  readonly cut: ReadonlySet<NodeKey>;
  readonly moved: ReadonlySet<NodeKey>;
}

/** Follows blocks through the steps of a change. Steps count positions in the document that each was made in. */
export function handledBy(
  { inverse, steps }: Change,
  blocks: readonly PlacedBlock[],
  root: string | undefined
): Handled {
  const cut = new Set<NodeKey>();
  const moved = new Set<NodeKey>();
  const places = new Map(blocks.map(({ key, pos }) => [key, pos]));
  for (const [i, step] of steps.entries()) {
    if (step.kind === 'move') {
      const { from, root: own, to } = ends(step.range);
      if (own !== root) continue;
      const width = to - from;
      const target = step.to.pos > from ? step.to.pos - width : step.to.pos;
      for (const [key, pos] of places) {
        if (pos >= from && pos < to) {
          moved.add(key);
          places.set(key, target + pos - from);
        } else {
          const rest = pos >= to ? pos - width : pos;
          places.set(key, rest >= target ? rest + width : rest);
        }
      }
      continue;
    }
    // The last splice goes first, so that the others still count from before the step.
    for (const [from, to, size] of [
      ...splicesOf(step, inverse.at(-1 - i), root),
    ].reverse()) {
      for (const [key, pos] of places) {
        if (pos >= to) places.set(key, pos + size - (to - from));
        else if (pos >= from) {
          cut.add(key);
          places.delete(key);
        }
      }
    }
  }
  return { cut, moved };
}

/** A longest rising run in a list of different numbers. */
function longestRise(values: readonly number[]): number[] {
  const previous: number[] = [];
  /** The index of the lowest value that ends a run of each length. */
  const tails: number[] = [];
  for (const [i, value] of values.entries()) {
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (values[tails[middle]] < value) low = middle + 1;
      else high = middle;
    }
    previous[i] = low > 0 ? tails[low - 1] : -1;
    tails[low] = i;
  }
  const out: number[] = [];
  for (let i = tails.at(-1) ?? -1; i >= 0; i = previous[i]) out.push(values[i]);
  return out;
}

/**
 * Tells which blocks moved from their old places alone, given in the new order. Anchored blocks stay, and as many of the
 * others as can stay between them. Null when anchored blocks changed their order.
 */
export function displaced(
  places: readonly number[],
  isAnchored: (place: number) => boolean
): ReadonlySet<number> | null {
  const moved = new Set(places);
  let low = -1;
  let between: number[] = [];
  const settle = (high: number) => {
    for (const place of longestRise(
      between.filter((each) => each > low && each < high)
    )) {
      moved.delete(place);
    }
    between = [];
  };
  for (const place of places) {
    if (!isAnchored(place)) {
      between.push(place);
      continue;
    }
    if (place < low) return null;
    settle(place);
    moved.delete(place);
    low = place;
  }
  settle(Number.POSITIVE_INFINITY);
  return moved;
}
