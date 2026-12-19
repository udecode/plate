'use client';

import { NodeApi } from 'platejs';
import { BaseInkPlugin, type InkTool } from 'platejs/ink';
import { InkPlugin } from 'platejs/ink/react';
import type { Editor as PlateEditor } from 'platejs/react';

import { INK_STEER_CARD_ID } from './ink-steer-chat-engine';

export const STEER_BRUSH = { color: '#dc2626', opacity: 1, size: 3 };

export const STEER_PEN: InkTool = { brush: STEER_BRUSH, type: 'draw' };

export const STEER_ERASER: InkTool = { size: 18, type: 'erase' };

const CUT_BLOCK_ID = 'plan-s2-body';

const PEN_POINTER = {
  bubbles: true,
  buttons: 1,
  isPrimary: true,
  pointerId: 71,
  pointerType: 'pen',
  pressure: 0.6,
} as const;

type InkPoint = readonly [x: number, y: number, pressure: number];

export const nextFrame = () => new Promise(requestAnimationFrame);

export const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    window.setTimeout(resolve, ms);
  });

const jitter = (seed: number) => {
  const value = Math.sin(seed * 12.9898) * 43_758.5453;

  return value - Math.floor(value);
};

// Organic felt-tip strike-through across one visual line's x-height center.
const lineStrikeStroke = (
  width: number,
  height: number,
  lineIndex: number
): InkPoint[] => {
  const count = Math.max(18, Math.round(width / 14));
  const reverse = lineIndex % 2 === 1;
  const tilt = (lineIndex % 2 === 0 ? -1 : 1) * Math.min(1.4, height * 0.06);
  const arch =
    (0.4 + 0.35 * jitter(lineIndex + 3)) * Math.min(1.2, height * 0.05);
  const midY = height * 0.57;

  return Array.from({ length: count + 1 }, (_, index): InkPoint => {
    const t = index / count;
    const progress = reverse ? 1 - t : t;
    const x = width * (0.005 + 0.99 * progress);
    const y =
      midY +
      tilt * (progress - 0.5) -
      arch * Math.sin(Math.PI * progress) +
      Math.sin(progress * Math.PI * 3 + lineIndex * 1.7) * 0.45;

    return [x, y, 0.5 + 0.14 * Math.sin(Math.PI * t)];
  });
};

// Fallback multi-pass scratch-out when line boxes are unavailable.
const scratchOutStroke = (width: number, height: number) => {
  const passes = Math.min(3, Math.max(1, Math.round(height / 36))) * 2 + 1;
  const slant = Math.min(7, height * 0.1);
  const points: InkPoint[] = [];
  let from = width * (0.02 + 0.03 * jitter(0));

  for (let pass = 0; pass < passes; pass += 1) {
    const to =
      pass % 2 === 0
        ? width * (0.95 - 0.05 * jitter(pass + 1))
        : width * (0.02 + 0.05 * jitter(pass + 1));

    for (let i = pass === 0 ? 0 : 1; i <= 12; i += 1) {
      const q = i / 12;
      const s = (pass + q) / passes;
      const x = from + (to - from) * ((1 - Math.cos(Math.PI * q)) / 2);

      points.push([
        x,
        height * (0.2 + 0.62 * s) -
          slant * (x / width - 0.5) +
          Math.sin(s * 9 + pass) * height * 0.015,
        0.5 + 0.14 * Math.sin(Math.PI * q),
      ]);
    }

    from = to;
  }

  return points;
};

const trimmedLineRanges = (
  editor: PlateEditor,
  blockId: string,
  lineBoxes:
    | ReadonlyArray<Readonly<{ endOffset?: number; startOffset?: number }>>
    | undefined
) => {
  if (!lineBoxes?.length) return [];

  const entry = editor.read.nodes.byId(blockId);
  const text = entry ? NodeApi.string(entry.node) : '';
  const ranges: Array<Readonly<{ end: number; start: number }>> = [];

  for (const line of lineBoxes) {
    let start = line.startOffset ?? 0;
    let end = line.endOffset ?? 0;

    while (start < end && /\s/u.test(text[start] ?? '')) start += 1;
    while (end > start && /\s/u.test(text[end - 1] ?? '')) end -= 1;
    if (end > start) ranges.push({ end, start });
  }

  return ranges;
};

