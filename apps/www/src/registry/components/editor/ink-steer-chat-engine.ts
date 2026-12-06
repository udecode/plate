import {
  createEditorView,
  definePlugin,
  type Editor,
  ElementApi,
  NodeApi,
  type Point,
  property,
  type Value,
} from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { BaseInkPlugin, type InkMark } from 'platejs/ink';

/** Element type of the upgrade card embedded in the AI response. */
export const INK_STEER_CARD_TYPE = 'inkSteerCard';

/** Element id of the seeded upgrade card. */
export const INK_STEER_CARD_ID = 'plan-card';

/** What a red pen stroke over the response asks for. */
export type InkSteerGestureKind = 'circle' | 'mark' | 'scratch';

/** Plan section a stroke lands on. */
export type InkSteerSectionKey = 'billing' | 'card' | 'failover' | 'metrics';

type ProseSectionKey = Exclude<InkSteerSectionKey, 'card'>;

/** Visible state of the embedded upgrade card. */
export type InkSteerCardData = Readonly<{
  badge: string;
  ctaLabel: string;
  ctaStyle: 'blue-pill' | 'emerald-pill' | 'muted-rect';
  interval: 'annual' | 'monthly';
  monthlyPrice: number;
  planName: string;
  seats: number;
  subtitle: string;
  variant: 'draft' | 'steered';
}>;

/** One plan section the next turn may rewrite, with the strokes that chose it. */
export type InkSteerTarget = Readonly<{
  blockIds: readonly string[];
  gesture: InkSteerGestureKind;
  label: string;
  markIds: readonly string[];
  section: InkSteerSectionKey;
}>;

/** Replacement copy for one prose section, or `'delete'` to cut it. */
export type InkSteerProseRewrite = Readonly<{ body: string; heading: string }>;

/** Per-section rewrites the next turn proposes. */
export type InkSteerRewrites = Readonly<
  Partial<Record<ProseSectionKey, InkSteerProseRewrite | 'delete'>> & {
    card?: InkSteerCardData;
  }
>;

/** What one steer turn changed, for the chat transcript. */
export type InkSteerOutcome = Readonly<{
  cardChanged: boolean;
  editedBlockIds: readonly string[];
  summary: string;
  untouchedSections: number;
}>;

/** Miniature SVG of the strokes a user sent with a turn. */
export type InkSteerPreview = Readonly<{
  paths: ReadonlyArray<
    Readonly<{ color: string; d: string; id: string; width: number }>
  >;
  viewBox: string;
}>;

/** One user steer turn and the AI reply that answered it. */
export type InkSteerTurn = Readonly<{
  id: string;
  note: string;
  outcome: InkSteerOutcome;
  preview: InkSteerPreview | null;
  targets: readonly InkSteerTarget[];
}>;

/** Connection settings for an OpenAI-compatible chat completions endpoint. */
export type InkSteerByokConfig = Readonly<{
  apiKey: string;
  endpoint: string;
  model: string;
}>;

const CTA_STYLES = new Set(['blue-pill', 'emerald-pill', 'muted-rect']);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Narrow stored JSON to a well-formed card. */
export const isInkSteerCardData = (value: unknown): value is InkSteerCardData =>
  isRecord(value) &&
  typeof value.badge === 'string' &&
  typeof value.ctaLabel === 'string' &&
  typeof value.ctaStyle === 'string' &&
  CTA_STYLES.has(value.ctaStyle) &&
  (value.interval === 'annual' || value.interval === 'monthly') &&
  typeof value.monthlyPrice === 'number' &&
  Number.isFinite(value.monthlyPrice) &&
  value.monthlyPrice > 0 &&
  typeof value.planName === 'string' &&
  typeof value.seats === 'number' &&
  Number.isInteger(value.seats) &&
  value.seats >= 1 &&
  value.seats <= 500 &&
  typeof value.subtitle === 'string' &&
  (value.variant === 'draft' || value.variant === 'steered');

/**
 * Void block for the upgrade card. `pendingSteer` holds the AI's proposed card
 * in the document, so one undo reverts prose and card diffs together.
 */
export const BaseInkSteerCardPlugin = definePlugin(INK_STEER_CARD_TYPE, {
  schema: {
    element: {
      properties: {
        card: property.json({
          required: true,
          validate: isInkSteerCardData,
          validationVersion: 1,
        }),
        pendingSteer: property.json({
          validate: (value): value is InkSteerCardData | null =>
            value === null || isInkSteerCardData(value),
          validationVersion: 1,
        }),
      },
      void: 'block',
    },
  },
});

