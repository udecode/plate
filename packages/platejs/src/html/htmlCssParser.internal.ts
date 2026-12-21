import {
  decodeCssEscapeAt,
  isCssWhitespaceChar,
  stepCssEscape,
} from '../interchange/css-safety';
import {
  forEachStyleRule,
  MAX_CSS_SELECTOR_COMPOUNDS,
  type ParsedDeclaration,
} from './htmlCssCommon.internal';

export const WHITESPACE_RE = /\s+/;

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

export type ParsedStyleRule = Readonly<{
  declarations: readonly ParsedDeclaration[];
  order: number;
  selectors: readonly ParsedSelector[];
}>;

const skipWs = (s: string, start: number) => {
  let i = start;
  while (i < s.length && isCssWhitespaceChar(s[i])) i += 1;
  return i;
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
    } else if (/^[A-Za-z0-9_-]$/.test(ch) || ch.charCodeAt(0) >= 0x80) {
      value += ch;
      i += 1;
    } else {
      break;
    }
  }
  return value ? { end: i, value } : null;
};

const TWO_CHAR_OPS = new Set<AttrOperator>(['~=', '|=', '^=', '$=', '*=']);

const parseAttributeSelector = (
  selector: string,
  start: number
): Readonly<{ end: number; matcher: AttrMatcher }> | null => {
  let i = skipWs(selector, start + 1);
  const nameToken = readCssIdentifier(selector, i);
  if (!nameToken) return null;
  const name = nameToken.value.toLowerCase();
  i = skipWs(selector, nameToken.end);
  if (selector[i] === ']') {
    return { end: i + 1, matcher: { caseInsensitive: false, name } };
  }
  const two = selector.slice(i, i + 2) as AttrOperator;
  let operator: AttrOperator;
  if (TWO_CHAR_OPS.has(two)) {
    operator = two;
    i += 2;
  } else if (selector[i] === '=') {
    operator = '=';
    i += 1;
  } else {
    return null;
  }
  i = skipWs(selector, i);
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
      } else {
        value += selector[i];
        i += 1;
      }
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
      } else {
        value += selector[i];
        i += 1;
      }
    }
    if (i === valueStart) return null;
  }
  i = skipWs(selector, i);
  let caseInsensitive = false;
  const flag = selector[i]?.toLowerCase();
  if (flag === 'i' || flag === 's') {
    caseInsensitive = flag === 'i';
    i = skipWs(selector, i + 1);
  }
  if (selector[i] !== ']') return null;
  return { end: i + 1, matcher: { caseInsensitive, name, operator, value } };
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
    if (compounds.length >= MAX_CSS_SELECTOR_COMPOUNDS) return null;
    let tag: string | undefined;
    const ids: string[] = [];
    const classes: string[] = [];
    const attrs: AttrMatcher[] = [];
    let matchedAny = false;

    if (selector[i] === '*') {
      matchedAny = true;
      i += 1;
    } else if (!'.#[:'.includes(selector[i])) {
      const tagToken = readCssIdentifier(selector, i);
      if (!tagToken) return null;
      tag = tagToken.value.toLowerCase();
      tagCount += 1;
      matchedAny = true;
      i = tagToken.end;
    }

    while (i < selector.length) {
      const ch = selector[i];
      if (ch === '#' || ch === '.') {
        const token = readCssIdentifier(selector, i + 1);
        if (!token) return null;
        if (ch === '#') {
          ids.push(token.value);
          idCount += 1;
        } else {
          classes.push(token.value);
          classAndAttrCount += 1;
        }
        matchedAny = true;
        i = token.end;
      } else if (ch === '[') {
        const parsed = parseAttributeSelector(selector, i);
        if (!parsed) return null;
        attrs.push(parsed.matcher);
        classAndAttrCount += 1;
        matchedAny = true;
        i = parsed.end;
      } else if (
        isCssWhitespaceChar(ch) ||
        ch === '>' ||
        ch === '+' ||
        ch === '~'
      ) {
        break;
      } else {
        return null;
      }
    }

    if (!matchedAny) return null;
    compounds.push({ attrs, classes, ids, tag });
    const nextIdx = skipWs(selector, i);
    const sawSpace = nextIdx > i;
    i = nextIdx;
    if (i >= selector.length) break;
    const next = selector[i];
    if (next === '>' || next === '+' || next === '~') {
      combinators.push(next);
      i = skipWs(selector, i + 1);
      if (i >= selector.length) return null;
    } else if (sawSpace) {
      combinators.push(' ');
    } else {
      return null;
    }
  }

  if (!compounds.length || combinators.length !== compounds.length - 1) {
    return null;
  }
  return {
    combinators,
    compounds,
    specificity:
      Math.min(idCount, 999) * 1_000_000 +
      Math.min(classAndAttrCount, 999) * 1000 +
      Math.min(tagCount, 999),
  };
};

export const parseStyleSheets = (
  styleTexts: readonly string[],
  maxBytes: number
): ParsedStyleRule[] => {
  const rules: ParsedStyleRule[] = [];
  forEachStyleRule(styleTexts, maxBytes, (parts, declarations, order) => {
    const selectors: ParsedSelector[] = [];
    for (const part of parts) {
      const parsed = parseSelector(part);
      if (parsed) selectors.push(parsed);
    }
    if (!selectors.length) return false;
    rules.push({ declarations, order, selectors });
    return true;
  });
  return rules;
};
