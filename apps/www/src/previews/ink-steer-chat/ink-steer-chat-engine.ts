import {
  createView,
  definePlugin,
  type Editor,
  type Path,
  property,
  schemaContribution,
  type Value,
  isElementNode,
  nodeText,
  nodesById,
  nodesSet,
  textDelete,
  textInsert,
  valueGet,
} from 'platejs';
import { diffWords, pointAtOffset, spansToHunks } from 'platejs/ai/artifacts';
import {
  authoredChanges,
  authoredDecide,
  authoredPropose,
} from 'platejs/authored';
import {
  type InkMark,
  inkShownMarks,
  inkCopy,
  inkSetDigitized,
  inkSubmitRound,
} from 'platejs/ink';

export const INK_STEER_CARD_TYPE = 'inkSteerCard';
export const INK_STEER_CARD_ID = 'plan-card';

export type InkSteerGestureKind = 'circle' | 'mark' | 'scratch';
export type InkSteerSectionKey = 'billing' | 'card' | 'failover' | 'metrics';
type ProseKey = Exclude<InkSteerSectionKey, 'card'>;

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

export type InkSteerTarget = Readonly<{
  blockIds: readonly string[];
  gesture: InkSteerGestureKind;
  label: string;
  markIds: readonly string[];
  section: InkSteerSectionKey;
}>;

export type InkSteerTurn = Readonly<{
  id: string;
  note: string;
  outcome: ReturnType<typeof applyScopedInkSteer>;
  preview: ReturnType<typeof buildInkPreviewSvg>;
  resolution?: 'accepted' | 'rejected';
  targets: readonly InkSteerTarget[];
  undoEntryId: number | null;
}>;

const CTA_STYLES = new Set(['blue-pill', 'emerald-pill', 'muted-rect']);

const isCardData = (v: unknown): v is InkSteerCardData => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  const { monthlyPrice: p, seats: s } = o;

  return (
    ['badge', 'ctaLabel', 'planName', 'subtitle'].every(
      (k) => typeof o[k] === 'string'
    ) &&
    CTA_STYLES.has(String(o.ctaStyle)) &&
    (o.interval === 'annual' || o.interval === 'monthly') &&
    (o.variant === 'draft' || o.variant === 'steered') &&
    typeof p === 'number' &&
    Number.isFinite(p) &&
    p > 0 &&
    typeof s === 'number' &&
    Number.isInteger(s) &&
    s >= 1 &&
    s <= 500
  );
};

export const BaseInkSteerCardPlugin = definePlugin({
  key: INK_STEER_CARD_TYPE,
  build: () => [
    schemaContribution(
      {
        element: {
          properties: {
            card: property.json({
              required: true,
              validate: isCardData,
              validationVersion: 1,
            }),
            pendingSteer: property.json({
              validate: (v): v is InkSteerCardData | null =>
                v === null || isCardData(v),
              validationVersion: 1,
            }),
          },
          void: 'block',
        },
      },
      INK_STEER_CARD_TYPE
    ),
  ],
});

const PROSE: Readonly<
  Record<ProseKey, readonly [string, string, string, string, string, string]>
> = {
  billing: [
    'plan-s1-heading',
    'plan-s1-body',
    '1. Checkout & Webhooks',
    'Route Pro ($149/mo) and Business ($499/mo) through Stripe Checkout with idempotent webhook sync.',
    '1. Checkout, Webhooks & Portal',
    'Route Pro ($149/mo) and Business ($499/mo) through Stripe Checkout, with idempotent webhooks and a hosted billing portal.',
  ],
  failover: [
    'plan-s2-heading',
    'plan-s2-body',
    '2. Multi-Region Active-Active Failover',
    'Provision redundant Kubernetes clusters across four continents with custom consensus replication, manual DNS runbooks, and a 6-week chaos audit before taking the first payment.',
    '2. Single-Region Worker Launch',
    'Ship on one Cloudflare Worker with automatic retries, and defer regional failover until 100 paying teams.',
  ],
  metrics: [
    'plan-s3-heading',
    'plan-s3-body',
    '3. Launch Metrics',
    'Track checkout conversion and webhook latency in PostHog during week one.',
    '3. Launch Metrics',
    'Track checkout conversion, failed payments, and webhook latency in PostHog from day one.',
  ],
};

