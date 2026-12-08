import {
  formatPromptMention,
  parsePromptMessage,
} from '@/registry/components/editor/prompt-message';

/** A color token shared by badges, buttons and checkmarks. */
export type ElementTone =
  | 'amber'
  | 'blue'
  | 'emerald'
  | 'rose'
  | 'violet'
  | 'zinc';

/** A text accent token for the heading and the price. */
export type ElementAccent = 'blue' | 'default' | 'emerald' | 'violet';

/**
 * The Pro Plan card as closed props. Every value is an enum token, a bounded
 * string, a bounded number or a boolean, so the preview renders it with plain
 * React and never injects markup, URLs or raw CSS.
 */
export type ElementPickComponentSpec = Readonly<{
  amount: Readonly<{
    accent: ElementAccent;
    annualDiscountPercent: number;
    billing: 'annual' | 'monthly';
    monthlyPrice: number;
    showSavings: boolean;
  }>;
  features: Readonly<{
    checkTone: 'blue' | 'emerald' | 'violet' | 'zinc';
    density: 'comfortable' | 'compact';
    items: readonly string[];
  }>;
  guarantee: Readonly<{
    align: 'center' | 'left';
    text: string;
    tone: 'blue' | 'emerald' | 'muted';
    visible: boolean;
  }>;
  popular: Readonly<{
    shape: 'pill' | 'tag';
    text: string;
    tone: ElementTone;
    visible: boolean;
  }>;
  pricing: Readonly<{
    padding: 'comfortable' | 'compact' | 'spacious';
    radius: '2xl' | 'lg' | 'md' | 'xl';
    ringTone: 'amber' | 'blue' | 'emerald' | 'none' | 'violet';
    surface: 'dark' | 'default' | 'elevated' | 'subtle';
  }>;
  title: Readonly<{
    accent: ElementAccent;
    size: 'lg' | 'md' | 'xl';
    subtitle: string;
    text: string;
  }>;
  upgrade: Readonly<{
    fullWidth: boolean;
    glow: boolean;
    icon: 'arrow' | 'none' | 'sparkles' | 'zap';
    label: string;
    radius: 'full' | 'lg' | 'md' | 'sm';
    size: 'lg' | 'md' | 'sm';
    tone: ElementTone;
  }>;
}>;

/** One of the seven inspectable elements on the card. */
export type InspectElementId = keyof ElementPickComponentSpec;

type PropsDraft<K extends InspectElementId> = {
  -readonly [
    P in keyof ElementPickComponentSpec[K]
  ]?: ElementPickComponentSpec[K][P];
};

/** A partial prop change per element, as a prompt or a model proposes it. */
export type ElementPatch = Readonly<{
  [K in InspectElementId]?: Partial<ElementPickComponentSpec[K]>;
}>;

/** One prop that a patch changed, formatted for the diff pill and pulse tag. */
export type ElementPropDiff = Readonly<{
  after: string;
  before: string;
  elementId: InspectElementId;
  prop: string;
  tag: string;
}>;

/** Catalog entry for an inspectable element. */
export type InspectElement = Readonly<{
  id: InspectElementId;
  keywords: readonly string[];
  name: string;
  ref: string;
  tag: string;
}>;

export type ElementPickByokConfig = Readonly<{
  apiKey: string;
  endpoint: string;
  model: string;
}>;

export const INITIAL_ELEMENT_PICK_SPEC: ElementPickComponentSpec = {
  amount: {
    accent: 'default',
    annualDiscountPercent: 20,
    billing: 'monthly',
    monthlyPrice: 29,
    showSavings: true,
  },
  features: {
    checkTone: 'zinc',
    density: 'comfortable',
    items: [
      'Unlimited AI workspaces',
      'Real-time multiplayer sync',
      'Custom element inspectors',
      'Priority support & audit log',
    ],
  },
  guarantee: {
    align: 'center',
    text: '14-day free trial · Cancel anytime',
    tone: 'muted',
    visible: true,
  },
  popular: { shape: 'pill', text: 'Most Popular', tone: 'zinc', visible: true },
  pricing: {
    padding: 'comfortable',
    radius: 'xl',
    ringTone: 'none',
    surface: 'default',
  },
  title: {
    accent: 'default',
    size: 'lg',
    subtitle: 'For teams shipping AI workspaces',
    text: 'Pro Plan',
  },
  upgrade: {
    fullWidth: true,
    glow: false,
    icon: 'none',
    label: 'Upgrade',
    radius: 'md',
    size: 'md',
    tone: 'zinc',
  },
};

