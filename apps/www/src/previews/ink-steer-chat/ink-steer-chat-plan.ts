import { definePlugin, property, type Value } from 'platejs';

/** Element type of the upgrade card embedded in the AI response. */
export const INK_STEER_CARD_TYPE = 'inkSteerCard';

/** Element id of the seeded upgrade card. */
export const INK_STEER_CARD_ID = 'plan-card';

/** What a red pen stroke over the response asks for. */
export type InkSteerGestureKind = 'circle' | 'mark' | 'scratch';

/** Plan section a stroke lands on. */
export type InkSteerSectionKey = 'billing' | 'card' | 'failover' | 'metrics';

export type InkSteerProseSectionKey = Exclude<InkSteerSectionKey, 'card'>;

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
  Partial<Record<InkSteerProseSectionKey, InkSteerProseRewrite | 'delete'>> & {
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
  durationMs: number;
  id: string;
  note: string;
  outcome: InkSteerOutcome;
  preview: InkSteerPreview | null;
  resolution?: 'accepted' | 'rejected' | 'undone';
  targets: readonly InkSteerTarget[];
}>;

/** Connection settings for an OpenAI-compatible chat completions endpoint. */
export type InkSteerByokConfig = Readonly<{
  apiKey: string;
  endpoint: string;
  model: string;
}>;

const CTA_STYLES = new Set(['blue-pill', 'emerald-pill', 'muted-rect']);

export const isRecord = (value: unknown): value is Record<string, unknown> =>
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

export const SECTIONS: Readonly<
  Record<
    InkSteerProseSectionKey,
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

export const PROSE_KEYS = ['billing', 'failover', 'metrics'] as const;

export const SECTION_OF_BLOCK: Readonly<Record<string, InkSteerSectionKey>> = {
  [INK_STEER_CARD_ID]: 'card',
  'plan-s1-body': 'billing',
  'plan-s1-heading': 'billing',
  'plan-s2-body': 'failover',
  'plan-s2-heading': 'failover',
  'plan-s3-body': 'metrics',
  'plan-s3-heading': 'metrics',
};

export const SECTION_ORDER: readonly InkSteerSectionKey[] = [
  'billing',
  'failover',
  'card',
  'metrics',
];

export const SECTION_LABELS: Readonly<Record<InkSteerSectionKey, string>> = {
  billing: 'Section 1',
  card: 'Upgrade Card',
  failover: 'Section 2',
  metrics: 'Section 3',
};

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

export const STEERED_CARD: InkSteerCardData = {
  badge: 'Save 20%',
  ctaLabel: 'Start Pro',
  ctaStyle: 'emerald-pill',
  interval: 'annual',
  monthlyPrice: 149,
  planName: 'Pro Plan',
  seats: 5,
  subtitle: 'Instant self-serve checkout',
  variant: 'steered',
};

export const DEFAULT_PROSE: Readonly<
  Record<InkSteerProseSectionKey, InkSteerProseRewrite>
> = {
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
