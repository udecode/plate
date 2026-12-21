import {
  createEditorView,
  type Editor,
  type EditorDocumentValue,
  type ElementNode,
  ElementApi,
  NodeApi,
} from 'platejs';
import { diffWords, pointAtOffset, spansToHunks } from 'platejs/ai/artifacts';
import { AuthoredPlugin } from 'platejs/authored';
import { BaseBoardPlugin, type BoardMemberEntry } from 'platejs/board';
import {
  getLiveBlockStateByPath as getPath,
  LIVE_BLOCK_COMPUTED_FUNCTIONS as FNS,
  type LiveBlockPatch as JsonPatchOperation,
  type LiveBlockUIElement,
  mergeLiveBlockState,
  sanitizeSpecPatch,
  sanitizeStatePath,
  setLiveBlockStateByPath as setPath,
} from 'platejs/explainer';

import {
  LIVE_BLOCK_TYPE,
  liveBlockDocStateSet,
  type LiveBlockSpec,
  sanitizeLiveBlockSpec,
} from '@/registry/components/editor/live-block-schema';

export type { JsonPatchOperation };
export const MORPH_BOARD_ID = 'morph-board';
export const MORPH_BOARD_ROOT = 'board:morph';
export const MORPH_LIVE_BLOCK_ID = 'morph-quote-live';
export const MORPH_AGENT_ID = 'agent-wire';

const LANE_IDS = ['lane-ship', 'lane-harden', 'lane-next'] as const;
export type MorphLaneId = (typeof LANE_IDS)[number];
type Rec = Record<string, unknown>;
type ItemBase = { laneId: MorphLaneId; shapeId: string; text: string };
type MoveEdit = {
  fromLane: MorphLaneId;
  itemId: string;
  title: string;
  toLane: MorphLaneId;
};
type TextEdit = { after: string; before: string; itemId: string };
type FrameBox = {
  box: Record<'height' | 'width' | 'x' | 'y', number>;
  frameId: string;
  laneId: MorphLaneId;
};

export const LANE_META = {
  'lane-harden': {
    badge: 'bg-blue-500/12 text-blue-700 dark:text-blue-300',
    dot: 'bg-blue-500',
    fill: 'blue',
    frameId: 'frame-harden',
    label: 'Hardening',
  },
  'lane-next': {
    badge: 'bg-orange-500/12 text-orange-700 dark:text-orange-300',
    dot: 'bg-orange-500',
    fill: 'orange',
    frameId: 'frame-next',
    label: 'Blocked / Next',
  },
  'lane-ship': {
    badge: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
    dot: 'bg-emerald-500',
    fill: 'green',
    frameId: 'frame-ship',
    label: 'Ship Now',
  },
} as const;
const LANE_BY_FRAME = new Map<string, MorphLaneId>(
  LANE_IDS.map((id) => [LANE_META[id].frameId, id])
);
const SEEDS = [
  'spec-stripe|lane-ship|@maya|May 14|Stripe Checkout sessions|Hosted checkout for Pro and Business with tax IDs and SCA.',
  'spec-webhook|lane-ship|@devon|May 15|Signed webhook sync|Verify Stripe signatures and upsert subscriptions idempotently.',
  'spec-failover|lane-harden|@priya|May 18|Webhook retry failover|Replay missed events from a dead-letter queue within 5 minutes.',
  'spec-audit|lane-harden|@sam|May 19|Billing audit log|Record every plan, seat and price change with actor and invoice ID.',
  'spec-proration|lane-next|@maya|May 22|Annual seat proration|Prorate mid-cycle seat changes on annual plans before renewal.',
].map((r) => {
  const [id, laneId, owner, target, title, detail] = r.split('|');
  return { detail, id, laneId: laneId as MorphLaneId, owner, target, title };
});
export const seedMetaOf = (id?: string | null, title?: string) =>
  SEEDS.find((s) => (id && s.id === id) || (title && s.title === title));

const RELATIONS = [
  ['spec-stripe', 'spec-webhook', 'verifies'],
  ['spec-webhook', 'spec-audit', 'logs to'],
  ['spec-failover', 'spec-proration', 'unblocks'],
] as const;
const NOTE_PREFIX = 'spec-board-';
const QUOTE_RE =
  /(\d+)\s+(Pro|Business)\s+seats\s+at\s+\$[\d,]+\/mo(\s+billed\s+annually)?/;
