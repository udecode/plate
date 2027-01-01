import { type Editor, valueOf } from 'platejs';
import {
  inkCopy,
  type InkMark,
  inkMarks,
  inkShownMarks,
  type InkTool,
} from 'platejs/ink';

import {
  inkAddAnchoredMark,
  inkMeasureAnchor,
} from '@/registry/lib/ink-anchored-mark';

import {
  INK_STEER_CARD_ID,
  type InkSteerTarget,
  SECTION_LABELS,
  sectionBlockIds,
  SECTIONS,
} from './ink-steer-chat-model';

type Gesture = InkSteerTarget['gesture'];
type Samples = InkMark['samples'];

// Strongest first: one scratch in a section outranks any circle or mark there.
const GESTURES = [
  ['scratch', 'Strike'],
  ['circle', 'Circle'],
  ['mark', 'Mark'],
] as const;

const boundsOf = (samples: Samples) => {
  const xs = samples.map(([x]) => x);
  const ys = samples.map(([, y]) => y);
  const [minX, minY] = [Math.min(...xs), Math.min(...ys)];

  return { h: Math.max(...ys) - minY, minX, minY, w: Math.max(...xs) - minX };
};

/** Angle, in radians, that the stroke sweeps around a point. */
const windingAround = (samples: Samples, cx: number, cy: number) => {
  let winding = 0;
  let spoke: readonly [number, number] | null = null;

  for (const [x, y] of samples) {
    const [dx, dy] = [x - cx, y - cy];
    if (Math.hypot(dx, dy) < 2) continue;
    if (spoke) {
      winding += Math.atan2(
        spoke[0] * dy - spoke[1] * dx,
        spoke[0] * dx + spoke[1] * dy
      );
    }
    spoke = [dx, dy];
  }

  return Math.abs(winding);
};

export const classifyInkSteerStroke = (samples: Samples): Gesture => {
  if (samples.length < 3) return 'mark';
  const { h, minX, minY, w } = boundsOf(samples);
  const turn = Math.max(8, 0.12 * w);
  let [length, reversals] = [0, 0];
  let [direction, extreme] = [0, samples[0][0]];

  for (const [i, [x, y]] of samples.entries()) {
    const [prevX, prevY] = samples[Math.max(0, i - 1)];
    length += Math.hypot(x - prevX, y - prevY);
    const step = x - extreme;

    if (direction === 0 ? Math.abs(step) >= turn : direction * step <= -turn) {
      if (direction !== 0) reversals += 1;
      [direction, extreme] = [Math.sign(step), x];
    } else if (direction * step > 0) {
      extreme = x;
    }
  }

  const [first, last] = [samples[0], samples.at(-1) ?? samples[0]];
  const [spanX, spanY] = [last[0] - first[0], last[1] - first[1]];
  const closed = Math.hypot(spanX, spanY) <= 0.5 * Math.hypot(w, h);
  const winding = windingAround(samples, minX + w / 2, minY + h / 2);

  if (w >= 24 && h >= 18 && winding >= (closed ? 4.2 : 5.2)) return 'circle';

  return reversals >= 2 ||
    (w >= 40 && w >= 3 * h && Math.abs(spanX) >= 0.7 * length)
    ? 'scratch'
    : 'mark';
};

const blocksOfMark = (editor: Editor, mark: InkMark, gesture: Gesture) => {
  const boxes = mark.blocks.flatMap(({ copy, left, top }) => {
    const box = inkCopy(editor, copy);

    return box ? { h: box.height, id: box.block, left, top, w: box.width } : [];
  });
  const ids = boxes.map((box) => box.id);

  if (boxes.length <= 1) return ids;
  if (gesture === 'circle') {
    const order = valueOf(editor).children.map((node) =>
      typeof node.id === 'string' ? node.id : ''
    );
    const crossed = ids.map((id) => order.indexOf(id)).filter((i) => i !== -1);
    const enclosed = new Set([
      ...order.slice(Math.min(...crossed) + 1, Math.max(...crossed)),
      ...boxes.flatMap(({ h, id, left, top, w }) =>
        windingAround(mark.samples, left + w / 2, top + h / 2) > Math.PI
          ? id
          : []
      ),
    ]);

    if (enclosed.size > 0) return [...enclosed];
  }

  const hits = boxes.map(
    ({ h, left, top, w }) =>
      mark.samples.filter(
        ([x, y]) =>
          x >= left - 4 && x <= left + w + 4 && y >= top - 2 && y <= top + h + 2
      ).length
  );
  const total = hits.reduce((sum, count) => sum + count, 0);

  return total === 0 ? ids : ids.filter((_, i) => hits[i] / total >= 0.2);
};

