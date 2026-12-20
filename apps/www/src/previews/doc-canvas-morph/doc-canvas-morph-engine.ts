import {
  createEditorView,
  type Editor,
  type EditorDocumentValue,
  type ElementNode,
  ElementApi,
  NodeApi,
  type NodeKey,
  type Point,
} from 'platejs';
import { diffWords, spansToHunks } from 'platejs/ai/artifacts';
import { AuthoredPlugin } from 'platejs/authored';
import { BaseBoardPlugin, type BoardMemberEntry } from 'platejs/board';
import {
  LIVE_BLOCK_COMPUTED_FUNCTIONS as FNS,
  mergeLiveBlockState,
} from 'platejs/explainer';

import {
  LIVE_BLOCK_TYPE,
  liveBlockDocStateSet,
  type LiveBlockElement,
  type LiveBlockSpec,
} from '@/registry/components/editor/live-block-schema';

import {
  computeLaunchQuoteMetrics,
  DEFAULT_LAUNCH_QUOTE_STATE as DEF,
  type LaunchQuoteState,
} from './doc-canvas-morph-protocol';

export const MORPH_BOARD_ID = 'morph-board';
export const MORPH_BOARD_ROOT = 'board:morph';
export const MORPH_LIVE_BLOCK_ID = 'morph-quote-live';
export const MORPH_AGENT_ID = 'agent-wire';

export type MorphLaneId = 'lane-harden' | 'lane-next' | 'lane-ship';
type Box = Record<'height' | 'width' | 'x' | 'y', number>;
type ItemBase = { laneId: MorphLaneId; shapeId: string; text: string };
export type BoardMorphBaseline = { items: Record<string, ItemBase> };
export type SpatialEditSummary = {
  addedNotes: ItemBase[];
  moves: Array<{
    fromLane: MorphLaneId;
    itemId: string;
    title: string;
    toLane: MorphLaneId;
  }>;
  quoteDelta: { after: LaunchQuoteState; before: LaunchQuoteState } | null;
  textEdits: Array<{ after: string; before: string; itemId: string }>;
  totalCount: number;
};

const LANES: ReadonlyArray<readonly [MorphLaneId, string, string, string]> = [
  ['lane-ship', 'frame-ship', 'Ship Now', 'green'],
  ['lane-harden', 'frame-harden', 'Hardening', 'blue'],
  ['lane-next', 'frame-next', 'Blocked / Next', 'orange'],
];
const LANE_SET = new Set<string>(LANES.map(([id]) => id));
const LANE_BY_FRAME = new Map(LANES.map(([id, f]) => [f, id]));
const NOTE_PREFIX = 'spec-board-';
const CARD_SZ = { height: 78, width: 236 };
const FRAME_PAD = 16;
const FRAME_W = CARD_SZ.width + FRAME_PAD * 2;
const COL_GAP = 136;
const LANE_STEP = FRAME_W + COL_GAP;
const CARD_GAP = 72;
const ROW_STEP = CARD_SZ.height + CARD_GAP;
const QUOTE_RE =
  /(\d+)\s+(Pro|Business)\s+seats\s+at\s+\$[\d,]+\/mo(\s+billed\s+annually)?/;
const ANCHORS = [
  [1, 0.5],
  [0, 0.5],
  [0.5, 1],
  [0.5, 0],
] as const;
const SEEDS: ReadonlyArray<readonly [string, MorphLaneId, string]> = [
  [
    'spec-stripe',
    'lane-ship',
    'Stripe Checkout sessions|Hosted checkout for Pro and Business with tax IDs and SCA.',
  ],
  [
    'spec-webhook',
    'lane-ship',
    'Signed webhook sync|Verify Stripe signatures and upsert subscriptions idempotently.',
  ],
  [
    'spec-failover',
    'lane-harden',
    'Webhook retry failover|Replay missed events from a dead-letter queue within 5 minutes.',
  ],
  [
    'spec-audit',
    'lane-harden',
    'Billing audit log|Record every plan, seat and price change with actor and invoice ID.',
  ],
  [
    'spec-proration',
    'lane-next',
    'Annual seat proration|Prorate mid-cycle seat changes on annual plans before renewal.',
  ],
];
const RELATIONS = [
  ['spec-stripe', 'spec-webhook', 'verifies'],
  ['spec-webhook', 'spec-audit', 'logs to'],
  ['spec-failover', 'spec-proration', 'unblocks'],
] as const;

