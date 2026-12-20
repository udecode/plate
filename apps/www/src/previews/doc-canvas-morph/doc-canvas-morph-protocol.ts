import { applySpecPatch } from '@json-render/core';
import {
  getLiveBlockStateByPath as getPath,
  LIVE_BLOCK_COMPUTED_FUNCTIONS as FNS,
  type LiveBlockPatch as JsonPatchOperation,
  sanitizeSpecPatch,
  sanitizeStatePath,
  setLiveBlockStateByPath as setPath,
} from 'platejs/explainer';

import {
  type LiveBlockSpec,
  sanitizeLiveBlockSpec,
} from '@/registry/components/editor/live-block-schema';

export type { JsonPatchOperation };
type Rec = Record<string, unknown>;
type Str<K extends string> = Record<K, string>;
type Cmp = {
  action?: Rec & { name: 'set' | 'step'; path: string };
  children?: string[];
  component: string;
  id: string;
  props?: Rec;
};
type Msg = { version: 'v1.0' } & (
  | { createSurface: Str<'catalogId' | 'surfaceId' | 'title'> }
  | { updateComponents: { components: Cmp[]; surfaceId: string } }
  | { updateDataModel: { path: string; surfaceId: string; value: unknown } }
);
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
export type A2UiBlockedComponent = Str<'component' | 'id' | 'reason'>;
export type AgUiEvent =
  | { delta: readonly JsonPatchOperation[]; type: 'STATE_DELTA' }
  | { delta: string; toolCallId: string; type: 'TOOL_CALL_ARGS' }
  | { name: 'a2ui'; type: 'CUSTOM'; value: Msg }
  | { runId: string; threadId: string; type: 'RUN_FINISHED' | 'RUN_STARTED' }
  | { snapshot: AgUiLaunchState; type: 'STATE_SNAPSHOT' }
  | { toolCallId: string; toolCallName: string; type: 'TOOL_CALL_START' }
  | { toolCallId: string; type: 'TOOL_CALL_END' };
type Surface = {
  components: Record<string, Cmp>;
  dataModel: Rec;
  surfaceId: string;
  title: string;
};
export type AgUiReplay = {
  blocked: Array<Str<'path' | 'reason'>>;
  finished: boolean;
  state: AgUiLaunchState;
  surface: Surface | null;
};

const SID = 'launch-quote';
const BAD = new Set(['__proto__', 'constructor', 'prototype']);
const PRICES = { Business: 499, Pro: 149 } as const;
const CMPS = 'Badge Button Grid Heading Metric Separator Stack Switch Text';
export const AGENT_WIRE_POLICY = {
  allowedComponents: new Set(CMPS.split(' ')),
  allowedFunctions: new Set(['formatCurrency', 'multiply', 'pricingUnitPrice']),
  allowedPathPrefixes: ['/quote/'] as readonly string[],
  name: 'policy.agentWire',
};
export type AgUiPolicy = typeof AGENT_WIRE_POLICY;
export const DEFAULT_AG_UI_STATE = { quote: DEFAULT_LAUNCH_QUOTE_STATE };
export const EMPTY_AG_UI_REPLAY: AgUiReplay = {
  blocked: [],
  finished: false,
  state: DEFAULT_AG_UI_STATE,
  surface: null,
};

const isRec = (v: unknown): v is Rec =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isFin = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);
const map0 = <T>() => Object.create(null) as Record<string, T>;
const inPre = (p: string, pre: string) =>
  p.startsWith(pre.endsWith('/') ? pre : `${pre}/`);
const no = (path: string, reason: string) => ({
  ok: false as const,
  path,
  reason,
});
const dec = (s: string) => s.replaceAll('~1', '/').replaceAll('~0', '~');

export const computeLaunchQuoteMetrics = (
  s: LaunchQuoteState
): LaunchQuoteState => {
  const tier = s.tier === 'Business' ? 'Business' : 'Pro';
  const seats = Math.max(1, Math.min(50, Math.round(s.seats)));
  const billing = s.annual ? 'annual' : 'monthly';
  const unitPrice = Number(
    FNS.pricingUnitPrice({
      annualDiscountPct: 20,
      billing,
      monthlyPrice: PRICES[tier],
    })
  );
  return { ...s, monthlyTotal: unitPrice * seats, seats, tier, unitPrice };
};

const isQ = (v: unknown): v is AgUiLaunchState =>
  isRec(v) &&
  isRec(v.quote) &&
  typeof v.quote.annual === 'boolean' &&
  isFin(v.quote.seats) &&
  (v.quote.tier === 'Pro' || v.quote.tier === 'Business') &&
  isFin(v.quote.readinessScore);