const SECTIONS = ['billing', 'failover', 'card', 'metrics'] as const;

export const SECTION_LABELS: Readonly<Record<InkSteerSectionKey, string>> = {
  billing: 'Section 1',
  card: 'Upgrade Card',
  failover: 'Section 2',
  metrics: 'Section 3',
};

export const SECTION_OF_BLOCK: Readonly<Record<string, InkSteerSectionKey>> = {
  [INK_STEER_CARD_ID]: 'card',
  ...Object.fromEntries(
    Object.entries(PROSE).flatMap(([k, row]) => [
      [row[0], k as ProseKey],
      [row[1], k as ProseKey],
    ])
  ),
};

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
  ...INK_STEER_DRAFT_CARD,
  badge: 'Save 20%',
  ctaLabel: 'Start Pro',
  ctaStyle: 'emerald-pill',
  interval: 'annual',
  subtitle: 'Instant self-serve checkout',
  variant: 'steered',
};

export const inkSteerMonthlyRate = (card: InkSteerCardData) =>
  card.interval === 'annual'
    ? Math.round(card.monthlyPrice * 0.8)
    : card.monthlyPrice;

const proseBlocks = (k: ProseKey) => [
  {
    children: [{ bold: true, text: PROSE[k][2] }],
    id: PROSE[k][0],
    type: 'paragraph',
  },
  { children: [{ text: PROSE[k][3] }], id: PROSE[k][1], type: 'paragraph' },
];

export const createInitialInkSteerPlanValue = (): Value => [
  {
    children: [{ text: 'Q2 Self-Serve Billing Plan' }],
    id: 'plan-title',
    level: 3,
    type: 'heading',
  },
  ...proseBlocks('billing'),
  ...proseBlocks('failover'),
  {
    card: INK_STEER_DRAFT_CARD,
    children: [{ text: '' }],
    id: INK_STEER_CARD_ID,
    pendingSteer: null,
    type: INK_STEER_CARD_TYPE,
  },
  ...proseBlocks('metrics'),
];

const boundsOf = (samples: InkMark['samples']) => {
  const xs = samples.map(([x]) => x);
  const ys = samples.map(([, y]) => y);

  return {
    maxX: Math.max(...xs),
    maxY: Math.max(...ys),
    minX: Math.min(...xs),
    minY: Math.min(...ys),
  };
};

const pointInPoly = (px: number, py: number, poly: InkMark['samples']) => {
  let inside = false;

  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const [xi, yi, xj, yj] = [poly[i][0], poly[i][1], poly[j][0], poly[j][1]];

    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }

  return inside;
};

export const classifyInkSteerStroke = (
  samples: InkMark['samples']
): InkSteerGestureKind => {
  if (samples.length < 3) return 'mark';
  const { maxX, maxY, minX, minY } = boundsOf(samples);
  const [w, h] = [maxX - minX, maxY - minY];
  const [cx, cy, turn] = [minX + w / 2, minY + h / 2, Math.max(8, 0.12 * w)];
  let [len, wind, dir, ext, rev] = [0, 0, 0, samples[0][0], 0];
  let prev: number | null = null;

  for (let i = 0; i < samples.length; i += 1) {
    const [x, y] = samples[i];

    if (i > 0) len += Math.hypot(x - samples[i - 1][0], y - samples[i - 1][1]);
    if (Math.hypot(x - cx, y - cy) >= 2) {
      const a = Math.atan2(y - cy, x - cx);

      if (prev !== null) {
        const d = a - prev;

        wind +=
          d > Math.PI ? d - 2 * Math.PI : d < -Math.PI ? d + 2 * Math.PI : d;
      }
      prev = a;
    }
    const step = x - ext;

    if (dir === 0 ? Math.abs(step) >= turn : dir * step <= -turn) {
      if (dir !== 0) rev += 1;
      [dir, ext] = [step > 0 ? 1 : -1, x];
    } else if (dir * step > 0) {
      ext = x;
    }
  }

  const [first, last] = [samples[0], samples.at(-1) ?? samples[0]];
  const closed =
    Math.hypot(last[0] - first[0], last[1] - first[1]) <=
    0.5 * Math.hypot(w, h);

  if (
    w >= 24 &&
    h >= 18 &&
    (Math.abs(wind) >= 5.2 || (Math.abs(wind) >= 4.2 && closed))
  ) {
    return 'circle';
  }

  return rev >= 2 ||
    (w >= 40 && w >= 3 * h && Math.abs(last[0] - first[0]) >= 0.7 * len)
    ? 'scratch'
    : 'mark';
};