const describeQuote = (q: LaunchQuoteState) => {
  const { annual, monthlyTotal, seats, tier } = computeLaunchQuoteMetrics(q);
  const usd = String(FNS.formatCurrency({ amount: monthlyTotal }));
  const suf = annual ? ' billed annually' : '';
  return `Self-serve billing rollout for Pro ($149/mo) and Business ($499/mo) workspaces. Current quote models ${seats} ${tier} seats at ${usd}/mo${suf}.`;
};
export const shapeIdForItem = (id: string) =>
  id.startsWith(NOTE_PREFIX) ? id.slice(NOTE_PREFIX.length) : `card-${id}`;
const itemIdForShape = (id: string) =>
  id.startsWith('card-') ? id.slice(5) : `${NOTE_PREFIX}${id}`;
const para = (text: string) => [{ children: [{ text }], type: 'paragraph' }];
const itemPara = (id: string, title: string, detail?: string) => ({
  children: detail
    ? [{ bold: true, text: title }, { text: `: ${detail}` }]
    : [{ bold: true, text: title }],
  id,
  type: 'paragraph',
});
export const zKey = (index: number) => {
  const s = Math.max(0, Math.floor(index)).toString(36).padStart(3, '0');
  return `${String.fromCharCode(96 + s.length)}${s}`;
};
const frameH = (n: number) => {
  const slots = Math.max(3, n);
  return FRAME_PAD * 2 + slots * CARD_SZ.height + (slots - 1) * CARD_GAP;
};
const endAt = (b: Box, anchor: readonly [number, number], shape: string) => ({
  anchor,
  shape,
  x: b.x + b.width * anchor[0],
  y: b.y + b.height * anchor[1],
});
const elOf = (e: { node: unknown } | null | undefined) =>
  e && ElementApi.isElement(e.node) ? e.node : null;

const buildBoardShapes = (
  specItems: ReadonlyArray<{ id: string; laneId: MorphLaneId; title: string }>
) => {
  const shapes: ElementNode[] = [];
  const boxes = new Map<string, Box>();
  const items: BoardMorphBaseline['items'] = {};
  const sharedHeight = frameH(
    Math.max(
      0,
      ...LANES.map(
        ([laneId]) => specItems.filter((it) => it.laneId === laneId).length
      )
    )
  );
  LANES.forEach(([laneId, frameId, name, fill], idx) => {
    const mine = specItems.filter((it) => it.laneId === laneId);
    const origin = { x: idx * LANE_STEP, y: 36 };
    const size = { height: sharedHeight, width: FRAME_W };
    shapes.push({
      children: [{ text: '' }],
      name,
      place: { origin, ...origin },
      shapeId: frameId,
      size,
      type: 'boardFrame',
      zIndex: zKey(idx),
    });
    mine.forEach((it, slot) => {
      const y = FRAME_PAD + slot * ROW_STEP;
      const shapeId = shapeIdForItem(it.id);
      boxes.set(it.id, { ...CARD_SZ, x: origin.x + FRAME_PAD, y: 36 + y });
      items[it.id] = { laneId, shapeId, text: it.title };
      const place = { frame: frameId, frameOrigin: origin, x: FRAME_PAD, y };
      shapes.push({
        children: para(it.title),
        fill,
        place,
        shapeId,
        size: CARD_SZ,
        textSize: 's',
        type: 'boardNote',
        zIndex: zKey(LANES.length + boxes.size),
      });
    });
  });
  for (const [sId, eId, label] of RELATIONS) {
    const [a, b] = [boxes.get(sId), boxes.get(eId)];
    if (!a || !b) continue;
    const dx = b.x + b.width / 2 - (a.x + a.width / 2);
    const dy = b.y + b.height / 2 - (a.y + a.height / 2);
    const d =
      Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 0 : 1) : dy >= 0 ? 2 : 3;
    const end = endAt(b, ANCHORS[d ^ 1], shapeIdForItem(eId));
    const start = endAt(a, ANCHORS[d], shapeIdForItem(sId));
    shapes.push({
      children: para(label),
      dash: 'solid',
      end,
      opacity: 1,
      shapeId: `arrow-${sId}-${eId}`,
      start,
      strokeColor: 'currentColor',
      strokeWidth: 's',
      textSize: 's',
      type: 'boardArrow',
      zIndex: zKey(shapes.length),
    });
  }
  return { baseline: { items }, shapes };
};

