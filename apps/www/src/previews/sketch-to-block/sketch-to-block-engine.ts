import {
  type Editor,
  type EditorDocumentValue,
  ElementApi,
  HistoryPlugin,
  NodeApi,
  type NodeKey,
} from 'platejs';
import { BaseBoardPlugin, type BoardPlace } from 'platejs/board';

import {
  createPricingLiveBlockSpec,
  createTrackerLiveBlockSpec,
  LIVE_BLOCK_TYPE,
  type LiveBlockSpec,
  liveBlockDocStateSet,
  liveBlockSessionStateSet,
  migrateSketchBlockNode,
  type PricingTierSeed,
  sanitizeLiveBlockSpec,
  type TrackerItemSeed,
} from '@/registry/components/editor/live-block-engine';

/** Seeded sketch the demo board opens on. */
export type SketchBoardPresetId = 'pricing' | 'tracker';

/** Workflow state of one tracker row. */
export type SketchTrackerStatus = 'blocked' | 'done' | 'in_progress' | 'todo';

/** A board shape as the sketch compiler reads it, in board coordinates. */
export type SketchBoardShape = Readonly<{
  fill: string;
  height: number;
  id: string;
  lines: readonly string[];
  strokeColor: string;
  text: string;
  type: string;
  width: number;
  x: number;
  y: number;
}>;

/** Axis-aligned box in board coordinates. */
export type SketchBounds = Readonly<{
  height: number;
  width: number;
  x: number;
  y: number;
}>;

/** A closed lasso and the board shapes it encloses. */
export type SketchLassoSelection = Readonly<{
  bounds: SketchBounds;
  points: readonly BoardPlace[];
  shapeIds: readonly string[];
  shapes: readonly SketchBoardShape[];
  summary: string;
}>;

/**
 * The board shape behind each control of a compiled live block, so a change on
 * either side can point at its twin. Tier and item maps are keyed by the
 * compiled tier or item id.
 */
export type SketchBoardLinks = Readonly<{
  billingShapeId: string | null;
  seatsShapeId: string | null;
  tierShapeIds: Readonly<Record<string, string>>;
  trackerHeaderShapeId: string | null;
  trackerItemShapeIds: Readonly<Record<string, string>>;
}>;

/** A compiled live block spec with the board shapes behind its controls. */
export type SketchCompileResult = Readonly<{
  links: SketchBoardLinks;
  spec: LiveBlockSpec;
}>;

const EMPTY_LINKS: SketchBoardLinks = {
  billingShapeId: null,
  seatsShapeId: null,
  tierShapeIds: {},
  trackerHeaderShapeId: null,
  trackerItemShapeIds: {},
};

/** Block id of the embedded sketch board. */
export const SKETCH_BOARD_ID = 'sketch-board';

/** Child root that holds the sketch board's shapes. */
export const SKETCH_BOARD_ROOT = 'board:sketch';

/** Block id of the paragraph the first generated block replaces. */
export const SKETCH_OUTPUT_PLACEHOLDER_ID = 'sketch-output-placeholder';

/** Text of the placeholder paragraph under the board. */
export const SKETCH_OUTPUT_PLACEHOLDER =
  'Circle the sketch above to turn it into a live Plate block here.';

const MAX_TIERS = 6;
const MAX_ITEMS = 12;
const MAX_FEATURES = 5;
const MAX_PRICE = 100_000;
const DEFAULT_DISCOUNT = 20;

const DEFAULT_TIERS: ReadonlyArray<
  Readonly<{
    features: readonly string[];
    name: string;
    price: number;
    tagline: string;
  }>
> = [
  {
    features: ['MIT core', 'Copied UI'],
    name: 'Starter',
    price: 0,
    tagline: 'For side projects',
  },
  {
    features: ['Blueprints', 'Deploy skills'],
    name: 'Pro',
    price: 149,
    tagline: 'For shipping teams',
  },
  {
    features: ['Security CI', 'Field ACLs'],
    name: 'Business',
    price: 499,
    tagline: 'For regulated orgs',
  },
  {
    features: ['SSO', 'Audit log'],
    name: 'Enterprise',
    price: 999,
    tagline: 'For large rollouts',
  },
  {
    features: ['Dedicated CSM'],
    name: 'Scale',
    price: 1999,
    tagline: 'For platform teams',
  },
  {
    features: ['Custom terms'],
    name: 'Custom',
    price: 3999,
    tagline: 'Let’s talk',
  },
];

const DEFAULT_ETAS = [
  'Dec 4',
  'Dec 9',
  'Dec 12',
  'Dec 18',
  'Jan 6',
  'Jan 13',
  'Jan 20',
  'Jan 27',
  'Feb 3',
  'Feb 10',
  'Feb 17',
  'Feb 24',
];

const SKETCH_SEATS_SHAPE_ID = 'sketch-seats';
const TOGGLE_PATTERN = /\b(monthly|yearly|annual|annually)\b|%/i;
const SEATS_PATTERN = /\bseats?\b/i;
const PRICE_PATTERN = /\$\s*([\d,]+(?:\.\d+)?)/;
const ETA_PATTERN =
  /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}\b/i;