const blocksOfMark = (
  editor: Editor,
  mark: InkMark,
  gesture: InkSteerGestureKind
) => {
  const boxes = mark.blocks.flatMap((b) => {
    const c = inkCopy(editor, b.copy);

    return c
      ? [{ h: c.height, id: c.block, l: b.left, t: b.top, w: c.width }]
      : [];
  });

  const allIds = boxes.map((b) => b.id);

  if (boxes.length <= 1) return allIds;
  if (gesture === 'circle') {
    const order = valueGet(editor).children.map((n) =>
      typeof n.id === 'string' ? n.id : ''
    );
    const idx = boxes.map((b) => order.indexOf(b.id)).filter((i) => i !== -1);
    const inside = boxes
      .filter((b) => pointInPoly(b.l + b.w / 2, b.t + b.h / 2, mark.samples))
      .map((b) => b.id);
    const enclosed = [
      ...new Set([
        ...order.slice(Math.min(...idx) + 1, Math.max(...idx)),
        ...inside,
      ]),
    ];

    if (enclosed.length > 0) return enclosed;
  }

  const hits = boxes.map((b) =>
    mark.samples.reduce(
      (n, [x, y]) =>
        n +
        Number(
          x >= b.l - 4 &&
            x <= b.l + b.w + 4 &&
            y >= b.t - 2 &&
            y <= b.t + b.h + 2
        ),
      0
    )
  );
  const total = hits.reduce((s, c) => s + c, 0);

  return total === 0 ? allIds : allIds.filter((_, i) => hits[i] / total >= 0.2);
};

export const classifyInkSteerMarks = (editor: Editor): InkSteerTarget[] => {
  const grouped = new Map<
    InkSteerSectionKey,
    {
      blockIds: Set<string>;
      gestures: Set<InkSteerGestureKind>;
      markIds: Set<string>;
    }
  >();

  for (const mark of inkShownMarks(editor)) {
    const gesture = classifyInkSteerStroke(mark.samples);

    for (const blockId of blocksOfMark(editor, mark, gesture)) {
      const section = SECTION_OF_BLOCK[blockId];

      if (!section) continue;
      const g = grouped.get(section) ?? {
        blockIds: new Set(),
        gestures: new Set(),
        markIds: new Set(),
      };

      g.blockIds.add(blockId);
      g.gestures.add(gesture);
      g.markIds.add(mark.id);
      grouped.set(section, g);
    }
  }

  return SECTIONS.flatMap((section) => {
    const g = grouped.get(section);

    if (!g) return [];
    const gesture: InkSteerGestureKind = g.gestures.has('scratch')
      ? 'scratch'
      : g.gestures.has('circle')
        ? 'circle'
        : 'mark';
    const gLabel =
      gesture === 'scratch'
        ? 'Strike'
        : gesture === 'circle'
          ? 'Circle'
          : 'Mark';

    return [
      {
        blockIds: [...g.blockIds],
        gesture,
        label: `${gLabel} · ${SECTION_LABELS[section]}`,
        markIds: [...g.markIds],
        section,
      },
    ];
  });
};

