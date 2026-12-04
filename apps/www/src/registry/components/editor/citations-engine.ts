/**
 * Pure zero-import citation, cross-reference, bibliography, and corpus-grounding engine.
 *
 * Shared verbatim (byte-identical SHA-256) across:
 * - Free MIT copied registry (`apps/www/src/registry/components/editor/citations-engine.ts`)
 * - Pro `@plate-pro/citations` (`api/pro/registry/citations/citations-engine.ts`)
 * - Business `@plate-business/security-kernel` (`business/src/registry/security-kernel/citations-engine.ts`)
 *
 * Runtime invariants:
 * - Zero external imports, zero React/DOM/Node globals (`ES2023+DOM`, `types: []`).
 * - Deterministic code-point sorting only (zero `localeCompare`, `Intl.Collator`, or `toLocale*`).
 * - Linear-time scanners with hard DoS bounds (input bytes, entries, brace depth, `@string` expansion, nodes).
 */

export const CITATION_TARGET_KINDS = ['fig', 'tbl', 'eq', 'sec'] as const;
export type CitationTargetKind = (typeof CITATION_TARGET_KINDS)[number];

export const CITATION_STYLES = [
  'apa',
  'chicago-author-date',
  'ieee',
  'bluebook',
] as const;
export type CitationStyleId = (typeof CITATION_STYLES)[number];

export type CitationForm = 'narrative' | 'parenthetical';

export type CitationTarget = Readonly<{
  caption?: string;
  label: string;
}>;

export type CslAuthor = Readonly<{
  family?: string;
  given?: string;
  literal?: string;
}>;

export type BibliographyEntryType =
  | 'article'
  | 'book'
  | 'case'
  | 'filing'
  | 'inproceedings'
  | 'misc'
  | 'statute'
  | 'techreport';

export type BibliographyEntry = Readonly<{
  authors: readonly CslAuthor[];
  containerTitle?: string;
  court?: string;
  docket?: string;
  doi?: string;
  editors?: readonly CslAuthor[];
  id: string;
  issue?: string;
  jurisdiction?: string;
  month?: string;
  pages?: string;
  place?: string;
  publisher?: string;
  reporter?: string;
  title: string;
  type: BibliographyEntryType;
  url?: string;
  volume?: string;
  year?: string;
}>;

export type ParseBibTeXOptions = Readonly<{
  maxBraceDepth?: number;
  maxEntries?: number;
  maxExpandedFieldBytes?: number;
  maxInputBytes?: number;
  maxStringExpansions?: number;
}>;

export type BibTeXDiagnostic = Readonly<{
  code:
    | 'bibtex-brace-depth'
    | 'bibtex-duplicate-key'
    | 'bibtex-expansion-limit'
    | 'bibtex-input-limit'
    | 'bibtex-invalid-key'
    | 'bibtex-malformed-entry';
  key?: string;
  message: string;
}>;

export type ParseBibTeXResult = Readonly<{
  diagnostics: readonly BibTeXDiagnostic[];
  entries: readonly BibliographyEntry[];
}>;

export type CitationDocumentNode = Readonly<{
  [key: string]: unknown;
  children?: readonly CitationDocumentNode[];
  id?: string;
  text?: string;
  type?: string;
}>;

export type CitationDocumentLike = Readonly<{
  children: readonly CitationDocumentNode[];
  roots?: Readonly<Record<string, readonly CitationDocumentNode[]>>;
}>;

export type IndexedCitationTarget = Readonly<{
  blockId?: string;
  caption: string;
  displayLabel: string;
  kind: CitationTargetKind;
  label: string;
  nodeType: string;
  number: number;
  path: readonly number[];
  root: string;
}>;

export type CitationDiagnosticCode =
  | 'duplicate-label'
  | 'label-bib-collision'
  | 'uncited-entry'
  | 'unresolved-target';

export type CitationDiagnostic = Readonly<{
  code: CitationDiagnosticCode;
  key: string;
  message: string;
  path?: readonly number[];
  root?: string;
}>;

export type IndexedCitationOccurrence = Readonly<{
  form: CitationForm;
  keys: readonly string[];
  locator?: string;
  path: readonly number[];
  prefix?: string;
  root: string;
  suffix?: string;
}>;

export type DocumentCitationIndex = Readonly<{
  bibliography: ReadonlyMap<string, BibliographyEntry>;
  citedOrder: readonly string[];
  citationNumbers: ReadonlyMap<string, number>;
  citations: readonly IndexedCitationOccurrence[];
  diagnostics: readonly CitationDiagnostic[];
  disambiguationSuffixes: ReadonlyMap<string, string>;
  targets: ReadonlyMap<string, IndexedCitationTarget>;
  targetsList: readonly IndexedCitationTarget[];
  truncated?: boolean;
}>;

export type IndexCitationsOptions = Readonly<{
  citationType?: string;
  includeDeleted?: boolean;
  maxNodes?: number;
  roots?: 'all' | 'main';
}>;

export type CitationClusterInput = Readonly<{
  form?: CitationForm;
  keys: readonly string[];
  locator?: string;
  prefix?: string;
  suffix?: string;
}>;

export type FormatCitationOptions = Readonly<{
  style?: CitationStyleId;
}>;

export type FormattedCitationKey = Readonly<{
  key: string;
  kind: 'bibliography' | 'collision' | 'cross-ref' | 'unresolved';
  text: string;
}>;

export type FormattedCitationCluster = Readonly<{
  hasCollision: boolean;
  hasUnresolved: boolean;
  items: readonly FormattedCitationKey[];
  text: string;
}>;

export type FormattedBibliographyEntry = Readonly<{
  citationNumber: number;
  entry: BibliographyEntry;
  id: string;
  text: string;
}>;

export type QuantitativeUnitKind =
  | 'currency'
  | 'date'
  | 'multiplier'
  | 'number'
  | 'percent';

export type QuantitativeToken = Readonly<{
  currency?: string;
  raw: string;
  /** Exact scaled micro-units (`value * 1_000_000n`); for dates `YYYYMMDDn`. */
  scaled: bigint;
  unitKind: QuantitativeUnitKind;
}>;

export type CorpusBlock = Readonly<{
  id: string;
  text: string;
}>;

export type CorpusSourceDocument = Readonly<{
  blocks?: readonly CorpusBlock[];
  document?: CitationDocumentLike;
  documentId: string;
  /** Pre-computed visible plain text if `blocks`/`document` are omitted. */
  liveText?: string;
  matterId?: string;
  partialVisibility?: boolean;
  revision?: string;
  title?: string;
}>;

export type GroundingCorpus = Readonly<{
  allowlistedBibKeys?: ReadonlySet<string>;
  allowlistedDocIds?: ReadonlySet<string>;
  bibliography?: readonly BibliographyEntry[];
  documents: ReadonlyMap<string, CorpusSourceDocument>;
}>;

export type GroundingItemStatus =
  | 'attribution-verified'
  | 'cross-ref'
  | 'drifted'
  | 'fabricated'
  | 'numeric-mismatch'
  | 'quote-mismatch'
  | 'unavailable'
  | 'unpinned'
  | 'unverified'
  | 'verified';

export type GroundingFinding = Readonly<{
  blockId?: string;
  claimText?: string;
  detail?: string;
  inDiligenceTable: boolean;
  kind: 'citation' | 'reference';
  mismatchedTokens?: readonly string[];
  path: readonly number[];
  pinnedQuote?: string;
  pinnedRevision?: string;
  reason?: string;
  root: string;
  sourceBlockId?: string;
  status: GroundingItemStatus;
  targetRef: string;
  targetRoot?: string;
}>;

export type GroundingOptions = Readonly<{
  citationType?: string;
  includeDeleted?: boolean;
  inlineTypes?: Iterable<string>;
  maxNodes?: number;
  /** When `true`, collapse missing/unlisted/denied sources into uniform `'unavailable'` (zero existence oracle). */
  opaqueUnavailable?: boolean;
  referenceType?: string;
  requireNumericGrounding?: boolean;
  requireSpanQuote?: boolean;
}>;

export type CitationGroundingReport = Readonly<{
  findings: readonly GroundingFinding[];
  groundedCount: number;
  ok: boolean;
  truncated?: boolean;
  ungroundedCount: number;
}>;

export type UnsafeTypstDirectiveMatch = Readonly<{
  directive: string;
  index: number;
}>;

const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const CITATION_KEY_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,79}$/;
export const CITATION_TARGET_LABEL_REGEX =
  /^(?:fig|tbl|eq|sec)-[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
const MAX_CAPTION_LENGTH = 512;
const MAX_KEYS_PER_CLUSTER = 16;
const MAX_STRING_PROP_LENGTH = 512;

const DEFAULT_MAX_INPUT_BYTES = 512_000;
const DEFAULT_MAX_ENTRIES = 2000;
const DEFAULT_MAX_BRACE_DEPTH = 32;
const DEFAULT_MAX_STRING_EXPANSIONS = 8;
const DEFAULT_MAX_EXPANDED_FIELD_BYTES = 64_000;
const DEFAULT_MAX_NODES = 25_000;

const TARGET_PREFIX_LABEL: Readonly<Record<CitationTargetKind, string>> = {
  eq: 'Equation',
  fig: 'Figure',
  sec: 'Section',
  tbl: 'Table',
};

const DEFAULT_VOID_CHIP_TYPES = new Set([
  'citation',
  'footnoteReference',
  'inlineEquation',
  'mention',
  'reference',
]);

const DEFAULT_INLINE_TYPES = new Set([
  'a',
  'citation',
  'date',
  'field',
  'footnoteReference',
  'inlineEquation',
  'kbd',
  'link',
  'mention',
  'reference',
  'span',
]);

const REDACTED_GAP_MARKER = '\uFFFC';

/**
 * Deterministic ASCII/UTF-16 code-point comparator (zero locale drift between
 * browsers, Node, and Cloudflare Workers).
 */
export function compareCodePoints(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * Strip invisible formatting, zero-width joiners, directional overrides, and
 * Unicode tag characters without applying destructive NFKC superscript folding
 * (`10²` remains `10²`, `$48.2M¹` remains `$48.2M¹`).
 */
export function stripInvisibleFormatting(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    // Surrogate pair check for Unicode Tag block U+E0000..U+E007F (0xDB40 + 0xDC00..0xDC7F)
    if (
      code === 0xdb_40 &&
      i + 1 < value.length &&
      value.charCodeAt(i + 1) >= 0xdc_00 &&
      value.charCodeAt(i + 1) <= 0xdc_7f
    ) {
      i += 1;
      continue;
    }
    if (
      code === 0x00_00 ||
      code === 0x00_ad ||
      (code >= 0x20_0b && code <= 0x20_0f) ||
      (code >= 0x20_2a && code <= 0x20_2e) ||
      (code >= 0x20_60 && code <= 0x20_6f) ||
      code === 0xfe_ff
    ) {
      continue;
    }
    out += value.charAt(i);
  }
  return out;
}

/**
 * Normalize text for deterministic quote and numeric grounding while keeping
 * superscript digits distinct and preserving redacted gap markers (`\uFFFC`).
 */
export function normalizeTextForMatching(value: string): string {
  const stripped = stripInvisibleFormatting(value)
    .replaceAll('\u2212', '-')
    .replaceAll('\u2013', '-')
    .replaceAll('\u2014', '-')
    .replaceAll('\u00A0', ' ')
    .replaceAll('\u2018', "'")
    .replaceAll('\u2019', "'")
    .replaceAll('\u201C', '"')
    .replaceAll('\u201D', '"');

  return stripped.replace(/[\r\n\t ]+/g, ' ').trim();
}

export function isValidCitationKey(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    CITATION_KEY_REGEX.test(value) &&
    !PROTOTYPE_KEYS.has(value)
  );
}

