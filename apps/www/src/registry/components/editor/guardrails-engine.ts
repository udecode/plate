/**
 * Zero-import, evasion-resistant compliance guardrails and style-lint engine.
 *
 * Pure TypeScript, linear-time, and runtime-agnostic (browser, Worker, Node).
 */

export type GuardrailSeverity = 'error' | 'info' | 'warning';

export type GuardrailCategory = 'claim' | 'dlp' | 'style' | 'terminology';

export type GuardrailEnforcement = 'advisory' | 'block-commit' | 'block-export';

export type GuardrailScope = 'all' | 'code' | 'prose';

export type GuardrailDlpDetector =
  | 'api-token'
  | 'aws-key'
  | 'credit-card'
  | 'email'
  | 'iban'
  | 'private-key'
  | 'ssn';

export type GuardrailFix = Readonly<{
  label?: string;
  text: string;
}>;

export type GuardrailBaseRule = Readonly<{
  category?: GuardrailCategory;
  dismissable?: boolean;
  enforcement?: GuardrailEnforcement;
  id: string;
  message: string;
  scope?: GuardrailScope;
  severity: GuardrailSeverity;
}>;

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

export type GuardrailDlpRule = GuardrailBaseRule &
  Readonly<{
    contextWindowChars?: number;
    detector: GuardrailDlpDetector;
    kind: 'dlp';
    redactionText?: string;
    requireContext?: readonly string[];
  }>;

export type GuardrailRule =
  | GuardrailBannedClaimRule
  | GuardrailDlpRule
  | GuardrailTermRule;

export type GuardrailRulepack = Readonly<{
  id: string;
  name?: string;
  rules: readonly GuardrailRule[];
  version: string;
}>;

export type NormalizedCharMeta = Readonly<{
  clusterId: number;
  expanded: boolean;
  hasLatinOrDigit: boolean;
  hasNonLatin: boolean;
  rawEnd: number;
  rawStart: number;
}>;

export type BidiReversedSegment = Readonly<{
  normalized: string;
  rawEnd: number;
  rawStart: number;
}>;

export type NormalizedTextMap = Readonly<{
  bidiReversedSegments: readonly BidiReversedSegment[];
  chars: readonly NormalizedCharMeta[];
  normalized: string;
  raw: string;
  voidOffsets: readonly number[];
}>;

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

export type GuardrailDocumentInput = Readonly<{
  children: readonly unknown[];
  meta?: Readonly<Record<string, unknown>>;
  records?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  roots?: Readonly<Record<string, readonly unknown[]>>;
}>;

export type GuardrailDocumentReport = Readonly<{
  advisoryFindings: readonly GuardrailDocumentViolation[];
  blockingCommitViolations: readonly GuardrailDocumentViolation[];
  blockingExportViolations: readonly GuardrailDocumentViolation[];
  countsByCategory: Readonly<Record<GuardrailCategory, number>>;
  ok: boolean;
  satisfiedDocumentDisclosures: readonly string[];
  violations: readonly GuardrailDocumentViolation[];
}>;

export type EvaluateGuardrailTextOptions = Readonly<{
  isCodeBlock?: boolean;
  satisfiedDocumentDisclosures?: ReadonlySet<string>;
}>;

export type EvaluateGuardrailNodesOptions = Readonly<{
  additionalProps?: readonly string[];
  codeBlockTypes?: ReadonlySet<string>;
  inlineVoidTypes?: ReadonlySet<string>;
  root?: string;
  satisfiedDocumentDisclosures?: ReadonlySet<string>;
}>;

export type EvaluateGuardrailDocumentOptions = Readonly<{
  additionalProps?: readonly string[];
  codeBlockTypes?: ReadonlySet<string>;
  inlineVoidTypes?: ReadonlySet<string>;
  scanRecords?: boolean;
}>;