export const diffInkSteerWords = (before: string, after: string) => {
  const out: Array<Readonly<{ end: number; insert: string; start: number }>> =
    [];

  for (const raw of spansToHunks(diffWords(before, after))) {
    const prev = out.at(-1);
    const gap = prev ? before.slice(prev.end, raw.start) : '';

    if (prev && (gap.trim() === '' || /^\s*\S{1,3}\s*$/u.test(gap))) {
      out[out.length - 1] = {
        end: raw.end,
        insert: prev.insert + gap + raw.insertText,
        start: prev.start,
      };
    } else {
      out.push({ end: raw.end, insert: raw.insertText, start: raw.start });
    }
  }

  return out;
};

export const buildInkPreviewSvg = (marks: readonly InkMark[]) => {
  const samples = marks.flatMap((m) => m.samples);

  if (samples.length === 0) return null;
  const { maxX, maxY, minX, minY } = boundsOf(samples);
  const r = (v: number) => Math.round(v * 10) / 10;

  return {
    paths: marks.flatMap((m) =>
      m.samples.length === 0
        ? []
        : [
            {
              color: m.brush.color,
              d: m.samples
                .map(
                  ([x, y], i) =>
                    `${i === 0 ? 'M' : 'L'}${r(x - minX + 8)} ${r(y - minY + 8)}`
                )
                .join(' '),
              id: m.id,
              width: m.brush.size,
            },
          ]
    ),
    viewBox: `0 0 ${r(maxX - minX + 16)} ${r(maxY - minY + 16)}`,
  };
};

export const readInkSteerCard = (editor: Editor) => {
  const e = nodesById(editor, INK_STEER_CARD_ID);

  return e && isElementNode(e.node) && isCardData(e.node.card)
    ? {
        card: e.node.card,
        path: e.path,
        pending: isCardData(e.node.pendingSteer) ? e.node.pendingSteer : null,
      }
    : null;
};

