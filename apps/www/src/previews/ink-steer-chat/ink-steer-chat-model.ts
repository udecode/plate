import {
  byId,
  definePlugin,
  type Editor,
  elementOf,
  isElementNode,
  type Json,
  type NodeJSON,
  schemaContribution,
  setProps,
} from 'platejs';
import {
  authoredAccept,
  authoredChanges,
  authoredPropose,
  authoredReject,
  authoredReviewOf,
} from 'platejs/authored';
import { inkSetDigitized } from 'platejs/labs/ink';
import { z } from 'zod';

import {
  applyWordDiffHunks,
  diffWordHunks,
  type WordDiffHunk,
} from '../preview-utils';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

export const INK_STEER_CARD_ID = 'plan-card';
const CUT_NOTE =
  /\b(?:delete|remove|cut (?:it |marked section )?(?:completely|entirely)?)\b/iu;

export const INK_STEER_PRESETS = [
  {
    label: 'Single-region + annual card',
    note: 'Single-region for launch; make this card self-serve, annual.',
  },
  {
    label: 'Cut marked section',
    note: 'Cut marked section',
  },
  {
    label: 'Blue $99/mo card',
    note: 'Make the card blue at $99/mo monthly',
  },
] as const;

const SCRIPTED_STEER_VOCAB = new Set([
  'a',
  'all',
  'an',
  'and',
  'annual',
  'at',
  'billing',
  'blue',
  'button',
  'card',
  'checkout',
  'cloudflare',
  'completely',
  'cut',
  'delete',
  'entirely',
  'failed',
  'for',
  'hosted',
  'in',
  'it',
  'launch',
  'make',
  'marked',
  'metrics',
  'mo',
  'monthly',
  'on',
  'or',
  'payments',
  'plan',
  'portal',
  'price',
  'primary',
  'region',
  'remove',
  'rewrite',
  'section',
  'sections',
  'self-serve',
  'set',
  'single',
  'single-region',
  'steer',
  'stripe',
  'the',
  'this',
  'to',
  'upgrade',
  'webhook',
  'webhooks',
  'with',
  'worker',
]);

