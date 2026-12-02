const STANDARD_PROPERTY_RE = /^-?[a-z][a-z0-9-]*$/;

export const isCssWhitespaceCode = (code: number): boolean =>
  code === 0x20 ||
  code === 0x09 ||
  code === 0x0a ||
  code === 0x0c ||
  code === 0x0d;

export const isCssWhitespaceChar = (ch: string): boolean =>
  ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';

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
      if (text[i + 1] === '\r' && text[i + 2] === '\n') {
        i += 3;
      } else {
        i += 2;
      }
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
      if (text[i + 1] === '\r' && text[i + 2] === '\n') {
        i += 3;
      } else {
        i += 2;
      }
      continue;
    }
    if (ch === '\n' || ch === '\r' || ch === '\f') return i;
    i += 1;
  }

  return text.length;
};

export const hasUnbalancedCssDelimiters = (text: string): boolean => {
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    if (ch === '\\') {
      if (i + 1 >= text.length) return true;
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const end = findClosingCssQuote(text, i);

      if (end === -1) return true;
      i = end;
      continue;
    }
    if (ch === '(') parenDepth += 1;
    else if (ch === ')') {
      if (parenDepth === 0) return true;
      parenDepth -= 1;
    } else if (ch === '[') bracketDepth += 1;
    else if (ch === ']') {
      if (bracketDepth === 0) return true;
      bracketDepth -= 1;
    } else if (ch === '{') braceDepth += 1;
    else if (ch === '}') {
      if (braceDepth === 0) return true;
      braceDepth -= 1;
    }
    i += 1;
  }

  return parenDepth !== 0 || bracketDepth !== 0 || braceDepth !== 0;
};

export const skipBalancedCssBlock = (text: string, start: number): number => {
  let depth = 1;
  let i = start + 1;

  while (i < text.length && depth > 0) {
    const ch = text[i];

    if (ch === '"' || ch === "'") {
      i = skipQuotedCssString(text, i);
      continue;
    }
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') depth -= 1;
    i += 1;
  }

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
      out += input.slice(i, i + 2);
      i += 2;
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
  onChar: (ch: string, index: number) => boolean | void
): void => {
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let i = 0;

  while (i < value.length) {
    const ch = value[i];

    if (ch === '"' || ch === "'") {
      i = skipQuotedCssString(value, i);
      continue;
    }
    if (ch === '\\') {
      i += 2;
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
      return;
    }
    i += 1;
  }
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

export const findLastTopLevelCssBang = (value: string): number => {
  let lastBang = -1;

  scanCssTopLevel(value, (ch, index) => {
    if (ch === '!') lastBang = index;
  });

  return lastBang;
};

/**
 * Parse an optional trailing `!important` priority in linear time and reject
 * invalid `!` suffixes on non-custom properties.
 */
export const parseCssDeclarationPriority = (
  property: string,
  rawValue: string
): Readonly<{ important: boolean; value: string }> | null => {
  const lastBang = findLastTopLevelCssBang(rawValue);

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
    if (!property.startsWith('--') && findLastTopLevelCssBang(value) !== -1) {
      return null;
    }

    return { important: true, value };
  }

  if (!property.startsWith('--')) return null;

  return { important: false, value: rawValue };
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
      i += 2;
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
