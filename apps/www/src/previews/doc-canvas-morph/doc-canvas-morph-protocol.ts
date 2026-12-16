import type { LiveBlockSpec } from '@/registry/components/editor/live-block-schema';

/** AG-UI 1.0 events the morph surface streams and replays. */
export type AgUiEvent =
  | Readonly<{ code?: string; message: string; type: 'RUN_ERROR' }>
  | Readonly<{ delta: readonly JsonPatchOperation[]; type: 'STATE_DELTA' }>
  | Readonly<{ delta: string; toolCallId: string; type: 'TOOL_CALL_ARGS' }>
  | Readonly<{ name: 'a2ui'; type: 'CUSTOM'; value: A2UiMessage }>
  | Readonly<{ runId: string; threadId: string; type: 'RUN_FINISHED' }>
  | Readonly<{ runId: string; threadId: string; type: 'RUN_STARTED' }>
  | Readonly<{ snapshot: AgUiLaunchState; type: 'STATE_SNAPSHOT' }>
  | Readonly<{ toolCallId: string; type: 'TOOL_CALL_END' }>
  | Readonly<{
      toolCallId: string;
      toolCallName: string;
      type: 'TOOL_CALL_START';
    }>;

export type AgUiEventType = AgUiEvent['type'];

/** One RFC 6902 operation. `move` and `copy` are outside the agent wire. */
export type JsonPatchOperation =
  | Readonly<{ op: 'add' | 'replace' | 'test'; path: string; value: unknown }>
  | Readonly<{ op: 'remove'; path: string }>;

/** Shared agent state the surface edits through `STATE_DELTA`. */
export type AgUiLaunchState = Readonly<{
  quote: LaunchQuoteState;
  readiness: Readonly<Record<string, boolean>>;
}>;

export type LaunchQuoteTier = 'Business' | 'Pro';

export type LaunchQuoteState = Readonly<{
  annual: boolean;
  monthlyTotal: number;
  readinessScore: number;
  seats: number;
  tier: LaunchQuoteTier;
  unitPrice: number;
}>;

export type A2UiFunctionName =
  | 'formatCurrency'
  | 'multiply'
  | 'pricingUnitPrice';

/** A2UI v1.0 property value: a literal, a data binding, a call, a template or a condition. */
export type A2UiValue =
  | boolean
  | number
  | string
  | Readonly<{ args: Readonly<Record<string, A2UiValue>>; call: string }>
  | Readonly<{ ifFalse: A2UiValue; ifTrue: A2UiValue; when: A2UiCondition }>
  | Readonly<{ path: string }>
  | Readonly<{ template: ReadonlyArray<Readonly<{ path: string }> | string> }>;

export type A2UiCondition = Readonly<{
  equals?: boolean | number | string;
  path: string;
}>;

export type A2UiAction =
  | Readonly<{
      delta: number;
      max: number;
      min: number;
      name: 'step';
      path: string;
    }>
  | Readonly<{ name: 'set'; path: string; value: boolean | number | string }>;

export type A2UiComponent = Readonly<{
  action?: A2UiAction;
  children?: readonly string[];
  component: string;
  id: string;
  props?: Readonly<Record<string, A2UiValue>>;
}>;

/** A2UI v1.0 server-to-client envelope. */
export type A2UiMessage = Readonly<{ version: 'v1.0' }> &
  (
    | Readonly<{
        createSurface: Readonly<{
          catalogId: string;
          surfaceId: string;
          title: string;
        }>;
      }>
    | Readonly<{ deleteSurface: Readonly<{ surfaceId: string }> }>
    | Readonly<{
        updateComponents: Readonly<{
          components: readonly A2UiComponent[];
          surfaceId: string;
        }>;
      }>
    | Readonly<{
        updateDataModel: Readonly<{
          path: string;
          surfaceId: string;
          value: unknown;
        }>;
      }>
  );

export type A2UiSurface = Readonly<{
  catalogId: string;
  components: Readonly<Record<string, A2UiComponent>>;
  dataModel: Readonly<Record<string, unknown>>;
  surfaceId: string;
  title: string;
}>;

export type AgUiPolicy = Readonly<{
  allowedComponents: ReadonlySet<string>;
  allowedFunctions: ReadonlySet<string>;
  allowedPathPrefixes: readonly string[];
  name: string;
}>;

export type AgUiDeltaResult =
  | Readonly<{ ok: false; path: string; reason: string }>
  | Readonly<{ ok: true; state: AgUiLaunchState }>;

