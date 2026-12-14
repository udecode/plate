import type { Editor } from 'platejs';
import { BaseInkPlugin, type InkMark } from 'platejs/ink';

import {
  type InkSteerGestureKind,
  type InkSteerPreview,
  type InkSteerSectionKey,
  type InkSteerTarget,
  SECTION_LABELS,
  SECTION_OF_BLOCK,
  SECTION_ORDER,
} from './ink-steer-chat-plan';

type Vec2 = readonly [x: number, y: number];

type Box = Readonly<{
  height: number;
  id: string;
  left: number;
  top: number;
  width: number;
}>;

const pathLengthOf = (points: readonly Vec2[]) => {
  let total = 0;

  for (let i = 1; i < points.length; i += 1) {
    total += Math.hypot(
      points[i][0] - points[i - 1][0],
      points[i][1] - points[i - 1][1]
    );
  }

  return total;
};

const countHorizontalReversals = (points: readonly Vec2[], minTurn: number) => {
  let direction = 0;
  let extreme = points[0]?.[0] ?? 0;
  let reversals = 0;

  for (const [x] of points) {
    if (direction === 0) {
      if (Math.abs(x - extreme) >= minTurn) {
        direction = x > extreme ? 1 : -1;
        extreme = x;
      }
    } else if (direction * (x - extreme) > 0) {
      extreme = x;
    } else if (Math.abs(x - extreme) >= minTurn) {
      reversals += 1;
      direction = -direction;
      extreme = x;
    }
  }

  return reversals;
};

const windingAround = (points: readonly Vec2[], cx: number, cy: number) => {
  let total = 0;
  let previous: number | null = null;

  for (const [x, y] of points) {
    if (Math.hypot(x - cx, y - cy) < 2) continue;

    const angle = Math.atan2(y - cy, x - cx);

    if (previous !== null) {
      let delta = angle - previous;

      if (delta > Math.PI) delta -= Math.PI * 2;
      else if (delta < -Math.PI) delta += Math.PI * 2;
      total += delta;
    }

    previous = angle;
  }

  return Math.abs(total);
};

const isInsidePolygon = ([px, py]: Vec2, polygon: readonly Vec2[]) => {
  let inside = false;

  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];

    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }

  return inside;
};

/** Classify one stroke's shape from its samples alone. */
export const classifyInkSteerStroke = (
  samples: InkMark['samples']
): InkSteerGestureKind => {
  const points: Vec2[] = samples.map(([x, y]) => [x, y]);

  if (points.length < 3) return 'mark';

  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const width = Math.max(...xs) - minX;
  const height = Math.max(...ys) - minY;
  const diag = Math.hypot(width, height);
  const first = points[0];
  const last = points.at(-1) ?? first;
  const endGap = Math.hypot(last[0] - first[0], last[1] - first[1]);
  const pathLen = pathLengthOf(points);
  const winding = windingAround(points, minX + width / 2, minY + height / 2);

  // Hand-drawn loops rarely close: accept ~250° of sweep when the ends meet
  // loosely, or a full turn regardless of where the pen lifted.
  if (
    width >= 24 &&
    height >= 18 &&
    (winding >= 5.2 || (winding >= 4.2 && endGap <= 0.5 * diag))
  ) {
    return 'circle';
  }

  const reversals = countHorizontalReversals(points, Math.max(8, 0.12 * width));
  const horizontalSpan = Math.abs(last[0] - first[0]);

  if (
    reversals >= 2 ||
    (width >= 40 && width >= 3 * height && horizontalSpan >= 0.7 * pathLen)
  ) {
    return 'scratch';
  }

  return 'mark';
};

const blockBoxesOf = (editor: Editor, mark: InkMark): Box[] => {
  const ink = editor.plugin(BaseInkPlugin).read;
  const boxes: Box[] = [];

  for (const block of mark.blocks) {
    const copy = ink.copy(block.copy);

    if (!copy) continue;
    boxes.push({
      height: copy.height,
      id: copy.block,
      left: block.left,
      top: block.top,
      width: copy.width,
    });
  }

  return boxes;
};

const topLevelIds = (editor: Editor) =>
  editor.read
    .value()
    .children.map((node) => (typeof node.id === 'string' ? node.id : ''));

const blocksOfMark = (
  editor: Editor,
  mark: InkMark,
  gesture: InkSteerGestureKind
): string[] => {
  const boxes = blockBoxesOf(editor, mark);

  if (boxes.length <= 1) return boxes.map((box) => box.id);

  const points: Vec2[] = mark.samples.map(([x, y]) => [x, y]);

  if (gesture === 'circle') {
    const order = topLevelIds(editor);
    const indexes = boxes
      .map((box) => order.indexOf(box.id))
      .filter((index) => index !== -1);
    const firstIndex = Math.min(...indexes);
    const lastIndex = Math.max(...indexes);
    // A loop around a block crosses its neighbors above and below, so every
    // block strictly between them is enclosed even when the pen never
    // touched it.
    const between = order.slice(firstIndex + 1, lastIndex);
    const centered = boxes
      .filter((box) =>
        isInsidePolygon(
          [box.left + box.width / 2, box.top + box.height / 2],
          points
        )
      )
      .map((box) => box.id);
    const enclosed = [...new Set([...between, ...centered])];

    if (enclosed.length > 0) return enclosed;
  }

  const hits = boxes.map(
    (box) =>
      points.filter(
        ([x, y]) =>
          x >= box.left - 4 &&
          x <= box.left + box.width + 4 &&
          y >= box.top - 2 &&
          y <= box.top + box.height + 2
      ).length
  );
  const total = hits.reduce((sum, count) => sum + count, 0);

  if (total === 0) return boxes.map((box) => box.id);

  return boxes
    .filter((_, index) => hits[index] / total >= 0.2)
    .map((box) => box.id);
};