export function isValidCitationKeys(
  value: unknown
): value is readonly string[] {
  if (!Array.isArray(value)) return false;
  if (value.length === 0 || value.length > MAX_KEYS_PER_CLUSTER) return false;
  const seen = new Set<string>();
  for (const item of value) {
    if (!isValidCitationKey(item) || seen.has(item)) return false;
    seen.add(item);
  }
  return true;
}

function hasLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd8_00 && code <= 0xdb_ff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next < 0xdc_00 || next > 0xdf_ff) return true;
      i += 1;
    } else if (code >= 0xdc_00 && code <= 0xdf_ff) {
      return true;
    }
  }
  return false;
}

export function isValidCitationTextProp(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_STRING_PROP_LENGTH &&
    !value.includes('\0') &&
    !hasLoneSurrogate(value)
  );
}

export function parseCitationTargetKind(
  label: string
): CitationTargetKind | null {
  if (label.startsWith('fig-')) return 'fig';
  if (label.startsWith('tbl-')) return 'tbl';
  if (label.startsWith('eq-')) return 'eq';
  if (label.startsWith('sec-')) return 'sec';
  return null;
}

export function isCitationTarget(value: unknown): value is CitationTarget {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== 'label' && key !== 'caption') return false;
  }
  if (
    typeof record.label !== 'string' ||
    !CITATION_TARGET_LABEL_REGEX.test(record.label) ||
    PROTOTYPE_KEYS.has(record.label)
  ) {
    return false;
  }
  if (
    record.caption !== undefined &&
    (typeof record.caption !== 'string' ||
      record.caption.length > MAX_CAPTION_LENGTH ||
      record.caption.includes('\0') ||
      hasLoneSurrogate(record.caption))
  ) {
    return false;
  }
  return true;
}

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

function normalizeEntryType(raw: string): BibliographyEntryType {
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

function readCslAuthors(raw: unknown): readonly CslAuthor[] {
  if (!Array.isArray(raw)) return [];
  const out: CslAuthor[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      continue;
    }
    const rec = item as Record<string, unknown>;
    const family =
      typeof rec.family === 'string' ? rec.family.trim() : undefined;
    const given = typeof rec.given === 'string' ? rec.given.trim() : undefined;
    const literal =
      typeof rec.literal === 'string' ? rec.literal.trim() : undefined;
    if (family || given || literal) {
      out.push({
        ...(family ? { family } : {}),
        ...(given ? { given } : {}),
        ...(literal ? { literal } : {}),
      });
    }
  }
  return out;
}

function readCslYear(raw: unknown): string | undefined {
  if (typeof raw === 'string') {
    const m = /\d{4}/.exec(raw);
    return m ? m[0] : undefined;
  }
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    const dateParts = rec['date-parts'];
    if (
      Array.isArray(dateParts) &&
      Array.isArray(dateParts[0]) &&
      dateParts[0].length > 0
    ) {
      const y = String(dateParts[0][0]);
      if (/^\d{4}$/.test(y)) return y;
    }
    if (typeof rec.raw === 'string') {
      const m = /\d{4}/.exec(rec.raw);
      return m ? m[0] : undefined;
    }
  }
  return undefined;
}

/**
 * Parse a CSL-JSON array (or JSON string) into normalized `BibliographyEntry` records.
 */
export function parseCslJson(
  input: unknown,
  options: ParseBibTeXOptions = {}
): ParseBibTeXResult {
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const maxInputBytes = options.maxInputBytes ?? DEFAULT_MAX_INPUT_BYTES;
  const diagnostics: BibTeXDiagnostic[] = [];

  let parsed: unknown = input;
  if (typeof input === 'string') {
    if (input.length > maxInputBytes) {
      diagnostics.push({
        code: 'bibtex-input-limit',
        message: `CSL-JSON input exceeds maximum length of ${maxInputBytes} characters.`,
      });
      return { diagnostics, entries: [] };
    }
    try {
      parsed = JSON.parse(input);
    } catch {
      diagnostics.push({
        code: 'bibtex-malformed-entry',
        message: 'Invalid CSL-JSON syntax.',
      });
      return { diagnostics, entries: [] };
    }
  }

  if (!Array.isArray(parsed)) {
    diagnostics.push({
      code: 'bibtex-malformed-entry',
      message: 'CSL-JSON root must be an array of items.',
    });
    return { diagnostics, entries: [] };
  }

  const entries: BibliographyEntry[] = [];
  const seenKeys = new Set<string>();

  for (const item of parsed) {
    if (entries.length >= maxEntries) {
      diagnostics.push({
        code: 'bibtex-input-limit',
        message: `CSL-JSON entry count exceeded maximum of ${maxEntries}.`,
      });
      break;
    }
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      diagnostics.push({
        code: 'bibtex-malformed-entry',
        message: 'CSL-JSON item must be an object.',
      });
      continue;
    }
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    if (!isValidCitationKey(id)) {
      const invalidId = String(id);
      diagnostics.push({
        code: 'bibtex-invalid-key',
        key: invalidId,
        message: `Invalid CSL-JSON item id "${invalidId}".`,
      });
      continue;
    }
    if (seenKeys.has(id)) {
      diagnostics.push({
        code: 'bibtex-duplicate-key',
        key: id,
        message: `Duplicate CSL-JSON id "${id}"; keeping first definition.`,
      });
      continue;
    }
    seenKeys.add(id);

    const str = (k: string): string | undefined => {
      const v = rec[k];
      if (typeof v !== 'string') return undefined;
      const cleaned = stripInvisibleFormatting(v).trim();
      return cleaned.length > 0 ? cleaned : undefined;
    };

    const authors = readCslAuthors(rec.author ?? rec.authors);
    const editors = readCslAuthors(rec.editor ?? rec.editors);
    const year = readCslYear(rec.issued) ?? str('year');
    const title = str('title') ?? id;
    const containerTitle = str('container-title') ?? str('containerTitle');

    entries.push({
      authors,
      ...(containerTitle ? { containerTitle } : {}),
      ...((str('authority') ?? str('court'))
        ? { court: str('authority') ?? str('court') }
        : {}),
      ...(str('number') && normalizeEntryType(str('type') ?? 'misc') === 'case'
        ? { docket: str('number') }
        : {}),
      ...((str('DOI') ?? str('doi')) ? { doi: str('DOI') ?? str('doi') } : {}),
      ...(editors.length > 0 ? { editors } : {}),
      id,
      ...(str('issue') ? { issue: str('issue') } : {}),
      ...(str('jurisdiction') ? { jurisdiction: str('jurisdiction') } : {}),
      ...((str('page') ?? str('pages'))
        ? { pages: str('page') ?? str('pages') }
        : {}),
      ...(str('publisher-place') ? { place: str('publisher-place') } : {}),
      ...(str('publisher') ? { publisher: str('publisher') } : {}),
      ...(str('reporter') ? { reporter: str('reporter') } : {}),
      title,
      type: normalizeEntryType(str('type') ?? 'misc'),
      ...((str('URL') ?? str('url')) ? { url: str('URL') ?? str('url') } : {}),
      ...(str('volume') ? { volume: str('volume') } : {}),
      ...(year ? { year } : {}),
    });
  }

  return { diagnostics, entries };
}

function sanitizeBibTeXValue(value: string): string {
  return stripInvisibleFormatting(value)
    .replace(/[\r\n]+/g, ' ')
    .replaceAll('{', '(')
    .replaceAll('}', ')')
    .trim();
}

function formatAuthorListForBibTeX(authors: readonly CslAuthor[]): string {
  return authors
    .map((a) => {
      if (a.literal) return `{${sanitizeBibTeXValue(a.literal)}}`;
      if (a.family && a.given) {
        return `${sanitizeBibTeXValue(a.family)}, ${sanitizeBibTeXValue(a.given)}`;
      }
      return sanitizeBibTeXValue(a.family ?? a.given ?? '');
    })
    .filter(Boolean)
    .join(' and ');
}

/**
 * Serialize normalized `BibliographyEntry` records to injection-safe `.bib` text.
 */
export function formatBibTeX(entries: readonly BibliographyEntry[]): string {
  const blocks: string[] = [];

  for (const entry of entries) {
    if (!isValidCitationKey(entry.id)) continue;
    const bibType = entry.type;
    const lines: string[] = [`@${bibType}{${entry.id},`];
    const pushField = (name: string, val?: string) => {
      if (!val) return;
      const safe = sanitizeBibTeXValue(val);
      if (safe) lines.push(`  ${name} = {${safe}},`);
    };

    const authorStr = formatAuthorListForBibTeX(entry.authors);
    if (authorStr) lines.push(`  author = {${authorStr}},`);
    if (entry.editors && entry.editors.length > 0) {
      const editorStr = formatAuthorListForBibTeX(entry.editors);
      if (editorStr) lines.push(`  editor = {${editorStr}},`);
    }
    pushField('title', entry.title);
    if (entry.type === 'inproceedings') {
      pushField('booktitle', entry.containerTitle);
    } else {
      pushField('journal', entry.containerTitle);
    }
    pushField('year', entry.year);
    pushField('month', entry.month);
    pushField('volume', entry.volume);
    pushField('number', entry.issue);
    pushField('pages', entry.pages);
    pushField('publisher', entry.publisher);
    pushField('address', entry.place);
    pushField('doi', entry.doi);
    pushField('url', entry.url);
    pushField('court', entry.court);
    pushField('reporter', entry.reporter);
    pushField('docket', entry.docket);
    pushField('jurisdiction', entry.jurisdiction);
    lines.push('}');
    blocks.push(lines.join('\n'));
  }

  return blocks.join('\n\n');
}