const SECTIONS: Readonly<
  Record<
    ProseSectionKey,
    Readonly<{ body: string; heading: string; label: string }>
  >
> = {
  billing: {
    body: 'plan-s1-body',
    heading: 'plan-s1-heading',
    label: 'Section 1',
  },
  failover: {
    body: 'plan-s2-body',
    heading: 'plan-s2-heading',
    label: 'Section 2',
  },
  metrics: {
    body: 'plan-s3-body',
    heading: 'plan-s3-heading',
    label: 'Section 3',
  },
};

const PROSE_KEYS = ['billing', 'failover', 'metrics'] as const;

const SECTION_OF_BLOCK: Readonly<Record<string, InkSteerSectionKey>> = {
  [INK_STEER_CARD_ID]: 'card',
  'plan-s1-body': 'billing',
  'plan-s1-heading': 'billing',
  'plan-s2-body': 'failover',
  'plan-s2-heading': 'failover',
  'plan-s3-body': 'metrics',
  'plan-s3-heading': 'metrics',
};

const SECTION_ORDER: readonly InkSteerSectionKey[] = [
  'billing',
  'failover',
  'card',
  'metrics',
];

/** Card the draft response opens with. */
export const INK_STEER_DRAFT_CARD: InkSteerCardData = {
  badge: 'Monthly',
  ctaLabel: 'Contact Sales',
  ctaStyle: 'muted-rect',
  interval: 'monthly',
  monthlyPrice: 149,
  planName: 'Pro Plan',
  seats: 5,
  subtitle: 'Enterprise quote flow',
  variant: 'draft',
};

const STEERED_CARD: InkSteerCardData = {
  badge: 'Save 20%',
  ctaLabel: 'Start Pro',
  ctaStyle: 'emerald-pill',
  interval: 'annual',
  monthlyPrice: 149,
  planName: 'Pro Annual',
  seats: 5,
  subtitle: 'Instant self-serve checkout',
  variant: 'steered',
};

const DEFAULT_PROSE: Readonly<Record<ProseSectionKey, InkSteerProseRewrite>> = {
  billing: {
    body: 'Route Pro ($149/mo) and Business ($499/mo) through Stripe Checkout, with idempotent webhooks and a hosted billing portal.',
    heading: '1. Checkout, Webhooks & Portal',
  },
  failover: {
    body: 'Ship on one Cloudflare Worker with automatic retries, and defer regional failover until 100 paying teams.',
    heading: '2. Single-Region Worker Launch',
  },
  metrics: {
    body: 'Track checkout conversion, failed payments, and webhook latency in PostHog from day one.',
    heading: '3. Launch Metrics',
  },
};

/** Annual billing takes 20% off the monthly list price. */
export const inkSteerMonthlyRate = (card: InkSteerCardData) =>
  card.interval === 'annual'
    ? Math.round(card.monthlyPrice * 0.8)
    : card.monthlyPrice;

/** Seeded Q2 billing plan the AI drafted on turn one. */
export const createInitialInkSteerPlanValue = (): Value => [
  {
    children: [{ text: 'Q2 Self-Serve Billing Plan' }],
    id: 'plan-title',
    level: 3,
    type: 'heading',
  },
  {
    children: [{ bold: true, text: '1. Checkout & Webhooks' }],
    id: 'plan-s1-heading',
    type: 'paragraph',
  },
  {
    children: [
      {
        text: 'Route Pro ($149/mo) and Business ($499/mo) through Stripe Checkout with idempotent webhook sync.',
      },
    ],
    id: 'plan-s1-body',
    type: 'paragraph',
  },
  {
    children: [{ bold: true, text: '2. Multi-Region Active-Active Failover' }],
    id: 'plan-s2-heading',
    type: 'paragraph',
  },
  {
    children: [
      {
        text: 'Provision redundant Kubernetes clusters across four continents with custom consensus replication, manual DNS runbooks, and a 6-week chaos audit before taking the first payment.',
      },
    ],
    id: 'plan-s2-body',
    type: 'paragraph',
  },
  {
    card: INK_STEER_DRAFT_CARD,
    children: [{ text: '' }],
    id: INK_STEER_CARD_ID,
    pendingSteer: null,
    type: INK_STEER_CARD_TYPE,
  },
  {
    children: [{ bold: true, text: '3. Launch Metrics' }],
    id: 'plan-s3-heading',
    type: 'paragraph',
  },
  {
    children: [
      {
        text: 'Track checkout conversion and webhook latency in PostHog during week one.',
      },
    ],
    id: 'plan-s3-body',
    type: 'paragraph',
  },
];

