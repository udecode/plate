import {
  definePlugin,
  type Editor,
  type EditorDocumentValue,
  ElementApi,
  NodeApi,
  type NodeKey,
  property,
} from 'platejs';
import { BaseBoardPlugin, type BoardPlace } from 'platejs/board';

/** Seeded sketch the demo board opens on. */
export type SketchBoardPresetId = 'pricing' | 'tracker';

/** One plan of a generated pricing block. */
export type SketchPricingTier = Readonly<{
  badge?: string;
  ctaLabel: string;
  features: readonly string[];
  highlighted?: boolean;
  id: string;
  monthlyPrice: number;
  name: string;
  tagline: string;
  yearlyMonthlyPrice: number;
}>;

/** Live pricing table compiled from sketched boxes. */
export type SketchPricingSpec = Readonly<{
  annualDiscountPercent: number;
  billing: 'monthly' | 'yearly';
  kind: 'pricing';
  seats: number;
  selectedTierId: string;
  sourcePreset?: SketchBoardPresetId;
  sourceShapeCount: number;
  subtitle: string;
  tiers: readonly SketchPricingTier[];
  title: string;
}>;

/** Workflow state of one tracker row. */
export type SketchTrackerStatus = 'blocked' | 'done' | 'in_progress' | 'todo';

/** One row of a generated status tracker. */
export type SketchTrackerItem = Readonly<{
  eta: string;
  id: string;
  owner: string;
  status: SketchTrackerStatus;
  title: string;
}>;

/** Live status tracker compiled from sketched cards. */
export type SketchTrackerSpec = Readonly<{
  filter: 'active' | 'all' | 'done';
  items: readonly SketchTrackerItem[];
  kind: 'tracker';
  sourcePreset?: SketchBoardPresetId;
  sourceShapeCount: number;
  subtitle: string;
  title: string;
}>;

/**
 * Closed spec a `sketchBlock` stores. Rendering reads only these fields, so a
 * stored or AI-written spec never runs code or injects markup.
 */
export type SketchBlockSpec = SketchPricingSpec | SketchTrackerSpec;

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

/** Element type of the generated live block. */
export const SKETCH_BLOCK_TYPE = 'sketchBlock';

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
const MAX_SEATS = 999;
const DEFAULT_DISCOUNT = 20;

const TRACKER_STATUSES: readonly SketchTrackerStatus[] = [
  'todo',
  'in_progress',
  'done',
  'blocked',
];

const TRACKER_STATUS_LABELS: Readonly<Record<SketchTrackerStatus, string>> = {
  blocked: 'Blocked',
  done: 'Done',
  in_progress: 'In Progress',
  todo: 'Todo',
};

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

const TOGGLE_PATTERN = /\b(monthly|yearly|annual|annually)\b|%/i;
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

