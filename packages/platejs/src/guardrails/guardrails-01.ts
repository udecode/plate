/**
 * Zero-import, evasion-resistant compliance guardrails and style-lint engine.
 *
 * Pure TypeScript, linear-time, and runtime-agnostic (browser, Worker, Node).
 */

export type GuardrailSeverity = 'error' | 'info' | 'warning';

/** Policy classification of a guardrail rule (`claim`, `dlp`, `style`, or `terminology`). */
export type GuardrailCategory = 'claim' | 'dlp' | 'style' | 'terminology';

/** Severity level of a guardrail rule (`advisory`, `block-commit`, or `block-export`). */
export type GuardrailEnforcement = 'advisory' | 'block-commit' | 'block-export';

/** Document region where a guardrail rule applies (`all`, `code`, or `prose`). */
export type GuardrailScope = 'all' | 'code' | 'prose';

/** Built-in sensitive-data detector identifier (`api-token`, `aws-key`, `credit-card`, `email`, `iban`, `private-key`, or `ssn`). */
export type GuardrailDlpDetector =
  | 'api-token'
  | 'aws-key'
  | 'credit-card'
  | 'email'
  | 'iban'
  | 'private-key'
  | 'ssn';

/** Suggested replacement text and optional display label offered for a guardrail finding. */
export type GuardrailFix = Readonly<{
  label?: string;
  text: string;
}>;

/** Shared metadata fields (ID, category, enforcement, scope, dismissability) common to all guardrail rules. */
export type GuardrailBaseRule = Readonly<{
  category?: GuardrailCategory;
  dismissable?: boolean;
  enforcement?: GuardrailEnforcement;
  id: string;
  message: string;
  scope?: GuardrailScope;
  severity: GuardrailSeverity;
}>;

/** Terminology or style rule matching literal phrases, patterns, exceptions, and optional replacement fixes. */
export type GuardrailTermRule = GuardrailBaseRule &
  Readonly<{
    caseSensitive?: boolean;
    exceptions?: readonly string[];
    fixes?: ReadonlyArray<GuardrailFix | string>;
    kind: 'term';
    replacement?: string;
    terms: readonly string[];
    wholeWord?: boolean;
  }>;

/** Compliance rule flagging prohibited claims unless a required block- or document-level disclosure is present. */
export type GuardrailBannedClaimRule = GuardrailBaseRule &
  Readonly<{
    disclosureScope?: 'block' | 'document';
    exceptions?: readonly string[];
    fixes?: ReadonlyArray<GuardrailFix | string>;
    kind: 'banned-claim';
    phrases: readonly string[];
    replacement?: string;
    requireDisclosure?: readonly string[];
  }>;

/** Data-loss-prevention rule binding a built-in `GuardrailDlpDetector` with redaction and context settings. */
export type GuardrailDlpRule = GuardrailBaseRule &
  Readonly<{
    contextWindowChars?: number;
    detector: GuardrailDlpDetector;
    kind: 'dlp';
    redactionText?: string;
    requireContext?: readonly string[];
  }>;

/** Discriminated union of terminology, banned-claim, and DLP guardrail rule definitions. */
export type GuardrailRule =
  | GuardrailBannedClaimRule
  | GuardrailDlpRule
  | GuardrailTermRule;

/** Versioned collection of guardrail rules evaluated together as one compliance policy. */
export type GuardrailRulepack = Readonly<{
  id: string;
  name?: string;
  rules: readonly GuardrailRule[];
  version: string;
}>;

/** Per-character mapping linking a normalized offset back to its exact raw UTF-16 span and script metadata. */
export type NormalizedCharMeta = Readonly<{
  clusterId: number;
  expanded: boolean;
  hasLatinOrDigit: boolean;
  hasNonLatin: boolean;
  rawEnd: number;
  rawStart: number;
}>;

/** Normalized span extracted from a bidirectional override segment so reversed-text evasion still matches. */
export type BidiReversedSegment = Readonly<{
  normalized: string;
  rawEnd: number;
  rawStart: number;
}>;