export function hasAuthoredDeleteMark(node: unknown): boolean {
  if (typeof node !== 'object' || node === null) return false;
  const rec = node as Record<string, unknown>;
  const { authored } = rec;
  if (Array.isArray(authored)) {
    if (
      authored.some(
        (entry) =>
          typeof entry === 'object' &&
          entry !== null &&
          (entry as Record<string, unknown>).kind === 'delete'
      )
    ) {
      return true;
    }
  } else if (
    typeof authored === 'object' &&
    authored !== null &&
    (authored as Record<string, unknown>).kind === 'delete'
  ) {
    return true;
  }
  for (const [k, v] of Object.entries(rec)) {
    if (
      k.startsWith('suggestion_') &&
      typeof v === 'object' &&
      v !== null &&
      ((v as Record<string, unknown>).type === 'remove' ||
        (v as Record<string, unknown>).type === 'delete')
    ) {
      return true;
    }
  }
  return false;
}

function isBlockChildNode(
  node: unknown,
  inlineTypes: ReadonlySet<string>
): boolean {
  if (typeof node !== 'object' || node === null) return false;
  const rec = node as Record<string, unknown>;
  if (typeof rec.text === 'string') return false;
  if (typeof rec.type === 'string' && inlineTypes.has(rec.type)) return false;
  return Array.isArray(rec.children);
}

function extractInlineTextFromNode(
  node: unknown,
  includeDeleted: boolean,
  skipChipTypes?: ReadonlySet<string>,
  inlineTypes: ReadonlySet<string> = DEFAULT_INLINE_TYPES
): string {
  if (typeof node !== 'object' || node === null) return '';
  if (!includeDeleted && hasAuthoredDeleteMark(node)) return '';
  const rec = node as Record<string, unknown>;
  if (typeof rec.text === 'string') return rec.text;
  if (
    skipChipTypes &&
    typeof rec.type === 'string' &&
    skipChipTypes.has(rec.type)
  ) {
    return '';
  }
  if (!Array.isArray(rec.children)) return '';
  let out = '';
  for (const child of rec.children) {
    const piece = extractInlineTextFromNode(
      child,
      includeDeleted,
      skipChipTypes,
      inlineTypes
    );
    if (!piece) continue;
    if (out.length > 0 && isBlockChildNode(child, inlineTypes)) {
      out += '\n';
    }
    out += piece;
  }
  return out;
}

function getPrimaryAuthorKey(entry: BibliographyEntry): string {
  const first = entry.authors[0];
  if (!first) return entry.title.slice(0, 24).toLowerCase();
  return (first.family ?? first.literal ?? first.given ?? '').toLowerCase();
}

/**
 * Single-pass deterministic cross-reference and citation indexer across `main`
 * (and named `roots` by default). Never mutates document JSON.
 */
export function indexDocumentCitations(
  document: CitationDocumentLike,
  bibliography: readonly BibliographyEntry[] = [],
  options: IndexCitationsOptions = {}
): DocumentCitationIndex {
  const citationType = options.citationType ?? 'citation';
  const includeDeleted = options.includeDeleted === true;
  const maxNodes = options.maxNodes ?? DEFAULT_MAX_NODES;
  const walkAllRoots = options.roots !== 'main';

  const bibMap = new Map<string, BibliographyEntry>();
  for (const entry of bibliography) {
    if (isValidCitationKey(entry.id) && !bibMap.has(entry.id)) {
      bibMap.set(entry.id, entry);
    }
  }

  const counters: Record<CitationTargetKind, number> = {
    eq: 0,
    fig: 0,
    sec: 0,
    tbl: 0,
  };
  const targets = new Map<string, IndexedCitationTarget>();
  const targetsList: IndexedCitationTarget[] = [];
  const citations: IndexedCitationOccurrence[] = [];
  const diagnostics: CitationDiagnostic[] = [];
  const duplicateLabels = new Set<string>();
  let visitedNodes = 0;
  let truncated = false;

  const walk = (
    nodes: readonly CitationDocumentNode[],
    rootName: string,
    parentPath: readonly number[]
  ) => {
    for (let idx = 0; idx < nodes.length; idx += 1) {
      if (visitedNodes >= maxNodes) {
        truncated = true;
        break;
      }
      visitedNodes += 1;
      const node = nodes[idx];
      if (!node || typeof node !== 'object') continue;
      if (!includeDeleted && hasAuthoredDeleteMark(node)) continue;

      const path = [...parentPath, idx];

      if (isCitationTarget(node.citationTarget)) {
        const target = node.citationTarget;
        const kind = parseCitationTargetKind(target.label);
        if (kind) {
          if (targets.has(target.label)) {
            if (!duplicateLabels.has(target.label)) {
              duplicateLabels.add(target.label);
              diagnostics.push({
                code: 'duplicate-label',
                key: target.label,
                message: `Duplicate cross-reference label "${target.label}".`,
                path,
                root: rootName,
              });
            }
          } else {
            counters[kind] += 1;
            const num = counters[kind];
            const fallbackCaption =
              target.caption && target.caption.trim().length > 0
                ? target.caption.trim()
                : extractInlineTextFromNode(
                    node,
                    includeDeleted,
                    DEFAULT_VOID_CHIP_TYPES
                  )
                    .replace(/\s+/g, ' ')
                    .trim();
            const indexed: IndexedCitationTarget = {
              ...(typeof node.id === 'string' ? { blockId: node.id } : {}),
              caption: fallbackCaption,
              displayLabel: `${TARGET_PREFIX_LABEL[kind]} ${num}`,
              kind,
              label: target.label,
              nodeType: typeof node.type === 'string' ? node.type : 'p',
              number: num,
              path,
              root: rootName,
            };
            targets.set(target.label, indexed);
            targetsList.push(indexed);

            if (bibMap.has(target.label)) {
              diagnostics.push({
                code: 'label-bib-collision',
                key: target.label,
                message: `Cross-reference label "${target.label}" collides with a bibliography key.`,
                path,
                root: rootName,
              });
            }
          }
        }
      }

      if (node.type === citationType && isValidCitationKeys(node.keys)) {
        const form: CitationForm =
          node.form === 'narrative' ? 'narrative' : 'parenthetical';
        const locator = isValidCitationTextProp(node.locator)
          ? node.locator
          : undefined;
        const prefix = isValidCitationTextProp(node.prefix)
          ? node.prefix
          : undefined;
        const suffix = isValidCitationTextProp(node.suffix)
          ? node.suffix
          : undefined;

        citations.push({
          form,
          keys: [...node.keys],
          ...(locator ? { locator } : {}),
          path,
          ...(prefix ? { prefix } : {}),
          root: rootName,
          ...(suffix ? { suffix } : {}),
        });
        continue;
      }

      if (Array.isArray(node.children)) {
        walk(node.children, rootName, path);
      }
    }
  };

  if (Array.isArray(document.children)) {
    walk(document.children, 'main', []);
  }
  if (walkAllRoots && document.roots && typeof document.roots === 'object') {
    const rootNames = Object.keys(document.roots).sort(compareCodePoints);
    for (const rootName of rootNames) {
      const rootNodes = document.roots[rootName];
      if (Array.isArray(rootNodes)) {
        walk(rootNodes, rootName, []);
      }
    }
  }

  const citedOrder: string[] = [];
  const citedSet = new Set<string>();
  const citationNumbers = new Map<string, number>();

  for (const occ of citations) {
    for (const key of occ.keys) {
      const hasTarget = targets.has(key);
      const hasBib = bibMap.has(key);
      if (hasTarget && hasBib) {
        diagnostics.push({
          code: 'label-bib-collision',
          key,
          message: `Citation key "${key}" matches both a document label and a bibliography entry.`,
          path: occ.path,
          root: occ.root,
        });
      } else if (!hasTarget && !hasBib) {
        diagnostics.push({
          code: 'unresolved-target',
          key,
          message: `Unresolved reference or citation key "@${key}".`,
          path: occ.path,
          root: occ.root,
        });
      } else if (!hasTarget && hasBib && !citedSet.has(key)) {
        citedSet.add(key);
        citedOrder.push(key);
        citationNumbers.set(key, citedOrder.length);
      }
    }
  }

  for (const id of bibMap.keys()) {
    if (!citedSet.has(id)) {
      diagnostics.push({
        code: 'uncited-entry',
        key: id,
        message: `Bibliography entry "@${id}" is not cited in the document.`,
      });
    }
  }

  // Deterministic year disambiguation (2024a..2024z, 2024aa..) across cited author+year pairs
  const formatDisambiguationSuffix = (indexNum: number): string => {
    let n = indexNum;
    let suffix = '';
    do {
      suffix = String.fromCharCode(97 + (n % 26)) + suffix;
      n = Math.floor(n / 26) - 1;
    } while (n >= 0);
    return suffix;
  };
  const disambiguationSuffixes = new Map<string, string>();
  const authorYearBuckets = new Map<string, string[]>();
  for (const id of citedOrder) {
    const entry = bibMap.get(id);
    if (!entry?.year) continue;
    const bucketKey = `${formatShortAuthorName(entry.authors, 'apa', entry.title).toLowerCase()}|${entry.year}`;
    const list = authorYearBuckets.get(bucketKey) ?? [];
    list.push(id);
    authorYearBuckets.set(bucketKey, list);
  }
  for (const ids of authorYearBuckets.values()) {
    if (ids.length <= 1) continue;
    const sorted = [...ids].sort((a, b) => {
      const ea = bibMap.get(a);
      const eb = bibMap.get(b);
      const titleCmp = compareCodePoints(ea?.title ?? a, eb?.title ?? b);
      return titleCmp !== 0 ? titleCmp : compareCodePoints(a, b);
    });
    for (let idx = 0; idx < sorted.length; idx += 1) {
      const targetId = sorted[idx];
      if (targetId) {
        disambiguationSuffixes.set(targetId, formatDisambiguationSuffix(idx));
      }
    }
  }

  return {
    bibliography: bibMap,
    citationNumbers,
    citations,
    citedOrder,
    diagnostics,
    disambiguationSuffixes,
    targets,
    targetsList,
    ...(truncated ? { truncated: true } : {}),
  };
}