export type A2UiBlockedComponent = Readonly<{
  component: string;
  id: string;
  reason: string;
}>;

export type A2UiCompileResult = Readonly<{
  blockedComponents: readonly A2UiBlockedComponent[];
  spec: LiveBlockSpec | null;
}>;

export const A2UI_SURFACE_ID = 'launch-quote';
export const A2UI_CATALOG_ID = 'plate.liveBlock/v1';

const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

/** The `policy.agentWire` preview: what an agent may render and write. */
export const AGENT_WIRE_POLICY: AgUiPolicy = {
  allowedComponents: new Set([
    'Badge',
    'Button',
    'Card',
    'Grid',
    'Heading',
    'Metric',
    'Separator',
    'Slider',
    'Stack',
    'Switch',
    'Text',
  ]),
  allowedFunctions: new Set(['formatCurrency', 'multiply', 'pricingUnitPrice']),
  allowedPathPrefixes: ['/quote/', '/readiness/'],
  name: 'policy.agentWire',
};

const TIER_PRICES: Readonly<Record<LaunchQuoteTier, number>> = {
  Business: 499,
  Pro: 149,
};

export const ANNUAL_DISCOUNT_PCT = 20;

export const DEFAULT_LAUNCH_QUOTE_STATE: LaunchQuoteState = {
  annual: false,
  monthlyTotal: 1788,
  readinessScore: 86,
  seats: 12,
  tier: 'Pro',
  unitPrice: 149,
};

export const DEFAULT_AG_UI_STATE: AgUiLaunchState = {
  quote: DEFAULT_LAUNCH_QUOTE_STATE,
  readiness: { signedWebhooks: true, stripeLive: true, taxIds: false },
};

const clampSeats = (seats: number) =>
  Math.max(1, Math.min(50, Math.round(Number.isFinite(seats) ? seats : 1)));

/**
 * Derive the per-seat price, monthly total and ARR from the inputs. Matches
 * the live block's `pricingUnitPrice`, so the doc widget and the board panel
 * agree to the dollar.
 */
export const computeLaunchQuoteMetrics = (state: LaunchQuoteState) => {
  const tier: LaunchQuoteTier = state.tier === 'Business' ? 'Business' : 'Pro';
  const seats = clampSeats(state.seats);
  const base = TIER_PRICES[tier];
  const unitPrice = state.annual
    ? Math.round((base * (100 - ANNUAL_DISCOUNT_PCT)) / 100)
    : base;
  const monthlyTotal = unitPrice * seats;

  return {
    annual: state.annual,
    arr: monthlyTotal * 12,
    monthlyTotal,
    readinessScore: state.readinessScore,
    seats,
    tier,
    unitPrice,
  };
};

const normalizeQuote = (quote: LaunchQuoteState): LaunchQuoteState => {
  const { arr: _arr, ...metrics } = computeLaunchQuoteMetrics(quote);

  return metrics;
};

export const formatUsd = (amount: number) =>
  `$${Math.round(amount).toLocaleString('en-US')}`;

const decodeSegment = (segment: string) =>
  segment.replaceAll('~1', '/').replaceAll('~0', '~');

/** Parse a JSON Pointer, or return null when it is malformed or touches a prototype key. */
export const parseJsonPointer = (path: string): readonly string[] | null => {
  if (!path.startsWith('/')) return null;

  const segments = path.slice(1).split('/').map(decodeSegment);

  if (
    segments.some(
      (segment) => segment === '' || FORBIDDEN_SEGMENTS.has(segment)
    )
  ) {
    return null;
  }

  return segments;
};

/** Check a pointer against the policy: well formed, no prototype keys, inside an allowed prefix. */
export const checkAgUiPath = (
  path: string,
  policy: AgUiPolicy = AGENT_WIRE_POLICY
): string | null => {
  if (!parseJsonPointer(path)) {
    return path
      .split('/')
      .some((segment) => FORBIDDEN_SEGMENTS.has(decodeSegment(segment)))
      ? 'Prototype key in path'
      : 'Malformed JSON Pointer';
  }
  if (!policy.allowedPathPrefixes.some((prefix) => path.startsWith(prefix))) {
    return `Path outside ${policy.allowedPathPrefixes.join(', ')}`;
  }

  return null;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isEqualValue = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((item, index) => isEqualValue(item, right[index]))
    );
  }
  if (isRecord(left) && isRecord(right)) {
    const keys = Object.keys(left);

    return (
      keys.length === Object.keys(right).length &&
      keys.every(
        (key) =>
          Object.hasOwn(right, key) && isEqualValue(left[key], right[key])
      )
    );
  }

  return false;
};