/** Full evasion-resistant normalization map translating NFKC/confusable/bidi-stripped text back to raw UTF-16 offsets. */
export type NormalizedTextMap = Readonly<{
  bidiReversedSegments: readonly BidiReversedSegment[];
  chars: readonly NormalizedCharMeta[];
  normalized: string;
  raw: string;
  voidOffsets: readonly number[];
}>;

/** Single guardrail finding anchored to exact raw UTF-16 offsets with enforcement level and safe fix metadata. */
export type GuardrailMatch = Readonly<{
  category: GuardrailCategory;
  dismissable: boolean;
  end: number;
  enforcement: GuardrailEnforcement;
  fixSafe: boolean;
  fixes: readonly GuardrailFix[];
  matchedText: string;
  message: string;
  normalizedText: string;
  ruleId: string;
  severity: GuardrailSeverity;
  start: number;
}>;

/** Document-scoped guardrail violation attributing a `GuardrailMatch` to its block ID, index, and path. */
export type GuardrailDocumentViolation = Readonly<{
  blockId?: string;
  blockIndex?: number;
  blockPath?: string;
  category: GuardrailCategory;
  dismissable: boolean;
  end: number;
  enforcement: GuardrailEnforcement;
  fixSafe: boolean;
  fixes: readonly GuardrailFix[];
  location: 'block' | 'caption' | 'metadata' | 'record';
  matchedText: string;
  message: string;
  normalizedText: string;
  propName?: string;
  recordSet?: string;
  root: string;
  ruleId: string;
  severity: GuardrailSeverity;
  start: number;
}>;

/** Minimal document shape (blocks, optional metadata, and optional records) evaluated by guardrail scanners. */
export type GuardrailDocumentInput = Readonly<{
  children: readonly unknown[];
  meta?: Readonly<Record<string, unknown>>;
  records?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  roots?: Readonly<Record<string, readonly unknown[]>>;
}>;

/** Aggregated guardrail scan report partitioning findings into advisory, commit-blocking, and export-blocking lists. */
export type GuardrailDocumentReport = Readonly<{
  advisoryFindings: readonly GuardrailDocumentViolation[];
  blockingCommitViolations: readonly GuardrailDocumentViolation[];
  blockingExportViolations: readonly GuardrailDocumentViolation[];
  countsByCategory: Readonly<Record<GuardrailCategory, number>>;
  ok: boolean;
  satisfiedDocumentDisclosures: readonly string[];
  violations: readonly GuardrailDocumentViolation[];
}>;

/** Options passing code-block context and already-satisfied document disclosures into `evaluateGuardrailText`. */
export type EvaluateGuardrailTextOptions = Readonly<{
  isCodeBlock?: boolean;
  satisfiedDocumentDisclosures?: ReadonlySet<string>;
}>;

/** Options configuring code block types, inline void text extraction, and extra string props during node scanning. */
export type EvaluateGuardrailNodesOptions = Readonly<{
  additionalProps?: readonly string[];
  codeBlockTypes?: ReadonlySet<string>;
  inlineVoidTypes?: ReadonlySet<string>;
  root?: string;
  satisfiedDocumentDisclosures?: ReadonlySet<string>;
}>;

/** Options configuring block scanning behavior across a full document in `evaluateGuardrailDocument`. */
export type EvaluateGuardrailDocumentOptions = Readonly<{
  additionalProps?: readonly string[];
  codeBlockTypes?: ReadonlySet<string>;
  inlineVoidTypes?: ReadonlySet<string>;
  scanRecords?: boolean;
}>;

export type CompiledPhrase = Readonly<{
  normalized: string;
  raw: string;
}>;

type CompiledRuleBase = Readonly<{
  category: GuardrailCategory;
  dismissable: boolean;
  enforcement: GuardrailEnforcement;
  id: string;
  message: string;
  scope: GuardrailScope;
  severity: GuardrailSeverity;
}>;

type CompiledTermRule = CompiledRuleBase &
  Readonly<{
    caseSensitive: boolean;
    exceptions: readonly string[];
    fixes: readonly GuardrailFix[];
    kind: 'term';
    terms: readonly CompiledPhrase[];
    wholeWord: boolean;
  }>;

