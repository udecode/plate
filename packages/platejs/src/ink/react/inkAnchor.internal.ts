import { inkAdd, inkCanRemoveMark, inkReanchor, inkRemove } from '..';
import { roundSample } from '../lib/inkCodec.internal';
import {
  averageHeight,
  boundsOf,
  densify,
  distance,
  distanceToRect,
  distanceToSegment,
  type InkRect,
  type InkXY,
  isInside,
  mapSamples,
  pathLength,
  rectOf,
  segmentGap,
  shifted,
  strokeEnters,
  unionOf,
} from '../lib/inkGeometry.internal';
import { inkWords, lineOf, lineStart } from '../lib/inkText.internal';
import type {
  InkBox,
  InkMargin,
  InkMarkInput,
  InkRun,
  InkSample,
} from '../types';
import {
  findPageBlock,
  frameOf,
  type InkHost,
  type InkMeasured,
  type InkPageBlock,
  measureBlock,
  pageBlocks,
  placeBox,
  readWords,
  runBox,
  runsOf,
  shownBox,
} from './inkPage.internal';
import { type InkPlaced, isShown, strokesOf } from './inkPaint.internal';

/** What a stroke is tied to. `flash` holds the boxes of what it marks, and `isLoop` says that it goes around them. */
type InkAnchored = Readonly<{
  flash: readonly InkBox[];
  input: InkMarkInput;
  isLoop: boolean;
}>;
const UNDERLINE_REACH = 22;
const MARGIN_REACH = 160;
const MARGIN_SLACK = 24;
const loopOf = (
  points: readonly InkXY[],
  lineHeight: number,
  isClosed: boolean
): readonly InkXY[] | null => {
  const last = points.length - 1;
  if (last < 3 || lineHeight <= 0) return null;
  const count = Math.min(points.length, 48);
  const thin = Array.from(
    { length: count },
    (_, index) => points[Math.round((index * last) / (count - 1))]
  );
  const areaOf = (
    part: readonly InkXY[],
    gap: number,
    length: number,
    isCrossed = false
  ) => {
    const { height, width } = boundsOf([part]);
    const across = Math.hypot(width, height);
    const twice = part.reduce((sum, [x, y], index) => {
      const [nextX, nextY] = part[(index + 1) % part.length];
      return sum + x * nextY - nextX * y;
    }, 0);
    const area = Math.abs(twice) / 2;
    const comesBack =
      isCrossed ||
      (distance(part[0], part.at(-1) ?? part[0]) <= gap * across &&
        pathLength(part) >= length * across);
    return comesBack &&
      height >= 0.45 * lineHeight &&
      width >= 0.5 * lineHeight &&
      area >= 0.2 * width * height
      ? area
      : 0;
  };
  if (areaOf(thin, isClosed ? 0.45 : 0.55, isClosed ? 1.95 : 0) > 0) {
    return thin;
  }
  let best: readonly InkXY[] | null = null;
  let most = 0;
  for (let from = 0; from <= count - 4; from += 1) {
    for (let to = from + 3; to < count; to += 1) {
      const part = thin.slice(from, to + 1);
      const isCrossed =
        segmentGap(thin[from], thin[from + 1], thin[to - 1], thin[to]) === 0;
      const area = areaOf(part, 0.45, 2, isCrossed);
      if (area > most) [best, most] = [part, area];
    }
  }
  return best;
};
const runsInLoop = (live: InkMeasured, loop: readonly InkXY[]) => {
  const runs = inkWords(live.text)
    .flatMap((word) => runsOf(live, word))
    .filter((run) => {
      const { height, left, top, width } = runBox(live, run);
      return isInside(loop, [left + width / 2, top + height / 2]);
    });
  const isWord = ({ end, start }: InkRun) =>
    !/^[\u2014\u2013/]$/u.test(live.text.slice(start, end));
  // A loop that also goes around the dash beside its words does not mean the dash.
  return runs.slice(
    Math.max(0, runs.findIndex(isWord)),
    runs.findLastIndex(isWord) + 1
  );
};
const touchedRuns = (
  live: InkMeasured,
  points: readonly InkXY[],
  radius: number
): InkRun[] =>
  inkWords(live.text).flatMap((word) => {
    const runs = runsOf(live, word);
    return runs.some((run) => strokeEnters(points, radius, runBox(live, run)))
      ? runs
      : [];
  });
