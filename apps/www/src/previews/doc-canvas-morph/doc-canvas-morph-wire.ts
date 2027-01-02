import {
  type LiveBlockPatch,
  type LiveBlockUIElement,
  sanitizeSpecPatch,
  sanitizeStatePath,
  setLiveBlockStateByPath,
} from 'platejs/labs/explainer';
import { z } from 'zod';

import {
  type LiveBlockSpec,
  sanitizeLiveBlockSpec,
} from '@/registry/components/editor/live-block-schema';

type Rec = Record<string, unknown>;
type Elements = Record<string, LiveBlockUIElement>;

const TIER_PRICES = { Business: 499, Pro: 149 };
const MAX_SEATS = 50;

/** Parses quote data from the wire or the doc, and prices it. */
export const launchQuoteSchema = z
  .object({
    annual: z.boolean(),
    seats: z.number(),
    tier: z.enum(['Business', 'Pro']),
  })
  .transform(({ annual, seats: rawSeats, tier }) => {
    const seats = Math.max(1, Math.min(MAX_SEATS, Math.round(rawSeats)));
    const unitPrice = Math.round(TIER_PRICES[tier] * (annual ? 0.8 : 1));
    return { annual, monthlyTotal: unitPrice * seats, seats, tier, unitPrice };
  });
export type LaunchQuoteState = z.infer<typeof launchQuoteSchema>;
export const DEFAULT_LAUNCH_QUOTE_STATE = launchQuoteSchema.parse({
  annual: false,
  seats: 12,
  tier: 'Pro',
});
type AgUiLaunchState = { quote: LaunchQuoteState };
type AgUiEvent =
  | { delta: readonly LiveBlockPatch[]; type: 'STATE_DELTA' }
  | { elements: Elements; type: 'CUSTOM' }
  | { snapshot: AgUiLaunchState; type: 'STATE_SNAPSHOT' };
type AgUiReplay = {
  blocked: Array<Record<'path' | 'reason', string>>;
  blockedComponents: Array<Record<'component' | 'id', string>>;
  elements: Elements;
  spec: LiveBlockSpec | null;
  state: AgUiLaunchState;
};

const ALLOWED_COMPONENTS = new Set(
  'Badge Button Grid Heading Metric Separator Stack Switch Text'.split(' ')
);
const ALLOWED_FUNCTIONS = new Set(
  'formatCurrency multiply pricingTotal pricingUnitPrice'.split(' ')
);
const ALLOWED_PATH = '/quote/';
const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const DEFAULT_AG_UI_STATE: AgUiLaunchState = {
  quote: DEFAULT_LAUNCH_QUOTE_STATE,
};
export const EMPTY_AG_UI_REPLAY: AgUiReplay = {
  blocked: [],
  blockedComponents: [],
  elements: Object.create(null) as Elements,
  spec: null,
  state: DEFAULT_AG_UI_STATE,
};

export const quoteDeltaBetween = (
  before: LaunchQuoteState,
  after: LaunchQuoteState
) =>
  (['tier', 'seats', 'annual'] as const)
    .filter((key) => before[key] !== after[key])
    .map((key) => ({
      op: 'replace' as const,
      path: `/quote/${key}`,
      value: after[key],
    }));

/** Returns why the agent may not touch a JSON Pointer, or null when it may. */
export const checkAgUiPath = (path: unknown) => {
  if (typeof path !== 'string') return 'Malformed JSON Pointer';
  if (path.split('/').some((key) => PROTOTYPE_KEYS.has(key))) {
    return 'Prototype key in path';
  }
  if (!sanitizeStatePath(path)) return 'Malformed JSON Pointer';
  return path.startsWith(ALLOWED_PATH) ? null : `Path outside ${ALLOWED_PATH}`;
};

const refuse = (path: string, reason: string) => ({
  ok: false as const,
  path,
  reason,
});

export const applyAgUiStateDelta = (
  state: AgUiLaunchState,
  delta: readonly LiveBlockPatch[]
) => {
  let next: Rec = state;
  let quote: LaunchQuoteState | undefined = state.quote;
  let invalidPath = '/';
  for (const op of delta) {
    const denied = checkAgUiPath(op.path);
    if (denied) return refuse(op.path, denied);
    const patch = op.op === 'remove' ? null : sanitizeSpecPatch(op);
    if (!patch) return refuse(op.path, 'Unsafe patch payload');
    // The sanitized copy turns NaN into 0, so the schema checks the raw value.
    next = setLiveBlockStateByPath(next, patch.path, op.value);
    if (quote) invalidPath = op.path;
    quote = launchQuoteSchema.safeParse(next.quote).data;
  }
  return quote
    ? { ok: true as const, state: { quote } }
    : refuse(invalidPath, 'Value fails the state schema');
};

const isAllowedBinding = (value: unknown): boolean => {
  if (Array.isArray(value)) return value.every(isAllowedBinding);
  if (typeof value !== 'object' || value === null) return true;
  return Object.entries(value as Rec).every(([key, child]) => {
    if (PROTOTYPE_KEYS.has(key)) return false;
    if (key === '$state' || key === '$bindState' || key === 'statePath') {
      return !checkAgUiPath(child);
    }
    if (key !== '$computed' && key !== '$template') {
      return isAllowedBinding(child);
    }
    if (typeof child !== 'string') return false;
    return key === '$computed'
      ? ALLOWED_FUNCTIONS.has(child)
      : [...child.matchAll(/\$\{([^}]+)\}/gu)].every(
          ([, path]) => !checkAgUiPath(path)
        );
  });
};