export type CompiledBannedClaimRule = CompiledRuleBase &
  Readonly<{
    disclosureScope: 'block' | 'document';
    disclosures: readonly string[];
    exceptions: readonly string[];
    fixes: readonly GuardrailFix[];
    kind: 'banned-claim';
    phrases: readonly CompiledPhrase[];
  }>;

type CompiledDlpRule = CompiledRuleBase &
  Readonly<{
    contextWindowChars: number;
    detector: GuardrailDlpDetector;
    kind: 'dlp';
    redactionText: string;
    requireContext: readonly string[];
  }>;

/** Pre-compiled internal representation of a single guardrail rule ready for linear-time evaluation. */
export type CompiledGuardrailRule =
  | CompiledBannedClaimRule
  | CompiledDlpRule
  | CompiledTermRule;

/** Pre-compiled guardrail rulepack with canonical JSON and disclosure index for fast deterministic scanning. */
export type CompiledGuardrailRulepack = Readonly<{
  canonicalRulepackJson: string;
  documentDisclosureRuleIds: readonly string[];
  id: string;
  name?: string;
  nonDismissableRuleIds: ReadonlySet<string>;
  rules: readonly CompiledGuardrailRule[];
  version: string;
}>;

export const MAX_RULES = 256;

export const MAX_PHRASES_PER_RULE = 128;

export const MAX_PHRASE_LENGTH = 256;

export const MAX_DOCUMENT_DEPTH = 48;

export const DEFAULT_CODE_BLOCK_TYPES = new Set([
  'code_block',
  'codeBlock',
  'code_line',
  'codeLine',
]);

export const DEFAULT_INLINE_VOID_TYPES = new Set([
  'date',
  'footnote',
  'footnote_reference',
  'inline_equation',
  'mention',
  'reference',
]);

export const DEFAULT_METADATA_STRING_PROPS = new Set([
  'alias',
  'alt',
  'caption',
  'href',
  'label',
  'name',
  'quote',
  'texExpression',
  'title',
  'url',
  'value',
]);

export const VALID_DETECTORS = new Set<GuardrailDlpDetector>([
  'api-token',
  'aws-key',
  'credit-card',
  'email',
  'iban',
  'private-key',
  'ssn',
]);

export const VALID_SEVERITIES = new Set<GuardrailSeverity>([
  'error',
  'info',
  'warning',
]);

export const VALID_ENFORCEMENTS = new Set<GuardrailEnforcement>([
  'advisory',
  'block-commit',
  'block-export',
]);

export const VALID_SCOPES = new Set<GuardrailScope>(['all', 'code', 'prose']);

export const SEVERITY_RANK: Readonly<Record<GuardrailSeverity, number>> = {
  error: 3,
  info: 1,
  warning: 2,
};

const DEFAULT_IGNORABLE_RE = /\p{Default_Ignorable_Code_Point}/u;

const MARK_RE = /\p{Mark}/u;