function formatShortAuthorName(
  authors: readonly CslAuthor[],
  style: CitationStyleId,
  fallbackTitle?: string
): string {
  if (authors.length === 0) {
    if (fallbackTitle) {
      const words = fallbackTitle.trim().split(/\s+/).slice(0, 4);
      return words.join(' ');
    }
    return 'Anonymous';
  }
  const lastName = (a: CslAuthor | undefined) =>
    a?.family ?? a?.literal ?? a?.given ?? 'Unknown';
  if (authors.length === 1) return lastName(authors[0]);
  if (authors.length === 2) {
    const joiner = style === 'apa' ? ' & ' : ' and ';
    return `${lastName(authors[0])}${joiner}${lastName(authors[1])}`;
  }
  return `${lastName(authors[0])} et al.`;
}

function formatEntryInline(
  entry: BibliographyEntry,
  index: DocumentCitationIndex,
  style: CitationStyleId,
  form: CitationForm,
  locator?: string
): string {
  const suffix = index.disambiguationSuffixes.get(entry.id) ?? '';
  const yearStr = entry.year ? `${entry.year}${suffix}` : 'n.d.';
  const loc = locator ? `, ${locator}` : '';

  if (style === 'ieee') {
    const num = index.citationNumbers.get(entry.id) ?? '?';
    return locator ? `[${num}, ${locator}]` : `[${num}]`;
  }

  if (style === 'bluebook') {
    if (entry.type === 'case') {
      const citePart = [entry.volume, entry.reporter, entry.pages, locator]
        .filter(Boolean)
        .join(' ');
      const courtYear = [entry.court, entry.year].filter(Boolean).join(' ');
      const tail = courtYear ? ` (${courtYear})` : '';
      return citePart
        ? `${entry.title}, ${citePart}${tail}`
        : `${entry.title}${tail}`;
    }
    const author = formatShortAuthorName(entry.authors, style, entry.title);
    const locPart = locator ? ` ${locator}` : '';
    return `${author}, ${entry.title}${locPart} (${yearStr})`;
  }

  const author = formatShortAuthorName(entry.authors, style, entry.title);
  if (style === 'chicago-author-date') {
    if (form === 'narrative') {
      return `${author} (${yearStr}${loc})`;
    }
    return `${author} ${yearStr}${loc}`;
  }

  // APA 7th
  if (form === 'narrative') {
    return `${author} (${yearStr}${loc})`;
  }
  return `${author}, ${yearStr}${loc}`;
}

/**
 * Format an inline citation or cross-reference cluster deterministically.
 * Resolves keys label-first, then bibliography (both = collision).
 */
export function formatCitationCluster(
  input: CitationClusterInput,
  index: DocumentCitationIndex,
  options: FormatCitationOptions = {}
): FormattedCitationCluster {
  const style: CitationStyleId = options.style ?? 'apa';
  const form: CitationForm = input.form ?? 'parenthetical';
  const entryForm: CitationForm =
    form === 'narrative' && input.keys.length === 1
      ? 'narrative'
      : 'parenthetical';
  const items: FormattedCitationKey[] = [];
  let hasCollision = false;
  let hasUnresolved = false;

  for (const key of input.keys) {
    const target = index.targets.get(key);
    const bib = index.bibliography.get(key);

    if (target && bib) {
      hasCollision = true;
      items.push({ key, kind: 'collision', text: `?@${key} (collision)` });
    } else if (target) {
      items.push({
        key,
        kind: 'cross-ref',
        text: input.locator
          ? `${target.displayLabel}, ${input.locator}`
          : target.displayLabel,
      });
    } else if (bib) {
      items.push({
        key,
        kind: 'bibliography',
        text: formatEntryInline(bib, index, style, entryForm, input.locator),
      });
    } else {
      hasUnresolved = true;
      items.push({ key, kind: 'unresolved', text: `?@${key}` });
    }
  }

  const allBib =
    items.length > 0 && items.every((item) => item.kind === 'bibliography');
  const prefix = input.prefix ? `${input.prefix} ` : '';
  const suffix = input.suffix ? `; ${input.suffix}` : '';

  let text: string;
  if (allBib && style === 'ieee') {
    const nums = input.keys.map((k) => index.citationNumbers.get(k) ?? '?');
    const loc = input.locator ? `, ${input.locator}` : '';
    text = `[${prefix}${nums.join(', ')}${loc}${suffix}]`;
  } else if (allBib && (style === 'apa' || style === 'chicago-author-date')) {
    const firstItem = items[0];
    if (form === 'narrative' && items.length === 1 && firstItem) {
      text = `${prefix}${firstItem.text}${input.suffix ? ` (${input.suffix})` : ''}`;
    } else {
      text = `(${prefix}${items.map((it) => it.text).join('; ')}${suffix})`;
    }
  } else {
    text = `${prefix}${items.map((it) => it.text).join('; ')}${input.suffix ? ` ${input.suffix}` : ''}`;
  }

  return { hasCollision, hasUnresolved, items, text };
}

function formatFullAuthorApa(author: CslAuthor): string {
  if (author.literal) return author.literal;
  const initials = (author.given ?? '')
    .split(/[\s-]+/)
    .filter(Boolean)
    .map((part) => `${part.charAt(0).toUpperCase()}.`)
    .join(' ');
  if (author.family && initials) return `${author.family}, ${initials}`;
  return author.family ?? author.given ?? 'Unknown';
}

function formatFullAuthorPlain(author: CslAuthor): string {
  if (author.literal) return author.literal;
  if (author.given && author.family) return `${author.given} ${author.family}`;
  return author.family ?? author.given ?? 'Unknown';
}

function formatBibliographyLine(
  entry: BibliographyEntry,
  citationNumber: number,
  index: DocumentCitationIndex,
  style: CitationStyleId
): string {
  const suffix = index.disambiguationSuffixes.get(entry.id) ?? '';
  const year = entry.year ? `${entry.year}${suffix}` : 'n.d.';
  const doiTail = entry.doi ? ` https://doi.org/${entry.doi}` : '';

  if (style === 'ieee') {
    const authors = entry.authors.map(formatFullAuthorPlain).join(', ');
    const venue = entry.containerTitle ? `, ${entry.containerTitle}` : '';
    const vol = entry.volume ? `, vol. ${entry.volume}` : '';
    const iss = entry.issue ? `, no. ${entry.issue}` : '';
    const pgs = entry.pages ? `, pp. ${entry.pages}` : '';
    return `[${citationNumber}] ${authors ? `${authors}, ` : ''}"${entry.title}"${venue}${vol}${iss}${pgs}, ${year}.${doiTail}`;
  }

  if (style === 'bluebook') {
    if (entry.type === 'case') {
      const reporter = [entry.volume, entry.reporter, entry.pages]
        .filter(Boolean)
        .join(' ');
      const courtYear = [entry.court, entry.year].filter(Boolean).join(' ');
      const docket = entry.docket ? `, No. ${entry.docket}` : '';
      return `${entry.title}${docket}${reporter ? `, ${reporter}` : ''}${courtYear ? ` (${courtYear})` : ''}.`;
    }
    const authors = entry.authors.map(formatFullAuthorPlain).join(' & ');
    const venue = [entry.volume, entry.containerTitle, entry.pages]
      .filter(Boolean)
      .join(' ');
    const jur = [entry.jurisdiction, entry.year].filter(Boolean).join(' ');
    return `${authors ? `${authors}, ` : ''}${entry.title}${venue ? `, ${venue}` : ''}${jur ? ` (${jur})` : ''}.${doiTail}`;
  }

  if (style === 'chicago-author-date') {
    const authors = entry.authors.map(formatFullAuthorPlain).join(', ');
    const venue = entry.containerTitle ? ` ${entry.containerTitle}` : '';
    const volIss = entry.volume
      ? ` ${entry.volume}${entry.issue ? ` (${entry.issue})` : ''}`
      : '';
    const pgs = entry.pages ? `: ${entry.pages}` : '';
    const pub =
      !entry.containerTitle && entry.publisher
        ? ` ${entry.place ? `${entry.place}: ` : ''}${entry.publisher}.`
        : '.';
    return `${authors ? `${authors}. ` : ''}${year}. "${entry.title}."${venue}${volIss}${pgs}${pub}${doiTail}`.replace(
      /(?<!\.)\.\.(?!\.)/g,
      '.'
    );
  }

  // APA 7th
  const firstAuthor = entry.authors[0];
  const lastAuthor = entry.authors.at(-1);
  const authors =
    entry.authors.length === 0
      ? ''
      : entry.authors.length === 1
        ? firstAuthor
          ? formatFullAuthorApa(firstAuthor)
          : ''
        : `${entry.authors
            .slice(0, -1)
            .map(formatFullAuthorApa)
            .join(
              ', '
            )}, & ${lastAuthor ? formatFullAuthorApa(lastAuthor) : ''}`;
  const venue = entry.containerTitle ? ` ${entry.containerTitle}` : '';
  const vol = entry.volume
    ? `, ${entry.volume}${entry.issue ? `(${entry.issue})` : ''}`
    : '';
  const pgs = entry.pages ? `, ${entry.pages}` : '';
  const pub =
    !entry.containerTitle && entry.publisher ? ` ${entry.publisher}.` : '.';
  return `${authors ? `${authors} ` : ''}(${year}). ${entry.title}.${venue}${vol}${pgs}${pub}${doiTail}`.replace(
    /(?<!\.)\.\.(?!\.)/g,
    '.'
  );
}

/**
 * Format cited bibliography entries deterministically in citation order (`ieee`)
 * or author/year/title code-point order (`apa`, `chicago-author-date`, `bluebook`).
 */
export function formatBibliography(
  index: DocumentCitationIndex,
  options: FormatCitationOptions = {}
): readonly FormattedBibliographyEntry[] {
  const style: CitationStyleId = options.style ?? 'apa';
  const ids = [...index.citedOrder];

  if (style !== 'ieee') {
    ids.sort((a, b) => {
      const ea = index.bibliography.get(a);
      const eb = index.bibliography.get(b);
      if (!ea || !eb) return compareCodePoints(a, b);
      const authorCmp = compareCodePoints(
        getPrimaryAuthorKey(ea),
        getPrimaryAuthorKey(eb)
      );
      if (authorCmp !== 0) return authorCmp;
      const yearCmp = compareCodePoints(ea.year ?? '', eb.year ?? '');
      if (yearCmp !== 0) return yearCmp;
      const titleCmp = compareCodePoints(ea.title, eb.title);
      return titleCmp !== 0 ? titleCmp : compareCodePoints(a, b);
    });
  }

  const out: FormattedBibliographyEntry[] = [];
  for (const id of ids) {
    const entry = index.bibliography.get(id);
    if (!entry) continue;
    const citationNumber = index.citationNumbers.get(id) ?? out.length + 1;
    out.push({
      citationNumber,
      entry,
      id,
      text: formatBibliographyLine(entry, citationNumber, index, style),
    });
  }
  return out;
}

