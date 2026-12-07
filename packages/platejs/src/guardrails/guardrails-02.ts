import {
  type CompiledGuardrailRule,
  type CompiledGuardrailRulepack,
  type CompiledPhrase,
  type GuardrailDlpDetector,
  type GuardrailEnforcement,
  type GuardrailFix,
  type GuardrailRulepack,
  type GuardrailScope,
  IBAN_COUNTRY_LENGTHS,
  isAsciiAlphaNum,
  isDigitChar,
  isWordChar,
  MAX_PHRASE_LENGTH,
  MAX_PHRASES_PER_RULE,
  MAX_RULES,
  type NormalizedCharMeta,
  normalizePhraseSimple,
  VALID_DETECTORS,
  VALID_ENFORCEMENTS,
  VALID_SCOPES,
  VALID_SEVERITIES,
} from './guardrails-01';

export function crossesVoidNormalized(
  voidOffsets: readonly number[],
  start: number,
  end: number
): boolean {
  for (const offset of voidOffsets) {
    if (offset >= start && offset < end) return true;
  }
  return false;
}

export function isClusterBoundarySafe(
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

export function isPureNonLatinToken(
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
export function findPhraseSpans(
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

export function detectDlpSpans(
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

export function ruleMatchesScope(
  scope: GuardrailScope,
  isCodeBlock: boolean
): boolean {
  if (scope === 'all') return true;
  if (scope === 'code') return isCodeBlock;
  return !isCodeBlock;
}