const readNumber = (value: unknown): number | null => {
  const parsed =
    typeof value === 'string' ? Number(value.replace(/[$,\s]/g, '')) : value;

  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : null;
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

const yearlyOf = (monthly: number, discountPercent: number) =>
  Math.round(monthly * (1 - discountPercent / 100));

const validateTier = (
  raw: unknown,
  index: number,
  discountPercent: number
): SketchPricingTier | null => {
  if (!isRecord(raw)) return null;

  const name = sanitizeSketchText(raw.name, 32);
  const monthly = readNumber(raw.monthlyPrice);

  if (!name || monthly === null) return null;

  const monthlyPrice = Math.round(clamp(monthly, 0, MAX_PRICE));
  const yearly = readNumber(raw.yearlyMonthlyPrice);
  const features = Array.isArray(raw.features)
    ? raw.features
        .map((feature) => sanitizeSketchText(feature, 48))
        .filter(Boolean)
        .slice(0, MAX_FEATURES)
    : [];
  const badge = sanitizeSketchText(raw.badge, 20);

  return {
    ...(badge ? { badge } : {}),
    ctaLabel: sanitizeSketchText(raw.ctaLabel, 24) || `Get ${name}`,
    features,
    ...(raw.highlighted === true ? { highlighted: true } : {}),
    id: sanitizeId(raw.id, `tier-${index + 1}`),
    monthlyPrice,
    name,
    tagline: sanitizeSketchText(raw.tagline, 48),
    yearlyMonthlyPrice:
      yearly === null
        ? yearlyOf(monthlyPrice, discountPercent)
        : Math.round(clamp(yearly, 0, monthlyPrice)),
  };
};

const validateItem = (
  raw: unknown,
  index: number
): SketchTrackerItem | null => {
  if (!isRecord(raw)) return null;

  const title = sanitizeSketchText(raw.title, 60);

  if (!title) return null;

  const status = TRACKER_STATUSES.find((value) => value === raw.status);

  return {
    eta: sanitizeSketchText(raw.eta, 16),
    id: sanitizeId(raw.id, `item-${index + 1}`),
    owner: sanitizeSketchText(raw.owner, 24),
    status: status ?? 'todo',
    title,
  };
};

const validatePreset = (value: unknown) => {
  const sourcePreset = (['pricing', 'tracker'] as const).find(
    (preset) => preset === value
  );

  return sourcePreset ? { sourcePreset } : {};
};

/**
 * Parse a stored or AI-written spec. Accepts an object or its JSON text, keeps
 * only allowlisted fields, strips markup, clamps numbers and list lengths, and
 * returns null for anything that is not a usable pricing or tracker spec.
 */
export const validateSketchBlockSpec = (
  raw: unknown
): SketchBlockSpec | null => {
  let value = raw;

  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!isRecord(value)) return null;

  const sourceShapeCount = Math.round(
    clamp(readNumber(value.sourceShapeCount) ?? 0, 0, 999)
  );

  if (value.kind === 'pricing') {
    if (!Array.isArray(value.tiers)) return null;

    const annualDiscountPercent = Math.round(
      clamp(readNumber(value.annualDiscountPercent) ?? DEFAULT_DISCOUNT, 0, 90)
    );
    const tiers = uniqueIds(
      value.tiers
        .slice(0, MAX_TIERS)
        .map((tier, index) => validateTier(tier, index, annualDiscountPercent))
        .filter((tier): tier is SketchPricingTier => tier !== null)
    );

    if (tiers.length === 0) return null;

    const selected =
      tiers.find((tier) => tier.id === value.selectedTierId) ??
      tiers.find((tier) => tier.highlighted) ??
      tiers[0];

    return {
      annualDiscountPercent,
      billing: value.billing === 'yearly' ? 'yearly' : 'monthly',
      kind: 'pricing',
      seats: Math.round(clamp(readNumber(value.seats) ?? 1, 1, MAX_SEATS)),
      selectedTierId: selected.id,
      ...validatePreset(value.sourcePreset),
      sourceShapeCount,
      subtitle: sanitizeSketchText(value.subtitle, 80),
      tiers,
      title: sanitizeSketchText(value.title, 48) || 'Pricing',
    };
  }

  if (value.kind === 'tracker') {
    if (!Array.isArray(value.items)) return null;

    const items = uniqueIds(
      value.items
        .slice(0, MAX_ITEMS)
        .map(validateItem)
        .filter((item): item is SketchTrackerItem => item !== null)
    );

    if (items.length === 0) return null;

    return {
      filter:
        value.filter === 'active' || value.filter === 'done'
          ? value.filter
          : 'all',
      items,
      kind: 'tracker',
      ...validatePreset(value.sourcePreset),
      sourceShapeCount,
      subtitle: sanitizeSketchText(value.subtitle, 80),
      title: sanitizeSketchText(value.title, 48) || 'Tracker',
    };
  }

  return null;
};

/** Format whole dollars with thousands separators, such as `$4,284`. */
export const formatSketchPrice = (value: number) =>
  `$${Math.round(value).toLocaleString('en-US')}`;

/** Per-seat monthly price of `tier` under the spec's billing period. */
export const sketchTierMonthly = (
  spec: SketchPricingSpec,
  tier: SketchPricingTier
) => (spec.billing === 'yearly' ? tier.yearlyMonthlyPrice : tier.monthlyPrice);

/**
 * Selected plan and total for the spec's seats: a monthly total, or a yearly
 * total billed once a year.
 */