// Stroke geometry.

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

const SECTION_LABELS: Readonly<Record<InkSteerSectionKey, string>> = {
  billing: 'Section 1',
  card: 'Upgrade Card',
  failover: 'Section 2',
  metrics: 'Section 3',
};

const GESTURE_LABELS: Readonly<Record<InkSteerGestureKind, string>> = {
  circle: 'Circle',
  mark: 'Mark',
  scratch: 'Cut',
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

// Word-level diff.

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

const pointIn = (
  entry: Readonly<{ node: unknown; path: Point['path'] }> | null | undefined,
  offset: number
): Point | null => {
  if (!entry || !ElementApi.isElement(entry.node)) return null;

  let remaining = offset;
  let last: Point | null = null;

  for (const [text, path] of NodeApi.texts(entry.node)) {
    last = { offset: text.text.length, path: [...entry.path, ...path] };
    if (remaining <= text.text.length) {
      return { offset: remaining, path: [...entry.path, ...path] };
    }
    remaining -= text.text.length;
  }

  return last;
};

const textOf = (editor: Editor, blockId: string) => {
  const entry = editor.read.nodes.byId(blockId);

  return entry ? NodeApi.string(entry.node) : '';
};

const cardEntry = (editor: Editor) => {
  const entry = editor.read.nodes.byId(INK_STEER_CARD_ID);

  return entry &&
    ElementApi.isElement(entry.node) &&
    isInkSteerCardData(entry.node.card)
    ? {
        card: entry.node.card,
        path: entry.path,
        pending: isInkSteerCardData(entry.node.pendingSteer)
          ? entry.node.pendingSteer
          : null,
      }
    : null;
};

/** Read the card and its pending AI proposal from the document. */
export const readInkSteerCard = (editor: Editor) => cardEntry(editor);

const wantsCut = (instruction: string) =>
  /\b(?:delete|remove|cut (?:it )?(?:completely|entirely))\b/iu.test(
    instruction
  );

/**
 * Deterministic rewrites for the marked sections. The note can cut a prose
 * section outright and nudge the card with `monthly`, `blue` or a `$` price.
 */
export const planInkSteerRewrites = (
  targets: readonly InkSteerTarget[],
  instruction = ''
): InkSteerRewrites => {
  const rewrites: {
    -readonly [K in keyof InkSteerRewrites]: InkSteerRewrites[K];
  } = {};

  for (const target of targets) {
    if (target.section === 'card') {
      let card: InkSteerCardData = STEERED_CARD;

      if (/\bmonthly\b/iu.test(instruction)) {
        card = {
          ...card,
          badge: 'Monthly',
          interval: 'monthly',
          planName: 'Pro Plan',
        };
      }
      if (/\bblue\b/iu.test(instruction)) {
        card = { ...card, ctaStyle: 'blue-pill' };
      }

      const price = /\$\s?(\d{2,4})/u.exec(instruction)?.[1];

      if (price) card = { ...card, monthlyPrice: Number(price) };
      rewrites.card = card;
    } else {
      rewrites[target.section] = wantsCut(instruction)
        ? 'delete'
        : DEFAULT_PROSE[target.section];
    }
  }

  return rewrites;
};

/**
 * Turn the marked targets into one undoable AI turn: tracked word-level diffs
 * on the marked prose blocks only, a pending card proposal on the card, and the
 * steering strokes digitized so they dim behind the diff.
 */
export const applyScopedInkSteer = (
  editor: Editor,
  targets: readonly InkSteerTarget[],
  instruction = '',
  byokOverride?: InkSteerRewrites | null
): InkSteerOutcome => {
  const planned = planInkSteerRewrites(targets, instruction);
  const rewrites: InkSteerRewrites = byokOverride
    ? Object.fromEntries(
        Object.entries({ ...planned, ...byokOverride }).filter(
          ([key]) => key in planned
        )
      )
    : planned;
  const markIds = [...new Set(targets.flatMap((target) => target.markIds))];
  const card = cardEntry(editor);
  const cardChanged = Boolean(rewrites.card && card);
  const edits: Array<{ blockId: string; hunks: InkSteerHunk[] }> = [];

  for (const key of PROSE_KEYS) {
    const rewrite = rewrites[key];

    if (!rewrite) continue;

    for (const part of ['heading', 'body'] as const) {
      const blockId = SECTIONS[key][part];
      const hunks = diffInkSteerWords(
        textOf(editor, blockId),
        rewrite === 'delete' ? '' : rewrite[part]
      );

      if (hunks.length > 0) edits.push({ blockId, hunks });
    }
  }

  const aiView = createEditorView(editor, { authorId: 'ai' });

  aiView.update((tx) => {
    tx.history.newBatch();
    if (rewrites.card && card) {
      tx.nodes.set({ pendingSteer: rewrites.card }, { at: card.path });
    }
    if (markIds.length > 0) {
      const ink = tx.plugin(BaseInkPlugin);
      const round = ink.submitRound(markIds, { status: 'pending' });

      ink.setDigitized(markIds, {
        at: Date.now(),
        by: 'ai',
        ...(round ? { roundId: round.id } : {}),
      });
    }
  });

  if (edits.length > 0) {
    aiView.update((tx) => {
      tx.history.merge();
      tx.plugin(AuthoredPlugin).propose({
        data: { reason: instruction.trim() || 'Steered by ink' },
      });

      for (const { blockId, hunks } of edits) {
        // Right to left, so offsets left of each hunk never move. The draft
        // drops proposed deletions until commit restores them as marks, so
        // the insertion goes where the deleted span started.
        for (const hunk of [...hunks].reverse()) {
          const start = pointIn(tx.nodes.byId(blockId), hunk.start);
          const end = pointIn(tx.nodes.byId(blockId), hunk.end);

          if (!start || !end) continue;
          if (hunk.end > hunk.start) {
            tx.text.delete({ at: { anchor: start, focus: end } });
          }
          if (hunk.insert) {
            const at = pointIn(tx.nodes.byId(blockId), hunk.start);

            if (at) tx.text.insert(hunk.insert, { at });
          }
        }
      }
    });
  }

  const editedBlockIds = edits.map(({ blockId }) => blockId);

  if (cardChanged) editedBlockIds.push(INK_STEER_CARD_ID);

  const touched = new Set(
    targets
      .map((target) => target.section)
      .filter((section) =>
        section === 'card' ? cardChanged : rewrites[section]
      )
  );
  const untouchedSections = SECTION_ORDER.length - touched.size;
  const parts = [...touched].map((section) => {
    if (section === 'card') return 'switched the card to annual self-serve';

    const rewrite = rewrites[section];

    return rewrite === 'delete'
      ? `cut ${SECTION_LABELS[section]}`
      : `rewrote ${SECTION_LABELS[section]} as “${rewrite?.heading.replace(/^\d+\.\s*/u, '')}”`;
  });

  return {
    cardChanged,
    editedBlockIds,
    summary:
      parts.length > 0
        ? `${parts.join(', ').replace(/^./u, (c) => c.toUpperCase())}. Everything you didn't mark stays as drafted.`
        : 'Nothing marked, so nothing changed.',
    untouchedSections,
  };
};

/** Accept or reject the card's pending proposal on its own. */
export const decideCardSteer = (
  editor: Editor,
  action: 'accept' | 'reject'
): boolean => {
  const card = cardEntry(editor);

  if (!card?.pending) return false;

  const { pending } = card;

  editor.update((tx) => {
    tx.history.newBatch();
    tx.nodes.set(
      action === 'accept'
        ? { card: pending, pendingSteer: null }
        : { pendingSteer: null },
      { at: card.path }
    );
  });

  return true;
};

const decideAll = (editor: Editor, action: 'accept' | 'reject') => {
  const card = cardEntry(editor);
  const pending = card?.pending;

  editor.update((tx) => {
    tx.history.newBatch();
    tx.plugin(AuthoredPlugin).decide({ action, all: true });
    if (card && pending) {
      tx.nodes.set(
        action === 'accept'
          ? { card: pending, pendingSteer: null }
          : { pendingSteer: null },
        { at: card.path }
      );
    }
  });
};

/** Commit every pending prose and card change in one undo step. */
export const acceptAllSteerChanges = (editor: Editor) =>
  decideAll(editor, 'accept');

/** Revert every pending prose and card change in one undo step. */
export const rejectAllSteerChanges = (editor: Editor) =>
  decideAll(editor, 'reject');

/** Update the committed card, e.g. from its interval toggle or seat stepper. */
export const updateInkSteerCard = (
  editor: Editor,
  patch: Partial<Pick<InkSteerCardData, 'interval' | 'seats'>>
) => {
  const card = cardEntry(editor);

  if (!card) return;

  const next = { ...card.card, ...patch };

  if (!isInkSteerCardData(next)) return;
  editor.update((tx) => {
    tx.history.newBatch();
    tx.nodes.set({ card: next }, { at: card.path });
  });
};

/** Count pending tracked changes plus a pending card proposal. */
export const countPendingSteer = (editor: Editor) =>
  editor.plugin(AuthoredPlugin).read.changes().items.length +
  (cardEntry(editor)?.pending ? 1 : 0);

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

const BYOK_SYSTEM_PROMPT = `You edit a billing launch plan. The user marked sections with a red pen. Rewrite ONLY the sections listed in "targets". Reply with a JSON object whose keys are a subset of the targets: "billing" | "failover" | "metrics" map to {"heading": string, "body": string} or the string "delete"; "card" maps to {"badge","ctaLabel","ctaStyle":"muted-rect"|"emerald-pill"|"blue-pill","interval":"monthly"|"annual","monthlyPrice":number,"planName","seats":integer,"subtitle","variant":"steered"}. Keep headings numbered like the originals. No prose outside the JSON.`;

const parseProse = (value: unknown): InkSteerProseRewrite | 'delete' | null => {
  if (value === 'delete') return 'delete';
  if (
    isRecord(value) &&
    typeof value.heading === 'string' &&
    typeof value.body === 'string' &&
    value.heading.trim() &&
    value.body.trim()
  ) {
    return { body: value.body.trim(), heading: value.heading.trim() };
  }

  return null;
};

/** Validate a model reply into rewrites for the requested sections only. */
export const validateInkSteerRewrites = (
  raw: unknown,
  sections: readonly InkSteerSectionKey[]
): InkSteerRewrites | null => {
  let value: unknown = raw;

  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!isRecord(value)) return null;

  const out: {
    -readonly [K in keyof InkSteerRewrites]: InkSteerRewrites[K];
  } = {};

  for (const section of sections) {
    if (section === 'card') {
      const { card } = value;

      if (isInkSteerCardData(card)) out.card = { ...card, variant: 'steered' };
    } else {
      const prose = parseProse(value[section]);

      if (prose) out[section] = prose;
    }
  }

  return Object.keys(out).length > 0 ? out : null;
};