const NON_ASCII_SPACE_RE = /[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/;

export const LATIN_OR_DIGIT_RE = /[A-Za-z0-9]/;

const LETTER_RE = /\p{Letter}/u;

const LATIN_EXTENDED_RE = /[\u0041-\u024F]/;

const BIDI_OVERRIDE_START = new Set([
  0x20_2a, 0x20_2b, 0x20_2d, 0x20_2e, 0x20_66, 0x20_67, 0x20_68,
]);

const BIDI_RTL_OVERRIDE = new Set([0x20_2b, 0x20_2e, 0x20_67]);

const BIDI_POP = new Set([0x20_2c, 0x20_69]);

/**
 * Curated UTS #39 Cyrillic, Greek, and punctuation confusable skeleton map to
 * ASCII lowercase equivalents for evasion-resistant compliance matching.
 */
const CONFUSABLE_MAP: Readonly<Record<string, string>> = {
  // Cyrillic lookalikes (lowercase + uppercase folded to ASCII lowercase)
  '\u0430': 'a',
  '\u0410': 'a',
  '\u0432': 'b',
  '\u0412': 'b',
  '\u0441': 'c',
  '\u0421': 'c',
  '\u0501': 'd',
  '\u0435': 'e',
  '\u0415': 'e',
  '\u0454': 'e',
  '\u04BB': 'h',
  '\u041D': 'h',
  '\u043D': 'h',
  '\u0456': 'i',
  '\u0406': 'i',
  '\u04CF': 'l',
  '\u04C0': 'l',
  '\u0458': 'j',
  '\u0408': 'j',
  '\u043A': 'k',
  '\u041A': 'k',
  '\u043C': 'm',
  '\u041C': 'm',
  '\u043E': 'o',
  '\u041E': 'o',
  '\u0440': 'p',
  '\u0420': 'p',
  '\u0455': 's',
  '\u0405': 's',
  '\u0442': 't',
  '\u0422': 't',
  '\u0443': 'y',
  '\u0423': 'y',
  '\u0445': 'x',
  '\u0425': 'x',
  '\u0457': 'i',
  '\u0407': 'i',
  // Greek lookalikes
  '\u03B1': 'a',
  '\u0391': 'a',
  '\u0392': 'b',
  '\u03B5': 'e',
  '\u0395': 'e',
  '\u0396': 'z',
  '\u0397': 'h',
  '\u03B9': 'i',
  '\u0399': 'i',
  '\u03BA': 'k',
  '\u039A': 'k',
  '\u039C': 'm',
  '\u03BD': 'v',
  '\u039D': 'n',
  '\u03BF': 'o',
  '\u039F': 'o',
  '\u03C1': 'p',
  '\u03A1': 'p',
  '\u03C4': 't',
  '\u03A4': 't',
  '\u03C5': 'u',
  '\u03A5': 'y',
  '\u03C7': 'x',
  '\u03A7': 'x',
  // Punctuation / dash / quote lookalikes
  '\u2010': '-',
  '\u2011': '-',
  '\u2012': '-',
  '\u2013': '-',
  '\u2014': '-',
  '\u2015': '-',
  '\u2212': '-',
  '\uFE63': '-',
  '\uFF0D': '-',
  '\u2018': "'",
  '\u2019': "'",
  '\u201A': "'",
  '\u2032': "'",
  '\u201C': '"',
  '\u201D': '"',
  '\u2033': '"',
  '\uFF0E': '.',
  '\u2024': '.',
};

export const IBAN_COUNTRY_LENGTHS: Readonly<Record<string, number>> = {
  AD: 24,
  AE: 23,
  AL: 28,
  AT: 20,
  AZ: 28,
  BA: 20,
  BE: 16,
  BG: 22,
  BH: 22,
  BR: 29,
  BY: 28,
  CH: 21,
  CR: 22,
  CY: 28,
  CZ: 24,
  DE: 22,
  DK: 18,
  DO: 28,
  EE: 20,
  EG: 29,
  ES: 24,
  FI: 18,
  FO: 18,
  FR: 27,
  GB: 22,
  GE: 22,
  GI: 23,
  GL: 18,
  GR: 27,
  GT: 28,
  HR: 21,
  HU: 28,
  IE: 22,
  IL: 23,
  IQ: 23,
  IS: 26,
  IT: 27,
  JO: 30,
  KW: 30,
  KZ: 20,
  LB: 28,
  LC: 32,
  LI: 21,
  LT: 20,
  LU: 20,
  LV: 21,
  LY: 25,
  MC: 27,
  MD: 24,
  ME: 22,
  MK: 19,
  MR: 27,
  MT: 31,
  MU: 30,
  NL: 18,
  NO: 15,
  PK: 24,
  PL: 28,
  PS: 29,
  PT: 25,
  QA: 29,
  RO: 24,
  RS: 22,
  SA: 24,
  SC: 31,
  SD: 18,
  SE: 24,
  SI: 19,
  SK: 24,
  SM: 27,
  ST: 25,
  SV: 28,
  TL: 23,
  TN: 24,
  TR: 26,
  UA: 29,
  VA: 22,
  VG: 24,
  XK: 20,
};

export function isWordChar(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95
  );
}

export function isDigitChar(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return code >= 48 && code <= 57;
}

export function isAsciiAlphaNum(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122)
  );
}

