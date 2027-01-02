import { isRecord } from '../internal/engine-kit';
import { hasControlChar, LONE_SURROGATE_RE } from '../safety/untrusted';
import {
  type CheckSvg,
  FORBIDDEN_KEYS,
  validateExplainerDiagramSource,
  interpolateExplainerLatex,
} from './source-validation';

/** Maximum serialized byte size allowed for a live block spec (64 KiB). */
export const MAX_LIVE_BLOCK_BYTES = 64 * 1024;
/** Maximum tree nesting depth allowed for a live block spec. */
export const MAX_LIVE_BLOCK_DEPTH = 12;
/** Maximum expanded element count allowed for a live block spec. */
export const MAX_LIVE_BLOCK_NODES = 120;
/** Maximum repeated items expanded by a single `repeat` element. */
export const MAX_LIVE_BLOCK_REPEAT_ITEMS = 50;
/** Maximum array index allowed in live block JSON Pointer state paths. */
export const MAX_LIVE_BLOCK_ARRAY_INDEX = 100;

/** State persistence scope for a live block (`document` shared CRDT or `local` session). */
export type LiveBlockStateMode = 'document' | 'local';
/** Security role checked when validating a resolved live block URL sink. */
export type LiveBlockUrlRole = 'action' | 'image' | 'media' | 'navigation';
/** Pure function registered in the live block `$computed` allowlist. */
export type LiveBlockComputedFunction = (
  args: Record<string, unknown>
) => unknown;
/** Allowed RFC 6902 patch operation for live block spec streaming. */
export type LiveBlockPatchOp = 'add' | 'remove' | 'replace';
/** Sanitized RFC 6902 patch entry accepted by live block SpecStream helpers. */
export type LiveBlockPatch = {
  op: LiveBlockPatchOp;
  path: string;
  value?: unknown;
};
/** Plain JSON state dictionary bound to a live block spec. */
export type LiveBlockStateModel = Record<string, unknown>;
/** Runtime-neutral element node inside a live block spec graph. */
export type LiveBlockUIElement = {
  children?: string[];
  on?: Record<string, unknown>;
  props: Record<string, unknown>;
  repeat?: {
    key?: string;
    statePath: unknown;
  };
  slots?: Record<string, string[]>;
  type: string;
  visible?: unknown;
};
/** Runtime-neutral live block spec graph shape validated by `platejs/explainer`. */
export type LiveBlockSpecShape = {
  elements: Record<string, LiveBlockUIElement>;
  root: string;
  /** Structural schema version stamped once legacy card/layout normalization completes. */
  schemaVersion?: number;
  state?: LiveBlockStateModel;
  subtitle?: string;
  title?: string;
};
/** Expression-resolution context passed into prop and visibility callbacks. */
export type LiveBlockPropResolutionContext = {
  functions?: Record<string, LiveBlockComputedFunction>;
  repeatIndex?: number;
  repeatItem?: unknown;
  stateModel: LiveBlockStateModel;
};
/** Callback resolving dynamic prop expressions (`$state`, `$template`, `$cond`, `$computed`). */
export type LiveBlockPropResolver = (
  props: Record<string, unknown>,
  ctx: LiveBlockPropResolutionContext
) => Record<string, unknown>;
/** Callback evaluating an element's `visible` condition against resolved state. */
export type LiveBlockVisibilityEvaluator = (
  visible: unknown,
  ctx: LiveBlockPropResolutionContext
) => boolean;
/** Callback reading a JSON Pointer path from a live block state model. */
export type LiveBlockPathReader = (
  state: LiveBlockStateModel,
  path: string
) => unknown;
/** Options configuring `sanitizeLiveBlockSpecCore`. */
export type SanitizeLiveBlockCoreOptions = Readonly<{
  allowRemoteMediaUrl?: (url: string) => boolean;
  allowedComponents: ReadonlySet<string>;
  /** Checks raw SVG in a `Diagram`. Without it a spec that holds raw SVG is refused. */
  checkSvg?: CheckSvg;
  effectiveState?: LiveBlockStateModel;
  getByPath?: LiveBlockPathReader;
  maxBytes?: number;
  maxDepth?: number;
  maxNodes?: number;
  maxRepeatItems?: number;
  resolveElementProps: LiveBlockPropResolver;
}>;

