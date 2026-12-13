import {
  applySpecPatch,
  type ComputedFunction,
  defineCatalog,
  defineSchema,
  evaluateVisibility,
  getByPath,
  type JsonPatch,
  resolveElementProps,
  type Spec,
  type StateModel,
  type UIElement,
} from '@json-render/core';
import {
  definePlugin,
  defineRecordSet,
  type Editor,
  type Element,
  type Path,
  property,
} from 'platejs';
import type { EditorBlockToolAdapter, EditorBlockToolSchema } from 'platejs/ai';
import {
  type ChartBucket,
  type ChartProjection,
  type DecimalValue,
  type DocumentWorkbookExtraction,
  evaluateWorkbook,
  formatFormulaScalar,
  formatScaledDecimal,
  isDecimalValue,
  type LedgerTableNodeLike,
  parseDecimalToScaled,
  scalarToScaled,
  type WorkbookEvaluation,
} from 'platejs/database/records';
import {
  type ExplainerWorkbookCellSnapshot,
  type ExplainerWorkbookRowSnapshot,
  type ExplainerWorkbookSheetSnapshot,
  type ExplainerWorkbookSnapshot,
  interpolateExplainerLatex,
  type LiveBlockExplainerBinding,
  type ResolvedExplainerChartPoint,
  sanitizeExplainerBindings,
  validateExplainerDiagramSource,
} from 'platejs/explainer';
import { z } from 'zod';

export type {
  ExplainerWorkbookSnapshot,
  LiveBlockExplainerBinding,
  ResolvedExplainerChartPoint,
} from 'platejs/explainer';
export {
  applyRecordsStatusToMermaid,
  computeSensitivityMatrix,
  deriveBoardExplainerShapeId,
  diffExplainerRecordMutations,
  formatStepValue,
  interpolateExplainerLatex,
  parseMermaidFlowchart,
  renderMermaidFlowchartSvg,
  resolveExplainerRecordBindings,
  sanitizeExplainerBindings,
  sanitizeExplainerSvg,
  serializeMermaidFlowchart,
  svgToSafeDataUrl,
  syncBoardGraphToMermaid,
  syncMermaidToBoardGraph,
  validateExplainerDiagramSource,
} from 'platejs/explainer';

export const LIVE_BLOCK_TYPE = 'liveBlock' as const;
export const LIVE_BLOCK_DOC_STATE_SET_NAME = 'liveBlockStateDoc' as const;
export const LIVE_BLOCK_SESSION_STATE_SET_NAME =
  'liveBlockStateSession' as const;

export const MAX_LIVE_BLOCK_BYTES = 64 * 1024;
export const MAX_LIVE_BLOCK_DEPTH = 12;
export const MAX_LIVE_BLOCK_NODES = 120;
export const MAX_LIVE_BLOCK_REPEAT_ITEMS = 50;
export const MAX_LIVE_BLOCK_ARRAY_INDEX = 100;

export type LiveBlockStateMode = 'document' | 'local';
export type LiveBlockUrlRole = 'action' | 'image' | 'media' | 'navigation';

export type LiveBlockSpec = Spec &
  Readonly<{
    subtitle?: string;
    title?: string;
  }>;

export type LiveBlockElement = Element &
  Readonly<{
    bindings?: readonly LiveBlockExplainerBinding[];
    spec: LiveBlockSpec;
    stateMode?: LiveBlockStateMode;
    stateVersion?: number;
    title?: string;
    type: typeof LIVE_BLOCK_TYPE;
  }>;

export const liveBlockDocStateSet = defineRecordSet(
  LIVE_BLOCK_DOC_STATE_SET_NAME,
  {
    mutable: true,
    scope: 'document',
    unknownFields: 'preserve',
  }
);

export const liveBlockSessionStateSet = defineRecordSet(
  LIVE_BLOCK_SESSION_STATE_SET_NAME,
  {
    mutable: true,
    scope: 'session',
    unknownFields: 'preserve',
  }
);

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const FORBIDDEN_ACTIONS = new Set([
  'eval',
  'exec',
  'navigate',
  'openUrl',
  'script',
]);
const ALLOWED_PATCH_OPS = new Set(['add', 'remove', 'replace']);
const NAVIGATION_DISALLOWED_SCHEMES = new Set(
  ['blob', 'data', 'filesystem', 'javascript', 'vbscript'].map(
    (scheme) => `${scheme}:`
  )
);
const NAVIGATION_ALLOWED_SCHEMES = new Set(['http:', 'https:', 'mailto:']);
const MEDIA_ALLOWED_SCHEMES = new Set(['blob:', 'http:', 'https:']);
const RASTER_DATA_IMAGE_RE =
  /^data:image\/(?:avif|bmp|gif|jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/i;
const hasControlChar = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
};
const LONE_SURROGATE_RE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const SCHEME_PREFIX_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*:)/;
const CANONICAL_INDEX_RE = /^(?:0|[1-9]\d*)$/;

const URL_SINK_ROLES: Readonly<Record<string, LiveBlockUrlRole>> =
  Object.assign(Object.create(null), {
    action: 'action',
    formAction: 'action',
    href: 'navigation',
    poster: 'image',
    src: 'image',
  });

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const decodeJsonPointerSegment = (segment: string): string =>
  segment.replaceAll('~1', '/').replaceAll('~0', '~');

/**
 * Validate and normalize a JSON Pointer state path before touching any state
 * object or `immutableSetByPath`. Blocks prototype keys and sparse array DoS.
 */
export const sanitizeStatePath = (rawPath: unknown): string | null => {
  if (typeof rawPath !== 'string' || rawPath.length === 0) return null;

  const normalized = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
  if (normalized === '/' || normalized.includes('\\')) return null;

  const rawSegments = normalized.slice(1).split('/');
  if (rawSegments.length === 0 || rawSegments.length > MAX_LIVE_BLOCK_DEPTH) {
    return null;
  }

  for (const rawSegment of rawSegments) {
    if (rawSegment.length === 0) return null;
    const segment = decodeJsonPointerSegment(rawSegment);

    if (segment.length === 0 || FORBIDDEN_KEYS.has(segment)) return null;
    if (segment.startsWith('$')) return null;

    if (/^-?\d+$/.test(segment)) {
      if (!CANONICAL_INDEX_RE.test(segment)) return null;
      const numeric = Number(segment);

      if (
        !Number.isSafeInteger(numeric) ||
        numeric < 0 ||
        numeric > MAX_LIVE_BLOCK_ARRAY_INDEX
      ) {
        return null;
      }
    }
  }

  return normalized;
};

/**
 * Strict URL allowlist aligned with Plate's `urlPolicy.ts` semantics. Must be
 * called after expression resolution (`$state`, `$template`, `$cond`) at every
 * URL sink (`href`, `src`, `poster`, `action`, `formAction`).
 */
export const isSafeLiveBlockUrl = (
  value: unknown,
  role: LiveBlockUrlRole = 'navigation',
  options?: Readonly<{ allowRemoteMediaUrl?: (url: string) => boolean }>
): boolean => {
  if (typeof value !== 'string') return false;

  const trimmed = value.replace(/^ +| +$/g, '');
  if (trimmed.length === 0) return false;
  if (
    hasControlChar(trimmed) ||
    trimmed.includes('\\') ||
    LONE_SURROGATE_RE.test(trimmed) ||
    trimmed.startsWith('//')
  ) {
    return false;
  }

  const schemeMatch = SCHEME_PREFIX_RE.exec(trimmed);

  if (!schemeMatch) {
    if (role === 'action') return trimmed.startsWith('/');
    return true;
  }

  const scheme = (schemeMatch[1] ?? '').toLowerCase();

  if (role === 'navigation') {
    if (NAVIGATION_DISALLOWED_SCHEMES.has(scheme)) return false;
    if (!NAVIGATION_ALLOWED_SCHEMES.has(scheme)) return false;
    return URL.canParse(trimmed);
  }

  if (role === 'image' && scheme === 'data:') {
    return RASTER_DATA_IMAGE_RE.test(trimmed);
  }

  if (role === 'action') {
    if (scheme !== 'http:' && scheme !== 'https:') return false;
  } else if (!MEDIA_ALLOWED_SCHEMES.has(scheme)) {
    return false;
  }

  if (!URL.canParse(trimmed)) {
    return false;
  }

  if (
    (scheme === 'http:' || scheme === 'https:') &&
    options?.allowRemoteMediaUrl &&
    !options.allowRemoteMediaUrl(trimmed)
  ) {
    return false;
  }

  return true;
};

const toNumber = (value: unknown, fallback = 0): number => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
};

/** Allowlisted `$computed` functions stored on a null-prototype map. */
export const LIVE_BLOCK_COMPUTED_FUNCTIONS: Record<string, ComputedFunction> =
  Object.assign(Object.create(null) as Record<string, ComputedFunction>, {
    add: (args: Record<string, unknown>) => toNumber(args.a) + toNumber(args.b),
    countMatching: (args: Record<string, unknown>) => {
      const items = Array.isArray(args.items) ? args.items : [];
      const field = typeof args.field === 'string' ? args.field : 'status';
      const expected = args.equals;
      let count = 0;

      for (const item of items) {
        if (isPlainRecord(item) && item[field] === expected) {
          count += 1;
        }
      }

      return count;
    },
    eq: (args: Record<string, unknown>) => args.a === args.b,
    formatCurrency: (args: Record<string, unknown>) => {
      const amount = Math.round(toNumber(args.amount));
      const currency =
        typeof args.currency === 'string' && args.currency.length === 3
          ? args.currency.toUpperCase()
          : 'USD';
      const symbol = currency === 'EUR' ? '€' : currency === 'GBP' ? '£' : '$';

      return `${symbol}${amount.toLocaleString('en-US')}`;
    },
    multiply: (args: Record<string, unknown>) =>
      toNumber(args.a) * toNumber(args.b),
    neq: (args: Record<string, unknown>) => args.a !== args.b,
    percent: (args: Record<string, unknown>) => {
      const total = toNumber(args.total);
      if (total <= 0) return 0;
      const part = toNumber(args.part);

      return Math.max(0, Math.min(100, Math.round((part / total) * 100)));
    },
    pricingTotal: (args: Record<string, unknown>) => {
      const tiers = Array.isArray(args.tiers) ? args.tiers : [];
      const selectedTier =
        typeof args.selectedTier === 'string' ? args.selectedTier : '';
      const billing = args.billing === 'annual' ? 'annual' : 'monthly';
      const seats = Math.max(
        1,
        Math.min(999, Math.round(toNumber(args.seats, 1)))
      );
      const discount = Math.max(
        0,
        Math.min(90, Math.round(toNumber(args.annualDiscountPct, 20)))
      );
      const tier =
        tiers.find((item) => isPlainRecord(item) && item.id === selectedTier) ??
        tiers[0];
      const base = isPlainRecord(tier) ? toNumber(tier.monthlyPrice, 0) : 0;
      const unitPrice =
        billing === 'annual'
          ? Math.round((base * (100 - discount)) / 100)
          : base;

      return unitPrice * seats;
    },
    pricingUnitPrice: (args: Record<string, unknown>) => {
      const base = toNumber(args.monthlyPrice, 0);
      const billing = args.billing === 'annual' ? 'annual' : 'monthly';
      const discount = Math.max(
        0,
        Math.min(90, Math.round(toNumber(args.annualDiscountPct, 20)))
      );

      return billing === 'annual'
        ? Math.round((base * (100 - discount)) / 100)
        : base;
    },
    sub: (args: Record<string, unknown>) => toNumber(args.a) - toNumber(args.b),
  });