export const classifyInkSteerMarks = (editor: Editor): InkSteerTarget[] => {
  const hits = inkShownMarks(editor).flatMap((mark) => {
    const gesture = classifyInkSteerStroke(mark.samples);

    return blocksOfMark(editor, mark, gesture).map((blockId) => ({
      blockId,
      gesture,
      markId: mark.id,
    }));
  });

  return SECTIONS.flatMap((section) => {
    const blockIds = sectionBlockIds(section);
    const own = hits.filter((hit) => blockIds.includes(hit.blockId));
    const strongest = GESTURES.find(([gesture]) =>
      own.some((hit) => hit.gesture === gesture)
    );
    if (!strongest) return [];

    return {
      blockIds: [...new Set(own.map((hit) => hit.blockId))],
      gesture: strongest[0],
      label: `${strongest[1]} · ${SECTION_LABELS[section]}`,
      markIds: [...new Set(own.map((hit) => hit.markId))],
      section,
    };
  });
};

const BRUSH = { color: '#dc2626', opacity: 1, size: 3 };
export const STEER_PEN: InkTool = { brush: BRUSH, type: 'draw' };
export const STEER_ERASER: InkTool = { size: 18, type: 'erase' };

const CUT_ID = 'plan-s2-body';

type AnchorSample = readonly [u: number, v: number, pressure: number];
type LineSpan = readonly [u0: number, u1: number, vMid: number, vHalf: number];

// Fallback 3-pass diagonal scratch-out in normalized [u, v, pressure] block space.
const SCRATCH_ANCHORS: readonly AnchorSample[] = [
  [0.01, 0.34, 0.45],
  [0.24, 0.24, 0.68],
  [0.54, 0.21, 0.72],
  [0.84, 0.14, 0.64],
  [0.95, 0.16, 0.42],
  [0.88, 0.28, 0.48],
  [0.62, 0.43, 0.7],
  [0.32, 0.54, 0.74],
  [0.08, 0.67, 0.58],
  [0.03, 0.74, 0.4],
  [0.14, 0.8, 0.54],
  [0.44, 0.72, 0.7],
  [0.74, 0.65, 0.62],
  [0.89, 0.6, 0.34],
];

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

const measuredLines = (
  box: { height: number; left: number; top: number; width: number },
  lineBoxes?: ReadonlyArray<{
    relativeRect?: {
      height: number;
      left: number;
      top: number;
      width: number;
    } | null;
  }>
): LineSpan[] =>
  (lineBoxes ?? []).flatMap(({ relativeRect: rect }) => {
    if (!rect || rect.width <= 0 || rect.height <= 0) return [];
    const u0 = (rect.left - box.left) / box.width;
    const u1 = (rect.left + rect.width - box.left) / box.width;
    const vMid = (rect.top + rect.height * 0.52 - box.top) / box.height;
    const vHalf = (rect.height * 0.14) / box.height;

    return [[u0, u1, vMid, vHalf] as const];
  });

const buildScratchAnchors = (
  lines: readonly LineSpan[]
): readonly AnchorSample[] => {
  if (lines.length === 0) return SCRATCH_ANCHORS;

  if (lines.length <= 2) {
    const first = lines[0];
    const last = lines.at(-1) ?? first;
    const midV = (first[2] + last[2]) * 0.5;

    return [
      [first[0] + 0.01, first[2] + first[3] * 0.6, 0.45],
      [lerp(first[0], first[1], 0.25), first[2] + first[3] * 0.1, 0.68],
      [lerp(first[0], first[1], 0.58), first[2] - first[3] * 0.2, 0.72],
      [first[1] - 0.04, first[2] - first[3] * 0.7, 0.64],
      [first[1] + 0.01, first[2] - first[3] * 0.35, 0.42],
      [lerp(first[0], first[1], 0.88), first[2] + first[3] * 0.45, 0.48],
      [lerp(first[0], first[1], 0.58), midV - first[3] * 0.15, 0.7],
      [lerp(last[0], last[1], 0.28), midV + last[3] * 0.3, 0.74],
      [last[0] + 0.04, last[2] - last[3] * 0.1, 0.58],
      [last[0] + 0.01, last[2] + last[3] * 0.35, 0.4],
      [lerp(last[0], last[1], 0.16), last[2] + last[3] * 0.55, 0.54],
      [lerp(last[0], last[1], 0.5), last[2] + last[3] * 0.1, 0.7],
      [lerp(last[0], last[1], 0.82), last[2] - last[3] * 0.25, 0.62],
      [last[1] - 0.01, last[2] - last[3] * 0.5, 0.34],
    ];
  }

  return lines.flatMap(([u0, u1, vMid, vHalf], index): AnchorSample[] => {
    const ltr = index % 2 === 0;
    const startU = ltr ? Math.max(0.01, u0 + 0.01) : Math.min(0.99, u1 - 0.01);
    const endU = ltr ? Math.min(0.99, u1 - 0.01) : Math.max(0.01, u0 + 0.01);
    const sway = ltr ? 1 : -1;
    const isLast = index === lines.length - 1;

    return [
      [startU, vMid + sway * vHalf * 0.5, index === 0 ? 0.44 : 0.46],
      [lerp(startU, endU, 0.33), vMid + sway * vHalf * 0.08, 0.7],
      [lerp(startU, endU, 0.68), vMid - sway * vHalf * 0.28, 0.68],
      [endU, vMid - sway * vHalf * 0.5, isLast ? 0.34 : 0.44],
    ];
  });
};

