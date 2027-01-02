// Edits at several ranges. Each edit is one transaction that goes from the last range to the first, so no edit moves a
// place that a later one needs.
import type {
  EditorState,
  NodeJSON,
  Point,
  Selection,
  Slice,
  Span,
  Transaction,
} from '../../model';
import { firstNot } from '../../model/search';
import { isTextblock, sliceOf, textblockAt, widthOf } from '../../model/slice';
import type { InputIntent, MountedView } from '../../view/types';
import { DEL, fresh, required } from './edit';
import type { View } from './index';

/** The type of clipboard data that holds what each range copied, as the data that it would have on its own. */
export const PARTS = 'application/x-platejs-ranges';

type Many = Extract<Selection, { kind: 'multi-range' }>;
/** A range in order, with the place in the list it came from. */
interface Job {
  from: number;
  to: number;
  isMain: boolean;
}
/** Jobs in order, with those that overlap as one, and those that touch when `isOne` says so. */
function joined(jobs: Job[], isOne: (last: Job, next: Job) => boolean): Job[] {
  const all: Job[] = [];
  for (const job of jobs.sort((a, b) => a.from - b.from || a.to - b.to)) {
    const last = all.at(-1);
    if (
      last &&
      (job.from < last.to || (job.from === last.to && isOne(last, job)))
    ) {
      last.to = Math.max(last.to, job.to);
      last.isMain ||= job.isMain;
    } else all.push({ ...job });
  }
  return all;
}
/** Another place in the root of a point. */
const point = (near: Point, pos: number, assoc: -1 | 1 = 1): Point => ({
  ...near,
  pos,
  assoc,
});
const edges = ({ anchor, focus }: Span) =>
  [Math.min(anchor.pos, focus.pos), Math.max(anchor.pos, focus.pos)] as const;
const isCaret = ({ anchor, focus }: Span) => anchor.pos === focus.pos;
const rangeOf = ({ from, to }: Job, near: Point): Span => ({
  anchor: point(near, from),
  focus: point(near, to, from === to ? 1 : -1),
});
export const many = ({ selection }: Pick<EditorState, 'selection'>) =>
  selection?.kind === 'multi-range' ? selection : null;

/**
 * Ranges in order, with those that overlap as one. A caret at the edge of a range is part of it, but two ranges that
 * only touch stay two. The one that was primary, or took it in, is primary. A single one is a plain selection.
 */
export function normalize(ranges: readonly Span[], primary: number): Selection {
  const main = ranges[primary] ?? ranges[0];
  if (!main) throw new RangeError('No ranges');
  const near = main.anchor;
  const merged: Array<{ range: Span; isMain: boolean }> = [];
  const all = ranges
    .filter((range) =>
      [range.anchor, range.focus].every(({ root }) => root === near.root)
    )
    .map((range) => ({ range, isMain: range === main }))
    .sort((a, b) => {
      const [from, to] = edges(a.range);
      const [start, end] = edges(b.range);
      return from - start || to - end;
    });
  for (const next of all) {
    const last = merged.at(-1);
    const [from, to] = edges(next.range);
    const [start, end] = last ? edges(last.range) : [0, -1];
    const isOne =
      isCaret(next.range) || (last && isCaret(last.range))
        ? from <= end
        : from < end;
    if (!last || !isOne) {
      merged.push(next);
      continue;
    }
    const { anchor, focus } = next.isMain ? next.range : last.range;
    const low = point(near, start);
    const high = point(near, Math.max(end, to), -1);
    const isCaretStill = low.pos === high.pos;
    last.range = isCaretStill
      ? next.isMain
        ? next.range
        : last.range
      : anchor.pos > focus.pos
        ? { anchor: high, focus: low }
        : { anchor: low, focus: high };
    last.isMain ||= next.isMain;
  }
  const [only] = merged;
  if (only && merged.length === 1) return { kind: 'text', range: only.range };
  return {
    kind: 'multi-range',
    ranges: merged.map(({ range }) => range),
    primary: merged.findIndex(({ isMain }) => isMain),
  };
}