const element = (
  id: InspectElementId,
  tag: string,
  name: string,
  keywords: readonly string[]
): InspectElement => ({ id, keywords, name, ref: `el:${id}`, tag });

/** The seven inspectable elements, outermost first. */
export const INSPECT_ELEMENTS: readonly InspectElement[] = [
  element('pricing', '<Card#pricing>', 'pricing card', [
    'card',
    'surface',
    'glass',
    'container',
  ]),
  element('popular', '<Badge#popular>', 'popular badge', [
    'badge',
    'popular',
    'ribbon',
  ]),
  element('title', '<Heading#title>', 'plan title', [
    'heading',
    'title',
    'subtitle',
    'headline',
  ]),
  element('amount', '<Price#amount>', 'price', [
    'price',
    'amount',
    'billing',
    'cost',
  ]),
  element('features', '<List#features>', 'feature list', [
    'features',
    'feature',
    'list',
    'checkmarks',
    'bullets',
  ]),
  element('upgrade', '<Button#upgrade>', 'upgrade button', [
    'button',
    'cta',
    'upgrade',
  ]),
  element('guarantee', '<Note#guarantee>', 'trial note', [
    'note',
    'guarantee',
    'trial',
    'footnote',
  ]),
];

const ELEMENT_BY_ID = new Map(INSPECT_ELEMENTS.map((item) => [item.id, item]));

/** Reads the catalog entry for an element id. */
export const getInspectElement = (id: InspectElementId) =>
  ELEMENT_BY_ID.get(id) ?? INSPECT_ELEMENTS[0];

/** Reads the element id behind an `el:<id>` mention ref, if it names one. */
export const readInspectElementRef = (ref: string) =>
  INSPECT_ELEMENTS.find((item) => item.ref === ref)?.id ?? null;

type PropRule =
  | Readonly<{ kind: 'boolean' }>
  | Readonly<{ kind: 'enum'; values: readonly string[] }>
  | Readonly<{ kind: 'list'; max: number; maxItems: number }>
  | Readonly<{ kind: 'number'; max: number; min: number }>
  | Readonly<{ kind: 'text'; max: number }>;

const TONES = ['zinc', 'emerald', 'blue', 'violet', 'amber', 'rose'] as const;
const ACCENTS = ['default', 'emerald', 'blue', 'violet'] as const;
const bool: PropRule = { kind: 'boolean' };
const oneOf = (values: readonly string[]): PropRule => ({
  kind: 'enum',
  values,
});
const text = (max: number): PropRule => ({ kind: 'text', max });

const SCHEMA: {
  [K in InspectElementId]: Readonly<
    Record<keyof ElementPickComponentSpec[K], PropRule>
  >;
} = {
  amount: {
    accent: oneOf(ACCENTS),
    annualDiscountPercent: { kind: 'number', max: 60, min: 0 },
    billing: oneOf(['monthly', 'annual']),
    monthlyPrice: { kind: 'number', max: 999, min: 0 },
    showSavings: bool,
  },
  features: {
    checkTone: oneOf(['zinc', 'emerald', 'blue', 'violet']),
    density: oneOf(['compact', 'comfortable']),
    items: { kind: 'list', max: 48, maxItems: 6 },
  },
  guarantee: {
    align: oneOf(['center', 'left']),
    text: text(60),
    tone: oneOf(['muted', 'emerald', 'blue']),
    visible: bool,
  },
  popular: {
    shape: oneOf(['pill', 'tag']),
    text: text(24),
    tone: oneOf(TONES),
    visible: bool,
  },
  pricing: {
    padding: oneOf(['compact', 'comfortable', 'spacious']),
    radius: oneOf(['md', 'lg', 'xl', '2xl']),
    ringTone: oneOf(['none', 'emerald', 'blue', 'violet', 'amber']),
    surface: oneOf(['default', 'elevated', 'subtle', 'dark']),
  },
  title: {
    accent: oneOf(ACCENTS),
    size: oneOf(['md', 'lg', 'xl']),
    subtitle: text(60),
    text: text(32),
  },
  upgrade: {
    fullWidth: bool,
    glow: bool,
    icon: oneOf(['none', 'arrow', 'sparkles', 'zap']),
    label: text(28),
    radius: oneOf(['sm', 'md', 'lg', 'full']),
    size: oneOf(['sm', 'md', 'lg']),
    tone: oneOf(TONES),
  },
};