/**
 * Ask an OpenAI-compatible endpoint to rewrite the marked sections. The reply
 * passes the same validator as the offline plan and never runs as code.
 */
export const requestByokInkSteer = async (
  config: InkSteerByokConfig,
  editor: Editor,
  targets: readonly InkSteerTarget[],
  instruction: string,
  signal?: AbortSignal
): Promise<InkSteerRewrites | null> => {
  const sections = targets.map((target) => target.section);
  const context = Object.fromEntries(
    sections.map((section) =>
      section === 'card'
        ? ['card', cardEntry(editor)?.card ?? null]
        : [
            section,
            {
              body: textOf(editor, SECTIONS[section].body),
              heading: textOf(editor, SECTIONS[section].heading),
            },
          ]
    )
  );
  const response = await fetch(
    `${config.endpoint.replace(/\/+$/u, '')}/chat/completions`,
    {
      body: JSON.stringify({
        messages: [
          { content: BYOK_SYSTEM_PROMPT, role: 'system' },
          {
            content: JSON.stringify({
              current: context,
              note: instruction,
              targets: targets.map(({ gesture, section }) => ({
                gesture,
                section,
              })),
            }),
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
    }
  );

  if (!response.ok) throw new Error(`AI request failed (${response.status})`);

  const payload: unknown = await response.json();
  const content =
    isRecord(payload) &&
    Array.isArray(payload.choices) &&
    isRecord(payload.choices[0]) &&
    isRecord(payload.choices[0].message)
      ? payload.choices[0].message.content
      : null;

  return validateInkSteerRewrites(content, sections);
};