const segmenters = new Map<string, Intl.Segmenter>();
const segments = (granularity: 'grapheme' | 'word', text: string) => {
  let by = segmenters.get(granularity);
  if (!by) {
    by = new Intl.Segmenter(undefined, { granularity });
    segmenters.set(granularity, by);
  }
  return Array.from(by.segment(text), ({ index }) => index);
};
/** The text of a block, and where its characters and its words start once someone asked. */
interface Text {
  readonly text: string;
  readonly starts: { grapheme?: readonly number[]; word?: readonly number[] };
}
/** By the block itself, which an edit replaces. All carets in a block share what was read of it. */
const texts = new WeakMap<NodeJSON, Text>();
/** The text of a block by position. What is no text counts as a character that joins no other one. */
function textAt(state: EditorState, at: Point) {
  const block = textblockAt(state, at);
  if (!block) return null;
  const { start, end, node } = block;
  let read = texts.get(node);
  if (!read) {
    const textOf = (each: NodeJSON): string =>
      each.type === undefined
        ? each.text
        : `\uFFFC${
            widthOf(state, each) > 1
              ? `${each.children.map(textOf).join('')}\uFFFC`
              : ''
          }`;
    read = { text: node.children.map(textOf).join(''), starts: {} };
    texts.set(node, read);
  }
  return { start, end, ...read };
}
/** How far a step from a caret goes in its block. It is 0 at the edge of the block. */
function stepAt(state: EditorState, at: Point, isBack: boolean, by = '') {
  const block = textAt(state, at);
  if (!block) return 0;
  const { start, starts, text } = block;
  const offset = at.pos - start;
  if (/Line|Block/.test(by)) return isBack ? -offset : text.length - offset;
  const isWord = by.includes('Word');
  const granularity = isWord ? 'word' : 'grapheme';
  starts[granularity] ??= segments(granularity, text);
  const all = starts[granularity];
  const next = (place: number) =>
    firstNot(all.length, (each) => (all[each] ?? place) < place);
  let i = isBack ? next(offset) - 1 : next(offset + 1);
  for (let from = offset; ; i += isBack ? -1 : 1) {
    const to = isBack ? Math.max(all[i] ?? 0, 0) : (all[i] ?? text.length);
    const passed = text.slice(Math.min(from, to), Math.max(from, to));
    // The spaces before a word go with it.
    if (!isWord || !passed || /\S/.test(passed)) return to - offset;
    from = to;
  }
}

/**
 * The ranges that an edit replaces, in order. Deletions that touch are one. An empty one stands at the edge of a block,
 * which it joins with the next, so it stays.
 */
function jobsOf(
  state: EditorState,
  { ranges, primary }: Many,
  intent: InputIntent,
  at: Span | null
): Job[] {
  const main = ranges[primary];
  if (!main) return [];
  const isDeletion = intent.kind === 'delete';
  const [from, to] = edges(main);
  const [start, end] = at ? edges(at) : [from, to];
  const isBeside = start !== from || end !== to;
  const textOf = (low: number, high: number, near: Point) => {
    const block = textAt(state, near);
    return block && low >= block.start && high <= block.end
      ? block.text.slice(low - block.start, high - block.start)
      : null;
  };
  const old = isBeside ? textOf(start, end, main.anchor) : null;
  const jobs = ranges.map((range, i): Job => {
    const isMain = i === primary;
    const [low, high] = edges(range);
    if (isBeside) {
      const near = [low + start - from, high + end - to] as const;
      // A corrected word is replaced where the same word is, and nowhere else. A deletion takes what is there.
      const now = textOf(...near, range.anchor);
      return isMain || (isDeletion ? now !== null : now === old)
        ? { from: near[0], to: near[1], isMain }
        : { from: low, to: isDeletion ? low : high, isMain };
    }
    if (!isDeletion || low !== high) return { from: low, to: high, isMain };
    const by = stepAt(state, range.anchor, intent.backward, intent.by);
    return {
      from: Math.min(low, low + by),
      to: Math.max(low, low + by),
      isMain,
    };
  });
  return joined(
    jobs,
    (last, next) => isDeletion && last.from < last.to && next.from < next.to
  );
}