const readAt = (root: unknown, segments: readonly string[]): unknown => {
  let current = root;

  for (const segment of segments) {
    if (!isRecord(current) || !Object.hasOwn(current, segment)) {
      return undefined;
    }
    current = current[segment];
  }

  return current;
};

const writeAt = (
  root: Readonly<Record<string, unknown>>,
  segments: readonly string[],
  op: 'add' | 'remove' | 'replace',
  value: unknown
): Record<string, unknown> | null => {
  const [head, ...rest] = segments;
  const copy: Record<string, unknown> = { ...root };

  if (rest.length === 0) {
    const exists = Object.hasOwn(root, head);

    if (op !== 'add' && !exists) return null;
    if (op === 'remove') delete copy[head];
    else copy[head] = value;

    return copy;
  }

  const child = root[head];

  if (!isRecord(child)) return null;

  const next = writeAt(child, rest, op, value);

  if (!next) return null;
  copy[head] = next;

  return copy;
};

const isLaunchState = (value: unknown): value is AgUiLaunchState =>
  isRecord(value) &&
  isRecord(value.quote) &&
  typeof value.quote.annual === 'boolean' &&
  typeof value.quote.seats === 'number' &&
  (value.quote.tier === 'Pro' || value.quote.tier === 'Business') &&
  typeof value.quote.readinessScore === 'number' &&
  isRecord(value.readiness) &&
  Object.values(value.readiness).every((item) => typeof item === 'boolean');

/**
 * Apply an AG-UI `STATE_DELTA` under the policy. The delta applies whole or
 * not at all: one bad path, failed `test` or wrong value type rejects it.
 */
export const applyAgUiStateDelta = (
  state: AgUiLaunchState,
  delta: readonly JsonPatchOperation[],
  policy: AgUiPolicy = AGENT_WIRE_POLICY
): AgUiDeltaResult => {
  let next: Record<string, unknown> = { ...state };

  for (const operation of delta) {
    const refusal = checkAgUiPath(operation.path, policy);

    if (refusal) return { ok: false, path: operation.path, reason: refusal };

    const segments = parseJsonPointer(operation.path) ?? [];

    if (operation.op === 'test') {
      if (!isEqualValue(readAt(next, segments), operation.value)) {
        return { ok: false, path: operation.path, reason: 'Test failed' };
      }
      continue;
    }

    const written = writeAt(
      next,
      segments,
      operation.op,
      operation.op === 'remove' ? undefined : operation.value
    );

    if (!written) {
      return { ok: false, path: operation.path, reason: 'Path does not exist' };
    }
    next = written;
  }

  if (!isLaunchState(next)) {
    return {
      ok: false,
      path: delta[0]?.path ?? '/',
      reason: 'Value fails the state schema',
    };
  }

  return {
    ok: true,
    state: { quote: normalizeQuote(next.quote), readiness: next.readiness },
  };
};

/** Fold one A2UI message into the surface it targets. */
export const reduceA2UiSurface = (
  surface: A2UiSurface | null,
  message: A2UiMessage
): A2UiSurface | null => {
  if ('createSurface' in message) {
    return {
      catalogId: message.createSurface.catalogId,
      components: {},
      dataModel: {},
      surfaceId: message.createSurface.surfaceId,
      title: message.createSurface.title,
    };
  }
  if ('deleteSurface' in message) {
    return surface?.surfaceId === message.deleteSurface.surfaceId
      ? null
      : surface;
  }
  if (!surface) return null;
  if ('updateComponents' in message) {
    if (message.updateComponents.surfaceId !== surface.surfaceId) {
      return surface;
    }

    const components = { ...surface.components };

    for (const component of message.updateComponents.components) {
      components[component.id] = component;
    }

    return { ...surface, components };
  }
  if (message.updateDataModel.surfaceId !== surface.surfaceId) return surface;

  const segments = parseJsonPointer(message.updateDataModel.path);

  if (!segments || segments.length !== 1) return surface;

  return {
    ...surface,
    dataModel: {
      ...surface.dataModel,
      [segments[0]]: message.updateDataModel.value,
    },
  };
};

type CompiledValue =
  | boolean
  | number
  | string
  | Readonly<Record<string, unknown>>;

