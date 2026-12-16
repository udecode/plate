import {
  createEditorView,
  type Editor,
  type EditorDocumentValue,
  type Element,
  ElementApi,
  NodeApi,
  type NodeKey,
  type Point,
} from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import {
  BaseBoardPlugin,
  type BoardMemberEntry,
  type BoardPlace,
} from 'platejs/board';

import {
  LIVE_BLOCK_TYPE,
  type LiveBlockSpec,
} from '@/registry/components/editor/live-block-schema';

import {
  computeLaunchQuoteMetrics,
  DEFAULT_LAUNCH_QUOTE_STATE,
  formatUsd,
  type LaunchQuoteState,
} from './doc-canvas-morph-protocol';

export const MORPH_BOARD_ID = 'morph-board';
export const MORPH_BOARD_ROOT = 'board:morph';
export const MORPH_LIVE_BLOCK_ID = 'morph-quote-live';
export const MORPH_FOLD_REASON = 'Folded from Board & AG-UI';
export const MORPH_AGENT_ID = 'agent-wire';

export type MorphLaneId = 'lane-harden' | 'lane-next' | 'lane-ship';

type MorphLane = Readonly<{
  fill: string;
  frameId: string;
  id: MorphLaneId;
  name: string;
}>;

export const MORPH_LANES: readonly MorphLane[] = [
  { fill: 'green', frameId: 'frame-ship', id: 'lane-ship', name: 'Ship Now' },
  {
    fill: 'blue',
    frameId: 'frame-harden',
    id: 'lane-harden',
    name: 'Hardening',
  },
  {
    fill: 'orange',
    frameId: 'frame-next',
    id: 'lane-next',
    name: 'Blocked / Next',
  },
];

const LANE_BY_ID = new Map(MORPH_LANES.map((lane) => [lane.id, lane]));
const LANE_BY_FRAME = new Map(MORPH_LANES.map((lane) => [lane.frameId, lane]));

const isLaneId = (id: unknown): id is MorphLaneId =>
  typeof id === 'string' && LANE_BY_ID.has(id as MorphLaneId);

/** Lane geometry: three columns fitting beside the docked A2UI panel at 1100px+. */
export const MORPH_LAYOUT = {
  frameHeight: 300,
  frameWidth: 214,
  frameX: [24, 260, 496],
  frameY: 36,
  noteGap: 12,
  noteHeight: 72,
  noteInset: 14,
  noteWidth: 186,
} as const;

type SeedItem = Readonly<{
  detail: string;
  id: string;
  lane: MorphLaneId;
  title: string;
}>;

const SEED_ITEMS: readonly SeedItem[] = [
  {
    detail: 'Hosted checkout for Pro and Business with tax IDs and SCA.',
    id: 'spec-stripe',
    lane: 'lane-ship',
    title: 'Stripe Checkout sessions',
  },
  {
    detail: 'Verify Stripe signatures and upsert subscriptions idempotently.',
    id: 'spec-webhook',
    lane: 'lane-ship',
    title: 'Signed webhook sync',
  },
  {
    detail: 'Replay missed events from a dead-letter queue within 5 minutes.',
    id: 'spec-failover',
    lane: 'lane-harden',
    title: 'Webhook retry failover',
  },
  {
    detail:
      'Record every plan, seat and price change with actor and invoice ID.',
    id: 'spec-audit',
    lane: 'lane-harden',
    title: 'Billing audit log',
  },
  {
    detail: 'Prorate mid-cycle seat changes on annual plans before renewal.',
    id: 'spec-proration',
    lane: 'lane-next',
    title: 'Annual seat proration',
  },
];

type MorphRelation = Readonly<{
  end: string;
  label: string;
  start: string;
}>;

export const MORPH_RELATIONS: readonly MorphRelation[] = [
  { end: 'spec-webhook', label: 'verifies', start: 'spec-stripe' },
  { end: 'spec-audit', label: 'logs to', start: 'spec-webhook' },
  { end: 'spec-proration', label: 'unblocks', start: 'spec-failover' },
];

const INTRO_LEAD =
  'Self-serve billing rollout for Pro ($149/mo) and Business ($499/mo) workspaces.';