export const createSeededDocCanvasMorphValue = (): EditorDocumentValue => {
  const rows = SEEDS.map(([id, laneId, copy]) => {
    const [title, detail] = copy.split('|');
    return { detail, id, laneId, title };
  });
  const hd = (id: string, level: number, text: string) => ({
    children: [{ text }],
    id,
    level,
    type: 'heading',
  });
  const sections = LANES.flatMap(([id, , name]) => [
    hd(id, 2, name),
    ...rows
      .filter((s) => s.laneId === id)
      .map((s) => itemPara(s.id, s.title, s.detail)),
  ]);
  const intro = {
    children: [{ text: describeQuote(DEF) }],
    id: 'spec-intro',
    type: 'paragraph',
  };
  const board = {
    childRoots: { shapes: MORPH_BOARD_ROOT },
    children: [{ text: '' }],
    height: 400,
    id: MORPH_BOARD_ID,
    type: 'board',
  };
  return {
    children: [
      hd('spec-title', 1, 'Checkout v2 Launch Spec'),
      intro,
      ...sections,
      board,
    ],
    roots: { [MORPH_BOARD_ROOT]: buildBoardShapes(rows).shapes },
  };
};

const isDel = (ed: Editor, n: unknown) => {
  const a = ed.plugin(AuthoredPlugin);
  return (
    a.installed && a.read.reviewOf(n).marks.some((m) => m.kind === 'delete')
  );
};
const visTexts = (ed: Editor, n: ElementNode) =>
  [...NodeApi.texts(n)].filter(([l]) => !isDel(ed, l));
const visStr = (ed: Editor, n: ElementNode) =>
  visTexts(ed, n)
    .map(([l]) => l.text)
    .join('');
const titleOf = (ed: Editor, n: ElementNode) => {
  let bold = '';
  let all = '';
  for (const [l] of visTexts(ed, n)) {
    all += l.text;
    if (l.bold) bold += l.text;
    else if (bold) break;
  }
  return (bold || all).trim();
};

export const readSpecModel = (editor: Editor) => {
  const items: Array<{ id: string; laneId: MorphLaneId; title: string }> = [];
  let laneId: MorphLaneId | null = null;
  for (const n of editor.read.value().children) {
    if (!ElementApi.isElement(n)) continue;
    if (typeof n.id === 'string' && LANE_SET.has(n.id)) {
      laneId = n.id as MorphLaneId;
    } else if (n.type === 'heading') laneId = null;
    else if (laneId && n.type === 'paragraph' && typeof n.id === 'string') {
      const title = titleOf(editor, n);
      if (title) items.push({ id: n.id, laneId, title });
    }
  }
  return { items };
};

export const baselineFromDoc = (editor: Editor): BoardMorphBaseline => ({
  items: Object.fromEntries(
    readSpecModel(editor).items.map((it) => [
      it.id,
      { laneId: it.laneId, shapeId: shapeIdForItem(it.id), text: it.title },
    ])
  ),
});

export const readDocQuote = (editor: Editor): LaunchQuoteState => {
  const live = elOf(editor.read.nodes.byId(MORPH_LIVE_BLOCK_ID));
  if (live && !isDel(editor, live)) {
    const el = live as Partial<LiveBlockElement>;
    const ver = typeof el.stateVersion === 'number' ? el.stateVersion : 1;
    const rec = editor.read.records.get(
      liveBlockDocStateSet.name,
      MORPH_LIVE_BLOCK_ID
    );
    const q = mergeLiveBlockState(el.spec?.state, rec, ver).quote as
      | Partial<LaunchQuoteState>
      | undefined;
    const ok =
      q &&
      typeof q.seats === 'number' &&
      (q.tier === 'Pro' || q.tier === 'Business');
    if (ok) {
      return computeLaunchQuoteMetrics({
        ...DEF,
        ...q,
        annual: Boolean(q.annual),
      });
    }
  }
  const intro = elOf(editor.read.nodes.byId('spec-intro'));
  const m = intro ? QUOTE_RE.exec(visStr(editor, intro)) : null;
  if (!m) return DEF;
  const tier = m[2] === 'Business' ? 'Business' : 'Pro';
  return computeLaunchQuoteMetrics({
    ...DEF,
    annual: Boolean(m[3]),
    seats: Number(m[1]),
    tier,
  });
};