// Text lands in React text nodes, which already escape it. Rejecting markup,
// script URLs and handler attributes keeps a hostile model reply visible as an
// error instead of a string someone later pastes into HTML.
const UNSAFE_TEXT =
  /[<>]|\b(?:javascript|data|vbscript):|\bon[a-z]+\s*=|url\(/iu;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const sameValue = (left: unknown, right: unknown) =>
  Array.isArray(left) && Array.isArray(right)
    ? left.length === right.length &&
      left.every((item, index) => item === right[index])
    : left === right;

const isElementId = (key: string): key is InspectElementId =>
  Object.hasOwn(SCHEMA, key);

const checkText = (value: unknown, max: number) => {
  if (typeof value !== 'string') return 'must be text';

  const trimmed = value.trim();

  if (!trimmed) return 'must not be empty';
  if (trimmed.length > max) return `must be ${max} characters or fewer`;
  if (UNSAFE_TEXT.test(trimmed)) return 'contains markup or a script URL';

  return null;
};

const checkValue = (rule: PropRule, value: unknown) => {
  switch (rule.kind) {
    case 'boolean': {
      return typeof value === 'boolean' ? null : 'must be true or false';
    }
    case 'enum': {
      return typeof value === 'string' && rule.values.includes(value)
        ? null
        : `must be one of ${rule.values.join(', ')}`;
    }
    case 'list': {
      if (!Array.isArray(value)) return 'must be a list';
      if (value.length === 0 || value.length > rule.maxItems) {
        return `must hold 1 to ${rule.maxItems} items`;
      }

      for (const item of value) {
        const error = checkText(item, rule.max);

        if (error) return `item ${error}`;
      }
      if (new Set(value).size !== value.length) return 'must not repeat items';

      return null;
    }
    case 'number': {
      return typeof value === 'number' &&
        Number.isInteger(value) &&
        value >= rule.min &&
        value <= rule.max
        ? null
        : `must be a whole number from ${rule.min} to ${rule.max}`;
    }
    default: {
      return checkText(value, rule.max);
    }
  }
};

/** The result of checking a raw patch against the closed schema. */
export type ElementPatchValidation =
  | Readonly<{ error: string; ok: false }>
  | Readonly<{ ok: true; patch: ElementPatch }>;

/**
 * Checks a raw patch, a JSON string or an object, against the closed schema.
 * Unknown elements or props, unsafe text, off-list tokens and out-of-range
 * numbers reject the whole patch.
 */
export function validateElementPatch(
  raw: unknown,
  currentSpec: ElementPickComponentSpec
): ElementPatchValidation {
  let value = raw;

  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      return { error: 'Patch is not valid JSON', ok: false };
    }
  }
  if (isRecord(value) && isRecord(value.patch)) value = value.patch;
  if (!isRecord(value)) return { error: 'Patch must be an object', ok: false };

  const patch: Record<string, Record<string, unknown>> = {};

  for (const [id, props] of Object.entries(value)) {
    if (!isElementId(id)) {
      return { error: `Unknown element "${id}"`, ok: false };
    }
    if (!isRecord(props)) {
      return { error: `${getInspectElement(id).tag} needs props`, ok: false };
    }

    const rules: Readonly<Record<string, PropRule>> = SCHEMA[id];
    const { tag } = getInspectElement(id);
    const clean: Record<string, unknown> = {};

    for (const [prop, propValue] of Object.entries(props)) {
      const rule = Object.hasOwn(rules, prop) ? rules[prop] : undefined;

      if (!rule) return { error: `${tag} has no prop "${prop}"`, ok: false };

      const error = checkValue(rule, propValue);

      if (error) return { error: `${tag}.${prop} ${error}`, ok: false };

      const next = typeof propValue === 'string' ? propValue.trim() : propValue;
      const current: Readonly<Record<string, unknown>> = currentSpec[id];

      if (!sameValue(current[prop], next)) clean[prop] = next;
    }

    if (Object.keys(clean).length > 0) patch[id] = clean;
  }

  return { ok: true, patch };
}

const formatPropValue = (
  id: InspectElementId,
  prop: string,
  value: unknown
) => {
  if (Array.isArray(value)) return `${value.length} items`;
  if (typeof value === 'boolean') {
    if (prop === 'visible') return value ? 'shown' : 'hidden';

    return value ? 'on' : 'off';
  }
  if (typeof value === 'number') {
    return prop === 'monthlyPrice' ? `$${value}` : `${value}%`;
  }
  if (typeof value !== 'string') return '';

  const rules: Readonly<Record<string, PropRule>> = SCHEMA[id];

  return rules[prop]?.kind === 'text' ? `"${value}"` : value;
};

/** Every prop of an element as `[prop, value]` rows for a chip preview. */
export function readElementProps(
  spec: ElementPickComponentSpec,
  id: InspectElementId
): ReadonlyArray<readonly [string, string]> {
  return Object.entries(spec[id]).map(
    ([prop, value]) => [prop, formatPropValue(id, prop, value)] as const
  );
}

