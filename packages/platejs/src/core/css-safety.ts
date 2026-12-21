import { isSafeObjectKey } from './clone';

const STANDARD_PROPERTY_RE = /^-?[a-z][a-z0-9-]*$/;
const CSS_ESCAPE_RE = /\\(?:([\da-f]{1,6})[\t\n\f\r ]?|([^\n\f\r\da-f]))/giu;
const CSS_UNSAFE_FUNCTION_RE =
  /(?:\burl\s*\(|\bimage-set\s*\(|\bsrc\s*\(|@import\b|\bexpression\s*\(|\battr\s*\()/iu;
const CSS_UNSAFE_UNQUOTED_PUNCT_RE = /[;:{}]|\/\*|\*\//;
const CSS_UNSAFE_ATTR_UNQUOTED_PUNCT_RE = /[{}]|\/\*|\*\//;
const CSS_UNSAFE_IMPORTANT_RE = /!\s*important\b/iu;
const CUSTOM_PROPERTY_UNSAFE_RE = /[\s;:{}[\]()'"\\/<>]/;
const hasControlChar = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const c = value.charCodeAt(i);
    if (c <= 0x1f || (c >= 0x7f && c <= 0x9f)) return true;
  }
  return false;
};
const CLOSE_TO_OPEN: Readonly<Record<string, '(' | '[' | '{'>> = {
  ')': '(',
  ']': '[',
  '}': '{',
};

/** Mutable work-budget tracker shared across bounded CSS lexer passes. */
export type CssLexerWork = { steps: number };

/** Parsed inline CSS declaration with normalized property name, value, and priority flag. */
export type ParsedCssDeclaration = Readonly<{
  important: boolean;
  property: string;
  value: string;
}>;

/** Return true when a UTF-16 code unit is ASCII CSS whitespace. */
export const isCssWhitespaceCode = (code: number): boolean =>
  code === 0x20 ||
  code === 0x09 ||
  code === 0x0a ||
  code === 0x0c ||
  code === 0x0d;

/** Return true when a single-character string is ASCII CSS whitespace. */
export const isCssWhitespaceChar = (ch: string): boolean =>
  ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';

const isHexDigitCode = (c: number): boolean =>
  (c >= 0x30 && c <= 0x39) ||
  (c >= 0x41 && c <= 0x46) ||
  (c >= 0x61 && c <= 0x66);

const decodeSafeCodePoint = (cp: number): string =>
  !Number.isFinite(cp) ||
  cp <= 0 ||
  cp > 0x10_ff_ff ||
  (cp >= 0xd8_00 && cp <= 0xdf_ff)
    ? '\uFFFD'
    : String.fromCodePoint(cp);

const scanCssHexEscape = (text: string, index: number) => {
  let hexEnd = index + 1;
  while (
    hexEnd < text.length &&
    hexEnd - index <= 6 &&
    isHexDigitCode(text.charCodeAt(hexEnd))
  ) {
    hexEnd += 1;
  }
  if (hexEnd === index + 1) return null;
  let end = hexEnd;
  if (text[end] === '\r' && text[end + 1] === '\n') end += 2;
  else if (end < text.length && isCssWhitespaceChar(text[end])) end += 1;
  return { end, hexEnd };
};

/** Advance past one CSS backslash escape starting at `index` per CSS Syntax Level 3 §4.3.7. */
export const stepCssEscape = (text: string, index: number): number =>
  index + 1 >= text.length
    ? index + 1
    : text[index + 1] === '\r' && text[index + 2] === '\n'
      ? index + 3
      : (scanCssHexEscape(text, index)?.end ?? index + 2);

/** Decode one CSS escape sequence starting at `text[index] === '\\'`. Returns `null` for an escaped newline. */
export const decodeCssEscapeAt = (
  text: string,
  index: number
): Readonly<{ char: string; end: number }> | null => {
  const next = text[index + 1];
  if (next === undefined) return { char: '\uFFFD', end: index + 1 };
  if (next === '\n' || next === '\r' || next === '\f') return null;
  const hex = scanCssHexEscape(text, index);
  return hex
    ? {
        char: decodeSafeCodePoint(
          Number.parseInt(text.slice(index + 1, hex.hexEnd), 16)
        ),
        end: hex.end,
      }
    : { char: next, end: index + 2 };
};

const decodeCssEscapes = (value: string): string =>
  value
    .replaceAll('\r\n', '\n')
    .replaceAll(CSS_ESCAPE_RE, (_, hex?: string, ch?: string) =>
      hex === undefined
        ? (ch ?? '')
        : decodeSafeCodePoint(Number.parseInt(hex, 16))
    );

/** Normalize a CSS property name, returning null for invalid or unsafe names. */
export const normalizeCssPropertyName = (rawName: string): string | null => {
  const trimmed = rawName.trim();
  if (trimmed.startsWith('--')) {
    return trimmed.length > 2 &&
      !CUSTOM_PROPERTY_UNSAFE_RE.test(trimmed) &&
      !hasControlChar(trimmed) &&
      isSafeObjectKey(trimmed)
      ? trimmed
      : null;
  }
  const lower = trimmed.toLowerCase();
  return STANDARD_PROPERTY_RE.test(lower) && isSafeObjectKey(lower)
    ? lower
    : null;
};

const scanQuotedCssString = (
  text: string,
  start: number,
  allowUnclosed: boolean
): number => {
  const quote = text[start];
  for (let i = start + 1; i < text.length;) {
    const ch = text[i];
    if (ch === '\\') i = stepCssEscape(text, i);
    else if (ch === '\n' || ch === '\r' || ch === '\f') {
      return allowUnclosed ? i : -1;
    } else if (ch === quote) return i + 1;
    else i += 1;
  }
  return allowUnclosed ? text.length : -1;
};

/** Advance past a quoted CSS string starting at `start`. */
export const skipQuotedCssString = (text: string, start: number): number =>
  scanQuotedCssString(text, start, true);

const hasUnbalancedCssDelimiters = (text: string): boolean => {
  const stack: Array<'(' | '[' | '{'> = [];
  for (let i = 0; i < text.length;) {
    const ch = text[i];
    if (ch === '\\') {
      if (i + 1 >= text.length) return true;
      i = stepCssEscape(text, i);
      continue;
    }
    if (ch === '"' || ch === "'") {
      const end = scanQuotedCssString(text, i, false);
      if (end === -1) return true;
      i = end;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') stack.push(ch);
    else if (CLOSE_TO_OPEN[ch] && stack.pop() !== CLOSE_TO_OPEN[ch]) {
      return true;
    }
    i += 1;
  }
  return stack.length !== 0;
};

/** Advance past a balanced CSS paren, bracket, or brace block starting at `start`. */
export const skipBalancedCssBlock = (
  text: string,
  start: number,
  work?: CssLexerWork
): number => {
  const stack: Array<'(' | '[' | '{'> = ['{'];
  const open = { '(': 0, '[': 0, '{': 1 };
  let steps = 0;
  let i = start + 1;
  while (i < text.length && stack.length > 0) {
    steps += 1;
    const ch = text[i];
    if (ch === '"' || ch === "'") i = skipQuotedCssString(text, i);
    else if (ch === '\\') i = stepCssEscape(text, i);
    else {
      if (ch === '{' || ch === '(' || ch === '[') {
        stack.push(ch);
        open[ch] += 1;
      } else if (CLOSE_TO_OPEN[ch] && open[CLOSE_TO_OPEN[ch]] > 0) {
        const expected = CLOSE_TO_OPEN[ch];
        while (stack.length > 0) {
          steps += 1;
          const popped = stack.pop();
          if (popped) open[popped] -= 1;
          if (popped === expected) break;
        }
      }
      i += 1;
    }
  }
  if (work) work.steps += steps;
  return i;
};

/** Strip CSS block comments outside quoted strings within the lexer work budget. */
export const stripCssComments = (
  input: string,
  options?: Readonly<{ stripHtmlDelimiters?: boolean }>
): string => {
  const stripHtml = options?.stripHtmlDelimiters === true;
  let out = '';
  for (let i = 0; i < input.length;) {
    const ch = input[i];
    if (ch === '"' || ch === "'") {
      const end = skipQuotedCssString(input, i);
      out += input.slice(i, end);
      i = end;
    } else if (ch === '\\' && i + 1 < input.length) {
      const next = stepCssEscape(input, i);
      out += input.slice(i, next);
      i = next;
    } else if (ch === '/' && input[i + 1] === '*') {
      const end = input.indexOf('*/', i + 2);
      out += ' ';
      if (end === -1) break;
      i = end + 2;
    } else if (stripHtml && ch === '<' && input.startsWith('<!--', i)) {
      out += ' ';
      i += 4;
    } else if (stripHtml && ch === '-' && input.startsWith('-->', i)) {
      out += ' ';
      i += 3;
    } else {
      out += ch;
      i += 1;
    }
  }
  return out;
};

const scanCssTopLevel = (
  value: string,
  onChar: (ch: string, index: number) => boolean | void,
  work?: CssLexerWork
): void => {
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  let steps = 0;
  for (let i = 0; i < value.length;) {
    steps += 1;
    const ch = value[i];
    if (ch === '"' || ch === "'") i = skipQuotedCssString(value, i);
    else if (ch === '\\') i = stepCssEscape(value, i);
    else {
      if (ch === '(') paren += 1;
      else if (ch === ')' && paren > 0) paren -= 1;
      else if (ch === '[') bracket += 1;
      else if (ch === ']' && bracket > 0) bracket -= 1;
      else if (ch === '{') brace += 1;
      else if (ch === '}' && brace > 0) brace -= 1;
      else if (!paren && !bracket && !brace && onChar(ch, i) === false) break;
      i += 1;
    }
  }
  if (work) work.steps += steps;
};

/** Return the index of the first top-level colon in a CSS declaration, or -1. */
export const findTopLevelCssColon = (declaration: string): number => {
  let idx = -1;
  scanCssTopLevel(declaration, (ch, i) => {
    if (ch === ':') {
      idx = i;
      return false;
    }
    return undefined;
  });
  return idx;
};

const findLastTopLevelCssBang = (
  value: string,
  work?: CssLexerWork
): number => {
  let last = -1;
  scanCssTopLevel(
    value,
    (ch, i) => {
      if (ch === '!') last = i;
    },
    work
  );
  return last;
};

/** Strip a trailing `!important` priority suffix and return the value and priority flag. */
export const parseCssDeclarationPriority = (
  property: string,
  rawValue: string,
  work?: CssLexerWork
): Readonly<{ important: boolean; value: string }> | null => {
  const lastBang = findLastTopLevelCssBang(rawValue, work);
  if (lastBang === -1) return { important: false, value: rawValue };
  const suffix = rawValue
    .slice(lastBang + 1)
    .trim()
    .toLowerCase();
  if (suffix === 'important') {
    const value = rawValue.slice(0, lastBang).trim();
    return !value ||
      (!property.startsWith('--') &&
        findLastTopLevelCssBang(value, work) !== -1)
      ? null
      : { important: true, value };
  }
  return property.startsWith('--')
    ? { important: false, value: rawValue }
    : null;
};

/** Parse a single CSS `property: value` declaration string into a structured record. */
export const parseCssDeclaration = (
  rawDeclaration: string
): ParsedCssDeclaration | null => {
  const trimmed = rawDeclaration.trim();
  const colon = trimmed ? findTopLevelCssColon(trimmed) : -1;
  if (colon <= 0) return null;
  const property = normalizeCssPropertyName(trimmed.slice(0, colon));
  const rawValue = trimmed.slice(colon + 1).trim();
  if (!property || !rawValue || hasUnbalancedCssDelimiters(rawValue)) {
    return null;
  }
  const parsed = parseCssDeclarationPriority(property, rawValue);
  return parsed
    ? { important: parsed.important, property, value: parsed.value }
    : null;
};

/** Split CSS text on a single-character top-level separator outside strings and blocks. */
export const splitCssTopLevel = (
  text: string,
  separator: string,
  maxItems = Number.POSITIVE_INFINITY
): string[] => {
  const items: string[] = [];
  let start = 0;
  let reachedMax = false;
  scanCssTopLevel(text, (ch, index) => {
    if (ch === separator) {
      items.push(text.slice(start, index));
      start = index + 1;
      if (items.length >= maxItems) {
        reachedMax = true;
        return false;
      }
    }
    return undefined;
  });
  if (!reachedMax && start <= text.length) items.push(text.slice(start));
  return items;
};

/** Split a CSS declaration block on top-level semicolons. */
export const splitCssDeclarations = (
  cssText: string,
  options?: Readonly<{
    maxItems?: number;
    skipNestedBlocks?: boolean;
    stripComments?: boolean;
  }>
): string[] => {
  const source = options?.stripComments ? stripCssComments(cssText) : cssText;
  const maxItems = options?.maxItems ?? Number.POSITIVE_INFINITY;
  const skipNested = options?.skipNestedBlocks === true;
  const items: string[] = [];
  let start = 0;
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  for (let i = 0; i < source.length;) {
    const ch = source[i];
    if (ch === '"' || ch === "'") {
      i = skipQuotedCssString(source, i);
      continue;
    }
    if (ch === '\\') {
      i = stepCssEscape(source, i);
      continue;
    }
    if (ch === '(') paren += 1;
    else if (ch === ')' && paren > 0) paren -= 1;
    else if (ch === '[') bracket += 1;
    else if (ch === ']' && bracket > 0) bracket -= 1;
    else if (!paren && !bracket) {
      if (skipNested && ch === '{') {
        i = skipBalancedCssBlock(source, i);
        start = i;
        continue;
      }
      if (skipNested && ch === '}') start = i + 1;
      else if (ch === '{') brace += 1;
      else if (ch === '}' && brace > 0) brace -= 1;
      if (ch === ';' && !brace) {
        const part = source.slice(start, i);
        if (part.trim()) {
          items.push(part);
          if (items.length >= maxItems) return items;
        }
        start = i + 1;
      }
    }
    i += 1;
  }
  if (start < source.length && items.length < maxItems) {
    const tail = source.slice(start);
    if (tail.trim()) items.push(tail);
  }
  return items;
};

const extractUnquotedCss = (value: string): string | null => {
  let out = '';
  for (let i = 0; i < value.length;) {
    const ch = value[i];
    if (ch === '\\') {
      const next = stepCssEscape(value, i);
      out += value.slice(i, next);
      i = next;
    } else if (ch === '"' || ch === "'") {
      const end = scanQuotedCssString(value, i, false);
      if (end === -1) return null;
      out += ' ';
      i = end;
    } else {
      out += ch;
      i += 1;
    }
  }
  return out;
};

/** Return `true` when CSS text outside comments and quoted strings references an external resource or active expression. */
export const isResourceBearingCss = (value: string): boolean => {
  const stripped = stripCssComments(value);
  return CSS_UNSAFE_FUNCTION_RE.test(
    decodeCssEscapes(extractUnquotedCss(stripped) ?? stripped)
  );
};

const safeStyleValueCache =
  /*#__PURE__*/
  new Map<string, boolean>();

const isSafeCssBase = (
  value: string,
  punctRe: RegExp,
  forbidImportant: boolean
): boolean => {
  if (
    hasControlChar(value) ||
    value.includes('<') ||
    value.includes('>') ||
    hasUnbalancedCssDelimiters(value)
  ) {
    return false;
  }
  const unquoted = extractUnquotedCss(value);
  if (unquoted === null || punctRe.test(unquoted)) return false;
  if (forbidImportant && findLastTopLevelCssBang(value) !== -1) return false;
  const decoded = decodeCssEscapes(unquoted);
  return (
    !decoded.includes('<') &&
    !decoded.includes('>') &&
    !punctRe.test(decoded) &&
    (!forbidImportant || !CSS_UNSAFE_IMPORTANT_RE.test(decoded)) &&
    !CSS_UNSAFE_FUNCTION_RE.test(decoded)
  );
};

const computeIsSafeStyleValue = (value: string): boolean =>
  value.trim().length > 0 &&
  isSafeCssBase(value, CSS_UNSAFE_UNQUOTED_PUNCT_RE, true);

/** Return `true` when a single CSS property value is safe to persist and serialize into inline `style` attributes. */
export const isSafeStyleValue = (value: string): boolean => {
  if (value.length > 256) return computeIsSafeStyleValue(value);
  const cached = safeStyleValueCache.get(value);
  if (cached !== undefined) return cached;
  const result = computeIsSafeStyleValue(value);
  if (safeStyleValueCache.size >= 512) safeStyleValueCache.clear();
  safeStyleValueCache.set(value, result);
  return result;
};

/** Return `true` when an inline CSS `style` attribute declaration list is safe. */
export const isSafeStyleAttribute = (value: string): boolean => {
  if (!isSafeCssBase(value, CSS_UNSAFE_ATTR_UNQUOTED_PUNCT_RE, false)) {
    return false;
  }
  for (const decl of splitCssDeclarations(value)) {
    const colon = findTopLevelCssColon(decl);
    if (colon <= 0 || !normalizeCssPropertyName(decl.slice(0, colon))) {
      return false;
    }
    const raw = decl.slice(colon + 1).trim();
    if (!raw || !isSafeStyleValue(raw)) return false;
  }
  return true;
};

const validateCssStyleEntry = (
  rawProp: string,
  rawVal: unknown,
  options?: Readonly<{
    allowedStyles?: ReadonlySet<string>;
    stripPriority?: boolean;
  }>
):
  | Readonly<{ ok: true; property: string; value: string }>
  | Readonly<{ ok: false; property: string; reason: string }> => {
  if (!isSafeObjectKey(rawProp) || typeof rawVal !== 'string') {
    return {
      ok: false,
      property: String(rawProp).slice(0, 64),
      reason: 'Invalid CSS property entry.',
    };
  }
  const property = normalizeCssPropertyName(rawProp);
  if (!property) {
    const trimmed = rawProp.trim().slice(0, 64);
    return {
      ok: false,
      property: trimmed,
      reason: `Invalid CSS property "${trimmed}".`,
    };
  }
  if (options?.allowedStyles && !options.allowedStyles.has(property)) {
    return {
      ok: false,
      property,
      reason: `Disallowed CSS property "${property}".`,
    };
  }
  const trimmedVal = rawVal.trim();
  const value = options?.stripPriority
    ? (parseCssDeclarationPriority(property, trimmedVal)?.value ?? trimmedVal)
    : trimmedVal;
  return value && isSafeStyleValue(value)
    ? { ok: true, property, value }
    : { ok: false, property, reason: `Unsafe CSS value for "${property}".` };
};

/** Parse an inline CSS `style` string into a normalized, sorted map of safe CSS property -> value pairs. */
export const parseInlineCssDeclarations = (
  cssText: string,
  options?: Readonly<{ allowedStyles?: ReadonlySet<string> }>
): Readonly<{
  removed: ReadonlyArray<Readonly<{ property: string; reason: string }>>;
  styles: Readonly<Record<string, string>>;
}> => {
  if (!cssText.trim()) {
    return Object.freeze({
      removed: Object.freeze([]),
      styles: Object.freeze({}),
    });
  }
  const map = new Map<string, string>();
  const removed: Array<Readonly<{ property: string; reason: string }>> = [];
  for (const rawDecl of splitCssDeclarations(stripCssComments(cssText), {
    skipNestedBlocks: true,
    stripComments: false,
  })) {
    const colon = findTopLevelCssColon(rawDecl);
    if (colon <= 0) {
      removed.push(
        Object.freeze({
          property: rawDecl.trim().slice(0, 64),
          reason: 'Malformed CSS declaration.',
        })
      );
      continue;
    }
    const entry = validateCssStyleEntry(
      rawDecl.slice(0, colon),
      rawDecl.slice(colon + 1),
      {
        allowedStyles: options?.allowedStyles,
        stripPriority: true,
      }
    );
    if (entry.ok) map.set(entry.property, entry.value);
    else {
      removed.push(
        Object.freeze({ property: entry.property, reason: entry.reason })
      );
    }
  }
  const styles: Record<string, string> = {};
  for (const k of [...map.keys()].sort()) {
    const val = map.get(k);
    if (val !== undefined) styles[k] = val;
  }
  return Object.freeze({
    removed: Object.freeze(removed),
    styles: Object.freeze(styles),
  });
};

/** Serializes a map of CSS properties into a sanitized inline style string. */
export const serializeInlineCssDeclarations = (
  styles: Readonly<Record<string, string>>
): string => {
  const parts: string[] = [];
  for (const k of Object.keys(styles).filter(isSafeObjectKey).sort()) {
    const entry = validateCssStyleEntry(k, styles[k]);
    if (entry.ok) parts.push(`${entry.property}: ${entry.value}`);
  }
  return parts.join('; ');
};