const STATUS_PATTERNS: ReadonlyArray<readonly [SketchTrackerStatus, RegExp]> = [
  ['in_progress', /\b(in[\s-]?progress|doing|wip|active)\b/i],
  ['done', /\b(done|shipped|complete[d]?)\b|✓|✅/i],
  ['blocked', /\b(blocked|stuck)\b/i],
  ['todo', /\b(todo|to do|to-do|next|backlog)\b/i],
];

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Plain text with markup, script bodies, protocol handlers and control
 * characters removed, trimmed to `max` characters.
 */
export const sanitizeSketchText = (value: unknown, max = 80): string => {
  if (typeof value !== 'string') return '';

  const printable = Array.from(value, (char) => {
    const code = char.charCodeAt(0);

    return code < 32 || code === 127 ? ' ' : char;
  }).join('');

  return printable
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<[^>]*>?/g, '')
    .replace(/\b(?:javascript|vbscript|data)\s*:/gi, '')
    .replace(/\bon[a-z]+\s*=/gi, '')
    .replace(/[<>`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
};

const sanitizeId = (value: unknown, fallback: string) => {
  const id =
    typeof value === 'string'
      ? value
          .toLowerCase()
          .replace(/[^a-z0-9_-]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 40)
      : '';

  return id || fallback;
};

const uniqueIds = <T extends Readonly<{ id: string }>>(
  entries: readonly T[]
): T[] => {
  const seen = new Set<string>();

  return entries.map((entry, index) => {
    let { id } = entry;

    if (seen.has(id)) id = `${id}-${index + 1}`;
    seen.add(id);

    return id === entry.id ? entry : { ...entry, id };
  });
};

const paragraph = (text: string) => ({
  children: [{ text }],
  type: 'paragraph',
});

const sketchGeo = (
  shapeId: string,
  zIndex: string,
  box: SketchBounds,
  lines: readonly string[],
  style: Readonly<{
    fill?: string;
    strokeColor?: string;
    textSize?: string;
  }> = {}
) => ({
  children: lines.map(paragraph),
  dash: 'dashed',
  fill: style.fill ?? 'none',
  geo: 'rectangle',
  place: { x: box.x, y: box.y },
  shapeId,
  size: { height: box.height, width: box.width },
  strokeColor: style.strokeColor ?? 'grey',
  textSize: style.textSize ?? 'm',
  type: 'boardGeo',
  zIndex,
});

// A stroke's points are [x, y, pressure] fractions of its box inset by the
// pen's 6px reach, so the seeded underline is drawn in a 132x22 box.
const UNDERLINE_POINTS = Array.from({ length: 14 }, (_, index) => {
  const t = index / 13;

  return [
    Math.round(t * 10_000) / 10_000,
    Math.round((0.5 + 0.42 * Math.sin(t * Math.PI * 3.2)) * 10_000) / 10_000,
    Math.round((0.45 + 0.3 * Math.sin(t * Math.PI)) * 100) / 100,
  ];
}).flat();

const PRICING_SHAPES = [
  sketchGeo(
    'sketch-toggle',
    'a0',
    { height: 38, width: 224, x: 18, y: 16 },
    ['Monthly / Yearly -20%'],
    { strokeColor: 'violet', textSize: 's' }
  ),
  {
    children: [paragraph('5 seats')],
    fill: 'yellow',
    place: { x: 386, y: 12 },
    shapeId: 'sketch-seats',
    size: { height: 44, width: 116 },
    textSize: 's',
    type: 'boardNote',
    zIndex: 'a1',
  },
  sketchGeo(
    'sketch-tier-starter',
    'a2',
    { height: 184, width: 152, x: 18, y: 72 },
    ['Starter', '$0 /mo', 'MIT core', 'Copied UI']
  ),
  sketchGeo(
    'sketch-tier-pro',
    'a3',
    { height: 184, width: 152, x: 184, y: 72 },
    ['Pro ★', '$149 /mo', 'Blueprints', 'Deploy skills'],
    { fill: 'violet', strokeColor: 'violet' }
  ),
  sketchGeo(
    'sketch-tier-business',
    'a4',
    { height: 184, width: 152, x: 350, y: 72 },
    ['Business', '$499 /mo', 'Security CI', 'Field ACLs']
  ),
  {
    children: [{ text: '' }],
    place: { x: 194, y: 256 },
    points: UNDERLINE_POINTS,
    shapeId: 'sketch-underline',
    size: { height: 22, width: 132 },
    strokeColor: 'violet',
    type: 'boardStroke',
    zIndex: 'a5',
  },
];

const trackerNote = (
  shapeId: string,
  zIndex: string,
  place: BoardPlace,
  fill: string,
  lines: readonly string[]
) => ({
  children: lines.map(paragraph),
  fill,
  place,
  shapeId,
  size: { height: 86, width: 228 },
  textSize: 's',
  type: 'boardNote',
  zIndex,
});

const TRACKER_SHAPES = [
  {
    autoSize: false,
    children: [paragraph('Q2 Launch Tracker')],
    place: { x: 20, y: 14 },
    shapeId: 'sketch-tracker-title',
    size: { height: 32, width: 228 },
    textSize: 'l',
    type: 'boardText',
    zIndex: 'a0',
  },
  trackerNote('sketch-card-stripe', 'a1', { x: 20, y: 56 }, 'green', [
    'Stripe checkout',
    '@maya · Done',
  ]),
  trackerNote('sketch-card-mobile', 'a2', { x: 266, y: 56 }, 'yellow', [
    'Mobile diff UI',
    '@kenji · In Progress',
  ]),
  trackerNote('sketch-card-csp', 'a3', { x: 20, y: 158 }, 'yellow', [
    'CSP sandbox CI',
    '@sofia · In Progress',
  ]),
  trackerNote('sketch-card-launch', 'a4', { x: 266, y: 158 }, 'blue', [
    'Launch X thread',
    '@liam · Todo',
  ]),
];

/** Key of the board block `boardId`, or of the document's first board. */
export const findSketchBoardKey = (
  editor: Editor,
  boardId = SKETCH_BOARD_ID
): NodeKey | null => {
  const boardType = editor.plugin(BaseBoardPlugin).schema.type;
  const entry = editor.read.nodes.byId(boardId);

  if (
    entry &&
    ElementApi.isElement(entry.node) &&
    entry.node.type === boardType
  ) {
    return editor.key(entry.node);
  }

  const first = editor.read
    .value()
    .children.find(
      (node) => ElementApi.isElement(node) && node.type === boardType
    );

  return first ? editor.key(first) : null;
};

/** Read every shape of a board block, with its text split into lines. */
export const readBoardSketchShapes = (
  editor: Editor,
  boardKey: NodeKey
): SketchBoardShape[] =>
  editor
    .plugin(BaseBoardPlugin)
    .read.shapes(boardKey)
    .flatMap((entry) => {
      if (entry.kind !== 'shape') return [];

      const { node } = entry;
      const lines = node.children.flatMap((child) => {
        if (!ElementApi.isElement(child)) return [];

        const text = NodeApi.string(child).trim();

        return text ? [text] : [];
      });

      return [
        {
          fill: typeof node.fill === 'string' ? node.fill : 'none',
          height: entry.size.height,
          id: entry.id,
          lines,
          strokeColor:
            typeof node.strokeColor === 'string' ? node.strokeColor : '',
          text: lines.join('\n'),
          type: node.type,
          width: entry.size.width,
          x: entry.place.x,
          y: entry.place.y,
        },
      ];
    });

const boundsOf = (points: readonly BoardPlace[]): SketchBounds => {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);

  return { height: Math.max(...ys) - y, width: Math.max(...xs) - x, x, y };
};

const polygonArea = (points: readonly BoardPlace[]) => {
  let sum = 0;

  for (let index = 0; index < points.length; index += 1) {
    const a = points[index];
    const b = points[(index + 1) % points.length];

    sum += a.x * b.y - b.x * a.y;
  }

  return Math.abs(sum) / 2;
};

const windingAngle = (points: readonly BoardPlace[], bounds: SketchBounds) => {
  const cx = bounds.x + bounds.width / 2;
  const cy = bounds.y + bounds.height / 2;
  const minRadius = Math.min(bounds.width, bounds.height) * 0.1;
  let total = 0;
  let previous: number | null = null;

  for (const point of points) {
    if (Math.hypot(point.x - cx, point.y - cy) < minRadius) continue;

    const angle = Math.atan2(point.y - cy, point.x - cx);

    if (previous !== null) {
      let delta = angle - previous;

      if (delta > Math.PI) delta -= 2 * Math.PI;
      if (delta < -Math.PI) delta += 2 * Math.PI;
      total += delta;
    }
    previous = angle;
  }

  return Math.abs(total);
};

const segmentsCross = (
  a: BoardPlace,
  b: BoardPlace,
  c: BoardPlace,
  d: BoardPlace
) => {
  const cross = (p: BoardPlace, q: BoardPlace, r: BoardPlace) =>
    (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);

  return d1 * d2 < 0 && d3 * d4 < 0;
};

const selfIntersects = (points: readonly BoardPlace[]) => {
  const step = Math.max(1, Math.floor(points.length / 80));
  const sampled = points.filter((_, index) => index % step === 0);

  for (let i = 0; i < sampled.length - 1; i += 1) {
    for (let j = i + 2; j < sampled.length - 1; j += 1) {
      if (
        segmentsCross(sampled[i], sampled[i + 1], sampled[j], sampled[j + 1])
      ) {
        return true;
      }
    }
  }

  return false;
};

const pointInPolygon = (point: BoardPlace, polygon: readonly BoardPlace[]) => {
  let inside = false;

  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const a = polygon[i];
    const b = polygon[j];

    if (
      a.y > point.y !== b.y > point.y &&
      point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x
    ) {
      inside = !inside;
    }
  }

  return inside;
};

const overlapRatio = (shape: SketchBoardShape, bounds: SketchBounds) => {
  const width =
    Math.min(shape.x + shape.width, bounds.x + bounds.width) -
    Math.max(shape.x, bounds.x);
  const height =
    Math.min(shape.y + shape.height, bounds.y + bounds.height) -
    Math.max(shape.y, bounds.y);
  const area = shape.width * shape.height;

  return width <= 0 || height <= 0 || area <= 0 ? 0 : (width * height) / area;
};

const isStroke = (shape: SketchBoardShape) => shape.type === 'boardStroke';

const isCardSized = (shape: SketchBoardShape) =>
  isStroke(shape)
    ? shape.width >= 48 && shape.height >= 48
    : shape.height >= 60 && shape.width >= 60;

/**
 * Whether a shape is the seat-count sticky: the seeded one, a small shape that
 * reads like `12 seats`, or a small sticky holding only a number.
 */
export const isSeatsShape = (shape: SketchBoardShape) =>
  shape.id === SKETCH_SEATS_SHAPE_ID ||
  (!isStroke(shape) &&
    !isCardSized(shape) &&
    ((SEATS_PATTERN.test(shape.text) && /\d/.test(shape.text)) ||
      (shape.type === 'boardNote' && /^\s*\d{1,3}\s*$/.test(shape.text))));

const isCardShape = (shape: SketchBoardShape) =>
  isCardSized(shape) && !isSeatsShape(shape);

const isToggleShape = (shape: SketchBoardShape) =>
  !isStroke(shape) &&
  !isCardSized(shape) &&
  !isSeatsShape(shape) &&
  TOGGLE_PATTERN.test(shape.text);

const plural = (count: number, noun: string) =>
  count === 1
    ? `1 ${noun}`
    : `${count} ${noun}${noun.endsWith('x') ? 'es' : 's'}`;

/** Short description of what a set of sketch shapes holds, for the scan pill. */
export const describeSketchShapes = (shapes: readonly SketchBoardShape[]) => {
  const cards = shapes.filter(isCardShape);
  const notes = cards.filter((shape) => shape.type === 'boardNote').length;
  const boxes = cards.length - notes;
  const parts: string[] = [];

  if (boxes > 0) parts.push(plural(boxes, 'box'));
  if (notes > 0) parts.push(plural(notes, 'card'));
  if (shapes.some(isToggleShape)) parts.push('billing toggle');
  if (shapes.some((shape) => shape.type === 'boardText' && shape.text)) {
    parts.push('header');
  }
  if (parts.length === 0) parts.push(plural(shapes.length, 'shape'));

  return parts.join(' + ');
};

/**
 * Shapes a lasso, closed or still being drawn, holds: those whose center it
 * encloses or whose box its bounds cover by at least a quarter.
 */
export const findShapesInLasso = (
  points: readonly BoardPlace[],
  shapes: readonly SketchBoardShape[]
): SketchBoardShape[] => {
  if (points.length < 3) return [];

  const bounds = boundsOf(points);

  return shapes.filter((shape) => {
    const center = {
      x: shape.x + shape.width / 2,
      y: shape.y + shape.height / 2,
    };

    return (
      pointInPolygon(center, points) || overlapRatio(shape, bounds) >= 0.25
    );
  });
};

/**
 * A hand-drawn-looking loop around every shape, starting at the top left and
 * overshooting its start, for the one-tap Make Real sweep.
 */
export const createLassoAround = (
  shapes: readonly SketchBoardShape[],
  padding = 14
): BoardPlace[] => {
  if (shapes.length === 0) return [];

  const left = Math.min(...shapes.map((shape) => shape.x)) - padding;
  const top = Math.min(...shapes.map((shape) => shape.y)) - padding;
  const right =
    Math.max(...shapes.map((shape) => shape.x + shape.width)) + padding;
  const bottom =
    Math.max(...shapes.map((shape) => shape.y + shape.height)) + padding;
  const cx = (left + right) / 2;
  const cy = (top + bottom) / 2;
  // An ellipse through the box's corners: the box scaled by √2.
  const rx = ((right - left) / 2) * Math.SQRT2 * 0.94;
  const ry = ((bottom - top) / 2) * Math.SQRT2 * 0.94;
  const count = 72;

  return Array.from({ length: count + 6 }, (_, index) => {
    const angle = Math.PI * 1.25 + (index / count) * Math.PI * 2;
    const wobble = 1 + 0.018 * Math.sin(index * 0.7);

    return {
      x: Math.round((cx + rx * wobble * Math.cos(angle)) * 10) / 10,
      y: Math.round((cy + ry * wobble * Math.sin(angle)) * 10) / 10,
    };
  });
};

/**
 * Read a freehand lasso. Return null for a tap, a straight line or a stroke
 * that does not loop; otherwise return the loop with the shapes whose center
 * it encloses or whose box it covers by at least a quarter.
 */
export const classifyLassoSelection = (
  points: readonly BoardPlace[],
  shapes: readonly SketchBoardShape[]
): SketchLassoSelection | null => {
  if (points.length < 4) return null;

  const bounds = boundsOf(points);

  if (bounds.width < 40 || bounds.height < 30) return null;
  // A line, however long, encloses no area.
  if (polygonArea(points) < bounds.width * bounds.height * 0.15) return null;

  const first = points[0];
  const last = points.at(-1) ?? first;
  const gap = Math.hypot(last.x - first.x, last.y - first.y);
  const diagonal = Math.hypot(bounds.width, bounds.height);
  const closed =
    windingAngle(points, bounds) >= 2.8 ||
    selfIntersects(points) ||
    gap <= diagonal * 0.75;

  if (!closed) return null;

  const enclosed = findShapesInLasso(points, shapes);

  return {
    bounds,
    points,
    shapeIds: enclosed.map((shape) => shape.id),
    shapes: enclosed,
    summary: describeSketchShapes(enclosed),
  };
};

const statusOf = (text: string): SketchTrackerStatus | null =>
  STATUS_PATTERNS.find(([, pattern]) => pattern.test(text))?.[0] ?? null;

const byReadingOrder = (a: SketchBoardShape, b: SketchBoardShape) =>
  Math.round(a.y / 48) - Math.round(b.y / 48) || a.x - b.x;

const isHighlighted = (shape: SketchBoardShape) =>
  shape.text.includes('★') ||
  shape.text.includes('*') ||
  (shape.fill !== 'none' && shape.fill !== '' && shape.type === 'boardGeo') ||
  shape.strokeColor === 'violet';

const compilePricing = (
  shapes: readonly SketchBoardShape[]
): SketchCompileResult => {
  const toggle = shapes.find(isToggleShape);
  const discountMatch = toggle?.text.match(/(\d{1,2})\s*%/);
  const annualDiscountPct = discountMatch
    ? clamp(Number(discountMatch[1]), 0, 90)
    : DEFAULT_DISCOUNT;
  const seatsShape = shapes.find(isSeatsShape);
  const seatsMatch = seatsShape?.text.match(/\d{1,6}/);
  const seats = seatsMatch ? clamp(Number(seatsMatch[0]), 1, 999) : 1;
  const cards = shapes
    .filter(isCardShape)
    .sort((a, b) => a.x - b.x || a.y - b.y)
    .slice(0, MAX_TIERS);
  const sources = cards.length > 0 ? cards : [null, null, null];
  const ladder = sources.length === 2 ? [0, 1] : sources.map((_, i) => i);
  const anyHighlighted = cards.some(isHighlighted);
  const tiers = uniqueIds(
    sources.map((card, index): PricingTierSeed => {
      const lines = card?.lines ?? [];
      const priceLine = lines.find((line) => PRICE_PATTERN.test(line));
      const priceMatch = priceLine?.match(PRICE_PATTERN);
      const nameLine = lines.find(
        (line) => line !== priceLine && !TOGGLE_PATTERN.test(line)
      );
      const sketchedName = sanitizeSketchText(
        nameLine?.replace(/[★*]/g, ''),
        32
      );
      // A known tier keeps its own tagline wherever its card is dragged.
      const fallback =
        DEFAULT_TIERS.find(
          (tier) => tier.name.toLowerCase() === sketchedName.toLowerCase()
        ) ??
        DEFAULT_TIERS[ladder[index]] ??
        DEFAULT_TIERS[0];
      const name = sketchedName || fallback.name;
      const sketchedFeatures = lines
        .filter((line) => line !== priceLine && line !== nameLine)
        .map((line) => sanitizeSketchText(line, 48))
        .filter(Boolean);
      const monthlyPrice = priceMatch
        ? Math.round(
            clamp(Number(priceMatch[1].replace(/,/g, '')) || 0, 0, MAX_PRICE)
          )
        : fallback.price;
      const highlighted = anyHighlighted
        ? Boolean(card && isHighlighted(card))
        : sources.length >= 3 && index === Math.floor((sources.length - 1) / 2);

      return {
        description: monthlyPrice === 0 ? 'Free forever' : fallback.tagline,
        features: (sketchedFeatures.length > 0
          ? sketchedFeatures
          : fallback.features
        ).slice(0, MAX_FEATURES),
        ...(highlighted ? { highlighted: true } : {}),
        id: sanitizeId(name, `tier-${index + 1}`),
        monthlyPrice,
        name,
      };
    })
  );
  const selectedTier = (tiers.find((tier) => tier.highlighted) ?? tiers[0]).id;

  return {
    links: {
      ...EMPTY_LINKS,
      billingShapeId: toggle?.id ?? null,
      seatsShapeId: seatsShape?.id ?? null,
      tierShapeIds: Object.fromEntries(
        cards.map((card, index) => [tiers[index].id, card.id])
      ),
    },
    spec: createPricingLiveBlockSpec({
      annualDiscountPct,
      billing: 'monthly',
      seats,
      selectedTier,
      subtitle: `Compiled from ${plural(Math.max(cards.length, 1), 'sketched box')}`,
      tiers,
      title: 'Pricing',
    }),
  };
};

const compileTracker = (
  shapes: readonly SketchBoardShape[]
): SketchCompileResult => {
  const header =
    shapes.find((shape) => shape.type === 'boardText' && shape.text) ??
    shapes.find(
      (shape) => !isCardShape(shape) && /tracker|launch/i.test(shape.text)
    );
  const cards = shapes
    .filter((shape) => shape !== header && isCardShape(shape))
    .sort(byReadingOrder)
    .slice(0, MAX_ITEMS);
  const sources = cards.length > 0 ? cards : [null, null, null];
  const items = uniqueIds(
    sources.map((card, index): TrackerItemSeed => {
      const tokens = (card?.lines ?? [])
        .flatMap((line) => line.split(/\s*[·•|—]\s*/))
        .map((token) => token.trim())
        .filter(Boolean);
      const owner = tokens.find((token) => token.startsWith('@'));
      const statusToken = tokens.find((token) => statusOf(token) !== null);
      const etaToken = tokens.find((token) => ETA_PATTERN.test(token));
      const title = tokens.find(
        (token) =>
          token !== owner && token !== statusToken && token !== etaToken
      );

      return {
        eta: sanitizeSketchText(etaToken, 16) || (DEFAULT_ETAS[index] ?? ''),
        id: sanitizeId(title, `item-${index + 1}`),
        owner: sanitizeSketchText(owner, 24) || '@you',
        status: (statusToken && statusOf(statusToken)) || 'todo',
        title: sanitizeSketchText(title, 60) || `Untitled task ${index + 1}`,
      };
    })
  );

  return {
    links: {
      ...EMPTY_LINKS,
      trackerHeaderShapeId: header?.id ?? null,
      trackerItemShapeIds: Object.fromEntries(
        cards.map((card, index) => [items[index].id, card.id])
      ),
    },
    spec: createTrackerLiveBlockSpec({
      filter: 'all',
      items,
      subtitle: `Compiled from ${plural(Math.max(cards.length, 1), 'sketched card')}`,
      title: sanitizeSketchText(header?.text, 48) || 'Launch Tracker',
    }),
  };
};

/**
 * Compile board shapes into a sanitized `LiveBlockSpec` and the board shape
 * behind each control: the billing toggle, the seats sticky, each tier card,
 * the tracker header and each tracker card.
 */
export const compileSketchWithLinks = (
  shapes: readonly SketchBoardShape[],
  fallbackPreset?: SketchBoardPresetId
): SketchCompileResult => {
  const texts = shapes.filter((shape) => !isStroke(shape) && shape.text);
  const hasStatus = texts.some(
    (shape) => statusOf(shape.text) !== null || /tracker/i.test(shape.text)
  );
  const hasPricing = texts.some(
    (shape) => PRICE_PATTERN.test(shape.text) || TOGGLE_PATTERN.test(shape.text)
  );
  const kind = hasStatus
    ? 'tracker'
    : hasPricing
      ? 'pricing'
      : (fallbackPreset ?? 'pricing');

  return kind === 'tracker' ? compileTracker(shapes) : compilePricing(shapes);
};

/**
 * Compile enclosed board shapes into a sanitized `LiveBlockSpec`, reading
 * their live text: `$` prices, `★` or violet highlights, a billing toggle and
 * its discount, a seats sticky, or owners and status words. Blank boxes
 * compile to `fallbackPreset`'s kind with one plan or task per box.
 */
export const compileSketchToSpec = (
  shapes: readonly SketchBoardShape[],
  fallbackPreset?: SketchBoardPresetId
): LiveBlockSpec => compileSketchWithLinks(shapes, fallbackPreset).spec;

/** Block id of the live block the seeded demo document opens with. */
export const SKETCH_SYNCED_BLOCK_ID = 'live-sketch-synced';

type SketchSeedNode = Readonly<{
  children: ReadonlyArray<
    Readonly<{
      children?: ReadonlyArray<Readonly<{ text: string }>>;
      text?: string;
    }>
  >;
  fill?: string;
  place: BoardPlace;
  shapeId: string;
  size: Readonly<{ height: number; width: number }>;
  strokeColor?: string;
  type: string;
}>;

const seedSketchShapes = (
  nodes: readonly SketchSeedNode[]
): SketchBoardShape[] =>
  nodes.map((node) => {
    const lines = node.children.flatMap((child) => {
      const text = (child.children ?? [])
        .map((leaf) => leaf.text)
        .join('')
        .trim();

      return child.children && text ? [text] : [];
    });

    return {
      fill: node.fill ?? 'none',
      height: node.size.height,
      id: node.shapeId,
      lines,
      strokeColor: node.strokeColor ?? '',
      text: lines.join('\n'),
      type: node.type,
      width: node.size.width,
      x: node.place.x,
      y: node.place.y,
    };
  });

/**
 * Document the demo opens on: an embedded board holding the `preset` sketch,
 * then the placeholder paragraph the generated block replaces. With
 * `compiled`, the board's live block takes the placeholder's place.
 */
export const createSeededSketchBoardValue = (
  preset: SketchBoardPresetId = 'pricing',
  options?: Readonly<{ compiled?: boolean }>
): EditorDocumentValue => {
  const shapes = preset === 'pricing' ? PRICING_SHAPES : TRACKER_SHAPES;
  const spec = options?.compiled
    ? sanitizeLiveBlockSpec(
        compileSketchToSpec(seedSketchShapes(shapes), preset)
      )
    : null;

  return {
    children: [
      {
        childRoots: { shapes: SKETCH_BOARD_ROOT },
        children: [{ text: '' }],
        height: 332,
        id: SKETCH_BOARD_ID,
        type: 'board',
      },
      spec
        ? {
            children: [{ text: '' }],
            id: SKETCH_SYNCED_BLOCK_ID,
            spec,
            stateMode: 'document',
            stateVersion: 1,
            title: spec.title ?? 'Live block',
            type: LIVE_BLOCK_TYPE,
          }
        : {
            children: [{ text: SKETCH_OUTPUT_PLACEHOLDER }],
            id: SKETCH_OUTPUT_PLACEHOLDER_ID,
            type: 'paragraph',
          },
    ],
    roots: { [SKETCH_BOARD_ROOT]: shapes },
  };
};

const findGeneratedLiveBlock = (editor: Editor) => {
  const boardType = editor.plugin(BaseBoardPlugin).schema.type;
  const { children } = editor.read.value();
  const boardIndex = children.findIndex(
    (node) => ElementApi.isElement(node) && node.type === boardType
  );

  return children.findIndex(
    (node, index) =>
      index > boardIndex &&
      ElementApi.isElement(node) &&
      node.type === LIVE_BLOCK_TYPE
  );
};

/**
 * Put `spec` in the document as a canonical `liveBlock`: replace the
 * placeholder paragraph, or the block a previous run generated, or append it,
 * and eagerly seed its collaborative CRDT state record in one undoable batch.
 */
export const insertSketchBlockIntoDocument = (
  editor: Editor,
  spec: LiveBlockSpec
): string | null => {
  const valid = sanitizeLiveBlockSpec(spec);

  if (!valid) return null;

  const placeholderIndex = editor.read
    .value()
    .children.findIndex(
      (node) =>
        ElementApi.isElement(node) && node.id === SKETCH_OUTPUT_PLACEHOLDER_ID
    );
  const existingIndex = findGeneratedLiveBlock(editor);
  const targetIndex = existingIndex >= 0 ? existingIndex : placeholderIndex;
  const id = `live-sketch-${Date.now().toString(36)}`;
  const block = {
    children: [{ text: '' }],
    id,
    spec: valid,
    stateMode: 'document' as const,
    stateVersion: 1,
    title: valid.title ?? 'Live block',
    type: LIVE_BLOCK_TYPE,
  };
  const initialRecord: Record<string, unknown> = { $v: 1 };

  if (valid.state) {
    for (const [key, value] of Object.entries(valid.state)) {
      initialRecord[`/${key}`] = value;
    }
  }

  editor.update((tx) => {
    tx.history.newBatch();

    if (targetIndex >= 0) {
      tx.nodes.remove({ at: [targetIndex] });
      tx.nodes.insert(block, { at: [targetIndex] });
    } else {
      tx.nodes.insert(block, { at: [editor.read.value().children.length] });
    }

    tx.records.put(liveBlockDocStateSet, id, initialRecord);
  });

  return id;
};

/** Id of the live block generated below the document's first board, if any. */
export const findSketchLiveBlockId = (editor: Editor): string | null => {
  const index = findGeneratedLiveBlock(editor);
  const node = index >= 0 ? editor.read.value().children[index] : null;

  return node && ElementApi.isElement(node) && typeof node.id === 'string'
    ? node.id
    : null;
};

const sameJson = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => sameJson(item, right[index]))
    );
  }
  if (!isRecord(left) || !isRecord(right)) return false;

  const keys = Object.keys(left);

  return (
    keys.length === Object.keys(right).length &&
    keys.every(
      (key) => Object.hasOwn(right, key) && sameJson(left[key], right[key])
    )
  );
};

/**
 * Re-point the live block `blockId` at a spec recompiled from its board, in
 * place. Its state record keeps the reader's own choices: a seat count or
 * tracker status the board changed is written through, a selected tier the
 * board removed falls back to the spec's, and billing and filter stay as they
 * are. Derived board-to-block updates skip history by default so undoing or
 * redoing a board edit stays a single step and re-derives the block; pass
 * `history: 'new'` to record a standalone undo batch. Returns whether anything
 * changed.
 */
export const syncSketchBlockSpec = (
  editor: Editor,
  blockId: string,
  spec: LiveBlockSpec,
  options?: Readonly<{ history?: 'new' | 'skip' }>
): boolean => {
  const next = sanitizeLiveBlockSpec(spec);
  const node = editor.read.nodes.byId(blockId)?.node;

  if (
    !next ||
    !node ||
    !ElementApi.isElement(node) ||
    node.type !== LIVE_BLOCK_TYPE
  ) {
    return false;
  }

  const previous = sanitizeLiveBlockSpec(node.spec);
  const before = previous?.state ?? {};
  const after = next.state ?? {};
  const specChanged = !sameJson(previous, next);
  const patches = [
    liveBlockDocStateSet.name,
    liveBlockSessionStateSet.name,
  ].flatMap((recordSet) => {
    const record = editor.read.records.get(recordSet, blockId);

    if (!record) return [];

    const set: Record<string, unknown> = {};
    const unset: string[] = [];

    for (const [key, value] of Object.entries(after)) {
      if (
        (key === 'seats' || key.startsWith('status_')) &&
        !sameJson(before[key], value) &&
        !sameJson(record[`/${key}`], value)
      ) {
        set[`/${key}`] = value;
      }
    }

    const selected = record['/selectedTier'];

    if (typeof selected === 'string' && !next.elements[`tier-${selected}`]) {
      unset.push('/selectedTier');
    }

    return Object.keys(set).length > 0 || unset.length > 0
      ? [{ recordSet, set, unset }]
      : [];
  });

  if (!specChanged && patches.length === 0) return false;

  editor.update((tx) => {
    if (editor.plugin(HistoryPlugin).installed) {
      if (options?.history === 'new') {
        tx.history.newBatch();
      } else {
        tx.history.skip();
      }
    }
    if (specChanged) {
      tx.nodes.set(
        { spec: next, title: next.title ?? 'Live block' },
        { at: node }
      );
    }
    for (const { recordSet, set, unset } of patches) {
      tx.records.patch(recordSet, blockId, { set, unset });
    }
  });

  return true;
};

/** Connection settings for an OpenAI-compatible chat completions endpoint. */
export type SketchByokConfig = Readonly<{
  apiKey: string;
  endpoint: string;
  model: string;
}>;

const BYOK_SYSTEM_PROMPT = `You turn whiteboard sketches into a JSON LiveBlockSpec for Plate Live Blocks (json-render). Reply with JSON only.
Shape: {"root":"root","title":"...","subtitle":"...","state":{},"elements":{"root":{"type":"Stack","props":{"direction":"vertical","gap":"md"},"children":[...]}}}
Allowed components: Stack, Grid, Card, Heading, Text, Badge, Metric, Button, Input, Switch, Tabs, Progress, Table, Alert, Separator, Image, Link.
Use at most 6 tiers or 12 items. Plain text only; no scripts or raw HTML.`;

/**
 * Ask an OpenAI-compatible endpoint to compile the shapes, then run the reply
 * through `sanitizeLiveBlockSpec` (with legacy `sketchBlock` migration
 * fallback). Return null when the reply is not a usable spec; throw on a
 * network or HTTP error.
 */
export const requestByokSketchSpec = async (
  config: SketchByokConfig,
  shapes: readonly SketchBoardShape[],
  signal?: AbortSignal
): Promise<LiveBlockSpec | null> => {
  const endpoint = config.endpoint.replace(/\/+$/, '');
  const response = await fetch(`${endpoint}/chat/completions`, {
    body: JSON.stringify({
      messages: [
        { content: BYOK_SYSTEM_PROMPT, role: 'system' },
        {
          content: JSON.stringify(
            shapes.map(({ height, text, type, width, x, y }) => ({
              height: Math.round(height),
              text,
              type,
              width: Math.round(width),
              x: Math.round(x),
              y: Math.round(y),
            }))
          ),
          role: 'user',
        },
      ],
      model: config.model,
      response_format: { type: 'json_object' },
      temperature: 0,
    }),
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      'Content-Type': 'application/json',
    },
    method: 'POST',
    signal,
  });

  if (!response.ok) {
    throw new Error(`AI request failed (${response.status})`);
  }

  const payload: unknown = await response.json();
  const content =
    isRecord(payload) &&
    Array.isArray(payload.choices) &&
    isRecord(payload.choices[0]) &&
    isRecord(payload.choices[0].message)
      ? payload.choices[0].message.content
      : null;

  let parsed: unknown = content;

  if (typeof content === 'string') {
    try {
      parsed = JSON.parse(content);
    } catch {
      return null;
    }
  }

  const direct = sanitizeLiveBlockSpec(parsed);

  if (direct) return direct;

  if (
    isRecord(parsed) &&
    (parsed.kind === 'pricing' || parsed.kind === 'tracker')
  ) {
    return (
      migrateSketchBlockNode({ spec: parsed, type: 'sketchBlock' })?.spec ??
      null
    );
  }

  return null;
};
