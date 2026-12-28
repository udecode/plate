import { ibanMod97Valid, luhnValid, SSN_DIGITS } from '../internal/engine-kit';
import {
  type NormalizedCharMeta,
  type NormalizedTextMap,
  LATIN_OR_DIGIT_RE,
  normalizeTextWithOffsetMap,
  normalizePhraseSimple,
} from './normalization';
import type {
  GuardrailSeverity,
  GuardrailCategory,
  GuardrailEnforcement,
  GuardrailScope,
  GuardrailDlpDetector,
  GuardrailFix,
  CompiledGuardrailRule,
  CompiledGuardrailRulepack,
} from './rulepack';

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

/** Options passing code-block context and already-satisfied document disclosures into `evaluateGuardrailText`. */
export type EvaluateGuardrailTextOptions = Readonly<{
  isCodeBlock?: boolean;
  satisfiedDocumentDisclosures?: ReadonlySet<string>;
}>;

const SEVERITY_RANK: Readonly<Record<GuardrailSeverity, number>> = {
  error: 3,
  info: 1,
  warning: 2,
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
      if (!SSN_DIGITS.test(match[1] + match[2] + match[3])) continue;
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
      if (!SSN_DIGITS.test(match[1])) continue;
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

type PendingRuleHit = Readonly<{
  fixSafe: boolean;
  normalizedText: string;
  rawEnd: number;
  rawStart: number;
}>;

function emitLongestNonOverlapping(
  hits: PendingRuleHit[],
  emit: (hit: PendingRuleHit) => void
): void {
  if (hits.length === 0) return;
  hits.sort(
    (a, b) =>
      a.rawStart - b.rawStart ||
      b.rawEnd - b.rawStart - (a.rawEnd - a.rawStart) ||
      Number(b.fixSafe) - Number(a.fixSafe)
  );
  let lastEnd = -1;
  for (const hit of hits) {
    if (hit.rawStart < lastEnd) continue;
    emit(hit);
    lastEnd = hit.rawEnd;
  }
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
      const pendingHits: PendingRuleHit[] = [];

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
          pendingHits.push({
            fixSafe,
            normalizedText: activeNorm.slice(hit.start, hit.end),
            rawEnd,
            rawStart,
          });
        }
      }

      emitLongestNonOverlapping(pendingHits, (hit) => {
        pushMatch(
          rule,
          hit.rawStart,
          hit.rawEnd,
          hit.normalizedText,
          hit.fixSafe,
          rule.fixes
        );
      });

      // Also scan visual-reversed bidi override spans for non-advisory terms.
      if (rule.enforcement !== 'advisory') {
        for (const term of rule.terms) {
          const needle = rule.caseSensitive
            ? normalizePhraseSimple(term.raw, true)
            : term.normalized;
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

      const pendingHits: PendingRuleHit[] = [];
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
          pendingHits.push({
            fixSafe,
            normalizedText: normalized.slice(hit.start, hit.end),
            rawEnd,
            rawStart,
          });
        }
      }

      emitLongestNonOverlapping(pendingHits, (hit) => {
        pushMatch(
          rule,
          hit.rawStart,
          hit.rawEnd,
          hit.normalizedText,
          hit.fixSafe,
          rule.fixes
        );
      });

      for (const phrase of rule.phrases) {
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
        { label: 'Redact', text: rule.redactionText },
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