/** The intro's quote sentence, which the A2UI quote rewrites on fold. */
export const describeQuote = (quote: LaunchQuoteState) => {
  const { annual, monthlyTotal, seats, tier } =
    computeLaunchQuoteMetrics(quote);

  return `${INTRO_LEAD} Current quote models ${seats} ${tier} seats at ${formatUsd(monthlyTotal)}/mo${annual ? ' billed annually' : ''}.`;
};

export const shapeIdForItem = (itemId: string) => `card-${itemId}`;

const itemParagraph = (id: string, title: string, detail?: string) => ({
  children: detail
    ? [{ bold: true, text: title }, { text: `: ${detail}` }]
    : [{ bold: true, text: title }],
  id,
  type: 'paragraph',
});

/** A spec item as the document holds it. */
export type MorphSpecItem = Readonly<{
  id: string;
  laneId: MorphLaneId;
  title: string;
}>;

export type MorphSpecModel = Readonly<{
  items: readonly MorphSpecItem[];
}>;

/** One card's place in the snapshot taken when the doc morphs to the board. */
export type BoardMorphBaselineItem = Readonly<{
  laneId: MorphLaneId;
  shapeId: string;
  text: string;
}>;

export type BoardFrameBounds = Readonly<{
  frameId: string;
  height: number;
  width: number;
  x: number;
  y: number;
}>;

export type BoardMorphBaseline = Readonly<{
  frameBounds: Readonly<Record<MorphLaneId, BoardFrameBounds>>;
  items: Readonly<Record<string, BoardMorphBaselineItem>>;
}>;

const zKey = (index: number) =>
  `a${'0123456789abcdefghijklmnopqrstuvwxyz'[Math.min(index, 35)]}`;

const frameHeightFor = (count: number) =>
  Math.max(
    MORPH_LAYOUT.frameHeight,
    MORPH_LAYOUT.noteInset * 2 +
      count * MORPH_LAYOUT.noteHeight +
      Math.max(0, count - 1) * MORPH_LAYOUT.noteGap
  );

const slotOffset = (index: number) => ({
  x: MORPH_LAYOUT.noteInset,
  y:
    MORPH_LAYOUT.noteInset +
    index * (MORPH_LAYOUT.noteHeight + MORPH_LAYOUT.noteGap),
});

type Box = Readonly<{ height: number; width: number; x: number; y: number }>;

const pickAnchors = (from: Box, to: Box) => {
  const dx = to.x + to.width / 2 - (from.x + from.width / 2);
  const dy = to.y + to.height / 2 - (from.y + from.height / 2);

  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0
      ? { end: [0, 0.5] as const, start: [1, 0.5] as const }
      : { end: [1, 0.5] as const, start: [0, 0.5] as const };
  }

  return dy >= 0
    ? { end: [0.5, 0] as const, start: [0.5, 1] as const }
    : { end: [0.5, 1] as const, start: [0.5, 0] as const };
};

const anchorPoint = (box: Box, anchor: readonly [number, number]) => ({
  x: box.x + box.width * anchor[0],
  y: box.y + box.height * anchor[1],
});

/**
 * Lay the spec out as board shapes: one frame per lane, a note per item in
 * doc order, and a bound arrow per relation whose ends both exist.
 */
