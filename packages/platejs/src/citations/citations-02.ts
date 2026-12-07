import {
  type BibliographyEntry,
  type BibliographyEntryType,
  type BibTeXDiagnostic,
  type CslAuthor,
  DEFAULT_MAX_BRACE_DEPTH,
  DEFAULT_MAX_ENTRIES,
  DEFAULT_MAX_EXPANDED_FIELD_BYTES,
  DEFAULT_MAX_INPUT_BYTES,
  DEFAULT_MAX_STRING_EXPANSIONS,
  isValidCitationKey,
  type ParseBibTeXOptions,
  type ParseBibTeXResult,
  PROTOTYPE_KEYS,
  stripInvisibleFormatting,
} from './citations-01';

const LATEX_DIACRITIC_MAP: Readonly<
  Record<string, Readonly<Record<string, string>>>
> = {
  '"': {
    A: 'Ä',
    E: 'Ë',
    I: 'Ï',
    O: 'Ö',
    U: 'Ü',
    a: 'ä',
    e: 'ë',
    i: 'ï',
    o: 'ö',
    u: 'ü',
    y: 'ÿ',
  },
  "'": {
    A: 'Á',
    C: 'Ć',
    E: 'É',
    I: 'Í',
    N: 'Ń',
    O: 'Ó',
    S: 'Ś',
    U: 'Ú',
    Y: 'Ý',
    Z: 'Ź',
    a: 'á',
    c: 'ć',
    e: 'é',
    i: 'í',
    n: 'ń',
    o: 'ó',
    s: 'ś',
    u: 'ú',
    y: 'ý',
    z: 'ź',
  },
  '^': {
    A: 'Â',
    E: 'Ê',
    I: 'Î',
    O: 'Ô',
    U: 'Û',
    a: 'â',
    e: 'ê',
    i: 'î',
    o: 'ô',
    u: 'û',
  },
  '`': {
    A: 'À',
    E: 'È',
    I: 'Ì',
    O: 'Ò',
    U: 'Ù',
    a: 'à',
    e: 'è',
    i: 'ì',
    o: 'ò',
    u: 'ù',
  },
  '~': { A: 'Ã', N: 'Ñ', O: 'Õ', a: 'ã', n: 'ñ', o: 'õ' },
  c: { C: 'Ç', c: 'ç' },
};

function decodeLatexText(raw: string): string {
  let text = stripInvisibleFormatting(raw)
    .replaceAll('\\&', '&')
    .replaceAll('\\%', '%')
    .replaceAll('\\$', '$')
    .replaceAll('\\_', '_')
    .replaceAll('---', '\u2014')
    .replaceAll('--', '\u2013');

  text = text.replace(
    /\\(["'^`~c])\{?([A-Za-z])\}?/g,
    (full, accent: string, letter: string) =>
      LATEX_DIACRITIC_MAP[accent]?.[letter] ?? full
  );

  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charAt(i);
    if (ch === '{' || ch === '}') continue;
    out += ch;
  }

  return out.replace(/\s+/g, ' ').trim();
}

function splitTopLevelAuthors(raw: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw.charAt(i);
    if (ch === '{') {
      depth += 1;
    } else if (ch === '}' && depth > 0) {
      depth -= 1;
    } else if (depth === 0) {
      const slice = raw.slice(i, i + 5);
      if (/^\sand\s$/i.test(slice)) {
        parts.push(raw.slice(start, i).trim());
        start = i + 5;
        i += 4;
      }
    }
  }
  const tail = raw.slice(start).trim();
  if (tail.length > 0) parts.push(tail);
  return parts;
}

function isSingleMatchedBracedGroup(value: string): boolean {
  if (!value.startsWith('{') || !value.endsWith('}')) return false;
  let depth = 0;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value.charAt(i);
    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0 && i < value.length - 1) return false;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

function parseBibTeXAuthors(raw: string): readonly CslAuthor[] {
  const cleaned = stripInvisibleFormatting(raw).replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  const rawList = splitTopLevelAuthors(cleaned);
  const authors: CslAuthor[] = [];

  for (const item of rawList) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (isSingleMatchedBracedGroup(trimmed)) {
      const literal = decodeLatexText(trimmed.slice(1, -1));
      if (literal) authors.push({ literal });
      continue;
    }
    const commaIdx = trimmed.indexOf(',');
    if (commaIdx !== -1) {
      const family = decodeLatexText(trimmed.slice(0, commaIdx));
      const given = decodeLatexText(trimmed.slice(commaIdx + 1));
      if (family || given) {
        authors.push({
          ...(family ? { family } : {}),
          ...(given ? { given } : {}),
        });
      }
      continue;
    }
    const decoded = decodeLatexText(trimmed);
    const words = decoded.split(' ').filter(Boolean);
    if (words.length === 1) {
      authors.push({ literal: words[0] });
    } else if (words.length > 1) {
      const family = words.at(-1);
      const given = words.slice(0, -1).join(' ');
      authors.push({ family, given });
    }
  }
  return authors;
}