const SCALE_MICRO = BigInt(1_000_000);

function parseDecimalToScaled(
  rawNum: string,
  negative: boolean,
  mult: bigint
): bigint | null {
  const cleaned = rawNum.replaceAll(',', '').trim();
  if (!/^\d+(?:\.\d+)?$/.test(cleaned)) return null;
  const dotIdx = cleaned.indexOf('.');
  let intPart = cleaned;
  let fracPart = '';
  if (dotIdx !== -1) {
    intPart = cleaned.slice(0, dotIdx);
    fracPart = cleaned.slice(dotIdx + 1);
  }
  const paddedFrac = `${fracPart}000000`.slice(0, 6);
  const base = BigInt(intPart) * SCALE_MICRO + BigInt(paddedFrac);
  const scaled = base * mult;
  return negative ? -scaled : scaled;
}

function suffixMultiplier(suffix: string | undefined): bigint {
  if (!suffix) return BigInt(1);
  const s = suffix.toLowerCase();
  if (s === 'k' || s === 'thousand') return BigInt(1000);
  if (s === 'm' || s === 'mm' || s === 'mn' || s === 'million') {
    return BigInt(1_000_000);
  }
  if (s === 'b' || s === 'bn' || s === 'billion') return BigInt(1_000_000_000);
  if (s === 't' || s === 'tn' || s === 'trillion') {
    return BigInt(1_000_000_000_000);
  }
  return BigInt(1);
}

function currencySymbolToCode(sym: string): string {
  if (sym === '$') return 'USD';
  if (sym === '€') return 'EUR';
  if (sym === '£') return 'GBP';
  return sym.toUpperCase();
}

const NON_CLAIM_STRIP_REGEX =
  /(?:(?:^|(?<=[\s([]))§+\s*\d+(?:\.\d+)*\b|\b(?:pp?\.\s*\d+(?:-\d+)?|sec(?:tion)?\.?\s*\d+(?:\.\d+)*|fig(?:ure)?\.?\s*\d+(?:\.\d+)*|tbl\.?\s*\d+|table\s*\d+|eq(?:uation)?\.?\s*\d+|q[1-4](?:\s*\d{2,4})?|fy\s*\d{2,4}|10-[kq]|s-1|8-k)\b)/gi;

/**
 * Extract typed exact-decimal quantitative tokens (currencies, percentages,
 * basis points normalized to percentages, multipliers, ISO dates) while
 * ignoring locators (`p. 14`, `§ 3.2`), cross-ref labels (`Figure 1`), and
 * filing/quarter labels (`Q3`, `10-K`, `S-1`).
 */
export function extractQuantitativeTokens(
  text: string
): readonly QuantitativeToken[] {
  const normalized = normalizeTextForMatching(text).replace(
    NON_CLAIM_STRIP_REGEX,
    ' '
  );
  const tokens: QuantitativeToken[] = [];

  // 1. ISO dates YYYY-MM-DD (consume first so hyphens are not misread as negatives)
  const withoutDates = normalized.replace(
    /\b(\d{4})-(\d{2})-(\d{2})\b/g,
    (raw, y: string, m: string, d: string) => {
      tokens.push({
        raw,
        scaled: BigInt(`${y}${m}${d}`),
        unitKind: 'date',
      });
      return ' ';
    }
  );

  // 2. Currencies: ($12.4M), -$48.2M, $-999M, USD -999M, USD 48.2 million, CAD 10M, €-50B
  const withoutCurrency = withoutDates.replace(
    /(\()?([+-])?(?:(USD|CAD|EUR|GBP)\s*|([$€£]))([+-])?(\d[\d,]*(?:\.\d+)?)\s*(k|thousand|mm|mn|m|million|bn|b|billion|tn|t|trillion)?\b(\))?/gi,
    (
      raw,
      openParen: string | undefined,
      signBefore: string | undefined,
      codePrefix: string | undefined,
      symPrefix: string | undefined,
      signAfter: string | undefined,
      num: string,
      suffix: string | undefined,
      closeParen: string | undefined
    ) => {
      const negative =
        signBefore === '-' ||
        signAfter === '-' ||
        (openParen === '(' && closeParen === ')');
      const scaled = parseDecimalToScaled(
        num,
        negative,
        suffixMultiplier(suffix)
      );
      if (scaled !== null) {
        tokens.push({
          currency: currencySymbolToCode(codePrefix ?? symPrefix ?? 'USD'),
          raw: raw.trim(),
          scaled,
          unitKind: 'currency',
        });
      }
      return ' ';
    }
  );

  // 3. Percentages & basis points (150 bps === 1.5%)
  const withoutPercent = withoutCurrency.replace(
    /(\()?([+-])?(\d[\d,]*(?:\.\d+)?)\s*(%|percent|pct|bps|basis\s+points)\b(\))?/gi,
    (
      raw,
      openParen: string | undefined,
      sign: string | undefined,
      num: string,
      unit: string,
      closeParen: string | undefined
    ) => {
      const negative =
        sign === '-' || (openParen === '(' && closeParen === ')');
      const base = parseDecimalToScaled(num, negative, BigInt(1));
      if (base !== null) {
        const lowerUnit = unit.toLowerCase();
        const scaled =
          lowerUnit === 'bps' || lowerUnit.startsWith('basis')
            ? base / BigInt(100)
            : base;
        tokens.push({
          raw: raw.trim(),
          scaled,
          unitKind: 'percent',
        });
      }
      return ' ';
    }
  );

  // Also catch % right after digits or optional whitespace (since \b doesn't match after %)
  const withoutPctSymbol = withoutPercent.replace(
    /(\()?([+-])?(\d[\d,]*(?:\.\d+)?)\s*%(\))?/g,
    (
      raw,
      openParen: string | undefined,
      sign: string | undefined,
      num: string,
      closeParen: string | undefined
    ) => {
      const negative =
        sign === '-' || (openParen === '(' && closeParen === ')');
      const scaled = parseDecimalToScaled(num, negative, BigInt(1));
      if (scaled !== null) {
        tokens.push({
          raw: raw.trim(),
          scaled,
          unitKind: 'percent',
        });
      }
      return ' ';
    }
  );

  // 4. Multipliers: 3.5x, 12x
  const withoutMult = withoutPctSymbol.replace(
    /([+-])?(\d[\d,]*(?:\.\d+)?)x\b/gi,
    (raw, sign: string | undefined, num: string) => {
      const scaled = parseDecimalToScaled(num, sign === '-', BigInt(1));
      if (scaled !== null) {
        tokens.push({
          raw: raw.trim(),
          scaled,
          unitKind: 'multiplier',
        });
      }
      return ' ';
    }
  );

  // 5. Bare standalone & suffixed numbers (e.g., "312 customers", "99M customers",
  // "500k seats", "42 million"), skipping superscript-adjacent bases (`10²`) and
  // standalone 4-digit calendar years (`2024`).
  withoutMult.replace(
    /(?<![A-Za-z0-9.])([+-])?(\d[\d,]*(?:\.\d+)?)(?:\s*(thousand|million|billion|trillion)\b|(k|mm|mn|m|bn|b|tn|t)\b)?(?![A-Za-z0-9.\u00B2\u00B3\u00B9\u2070-\u2079])/gi,
    (
      raw,
      sign: string | undefined,
      num: string,
      wordSuffix: string | undefined,
      shortSuffix: string | undefined
    ) => {
      const suffix = wordSuffix ?? shortSuffix;
      if (
        !sign &&
        !suffix &&
        !num.includes('.') &&
        !num.includes(',') &&
        num.length === 4
      ) {
        const yr = Number(num);
        if (yr >= 1900 && yr <= 2099) return ' ';
      }
      const scaled = parseDecimalToScaled(
        num,
        sign === '-',
        suffixMultiplier(suffix)
      );
      if (scaled !== null) {
        tokens.push({
          raw: raw.trim(),
          scaled,
          unitKind: 'number',
        });
      }
      return ' ';
    }
  );

  return tokens;
}

function tokensEqual(a: QuantitativeToken, b: QuantitativeToken): boolean {
  return (
    a.unitKind === b.unitKind &&
    a.currency === b.currency &&
    a.scaled === b.scaled
  );
}

function isBoundaryWordChar(ch: string): boolean {
  return /[A-Za-z0-9]/.test(ch);
}

function isNumericLeadChar(ch: string): boolean {
  return /[0-9$€£]/.test(ch);
}

function isNumericPrefixChar(ch: string): boolean {
  return /[0-9.,+\-$€£]/.test(ch);
}

/**
 * Token-boundary normalized quote match that refuses partial-number matches
 * (`4%` inside `24%`, `2%` inside `48.2%`, `$7` inside `-$7`, `8.2M` inside `$48.2M`)
 * and refuses bridging across redacted gap markers (`\uFFFC` or `[REDACTED]`).
 */
export function matchNormalizedQuote(
  haystack: string,
  pinnedQuote: string
): boolean {
  const normQuote = normalizeTextForMatching(pinnedQuote);
  if (normQuote.length === 0) return false;

  // Split haystack on redacted gap sentinels so a quote can never match across a redacted interval
  const segments = haystack
    .replaceAll('[REDACTED]', REDACTED_GAP_MARKER)
    .split(REDACTED_GAP_MARKER);

  for (const segment of segments) {
    const normSeg = normalizeTextForMatching(segment);
    if (normSeg.length < normQuote.length) continue;

    let from = 0;
    while (from <= normSeg.length - normQuote.length) {
      const idx = normSeg.indexOf(normQuote, from);
      if (idx === -1) break;
      const before = idx > 0 ? normSeg.charAt(idx - 1) : '';
      const after =
        idx + normQuote.length < normSeg.length
          ? normSeg.charAt(idx + normQuote.length)
          : '';
      const afterNext =
        idx + normQuote.length + 1 < normSeg.length
          ? normSeg.charAt(idx + normQuote.length + 1)
          : '';
      const firstQ = normQuote.charAt(0);
      const lastQ = normQuote.at(-1) ?? '';
      const leftWordOk =
        !before || !isBoundaryWordChar(firstQ) || !isBoundaryWordChar(before);
      const leftNumOk =
        !before || !isNumericLeadChar(firstQ) || !isNumericPrefixChar(before);
      const rightWordOk =
        !after || !isBoundaryWordChar(lastQ) || !isBoundaryWordChar(after);
      const rightDecimalOk = !(
        /[0-9]/.test(lastQ) &&
        (after === '.' || after === ',') &&
        /[0-9]/.test(afterNext)
      );
      if (leftWordOk && leftNumOk && rightWordOk && rightDecimalOk) {
        return true;
      }
      from = idx + 1;
    }
  }
  return false;
}

const STOP_WORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'by',
  'for',
  'from',
  'has',
  'have',
  'in',
  'is',
  'it',
  'of',
  'on',
  'or',
  'that',
  'the',
  'to',
  'was',
  'were',
  'with',
]);