const FORBIDDEN_ACTIONS = new Set([
  'eval',
  'exec',
  'navigate',
  'openUrl',
  'script',
]);
const NAVIGATION_DISALLOWED_SCHEMES = new Set(
  ['blob', 'data', 'filesystem', 'javascript', 'vbscript'].map(
    (scheme) => `${scheme}:`
  )
);
const NAVIGATION_ALLOWED_SCHEMES = new Set(['http:', 'https:', 'mailto:']);
const MEDIA_ALLOWED_SCHEMES = new Set(['blob:', 'http:', 'https:']);
const RASTER_DATA_IMAGE_RE =
  /^data:image\/(?:avif|bmp|gif|jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/i;
const SCHEME_PREFIX_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*:)/;

export const CANONICAL_INDEX_RE = /^(?:0|[1-9]\d*)$/;

const URL_SINK_ROLES: Readonly<Record<string, LiveBlockUrlRole>> =
  Object.assign(Object.create(null), {
    action: 'action',
    formAction: 'action',
    href: 'navigation',
    poster: 'image',
    src: 'image',
  });

export const decodeJsonPointerSegment = (segment: string): string =>
  segment.replaceAll('~1', '/').replaceAll('~0', '~');

/**
 * Validate and normalize a JSON Pointer state path before touching any state
 * object. Blocks prototype keys and sparse array DoS.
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
 * Read a JSON Pointer path from a live block state model without traversing
 * prototype properties.
 */
export const getLiveBlockStateByPath = (
  state: LiveBlockStateModel,
  rawPath: string
): unknown => {
  const safePath = sanitizeStatePath(rawPath);
  if (!safePath) return undefined;

  let current: unknown = state;
  for (const rawSegment of safePath.slice(1).split('/')) {
    const seg = decodeJsonPointerSegment(rawSegment);
    if (Array.isArray(current)) {
      if (!CANONICAL_INDEX_RE.test(seg)) return undefined;
      current = current[Number(seg)];
    } else if (isRecord(current) && Object.hasOwn(current, seg)) {
      current = current[seg];
    } else {
      return undefined;
    }
  }

  return current;
};

/**
 * Strict URL allowlist aligned with Plate's `urlPolicy` semantics. Must be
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

export const toNumber = (value: unknown, fallback = 0): number => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
};

/** Allowlisted `$computed` functions stored on a null-prototype map. */
export const LIVE_BLOCK_COMPUTED_FUNCTIONS: Record<
  string,
  LiveBlockComputedFunction