const catmullRom = (
  p0: number,
  p1: number,
  p2: number,
  p3: number,
  t: number
) =>
  0.5 *
  (2 * p1 +
    (-p0 + p2) * t +
    (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t +
    (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t);

const scratchSamples = (anchors: readonly AnchorSample[]) => {
  const out: AnchorSample[] = [];
  const last = anchors.length - 1;

  for (let i = 0; i < last; i += 1) {
    const p0 = anchors[Math.max(0, i - 1)];
    const p1 = anchors[i];
    const p2 = anchors[i + 1];
    const p3 = anchors[Math.min(last, i + 2)];
    const steps = 6;

    for (let s = 0; s < (i === last - 1 ? steps + 1 : steps); s += 1) {
      const t = s / steps;
      out.push([
        catmullRom(p0[0], p1[0], p2[0], p3[0], t),
        catmullRom(p0[1], p1[1], p2[1], p3[1], t),
        Math.max(
          0.22,
          Math.min(0.85, catmullRom(p0[2], p1[2], p2[2], p3[2], t))
        ),
      ]);
    }
  }

  return out;
};

const softSuper = (value: number, exp: number) =>
  Math.sign(value) * Math.abs(value) ** exp;

// Hand-drawn loose loop with asymmetric bow, slight wrist tilt, and visible start/end overshoot.
const loopSamples = (w: number, h: number) => {
  const padX = Math.min(10, Math.max(6, w * 0.022));
  const padY = Math.min(11, Math.max(7, h * 0.065));

  return Array.from({ length: 85 }, (_, i) => {
    const t = i / 84;
    const angle = -2.28 + t * Math.PI * 2.18;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const expX = cos < 0 ? 0.44 : 0.5;
    const expY = sin < 0 ? 0.46 : 0.38;
    const bowX = softSuper(cos, expX) * (w / 2 + padX);
    const bowY = softSuper(sin, expY) * (h / 2 + padY);
    const driftX = 3.5 * Math.sin(t * Math.PI * 3.2 + 0.5) - 2.5 * t;
    const driftY =
      3.2 * Math.cos(t * Math.PI * 2.7 - 0.3) +
      1.8 * Math.sin(t * Math.PI * 5.4);
    const startPull = t < 0.08 ? (1 - t / 0.08) * -6 : 0;
    const overshoot = t > 0.86 ? ((t - 0.86) / 0.14) ** 1.3 * 9 : 0;
    const x = bowX + driftX + overshoot * 0.55;
    const y = bowY + driftY + startPull - overshoot * 0.85;
    const pressure =
      t < 0.06
        ? 0.36 + (t / 0.06) * 0.28
        : t > 0.88
          ? 0.64 - ((t - 0.88) / 0.12) * 0.38
          : 0.62 + 0.1 * Math.sin(t * Math.PI * 4.5);

    return [0.5 + x / w, 0.5 + y / h, pressure] as const;
  });
};

/**
 * Scratches out Section 2 and loops the card. Returns false until the
 * response has laid out, so the caller can retry on the next frame.
 */
export const seedSteerMarkup = (editor: Editor) => {
  if (inkMarks(editor).length > 0) return true;
  const cardTarget = { blockId: INK_STEER_CARD_ID, kind: 'block' } as const;
  const card = inkMeasureAnchor(editor, cardTarget)?.box;
  const cut = inkMeasureAnchor(editor, { blockId: CUT_ID, kind: 'block' });
  if (!cut || !card || cut.box.width < 120 || card.width < 120) return false;

  inkAddAnchoredMark(editor, {
    brush: BRUSH,
    history: 'skip',
    samples: scratchSamples(
      buildScratchAnchors(measuredLines(cut.box, cut.lineBoxes))
    ),
    target: { blockId: CUT_ID, kind: 'block' },
  });
  inkAddAnchoredMark(editor, {
    brush: BRUSH,
    history: 'skip',
    samples: loopSamples(card.width, card.height),
    target: cardTarget,
  });

  return inkMarks(editor).length > 0;
};