function extractClauseKeywords(clause: string): ReadonlySet<string> {
  const words = normalizeTextForMatching(clause)
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
  return new Set(words);
}

/**
 * Verify quantitative tokens between a local claim and cited quote span,
 * including multi-clause metric alignment (`Revenue rose 42%. Churn fell 24%.`
 * fails against `Revenue rose 24%. Churn fell 42%.`).
 */
function verifyQuantitativeAlignment(
  claimText: string,
  quoteText: string
): readonly string[] {
  const claimTokens = extractQuantitativeTokens(claimText);
  if (claimTokens.length === 0) return [];
  const quoteTokens = extractQuantitativeTokens(quoteText);

  const mismatched: string[] = [];
  const claimClauses = normalizeTextForMatching(claimText)
    .split(/(?<=[.!?])\s+|\s*;\s*/)
    .filter(Boolean);
  const quoteClauses = normalizeTextForMatching(quoteText)
    .split(/(?<=[.!?])\s+|\s*;\s*/)
    .filter(Boolean);

  for (const claimClause of claimClauses) {
    const clauseTokens = extractQuantitativeTokens(claimClause);
    if (clauseTokens.length === 0) continue;
    const claimWords = extractClauseKeywords(claimClause);

    for (const ct of clauseTokens) {
      const matchedInQuote = quoteTokens.some((qt) => tokensEqual(ct, qt));
      if (!matchedInQuote) {
        mismatched.push(ct.raw);
        continue;
      }

      // If quote has multiple distinct quantitative clauses, ensure metric keywords in this
      // claim clause align with a quote clause containing the SAME quantitative token.
      if (quoteClauses.length > 1 && claimWords.size > 0) {
        const quoteClausesWithToken = quoteClauses.filter((qc) =>
          extractQuantitativeTokens(qc).some((t) => tokensEqual(t, ct))
        );
        const quoteClausesWithoutToken = quoteClauses.filter(
          (qc) => !extractQuantitativeTokens(qc).some((t) => tokensEqual(t, ct))
        );
        const overlapWith = Math.max(
          0,
          ...quoteClausesWithToken.map((qc) => {
            const qw = extractClauseKeywords(qc);
            let count = 0;
            for (const w of claimWords) if (qw.has(w)) count += 1;
            return count;
          })
        );
        const overlapWithout = Math.max(
          0,
          ...quoteClausesWithoutToken.map((qc) => {
            const qw = extractClauseKeywords(qc);
            let count = 0;
            for (const w of claimWords) if (qw.has(w)) count += 1;
            return count;
          })
        );
        if (overlapWithout > overlapWith && overlapWithout >= 1) {
          mismatched.push(ct.raw);
        }
      }
    }
  }

  return mismatched;
}

function extractCorpusDocumentText(
  source: CorpusSourceDocument,
  blockId: string | undefined,
  includeDeleted: boolean,
  targetRoot?: string
): { foundBlock: boolean; text: string } {
  const selectDocumentRoots = (
    doc: CitationDocumentLike
  ): ReadonlyArray<readonly CitationDocumentNode[]> | null => {
    if (targetRoot && targetRoot !== 'main') {
      const rn = doc.roots?.[targetRoot];
      return Array.isArray(rn) ? [rn] : null;
    }
    if (targetRoot === 'main') {
      return Array.isArray(doc.children) ? [doc.children] : null;
    }
    const lists: Array<readonly CitationDocumentNode[]> = [];
    if (Array.isArray(doc.children)) lists.push(doc.children);
    if (doc.roots) {
      for (const rn of Object.values(doc.roots)) {
        if (Array.isArray(rn)) lists.push(rn);
      }
    }
    return lists;
  };

  if (blockId) {
    if (source.document) {
      const roots = selectDocumentRoots(source.document);
      if (!roots) return { foundBlock: false, text: '' };
      const search = (
        nodes: readonly CitationDocumentNode[]
      ): CitationDocumentNode | null => {
        for (const n of nodes) {
          if (!n || typeof n !== 'object') continue;
          if (!includeDeleted && hasAuthoredDeleteMark(n)) continue;
          if (n.id === blockId) return n;
          if (Array.isArray(n.children)) {
            const nested = search(n.children);
            if (nested) return nested;
          }
        }
        return null;
      };
      let found: CitationDocumentNode | null = null;
      for (const list of roots) {
        found = search(list);
        if (found) break;
      }
      if (!found) return { foundBlock: false, text: '' };
      return {
        foundBlock: true,
        text: extractInlineTextFromNode(
          found,
          includeDeleted,
          DEFAULT_VOID_CHIP_TYPES
        ),
      };
    }
    if (targetRoot && targetRoot !== 'main') {
      return { foundBlock: false, text: '' };
    }
    if (source.blocks) {
      const found = source.blocks.find((b) => b.id === blockId);
      if (!found) return { foundBlock: false, text: '' };
      return { foundBlock: true, text: found.text };
    }
    if (source.liveText !== undefined) {
      return { foundBlock: true, text: source.liveText };
    }
    return { foundBlock: false, text: '' };
  }

  if (source.document) {
    const roots = selectDocumentRoots(source.document);
    if (!roots) return { foundBlock: false, text: '' };
    const lines: string[] = [];
    const collect = (nodes: readonly CitationDocumentNode[]) => {
      for (const n of nodes) {
        if (!n || typeof n !== 'object') continue;
        if (!includeDeleted && hasAuthoredDeleteMark(n)) continue;
        const txt = extractInlineTextFromNode(
          n,
          includeDeleted,
          DEFAULT_VOID_CHIP_TYPES
        );
        if (txt.trim().length > 0) lines.push(txt);
      }
    };
    for (const list of roots) collect(list);
    return { foundBlock: true, text: lines.join('\n') };
  }
  if (targetRoot && targetRoot !== 'main') {
    return { foundBlock: false, text: '' };
  }
  if (source.liveText !== undefined) {
    return { foundBlock: true, text: source.liveText };
  }
  if (source.blocks) {
    return {
      foundBlock: true,
      text: source.blocks.map((b) => b.text).join('\n'),
    };
  }
  return { foundBlock: false, text: '' };
}

/**
 * Evaluate corpus grounding across `main` and all named `roots` for:
 * - `reference` nodes (sole span-verified diligence evidence pins)
 * - `citation` nodes (local cross-refs and bibliography attribution checks)
 */
