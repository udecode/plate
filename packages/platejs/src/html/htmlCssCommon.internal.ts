import {
  isCssWhitespaceChar,
  isResourceBearingCss,
  parseCssDeclaration,
  skipBalancedCssBlock,
  skipQuotedCssString,
  splitCssDeclarations,
  splitCssTopLevel,
  stepCssEscape,
  stripCssComments,
} from '../interchange/css-safety';
import { words } from './html-scan';
import { getHtmlByteLength } from './htmlLimits.internal';

const MAX_CSS_RULES = 4000;
const MAX_CSS_SELECTORS_PER_RULE = 64;
export const MAX_CSS_SELECTOR_COMPOUNDS = 16;
export const MAX_CSS_MATCHES_PER_RULE = 20_000;
export const MAX_CSS_MATCHED_DECLARATIONS = 200_000;
export const MAX_INLINED_STYLE_BYTES = 5 * 1024 * 1024;
export const NON_STYLE_CONTAINER_TAGS = words(
  'math noscript script style svg template textarea title'
);

const MAX_DECLARATIONS_PER_RULE = 256;
const MAX_AT_RULE_DEPTH = 8;
const ONLY_MEDIA_PREFIX_RE = /^only\s+/;
const MEDIA_AT_RULE_RE = /^@media(?:\s|$)/i;

export type ParsedDeclaration = Readonly<{ important: boolean; raw: string }>;

export type MatchedDeclaration = Readonly<{
  declOrder: number;
  important: boolean;
  raw: string;
  ruleOrder: number;
  specificity: number;
}>;

const parseDeclarations = (
  block: string,
  filterUnsafe: boolean
): ParsedDeclaration[] => {
  const declarations: ParsedDeclaration[] = [];
  for (const part of splitCssDeclarations(block, {
    maxItems: MAX_DECLARATIONS_PER_RULE,
    skipNestedBlocks: true,
  })) {
    const parsed = parseCssDeclaration(part);
    if (!parsed || (filterUnsafe && isResourceBearingCss(parsed.value))) {
      continue;
    }
    declarations.push({
      important: parsed.important,
      raw: `${parsed.property}: ${parsed.value}`,
    });
  }
  return declarations;
};

const matchesInlineMediaTarget = (media: string | undefined): boolean => {
  const trimmed = media?.trim().toLowerCase();
  if (!trimmed) return true;
  return trimmed.split(',').some((raw) => {
    const target = raw.trim().replace(ONLY_MEDIA_PREFIX_RE, '');
    return target === 'all' || target === 'screen';
  });
};

export const shouldInlineStyleElement = (
  getAttr: (name: string) => string | undefined
): boolean => {
  if (getAttr('disabled') !== undefined) return false;
  const type = getAttr('type')?.trim().toLowerCase();
  return (
    (!type || type === 'text/css') && matchesInlineMediaTarget(getAttr('media'))
  );
};

const scanCssUntil = (
  css: string,
  start: number,
  stopA: string,
  stopB: string
) => {
  let i = start;
  let parenDepth = 0;
  let bracketDepth = 0;
  while (i < css.length) {
    const ch = css[i];
    if (ch === '"' || ch === "'") {
      i = skipQuotedCssString(css, i);
      continue;
    }
    if (ch === '\\') {
      i = stepCssEscape(css, i);
      continue;
    }
    if (ch === '(') parenDepth += 1;
    else if (ch === ')' && parenDepth > 0) parenDepth -= 1;
    else if (ch === '[') bracketDepth += 1;
    else if (ch === ']' && bracketDepth > 0) bracketDepth -= 1;
    else if (
      parenDepth === 0 &&
      bracketDepth === 0 &&
      (ch === stopA || ch === stopB)
    ) {
      break;
    }
    i += 1;
  }
  return i;
};

const sliceUtf8Bytes = (
  input: string,
  maxBytes: number
): Readonly<{ bytes: number; text: string }> => {
  const full = getHtmlByteLength(input);
  if (full <= maxBytes) return { bytes: full, text: input };
  let lo = 0;
  let hi = input.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (getHtmlByteLength(input.slice(0, mid)) <= maxBytes) lo = mid;
    else hi = mid - 1;
  }
  const code = lo > 0 ? input.charCodeAt(lo - 1) : 0;
  if (code >= 0xd8_00 && code <= 0xdb_ff) lo -= 1;
  const text = input.slice(0, lo);
  return { bytes: getHtmlByteLength(text), text };
};

