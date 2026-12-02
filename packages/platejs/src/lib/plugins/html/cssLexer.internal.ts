const STANDARD_PROPERTY_RE = /^-?[a-z][a-z0-9-]*$/;
const CSS_ESCAPE_RE = /\\(?:([\da-f]{1,6})[\t\n\f\r ]?|([^\n\f\r\da-f]))/giu;

export const isCssWhitespaceCode = (code: number): boolean =>
  code === 0x20 ||
  code === 0x09 ||
  code === 0x0a ||
  code === 0x0c ||
  code === 0x0d;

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
 * Level 3 §4.3.7 (1..6 hex digits plus optional single `\r\n` or whitespace,
 * CRLF line continuation, or one escaped character).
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
 * Syntax Level 3 §4.3.7. Returns `null` for an escaped newline (`\n`, `\r`, `\f`).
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

// Normalize CRLF first per CSS Syntax Level 3 §3.3 so `\75\r\nrl(` decodes
// identically to browsers.
export const decodeCssEscapes = (value: string): string =>
  value
    .replaceAll('\r\n', '\n')
    .replaceAll(
      CSS_ESCAPE_RE,
      (_, hex: string | undefined, character: string | undefined) =>
        hex === undefined ? (character ?? '') : decodeHexCodePoint(hex)
    );

export const normalizeCssPropertyName = (rawName: string): string | null => {
  const trimmed = rawName.trim();

  if (trimmed.startsWith('--')) {
    return trimmed.length > 2 && !/\s/.test(trimmed) ? trimmed : null;
  }

  const lower = trimmed.toLowerCase();

  return STANDARD_PROPERTY_RE.test(lower) ? lower : null;
};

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

export type CssLexerWork = {
  steps: number;
};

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

/**
 * Strip CSS comments outside quoted strings, optionally also stripping HTML
 * comment delimiters (`<!--` / `-->`) so quoted attribute selectors such as
 * `[data-note="<!--"]` remain intact.
 */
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

/**
 * Parse an optional trailing `!important` priority in linear time and reject
 * invalid `!` suffixes on non-custom properties.
 */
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

export type ParsedCssDeclaration = Readonly<{
  important: boolean;
  property: string;
  value: string;
}>;

/**
 * Parse one CSS `property: value [!important]` declaration, rejecting invalid
 * property names, unbalanced delimiters, and malformed `!` suffixes.
 */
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

/**
 * Split top-level CSS declarations separated by `;`, optionally stripping CSS
 * comments first or discarding CSS Nesting `{ ... }` child blocks so nested
 * rules never leak onto an outer selector.
 */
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