export const buildBoardShapesFromSpec = (spec: MorphSpecModel) => {
  const shapes: Element[] = [];
  const boxes = new Map<string, Box>();
  const baselineItems: Record<string, BoardMorphBaselineItem> = {};
  const frameBounds = {} as Record<MorphLaneId, BoardFrameBounds>;

  MORPH_LANES.forEach((lane, laneIndex) => {
    const laneItems = spec.items.filter((item) => item.laneId === lane.id);
    const x = MORPH_LAYOUT.frameX[laneIndex];
    const y = MORPH_LAYOUT.frameY;
    const height = frameHeightFor(laneItems.length);

    frameBounds[lane.id] = {
      frameId: lane.frameId,
      height,
      width: MORPH_LAYOUT.frameWidth,
      x,
      y,
    };
    shapes.push({
      children: [{ text: '' }],
      name: lane.name,
      place: { origin: { x, y }, x, y },
      shapeId: lane.frameId,
      size: { height, width: MORPH_LAYOUT.frameWidth },
      type: 'boardFrame',
      zIndex: zKey(laneIndex),
    });
  });

  for (const lane of MORPH_LANES) {
    const frame = frameBounds[lane.id];

    spec.items
      .filter((item) => item.laneId === lane.id)
      .forEach((item, slot) => {
        const offset = slotOffset(slot);
        const shapeId = shapeIdForItem(item.id);

        boxes.set(item.id, {
          height: MORPH_LAYOUT.noteHeight,
          width: MORPH_LAYOUT.noteWidth,
          x: frame.x + offset.x,
          y: frame.y + offset.y,
        });
        baselineItems[item.id] = { laneId: lane.id, shapeId, text: item.title };
        shapes.push({
          children: [{ children: [{ text: item.title }], type: 'paragraph' }],
          fill: lane.fill,
          place: {
            frame: lane.frameId,
            frameOrigin: { x: frame.x, y: frame.y },
            ...offset,
          },
          shapeId,
          size: {
            height: MORPH_LAYOUT.noteHeight,
            width: MORPH_LAYOUT.noteWidth,
          },
          textSize: 's',
          type: 'boardNote',
          zIndex: zKey(shapes.length),
        });
      });
  }

  for (const relation of MORPH_RELATIONS) {
    const from = boxes.get(relation.start);
    const to = boxes.get(relation.end);

    if (!from || !to) continue;

    const anchors = pickAnchors(from, to);

    shapes.push({
      children: [{ children: [{ text: relation.label }], type: 'paragraph' }],
      dash: 'solid',
      end: {
        anchor: anchors.end,
        shape: shapeIdForItem(relation.end),
        ...anchorPoint(to, anchors.end),
      },
      opacity: 1,
      shapeId: `arrow-${relation.start}-${relation.end}`,
      start: {
        anchor: anchors.start,
        shape: shapeIdForItem(relation.start),
        ...anchorPoint(from, anchors.start),
      },
      strokeColor: 'currentColor',
      strokeWidth: 's',
      textSize: 's',
      type: 'boardArrow',
      zIndex: zKey(shapes.length),
    });
  }

  return {
    baseline: {
      frameBounds,
      items: baselineItems,
    } satisfies BoardMorphBaseline,
    shapes,
  };
};

const SEED_SPEC: MorphSpecModel = {
  items: SEED_ITEMS.map(({ id, lane, title }) => ({ id, laneId: lane, title })),
};

/** The seeded Checkout v2 spec with its board already projected into the same document. */
export const createSeededDocCanvasMorphValue = (): EditorDocumentValue => {
  const laneBlocks = MORPH_LANES.flatMap((lane) => [
    { children: [{ text: lane.name }], id: lane.id, level: 2, type: 'heading' },
    ...SEED_ITEMS.filter((item) => item.lane === lane.id).map((item) =>
      itemParagraph(item.id, item.title, item.detail)
    ),
  ]);

  return {
    children: [
      {
        children: [{ text: 'Checkout v2 Launch Spec' }],
        id: 'spec-title',
        level: 1,
        type: 'heading',
      },
      {
        children: [{ text: describeQuote(DEFAULT_LAUNCH_QUOTE_STATE) }],
        id: 'spec-intro',
        type: 'paragraph',
      },
      ...laneBlocks,
      {
        childRoots: { shapes: MORPH_BOARD_ROOT },
        children: [{ text: '' }],
        height: 400,
        id: MORPH_BOARD_ID,
        type: 'board',
      },
    ],
    roots: { [MORPH_BOARD_ROOT]: buildBoardShapesFromSpec(SEED_SPEC).shapes },
  };
};

const titleOf = (text: string) => {
  const colon = text.indexOf(': ');

  return colon === -1 ? text : text.slice(0, colon);
};

/** Read lanes and items from the document: each lane heading owns the paragraphs under it. */
export const readSpecModel = (editor: Editor): MorphSpecModel => {
  const items: MorphSpecItem[] = [];
  let laneId: MorphLaneId | null = null;

  for (const node of editor.read.value().children) {
    if (!ElementApi.isElement(node)) continue;
    if (isLaneId(node.id)) {
      laneId = node.id;
      continue;
    }
    if (node.type === 'heading') {
      laneId = null;
      continue;
    }
    if (laneId && node.type === 'paragraph' && typeof node.id === 'string') {
      const title = titleOf(NodeApi.string(node)).trim();

      if (title) items.push({ id: node.id, laneId, title });
    }
  }

  return { items };
};

