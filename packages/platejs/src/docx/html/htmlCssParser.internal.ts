import {
  decodeCssEscapeAt,
  isCssWhitespaceChar,
  parseCssDeclaration,
  skipBalancedCssBlock,
  skipQuotedCssString,
  splitCssDeclarations,
  splitCssTopLevel,
  stepCssEscape,
  stripCssComments,
} from './cssLexer.internal';
import { isResourceBearingCss } from './cssSafety.internal';

const MAX_RULES = 4000;
const MAX_SELECTORS_PER_RULE = 64;
const MAX_DECLARATIONS_PER_RULE = 256;
const MAX_SELECTOR_COMPOUNDS = 16;
const MAX_AT_RULE_DEPTH = 8;
export const WHITESPACE_RE = /\s+/;
const ONLY_MEDIA_PREFIX_RE = /^only\s+/;
const MEDIA_AT_RULE_RE = /^@media(?:\s|$)/i;

type AttrOperator = '$=' | '*=' | '=' | '^=' | '|=' | '~=';

export type AttrMatcher = Readonly<{
  caseInsensitive: boolean;
  name: string;
  operator?: AttrOperator;
  value?: string;
}>;

export type CompoundSelector = Readonly<{
  attrs: readonly AttrMatcher[];
  classes: readonly string[];
  ids: readonly string[];
  tag?: string;
}>;

type SelectorCombinator = ' ' | '+' | '>' | '~';

export type ParsedSelector = Readonly<{
  combinators: readonly SelectorCombinator[];
  compounds: readonly CompoundSelector[];
  specificity: number;
}>;

type ParsedDeclaration = Readonly<{
  important: boolean;
  raw: string;
}>;

export type ParsedStyleRule = Readonly<{
  declarations: readonly ParsedDeclaration[];
  order: number;
  selectors: readonly ParsedSelector[];
}>;

type StyleSheetParseState = {
  order: number;
  remainingBytes: number;
};

export const parseDeclarations = (
  block: string,
  filterUnsafe: boolean
): ParsedDeclaration[] => {
  const parts = splitCssDeclarations(block, {
    maxItems: MAX_DECLARATIONS_PER_RULE,
    skipNestedBlocks: true,
  });
  const declarations: ParsedDeclaration[] = [];

  for (const part of parts) {
    const parsed = parseCssDeclaration(part);

    if (!parsed) continue;
    if (filterUnsafe && isResourceBearingCss(parsed.value)) continue;

    declarations.push({
      important: parsed.important,
      raw: `${parsed.property}: ${parsed.value}`,
    });
  }

  return declarations;
};

const readCssIdentifier = (
  selector: string,
  start: number
): Readonly<{ end: number; value: string }> | null => {
  let i = start;
  let value = '';

  while (i < selector.length) {
    const ch = selector[i];

    if (ch === '\\') {
      const decoded = decodeCssEscapeAt(selector, i);

      if (!decoded) break;
      value += decoded.char;
      i = decoded.end;
      continue;
    }
    if (/^[A-Za-z0-9_-]$/.test(ch) || ch.charCodeAt(0) >= 0x80) {
      value += ch;
      i += 1;
      continue;
    }
    break;
  }

  return value.length > 0 ? { end: i, value } : null;
};