export const applyScopedInkSteer = (
  editor: Editor,
  targets: readonly InkSteerTarget[],
  instruction = ''
) => {
  const cut =
    /\b(?:delete|remove|cut (?:it )?(?:completely|entirely))\b/iu.test(
      instruction
    );
  const card = readInkSteerCard(editor);
  const sections = [...new Set(targets.map((t) => t.section))];
  const markIds = [...new Set(targets.flatMap((t) => t.markIds))];
  const pendingRoots = new Set(
    authoredChanges(editor).items.flatMap((c) =>
      c.ranges.map((r) => r.anchor.path[0])
    )
  );
  const proseTargets: Array<{
    blockId: string;
    next: string;
    section: ProseKey;
  }> = [];
  const pendingPaths: Path[] = [];
  const parts: string[] = [];
  let nextCard: InkSteerCardData | undefined;

  for (const section of sections) {
    if (section === 'card') {
      if (!card) continue;
      const price = Number(/\$\s?(\d{2,4})/u.exec(instruction)?.[1] ?? 0);
      const monthly = /\bmonthly\b/iu.test(instruction);

      nextCard = {
        ...STEERED_CARD,
        badge: monthly ? 'Monthly' : STEERED_CARD.badge,
        ctaStyle: /\bblue\b/iu.test(instruction)
          ? 'blue-pill'
          : STEERED_CARD.ctaStyle,
        interval: monthly ? 'monthly' : 'annual',
        monthlyPrice: price > 0 ? price : STEERED_CARD.monthlyPrice,
      };
      parts.push('switched the card to annual self-serve');
      continue;
    }
    const row = PROSE[section];
    const nexts = cut ? ['', ''] : [row[4], row[5]];

    for (const [i, blockId] of [row[0], row[1]].entries()) {
      const entry = nodesById(editor, blockId);

      if (!entry) continue;
      const hasPending = pendingRoots.has(entry.path[0]);

      if (hasPending) pendingPaths.push(entry.path);
      if (hasPending || nodeText(entry.node) !== nexts[i]) {
        proseTargets.push({ blockId, next: nexts[i], section });
      }
    }
  }

  const aiView = createView(editor, { authorId: 'ai' });
  const willChange = Boolean(nextCard) || proseTargets.length > 0;
  let started = false;

  if (
    willChange &&
    (nextCard || pendingPaths.length > 0 || markIds.length > 0)
  ) {
    started = true;
    aiView.update((tx) => {
      tx.history.newBatch();
      for (const path of pendingPaths) {
        authoredDecide(tx, { action: 'reject', at: path });
      }
      if (nextCard && card) {
        nodesSet(tx, { pendingSteer: nextCard }, { at: card.path });
      }
      if (markIds.length > 0) {
        const round = inkSubmitRound(tx, markIds, { status: 'pending' });

        inkSetDigitized(tx, markIds, {
          at: Date.now(),
          by: 'ai',
          ...(round ? { roundId: round.id } : {}),
        });
      }
    });
  }

  const edits = proseTargets.flatMap(({ blockId, next, section }) => {
    const entry = nodesById(editor, blockId);
    const hunks = diffInkSteerWords(entry ? nodeText(entry.node) : '', next);

    return hunks.length > 0 ? [{ blockId, hunks, section }] : [];
  });

  if (edits.length > 0) {
    aiView.update((tx) => {
      if (started) tx.history.merge();
      else tx.history.newBatch();
      authoredPropose(tx, {
        data: { reason: instruction.trim() || 'Steered by ink' },
      });
      const pt = (id: string, o: number) => {
        const e = nodesById(tx, id);
        const p =
          e && isElementNode(e.node) ? pointAtOffset(e.node, e.path, o) : null;

        return p ? { offset: p.offset, path: [...p.path] } : null;
      };

      for (const { blockId, hunks } of edits) {
        for (const h of [...hunks].reverse()) {
          const [start, end] = [pt(blockId, h.start), pt(blockId, h.end)];

          if (!start || !end) continue;
          if (h.end > h.start) {
            textDelete(tx, { at: { anchor: start, focus: end } });
          }
          const at = h.insert ? pt(blockId, h.end) : null;

          if (at) textInsert(tx, h.insert, { at });
        }
      }
    });
  }

  for (const s of new Set(edits.map((e) => e.section))) {
    parts.push(
      cut
        ? `cut ${SECTION_LABELS[s]}`
        : `rewrote ${SECTION_LABELS[s]} as "${PROSE[s][4].replace(/^\d+\.\s*/u, '')}"`
    );
  }

  const summaryParts =
    parts.length === 2 ? `${parts[0]} and ${parts[1]}` : parts.join(', ');

  return {
    editedBlockIds: [
      ...edits.map((e) => e.blockId),
      ...(nextCard ? [INK_STEER_CARD_ID] : []),
    ],
    summary:
      parts.length > 0
        ? `${summaryParts.replace(/^./u, (c) => c.toUpperCase())}. Unmarked sections stay as drafted.`
        : 'Circle or scratch out what should change and send it. I only touch what you mark.',
    untouchedSections: SECTIONS.length - parts.length,
  };
};

const decide = (editor: Editor, action: 'accept' | 'reject', all: boolean) => {
  const card = readInkSteerCard(editor);

  if (!all && !card?.pending) return false;
  editor.update((tx) => {
    tx.history.newBatch();
    if (all) authoredDecide(tx, { action, all: true });
    if (card?.pending) {
      nodesSet(
        tx,
        action === 'accept'
          ? { card: card.pending, pendingSteer: null }
          : { pendingSteer: null },
        { at: card.path }
      );
    }
  });

  return true;
};

export const decideCardSteer = (editor: Editor, action: 'accept' | 'reject') =>
  decide(editor, action, false);
export const acceptAllSteerChanges = (editor: Editor) =>
  decide(editor, 'accept', true);
export const rejectAllSteerChanges = (editor: Editor) =>
  decide(editor, 'reject', true);

export const updateInkSteerCard = (
  editor: Editor,
  patch: Partial<Pick<InkSteerCardData, 'interval' | 'seats'>>
) => {
  const card = readInkSteerCard(editor);
  const next = card ? { ...card.card, ...patch } : null;

  if (!card || !isCardData(next)) return;
  editor.update((tx) => {
    tx.history.newBatch();
    nodesSet(tx, { card: next }, { at: card.path });
  });
};

export const countPendingSteer = (editor: Editor) =>
  authoredChanges(editor).items.length +
  (readInkSteerCard(editor)?.pending ? 1 : 0);