export const findMorphBoardKey = (editor: Editor): NodeKey | null => {
  const node = elOf(editor.read.nodes.byId(MORPH_BOARD_ID));
  return node ? editor.key(node) : null;
};

type FrameBox = { box: Box; frameId: string; laneId: MorphLaneId };
const readBoard = (editor: Editor) => {
  const key = findMorphBoardKey(editor);
  const shapes = key ? editor.plugin(BaseBoardPlugin).read.shapes(key) : [];
  const frames: FrameBox[] = [];
  const notes: BoardMemberEntry[] = [];
  for (const e of shapes) {
    if (e.kind === 'frame') {
      const laneId = LANE_BY_FRAME.get(e.id);
      if (laneId) {
        frames.push({ box: { ...e.place, ...e.size }, frameId: e.id, laneId });
      }
    } else if (e.kind === 'shape' && e.node.type === 'boardNote') notes.push(e);
  }
  return { frames, notes, shapes };
};

const laneOf = (
  e: BoardMemberEntry,
  frames: readonly FrameBox[],
  near = false
) => {
  if (e.kind !== 'shape') return null;
  const bound = e.frame ? LANE_BY_FRAME.get(e.frame) : undefined;
  if (bound) return bound;
  const [cx, cy] = [
    e.place.x + e.size.width / 2,
    e.place.y + e.size.height / 2,
  ];
  let best: FrameBox | null = null;
  let dist = Infinity;
  for (const f of frames) {
    const b = f.box;
    const inside =
      cx >= b.x && cx <= b.x + b.width && cy >= b.y && cy <= b.y + b.height;
    if (inside) return f.laneId;
    const d = Math.abs(b.x + b.width / 2 - cx);
    if (near && d < dist) {
      best = f;
      dist = d;
    }
  }
  return best?.laneId ?? null;
};

export const captureBaseline = (editor: Editor): BoardMorphBaseline => {
  const { frames, notes } = readBoard(editor);
  const items: BoardMorphBaseline['items'] = {};
  for (const e of notes) {
    const id = itemIdForShape(e.id);
    const ok = e.id.startsWith('card-') || Boolean(editor.read.nodes.byId(id));
    const laneId = ok ? laneOf(e, frames) : null;
    if (laneId) {
      items[id] = {
        laneId,
        shapeId: e.id,
        text: NodeApi.string(e.node).trim(),
      };
    }
  }
  return { items };
};

const sameItems = (
  a: BoardMorphBaseline['items'],
  b: BoardMorphBaseline['items']
) => {
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      (k) =>
        b[k] &&
        a[k].laneId === b[k].laneId &&
        a[k].text === b[k].text &&
        a[k].shapeId === b[k].shapeId
    )
  );
};

export const projectDocToBoard = (editor: Editor): BoardMorphBaseline => {
  const { baseline, shapes } = buildBoardShapes(readSpecModel(editor).items);
  if (!sameItems(baseline.items, captureBaseline(editor).items)) {
    editor.update((tx) => {
      tx.history.newBatch();
      tx.roots.replace(MORPH_BOARD_ROOT, shapes);
    });
  }
  return baseline;
};

export const detectSpatialEdits = (
  editor: Editor,
  baseline: BoardMorphBaseline,
  quote: LaunchQuoteState,
  baseQuote: LaunchQuoteState
): SpatialEditSummary => {
  const { frames, notes } = readBoard(editor);
  const known = new Map(
    Object.entries(baseline.items).map(([id, it]) => [it.shapeId, id])
  );
  const moves: SpatialEditSummary['moves'] = [];
  const textEdits: SpatialEditSummary['textEdits'] = [];
  const addedNotes: ItemBase[] = [];
  for (const e of notes) {
    const text = NodeApi.string(e.node).trim();
    const id = known.get(e.id);
    if (!id) {
      const laneId = laneOf(e, frames, true);
      if (text && laneId) addedNotes.push({ laneId, shapeId: e.id, text });
      continue;
    }
    const prev = baseline.items[id];
    const laneId = laneOf(e, frames);
    if (laneId && laneId !== prev.laneId) {
      moves.push({
        fromLane: prev.laneId,
        itemId: id,
        title: text || prev.text,
        toLane: laneId,
      });
    }
    if (text && text !== prev.text) {
      textEdits.push({ after: text, before: prev.text, itemId: id });
    }
  }
  const qDiff =
    baseQuote.tier !== quote.tier ||
    baseQuote.seats !== quote.seats ||
    baseQuote.annual !== quote.annual;
  const quoteDelta = qDiff ? { after: quote, before: baseQuote } : null;
  const totalCount =
    moves.length + textEdits.length + addedNotes.length + (quoteDelta ? 1 : 0);
  return { addedNotes, moves, quoteDelta, textEdits, totalCount };
};

