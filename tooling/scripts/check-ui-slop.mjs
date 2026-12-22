import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { findVoidChildrenInFlexGapContainers } from './check-ui-slop-void-flex.mjs';
import { MATERIALIZED_PRIVATE_APP_RE } from './private-files.mjs';

const SCAN_ROOTS = [
  'apps/www/src',
  'apps/plite/src',
  'private-apps/space/src',
  'private-apps/space/apps/web/src',
  'private-apps/paper/src',
  'private-apps/agent/src',
];

const SKIP_DIRS = new Set([
  '__registry__',
  '.next',
  'dist',
  'generated',
  'node_modules',
]);

// Upstream shadcn style sheets synced verbatim by sync-shadcn.
const SKIP_STYLE_SHEET_RE =
  /^apps\/www\/src\/registry\/styles\/style-[^/]+\.css$/;

const SOURCE_EXT_RE = /\.(?:[cm]?tsx?|css)$/;
const TEST_FILE_RE = /\.(?:spec|test)\.[cm]?tsx?$/;

const BANNED_ICON_SPECIFIER_RE =
  /^(?:Sparkles?(?:Icon)?|Wand(?:2|Sparkles)?(?:Icon)?)$/;

const BANNED_ICON_STRING_RE =
  /['"`](?:Sparkles?(?:Icon)?|Sparkles01Icon|IconSparkles|Wand(?:2|Sparkles)?(?:Icon)?|MagicWand(?:01)?Icon|IconWand|RiSparkling[A-Za-z0-9]*|RiMagic[A-Za-z0-9]*)['"`]/g;

const BANNED_JSX_TAG_RE =
  /<(Sparkles?(?:Icon)?|Wand(?:2|Sparkles)?(?:Icon)?)(?=[\s/>])/g;

const IMPORT_BLOCK_RE =
  /import\s+(?:type\s+)?\{([^}]+)\}\s+from\s+['"`]([^'"`]+)['"`]/g;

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

const BORDER_FIX_HINT =
  'Square the bordered side (e.g. rounded-s-none rounded-e-md border-s-2) or use a full border (e.g. rounded-md border border-blue-500/20).';

const ICON_FIX_HINT =
  "Use <PlateAiIcon /> from '@/registry/components/editor/plate-ai-icon' instead of generic sparkle/wand icon slop.";

const PLATE_AI_ICON_BG_FIX_HINT =
  'PlateAiIcon renders bare with no background box, tile, or avatar fill; remove the bg-* class or wrapper.';

const EDITOR_CONTENT_WHITESPACE_FIX_HINT =
  "Add 'whitespace-break-spaces break-words' to className (or remove disableDefaultStyles so Plite preserves whitespace).";

const EDITOR_STATIC_WHITESPACE_FIX_HINT =
  "Add 'whitespace-break-spaces break-words' to className or import EditorStatic from '@/registry/components/editor/editor-static'.";

const LEADING_SEPARATOR_TRUNCATE_FIX_HINT =
  'Gate leading-separator `truncate` text with a container query (e.g. `@[5.5rem]/reason:block` inside a `@container/reason block min-w-0 flex-1` wrapper), make it `shrink-0` with a readable `max-w-*`, or place it on its own row so tight widths never render an orphan `·…` stub.';

const PASSIVE_NATIVE_BLOCK_FILES = new Set([
  'apps/www/src/registry/components/editor/basic-marks.tsx',
  'apps/www/src/registry/components/editor/block-list.tsx',
  'apps/www/src/registry/components/editor/blockquote.tsx',
  'apps/www/src/registry/components/editor/heading.tsx',
  'apps/www/src/registry/components/editor/paragraph.tsx',
]);

const PASSIVE_BLOCK_HOOK_RE =
  /\b(?:useSelected|useElementSelected|useEditorFocused|useEditorReadOnly|useEditorSelector|useState|useEffect|useLayoutEffect|useContext)\s*\(/g;

const PASSIVE_BLOCK_HOOK_FIX_HINT =
  'Idle passive block/mark templates must stay zero-hook so EditableBlockFlow keeps them in native DOM; move selection, hover, or readOnly chrome into a single active/hovered overlay or CSS selector.';

const EDITOR_REGISTRY_FILE_RE = /(?:^|\/)src\/registry\/components\/editor\//u;

const EDITOR_MOTION_CLASS_RULES = [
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

const EDITOR_MOTION_CSS_RULES = [
  {
    label: 'transition: all',
    re: /\btransition\s*:\s*['"`]?\s*all\b/giu,
    fix: 'Animate only explicit GPU properties (`transform`, `opacity`, `clip-path`) instead of `transition: all`.',
  },
  {
    label: 'scale(0)',
    re: /\bscale\(\s*0\s*\)/giu,
    fix: 'Start popovers and overlays from `scale(0.95)` + opacity instead of `scale(0)`.',
  },
];