export const sketchPricingTotal = (spec: SketchPricingSpec) => {
  const tier =
    spec.tiers.find((entry) => entry.id === spec.selectedTierId) ??
    spec.tiers[0];
  const perMonth = sketchTierMonthly(spec, tier) * spec.seats;

  return {
    period: spec.billing === 'yearly' ? 'yr' : 'mo',
    tier,
    total: spec.billing === 'yearly' ? perMonth * 12 : perMonth,
  } as const;
};

/** Shipped count and percent of a tracker spec. */
export const sketchTrackerProgress = (spec: SketchTrackerSpec) => {
  const done = spec.items.filter((item) => item.status === 'done').length;

  return {
    done,
    percent:
      spec.items.length === 0
        ? 0
        : Math.round((done / spec.items.length) * 100),
    total: spec.items.length,
  };
};

/** Status after `status` in the tracker's click cycle. */
export const nextSketchTrackerStatus = (
  status: SketchTrackerStatus
): SketchTrackerStatus =>
  TRACKER_STATUSES[
    (TRACKER_STATUSES.indexOf(status) + 1) % TRACKER_STATUSES.length
  ];

/** Display label of a tracker status. */
export const sketchTrackerStatusLabel = (status: SketchTrackerStatus) =>
  TRACKER_STATUS_LABELS[status];

const pricingMarkdown = (spec: SketchPricingSpec) => {
  const header = `| Plan | ${spec.billing === 'yearly' ? 'Yearly (per mo)' : 'Monthly'} | Features |`;
  const rows = spec.tiers.map((tier) => {
    const price = `${formatSketchPrice(sketchTierMonthly(spec, tier))}/mo`;
    const name = tier.highlighted ? `**${tier.name}**` : tier.name;

    return `| ${name} | ${price} | ${tier.features.join(', ')} |`;
  });

  return [`**${spec.title}**`, '', header, '| --- | --- | --- |', ...rows].join(
    '\n'
  );
};

const trackerMarkdown = (spec: SketchTrackerSpec) =>
  [
    `**${spec.title}**`,
    '',
    ...spec.items.map(
      (item) =>
        `- [${item.status === 'done' ? 'x' : ' '}] ${item.title} · ${item.owner} · ${sketchTrackerStatusLabel(item.status)}${item.eta ? ` · ${item.eta}` : ''}`
    ),
  ].join('\n');

/** Markdown of a spec: a pricing table or a task checklist. */
export const sketchSpecToMarkdown = (spec: SketchBlockSpec) =>
  spec.kind === 'pricing' ? pricingMarkdown(spec) : trackerMarkdown(spec);

/** Plain text of a spec, one plan or task per line. */
export const sketchSpecToPlainText = (spec: SketchBlockSpec) =>
  spec.kind === 'pricing'
    ? [
        spec.title,
        ...spec.tiers.map(
          (tier) =>
            `${tier.name}: ${formatSketchPrice(sketchTierMonthly(spec, tier))}/mo${tier.features.length > 0 ? ` (${tier.features.join(', ')})` : ''}`
        ),
      ].join('\n')
    : [
        spec.title,
        ...spec.items.map(
          (item) =>
            `[${item.status === 'done' ? 'x' : ' '}] ${item.title} · ${item.owner} · ${sketchTrackerStatusLabel(item.status)}`
        ),
      ].join('\n');

/**
 * Void block that stores a validated `SketchBlockSpec` as JSON text in `spec`.
 * Markdown and plain text export the live state, so copy and export stay clean.
 */