const QUOTE_KEYS = ['tier', 'seats', 'annual'] as const;
const BAD = new Set(['__proto__', 'constructor', 'prototype']);

// AG-UI 1.0 + A2UI v1.0 wire backed by native LiveBlockSpec & explainer guards

export const DEFAULT_LAUNCH_QUOTE_STATE = {
  annual: false,
  monthlyTotal: 1788,
  readinessScore: 86,
  seats: 12,
  tier: 'Pro' as 'Business' | 'Pro',
  unitPrice: 149,
};
export type LaunchQuoteState = typeof DEFAULT_LAUNCH_QUOTE_STATE;
export type AgUiLaunchState = { quote: LaunchQuoteState };
export type AgUiEvent =
  | { delta: readonly JsonPatchOperation[]; type: 'STATE_DELTA' }
  | { elements: Record<string, LiveBlockUIElement>; type: 'CUSTOM' }
  | { snapshot: AgUiLaunchState; type: 'STATE_SNAPSHOT' };
export type AgUiReplay = {
  blocked: Array<Record<'path' | 'reason', string>>;
  blockedComponents: Array<Record<'component' | 'id' | 'reason', string>>;
  elements: Record<string, LiveBlockUIElement>;
  finished: boolean;
  spec: LiveBlockSpec | null;
  state: AgUiLaunchState;
};

export const AGENT_WIRE_POLICY = {
  allowedComponents: new Set(
    'Badge Button Grid Heading Metric Separator Stack Switch Text'.split(' ')
  ),
  allowedFunctions: new Set(
    'formatCurrency multiply pricingTotal pricingUnitPrice'.split(' ')
  ),
  allowedPathPrefixes: ['/quote/'] as readonly string[],
  name: 'policy.agentWire',
};
export const DEFAULT_AG_UI_STATE: AgUiLaunchState = {
  quote: DEFAULT_LAUNCH_QUOTE_STATE,
};
export const EMPTY_AG_UI_REPLAY: AgUiReplay = {
  blocked: [],
  blockedComponents: [],
  elements: Object.create(null) as Record<string, LiveBlockUIElement>,
  finished: false,
  spec: null,
  state: DEFAULT_AG_UI_STATE,
};

const isRec = (v: unknown): v is Rec =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const inPre = (p: string, pre: string) =>
  p.startsWith(pre.endsWith('/') ? pre : `${pre}/`);
const dec = (s: string) => s.replaceAll('~1', '/').replaceAll('~0', '~');
const isQ = (v: unknown): v is AgUiLaunchState =>
  isRec(v) &&
  isRec(v.quote) &&
  typeof v.quote.annual === 'boolean' &&
  Number.isFinite(v.quote.seats) &&
  (v.quote.tier === 'Pro' || v.quote.tier === 'Business') &&
  Number.isFinite(v.quote.readinessScore);

export const quoteDeltaBetween = (a: LaunchQuoteState, b: LaunchQuoteState) =>
  QUOTE_KEYS.flatMap((k) =>
    a[k] !== b[k]
      ? [{ op: 'replace' as const, path: `/quote/${k}`, value: b[k] }]
      : []
  );

export const computeLaunchQuoteMetrics = (
  s: LaunchQuoteState
): LaunchQuoteState => {
  const tier = s.tier === 'Business' ? 'Business' : 'Pro';
  const seats = Math.max(1, Math.min(50, Math.round(s.seats)));
  const base = tier === 'Business' ? 499 : 149;
  const unitPrice = s.annual ? Math.round(base * 0.8) : base;
  return { ...s, monthlyTotal: unitPrice * seats, seats, tier, unitPrice };
};

export const checkAgUiPath = (p: string, pol = AGENT_WIRE_POLICY) =>
  typeof p !== 'string' || !p.startsWith('/')
    ? 'Malformed JSON Pointer'
    : p
          .slice(1)
          .split('/')
          .some((s) => BAD.has(dec(s)))
      ? 'Prototype key in path'
      : !sanitizeStatePath(p)
        ? 'Malformed JSON Pointer'
        : pol.allowedPathPrefixes.some((pre) => inPre(p, pre))
          ? null
          : `Path outside ${pol.allowedPathPrefixes.join(', ')}`;