const parseAttributeSelector = (
  selector: string,
  start: number
): Readonly<{ end: number; matcher: AttrMatcher }> | null => {
  let i = start + 1;

  while (i < selector.length && isCssWhitespaceChar(selector[i])) i += 1;

  const nameToken = readCssIdentifier(selector, i);

  if (!nameToken) return null;

  const name = nameToken.value.toLowerCase();

  i = nameToken.end;

  while (i < selector.length && isCssWhitespaceChar(selector[i])) i += 1;

  if (selector[i] === ']') {
    return { end: i + 1, matcher: { caseInsensitive: false, name } };
  }

  let operator: AttrOperator | undefined;
  const twoChar = selector.slice(i, i + 2);

  if (
    twoChar === '~=' ||
    twoChar === '|=' ||
    twoChar === '^=' ||
    twoChar === '$=' ||
    twoChar === '*='
  ) {
    operator = twoChar;
    i += 2;
  } else if (selector[i] === '=') {
    operator = '=';
    i += 1;
  } else {
    return null;
  }

  while (i < selector.length && isCssWhitespaceChar(selector[i])) i += 1;

  let value = '';

  if (selector[i] === '"' || selector[i] === "'") {
    const quote = selector[i];

    i += 1;

    while (i < selector.length && selector[i] !== quote) {
      if (selector[i] === '\\') {
        const decoded = decodeCssEscapeAt(selector, i);

        if (decoded) {
          value += decoded.char;
          i = decoded.end;
        } else {
          i = stepCssEscape(selector, i);
        }
        continue;
      }
      value += selector[i];
      i += 1;
    }
    if (selector[i] !== quote) return null;
    i += 1;
  } else {
    const valueStart = i;

    while (
      i < selector.length &&
      selector[i] !== ']' &&
      !isCssWhitespaceChar(selector[i])
    ) {
      if (selector[i] === '\\') {
        const decoded = decodeCssEscapeAt(selector, i);

        if (!decoded) return null;
        value += decoded.char;
        i = decoded.end;
        continue;
      }
      value += selector[i];
      i += 1;
    }
    if (i === valueStart) return null;
  }

  while (i < selector.length && isCssWhitespaceChar(selector[i])) i += 1;

  let caseInsensitive = false;

  if (selector[i] === 'i' || selector[i] === 'I') {
    caseInsensitive = true;
    i += 1;
    while (i < selector.length && isCssWhitespaceChar(selector[i])) i += 1;
  } else if (selector[i] === 's' || selector[i] === 'S') {
    i += 1;
    while (i < selector.length && isCssWhitespaceChar(selector[i])) i += 1;
  }

  if (selector[i] !== ']') return null;

  return {
    end: i + 1,
    matcher: { caseInsensitive, name, operator, value },
  };
};

const parseSelector = (rawSelector: string): ParsedSelector | null => {
  const selector = rawSelector.trim();

  if (!selector) return null;

  const compounds: CompoundSelector[] = [];
  const combinators: SelectorCombinator[] = [];
  let idCount = 0;
  let classAndAttrCount = 0;
  let tagCount = 0;
  let i = 0;

  while (i < selector.length) {
    if (compounds.length >= MAX_SELECTOR_COMPOUNDS) return null;

    let tag: string | undefined;
    const ids: string[] = [];
    const classes: string[] = [];
    const attrs: AttrMatcher[] = [];
    let matchedAny = false;

    if (selector[i] === '*') {
      matchedAny = true;
      i += 1;
    } else if (
      selector[i] !== '.' &&
      selector[i] !== '#' &&
      selector[i] !== '[' &&
      selector[i] !== ':'
    ) {
      const tagToken = readCssIdentifier(selector, i);

      if (!tagToken) return null;
      tag = tagToken.value.toLowerCase();
      tagCount += 1;
      matchedAny = true;
      i = tagToken.end;
    }

    while (i < selector.length) {
      const ch = selector[i];

      if (ch === '#') {
        const token = readCssIdentifier(selector, i + 1);

        if (!token) return null;
        ids.push(token.value);
        idCount += 1;
        matchedAny = true;
        i = token.end;
        continue;
      }

      if (ch === '.') {
        const token = readCssIdentifier(selector, i + 1);

        if (!token) return null;
        classes.push(token.value);
        classAndAttrCount += 1;
        matchedAny = true;
        i = token.end;
        continue;
      }

      if (ch === '[') {
        const parsed = parseAttributeSelector(selector, i);

        if (!parsed) return null;
        attrs.push(parsed.matcher);
        classAndAttrCount += 1;
        matchedAny = true;
        i = parsed.end;
        continue;
      }

      if (isCssWhitespaceChar(ch) || ch === '>' || ch === '+' || ch === '~') {
        break;
      }

      return null;
    }

    if (!matchedAny) return null;

    compounds.push({ attrs, classes, ids, tag });

    let sawSpace = false;

    while (i < selector.length && isCssWhitespaceChar(selector[i])) {
      sawSpace = true;
      i += 1;
    }

    if (i >= selector.length) break;

    const next = selector[i];

    if (next === '>' || next === '+' || next === '~') {
      combinators.push(next);
      i += 1;
      while (i < selector.length && isCssWhitespaceChar(selector[i])) i += 1;
      if (i >= selector.length) return null;
    } else if (sawSpace) {
      combinators.push(' ');
    } else {
      return null;
    }
  }

  if (compounds.length === 0 || combinators.length !== compounds.length - 1) {
    return null;
  }

  const specificity =
    Math.min(idCount, 999) * 1_000_000 +
    Math.min(classAndAttrCount, 999) * 1000 +
    Math.min(tagCount, 999);

  return { combinators, compounds, specificity };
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

  if (type && type !== 'text/css') return false;

  return matchesInlineMediaTarget(getAttr('media'));
};