const runsUnder = (
  live: InkMeasured,
  points: readonly InkXY[],
  radius: number
): Readonly<{ isLoop: boolean; runs: readonly InkRun[] }> => {
  const { box, direction, lines, text } = live;
  const lineHeight = averageHeight(lines);
  const loop = loopOf(points, lineHeight, false);
  const inLoop = loop ? runsInLoop(live, loop) : [];
  if (inLoop.length > 0) return { isLoop: true, runs: inLoop };
  const marks = (runs: readonly InkRun[]) => ({ isLoop: false, runs });
  const touched = touchedRuns(live, points, radius);
  const { height, left, top, width } = boundsOf([points]);
  const isFlat = height < Math.max(16, 0.75 * lineHeight) && width > 2 * height;
  const spanned = (index: number) => {
    const middle = box.top + lines[index].top + lines[index].height / 2;
    const level = points.map(([x]): InkXY => [x, middle]);
    return touchedRuns(live, level, radius).filter(
      ({ start }) => lineOf(lines, start) === index
    );
  };
  if (touched.length > 0) {
    const [index, ...others] = new Set(
      touched.map(({ start }) => lineOf(lines, start))
    );
    const isLow =
      top + height / 2 >=
      box.top + lines[index].top + 0.6 * lines[index].height;
    const all = isFlat && isLow && others.length === 0 ? spanned(index) : [];
    return marks(all.length > touched.length ? all : touched);
  }
  const above = lines.findLastIndex((line) => {
    const under = top - box.top - line.top;
    return (
      under > 0 && under <= line.height + Math.min(UNDERLINE_REACH, line.height)
    );
  });
  const runs = isFlat && above !== -1 ? spanned(above) : [];
  if (runs.length > 0) return marks(runs);
  const index = lines.findIndex((line) =>
    strokeEnters(points, radius, shifted(rectOf(line), box.left, box.top))
  );
  if (index === -1) return marks([]);
  const start = lineStart(lines, index);
  const middle = left + width / 2 - box.left;
  let offset = start;
  for (const [from, to] of inkWords(text)) {
    if (from < start || from >= lines[index].end) continue;
    const end = Math.min(to, lines[index].end);
    const word = live.measure(from, end);
    const center = word ? word.left + word.width / 2 : middle;
    if (direction === 'rtl' ? center > middle : center < middle) offset = end;
  }
  const place = placeBox(live, offset);
  return marks(
    place
      ? [{ end: offset, left: place.left, start: offset, width: place.width }]
      : []
  );
};
const marginOf = (
  { box }: InkMeasured,
  stroke: InkRect
): InkMargin | undefined =>
  stroke.right <= box.left
    ? { reach: box.left - stroke.left, side: 'left' }
    : stroke.left >= box.left + box.width
      ? { reach: stroke.right - box.left - box.width, side: 'right' }
      : undefined;