export const checkAgUiPath = (p: string, pol = AGENT_WIRE_POLICY) => {
  if (typeof p !== 'string' || !p.startsWith('/')) {
    return 'Malformed JSON Pointer';
  }
  const segs = p.slice(1).split('/');
  if (segs.some((s) => BAD.has(dec(s)))) return 'Prototype key in path';
  if (!sanitizeStatePath(p)) return 'Malformed JSON Pointer';
  const ok = pol.allowedPathPrefixes.some((pre) => inPre(p, pre));
  return ok ? null : `Path outside ${pol.allowedPathPrefixes.join(', ')}`;
};

export const applyAgUiStateDelta = (
  state: AgUiLaunchState,
  delta: readonly JsonPatchOperation[],
  pol = AGENT_WIRE_POLICY
) => {
  const next: Rec = { quote: { ...state.quote } };
  let bad: string | null = null;
  for (const op of delta) {
    const err = checkAgUiPath(op.path, pol);
    if (err) return no(op.path, err);
    const nan =
      op.op !== 'remove' && typeof op.value === 'number' && !isFin(op.value);
    if (nan) return no(op.path, 'Value fails the state schema');
    const safe = sanitizeSpecPatch(op);
    if (!safe) return no(op.path, 'Unsafe patch payload');
    const par = safe.path.slice(0, safe.path.lastIndexOf('/'));
    const pOk = isRec(par ? getPath(next, par) : next);
    if (!pOk || (safe.op !== 'add' && getPath(next, safe.path) === undefined)) {
      return no(op.path, 'Path does not exist');
    }
    applySpecPatch(next as unknown as LiveBlockSpec, safe);
    bad = isQ(next) ? null : (bad ?? op.path);
  }
  if (!isQ(next)) {
    return no(bad ?? delta[0]?.path ?? '/', 'Value fails the state schema');
  }
  return {
    ok: true as const,
    state: { quote: computeLaunchQuoteMetrics(next.quote) },
  };
};

const compileProp = (v: unknown, pol: AgUiPolicy, bind: boolean): unknown => {
  if (!isRec(v)) return v;
  const p = [v.path, v.$state, v.$bindState].find((x) => typeof x === 'string');
  if (p !== undefined) {
    if (checkAgUiPath(p, pol)) return null;
    return 'path' in v ? (bind ? { $bindState: p } : { $state: p }) : v;
  }
  if (Array.isArray(v.template)) {
    let out = '';
    for (const x of v.template) {
      if (typeof x === 'string') {
        const leak =
          x.includes('${') || (out.endsWith('$') && x.startsWith('{'));
        if (leak) return null;
        out += x;
      } else if (isRec(x) && typeof x.path === 'string') {
        if (checkAgUiPath(x.path, pol)) return null;
        out += `\${${x.path}}`;
      } else return null;
    }
    return { $template: out };
  }
  if (typeof v.$template === 'string') {
    for (const m of v.$template.matchAll(/\$\{([^}]+)\}/gu)) {
      if (checkAgUiPath(m[1], pol)) return null;
    }
    return v;
  }
  const fnBad =
    typeof v.$computed === 'string' && !pol.allowedFunctions.has(v.$computed);
  if (fnBad) return null;
  const out = map0<unknown>();
  for (const [k, child] of Object.entries(v)) {
    const c = BAD.has(k) ? null : compileProp(child, pol, false);
    if (c === null) return null;
    out[k] = c;
  }
  return out;
};