export const isScriptedSteerInstruction = (instruction: string): boolean => {
  const trimmed = instruction.trim();
  if (!trimmed) return true;
  if (
    INK_STEER_PRESETS.some(
      (preset) => preset.note.toLowerCase() === trimmed.toLowerCase()
    )
  ) {
    return true;
  }
  const tokens = trimmed
    .toLowerCase()
    .replaceAll(/[;,.:!?()"]/g, ' ')
    .replaceAll('/mo', ' mo ')
    .split(/\s+/u)
    .filter(Boolean);

  return tokens.every(
    (token) => SCRIPTED_STEER_VOCAB.has(token) || /^\$\d{1,4}$/u.test(token)
  );
};

export const SECTIONS = ['billing', 'failover', 'card', 'metrics'] as const;
export type InkSteerSectionKey = (typeof SECTIONS)[number];

export type InkSteerTarget = Readonly<{
  blockIds: readonly string[];
  gesture: 'circle' | 'comment' | 'mark' | 'scratch';
  label: string;
  markIds: readonly string[];
  section: InkSteerSectionKey;
}>;

const cardSchema = z.object({
  ctaLabel: z.string(),
  ctaStyle: z.enum(['blue', 'muted-rect', 'primary']),
  interval: z.enum(['annual', 'monthly']),
  monthlyPrice: z.number().positive(),
  planName: z.string(),
  seats: z.number().int().min(1).max(500),
  subtitle: z.string(),
  variant: z.enum(['draft', 'steered']),
});

export type InkSteerCardData = Readonly<z.infer<typeof cardSchema>>;

const isCardData = (value: unknown): value is InkSteerCardData =>
  cardSchema.safeParse(value).success;

export const BaseInkSteerCardPlugin = definePlugin({
  key: 'inkSteerCard',
  build: () => [
    schemaContribution(
      {
        element: {
          properties: {
            card: { kind: 'json', required: true, validate: isCardData },
            pendingSteer: {
              kind: 'json',
              validate: (value): value is InkSteerCardData | null =>
                value === null || isCardData(value),
            },
          },
          group: 'block',
          void: true,
        },
      },
      'inkSteerCard'
    ),
  ],
});

const PROSE = [
  {
    draft: '1. Checkout & Webhooks',
    id: 'plan-s1-heading',
    section: 'billing',
    steered: '1. Checkout, Webhooks & Portal',
  },
  {
    draft:
      'Route Pro ($149/mo) and Business ($499/mo) through Stripe Checkout with idempotent webhook sync.',
    id: 'plan-s1-body',
    section: 'billing',
    steered:
      'Route Pro ($149/mo) and Business ($499/mo) through Stripe Checkout, with idempotent webhooks and a hosted billing portal.',
  },
  {
    draft: '2. Multi-Region Active-Active Failover',
    id: 'plan-s2-heading',
    section: 'failover',
    steered: '2. Single-Region Worker Launch',
  },
  {
    draft:
      'Provision redundant Kubernetes clusters across four continents with custom consensus replication, manual DNS runbooks, and a 6-week chaos audit before taking the first payment.',
    id: 'plan-s2-body',
    section: 'failover',
    steered:
      'Ship on one Cloudflare Worker with automatic retries, and defer regional failover until 100 paying teams.',
  },
  {
    draft: '3. Launch Metrics',
    id: 'plan-s3-heading',
    section: 'metrics',
    steered: '3. Launch Metrics',
  },
  {
    draft:
      'Track checkout conversion and webhook latency in PostHog during week one.',
    id: 'plan-s3-body',
    section: 'metrics',
    steered:
      'Track checkout conversion, failed payments, and webhook latency in PostHog from day one.',
  },
] as const;

export const SECTION_LABELS: Readonly<Record<InkSteerSectionKey, string>> = {
  billing: 'Section 1',
  card: 'Upgrade Card',
  failover: 'Section 2',
  metrics: 'Section 3',
};

export const sectionBlockIds = (section: InkSteerSectionKey): string[] =>
  section === 'card'
    ? [INK_STEER_CARD_ID]
    : PROSE.filter((block) => block.section === section).map(({ id }) => id);

export const commentTarget = (section: InkSteerSectionKey): InkSteerTarget => ({
  blockIds: sectionBlockIds(section),
  gesture: 'comment',
  label: `Comment · ${SECTION_LABELS[section]}`,
  markIds: [],
  section,
});

export const INK_STEER_DRAFT_CARD: InkSteerCardData = {
  ctaLabel: 'Contact Sales',
  ctaStyle: 'muted-rect',
  interval: 'monthly',
  monthlyPrice: 149,
  planName: 'Pro Plan',
  seats: 5,
  subtitle: 'Enterprise quote flow',
  variant: 'draft',
};

const steerCard = (instruction: string): InkSteerCardData => ({
  ...INK_STEER_DRAFT_CARD,
  ctaLabel: 'Start Pro',
  ctaStyle: /\bblue\b/iu.test(instruction) ? 'blue' : 'primary',
  interval: /\bmonthly\b/iu.test(instruction) ? 'monthly' : 'annual',
  monthlyPrice:
    Number(/\$\s?(\d{2,4})/u.exec(instruction)?.[1]) ||
    INK_STEER_DRAFT_CARD.monthlyPrice,
  subtitle: 'Instant self-serve checkout',
  variant: 'steered',
});

export const inkSteerMonthlyRate = (card: InkSteerCardData) =>
  Math.round(card.monthlyPrice * (card.interval === 'annual' ? 0.8 : 1));

const draftBlock = ({ draft, id }: (typeof PROSE)[number]) => ({
  children: [{ text: draft, ...(id.endsWith('heading') && { bold: true }) }],
  id,
  type: 'paragraph',
});

export const createInitialInkSteerPlanValue = (): readonly NodeJSON[] => [
  {
    children: [{ text: 'Q2 Self-Serve Billing Plan' }],
    id: 'plan-title',
    level: 3,
    type: 'heading',
  },
  ...PROSE.slice(0, 4).map(draftBlock),
  {
    card: INK_STEER_DRAFT_CARD,
    children: [{ text: '' }],
    id: INK_STEER_CARD_ID,
    pendingSteer: null,
    type: BaseInkSteerCardPlugin.key,
  },
  ...PROSE.slice(4).map(draftBlock),
];

/** Word hunks, with hunks split only by whitespace or a short word merged. */
export const diffInkSteerWords = (before: string, after: string) => {
  const merged: WordDiffHunk[] = [];

  for (const hunk of diffWordHunks(before, after)) {
    const prev = merged.at(-1);
    const gap = before.slice(prev?.end, hunk.start);

    if (prev && /^\s*\S{0,3}\s*$/u.test(gap)) {
      merged[merged.length - 1] = {
        end: hunk.end,
        insert: prev.insert + gap + hunk.insert,
        start: prev.start,
      };
    } else {
      merged.push(hunk);
    }
  }

  return merged;
};

export const readInkSteerCard = (editor: Editor) => {
  const key = byId(editor, INK_STEER_CARD_ID);
  const entry = key ? elementOf(editor, key) : null;
  if (!entry) return null;
  const { card, pendingSteer } = entry.node;
  if (!isCardData(card)) return null;

  return {
    card,
    key: entry.key,
    pending: isCardData(pendingSteer) ? pendingSteer : null,
  };
};

export const applyScopedInkSteer = (
  editor: Editor,
  targets: readonly InkSteerTarget[],
  instruction = ''
) => {
  if (!isScriptedSteerInstruction(instruction)) {
    return {
      editedBlockIds: [],
      scriptedFallback: true,
      summary:
        'Scripted demo: no live model is connected, so I left your draft untouched instead of running an unrelated rewrite. Pick a preset steer below, clear the note to run the ink gesture, or connect a live model in Plate AI.',
      untouchedSections: SECTIONS.length,
    };
  }

  const cut = CUT_NOTE.test(instruction);
  const sections = new Set(targets.map((target) => target.section));
  const markIds = [...new Set(targets.flatMap((target) => target.markIds))];
  const card = sections.has('card') ? readInkSteerCard(editor) : null;
  const nextCard = steerCard(instruction);
  const blocks = PROSE.flatMap(({ id, section, steered }) => {
    const key = sections.has(section) ? byId(editor, id) : null;
    const entry = key ? elementOf(editor, key) : null;
    if (!entry) return [];
    const next = cut ? '' : steered;
    const pendingChanges = authoredReviewOf(editor, entry.key);
    const proposed = pendingChanges.length > 0;

    return proposed || nodeText(entry.node) !== next
      ? [{ id, key: entry.key, next, pendingChanges, proposed, section }]
      : [];
  });
  const toReject = blocks.flatMap(({ pendingChanges }) => pendingChanges);
  if (!card && toReject.length === 0 && blocks.length === 0) {
    return {
      editedBlockIds: [],
      scriptedFallback: false,
      summary:
        'Circle or scratch out what should change and send it. I only touch what you mark.',
      untouchedSections: SECTIONS.length,
    };
  }
  if (toReject.length > 0) {
    authoredReject(editor, toReject);
  }

  const direct = card !== null || toReject.length > 0 || markIds.length > 0;

  if (card || markIds.length > 0) {
    editor.update(
      (tx) => {
        if (card) setProps(tx, card.key, { pendingSteer: nextCard });
        if (markIds.length > 0) {
          inkSetDigitized(tx, markIds, { at: Date.now(), by: 'ai' });
        }
      },
      { merge: false }
    );
  }

  // Diffed after the commit above, because rejecting restores the drafted text.
  const edits = blocks.flatMap(({ id, next, section }) => {
    const key = byId(editor, id);
    const entry = key ? elementOf(editor, key) : null;
    const hunks = diffInkSteerWords(entry ? nodeText(entry.node) : '', next);

    return hunks.length > 0 ? [{ hunks, id, section }] : [];
  });

  if (edits.length > 0) {
    authoredPropose(
      editor,
      (tx) => {
        for (const { hunks, id } of edits) {
          applyWordDiffHunks(tx, id, hunks);
        }
      },
      {
        data: {
          authorId: 'ai',
          reason: instruction.trim() || 'Steered by ink',
        },
        merge: direct,
      }
    );
  }

  const parts = SECTIONS.flatMap((section) => {
    if (edits.every((edit) => edit.section !== section)) return [];
    const label = SECTION_LABELS[section];
    const title = PROSE.find((block) => block.section === section)?.steered;

    return cut ? `cut ${label}` : `rewrote ${label} as "${title?.slice(3)}"`;
  });

  if (card) {
    parts.unshift(`switched the card to ${nextCard.interval} self-serve`);
  }

  return {
    editedBlockIds: [
      ...edits.map((edit) => edit.id),
      ...(card ? [INK_STEER_CARD_ID] : []),
    ],
    scriptedFallback: false,
    summary:
      parts.length > 0
        ? `${new Intl.ListFormat('en').format(parts).replace(/^./u, (c) => c.toUpperCase())}. Unmarked sections stay as drafted.`
        : 'Circle or scratch out what should change and send it. I only touch what you mark.',
    untouchedSections: SECTIONS.length - parts.length,
  };
};

export const decideSteer = (
  editor: Editor,
  action: 'accept' | 'reject',
  scope: 'all' | 'card' = 'all'
) => {
  const card = readInkSteerCard(editor);

  if (scope === 'all') {
    const pending = authoredChanges(editor);
    if (pending.length > 0) {
      if (action === 'accept') authoredAccept(editor, pending);
      else authoredReject(editor, pending);
    }
  }
  if (!card?.pending) return;
  const patch: Readonly<Record<string, Json>> =
    action === 'accept'
      ? { card: card.pending, pendingSteer: null }
      : { pendingSteer: null };
  editor.update(
    (tx) => {
      setProps(tx, card.key, patch);
    },
    { merge: false }
  );
};

export const updateInkSteerCard = (
  editor: Editor,
  patch: Partial<Pick<InkSteerCardData, 'interval' | 'seats'>>
) => {
  const current = readInkSteerCard(editor);
  const next = { ...current?.card, ...patch };

  if (!current || !isCardData(next)) return;
  editor.update(
    (tx) => {
      setProps(tx, current.key, { card: next });
    },
    { merge: false }
  );
};

export const countPendingSteer = (editor: Editor) =>
  authoredChanges(editor).length + (readInkSteerCard(editor)?.pending ? 1 : 0);