export type InkAnchorEntry = Readonly<{
  block: InkPageBlock;
  live: InkMeasured;
}>;
type Captured = InkAnchorEntry & Readonly<{ runs: readonly InkRun[] }>;
const flashOf = ({ live, runs }: Captured): readonly InkBox[] => {
  const words = runs.filter(({ end, start }) => end > start);
  if (runs.length === 0) return [live.box];
  return live.lines.flatMap((_, index) => {
    const boxes = words
      .filter(({ start }) => lineOf(live.lines, start) === index)
      .map((run) => runBox(live, run));
    return unionOf(boxes) ?? [];
  });
};
type Target = Readonly<{ block: InkPageBlock; shown: InkRect }>;
export const createInkAnchorer = (host: InkHost) => {
  const entries = new Map<string, InkAnchorEntry | null>();
  let targets: readonly Target[] | undefined;
  const readTargets = () => {
    const frame = frameOf(host.layer);
    return (targets ??= pageBlocks(host).flatMap((block) => {
      const shown = shownBox(host, block, frame);
      return shown ? [{ block, shown }] : [];
    }));
  };
  /** Measures a block, once. What is read stays as it was when the page changes later. */
  const enter = ({ id }: InkPageBlock): InkAnchorEntry | null => {
    const known = entries.get(id);
    if (known !== undefined) return known;
    const block = findPageBlock(host, id);
    const live = block && measureBlock(host, block, frameOf(host.layer));
    if (live) readWords(live);
    const entry = live && { block, live };
    entries.set(id, entry);
    return entry;
  };
  const enterAll = (found: ReadonlyArray<Pick<Target, 'block'>>) =>
    found.flatMap(({ block }) => enter(block) ?? []);
  const under = (points: readonly InkXY[], radius: number) =>
    readTargets().filter(({ shown }) => strokeEnters(points, radius, shown));
  const nearTo = (stroke: InkRect) =>
    readTargets()
      .filter(({ block }) => !block.isMedia)
      .map(({ block, shown }) => ({
        beside: Math.max(
          shown.left - stroke.right,
          stroke.left - shown.right,
          0
        ),
        block,
        center: Math.abs(shown.left + shown.right - stroke.left - stroke.right),
        gap: Math.max(shown.top - stroke.bottom, stroke.top - shown.bottom, 0),
        shown,
      }))
      .sort(
        (a, b) => a.gap - b.gap || a.beside - b.beside || a.center - b.center
      );
  /**
   * Ties a stroke to what it marks. Media that the pen went down on holds all
   * of a drawn stroke, which else is on text, the nearest if it touches none.
   * A moved stroke can also go to media, or find no place at all.
   */
  const anchor = (
    {
      at,
      brush,
      samples: drawn,
    }: Pick<InkMarkInput, 'at' | 'brush' | 'samples'>,
    {
      isDrawn = false,
      media,
    }: Readonly<{ isDrawn?: boolean; media?: InkPageBlock }> = {}
  ): InkAnchored | null => {
    // What is saved is rounded, and the words are read from what is saved.
    const samples = drawn.map(roundSample);
    const radius = brush.size / 2;
    const stroke = boundsOf([samples], radius);
    const tie = (
      captured: readonly Captured[],
      isLoop = false,
      margin?: InkMargin
    ): InkAnchored | null =>
      captured.length === 0
        ? null
        : {
            flash: captured.flatMap(flashOf),
            input: {
              at,
              blocks: captured.map(({ block, live, runs }) => {
                const { box, lines, text, voids } = live;
                return { ...box, block: block.id, lines, runs, text, voids };
              }),
              brush,
              direction: captured[0].live.direction,
              ...(margin && { margin }),
              samples,
            },
            isLoop,
          };
    const tieText = (texts: readonly InkAnchorEntry[]) => {
      if (texts.length === 1) {
        const { isLoop, runs } = runsUnder(texts[0].live, samples, radius);
        return tie([{ ...texts[0], runs }], isLoop);
      }
      const inLoop = texts.flatMap((entry): Captured[] => {
        const loop = loopOf(samples, averageHeight(entry.live.lines), true);
        const runs = loop ? runsInLoop(entry.live, loop) : [];
        return runs.length > 0 ? [{ ...entry, runs }] : [];
      });
      if (inLoop.length > 0) return tie(inLoop, true);
      const all = texts.map((entry) => ({
        ...entry,
        runs: runsUnder(entry.live, samples, radius).runs,
      }));
      const withWords = all.filter(({ runs }) =>
        runs.some(({ end, start }) => end > start)
      );
      return tie(withWords.length > 0 ? withWords : all);
    };
    const tieMargin = (first: InkAnchorEntry) => {
      const margin = marginOf(first.live, stroke);
      if (!margin) return null;
      const { left, width } = first.live.box;
      const beside = readTargets()
        .filter(
          ({ block, shown }) =>
            !block.isMedia &&
            shown.top <= stroke.bottom &&
            shown.bottom >= stroke.top &&
            shown.left < left + width &&
            shown.right > left
        )
        .sort((a, b) => a.shown.top - b.shown.top);
      const same = enterAll(beside).filter(
        ({ live }) => marginOf(live, stroke)?.side === margin.side
      );
      const blocks = same.includes(first) ? same : [first];
      return tie(
        blocks.map((entry) => ({ ...entry, runs: [] })),
        false,
        marginOf(blocks[0].live, stroke)
      );
    };
    const hits = media ? [] : under(samples, radius);
    const countIn = ({ shown }: Target) =>
      samples.filter((sample) => distanceToRect(sample, shown) === 0).length;
    const [most] = isDrawn
      ? []
      : hits.toSorted((a, b) => countIn(b) - countIn(a));
    const holder = media ?? (most?.block.isMedia ? most.block : null);
    if (samples.length === 0) return null;
    if (holder) {
      const entry = enter(holder);
      return entry && tie([{ ...entry, runs: [] }]);
    }
    const texts = enterAll(hits.filter(({ block }) => !block.isMedia));
    if (texts.length > 0) return tieText(texts);
    const near = nearTo(stroke);
    for (const { beside, block, shown } of near) {
      const below = stroke.top + radius - shown.bottom;
      if (below < 0 || below > UNDERLINE_REACH || beside > 0) continue;
      const tied = tieText(enterAll([{ block }]));
      if (tied?.input.blocks.some(({ runs }) => runs.length > 0)) return tied;
    }
    for (const { beside, block, gap } of near) {
      if (gap > MARGIN_SLACK || (!isDrawn && beside > MARGIN_REACH)) continue;
      const entry = enter(block);
      const tied = entry && tieMargin(entry);
      if (tied) return tied;
    }
    const entry = isDrawn && near.length > 0 ? enter(near[0].block) : null;
    return entry && (tieMargin(entry) ?? tieText([entry]));
  };
  return {
    anchor,
    enter,
    forget: () => {
      targets = undefined;
    },
    mediaAt: (at: InkXY): InkPageBlock | undefined =>
      readTargets().find(
        ({ block, shown }) => block.isMedia && distanceToRect(at, shown) === 0
      )?.block,
    nearTo,
    under,
  };
};
export type InkAnchorer = ReturnType<typeof createInkAnchorer>;