const EDITOR_MOTION_CODE_RULES = [
  {
    label: 'isAnimating',
    re: /\bisAnimating\b/gu,
    fix: 'Keep editor animations interruptible with CSS transitions or data-state attributes instead of `isAnimating` locks.',
  },
  {
    label: 'onAnimationEnd',
    re: /\bonAnimationEnd\b/gu,
    fix: 'Keep editor animations interruptible without `onAnimationEnd` handlers.',
  },
];

const CONTAINER_DISPLAY_RE =
  /(?:^|[\s'"`])@(?:\[[^\]]+\]|3xs|2xs|xs|sm|md|lg|xl|2xl)(?:\/[A-Za-z0-9_-]+)?:(?:block|inline|inline-block|flex|inline-flex)(?=[\s'"`]|$)/;
const LEADING_SEPARATOR_TEXT_RE = /^\s*(?:·|•|—)\s+\S/;

const PRESERVED_WHITESPACE_CLASS_RE =
  /\bwhitespace-(?:break-spaces|pre-wrap|pre)\b/;
const PRESERVED_WHITESPACE_STYLE_RE =
  /\bwhiteSpace\s*:\s*['"`](?:break-spaces|pre-wrap|pre)['"`]/;
const PRESERVED_WHITESPACE_CSS_RE =
  /white-space\s*:\s*(?:break-spaces|pre-wrap|pre)\b/;
const PLATE_STATIC_IMPORT_RE =
  /import\s+(?!type\b)\{([^}]+)\}\s+from\s+['"`]platejs\/static['"`]/g;

function splitVariant(token) {
  let depth = 0;
  let lastColon = -1;
  for (let i = 0; i < token.length; i += 1) {
    const ch = token[i];
    if (ch === '[') depth += 1;
    else if (ch === ']') depth = Math.max(0, depth - 1);
    else if (ch === ':' && depth === 0) lastColon = i;
  }
  if (lastColon === -1) return { base: token, variant: '' };
  return {
    base: token.slice(lastColon + 1),
    variant: token.slice(0, lastColon),
  };
}

function lineNumberAt(content, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (content.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function stripJsCommentsPreserveLines(content) {
  let out = '';
  let i = 0;
  let quote = null;
  while (i < content.length) {
    const ch = content[i];
    const next = content[i + 1];
    if (quote) {
      out += ch;
      if (ch === '\\' && next !== undefined) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < content.length && content[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i < content.length) {
        if (content[i] === '*' && content[i + 1] === '/') {
          out += '  ';
          i += 2;
          break;
        }
        out += content[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function findJsxOpeningTags(content, tagName) {
  const code = stripJsCommentsPreserveLines(content);
  const tags = [];
  const openRe = new RegExp(`<${tagName}(?=[\\s/>])`, 'g');
  for (const m of code.matchAll(openRe)) {
    const start = m.index ?? 0;
    let i = start + tagName.length + 1;
    let braceDepth = 0;
    let quote = null;
    while (i < code.length) {
      const ch = code[i];
      if (quote) {
        if (ch === '\\') {
          i += 2;
          continue;
        }
        if (ch === quote) quote = null;
        i += 1;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === '`') {
        quote = ch;
        i += 1;
        continue;
      }
      if (ch === '{') {
        braceDepth += 1;
        i += 1;
        continue;
      }
      if (ch === '}') {
        braceDepth = Math.max(0, braceDepth - 1);
        i += 1;
        continue;
      }
      if (ch === '>' && braceDepth === 0) {
        tags.push({ index: start, tag: code.slice(start, i + 1) });
        break;
      }
      i += 1;
    }
  }
  return tags;
}

function extractBalancedProp(tag, propName) {
  const propRe = new RegExp(`\\b${propName}\\s*=\\s*`);
  const match = propRe.exec(tag);
  if (!match) return null;
  const start = match.index + match[0].length;
  const first = tag[start];
  if (first === '"' || first === "'") {
    let i = start + 1;
    while (i < tag.length) {
      if (tag[i] === '\\') {
        i += 2;
        continue;
      }
      if (tag[i] === first) return tag.slice(start, i + 1);
      i += 1;
    }
    return null;
  }
  if (first === '{') {
    let depth = 0;
    let quote = null;
    for (let i = start; i < tag.length; i += 1) {
      const ch = tag[i];
      if (quote) {
        if (ch === '\\') {
          i += 1;
          continue;
        }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === '`') {
        quote = ch;
        continue;
      }
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) return tag.slice(start, i + 1);
      }
    }
  }
  return null;
}

function hasDisableDefaultStylesEnabled(tag) {
  const value = extractBalancedProp(tag, 'disableDefaultStyles');
  if (value !== null) {
    return !/^\{\s*false\s*\}$/.test(value);
  }
  return /\bdisableDefaultStyles(?=\s|\/?>)/.test(tag);
}

function localDeclarationHasPreservedWhitespace(content, ident) {
  const declRe = new RegExp(
    `\\b(?:const|let|var|function)\\s+${ident}\\b[^\\n]*`,
    'g'
  );
  for (const m of content.matchAll(declRe)) {
    const start = m.index ?? 0;
    const snippet = content.slice(start, start + 1600);
    if (
      PRESERVED_WHITESPACE_CLASS_RE.test(snippet) ||
      PRESERVED_WHITESPACE_STYLE_RE.test(snippet)
    ) {
      return true;
    }
  }
  return false;
}

function cssDefinesPreservedWhitespace(filePath, classLiteral) {
  if (!filePath) return false;
  const tokens = classLiteral
    .replace(/^['"`]|['"`]$/g, '')
    .split(/\s+/)
    .filter((tok) => /^[A-Za-z_-][A-Za-z0-9_-]*$/.test(tok));
  if (tokens.length === 0) return false;

  const dirs = [path.dirname(filePath), path.dirname(path.dirname(filePath))];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.css')) continue;
      const css = readFileSync(path.join(dir, entry.name), 'utf-8');
      for (const tok of tokens) {
        const ruleRe = new RegExp(`\\.${tok}\\s*\\{([^}]*)\\}`, 'g');
        for (const m of css.matchAll(ruleRe)) {
          if (PRESERVED_WHITESPACE_CSS_RE.test(m[1] ?? '')) return true;
        }
      }
    }
  }
  return false;
}

function tagHasPreservedWhitespace(content, tag, filePath) {
  const classNameProp = extractBalancedProp(tag, 'className');
  const styleProp = extractBalancedProp(tag, 'style');

  if (classNameProp && PRESERVED_WHITESPACE_CLASS_RE.test(classNameProp)) {
    return true;
  }
  if (styleProp && PRESERVED_WHITESPACE_STYLE_RE.test(styleProp)) {
    return true;
  }

  for (const prop of [classNameProp, styleProp]) {
    if (!prop) continue;
    for (const m of prop.matchAll(/\b([A-Za-z_$][A-Za-z0-9_$]*)\b/g)) {
      const ident = m[1];
      if (
        !ident ||
        ident === 'cn' ||
        ident === 'clsx' ||
        ident === 'undefined'
      ) {
        continue;
      }
      if (localDeclarationHasPreservedWhitespace(content, ident)) {
        return true;
      }
    }
  }

  if (
    classNameProp &&
    (classNameProp.startsWith('"') || classNameProp.startsWith("'")) &&
    cssDefinesPreservedWhitespace(filePath, classNameProp)
  ) {
    return true;
  }

  return false;
}

function getDirectPlateStaticTagNames(content) {
  const names = [];
  for (const m of content.matchAll(PLATE_STATIC_IMPORT_RE)) {
    const specifiers = (m[1] ?? '')
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    for (const spec of specifiers) {
      if (/^type\s+/.test(spec)) continue;
      const [imported, alias] = spec.split(/\s+as\s+/).map((s) => s.trim());
      if (imported === 'EditorStatic') {
        names.push(alias || 'EditorStatic');
      }
    }
  }
  return names;
}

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

function extractClassLiterals(content) {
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

const PLATE_AI_ICON_BG_WRAPPERS = ['AvatarFallback', 'div', 'span'];
const INTERACTIVE_BG_VARIANT_RE =
  /\b(?:hover|focus|focus-visible|focus-within|active|checked|selected|open|pressed)\b/;

function tagHasStaticBgClass(tag) {
  const classMatch = tag.match(
    /\bclassName\s*=\s*(?:"([^"]*)"|'([^']*)'|\{([\s\S]*?)\})/
  );
  if (!classMatch) return false;
  const raw = classMatch[1] ?? classMatch[2] ?? classMatch[3] ?? '';
  const literals =
    classMatch[3] !== undefined
      ? [...raw.matchAll(/'([^'\n]*)'|"([^"\n]*)"/g)].map(
          (m) => m[1] ?? m[2] ?? ''
        )
      : [raw];
  for (const lit of literals) {
    for (const token of lit.trim().split(/\s+/)) {
      if (!token) continue;
      const { base, variant } = splitVariant(token);
      if (variant && INTERACTIVE_BG_VARIANT_RE.test(variant)) continue;
      if (
        base.startsWith('bg-') &&
        base !== 'bg-transparent' &&
        base !== 'bg-none'
      ) {
        return base;
      }
    }
  }
  return false;
}

function findPlateAiIconBackgroundWrappers(relativePath, content) {
  if (!content.includes('PlateAiIcon')) return [];
  const code = stripJsCommentsPreserveLines(content);
  const findings = [];
  const seenLines = new Set();

  for (const { index, tag } of findJsxOpeningTags(content, 'PlateAiIcon')) {
    const bg = tagHasStaticBgClass(tag);
    if (bg) {
      const line = lineNumberAt(content, index);
      if (!seenLines.has(line)) {
        seenLines.add(line);
        findings.push(
          `${relativePath}:${line}: <PlateAiIcon> has background class "${bg}". ${PLATE_AI_ICON_BG_FIX_HINT}`
        );
      }
    }
  }

  for (const wrapperName of PLATE_AI_ICON_BG_WRAPPERS) {
    const closeTag = `</${wrapperName}>`;
    for (const { index, tag } of findJsxOpeningTags(content, wrapperName)) {
      if (tag.endsWith('/>')) continue;
      const bg = tagHasStaticBgClass(tag);
      if (!bg) continue;
      const afterOpen = index + tag.length;
      const closeIndex = code.indexOf(closeTag, afterOpen);
      if (closeIndex === -1) continue;
      const inner = code.slice(afterOpen, closeIndex).trim();
      if (
        inner.startsWith('<PlateAiIcon') &&
        inner.endsWith('/>') &&
        !inner.includes('<', 1)
      ) {
        const line = lineNumberAt(content, index);
        if (!seenLines.has(line)) {
          seenLines.add(line);
          findings.push(
            `${relativePath}:${line}: <${wrapperName}> wraps <PlateAiIcon> with background class "${bg}". ${PLATE_AI_ICON_BG_FIX_HINT}`
          );
        }
      }
    }
  }

  return findings;
}

export function checkSourceContent(relativePath, content, filePath) {
  const findings = [];
  const seenLines = new Set();

  for (const m of content.matchAll(IMPORT_BLOCK_RE)) {
    const namesBlock = m[1] ?? '';
    const specifiers = namesBlock
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    for (const spec of specifiers) {
      const clean = spec.replace(/^type\s+/, '');
      const imported = clean.split(/\s+as\s+/)[0]?.trim() ?? '';
      if (BANNED_ICON_SPECIFIER_RE.test(imported)) {
        const line = lineNumberAt(content, m.index ?? 0);
        const key = `icon:${line}:${imported}`;
        if (!seenLines.has(key)) {
          seenLines.add(key);
          findings.push(
            `${relativePath}:${line}: banned AI icon import "${imported}". ${ICON_FIX_HINT}`
          );
        }
      }
    }
  }

  for (const m of content.matchAll(BANNED_JSX_TAG_RE)) {
    const tag = m[1] ?? '';
    const line = lineNumberAt(content, m.index ?? 0);
    const key = `jsx:${line}:${tag}`;
    if (!seenLines.has(key)) {
      seenLines.add(key);
      findings.push(
        `${relativePath}:${line}: banned AI icon JSX "<${tag}>". ${ICON_FIX_HINT}`
      );
    }
  }

  for (const m of content.matchAll(BANNED_ICON_STRING_RE)) {
    const token = m[0] ?? '';
    const line = lineNumberAt(content, m.index ?? 0);
    const key = `str:${line}:${token}`;
    if (!seenLines.has(key)) {
      seenLines.add(key);
      findings.push(
        `${relativePath}:${line}: banned AI icon string ${token}. ${ICON_FIX_HINT}`
      );
    }
  }

  if (!SKIP_STYLE_SHEET_RE.test(relativePath)) {
    const isEditorRegistry = EDITOR_REGISTRY_FILE_RE.test(relativePath);
    for (const { index, value } of extractClassLiterals(content)) {
      const issue = findCurvedSingleSideBorderInClasses(value);
      if (issue) {
        const line = lineNumberAt(content, index);
        const key = `border:${line}`;
        if (!seenLines.has(key)) {
          seenLines.add(key);
          findings.push(
            `${relativePath}:${line}: ${issue}. ${BORDER_FIX_HINT}`
          );
        }
      }
      if (isEditorRegistry) {
        for (const token of value.trim().split(/\s+/)) {
          if (!token) continue;
          const { base } = splitVariant(token);
          const rule = EDITOR_MOTION_CLASS_RULES.find((r) => r.base === base);
          if (!rule) continue;
          const line = lineNumberAt(content, index);
          const key = `motion-class:${line}:${rule.base}`;
          if (!seenLines.has(key)) {
            seenLines.add(key);
            findings.push(
              `${relativePath}:${line}: editor registry component uses \`${token}\`. ${rule.fix}`
            );
          }
        }
      }
    }
    if (isEditorRegistry) {
      const stripped = stripJsCommentsPreserveLines(content);
      for (const rule of EDITOR_MOTION_CSS_RULES) {
        for (const m of stripped.matchAll(rule.re)) {
          const line = lineNumberAt(content, m.index ?? 0);
          const key = `motion-css:${line}:${rule.label}`;
          if (!seenLines.has(key)) {
            seenLines.add(key);
            findings.push(
              `${relativePath}:${line}: editor registry component uses \`${rule.label}\`. ${rule.fix}`
            );
          }
        }
      }
    }
  }

  if (relativePath.endsWith('.tsx') || relativePath.endsWith('.jsx')) {
    const code = stripJsCommentsPreserveLines(content);
    for (const tagName of ['span', 'div', 'p']) {
      for (const { index, tag } of findJsxOpeningTags(content, tagName)) {
        if (tag.endsWith('/>')) continue;
        const classNameProp = extractBalancedProp(tag, 'className');
        if (!classNameProp || !/\btruncate\b/.test(classNameProp)) continue;
        if (
          /\bshrink-0\b/.test(classNameProp) ||
          CONTAINER_DISPLAY_RE.test(classNameProp)
        ) {
          continue;
        }
        const afterTag = code.slice(
          index + tag.length,
          index + tag.length + 120
        );
        if (LEADING_SEPARATOR_TEXT_RE.test(afterTag)) {
          const line = lineNumberAt(content, index);
          const key = `sep-truncate:${line}`;
          if (!seenLines.has(key)) {
            seenLines.add(key);
            findings.push(
              `${relativePath}:${line}: \`truncate\` element starts with an inline separator without \`shrink-0\` or a container-query visibility floor. ${LEADING_SEPARATOR_TRUNCATE_FIX_HINT}`
            );
          }
        }
      }
    }

    for (const { index, tag } of findJsxOpeningTags(content, 'EditorContent')) {
      if (
        hasDisableDefaultStylesEnabled(tag) &&
        !tagHasPreservedWhitespace(content, tag, filePath)
      ) {
        const line = lineNumberAt(content, index);
        const key = `editor-ws:${line}`;
        if (!seenLines.has(key)) {
          seenLines.add(key);
          findings.push(
            `${relativePath}:${line}: <EditorContent disableDefaultStyles> omits preserved whitespace (trailing spaces collapse at EOL). ${EDITOR_CONTENT_WHITESPACE_FIX_HINT}`
          );
        }
      }
    }

    for (const staticTag of getDirectPlateStaticTagNames(content)) {
      for (const { index, tag } of findJsxOpeningTags(content, staticTag)) {
        if (!tagHasPreservedWhitespace(content, tag, filePath)) {
          const line = lineNumberAt(content, index);
          const key = `static-ws:${line}`;
          if (!seenLines.has(key)) {
            seenLines.add(key);
            findings.push(
              `${relativePath}:${line}: direct <${staticTag}> from 'platejs/static' omits preserved whitespace (spaces and line breaks collapse). ${EDITOR_STATIC_WHITESPACE_FIX_HINT}`
            );
          }
        }
      }
    }
    for (const finding of findVoidChildrenInFlexGapContainers(
      relativePath,
      content
    )) {
      findings.push(finding);
    }

    for (const finding of findPlateAiIconBackgroundWrappers(
      relativePath,
      content
    )) {
      findings.push(finding);
    }

    if (PASSIVE_NATIVE_BLOCK_FILES.has(relativePath)) {
      for (const m of code.matchAll(PASSIVE_BLOCK_HOOK_RE)) {
        const line = lineNumberAt(content, m.index ?? 0);
        const hookName = m[0].replace(/\s*\($/, '');
        const key = `passive-hook:${line}:${hookName}`;
        if (!seenLines.has(key)) {
          seenLines.add(key);
          findings.push(
            `${relativePath}:${line}: passive native block component calls \`${hookName}()\`, which ejects idle blocks from native block flow. ${PASSIVE_BLOCK_HOOK_FIX_HINT}`
          );
        }
      }
    }

    if (EDITOR_REGISTRY_FILE_RE.test(relativePath)) {
      for (const rule of EDITOR_MOTION_CODE_RULES) {
        for (const m of code.matchAll(rule.re)) {
          const line = lineNumberAt(content, m.index ?? 0);
          const key = `motion-code:${line}:${rule.label}`;
          if (!seenLines.has(key)) {
            seenLines.add(key);
            findings.push(
              `${relativePath}:${line}: editor registry component uses \`${rule.label}\`. ${rule.fix}`
            );
          }
        }
      }
    }
  }

  return findings;
}

function listFiles(dir, repoRoot) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(repoRoot, full).split(path.sep).join('/');
    if (MATERIALIZED_PRIVATE_APP_RE.test(rel)) continue;
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      out.push(...listFiles(full, repoRoot));
    } else if (
      SOURCE_EXT_RE.test(entry.name) &&
      !TEST_FILE_RE.test(entry.name)
    ) {
      out.push(full);
    }
  }
  return out;
}

export function runCheck(repoRoot, explicitFiles = []) {
  const files =
    explicitFiles.length > 0
      ? explicitFiles.map((f) => path.resolve(repoRoot, f))
      : SCAN_ROOTS.flatMap((root) =>
          listFiles(path.join(repoRoot, root), repoRoot)
        );

  const findings = [];
  for (const filePath of files) {
    if (!existsSync(filePath)) continue;
    const rel = path.relative(repoRoot, filePath);
    const content = readFileSync(filePath, 'utf-8');
    findings.push(...checkSourceContent(rel, content, filePath));
  }
  return { checkedCount: files.length, findings };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  const repoRoot = process.cwd();
  const explicitFiles = process.argv.slice(2).filter((a) => !a.startsWith('-'));
  const { checkedCount, findings } = runCheck(repoRoot, explicitFiles);
  if (findings.length > 0) {
    console.error(
      `UI slop check failed (${findings.length} finding${findings.length === 1 ? '' : 's'} across ${checkedCount} files):\n${findings.join('\n')}`
    );
    process.exitCode = 1;
  } else {
    console.info(`UI slop check passed (${checkedCount} files).`);
  }
}