/**
 * Core-only `@json-render/core` schema definition (zero `@json-render/react`
 * import so RSC `LiveBlockStatic` shares the exact catalog contract).
 */
export const liveBlockSchema = defineSchema((s) => ({
  catalog: s.object({
    actions: s.map({
      description: s.string(),
      params: s.zod(),
    }),
    components: s.map({
      description: s.string(),
      example: s.any(),
      props: s.zod(),
      slots: s.array(s.string()),
    }),
  }),
  spec: s.object({
    elements: s.record(
      s.object({
        children: s.array(s.string()),
        props: s.propsOf('catalog.components'),
        repeat: { ...s.any(), ...s.optional() },
        type: s.ref('catalog.components'),
        visible: { ...s.any(), ...s.optional() },
      })
    ),
    root: s.string(),
  }),
}));

export const liveBlockCatalog = defineCatalog(liveBlockSchema, {
  actions: {
    cycleState: {
      description:
        'Cycle a state value at statePath through an explicit ordered values list.',
      params: z.object({
        statePath: z.string(),
        values: z.array(z.union([z.boolean(), z.number(), z.string()])).min(1),
      }),
    },
    pushState: {
      description: 'Append an item to a bounded array at statePath.',
      params: z.object({
        clearStatePath: z.string().optional(),
        statePath: z.string(),
        value: z.unknown(),
      }),
    },
    removeState: {
      description: 'Remove an item by index from an array at statePath.',
      params: z.object({
        index: z.number().int().min(0),
        statePath: z.string(),
      }),
    },
    setState: {
      description: 'Write a single value to statePath.',
      params: z.object({
        statePath: z.string(),
        value: z.unknown(),
      }),
    },
    stepState: {
      description:
        'Increment or decrement a numeric statePath within [min, max].',
      params: z.object({
        delta: z.number(),
        max: z.number().optional(),
        min: z.number().optional(),
        statePath: z.string(),
      }),
    },
  },
  components: {
    Badge: {
      description: 'Compact status or category pill.',
      props: z.object({
        label: z.string(),
        variant: z
          .enum(['default', 'destructive', 'outline', 'secondary'])
          .optional(),
      }),
      slots: [],
    },
    Button: {
      description: 'Interactive action button.',
      props: z.object({
        active: z.boolean().optional(),
        disabled: z.boolean().optional(),
        label: z.string(),
        size: z.enum(['default', 'icon', 'lg', 'sm']).optional(),
        variant: z
          .enum(['default', 'destructive', 'ghost', 'outline', 'secondary'])
          .optional(),
      }),
      slots: [],
    },
    Card: {
      description:
        'Bordered container card with optional title and description.',
      props: z.object({
        active: z.boolean().optional(),
        description: z.string().optional(),
        highlighted: z.boolean().optional(),
        title: z.string().optional(),
      }),
      slots: ['default'],
    },
    CardContent: {
      description: 'Inner body region of a Card.',
      props: z.object({}),
      slots: ['default'],
    },
    CardFooter: {
      description: 'Footer action row of a Card.',
      props: z.object({}),
      slots: ['default'],
    },
    CardHeader: {
      description: 'Header region of a Card.',
      props: z.object({
        description: z.string().optional(),
        title: z.string().optional(),
      }),
      slots: ['default'],
    },
    Chart: {
      description:
        'Live SVG chart (bar, line, pie, area) bound to numeric series data.',
      props: z.object({
        chartType: z.enum(['area', 'bar', 'line', 'pie']).optional(),
        data: z.array(
          z.object({
            display: z.string().optional(),
            label: z.string(),
            value: z.number(),
          })
        ),
        format: z.enum(['currency', 'number']).optional(),
        height: z.number().int().min(120).max(520).optional(),
        highlightLabel: z.string().optional(),
        title: z.string().optional(),
      }),
      slots: [],
    },
    Diagram: {
      description:
        'Sanitized step-through Mermaid flowchart or SVG diagram with optional Board sync and Records status tones.',
      props: z.object({
        activeStep: z.number().int().min(0).max(64).optional(),
        boardId: z.string().optional(),
        height: z.number().int().min(140).max(640).optional(),
        nodeStatuses: z.record(z.string(), z.unknown()).optional(),
        source: z.string(),
        title: z.string().optional(),
      }),
      slots: [],
    },
    Formula: {
      description:
        'Reactive KaTeX formula with safe scalar parameter interpolation (trust: false).',
      props: z.object({
        displayMode: z.boolean().optional(),
        label: z.string().optional(),
        latex: z.string(),
        params: z.record(z.string(), z.unknown()).optional(),
      }),
      slots: [],
    },
    Grid: {
      description: 'Responsive CSS grid layout container.',
      props: z.object({
        columns: z.number().int().min(1).max(4).optional(),
        gap: z.enum(['lg', 'md', 'sm']).optional(),
      }),
      slots: ['default'],
    },
    Heading: {
      description: 'Section heading text.',
      props: z.object({
        level: z.enum(['h2', 'h3', 'h4']).optional(),
        text: z.string(),
      }),
      slots: [],
    },
    Image: {
      description: 'Sanitized image with allowlisted src URL.',
      props: z.object({
        alt: z.string().optional(),
        src: z.string(),
      }),
      slots: [],
    },
    Input: {
      description: 'Text or numeric input bound via $bindState.',
      props: z.object({
        label: z.string().optional(),
        placeholder: z.string().optional(),
        type: z.enum(['email', 'number', 'text']).optional(),
        value: z.union([z.number(), z.string()]).optional(),
      }),
      slots: [],
    },
    Link: {
      description: 'Sanitized external or relative navigation link.',
      props: z.object({
        href: z.string(),
        label: z.string(),
      }),
      slots: [],
    },
    Metric: {
      description: 'Highlighted numeric KPI readout with optional caption.',
      props: z.object({
        caption: z.string().optional(),
        label: z.string().optional(),
        value: z.union([z.number(), z.string()]),
      }),
      slots: [],
    },
    Progress: {
      description: 'Horizontal progress meter (0 to 100).',
      props: z.object({
        label: z.string().optional(),
        value: z.number().min(0).max(100),
      }),
      slots: [],
    },
    Separator: {
      description: 'Horizontal visual divider.',
      props: z.object({}),
      slots: [],
    },
    Slider: {
      description:
        'Numeric range slider bound via $bindState (and optional $record writable cell binding).',
      props: z.object({
        label: z.string().optional(),
        max: z.number(),
        min: z.number(),
        step: z.number().positive().optional(),
        unit: z.string().optional(),
        value: z.number().optional(),
      }),
      slots: [],
    },
    Stack: {
      description: 'Horizontal or vertical flex layout stack.',
      props: z.object({
        align: z
          .enum(['baseline', 'center', 'end', 'start', 'stretch'])
          .optional(),
        direction: z.enum(['horizontal', 'vertical']).optional(),
        gap: z.enum(['lg', 'md', 'sm', 'xs']).optional(),
        justify: z.enum(['between', 'center', 'end', 'start']).optional(),
        wrap: z.boolean().optional(),
      }),
      slots: ['default'],
    },
    Switch: {
      description: 'Boolean toggle switch bound via $bindState or setState.',
      props: z.object({
        checked: z.boolean().optional(),
        label: z.string().optional(),
      }),
      slots: [],
    },
    Table: {
      description: 'Structured tabular data display.',
      props: z.object({
        columns: z.array(
          z.object({
            key: z.string(),
            label: z.string(),
          })
        ),
        rows: z.array(z.record(z.string(), z.unknown())),
      }),
      slots: [],
    },
    Tabs: {
      description: 'Segmented tab selector writing the selected tab value.',
      props: z.object({
        options: z.array(
          z.object({
            label: z.string(),
            value: z.string(),
          })
        ),
        value: z.string().optional(),
      }),
      slots: [],
    },
    Text: {
      description: 'Body or muted caption text.',
      props: z.object({
        content: z.string(),
        tone: z.enum(['default', 'muted', 'strong']).optional(),
      }),
      slots: [],
    },
  },
});

export const LIVE_BLOCK_COMPONENT_NAMES: ReadonlySet<string> = new Set(
  Object.keys(liveBlockCatalog.data.components)
);

const hasForbiddenKeyDeep = (
  value: unknown,
  seen: Set<object>,
  depth: number
): boolean => {
  if (!value || typeof value !== 'object') return false;
  if (depth > 32 || seen.has(value)) return true;
  seen.add(value);

  if (Array.isArray(value)) {
    for (const item of value) {
      if (hasForbiddenKeyDeep(item, seen, depth + 1)) {
        seen.delete(value);
        return true;
      }
    }
    seen.delete(value);
    return false;
  }

  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      seen.delete(value);
      return true;
    }
    if (
      hasForbiddenKeyDeep(
        (value as Record<string, unknown>)[key],
        seen,
        depth + 1
      )
    ) {
      seen.delete(value);
      return true;
    }
  }

  seen.delete(value);
  return false;
};

const cloneSanitizedValue = (value: unknown, depth = 0): unknown => {
  if (depth > 24) return undefined;
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 0;
    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_LIVE_BLOCK_ARRAY_INDEX + 1)
      .map((item) => cloneSanitizedValue(item, depth + 1))
      .filter((item) => item !== undefined);
  }
  if (!isPlainRecord(value)) return undefined;

  const out: Record<string, unknown> = {};

  for (const [key, entry] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    // Strip regex pattern validation checks in V1 to prevent ReDoS.
    if (key === 'pattern') continue;
    const cleaned = cloneSanitizedValue(entry, depth + 1);

    if (cleaned !== undefined) {
      out[key] = cleaned;
    }
  }

  return out;
};

const sanitizeActionBinding = (
  rawBinding: unknown
): Record<string, unknown> | null => {
  if (!isPlainRecord(rawBinding)) return null;
  if (typeof rawBinding.action !== 'string' || rawBinding.action.length === 0) {
    return null;
  }
  if (FORBIDDEN_ACTIONS.has(rawBinding.action)) return null;

  const params = isPlainRecord(rawBinding.params)
    ? (cloneSanitizedValue(rawBinding.params) as Record<string, unknown>)
    : undefined;

  if (
    params &&
    typeof params.statePath === 'string' &&
    sanitizeStatePath(params.statePath) === null
  ) {
    return null;
  }
  if (
    params &&
    typeof params.clearStatePath === 'string' &&
    sanitizeStatePath(params.clearStatePath) === null
  ) {
    return null;
  }

  // Strip onSuccess.navigate / navigate side effects in V1.
  return {
    action: rawBinding.action,
    ...(params ? { params } : {}),
  };
};