export const findMorphBoardKey = (editor: Editor): NodeKey | null => {
  const entry = editor.read.nodes.byId(MORPH_BOARD_ID);

  return entry && ElementApi.isElement(entry.node)
    ? editor.key(entry.node)
    : null;
};

type BoardShape = BoardMemberEntry;

const readMorphShapes = (editor: Editor) => {
  const boardKey = findMorphBoardKey(editor);

  return boardKey ? editor.plugin(BaseBoardPlugin).read.shapes(boardKey) : [];
};

/** Rebuild the board from the doc, and return the snapshot fold compares against. */
export const projectDocToBoard = (editor: Editor): BoardMorphBaseline => {
  const { baseline, shapes } = buildBoardShapesFromSpec(readSpecModel(editor));

  if (!sameBoard(baseline, captureBaseline(editor))) {
    editor.update((tx) => {
      tx.history.newBatch();
      tx.roots.replace(MORPH_BOARD_ROOT, shapes);
    });
  }

  return baseline;
};

const sameBoard = (left: BoardMorphBaseline, right: BoardMorphBaseline) => {
  const leftIds = Object.keys(left.items);

  return (
    leftIds.length === Object.keys(right.items).length &&
    leftIds.every((id) => {
      const a = left.items[id];
      const b = right.items[id];

      return (
        b &&
        a.laneId === b.laneId &&
        a.text === b.text &&
        a.shapeId === b.shapeId
      );
    })
  );
};

type LiveFrame = Readonly<{ box: Box; lane: MorphLane }>;

const liveFrames = (shapes: readonly BoardShape[]): LiveFrame[] =>
  shapes.flatMap((entry) => {
    if (entry.kind !== 'frame') return [];

    const lane = LANE_BY_FRAME.get(entry.id);

    return lane ? [{ box: { ...entry.place, ...entry.size }, lane }] : [];
  });

const centerOf = (
  entry: Readonly<{
    place: BoardPlace;
    size: { height: number; width: number };
  }>
) => ({
  x: entry.place.x + entry.size.width / 2,
  y: entry.place.y + entry.size.height / 2,
});

const contains = (box: Box, point: BoardPlace) =>
  point.x >= box.x &&
  point.x <= box.x + box.width &&
  point.y >= box.y &&
  point.y <= box.y + box.height;

const laneOfShape = (
  entry: BoardShape,
  frames: readonly LiveFrame[],
  nearest = false
): MorphLaneId | null => {
  if (entry.kind !== 'shape') return null;

  const byFrame = entry.frame ? LANE_BY_FRAME.get(entry.frame) : undefined;

  if (byFrame) return byFrame.id;

  const center = centerOf(entry);
  const inside = frames.find((frame) => contains(frame.box, center));

  if (inside || !nearest) return inside?.lane.id ?? null;

  let best: LiveFrame | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const frame of frames) {
    const distance = Math.abs(frame.box.x + frame.box.width / 2 - center.x);

    if (distance < bestDistance) {
      bestDistance = distance;
      best = frame;
    }
  }

  return best?.lane.id ?? null;
};

/** Snapshot the live board as a baseline, e.g. right after a fold. */
export const captureBaseline = (editor: Editor): BoardMorphBaseline => {
  const shapes = readMorphShapes(editor);
  const frames = liveFrames(shapes);
  const frameBounds = {} as Record<MorphLaneId, BoardFrameBounds>;
  const items: Record<string, BoardMorphBaselineItem> = {};

  for (const frame of frames) {
    frameBounds[frame.lane.id] = { frameId: frame.lane.frameId, ...frame.box };
  }
  for (const entry of shapes) {
    if (entry.kind !== 'shape' || !entry.id.startsWith('card-')) continue;

    const laneId = laneOfShape(entry, frames);

    if (laneId) {
      items[entry.id.slice('card-'.length)] = {
        laneId,
        shapeId: entry.id,
        text: NodeApi.string(entry.node).trim(),
      };
    }
  }

  return { frameBounds, items };
};

export type SpatialMove = Readonly<{
  fromLane: MorphLaneId;
  itemId: string;
  title: string;
  toLane: MorphLaneId;
}>;

export type SpatialTextEdit = Readonly<{
  after: string;
  before: string;
  itemId: string;
}>;

export type SpatialAddedNote = Readonly<{
  laneId: MorphLaneId;
  shapeId: string;
  text: string;
}>;

export type QuoteDelta = Readonly<{
  after: LaunchQuoteState;
  before: LaunchQuoteState;
}>;