export function evaluateCitationGrounding(
  document: CitationDocumentLike,
  corpus: GroundingCorpus,
  options: GroundingOptions = {}
): CitationGroundingReport {
  const citationType = options.citationType ?? 'citation';
  const referenceType = options.referenceType ?? 'reference';
  const includeDeleted = options.includeDeleted === true;
  const maxNodes = options.maxNodes ?? DEFAULT_MAX_NODES;
  const opaqueUnavailable = options.opaqueUnavailable === true;
  const requireNumeric = options.requireNumericGrounding !== false;
  const requireSpanQuote = options.requireSpanQuote === true;

  const inlineTypes = new Set(DEFAULT_INLINE_TYPES);
  inlineTypes.add(citationType);
  inlineTypes.add(referenceType);
  if (options.inlineTypes) {
    for (const t of options.inlineTypes) inlineTypes.add(t);
  }

  const voidChipTypes = new Set(DEFAULT_VOID_CHIP_TYPES);
  voidChipTypes.add(citationType);
  voidChipTypes.add(referenceType);

  const index = indexDocumentCitations(document, corpus.bibliography ?? [], {
    citationType,
    includeDeleted,
    maxNodes,
    roots: 'all',
  });

  const findings: GroundingFinding[] = [];
  let visited = 0;
  let truncated = index.truncated === true;

  const evaluateReferencePin = (
    child: CitationDocumentNode,
    rootName: string,
    childPath: readonly number[],
    inTableCell: boolean,
    blockId: string | undefined,
    claimText: string
  ) => {
    const ref = typeof child.ref === 'string' ? child.ref.trim() : '';
    const targetBlockId =
      typeof child.blockId === 'string' ? child.blockId.trim() : undefined;
    const targetRoot =
      typeof child.root === 'string' && child.root.trim().length > 0
        ? child.root.trim()
        : typeof child.targetRoot === 'string' &&
            child.targetRoot.trim().length > 0
          ? child.targetRoot.trim()
          : undefined;
    const pinnedQuote =
      typeof child.quote === 'string' ? child.quote : undefined;
    const pinnedRevision =
      typeof child.revision === 'string' ? child.revision : undefined;

    const isAllowed =
      !corpus.allowlistedDocIds || corpus.allowlistedDocIds.has(ref);
    const source = isAllowed ? corpus.documents.get(ref) : undefined;

    if (!ref || !isAllowed || !source) {
      findings.push({
        ...(targetBlockId ? { blockId: targetBlockId } : {}),
        claimText,
        inDiligenceTable: inTableCell,
        kind: 'reference',
        path: childPath,
        ...(pinnedQuote ? { pinnedQuote } : {}),
        ...(pinnedRevision ? { pinnedRevision } : {}),
        reason: opaqueUnavailable
          ? 'citation-source-unavailable'
          : !isAllowed
            ? 'source-not-allowlisted'
            : 'source-not-found',
        root: rootName,
        ...(blockId ? { sourceBlockId: blockId } : {}),
        status: opaqueUnavailable ? 'unavailable' : 'fabricated',
        targetRef: ref || '(empty)',
        ...(targetRoot ? { targetRoot } : {}),
      });
      return;
    }

    if (source.partialVisibility === true) {
      findings.push({
        ...(targetBlockId ? { blockId: targetBlockId } : {}),
        claimText,
        inDiligenceTable: inTableCell,
        kind: 'reference',
        path: childPath,
        ...(pinnedQuote ? { pinnedQuote } : {}),
        ...(pinnedRevision ? { pinnedRevision } : {}),
        reason: opaqueUnavailable
          ? 'citation-source-unavailable'
          : 'partial-visibility',
        root: rootName,
        ...(blockId ? { sourceBlockId: blockId } : {}),
        status: opaqueUnavailable ? 'unavailable' : 'unverified',
        targetRef: ref,
        ...(targetRoot ? { targetRoot } : {}),
      });
      return;
    }

    if (!pinnedQuote || pinnedQuote.trim().length === 0) {
      findings.push({
        ...(targetBlockId ? { blockId: targetBlockId } : {}),
        claimText,
        inDiligenceTable: inTableCell,
        kind: 'reference',
        path: childPath,
        ...(pinnedRevision ? { pinnedRevision } : {}),
        reason: requireSpanQuote ? 'missing-span-quote' : 'unpinned-reference',
        root: rootName,
        ...(blockId ? { sourceBlockId: blockId } : {}),
        status: requireSpanQuote ? 'unverified' : 'unpinned',
        targetRef: ref,
        ...(targetRoot ? { targetRoot } : {}),
      });
      return;
    }

    const extracted = extractCorpusDocumentText(
      source,
      targetBlockId,
      includeDeleted,
      targetRoot
    );
    if (!extracted.foundBlock) {
      findings.push({
        ...(targetBlockId ? { blockId: targetBlockId } : {}),
        claimText,
        inDiligenceTable: inTableCell,
        kind: 'reference',
        path: childPath,
        pinnedQuote,
        ...(pinnedRevision ? { pinnedRevision } : {}),
        reason: opaqueUnavailable
          ? 'citation-source-unavailable'
          : 'target-block-not-found',
        root: rootName,
        ...(blockId ? { sourceBlockId: blockId } : {}),
        status: opaqueUnavailable ? 'unavailable' : 'drifted',
        targetRef: ref,
        ...(targetRoot ? { targetRoot } : {}),
      });
      return;
    }

    const quoteMatches = matchNormalizedQuote(extracted.text, pinnedQuote);
    if (!quoteMatches) {
      findings.push({
        ...(targetBlockId ? { blockId: targetBlockId } : {}),
        claimText,
        inDiligenceTable: inTableCell,
        kind: 'reference',
        path: childPath,
        pinnedQuote,
        ...(pinnedRevision ? { pinnedRevision } : {}),
        reason: 'quote-not-found-in-span',
        root: rootName,
        ...(blockId ? { sourceBlockId: blockId } : {}),
        status: 'quote-mismatch',
        targetRef: ref,
        ...(targetRoot ? { targetRoot } : {}),
      });
      return;
    }

    if (requireNumeric) {
      const mismatched = verifyQuantitativeAlignment(claimText, pinnedQuote);
      if (mismatched.length > 0) {
        findings.push({
          ...(targetBlockId ? { blockId: targetBlockId } : {}),
          claimText,
          detail: `Quantitative mismatch against cited span: ${mismatched.join(', ')}`,
          inDiligenceTable: inTableCell,
          kind: 'reference',
          mismatchedTokens: mismatched,
          path: childPath,
          pinnedQuote,
          ...(pinnedRevision ? { pinnedRevision } : {}),
          reason: 'numeric-mismatch',
          root: rootName,
          ...(blockId ? { sourceBlockId: blockId } : {}),
          status: 'numeric-mismatch',
          targetRef: ref,
          ...(targetRoot ? { targetRoot } : {}),
        });
        return;
      }
    }

    if (pinnedRevision && source.revision !== pinnedRevision) {
      findings.push({
        ...(targetBlockId ? { blockId: targetBlockId } : {}),
        claimText,
        inDiligenceTable: inTableCell,
        kind: 'reference',
        path: childPath,
        pinnedQuote,
        pinnedRevision,
        reason: 'revision-changed',
        root: rootName,
        ...(blockId ? { sourceBlockId: blockId } : {}),
        status: 'drifted',
        targetRef: ref,
        ...(targetRoot ? { targetRoot } : {}),
      });
      return;
    }

    findings.push({
      ...(targetBlockId ? { blockId: targetBlockId } : {}),
      claimText,
      inDiligenceTable: inTableCell,
      kind: 'reference',
      path: childPath,
      pinnedQuote,
      ...(pinnedRevision ? { pinnedRevision } : {}),
      root: rootName,
      ...(blockId ? { sourceBlockId: blockId } : {}),
      status: 'verified',
      targetRef: ref,
      ...(targetRoot ? { targetRoot } : {}),
    });
  };

  const evaluateCitationPin = (
    child: CitationDocumentNode,
    rootName: string,
    childPath: readonly number[],
    inTableCell: boolean,
    blockId: string | undefined
  ) => {
    if (!isValidCitationKeys(child.keys)) {
      findings.push({
        inDiligenceTable: inTableCell,
        kind: 'citation',
        path: childPath,
        reason: opaqueUnavailable
          ? 'citation-source-unavailable'
          : 'invalid-citation-keys',
        root: rootName,
        ...(blockId ? { sourceBlockId: blockId } : {}),
        status: opaqueUnavailable ? 'unavailable' : 'fabricated',
        targetRef:
          Array.isArray(child.keys) && typeof child.keys[0] === 'string'
            ? child.keys[0]
            : '(invalid)',
      });
      return;
    }
    for (const key of child.keys) {
      const hasTarget = index.targets.has(key);
      const hasBib = index.bibliography.has(key);
      const bibAllowed =
        !corpus.allowlistedBibKeys || corpus.allowlistedBibKeys.has(key);

      if (hasTarget && !hasBib) {
        findings.push({
          inDiligenceTable: inTableCell,
          kind: 'citation',
          path: childPath,
          root: rootName,
          ...(blockId ? { sourceBlockId: blockId } : {}),
          status: 'cross-ref',
          targetRef: key,
        });
      } else if (hasBib && !hasTarget && bibAllowed) {
        findings.push({
          inDiligenceTable: inTableCell,
          kind: 'citation',
          path: childPath,
          root: rootName,
          ...(blockId ? { sourceBlockId: blockId } : {}),
          status: 'attribution-verified',
          targetRef: key,
        });
      } else {
        findings.push({
          inDiligenceTable: inTableCell,
          kind: 'citation',
          path: childPath,
          reason: opaqueUnavailable
            ? 'citation-source-unavailable'
            : hasTarget && hasBib
              ? 'label-bib-collision'
              : 'citation-key-not-allowlisted',
          root: rootName,
          ...(blockId ? { sourceBlockId: blockId } : {}),
          status: opaqueUnavailable ? 'unavailable' : 'fabricated',
          targetRef: key,
        });
      }
    }
  };

  type CollectedInlinePin = {
    clauseBefore: string;
    kind: 'citation' | 'reference';
    node: CitationDocumentNode;
    path: readonly number[];
  };

  const walkNode = (
    node: CitationDocumentNode,
    rootName: string,
    path: readonly number[],
    inTableCell: boolean,
    enclosingBlockId?: string
  ) => {
    if (visited >= maxNodes) {
      truncated = true;
      return;
    }
    visited += 1;
    if (!node || typeof node !== 'object') return;
    if (!includeDeleted && hasAuthoredDeleteMark(node)) return;

    const nextInCell =
      inTableCell ||
      node.type === 'tableCell' ||
      node.type === 'tableHeaderCell' ||
      node.type === 'td' ||
      node.type === 'th';
    const ownId = typeof node.id === 'string' ? node.id : enclosingBlockId;

    if (node.type === referenceType) {
      evaluateReferencePin(node, rootName, path, nextInCell, ownId, '');
      return;
    }
    if (node.type === citationType) {
      evaluateCitationPin(node, rootName, path, nextInCell, ownId);
      return;
    }

    if (!Array.isArray(node.children)) return;

    // Collect inline text and inline pins directly owned by this block (recursing into
    // inline wrappers such as `a`, `link`, `kbd`, `span`), while recursing child blocks
    // independently so every reference/citation anywhere in the tree is visited exactly once.
    const collectedPins: CollectedInlinePin[] = [];
    let fullInlineText = '';
    let clauseBuffer = '';

    const scanChildren = (
      children: readonly CitationDocumentNode[],
      parentPath: readonly number[],
      insideInlineWrapper: boolean
    ) => {
      for (let idx = 0; idx < children.length; idx += 1) {
        if (visited >= maxNodes) {
          truncated = true;
          break;
        }
        const child = children[idx];
        if (!child || typeof child !== 'object') continue;
        if (!includeDeleted && hasAuthoredDeleteMark(child)) continue;

        const childPath = [...parentPath, idx];

        if (typeof child.text === 'string') {
          visited += 1;
          fullInlineText += child.text;
          clauseBuffer += child.text;
          continue;
        }

        if (child.type === referenceType) {
          visited += 1;
          collectedPins.push({
            clauseBefore: clauseBuffer,
            kind: 'reference',
            node: child,
            path: childPath,
          });
          clauseBuffer = '';
          continue;
        }

        if (child.type === citationType) {
          visited += 1;
          collectedPins.push({
            clauseBefore: clauseBuffer,
            kind: 'citation',
            node: child,
            path: childPath,
          });
          continue;
        }

        if (typeof child.type === 'string' && voidChipTypes.has(child.type)) {
          visited += 1;
          continue;
        }

        const isInlineContainer =
          insideInlineWrapper ||
          (typeof child.type === 'string' && inlineTypes.has(child.type));

        if (isInlineContainer && Array.isArray(child.children)) {
          visited += 1;
          scanChildren(child.children, childPath, true);
          continue;
        }

        // Nested child block: flush current clause separator and walk child block independently
        if (clauseBuffer.length > 0) clauseBuffer += '\n';
        if (fullInlineText.length > 0) fullInlineText += '\n';
        walkNode(child, rootName, childPath, nextInCell, ownId);
      }
    };

    scanChildren(node.children, path, false);

    if (collectedPins.length > 0) {
      const trailingClause = clauseBuffer.trim();
      const hasTrailingQuant =
        trailingClause.length > 0 &&
        extractQuantitativeTokens(trailingClause).length > 0;
      const lastRefIdx = (() => {
        for (let j = collectedPins.length - 1; j >= 0; j -= 1) {
          if (collectedPins[j]?.kind === 'reference') return j;
        }
        return -1;
      })();

      for (let i = 0; i < collectedPins.length; i += 1) {
        const pin = collectedPins[i];
        if (!pin) continue;
        if (pin.kind === 'citation') {
          evaluateCitationPin(pin.node, rootName, pin.path, nextInCell, ownId);
        } else {
          let claimText = nextInCell
            ? fullInlineText
            : pin.clauseBefore.trim() || fullInlineText;
          if (!nextInCell && i === lastRefIdx && hasTrailingQuant) {
            claimText = claimText
              ? `${claimText} ${trailingClause}`
              : trailingClause;
          }
          evaluateReferencePin(
            pin.node,
            rootName,
            pin.path,
            nextInCell,
            ownId,
            claimText
          );
        }
      }
    }
  };

  if (Array.isArray(document.children)) {
    for (let idx = 0; idx < document.children.length; idx += 1) {
      if (visited >= maxNodes) {
        truncated = true;
        break;
      }
      const child = document.children[idx];
      if (child) walkNode(child, 'main', [idx], false);
    }
  }
  if (document.roots && typeof document.roots === 'object') {
    for (const rootName of Object.keys(document.roots).sort(
      compareCodePoints
    )) {
      if (visited >= maxNodes) {
        truncated = true;
        break;
      }
      const rn = document.roots[rootName];
      if (Array.isArray(rn)) {
        for (let idx = 0; idx < rn.length; idx += 1) {
          if (visited >= maxNodes) {
            truncated = true;
            break;
          }
          const child = rn[idx];
          if (child) walkNode(child, rootName, [idx], false);
        }
      }
    }
  }

  if (truncated) {
    findings.push({
      inDiligenceTable: false,
      kind: 'reference',
      path: [],
      reason: 'grounding-node-limit-exceeded',
      root: 'main',
      status: 'unverified',
      targetRef: '(truncated)',
    });
  }

  let groundedCount = 0;
  let ungroundedCount = 0;
  for (const f of findings) {
    if (
      f.status === 'verified' ||
      f.status === 'attribution-verified' ||
      f.status === 'cross-ref'
    ) {
      groundedCount += 1;
    } else if (f.status !== 'unpinned') {
      ungroundedCount += 1;
    }
  }

  return {
    findings,
    groundedCount,
    ok: ungroundedCount === 0 && !truncated,
    ...(truncated ? { truncated: true } : {}),
    ungroundedCount,
  };
}