const sanitizeElementEvents = (
  rawOn: unknown
): Record<string, unknown> | undefined => {
  if (!isPlainRecord(rawOn)) return undefined;

  const out: Record<string, unknown> = {};

  for (const [eventName, rawTarget] of Object.entries(rawOn)) {
    if (FORBIDDEN_KEYS.has(eventName) || eventName === 'watch') continue;

    if (Array.isArray(rawTarget)) {
      const cleaned = rawTarget
        .map(sanitizeActionBinding)
        .filter((item): item is Record<string, unknown> => item !== null);

      if (cleaned.length > 0) {
        out[eventName] = cleaned;
      }
      continue;
    }

    const cleaned = sanitizeActionBinding(rawTarget);

    if (cleaned) {
      out[eventName] = cleaned;
    }
  }

  return Object.keys(out).length > 0 ? out : undefined;
};

export type SanitizeLiveBlockOptions = Readonly<{
  allowRemoteMediaUrl?: (url: string) => boolean;
  allowedComponents?: ReadonlySet<string>;
  effectiveState?: StateModel;
  maxBytes?: number;
  maxDepth?: number;
  maxNodes?: number;
  maxRepeatItems?: number;
}>;

/**
 * Sanitize and validate a `LiveBlockSpec` across every entry point (live,
 * static RSC, Markdown/plainText encode, streaming draft, agent build/patch).
 * Rejects cycles, forbidden prototype keys, excess depth/expanded-node/byte
 * budgets, unknown components, `watch`/`pattern`/`navigate`, and unsafe URLs.
 */
export const sanitizeLiveBlockSpec = (
  raw: unknown,
  options?: SanitizeLiveBlockOptions
): LiveBlockSpec | null => {
  if (!isPlainRecord(raw)) return null;
  if (hasForbiddenKeyDeep(raw, new Set(), 0)) return null;

  const maxBytes = options?.maxBytes ?? MAX_LIVE_BLOCK_BYTES;
  const maxDepth = options?.maxDepth ?? MAX_LIVE_BLOCK_DEPTH;
  const maxNodes = options?.maxNodes ?? MAX_LIVE_BLOCK_NODES;
  const maxRepeatItems = options?.maxRepeatItems ?? MAX_LIVE_BLOCK_REPEAT_ITEMS;
  const allowedComponents =
    options?.allowedComponents ?? LIVE_BLOCK_COMPONENT_NAMES;

  let serialized: string;

  try {
    serialized = JSON.stringify(raw);
  } catch {
    return null;
  }
  if (
    typeof serialized !== 'string' ||
    new TextEncoder().encode(serialized).byteLength > maxBytes
  ) {
    return null;
  }

  const { root } = raw;
  const rawElements = raw.elements;

  if (
    typeof root !== 'string' ||
    root.length === 0 ||
    FORBIDDEN_KEYS.has(root)
  ) {
    return null;
  }
  if (!isPlainRecord(rawElements) || !Object.hasOwn(rawElements, root)) {
    return null;
  }

  const state: StateModel = isPlainRecord(raw.state)
    ? (cloneSanitizedValue(raw.state) as StateModel)
    : {};
  const effectiveState = options?.effectiveState ?? state;
  const sanitizedElements: Record<string, UIElement> = {};
  const ancestors = new Set<string>();
  let expandedCount = 0;

  const walk = (
    elementKey: string,
    depth: number,
    repeatItem?: unknown,
    repeatIndex?: number
  ): boolean => {
    if (depth > maxDepth) return false;
    if (FORBIDDEN_KEYS.has(elementKey)) return false;
    if (ancestors.has(elementKey)) return false;

    const rawEl = rawElements[elementKey];
    if (!isPlainRecord(rawEl)) return false;

    const { type } = rawEl;
    if (typeof type !== 'string' || !allowedComponents.has(type)) {
      return false;
    }

    // Reject unsupported named slots in V1 so no hidden edge bypasses traversal.
    if (rawEl.slots !== undefined) return false;

    expandedCount += 1;
    if (expandedCount > maxNodes) return false;

    const rawProps = isPlainRecord(rawEl.props) ? rawEl.props : {};
    const cleanedProps = (cloneSanitizedValue(rawProps) ?? {}) as Record<
      string,
      unknown
    >;

    // Resolve expressions against effective state and enforce URL allowlist post-resolution.
    const resolvedProps = resolveElementProps(cleanedProps, {
      functions: LIVE_BLOCK_COMPUTED_FUNCTIONS,
      repeatIndex,
      repeatItem,
      stateModel: effectiveState,
    });

    for (const [propKey, resolvedValue] of Object.entries(resolvedProps)) {
      const role = URL_SINK_ROLES[propKey];

      if (!role) continue;
      if (resolvedValue === undefined || resolvedValue === '') continue;
      if (
        !isSafeLiveBlockUrl(resolvedValue, role, {
          allowRemoteMediaUrl: options?.allowRemoteMediaUrl,
        })
      ) {
        return false;
      }
    }

    // Enforce post-resolution Diagram and Formula content safety against resolved state.
    if (type === 'Diagram') {
      const resolvedSource = resolvedProps.source ?? resolvedProps.svg;
      if (resolvedSource !== undefined && resolvedSource !== '') {
        const diagramCheck = validateExplainerDiagramSource(resolvedSource);
        if (!diagramCheck.ok) return false;
      }
    }
    if (type === 'Formula') {
      const resolvedLatex = resolvedProps.latex;
      if (resolvedLatex !== undefined && resolvedLatex !== '') {
        const resolvedParams = isPlainRecord(resolvedProps.params)
          ? resolvedProps.params
          : undefined;
        const latexCheck = interpolateExplainerLatex(
          resolvedLatex,
          resolvedParams
        );
        if (!latexCheck.ok) return false;
      }
    }

    const rawChildren = Array.isArray(rawEl.children) ? rawEl.children : [];
    const children: string[] = [];

    for (const childKey of rawChildren) {
      if (typeof childKey !== 'string' || childKey.length === 0) return false;
      if (!Object.hasOwn(rawElements, childKey)) return false;
      children.push(childKey);
    }

    let repeatSpec: Readonly<{ key?: string; statePath: string }> | undefined;

    if (rawEl.repeat !== undefined) {
      if (!isPlainRecord(rawEl.repeat)) return false;
      const repeatPath = sanitizeStatePath(rawEl.repeat.statePath);

      if (!repeatPath) return false;
      repeatSpec = {
        ...(typeof rawEl.repeat.key === 'string' && rawEl.repeat.key.length > 0
          ? { key: rawEl.repeat.key }
          : {}),
        statePath: repeatPath,
      };
    }

    const sanitizedOn = sanitizeElementEvents(rawEl.on);
    const sanitizedVisible =
      rawEl.visible !== undefined
        ? (cloneSanitizedValue(rawEl.visible) as UIElement['visible'])
        : undefined;

    if (!Object.hasOwn(sanitizedElements, elementKey)) {
      const cleanedElement: UIElement = {
        children,
        ...(sanitizedOn ? { on: sanitizedOn as UIElement['on'] } : {}),
        props: cleanedProps,
        ...(repeatSpec ? { repeat: repeatSpec } : {}),
        type,
        ...(sanitizedVisible !== undefined
          ? { visible: sanitizedVisible }
          : {}),
      };

      sanitizedElements[elementKey] = cleanedElement;
    }

    ancestors.add(elementKey);

    if (repeatSpec) {
      const rawItems = getByPath(effectiveState, repeatSpec.statePath);
      const items = Array.isArray(rawItems) ? rawItems : [];

      if (items.length > maxRepeatItems) {
        ancestors.delete(elementKey);
        return false;
      }

      if (items.length === 0) {
        // Still validate child templates against cycles/unknown components.
        for (const childKey of children) {
          if (!walk(childKey, depth + 1, undefined, undefined)) {
            ancestors.delete(elementKey);
            return false;
          }
        }
      } else {
        for (let i = 0; i < items.length; i += 1) {
          for (const childKey of children) {
            if (!walk(childKey, depth + 1, items[i], i)) {
              ancestors.delete(elementKey);
              return false;
            }
          }
        }
      }
    } else {
      for (const childKey of children) {
        if (!walk(childKey, depth + 1, repeatItem, repeatIndex)) {
          ancestors.delete(elementKey);
          return false;
        }
      }
    }

    ancestors.delete(elementKey);
    return true;
  };

  if (!walk(root, 0)) return null;

  return normalizeLegacyPricingSpec({
    elements: sanitizedElements,
    root,
    state,
    ...(typeof raw.subtitle === 'string'
      ? { subtitle: raw.subtitle.slice(0, 240) }
      : {}),
    ...(typeof raw.title === 'string'
      ? { title: raw.title.slice(0, 120) }
      : {}),
  });
};

const PRICING_CANONICAL_ROOT_ORDER = [
  'controls-row',
  'total-metric',
  'separator',
  'tiers-grid',
] as const;

const extractSetStateAction = (
  el: UIElement
): Readonly<{ statePath: string; value: string }> | null => {
  const press = isPlainRecord(el.on) ? el.on.press : undefined;
  const binding = Array.isArray(press)
    ? press.length === 1
      ? press[0]
      : undefined
    : press;

  if (!isPlainRecord(binding) || binding.action !== 'setState') return null;
  if (!isPlainRecord(binding.params)) return null;
  const { statePath, value } = binding.params;
  if (
    typeof statePath !== 'string' ||
    typeof value !== 'string' ||
    value.length === 0
  ) {
    return null;
  }
  return { statePath, value };
};

/**
 * Upgrade legacy persisted `Pricing calculator` specs in place during hydration
 * and sanitization so older documents render the canonical segmented `Tabs`,
 * top summary `Metric`, and `CardTitle`-above-`CardDescription` tier cards.
 */