/** Compiles streamed A2UI elements into a live block spec, dropping what the agent may not use. */
export const compileA2UiSurface = (
  rawElements: Elements,
  state: AgUiLaunchState
) => {
  const blockedComponents: AgUiReplay['blockedComponents'] = [];
  const elements = Object.create(null) as Elements;
  for (const [id, el] of Object.entries(rawElements)) {
    if (PROTOTYPE_KEYS.has(id)) continue;
    if (
      ALLOWED_COMPONENTS.has(el.type) &&
      isAllowedBinding(el.props) &&
      isAllowedBinding(el.on)
    ) {
      elements[id] = el;
    } else {
      blockedComponents.push({ component: el.type, id });
    }
  }
  for (const [id, el] of Object.entries(elements)) {
    const children = el.children?.filter((c) => Object.hasOwn(elements, c));
    if (children) elements[id] = { ...el, children };
  }
  return {
    blockedComponents,
    spec: Object.hasOwn(elements, 'root')
      ? sanitizeLiveBlockSpec(
          { elements, root: 'root', state, title: 'Launch quote' },
          { allowedComponents: ALLOWED_COMPONENTS }
        )
      : null,
  };
};

const row = (children: string[], props?: Rec): LiveBlockUIElement => ({
  children,
  props: { align: 'center', direction: 'horizontal', gap: 'sm', ...props },
  type: 'Stack',
});
const tierButton = (tier: 'Business' | 'Pro'): LiveBlockUIElement => ({
  on: {
    press: {
      action: 'setState',
      params: { statePath: '/quote/tier', value: tier },
    },
  },
  props: {
    label: `${tier} $${TIER_PRICES[tier]}`,
    size: 'sm',
    variant: {
      $cond: { $state: '/quote/tier', eq: tier },
      $else: 'outline',
      $then: 'secondary',
    },
  },
  type: 'Button',
});
const seatButton = (label: string, delta: number): LiveBlockUIElement => ({
  on: {
    press: {
      action: 'stepState',
      params: { delta, max: MAX_SEATS, min: 1, statePath: '/quote/seats' },
    },
  },
  props: { label, size: 'icon', variant: 'outline' },
  type: 'Button',
});
const QUOTE_TOTAL = {
  $computed: 'pricingTotal',
  args: {
    billing: {
      $cond: { $state: '/quote/annual' },
      $else: 'monthly',
      $then: 'annual',
    },
    seats: { $state: '/quote/seats' },
    selectedTier: { $state: '/quote/tier' },
    tiers: Object.entries(TIER_PRICES).map(([id, monthlyPrice]) => ({
      id,
      monthlyPrice,
    })),
  },
};
// Two rows keep the phone sheet short; each wraps where the card is narrower.
const QUOTE_ELEMENTS: Elements = {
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
      value: { $computed: 'formatCurrency', args: { amount: QUOTE_TOTAL } },
    },
    type: 'Metric',
  },
  plan: row(['tiers', 'seats'], { gap: 'md', justify: 'between', wrap: true }),
  root: {
    children: ['plan', 'total'],
    props: { direction: 'vertical', gap: 'md' },
    type: 'Stack',
  },
  seats: row(['seats-minus', 'seats-label', 'seats-plus']),
  'seats-label': {
    props: { content: { $template: `\${/quote/seats} seats` } },
    type: 'Text',
  },
  'seats-minus': seatButton('-', -1),
  'seats-plus': seatButton('+', 1),
  'tier-business': tierButton('Business'),
  'tier-pro': tierButton('Pro'),
  tiers: row(['tier-pro', 'tier-business']),
  total: row(['annual', 'metric-monthly'], {
    gap: 'md',
    justify: 'between',
    wrap: true,
  }),
};

export const createLaunchReadinessAgUiStream = (
  state = DEFAULT_AG_UI_STATE
): AgUiEvent[] => [
  { elements: QUOTE_ELEMENTS, type: 'CUSTOM' },
  { snapshot: state, type: 'STATE_SNAPSHOT' },
];

export const reduceAgUiEvent = (
  replay: AgUiReplay,
  event: AgUiEvent
): AgUiReplay => {
  const block = (path: string, reason: string): AgUiReplay => ({
    ...replay,
    blocked: [...replay.blocked, { path, reason }],
  });
  if (event.type === 'STATE_DELTA') {
    const result = applyAgUiStateDelta(replay.state, event.delta);
    return result.ok
      ? { ...replay, state: result.state }
      : block(result.path, result.reason);
  }
  if (event.type === 'STATE_SNAPSHOT') {
    const quote = launchQuoteSchema.safeParse(event.snapshot.quote).data;
    if (!quote) return block('/', 'Invalid state snapshot');
    const state = { quote };
    return { ...replay, ...compileA2UiSurface(replay.elements, state), state };
  }
  const elements = Object.assign(
    Object.create(null) as Elements,
    replay.elements
  );
  for (const [id, el] of Object.entries(event.elements)) {
    if (id && !PROTOTYPE_KEYS.has(id)) elements[id] = el;
  }
  return { ...replay, ...compileA2UiSurface(elements, replay.state), elements };
};

export const replayAgUiStream = (
  events: readonly AgUiEvent[],
  initial = EMPTY_AG_UI_REPLAY
) => events.reduce(reduceAgUiEvent, initial);