const FORBIDDEN_TYPST_DIRECTIVES = new Set([
  'bibliography',
  'bytes',
  'cbor',
  'context',
  'csv',
  'eval',
  'for',
  'if',
  'image',
  'import',
  'include',
  'json',
  'let',
  'plugin',
  'read',
  'show',
  'std',
  'sys',
  'toml',
  'while',
  'xml',
  'yaml',
]);

const DANGEROUS_TYPST_CODE_CALL_REGEX =
  /\b(?:read|eval|plugin|image|json|csv|yaml|xml|toml|cbor|bytes|bibliography|import|include|std)\s*\(|\b(?:sys|std)\s*\./g;

/**
 * Scan compiled Typst source with markup-vs-code-mode awareness for unescaped
 * code-execution, code-block, control-flow, stdlib, or filesystem-read directives
 * (`#read`, `#eval`, `#import`, `#include`, `#plugin`, `#sys`, `#std`, `#image`,
 * `#json`/`#csv`/`#yaml`/`#xml`/`#toml`/`#cbor`/`#bytes`, `#bibliography`, `#let`,
 * `#if`/`#for`/`#while`/`#show`/`#context`, `#{`, `#(`, or nested code-mode calls
 * inside `#fn(...)` / `#set ...(...)`). Smart quotes `"` in markup mode do NOT
 * mask directives; only real code-mode string literals and raw backticks are skipped.
 */
export function findUnsafeTypstDirectives(
  typstSource: string
): readonly UnsafeTypstDirectiveMatch[] {
  const matches: UnsafeTypstDirectiveMatch[] = [];
  const len = typstSource.length;

  const skipComment = (pos: number): number => {
    if (typstSource.startsWith('//', pos)) {
      const nl = typstSource.indexOf('\n', pos + 2);
      return nl === -1 ? len : nl + 1;
    }
    if (typstSource.startsWith('/*', pos)) {
      let depth = 1;
      let i = pos + 2;
      while (i < len && depth > 0) {
        if (typstSource.startsWith('/*', i)) {
          depth += 1;
          i += 2;
        } else if (typstSource.startsWith('*/', i)) {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      return i;
    }
    return pos;
  };

  const skipRawBackticks = (pos: number): number => {
    let ticks = 0;
    while (pos + ticks < len && typstSource.charAt(pos + ticks) === '`') {
      ticks += 1;
    }
    const closing = '`'.repeat(ticks);
    const endIdx = typstSource.indexOf(closing, pos + ticks);
    return endIdx === -1 ? len : endIdx + ticks;
  };

  const scanCodeArguments = (openParenPos: number): number => {
    let i = openParenPos + 1;
    let depth = 1;
    let codeBuf = '';
    const codeBufStart = openParenPos + 1;

    while (i < len && depth > 0) {
      const ch = typstSource.charAt(i);
      if (typstSource.startsWith('//', i) || typstSource.startsWith('/*', i)) {
        const next = skipComment(i);
        codeBuf += ' '.repeat(next - i);
        i = next;
        continue;
      }
      if (ch === '"') {
        const strStart = i;
        codeBuf += '"';
        i += 1;
        let closed = false;
        while (i < len) {
          const sc = typstSource.charAt(i);
          if (sc === '\\' && i + 1 < len) {
            codeBuf += '  ';
            i += 2;
            continue;
          }
          if (sc === '"') {
            codeBuf += '"';
            i += 1;
            closed = true;
            break;
          }
          codeBuf += ' ';
          i += 1;
        }
        if (!closed) {
          matches.push({ directive: 'unclosed-string', index: strStart });
        }
        continue;
      }
      if (ch === '`') {
        const next = skipRawBackticks(i);
        codeBuf += ' '.repeat(next - i);
        i = next;
        continue;
      }
      if (ch === '[') {
        // Nested content block inside code arguments: scan its interior as markup
        const contentStart = i + 1;
        let contentDepth = 1;
        let j = contentStart;
        while (j < len && contentDepth > 0) {
          const cc = typstSource.charAt(j);
          if (cc === '\\' && j + 1 < len) {
            j += 2;
            continue;
          }
          if (cc === '`') {
            j = skipRawBackticks(j);
            continue;
          }
          if (cc === '[') contentDepth += 1;
          else if (cc === ']') contentDepth -= 1;
          j += 1;
        }
        scanMarkupRange(contentStart, Math.max(contentStart, j - 1));
        codeBuf += ' '.repeat(j - i);
        i = j;
        continue;
      }
      if (ch === '{') {
        matches.push({ directive: '{', index: i });
        codeBuf += ch;
        i += 1;
        continue;
      }
      if (ch === '(') {
        depth += 1;
        codeBuf += ch;
        i += 1;
        continue;
      }
      if (ch === ')') {
        depth -= 1;
        if (depth > 0) codeBuf += ch;
        i += 1;
        continue;
      }
      codeBuf += ch;
      i += 1;
    }

    DANGEROUS_TYPST_CODE_CALL_REGEX.lastIndex = 0;
    let codeMatch = DANGEROUS_TYPST_CODE_CALL_REGEX.exec(codeBuf);
    while (codeMatch !== null) {
      matches.push({
        directive: codeMatch[0].trim(),
        index: codeBufStart + codeMatch.index,
      });
      codeMatch = DANGEROUS_TYPST_CODE_CALL_REGEX.exec(codeBuf);
    }

    return i;
  };

  const scanMarkupRange = (start: number, end: number): void => {
    let i = start;
    while (i < end) {
      const ch = typstSource.charAt(i);
      if (ch === '\\' && i + 1 < end) {
        i += 2;
        continue;
      }
      if (typstSource.startsWith('//', i) || typstSource.startsWith('/*', i)) {
        i = Math.min(end, skipComment(i));
        continue;
      }
      if (ch === '`') {
        i = Math.min(end, skipRawBackticks(i));
        continue;
      }
      if (ch !== '#') {
        i += 1;
        continue;
      }

      const hashPos = i;
      const nextCh = i + 1 < end ? typstSource.charAt(i + 1) : '';
      if (nextCh === '{' || nextCh === '(') {
        matches.push({ directive: `#${nextCh}`, index: hashPos });
        if (nextCh === '(') {
          i = Math.min(end, scanCodeArguments(i + 1));
        } else {
          i += 2;
        }
        continue;
      }

      // Parse `#ident` or dotted `#a.b.c`
      let nameEnd = i + 1;
      while (
        nameEnd < end &&
        /[A-Za-z0-9_.-]/.test(typstSource.charAt(nameEnd))
      ) {
        nameEnd += 1;
      }
      const rawName = typstSource.slice(i + 1, nameEnd);
      if (rawName.length === 0) {
        i += 1;
        continue;
      }

      const segments = rawName.split('.').filter(Boolean);
      const forbiddenSegment = segments.find((seg) =>
        FORBIDDEN_TYPST_DIRECTIVES.has(seg)
      );
      if (forbiddenSegment) {
        matches.push({ directive: `#${rawName}`, index: hashPos });
        i = nameEnd;
        continue;
      }

      // `#set target(...)`: scan the code-mode target & its parenthesized arguments
      if (rawName === 'set') {
        let cursor = nameEnd;
        while (cursor < end && /[ \t]/.test(typstSource.charAt(cursor))) {
          cursor += 1;
        }
        const targetStart = cursor;
        while (
          cursor < end &&
          /[A-Za-z0-9_.-]/.test(typstSource.charAt(cursor))
        ) {
          cursor += 1;
        }
        const targetName = typstSource.slice(targetStart, cursor);
        if (
          targetName
            .split('.')
            .some((seg) => FORBIDDEN_TYPST_DIRECTIVES.has(seg))
        ) {
          matches.push({ directive: `#set ${targetName}`, index: hashPos });
        }
        if (cursor < end && typstSource.charAt(cursor) === '(') {
          i = Math.min(end, scanCodeArguments(cursor));
          continue;
        }
        i = cursor;
        continue;
      }

      // Allowed call `#fn(...)` — scan its code-mode arguments
      if (nameEnd < end && typstSource.charAt(nameEnd) === '(') {
        i = Math.min(end, scanCodeArguments(nameEnd));
        continue;
      }

      i = nameEnd;
    }
  };

  scanMarkupRange(0, len);
  return matches;
}