export const planPromotion = (editor: Editor, itemId: string) => {
  const { frames, shapes } = readBoard(editor);
  const ship = frames.find((f) => f.laneId === 'lane-ship');
  const shapeId = shapeIdForItem(itemId);
  const card = shapes.find((e) => e.id === shapeId);
  if (!ship || card?.kind !== 'shape' || card.frame === ship.frameId) {
    return null;
  }
  const occ = shapes.filter(
    (e) => e.kind === 'shape' && e.frame === ship.frameId
  ).length;
  const h = frameH(occ + 1);
  const delta = {
    x: ship.box.x + FRAME_PAD - card.place.x,
    y: ship.box.y + FRAME_PAD + occ * ROW_STEP - card.place.y,
  };
  return { delta, frameHeight: h > ship.box.height ? h : null, shapeId, ship };
};

export type MorphArrowRoute = {
  end: { x: number; y: number };
  endAngle: number;
  label: { x: number; y: number };
  path: string;
  resolved?: boolean;
  start: { x: number; y: number };
};

export const countCardsByFrame = (editor: Editor): Record<string, number> => {
  const { frames, notes } = readBoard(editor);
  const frameByLane = new Map(frames.map((f) => [f.laneId, f.frameId]));
  const counts: Record<string, number> = Object.fromEntries(
    frames.map((f) => [f.frameId, 0])
  );
  for (const n of notes) {
    const laneId = laneOf(n, frames);
    const frameId = laneId ? frameByLane.get(laneId) : undefined;
    if (frameId) counts[frameId] = (counts[frameId] ?? 0) + 1;
  }
  return counts;
};

export const readLaneByShapeId = (
  editor: Editor
): Record<string, MorphLaneId> => {
  const { frames, notes } = readBoard(editor);
  const map: Record<string, MorphLaneId> = {};
  for (const n of notes) {
    const laneId = laneOf(n, frames);
    if (laneId) map[n.id] = laneId;
  }
  return map;
};