// Hand loop in box pixels hugging a rounded rect just outside the box, so it
// frames the card without crossing its text. The pen lands inside the card's
// top edge because a live stroke binds to a void block only when it starts on
// its `data-ink-box`.
const enclosingLoopStroke = (width: number, height: number) => {
  const outset = 7;
  const radius = Math.min(20, height * 0.3) + outset;
  const w = width + outset * 2;
  const h = height + outset * 2;
  const spanX = w - radius * 2;
  const spanY = h - radius * 2;
  const corner = (cx: number, cy: number, from: number) => (t: number) => {
    const angle = from + t / radius;

    return [
      cx + radius * Math.cos(angle),
      cy + radius * Math.sin(angle),
      Math.cos(angle),
      Math.sin(angle),
    ] as const;
  };
  const segments = [
    [spanX, (t: number) => [radius + t, 0, 0, -1] as const],
    [(Math.PI * radius) / 2, corner(w - radius, radius, -Math.PI / 2)],
    [spanY, (t: number) => [w, radius + t, 1, 0] as const],
    [(Math.PI * radius) / 2, corner(w - radius, h - radius, 0)],
    [spanX, (t: number) => [w - radius - t, h, 0, 1] as const],
    [(Math.PI * radius) / 2, corner(radius, h - radius, Math.PI / 2)],
    [spanY, (t: number) => [0, h - radius - t, -1, 0] as const],
    [(Math.PI * radius) / 2, corner(radius, radius, Math.PI)],
  ] as const;
  const perimeter = segments.reduce((sum, [length]) => sum + length, 0);
  const at = (distance: number) => {
    let rest = distance % perimeter;

    for (const [length, point] of segments) {
      if (rest <= length) return point(rest);
      rest -= length;
    }

    return segments[0][1](0);
  };

  const count = Math.max(72, Math.round(perimeter / 8));

  return Array.from({ length: count + 1 }, (_, index): InkPoint => {
    const s = index / count;
    const [x, y, nx, ny] = at(spanX * 0.12 + s * perimeter * 1.03);
    const landing = Math.min(1, s / 0.02);
    const drift =
      2.5 * s * s +
      1.2 * Math.sin(s * Math.PI * 6 + 0.7) -
      (outset + 2) * (1 - landing * (2 - landing));

    return [
      x - outset + nx * drift,
      y - outset + ny * drift,
      0.52 + 0.1 * Math.sin(Math.PI * s),
    ];
  });
};

export const shownMarksKey = (editor: PlateEditor) =>
  editor
    .plugin(BaseInkPlugin)
    .read.shownMarks()
    .map((mark) => mark.id)
    .join(',');

