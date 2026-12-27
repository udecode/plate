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