const compileCondition = (condition: A2UiCondition) =>
  condition.equals === undefined
    ? { $state: condition.path }
    : { $state: condition.path, eq: condition.equals };

/** Compile one A2UI value, or return null when it reaches outside the policy. */
const compileValue = (
  value: A2UiValue,
  policy: AgUiPolicy,
  bind: boolean
): CompiledValue | null => {
  if (typeof value !== 'object') return value;
  if ('path' in value) {
    if (checkAgUiPath(value.path, policy)) return null;

    return bind ? { $bindState: value.path } : { $state: value.path };
  }
  if ('template' in value) {
    let template = '';

    for (const part of value.template) {
      if (typeof part === 'string') template += part;
      else if (checkAgUiPath(part.path, policy)) return null;
      else template += `\${${part.path}}`;
    }

    return { $template: template };
  }
  if ('when' in value) {
    if (checkAgUiPath(value.when.path, policy)) return null;

    const ifTrue = compileValue(value.ifTrue, policy, false);
    const ifFalse = compileValue(value.ifFalse, policy, false);

    return ifTrue === null || ifFalse === null
      ? null
      : { $cond: compileCondition(value.when), $else: ifFalse, $then: ifTrue };
  }
  if (!policy.allowedFunctions.has(value.call)) return null;

  const args: Record<string, CompiledValue> = {};

  for (const [key, arg] of Object.entries(value.args)) {
    const compiled = compileValue(arg, policy, false);

    if (compiled === null) return null;
    args[key] = compiled;
  }

  return { $computed: value.call, args };
};

const BOUND_PROPS: Readonly<Record<string, string>> = {
  Slider: 'value',
  Switch: 'checked',
};

const compileAction = (action: A2UiAction, policy: AgUiPolicy) => {
  if (checkAgUiPath(action.path, policy)) return null;

  return action.name === 'set'
    ? {
        action: 'setState',
        params: { statePath: action.path, value: action.value },
      }
    : {
        action: 'stepState',
        params: {
          delta: action.delta,
          max: action.max,
          min: action.min,
          statePath: action.path,
        },
      };
};

/**
 * Compile an A2UI v1.0 surface into a Plate `LiveBlockSpec`. Components and
 * bindings outside the policy never reach the spec: they land in
 * `blockedComponents`, and their parents drop them.
 */
export const compileA2UiSurfaceToLiveBlockSpec = (
  surface: A2UiSurface | null,
  policy: AgUiPolicy = AGENT_WIRE_POLICY
): A2UiCompileResult => {
  if (!surface) return { blockedComponents: [], spec: null };

  const blocked: A2UiBlockedComponent[] = [];
  const elements: Record<string, LiveBlockSpec['elements'][string]> = {};
  const visiting = new Set<string>();

  const visit = (id: string): boolean => {
    if (elements[id]) return true;
    if (visiting.has(id) || FORBIDDEN_SEGMENTS.has(id)) return false;

    const component = surface.components[id];

    if (!component) return false;
    if (!policy.allowedComponents.has(component.component)) {
      blocked.push({
        component: component.component,
        id,
        reason: `${component.component} is not in ${policy.name}`,
      });

      return false;
    }

    visiting.add(id);

    const props: Record<string, CompiledValue> = {};

    for (const [key, value] of Object.entries(component.props ?? {})) {
      const compiled = compileValue(
        value,
        policy,
        BOUND_PROPS[component.component] === key
      );

      if (compiled === null) {
        blocked.push({
          component: component.component,
          id,
          reason: `${key} binds outside ${policy.name}`,
        });
        visiting.delete(id);

        return false;
      }
      props[key] = compiled;
    }

    const press = component.action
      ? compileAction(component.action, policy)
      : undefined;

    if (press === null) {
      blocked.push({
        component: component.component,
        id,
        reason: `Action writes outside ${policy.name}`,
      });
      visiting.delete(id);

      return false;
    }

    const children = (component.children ?? []).filter(visit);

    visiting.delete(id);
    elements[id] = {
      children,
      ...(press ? { on: { press } } : {}),
      props,
      type: component.component,
    };

    return true;
  };

  const hasRoot = visit('root');
  const state: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(surface.dataModel)) {
    if (
      !FORBIDDEN_SEGMENTS.has(key) &&
      policy.allowedPathPrefixes.includes(`/${key}/`)
    ) {
      state[key] = value;
    }
  }

  return {
    blockedComponents: blocked,
    spec: hasRoot
      ? {
          elements,
          root: 'root',
          state,
          subtitle: 'Streamed over AG-UI 1.0 as A2UI v1.0',
          title: surface.title,
        }
      : null,
  };
};