const parseStyleBlockInto = (
  css: string,
  state: StyleSheetParseState,
  rules: ParsedStyleRule[],
  mediaDepth: number
): void => {
  let i = 0;

  while (i < css.length && rules.length < MAX_RULES) {
    while (i < css.length && (isCssWhitespaceChar(css[i]) || css[i] === '}')) {
      i += 1;
    }
    if (i >= css.length) break;

    if (css[i] === '@') {
      const preludeStart = i;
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
          (ch === ';' || ch === '{')
        ) {
          break;
        }
        i += 1;
      }

      if (i >= css.length) break;

      if (css[i] === ';') {
        i += 1;
        continue;
      }

      const prelude = css.slice(preludeStart, i).trim();
      const blockEnd = skipBalancedCssBlock(css, i);
      const blockContentEnd =
        blockEnd > i + 1 && css[blockEnd - 1] === '}' ? blockEnd - 1 : blockEnd;

      if (
        mediaDepth < MAX_AT_RULE_DEPTH &&
        MEDIA_AT_RULE_RE.test(prelude) &&
        matchesInlineMediaTarget(prelude.slice(6))
      ) {
        parseStyleBlockInto(
          css.slice(i + 1, blockContentEnd),
          state,
          rules,
          mediaDepth + 1
        );
      }

      i = blockEnd;
      continue;
    }

    const selectorStart = i;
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
        (ch === '{' || ch === '}')
      ) {
        break;
      }
      i += 1;
    }

    if (i >= css.length) break;
    if (css[i] === '}') {
      i += 1;
      continue;
    }

    const selectorListText = css.slice(selectorStart, i);
    const blockEnd = skipBalancedCssBlock(css, i);
    const blockContentEnd =
      blockEnd > i + 1 && css[blockEnd - 1] === '}' ? blockEnd - 1 : blockEnd;
    const blockText = css.slice(i + 1, blockContentEnd);

    i = blockEnd;

    const declarations = parseDeclarations(blockText, true);

    if (declarations.length === 0) continue;

    const selectors: ParsedSelector[] = [];

    for (const part of splitCssTopLevel(
      selectorListText,
      ',',
      MAX_SELECTORS_PER_RULE
    )) {
      const parsed = parseSelector(part);

      if (parsed) selectors.push(parsed);
    }

    if (selectors.length === 0) continue;

    state.order += 1;
    rules.push({ declarations, order: state.order, selectors });
  }
};

const sliceUtf8Bytes = (
  input: string,
  maxBytes: number
): Readonly<{ bytes: number; text: string }> => {
  let bytes = 0;
  let index = 0;

  while (index < input.length) {
    const code = input.charCodeAt(index);
    let charBytes = 1;
    let step = 1;

    if (code >= 0x80) {
      if (code < 0x8_00) {
        charBytes = 2;
      } else if (
        code >= 0xd8_00 &&
        code <= 0xdb_ff &&
        index + 1 < input.length &&
        input.charCodeAt(index + 1) >= 0xdc_00 &&
        input.charCodeAt(index + 1) <= 0xdf_ff
      ) {
        charBytes = 4;
        step = 2;
      } else {
        charBytes = 3;
      }
    }
    if (bytes + charBytes > maxBytes) {
      return { bytes, text: input.slice(0, index) };
    }
    bytes += charBytes;
    index += step;
  }

  return { bytes, text: input };
};

export const parseStyleSheets = (
  styleTexts: readonly string[],
  maxBytes: number
): ParsedStyleRule[] => {
  const rules: ParsedStyleRule[] = [];
  const state: StyleSheetParseState = {
    order: 0,
    remainingBytes: maxBytes,
  };

  for (const rawCss of styleTexts) {
    if (
      !rawCss.trim() ||
      state.remainingBytes <= 0 ||
      rules.length >= MAX_RULES
    ) {
      continue;
    }

    const bounded = sliceUtf8Bytes(rawCss, state.remainingBytes);

    state.remainingBytes -= bounded.bytes;
    if (!bounded.text) continue;
    parseStyleBlockInto(
      stripCssComments(bounded.text, { stripHtmlDelimiters: true }),
      state,
      rules,
      0
    );
  }

  return rules;
};
