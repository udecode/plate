// Shared Markdown/MDX code fence language and metadata helpers for doc gates.

export const CODE_FENCE_LANGS = new Set([
  'cjs',
  'cts',
  'javascript',
  'js',
  'jsx',
  'mjs',
  'mts',
  'ts',
  'tsx',
  'typescript',
]);

export const LEGACY_V53_FIRST_LINE_RE =
  /^\s*\/\/\s*(?:v53\b|before\s*\(?v53\b|legacy\s+v53\b)/iu;

export function hasLegacyFirstLineComment(code = '') {
  const firstNonEmpty = code
    .split(/\r?\n/u)
    .find((line) => line.trim().length > 0);
  return Boolean(firstNonEmpty && LEGACY_V53_FIRST_LINE_RE.test(firstNonEmpty));
}

/**
 * Tokenizes fence info metadata into attributes (`key=value`) and standalone
 * unquoted flag tokens. Quoted strings (such as `title="from v53 to v54"`) are
 * never misparsed as standalone flags.
 */
export function parseFenceMeta(meta = '') {
  const tokens = [];
  let i = 0;
  const len = meta.length;

  while (i < len) {
    while (i < len && /\s/u.test(meta[i])) i += 1;
    if (i >= len) break;

    let raw = '';
    let hasQuotes = false;
    while (i < len && !/\s/u.test(meta[i])) {
      const ch = meta[i];
      if (ch === '"' || ch === "'") {
        hasQuotes = true;
        const quote = ch;
        raw += ch;
        i += 1;
        while (i < len && meta[i] !== quote) {
          if (meta[i] === '\\' && i + 1 < len) {
            raw += meta[i] + meta[i + 1];
            i += 2;
            continue;
          }
          raw += meta[i];
          i += 1;
        }
        if (i < len && meta[i] === quote) {
          raw += quote;
          i += 1;
        }
      } else {
        raw += ch;
        i += 1;
      }
    }
    if (raw.length > 0) {
      tokens.push({ hasQuotes, raw });
    }
  }

  const flags = new Set();
  let pseudoReason = null;

  for (const { hasQuotes, raw } of tokens) {
    const eqIndex = raw.indexOf('=');
    if (eqIndex !== -1) {
      const key = raw.slice(0, eqIndex);
      let value = raw.slice(eqIndex + 1);
      if (
        (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
        (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
      ) {
        value = value.slice(1, -1);
      }
      if (key === 'reason') {
        const trimmed = value.trim();
        pseudoReason = trimmed.length > 0 ? trimmed : null;
      }
      continue;
    }

    if (!hasQuotes) {
      flags.add(raw.toLowerCase());
    }
  }

  const isPseudo = flags.has('pseudo');
  const isV53 = flags.has('v53');
  const isLegacy = isV53 || flags.has('legacy');

  return {
    isLegacy,
    isPseudo,
    isV53,
    pseudoReason,
  };
}

export function isLegacyCodeFence(meta = '', code = '') {
  return parseFenceMeta(meta).isLegacy || hasLegacyFirstLineComment(code);
}
