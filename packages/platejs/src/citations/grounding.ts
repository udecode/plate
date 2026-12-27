import {
  type QuantitativeToken,
  normalizeTextForMatching,
  REDACTED_GAP_MARKER,
  type CorpusSourceDocument,
  type CitationDocumentLike,
  type CitationDocumentNode,
  hasAuthoredDeleteMark,
  extractInlineTextFromNode,
  DEFAULT_VOID_CHIP_TYPES,
  type GroundingCorpus,
  type GroundingOptions,
  type CitationGroundingReport,
  DEFAULT_MAX_NODES,
  DEFAULT_INLINE_TYPES,
  type GroundingFinding,
  isValidCitationKeys,
  compareCodePoints,
} from './citation-model';
import { indexDocumentCitations } from './document-index';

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
      const rn =
        doc.roots && Object.hasOwn(doc.roots, targetRoot)
          ? doc.roots[targetRoot]
          : undefined;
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
      const rn = Object.hasOwn(document.roots, rootName)
        ? document.roots[rootName]
        : undefined;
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
