import {
  type Editor,
  type EditorDocumentValue,
  type ElementNode,
  isElementNode,
  nodesById,
  nodeText,
  nodeTexts,
  recordGet,
  rootsReplace,
  valueGet,
} from 'platejs';
import { authoredReviewOf } from 'platejs/authored';
import { boardShapes } from 'platejs/labs/board';
import {
  LIVE_BLOCK_COMPUTED_FUNCTIONS,
  mergeLiveBlockState,
} from 'platejs/labs/explainer';

import {
  liveBlockDocStateSet,
  type LiveBlockSpec,
} from '@/registry/components/editor/live-block-schema';

import * as wire from './doc-canvas-morph-wire';

export const MORPH_BOARD_ID = 'morph-board';
export const MORPH_BOARD_ROOT = 'board:morph';
export const MORPH_LIVE_BLOCK_ID = 'morph-quote-live';

export const LANE_IDS = ['lane-ship', 'lane-harden', 'lane-next'] as const;
export type LaneId = (typeof LANE_IDS)[number];
export const LANE_META = {
  'lane-harden': { dot: 'bg-blue-500', fill: 'blue', label: 'Hardening' },
  'lane-next': {
    dot: 'bg-orange-500',
    fill: 'orange',
    label: 'Blocked / Next',
  },
  'lane-ship': { dot: 'bg-emerald-500', fill: 'green', label: 'Ship Now' },
};
export const frameIdOf = (laneId: LaneId) => laneId.replace('lane-', 'frame-');
const laneOfFrame = (frameId?: string) =>
  LANE_IDS.find((laneId) => frameIdOf(laneId) === frameId);

type SpecItem = { id: string; laneId: LaneId; title: string };
export type BoardItem = { laneId: LaneId; shapeId: string; text: string };
export type BoardMorphBaseline = { items: Record<string, BoardItem> };

const SEEDS = [
  'spec-stripe|lane-ship|@maya|May 14|Stripe Checkout sessions|Hosted checkout for Pro and Business with tax IDs and SCA.',
  'spec-webhook|lane-ship|@devon|May 15|Signed webhook sync|Verify Stripe signatures and upsert subscriptions idempotently.',
  'spec-failover|lane-harden|@priya|May 18|Webhook retry failover|Replay missed events from a dead-letter queue within 5 minutes.',
  'spec-audit|lane-harden|@sam|May 19|Billing audit log|Record every plan, seat and price change with actor and invoice ID.',
  'spec-proration|lane-next|@maya|May 22|Annual seat proration|Prorate mid-cycle seat changes on annual plans before renewal.',
].map((seed) => {
  const [id, laneId, owner, target, title, detail] = seed.split('|');
  return { detail, id, laneId: laneId as LaneId, owner, target, title };
});
const RELATIONS = [
  ['spec-stripe', 'spec-webhook', 'verifies'],
  ['spec-webhook', 'spec-audit', 'logs to'],
  ['spec-failover', 'spec-proration', 'unblocks'],
];

/** Reads the seeded owner and date by id, or by title for a moved item's new copy. */
export const seedMetaOf = (id: string, title?: string) =>
  SEEDS.find((seed) => seed.id === id || seed.title === title);

const NOTE_PREFIX = 'spec-board-';
export const shapeIdForItem = (id: string) =>
  id.startsWith(NOTE_PREFIX) ? id.slice(NOTE_PREFIX.length) : `card-${id}`;
export const itemIdForShape = (id: string) =>
  id.startsWith('card-') ? id.slice(5) : `${NOTE_PREFIX}${id}`;

export const CARD_PITCH = 150;
export const CARD_INSET = 16;
export const frameHeight = (cards: number) =>
  CARD_PITCH * Math.max(3, cards) - 40;

/** Fractional index keys: the `c` prefix marks a three-digit integer part. */
export const zKey = (index: number) =>
  `c${index.toString(36).padStart(3, '0')}`;

const paragraph = (text: string) => ({
  children: [{ text }],
  type: 'paragraph',
});
const heading = (id: string, text: string, level: 1 | 2) => ({
  children: [{ text }],
  id,
  level,
  type: 'heading',
});
export const itemParagraph = (id: string, title: string, detail?: string) => ({
  children: [
    { bold: true, text: title },
    ...(detail ? [{ text: `: ${detail}` }] : []),
  ],
  id,
  type: 'paragraph',
});

export const describeQuote = (quote: wire.LaunchQuoteState) =>
  `Self-serve billing rollout for Pro ($149/mo) and Business ($499/mo) workspaces. Current quote models ${quote.seats} ${quote.tier} seats at ${String(LIVE_BLOCK_COMPUTED_FUNCTIONS.formatCurrency({ amount: quote.monthlyTotal }))}/mo${quote.annual ? ' billed annually' : ''}.`;
