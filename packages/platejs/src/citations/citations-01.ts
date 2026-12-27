/**
 * Core types, constants, deterministic comparators, text normalization,
 * key/target validators, and document-node text extraction for the zero-import
 * citation, cross-reference, bibliography, and corpus-grounding engine.
 *
 * Runtime invariants:
 * - Zero external imports, zero React/Node globals (`ES2023+DOM`).
 * - Deterministic code-point sorting only (zero `localeCompare`, `Intl.Collator`, or `toLocale*`).
 * - Linear-time scanners with hard DoS bounds (input bytes, entries, brace depth, `@string` expansion, nodes).
 */

/** Canonical prefix identifiers for cross-referenceable document targets (figures, tables, equations, sections). */
export const CITATION_TARGET_KINDS = ['fig', 'tbl', 'eq', 'sec'] as const;

/** Union of supported document cross-reference target categories (`'fig' | 'tbl' | 'eq' | 'sec'`). */
export type CitationTargetKind = (typeof CITATION_TARGET_KINDS)[number];

/** Supported inline citation and bibliography formatting style identifiers. */
export const CITATION_STYLES = [
  'apa',
  'chicago-author-date',
  'ieee',
  'bluebook',
] as const;

/** Identifier of a supported citation and bibliography rendering style. */
export type CitationStyleId = (typeof CITATION_STYLES)[number];

/** Inline citation presentation mode: author-in-prose (`narrative`) or enclosed (`parenthetical`). */
export type CitationForm = 'narrative' | 'parenthetical';

/** Metadata attached to a document block that can be referenced via a cross-reference label. */
export type CitationTarget = Readonly<{
  caption?: string;
  label: string;
}>;

/** Structured or literal contributor name following the CSL-JSON name model. */
export type CslAuthor = Readonly<{
  family?: string;
  given?: string;
  literal?: string;
}>;

/** Normalized bibliographic source category shared across BibTeX, CSL-JSON, and style formatters. */
export type BibliographyEntryType =
  | 'article'
  | 'book'
  | 'case'
  | 'filing'
  | 'inproceedings'
  | 'misc'
  | 'statute'
  | 'techreport';

/** Normalized bibliographic record parsed from BibTeX or CSL-JSON for indexing, formatting, and export. */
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

/** Resource and nesting limits enforced while parsing BibTeX or CSL-JSON inputs to prevent DoS. */
export type ParseBibTeXOptions = Readonly<{
  maxBraceDepth?: number;
  maxEntries?: number;
  maxExpandedFieldBytes?: number;
  maxInputBytes?: number;
  maxStringExpansions?: number;
}>;

/** Machine-readable warning or error emitted when parsing BibTeX or CSL-JSON inputs. */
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

/** Parsed bibliography entries and non-fatal diagnostics produced by BibTeX or CSL-JSON parsers. */
export type ParseBibTeXResult = Readonly<{
  diagnostics: readonly BibTeXDiagnostic[];
  entries: readonly BibliographyEntry[];
}>;

/** Minimal readonly AST node shape accepted by document citation indexing and grounding walkers. */
export type CitationDocumentNode = Readonly<{
  [key: string]: unknown;
  children?: readonly CitationDocumentNode[];
  id?: string;
  text?: string;
  type?: string;
}>;

/** Minimal document container with a primary `children` tree and optional named secondary `roots`. */
export type CitationDocumentLike = Readonly<{
  children: readonly CitationDocumentNode[];
  roots?: Readonly<Record<string, readonly CitationDocumentNode[]>>;
}>;

/** Numbered cross-reference target discovered during a document citation indexing pass. */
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

/** Classification codes for integrity issues discovered while indexing citations and targets. */
export type CitationDiagnosticCode =
  | 'duplicate-label'
  | 'label-bib-collision'
  | 'uncited-entry'
  | 'unresolved-target';

/** Integrity warning linking a broken, duplicate, colliding, or uncited key to its document location. */
export type CitationDiagnostic = Readonly<{
  code: CitationDiagnosticCode;
  key: string;
  message: string;
  path?: readonly number[];
  root?: string;
}>;

/** Recorded citation node occurrence with its normalized keys, affixes, and location in the document. */
export type IndexedCitationOccurrence = Readonly<{
  form: CitationForm;
  keys: readonly string[];
  locator?: string;
  path: readonly number[];
  prefix?: string;
  root: string;
  suffix?: string;
}>;

/** Complete deterministic index of document cross-reference targets, citation order, numbering, and diagnostics. */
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

/** Configuration controlling node types, deletion filtering, root scope, and traversal caps when indexing citations. */
export type IndexCitationsOptions = Readonly<{
  citationType?: string;
  includeDeleted?: boolean;
  maxNodes?: number;
  roots?: 'all' | 'main';
}>;

/** Input payload describing a single inline citation or cross-reference cluster to format. */
export type CitationClusterInput = Readonly<{
  form?: CitationForm;
  keys: readonly string[];
  locator?: string;
  prefix?: string;
  suffix?: string;
}>;

/** Style configuration passed to inline citation cluster and bibliography formatters. */
export type FormatCitationOptions = Readonly<{
  style?: CitationStyleId;
}>;

/** Inline text segment inside a formatted citation or bibliography entry with optional italic styling. */
export type FormattedBibliographyPart = Readonly<{
  italic?: boolean;
  text: string;
}>;

/** Resolution outcome and formatted text for an individual key inside a citation cluster. */
export type FormattedCitationKey = Readonly<{
  key: string;
  kind: 'bibliography' | 'collision' | 'cross-ref' | 'unresolved';
  parts?: readonly FormattedBibliographyPart[];
  text: string;
}>;

