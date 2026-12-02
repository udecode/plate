import {
  findClosingCssQuote,
  findLastTopLevelCssBang,
  hasUnbalancedCssDelimiters,
  stripCssComments,
} from './cssLexer.internal';

const CSS_ESCAPE_RE = /\\(?:([\da-f]{1,6})[\t\n\f\r ]?|([^\n\f\r\da-f]))/giu;
const CSS_UNSAFE_FUNCTION_RE =
  /(?:\burl\s*\(|\bimage-set\s*\(|\bsrc\s*\(|@import\b|\bexpression\s*\(|\battr\s*\()/iu;
const CSS_UNSAFE_UNQUOTED_PUNCT_RE = /[;{}]|\/\*|\*\//;
const CSS_UNSAFE_IMPORTANT_RE = /!\s*important\b/iu;

const hasControlCharacter = (value: string): boolean => {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);

    // Allow standard CSS whitespace (TAB, LF, FF, CR); reject NUL and other C0/C1 controls.
    if (code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d) {
      continue;
    }
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }

  return false;
};

// A CSS escape can spell `url(` or `;` without the literal characters appearing
// in the source. Normalize CRLF first per CSS Syntax Level 3 §3.3 so
// `\75\r\nrl(` decodes identically to browsers.
const decodeCssEscapes = (value: string): string =>
  value
    .replaceAll('\r\n', '\n')
    .replaceAll(
      CSS_ESCAPE_RE,
      (_, hex: string | undefined, character: string | undefined) => {
        if (hex === undefined) return character ?? '';
        const codePoint = Number.parseInt(hex, 16);

        return String.fromCodePoint(
          codePoint === 0 ||
            codePoint > 0x10_ff_ff ||
            (codePoint >= 0xd8_00 && codePoint <= 0xdf_ff)
            ? 0xff_fd
            : codePoint
        );
      }
    );

// Extract text outside balanced CSS quoted string literals (`"..."` / `'...'`),
// honoring backslash escapes outside strings so `\"` or `\'` never opens a
// phantom string literal. Returns `null` when a quoted string is unclosed.
const extractUnquotedCss = (value: string): string | null => {
  let unquoted = '';
  let i = 0;

  while (i < value.length) {
    const ch = value[i];

    if (ch === '\\') {
      if (i + 1 >= value.length) {
        unquoted += ch;
        i += 1;
        continue;
      }
      if (value[i + 1] === '\r' && value[i + 2] === '\n') {
        unquoted += value.slice(i, i + 3);
        i += 3;
      } else {
        unquoted += value.slice(i, i + 2);
        i += 2;
      }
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