/** Ties marks to what is under them after a move, and returns the IDs that changed. With `isAll` it moves all of them or none. */
export const moveMarks = (
  host: InkHost,
  items: readonly InkPlaced[],
  move: (at: InkXY) => InkXY,
  onFlash: (boxes: readonly InkBox[]) => void,
  isAll = false
): readonly string[] => {
  const { editor } = host;
  const anchorer = createInkAnchorer(host);
  const moved = items.flatMap((item) => {
    const { digitized, dx, dy, mark } = item;
    const strokes = strokesOf(item);
    if (digitized || !inkCanRemoveMark(editor, mark.id)) return [];
    if (isAll && strokes.length > 1) return [];
    // A mark in several pieces moves as it was drawn.
    const drawn = strokes.length === 1 ? strokes[0] : mark.samples;
    const samples = mapSamples(drawn, ([x, y]) => move([x + dx, y + dy]));
    const anchored = anchorer.anchor({ ...mark, samples });
    return anchored ? [{ ...anchored, id: mark.id }] : [];
  });
  if (moved.length === 0 || (isAll && moved.length < items.length)) return [];
  const ids = inkReanchor(editor, moved);
  onFlash(
    moved.filter(({ id }) => ids.includes(id)).flatMap(({ flash }) => flash)
  );
  return ids;
};

/** Cuts what an eraser went over out of marks. A mark with a piece that has no place stays whole. */
export const eraseParts = (
  host: InkHost,
  items: readonly InkPlaced[],
  path: readonly InkXY[],
  reach: number
) => {
  const anchorer = createInkAnchorer(host);
  const removed: string[] = [];
  const changed: Array<Readonly<{ id: string; input: InkMarkInput }>> = [];
  const added: InkMarkInput[] = [];
  for (const item of items) {
    const { dx, dy, mark } = item;
    const radius = reach + mark.brush.size / 2;
    const isErased = (sample: InkSample) =>
      isShown(item, sample) &&
      path.some(
        (a, index) =>
          distanceToSegment(sample, a, path[index + 1] ?? a) <= radius
      );
    let isCut = false;
    const pieces = strokesOf(item).flatMap((stroke) => {
      const placed = mapSamples(stroke, ([x, y]) => [x + dx, y + dy]);
      const parts: InkSample[][] = [[]];
      for (const sample of densify(placed, Math.max(4, radius / 2))) {
        if (isErased(sample)) parts.push([]);
        else parts.at(-1)?.push(sample);
      }
      if (parts.length === 1) return [placed];
      isCut = true;
      return parts.filter((part) => part.length > 1);
    });
    if (!isCut) continue;
    const [first, ...others] = pieces.flatMap(
      (samples) => anchorer.anchor({ ...mark, samples })?.input ?? []
    );
    if (pieces.length === 0) removed.push(mark.id);
    if (!first || others.length < pieces.length - 1) continue;
    changed.push({ id: mark.id, input: first });
    added.push(...others);
  }
  if (removed.length === 0 && changed.length === 0) return;
  host.editor.update((tx) => {
    inkRemove(tx, removed);
    inkReanchor(tx, changed);
    for (const input of added) inkAdd(tx, input);
  });
};