/** What each range gets of what is pasted: a block of its own when there is one for each, and all of it otherwise. */
function share(state: EditorState, { value }: Slice, count: number) {
  const { children } = value;
  const isShared =
    count === children.length &&
    children.every(
      ({ type }) => type !== undefined && isTextblock(state, type)
    );
  return isShared
    ? children.map((block) => sliceOf(block.children ?? []))
    : null;
}

/** Goes from the last job to the first, and leaves a caret where each one ends. One that edits nothing says false. */
function inEach(
  tx: Transaction,
  near: Point,
  jobs: readonly Job[],
  edit: (range: Span, i: number) => boolean
) {
  const done: Array<{ caret: Point; by: number }> = [];
  let size = tx.state.doc.size(near.root);
  for (let i = jobs.length - 1; i >= 0; i -= 1) {
    const range = rangeOf(required(jobs[i]), near);
    const isDone = edit(range, i);
    const { doc, selection } = tx.state;
    const now = doc.size(near.root);
    const caret =
      isDone && selection?.kind === 'text'
        ? selection.range.focus
        : range.anchor;
    done.push({ caret, by: now - size });
    size = now;
  }
  // Each caret moves by what the edits before it added.
  let moved = 0;
  const carets = done.reverse().map(({ caret, by }): Span => {
    const to = { ...caret, pos: Math.min(size, caret.pos + moved) };
    moved += by;
    return { anchor: to, focus: to };
  });
  const main = jobs.findIndex(({ isMain }) => isMain);
  tx.step({ kind: 'selection', value: normalize(carets, main) });
}
/** Makes an edit at every range, in one transaction. */
export function applyMulti(
  tx: Transaction,
  asked: InputIntent,
  at: Span | null,
  put: (intent: InputIntent, range: Span) => void
) {
  const all = many(tx.state);
  const near = all?.ranges[0]?.anchor;
  if (!all || !near) return;
  const intent =
    asked.kind === 'paste' ? { ...asked, slice: fresh(asked.slice) } : asked;
  const { storedMarks } = tx.state;
  const jobs = jobsOf(tx.state, all, intent, at);
  const parts =
    intent.kind !== 'paste'
      ? null
      : intent.parts?.length === jobs.length
        ? intent.parts
        : share(tx.state, intent.slice, jobs.length);
  inEach(tx, near, jobs, (range, i) => {
    const slice = parts?.[i];
    if (slice === null && isCaret(range)) return false;
    if (Object.keys(storedMarks).length) tx.marks(storedMarks);
    put(
      slice ? { kind: 'paste', slice } : slice === null ? DEL : intent,
      range
    );
    return true;
  });
}

/** What the ranges copy as one: a block for each, which reads well where nothing knows of ranges. */
function joinOf(
  state: EditorState,
  ranges: readonly Span[],
  slices: ReadonlyArray<Slice | null>
): Slice {
  const children = ranges.flatMap((range, i): readonly NodeJSON[] => {
    const value = slices[i]?.value;
    if (!value) return [];
    const block = textblockAt(state, range.anchor);
    const isInline = value.children.every(
      ({ type }) => type === undefined || state.schema.nodes[type]?.inline
    );
    if (!isInline || !block) return value.children;
    const { id: _, ...node } = block.node;
    return [{ ...node, children: value.children }];
  });
  return sliceOf(children);
}

type Data = ReadonlyMap<string, string>;
/**
 * Copies or cuts what each range gives: all of it as one, and each range on its own, in the way of a single range. False
 * leaves the event to the view, which is when there are carets only.
 */