export type SpatialEditSummary = Readonly<{
  addedNotes: readonly SpatialAddedNote[];
  labels: readonly string[];
  moves: readonly SpatialMove[];
  quoteDelta: QuoteDelta | null;
  textEdits: readonly SpatialTextEdit[];
  totalCount: number;
}>;

export const EMPTY_SPATIAL_SUMMARY: SpatialEditSummary = {
  addedNotes: [],
  labels: [],
  moves: [],
  quoteDelta: null,
  textEdits: [],
  totalCount: 0,
};

const quoteChanged = (before: LaunchQuoteState, after: LaunchQuoteState) =>
  before.tier !== after.tier ||
  before.seats !== after.seats ||
  before.annual !== after.annual;

const describeQuoteChange = ({ after, before }: QuoteDelta) => {
  const parts: string[] = [];

  if (before.tier !== after.tier) parts.push(after.tier);
  if (before.seats !== after.seats) parts.push(`${after.seats} seats`);
  if (before.annual !== after.annual) {
    parts.push(after.annual ? 'annual' : 'monthly');
  }

  return `Quote: ${parts.join(', ')}`;
};

/**
 * Compare the live board and quote with the baseline: cards that changed
 * lane, card text edited on the board, new notes with text, and quote inputs.
 */
export const detectSpatialEdits = (
  editor: Editor,
  baseline: BoardMorphBaseline,
  quoteState: LaunchQuoteState,
  initialQuoteState: LaunchQuoteState
): SpatialEditSummary => {
  const shapes = readMorphShapes(editor);
  const frames = liveFrames(shapes);
  const knownShapes = new Map(
    Object.entries(baseline.items).map(([itemId, item]) => [
      item.shapeId,
      itemId,
    ])
  );
  const moves: SpatialMove[] = [];
  const textEdits: SpatialTextEdit[] = [];
  const addedNotes: SpatialAddedNote[] = [];

  for (const entry of shapes) {
    if (entry.kind !== 'shape' || entry.node.type !== 'boardNote') continue;

    const text = NodeApi.string(entry.node).trim();
    const itemId = knownShapes.get(entry.id);

    if (!itemId) {
      const laneId = laneOfShape(entry, frames, true);

      if (text && laneId) addedNotes.push({ laneId, shapeId: entry.id, text });
      continue;
    }

    const before = baseline.items[itemId];
    const laneId = laneOfShape(entry, frames);

    if (laneId && laneId !== before.laneId) {
      moves.push({
        fromLane: before.laneId,
        itemId,
        title: text || before.text,
        toLane: laneId,
      });
    }
    if (text && text !== before.text) {
      textEdits.push({ after: text, before: before.text, itemId });
    }
  }

  const quoteDelta = quoteChanged(initialQuoteState, quoteState)
    ? { after: quoteState, before: initialQuoteState }
    : null;
  const labels = [
    ...moves.map(
      (move) => `${move.title} to ${LANE_BY_ID.get(move.toLane)?.name}`
    ),
    ...textEdits.map((edit) => `Renamed ${edit.before}`),
    ...addedNotes.map((note) => `New card: ${note.text}`),
    ...(quoteDelta ? [describeQuoteChange(quoteDelta)] : []),
  ];

  return {
    addedNotes,
    labels,
    moves,
    quoteDelta,
    textEdits,
    totalCount: labels.length,
  };
};

/** Move a board shape to an absolute place, e.g. one frame of a promote glide. */
export const moveBoardShapeTo = (
  editor: Editor,
  shapeId: string,
  target: BoardPlace,
  historyMode: 'merge' | 'newBatch' = 'newBatch'
): boolean => {
  const current = editor.plugin(BaseBoardPlugin).read.shape(shapeId);

  if (current?.kind !== 'shape') return false;

  const delta = {
    x: target.x - current.place.x,
    y: target.y - current.place.y,
  };

  if (Math.abs(delta.x) < 0.5 && Math.abs(delta.y) < 0.5) return false;

  editor.update((tx) => {
    if (historyMode === 'merge') tx.history.merge();
    else tx.history.newBatch();
    tx.plugin(BaseBoardPlugin).move([shapeId], delta);
  });

  return true;
};

export type PromotionPlan = Readonly<{
  from: BoardPlace;
  frameHeight: number | null;
  shapeId: string;
  to: BoardPlace;
}>;