export function normalizeEntryType(raw: string): BibliographyEntryType {
  const lower = raw.toLowerCase();
  if (
    lower === 'article' ||
    lower === 'article-journal' ||
    lower === 'journal-article'
  ) {
    return 'article';
  }
  if (lower === 'book') return 'book';
  if (
    lower === 'inproceedings' ||
    lower === 'conference' ||
    lower === 'paper-conference' ||
    lower === 'proceedings-article'
  ) {
    return 'inproceedings';
  }
  if (lower === 'techreport' || lower === 'report') return 'techreport';
  if (lower === 'case' || lower === 'legal_case' || lower === 'jurisdiction') {
    return 'case';
  }
  if (lower === 'statute' || lower === 'legislation') return 'statute';
  if (lower === 'filing' || lower === 'sec-filing' || lower === 'document') {
    return 'filing';
  }
  return 'misc';
}

/**
 * Linear-time bounded BibTeX parser supporting `@string` macros, nested braces,
 * quoted strings, `#` concatenation, LaTeX accents, and legal/filing fields.
 */
export function parseBibTeX(
  input: string,
  options: ParseBibTeXOptions = {}
): ParseBibTeXResult {
  const maxInputBytes = options.maxInputBytes ?? DEFAULT_MAX_INPUT_BYTES;
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const maxBraceDepth = options.maxBraceDepth ?? DEFAULT_MAX_BRACE_DEPTH;
  const maxStringExpansions =
    options.maxStringExpansions ?? DEFAULT_MAX_STRING_EXPANSIONS;
  const maxExpandedFieldBytes =
    options.maxExpandedFieldBytes ?? DEFAULT_MAX_EXPANDED_FIELD_BYTES;

  const diagnostics: BibTeXDiagnostic[] = [];
  if (typeof input !== 'string' || input.length === 0) {
    return { diagnostics, entries: [] };
  }
  if (input.length > maxInputBytes) {
    diagnostics.push({
      code: 'bibtex-input-limit',
      message: `BibTeX input exceeds maximum length of ${maxInputBytes} characters.`,
    });
    return { diagnostics, entries: [] };
  }

  const macros = new Map<string, string>();
  const entries: BibliographyEntry[] = [];
  const seenKeys = new Set<string>();

  let i = 0;
  const len = input.length;

  const skipWsAndComments = () => {
    while (i < len) {
      const ch = input.charAt(i);
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
        i += 1;
        continue;
      }
      if (ch === '%') {
        while (i < len && input.charAt(i) !== '\n') i += 1;
        continue;
      }
      break;
    }
  };

  const readIdent = (): string => {
    const start = i;
    while (i < len && /[A-Za-z0-9_.:-]/.test(input.charAt(i))) {
      i += 1;
    }
    return input.slice(start, i);
  };

  const readBraced = (): { ok: boolean; value: string } => {
    if (input.charAt(i) !== '{') return { ok: false, value: '' };
    i += 1;
    let depth = 1;
    let out = '';
    while (i < len && depth > 0) {
      const ch = input.charAt(i);
      if (ch === '\\' && i + 1 < len) {
        out += ch + input.charAt(i + 1);
        i += 2;
        if (out.length > maxExpandedFieldBytes) {
          return { ok: false, value: '' };
        }
        continue;
      }
      if (ch === '{') {
        depth += 1;
        if (depth > maxBraceDepth) {
          diagnostics.push({
            code: 'bibtex-brace-depth',
            message: `BibTeX brace nesting exceeded depth ${maxBraceDepth}.`,
          });
          return { ok: false, value: '' };
        }
        out += ch;
        i += 1;
      } else if (ch === '}') {
        depth -= 1;
        if (depth > 0) out += ch;
        i += 1;
      } else {
        out += ch;
        i += 1;
        if (out.length > maxExpandedFieldBytes) {
          return { ok: false, value: '' };
        }
      }
    }
    return { ok: depth === 0, value: out };
  };

  const readQuoted = (): { ok: boolean; value: string } => {
    if (input.charAt(i) !== '"') return { ok: false, value: '' };
    i += 1;
    let depth = 0;
    let out = '';
    while (i < len) {
      const ch = input.charAt(i);
      if (ch === '\\' && i + 1 < len) {
        out += ch + input.charAt(i + 1);
        i += 2;
        continue;
      }
      if (ch === '{') {
        depth += 1;
        if (depth > maxBraceDepth) {
          diagnostics.push({
            code: 'bibtex-brace-depth',
            message: `BibTeX brace nesting exceeded depth ${maxBraceDepth}.`,
          });
          return { ok: false, value: '' };
        }
        out += ch;
        i += 1;
      } else if (ch === '}' && depth > 0) {
        depth -= 1;
        out += ch;
        i += 1;
      } else if (ch === '"' && depth === 0) {
        i += 1;
        return { ok: true, value: out };
      } else {
        out += ch;
        i += 1;
        if (out.length > maxExpandedFieldBytes) {
          return { ok: false, value: '' };
        }
      }
    }
    return { ok: false, value: '' };
  };

  const readValue = (): { ok: boolean; value: string } => {
    let result = '';
    let expansions = 0;

    while (i < len) {
      skipWsAndComments();
      const ch = input.charAt(i);
      let part = '';

      if (ch === '{') {
        const res = readBraced();
        if (!res.ok) return { ok: false, value: '' };
        part = res.value;
      } else if (ch === '"') {
        const res = readQuoted();
        if (!res.ok) return { ok: false, value: '' };
        part = res.value;
      } else {
        const tok = readIdent();
        if (!tok) break;
        const lower = tok.toLowerCase();
        if (!PROTOTYPE_KEYS.has(lower) && macros.has(lower)) {
          expansions += 1;
          if (expansions > maxStringExpansions) {
            diagnostics.push({
              code: 'bibtex-expansion-limit',
              message: `BibTeX @string expansion limit (${maxStringExpansions}) exceeded.`,
            });
            return { ok: false, value: '' };
          }
          part = macros.get(lower) ?? '';
        } else {
          part = tok;
        }
      }

      if (result.length + part.length > maxExpandedFieldBytes) {
        diagnostics.push({
          code: 'bibtex-expansion-limit',
          message: `BibTeX field exceeded ${maxExpandedFieldBytes} characters.`,
        });
        return { ok: false, value: '' };
      }
      result += part;

      skipWsAndComments();
      if (input.charAt(i) === '#') {
        i += 1;
        continue;
      }
      break;
    }

    return { ok: true, value: result };
  };

  while (i < len) {
    // Advance to next `@` while skipping `%` line comments
    let foundAt = false;
    while (i < len) {
      const ch = input.charAt(i);
      if (ch === '%') {
        while (i < len && input.charAt(i) !== '\n') i += 1;
        continue;
      }
      if (ch === '@') {
        foundAt = true;
        i += 1;
        break;
      }
      i += 1;
    }
    if (!foundAt) break;

    const rawType = readIdent().toLowerCase();
    skipWsAndComments();
    const opener = input.charAt(i);
    if (opener !== '{' && opener !== '(') {
      continue;
    }
    const closer = opener === '{' ? '}' : ')';
    i += 1;
    skipWsAndComments();

    if (rawType === 'comment' || rawType === 'preamble') {
      let depth = 1;
      while (i < len && depth > 0) {
        const ch = input.charAt(i);
        if (ch === opener) depth += 1;
        else if (ch === closer) depth -= 1;
        i += 1;
      }
      continue;
    }

    if (rawType === 'string') {
      const macroName = readIdent().toLowerCase();
      skipWsAndComments();
      if (input.charAt(i) === '=') {
        i += 1;
        const val = readValue();
        if (
          val.ok &&
          macroName &&
          !PROTOTYPE_KEYS.has(macroName) &&
          val.value.length <= maxExpandedFieldBytes
        ) {
          macros.set(macroName, val.value);
        }
      }
      while (i < len && input.charAt(i) !== closer) i += 1;
      if (input.charAt(i) === closer) i += 1;
      continue;
    }

    if (entries.length >= maxEntries) {
      diagnostics.push({
        code: 'bibtex-input-limit',
        message: `BibTeX entry count exceeded maximum of ${maxEntries}.`,
      });
      break;
    }

    const key = readIdent();
    skipWsAndComments();
    if (input.charAt(i) === ',') {
      i += 1;
    }

    const fields = new Map<string, string>();
    let malformed = false;
    let closed = false;

    while (i < len) {
      skipWsAndComments();
      if (i >= len) break;
      if (input.charAt(i) === closer) {
        i += 1;
        closed = true;
        break;
      }
      const fieldName = readIdent().toLowerCase();
      skipWsAndComments();
      if (!fieldName || input.charAt(i) !== '=') {
        malformed = true;
        let depth = 1;
        while (i < len && depth > 0) {
          const ch = input.charAt(i);
          if (ch === opener) depth += 1;
          else if (ch === closer) depth -= 1;
          i += 1;
        }
        break;
      }
      i += 1;
      const val = readValue();
      if (!val.ok) {
        malformed = true;
        let depth = 1;
        while (i < len && depth > 0) {
          const ch = input.charAt(i);
          if (ch === opener) depth += 1;
          else if (ch === closer) depth -= 1;
          i += 1;
        }
        break;
      }
      if (!PROTOTYPE_KEYS.has(fieldName)) {
        fields.set(fieldName, val.value);
      }
      skipWsAndComments();
      if (input.charAt(i) === ',') {
        i += 1;
      }
    }

    if (malformed || !closed) {
      diagnostics.push({
        code: 'bibtex-malformed-entry',
        ...(key ? { key } : {}),
        message: `Malformed BibTeX entry "${key || rawType}".`,
      });
      continue;
    }

    if (!isValidCitationKey(key)) {
      const invalidKey = String(key);
      diagnostics.push({
        code: 'bibtex-invalid-key',
        key: invalidKey,
        message: `Invalid BibTeX citation key "${invalidKey}".`,
      });
      continue;
    }

    if (seenKeys.has(key)) {
      diagnostics.push({
        code: 'bibtex-duplicate-key',
        key,
        message: `Duplicate BibTeX key "${key}"; keeping first definition.`,
      });
      continue;
    }
    seenKeys.add(key);

    const title = decodeLatexText(fields.get('title') ?? key);
    const authors = parseBibTeXAuthors(fields.get('author') ?? '');
    const editors = parseBibTeXAuthors(fields.get('editor') ?? '');
    const containerRaw =
      fields.get('journal') ??
      fields.get('booktitle') ??
      fields.get('container-title') ??
      '';
    const containerTitle = containerRaw
      ? decodeLatexText(containerRaw)
      : undefined;
    const yearRaw = fields.get('year') ?? '';
    const yearMatch = /\d{4}/.exec(yearRaw);
    const year = yearMatch ? yearMatch[0] : undefined;
    const rawMonth = fields.get('month');
    const month = rawMonth ? decodeLatexText(rawMonth) : undefined;
    const rawVolume = fields.get('volume');
    const volume = rawVolume ? decodeLatexText(rawVolume) : undefined;
    const rawIssue = fields.get('number') ?? fields.get('issue');
    const issue = rawIssue ? decodeLatexText(rawIssue) : undefined;
    const rawPages = fields.get('pages');
    const pages = rawPages ? decodeLatexText(rawPages) : undefined;
    const rawPublisher = fields.get('publisher') ?? fields.get('institution');
    const publisher = rawPublisher ? decodeLatexText(rawPublisher) : undefined;
    const rawPlace = fields.get('address') ?? fields.get('location');
    const place = rawPlace ? decodeLatexText(rawPlace) : undefined;
    const rawDoi = fields.get('doi');
    const doi = rawDoi ? decodeLatexText(rawDoi) : undefined;
    const rawUrl = fields.get('url');
    const url = rawUrl ? stripInvisibleFormatting(rawUrl).trim() : undefined;
    const rawCourt = fields.get('court');
    const court = rawCourt ? decodeLatexText(rawCourt) : undefined;
    const rawReporter = fields.get('reporter');
    const reporter = rawReporter ? decodeLatexText(rawReporter) : undefined;
    const rawDocket = fields.get('docket');
    const docket = rawDocket ? decodeLatexText(rawDocket) : undefined;
    const rawJurisdiction = fields.get('jurisdiction');
    const jurisdiction = rawJurisdiction
      ? decodeLatexText(rawJurisdiction)
      : undefined;

    entries.push({
      authors,
      ...(containerTitle ? { containerTitle } : {}),
      ...(court ? { court } : {}),
      ...(docket ? { docket } : {}),
      ...(doi ? { doi } : {}),
      ...(editors.length > 0 ? { editors } : {}),
      id: key,
      ...(issue ? { issue } : {}),
      ...(jurisdiction ? { jurisdiction } : {}),
      ...(month ? { month } : {}),
      ...(pages ? { pages } : {}),
      ...(place ? { place } : {}),
      ...(publisher ? { publisher } : {}),
      ...(reporter ? { reporter } : {}),
      title,
      type: normalizeEntryType(rawType),
      ...(url ? { url } : {}),
      ...(volume ? { volume } : {}),
      ...(year ? { year } : {}),
    });
  }

  return { diagnostics, entries };
}
