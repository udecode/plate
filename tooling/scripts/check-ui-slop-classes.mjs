import { splitVariant } from './check-ui-slop-jsx.mjs';

const SINGLE_SIDE_BORDER_WIDTH_RE =
  /^border-([lrtbse])(?:-(?:[1-9]\d*|\[[^\]]+\]))?$/;
const FULL_BORDER_WIDTH_RE = /^border(?:-(?:[1-9]\d*|\[[^\]]+\]))?$/;
const AXIS_BORDER_WIDTH_RE = /^border-([xy])(?:-(?:[1-9]\d*|\[[^\]]+\]))?$/;

const ROUNDED_ALL_NON_ZERO_RE =
  /^rounded(?:-(?:xs|sm|md|lg|xl|2xl|3xl|4xl|full|\[[^\]]+\]))?$/;
const ROUNDED_SIDE_NON_ZERO_RE =
  /^rounded-([lrtbse]|tl|tr|bl|br|ss|se|es|ee)-(?:xs|sm|md|lg|xl|2xl|3xl|4xl|full|\[[^\]]+\])$/;
const ROUNDED_SIDE_ZERO_RE =
  /^rounded-([lrtbse]|tl|tr|bl|br|ss|se|es|ee)-none$/;

const SIDE_TOUCHING_ROUNDED = {
  b: new Set(['b', 'bl', 'br', 'l', 'r', 's', 'e', 'es', 'ee']),
  e: new Set(['e', 'r', 'tr', 'br', 'se', 'ee', 't', 'b']),
  l: new Set(['l', 's', 'tl', 'bl', 'ss', 'es', 't', 'b']),
  r: new Set(['r', 'e', 'tr', 'br', 'se', 'ee', 't', 'b']),
  s: new Set(['s', 'l', 'tl', 'bl', 'ss', 'es', 't', 'b']),
  t: new Set(['t', 'tl', 'tr', 'ss', 'se', 'l', 'r', 's', 'e']),
};

const SIDE_ZERO_OVERRIDE = {
  b: new Set(['b']),
  e: new Set(['e', 'r']),
  l: new Set(['l', 's']),
  r: new Set(['r', 'e']),
  s: new Set(['s', 'l']),
  t: new Set(['t']),
};

const SIDE_OPPOSITE_CORNER_PAIRS = {
  b: [
    ['bl', 'br'],
    ['es', 'ee'],
  ],
  e: [
    ['tr', 'br'],
    ['se', 'ee'],
  ],
  l: [
    ['tl', 'bl'],
    ['ss', 'es'],
  ],
  r: [
    ['tr', 'br'],
    ['se', 'ee'],
  ],
  s: [
    ['tl', 'bl'],
    ['ss', 'es'],
  ],
  t: [
    ['tl', 'tr'],
    ['ss', 'se'],
  ],
};

export const BORDER_FIX_HINT =
  'Square the bordered side (e.g. rounded-s-none rounded-e-md border-s-2) or use a full border (e.g. rounded-md border border-blue-500/20).';

export const EDITOR_MOTION_CLASS_RULES = [
  {
    base: 'transition-all',
    fix: 'Animate only explicit GPU properties (`transition-transform`, `transition-opacity`, `transition-colors`, or `transition-[...]`) instead of `transition-all`.',
  },
  {
    base: 'scale-0',
    fix: 'Start popovers and overlays from `scale-95` + opacity instead of `scale-0`.',
  },
  {
    base: 'ease-in',
    fix: 'Use an ease-out curve (`ease-out` or `cubic-bezier(0.23, 1, 0.32, 1)`) instead of `ease-in`.',
  },
];