/** The short live token readout the hover tag shows, like `md · zinc`. */
export function formatElementTokens(
  spec: ElementPickComponentSpec,
  id: InspectElementId
) {
  switch (id) {
    case 'amount': {
      return `$${spec.amount.monthlyPrice} · ${spec.amount.billing}`;
    }
    case 'features': {
      return `${spec.features.items.length} items · ${spec.features.checkTone}`;
    }
    case 'guarantee': {
      return spec.guarantee.visible ? spec.guarantee.tone : 'hidden';
    }
    case 'popular': {
      return spec.popular.visible
        ? `${spec.popular.shape} · ${spec.popular.tone}`
        : 'hidden';
    }
    case 'pricing': {
      return `${spec.pricing.surface} · ${spec.pricing.radius}`;
    }
    case 'title': {
      return `${spec.title.size} · ${spec.title.accent}`;
    }
    default: {
      return `${spec.upgrade.radius} · ${spec.upgrade.tone}`;
    }
  }
}

const diffTag = (prop: string, before: unknown, after: unknown) => {
  if (Array.isArray(after) && Array.isArray(before)) {
    const delta = after.length - before.length;

    if (delta > 0) return `+${delta} item`;
    if (delta < 0) return `−${-delta} item`;

    return '~items';
  }
  if (typeof after === 'boolean') {
    if (prop === 'visible') return after ? '+shown' : '−hidden';

    return after ? `+${prop}` : `−${prop}`;
  }
  if (typeof after === 'number') {
    return prop === 'monthlyPrice' ? `$${after}` : `${after}%`;
  }
  if (prop === 'radius' && after === 'full') return '+pill';
  if (typeof after === 'string' && /text|label|subtitle/u.test(prop)) {
    return `"${after.length > 14 ? `${after.slice(0, 13)}…` : after}"`;
  }

  return `+${String(after)}`;
};

/** What applying a patch produced. */
export type ElementPatchResult = Readonly<{
  diffs: readonly ElementPropDiff[];
  /** The patch that restores every changed prop. */
  inverse: ElementPatch;
  nextSpec: ElementPickComponentSpec;
  patchedElementIds: readonly InspectElementId[];
  summary: string;
}>;

/** Applies a validated patch and reports each changed prop and its inverse. */
export function applyElementPatch(
  spec: ElementPickComponentSpec,
  patch: ElementPatch
): ElementPatchResult {
  const diffs: ElementPropDiff[] = [];
  const inverse: Record<string, Record<string, unknown>> = {};
  const next: Record<string, unknown> = { ...spec };
  const patched: InspectElementId[] = [];

  for (const { id } of INSPECT_ELEMENTS) {
    const props: Readonly<Record<string, unknown>> | undefined = patch[id];

    if (!props) continue;

    const current: Readonly<Record<string, unknown>> = spec[id];
    const changed: Record<string, unknown> = {};

    for (const [prop, value] of Object.entries(props)) {
      if (value === undefined || sameValue(current[prop], value)) continue;

      changed[prop] = value;
      inverse[id] = { ...inverse[id], [prop]: current[prop] };
      diffs.push({
        after: formatPropValue(id, prop, value),
        before: formatPropValue(id, prop, current[prop]),
        elementId: id,
        prop,
        tag: diffTag(prop, current[prop], value),
      });
    }

    if (Object.keys(changed).length === 0) continue;

    next[id] = { ...current, ...changed };
    patched.push(id);
  }

  const props = `${diffs.length} ${diffs.length === 1 ? 'prop' : 'props'}`;
  const summary =
    patched.length === 0
      ? 'No change'
      : patched.length === 1
        ? `Patched ${getInspectElement(patched[0]).tag} · ${props}`
        : `Patched ${patched.length} elements · ${props}`;

  // `next` copies `spec` and replaces only elements whose props passed the
  // patch type, so it still has the spec's shape.
  return {
    diffs,
    inverse,
    nextSpec: next as ElementPickComponentSpec,
    patchedElementIds: patched,
    summary,
  };
}

const COLOR_WORDS: ReadonlyArray<readonly [RegExp, ElementTone]> = [
  [/\b(?:emerald|green|mint)\b/u, 'emerald'],
  [/\b(?:blue|indigo|sky)\b/u, 'blue'],
  [/\b(?:violet|purple|lilac)\b/u, 'violet'],
  [/\b(?:amber|orange|yellow|gold)\b/u, 'amber'],
  [/\b(?:rose|red|pink)\b/u, 'rose'],
  [/\b(?:zinc|black|gr[ae]y|neutral|mono)\b/u, 'zinc'],
];