export const normalizeLegacyPricingSpec = (
  spec: LiveBlockSpec
): LiveBlockSpec => {
  const rootEl = spec.elements[spec.root];
  if (!rootEl) return spec;

  const elements: Record<string, UIElement> = { ...spec.elements };
  let changed = false;
  const removedButtonKeys = new Set<string>();

  // 1. Convert legacy billing button stacks (`billing-monthly` + `billing-annual`)
  // into a unified segmented `Tabs` control bound to `/billing`.
  for (const [key, el] of Object.entries(spec.elements)) {
    if (el.type !== 'Stack' || !el.children || el.children.length < 2) continue;
    const options: Array<{ label: string; value: string }> = [];
    let sharedStatePath: string | null = null;
    let allBillingButtons = true;

    for (const childKey of el.children) {
      const child = spec.elements[childKey];
      if (!child || child.type !== 'Button') {
        allBillingButtons = false;
        break;
      }
      const label = child.props?.label;
      const action = extractSetStateAction(child);
      if (
        typeof label !== 'string' ||
        label.trim().length === 0 ||
        !action ||
        action.statePath !== '/billing'
      ) {
        allBillingButtons = false;
        break;
      }
      if (sharedStatePath === null) {
        sharedStatePath = action.statePath;
      } else if (sharedStatePath !== action.statePath) {
        allBillingButtons = false;
        break;
      }
      options.push({ label, value: action.value });
    }

    if (!allBillingButtons || !sharedStatePath || options.length < 2) continue;

    elements[key] = {
      children: [],
      props: {
        options,
        value: { $bindState: sharedStatePath },
      },
      type: 'Tabs',
    };
    changed = true;
    for (const childKey of el.children) {
      removedButtonKeys.add(childKey);
    }
  }

  // 2. Move `total-metric` above `tiers-grid` on legacy pricing root stacks.
  if (rootEl.type === 'Stack' && Array.isArray(rootEl.children)) {
    const { children } = rootEl;
    const hasCanonicalKeys = PRICING_CANONICAL_ROOT_ORDER.every((k) =>
      children.includes(k)
    );
    const tiersIdx = children.indexOf('tiers-grid');
    const totalIdx = children.indexOf('total-metric');

    if (hasCanonicalKeys && tiersIdx !== -1 && totalIdx > tiersIdx) {
      const canonicalSet = new Set<string>(PRICING_CANONICAL_ROOT_ORDER);
      const extras = children.filter((childKey) => !canonicalSet.has(childKey));
      elements[spec.root] = {
        ...rootEl,
        children: [...PRICING_CANONICAL_ROOT_ORDER, ...extras],
      };
      changed = true;
    }
  }

  // 3. Promote tier names stored on `Metric.props.label` up to `Card.props.title`
  // inside pricing tier grids so tier cards always show `CardTitle` above `CardDescription`.
  const isPricingSpec =
    Boolean(spec.elements['tiers-grid']) ||
    (isPlainRecord(spec.state) &&
      typeof spec.state.billing === 'string' &&
      typeof spec.state.selectedTier === 'string');

  if (isPricingSpec) {
    for (const [gridKey, gridEl] of Object.entries(elements)) {
      if (gridEl.type !== 'Grid' || !gridEl.children?.length) continue;
      if (
        gridKey !== 'tiers-grid' &&
        !gridEl.children.every((k) => elements[k]?.type === 'Card')
      ) {
        continue;
      }

      for (const cardKey of gridEl.children) {
        const card = elements[cardKey];
        if (!card || card.type !== 'Card') continue;
        const rawTitle = card.props?.title;
        if (typeof rawTitle === 'string' && rawTitle.trim().length > 0) {
          continue;
        }

        const firstChildKey = card.children?.[0];
        if (!firstChildKey) continue;
        const firstChild = elements[firstChildKey];
        if (!firstChild || firstChild.type !== 'Metric') continue;

        const metricLabel = firstChild.props?.label;
        if (
          typeof metricLabel !== 'string' ||
          metricLabel.trim().length === 0
        ) {
          continue;
        }

        const { label: _promotedLabel, ...restMetricProps } =
          firstChild.props ?? {};

        elements[cardKey] = {
          ...card,
          props: {
            ...card.props,
            title: metricLabel.trim(),
          },
        };
        elements[firstChildKey] = {
          ...firstChild,
          props: restMetricProps,
        };
        changed = true;
      }
    }
  }

  if (!changed) return spec;

  if (removedButtonKeys.size > 0) {
    const referenced = new Set<string>([spec.root]);
    for (const el of Object.values(elements)) {
      for (const childKey of el.children ?? []) {
        referenced.add(childKey);
      }
    }
    for (const orphanKey of removedButtonKeys) {
      if (!referenced.has(orphanKey)) {
        delete elements[orphanKey];
      }
    }
  }

  return {
    ...spec,
    elements,
  };
};

/**
 * Validate a decoded RFC 6902 JSON Patch operation before applying it to a
 * detached spec draft. Blocks prototype pollution, sparse arrays, and unsafe ops.
 */
export const sanitizeSpecPatch = (rawPatch: unknown): JsonPatch | null => {
  if (!isPlainRecord(rawPatch)) return null;
  if (typeof rawPatch.op !== 'string' || !ALLOWED_PATCH_OPS.has(rawPatch.op)) {
    return null;
  }
  if (typeof rawPatch.path !== 'string' || !rawPatch.path.startsWith('/')) {
    return null;
  }

  const segments = rawPatch.path.slice(1).split('/');
  if (segments.length === 0 || segments.length > MAX_LIVE_BLOCK_DEPTH) {
    return null;
  }

  for (const rawSeg of segments) {
    const seg = decodeJsonPointerSegment(rawSeg);

    if (seg.length === 0 || FORBIDDEN_KEYS.has(seg)) return null;
    if (seg === 'watch' || seg === 'slots') return null;
    if (/^-?\d+$/.test(seg)) {
      if (!CANONICAL_INDEX_RE.test(seg)) return null;
      const num = Number(seg);
      if (num < 0 || num > MAX_LIVE_BLOCK_ARRAY_INDEX) return null;
    }
  }

  if (rawPatch.from !== undefined) return null;
  if (
    rawPatch.op !== 'remove' &&
    hasForbiddenKeyDeep(rawPatch.value, new Set(), 0)
  ) {
    return null;
  }

  return {
    op: rawPatch.op as 'add' | 'remove' | 'replace',
    path: rawPatch.path,
    ...(rawPatch.op !== 'remove'
      ? { value: cloneSanitizedValue(rawPatch.value) }
      : {}),
  };
};

/**
 * Apply one or more RFC 6902 SpecStream patches to a detached copy of `spec`
 * and re-sanitize the resulting tree. Returns `null` if any patch is unsafe.
 */
export const applySafeLiveBlockSpecPatches = (
  spec: LiveBlockSpec,
  patches: readonly unknown[],
  options?: SanitizeLiveBlockOptions
): LiveBlockSpec | null => {
  let draft: Spec = JSON.parse(JSON.stringify(spec)) as Spec;

  for (const rawPatch of patches) {
    const safePatch = sanitizeSpecPatch(rawPatch);

    if (!safePatch) return null;
    try {
      draft = applySpecPatch(draft, safePatch);
    } catch {
      return null;
    }
  }

  return sanitizeLiveBlockSpec(draft, options);
};

/**
 * Stateful progressive SpecStream accumulator for newline-delimited RFC 6902
 * JSON patches. Keeps a bounded detached `draft` so elements added on one line
 * remain available when a subsequent line attaches them to a parent's
 * `children`, while only ever emitting a fully sanitized `LiveBlockSpec`.
 */
export const createLiveBlockSpecStream = (
  initialSpec: LiveBlockSpec,
  options?: SanitizeLiveBlockOptions
) => {
  let draft: Spec = JSON.parse(JSON.stringify(initialSpec)) as Spec;

  return {
    pushPatch: (rawPatch: unknown): LiveBlockSpec | null => {
      const safePatch = sanitizeSpecPatch(rawPatch);

      if (!safePatch) return null;

      try {
        const candidate = applySpecPatch(
          JSON.parse(JSON.stringify(draft)) as Spec,
          safePatch
        );
        const elementCount = isPlainRecord(candidate.elements)
          ? Object.keys(candidate.elements).length
          : 0;

        if (
          elementCount > MAX_LIVE_BLOCK_NODES ||
          new TextEncoder().encode(JSON.stringify(candidate)).byteLength >
            MAX_LIVE_BLOCK_BYTES
        ) {
          return null;
        }

        draft = candidate;
      } catch {
        return null;
      }

      return sanitizeLiveBlockSpec(draft, options);
    },
  };
};

/** Normalize a value before persisting it into a Plite CRDT record. */
export const normalizeLiveBlockRecordValue = (value: unknown): unknown => {
  if (value === undefined) return undefined;
  return cloneSanitizedValue(value);
};

/**
 * Pure, immutable, prototype-safe and sparse-index-safe state writer for
 * validated JSON Pointer paths.
 */
export const setLiveBlockStateByPath = (
  root: StateModel,
  rawPath: string,
  value: unknown
): StateModel => {
  const safePath = sanitizeStatePath(rawPath);

  if (!safePath) return root;

  const segments = safePath.slice(1).split('/').map(decodeJsonPointerSegment);

  const assignAt = (current: unknown, depth: number): unknown => {
    const seg = segments[depth];
    if (seg === undefined) return current;
    const isLast = depth === segments.length - 1;

    if (Array.isArray(current)) {
      if (!CANONICAL_INDEX_RE.test(seg)) return current;
      const idx = Number(seg);

      if (idx < 0 || idx > MAX_LIVE_BLOCK_ARRAY_INDEX || idx > current.length) {
        return current;
      }

      const next = [...current];

      next[idx] = isLast ? value : assignAt(current[idx], depth + 1);

      return next;
    }

    const base: Record<string, unknown> = isPlainRecord(current)
      ? { ...current }
      : {};

    if (FORBIDDEN_KEYS.has(seg)) return base;

    base[seg] = isLast ? value : assignAt(base[seg], depth + 1);

    return base;
  };

  return assignAt(root, 0) as StateModel;
};

/**
 * Overlay flattened JSON Pointer keys (`"/billing"`, `"/items/0/status"`) from
 * a Plite CRDT record onto a detached copy of `spec.state`, honoring `stateVersion`.
 */
export const mergeLiveBlockState = (
  baseState: StateModel | undefined,
  record: Readonly<Record<string, unknown>> | undefined,
  stateVersion = 1
): StateModel => {
  let merged: StateModel = baseState
    ? (cloneSanitizedValue(baseState) as StateModel)
    : {};

  if (!record || !isPlainRecord(record)) return merged;

  const recordVersion =
    typeof record.$v === 'number' && Number.isFinite(record.$v) ? record.$v : 1;

  if (stateVersion > 1 && recordVersion !== stateVersion) {
    return merged;
  }

  const keys = Object.keys(record).toSorted((left, right) =>
    left.localeCompare(right)
  );

  for (const key of keys) {
    if (key === '$v') continue;
    const safePath = sanitizeStatePath(key);

    if (!safePath) continue;
    const value = cloneSanitizedValue(record[key]);

    if (value === undefined) continue;
    merged = setLiveBlockStateByPath(merged, safePath, value);
  }

  return merged;
};