export function takeMany(mounted: MountedView, event: ClipboardEvent) {
  // Only the kernel makes a view.
  const view = mounted as View;
  const { hooks, renderer, state, transfers } = view;
  const { transfer } = hooks;
  const all = many(state);
  const near = all?.ranges[0]?.anchor;
  if (!transfer || !near || all.ranges.every(isCaret)) return false;
  const op = event.type === 'cut' ? 'cut' : 'copy';
  // A cut leaves one caret where ranges touch, so what they give is one part as well.
  const jobs = joined(
    all.ranges.map((range, i) => {
      const [from, to] = edges(
        isCaret(range) ? range : renderer.expandAtomic(range)
      );
      return { from, to, isMain: i === all.primary };
    }),
    (last, next) =>
      op === 'cut' || last.from === last.to || next.from === next.to
  );
  const ranges = jobs.map((job) => rangeOf(job, near));
  const taken = ranges.map((range) =>
    isCaret(range) ? undefined : transfers.take(range, op)
  );
  const slices = taken.map((each) => (each?.parts.length ? each.slice : null));
  const [only = null] = slices;
  // One that may not be taken keeps all of them.
  if (taken.includes(null) || !slices.some(Boolean)) return true;
  const parts = slices.map(
    (slice) => slice && [...transfer.encode(slice, op).data]
  );
  // The last one encoded is the one that the host remembers.
  const isOne = only && !jobs[1];
  const whole = transfer.encode(
    isOne ? only : joinOf(state, ranges, slices),
    op
  );
  const data = isOne
    ? whole.data
    : new Map([...whole.data, [PARTS, JSON.stringify(parts)]]);
  const cut = () =>
    view.change((tx) =>
      inEach(tx, near, jobs, (_, i) => {
        const { doc } = tx.state;
        transfers.cut(tx, taken[i]?.parts ?? []);
        return tx.state.doc !== doc;
      })
    );
  transfers.publish(event, event.clipboardData, op, { ...whole, data }, () => {
    if (op === 'cut') cut();
  });
  return true;
}
/** What each range copied, or null when the data has not come from several, or a part of it cannot be read. */
export function partsOf(
  data: string,
  decode: (data: Data) => Slice | null
): ReadonlyArray<Slice | null> | null {
  try {
    const parts: unknown = JSON.parse(data || 'null');
    if (!Array.isArray(parts)) return null;
    return parts.map((part) => {
      const slice = part && decode(new Map(part));
      if (part && !slice) throw new TypeError(PARTS);
      return slice && fresh(slice);
    });
  } catch {
    return null;
  }
}

/** Adds a range, which becomes primary. A caret where one already is takes that one away. */
export function addRange(state: EditorState, range: Span): Selection {
  const { selection } = state;
  const ranges =
    selection?.kind === 'multi-range'
      ? selection.ranges
      : selection?.kind === 'text'
        ? [selection.range]
        : [];
  if (isCaret(range) && ranges.length > 1) {
    const rest = ranges.filter(
      (each) => !isCaret(each) || each.anchor.pos !== range.anchor.pos
    );
    if (rest.length < ranges.length) {
      const primary = many(state)?.primary ?? 0;
      return normalize(rest, Math.min(primary, rest.length - 1));
    }
  }
  return normalize([...ranges, range], ranges.length);
}
/** Moves every caret by a character. */
export function moveAll(
  state: EditorState,
  { ranges, primary }: Many,
  isBack: boolean,
  isExtending: boolean
): Selection {
  const { doc } = state;
  const moved = ranges.map((range): Span => {
    const [low, high] = edges(range);
    const { anchor, focus } = range;
    if (!isExtending && low !== high) {
      const to = point(focus, isBack ? low : high, isBack ? 1 : -1);
      return { anchor: to, focus: to };
    }
    let pos = focus.pos + stepAt(state, focus, isBack);
    // From the edge of a block the caret goes to the next text.
    while (pos === focus.pos || !textblockAt(state, point(focus, pos))) {
      pos += isBack ? -1 : 1;
      if (pos < 0 || pos > doc.size(focus.root)) return range;
    }
    const to = point(focus, pos, isBack ? 1 : -1);
    return { anchor: isExtending ? anchor : to, focus: to };
  });
  return normalize(moved, primary);
}