const tierButton = (tier: LaunchQuoteTier): A2UiComponent => ({
  action: { name: 'set', path: '/quote/tier', value: tier },
  component: 'Button',
  id: `tier-${tier.toLowerCase()}`,
  props: {
    active: {
      ifFalse: false,
      ifTrue: true,
      when: { equals: tier, path: '/quote/tier' },
    },
    label: `${tier} $${TIER_PRICES[tier]}`,
    size: 'sm',
    variant: {
      ifFalse: 'outline',
      ifTrue: 'default',
      when: { equals: tier, path: '/quote/tier' },
    },
  },
});

const seatStep = (
  id: string,
  label: '+' | '-',
  delta: number
): A2UiComponent => ({
  action: { delta, max: 50, min: 1, name: 'step', path: '/quote/seats' },
  component: 'Button',
  id,
  props: { label, size: 'icon', variant: 'outline' },
});

const unitPriceCall: A2UiValue = {
  args: {
    annualDiscountPct: ANNUAL_DISCOUNT_PCT,
    billing: {
      ifFalse: 'monthly',
      ifTrue: 'annual',
      when: { path: '/quote/annual' },
    },
    monthlyPrice: {
      ifFalse: TIER_PRICES.Pro,
      ifTrue: TIER_PRICES.Business,
      when: { equals: 'Business', path: '/quote/tier' },
    },
  },
  call: 'pricingUnitPrice',
};

const monthlyTotalCall: A2UiValue = {
  args: { a: { path: '/quote/seats' }, b: unitPriceCall },
  call: 'multiply',
};

/** The launch quote surface, in the order the agent streams it. */
export const LAUNCH_QUOTE_COMPONENTS: ReadonlyArray<readonly A2UiComponent[]> =
  [
    [
      {
        children: [
          'heading',
          'tiers',
          'seats',
          'annual',
          'divider',
          'metrics',
          'readiness',
        ],
        component: 'Stack',
        id: 'root',
        props: { direction: 'vertical', gap: 'md' },
      },
      {
        component: 'Heading',
        id: 'heading',
        props: { level: 'h4', text: 'Checkout v2 launch quote' },
      },
      {
        children: ['tier-pro', 'tier-business'],
        component: 'Stack',
        id: 'tiers',
        props: { direction: 'horizontal', gap: 'sm', wrap: true },
      },
      tierButton('Pro'),
      tierButton('Business'),
    ],
    [
      {
        children: ['seats-minus', 'seats-label', 'seats-plus'],
        component: 'Stack',
        id: 'seats',
        props: { align: 'center', direction: 'horizontal', gap: 'sm' },
      },
      seatStep('seats-minus', '-', -1),
      {
        component: 'Text',
        id: 'seats-label',
        props: {
          content: { template: [{ path: '/quote/seats' }, ' seats'] },
          tone: 'strong',
        },
      },
      seatStep('seats-plus', '+', 1),
      {
        component: 'Switch',
        id: 'annual',
        props: {
          checked: { path: '/quote/annual' },
          label: 'Annual billing -20%',
        },
      },
      { component: 'Separator', id: 'divider', props: {} },
    ],
    [
      {
        children: ['metric-monthly', 'metric-arr'],
        component: 'Grid',
        id: 'metrics',
        props: { columns: 2, gap: 'sm' },
      },
      {
        component: 'Metric',
        id: 'metric-monthly',
        props: {
          caption: 'per month',
          label: 'Quote',
          value: { args: { amount: monthlyTotalCall }, call: 'formatCurrency' },
        },
      },
      {
        component: 'Metric',
        id: 'metric-arr',
        props: {
          caption: 'annual run rate',
          label: 'ARR',
          value: {
            args: {
              amount: {
                args: { a: monthlyTotalCall, b: 12 },
                call: 'multiply',
              },
            },
            call: 'formatCurrency',
          },
        },
      },
      {
        component: 'Badge',
        id: 'readiness',
        props: {
          label: {
            template: [
              'Launch readiness ',
              { path: '/quote/readinessScore' },
              '%',
            ],
          },
          variant: 'secondary',
        },
      },
    ],
  ];