/** Deterministic Markdown exporter honoring cycle/depth/expanded-node bounds. */
export const liveBlockSpecToMarkdown = (
  rawSpec: unknown,
  overrideState?: StateModel
): string => {
  const spec = sanitizeLiveBlockSpec(rawSpec, {
    ...(overrideState ? { effectiveState: overrideState } : {}),
  });

  if (!spec) return '';

  const stateModel = overrideState ?? spec.state ?? {};
  const lines: string[] = [];

  if (spec.title) {
    lines.push(`### ${spec.title}`);
  }
  if (spec.subtitle) {
    lines.push(spec.subtitle);
  }

  const visited = new Set<string>();
  let count = 0;

  const walk = (
    key: string,
    depth: number,
    repeatItem?: unknown,
    repeatIndex?: number
  ) => {
    if (depth > MAX_LIVE_BLOCK_DEPTH || count >= MAX_LIVE_BLOCK_NODES) return;
    if (visited.has(key)) return;

    const el = spec.elements[key];
    if (!el) return;

    const ctx = {
      functions: LIVE_BLOCK_COMPUTED_FUNCTIONS,
      repeatIndex,
      repeatItem,
      stateModel,
    };

    if (el.visible !== undefined && !evaluateVisibility(el.visible, ctx)) {
      return;
    }

    count += 1;
    const props = resolveElementProps(el.props ?? {}, ctx);

    switch (el.type) {
      case 'Heading': {
        if (typeof props.text === 'string' && props.text.trim()) {
          lines.push(`#### ${props.text.trim()}`);
        }
        break;
      }
      case 'Text': {
        if (typeof props.content === 'string' && props.content.trim()) {
          lines.push(props.content.trim());
        }
        break;
      }
      case 'Metric': {
        const scalarVal =
          typeof props.value === 'string' ||
          typeof props.value === 'number' ||
          typeof props.value === 'boolean'
            ? String(props.value)
            : '';
        const caption =
          typeof props.caption === 'string' && props.caption
            ? ` (${props.caption})`
            : '';
        if (typeof props.label === 'string' && props.label) {
          lines.push(`- **${props.label}:** ${scalarVal}${caption}`);
        } else if (scalarVal) {
          lines.push(`- ${scalarVal}${caption}`);
        }
        break;
      }
      case 'Progress': {
        const val = toNumber(props.value, 0);
        const label =
          typeof props.label === 'string' && props.label
            ? props.label
            : 'Progress';

        lines.push(`- ${label}: ${val}%`);
        break;
      }
      case 'Link': {
        if (
          typeof props.label === 'string' &&
          typeof props.href === 'string' &&
          isSafeLiveBlockUrl(props.href, 'navigation')
        ) {
          lines.push(`[${props.label}](${props.href})`);
        }
        break;
      }
      case 'Badge': {
        if (typeof props.label === 'string' && props.label.trim()) {
          lines.push(`\`${props.label.trim()}\``);
        }
        break;
      }
      case 'Card':
      case 'CardHeader': {
        if (typeof props.title === 'string' && props.title.trim()) {
          lines.push(`**${props.title.trim()}**`);
        }
        if (typeof props.description === 'string' && props.description.trim()) {
          lines.push(props.description.trim());
        }
        break;
      }
      case 'Slider': {
        const label =
          typeof props.label === 'string' && props.label
            ? props.label
            : 'Slider';
        const val = toNumber(props.value, toNumber(props.min, 0));
        const unit = typeof props.unit === 'string' ? props.unit : '';
        lines.push(`- ${label}: ${val}${unit}`);
        break;
      }
      case 'Formula': {
        const check = interpolateExplainerLatex(
          props.latex,
          isPlainRecord(props.params) ? props.params : undefined
        );
        if (check.ok && check.latex.trim()) {
          const prefix =
            typeof props.label === 'string' && props.label.trim()
              ? `${props.label.trim()}: `
              : '';
          lines.push(`${prefix}$$${check.latex.trim()}$$`);
        }
        break;
      }
      case 'Chart': {
        if (typeof props.title === 'string' && props.title.trim()) {
          lines.push(`**${props.title.trim()}**`);
        }
        if (Array.isArray(props.data)) {
          for (const item of props.data.slice(0, 20)) {
            if (!isPlainRecord(item)) continue;
            const label = typeof item.label === 'string' ? item.label : '';
            const val =
              typeof item.display === 'string'
                ? item.display
                : typeof item.value === 'number'
                  ? String(item.value)
                  : '';
            if (label) lines.push(`- ${label}: ${val}`);
          }
        }
        break;
      }
      case 'Diagram': {
        if (typeof props.title === 'string' && props.title.trim()) {
          lines.push(`**${props.title.trim()}**`);
        }
        if (typeof props.source === 'string' && props.source.trim()) {
          lines.push(`\`\`\`mermaid\n${props.source.trim()}\n\`\`\``);
        }
        break;
      }
      default: {
        break;
      }
    }

    visited.add(key);

    if (typeof el.repeat?.statePath === 'string') {
      const items = getByPath(stateModel, el.repeat.statePath);

      if (Array.isArray(items)) {
        const capped = items.slice(0, MAX_LIVE_BLOCK_REPEAT_ITEMS);

        for (let i = 0; i < capped.length; i += 1) {
          for (const childKey of el.children ?? []) {
            walk(childKey, depth + 1, capped[i], i);
          }
        }
      }
    } else {
      for (const childKey of el.children ?? []) {
        walk(childKey, depth + 1, repeatItem, repeatIndex);
      }
    }

    visited.delete(key);
  };

  walk(spec.root, 0);

  return lines.join('\n\n').trim();
};

/** Deterministic plain-text exporter for search, clipboard, and `/llms.txt`. */
export const liveBlockSpecToPlainText = (
  rawSpec: unknown,
  overrideState?: StateModel
): string =>
  liveBlockSpecToMarkdown(rawSpec, overrideState)
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');

export type PricingTierSeed = Readonly<{
  description?: string;
  features: readonly string[];
  highlighted?: boolean;
  id: string;
  monthlyPrice: number;
  name: string;
}>;

export type PricingLiveBlockSeed = Readonly<{
  annualDiscountPct?: number;
  billing?: 'annual' | 'monthly';
  currency?: string;
  seats?: number;
  selectedTier?: string;
  subtitle?: string;
  tiers?: readonly PricingTierSeed[];
  title?: string;
}>;

const DEFAULT_PRICING_TIERS: readonly PricingTierSeed[] = [
  {
    description: 'For small docs teams',
    features: ['Unlimited documents', 'Markdown & HTML export', 'Basic themes'],
    id: 'starter',
    monthlyPrice: 15,
    name: 'Starter',
  },
  {
    description: 'Real-time collab & AI',
    features: [
      'Multiplayer CRDT sync',
      'Live generative blocks',
      'Priority support',
    ],
    highlighted: true,
    id: 'pro',
    monthlyPrice: 39,
    name: 'Pro',
  },
  {
    description: 'Audit & custom SSO',
    features: ['Signed WORM audit log', 'Role-based policies', 'Dedicated SLA'],
    id: 'enterprise',
    monthlyPrice: 89,
    name: 'Enterprise',
  },
];

/** Build a sanitized interactive SaaS Pricing Calculator `LiveBlockSpec`. */
export const createPricingLiveBlockSpec = (
  seed?: PricingLiveBlockSeed
): LiveBlockSpec => {
  const tiers =
    seed?.tiers && seed.tiers.length > 0
      ? seed.tiers.slice(0, 6)
      : DEFAULT_PRICING_TIERS;
  const selectedTier =
    seed?.selectedTier && tiers.some((tier) => tier.id === seed.selectedTier)
      ? seed.selectedTier
      : (tiers.find((tier) => tier.highlighted)?.id ?? tiers[0]?.id ?? 'pro');
  const billing = seed?.billing === 'annual' ? 'annual' : 'monthly';
  const seats = Math.max(1, Math.min(999, Math.round(seed?.seats ?? 5)));
  const annualDiscountPct = Math.max(
    0,
    Math.min(90, Math.round(seed?.annualDiscountPct ?? 20))
  );
  const currency = seed?.currency ?? 'USD';

  const elements: Record<string, UIElement> = {
    'billing-row': {
      children: [],
      props: {
        options: [
          { label: 'Monthly', value: 'monthly' },
          { label: `Annual (-${annualDiscountPct}%)`, value: 'annual' },
        ],
        value: { $bindState: '/billing' },
      },
      type: 'Tabs',
    },
    'controls-row': {
      children: ['billing-row', 'seats-row'],
      props: {
        align: 'center',
        direction: 'horizontal',
        gap: 'md',
        justify: 'between',
        wrap: true,
      },
      type: 'Stack',
    },
    root: {
      children: ['controls-row', 'total-metric', 'separator', 'tiers-grid'],
      props: { direction: 'vertical', gap: 'md' },
      type: 'Stack',
    },
    'seats-dec': {
      children: [],
      on: {
        press: {
          action: 'stepState',
          params: { delta: -1, max: 999, min: 1, statePath: '/seats' },
        },
      },
      props: { label: '-', size: 'sm', variant: 'outline' },
      type: 'Button',
    },
    'seats-inc': {
      children: [],
      on: {
        press: {
          action: 'stepState',
          params: { delta: 1, max: 999, min: 1, statePath: '/seats' },
        },
      },
      props: { label: '+', size: 'sm', variant: 'outline' },
      type: 'Button',
    },
    'seats-label': {
      children: [],
      props: {
        content: {
          $cond: { $state: '/seats', eq: 1 },
          // oxlint-disable-next-line eslint/no-template-curly-in-string -- json-render $template interpolation syntax.
          $else: { $template: '${/seats} seats' },
          $then: '1 seat',
        },
        tone: 'strong',
      },
      type: 'Text',
    },
    'seats-row': {
      children: ['seats-dec', 'seats-label', 'seats-inc'],
      props: { align: 'center', direction: 'horizontal', gap: 'xs' },
      type: 'Stack',
    },
    separator: {
      children: [],
      props: {},
      type: 'Separator',
    },
    'tiers-grid': {
      children: tiers.map((tier) => `tier-${tier.id}`),
      props: { columns: Math.min(3, tiers.length), gap: 'sm' },
      type: 'Grid',
    },
    'total-metric': {
      children: [],
      props: {
        caption: {
          $cond: { $state: '/billing', eq: 'annual' },
          $else: 'Billed monthly',
          $then: `Billed annually (${annualDiscountPct}% off)`,
        },
        label: 'Estimated monthly total',
        value: {
          $computed: 'formatCurrency',
          args: {
            amount: {
              $computed: 'pricingTotal',
              args: {
                annualDiscountPct,
                billing: { $state: '/billing' },
                seats: { $state: '/seats' },
                selectedTier: { $state: '/selectedTier' },
                tiers,
              },
            },
            currency,
          },
        },
      },
      type: 'Metric',
    },
  };

  for (const tier of tiers) {
    const cardKey = `tier-${tier.id}`;
    const priceKey = `tier-${tier.id}-price`;
    const btnKey = `tier-${tier.id}-select`;
    const featureKeys: string[] = [];

    tier.features.slice(0, 5).forEach((feature, index) => {
      const fKey = `tier-${tier.id}-f-${index}`;

      featureKeys.push(fKey);
      elements[fKey] = {
        children: [],
        props: { content: `• ${feature}`, tone: 'muted' },
        type: 'Text',
      };
    });

    elements[priceKey] = {
      children: [],
      props: {
        caption: '/seat/mo',
        value: {
          $computed: 'formatCurrency',
          args: {
            amount: {
              $computed: 'pricingUnitPrice',
              args: {
                annualDiscountPct,
                billing: { $state: '/billing' },
                monthlyPrice: tier.monthlyPrice,
              },
            },
            currency,
          },
        },
      },
      type: 'Metric',
    };

    elements[btnKey] = {
      children: [],
      on: {
        press: {
          action: 'setState',
          params: { statePath: '/selectedTier', value: tier.id },
        },
      },
      props: {
        active: {
          $cond: { $state: '/selectedTier', eq: tier.id },
          $else: false,
          $then: true,
        },
        label: {
          $cond: { $state: '/selectedTier', eq: tier.id },
          $else: `Select ${tier.name}`,
          $then: 'Selected',
        },
        size: 'sm',
        variant: {
          $cond: { $state: '/selectedTier', eq: tier.id },
          $else: 'outline',
          $then: 'default',
        },
      },
      type: 'Button',
    };

    elements[cardKey] = {
      children: [priceKey, ...featureKeys, btnKey],
      props: {
        active: {
          $cond: { $state: '/selectedTier', eq: tier.id },
          $else: false,
          $then: true,
        },
        description: tier.description,
        highlighted: Boolean(tier.highlighted),
        title: tier.name,
      },
      type: 'Card',
    };
  }

  return {
    elements,
    root: 'root',
    state: {
      billing,
      seats,
      selectedTier,
    },
    subtitle: seed?.subtitle ?? 'Toggle billing, switch tiers, or adjust seats',
    title: seed?.title ?? 'Pricing calculator',
  };
};