/** Seeds the opening markup as layout-relative anchors, outside undo history. */
export const seedSteerMarkup = (editor: PlateEditor): boolean => {
  const ink = editor.plugin(InkPlugin);

  if (ink.read.marks().length > 0) return true;

  const cutLayout = ink.api.measureAnchor({
    blockId: CUT_BLOCK_ID,
    kind: 'block',
  });
  const cardLayout = ink.api.measureAnchor({
    blockId: INK_STEER_CARD_ID,
    kind: 'block',
  });

  if (
    !cutLayout ||
    !cardLayout ||
    cutLayout.box.width < 120 ||
    cutLayout.box.height < 8 ||
    cardLayout.box.width < 120 ||
    cardLayout.box.height < 8
  ) {
    return false;
  }

  const now = Date.now();
  const ranges = trimmedLineRanges(editor, CUT_BLOCK_ID, cutLayout.lineBoxes);
  let seededCut = false;

  for (const [index, range] of ranges.entries()) {
    const lineLayout = ink.api.measureAnchor({
      blockId: CUT_BLOCK_ID,
      end: range.end,
      kind: 'range',
      start: range.start,
    });

    if (!lineLayout || lineLayout.box.width < 8 || lineLayout.box.height < 4) {
      continue;
    }

    const { height, width } = lineLayout.box;
    const markId = ink.api.addAnchoredMark({
      at: now + index * 25,
      brush: STEER_BRUSH,
      history: 'skip',
      samples: lineStrikeStroke(width, height, index).map(
        ([x, y, pressure]) => [x / width, y / height, pressure] as const
      ),
      target: {
        blockId: CUT_BLOCK_ID,
        end: range.end,
        kind: 'range',
        start: range.start,
      },
    });

    if (markId) seededCut = true;
  }

  if (!seededCut) {
    const { height, width } = cutLayout.box;

    ink.api.addAnchoredMark({
      at: now,
      brush: STEER_BRUSH,
      history: 'skip',
      samples: scratchOutStroke(width, height).map(
        ([x, y, pressure]) => [x / width, y / height, pressure] as const
      ),
      target: { blockId: CUT_BLOCK_ID, kind: 'block' },
    });
  }

  const { height: cardHeight, width: cardWidth } = cardLayout.box;

  ink.api.addAnchoredMark({
    at: now + (ranges.length + 1) * 40,
    brush: STEER_BRUSH,
    history: 'skip',
    samples: enclosingLoopStroke(cardWidth, cardHeight).map(
      ([x, y, pressure]) => [x / cardWidth, y / cardHeight, pressure] as const
    ),
    target: { blockId: INK_STEER_CARD_ID, kind: 'block' },
  });

  return ink.read.marks().length > 0;
};

const playStroke = async (
  layer: Element,
  box: Readonly<{ left: number; top: number }>,
  points: readonly InkPoint[],
  frames = 42
) => {
  const perFrame = Math.max(1, Math.ceil(points.length / frames));

  for (const [index, [x, y, pressure]] of points.entries()) {
    if (index > 0 && index % perFrame === 0) await nextFrame();
    layer.dispatchEvent(
      new PointerEvent(index === 0 ? 'pointerdown' : 'pointermove', {
        ...PEN_POINTER,
        clientX: box.left + x,
        clientY: box.top + y,
        pressure,
      })
    );
  }
  layer.dispatchEvent(new PointerEvent('pointerup', PEN_POINTER));
  // The brush cursor follows pointer events, so a synthetic stroke would
  // otherwise leave it parked at the last sample.
  layer.dispatchEvent(new PointerEvent('pointerleave', PEN_POINTER));
};

// Strike through each wrapped line of Section 2's body, then loop the upgrade card.
export const playMarkPlan = async (
  editor: PlateEditor,
  surface: HTMLElement | null
) => {
  const layer = surface?.querySelector<HTMLElement>('[data-ink-layer]');
  const card = surface?.querySelector('[data-slot=ink-steer-card]');

  if (!surface || !layer || !card) return;

  card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  await wait(280);

  const ink = editor.plugin(InkPlugin).api;
  const cutLayout = ink.measureAnchor(
    { blockId: CUT_BLOCK_ID, kind: 'block' },
    { container: layer }
  );

  if (cutLayout) {
    const origin = layer.getBoundingClientRect();
    const ranges = trimmedLineRanges(editor, CUT_BLOCK_ID, cutLayout.lineBoxes);
    let playedLines = false;

    for (const [index, range] of ranges.entries()) {
      const lineBox = ink.measureAnchor(
        {
          blockId: CUT_BLOCK_ID,
          end: range.end,
          kind: 'range',
          start: range.start,
        },
        { container: layer }
      )?.box;

      if (!lineBox || lineBox.width < 8 || lineBox.height < 4) continue;

      await playStroke(
        layer,
        { left: origin.left + lineBox.left, top: origin.top + lineBox.top },
        lineStrikeStroke(lineBox.width, lineBox.height, index),
        14
      );
      playedLines = true;
    }

    if (!playedLines) {
      await playStroke(
        layer,
        {
          left: origin.left + cutLayout.box.left,
          top: origin.top + cutLayout.box.top,
        },
        scratchOutStroke(cutLayout.box.width, cutLayout.box.height)
      );
    }
    await wait(140);
  }

  const box = card.getBoundingClientRect();

  await playStroke(layer, box, enclosingLoopStroke(box.width, box.height));
};