type CompiledPhrase = Readonly<{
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

type CompiledBannedClaimRule = CompiledRuleBase &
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

export type CompiledGuardrailRule =
  | CompiledBannedClaimRule
  | CompiledDlpRule
  | CompiledTermRule;

export type CompiledGuardrailRulepack = Readonly<{
  canonicalRulepackJson: string;
  documentDisclosureRuleIds: readonly string[];
  id: string;
  name?: string;
  nonDismissableRuleIds: ReadonlySet<string>;
  rules: readonly CompiledGuardrailRule[];
  version: string;
}>;

const MAX_RULES = 256;
const MAX_PHRASES_PER_RULE = 128;
const MAX_PHRASE_LENGTH = 256;
const MAX_DOCUMENT_DEPTH = 48;

const DEFAULT_CODE_BLOCK_TYPES = new Set([
  'code_block',
  'codeBlock',
  'code_line',
  'codeLine',
]);

const DEFAULT_INLINE_VOID_TYPES = new Set([
  'date',
  'footnote',
  'footnote_reference',
  'inline_equation',
  'mention',
  'reference',
]);

const DEFAULT_METADATA_STRING_PROPS = new Set([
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

const VALID_DETECTORS = new Set<GuardrailDlpDetector>([
  'api-token',
  'aws-key',
  'credit-card',
  'email',
  'iban',
  'private-key',
  'ssn',
]);

const VALID_SEVERITIES = new Set<GuardrailSeverity>([
  'error',
  'info',
  'warning',
]);

const VALID_ENFORCEMENTS = new Set<GuardrailEnforcement>([
  'advisory',
  'block-commit',
  'block-export',
]);

const VALID_SCOPES = new Set<GuardrailScope>(['all', 'code', 'prose']);

const SEVERITY_RANK: Readonly<Record<GuardrailSeverity, number>> = {
  error: 3,
  info: 1,
  warning: 2,
};

const DEFAULT_IGNORABLE_RE = /\p{Default_Ignorable_Code_Point}/u;
const MARK_RE = /\p{Mark}/u;
const NON_ASCII_SPACE_RE = /[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/;
const LATIN_OR_DIGIT_RE = /[A-Za-z0-9]/;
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

const IBAN_COUNTRY_LENGTHS: Readonly<Record<string, number>> = {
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

function isWordChar(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95
  );
}

function isDigitChar(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return code >= 48 && code <= 57;
}

function isAsciiAlphaNum(ch: string | undefined): boolean {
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

function normalizePhraseSimple(raw: string, caseSensitive = false): string {
  const mapped = normalizeTextWithOffsetMap(raw, {
    preserveCase: caseSensitive,
  });
  return mapped.normalized.replace(/\s+/g, ' ').trim();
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

function crossesVoidNormalized(
  voidOffsets: readonly number[],
  start: number,
  end: number
): boolean {
  for (const offset of voidOffsets) {
    if (offset >= start && offset < end) return true;
  }
  return false;
}

function isClusterBoundarySafe(
  chars: readonly NormalizedCharMeta[],
  normStart: number,
  normEnd: number
): boolean {
  if (normStart < 0 || normEnd > chars.length || normStart >= normEnd) {
    return false;
  }
  const first = chars[normStart];
  const last = chars[normEnd - 1];
  if (normStart > 0 && chars[normStart - 1].clusterId === first.clusterId) {
    return false;
  }
  if (normEnd < chars.length && chars[normEnd].clusterId === last.clusterId) {
    return false;
  }
  return true;
}

function isPureNonLatinToken(
  chars: readonly NormalizedCharMeta[],
  normStart: number,
  normEnd: number
): boolean {
  let sawNonLatin = false;
  for (let idx = normStart; idx < normEnd; idx += 1) {
    const meta = chars[idx];
    if (meta.hasLatinOrDigit) return false;
    if (meta.hasNonLatin) sawNonLatin = true;
  }
  return sawNonLatin;
}

function normalizeFixes(
  fixes?: ReadonlyArray<GuardrailFix | string>,
  replacement?: string
): readonly GuardrailFix[] {
  const rawFixes: Array<GuardrailFix | string> = [];
  if (fixes && fixes.length > 0) {
    rawFixes.push(...fixes);
  } else if (replacement !== undefined) {
    rawFixes.push({
      label:
        replacement.trim() === '' ? 'Remove' : `Replace with "${replacement}"`,
      text: replacement,
    });
  }

  return rawFixes.map((fix) =>
    typeof fix === 'string'
      ? { text: fix }
      : fix.label === undefined
        ? { text: fix.text }
        : { label: fix.label, text: fix.text }
  );
}

function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${canonicalizeJson(record[key])}`)
    .join(',')}}`;
}

/**
 * Validate and compile a declarative `GuardrailRulepack` into a deterministic,
 * ReDoS-immune runtime structure with canonical JSON for SHA-256 pinning.
 */
export function compileGuardrailRulepack(
  pack: GuardrailRulepack
): CompiledGuardrailRulepack {
  if (!pack || typeof pack !== 'object') {
    throw new TypeError('GuardrailRulepack must be an object.');
  }
  const id = typeof pack.id === 'string' ? pack.id.trim() : '';
  const version = typeof pack.version === 'string' ? pack.version.trim() : '';
  if (!id) {
    throw new RangeError('GuardrailRulepack.id must be a non-empty string.');
  }
  if (!version) {
    throw new RangeError(
      'GuardrailRulepack.version must be a non-empty string.'
    );
  }
  if (!Array.isArray(pack.rules)) {
    throw new TypeError('GuardrailRulepack.rules must be an array.');
  }
  if (pack.rules.length > MAX_RULES) {
    throw new RangeError(
      `GuardrailRulepack exceeds maximum of ${MAX_RULES} rules.`
    );
  }

  const seenIds = new Set<string>();
  const compiledRules: CompiledGuardrailRule[] = [];
  const nonDismissableRuleIds = new Set<string>();
  const documentDisclosureRuleIds: string[] = [];

  for (const rule of pack.rules) {
    if (!rule || typeof rule !== 'object') {
      throw new TypeError('GuardrailRule must be an object.');
    }
    const ruleId = typeof rule.id === 'string' ? rule.id.trim() : '';
    if (!ruleId || ruleId.length > 128) {
      throw new RangeError('GuardrailRule.id must be 1..128 characters.');
    }
    if (seenIds.has(ruleId)) {
      throw new RangeError(`Duplicate GuardrailRule.id "${ruleId}".`);
    }
    seenIds.add(ruleId);

    if (!VALID_SEVERITIES.has(rule.severity)) {
      throw new RangeError(`Invalid GuardrailRule.severity on "${ruleId}".`);
    }
    const enforcement: GuardrailEnforcement = rule.enforcement ?? 'advisory';
    if (!VALID_ENFORCEMENTS.has(enforcement)) {
      throw new RangeError(`Invalid GuardrailRule.enforcement on "${ruleId}".`);
    }
    const message = typeof rule.message === 'string' ? rule.message.trim() : '';
    if (!message) {
      throw new RangeError(`GuardrailRule "${ruleId}" requires a message.`);
    }

    const dismissable =
      rule.dismissable !== undefined
        ? Boolean(rule.dismissable)
        : enforcement === 'advisory';

    if (!dismissable) {
      nonDismissableRuleIds.add(ruleId);
    }

    if (rule.kind === 'term') {
      const scope: GuardrailScope = rule.scope ?? 'prose';
      if (!VALID_SCOPES.has(scope)) {
        throw new RangeError(`Invalid scope on "${ruleId}".`);
      }
      if (!Array.isArray(rule.terms) || rule.terms.length === 0) {
        throw new RangeError(
          `GuardrailTermRule "${ruleId}" must define at least one term.`
        );
      }
      if (rule.terms.length > MAX_PHRASES_PER_RULE) {
        throw new RangeError(
          `GuardrailTermRule "${ruleId}" exceeds ${MAX_PHRASES_PER_RULE} terms.`
        );
      }
      const caseSensitive = Boolean(rule.caseSensitive);
      const terms: CompiledPhrase[] = [];
      for (const term of rule.terms) {
        if (
          typeof term !== 'string' ||
          term.trim().length === 0 ||
          term.length > MAX_PHRASE_LENGTH
        ) {
          throw new RangeError(
            `Invalid term in GuardrailTermRule "${ruleId}".`
          );
        }
        const normalized = normalizePhraseSimple(term, caseSensitive);
        if (!normalized) continue;
        terms.push({ normalized, raw: term });
      }
      if (terms.length === 0) {
        throw new RangeError(
          `GuardrailTermRule "${ruleId}" has no searchable terms after normalization.`
        );
      }
      const rawExceptions: readonly string[] = rule.exceptions ?? [];
      const exceptions = rawExceptions
        .map((exc) => normalizePhraseSimple(exc, false))
        .filter((exc) => exc.length > 0);
      compiledRules.push({
        caseSensitive,
        category: rule.category ?? 'terminology',
        dismissable,
        enforcement,
        exceptions,
        fixes: normalizeFixes(rule.fixes, rule.replacement),
        id: ruleId,
        kind: 'term',
        message,
        scope,
        severity: rule.severity,
        terms,
        wholeWord: rule.wholeWord !== false,
      });
      continue;
    }

    if (rule.kind === 'banned-claim') {
      const scope: GuardrailScope = rule.scope ?? 'prose';
      if (!VALID_SCOPES.has(scope)) {
        throw new RangeError(`Invalid scope on "${ruleId}".`);
      }
      if (!Array.isArray(rule.phrases) || rule.phrases.length === 0) {
        throw new RangeError(
          `GuardrailBannedClaimRule "${ruleId}" must define at least one phrase.`
        );
      }
      if (rule.phrases.length > MAX_PHRASES_PER_RULE) {
        throw new RangeError(
          `GuardrailBannedClaimRule "${ruleId}" exceeds ${MAX_PHRASES_PER_RULE} phrases.`
        );
      }
      const phrases: CompiledPhrase[] = [];
      for (const phrase of rule.phrases) {
        if (
          typeof phrase !== 'string' ||
          phrase.trim().length === 0 ||
          phrase.length > MAX_PHRASE_LENGTH
        ) {
          throw new RangeError(
            `Invalid phrase in GuardrailBannedClaimRule "${ruleId}".`
          );
        }
        const normalized = normalizePhraseSimple(phrase, false);
        if (!normalized) continue;
        phrases.push({ normalized, raw: phrase });
      }
      if (phrases.length === 0) {
        throw new RangeError(
          `GuardrailBannedClaimRule "${ruleId}" has no searchable phrases.`
        );
      }
      const rawDisclosures: readonly string[] = rule.requireDisclosure ?? [];
      const disclosures = rawDisclosures
        .map((item) => normalizePhraseSimple(item, false))
        .filter((item) => item.length > 0);
      const disclosureScope = rule.disclosureScope ?? 'document';
      if (disclosures.length > 0 && disclosureScope === 'document') {
        documentDisclosureRuleIds.push(ruleId);
      }
      const rawExceptions: readonly string[] = rule.exceptions ?? [];
      const exceptions = rawExceptions
        .map((exc) => normalizePhraseSimple(exc, false))
        .filter((exc) => exc.length > 0);

      compiledRules.push({
        category: rule.category ?? 'claim',
        disclosureScope,
        disclosures,
        dismissable,
        enforcement,
        exceptions,
        fixes: normalizeFixes(rule.fixes, rule.replacement),
        id: ruleId,
        kind: 'banned-claim',
        message,
        phrases,
        scope,
        severity: rule.severity,
      });
      continue;
    }

    if (rule.kind === 'dlp') {
      const scope: GuardrailScope = rule.scope ?? 'all';
      if (!VALID_SCOPES.has(scope)) {
        throw new RangeError(`Invalid scope on "${ruleId}".`);
      }
      if (!VALID_DETECTORS.has(rule.detector)) {
        throw new RangeError(
          `Unknown DLP detector "${String(rule.detector)}" on "${ruleId}".`
        );
      }
      const rawRequireContext: readonly string[] = rule.requireContext ?? [];
      const requireContext = rawRequireContext
        .map((word) => normalizePhraseSimple(word, false))
        .filter((word) => word.length > 0);
      const contextWindowChars =
        typeof rule.contextWindowChars === 'number' &&
        Number.isFinite(rule.contextWindowChars) &&
        rule.contextWindowChars > 0
          ? Math.min(512, Math.floor(rule.contextWindowChars))
          : 80;

      compiledRules.push({
        category: rule.category ?? 'dlp',
        contextWindowChars,
        detector: rule.detector,
        dismissable,
        enforcement,
        id: ruleId,
        kind: 'dlp',
        message,
        redactionText: rule.redactionText ?? '[REDACTED]',
        requireContext,
        scope,
        severity: rule.severity,
      });
      continue;
    }

    throw new RangeError(`Unknown GuardrailRule kind on "${ruleId}".`);
  }

  const canonicalRulepackJson = canonicalizeJson({
    id,
    name: pack.name,
    rules: compiledRules,
    version,
  });

  return {
    canonicalRulepackJson,
    documentDisclosureRuleIds,
    id,
    ...(pack.name !== undefined ? { name: pack.name } : {}),
    nonDismissableRuleIds,
    rules: compiledRules,
    version,
  };
}

function luhnValid(digits: string): boolean {
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = digits.charCodeAt(i) - 48;
    if (digit < 0 || digit > 9) return false;
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

function validCardIinAndLength(digits: string): boolean {
  const len = digits.length;
  if (len < 13 || len > 19) return false;
  // Reject all-identical digits (e.g. 0000000000000000).
  if (/^(\d)\1+$/.test(digits)) return false;
  if (digits.startsWith('4')) return len === 13 || len === 16 || len === 19;
  const p2 = Number(digits.slice(0, 2));
  const p4 = Number(digits.slice(0, 4));
  const p3 = Number(digits.slice(0, 3));
  if ((p2 >= 51 && p2 <= 55) || (p4 >= 2221 && p4 <= 2720)) return len === 16;
  if (p2 === 34 || p2 === 37) return len === 15;
  if (p4 === 6011 || p2 === 65 || (p3 >= 644 && p3 <= 649)) {
    return len === 16 || len === 19;
  }
  if (p4 >= 3528 && p4 <= 3589) return len >= 16 && len <= 19;
  if ((p3 >= 300 && p3 <= 305) || p2 === 36 || p2 === 38 || p2 === 39) {
    return len >= 14 && len <= 19;
  }
  return false;
}

function ibanMod97Valid(alnumUpper: string): boolean {
  const country = alnumUpper.slice(0, 2);
  const expectedLen = IBAN_COUNTRY_LENGTHS[country];
  if (expectedLen === undefined || alnumUpper.length !== expectedLen) {
    return false;
  }
  const rearranged = alnumUpper.slice(4) + alnumUpper.slice(0, 4);
  let remainder = 0;
  for (let i = 0; i < rearranged.length; i += 1) {
    const code = rearranged.charCodeAt(i);
    if (code >= 48 && code <= 57) {
      remainder = (remainder * 10 + (code - 48)) % 97;
    } else if (code >= 65 && code <= 90) {
      const value = code - 55;
      remainder = (remainder * 100 + value) % 97;
    } else {
      return false;
    }
  }
  return remainder === 1;
}

type SpanHit = Readonly<{
  end: number;
  start: number;
}>;

/**
 * Linear-time phrase matcher where spaces in `phrase` match 1+ spaces/tabs/newlines
 * in `haystack`, avoiding regex backtracking.
 */
function findPhraseSpans(
  haystack: string,
  phrase: string,
  wholeWord: boolean
): SpanHit[] {
  const tokens = phrase.split(' ').filter((token) => token.length > 0);
  if (tokens.length === 0) return [];

  const first = tokens[0];
  const hits: SpanHit[] = [];
  let cursor = 0;

  while (cursor <= haystack.length - first.length) {
    const idx = haystack.indexOf(first, cursor);
    if (idx === -1) break;

    if (wholeWord && idx > 0 && isWordChar(haystack[idx - 1])) {
      cursor = idx + 1;
      continue;
    }

    let pos = idx + first.length;
    let matched = true;

    for (let t = 1; t < tokens.length; t += 1) {
      const wsStart = pos;
      while (
        pos < haystack.length &&
        (haystack[pos] === ' ' ||
          haystack[pos] === '\t' ||
          haystack[pos] === '\n' ||
          haystack[pos] === '\r')
      ) {
        pos += 1;
      }
      if (pos === wsStart) {
        matched = false;
        break;
      }
      const token = tokens[t];
      if (!haystack.startsWith(token, pos)) {
        matched = false;
        break;
      }
      pos += token.length;
    }

    if (
      matched &&
      (!wholeWord || pos >= haystack.length || !isWordChar(haystack[pos]))
    ) {
      hits.push({ end: pos, start: idx });
      cursor = Math.max(idx + 1, pos);
      continue;
    }
    cursor = idx + 1;
  }

  return hits;
}

function hasContextWord(
  haystack: string,
  start: number,
  end: number,
  words: readonly string[],
  windowChars: number
): boolean {
  if (words.length === 0) return true;
  const sliceStart = Math.max(0, start - windowChars);
  const sliceEnd = Math.min(haystack.length, end + windowChars);
  const windowSlice = haystack.slice(sliceStart, sliceEnd);
  return words.some(
    (word) => findPhraseSpans(windowSlice, word, true).length > 0
  );
}

function detectDlpSpans(
  detector: GuardrailDlpDetector,
  text: string,
  requireContext: readonly string[],
  contextWindowChars: number
): SpanHit[] {
  const hits: SpanHit[] = [];

  if (detector === 'credit-card') {
    let i = 0;
    while (i < text.length) {
      if (!isDigitChar(text[i]) || (i > 0 && isAsciiAlphaNum(text[i - 1]))) {
        i += 1;
        continue;
      }
      // Advance past only the first digit group on failure so adjacent numbers
      // (e.g. `1. <card>`, `Order 123 <card>`, `<card> 12/28`) never hide a card.
      let firstGroupEnd = i;
      while (firstGroupEnd < text.length && isDigitChar(text[firstGroupEnd])) {
        firstGroupEnd += 1;
      }
      let end = i;
      let digits = '';
      const candidates: Array<{ digits: string; end: number }> = [];
      while (end < text.length && digits.length < 19) {
        if (!isDigitChar(text[end])) break;
        while (
          end < text.length &&
          isDigitChar(text[end]) &&
          digits.length <= 20
        ) {
          digits += text[end];
          end += 1;
        }
        if (
          digits.length >= 13 &&
          digits.length <= 19 &&
          !isAsciiAlphaNum(text[end])
        ) {
          candidates.push({ digits, end });
        }
        if (digits.length >= 19 || end >= text.length) break;
        const ch = text[end];
        if (ch === '-' || ch === ' ' || ch === '.') {
          let sepEnd = end;
          while (
            sepEnd < text.length &&
            sepEnd - end < 2 &&
            (text[sepEnd] === '-' ||
              text[sepEnd] === ' ' ||
              text[sepEnd] === '.')
          ) {
            sepEnd += 1;
          }
          if (sepEnd < text.length && isDigitChar(text[sepEnd])) {
            end = sepEnd;
            continue;
          }
        }
        break;
      }
      let matchedEnd = -1;
      for (let c = candidates.length - 1; c >= 0; c -= 1) {
        const cand = candidates[c];
        if (
          validCardIinAndLength(cand.digits) &&
          luhnValid(cand.digits) &&
          hasContextWord(text, i, cand.end, requireContext, contextWindowChars)
        ) {
          matchedEnd = cand.end;
          break;
        }
      }
      if (matchedEnd > i) {
        hits.push({ end: matchedEnd, start: i });
        i = matchedEnd;
        continue;
      }
      i = firstGroupEnd;
    }
    return hits;
  }

  if (detector === 'ssn') {
    const ssnRe = /\b(\d{3})[-.\s]{1,2}(\d{2})[-.\s]{1,2}(\d{4})\b/g;
    for (const match of text.matchAll(ssnRe)) {
      const idx = match.index ?? -1;
      if (idx < 0) continue;
      const area = Number(match[1]);
      const group = Number(match[2]);
      const serial = Number(match[3]);
      if (
        area === 0 ||
        area === 666 ||
        area >= 900 ||
        group === 0 ||
        serial === 0
      ) {
        continue;
      }
      const end = idx + match[0].length;
      if (hasContextWord(text, idx, end, requireContext, contextWindowChars)) {
        hits.push({ end, start: idx });
      }
    }
    // Contiguous 9-digit SSN requires explicit context words (or default SSN labels).
    const bareSsnContext =
      requireContext.length > 0 ? requireContext : ['ssn', 'social security'];
    const bareRe = /\b(\d{9})\b/g;
    for (const match of text.matchAll(bareRe)) {
      const idx = match.index ?? -1;
      if (idx < 0) continue;
      const digits = match[1];
      const area = Number(digits.slice(0, 3));
      const group = Number(digits.slice(3, 5));
      const serial = Number(digits.slice(5, 9));
      if (
        area === 0 ||
        area === 666 ||
        area >= 900 ||
        group === 0 ||
        serial === 0
      ) {
        continue;
      }
      const end = idx + 9;
      if (hasContextWord(text, idx, end, bareSsnContext, contextWindowChars)) {
        hits.push({ end, start: idx });
      }
    }
    return hits;
  }

  if (detector === 'iban') {
    // Scan lowercase `text` directly (never `text.toUpperCase()`, which expands `ß` -> `SS`)
    // and consume exact country-length alphanumeric characters so trailing words are not swallowed.
    const startRe = /\b([a-z]{2})(\d{2})/g;
    for (const match of text.matchAll(startRe)) {
      const idx = match.index ?? -1;
      if (idx < 0) continue;
      const country = match[1].toUpperCase();
      const expectedLen = IBAN_COUNTRY_LENGTHS[country];
      if (expectedLen === undefined) continue;
      let cursor = idx;
      let compact = '';
      let lastPos = idx;
      while (cursor < text.length && compact.length < expectedLen) {
        const ch = text[cursor];
        if (isAsciiAlphaNum(ch)) {
          compact += ch.toUpperCase();
          lastPos = cursor + 1;
          cursor += 1;
          continue;
        }
        if (
          (ch === ' ' || ch === '-') &&
          cursor + 1 < text.length &&
          isAsciiAlphaNum(text[cursor + 1])
        ) {
          cursor += 1;
          continue;
        }
        break;
      }
      if (
        compact.length === expectedLen &&
        !isAsciiAlphaNum(text[lastPos]) &&
        ibanMod97Valid(compact) &&
        hasContextWord(text, idx, lastPos, requireContext, contextWindowChars)
      ) {
        hits.push({ end: lastPos, start: idx });
      }
    }
    return hits;
  }

  if (detector === 'aws-key') {
    const awsRe = /\b(?:akia|asia|aida|aroa)[a-z0-9]{16}\b/g;
    for (const match of text.matchAll(awsRe)) {
      const idx = match.index ?? -1;
      if (idx < 0) continue;
      const end = idx + match[0].length;
      if (hasContextWord(text, idx, end, requireContext, contextWindowChars)) {
        hits.push({ end, start: idx });
      }
    }
    return hits;
  }

  if (detector === 'private-key') {
    const keyRe = /-----begin [a-z0-9 -]{0,32}private key-----/g;
    for (const match of text.matchAll(keyRe)) {
      const idx = match.index ?? -1;
      if (idx < 0) continue;
      let end = idx + match[0].length;
      // Bound scan before any subsequent BEGIN marker so an unclosed key never
      // swallows intervening prose through a second key's END marker.
      const maxSlice = text.slice(end, Math.min(text.length, end + 8192));
      const nextBeginIdx = maxSlice.indexOf('-----begin ');
      const boundedSlice =
        nextBeginIdx !== -1 ? maxSlice.slice(0, nextBeginIdx) : maxSlice;
      const endMatch = boundedSlice.match(
        /-----end [a-z0-9 -]{0,32}private key-----/
      );
      if (endMatch && endMatch.index !== undefined) {
        end = end + endMatch.index + endMatch[0].length;
      } else {
        // Unclosed/truncated PEM block: extend through contiguous base64/header lines.
        let cursor = 0;
        while (cursor < boundedSlice.length) {
          const nlIdx = boundedSlice.indexOf('\n', cursor);
          const lineEnd = nlIdx !== -1 ? nlIdx : boundedSlice.length;
          const line = boundedSlice.slice(cursor, lineEnd).trim();
          if (line.length === 0) {
            if (cursor === 0 && nlIdx !== -1) {
              cursor = nlIdx + 1;
              continue;
            }
            break;
          }
          const isPemHeader = /^(?:proc-type|dek-info):/i.test(line);
          const isBase64Body =
            line.length >= 16 && /^[a-z0-9+/=]+$/i.test(line);
          if (!isPemHeader && !isBase64Body) break;
          end = idx + match[0].length + lineEnd;
          if (nlIdx === -1) break;
          cursor = nlIdx + 1;
        }
      }
      if (hasContextWord(text, idx, end, requireContext, contextWindowChars)) {
        hits.push({ end, start: idx });
      }
    }
    return hits;
  }

  if (detector === 'api-token') {
    const tokenRe =
      /\b(?:sk_live_[a-z0-9]{16,128}|sk_test_[a-z0-9]{16,128}|sk-proj-[a-z0-9_-]{20,160}|sk-ant-[a-z0-9_-]{20,160}|ghp_[a-z0-9]{30,80}|gho_[a-z0-9]{30,80}|ghu_[a-z0-9]{30,80}|ghs_[a-z0-9]{30,80}|github_pat_[a-z0-9_]{24,120}|xox[bp]-[a-z0-9-]{16,120}|aiza[a-z0-9_-]{35})\b/g;
    for (const match of text.matchAll(tokenRe)) {
      const idx = match.index ?? -1;
      if (idx < 0) continue;
      const end = idx + match[0].length;
      if (hasContextWord(text, idx, end, requireContext, contextWindowChars)) {
        hits.push({ end, start: idx });
      }
    }
    return hits;
  }

  if (detector === 'email') {
    const emailRe =
      /\b[a-z0-9._%+-]{1,64}@[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63}){1,6}\b/g;
    for (const match of text.matchAll(emailRe)) {
      const idx = match.index ?? -1;
      if (idx < 0) continue;
      const end = idx + match[0].length;
      if (hasContextWord(text, idx, end, requireContext, contextWindowChars)) {
        hits.push({ end, start: idx });
      }
    }
    return hits;
  }

  return hits;
}

function ruleMatchesScope(
  scope: GuardrailScope,
  isCodeBlock: boolean
): boolean {
  if (scope === 'all') return true;
  if (scope === 'code') return isCodeBlock;
  return !isCodeBlock;
}

function matchesAnyException(
  normalizedText: string,
  start: number,
  end: number,
  exceptions: readonly string[]
): boolean {
  if (exceptions.length === 0) return false;
  const matched = normalizedText.slice(start, end);
  for (const exc of exceptions) {
    if (matched === exc) return true;
    const searchStart = Math.max(0, start - exc.length);
    const searchEnd = Math.min(normalizedText.length, end + exc.length);
    const windowSlice = normalizedText.slice(searchStart, searchEnd);
    let pos = windowSlice.indexOf(exc);
    while (pos !== -1) {
      const absStart = searchStart + pos;
      const absEnd = absStart + exc.length;
      if (absStart <= start && absEnd >= end) return true;
      pos = windowSlice.indexOf(exc, pos + 1);
    }
  }
  return false;
}

/**
 * Check whether any of a rule's required disclosure phrases appear in the
 * normalized text.
 */
export function hasDisclosureInText(
  normalizedText: string,
  disclosures: readonly string[]
): boolean {
  for (const disclosure of disclosures) {
    if (findPhraseSpans(normalizedText, disclosure, false).length > 0) {
      return true;
    }
  }
  return false;
}

/**
 * Evaluate a single text block against a compiled `GuardrailRulepack`.
 */
export function evaluateGuardrailText(
  compiled: CompiledGuardrailRulepack,
  rawText: string,
  options?: EvaluateGuardrailTextOptions
): readonly GuardrailMatch[] {
  if (!rawText) return [];

  const isCodeBlock = Boolean(options?.isCodeBlock);
  const satisfiedDocs = options?.satisfiedDocumentDisclosures;
  const map = normalizeTextWithOffsetMap(rawText);
  const { bidiReversedSegments, chars, normalized, voidOffsets } = map;

  const results: GuardrailMatch[] = [];
  const seenKey = new Set<string>();

  const pushMatch = (
    rule: CompiledGuardrailRule,
    rawStart: number,
    rawEnd: number,
    normalizedText: string,
    fixSafe: boolean,
    fixes: readonly GuardrailFix[]
  ) => {
    if (rawStart < 0 || rawEnd <= rawStart || rawEnd > rawText.length) return;
    const dedupeKey = `${rule.id}:${rawStart}:${rawEnd}`;
    if (seenKey.has(dedupeKey)) return;
    if (
      !fixSafe &&
      fixes.length === 0 &&
      results.some(
        (existing) =>
          existing.ruleId === rule.id &&
          existing.normalizedText === normalizedText &&
          existing.start < rawEnd &&
          rawStart < existing.end
      )
    ) {
      return;
    }
    seenKey.add(dedupeKey);

    results.push({
      category: rule.category,
      dismissable: rule.dismissable,
      end: rawEnd,
      enforcement: rule.enforcement,
      fixSafe,
      fixes: fixSafe ? fixes : [],
      matchedText: rawText.slice(rawStart, rawEnd),
      message: rule.message,
      normalizedText,
      ruleId: rule.id,
      severity: rule.severity,
      start: rawStart,
    });
  };

  let casePreservingMap: NormalizedTextMap | null = null;
  const getCasePreservingMap = (): NormalizedTextMap => {
    if (!casePreservingMap) {
      casePreservingMap = normalizeTextWithOffsetMap(rawText, {
        preserveCase: true,
      });
    }
    return casePreservingMap;
  };

  for (const rule of compiled.rules) {
    if (!ruleMatchesScope(rule.scope, isCodeBlock)) continue;

    if (rule.kind === 'term') {
      const activeMap = rule.caseSensitive ? getCasePreservingMap() : map;
      const activeNorm = activeMap.normalized;
      const activeChars = activeMap.chars;
      const activeVoids = activeMap.voidOffsets;

      for (const term of rule.terms) {
        const needle = rule.caseSensitive
          ? normalizePhraseSimple(term.raw, true)
          : term.normalized;
        const termUsesLatin = LATIN_OR_DIGIT_RE.test(
          term.raw.normalize('NFKD')
        );

        for (const hit of findPhraseSpans(activeNorm, needle, rule.wholeWord)) {
          if (crossesVoidNormalized(activeVoids, hit.start, hit.end)) continue;
          if (
            matchesAnyException(
              activeNorm.toLowerCase(),
              hit.start,
              hit.end,
              rule.exceptions
            )
          ) {
            continue;
          }
          // Prevent pure non-Latin prose (e.g. Russian "сор") from spamming advisory
          // Latin style rules, while keeping blocking rules strict against full
          // homoglyph substitution and keeping explicit non-Latin rules active.
          if (
            rule.wholeWord &&
            rule.enforcement === 'advisory' &&
            termUsesLatin &&
            isPureNonLatinToken(activeChars, hit.start, hit.end)
          ) {
            continue;
          }
          const { rawStart } = activeChars[hit.start];
          const { rawEnd } = activeChars[hit.end - 1];
          const fixSafe = isClusterBoundarySafe(
            activeChars,
            hit.start,
            hit.end
          );
          pushMatch(
            rule,
            rawStart,
            rawEnd,
            activeNorm.slice(hit.start, hit.end),
            fixSafe,
            rule.fixes
          );
        }

        // Also scan visual-reversed bidi override spans for non-advisory terms.
        if (rule.enforcement !== 'advisory') {
          for (const seg of activeMap.bidiReversedSegments) {
            for (const hit of findPhraseSpans(
              seg.normalized,
              needle,
              rule.wholeWord
            )) {
              if (
                matchesAnyException(
                  seg.normalized.toLowerCase(),
                  hit.start,
                  hit.end,
                  rule.exceptions
                )
              ) {
                continue;
              }
              pushMatch(
                rule,
                seg.rawStart,
                seg.rawEnd,
                seg.normalized.slice(hit.start, hit.end),
                false,
                []
              );
            }
          }
        }
      }
      continue;
    }

    if (rule.kind === 'banned-claim') {
      if (rule.disclosures.length > 0) {
        if (
          rule.disclosureScope === 'document' &&
          satisfiedDocs?.has(rule.id)
        ) {
          continue;
        }
        if (hasDisclosureInText(normalized, rule.disclosures)) {
          continue;
        }
      }

      for (const phrase of rule.phrases) {
        for (const hit of findPhraseSpans(
          normalized,
          phrase.normalized,
          true
        )) {
          if (crossesVoidNormalized(voidOffsets, hit.start, hit.end)) continue;
          if (
            matchesAnyException(normalized, hit.start, hit.end, rule.exceptions)
          ) {
            continue;
          }
          const { rawStart } = chars[hit.start];
          const { rawEnd } = chars[hit.end - 1];
          const fixSafe = isClusterBoundarySafe(chars, hit.start, hit.end);
          pushMatch(
            rule,
            rawStart,
            rawEnd,
            normalized.slice(hit.start, hit.end),
            fixSafe,
            rule.fixes
          );
        }

        for (const seg of bidiReversedSegments) {
          for (const hit of findPhraseSpans(
            seg.normalized,
            phrase.normalized,
            true
          )) {
            if (
              matchesAnyException(
                seg.normalized,
                hit.start,
                hit.end,
                rule.exceptions
              )
            ) {
              continue;
            }
            pushMatch(
              rule,
              seg.rawStart,
              seg.rawEnd,
              seg.normalized.slice(hit.start, hit.end),
              false,
              []
            );
          }
        }
      }
      continue;
    }

    if (rule.kind === 'dlp') {
      const fix: readonly GuardrailFix[] = [
        { label: `Redact (${rule.redactionText})`, text: rule.redactionText },
      ];
      for (const hit of detectDlpSpans(
        rule.detector,
        normalized,
        rule.requireContext,
        rule.contextWindowChars
      )) {
        if (crossesVoidNormalized(voidOffsets, hit.start, hit.end)) continue;
        const { rawStart } = chars[hit.start];
        const { rawEnd } = chars[hit.end - 1];
        const fixSafe = isClusterBoundarySafe(chars, hit.start, hit.end);
        pushMatch(
          rule,
          rawStart,
          rawEnd,
          normalized.slice(hit.start, hit.end),
          fixSafe,
          fix
        );
      }

      for (const seg of bidiReversedSegments) {
        for (const hit of detectDlpSpans(
          rule.detector,
          seg.normalized,
          rule.requireContext,
          rule.contextWindowChars
        )) {
          pushMatch(
            rule,
            seg.rawStart,
            seg.rawEnd,
            seg.normalized.slice(hit.start, hit.end),
            false,
            []
          );
        }
      }
    }
  }

  results.sort(
    (a, b) =>
      a.start - b.start ||
      a.end - b.end ||
      SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] ||
      a.ruleId.localeCompare(b.ruleId)
  );

  return results;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTextLeaf(
  node: unknown
): node is Record<string, unknown> & { text: string } {
  return isPlainRecord(node) && typeof node.text === 'string';
}

function isElementNode(
  node: unknown
): node is Record<string, unknown> & { children: readonly unknown[] } {
  return isPlainRecord(node) && Array.isArray(node.children);
}

const KNOWN_BLOCK_TYPES: ReadonlySet<string> = new Set([
  'audio',
  'blockquote',
  'callout',
  'code_block',
  'code_line',
  'codeBlock',
  'codeLine',
  'column',
  'column_group',
  'equation',
  'excalidraw',
  'file',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'image',
  'img',
  'li',
  'lic',
  'media_embed',
  'ol',
  'p',
  'paragraph',
  'slide',
  'table',
  'td',
  'th',
  'toc',
  'toggle',
  'tr',
  'ul',
  'video',
]);

const KNOWN_LEAF_BLOCK_TYPES: ReadonlySet<string> = new Set([
  'code_line',
  'codeLine',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'lic',
  'p',
  'paragraph',
]);

const KNOWN_INLINE_TYPES: ReadonlySet<string> = new Set([
  'a',
  'comment',
  'date',
  'emoji',
  'footnote',
  'footnote_reference',
  'inline',
  'inline_equation',
  'kbd',
  'link',
  'mark',
  'mention',
  'reference',
  'span',
  'suggestion',
]);

function hasDirectInlineContent(
  children: readonly unknown[],
  inlineVoidTypes: ReadonlySet<string>,
  parentType?: string
): boolean {
  let hasNonEmptyElement = false;
  let hasKnownBlockChild = false;
  let hasKnownInlineChild = false;

  for (const child of children) {
    if (isTextLeaf(child)) return true;
    if (isElementNode(child)) {
      hasNonEmptyElement = true;
      const type = typeof child.type === 'string' ? child.type : '';
      if (inlineVoidTypes.has(type)) return true;
      if (KNOWN_BLOCK_TYPES.has(type)) {
        hasKnownBlockChild = true;
      } else if (KNOWN_INLINE_TYPES.has(type)) {
        hasKnownInlineChild = true;
      }
    }
  }

  if (hasKnownInlineChild && !hasKnownBlockChild) {
    return true;
  }

  if (
    parentType !== undefined &&
    KNOWN_LEAF_BLOCK_TYPES.has(parentType) &&
    hasNonEmptyElement &&
    !hasKnownBlockChild
  ) {
    return true;
  }

  return false;
}

function projectElementText(
  children: readonly unknown[],
  inlineVoidTypes: ReadonlySet<string>,
  depth = 0
): string {
  if (depth > MAX_DOCUMENT_DEPTH) return '';
  const chunks: string[] = [];
  for (const child of children) {
    if (typeof child === 'string') {
      chunks.push(child);
      continue;
    }
    if (isTextLeaf(child)) {
      chunks.push(child.text);
      continue;
    }
    if (!isElementNode(child)) continue;
    const type = typeof child.type === 'string' ? child.type : '';
    if (inlineVoidTypes.has(type)) {
      chunks.push('\uFFFC');
      continue;
    }
    const inner = projectElementText(
      child.children,
      inlineVoidTypes,
      depth + 1
    );
    if (KNOWN_BLOCK_TYPES.has(type)) {
      chunks.push('\uFFFC', inner, '\uFFFC');
    } else {
      chunks.push(inner);
    }
  }
  return chunks.join('');
}

type ExtractedFragment = Readonly<{
  blockId?: string;
  blockIndex?: number;
  blockPath?: string;
  isCodeBlock: boolean;
  location: 'block' | 'caption' | 'metadata' | 'record';
  propName?: string;
  recordSet?: string;
  root: string;
  text: string;
}>;

function walkInlineMetadataProps(
  children: readonly unknown[],
  root: string,
  codeBlockTypes: ReadonlySet<string>,
  inlineVoidTypes: ReadonlySet<string>,
  metadataProps: ReadonlySet<string>,
  out: ExtractedFragment[],
  depth: number,
  blockId?: string,
  blockIndex?: number,
  locationOverride?: 'caption' | 'record',
  recordSet?: string,
  blockPath?: string
): void {
  if (depth > MAX_DOCUMENT_DEPTH) return;
  for (const child of children) {
    if (!isPlainRecord(child) || isTextLeaf(child)) continue;
    for (const [key, value] of Object.entries(child)) {
      if (key === 'children' || key === 'id' || key === 'type') continue;
      if (key === 'caption' && Array.isArray(value)) {
        collectNodeFragments(
          value,
          root,
          codeBlockTypes,
          inlineVoidTypes,
          metadataProps,
          out,
          depth + 1,
          'caption',
          recordSet,
          blockPath ? `${blockPath}:caption` : 'caption'
        );
        continue;
      }
      if (
        metadataProps.has(key) &&
        typeof value === 'string' &&
        value.length > 0
      ) {
        out.push({
          ...(blockId ? { blockId } : {}),
          ...(blockIndex !== undefined ? { blockIndex } : {}),
          ...(blockPath ? { blockPath } : {}),
          isCodeBlock: false,
          location: locationOverride ?? 'metadata',
          propName: key,
          ...(recordSet ? { recordSet } : {}),
          root,
          text: value,
        });
      }
    }
    if (Array.isArray(child.children)) {
      walkInlineMetadataProps(
        child.children,
        root,
        codeBlockTypes,
        inlineVoidTypes,
        metadataProps,
        out,
        depth + 1,
        blockId,
        blockIndex,
        locationOverride,
        recordSet,
        blockPath
      );
    }
  }
}

function collectNodeFragments(
  nodes: readonly unknown[],
  root: string,
  codeBlockTypes: ReadonlySet<string>,
  inlineVoidTypes: ReadonlySet<string>,
  metadataProps: ReadonlySet<string>,
  out: ExtractedFragment[],
  depth = 0,
  locationOverride?: 'caption' | 'record',
  recordSet?: string,
  pathPrefix = '',
  insideCodeBlock = false
): void {
  if (depth > MAX_DOCUMENT_DEPTH) return;

  // If the node array itself holds inline content (e.g., top-level inline leaves
  // in an AI draft fragment or rich-text comment slice), project it contiguously
  // so inline formatting or custom inline wrappers never fragment matches.
  if (hasDirectInlineContent(nodes, inlineVoidTypes)) {
    const text = projectElementText(nodes, inlineVoidTypes, depth);
    const resolvedPath = pathPrefix || '0';
    if (text.length > 0) {
      out.push({
        blockIndex: 0,
        blockPath: resolvedPath,
        isCodeBlock: insideCodeBlock,
        location: locationOverride ?? 'block',
        ...(recordSet ? { recordSet } : {}),
        root,
        text,
      });
    }
    walkInlineMetadataProps(
      nodes,
      root,
      codeBlockTypes,
      inlineVoidTypes,
      metadataProps,
      out,
      depth + 1,
      undefined,
      0,
      locationOverride,
      recordSet,
      resolvedPath
    );
    return;
  }

  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];
    const currentPath = pathPrefix ? `${pathPrefix}.${index}` : String(index);
    if (typeof node === 'string') {
      if (node.length > 0) {
        out.push({
          blockIndex: index,
          blockPath: currentPath,
          isCodeBlock: insideCodeBlock,
          location: locationOverride ?? 'block',
          ...(recordSet ? { recordSet } : {}),
          root,
          text: node,
        });
      }
      continue;
    }
    if (!isElementNode(node)) continue;

    const blockId = typeof node.id === 'string' ? node.id : undefined;
    const type = typeof node.type === 'string' ? node.type : '';
    const isCodeBlock = insideCodeBlock || codeBlockTypes.has(type);

    // Scan element string metadata props and rich-text caption node arrays.
    for (const [key, value] of Object.entries(node)) {
      if (key === 'children' || key === 'id' || key === 'type') continue;
      if (key === 'caption' && Array.isArray(value)) {
        collectNodeFragments(
          value,
          root,
          codeBlockTypes,
          inlineVoidTypes,
          metadataProps,
          out,
          depth + 1,
          'caption',
          recordSet,
          `${currentPath}:caption`
        );
        continue;
      }
      if (
        metadataProps.has(key) &&
        typeof value === 'string' &&
        value.length > 0
      ) {
        out.push({
          ...(blockId ? { blockId } : {}),
          blockIndex: index,
          blockPath: currentPath,
          isCodeBlock: false,
          location: locationOverride ?? 'metadata',
          propName: key,
          ...(recordSet ? { recordSet } : {}),
          root,
          text: value,
        });
      }
    }

    // In Slate/Plate, any element whose children contain inline leaves/elements
    // (or a known text block holding non-block inline wrappers) is a text block.
    if (hasDirectInlineContent(node.children, inlineVoidTypes, type)) {
      const text = projectElementText(
        node.children,
        inlineVoidTypes,
        depth + 1
      );
      if (text.length > 0) {
        out.push({
          ...(blockId ? { blockId } : {}),
          blockIndex: index,
          blockPath: currentPath,
          isCodeBlock,
          location: locationOverride ?? 'block',
          ...(recordSet ? { recordSet } : {}),
          root,
          text,
        });
      }
      walkInlineMetadataProps(
        node.children,
        root,
        codeBlockTypes,
        inlineVoidTypes,
        metadataProps,
        out,
        depth + 1,
        blockId,
        index,
        locationOverride,
        recordSet,
        currentPath
      );
      continue;
    }

    collectNodeFragments(
      node.children,
      root,
      codeBlockTypes,
      inlineVoidTypes,
      metadataProps,
      out,
      depth + 1,
      locationOverride,
      recordSet,
      currentPath,
      isCodeBlock
    );
  }
}

function collectRecordFragments(
  value: unknown,
  recordSet: string,
  codeBlockTypes: ReadonlySet<string>,
  inlineVoidTypes: ReadonlySet<string>,
  metadataProps: ReadonlySet<string>,
  out: ExtractedFragment[],
  depth = 0,
  propName?: string
): void {
  if (depth > MAX_DOCUMENT_DEPTH || value === null || value === undefined) {
    return;
  }
  if (typeof value === 'string') {
    if (value.length > 0) {
      out.push({
        isCodeBlock: false,
        location: 'record',
        ...(propName ? { propName } : {}),
        recordSet,
        root: `record:${recordSet}`,
        text: value,
      });
    }
    return;
  }
  if (Array.isArray(value)) {
    const looksLikeNodeArray =
      value.length > 0 &&
      value.every((item) => isTextLeaf(item) || isElementNode(item));
    if (looksLikeNodeArray) {
      collectNodeFragments(
        value,
        `record:${recordSet}`,
        codeBlockTypes,
        inlineVoidTypes,
        metadataProps,
        out,
        depth + 1,
        'record',
        recordSet
      );
      return;
    }
    for (const item of value) {
      collectRecordFragments(
        item,
        recordSet,
        codeBlockTypes,
        inlineVoidTypes,
        metadataProps,
        out,
        depth + 1,
        propName
      );
    }
    return;
  }
  if (isPlainRecord(value)) {
    for (const [key, entry] of Object.entries(value)) {
      if (
        key === 'id' ||
        key === 'authorId' ||
        key === 'createdAt' ||
        key === 'updatedAt' ||
        key === 'kind' ||
        key === 'status' ||
        key === 'type'
      ) {
        continue;
      }
      collectRecordFragments(
        entry,
        recordSet,
        codeBlockTypes,
        inlineVoidTypes,
        metadataProps,
        out,
        depth + 1,
        key
      );
    }
  }
}

function computeSatisfiedDocumentDisclosuresByRoot(
  compiled: CompiledGuardrailRulepack,
  fragments: readonly ExtractedFragment[]
): Map<string, Set<string>> {
  const byRoot = new Map<string, Set<string>>();
  if (compiled.documentDisclosureRuleIds.length === 0) return byRoot;

  const disclosureRules = compiled.rules.filter(
    (rule): rule is CompiledBannedClaimRule =>
      rule.kind === 'banned-claim' &&
      rule.disclosureScope === 'document' &&
      rule.disclosures.length > 0
  );
  if (disclosureRules.length === 0) return byRoot;

  const textByRoot = new Map<string, string[]>();
  for (const frag of fragments) {
    if (frag.location !== 'block' || frag.isCodeBlock) continue;
    let list = textByRoot.get(frag.root);
    if (!list) {
      list = [];
      textByRoot.set(frag.root, list);
    }
    list.push(normalizeTextWithOffsetMap(frag.text).normalized);
  }

  for (const [root, parts] of textByRoot) {
    const combinedNormalized = parts.join('\n');
    const satisfied = new Set<string>();
    for (const rule of disclosureRules) {
      if (hasDisclosureInText(combinedNormalized, rule.disclosures)) {
        satisfied.add(rule.id);
      }
    }
    byRoot.set(root, satisfied);
  }
  return byRoot;
}

function buildDocumentReport(
  compiled: CompiledGuardrailRulepack,
  fragments: readonly ExtractedFragment[],
  precomputedDisclosures?: ReadonlySet<string>,
  primaryRoot = 'main'
): GuardrailDocumentReport {
  const satisfiedByRoot = precomputedDisclosures
    ? undefined
    : computeSatisfiedDocumentDisclosuresByRoot(compiled, fragments);

  const violations: GuardrailDocumentViolation[] = [];
  const blockingCommitViolations: GuardrailDocumentViolation[] = [];
  const blockingExportViolations: GuardrailDocumentViolation[] = [];
  const advisoryFindings: GuardrailDocumentViolation[] = [];
  const countsByCategory: Record<GuardrailCategory, number> = {
    claim: 0,
    dlp: 0,
    style: 0,
    terminology: 0,
  };

  for (const frag of fragments) {
    const matches = evaluateGuardrailText(compiled, frag.text, {
      isCodeBlock: frag.isCodeBlock,
      satisfiedDocumentDisclosures:
        precomputedDisclosures ?? satisfiedByRoot?.get(frag.root),
    });
    for (const match of matches) {
      const violation: GuardrailDocumentViolation = {
        ...(frag.blockId ? { blockId: frag.blockId } : {}),
        ...(frag.blockIndex !== undefined
          ? { blockIndex: frag.blockIndex }
          : {}),
        ...(frag.blockPath ? { blockPath: frag.blockPath } : {}),
        category: match.category,
        dismissable: match.dismissable,
        end: match.end,
        enforcement: match.enforcement,
        fixSafe: match.fixSafe,
        fixes: match.fixes,
        location: frag.location,
        matchedText: match.matchedText,
        message: match.message,
        normalizedText: match.normalizedText,
        ...(frag.propName ? { propName: frag.propName } : {}),
        ...(frag.recordSet ? { recordSet: frag.recordSet } : {}),
        root: frag.root,
        ruleId: match.ruleId,
        severity: match.severity,
        start: match.start,
      };
      violations.push(violation);
      countsByCategory[violation.category] += 1;
      if (violation.enforcement === 'block-commit') {
        blockingCommitViolations.push(violation);
        blockingExportViolations.push(violation);
      } else if (violation.enforcement === 'block-export') {
        blockingExportViolations.push(violation);
      } else {
        advisoryFindings.push(violation);
      }
    }
  }

  const primarySatisfied =
    precomputedDisclosures ??
    satisfiedByRoot?.get(primaryRoot) ??
    new Set<string>();

  return {
    advisoryFindings,
    blockingCommitViolations,
    blockingExportViolations,
    countsByCategory,
    ok:
      blockingCommitViolations.length === 0 &&
      blockingExportViolations.length === 0,
    satisfiedDocumentDisclosures: [...primarySatisfied].sort(),
    violations,
  };
}

/**
 * Evaluate a detached Plate node array (such as `AIPlugin.draftNodes` or a
 * rich-text `BaseCommentsPlugin` reply `body`) against a compiled rulepack.
 */
export function evaluateGuardrailNodes(
  compiled: CompiledGuardrailRulepack,
  nodes: readonly unknown[],
  options?: EvaluateGuardrailNodesOptions
): GuardrailDocumentReport {
  const codeBlockTypes = options?.codeBlockTypes ?? DEFAULT_CODE_BLOCK_TYPES;
  const inlineVoidTypes = options?.inlineVoidTypes ?? DEFAULT_INLINE_VOID_TYPES;
  const metadataProps = options?.additionalProps
    ? new Set([...DEFAULT_METADATA_STRING_PROPS, ...options.additionalProps])
    : DEFAULT_METADATA_STRING_PROPS;
  const fragments: ExtractedFragment[] = [];

  collectNodeFragments(
    nodes,
    options?.root ?? 'main',
    codeBlockTypes,
    inlineVoidTypes,
    metadataProps,
    fragments
  );

  return buildDocumentReport(
    compiled,
    fragments,
    options?.satisfiedDocumentDisclosures,
    options?.root ?? 'main'
  );
}

/**
 * Evaluate an entire Plate document (`children`, all named `roots`, element
 * metadata props, rich-text `caption` arrays, and `records`) against a compiled
 * rulepack. Callers holding authored documents should also project `'accepted'`
 * and `'proposed'` views via `projectAuthoredDocument`.
 */
export function evaluateGuardrailDocument(
  compiled: CompiledGuardrailRulepack,
  document: GuardrailDocumentInput,
  options?: EvaluateGuardrailDocumentOptions
): GuardrailDocumentReport {
  const codeBlockTypes = options?.codeBlockTypes ?? DEFAULT_CODE_BLOCK_TYPES;
  const inlineVoidTypes = options?.inlineVoidTypes ?? DEFAULT_INLINE_VOID_TYPES;
  const metadataProps = options?.additionalProps
    ? new Set([...DEFAULT_METADATA_STRING_PROPS, ...options.additionalProps])
    : DEFAULT_METADATA_STRING_PROPS;
  const fragments: ExtractedFragment[] = [];

  if (Array.isArray(document.children)) {
    collectNodeFragments(
      document.children,
      'main',
      codeBlockTypes,
      inlineVoidTypes,
      metadataProps,
      fragments
    );
  }

  if (document.roots && isPlainRecord(document.roots)) {
    for (const rootName of Object.keys(document.roots).sort()) {
      const rootNodes = document.roots[rootName];
      if (!Array.isArray(rootNodes)) continue;
      collectNodeFragments(
        rootNodes,
        rootName,
        codeBlockTypes,
        inlineVoidTypes,
        metadataProps,
        fragments
      );
    }
  }

  if (
    options?.scanRecords !== false &&
    document.records &&
    isPlainRecord(document.records)
  ) {
    for (const setName of Object.keys(document.records).sort()) {
      const setRecords = document.records[setName];
      if (!isPlainRecord(setRecords)) continue;
      for (const recordId of Object.keys(setRecords).sort()) {
        collectRecordFragments(
          setRecords[recordId],
          setName,
          codeBlockTypes,
          inlineVoidTypes,
          metadataProps,
          fragments
        );
      }
    }
  }

  if (document.meta && isPlainRecord(document.meta)) {
    const walkMeta = (value: unknown, depth: number, propName?: string) => {
      if (depth > MAX_DOCUMENT_DEPTH || value === null || value === undefined) {
        return;
      }
      if (typeof value === 'string') {
        if (value.length > 0) {
          fragments.push({
            isCodeBlock: false,
            location: 'metadata',
            ...(propName ? { propName } : {}),
            root: 'meta',
            text: value,
          });
        }
        return;
      }
      if (Array.isArray(value)) {
        for (const item of value) walkMeta(item, depth + 1, propName);
        return;
      }
      if (isPlainRecord(value)) {
        for (const key of Object.keys(value).sort()) {
          walkMeta(value[key], depth + 1, key);
        }
      }
    };
    walkMeta(document.meta, 0);
  }

  return buildDocumentReport(compiled, fragments);
}