export type TrackerItemSeed = Readonly<{
  eta?: string;
  id: string;
  owner?: string;
  status: 'blocked' | 'done' | 'in_progress' | 'todo';
  title: string;
}>;

export type TrackerLiveBlockSeed = Readonly<{
  filter?: 'active' | 'all' | 'done';
  items?: readonly TrackerItemSeed[];
  subtitle?: string;
  title?: string;
}>;

const DEFAULT_TRACKER_ITEMS: readonly TrackerItemSeed[] = [
  {
    id: 't1',
    owner: 'Maya',
    status: 'done',
    title: 'Audit CSP headers & zero-eval policy',
  },
  {
    id: 't2',
    owner: 'Liam',
    status: 'in_progress',
    title: 'Ship Collaborative vs Personal state toggle',
  },
  {
    id: 't3',
    owner: 'Noah',
    status: 'todo',
    title: 'Publish /docs/live-block guide',
  },
  {
    id: 't4',
    owner: 'Zoe',
    status: 'todo',
    title: 'Verify zero-JS RSC static export',
  },
];

/** Build a sanitized interactive Launch Tracker `LiveBlockSpec`. */
export const createTrackerLiveBlockSpec = (
  seed?: TrackerLiveBlockSeed
): LiveBlockSpec => {
  const items =
    seed?.items && seed.items.length > 0
      ? seed.items.slice(0, 12)
      : DEFAULT_TRACKER_ITEMS;
  const filter =
    seed?.filter === 'active' || seed?.filter === 'done' ? seed.filter : 'all';

  const elements: Record<string, UIElement> = {
    'filter-tabs': {
      children: [],
      on: {
        change: {
          action: 'setState',
          params: { statePath: '/filter', value: { $state: '/filter' } },
        },
      },
      props: {
        options: [
          { label: 'All', value: 'all' },
          { label: 'Active', value: 'active' },
          { label: 'Done', value: 'done' },
        ],
        value: { $bindState: '/filter' },
      },
      type: 'Tabs',
    },
    'items-list': {
      children: items.map((item) => `item-${item.id}`),
      props: { direction: 'vertical', gap: 'xs' },
      type: 'Stack',
    },
    'progress-bar': {
      children: [],
      props: {
        label: 'Completion',
        value: {
          $computed: 'percent',
          args: {
            part: {
              $computed: 'countMatching',
              args: {
                equals: 'done',
                field: 'status',
                items: items.map((item) => ({
                  status: { $state: `/status_${item.id}` },
                })),
              },
            },
            total: items.length,
          },
        },
      },
      type: 'Progress',
    },
    root: {
      children: ['progress-bar', 'filter-tabs', 'items-list'],
      props: { direction: 'vertical', gap: 'sm' },
      type: 'Stack',
    },
  };

  const state: Record<string, unknown> = {
    filter,
  };

  for (const item of items) {
    const statusPath = `/status_${item.id}`;
    const rowKey = `item-${item.id}`;
    const labelKey = `item-${item.id}-title`;
    const btnKey = `item-${item.id}-btn`;

    state[`status_${item.id}`] = item.status;

    elements[labelKey] = {
      children: [],
      props: {
        content: [
          item.title,
          item.owner ? `(${item.owner})` : '',
          item.eta ? `· ${item.eta}` : '',
        ]
          .filter(Boolean)
          .join(' '),
        tone: {
          $cond: { $state: statusPath, eq: 'done' },
          $else: 'default',
          $then: 'muted',
        },
      },
      type: 'Text',
    };

    elements[btnKey] = {
      children: [],
      on: {
        press: {
          action: 'cycleState',
          params: {
            statePath: statusPath,
            values: ['todo', 'in_progress', 'done', 'blocked'],
          },
        },
      },
      props: {
        label: {
          $cond: { $state: statusPath, eq: 'done' },
          $else: {
            $cond: { $state: statusPath, eq: 'in_progress' },
            $else: {
              $cond: { $state: statusPath, eq: 'blocked' },
              $else: 'To do',
              $then: 'Blocked',
            },
            $then: 'In progress',
          },
          $then: 'Done',
        },
        size: 'sm',
        variant: {
          $cond: { $state: statusPath, eq: 'done' },
          $else: {
            $cond: { $state: statusPath, eq: 'in_progress' },
            $else: {
              $cond: { $state: statusPath, eq: 'blocked' },
              $else: 'outline',
              $then: 'destructive',
            },
            $then: 'default',
          },
          $then: 'secondary',
        },
      },
      type: 'Button',
    };

    elements[rowKey] = {
      children: [labelKey, btnKey],
      props: {
        align: 'center',
        direction: 'horizontal',
        gap: 'sm',
        justify: 'between',
      },
      type: 'Stack',
      visible: {
        $or: [
          { $state: '/filter', eq: 'all' },
          {
            $and: [
              { $state: '/filter', eq: 'done' },
              { $state: statusPath, eq: 'done' },
            ],
          },
          {
            $and: [
              { $state: '/filter', eq: 'active' },
              { $state: statusPath, neq: 'done' },
            ],
          },
        ],
      },
    };
  }

  return {
    elements,
    root: 'root',
    state,
    subtitle:
      seed?.subtitle ??
      'Click any status pill to cycle through workflow stages',
    title: seed?.title ?? 'Launch checklist',
  };
};

/**
 * Boundary migration helper converting legacy Demo #12 `sketchBlock` nodes
 * (`pricing` or `tracker` serialized JSON strings) into canonical `liveBlock`
 * elements while preserving `id`, billing, selected tier, seats, and statuses.
 */
export const migrateSketchBlockNode = (
  node: Readonly<Record<string, unknown>>
): LiveBlockElement | null => {
  if (node.type !== 'sketchBlock') return null;

  let parsed: unknown = node.spec;

  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return null;
    }
  }
  if (!isPlainRecord(parsed)) return null;

  let spec: LiveBlockSpec | null = null;

  if (parsed.kind === 'pricing') {
    const rawTiers = Array.isArray(parsed.tiers) ? parsed.tiers : [];
    const tiers: PricingTierSeed[] = rawTiers
      .filter(isPlainRecord)
      .map((tier, index) => ({
        description:
          typeof tier.description === 'string' ? tier.description : undefined,
        features: Array.isArray(tier.features)
          ? tier.features.filter((f): f is string => typeof f === 'string')
          : [],
        highlighted: Boolean(tier.highlighted),
        id:
          typeof tier.id === 'string' && tier.id.length > 0
            ? tier.id
            : `tier-${index}`,
        monthlyPrice: toNumber(tier.monthlyPrice, 20),
        name:
          typeof tier.name === 'string' && tier.name.length > 0
            ? tier.name
            : `Plan ${index + 1}`,
      }));

    spec = createPricingLiveBlockSpec({
      annualDiscountPct: toNumber(
        parsed.annualDiscountPct ?? parsed.annualDiscountPercent,
        20
      ),
      billing:
        parsed.billing === 'annual' || parsed.billing === 'yearly'
          ? 'annual'
          : 'monthly',
      currency: typeof parsed.currency === 'string' ? parsed.currency : 'USD',
      seats: toNumber(parsed.seats, 5),
      selectedTier:
        typeof parsed.selectedTier === 'string'
          ? parsed.selectedTier
          : typeof parsed.selectedTierId === 'string'
            ? parsed.selectedTierId
            : undefined,
      subtitle:
        typeof parsed.subtitle === 'string' ? parsed.subtitle : undefined,
      tiers: tiers.length > 0 ? tiers : undefined,
      title: typeof parsed.title === 'string' ? parsed.title : undefined,
    });
  } else if (parsed.kind === 'tracker') {
    const rawItems = Array.isArray(parsed.items) ? parsed.items : [];
    const items: TrackerItemSeed[] = rawItems
      .filter(isPlainRecord)
      .map((item, index) => ({
        eta: typeof item.eta === 'string' ? item.eta : undefined,
        id:
          typeof item.id === 'string' && item.id.length > 0
            ? item.id
            : `item-${index}`,
        owner: typeof item.owner === 'string' ? item.owner : undefined,
        status:
          item.status === 'done' ||
          item.status === 'in_progress' ||
          item.status === 'blocked'
            ? item.status
            : 'todo',
        title:
          typeof item.title === 'string' && item.title.length > 0
            ? item.title
            : `Task ${index + 1}`,
      }));

    spec = createTrackerLiveBlockSpec({
      filter:
        parsed.filter === 'active' || parsed.filter === 'done'
          ? parsed.filter
          : 'all',
      items: items.length > 0 ? items : undefined,
      subtitle:
        typeof parsed.subtitle === 'string' ? parsed.subtitle : undefined,
      title: typeof parsed.title === 'string' ? parsed.title : undefined,
    });
  }

  if (!spec) return null;

  const sanitized = sanitizeLiveBlockSpec(spec);

  if (!sanitized) return null;

  return {
    children: [{ text: '' }],
    ...(typeof node.id === 'string' && node.id.length > 0
      ? { id: node.id }
      : {}),
    spec: sanitized,
    stateMode: 'document',
    stateVersion: 1,
    title: sanitized.title ?? 'Live block',
    type: LIVE_BLOCK_TYPE,
  };
};

/**
 * Convert a Plate `DocumentWorkbookExtraction` + `WorkbookEvaluation` pair into
 * the runtime-neutral `ExplainerWorkbookSnapshot` consumed by `$record` bindings.
 */