const readTone = (clause: string) => {
  let best: { at: number; tone: ElementTone } | null = null;

  for (const [pattern, tone] of COLOR_WORDS) {
    const at = clause.search(pattern);

    if (at !== -1 && (!best || at < best.at)) best = { at, tone };
  }

  return best?.tone ?? null;
};

const readAccent = (clause: string) => {
  const tone = readTone(clause);

  if (tone === 'zinc' || /\b(?:default|plain)\b/u.test(clause)) {
    return 'default';
  }

  return tone === 'emerald' || tone === 'blue' || tone === 'violet'
    ? tone
    : null;
};

const RENAME =
  /\b(?:rename(?:\s+it)?\s+to|change\s+(?:the\s+)?(?:text|label|copy|title|name)\s+to|set\s+(?:the\s+)?(?:text|label|copy)\s+to|call\s+it|label\s+(?:it\s+)?to|text\s+to|say)\s+["'“]?([^"'”]+?)["'”]?\s*$/iu;
const SUBTITLE = /\bsubtitle\s+to\s+["'“]?([^"'”]+?)["'”]?\s*$/iu;
const ADD_FEATURE =
  /\badd\s+(?:a\s+)?(?:feature|item|bullet)s?\s*:?\s+["'“]?([^"'”]+?)["'”]?\s*$/iu;

type Clause = Readonly<{
  lower: string;
  rename: string | null;
  source: string;
}>;

const toClause = (source: string): Clause => {
  const subtitle = SUBTITLE.exec(source);
  const rename = subtitle ? null : RENAME.exec(source);
  const feature = ADD_FEATURE.exec(source);
  const stripped = [subtitle, rename, feature].reduce(
    (current, match) => (match ? current.replace(match[0], ' ') : current),
    source
  );

  return {
    lower: stripped.toLowerCase(),
    rename: rename?.[1]?.trim() || null,
    source,
  };
};

const has = (clause: Clause, pattern: RegExp) => pattern.test(clause.lower);

const HIDE = /\b(?:hide|remove|drop|delete)\b/u;
const SHOW = /\b(?:show|unhide|bring back|restore)\b/u;
const LARGE = /\b(?:large|larger|big|bigger|huge|lg|xl)\b/u;
const SMALL = /\b(?:small|smaller|tiny|sm)\b/u;

const compileUpgrade = (clause: Clause) => {
  const patch: PropsDraft<'upgrade'> = {};
  const tone = readTone(clause.lower);

  if (
    has(clause, /\bpill\b|rounded[\s-]full|fully rounded|\bround(?:ed)?\b/u)
  ) {
    patch.radius = 'full';
  } else if (has(clause, /\b(?:square|sharp|boxy)\b/u)) patch.radius = 'sm';
  if (tone) patch.tone = tone;
  if (has(clause, /\b(?:no|remove|drop)\s+(?:the\s+)?icon\b/u)) {
    patch.icon = 'none';
  } else if (has(clause, /\barrow\b/u)) patch.icon = 'arrow';
  else if (has(clause, /\bsparkles?\b/u)) patch.icon = 'sparkles';
  else if (has(clause, /\b(?:zap|bolt|lightning)\b/u)) patch.icon = 'zap';
  if (has(clause, /\b(?:no|remove|drop)\s+(?:the\s+)?(?:glow|shadow)\b/u)) {
    patch.glow = false;
  } else if (has(clause, /\b(?:glow|shadow|shine|pop)\b/u)) patch.glow = true;
  if (has(clause, LARGE)) patch.size = 'lg';
  else if (has(clause, SMALL) || has(clause, /\bcompact\b/u)) patch.size = 'sm';
  if (has(clause, /\bfull[\s-]width\b|\bwide\b|\bstretch/u)) {
    patch.fullWidth = true;
  } else if (has(clause, /\b(?:inline|narrow|fit)\b/u)) patch.fullWidth = false;
  if (clause.rename) patch.label = clause.rename;

  return patch;
};

const compilePopular = (clause: Clause) => {
  const patch: PropsDraft<'popular'> = {};
  const tone = readTone(clause.lower);

  if (has(clause, SHOW)) patch.visible = true;
  else if (has(clause, HIDE)) patch.visible = false;
  if (tone) patch.tone = tone;
  if (has(clause, /\bpill\b|\bround/u)) patch.shape = 'pill';
  else if (has(clause, /\b(?:tag|square|ribbon)\b/u)) patch.shape = 'tag';
  if (clause.rename) {
    patch.text = clause.rename;
    patch.visible = true;
  }

  return patch;
};

