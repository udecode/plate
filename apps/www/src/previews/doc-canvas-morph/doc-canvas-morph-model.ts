import {
  byId,
  type DocumentJSON,
  type Editor,
  type ElementNode,
  elementOf,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  type Reader,
  recordGet,
  rootsReplace,
  span,
  type TextNode,
  valueOf,
  widthOf,
} from 'platejs';
import {
  authoredChanges,
  authoredReviewOf,
  projectAuthoredDocument,
} from 'platejs/authored';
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

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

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

export const createSeededDocCanvasMorphValue = (): DocumentJSON => ({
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

export const elementById = (reader: Reader, id: string) => {
  const key = byId(reader, id);
  return key ? elementOf(reader, key) : null;
};

const isDeletedKey = (editor: Editor, key: NodeKey) =>
  authoredReviewOf(editor, key).some((change) =>
    change.parts.some((part) => part.kind === 'delete' && part.node === key)
  );
const leavesOf = (node: ElementNode): TextNode[] => {
  const leaves: TextNode[] = [];
  const walk = (item: NodeJSON) => {
    if (isElementNode(item)) {
      for (const child of item.children) walk(child);
    } else {
      leaves.push(item);
    }
  };
  walk(node);
  return leaves;
};
const extractTitle = (leaves: readonly TextNode[], boldRun = false) => {
  const start = boldRun ? leaves.findIndex((leaf) => leaf.bold) : 0;
  if (start === -1) return '';
  const end = leaves.findIndex((l, i) => boldRun && i > start && !l.bold);
  const run = leaves.slice(start, end === -1 ? undefined : end);
  return run.map((leaf) => leaf.text).join('');
};
/** Joins the text of an element, or only its first bold run. */
const keptText = (_editor: Editor, node: ElementNode, boldRun = false) =>
  extractTitle(leavesOf(node), boldRun);
export const titleOf = (editor: Editor, node: ElementNode) =>
  (keptText(editor, node, true) || keptText(editor, node)).trim();

const rawTitleOf = (node: ElementNode) => {
  const leaves = leavesOf(node);
  return (extractTitle(leaves, true) || extractTitle(leaves)).trim();
};

const topLevelEntries = (editor: Editor) => {
  const entries: Array<{ key: NodeKey; node: ElementNode }> = [];
  let pos = 0;
  for (const child of valueOf(editor).children) {
    const width = widthOf(editor.state, child);
    if (isElementNode(child)) {
      const [hit] = editor.doc.nodes(span(pos, pos + 1));
      if (hit) entries.push({ key: hit[0], node: child });
    }
    pos += width;
  }
  return entries;
};

export type SpecCardMeta = {
  deleted: boolean;
  id: string;
  laneId: LaneId;
  pending: boolean;
  title: string;
};

const effectiveDoc = (editor: Editor): DocumentJSON =>
  authoredChanges(editor).length > 0
    ? projectAuthoredDocument(editor, 'accepted')
    : valueOf(editor);

export const readSpecItems = (editor: Editor) => {
  const items: Array<SpecItem & { pending: boolean }> = [];
  const doc = effectiveDoc(editor);
  const baseLaneById = new Map<string, LaneId>();
  let baseLane: LaneId | undefined;
  for (const { node } of topLevelEntries(editor)) {
    if (node.type === 'heading') {
      baseLane = LANE_IDS.find((lane) => lane === node.id);
    } else if (
      baseLane &&
      node.type === 'paragraph' &&
      typeof node.id === 'string'
    ) {
      baseLaneById.set(node.id, baseLane);
    }
  }
  let laneId: LaneId | undefined;
  for (const node of doc.children) {
    if (!isElementNode(node)) continue;
    const { id } = node;
    if (node.type === 'heading') {
      laneId = LANE_IDS.find((lane) => lane === id);
    } else if (laneId && node.type === 'paragraph' && typeof id === 'string') {
      const title = titleOf(editor, node);
      const baseKey = byId(editor, id);
      const movedLane = baseLaneById.has(id) && baseLaneById.get(id) !== laneId;
      const pending =
        !baseKey || movedLane || authoredReviewOf(editor, baseKey).length > 0;
      if (title) items.push({ id, laneId, pending, title });
    }
  }
  return items;
};

/** Maps every spec paragraph key (including deleted move-from ghosts) to its lane card state. */
export const readSpecCards = (editor: Editor): Record<string, SpecCardMeta> => {
  const cards: Record<string, SpecCardMeta> = {};
  const projectedLaneById = new Map<
    string,
    { laneId: LaneId; title: string }
  >();
  let projLane: LaneId | undefined;
  for (const node of effectiveDoc(editor).children) {
    if (!isElementNode(node)) continue;
    if (node.type === 'heading') {
      projLane = LANE_IDS.find((lane) => lane === node.id);
    } else if (
      projLane &&
      node.type === 'paragraph' &&
      typeof node.id === 'string'
    ) {
      const title = titleOf(editor, node) || rawTitleOf(node);
      if (title) projectedLaneById.set(node.id, { laneId: projLane, title });
    }
  }
  const seenIds = new Set<string>();
  let laneId: LaneId | undefined;
  for (const { key, node } of topLevelEntries(editor)) {
    const { id } = node;
    if (node.type === 'heading') {
      laneId = LANE_IDS.find((lane) => lane === id);
    } else if (laneId && node.type === 'paragraph') {
      const kept = titleOf(editor, node);
      const title = kept || rawTitleOf(node);
      if (!title) continue;
      const idStr = typeof id === 'string' ? id : '';
      if (idStr) seenIds.add(idStr);
      const proj = idStr ? projectedLaneById.get(idStr) : undefined;
      const movedOut = Boolean(proj && proj.laneId !== laneId);
      const deleted = movedOut || isDeletedKey(editor, key);
      const pending = deleted || authoredReviewOf(editor, key).length > 0;
      cards[String(key)] = {
        deleted,
        id: idStr,
        laneId,
        pending,
        title,
      };
      if (movedOut && proj) {
        cards[`${String(key)}:moved`] = {
          deleted: false,
          id: idStr,
          laneId: proj.laneId,
          pending: true,
          title: proj.title,
        };
      }
    }
  }
  for (const [idStr, proj] of projectedLaneById) {
    if (seenIds.has(idStr)) continue;
    cards[`proposed:${idStr}`] = {
      deleted: false,
      id: idStr,
      laneId: proj.laneId,
      pending: true,
      title: proj.title,
    };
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
  const doc = effectiveDoc(editor);
  const liveNode = doc.children.find(
    (node): node is ElementNode =>
      isElementNode(node) && node.id === MORPH_LIVE_BLOCK_ID
  );
  const liveBase = elementById(editor, MORPH_LIVE_BLOCK_ID);
  if (liveNode && (!liveBase || !isDeletedKey(editor, liveBase.key))) {
    const liveRec =
      doc.records?.[liveBlockDocStateSet.name]?.[MORPH_LIVE_BLOCK_ID] ??
      recordGet(editor, liveBlockDocStateSet.name, MORPH_LIVE_BLOCK_ID);
    const { quote } = mergeLiveBlockState(
      (liveNode.spec as LiveBlockSpec | undefined)?.state,
      liveRec,
      typeof liveNode.stateVersion === 'number' ? liveNode.stateVersion : 1
    );
    const parsed = wire.launchQuoteSchema.safeParse(quote);
    if (parsed.success) return parsed.data;
  }
  const intro = doc.children.find(
    (node): node is ElementNode =>
      isElementNode(node) && node.id === 'spec-intro'
  );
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
  const boardKey = byId(editor, MORPH_BOARD_ID);
  const shapes = boardKey ? boardShapes(editor, boardKey) : [];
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
    if (
      laneId &&
      (note.id.startsWith('card-') || byId(editor, id) || Boolean(docItems[id]))
    ) {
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
    editor.update(
      (tx) => {
        rootsReplace(tx, MORPH_BOARD_ROOT, shapes);
      },
      { merge: false }
    );
  }
  return baseline;
};