const a2ui = (message: A2UiMessage): AgUiEvent => ({
  name: 'a2ui',
  type: 'CUSTOM',
  value: message,
});

const RUN = { runId: 'run-launch-quote', threadId: 'checkout-v2-spec' };

/** The agent's AG-UI 1.0 run that streams the launch quote as an A2UI surface. */
export const createLaunchReadinessAgUiStream = (
  state: AgUiLaunchState = DEFAULT_AG_UI_STATE
): readonly AgUiEvent[] => [
  { ...RUN, type: 'RUN_STARTED' },
  {
    toolCallId: 'call-quote',
    toolCallName: 'render_launch_quote',
    type: 'TOOL_CALL_START',
  },
  {
    delta: 'surface: launch-quote, tiers: Pro, Business',
    toolCallId: 'call-quote',
    type: 'TOOL_CALL_ARGS',
  },
  { toolCallId: 'call-quote', type: 'TOOL_CALL_END' },
  a2ui({
    createSurface: {
      catalogId: A2UI_CATALOG_ID,
      surfaceId: A2UI_SURFACE_ID,
      title: 'Launch quote',
    },
    version: 'v1.0',
  }),
  ...LAUNCH_QUOTE_COMPONENTS.map((components) =>
    a2ui({
      updateComponents: { components, surfaceId: A2UI_SURFACE_ID },
      version: 'v1.0',
    })
  ),
  a2ui({
    updateDataModel: {
      path: '/quote',
      surfaceId: A2UI_SURFACE_ID,
      value: state.quote,
    },
    version: 'v1.0',
  }),
  { snapshot: state, type: 'STATE_SNAPSHOT' },
  { ...RUN, type: 'RUN_FINISHED' },
];

/** A delta an agent might send to escape the wire; the policy must refuse it. */
export const createBlockedPolicyProbeEvent = (): AgUiEvent => ({
  delta: [{ op: 'add', path: '/__proto__/isAdmin', value: true }],
  type: 'STATE_DELTA',
});

export type AgUiReplay = Readonly<{
  blocked: ReadonlyArray<Readonly<{ path: string; reason: string }>>;
  finished: boolean;
  state: AgUiLaunchState;
  surface: A2UiSurface | null;
}>;

export const EMPTY_AG_UI_REPLAY: AgUiReplay = {
  blocked: [],
  finished: false,
  state: DEFAULT_AG_UI_STATE,
  surface: null,
};

/** Fold one AG-UI event into the replay: surface, shared state and refusals. */
export const reduceAgUiEvent = (
  replay: AgUiReplay,
  event: AgUiEvent
): AgUiReplay => {
  switch (event.type) {
    case 'CUSTOM': {
      return {
        ...replay,
        surface: reduceA2UiSurface(replay.surface, event.value),
      };
    }
    case 'RUN_FINISHED': {
      return { ...replay, finished: true };
    }
    case 'RUN_STARTED': {
      return { ...replay, finished: false };
    }
    case 'STATE_DELTA': {
      const result = applyAgUiStateDelta(replay.state, event.delta);

      return result.ok
        ? { ...replay, state: result.state }
        : {
            ...replay,
            blocked: [
              ...replay.blocked,
              { path: result.path, reason: result.reason },
            ],
          };
    }
    case 'STATE_SNAPSHOT': {
      return isLaunchState(event.snapshot)
        ? {
            ...replay,
            state: {
              ...event.snapshot,
              quote: normalizeQuote(event.snapshot.quote),
            },
          }
        : replay;
    }
    default: {
      return replay;
    }
  }
};

export const replayAgUiStream = (
  events: readonly AgUiEvent[],
  initial: AgUiReplay = EMPTY_AG_UI_REPLAY
): AgUiReplay => events.reduce(reduceAgUiEvent, initial);

/** Short label for a wire row, such as `CUSTOM · a2ui.updateComponents`. */
export const describeAgUiEvent = (event: AgUiEvent): string => {
  if (event.type === 'CUSTOM') {
    const kind =
      Object.keys(event.value).find((key) => key !== 'version') ?? 'message';

    return `CUSTOM · a2ui.${kind}`;
  }
  if (event.type === 'STATE_DELTA') {
    return `STATE_DELTA · ${event.delta.map((operation) => operation.path).join(', ')}`;
  }
  if (event.type === 'TOOL_CALL_START') {
    return `TOOL_CALL_START · ${event.toolCallName}`;
  }

  return event.type;
};