const fail = (path: string, reason: string) => ({
  ok: false as const,
  path,
  reason,
});

export const applyAgUiStateDelta = (
  state: AgUiLaunchState,
  delta: readonly JsonPatchOperation[],
  pol = AGENT_WIRE_POLICY
) => {
  let next: Rec = { quote: { ...state.quote } };
  let bad: string | null = null;
  for (const op of delta) {
    const err = checkAgUiPath(op.path, pol);
    if (err) return fail(op.path, err);
    if (
      op.op === 'remove' ||
      (typeof op.value === 'number' && !Number.isFinite(op.value))
    ) {
      return fail(op.path, 'Value fails the state schema');
    }
    const safe = sanitizeSpecPatch(op);
    if (!safe) return fail(op.path, 'Unsafe patch payload');
    if (safe.op !== 'add' && getPath(next, safe.path) === undefined) {
      return fail(op.path, 'Path does not exist');
    }
    next = setPath(next, safe.path, safe.value);
    bad = isQ(next) ? null : (bad ?? op.path);
  }
  return isQ(next)
    ? {
        ok: true as const,
        state: { quote: computeLaunchQuoteMetrics(next.quote) },
      }
    : fail(bad ?? delta[0]?.path ?? '/', 'Value fails the state schema');
};

const safeProps = (v: unknown, pol: typeof AGENT_WIRE_POLICY): boolean =>
  Array.isArray(v)
    ? v.every((x) => safeProps(x, pol))
    : !isRec(v) ||
      Object.entries(v).every(([k, val]) =>
        BAD.has(k)
          ? false
          : k === '$state' || k === '$bindState' || k === 'statePath'
            ? typeof val === 'string' && !checkAgUiPath(val, pol)
            : k === '$computed'
              ? typeof val === 'string' && pol.allowedFunctions.has(val)
              : k === '$template'
                ? typeof val === 'string' &&
                  [...val.matchAll(/\$\{([^}]+)\}/gu)].every(
                    (m) => !checkAgUiPath(m[1], pol)
                  )
                : safeProps(val, pol)
      );

export const compileA2UiSurface = (
  rawElements: Record<string, LiveBlockUIElement>,
  rawState: Rec,
  pol = AGENT_WIRE_POLICY
) => {
  const blockedComponents: AgUiReplay['blockedComponents'] = [];
  const els = Object.create(null) as Record<string, LiveBlockUIElement>;
  for (const [id, el] of Object.entries(rawElements)) {
    if (BAD.has(id)) continue;
    const ok = pol.allowedComponents.has(el.type);
    if (!ok || !safeProps(el.props, pol) || !safeProps(el.on, pol)) {
      blockedComponents.push({
        component: el.type,
        id,
        reason: ok
          ? `Binds outside ${pol.name}`
          : `${el.type} is not in ${pol.name}`,
      });
    } else {
      els[id] = el;
    }
  }
  for (const [id, el] of Object.entries(els)) {
    if (el.children) {
      els[id] = {
        ...el,
        children: el.children.filter((c) => Object.hasOwn(els, c)),
      };
    }
  }
  if (!Object.hasOwn(els, 'root')) return { blockedComponents, spec: null };
  const state = Object.fromEntries(
    Object.entries(rawState).filter(
      ([k]) =>
        !BAD.has(k) && pol.allowedPathPrefixes.some((p) => inPre(`/${k}/`, p))
    )
  );
  return {
    blockedComponents,
    spec: sanitizeLiveBlockSpec(
      {
        elements: els,
        root: 'root',
        state,
        subtitle: 'Streamed over AG-UI 1.0 as A2UI v1.0',
        title: 'Launch quote',
      },
      { allowedComponents: pol.allowedComponents }
    ),
  };
};

