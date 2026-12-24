import {
  type Decoration,
  type Descendant,
  definePlugin,
  type Editor,
  type Path,
  type StateStore,
  type Value,
  isElementNode,
  isTextNode,
  nodeText,
  pathCompare,
  pathEquals,
  childrenGet,
  nodesById,
  nodesInsert,
  nodesRemove,
  nodesSplit,
  textDelete,
  textInsert,
  decorationFacet,
  pluginStoreFacet,
  provide,
} from 'platejs';
import { pointAtOffset } from 'platejs/ai/artifacts';
import { applyPreserveCase, findTextMatches } from 'platejs/find';
import {
  type InkBrush,
  type InkCopy,
  type InkMark,
  type InkSample,
  inkCopy,
  inkSetDigitized,
  inkShownMarks,
  inkSubmitRound,
} from 'platejs/ink';

export const MAGIC_INK_COLOR = '#7c3aed';
export const HANDWRITING_FONT = "'Bradley Hand', 'Caveat', cursive";
export const PASSIVE_INK_BRUSH: InkBrush = {
  color: '#27272a',
  opacity: 1,
  size: 2.5,
};
export const MAGIC_INK_BRUSH: InkBrush = {
  color: MAGIC_INK_COLOR,
  opacity: 1,
  size: 3,
};

export type StructureTarget = 'bullets' | 'callout';

export type MagicAction = Readonly<{
  blockId: string;
  markIds: readonly string[];
}> &
  (
    | {
        readonly count: number;
        readonly end: number;
        readonly fromWord: string;
        readonly key: string;
        readonly kind: 'rewrite-word';
        readonly start: number;
        readonly toWord: string;
      }
    | { readonly kind: 'to-table'; readonly rowCount: number }
    | { readonly kind: 'delete-block' }
    | { readonly kind: 'split-block'; readonly offset: number }
    | { readonly kind: 'structure-block'; readonly target: StructureTarget }
  );

export const createInitialMagicInkValue = (): Value => [
  {
    children: [{ text: 'Acme v2 Launch Spec' }],
    id: 'spec-title',
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Acme ships May 12 with real-time sync, offline drafts, and native ink annotations.',
      },
    ],
    id: 'spec-intro',
    type: 'paragraph',
  },
  {
    children: [
      {
        text: 'Pricing: Starter $0 (solo), Pro $29 (editors), Team $79 (teams).',
      },
    ],
    id: 'spec-pricing',
    type: 'paragraph',
  },
  {
    children: [
      {
        text: 'Draft note: double check legacy v1 waitlist banner before publishing.',
      },
    ],
    id: 'spec-filler',
    type: 'paragraph',
  },
  {
    children: [
      {
        text: 'Rollout: ship Acme changelog Tuesday, notify workspace owners Wednesday, open signups Thursday.',
      },
    ],
    id: 'spec-rollout',
    type: 'paragraph',
  },
];

export type SeedStrokeSpec = Readonly<{
  brush: InkBrush;
  samples: ReadonlyArray<readonly [u: number, v: number, pressure: number]>;
  target:
    | Readonly<{ blockId: string; kind: 'block' }>
    | Readonly<{ blockId: string; kind: 'text'; text: string }>;
}>;

const lineSamples = (
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  wobbleX: number,
  wobbleY: number,
  steps = 8
): ReadonlyArray<readonly [number, number, number]> =>
  Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    const w = Math.sin(t * Math.PI);
    return [
      x0 + (x1 - x0) * t + wobbleX * w,
      y0 + (y1 - y0) * t + wobbleY * w,
      0.56 + 0.08 * w,
    ] as const;
  });