export const BaseSketchBlockPlugin = definePlugin(SKETCH_BLOCK_TYPE, {
  formats: ({ defineFormats }) =>
    defineFormats({
      markdown: {
        encode: ({ node }) => {
          const spec = validateSketchBlockSpec(node.spec);

          return {
            type: 'html',
            value: spec ? sketchSpecToMarkdown(spec) : '',
          };
        },
      },
      plainText: {
        encode: ({ node }) => {
          const spec = validateSketchBlockSpec(node.spec);

          return spec ? sketchSpecToPlainText(spec) : '';
        },
      },
    }),
  schema: {
    element: {
      properties: {
        spec: property.string({ default: '' }),
      },
      void: 'block',
    },
  },
});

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
    { height: 34, width: 224, x: 148, y: 18 },
    ['Monthly / Yearly -20%'],
    { strokeColor: 'violet', textSize: 's' }
  ),
  sketchGeo(
    'sketch-tier-starter',
    'a1',
    { height: 186, width: 152, x: 18, y: 68 },
    ['Starter', '$0 /mo', 'MIT core', 'Copied UI']
  ),
  sketchGeo(
    'sketch-tier-pro',
    'a2',
    { height: 186, width: 152, x: 184, y: 68 },
    ['Pro ★', '$149 /mo', 'Blueprints', 'Deploy skills'],
    { fill: 'violet', strokeColor: 'violet' }
  ),
  sketchGeo(
    'sketch-tier-business',
    'a3',
    { height: 186, width: 152, x: 350, y: 68 },
    ['Business', '$499 /mo', 'Security CI', 'Field ACLs']
  ),
  {
    children: [{ text: '' }],
    place: { x: 194, y: 252 },
    points: UNDERLINE_POINTS,
    shapeId: 'sketch-underline',
    size: { height: 22, width: 132 },
    strokeColor: 'violet',
    type: 'boardStroke',
    zIndex: 'a4',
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

/**
 * Document the demo opens on: an embedded board holding the `preset` sketch,
 * then the placeholder paragraph the generated block replaces.
 */
export const createSeededSketchBoardValue = (
  preset: SketchBoardPresetId = 'pricing'
): EditorDocumentValue => ({
  children: [
    {
      childRoots: { shapes: SKETCH_BOARD_ROOT },
      children: [{ text: '' }],
      height: 332,
      id: SKETCH_BOARD_ID,
      type: 'board',
    },
    {
      children: [{ text: SKETCH_OUTPUT_PLACEHOLDER }],
      id: SKETCH_OUTPUT_PLACEHOLDER_ID,
      type: 'paragraph',
    },
  ],
  roots: {
    [SKETCH_BOARD_ROOT]: preset === 'pricing' ? PRICING_SHAPES : TRACKER_SHAPES,
  },
});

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

const isCardShape = (shape: SketchBoardShape) =>
  isStroke(shape)
    ? shape.width >= 48 && shape.height >= 48
    : shape.height >= 60 && shape.width >= 60;

const isToggleShape = (shape: SketchBoardShape) =>
  !isStroke(shape) && !isCardShape(shape) && TOGGLE_PATTERN.test(shape.text);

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
  shapes: readonly SketchBoardShape[],
  preset: SketchBoardPresetId | undefined
): SketchPricingSpec => {
  const toggle = shapes.find(isToggleShape);
  const discountMatch = toggle?.text.match(/(\d{1,2})\s*%/);
  const annualDiscountPercent = discountMatch
    ? clamp(Number(discountMatch[1]), 0, 90)
    : DEFAULT_DISCOUNT;
  const cards = shapes
    .filter(isCardShape)
    .sort((a, b) => a.x - b.x || a.y - b.y)
    .slice(0, MAX_TIERS);
  const sources = cards.length > 0 ? cards : [null, null, null];
  const ladder = sources.length === 2 ? [0, 1] : sources.map((_, i) => i);
  const anyHighlighted = cards.some(isHighlighted);
  const tiers = sources.map((card, index): SketchPricingTier => {
    const fallback = DEFAULT_TIERS[ladder[index]] ?? DEFAULT_TIERS[0];
    const lines = card?.lines ?? [];
    const priceLine = lines.find((line) => PRICE_PATTERN.test(line));
    const priceMatch = priceLine?.match(PRICE_PATTERN);
    const nameLine = lines.find(
      (line) => line !== priceLine && !TOGGLE_PATTERN.test(line)
    );
    const name =
      sanitizeSketchText(nameLine?.replace(/[★*]/g, ''), 32) || fallback.name;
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
    const isLast = index === sources.length - 1 && sources.length >= 3;

    return {
      ...(highlighted ? { badge: 'Popular', highlighted: true } : {}),
      ctaLabel:
        monthlyPrice === 0
          ? 'Start free'
          : isLast
            ? 'Talk to sales'
            : `Get ${name}`,
      features: (sketchedFeatures.length > 0
        ? sketchedFeatures
        : fallback.features
      ).slice(0, MAX_FEATURES),
      id: sanitizeId(name, `tier-${index + 1}`),
      monthlyPrice,
      name,
      tagline: monthlyPrice === 0 ? 'Free forever' : fallback.tagline,
      yearlyMonthlyPrice: yearlyOf(monthlyPrice, annualDiscountPercent),
    };
  });
  const unique = uniqueIds(tiers);

  return {
    annualDiscountPercent,
    billing: 'monthly',
    kind: 'pricing',
    seats: 1,
    selectedTierId: (unique.find((tier) => tier.highlighted) ?? unique[0]).id,
    ...(preset ? { sourcePreset: preset } : {}),
    sourceShapeCount: shapes.length,
    subtitle: `Compiled from ${plural(Math.max(cards.length, 1), 'sketched box')}`,
    tiers: unique,
    title: 'Pricing',
  };
};