export const compileA2UiSurfaceToLiveBlockSpec = (
  surface: Surface | null,
  pol = AGENT_WIRE_POLICY
) => {
  const blocked: A2UiBlockedComponent[] = [];
  if (!surface) return { blockedComponents: blocked, spec: null };
  const els = map0<LiveBlockSpec['elements'][string]>();
  const seen = new Set<string>();
  const visit = (id: string): boolean => {
    if (typeof id !== 'string' || BAD.has(id) || seen.has(id)) return false;
    if (Object.hasOwn(els, id)) return true;
    if (!Object.hasOwn(surface.components, id)) return false;
    const c = surface.components[id];
    const deny = (reason: string) => {
      blocked.push({ component: c.component, id, reason });
      seen.delete(id);
      return false;
    };
    if (!pol.allowedComponents.has(c.component)) {
      return deny(`${c.component} is not in ${pol.name}`);
    }
    seen.add(id);
    const props = map0<unknown>();
    for (const [k, v] of Object.entries(c.props ?? {})) {
      const bind = c.component === 'Switch' && k === 'checked';
      const cv = BAD.has(k) ? null : compileProp(v, pol, bind);
      if (cv === null) return deny(`${k} binds outside ${pol.name}`);
      props[k] = cv;
    }
    let on: LiveBlockSpec['elements'][string]['on'];
    if (c.action) {
      if (checkAgUiPath(c.action.path, pol)) {
        return deny(`Action writes outside ${pol.name}`);
      }
      const { name, path, ...rest } = c.action;
      const action = name === 'set' ? 'setState' : 'stepState';
      on = { press: { action, params: { ...rest, statePath: path } } };
    }
    const children = (c.children ?? []).filter(visit);
    seen.delete(id);
    els[id] = { children, ...(on && { on }), props, type: c.component };
    return true;
  };
  if (!visit('root')) return { blockedComponents: blocked, spec: null };
  const okK = ([k]: [string, unknown]) =>
    !BAD.has(k) && pol.allowedPathPrefixes.some((p) => inPre(`/${k}/`, p));
  const state = Object.fromEntries(
    Object.entries(surface.dataModel).filter(okK)
  );
  const raw = {
    elements: els,
    root: 'root',
    state,
    subtitle: 'Streamed over AG-UI 1.0 as A2UI v1.0',
    title: surface.title,
  };
  return {
    blockedComponents: blocked,
    spec: sanitizeLiveBlockSpec(raw, {
      allowedComponents: pol.allowedComponents,
    }),
  };
};

const st = (k: string) => ({ $state: `/quote/${k}` });
const eq = (k: string, v: string | null, $then: unknown, $else: unknown) => ({
  $cond: v ? { ...st(k), eq: v } : st(k),
  $else,
  $then,
});
const fn = ($computed: string, args: Rec) => ({ $computed, args });
const UNIT = fn('pricingUnitPrice', {
  annualDiscountPct: 20,
  billing: eq('annual', null, 'annual', 'monthly'),
  monthlyPrice: eq('tier', 'Business', 499, 149),
});
const usd = (m = 0) => {
  const a = m ? fn('multiply', { a: st('seats'), b: m }) : st('seats');
  return fn('formatCurrency', { amount: fn('multiply', { a, b: UNIT }) });
};
const mk = (
  id: string,
  component: string,
  props: Rec,
  kids?: string,
  action?: Cmp['action']
): Cmp => ({
  ...(action && { action }),
  ...(kids && { children: kids.split(' ') }),
  component,
  id,
  props,
});
const H = { direction: 'horizontal', gap: 'sm' };
const q = (k: string) => ({ path: `/quote/${k}` });
const BATCHES: Cmp[][] = [
  [
    mk(
      'root',
      'Stack',
      { direction: 'vertical', gap: 'md' },
      'heading tiers seats annual divider metrics readiness'
    ),
    mk('heading', 'Heading', { level: 'h4', text: 'Checkout v2 launch quote' }),
    mk('tiers', 'Stack', { ...H, wrap: true }, 'tier-pro tier-business'),
    ...(['Pro', 'Business'] as const).map((t) => {
      const p = {
        active: eq('tier', t, true, false),
        label: `${t} $${PRICES[t]}`,
        size: 'sm',
        variant: eq('tier', t, 'secondary', 'outline'),
      };
      return mk(`tier-${t.toLowerCase()}`, 'Button', p, undefined, {
        name: 'set',
        path: '/quote/tier',
        value: t,
      });
    }),
  ],
  [
    mk(
      'seats',
      'Stack',
      { ...H, align: 'center' },
      'seats-minus seats-label seats-plus'
    ),
    ...(
      [
        ['minus', '-', -1],
        ['plus', '+', 1],
      ] as const
    ).map(([k, label, delta]) =>
      mk(
        `seats-${k}`,
        'Button',
        { label, size: 'icon', variant: 'outline' },
        undefined,
        { delta, max: 50, min: 1, name: 'step', path: '/quote/seats' }
      )
    ),
    mk('seats-label', 'Text', {
      content: { template: [q('seats'), ' seats'] },
      tone: 'strong',
    }),
    mk('annual', 'Switch', {
      checked: q('annual'),
      label: 'Annual billing -20%',
    }),
    mk('divider', 'Separator', {}),
  ],
  [
    mk(
      'metrics',
      'Grid',
      { columns: 2, gap: 'sm' },
      'metric-monthly metric-arr'
    ),
    mk('metric-monthly', 'Metric', {
      caption: 'per month',
      label: 'Quote',
      value: usd(),
    }),
    mk('metric-arr', 'Metric', {
      caption: 'annual run rate',
      label: 'ARR',
      value: usd(12),
    }),
    mk('readiness', 'Badge', {
      label: { template: ['Launch readiness ', q('readinessScore'), '%'] },
      variant: 'secondary',
    }),
  ],
];