const loopSamples = (): ReadonlyArray<readonly [number, number, number]> => {
  // Smooth rounded-rectangle enclosure in normalized block coords (wraps outside text bounds,
  // starts/ends along the bottom straight edge so there are no pinched corners or hairline joins).
  const left = -0.025;
  const right = 1.025;
  const top = -0.18;
  const bottom = 1.18;
  const rx = 0.055;
  const ry = 0.42;
  const pts: Array<readonly [number, number, number]> = [];
  const pushArc = (
    cx: number,
    cy: number,
    a0: number,
    a1: number,
    steps: number
  ) => {
    for (let i = 0; i <= steps; i += 1) {
      const a = a0 + ((a1 - a0) * i) / steps;
      pts.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry, 0.58]);
    }
  };
  const pushSeg = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    steps: number
  ) => {
    for (let i = 1; i <= steps; i += 1) {
      const t = i / steps;
      pts.push([x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, 0.58]);
    }
  };

  pts.push([0.5, bottom, 0.58]);
  pushSeg(0.5, bottom, left + rx, bottom, 10);
  pushArc(left + rx, bottom - ry, Math.PI / 2, Math.PI, 10);
  pushSeg(left, bottom - ry, left, top + ry, 4);
  pushArc(left + rx, top + ry, Math.PI, (Math.PI * 3) / 2, 10);
  pushSeg(left + rx, top, right - rx, top, 18);
  pushArc(right - rx, top + ry, -Math.PI / 2, 0, 10);
  pushSeg(right, top + ry, right, bottom - ry, 4);
  pushArc(right - rx, bottom - ry, 0, Math.PI / 2, 10);
  pushSeg(right - rx, bottom, 0.48, bottom, 10);
  return pts;
};

export const INITIAL_MAGIC_INK_SEEDS: readonly SeedStrokeSpec[] = [
  {
    brush: PASSIVE_INK_BRUSH,
    samples: lineSamples(0, 0.96, 1, 0.94, 0, 0.04, 6),
    target: { blockId: 'spec-intro', kind: 'text', text: 'May 12' },
  },
  {
    brush: MAGIC_INK_BRUSH,
    samples: lineSamples(0.06, 0.34, 0.32, 0.31, 0, -0.015),
    target: { blockId: 'spec-pricing', kind: 'block' },
  },
  {
    brush: MAGIC_INK_BRUSH,
    samples: lineSamples(0.05, 0.72, 0.31, 0.69, 0, 0.015),
    target: { blockId: 'spec-pricing', kind: 'block' },
  },
  {
    brush: MAGIC_INK_BRUSH,
    samples: lineSamples(0.15, -0.06, 0.135, 1.06, 0, 0),
    target: { blockId: 'spec-pricing', kind: 'block' },
  },
  {
    brush: MAGIC_INK_BRUSH,
    samples: lineSamples(0.25, -0.06, 0.235, 1.06, 0, 0),
    target: { blockId: 'spec-pricing', kind: 'block' },
  },
  {
    brush: MAGIC_INK_BRUSH,
    samples: [
      [0.03, 0.26, 0.55],
      [0.28, 0.24, 0.62],
      [0.54, 0.3, 0.6],
      [0.3, 0.44, 0.58],
      [0.06, 0.52, 0.62],
      [0.34, 0.56, 0.6],
      [0.6, 0.64, 0.62],
      [0.36, 0.76, 0.58],
      [0.12, 0.84, 0.55],
    ],
    target: { blockId: 'spec-filler', kind: 'block' },
  },
  {
    brush: MAGIC_INK_BRUSH,
    samples: loopSamples(),
    target: { blockId: 'spec-rollout', kind: 'block' },
  },
];

const escapeRegExp = (s: string) =>
  s.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const capitalize = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