const compileTracker = (
  shapes: readonly SketchBoardShape[],
  preset: SketchBoardPresetId | undefined
): SketchTrackerSpec => {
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
  const items = sources.map((card, index): SketchTrackerItem => {
    const tokens = (card?.lines ?? [])
      .flatMap((line) => line.split(/\s*[·•|—]\s*/))
      .map((token) => token.trim())
      .filter(Boolean);
    const owner = tokens.find((token) => token.startsWith('@'));
    const statusToken = tokens.find((token) => statusOf(token) !== null);
    const etaToken = tokens.find((token) => ETA_PATTERN.test(token));
    const title = tokens.find(
      (token) => token !== owner && token !== statusToken && token !== etaToken
    );

    return {
      eta: sanitizeSketchText(etaToken, 16) || (DEFAULT_ETAS[index] ?? ''),
      id: sanitizeId(title, `item-${index + 1}`),
      owner: sanitizeSketchText(owner, 24) || '@you',
      status: (statusToken && statusOf(statusToken)) || 'todo',
      title: sanitizeSketchText(title, 60) || `Untitled task ${index + 1}`,
    };
  });

  return {
    filter: 'all',
    items: uniqueIds(items),
    kind: 'tracker',
    ...(preset ? { sourcePreset: preset } : {}),
    sourceShapeCount: shapes.length,
    subtitle: `Compiled from ${plural(Math.max(cards.length, 1), 'sketched card')}`,
    title: sanitizeSketchText(header?.text, 48) || 'Launch Tracker',
  };
};

/**
 * Compile enclosed board shapes into a spec, reading their live text: `$`
 * prices, `★` or violet highlights, a billing toggle and its discount, or
 * owners and status words. Blank boxes compile to `fallbackPreset`'s kind with
 * one plan or task per box.
 */
export const compileSketchToSpec = (
  shapes: readonly SketchBoardShape[],
  fallbackPreset?: SketchBoardPresetId
): SketchBlockSpec => {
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

  return kind === 'tracker'
    ? compileTracker(shapes, fallbackPreset)
    : compilePricing(shapes, fallbackPreset);
};

const findSketchBlock = (editor: Editor) => {
  const boardType = editor.plugin(BaseBoardPlugin).schema.type;
  const { children } = editor.read.value();
  const boardIndex = children.findIndex(
    (node) => ElementApi.isElement(node) && node.type === boardType
  );

  return children.findIndex(
    (node, index) =>
      index > boardIndex &&
      ElementApi.isElement(node) &&
      node.type === SKETCH_BLOCK_TYPE
  );
};

/**
 * Put `spec` in the document as a live `sketchBlock`: replace the placeholder
 * paragraph, or the block a previous run generated, or append it. One history
 * batch, so a single undo restores the document. Return the block's id.
 */