export const buildExplainerWorkbookSnapshot = (
  extraction: DocumentWorkbookExtraction,
  evaluation: WorkbookEvaluation
): ExplainerWorkbookSnapshot => {
  const sheets: ExplainerWorkbookSheetSnapshot[] = [];

  for (const sheetInput of extraction.sheets) {
    const ledger = evaluation.sheets[sheetInput.id];
    if (!ledger) continue;

    const tableId =
      typeof sheetInput.table.id === 'string' && sheetInput.table.id.length > 0
        ? sheetInput.table.id
        : undefined;
    const columns = ledger.columnHeaders.map((label, colIdx) => ({
      id: ledger.columnSlugs[colIdx] || `col_${colIdx + 1}`,
      label: label || ledger.columnSlugs[colIdx] || `Column ${colIdx + 1}`,
    }));

    const rows: ExplainerWorkbookRowSnapshot[] = [];
    const dataStartRow = ledger.hasHeaderRow ? 1 : 0;
    const rawTableRows = Array.isArray(sheetInput.table.children)
      ? sheetInput.table.children
      : [];

    for (let r = dataStartRow; r < ledger.rows.length; r += 1) {
      if (
        ledger.excludedRowIndices?.has(r) ||
        ledger.footerRowIndices?.has(r)
      ) {
        continue;
      }
      const rowCells = ledger.rows[r] ?? [];
      const rawRowNode = rawTableRows[r] as LedgerTableNodeLike | undefined;
      const rowId =
        typeof rawRowNode?.id === 'string' && rawRowNode.id.length > 0
          ? rawRowNode.id
          : ledger.rowIds?.[r];

      const cells: Record<string, ExplainerWorkbookCellSnapshot> =
        Object.create(null);

      for (const cell of rowCells) {
        const colMeta = columns[cell.col];
        if (!colMeta) continue;
        const scaled = scalarToScaled(cell.value);
        const numericValue = scaled !== null ? Number(scaled) / 1e12 : null;
        const snapshotCell: ExplainerWorkbookCellSnapshot = {
          display: cell.display,
          isFormula: cell.isFormula,
          numericValue:
            numericValue !== null && Number.isFinite(numericValue)
              ? numericValue
              : null,
          rawText: cell.rawText,
        };
        cells[colMeta.id] = snapshotCell;
        if (colMeta.label !== colMeta.id) {
          cells[colMeta.label] = snapshotCell;
        }
      }

      rows.push({
        cells,
        ...(rowId ? { rowId } : {}),
        rowIndex: rows.length,
      });
    }

    const summaries: Record<
      string,
      Readonly<{
        avg?: string | null;
        count?: number;
        max?: string | null;
        min?: string | null;
        sum?: string | null;
      }>
    > = Object.create(null);

    for (const s of ledger.summaries) {
      const entry = {
        avg: s.avg ? formatFormulaScalar(s.avg) : null,
        count: s.count,
        max: s.max ? formatFormulaScalar(s.max) : null,
        min: s.min ? formatFormulaScalar(s.min) : null,
        sum: s.sum ? formatFormulaScalar(s.sum) : null,
      };
      summaries[s.slug] = entry;
      if (s.header && s.header !== s.slug) {
        summaries[s.header] = entry;
      }
    }

    sheets.push({
      ...(sheetInput.aliases ? { aliases: sheetInput.aliases } : {}),
      columns,
      name: sheetInput.name,
      rows,
      summaries,
      ...(tableId ? { tableId } : {}),
    });
  }

  return { sheets };
};

export type ExplainerWhatIfCellOverride = Readonly<{
  column?: string;
  columnId?: string;
  nextRawText: string;
  row?: number;
  rowId?: string;
  sheet?: string;
  tableId?: string;
}>;

const cloneTableNodeWithCellOverrides = (
  table: LedgerTableNodeLike,
  sheetName: string,
  sheetAliases: readonly string[] | undefined,
  evaluationSheet: WorkbookEvaluation['sheets'][string] | undefined,
  overrides: readonly ExplainerWhatIfCellOverride[]
): LedgerTableNodeLike => {
  if (!evaluationSheet || overrides.length === 0) return table;
  const tableId =
    typeof table.id === 'string' && table.id.length > 0 ? table.id : undefined;

  const matching = overrides.filter((o) => {
    if (o.tableId) return o.tableId === tableId;
    if (!o.sheet) return false;
    const lower = o.sheet.trim().toLowerCase();
    return (
      sheetName.toLowerCase() === lower ||
      (sheetAliases?.some((a) => a.toLowerCase() === lower) ?? false)
    );
  });
  if (matching.length === 0) return table;

  const rawRows = Array.isArray(table.children) ? table.children : [];
  const dataStartRow = evaluationSheet.hasHeaderRow ? 1 : 0;
  let clonedRows: unknown[] | null = null;

  for (const override of matching) {
    if (override.nextRawText.trim().startsWith('=')) continue;

    // Resolve target column index
    let targetColIdx = -1;
    for (let c = 0; c < evaluationSheet.columnHeaders.length; c += 1) {
      const slug = evaluationSheet.columnSlugs[c];
      const header = evaluationSheet.columnHeaders[c];
      if (override.columnId && slug === override.columnId) {
        targetColIdx = c;
        break;
      }
      if (
        override.column &&
        (header.toLowerCase() === override.column.trim().toLowerCase() ||
          slug.toLowerCase() === override.column.trim().toLowerCase())
      ) {
        targetColIdx = c;
        break;
      }
    }
    if (targetColIdx < 0) continue;

    // Resolve target row index in raw table rows
    let targetRawRowIdx = -1;
    let dataRowCounter = 0;
    for (let r = dataStartRow; r < rawRows.length; r += 1) {
      if (
        evaluationSheet.excludedRowIndices?.has(r) ||
        evaluationSheet.footerRowIndices?.has(r)
      ) {
        continue;
      }
      const rowNode = rawRows[r] as LedgerTableNodeLike | undefined;
      const rowId =
        typeof rowNode?.id === 'string' && rowNode.id.length > 0
          ? rowNode.id
          : evaluationSheet.rowIds?.[r];
      if (override.rowId) {
        if (rowId === override.rowId) {
          targetRawRowIdx = r;
          break;
        }
      } else if (override.row === dataRowCounter) {
        targetRawRowIdx = r;
        break;
      }
      dataRowCounter += 1;
    }
    if (targetRawRowIdx < 0) continue;

    const evaluatedCell = evaluationSheet.rows[targetRawRowIdx]?.find(
      (c) => c.col === targetColIdx
    );
    if (
      !evaluatedCell ||
      evaluatedCell.isFormula ||
      evaluatedCell.isHeader ||
      evaluatedCell.colSpan > 1 ||
      evaluatedCell.rowSpan > 1
    ) {
      continue;
    }

    const rowNode = rawRows[targetRawRowIdx] as LedgerTableNodeLike | undefined;
    const rawCells = Array.isArray(rowNode?.children) ? rowNode.children : [];
    // Locate visual cell index matching targetColIdx (no spans allowed on target)
    let visualCol = 0;
    let targetCellChildIdx = -1;
    for (let ci = 0; ci < rawCells.length; ci += 1) {
      const cellNode = rawCells[ci] as LedgerTableNodeLike | undefined;
      const span =
        typeof cellNode?.colSpan === 'number' && cellNode.colSpan > 1
          ? cellNode.colSpan
          : 1;
      if (visualCol === targetColIdx && span === 1) {
        targetCellChildIdx = ci;
        break;
      }
      visualCol += span;
    }
    if (targetCellChildIdx < 0) continue;

    if (!clonedRows) clonedRows = [...rawRows];
    const currentRow = clonedRows[targetRawRowIdx] as LedgerTableNodeLike;
    const nextCells = [...(currentRow.children ?? [])];
    const currentCell = nextCells[targetCellChildIdx] as LedgerTableNodeLike;
    nextCells[targetCellChildIdx] = {
      ...currentCell,
      children: [{ children: [{ text: override.nextRawText }], type: 'p' }],
    };
    clonedRows[targetRawRowIdx] = {
      ...currentRow,
      children: nextCells,
    };
  }

  return clonedRows ? { ...table, children: clonedRows } : table;
};

/**
 * Evaluate a detached in-memory What-If copy of the document workbook with
 * local cell overrides applied, using exact-decimal `evaluateWorkbook`.
 * Used for read-only, propose-only, locked, and Personal readers plus live
 * drag previews before commit.
 */
export const evaluateExplainerWhatIfWorkbook = (
  extraction: DocumentWorkbookExtraction,
  baseEvaluation: WorkbookEvaluation,
  overrides: readonly ExplainerWhatIfCellOverride[],
  options?: Readonly<{ authoredMode?: 'accepted' | 'all' | 'original' }>
): ExplainerWorkbookSnapshot => {
  if (overrides.length === 0) {
    return buildExplainerWorkbookSnapshot(extraction, baseEvaluation);
  }
  const clonedSheets = extraction.sheets.map((sheet) => ({
    ...sheet,
    table: cloneTableNodeWithCellOverrides(
      sheet.table,
      sheet.name,
      sheet.aliases,
      baseEvaluation.sheets[sheet.id],
      overrides
    ),
  }));
  const nextEval = evaluateWorkbook({ sheets: clonedSheets }, options);
  return buildExplainerWorkbookSnapshot(
    { ...extraction, sheets: clonedSheets },
    nextEval
  );
};

/**
 * Convert plain JSON `{ label, value, display? }[]` chart data from `LiveBlock`
 * state into a canonical `ChartProjection` accepted by `RecordsChartSvg`.
 */
export const explainerChartPointsToProjection = (
  rawPoints: readonly ResolvedExplainerChartPoint[],
  chartType: 'area' | 'bar' | 'line' | 'pie' = 'bar',
  title = 'Series'
): ChartProjection => {
  const buckets: ChartBucket[] = [];
  let minScaled: bigint | null = null;
  let maxScaled: bigint | null = null;
  let totalScaled = BigInt(0);

  for (let i = 0; i < rawPoints.length; i += 1) {
    const pt = rawPoints[i];
    if (!Number.isFinite(pt.value)) continue;
    const scaled =
      parseDecimalToScaled(String(pt.value)) ??
      BigInt(Math.round(pt.value * 1_000_000)) * BigInt(1_000_000);
    const dec: DecimalValue = {
      kind: 'decimal',
      value: formatScaledDecimal(scaled),
    };
    totalScaled += scaled;
    if (minScaled === null || scaled < minScaled) minScaled = scaled;
    if (maxScaled === null || scaled > maxScaled) maxScaled = scaled;
    buckets.push({
      count: 1,
      display: pt.display || formatFormulaScalar(dec),
      key: `${i}:${pt.label}`,
      label: pt.label,
      numericCount: 1,
      sharePercent: null,
      value: dec,
    });
  }

  const totalAbs = totalScaled < BigInt(0) ? -totalScaled : totalScaled;
  const enrichedBuckets: ChartBucket[] = buckets.map((b) => {
    const valScaled = isDecimalValue(b.value)
      ? (scalarToScaled(b.value) ?? BigInt(0))
      : BigInt(0);
    const absVal = valScaled < BigInt(0) ? -valScaled : valScaled;
    const sharePercent =
      totalAbs > BigInt(0)
        ? Number((absVal * BigInt(10_000)) / totalAbs) / 100
        : null;
    return { ...b, sharePercent };
  });

  const normalizedChartType: ChartProjection['chartType'] =
    chartType === 'pie' ? 'donut' : chartType === 'area' ? 'line' : chartType;

  return {
    agg: 'sum',
    buckets: enrichedBuckets,
    budgetExceeded: false,
    chartType: normalizedChartType,
    cumulative: false,
    diagnostics: [],
    horizontal: false,
    maxValue:
      maxScaled !== null
        ? { kind: 'decimal', value: formatScaledDecimal(maxScaled) }
        : null,
    minValue:
      minScaled !== null
        ? { kind: 'decimal', value: formatScaledDecimal(minScaled) }
        : null,
    totalValue:
      buckets.length > 0
        ? { kind: 'decimal', value: formatScaledDecimal(totalScaled) }
        : null,
    xField: 'Label',
    yField: title,
  };
};