export const BaseMagicHighlightPlugin = definePlugin({
  key: 'magicHighlight',
  build() {
    return [
      provide(pluginStoreFacet, {
        key: 'magicHighlight',
        initialState: (): {
          appliedWords: readonly string[];
          pendingWords: readonly string[];
        } => ({
          appliedWords: [],
          pendingWords: [],
        }),
      }),
      provide(decorationFacet, {
        decorate: {
          observe: ({
            refresh,
            store,
          }: {
            refresh: (opts: { nodeKeys: 'all' }) => void;
            store: StateStore<{
              appliedWords: readonly string[];
              pendingWords: readonly string[];
            }>;
          }) => store.subscribe(() => refresh({ nodeKeys: 'all' })),
          read: ({
            entry: [node, path],
            store,
          }: {
            entry: readonly [Descendant, Path];
            store: StateStore<{
              appliedWords: readonly string[];
              pendingWords: readonly string[];
            }>;
          }) => {
            if (!isTextNode(node) || !node.text) return [];
            const pending = store.get('pendingWords');
            const applied = store.get('appliedWords');
            if (pending.length === 0 && applied.length === 0) return [];

            const decorations: Decoration[] = [];
            const add = (
              words: readonly string[],
              kind: 'applied' | 'pending',
              className: string
            ) => {
              if (words.length === 0) return;
              const re = new RegExp(
                `\\b(?:${words.map(escapeRegExp).join('|')})\\b`,
                'giu'
              );
              for (const m of node.text.matchAll(re)) {
                const start = m.index ?? 0;
                const end = start + m[0].length;
                decorations.push({
                  attributes: { className, 'data-magic-match': kind },
                  key: `magic-${kind}:${path.join(',')}:${start}-${end}`,
                  range: {
                    anchor: { offset: start, path },
                    focus: { offset: end, path },
                  },
                });
              }
            };

            add(
              pending,
              'pending',
              'rounded-[3px] bg-violet-100/90 text-violet-900 underline decoration-violet-500/80 decoration-2 underline-offset-2 dark:bg-violet-950/60 dark:text-violet-200'
            );
            add(
              applied,
              'applied',
              'rounded-[3px] bg-violet-500/15 px-0.5 text-violet-950 dark:bg-violet-500/25 dark:text-violet-100'
            );
            return decorations;
          },
          static: false,
        },
        pluginKey: 'magicHighlight',
      }),
    ];
  },
});

type StrokeMetrics = Readonly<{
  h: number;
  isHorizontal: boolean;
  isLoop: boolean;
  isScribble: boolean;
  isSlice: boolean;
  isVertical: boolean;
  maxX: number;
  maxY: number;
  minX: number;
  minY: number;
  w: number;
}>;