/** Rendered inline text, per-key breakdown, and error flags for a formatted citation cluster. */
export type FormattedCitationCluster = Readonly<{
  hasCollision: boolean;
  hasUnresolved: boolean;
  items: readonly FormattedCitationKey[];
  parts?: readonly FormattedBibliographyPart[];
  text: string;
}>;

/** Rendered bibliography line paired with its source entry and assigned citation sequence number. */
export type FormattedBibliographyEntry = Readonly<{
  citationNumber: number;
  entry: BibliographyEntry;
  id: string;
  parts?: readonly FormattedBibliographyPart[];
  text: string;
}>;

/** Semantic unit class assigned to an extracted quantitative token for exact cross-claim comparison. */
export type QuantitativeUnitKind =
  | 'currency'
  | 'date'
  | 'multiplier'
  | 'number'
  | 'percent';

/** Exact scaled-integer representation of a monetary, percentage, multiplier, date, or numeric figure in text. */
export type QuantitativeToken = Readonly<{
  currency?: string;
  raw: string;
  /** Exact scaled micro-units (`value * 1_000_000n`); for dates `YYYYMMDDn`. */
  scaled: bigint;
  unitKind: QuantitativeUnitKind;
}>;

/** Plain-text block snapshot indexed by block identifier inside a corpus source document. */
export type CorpusBlock = Readonly<{
  id: string;
  text: string;
}>;

/** Authoritative source document available to verify pinned reference quotes, revisions, and numeric claims. */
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

/** Verification corpus holding accessible source documents, bibliography entries, and optional key allowlists. */
export type GroundingCorpus = Readonly<{
  allowlistedBibKeys?: ReadonlySet<string>;
  allowlistedDocIds?: ReadonlySet<string>;
  bibliography?: readonly BibliographyEntry[];
  documents: ReadonlyMap<string, CorpusSourceDocument>;
}>;

/** Verification outcome status assigned to each citation or reference pin during corpus grounding. */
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

/** Per-pin audit finding detailing verification status, claim context, quote match, and drift or mismatch causes. */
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

/** Policy flags and traversal limits controlling corpus grounding verification and existence-oracle masking. */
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

/** Aggregate verification report summarizing all findings, grounded/ungrounded tallies, and overall pass state. */
export type CitationGroundingReport = Readonly<{
  findings: readonly GroundingFinding[];
  groundedCount: number;
  ok: boolean;
  truncated?: boolean;
  ungroundedCount: number;
}>;

/** Location and matched token of a forbidden or code-executing Typst directive detected by the security scanner. */
export type UnsafeTypstDirectiveMatch = Readonly<{
  directive: string;
  index: number;
}>;

export const PROTOTYPE_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

/** Validation pattern enforcing safe, bounded ASCII citation and bibliography keys (1–80 chars). */
export const CITATION_KEY_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,79}$/;

/** Validation pattern enforcing prefixed cross-reference target labels (`fig-*`, `tbl-*`, `eq-*`, `sec-*`). */
export const CITATION_TARGET_LABEL_REGEX =
  /^(?:fig|tbl|eq|sec)-[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;

const MAX_CAPTION_LENGTH = 512;
const MAX_KEYS_PER_CLUSTER = 16;
const MAX_STRING_PROP_LENGTH = 512;

export const DEFAULT_MAX_INPUT_BYTES = 512_000;
export const DEFAULT_MAX_ENTRIES = 2000;
export const DEFAULT_MAX_BRACE_DEPTH = 32;
export const DEFAULT_MAX_STRING_EXPANSIONS = 8;
export const DEFAULT_MAX_EXPANDED_FIELD_BYTES = 64_000;
export const DEFAULT_MAX_NODES = 25_000;

export const TARGET_PREFIX_LABEL: Readonly<Record<CitationTargetKind, string>> =
  {
    eq: 'Equation',
    fig: 'Figure',
    sec: 'Section',
    tbl: 'Table',
  };

export const DEFAULT_VOID_CHIP_TYPES = new Set([
  'citation',
  'footnoteReference',
  'inlineEquation',
  'mention',
  'reference',
]);

export const DEFAULT_INLINE_TYPES = new Set([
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

export const REDACTED_GAP_MARKER = '\uFFFC';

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

/** Validate that a value is a non-prototype-polluting string matching `CITATION_KEY_REGEX`. */
export function isValidCitationKey(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    CITATION_KEY_REGEX.test(value) &&
    !PROTOTYPE_KEYS.has(value)
  );
}

/** Validate that a value is a non-empty, bounded array of unique valid citation keys. */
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

/** Validate an optional citation affix or locator string against length, NUL-byte, and surrogate bounds. */
export function isValidCitationTextProp(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_STRING_PROP_LENGTH &&
    !value.includes('\0') &&
    !hasLoneSurrogate(value)
  );
}

/** Extract the cross-reference target kind from a prefixed label, or `null` if the prefix is unrecognized. */
export function parseCitationTargetKind(
  label: string
): CitationTargetKind | null {
  if (label.startsWith('fig-')) return 'fig';
  if (label.startsWith('tbl-')) return 'tbl';
  if (label.startsWith('eq-')) return 'eq';
  if (label.startsWith('sec-')) return 'sec';
  return null;
}

/** Validate that a value is a strict `{ label, caption? }` cross-reference target descriptor with safe fields. */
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

/** Detect whether an AST node carries an authored deletion mark or a remove/delete suggestion mark. */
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

export function extractInlineTextFromNode(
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