export const forEachStyleRule = (
  styleTexts: readonly string[],
  maxBytes: number,
  onRule: (
    selectorParts: readonly string[],
    declarations: readonly ParsedDeclaration[],
    order: number
  ) => boolean
): void => {
  const state = { count: 0, order: 0, remainingBytes: maxBytes };
  const parseBlock = (css: string, mediaDepth: number) => {
    let i = 0;
    while (i < css.length && state.count < MAX_CSS_RULES) {
      while (
        i < css.length &&
        (isCssWhitespaceChar(css[i]) || css[i] === '}')
      ) {
        i += 1;
      }
      if (i >= css.length) break;
      const isAt = css[i] === '@';
      const start = i;
      i = scanCssUntil(css, i, isAt ? ';' : '{', isAt ? '{' : '}');
      if (i >= css.length) break;
      if (css[i] === (isAt ? ';' : '}')) {
        i += 1;
        continue;
      }
      const head = css.slice(start, i);
      const blockEnd = skipBalancedCssBlock(css, i);
      const body = css.slice(
        i + 1,
        blockEnd > i + 1 && css[blockEnd - 1] === '}' ? blockEnd - 1 : blockEnd
      );
      i = blockEnd;
      if (isAt) {
        const prelude = head.trim();
        if (
          mediaDepth < MAX_AT_RULE_DEPTH &&
          MEDIA_AT_RULE_RE.test(prelude) &&
          matchesInlineMediaTarget(prelude.slice(6))
        ) {
          parseBlock(body, mediaDepth + 1);
        }
        continue;
      }
      const declarations = parseDeclarations(body, true);
      if (!declarations.length) continue;
      const parts = splitCssTopLevel(head, ',', MAX_CSS_SELECTORS_PER_RULE);
      if (parts.length && onRule(parts, declarations, state.order + 1)) {
        state.order += 1;
        state.count += 1;
      }
    }
  };
  for (const rawCss of styleTexts) {
    if (
      !rawCss.trim() ||
      state.remainingBytes <= 0 ||
      state.count >= MAX_CSS_RULES
    ) {
      continue;
    }
    const bounded = sliceUtf8Bytes(rawCss, state.remainingBytes);
    state.remainingBytes -= bounded.bytes;
    if (bounded.text) {
      parseBlock(
        stripCssComments(bounded.text, { stripHtmlDelimiters: true }),
        0
      );
    }
  }
};

export const mergeInlinedStyle = (
  existingStyle: string | undefined,
  matched: MatchedDeclaration[]
): string | null => {
  matched.sort(
    (a, b) =>
      a.specificity - b.specificity ||
      a.ruleOrder - b.ruleOrder ||
      a.declOrder - b.declOrder
  );
  const bucket = (
    items: ReadonlyArray<{ important: boolean; raw: string }>
  ): [string[], string[]] => {
    const normal: string[] = [];
    const important: string[] = [];
    for (const d of items) {
      if (d.important) important.push(`${d.raw} !important`);
      else normal.push(d.raw);
    }
    return [normal, important];
  };
  const [sheetNormal, sheetImportant] = bucket(matched);
  let inlineNormal: string[] = [];
  let inlineImportant: string[] = [];
  if (existingStyle?.trim()) {
    const stripped = stripCssComments(existingStyle);
    [inlineNormal, inlineImportant] = bucket(
      parseDeclarations(stripped, false)
    );
    if (
      isResourceBearingCss(existingStyle) &&
      !isResourceBearingCss([...inlineNormal, ...inlineImportant].join('; '))
    ) {
      inlineNormal.push(stripped.trim());
    }
  }
  const merged = [
    ...sheetNormal,
    ...inlineNormal,
    ...sheetImportant,
    ...inlineImportant,
  ];
  return merged.length ? merged.join('; ') : null;
};
