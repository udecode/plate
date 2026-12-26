import { type Editor, valueGet } from 'platejs';
import {
  inkCopy,
  type InkMark,
  inkMarks,
  inkShownMarks,
  type InkTool,
} from 'platejs/labs/ink';
import { inkAddAnchoredMark, inkMeasureAnchor } from 'platejs/labs/ink/react';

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
    const order = valueGet(editor).children.map((node) => String(node.id));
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

export const buildInkPreviewSvg = (marks: readonly InkMark[]) => {
  const samples = marks.flatMap((mark) => mark.samples);
  if (samples.length === 0) return null;

  const { h, minX, minY, w } = boundsOf(samples);
  const round = (value: number) => Math.round(value * 10) / 10;

  return {
    paths: marks.map((mark) => ({
      color: mark.brush.color,
      d: `M${mark.samples
        .map(([x, y]) => `${round(x - minX + 8)} ${round(y - minY + 8)}`)
        .join(' L')}`,
      id: mark.id,
      width: mark.brush.size,
    })),
    viewBox: `0 0 ${round(w + 16)} ${round(h + 16)}`,
  };
};

const BRUSH = { color: '#dc2626', opacity: 1, size: 3 };
export const STEER_PEN: InkTool = { brush: BRUSH, type: 'draw' };
export const STEER_ERASER: InkTool = { size: 18, type: 'erase' };

const CUT_ID = 'plan-s2-body';

const strikeSamples = (line: number) =>
  Array.from({ length: 37 }, (_, i) => {
    const u = i / 36;
    const v = 0.54 + 0.03 * Math.sin(u * 3 * Math.PI + line * 1.7);

    return [0.005 + 0.99 * u, v, 0.6] as const;
  });

const squircle = (value: number) => Math.sign(value) * Math.abs(value) ** 0.2;

const loopSamples = (w: number, h: number) =>
  Array.from({ length: 73 }, (_, i) => {
    const t = i / 72;
    const angle = Math.PI * (2.06 * t - 0.62);
    const x = squircle(Math.cos(angle)) * (w / 2 + 9);
    const y = squircle(Math.sin(angle)) * (h / 2 + 9);
    const wobble = 1.6 * t * t + Math.sin(t * Math.PI * 6 + 0.7);
    const scale = 1 + wobble / Math.max(1, Math.hypot(x, y));

    return [0.5 + (x * scale) / w, 0.5 + (y * scale) / h, 0.6] as const;
  });

/**
 * Strikes Section 2 line by line and loops the card. Returns false until the
 * response has laid out, so the caller can retry on the next frame.
 */
export const seedSteerMarkup = (editor: Editor) => {
  if (inkMarks(editor).length > 0) return true;
  const cardTarget = { blockId: INK_STEER_CARD_ID, kind: 'block' } as const;
  const card = inkMeasureAnchor(editor, cardTarget)?.box;
  const cut = inkMeasureAnchor(editor, { blockId: CUT_ID, kind: 'block' });
  if (!cut || !card || cut.box.width < 120 || card.width < 120) return false;

  for (const line of cut.lineBoxes ?? []) {
    const { endOffset: end, index, startOffset: start } = line;
    inkAddAnchoredMark(editor, {
      brush: BRUSH,
      history: 'skip',
      samples: strikeSamples(index),
      target: { blockId: CUT_ID, end, kind: 'range', start },
    });
  }
  inkAddAnchoredMark(editor, {
    brush: BRUSH,
    history: 'skip',
    samples: loopSamples(card.width, card.height),
    target: cardTarget,
  });

  return inkMarks(editor).length > 0;
};