/**
 * Build a validated `LiveBlockElement` payload combining a sanitized explainer
 * spec with sanitized `$record` bindings.
 */
export const createExplainerLiveBlockSpec = (
  options: Readonly<{
    bindings?: readonly LiveBlockExplainerBinding[];
    spec: LiveBlockSpec;
    stateMode?: LiveBlockStateMode;
    title?: string;
  }>
): Readonly<{
  bindings: readonly LiveBlockExplainerBinding[];
  spec: LiveBlockSpec;
  stateMode: LiveBlockStateMode;
  title: string;
}> | null => {
  const sanitizedSpec = sanitizeLiveBlockSpec(options.spec);
  if (!sanitizedSpec) return null;
  const bindings = sanitizeExplainerBindings(options.bindings ?? []);
  return {
    bindings,
    spec: sanitizedSpec,
    stateMode: options.stateMode === 'local' ? 'local' : 'document',
    title: options.title ?? sanitizedSpec.title ?? 'Live explainer',
  };
};

/**
 * Headless `BaseLiveBlockPlugin`: declares the `liveBlock` void element, its
 * paired Plite mutable typed CRDT record sets (`liveBlockStateDoc` and
 * `liveBlockStateSession`), `render.readsDocument`, and Markdown/plain-text codecs.
 */
export const BaseLiveBlockPlugin = definePlugin(LIVE_BLOCK_TYPE, {
  formats: ({ defineFormats }) =>
    defineFormats({
      markdown: {
        encode: ({ node }) => {
          const el = node as Partial<LiveBlockElement>;
          const md = liveBlockSpecToMarkdown(el.spec);

          return {
            type: 'html',
            value: md.length > 0 ? md : (el.title ?? 'Live block'),
          };
        },
      },
      plainText: {
        encode: ({ node }) => {
          const el = node as Partial<LiveBlockElement>;
          const text = liveBlockSpecToPlainText(el.spec);

          return text.length > 0 ? text : (el.title ?? 'Live block');
        },
      },
    }),
  render: {
    readsDocument: true,
  },
  schema: {
    element: {
      properties: {
        bindings: property.json(),
        spec: property.json(),
        stateMode: property.string({ default: 'document' }),
        stateVersion: property.number({ default: 1 }),
        title: property.string({ default: '' }),
      },
      void: 'block',
    },
    records: {
      [liveBlockDocStateSet.name]: liveBlockDocStateSet.spec,
      [liveBlockSessionStateSet.name]: liveBlockSessionStateSet.spec,
    },
  },
});

/**
 * Insert or replace a `liveBlock` element and eagerly seed its document CRDT
 * state record in the same transaction so concurrent first clicks merge cleanly.
 */
export const insertLiveBlock = (
  editor: Editor,
  rawSpec: unknown,
  options?: Readonly<{
    at?: Path;
    bindings?: readonly LiveBlockExplainerBinding[];
    id?: string;
    replace?: boolean;
    stateMode?: LiveBlockStateMode;
  }>
): string | null => {
  const sanitized = sanitizeLiveBlockSpec(rawSpec);

  if (!sanitized) return null;

  const sanitizedBindings = sanitizeExplainerBindings(options?.bindings ?? []);
  const blockId =
    options?.id ?? `live-${Math.random().toString(36).slice(2, 10)}`;
  const stateMode: LiveBlockStateMode =
    options?.stateMode === 'local' ? 'local' : 'document';
  const node: LiveBlockElement = {
    ...(sanitizedBindings.length > 0 ? { bindings: sanitizedBindings } : {}),
    children: [{ text: '' }],
    id: blockId,
    spec: sanitized,
    stateMode,
    stateVersion: 1,
    title: sanitized.title ?? 'Live block',
    type: LIVE_BLOCK_TYPE,
  };

  editor.update((tx) => {
    const targetPath = options?.at ?? [editor.read.value().children.length];

    if (options?.replace && options.at) {
      tx.nodes.replace([node], { at: options.at });
    } else {
      tx.nodes.insert([node], { at: targetPath });
    }
    if (stateMode === 'document') {
      tx.records.put(liveBlockDocStateSet, blockId, { $v: 1 });
    }
  });

  return blockId;
};

/** Pure JSON Schema descriptor for stateless `getEditorTools({ blocks: { liveBlock } })`. */
export const liveBlockToolSchema: EditorBlockToolSchema = Object.freeze({
  description:
    'Interactive CSP-safe generative UI block (root, elements, optional state, title, stateMode, optional $record bindings).',
  inputSchema: Object.freeze({
    additionalProperties: false,
    properties: Object.freeze({
      bindings: Object.freeze({
        description:
          'Optional $record workbook bindings (cell, summary, chart, diagramStatus) mapping Records tables into liveBlock state paths.',
        items: Object.freeze({ type: 'object' }),
        type: 'array',
      }),
      patches: Object.freeze({
        description:
          'Optional RFC 6902 patches applied to the current liveBlock spec when patching.',
        items: Object.freeze({
          properties: Object.freeze({
            op: Object.freeze({
              enum: ['add', 'remove', 'replace'],
              type: 'string',
            }),
            path: Object.freeze({ type: 'string' }),
            value: Object.freeze({}),
          }),
          required: Object.freeze(['op', 'path']),
          type: 'object',
        }),
        type: 'array',
      }),
      spec: Object.freeze({
        properties: Object.freeze({
          elements: Object.freeze({ type: 'object' }),
          root: Object.freeze({ type: 'string' }),
          state: Object.freeze({ type: 'object' }),
          subtitle: Object.freeze({ type: 'string' }),
          title: Object.freeze({ type: 'string' }),
        }),
        required: Object.freeze(['root', 'elements']),
        type: 'object',
      }),
      stateMode: Object.freeze({ enum: ['document', 'local'], type: 'string' }),
    }),
    type: 'object',
  }),
});

/**
 * Runtime `EditorBlockToolAdapter` wiring `liveBlock` into unified `editor_edit`
 * and `editor_read` with sanitization, `allowRemoteMediaUrl`, `$record` bindings,
 * and CRDT state read.
 */
export const liveBlockAgentAdapter: EditorBlockToolAdapter = Object.freeze({
  ...liveBlockToolSchema,
  build: (input, ctx) => {
    if (!isPlainRecord(input)) return null;

    const candidate = isPlainRecord(input.spec) ? input.spec : input;
    const sanitized = sanitizeLiveBlockSpec(candidate, {
      allowRemoteMediaUrl: ctx.allowRemoteMediaUrl,
    });

    if (!sanitized) return null;

    const bindings = sanitizeExplainerBindings(input.bindings);

    return {
      ...(bindings.length > 0 ? { bindings } : {}),
      spec: sanitized,
      stateMode: input.stateMode === 'local' ? 'local' : 'document',
      stateVersion: 1,
      title: sanitized.title ?? 'Live block',
    };
  },
  patch: (current, input, ctx) => {
    if (!isPlainRecord(input)) return null;

    const currentEl = current as Partial<LiveBlockElement>;
    const currentSpec = sanitizeLiveBlockSpec(currentEl.spec);
    const currentVersion =
      typeof currentEl.stateVersion === 'number' &&
      Number.isFinite(currentEl.stateVersion)
        ? currentEl.stateVersion
        : 1;

    let nextSpec: LiveBlockSpec | null = null;
    let stateUpdated = false;

    if (Array.isArray(input.patches) && currentSpec) {
      nextSpec = applySafeLiveBlockSpecPatches(currentSpec, input.patches, {
        allowRemoteMediaUrl: ctx.allowRemoteMediaUrl,
      });
      stateUpdated = input.patches.some(
        (patch) =>
          isPlainRecord(patch) &&
          typeof patch.path === 'string' &&
          patch.path.startsWith('/state')
      );
    } else if (isPlainRecord(input.spec)) {
      nextSpec = sanitizeLiveBlockSpec(input.spec, {
        allowRemoteMediaUrl: ctx.allowRemoteMediaUrl,
      });
      stateUpdated = input.spec.state !== undefined;
    } else if (
      currentSpec &&
      (input.stateMode !== undefined || input.bindings !== undefined)
    ) {
      nextSpec = currentSpec;
    }

    if (!nextSpec) return null;

    const nextMode: LiveBlockStateMode =
      input.stateMode === 'local' || input.stateMode === 'document'
        ? input.stateMode
        : currentEl.stateMode === 'local'
          ? 'local'
          : 'document';
    const nextBindings =
      input.bindings !== undefined
        ? sanitizeExplainerBindings(input.bindings)
        : sanitizeExplainerBindings(currentEl.bindings);

    return {
      ...(nextBindings.length > 0 ? { bindings: nextBindings } : {}),
      spec: nextSpec,
      stateMode: nextMode,
      stateVersion: stateUpdated ? currentVersion + 1 : currentVersion,
      title: nextSpec.title ?? currentEl.title ?? 'Live block',
    };
  },
  read: (element, ctx) => {
    const el = element as Partial<LiveBlockElement>;
    const spec = sanitizeLiveBlockSpec(el.spec);

    if (!spec) return null;

    const blockId = typeof el.id === 'string' ? el.id : '';
    const stateMode: LiveBlockStateMode =
      el.stateMode === 'local' ? 'local' : 'document';
    const stateVersion =
      typeof el.stateVersion === 'number' ? el.stateVersion : 1;
    const docRecord =
      stateMode === 'document' && blockId
        ? ctx.read.records.get(liveBlockDocStateSet, blockId)
        : undefined;
    const effectiveState = mergeLiveBlockState(
      spec.state,
      docRecord,
      stateVersion
    );
    const bindings = sanitizeExplainerBindings(el.bindings);

    return {
      ...(bindings.length > 0 ? { bindings } : {}),
      spec,
      state: effectiveState,
      stateMode,
      stateVersion,
    };
  },
});