/** Computes orthogonal elbow routes and non-overlapping label positions for bound board arrows. */
export const computeMorphArrowRoutes = (
  editor: Editor
): Record<string, MorphArrowRoute> => {
  const { frames, shapes } = readBoard(editor);
  const boxById = new Map<string, Box>();
  const laneByShape = new Map<string, MorphLaneId>();
  for (const e of shapes) {
    if (e.kind === 'shape' || e.kind === 'frame') {
      boxById.set(e.id, { ...e.place, ...e.size });
    }
    if (e.kind === 'shape') {
      const laneId = laneOf(e, frames);
      if (laneId) laneByShape.set(e.id, laneId);
    }
  }
  const placed: Array<{
    id: string;
    maxX?: number;
    minX?: number;
    straightHorizontal?: boolean;
    x: number;
    y: number;
  }> = [];
  const routes: Record<string, MorphArrowRoute> = {};

  for (const e of shapes) {
    if (e.kind !== 'arrow' || !('shape' in e.start) || !('shape' in e.end)) {
      continue;
    }
    const a = boxById.get(e.start.shape);
    const b = boxById.get(e.end.shape);
    if (!a || !b) continue;

    // Once a blocked card is promoted into Ship Now, its "unblocks" dependency is resolved.
    if (
      NodeApi.string(e.node).trim().toLowerCase() === 'unblocks' &&
      laneByShape.get(e.end.shape) === 'lane-ship'
    ) {
      routes[e.id] = {
        end: { x: b.x, y: b.y },
        endAngle: 0,
        label: { x: 0, y: 0 },
        path: '',
        resolved: true,
        start: { x: a.x, y: a.y },
      };
      continue;
    }

    const aRight = a.x + a.width;
    const aBottom = a.y + a.height;
    const aCx = a.x + a.width / 2;
    const aCy = a.y + a.height / 2;
    const bRight = b.x + b.width;
    const bBottom = b.y + b.height;
    const bCx = b.x + b.width / 2;
    const bCy = b.y + b.height / 2;

    let sx: number;
    let sy: number;
    let ex: number;
    let ey: number;
    let endAngle: number;
    let path: string;
    let candidates: Array<{ x: number; y: number }>;
    let straightHorizontal = false;

    if (b.x >= aRight + 8 || a.x >= bRight + 8) {
      const goRight = b.x >= aRight + 8;
      sx = goRight ? aRight : a.x;
      sy = aCy;
      ex = goRight ? b.x : bRight;
      ey = bCy;
      endAngle = goRight ? 0 : 180;
      const minX = Math.min(sx, ex);
      const maxX = Math.max(sx, ex);
      let midX = (sx + ex) / 2;
      if (Math.abs(ey - sy) < 4) {
        straightHorizontal = true;
        path = `M ${sx} ${sy} L ${ex} ${ey}`;
        candidates = [
          { x: midX, y: (sy + ey) / 2 },
          { x: midX, y: (sy + ey) / 2 - 28 },
          { x: midX, y: (sy + ey) / 2 + 28 },
        ];
      } else {
        // Keep the vertical spine clear of any horizontal arrow label in the same gutter.
        const loY = Math.min(sy, ey) - 18;
        const hiY = Math.max(sy, ey) + 18;
        const crossed = placed.find(
          (p) =>
            p.straightHorizontal &&
            p.y >= loY &&
            p.y <= hiY &&
            Math.abs(p.x - midX) < 44
        );
        if (crossed && maxX - minX >= 140) {
          // Keep both pills at least 10px inside the frame borders and give the
          // vertical spine its own clear lane to the right of the horizontal pill.
          const shiftedLabelX = (crossed.minX ?? minX) + 52;
          crossed.x = shiftedLabelX;
          if (routes[crossed.id]) {
            routes[crossed.id] = {
              ...routes[crossed.id],
              label: { ...routes[crossed.id].label, x: shiftedLabelX },
            };
          }
          midX = maxX - 58;
        }
        const r = Math.min(
          10,
          Math.abs(midX - sx) / 2,
          Math.abs(ex - midX) / 2,
          Math.abs(ey - sy) / 2
        );
        const dxSign = ex > sx ? 1 : -1;
        const dySign = ey > sy ? 1 : -1;
        path = `M ${sx} ${sy} L ${midX - dxSign * r} ${sy} Q ${midX} ${sy} ${midX} ${sy + dySign * r} L ${midX} ${ey - dySign * r} Q ${midX} ${ey} ${midX + dxSign * r} ${ey} L ${ex} ${ey}`;
        candidates = [
          { x: midX, y: sy + (ey - sy) * 0.75 },
          { x: midX, y: sy + (ey - sy) * 0.25 },
          { x: midX, y: (sy + ey) / 2 },
          { x: midX, y: (sy + ey) / 2 + 48 },
          { x: midX, y: (sy + ey) / 2 - 48 },
        ];
      }
    } else if (b.y >= aBottom + 8 || a.y >= bBottom + 8) {
      const goDown = b.y >= aBottom + 8;
      sx = aCx;
      sy = goDown ? aBottom : a.y;
      ex = bCx;
      ey = goDown ? b.y : bBottom;
      endAngle = goDown ? 90 : -90;
      const midY = (sy + ey) / 2;
      if (Math.abs(ex - sx) < 4) {
        path = `M ${sx} ${sy} L ${ex} ${ey}`;
        candidates = [
          { x: (sx + ex) / 2, y: midY },
          { x: (sx + ex) / 2 + 44, y: midY },
          { x: (sx + ex) / 2 - 44, y: midY },
        ];
      } else {
        const r = Math.min(10, Math.abs(ey - sy) / 4, Math.abs(ex - sx) / 2);
        const dxSign = ex > sx ? 1 : -1;
        const dySign = ey > sy ? 1 : -1;
        path = `M ${sx} ${sy} L ${sx} ${midY - dySign * r} Q ${sx} ${midY} ${sx + dxSign * r} ${midY} L ${ex - dxSign * r} ${midY} Q ${ex} ${midY} ${ex} ${midY + dySign * r} L ${ex} ${ey}`;
        candidates = [
          { x: (sx + ex) / 2, y: midY },
          { x: sx + (ex - sx) * 0.75, y: midY },
          { x: sx + (ex - sx) * 0.25, y: midY },
        ];
      }
    } else {
      continue;
    }

    const label =
      candidates.find((c) =>
        placed.every(
          (p) => Math.abs(p.x - c.x) >= 76 || Math.abs(p.y - c.y) >= 30
        )
      ) ?? candidates[0];
    placed.push({
      id: e.id,
      maxX: Math.max(sx, ex),
      minX: Math.min(sx, ex),
      straightHorizontal,
      x: label.x,
      y: label.y,
    });
    routes[e.id] = {
      end: { x: ex, y: ey },
      endAngle,
      label,
      path,
      start: { x: sx, y: sy },
    };
  }
  return routes;
};

