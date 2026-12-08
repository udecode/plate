const STANDARD_PROPERTY_RE = /^-?[a-z][a-z0-9-]*$/;
const CSS_ESCAPE_RE = /\\(?:([\da-f]{1,6})[\t\n\f\r ]?|([^\n\f\r\da-f]))/giu;
const CSS_UNSAFE_FUNCTION_RE =
  /(?:\burl\s*\(|\bimage-set\s*\(|\bsrc\s*\(|@import\b|\bexpression\s*\(|\battr\s*\()/iu;
const CSS_UNSAFE_UNQUOTED_PUNCT_RE = /[;:{}]|\/\*|\*\//;
const CSS_UNSAFE_ATTR_UNQUOTED_PUNCT_RE = /[{}]|\/\*|\*\//;
const CSS_UNSAFE_IMPORTANT_RE = /!\s*important\b/iu;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const isSafeObjectKey = (key: string): boolean =>
  key.length > 0 && !FORBIDDEN_KEYS.has(key);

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

const isHexDigitCode = (code: number): boolean =>
  (code >= 0x30 && code <= 0x39) ||
  (code >= 0x41 && code <= 0x46) ||
  (code >= 0x61 && code <= 0x66);

const decodeHexCodePoint = (hex: string): string => {
  const codePoint = Number.parseInt(hex, 16);

  return String.fromCodePoint(
    codePoint === 0 ||
      codePoint > 0x10_ff_ff ||
      (codePoint >= 0xd8_00 && codePoint <= 0xdf_ff)
      ? 0xff_fd
      : codePoint
  );
};

/**
 * Advance past one CSS backslash escape starting at `index` per CSS Syntax
 * Level 3 §4.3.7.
 */
export const stepCssEscape = (text: string, index: number): number => {
  if (index + 1 >= text.length) return index + 1;
  if (text[index + 1] === '\r' && text[index + 2] === '\n') return index + 3;

  let hexEnd = index + 1;

  while (
    hexEnd < text.length &&
    hexEnd - (index + 1) < 6 &&
    isHexDigitCode(text.charCodeAt(hexEnd))
  ) {
    hexEnd += 1;
  }

  if (hexEnd > index + 1) {
    if (text[hexEnd] === '\r' && text[hexEnd + 1] === '\n') return hexEnd + 2;
    if (hexEnd < text.length && isCssWhitespaceChar(text[hexEnd])) {
      return hexEnd + 1;
    }

    return hexEnd;
  }

  return index + 2;
};

/**
 * Decode one CSS escape sequence starting at `text[index] === '\\'` per CSS
 * Syntax Level 3 §4.3.7. Returns `null` for an escaped newline.
 */
export const decodeCssEscapeAt = (
  text: string,
  index: number
): Readonly<{ char: string; end: number }> | null => {
  const next = text[index + 1];

  if (next === undefined) {
    return { char: '\uFFFD', end: index + 1 };
  }
  if (next === '\n' || next === '\r' || next === '\f') {
    return null;
  }

  let hexEnd = index + 1;

  while (
    hexEnd < text.length &&
    hexEnd - (index + 1) < 6 &&
    isHexDigitCode(text.charCodeAt(hexEnd))
  ) {
    hexEnd += 1;
  }

  if (hexEnd > index + 1) {
    let end = hexEnd;

    if (text[end] === '\r' && text[end + 1] === '\n') {
      end += 2;
    } else if (end < text.length && isCssWhitespaceChar(text[end])) {
      end += 1;
    }

    return {
      char: decodeHexCodePoint(text.slice(index + 1, hexEnd)),
      end,
    };
  }

  return { char: next, end: index + 2 };
};

/** Decode CSS backslash escape sequences into a plain string. */
export const decodeCssEscapes = (value: string): string =>
  value
    .replaceAll('\r\n', '\n')
    .replaceAll(
      CSS_ESCAPE_RE,
      (_, hex: string | undefined, character: string | undefined) =>
        hex === undefined ? (character ?? '') : decodeHexCodePoint(hex)
    );

/** Normalize a CSS property name, returning null for invalid or custom names. */
export const normalizeCssPropertyName = (rawName: string): string | null => {
  const trimmed = rawName.trim();

  if (trimmed.startsWith('--')) {
    return trimmed.length > 2 && !/\s/.test(trimmed) && isSafeObjectKey(trimmed)
      ? trimmed
      : null;
  }

  const lower = trimmed.toLowerCase();

  return STANDARD_PROPERTY_RE.test(lower) && isSafeObjectKey(lower)
    ? lower
    : null;
};

/** Find the closing quote index for a CSS string starting at `start`, or -1. */
export const findClosingCssQuote = (text: string, start: number): number => {
  const quote = text[start];
  let i = start + 1;

  while (i < text.length) {
    const ch = text[i];

    if (ch === '\\') {
      i = stepCssEscape(text, i);
      continue;
    }
    if (ch === '\n' || ch === '\r' || ch === '\f') return -1;
    if (ch === quote) return i + 1;
    i += 1;
  }

  return -1;
};

/** Advance past a quoted CSS string starting at `start`. */
export const skipQuotedCssString = (text: string, start: number): number => {
  const end = findClosingCssQuote(text, start);

  if (end !== -1) return end;

  let i = start + 1;

  while (i < text.length) {
    const ch = text[i];

    if (ch === '\\') {
      i = stepCssEscape(text, i);
      continue;
    }
    if (ch === '\n' || ch === '\r' || ch === '\f') return i;
    i += 1;
  }

  return text.length;
};

/** Return true when CSS input contains unbalanced quotes, parens, brackets, or braces. */
export const hasUnbalancedCssDelimiters = (text: string): boolean => {
  const stack: Array<'(' | '[' | '{'> = [];
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    if (ch === '\\') {
      if (i + 1 >= text.length) return true;
      i = stepCssEscape(text, i);
      continue;
    }
    if (ch === '"' || ch === "'") {
      const end = findClosingCssQuote(text, i);

      if (end === -1) return true;
      i = end;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      stack.push(ch);
    } else if (ch === ')' || ch === ']' || ch === '}') {
      const expected = ch === ')' ? '(' : ch === ']' ? '[' : '{';

      if (stack.pop() !== expected) return true;
    }
    i += 1;
  }

  return stack.length !== 0;
};

/** Mutable work-budget tracker shared across bounded CSS lexer passes. */
export type CssLexerWork = {
  steps: number;
};

/** Advance past a balanced CSS paren, bracket, or brace block starting at `start`. */
export const skipBalancedCssBlock = (
  text: string,
  start: number,
  work?: CssLexerWork
): number => {
  const stack: Array<'(' | '[' | '{'> = ['{'];
  let openBraces = 1;
  let openParens = 0;
  let openBrackets = 0;
  let steps = 0;
  let i = start + 1;

  while (i < text.length && stack.length > 0) {
    steps += 1;
    const ch = text[i];

    if (ch === '"' || ch === "'") {
      i = skipQuotedCssString(text, i);
      continue;
    }
    if (ch === '\\') {
      i = stepCssEscape(text, i);
      continue;
    }
    if (ch === '{') {
      stack.push('{');
      openBraces += 1;
    } else if (ch === '(') {
      stack.push('(');
      openParens += 1;
    } else if (ch === '[') {
      stack.push('[');
      openBrackets += 1;
    } else if (ch === '}' || ch === ')' || ch === ']') {
      const hasMatch =
        ch === '}'
          ? openBraces > 0
          : ch === ')'
            ? openParens > 0
            : openBrackets > 0;

      if (hasMatch) {
        const expected = ch === '}' ? '{' : ch === ')' ? '(' : '[';

        while (stack.length > 0) {
          steps += 1;
          const popped = stack.pop();

          if (popped === '{') openBraces -= 1;
          else if (popped === '(') openParens -= 1;
          else if (popped === '[') openBrackets -= 1;
          if (popped === expected) break;
        }
      }
    }
    i += 1;
  }

  if (work) work.steps += steps;

  return i;
};

/** Strip CSS block comments outside quoted strings within the lexer work budget. */
export const stripCssComments = (
  input: string,
  options?: Readonly<{ stripHtmlDelimiters?: boolean }>
): string => {
  const stripHtmlDelimiters = options?.stripHtmlDelimiters === true;
  let out = '';
  let i = 0;

  while (i < input.length) {
    const ch = input[i];

    if (ch === '"' || ch === "'") {
      const end = skipQuotedCssString(input, i);

      out += input.slice(i, end);
      i = end;
      continue;
    }
    if (ch === '\\' && i + 1 < input.length) {
      const next = stepCssEscape(input, i);

      out += input.slice(i, next);
      i = next;
      continue;
    }
    if (ch === '/' && input[i + 1] === '*') {
      const end = input.indexOf('*/', i + 2);

      out += ' ';
      if (end === -1) break;
      i = end + 2;
      continue;
    }
    if (stripHtmlDelimiters && ch === '<' && input.startsWith('<!--', i)) {
      out += ' ';
      i += 4;
      continue;
    }
    if (stripHtmlDelimiters && ch === '-' && input.startsWith('-->', i)) {
      out += ' ';
      i += 3;
      continue;
    }
    out += ch;
    i += 1;
  }

  return out;
};

/** Walk top-level CSS tokens outside comments, strings, and nested blocks. */
export const scanCssTopLevel = (
  value: string,
  onChar: (ch: string, index: number) => boolean | void,
  work?: CssLexerWork
): void => {
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let steps = 0;
  let i = 0;

  while (i < value.length) {
    steps += 1;
    const ch = value[i];

    if (ch === '"' || ch === "'") {
      i = skipQuotedCssString(value, i);
      continue;
    }
    if (ch === '\\') {
      i = stepCssEscape(value, i);
      continue;
    }
    if (ch === '(') parenDepth += 1;
    else if (ch === ')' && parenDepth > 0) parenDepth -= 1;
    else if (ch === '[') bracketDepth += 1;
    else if (ch === ']' && bracketDepth > 0) bracketDepth -= 1;
    else if (ch === '{') braceDepth += 1;
    else if (ch === '}' && braceDepth > 0) braceDepth -= 1;
    else if (
      parenDepth === 0 &&
      bracketDepth === 0 &&
      braceDepth === 0 &&
      onChar(ch, i) === false
    ) {
      if (work) work.steps += steps;

      return;
    }
    i += 1;
  }

  if (work) work.steps += steps;
};

/** Return the index of the first top-level colon in a CSS declaration, or -1. */
export const findTopLevelCssColon = (declaration: string): number => {
  let colonIndex = -1;

  scanCssTopLevel(declaration, (ch, index) => {
    if (ch === ':') {
      colonIndex = index;

      return false;
    }

    return true;
  });

  return colonIndex;
};

/** Return the index of the last top-level `!` priority marker in a CSS value, or -1. */
export const findLastTopLevelCssBang = (
  value: string,
  work?: CssLexerWork
): number => {
  let lastBang = -1;

  scanCssTopLevel(
    value,
    (ch, index) => {
      if (ch === '!') lastBang = index;
    },
    work
  );

  return lastBang;
};

/** Strip a trailing `!important` priority suffix and return the value and priority flag. */
export const parseCssDeclarationPriority = (
  property: string,
  rawValue: string,
  work?: CssLexerWork
): Readonly<{ important: boolean; value: string }> | null => {
  const lastBang = findLastTopLevelCssBang(rawValue, work);

  if (lastBang === -1) {
    return { important: false, value: rawValue };
  }

  const suffix = rawValue
    .slice(lastBang + 1)
    .trim()
    .toLowerCase();

  if (suffix === 'important') {
    const value = rawValue.slice(0, lastBang).trim();

    if (!value) return null;
    if (
      !property.startsWith('--') &&
      findLastTopLevelCssBang(value, work) !== -1
    ) {
      return null;
    }

    return { important: true, value };
  }

  if (!property.startsWith('--')) return null;

  return { important: false, value: rawValue };
};

/** Parsed inline CSS declaration with normalized property name, value, and priority flag. */
export type ParsedCssDeclaration = Readonly<{
  important: boolean;
  property: string;
  value: string;
}>;

/** Parse a single CSS `property: value` declaration string into a structured record. */
export const parseCssDeclaration = (
  rawDeclaration: string
): ParsedCssDeclaration | null => {
  const trimmed = rawDeclaration.trim();

  if (!trimmed) return null;

  const colonIndex = findTopLevelCssColon(trimmed);

  if (colonIndex <= 0) return null;

  const property = normalizeCssPropertyName(trimmed.slice(0, colonIndex));

  if (!property) return null;

  const rawValue = trimmed.slice(colonIndex + 1).trim();

  if (!rawValue || hasUnbalancedCssDelimiters(rawValue)) return null;

  const parsed = parseCssDeclarationPriority(property, rawValue);

  if (!parsed) return null;

  return {
    important: parsed.important,
    property,
    value: parsed.value,
  };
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

    return true;
  });

  if (!reachedMax && start <= text.length) {
    items.push(text.slice(start));
  }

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
  const skipNestedBlocks = options?.skipNestedBlocks === true;
  const items: string[] = [];
  let start = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let i = 0;

  while (i < source.length) {
    const ch = source[i];

    if (ch === '"' || ch === "'") {
      i = skipQuotedCssString(source, i);
      continue;
    }
    if (ch === '\\') {
      i = stepCssEscape(source, i);
      continue;
    }
    if (ch === '(') {
      parenDepth += 1;
      i += 1;
      continue;
    }
    if (ch === ')' && parenDepth > 0) {
      parenDepth -= 1;
      i += 1;
      continue;
    }
    if (ch === '[') {
      bracketDepth += 1;
      i += 1;
      continue;
    }
    if (ch === ']' && bracketDepth > 0) {
      bracketDepth -= 1;
      i += 1;
      continue;
    }
    if (parenDepth === 0 && bracketDepth === 0) {
      if (skipNestedBlocks) {
        if (ch === '{') {
          i = skipBalancedCssBlock(source, i);
          start = i;
          continue;
        }
        if (ch === '}') {
          start = i + 1;
          i += 1;
          continue;
        }
      } else {
        if (ch === '{') {
          braceDepth += 1;
          i += 1;
          continue;
        }
        if (ch === '}' && braceDepth > 0) {
          braceDepth -= 1;
          i += 1;
          continue;
        }
      }

      if (ch === ';' && braceDepth === 0) {
        const part = source.slice(start, i);

        if (part.trim()) {
          items.push(part);
          if (items.length >= maxItems) return items;
        }
        start = i + 1;
        i += 1;
        continue;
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

const hasControlCharacter = (value: string): boolean => {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);

    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }

  return false;
};

const extractUnquotedCss = (value: string): string | null => {
  let unquoted = '';
  let i = 0;

  while (i < value.length) {
    const ch = value[i];

    if (ch === '\\') {
      const next = stepCssEscape(value, i);

      unquoted += value.slice(i, next);
      i = next;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const end = findClosingCssQuote(value, i);

      if (end === -1) return null;
      unquoted += ' ';
      i = end;
      continue;
    }
    unquoted += ch;
    i += 1;
  }

  return unquoted;
};

/**
 * Return `true` when CSS text outside comments and quoted strings references an
 * external resource or active expression (`url()`, `image-set()`, `src()`,
 * `@import`, `expression()`, `attr()`), accounting for CSS escape sequences.
 */
export const isResourceBearingCss = (value: string): boolean => {
  const stripped = stripCssComments(value);
  const unquoted = extractUnquotedCss(stripped);

  if (unquoted === null) {
    return CSS_UNSAFE_FUNCTION_RE.test(decodeCssEscapes(stripped));
  }

  return CSS_UNSAFE_FUNCTION_RE.test(decodeCssEscapes(unquoted));
};

const SAFE_STYLE_VALUE_CACHE_LIMIT = 512;
const SAFE_STYLE_VALUE_CACHE_MAX_LENGTH = 256;
const safeStyleValueCache = new Map<string, boolean>();

/**
 * Return `true` when a single CSS property value is safe to persist and
 * serialize into inline `style` attributes.
 */
export const isSafeStyleValue = (value: string): boolean => {
  if (value.length > SAFE_STYLE_VALUE_CACHE_MAX_LENGTH) {
    return computeIsSafeStyleValue(value);
  }
  const cached = safeStyleValueCache.get(value);

  if (cached !== undefined) return cached;

  const result = computeIsSafeStyleValue(value);

  if (safeStyleValueCache.size >= SAFE_STYLE_VALUE_CACHE_LIMIT) {
    safeStyleValueCache.clear();
  }
  safeStyleValueCache.set(value, result);

  return result;
};

const computeIsSafeStyleValue = (value: string): boolean => {
  if (value.trim().length === 0) return false;
  if (hasControlCharacter(value)) return false;
  if (value.includes('<') || value.includes('>')) return false;
  if (hasUnbalancedCssDelimiters(value)) return false;

  const unquoted = extractUnquotedCss(value);

  if (unquoted === null) return false;
  if (CSS_UNSAFE_UNQUOTED_PUNCT_RE.test(unquoted)) return false;
  if (findLastTopLevelCssBang(value) !== -1) return false;

  const decoded = decodeCssEscapes(unquoted);

  if (decoded.includes('<') || decoded.includes('>')) return false;
  if (CSS_UNSAFE_UNQUOTED_PUNCT_RE.test(decoded)) return false;
  if (CSS_UNSAFE_IMPORTANT_RE.test(decoded)) return false;
  if (CSS_UNSAFE_FUNCTION_RE.test(decoded)) return false;

  return true;
};

/**
 * Return `true` when an inline CSS `style` attribute declaration list is safe.
 */
export const isSafeStyleAttribute = (value: string): boolean => {
  if (hasControlCharacter(value)) return false;
  if (value.includes('<') || value.includes('>')) return false;
  if (hasUnbalancedCssDelimiters(value)) return false;

  const unquoted = extractUnquotedCss(value);

  if (unquoted === null) return false;
  if (CSS_UNSAFE_ATTR_UNQUOTED_PUNCT_RE.test(unquoted)) return false;

  const decoded = decodeCssEscapes(unquoted);

  if (decoded.includes('<') || decoded.includes('>')) return false;
  if (CSS_UNSAFE_ATTR_UNQUOTED_PUNCT_RE.test(decoded)) return false;
  if (CSS_UNSAFE_FUNCTION_RE.test(decoded)) return false;

  for (const declaration of splitCssDeclarations(value)) {
    const colonIndex = findTopLevelCssColon(declaration);

    if (colonIndex <= 0) return false;

    const property = normalizeCssPropertyName(declaration.slice(0, colonIndex));

    if (!property) return false;

    const rawValue = declaration.slice(colonIndex + 1).trim();

    if (!rawValue || !isSafeStyleValue(rawValue)) return false;
  }

  return true;
};

/**
 * Parse an inline CSS `style` string into a normalized, sorted map of safe
 * CSS property -> value pairs, stripping comments and `!important` trailers
 * while tracking rejected declarations.
 */
export const parseInlineCssDeclarations = (
  cssText: string,
  options?: Readonly<{ allowedStyles?: ReadonlySet<string> }>
): Readonly<{
  removed: ReadonlyArray<Readonly<{ property: string; reason: string }>>;
  styles: Readonly<Record<string, string>>;
}> => {
  const map = new Map<string, string>();
  const removed: Array<Readonly<{ property: string; reason: string }>> = [];

  if (cssText.trim().length === 0) {
    return Object.freeze({
      removed: Object.freeze([]),
      styles: Object.freeze({}),
    });
  }

  const stripped = stripCssComments(cssText);

  if (hasControlCharacter(stripped) || isResourceBearingCss(stripped)) {
    // Still parse per-declaration so safe siblings survive if only one
    // declaration carries a resource function, unless the whole text has
    // malformed unclosed quotes/controls.
  }

  for (const rawDecl of splitCssDeclarations(stripped, {
    skipNestedBlocks: true,
    stripComments: false,
  })) {
    const colonIndex = findTopLevelCssColon(rawDecl);

    if (colonIndex <= 0) {
      removed.push(
        Object.freeze({
          property: rawDecl.trim().slice(0, 64),
          reason: 'Malformed CSS declaration.',
        })
      );
      continue;
    }

    const rawProp = rawDecl.slice(0, colonIndex);
    const property = normalizeCssPropertyName(rawProp);

    if (!property) {
      removed.push(
        Object.freeze({
          property: rawProp.trim().slice(0, 64),
          reason: `Invalid CSS property "${rawProp.trim().slice(0, 64)}".`,
        })
      );
      continue;
    }

    if (options?.allowedStyles && !options.allowedStyles.has(property)) {
      removed.push(
        Object.freeze({
          property,
          reason: `Disallowed CSS property "${property}".`,
        })
      );
      continue;
    }

    const rawValue = rawDecl.slice(colonIndex + 1).trim();
    const parsedPriority = parseCssDeclarationPriority(property, rawValue);
    const value = parsedPriority?.value ?? rawValue;

    if (!value || !isSafeStyleValue(value)) {
      removed.push(
        Object.freeze({
          property,
          reason: `Unsafe CSS value for "${property}".`,
        })
      );
      continue;
    }

    map.set(property, value);
  }

  const out: Record<string, string> = {};

  for (const key of [...map.keys()].sort()) {
    const val = map.get(key);

    if (val !== undefined) out[key] = val;
  }

  return Object.freeze({
    removed: Object.freeze(removed),
    styles: Object.freeze(out),
  });
};

/**
 * Serialize a style map into a deterministic sorted inline CSS `style` string,
 * skipping any invalid or unsafe property/value entries.
 */
export const serializeInlineCssDeclarations = (
  styles: Readonly<Record<string, string>>
): string => {
  const keys = Object.keys(styles)
    .filter((key) => isSafeObjectKey(key))
    .sort();
  const parts: string[] = [];

  for (const rawKey of keys) {
    const property = normalizeCssPropertyName(rawKey);
    const value = styles[rawKey];

    if (!property || typeof value !== 'string') continue;
    const trimmed = value.trim();

    if (!trimmed || !isSafeStyleValue(trimmed)) continue;
    parts.push(`${property}: ${trimmed}`);
  }

  return parts.join('; ');
};
