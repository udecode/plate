import {
  normalizeTextForMatching,
  type QuantitativeToken,
  REDACTED_GAP_MARKER,
} from './citations-01';

const SCALE_MICRO = 1_000_000n;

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
  if (!suffix) return 1n;
  const s = suffix.toLowerCase();
  if (s === 'k' || s === 'thousand') return 1000n;
  if (s === 'm' || s === 'mm' || s === 'mn' || s === 'million') {
    return 1_000_000n;
  }
  if (s === 'b' || s === 'bn' || s === 'billion') return 1_000_000_000n;
  if (s === 't' || s === 'tn' || s === 'trillion') {
    return 1_000_000_000_000n;
  }
  return 1n;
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
      const base = parseDecimalToScaled(num, negative, 1n);
      if (base !== null) {
        const lowerUnit = unit.toLowerCase();
        const scaled =
          lowerUnit === 'bps' || lowerUnit.startsWith('basis')
            ? base / 100n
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
      const scaled = parseDecimalToScaled(num, negative, 1n);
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
      const scaled = parseDecimalToScaled(num, sign === '-', 1n);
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
export function verifyQuantitativeAlignment(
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