const compileTitle = (clause: Clause) => {
  const patch: PropsDraft<'title'> = {};
  const accent = readAccent(clause.lower);
  const subtitle = SUBTITLE.exec(clause.source);

  if (accent) patch.accent = accent;
  if (has(clause, LARGE)) patch.size = 'xl';
  else if (has(clause, SMALL)) patch.size = 'md';
  if (clause.rename) patch.text = clause.rename;
  if (subtitle?.[1]) patch.subtitle = subtitle[1].trim();

  return patch;
};

const compileAmount = (clause: Clause) => {
  const patch: PropsDraft<'amount'> = {};
  const price =
    /\$\s?(\d{1,3})\b/u.exec(clause.lower) ??
    /\bprice\s+(?:to\s+)?(\d{1,3})\b/u.exec(clause.lower);
  const discount = /\b(\d{1,2})\s?%/u.exec(clause.lower);
  const accent = readAccent(clause.lower);

  if (price) patch.monthlyPrice = Number(price[1]);
  if (discount) patch.annualDiscountPercent = Number(discount[1]);
  if (has(clause, /\b(?:annual|annually|yearly|year)\b/u)) {
    patch.billing = 'annual';
  } else if (has(clause, /\b(?:monthly|month)\b/u)) patch.billing = 'monthly';
  if (has(clause, /\b(?:hide|no|remove)\s+(?:the\s+)?savings?\b/u)) {
    patch.showSavings = false;
  } else if (has(clause, /\bsavings?\b/u)) patch.showSavings = true;
  if (accent) patch.accent = accent;

  return patch;
};

const compileFeatures = (clause: Clause, spec: ElementPickComponentSpec) => {
  const patch: PropsDraft<'features'> = {};
  const feature = ADD_FEATURE.exec(clause.source);
  const tone = readTone(clause.lower);
  const { items } = spec.features;

  const added = feature?.[1]?.trim();

  if (added && items.length < 6 && !items.includes(added)) {
    patch.items = [...items, added];
  } else if (
    has(clause, /\b(?:remove|drop)\s+(?:the\s+)?last\b/u) &&
    items.length > 1
  ) {
    patch.items = items.slice(0, -1);
  }
  if (
    tone === 'zinc' ||
    tone === 'emerald' ||
    tone === 'blue' ||
    tone === 'violet'
  ) {
    patch.checkTone = tone;
  }
  if (has(clause, /\b(?:compact|tight|dense)\b/u)) patch.density = 'compact';
  else if (has(clause, /\b(?:comfortable|roomy|airy|spacious)\b/u)) {
    patch.density = 'comfortable';
  }

  return patch;
};

const compileGuarantee = (clause: Clause) => {
  const patch: PropsDraft<'guarantee'> = {};
  const tone = readTone(clause.lower);

  if (has(clause, SHOW)) patch.visible = true;
  else if (has(clause, HIDE)) patch.visible = false;
  if (tone === 'emerald' || tone === 'blue') patch.tone = tone;
  else if (tone === 'zinc' || has(clause, /\bmuted\b/u)) patch.tone = 'muted';
  if (has(clause, /\bleft\b/u)) patch.align = 'left';
  else if (has(clause, /\bcent(?:er|re)\b/u)) patch.align = 'center';
  if (clause.rename) {
    patch.text = clause.rename;
    patch.visible = true;
  }

  return patch;
};

const compilePricing = (clause: Clause) => {
  const patch: PropsDraft<'pricing'> = {};
  const tone = readTone(clause.lower);

  if (has(clause, /\b(?:dark|glass|night|midnight)\b/u)) patch.surface = 'dark';
  else if (has(clause, /\b(?:elevated|elevate|lift|float|shadow)\b/u)) {
    patch.surface = 'elevated';
  } else if (has(clause, /\b(?:subtle|flat|muted)\b/u)) {
    patch.surface = 'subtle';
  } else if (has(clause, /\b(?:light|default|plain)\b/u)) {
    patch.surface = 'default';
  }
  if (
    has(clause, /\b(?:no|remove|drop)\s+(?:the\s+)?(?:ring|border|outline)\b/u)
  ) {
    patch.ringTone = 'none';
  } else if (tone && tone !== 'zinc' && tone !== 'rose') patch.ringTone = tone;
  if (has(clause, /\b(?:rounder|more rounded|2xl|soft)\b/u)) {
    patch.radius = '2xl';
  } else if (has(clause, /\b(?:square|sharp|tighter corners)\b/u)) {
    patch.radius = 'md';
  }
  if (has(clause, /\b(?:spacious|roomy|airy|more padding)\b/u)) {
    patch.padding = 'spacious';
  } else if (has(clause, /\b(?:compact|tight|dense)\b/u)) {
    patch.padding = 'compact';
  }

  return patch;
};