export const EDITOR_MOTION_CSS_RULES = [
  {
    fix: 'Animate only explicit GPU properties (`transform`, `opacity`, `clip-path`) instead of `transition: all`.',
    label: 'transition: all',
    re: /\btransition\s*:\s*['"`]?\s*all\b/giu,
  },
  {
    fix: 'Start popovers and overlays from `scale(0.95)` + opacity instead of `scale(0)`.',
    label: 'scale(0)',
    re: /\bscale\(\s*0\s*\)/giu,
  },
];

export const EDITOR_MOTION_CODE_RULES = [
  {
    fix: 'Keep editor animations interruptible with CSS transitions or data-state attributes instead of `isAnimating` locks.',
    label: 'isAnimating',
    re: /\bisAnimating\b/gu,
  },
  {
    fix: 'Keep editor animations interruptible without `onAnimationEnd` handlers.',
    label: 'onAnimationEnd',
    re: /\bonAnimationEnd\b/gu,
  },
];

function checkTokenBucket(tokens) {
  if (tokens.length < 2) return null;

  let hasFullBorder = false;
  let hasBorderX = false;
  let hasBorderY = false;
  const sideBorders = new Map();
  let hasRoundedAll = false;
  let hasRoundedNone = false;
  const roundedSides = new Set();
  const zeroSides = new Set();

  for (const tok of tokens) {
    if (FULL_BORDER_WIDTH_RE.test(tok)) {
      hasFullBorder = true;
      continue;
    }
    const axisMatch = AXIS_BORDER_WIDTH_RE.exec(tok);
    if (axisMatch) {
      if (axisMatch[1] === 'x') hasBorderX = true;
      if (axisMatch[1] === 'y') hasBorderY = true;
      continue;
    }
    const sideMatch = SINGLE_SIDE_BORDER_WIDTH_RE.exec(tok);
    if (sideMatch) {
      sideBorders.set(sideMatch[1], tok);
      continue;
    }
    if (tok === 'rounded-none') {
      hasRoundedNone = true;
      hasRoundedAll = false;
      continue;
    }
    if (ROUNDED_ALL_NON_ZERO_RE.test(tok)) {
      hasRoundedAll = true;
      hasRoundedNone = false;
      continue;
    }
    const rZero = ROUNDED_SIDE_ZERO_RE.exec(tok);
    if (rZero) {
      zeroSides.add(rZero[1]);
      continue;
    }
    const rSide = ROUNDED_SIDE_NON_ZERO_RE.exec(tok);
    if (rSide) {
      roundedSides.add(rSide[1]);
    }
  }

  if (hasFullBorder || sideBorders.size === 0) return null;
  if (hasBorderX && hasBorderY) return null;

  for (const [side, borderToken] of sideBorders) {
    const isVerticalSide =
      side === 'l' || side === 'r' || side === 's' || side === 'e';
    const hasPerpendicular = isVerticalSide
      ? hasBorderY || (sideBorders.has('t') && sideBorders.has('b'))
      : hasBorderX ||
        (sideBorders.has('l') && sideBorders.has('r')) ||
        (sideBorders.has('s') && sideBorders.has('e'));
    if (hasPerpendicular) continue;

    const squaredByZero =
      hasRoundedNone ||
      [...SIDE_ZERO_OVERRIDE[side]].some((z) => zeroSides.has(z)) ||
      SIDE_OPPOSITE_CORNER_PAIRS[side].some((pair) =>
        pair.every((c) => zeroSides.has(c))
      );

    if (squaredByZero) continue;

    const touchesRounded =
      hasRoundedAll ||
      [...roundedSides].some((r) => SIDE_TOUCHING_ROUNDED[side].has(r));

    if (touchesRounded) {
      return `curved single-side border "${borderToken}" combined with rounded corners on the same side`;
    }
  }

  return null;
}

export function findCurvedSingleSideBorderInClasses(classString) {
  const rawTokens = classString
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (rawTokens.length < 2) return null;

  const byVariant = new Map();
  for (const token of rawTokens) {
    const { base, variant } = splitVariant(token);
    const list = byVariant.get(variant) ?? [];
    list.push(base);
    byVariant.set(variant, list);
  }

  for (const tokens of byVariant.values()) {
    const issue = checkTokenBucket(tokens);
    if (issue) return issue;
  }

  return null;
}

function hasThickSingleSideBorder(value) {
  for (const raw of value.split(/\s+/)) {
    const { base } = splitVariant(raw.trim());
    if (/^border-[lrtbse]-(?:[2-9]|\d{2,}|\[[^\]]+\])$/.test(base)) {
      return true;
    }
  }
  return false;
}

function hasUnsquaredRounded(value) {
  let rounded = false;
  for (const raw of value.split(/\s+/)) {
    const { base, variant } = splitVariant(raw.trim());
    if (variant !== '') continue;
    if (base === 'rounded-none') rounded = false;
    else if (
      ROUNDED_ALL_NON_ZERO_RE.test(base) ||
      ROUNDED_SIDE_NON_ZERO_RE.test(base)
    ) {
      rounded = true;
    }
  }
  return rounded;
}

export function extractClassLiterals(content) {
  const results = [];
  const classNameAttrRe =
    /\bclassName\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*(?:'([^']*)'|"([^"]*)"|`([^`]*)`)\s*\})/g;
  for (const m of content.matchAll(classNameAttrRe)) {
    const value = m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? '';
    if (value) results.push({ index: m.index ?? 0, value });
  }

  // Check every individual single-line string literal containing both `rounded` and `border-`
  // so conditional `cn('rounded border-l-2', cond && 'rounded-l-none')` never masks the base bug.
  const anyStringRe = /'([^'\n]*)'|"([^"\n]*)"|`([^`\n$]*)`/g;
  const variantThickBorders = [];
  for (const m of content.matchAll(anyStringRe)) {
    const value = m[1] ?? m[2] ?? m[3] ?? '';
    if (value.includes('rounded') && value.includes('border-')) {
      results.push({ index: m.index ?? 0, value });
    }
    if (hasThickSingleSideBorder(value)) {
      const prefix = content.slice(
        Math.max(0, (m.index ?? 0) - 40),
        m.index ?? 0
      );
      if (/\bclassName\s*:\s*$/.test(prefix)) {
        variantThickBorders.push({ index: m.index ?? 0, value });
      }
    }
  }

  // Also check `cn('rounded-md', cond && 'border-l-2')` and `cn('rounded-md', variant.className)`.
  const cnBaseRe =
    /\bcn\s*\(\s*(?:'([^'\n]*)'|"([^"\n]*)")\s*,([\s\S]{0,600}?)\)/g;
  for (const m of content.matchAll(cnBaseRe)) {
    const base = m[1] ?? m[2] ?? '';
    const rest = m[3] ?? '';
    if (!base) continue;
    const branchLitRe = /'([^'\n]*)'|"([^"\n]*)"/g;
    for (const lit of rest.matchAll(branchLitRe)) {
      const part = lit[1] ?? lit[2] ?? '';
      if (!part) continue;
      const combined = `${base} ${part}`;
      if (combined.includes('rounded') && combined.includes('border-')) {
        results.push({ index: m.index ?? 0, value: combined });
      }
    }
    if (
      variantThickBorders.length > 0 &&
      hasUnsquaredRounded(base) &&
      /\.\s*className\b/.test(rest)
    ) {
      for (const vb of variantThickBorders) {
        results.push({ index: vb.index, value: `${base} ${vb.value}` });
      }
    }
  }

  const applyRe = /@apply\s+([^;]+);/g;
  for (const m of content.matchAll(applyRe)) {
    const value = m[1] ?? '';
    if (value) results.push({ index: m.index ?? 0, value });
  }

  return results;
}