/** Where a card lands when promoted: the next free slot in Ship Now, growing the frame if needed. */
export const planPromotion = (
  editor: Editor,
  itemId: string
): PromotionPlan | null => {
  const shapes = readMorphShapes(editor);
  const ship = liveFrames(shapes).find(
    (frame) => frame.lane.id === 'lane-ship'
  );
  const shapeId = shapeIdForItem(itemId);
  const card = shapes.find((entry) => entry.id === shapeId);

  if (!ship || card?.kind !== 'shape' || card.frame === ship.lane.frameId) {
    return null;
  }

  const occupied = shapes.filter(
    (entry) => entry.kind === 'shape' && entry.frame === ship.lane.frameId
  ).length;
  const offset = slotOffset(occupied);
  const neededHeight = frameHeightFor(occupied + 1);

  return {
    from: card.place,
    frameHeight: neededHeight > ship.box.height ? neededHeight : null,
    shapeId,
    to: { x: ship.box.x + offset.x, y: ship.box.y + offset.y },
  };
};

/** Grow the Ship Now frame for a promotion before the card glides in. */
export const growShipFrame = (
  editor: Editor,
  height: number,
  historyMode: 'merge' | 'newBatch' = 'newBatch'
) => {
  const ship = liveFrames(readMorphShapes(editor)).find(
    (frame) => frame.lane.id === 'lane-ship'
  );

  if (!ship) return;
  editor.update((tx) => {
    if (historyMode === 'merge') tx.history.merge();
    else tx.history.newBatch();
    tx.plugin(BaseBoardPlugin).resize(ship.lane.frameId, {
      ...ship.box,
      height,
    });
  });
};

/** Move a card into Ship Now in one undo step. */
export const promoteItemToShipNow = (
  editor: Editor,
  itemId: string
): boolean => {
  const plan = planPromotion(editor, itemId);

  if (!plan) return false;
  if (plan.frameHeight) growShipFrame(editor, plan.frameHeight);
  moveBoardShapeTo(
    editor,
    plan.shapeId,
    plan.to,
    plan.frameHeight ? 'merge' : 'newBatch'
  );

  return true;
};

/** One replaced span of the old text and what goes in its place. */
export type WordHunk = Readonly<{ end: number; insert: string; start: number }>;

const tokenize = (text: string) => text.match(/\s+|\S+/gu) ?? [];

/**
 * Diff two strings by word tokens. Hunks one short word apart merge, so a
 * rewrite reads as phrases rather than confetti.
 */