const COMPILERS: {
  [K in InspectElementId]: (
    clause: Clause,
    spec: ElementPickComponentSpec
  ) => Partial<ElementPickComponentSpec[K]>;
} = {
  amount: compileAmount,
  features: compileFeatures,
  guarantee: compileGuarantee,
  popular: compilePopular,
  pricing: compilePricing,
  title: compileTitle,
  upgrade: compileUpgrade,
};

const compile = (
  id: InspectElementId,
  clause: Clause,
  spec: ElementPickComponentSpec
): ElementPatch => {
  const props = COMPILERS[id](clause, spec);

  return Object.keys(props).length > 0 ? { [id]: props } : {};
};

const inferTargets = (lower: string): InspectElementId[] =>
  INSPECT_ELEMENTS.filter(
    (item) =>
      item.keywords.some((word) =>
        new RegExp(`\\b${word}\\b`, 'u').test(lower)
      ) ||
      lower.includes(item.tag.toLowerCase()) ||
      lower.includes(`#${item.id}`)
  ).map((item) => item.id);

// An untargeted prompt goes to the first element whose compiler understands
// it, so "set price to $49" reaches the price and "add arrow" the button.
const FALLBACK_ORDER: readonly InspectElementId[] = [
  'upgrade',
  'amount',
  'features',
  'popular',
  'title',
  'guarantee',
  'pricing',
];

/** What a composer message asks the card to do. */
export type ElementPromptPlan = Readonly<{
  patch: ElementPatch;
  /** One plain sentence for the assistant turn. */
  reply: string;
  targets: readonly InspectElementId[];
}>;

const isEmptyPatch = (patch: ElementPatch) => Object.keys(patch).length === 0;

const listNames = (ids: readonly InspectElementId[]) => {
  const names = ids.map((id) => `the ${getInspectElement(id).name}`);

  return names.length <= 2
    ? names.join(' and ')
    : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
};

/**
 * Compiles a composer message into a patch. Element chips win; without a chip
 * the element is inferred from its name, then from what the words can change.
 * Text after a chip, up to the next chip, applies to that chip's element.
 */
export function parseElementPrompt(
  message: string,
  spec: ElementPickComponentSpec
): ElementPromptPlan {
  const parts = parsePromptMessage(message);
  const lead: string[] = [];
  const segments: Array<{ id: InspectElementId; text: string[] }> = [];

  for (const part of parts) {
    const id = part.type === 'mention' ? readInspectElementRef(part.ref) : null;

    if (id) {
      if (!segments.some((segment) => segment.id === id)) {
        segments.push({ id, text: [] });
      }
    } else {
      const words =
        part.type === 'mention'
          ? part.label
          : part.type === 'cite'
            ? (part.cite.comment ?? part.cite.text)
            : part.text;

      (segments.at(-1)?.text ?? lead).push(words);
    }
  }

  const whole = parts
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join(' ')
    .trim();
  const patch: { -readonly [K in InspectElementId]?: ElementPatch[K] } = {};
  let targets: InspectElementId[] = segments.map((segment) => segment.id);

  if (targets.length > 0) {
    for (const segment of segments) {
      const own = compile(
        segment.id,
        toClause(`${lead.join(' ')} ${segment.text.join(' ')}`.trim()),
        spec
      );

      Object.assign(
        patch,
        isEmptyPatch(own) ? compile(segment.id, toClause(whole), spec) : own
      );
    }
  } else {
    const clause = toClause(whole);

    targets = inferTargets(clause.lower);
    for (const id of targets) {
      Object.assign(patch, compile(id, clause, spec));
    }

    if (isEmptyPatch(patch)) {
      const fallback = FALLBACK_ORDER.find(
        (id) => !isEmptyPatch(compile(id, clause, spec))
      );

      if (fallback) {
        targets = [fallback];
        Object.assign(patch, compile(fallback, clause, spec));
      }
    }
  }

  if (!isEmptyPatch(patch)) {
    const touched = targets.filter((id) => id in patch);

    return {
      patch,
      reply: `Done. Updated ${listNames(touched)}.`,
      targets: touched,
    };
  }
  if (targets.length === 0) {
    return {
      patch: {},
      reply:
        'Pick an element first: turn on Inspect and click it, or type @. Then say what to change, like "make it a pill".',
      targets,
    };
  }

  const hint = suggestElementPrompts(targets)[0]?.prompt ?? 'make it emerald';

  return {
    patch: {},
    reply: `Not sure what to change on ${listNames(targets)}. Try "${hint}".`,
    targets,
  };
}