function foldCharToSkeleton(ch: string, preserveCase = false): string {
  if (NON_ASCII_SPACE_RE.test(ch)) return ' ';
  if (preserveCase) {
    if (ch === '\u0130') return 'I';
    if (ch === '\u0131') return 'i';
    const mapped = CONFUSABLE_MAP[ch];
    if (mapped !== undefined) {
      const isUpper = ch !== ch.toLowerCase() && ch === ch.toUpperCase();
      return isUpper ? mapped.toUpperCase() : mapped;
    }
    return ch;
  }
  const direct = CONFUSABLE_MAP[ch];
  if (direct !== undefined) return direct;
  if (ch === '\u0130' || ch === '\u0131') return 'i';
  const lower = ch.toLowerCase();
  if (lower.length === 1) {
    return CONFUSABLE_MAP[lower] ?? lower;
  }
  let out = '';
  for (const part of lower) {
    if (MARK_RE.test(part) || DEFAULT_IGNORABLE_RE.test(part)) continue;
    out += CONFUSABLE_MAP[part] ?? part;
  }
  return out;
}

/**
 * Normalize raw text into an evasion-resistant ASCII-skeleton string while
 * preserving exact UTF-16 `[rawStart, rawEnd]` spans per normalized UTF-16
 * code unit, inline-void `\uFFFC` boundaries, and visual-reversed bidi
 * override segments.
 */