const stack = (children: string[], props: Rec): LiveBlockUIElement => ({
  children,
  props,
  type: 'Stack',
});
const tierBtn = (t: 'Business' | 'Pro', p: number): LiveBlockUIElement => ({
  on: {
    press: {
      action: 'setState',
      params: { statePath: '/quote/tier', value: t },
    },
  },
  props: {
    label: `${t} $${p}`,
    size: 'sm',
    variant: {
      $cond: { $state: '/quote/tier', eq: t },
      $else: 'outline',
      $then: 'secondary',
    },
  },
  type: 'Button',
});
const stepBtn = (label: string, delta: number): LiveBlockUIElement => ({
  on: {
    press: {
      action: 'stepState',
      params: { delta, max: 50, min: 1, statePath: '/quote/seats' },
    },
  },
  props: { label, size: 'icon', variant: 'outline' },
  type: 'Button',
});
const QUOTE_ELEMENTS: Record<string, LiveBlockUIElement> = {
  annual: {
    props: {
      checked: { $bindState: '/quote/annual' },
      label: 'Annual billing -20%',
    },
    type: 'Switch',
  },
  'metric-monthly': {
    props: {
      label: 'Quote / mo',
      value: {
        $computed: 'formatCurrency',
        args: {
          amount: {
            $computed: 'pricingTotal',
            args: {
              billing: {
                $cond: { $state: '/quote/annual' },
                $else: 'monthly',
                $then: 'annual',
              },
              seats: { $state: '/quote/seats' },
              selectedTier: { $state: '/quote/tier' },
              tiers: [
                { id: 'Pro', monthlyPrice: 149 },
                { id: 'Business', monthlyPrice: 499 },
              ],
            },
          },
        },
      },
    },
    type: 'Metric',
  },
  root: stack(['tiers', 'seats', 'annual', 'metric-monthly'], {
    direction: 'vertical',
    gap: 'md',
  }),
  seats: stack(['seats-minus', 'seats-label', 'seats-plus'], {
    align: 'center',
    direction: 'horizontal',
    gap: 'sm',
  }),
  'seats-label': {
    props: { content: { $template: `\${/quote/seats} seats` } },
    type: 'Text',
  },
  'seats-minus': stepBtn('-', -1),
  'seats-plus': stepBtn('+', 1),
  'tier-business': tierBtn('Business', 499),
  'tier-pro': tierBtn('Pro', 149),
  tiers: stack(['tier-pro', 'tier-business'], {
    direction: 'horizontal',
    gap: 'sm',
  }),
};

export const createLaunchReadinessAgUiStream = (
  state = DEFAULT_AG_UI_STATE
): AgUiEvent[] => [
  { elements: QUOTE_ELEMENTS, type: 'CUSTOM' },
  { snapshot: state, type: 'STATE_SNAPSHOT' },
];
export const createBlockedPolicyProbeEvent = (): AgUiEvent => ({
  delta: [{ op: 'add', path: '/__proto__/isAdmin', value: true }],
  type: 'STATE_DELTA',
});

const block = (r: AgUiReplay, path: string, reason: string): AgUiReplay => ({
  ...r,
  blocked: [...r.blocked, { path, reason }],
});

export const reduceAgUiEvent = (
  replay: AgUiReplay,
  e: AgUiEvent
): AgUiReplay => {
  if (e.type === 'STATE_DELTA') {
    const r = applyAgUiStateDelta(replay.state, e.delta);
    return r.ok
      ? { ...replay, state: r.state }
      : block(replay, r.path, r.reason);
  }
  if (e.type === 'STATE_SNAPSHOT') {
    const ok =
      isQ(e.snapshot) &&
      sanitizeSpecPatch({
        op: 'replace',
        path: '/quote',
        value: e.snapshot.quote,
      });
    if (!ok) return block(replay, '/', 'Invalid state snapshot');
    const state = { quote: computeLaunchQuoteMetrics(e.snapshot.quote) };
    return {
      ...replay,
      ...compileA2UiSurface(replay.elements, state),
      finished: true,
      state,
    };
  }
  const elements = Object.assign(
    Object.create(null) as Record<string, LiveBlockUIElement>,
    replay.elements
  );
  for (const [id, item] of Object.entries(e.elements)) {
    if (id && !BAD.has(id)) elements[id] = item;
  }
  return { ...replay, ...compileA2UiSurface(elements, replay.state), elements };
};
export const replayAgUiStream = (
  events: readonly AgUiEvent[],
  initial = EMPTY_AG_UI_REPLAY
) => events.reduce(reduceAgUiEvent, initial);
export const describeAgUiEvent = (e: AgUiEvent): [string, string] =>
  e.type === 'STATE_SNAPSHOT'
    ? [
        e.type,
        `${e.snapshot.quote.seats} ${e.snapshot.quote.tier} seats · ${e.snapshot.quote.annual ? 'annual' : 'monthly'}`,
      ]
    : e.type === 'STATE_DELTA'
      ? [
          `STATE_DELTA · ${e.delta.map((o) => o.path).join(', ')}`,
          e.delta
            .map(
              (o) =>
                `${o.op} ${o.path}${o.value === undefined ? '' : ` = ${JSON.stringify(o.value)}`}`
            )
            .join('\n'),
        ]
      : [
          'CUSTOM · a2ui.updateComponents',
          Object.values(e.elements)
            .map((c) => c.type)
            .join(' · '),
        ];