/** A one-click prompt shown above the composer. */
export type ElementPromptSuggestion = Readonly<{
  label: string;
  /** Text appended to the draft, or a whole message when no chip is in it. */
  prompt: string;
}>;

const SUGGESTIONS: { [K in InspectElementId]: readonly string[] } = {
  amount: ['set price to $49', 'annual billing', 'emerald accent'],
  features: ['add feature SSO & SCIM', 'emerald checks', 'compact'],
  guarantee: ['change text to 30-day money-back', 'emerald', 'hide'],
  popular: ['switch to violet', 'change text to Best Value'],
  pricing: ['dark surface + elevated', 'add emerald ring'],
  title: ['rename to Pro Studio', 'make it violet + large'],
  upgrade: ['make pill + emerald', 'rename to Start Pro', 'add arrow + glow'],
};

/**
 * Prompt suggestions for the elements in the draft, last chip first. With no
 * element in the draft, the suggestions carry their own chip or element name.
 */
export function suggestElementPrompts(
  targets: readonly InspectElementId[]
): readonly ElementPromptSuggestion[] {
  const last = targets.at(-1);

  if (!last) {
    const button = getInspectElement('upgrade');

    return [
      {
        label: 'Upgrade pill + emerald',
        prompt: `make ${formatPromptMention({ label: button.tag, ref: button.ref })} pill + emerald`,
      },
      { label: 'Dark glass card', prompt: 'dark glass card' },
      { label: 'Price $49', prompt: 'set price to $49' },
    ];
  }

  return SUGGESTIONS[last].map((prompt) => ({ label: prompt, prompt }));
}

/** Element ids referenced by chips in a draft, in chip order. */
export function readDraftTargets(message: string): readonly InspectElementId[] {
  const ids: InspectElementId[] = [];

  for (const part of parsePromptMessage(message)) {
    const id = part.type === 'mention' ? readInspectElementRef(part.ref) : null;

    if (id && !ids.includes(id)) ids.push(id);
  }

  return ids;
}

const BYOK_SYSTEM_PROMPT = `You edit a pricing card through closed props. Reply with JSON only: {"patch": {<elementId>: {<prop>: <value>}}}. Include only props that change.
Elements and props:
pricing: surface default|elevated|subtle|dark, radius md|lg|xl|2xl, ringTone none|emerald|blue|violet|amber, padding compact|comfortable|spacious
popular: visible boolean, text string<=24, tone zinc|emerald|blue|violet|amber|rose, shape pill|tag
title: text string<=32, subtitle string<=60, size md|lg|xl, accent default|emerald|blue|violet
amount: monthlyPrice integer 0-999, annualDiscountPercent integer 0-60, billing monthly|annual, accent default|emerald|blue|violet, showSavings boolean
features: items string[] 1-6 items each<=48, checkTone zinc|emerald|blue|violet, density compact|comfortable
upgrade: label string<=28, radius sm|md|lg|full, tone zinc|emerald|blue|violet|amber|rose, icon none|arrow|sparkles|zap, size sm|md|lg, glow boolean, fullWidth boolean
guarantee: visible boolean, text string<=60, tone muted|emerald|blue, align center|left
Mentions look like <mention ref="el:upgrade">...</mention>; el:<id> names the element. Never return HTML, CSS or URLs.`;

/**
 * Asks an OpenAI-compatible endpoint for a JSON patch. The reply always goes
 * through `validateElementPatch`, so a model can only pick closed tokens.
 */
export async function requestByokElementPatch(
  config: ElementPickByokConfig,
  prompt: string,
  spec: ElementPickComponentSpec,
  signal?: AbortSignal
): Promise<ElementPatchValidation> {
  const response = await fetch(
    `${config.endpoint.replace(/\/+$/u, '')}/chat/completions`,
    {
      body: JSON.stringify({
        messages: [
          { content: BYOK_SYSTEM_PROMPT, role: 'system' },
          {
            content: `Current props: ${JSON.stringify(spec)}\n\nRequest: ${prompt}`,
            role: 'user',
          },
        ],
        model: config.model,
        response_format: { type: 'json_object' },
        temperature: 0,
      }),
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
      signal,
    }
  );

  if (!response.ok) throw new Error(`AI request failed (${response.status})`);

  const payload: unknown = await response.json();
  const content =
    isRecord(payload) &&
    Array.isArray(payload.choices) &&
    isRecord(payload.choices[0]) &&
    isRecord(payload.choices[0].message)
      ? payload.choices[0].message.content
      : null;

  return validateElementPatch(content, spec);
}