const analyzeStroke = (samples: readonly InkSample[]): StrokeMetrics => {
  if (samples.length === 0) {
    return {
      h: 0,
      isHorizontal: false,
      isLoop: false,
      isScribble: false,
      isSlice: false,
      isVertical: false,
      maxX: 0,
      maxY: 0,
      minX: 0,
      minY: 0,
      w: 0,
    };
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let pathLen = 0;
  let area2 = 0;
  let dirX = 0;
  let runX = 0;
  let xReversals = 0;
  let dirY = 0;
  let runY = 0;
  let yReversals = 0;

  for (let i = 0; i < samples.length; i += 1) {
    const [x, y] = samples[i];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (i === 0) continue;
    const [px, py] = samples[i - 1];
    const dx = x - px;
    const dy = y - py;
    pathLen += Math.hypot(dx, dy);
    area2 += px * y - x * py;
    if (dx !== 0) {
      const s = dx > 0 ? 1 : -1;
      if (dirX === 0) {
        runX += dx;
        if (Math.abs(runX) >= 14) {
          dirX = runX > 0 ? 1 : -1;
          runX = 0;
        }
      } else if (s === dirX) {
        runX = 0;
      } else {
        runX += dx;
        if (Math.abs(runX) >= 14) {
          xReversals += 1;
          dirX = s;
          runX = 0;
        }
      }
    }
    if (dy !== 0) {
      const sy = dy > 0 ? 1 : -1;
      if (dirY === 0) {
        runY += dy;
        if (Math.abs(runY) >= 10) {
          dirY = runY > 0 ? 1 : -1;
          runY = 0;
        }
      } else if (sy === dirY) {
        runY = 0;
      } else {
        runY += dy;
        if (Math.abs(runY) >= 10) {
          yReversals += 1;
          dirY = sy;
          runY = 0;
        }
      }
    }
  }

  const [fx, fy] = samples[0];
  const [lx, ly] = samples.at(-1) ?? samples[0];
  area2 += lx * fy - fx * ly;
  const w = maxX - minX;
  const h = maxY - minY;
  const endDist = Math.hypot(lx - fx, ly - fy);
  const loopFill = (Math.abs(area2) * 0.5) / Math.max(1, w * h);

  const isLoop =
    w >= 40 &&
    h >= 22 &&
    xReversals <= 2 &&
    yReversals >= 1 &&
    yReversals <= 2 &&
    endDist <= Math.max(w, h) * 0.55 &&
    pathLen >= (w + h) * 1.6 &&
    loopFill >= 0.42;
  const isScribble = !isLoop && xReversals >= 2 && w >= 42;
  const isHorizontal = !isLoop && !isScribble && w >= 16 && w >= h * 1.55;
  const isVertical = !isLoop && !isScribble && h >= 18 && h >= w * 1.1;

  return {
    h,
    isHorizontal,
    isLoop,
    isScribble,
    isSlice: isVertical && endDist >= pathLen * 0.72,
    isVertical,
    maxX,
    maxY,
    minX,
    minY,
    w,
  };
};

const boxesNear = (a: StrokeMetrics, b: StrokeMetrics, pad: number) =>
  a.minX - pad <= b.maxX &&
  b.minX - pad <= a.maxX &&
  a.minY - pad <= b.maxY &&
  b.minY - pad <= a.maxY;

const wordSpanAt = (text: string, start: number, end: number) => {
  const a = Math.max(0, Math.min(text.length, start));
  const b = Math.max(a, Math.min(text.length, end));
  let best: { end: number; start: number; word: string } | null = null;
  let rank = -1e9;
  for (const m of text.matchAll(/\p{L}[\p{L}\p{N}'-]*/gu)) {
    const s = m.index ?? 0;
    const e = s + m[0].length;
    const ov = Math.min(e, Math.max(b, a + 1)) - Math.max(s, a);
    const r = ov > 0 ? 1000 + ov : -Math.abs((s + e) / 2 - (a + b) / 2);
    if (r > rank) {
      rank = r;
      best = { end: e, start: s, word: m[0] };
    }
  }
  return best;
};

const crossedWord = (
  mark: InkMark,
  readCopy: (id: string) => InkCopy | undefined
) => {
  for (const blk of mark.blocks) {
    const copy = readCopy(blk.copy);
    if (!copy?.text.trim()) continue;
    const run = blk.runs[0];
    if (run) {
      const span = wordSpanAt(
        copy.text,
        run.start,
        (blk.runs.at(-1) ?? run).end
      );
      if (span) return { ...span, blockId: copy.block };
    }
    if (copy.width > 0 && mark.samples.length > 0) {
      const mx =
        mark.samples.reduce((s, [x]) => s + x, 0) / mark.samples.length -
        blk.left;
      const i = Math.round(
        Math.max(0, Math.min(1, mx / copy.width)) * copy.text.length
      );
      const span = wordSpanAt(copy.text, i, i + 1);
      if (span) return { ...span, blockId: copy.block };
    }
  }
  return null;
};

const nearestBy = <T>(items: readonly T[], distance: (item: T) => number) =>
  [...items].sort((a, b) => distance(a) - distance(b)).at(0);

// The word gap a slice lands on, or null when it isn't a cut through one paragraph.
const slicedGap = (
  mark: InkMark,
  stroke: StrokeMetrics,
  readCopy: (id: string) => InkCopy | undefined
) => {
  if (mark.margin) return null;
  const midY = (stroke.minY + stroke.maxY) / 2;
  const lines = mark.blocks.flatMap((blk) => {
    const copy = readCopy(blk.copy);
    if (!copy) return [];
    return copy.lines.map((line, i) => ({
      blk,
      copy,
      line,
      midY: blk.top + line.top + line.height / 2,
      start: copy.lines[i - 1]?.end ?? 0,
    }));
  });
  const midX = (stroke.minX + stroke.maxX) / 2;
  const xCovered = lines.filter((l) => {
    const lx = midX - l.blk.left;
    return lx >= l.line.left - 12 && lx <= l.line.left + l.line.width + 12;
  });
  const hit = nearestBy(xCovered.length > 0 ? xCovered : lines, (l) =>
    Math.abs(l.midY - midY)
  );
  if (!hit) return null;

  const { blk, copy, line, start } = hit;
  const x = (stroke.minX + stroke.maxX) / 2 - blk.left;
  const overshoot = line.height * 0.75;
  const crossesText =
    Math.abs(hit.midY - midY) <= stroke.h / 2 &&
    x >= line.left - 12 &&
    x <= line.left + line.width + 12;
  const staysInBlock =
    stroke.minY >= blk.top - overshoot &&
    stroke.maxY <= blk.top + copy.height + overshoot;
  if (!crossesText || !staysInBlock) return null;

  const run = nearestBy(
    blk.runs.filter((r) => r.start >= start && r.end <= line.end),
    (r) => Math.abs(r.left + r.width / 2 - x)
  );
  const span = run ?? { ...line, start };
  const ratio = Math.max(0, Math.min(1, (x - span.left) / (span.width || 1)));
  const at = span.start + ratio * (span.end - span.start);
  const gap = nearestBy(
    [...copy.text.matchAll(/(?<=\S)\s+(?=\S)/gu)].map((m) => ({
      end: m.index + m[0].length,
      start: m.index,
    })),
    (g) => Math.min(Math.abs(g.start - at), Math.abs(g.end - at))
  );

  return gap ? { blockId: copy.block, offset: gap.end, text: copy.text } : null;
};

// A mark keeps the text it was drawn on, so shift its offset past later edits.
const liveOffsetOf = (drawnText: string, liveText: string, offset: number) => {
  if (liveText.startsWith(drawnText.slice(0, offset))) return offset;
  return liveText.endsWith(drawnText.slice(offset))
    ? liveText.length - (drawnText.length - offset)
    : null;
};

const primaryBlockOf = (
  mark: InkMark,
  readCopy: (id: string) => InkCopy | undefined
) => {
  for (const blk of mark.blocks) {
    const id = readCopy(blk.copy)?.block;
    if (id) return id;
  }
  return null;
};

const splitClauses = (raw: string) => {
  const cleaned = raw.trim().replace(/\.$/u, '');
  const colonIdx = cleaned.indexOf(':');
  const hasPrefix =
    colonIdx > 0 && colonIdx <= 24 && !cleaned.slice(0, colonIdx).includes(',');
  const prefix = hasPrefix ? cleaned.slice(0, colonIdx).trim() : '';
  const body = (hasPrefix ? cleaned.slice(colonIdx + 1) : cleaned).trim();
  const items = body
    .split(/\s*(?:;|,\s+and\s+|,)\s*/u)
    .map((s) => s.trim().replace(/^and\s+/iu, ''))
    .filter(Boolean);
  return { items, prefix };
};

export const parseParagraphToTable = (text: string) => {
  const { items, prefix } = splitClauses(text);
  const priceRe =
    /^(.+?)\s+([$€£]\d[\d.,/a-zA-Z]*)\s*(?:\(([^)]+)\)|[-–—]\s*(.+)|\s+(.+))?$/u;
  const priced = items
    .map((item) => item.match(priceRe))
    .filter((m): m is RegExpMatchArray => Boolean(m));
  if (items.length >= 2 && priced.length === items.length) {
    const hasNotes = priced.some((m) => Boolean(m[3] ?? m[4] ?? m[5]));
    return {
      headers: hasNotes ? ['Plan', 'Price', 'For'] : ['Plan', 'Price'],
      rows: priced.map((m) => {
        const note = (m[3] ?? m[4] ?? m[5] ?? '').trim();
        return hasNotes
          ? [m[1].trim(), m[2].trim(), capitalize(note)]
          : [m[1].trim(), m[2].trim()];
      }),
    };
  }
  const pairRe = /^([^:–—-]+?)\s*(?::|[-–—])\s*(.+)$/u;
  const paired = items
    .map((item) => item.match(pairRe))
    .filter((m): m is RegExpMatchArray => Boolean(m));
  if (items.length >= 2 && paired.length === items.length) {
    return {
      headers: [prefix || 'Item', 'Detail'],
      rows: paired.map((m) => [m[1].trim(), capitalize(m[2].trim())]),
    };
  }
  return {
    headers: [prefix || 'Item', 'Notes'],
    rows: (items.length > 0 ? items : [text.trim()]).map((item, i) => [
      `${i + 1}`,
      capitalize(item),
    ]),
  };
};

const makeTableNode = (
  id: string,
  headers: readonly string[],
  rows: ReadonlyArray<readonly string[]>
) => {
  const mkRow = (cells: readonly string[], header: boolean) => ({
    children: cells.map((text) => ({
      children: [
        {
          children: [header ? { bold: true, text } : { text }],
          type: 'paragraph',
        },
      ],
      header,
      type: 'tableCell',
    })),
    type: 'tableRow',
  });
  return {
    children: [mkRow(headers, true), ...rows.map((r) => mkRow(r, false))],
    id,
    type: 'table',
  };
};

export const classifyMagicMarks = (
  editor: Editor,
  overrides: {
    replacements?: Readonly<Record<string, string>>;
    structures?: Readonly<Record<string, StructureTarget>>;
  } = {}
): MagicAction[] => {
  const readCopy = (id: string) => inkCopy(editor, id);
  const marks = inkShownMarks(editor).filter(
    (m) => m.brush.color.toLowerCase() === MAGIC_INK_COLOR
  );
  if (marks.length === 0) return [];

  const metrics = new Map(marks.map((m) => [m.id, analyzeStroke(m.samples)]));
  const used = new Set<string>();
  const actions: MagicAction[] = [];

  const textBlock = (id: string) => {
    const node = nodesById(editor, id)?.node;
    if (!node || !isElementNode(node)) return null;
    if (node.type !== 'paragraph' && node.type !== 'heading') return null;
    return { node, text: nodeText(node) };
  };

  const straight = marks.filter((m) => {
    const s = metrics.get(m.id);
    return Boolean(s && (s.isHorizontal || s.isVertical));
  });
  const visited = new Set<string>();
  const tableBlocks = new Set<string>();
  for (const seed of straight) {
    if (visited.has(seed.id)) continue;
    const cluster: InkMark[] = [];
    const queue = [seed];
    visited.add(seed.id);
    while (queue.length > 0) {
      const cur = queue.shift();
      if (!cur) break;
      cluster.push(cur);
      const cm = metrics.get(cur.id);
      if (!cm) continue;
      for (const other of straight) {
        const om = metrics.get(other.id);
        if (!visited.has(other.id) && om && boxesNear(cm, om, 36)) {
          visited.add(other.id);
          queue.push(other);
        }
      }
    }
    const crossing = cluster.filter((m) => {
      const a = metrics.get(m.id);
      return cluster.some((other) => {
        const b = metrics.get(other.id);
        return a && b && a.isVertical !== b.isVertical && boxesNear(a, b, 8);
      });
    });
    const blockId = crossing
      .map((m) => primaryBlockOf(m, readCopy))
      .find((id): id is string => Boolean(id && textBlock(id)));
    const targetBlk = blockId ? textBlock(blockId) : null;
    if (!blockId || !targetBlk || tableBlocks.has(blockId)) continue;

    const grid = cluster.filter(
      (m) => crossing.includes(m) || primaryBlockOf(m, readCopy) === blockId
    );
    tableBlocks.add(blockId);
    for (const m of grid) used.add(m.id);
    actions.push({
      blockId,
      kind: 'to-table',
      markIds: grid.map((m) => m.id),
      rowCount: parseParagraphToTable(targetBlk.text).rows.length,
    });
  }

  const rewrites = new Map<
    string,
    {
      blockId: string;
      end: number;
      fromWord: string;
      markIds: string[];
      start: number;
    }
  >();
  const structuredBlocks = new Set<string>();
  const deletedBlocks = new Set<string>();

  for (const mark of marks) {
    if (used.has(mark.id)) continue;
    const s = metrics.get(mark.id);
    const blockId = primaryBlockOf(mark, readCopy);
    if (!s || !blockId) continue;

    if (
      s.isLoop &&
      !tableBlocks.has(blockId) &&
      !structuredBlocks.has(blockId)
    ) {
      const blk = textBlock(blockId);
      if (!blk) continue;
      structuredBlocks.add(blockId);
      const target =
        overrides.structures?.[blockId] ??
        (splitClauses(blk.text).items.length >= 2 ? 'bullets' : 'callout');
      actions.push({
        blockId,
        kind: 'structure-block',
        markIds: [mark.id],
        target,
      });
      continue;
    }

    if (
      s.isScribble &&
      !tableBlocks.has(blockId) &&
      !structuredBlocks.has(blockId) &&
      !deletedBlocks.has(blockId)
    ) {
      if (!textBlock(blockId)) continue;
      deletedBlocks.add(blockId);
      actions.push({ blockId, kind: 'delete-block', markIds: [mark.id] });
      continue;
    }

    if (s.isHorizontal && s.w <= 150) {
      const hit = crossedWord(mark, readCopy);
      if (!hit) continue;
      const key = hit.word.toLowerCase();
      const prev = rewrites.get(key);
      if (prev) prev.markIds.push(mark.id);
      else {
        rewrites.set(key, {
          blockId: hit.blockId,
          end: hit.end,
          fromWord: hit.word,
          markIds: [mark.id],
          start: hit.start,
        });
      }
    }
  }

  const splits = new Map<
    string,
    { blockId: string; markIds: string[]; offset: number }
  >();
  for (const mark of marks) {
    const s = metrics.get(mark.id);
    if (!s?.isSlice || used.has(mark.id)) continue;
    const gap = slicedGap(mark, s, readCopy);
    const blk = gap && textBlock(gap.blockId);
    if (
      !blk ||
      blk.node.type !== 'paragraph' ||
      tableBlocks.has(gap.blockId) ||
      structuredBlocks.has(gap.blockId) ||
      deletedBlocks.has(gap.blockId)
    ) {
      continue;
    }
    const offset = liveOffsetOf(gap.text, blk.text, gap.offset);
    if (offset === null) continue;
    const key = `${gap.blockId}:${offset}`;
    const prev = splits.get(key);
    if (prev) prev.markIds.push(mark.id);
    else {
      splits.set(key, { blockId: gap.blockId, markIds: [mark.id], offset });
    }
  }
  for (const split of splits.values()) {
    actions.push({ ...split, kind: 'split-block' });
  }

  const children = childrenGet(editor);
  for (const [key, rw] of rewrites) {
    const count = findTextMatches(children, rw.fromWord, {
      wholeWord: true,
    }).length;
    if (count === 0) continue;
    actions.push({
      blockId: rw.blockId,
      count,
      end: rw.end,
      fromWord: rw.fromWord,
      key,
      kind: 'rewrite-word',
      markIds: rw.markIds,
      start: rw.start,
      toWord: overrides.replacements?.[key] ?? '',
    });
  }

  return actions;
};

export const isActionRunnable = (action: MagicAction) =>
  action.kind !== 'rewrite-word' || action.toWord.trim().length > 0;

export const executeMagicActions = (
  editor: Editor,
  actions: readonly MagicAction[]
) => {
  const runnable = actions.filter(isActionRunnable);
  if (runnable.length === 0) {
    return {
      appliedCount: 0,
      rewrittenWords: [] as string[],
      summary: 'Draw violet Magic ink, then Play.',
    };
  }

  const allMarkIds = [...new Set(runnable.flatMap((a) => a.markIds))];
  const rewrittenWords: string[] = [];
  const summary: string[] = [];

  editor.update((tx) => {
    tx.history.newBatch();
    if (allMarkIds.length > 0) {
      const round = inkSubmitRound(tx, allMarkIds, { status: 'pending' });
      inkSetDigitized(tx, allMarkIds, {
        at: Date.now(),
        by: 'ai',
        ...(round ? { roundId: round.id } : {}),
      });
    }

    // Splits run before anything shifts a path, from the last cut up, so each
    // offset still holds and ink on a trailing half follows its words.
    const splits = runnable
      .filter((action) => action.kind === 'split-block')
      .map((action) => ({
        ...action,
        path: nodesById(tx, action.blockId)?.path ?? [],
      }))
      .sort((a, b) => pathCompare(b.path, a.path) || b.offset - a.offset);
    for (const { blockId, offset } of splits) {
      const entry = nodesById(tx, blockId);
      if (!entry) continue;
      const head = nodeText(entry.node).slice(0, offset).trimEnd();
      const anchor = pointAtOffset(entry.node, entry.path, head.length);
      const focus = pointAtOffset(entry.node, entry.path, offset);
      if (!anchor || !focus) continue;
      textDelete(tx, { at: { anchor, focus } });
      nodesSplit(tx, {
        always: true,
        at: anchor,
        match: (_node: unknown, path: Path) => pathEquals(path, entry.path),
      });
      summary.push('Split');
    }

    // Structural transforms run before word rewrites, which then also update new table/list/callout text.
    for (const action of runnable) {
      if (action.kind === 'to-table') {
        const entry = nodesById(tx, action.blockId);
        if (!entry) continue;
        const { headers, rows } = parseParagraphToTable(nodeText(entry.node));
        nodesRemove(tx, { at: entry.path });
        nodesInsert(
          tx,
          makeTableNode(`${action.blockId}-table`, headers, rows),
          { at: entry.path }
        );
        summary.push('Table');
      } else if (action.kind === 'structure-block') {
        const entry = nodesById(tx, action.blockId);
        if (!entry) continue;
        const text = nodeText(entry.node);
        const at = entry.path;
        nodesRemove(tx, { at });
        if (action.target === 'callout') {
          nodesInsert(
            tx,
            {
              children: [{ children: [{ text }], type: 'paragraph' }],
              icon: '💡',
              id: `${action.blockId}-callout`,
              type: 'callout',
              variant: 'info',
            },
            { at }
          );
          summary.push('Callout');
        } else {
          const { items, prefix } = splitClauses(text);
          const listBlocks = [
            ...(prefix
              ? [
                  {
                    children: [{ bold: true, text: prefix }],
                    id: `${action.blockId}-label`,
                    type: 'paragraph',
                  },
                ]
              : []),
            ...(items.length > 0 ? items : [text]).map((item, i) => ({
              children: [{ text: capitalize(item) }],
              id: `${action.blockId}-li-${i + 1}`,
              indent: 1,
              listType: 'bulleted',
              type: 'paragraph',
            })),
          ];
          for (const [i, blk] of listBlocks.entries()) {
            nodesInsert(tx, blk, { at: [at[0] + i] });
          }
          summary.push(`${items.length || 1} bullets`);
        }
      } else if (action.kind === 'delete-block') {
        if (tx.children().length <= 1) continue;
        const entry = nodesById(tx, action.blockId);
        if (!entry) continue;
        nodesRemove(tx, { at: entry.path });
        summary.push('1 cut');
      }
    }

    for (const action of runnable) {
      if (action.kind !== 'rewrite-word') continue;
      const rep = action.toWord.trim();
      const hits = findTextMatches(tx.children(), action.fromWord, {
        wholeWord: true,
      });
      for (const m of [...hits].reverse()) {
        textDelete(tx, { at: { anchor: m.anchor, focus: m.focus } });
        textInsert(tx, applyPreserveCase(m.text, rep), { at: m.anchor });
      }
      if (hits.length > 0) {
        rewrittenWords.push(rep);
        summary.push(`${hits.length}× ${rep}`);
      }
    }
  });

  return {
    appliedCount: summary.length,
    rewrittenWords: [...new Set(rewrittenWords)],
    summary: summary.join(' · ') || 'Applied magic ink.',
  };
};