const GESTURE_LABELS: Readonly<Record<InkSteerGestureKind, string>> = {
  circle: 'Circle',
  mark: 'Mark',
  scratch: 'Strike',
};

/**
 * Group every shown (not yet digitized) pen mark into one target per plan
 * section it lands on, in document order.
 */
export const classifyInkSteerMarks = (editor: Editor): InkSteerTarget[] => {
  const grouped = new Map<
    InkSteerSectionKey,
    {
      blockIds: Set<string>;
      gestures: Set<InkSteerGestureKind>;
      markIds: string[];
    }
  >();

  for (const mark of editor.plugin(BaseInkPlugin).read.shownMarks()) {
    const gesture = classifyInkSteerStroke(mark.samples);

    for (const blockId of blocksOfMark(editor, mark, gesture)) {
      const section = SECTION_OF_BLOCK[blockId];

      if (!section) continue;

      const entry = grouped.get(section) ?? {
        blockIds: new Set<string>(),
        gestures: new Set<InkSteerGestureKind>(),
        markIds: [],
      };

      entry.blockIds.add(blockId);
      entry.gestures.add(gesture);
      if (!entry.markIds.includes(mark.id)) entry.markIds.push(mark.id);
      grouped.set(section, entry);
    }
  }

  return SECTION_ORDER.flatMap((section) => {
    const entry = grouped.get(section);

    if (!entry) return [];

    const gesture = entry.gestures.has('scratch')
      ? 'scratch'
      : entry.gestures.has('circle')
        ? 'circle'
        : 'mark';

    return [
      {
        blockIds: [...entry.blockIds],
        gesture,
        label: `${GESTURE_LABELS[gesture]} · ${SECTION_LABELS[section]}`,
        markIds: entry.markIds,
        section,
      },
    ];
  });
};

/** One replaced span in the old text, with what goes in its place. */
export type InkSteerHunk = Readonly<{
  end: number;
  insert: string;
  start: number;
}>;

const tokenize = (text: string) => text.match(/\s+|\S+/gu) ?? [];

/**
 * Diff two strings by word tokens. Equal runs of whitespace or one short word
 * between two changes fold into a single hunk so a rewrite reads as phrases,
 * not confetti.
 */
export const diffInkSteerWords = (
  before: string,
  after: string
): InkSteerHunk[] => {
  const a = tokenize(before);
  const b = tokenize(after);
  const lcs = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0)
  );

  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      lcs[i][j] =
        a[i] === b[j]
          ? lcs[i + 1][j + 1] + 1
          : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }

  const raw: Array<{ end: number; insert: string; start: number }> = [];
  let offset = 0;
  let i = 0;
  let j = 0;
  let open: { end: number; insert: string; start: number } | null = null;

  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      open = null;
      offset += a[i].length;
      i += 1;
      j += 1;
      continue;
    }

    if (!open) {
      open = { end: offset, insert: '', start: offset };
      raw.push(open);
    }

    if (j < b.length && (i === a.length || lcs[i][j + 1] >= lcs[i + 1][j])) {
      open.insert += b[j];
      j += 1;
    } else {
      offset += a[i].length;
      open.end = offset;
      i += 1;
    }
  }

  const merged: InkSteerHunk[] = [];

  for (const hunk of raw) {
    const previous = merged.at(-1);
    const gap = previous ? before.slice(previous.end, hunk.start) : '';
    const shortGap =
      previous && (gap.trim() === '' || /^\s*\S{1,3}\s*$/u.test(gap));

    if (previous && shortGap) {
      merged[merged.length - 1] = {
        end: hunk.end,
        insert: previous.insert + gap + hunk.insert,
        start: previous.start,
      };
    } else {
      merged.push(hunk);
    }
  }

  return merged;
};

/** Scale every mark's samples into one miniature SVG for a chat bubble. */
export const buildInkPreviewSvg = (
  marks: readonly InkMark[]
): InkSteerPreview | null => {
  const samples = marks.flatMap((mark) => mark.samples);

  if (samples.length === 0) return null;

  const xs = samples.map(([x]) => x);
  const ys = samples.map(([, y]) => y);
  const pad = 8;
  const minX = Math.min(...xs) - pad;
  const minY = Math.min(...ys) - pad;
  const width = Math.max(...xs) - minX + pad;
  const height = Math.max(...ys) - minY + pad;
  const round = (value: number) => Math.round(value * 10) / 10;

  return {
    paths: marks
      .filter((mark) => mark.samples.length > 0)
      .map((mark) => ({
        color: mark.brush.color,
        d: mark.samples
          .map(
            ([x, y], index) =>
              `${index === 0 ? 'M' : 'L'}${round(x - minX)} ${round(y - minY)}`
          )
          .join(' '),
        id: mark.id,
        width: mark.brush.size,
      })),
    viewBox: `0 0 ${round(width)} ${round(height)}`,
  };
};