// Doc <-> Board projection, spatial edit detection, and tracked fold

const describeQuote = (q: LaunchQuoteState) => {
  const { annual, monthlyTotal, seats, tier } = computeLaunchQuoteMetrics(q);
  return `Self-serve billing rollout for Pro ($149/mo) and Business ($499/mo) workspaces. Current quote models ${seats} ${tier} seats at ${String(FNS.formatCurrency({ amount: monthlyTotal }))}/mo${annual ? ' billed annually' : ''}.`;
};
export const shapeIdForItem = (id: string) =>
  id.startsWith(NOTE_PREFIX) ? id.slice(NOTE_PREFIX.length) : `card-${id}`;
const itemIdForShape = (id: string) =>
  id.startsWith('card-') ? id.slice(5) : `${NOTE_PREFIX}${id}`;
const para = (text: string) => ({ children: [{ text }], type: 'paragraph' });
const itemPara = (id: string, title: string, detail?: string) => ({
  children: detail
    ? [{ bold: true, text: title }, { text: `: ${detail}` }]
    : [{ bold: true, text: title }],
  id,
  type: 'paragraph',
});
export const zKey = (i: number) => {
  const s = Math.max(0, Math.floor(i)).toString(36).padStart(3, '0');
  return `${String.fromCharCode(96 + s.length)}${s}`;
};
const frameH = (n: number) => 150 * Math.max(3, n) - 40;
const elOf = (e: { node: unknown } | null | undefined) =>
  e && ElementApi.isElement(e.node) ? e.node : null;

const heading = (id: string, text: string, level: 1 | 2) => ({
  children: [{ text }],
  id,
  level,
  type: 'heading',
});

const buildBoardShapes = (
  specItems: ReadonlyArray<{ id: string; laneId: MorphLaneId; title: string }>
) => {
  const shapes: ElementNode[] = [];
  const items: Record<string, ItemBase> = {};
  const byLane = LANE_IDS.map((l) => specItems.filter((x) => x.laneId === l));
  const height = frameH(Math.max(0, ...byLane.map((g) => g.length)));
  let n = 0;
  LANE_IDS.forEach((laneId, idx) => {
    const { fill, frameId, label } = LANE_META[laneId];
    const origin = { x: idx * 404, y: 36 };
    shapes.push({
      children: [{ text: '' }],
      name: label,
      place: { origin, ...origin },
      shapeId: frameId,
      size: { height, width: 268 },
      type: 'boardFrame',
      zIndex: zKey(idx),
    });
    for (const [slot, it] of byLane[idx].entries()) {
      const shapeId = shapeIdForItem(it.id);
      items[it.id] = { laneId, shapeId, text: it.title };
      shapes.push({
        children: [para(it.title)],
        fill,
        place: {
          frame: frameId,
          frameOrigin: origin,
          x: 16,
          y: 16 + slot * 150,
        },
        shapeId,
        size: { height: 78, width: 236 },
        textSize: 's',
        type: 'boardNote',
        zIndex: zKey(3 + (n += 1)),
      });
    }
  });
  for (const [sId, eId, label] of RELATIONS) {
    if (!items[sId] || !items[eId]) continue;
    shapes.push({
      children: [para(label)],
      end: { anchor: [0.5, 0.5], shape: shapeIdForItem(eId), x: 0, y: 0 },
      shapeId: `arrow-${sId}-${eId}`,
      start: { anchor: [0.5, 0.5], shape: shapeIdForItem(sId), x: 0, y: 0 },
      type: 'boardArrow',
      zIndex: zKey(shapes.length),
    });
  }
  return { baseline: { items }, shapes };
};