const a2 = (v: Rec): AgUiEvent => ({
  name: 'a2ui',
  type: 'CUSTOM',
  value: { ...v, version: 'v1.0' } as Msg,
});
const tc = (
  type: 'TOOL_CALL_ARGS' | 'TOOL_CALL_END' | 'TOOL_CALL_START',
  x?: Rec
) => ({ ...x, toolCallId: 'call-quote', type }) as AgUiEvent;
const RUN = { runId: 'run-launch-quote', threadId: 'checkout-v2-spec' };
const ARGS = JSON.stringify({ surfaceId: SID, tiers: ['Pro', 'Business'] });
export const createLaunchReadinessAgUiStream = (
  state = DEFAULT_AG_UI_STATE
): AgUiEvent[] => [
  { ...RUN, type: 'RUN_STARTED' },
  tc('TOOL_CALL_START', { toolCallName: 'render_launch_quote' }),
  tc('TOOL_CALL_ARGS', { delta: ARGS }),
  tc('TOOL_CALL_END'),
  a2({
    createSurface: {
      catalogId: 'plate.liveBlock/v1',
      surfaceId: SID,
      title: 'Launch quote',
    },
  }),
  ...BATCHES.map((components) =>
    a2({ updateComponents: { components, surfaceId: SID } })
  ),
  a2({
    updateDataModel: { path: '/quote', surfaceId: SID, value: state.quote },
  }),
  { snapshot: state, type: 'STATE_SNAPSHOT' },
  { ...RUN, type: 'RUN_FINISHED' },
];

export const createBlockedPolicyProbeEvent = (): AgUiEvent => ({
  delta: [{ op: 'add', path: '/__proto__/isAdmin', value: true }],
  type: 'STATE_DELTA',
});

export const reduceAgUiEvent = (
  replay: AgUiReplay,
  event: AgUiEvent
): AgUiReplay => {
  const deny = (path: string, reason: string): AgUiReplay => ({
    ...replay,
    blocked: [...replay.blocked, { path, reason }],
  });
  if (event.type === 'RUN_STARTED' || event.type === 'RUN_FINISHED') {
    return { ...replay, finished: event.type === 'RUN_FINISHED' };
  }
  if (event.type === 'STATE_DELTA') {
    const r = applyAgUiStateDelta(replay.state, event.delta);
    return r.ok ? { ...replay, state: r.state } : deny(r.path, r.reason);
  }
  if (event.type === 'STATE_SNAPSHOT') {
    const s = event.snapshot;
    const ok =
      isQ(s) &&
      sanitizeSpecPatch({ op: 'replace', path: '/quote', value: s.quote });
    return ok
      ? { ...replay, state: { quote: computeLaunchQuoteMetrics(s.quote) } }
      : deny('/', 'Invalid state snapshot');
  }
  if (event.type !== 'CUSTOM') return replay;
  const m = event.value;
  const prev = replay.surface;
  if ('createSurface' in m) {
    const { surfaceId, title } = m.createSurface;
    return {
      ...replay,
      surface: { components: map0(), dataModel: map0(), surfaceId, title },
    };
  }
  if (!prev) return replay;
  if (
    'updateComponents' in m &&
    m.updateComponents.surfaceId === prev.surfaceId
  ) {
    const components = Object.assign(map0<Cmp>(), prev.components);
    for (const it of m.updateComponents.components) {
      if (typeof it.id === 'string' && it.id && !BAD.has(it.id)) {
        components[it.id] = it;
      }
    }
    return { ...replay, surface: { ...prev, components } };
  }
  if (
    'updateDataModel' in m &&
    m.updateDataModel.surfaceId === prev.surfaceId
  ) {
    const { path, value } = m.updateDataModel;
    const safe = sanitizeSpecPatch({ op: 'replace', path, value });
    if (safe && sanitizeStatePath(path)) {
      const dataModel = setPath(prev.dataModel, safe.path, safe.value);
      return { ...replay, surface: { ...prev, dataModel } };
    }
  }
  return replay;
};

export const replayAgUiStream = (
  events: readonly AgUiEvent[],
  initial = EMPTY_AG_UI_REPLAY
) => events.reduce(reduceAgUiEvent, initial);
export const describeAgUiEvent = (e: AgUiEvent) =>
  e.type === 'CUSTOM'
    ? `CUSTOM · a2ui.${Object.keys(e.value).find((k) => k !== 'version') ?? 'message'}`
    : e.type === 'STATE_DELTA'
      ? `STATE_DELTA · ${e.delta.map((o) => o.path).join(', ')}`
      : e.type === 'TOOL_CALL_START'
        ? `TOOL_CALL_START · ${e.toolCallName}`
        : e.type;
