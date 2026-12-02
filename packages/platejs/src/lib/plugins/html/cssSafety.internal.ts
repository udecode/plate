import {
  decodeCssEscapes,
  findClosingCssQuote,
  findLastTopLevelCssBang,
  findTopLevelCssColon,
  hasUnbalancedCssDelimiters,
  normalizeCssPropertyName,
  splitCssDeclarations,
  stepCssEscape,
  stripCssComments,
} from './cssLexer.internal';

const CSS_UNSAFE_FUNCTION_RE =
  /(?:\burl\s*\(|\bimage-set\s*\(|\bsrc\s*\(|@import\b|\bexpression\s*\(|\battr\s*\()/iu;
const CSS_UNSAFE_UNQUOTED_PUNCT_RE = /[;:{}]|\/\*|\*\//;
const CSS_UNSAFE_ATTR_UNQUOTED_PUNCT_RE = /[{}]|\/\*|\*\//;
const CSS_UNSAFE_IMPORTANT_RE = /!\s*important\b/iu;

const hasControlCharacter = (value: string): boolean => {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);

    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }

  return false;
};

// Extract text outside balanced CSS quoted string literals (`"..."` / `'...'`),
// honoring backslash escapes outside strings so `\"` or `\'` never opens a
// phantom string literal. Returns `null` when a quoted string is unclosed.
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
      // Keep a space separator so adjacent tokens across a string never merge.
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

/**
 * Return `true` when a single CSS property value is safe to persist, serialize
 * into HTML or Markdown `style` attributes, and pass into React/static inline
 * styles. Quoted CSS string literals (such as `font-family: "Foo;Bar !important"`,
 * `font-family: "url(Notes)"`, and `'\5FAE\8F6F\96C5\9ED1'`) and escaped idents
 * (`O\'Reilly`) remain valid while unquoted declaration breaks, comments,
 * `<`/`>`, `!important`, unbalanced delimiters, non-whitespace control
 * characters, and resource/expression functions are rejected.
 */
export const isSafeStyleValue = (value: string): boolean => {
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
 * Return `true` when a serialized HTML `style` attribute declaration list is
 * safe: every `;`-separated declaration must have a valid CSS property name and
 * satisfy `isSafeStyleValue`, with zero unquoted comments, blocks, `<`/`>`,
 * control characters, or unbalanced delimiters.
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