export const diffWords = (before: string, after: string): WordHunk[] => {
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

  const merged: WordHunk[] = [];

  for (const hunk of raw) {
    const previous = merged.at(-1);
    const gap = previous ? before.slice(previous.end, hunk.start) : '';

    if (previous && /^\s*\S{0,3}\s*$/u.test(gap)) {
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

type TxNodes = Readonly<{
  byId: (
    id: string
  ) => Readonly<{ node: unknown; path: Point['path'] }> | null | undefined;
}>;

const pointIn = (
  nodes: TxNodes,
  blockId: string,
  offset: number
): Point | null => {
  const entry = nodes.byId(blockId);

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

const topLevelIndex = (
  children: readonly unknown[],
  predicate: (node: Readonly<{ id?: unknown; type?: unknown }>) => boolean
) =>
  children.findIndex((node) => ElementApi.isElement(node) && predicate(node));

/** The index right after the last block of a lane's section. */
const laneEndIndex = (children: readonly unknown[], laneId: MorphLaneId) => {
  const start = topLevelIndex(children, (node) => node.id === laneId);

  if (start === -1) return -1;

  for (let index = start + 1; index < children.length; index += 1) {
    const node = children[index];

    if (
      ElementApi.isElement(node) &&
      (node.type === 'heading' || node.id === MORPH_BOARD_ID)
    ) {
      return index;
    }
  }

  return children.length;
};

export type FoldOutcome = Readonly<{
  changed: boolean;
  liveBlock: 'inserted' | 'none' | 'updated';
}>;

/**
 * Fold board and quote edits back into the doc as one undoable proposal by
 * the AG-UI agent: word-level tracked diffs for renamed cards and the quote
 * sentence, tracked moves for promoted cards, tracked inserts for new notes,
 * and the compiled live quote block.
 */
export const foldSpatialEditsIntoDoc = (
  editor: Editor,
  baseline: BoardMorphBaseline,
  summary: SpatialEditSummary,
  compiledLiveBlockSpec: LiveBlockSpec | null,
  quoteState: LaunchQuoteState = summary.quoteDelta?.after ??
    DEFAULT_LAUNCH_QUOTE_STATE
): FoldOutcome => {
  const liveSpec = compiledLiveBlockSpec
    ? {
        ...compiledLiveBlockSpec,
        state: { ...compiledLiveBlockSpec.state, quote: quoteState },
      }
    : null;
  const embedLive =
    liveSpec &&
    (!editor.read.nodes.byId(MORPH_LIVE_BLOCK_ID) || summary.quoteDelta)
      ? liveSpec
      : null;

  if (summary.totalCount === 0 && !embedLive) {
    return { changed: false, liveBlock: 'none' };
  }

  let liveBlock: FoldOutcome['liveBlock'] = 'none';

  createEditorView(editor, { authorId: MORPH_AGENT_ID }).update((tx) => {
    tx.history.newBatch();
    tx.plugin(AuthoredPlugin).propose({ data: { reason: MORPH_FOLD_REASON } });

    const replaceText = (blockId: string, before: string, after: string) => {
      for (const hunk of diffWords(before, after).reverse()) {
        const start = pointIn(tx.nodes, blockId, hunk.start);
        const end = pointIn(tx.nodes, blockId, hunk.end);

        if (!start || !end) continue;
        if (hunk.end > hunk.start) {
          tx.text.delete({ at: { anchor: start, focus: end } });
        }
        if (hunk.insert) {
          const at = pointIn(tx.nodes, blockId, hunk.start);

          if (at) tx.text.insert(hunk.insert, { at });
        }
      }
    };

    for (const edit of summary.textEdits) {
      if (baseline.items[edit.itemId]) {
        replaceText(edit.itemId, edit.before, edit.after);
      }
    }

    if (summary.quoteDelta) {
      const intro = tx.nodes.byId('spec-intro');

      if (intro) {
        replaceText(
          'spec-intro',
          NodeApi.string(intro.node),
          describeQuote(summary.quoteDelta.after)
        );
      }
    }

    for (const move of summary.moves) {
      const { children } = tx.value();
      const from = topLevelIndex(children, (node) => node.id === move.itemId);
      const end = laneEndIndex(children, move.toLane);

      if (from === -1 || end === -1) continue;
      tx.nodes.move({ at: [from], to: [from < end ? end - 1 : end] });
    }

    for (const note of summary.addedNotes) {
      const end = laneEndIndex(tx.value().children, note.laneId);

      if (end === -1) continue;
      tx.nodes.insert(itemParagraph(`spec-board-${note.shapeId}`, note.text), {
        at: [end],
      });
    }

    if (embedLive) {
      const live = tx.nodes.byId(MORPH_LIVE_BLOCK_ID);

      if (live) {
        tx.nodes.set({ spec: embedLive }, { at: live.path });
        liveBlock = 'updated';
      } else {
        const intro = topLevelIndex(
          tx.value().children,
          (node) => node.id === 'spec-intro'
        );

        tx.nodes.insert(
          {
            children: [{ text: '' }],
            id: MORPH_LIVE_BLOCK_ID,
            spec: embedLive,
            stateMode: 'document',
            stateVersion: 1,
            title: embedLive.title ?? 'Launch quote',
            type: LIVE_BLOCK_TYPE,
          },
          { at: [intro + 1] }
        );
        liveBlock = 'inserted';
      }
    }
  });

  return { changed: true, liveBlock };
};

const decideAll = (editor: Editor, action: 'accept' | 'reject') => {
  editor.update((tx) => {
    tx.history.newBatch();
    tx.plugin(AuthoredPlugin).decide({ action, all: true });
  });
};

/** Accept every pending tracked change in one undo step. */
export const acceptAllTrackedDiffs = (editor: Editor) =>
  decideAll(editor, 'accept');

/** Reject every pending tracked change in one undo step. */
export const rejectAllTrackedDiffs = (editor: Editor) =>
  decideAll(editor, 'reject');

/** Count pending tracked changes. */
export const countTrackedDiffs = (editor: Editor) =>
  editor.plugin(AuthoredPlugin).read.changes().items.length;