> = Object.assign(
  Object.create(null) as Record<string, LiveBlockComputedFunction>,
  {
    add: (args: Record<string, unknown>) => toNumber(args.a) + toNumber(args.b),
    countMatching: (args: Record<string, unknown>) => {
      const items = Array.isArray(args.items) ? args.items : [];
      const field = typeof args.field === 'string' ? args.field : 'status';
      const expected = args.equals;
      let count = 0;

      for (const item of items) {
        if (isRecord(item) && item[field] === expected) {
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
        tiers.find((item) => isRecord(item) && item.id === selectedTier) ??
        tiers[0];
      const base = isRecord(tier) ? toNumber(tier.monthlyPrice, 0) : 0;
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
  }
);

export const hasForbiddenKeyDeep = (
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

export const cloneSanitizedValue = (value: unknown, depth = 0): unknown => {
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
  if (!isRecord(value)) return undefined;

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
  if (!isRecord(rawBinding)) return null;
  if (typeof rawBinding.action !== 'string' || rawBinding.action.length === 0) {
    return null;
  }
  if (FORBIDDEN_ACTIONS.has(rawBinding.action)) return null;

  const params = isRecord(rawBinding.params)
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

  return {
    action: rawBinding.action,
    ...(params ? { params } : {}),
  };
};

const sanitizeElementEvents = (
  rawOn: unknown
): Record<string, unknown> | undefined => {
  if (!isRecord(rawOn)) return undefined;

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

/**
 * Pure runtime-neutral validator and sanitizer for a live block spec graph.
 * Enforces byte, depth, expanded-node, and repeat-item budgets, prototype-key
 * bans, URL allowlists, and post-resolution Diagram/Formula safety.
 */
export const sanitizeLiveBlockSpecCore = (
  raw: unknown,
  options: SanitizeLiveBlockCoreOptions
): LiveBlockSpecShape | null => {
  if (!isRecord(raw)) return null;
  if (hasForbiddenKeyDeep(raw, new Set(), 0)) return null;

  const maxBytes = options.maxBytes ?? MAX_LIVE_BLOCK_BYTES;
  const maxDepth = options.maxDepth ?? MAX_LIVE_BLOCK_DEPTH;
  const maxNodes = options.maxNodes ?? MAX_LIVE_BLOCK_NODES;
  const maxRepeatItems = options.maxRepeatItems ?? MAX_LIVE_BLOCK_REPEAT_ITEMS;
  const readPath = options.getByPath ?? getLiveBlockStateByPath;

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
  if (!isRecord(rawElements) || !Object.hasOwn(rawElements, root)) {
    return null;
  }

  const state: LiveBlockStateModel = isRecord(raw.state)
    ? (cloneSanitizedValue(raw.state) as LiveBlockStateModel)
    : {};
  const effectiveState = options.effectiveState ?? state;
  const sanitizedElements: Record<string, LiveBlockUIElement> = {};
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
    if (!isRecord(rawEl)) return false;

    const { type } = rawEl;
    if (typeof type !== 'string' || !options.allowedComponents.has(type)) {
      return false;
    }

    if (rawEl.slots !== undefined) return false;

    expandedCount += 1;
    if (expandedCount > maxNodes) return false;

    const rawProps = isRecord(rawEl.props) ? rawEl.props : {};
    const cleanedProps = (cloneSanitizedValue(rawProps) ?? {}) as Record<
      string,
      unknown
    >;

    const resolvedProps = options.resolveElementProps(cleanedProps, {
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
          allowRemoteMediaUrl: options.allowRemoteMediaUrl,
        })
      ) {
        return false;
      }
    }

    if (type === 'Diagram') {
      const resolvedSource = resolvedProps.source ?? resolvedProps.svg;
      if (resolvedSource !== undefined && resolvedSource !== '') {
        const diagramCheck = validateExplainerDiagramSource(
          resolvedSource,
          'auto',
          options.checkSvg
        );
        if (!diagramCheck.ok) return false;
      }
    }
    if (type === 'Formula') {
      const resolvedLatex = resolvedProps.latex;
      if (resolvedLatex !== undefined && resolvedLatex !== '') {
        const resolvedParams = isRecord(resolvedProps.params)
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

    let repeatSpec: { key?: string; statePath: string } | undefined;

    if (rawEl.repeat !== undefined) {
      if (!isRecord(rawEl.repeat)) return false;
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
        ? cloneSanitizedValue(rawEl.visible)
        : undefined;

    if (!Object.hasOwn(sanitizedElements, elementKey)) {
      sanitizedElements[elementKey] = {
        children,
        ...(sanitizedOn ? { on: sanitizedOn } : {}),
        props: cleanedProps,
        ...(repeatSpec ? { repeat: repeatSpec } : {}),
        type,
        ...(sanitizedVisible !== undefined
          ? { visible: sanitizedVisible }
          : {}),
      };
    }

    ancestors.add(elementKey);

    if (repeatSpec) {
      const rawItems = readPath(effectiveState, repeatSpec.statePath);
      const items = Array.isArray(rawItems) ? rawItems : [];

      if (items.length > maxRepeatItems) {
        ancestors.delete(elementKey);
        return false;
      }

      if (items.length === 0) {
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

  const schemaVersion =
    typeof raw.schemaVersion === 'number' &&
    Number.isInteger(raw.schemaVersion) &&
    raw.schemaVersion >= 1
      ? raw.schemaVersion
      : undefined;

  return {
    elements: sanitizedElements,
    root,
    ...(schemaVersion !== undefined ? { schemaVersion } : {}),
    state,
    ...(typeof raw.subtitle === 'string'
      ? { subtitle: raw.subtitle.slice(0, 240) }
      : {}),
    ...(typeof raw.title === 'string'
      ? { title: raw.title.slice(0, 120) }
      : {}),
  };
};