const QUOTE_RE =
  /(\d+)\s+(Pro|Business)\s+seats\s+at\s+\$[\d,]+\/mo(\s+billed\s+annually)?/;

const buildBoardShapes = (items: readonly SpecItem[]): ElementNode[] => {
  const lanes = LANE_IDS.map((laneId, index) => ({
    ...LANE_META[laneId],
    cards: items.filter((item) => item.laneId === laneId),
    frameId: frameIdOf(laneId),
    origin: { x: index * 404, y: 36 },
  }));
  const height = frameHeight(Math.max(...lanes.map((l) => l.cards.length)));
  const frames = lanes.map(({ frameId, label, origin }) => ({
    children: [{ text: '' }],
    name: label,
    place: { origin, ...origin },
    shapeId: frameId,
    size: { height, width: 268 },
    type: 'boardFrame',
  }));
  const notes = lanes.flatMap(({ cards, fill, frameId, origin }) =>
    cards.map(({ id, title }, slot) => ({
      children: [paragraph(title)],
      fill,
      place: {
        frame: frameId,
        frameOrigin: origin,
        x: CARD_INSET,
        y: CARD_INSET + slot * CARD_PITCH,
      },
      shapeId: shapeIdForItem(id),
      size: { height: 78, width: 236 },
      textSize: 's',
      type: 'boardNote',
    }))
  );
  const bindTo = (id: string) => ({
    anchor: [0.5, 0.5],
    shape: shapeIdForItem(id),
    x: 0,
    y: 0,
  });
  const arrows = RELATIONS.filter(([from, to]) =>
    [from, to].every((id) => items.some((item) => item.id === id))
  ).map(([from, to, label]) => ({
    children: [paragraph(label)],
    end: bindTo(to),
    shapeId: `arrow-${from}-${to}`,
    start: bindTo(from),
    type: 'boardArrow',
  }));
  return [...frames, ...notes, ...arrows].map((shape, index) => ({
    ...shape,
    zIndex: zKey(index),
  }));
};

export const createSeededDocCanvasMorphValue = (): EditorDocumentValue => ({
  children: [
    heading('spec-title', 'Checkout v2 Launch Spec', 1),
    {
      ...paragraph(describeQuote(wire.DEFAULT_LAUNCH_QUOTE_STATE)),
      id: 'spec-intro',
    },
    ...LANE_IDS.flatMap((laneId) => [
      heading(laneId, LANE_META[laneId].label, 2),
      ...SEEDS.filter((seed) => seed.laneId === laneId).map((seed) =>
        itemParagraph(seed.id, seed.title, seed.detail)
      ),
    ]),
    {
      childRoots: { shapes: MORPH_BOARD_ROOT },
      children: [{ text: '' }],
      height: 400,
      id: MORPH_BOARD_ID,
      type: 'board',
    },
  ],
  roots: { [MORPH_BOARD_ROOT]: buildBoardShapes(SEEDS) },
});

export const elementById = (
  editor: Parameters<typeof nodesById>[0],
  id: string
) => {
  const { node, path } = nodesById(editor, id) ?? {};
  return node && path && isElementNode(node) ? { node, path } : null;
};

const isDeleted = (editor: Editor, node: unknown) =>
  authoredReviewOf(editor, node).marks.some((mark) => mark.kind === 'delete');
const leavesOf = (node: ElementNode) =>
  [...nodeTexts(node)].map(([leaf]) => leaf);
const extractTitle = (
  leaves: ReadonlyArray<ReturnType<typeof leavesOf>[number]>,
  boldRun = false
) => {
  const start = boldRun ? leaves.findIndex((leaf) => leaf.bold) : 0;
  if (start === -1) return '';
  const end = leaves.findIndex((l, i) => boldRun && i > start && !l.bold);
  const run = leaves.slice(start, end === -1 ? undefined : end);
  return run.map((leaf) => leaf.text).join('');
};
/** Joins the text a review would keep, or only its first bold run. */
const keptText = (editor: Editor, node: ElementNode, boldRun = false) =>
  extractTitle(
    leavesOf(node).filter((leaf) => !isDeleted(editor, leaf)),
    boldRun
  );
export const titleOf = (editor: Editor, node: ElementNode) =>
  (keptText(editor, node, true) || keptText(editor, node)).trim();

const rawTitleOf = (node: ElementNode) => {
  const leaves = leavesOf(node);
  return (extractTitle(leaves, true) || extractTitle(leaves)).trim();
};

export type SpecCardMeta = {
  deleted: boolean;
  id: string;
  laneId: LaneId;
  pending: boolean;
  title: string;
};