export const insertSketchBlockIntoDocument = (
  editor: Editor,
  spec: SketchBlockSpec
): string | null => {
  const valid = validateSketchBlockSpec(spec);

  if (!valid) return null;

  const placeholderIndex = editor.read
    .value()
    .children.findIndex(
      (node) =>
        ElementApi.isElement(node) && node.id === SKETCH_OUTPUT_PLACEHOLDER_ID
    );
  const existingIndex = findSketchBlock(editor);
  const targetIndex = existingIndex >= 0 ? existingIndex : placeholderIndex;
  const id = `sketch-block-${Date.now().toString(36)}`;
  const block = {
    children: [{ text: '' }],
    id,
    spec: JSON.stringify(valid),
    type: SKETCH_BLOCK_TYPE,
  };

  editor.update((tx) => {
    tx.history.newBatch();

    if (targetIndex >= 0) {
      tx.nodes.remove({ at: [targetIndex] });
      tx.nodes.insert(block, { at: [targetIndex] });
    } else {
      tx.nodes.insert(block, { at: [editor.read.value().children.length] });
    }
  });

  return id;
};

/**
 * Swap the `sketchBlock` with id `blockId` back for the placeholder paragraph,
 * as one undoable step.
 */
export const removeSketchBlockFromDocument = (
  editor: Editor,
  blockId: string
): boolean => {
  const entry = editor.read.nodes.byId(blockId);

  if (!entry) return false;

  editor.update((tx) => {
    tx.history.newBatch();
    tx.nodes.remove({ at: entry.path });
    tx.nodes.insert(
      {
        children: [{ text: SKETCH_OUTPUT_PLACEHOLDER }],
        id: SKETCH_OUTPUT_PLACEHOLDER_ID,
        type: 'paragraph',
      },
      { at: entry.path }
    );
  });

  return true;
};

/** Spec stored on the `sketchBlock` with id `blockId`, validated. */
export const readSketchBlockSpec = (editor: Editor, blockId: string) => {
  const node = editor.read.nodes.byId(blockId)?.node;

  return ElementApi.isElement(node) && node.type === SKETCH_BLOCK_TYPE
    ? validateSketchBlockSpec(node.spec)
    : null;
};

/**
 * Rewrite the spec of the `sketchBlock` with id `blockId` through `updater`,
 * as one undoable step. Return false when the block is gone or the result
 * does not validate.
 */
export const updateSketchBlockSpec = (
  editor: Editor,
  blockId: string,
  updater: (spec: SketchBlockSpec) => SketchBlockSpec
): boolean => {
  const entry = editor.read.nodes.byId(blockId);
  const current =
    entry && ElementApi.isElement(entry.node)
      ? validateSketchBlockSpec(entry.node.spec)
      : null;

  if (!entry || !current) return false;

  const next = validateSketchBlockSpec(updater(current));

  if (!next) return false;

  editor.update((tx) => {
    tx.history.newBatch();
    tx.nodes.set({ spec: JSON.stringify(next) }, { at: entry.path });
  });

  return true;
};

/** Connection settings for an OpenAI-compatible chat completions endpoint. */
export type SketchByokConfig = Readonly<{
  apiKey: string;
  endpoint: string;
  model: string;
}>;

const BYOK_SYSTEM_PROMPT = `You turn whiteboard sketches into a JSON spec for a live UI block. Reply with JSON only.
Pricing: {"kind":"pricing","title","subtitle","billing":"monthly","annualDiscountPercent","selectedTierId","seats":1,"tiers":[{"id","name","monthlyPrice","yearlyMonthlyPrice","badge","tagline","features":[],"ctaLabel","highlighted"}]}
Tracker: {"kind":"tracker","title","subtitle","filter":"all","items":[{"id","title","owner","status":"todo|in_progress|done|blocked","eta"}]}
Use at most 6 tiers or 12 items. Plain text only.`;

/**
 * Ask an OpenAI-compatible endpoint to compile the shapes, then run the reply
 * through `validateSketchBlockSpec`. Return null when the reply is not a
 * usable spec; throw on a network or HTTP error.
 */
export const requestByokSketchSpec = async (
  config: SketchByokConfig,
  shapes: readonly SketchBoardShape[],
  signal?: AbortSignal
): Promise<SketchBlockSpec | null> => {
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
  const spec = validateSketchBlockSpec(content);

  return spec ? { ...spec, sourceShapeCount: shapes.length } : null;
};