export const createSeededDocCanvasMorphValue = (): EditorDocumentValue => ({
  children: [
    heading('spec-title', 'Checkout v2 Launch Spec', 1),
    { ...para(describeQuote(DEFAULT_LAUNCH_QUOTE_STATE)), id: 'spec-intro' },
    ...LANE_IDS.flatMap((id) => [
      heading(id, LANE_META[id].label, 2),
      ...SEEDS.filter((s) => s.laneId === id).map((s) =>
        itemPara(s.id, s.title, s.detail)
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
  roots: { [MORPH_BOARD_ROOT]: buildBoardShapes(SEEDS).shapes },
});

const isDel = (ed: Editor, n: unknown) => {
  const a = ed.plugin(AuthoredPlugin);
  return (
    a.installed && a.read.reviewOf(n).marks.some((m) => m.kind === 'delete')
  );
};
const visText = (ed: Editor, n: ElementNode) =>
  [...NodeApi.texts(n)].filter(([l]) => !isDel(ed, l));
const titleOf = (ed: Editor, n: ElementNode) => {
  let bold = '';
  let all = '';
  for (const [l] of visText(ed, n)) {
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
    if (typeof n.id === 'string' && n.id in LANE_META) {
      laneId = n.id as MorphLaneId;
    } else if (n.type === 'heading') {
      laneId = null;
    } else if (laneId && n.type === 'paragraph' && typeof n.id === 'string') {
      const title = titleOf(editor, n);
      if (title) items.push({ id: n.id, laneId, title });
    }
  }
  return { items };
};
export const baselineFromDoc = (editor: Editor) => ({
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
    const rec = editor.read.records.get(
      liveBlockDocStateSet.name,
      MORPH_LIVE_BLOCK_ID
    );
    const q = mergeLiveBlockState(
      (live.spec as LiveBlockSpec | undefined)?.state,
      rec,
      typeof live.stateVersion === 'number' ? live.stateVersion : 1
    ).quote;
    if (
      isRec(q) &&
      typeof q.seats === 'number' &&
      (q.tier === 'Pro' || q.tier === 'Business')
    ) {
      return computeLaunchQuoteMetrics({
        ...DEFAULT_LAUNCH_QUOTE_STATE,
        ...q,
        annual: Boolean(q.annual),
      });
    }
  }
  const intro = elOf(editor.read.nodes.byId('spec-intro'));
  const m =
    intro &&
    QUOTE_RE.exec(
      visText(editor, intro)
        .map(([l]) => l.text)
        .join('')
    );
  return m
    ? computeLaunchQuoteMetrics({
        ...DEFAULT_LAUNCH_QUOTE_STATE,
        annual: Boolean(m[3]),
        seats: Number(m[1]),
        tier: m[2] === 'Business' ? 'Business' : 'Pro',
      })
    : DEFAULT_LAUNCH_QUOTE_STATE;
};

export const findMorphBoardKey = (editor: Editor) => {
  const node = elOf(editor.read.nodes.byId(MORPH_BOARD_ID));
  return node ? editor.key(node) : null;
};

const readBoard = (editor: Editor) => {
  const key = findMorphBoardKey(editor);
  const frames: FrameBox[] = [];
  const notes: Array<Extract<BoardMemberEntry, { kind: 'shape' }>> = [];
  const laneByShape: Record<string, MorphLaneId> = {};
  for (const e of key ? editor.plugin(BaseBoardPlugin).read.shapes(key) : []) {
    if (e.kind === 'frame') {
      const laneId = LANE_BY_FRAME.get(e.id);
      if (laneId) {
        frames.push({ box: { ...e.place, ...e.size }, frameId: e.id, laneId });
      }
    } else if (e.kind === 'shape' && e.node.type === 'boardNote') {
      notes.push(e);
      const l = e.frame ? LANE_BY_FRAME.get(e.frame) : undefined;
      if (l) laneByShape[e.id] = l;
    }
  }
  return { frames, laneByShape, notes };
};

export const captureBaseline = (editor: Editor) => {
  const { laneByShape, notes } = readBoard(editor);
  const items: Record<string, ItemBase> = {};
  for (const e of notes) {
    const id = itemIdForShape(e.id);
    const laneId =
      e.id.startsWith('card-') || editor.read.nodes.byId(id)
        ? laneByShape[e.id]
        : undefined;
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
export type BoardMorphBaseline = ReturnType<typeof captureBaseline>;

export const projectDocToBoard = (editor: Editor): BoardMorphBaseline => {
  const { baseline, shapes } = buildBoardShapes(readSpecModel(editor).items);
  if (
    JSON.stringify(baseline.items) !==
    JSON.stringify(captureBaseline(editor).items)
  ) {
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
  baseQuote: LaunchQuoteState,
  board = readBoard(editor)
) => {
  const moves: MoveEdit[] = [];
  const textEdits: TextEdit[] = [];
  const addedNotes: ItemBase[] = [];
  for (const e of board.notes) {
    const text = NodeApi.string(e.node).trim();
    const id = itemIdForShape(e.id);
    const prev = baseline.items[id];
    const laneId = board.laneByShape[e.id];
    if (!prev) {
      const cx = e.place.x + e.size.width / 2;
      const hit =
        laneId ??
        board.frames.toSorted(
          (a, b) =>
            Math.abs(a.box.x + a.box.width / 2 - cx) -
            Math.abs(b.box.x + b.box.width / 2 - cx)
        )[0]?.laneId;
      if (text && hit) addedNotes.push({ laneId: hit, shapeId: e.id, text });
      continue;
    }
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
  const quoteDelta =
    quoteDeltaBetween(baseQuote, quote).length > 0
      ? { after: quote, before: baseQuote }
      : null;
  const totalCount =
    moves.length + textEdits.length + addedNotes.length + (quoteDelta ? 1 : 0);
  return { addedNotes, moves, quoteDelta, textEdits, totalCount };
};
export type SpatialEditSummary = ReturnType<typeof detectSpatialEdits>;

export const promoteItemToShipNow = (editor: Editor, itemId: string) => {
  const board = readBoard(editor);
  const ship = board.frames.find((f) => f.laneId === 'lane-ship');
  const shapeId = shapeIdForItem(itemId);
  const card = board.notes.find((e) => e.id === shapeId);
  if (!ship || !card || card.frame === ship.frameId) return false;
  const occ = board.notes.filter((e) => e.frame === ship.frameId).length;
  const h = frameH(occ + 1);
  editor.update((tx) => {
    tx.history.newBatch();
    const b = tx.plugin(BaseBoardPlugin);
    if (h > ship.box.height) b.resize(ship.frameId, { ...ship.box, height: h });
    b.move([shapeId], {
      x: ship.box.x + 16 - card.place.x,
      y: ship.box.y + 16 + occ * 150 - card.place.y,
    });
  });
  return true;
};

const topIdx = (kids: readonly unknown[], id: string) =>
  kids.findIndex((n) => ElementApi.isElement(n) && n.id === id);
const laneEnd = (kids: readonly unknown[], laneId: MorphLaneId) => {
  const s = topIdx(kids, laneId);
  if (s === -1) return -1;
  const e = kids.findIndex(
    (n, i) =>
      i > s &&
      ElementApi.isElement(n) &&
      (n.type === 'heading' || n.id === MORPH_BOARD_ID)
  );
  return e === -1 ? kids.length : e;
};

export const foldSpatialEditsIntoDoc = (
  editor: Editor,
  baseline: BoardMorphBaseline,
  summary: SpatialEditSummary,
  compiledSpec: LiveBlockSpec | null,
  quote: LaunchQuoteState = summary.quoteDelta?.after ??
    DEFAULT_LAUNCH_QUOTE_STATE
): { changed: boolean; liveBlock: 'inserted' | 'none' | 'updated' } => {
  const embed =
    compiledSpec &&
    (!editor.read.nodes.byId(MORPH_LIVE_BLOCK_ID) || summary.quoteDelta)
      ? { ...compiledSpec, state: { ...compiledSpec.state, quote } }
      : null;
  if (summary.totalCount === 0 && !embed) {
    return { changed: false, liveBlock: 'none' as const };
  }
  const diffs: Array<[string, string]> = summary.textEdits
    .filter((e) => baseline.items[e.itemId])
    .map((e) => [e.itemId, e.after]);
  if (summary.quoteDelta) {
    diffs.push(['spec-intro', describeQuote(summary.quoteDelta.after)]);
  }
  const auth = editor.plugin(AuthoredPlugin);
  const stale = auth.installed
    ? diffs.flatMap(([id]) => {
        const e = editor.read.nodes.byId(id);
        return e
          ? auth.read
              .changes({ at: e.path, authorId: MORPH_AGENT_ID })
              .items.filter((c) => c.kind !== 'move' && c.kind !== 'structure')
          : [];
      })
    : [];
  let liveBlock: 'inserted' | 'none' | 'updated' = 'none';
  createEditorView(editor, { authorId: MORPH_AGENT_ID }).update((tx) => {
    tx.history.newBatch();
    if (stale.length > 0) {
      tx.plugin(AuthoredPlugin).decide({ action: 'reject', changes: stale });
    }
    tx.plugin(AuthoredPlugin).propose({
      data: { reason: 'Folded from Board & AG-UI' },
    });
    for (const [id, after] of diffs) {
      const node = elOf(tx.nodes.byId(id));
      if (!node) continue;
      const before =
        id === 'spec-intro' ? NodeApi.string(node) : titleOf(editor, node);
      for (const h of [...spansToHunks(diffWords(before, after))].reverse()) {
        const e = tx.nodes.byId(id);
        if (!e) continue;
        if (h.end > h.start) {
          const anchor = pointAtOffset(e.node, e.path, h.start);
          const focus = pointAtOffset(e.node, e.path, h.end);
          if (anchor && focus) tx.text.delete({ at: { anchor, focus } });
        }
        if (h.insertText) {
          const f = tx.nodes.byId(id);
          const at = f && pointAtOffset(f.node, f.path, h.start);
          if (at) tx.text.insert(h.insertText, { at });
        }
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
      if (live && liveEl) {
        const ver =
          typeof liveEl.stateVersion === 'number' ? liveEl.stateVersion : 1;
        tx.nodes.set({ spec: embed, stateVersion: ver + 1 }, { at: live.path });
        liveBlock = 'updated';
      } else {
        const kids = tx.value().children;
        const at =
          topIdx(kids, 'spec-intro') + 1 ||
          topIdx(kids, 'spec-title') + 1 ||
          Math.max(0, topIdx(kids, MORPH_BOARD_ID));
        tx.nodes.insert(
          {
            children: [{ text: '' }],
            id: MORPH_LIVE_BLOCK_ID,
            spec: embed,
            stateMode: 'document',
            stateVersion: 1,
            title: embed.title ?? 'Launch quote',
            type: LIVE_BLOCK_TYPE,
          },
          { at: [at] }
        );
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

/** Single-pass board and spec snapshot powering the morph UI in one selector. */
export const readMorphSnapshot = (
  editor: Editor,
  baseline: BoardMorphBaseline,
  quote: LaunchQuoteState,
  promoteItemId = 'spec-proration'
) => {
  const board = readBoard(editor);
  const auth = editor.plugin(AuthoredPlugin);
  const hasChange = (id: string) => {
    const e = auth.installed ? editor.read.nodes.byId(id) : null;
    return Boolean(e && auth.read.changes({ at: e.path }).items.length > 0);
  };
  const specItems = readSpecModel(editor).items;
  const lanes = new Set(Object.values(board.laneByShape));
  const promoLane = board.laneByShape[shapeIdForItem(promoteItemId)];
  return {
    canPromote: Boolean(promoLane && promoLane !== 'lane-ship'),
    docHasLiveBlock: Boolean(editor.read.nodes.byId(MORPH_LIVE_BLOCK_ID)),
    emptyFrames: LANE_IDS.filter((l) => !lanes.has(l))
      .map((l) => LANE_META[l].frameId)
      .join(' '),
    hasAgUiPending: hasChange(MORPH_LIVE_BLOCK_ID) || hasChange('spec-intro'),
    laneByShapeId: board.laneByShape,
    pendingCount: countTrackedDiffs(editor),
    pendingItemIds: specItems.filter((i) => hasChange(i.id)).map((i) => i.id),
    specItems,
    summary: detectSpatialEdits(
      editor,
      baseline,
      quote,
      readDocQuote(editor),
      board
    ),
  };
};
export type MorphSnapshot = ReturnType<typeof readMorphSnapshot>;