export const readSpecItems = (editor: Editor) => {
  const items: Array<SpecItem & { pending: boolean }> = [];
  let laneId: LaneId | undefined;
  for (const node of valueGet(editor).children) {
    if (!isElementNode(node)) continue;
    const { id } = node;
    if (node.type === 'heading') {
      laneId = LANE_IDS.find((lane) => lane === id);
    } else if (laneId && node.type === 'paragraph' && typeof id === 'string') {
      const title = titleOf(editor, node);
      // A query by path would also match blocks a move only passed over.
      const pending = [node, ...leavesOf(node)].some(
        (part) => authoredReviewOf(editor, part).marks.length > 0
      );
      if (title) items.push({ id, laneId, pending, title });
    }
  }
  return items;
};

/** Maps every spec paragraph key (including deleted move-from ghosts) to its lane card state. */
export const readSpecCards = (editor: Editor): Record<string, SpecCardMeta> => {
  const cards: Record<string, SpecCardMeta> = {};
  let laneId: LaneId | undefined;
  for (const node of valueGet(editor).children) {
    if (!isElementNode(node)) continue;
    const { id } = node;
    if (node.type === 'heading') {
      laneId = LANE_IDS.find((lane) => lane === id);
    } else if (laneId && node.type === 'paragraph') {
      const leaves = leavesOf(node);
      const kept = titleOf(editor, node);
      const title = kept || rawTitleOf(node);
      if (!title) continue;
      const deleted =
        !kept &&
        (isDeleted(editor, node) ||
          (leaves.length > 0 &&
            leaves.every((leaf) => isDeleted(editor, leaf))));
      const pending =
        deleted ||
        [node, ...leaves].some(
          (part) => authoredReviewOf(editor, part).marks.length > 0
        );
      cards[String(editor.key(node))] = {
        deleted,
        id: typeof id === 'string' ? id : '',
        laneId,
        pending,
        title,
      };
    }
  }
  return cards;
};

export const baselineFromDoc = (editor: Editor): BoardMorphBaseline => ({
  items: Object.fromEntries(
    readSpecItems(editor).map(({ id, laneId, title }) => [
      id,
      { laneId, shapeId: shapeIdForItem(id), text: title },
    ])
  ),
});

/** Reads the quote from the embedded live block, or from the intro sentence. */
export const readDocQuote = (editor: Editor) => {
  const live = elementById(editor, MORPH_LIVE_BLOCK_ID)?.node;
  if (live && !isDeleted(editor, live)) {
    const { quote } = mergeLiveBlockState(
      (live.spec as LiveBlockSpec | undefined)?.state,
      recordGet(editor, liveBlockDocStateSet.name, MORPH_LIVE_BLOCK_ID),
      typeof live.stateVersion === 'number' ? live.stateVersion : 1
    );
    const parsed = wire.launchQuoteSchema.safeParse(quote);
    if (parsed.success) return parsed.data;
  }
  const intro = elementById(editor, 'spec-intro')?.node;
  const [, seats, tier, annual] =
    QUOTE_RE.exec(intro ? keptText(editor, intro) : '') ?? [];
  const parsed = wire.launchQuoteSchema.safeParse({
    annual: Boolean(annual),
    seats: Number(seats),
    tier,
  });
  return parsed.data ?? wire.DEFAULT_LAUNCH_QUOTE_STATE;
};

export const readBoard = (editor: Editor) => {
  const board = elementById(editor, MORPH_BOARD_ID)?.node;
  const shapes = board ? boardShapes(editor, editor.key(board)) : [];
  const frames = shapes.flatMap((shape) => {
    const laneId = laneOfFrame(shape.id);
    return shape.kind === 'frame' && laneId
      ? [{ box: { ...shape.place, ...shape.size }, id: shape.id, laneId }]
      : [];
  });
  const notes = shapes.flatMap((shape) =>
    shape.kind === 'shape' && shape.node.type === 'boardNote'
      ? [{ ...shape, laneId: laneOfFrame(shape.frame) }]
      : []
  );
  return { frames, notes };
};

/** Reads the board as folded: a card parked outside every lane keeps its doc lane. */
export const captureBaseline = (editor: Editor): BoardMorphBaseline => {
  const docItems = baselineFromDoc(editor).items;
  const items: BoardMorphBaseline['items'] = {};
  for (const note of readBoard(editor).notes) {
    const id = itemIdForShape(note.id);
    const laneId = note.laneId ?? docItems[id]?.laneId;
    // A note the user added counts only once a fold has put it in the doc.
    if (laneId && (note.id.startsWith('card-') || nodesById(editor, id))) {
      const text = nodeText(note.node).trim();
      items[id] = { laneId, shapeId: note.id, text };
    }
  }
  return { items };
};

/** Lays the board out again from the doc when its cards no longer match. */
export const projectDocToBoard = (editor: Editor) => {
  const baseline = baselineFromDoc(editor);
  if (JSON.stringify(baseline) !== JSON.stringify(captureBaseline(editor))) {
    const shapes = buildBoardShapes(readSpecItems(editor));
    editor.update((tx) => {
      tx.history.newBatch();
      rootsReplace(tx, MORPH_BOARD_ROOT, shapes);
    });
  }
  return baseline;
};