export function normalizeTextWithOffsetMap(
  raw: string,
  options?: Readonly<{ preserveCase?: boolean }>
): NormalizedTextMap {
  const preserveCase = options?.preserveCase === true;
  const chars: NormalizedCharMeta[] = [];
  const normParts: string[] = [];
  const voidOffsets: number[] = [];
  const bidiReversedSegments: BidiReversedSegment[] = [];

  let clusterId = 0;
  let i = 0;

  // Track explicit RTL bidi override spans and full visual-order lines when
  // an RTL override appears anywhere on a line (catching partial RLO splits).
  const bidiStack: Array<{ isRtl: boolean; rawStart: number }> = [];
  let rtlStart: number | null = null;
  let rtlBuffer = '';
  let lineRawStart = 0;
  let lineHasRtl = false;
  let lineVisualParts: string[] = [];

  const flushRtlSegment = (rawEnd: number) => {
    if (rtlStart !== null && rtlBuffer.length > 0) {
      const reversed = Array.from(rtlBuffer).reverse().join('');
      if (reversed.length > 0) {
        lineVisualParts.push(reversed);
      }
      if (reversed.trim().length > 0) {
        bidiReversedSegments.push({
          normalized: reversed,
          rawEnd,
          rawStart: rtlStart,
        });
      }
    }
    rtlStart = null;
    rtlBuffer = '';
  };

  const flushVisualLine = (rawEnd: number, nextLineStart: number) => {
    flushRtlSegment(rawEnd);
    if (lineHasRtl && lineVisualParts.length > 0) {
      const visualLine = lineVisualParts.join('');
      if (visualLine.trim().length > 0 && rawEnd > lineRawStart) {
        bidiReversedSegments.push({
          normalized: visualLine,
          rawEnd,
          rawStart: lineRawStart,
        });
      }
    }
    lineVisualParts = [];
    lineHasRtl = false;
    lineRawStart = nextLineStart;
  };

  while (i < raw.length) {
    const startOffset = i;
    const cp = raw.codePointAt(i);
    if (cp === undefined) break;
    const step = cp > 0xff_ff ? 2 : 1;
    const baseChar = raw.slice(i, i + step);
    i += step;

    if (cp === 0xff_fc) {
      flushVisualLine(startOffset, startOffset + 1);
      bidiStack.length = 0;
      const normIndex = chars.length;
      voidOffsets.push(normIndex);
      normParts.push('\uFFFC');
      chars.push({
        clusterId,
        expanded: false,
        hasLatinOrDigit: false,
        hasNonLatin: false,
        rawEnd: startOffset + 1,
        rawStart: startOffset,
      });
      clusterId += 1;
      continue;
    }

    if (BIDI_OVERRIDE_START.has(cp)) {
      const isRtl = BIDI_RTL_OVERRIDE.has(cp);
      bidiStack.push({ isRtl, rawStart: startOffset });
      if (isRtl) {
        lineHasRtl = true;
        if (rtlStart === null) {
          rtlStart = startOffset;
          rtlBuffer = '';
        }
      }
      continue;
    }

    if (BIDI_POP.has(cp)) {
      const popped = bidiStack.pop();
      if (popped?.isRtl && !bidiStack.some((entry) => entry.isRtl)) {
        flushRtlSegment(i);
      }
      continue;
    }

    if (cp === 0x0a || cp === 0x0d) {
      flushVisualLine(startOffset, i);
      bidiStack.length = 0;
    }

    if (DEFAULT_IGNORABLE_RE.test(baseChar) || MARK_RE.test(baseChar)) {
      continue;
    }

    // Group trailing combining marks and default-ignorables into the cluster.
    let clusterEnd = i;
    while (clusterEnd < raw.length) {
      const nextCp = raw.codePointAt(clusterEnd);
      if (nextCp === undefined) break;
      if (
        nextCp === 0xff_fc ||
        BIDI_OVERRIDE_START.has(nextCp) ||
        BIDI_POP.has(nextCp)
      ) {
        break;
      }
      const nextStep = nextCp > 0xff_ff ? 2 : 1;
      const nextChar = raw.slice(clusterEnd, clusterEnd + nextStep);
      if (MARK_RE.test(nextChar) || DEFAULT_IGNORABLE_RE.test(nextChar)) {
        clusterEnd += nextStep;
        continue;
      }
      break;
    }
    i = clusterEnd;

    const rawCluster = raw.slice(startOffset, clusterEnd);
    // Compute script flags after NFKD compatibility decomposition (before confusable
    // folding) so Mathematical/Fullwidth Latin count as Latin while Cyrillic/Greek stay non-Latin.
    const baseNfkd = baseChar.normalize('NFKD');
    const hasLatinOrDigit = LATIN_OR_DIGIT_RE.test(baseNfkd);
    const hasNonLatin =
      LETTER_RE.test(baseNfkd) && !LATIN_EXTENDED_RE.test(baseNfkd);

    // Preserve Hangul syllables and Hiragana/Katakana dakuten under NFC so CJK
    // scripts do not false-positive (e.g. `보자` vs `보장`, `かき` vs `がぎ`),
    // while Latin/Cyrillic/Greek/Math/Fullwidth decompose under NFKD and strip marks.
    const isHangulOrKana =
      /[\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(
        rawCluster
      );
    const decomposed = isHangulOrKana
      ? rawCluster.normalize('NFC')
      : rawCluster.normalize('NFKD');
    let folded = '';
    for (const unit of decomposed) {
      if (DEFAULT_IGNORABLE_RE.test(unit)) continue;
      if (!isHangulOrKana && MARK_RE.test(unit)) continue;
      folded += foldCharToSkeleton(unit, preserveCase);
    }

    if (folded.length === 0) continue;

    if (rtlStart !== null) {
      rtlBuffer += folded;
    } else if (cp !== 0x0a && cp !== 0x0d) {
      lineVisualParts.push(folded);
    }

    const foldedCodePoints = Array.from(folded).length;
    const expanded = foldedCodePoints > 1;
    // Emit one NormalizedCharMeta per UTF-16 code unit so `chars[utf16Idx]`
    // stays 1-to-1 with JS string indices even when astral chars (e.g. emoji) appear.
    for (let unitIdx = 0; unitIdx < folded.length; unitIdx += 1) {
      normParts.push(folded.charAt(unitIdx));
      chars.push({
        clusterId,
        expanded,
        hasLatinOrDigit,
        hasNonLatin,
        rawEnd: clusterEnd,
        rawStart: startOffset,
      });
    }
    clusterId += 1;
  }

  flushVisualLine(raw.length, raw.length);

  return {
    bidiReversedSegments,
    chars,
    normalized: normParts.join(''),
    raw,
    voidOffsets,
  };
}

export function normalizePhraseSimple(
  raw: string,
  caseSensitive = false
): string {
  const mapped = normalizeTextWithOffsetMap(raw, {
    preserveCase: caseSensitive,
  });
  return mapped.normalized.replace(/\s+/g, ' ').trim();
}