export const promoteItemToShipNow = (editor: Editor, itemId: string) => {
  const plan = planPromotion(editor, itemId);
  if (!plan) return false;
  editor.update((tx) => {
    tx.history.newBatch();
    const b = tx.plugin(BaseBoardPlugin);
    if (plan.frameHeight) {
      b.resize(plan.ship.frameId, {
        ...plan.ship.box,
        height: plan.frameHeight,
      });
    }
    b.move([plan.shapeId], plan.delta);
  });
  return true;
};

const topIdx = (kids: readonly unknown[], id: string) =>
  kids.findIndex((n) => ElementApi.isElement(n) && n.id === id);
const laneEnd = (kids: readonly unknown[], laneId: MorphLaneId) => {
  const s = topIdx(kids, laneId);
  if (s === -1) return -1;
  const stop = (n: unknown, i: number) =>
    i > s &&
    ElementApi.isElement(n) &&
    (n.type === 'heading' || n.id === MORPH_BOARD_ID);
  const e = kids.findIndex(stop);
  return e === -1 ? kids.length : e;
};
const visPointAt = (
  ed: Editor,
  entry: { node: unknown; path: readonly number[] } | null | undefined,
  offset: number
): Point | null => {
  const node = elOf(entry);
  if (!node || !entry) return null;
  let rem = offset;
  let last: Point | null = null;
  for (const [l, p] of visTexts(ed, node)) {
    last = { offset: l.text.length, path: [...entry.path, ...p] };
    if (rem <= l.text.length) {
      return { offset: rem, path: [...entry.path, ...p] };
    }
    rem -= l.text.length;
  }
  return last;
};

const rejectStale = (editor: Editor, targets: readonly string[]) => {
  const auth = editor.plugin(AuthoredPlugin);
  if (!auth.installed) return false;
  const changes = targets.flatMap((id) => {
    const e = editor.read.nodes.byId(id);
    if (!e) return [];
    return auth.read
      .changes({ at: e.path, authorId: MORPH_AGENT_ID })
      .items.filter((c) => c.kind !== 'move' && c.kind !== 'structure');
  });
  if (changes.length === 0) return false;
  editor.update((tx) => {
    tx.history.newBatch();
    tx.plugin(AuthoredPlugin).decide({ action: 'reject', changes });
  });
  return true;
};

export const foldSpatialEditsIntoDoc = (
  editor: Editor,
  baseline: BoardMorphBaseline,
  summary: SpatialEditSummary,
  compiledSpec: LiveBlockSpec | null,
  quote: LaunchQuoteState = summary.quoteDelta?.after ?? DEF
): { changed: boolean; liveBlock: 'inserted' | 'none' | 'updated' } => {
  const hasLive = Boolean(editor.read.nodes.byId(MORPH_LIVE_BLOCK_ID));
  const embed =
    compiledSpec && (!hasLive || summary.quoteDelta)
      ? { ...compiledSpec, state: { ...compiledSpec.state, quote } }
      : null;
  if (summary.totalCount === 0 && !embed) {
    return { changed: false, liveBlock: 'none' };
  }

  const targets = [
    ...summary.textEdits
      .filter((e) => baseline.items[e.itemId])
      .map((e) => e.itemId),
    ...(summary.quoteDelta ? ['spec-intro'] : []),
  ];
  const rejected = rejectStale(editor, targets);

  let liveBlock: 'inserted' | 'none' | 'updated' = 'none';
  createEditorView(editor, { authorId: MORPH_AGENT_ID }).update((tx) => {
    if (rejected) tx.history.merge();
    else tx.history.newBatch();
    tx.plugin(AuthoredPlugin).propose({
      data: { reason: 'Folded from Board & AG-UI' },
    });

    const diffs: Array<[string, string, string]> = [];
    for (const edit of summary.textEdits) {
      const node = baseline.items[edit.itemId]
        ? elOf(tx.nodes.byId(edit.itemId))
        : null;
      if (node) diffs.push([edit.itemId, titleOf(editor, node), edit.after]);
    }
    if (summary.quoteDelta) {
      const intro = elOf(tx.nodes.byId('spec-intro'));
      if (intro) {
        diffs.push([
          'spec-intro',
          visStr(editor, intro),
          describeQuote(summary.quoteDelta.after),
        ]);
      }
    }
    for (const [id, before, after] of diffs) {
      for (const h of [...spansToHunks(diffWords(before, after))].reverse()) {
        const s = visPointAt(editor, tx.nodes.byId(id), h.start);
        const e = visPointAt(editor, tx.nodes.byId(id), h.end);
        if (s && e && h.end > h.start) {
          tx.text.delete({ at: { anchor: s, focus: e } });
        }
        const at = h.insertText
          ? visPointAt(editor, tx.nodes.byId(id), h.start)
          : null;
        if (at) tx.text.insert(h.insertText, { at });
      }
    }
    for (const m of summary.moves) {
      const kids = tx.value().children;
      const [from, end] = [topIdx(kids, m.itemId), laneEnd(kids, m.toLane)];
      if (from !== -1 && end !== -1) {
        tx.nodes.move({ at: [from], to: [from < end ? end - 1 : end] });
      }
    }
    for (const n of summary.addedNotes) {
      const id = `${NOTE_PREFIX}${n.shapeId}`;
      const end = tx.nodes.byId(id)
        ? -1
        : laneEnd(tx.value().children, n.laneId);
      if (end !== -1) tx.nodes.insert(itemPara(id, n.text), { at: [end] });
    }
    if (embed) {
      const live = tx.nodes.byId(MORPH_LIVE_BLOCK_ID);
      const liveEl = elOf(live);
      let ver = 1;
      if (live && liveEl) {
        const cv = (liveEl as Partial<LiveBlockElement>).stateVersion;
        ver = (typeof cv === 'number' ? cv : 1) + 1;
        tx.nodes.set({ spec: embed, stateVersion: ver }, { at: live.path });
        liveBlock = 'updated';
      } else {
        const kids = tx.value().children;
        const after = [
          topIdx(kids, 'spec-intro'),
          topIdx(kids, 'spec-title'),
        ].find((i) => i !== -1);
        const board = topIdx(kids, MORPH_BOARD_ID);
        const at =
          after !== undefined ? after + 1 : board !== -1 ? board : kids.length;
        const blk = {
          children: [{ text: '' }],
          id: MORPH_LIVE_BLOCK_ID,
          spec: embed,
          stateMode: 'document',
          stateVersion: 1,
          title: embed.title ?? 'Launch quote',
          type: LIVE_BLOCK_TYPE,
        };
        tx.nodes.insert(blk, { at: [at] });
        tx.records.put(liveBlockDocStateSet, MORPH_LIVE_BLOCK_ID, { $v: 1 });
        liveBlock = 'inserted';
      }
    }
  });
  return { changed: true, liveBlock };
};

const decideAll = (ed: Editor, action: 'accept' | 'reject') =>
  ed.update((tx) => {
    tx.history.newBatch();
    tx.plugin(AuthoredPlugin).decide({ action, all: true });
  });
export const acceptAllTrackedDiffs = (ed: Editor) => decideAll(ed, 'accept');
export const rejectAllTrackedDiffs = (ed: Editor) => decideAll(ed, 'reject');
export const countTrackedDiffs = (ed: Editor) =>
  ed.plugin(AuthoredPlugin).read.changes().items.length;

export const readPendingDocSummary = (ed: Editor) => {
  const auth = ed.plugin(AuthoredPlugin);
  if (!auth.installed) {
    return { hasAgUi: false, hasBoard: false, pendingItemIds: [] as string[] };
  }
  const hasChangeAt = (id: string) => {
    const entry = ed.read.nodes.byId(id);
    return entry
      ? auth.read.changes({ at: entry.path }).items.length > 0
      : false;
  };
  const hasAgUi = hasChangeAt(MORPH_LIVE_BLOCK_ID) || hasChangeAt('spec-intro');
  const pendingItemIds: string[] = [];
  for (const item of readSpecModel(ed).items) {
    if (hasChangeAt(item.id)) pendingItemIds.push(item.id);
  }
  return { hasAgUi, hasBoard: pendingItemIds.length > 0, pendingItemIds };
};
