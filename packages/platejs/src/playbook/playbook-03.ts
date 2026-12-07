import {
  type BlacklineResult,
  type BlacklineToken,
  type ClauseMatch,
  type ClauseMatchReport,
  type ClausePlaybook,
  type DocumentClauseSection,
  getPositionCanonicalText,
  getPositionTemplateText,
  normalizeClauseText,
  normalizeHeadingTitle,
  type PlaybookClauseRule,
  type PlaybookDocumentInput,
  type PlaybookLimits,
  type PlaybookMatchOptions,
  resolveLimits,
} from './playbook-01';
import {
  buildTokenProfile,
  computeCombinedSimilarity,
  extractDocumentSections,
  matchesRulePositionText,
  type TokenProfile,
} from './playbook-02';

/**
 * Matches document clause sections against a versioned firm playbook using a
 * deterministic 4-stage one-to-one pipeline:
 * 1. Explicit `clause` container / `clauseId` occurrence pin
 * 2. Exact normalized text equality
 * 3. Heading / bold legal lead-in / alias anchor
 * 4. Stopword-filtered token-Jaccard + bigram similarity with minimum token
 *    floor and both rule-margin & candidate-margin disambiguation.
 */
export function matchDocumentClauses(
  document: PlaybookDocumentInput,
  playbook: ClausePlaybook,
  options?: PlaybookMatchOptions
): ClauseMatchReport {
  const limits = resolveLimits(options?.limits);
  const minSimilarity = options?.minSimilarity ?? 0.45;
  const minMargin = options?.minMargin ?? 0.08;
  const minTokens = options?.minSimilarityTokens ?? 8;

  const { budgetExceeded: blockBudgetExceeded, sections } =
    extractDocumentSections(document, limits);
  const rules = playbook.clauses.slice(0, limits.maxClauses);
  let budgetExceeded =
    blockBudgetExceeded || playbook.clauses.length > limits.maxClauses;

  const claimedSections = new Set<number>();
  const matchedByRule = new Map<string, ClauseMatch>();
  const duplicatesByRule = new Map<string, DocumentClauseSection[]>();

  // Precompute normalized position texts per rule.
  const rulePositions = new Map<
    string,
    ReadonlyArray<
      Readonly<{
        normalized: string;
        profile: TokenProfile;
        templateNormalized: string;
      }>
    >
  >();
  for (const rule of rules) {
    const fallbacks = rule.fallbacks.slice(0, limits.maxFallbacksPerClause);
    if (rule.fallbacks.length > limits.maxFallbacksPerClause) {
      budgetExceeded = true;
    }
    const allPositions = [rule.preferred, ...fallbacks];
    rulePositions.set(
      rule.clauseId,
      allPositions.map((pos) => {
        const canonicalRaw = getPositionCanonicalText(pos, limits);
        const templateRaw = getPositionTemplateText(pos, limits);
        if (
          canonicalRaw.length > limits.maxTextLength ||
          templateRaw.length > limits.maxTextLength
        ) {
          budgetExceeded = true;
        }
        const normalized = normalizeClauseText(
          canonicalRaw,
          limits.maxTextLength
        );
        const templateNormalized = normalizeClauseText(
          templateRaw,
          limits.maxTextLength
        );
        return {
          normalized,
          profile: buildTokenProfile(normalized),
          templateNormalized,
        };
      })
    );
  }

  const sectionMatchFields = (section: DocumentClauseSection) => ({
    ...(section.hasFields ? { hasFields: true } : {}),
    ...(section.templateNormalizedText
      ? { templateNormalizedText: section.templateNormalizedText }
      : {}),
    ...(section.templateRawText
      ? { templateRawText: section.templateRawText }
      : {}),
    ...(section.textTruncated ? { textTruncated: true } : {}),
  });

  // Stage 1: Explicit `clause` container / `clauseId` pins.
  const ruleIdSet = new Set(rules.map((r) => r.clauseId));
  for (let sIdx = 0; sIdx < sections.length; sIdx += 1) {
    const section = sections[sIdx];
    if (!section?.clauseId || !ruleIdSet.has(section.clauseId)) continue;

    claimedSections.add(sIdx);
    const existing = matchedByRule.get(section.clauseId);
    if (!existing) {
      matchedByRule.set(section.clauseId, {
        anchorMethod: 'clause-container',
        blockIds: section.blockIds,
        clauseId: section.clauseId,
        clauseOccurrenceId: section.clauseOccurrenceId,
        clauseVersion: section.clauseVersion,
        confidence: 1,
        endIndex: section.endIndex,
        fingerprint: section.fingerprint,
        ...sectionMatchFields(section),
        isClauseContainer: section.isClauseContainer,
        locked: section.locked,
        metadataStripped: false,
        normalizedText: section.normalizedText,
        rawText: section.rawText,
        startIndex: section.startIndex,
      });
    } else {
      const dups = duplicatesByRule.get(section.clauseId) ?? [];
      dups.push(section);
      duplicatesByRule.set(section.clauseId, dups);
    }
  }

  // Stage 2: Exact normalized text match on unclaimed, non-truncated sections,
  // requiring strict 1-to-1 uniqueness across both rules and candidate spans.
  const stage2ByRule = new Map<string, number[]>();
  const stage2BySection = new Map<number, string[]>();
  for (const rule of rules) {
    if (matchedByRule.has(rule.clauseId)) continue;
    const positions = rulePositions.get(rule.clauseId) ?? [];
    for (let sIdx = 0; sIdx < sections.length; sIdx += 1) {
      if (claimedSections.has(sIdx)) continue;
      const section = sections[sIdx];
      if (!section || section.textTruncated) continue;
      const exactHit = positions.some(
        (pos) =>
          matchesRulePositionText(
            section.normalizedText,
            section.rawText,
            rule,
            pos.normalized
          ) ||
          Boolean(
            section.hasFields &&
            section.templateNormalizedText &&
            section.templateRawText &&
            matchesRulePositionText(
              section.templateNormalizedText,
              section.templateRawText,
              rule,
              pos.templateNormalized
            )
          )
      );
      if (exactHit) {
        const rList = stage2ByRule.get(rule.clauseId) ?? [];
        rList.push(sIdx);
        stage2ByRule.set(rule.clauseId, rList);
        const sList = stage2BySection.get(sIdx) ?? [];
        sList.push(rule.clauseId);
        stage2BySection.set(sIdx, sList);
      }
    }
  }
  const ambiguousStage2Rules = new Set<string>();
  for (const [clauseId, sectionIndices] of stage2ByRule) {
    if (sectionIndices.length > 1) {
      ambiguousStage2Rules.add(clauseId);
      continue;
    }
    if (sectionIndices.length !== 1) continue;
    const winnerIdx = sectionIndices[0];
    if (winnerIdx === undefined || claimedSections.has(winnerIdx)) continue;
    if ((stage2BySection.get(winnerIdx)?.length ?? 0) !== 1) {
      ambiguousStage2Rules.add(clauseId);
      continue;
    }
    const section = sections[winnerIdx];
    if (!section) continue;
    claimedSections.add(winnerIdx);
    matchedByRule.set(clauseId, {
      anchorMethod: 'exact-text',
      blockIds: section.blockIds,
      clauseId,
      clauseOccurrenceId: section.clauseOccurrenceId,
      clauseVersion: section.clauseVersion,
      confidence: 0.98,
      endIndex: section.endIndex,
      fingerprint: section.fingerprint,
      ...sectionMatchFields(section),
      isClauseContainer: section.isClauseContainer,
      locked: section.locked,
      metadataStripped: true,
      normalizedText: section.normalizedText,
      rawText: section.rawText,
      startIndex: section.startIndex,
    });
  }

  // Stage 3: Normalized heading / bold legal lead-in / alias anchor,
  // skipping headings claimed by multiple unmatched rules and rules already
  // proven ambiguous across multiple identical spans in Stage 2.
  const stage3TitleOwners = new Map<string, Set<string>>();
  for (const rule of rules) {
    if (
      matchedByRule.has(rule.clauseId) ||
      ambiguousStage2Rules.has(rule.clauseId)
    ) {
      continue;
    }
    for (const rawTitle of [rule.title, ...(rule.aliases ?? [])]) {
      const norm = normalizeHeadingTitle(rawTitle);
      if (!norm) continue;
      const owners = stage3TitleOwners.get(norm) ?? new Set<string>();
      owners.add(rule.clauseId);
      stage3TitleOwners.set(norm, owners);
    }
  }

  for (const rule of rules) {
    if (
      matchedByRule.has(rule.clauseId) ||
      ambiguousStage2Rules.has(rule.clauseId)
    ) {
      continue;
    }
    const acceptedTitles = new Set(
      [rule.title, ...(rule.aliases ?? [])]
        .map((title) => normalizeHeadingTitle(title))
        .filter(
          (title) =>
            title.length > 0 && (stage3TitleOwners.get(title)?.size ?? 0) === 1
        )
    );
    if (acceptedTitles.size === 0) continue;

    const headingCandidates: number[] = [];
    for (let sIdx = 0; sIdx < sections.length; sIdx += 1) {
      if (claimedSections.has(sIdx)) continue;
      const section = sections[sIdx];
      if (!section) continue;
      if (!section.headingText) continue;
      const normHeading = normalizeHeadingTitle(section.headingText);
      if (acceptedTitles.has(normHeading)) {
        headingCandidates.push(sIdx);
      }
    }

    if (headingCandidates.length === 1) {
      const winnerIdx = headingCandidates[0];
      const section = winnerIdx !== undefined ? sections[winnerIdx] : undefined;
      if (!section || winnerIdx === undefined) continue;
      claimedSections.add(winnerIdx);
      matchedByRule.set(rule.clauseId, {
        anchorMethod: 'heading',
        blockIds: section.blockIds,
        clauseId: rule.clauseId,
        clauseOccurrenceId: section.clauseOccurrenceId,
        clauseVersion: section.clauseVersion,
        confidence: 0.9,
        endIndex: section.endIndex,
        fingerprint: section.fingerprint,
        ...sectionMatchFields(section),
        isClauseContainer: section.isClauseContainer,
        locked: section.locked,
        metadataStripped: true,
        normalizedText: section.normalizedText,
        rawText: section.rawText,
        startIndex: section.startIndex,
      });
    } else if (headingCandidates.length > 1) {
      // Disambiguate duplicate headings by picking the first and recording the rest as duplicates.
      const winnerIdx = headingCandidates[0];
      const section = winnerIdx !== undefined ? sections[winnerIdx] : undefined;
      if (!section || winnerIdx === undefined) continue;
      claimedSections.add(winnerIdx);
      matchedByRule.set(rule.clauseId, {
        anchorMethod: 'heading',
        blockIds: section.blockIds,
        clauseId: rule.clauseId,
        clauseOccurrenceId: section.clauseOccurrenceId,
        clauseVersion: section.clauseVersion,
        confidence: 0.85,
        endIndex: section.endIndex,
        fingerprint: section.fingerprint,
        ...sectionMatchFields(section),
        isClauseContainer: section.isClauseContainer,
        locked: section.locked,
        metadataStripped: true,
        normalizedText: section.normalizedText,
        rawText: section.rawText,
        startIndex: section.startIndex,
      });
      const dups = duplicatesByRule.get(rule.clauseId) ?? [];
      for (const extraIdx of headingCandidates.slice(1)) {
        const extraSection = sections[extraIdx];
        if (!extraSection) continue;
        claimedSections.add(extraIdx);
        dups.push(extraSection);
      }
      duplicatesByRule.set(rule.clauseId, dups);
    }
  }

  // Stage 4: Stopword-filtered token-Jaccard + bigram one-to-one similarity.
  const unmatchedRules = rules.filter((r) => !matchedByRule.has(r.clauseId));
  const candidateProfiles = new Map<number, TokenProfile>();
  for (let sIdx = 0; sIdx < sections.length; sIdx += 1) {
    if (claimedSections.has(sIdx)) continue;
    const section = sections[sIdx];
    if (!section) continue;
    const profile = buildTokenProfile(section.normalizedText);
    if (profile.tokenCount >= minTokens) {
      candidateProfiles.set(sIdx, profile);
    }
  }

  let candidateRulePairsEvaluated = 0;
  const scoreMatrix: Array<{
    ruleIndex: number;
    score: number;
    sectionIndex: number;
  }> = [];

  let pairBudgetHit = false;
  for (
    let rIdx = 0;
    rIdx < unmatchedRules.length && !pairBudgetHit;
    rIdx += 1
  ) {
    const rule = unmatchedRules[rIdx];
    if (!rule) continue;
    const positions = rulePositions.get(rule.clauseId) ?? [];

    for (const [sIdx, candProfile] of candidateProfiles) {
      candidateRulePairsEvaluated += 1;
      if (candidateRulePairsEvaluated > limits.maxCandidateRulePairs) {
        budgetExceeded = true;
        pairBudgetHit = true;
        break;
      }

      let bestPosScore = 0;
      for (const pos of positions) {
        if (pos.profile.tokenCount < minTokens) continue;
        const score = computeCombinedSimilarity(candProfile, pos.profile);
        if (score > bestPosScore) bestPosScore = score;
      }

      if (bestPosScore > 0) {
        scoreMatrix.push({
          ruleIndex: rIdx,
          score: bestPosScore,
          sectionIndex: sIdx,
        });
      }
    }
  }

  // Compute top-2 scores per rule AND top-2 scores per candidate section to
  // guarantee unambiguous one-to-one matching in both directions.
  const bestByRule = new Map<number, number[]>();
  const bestBySection = new Map<number, number[]>();
  for (const entry of scoreMatrix) {
    const rScores = bestByRule.get(entry.ruleIndex) ?? [];
    rScores.push(entry.score);
    bestByRule.set(entry.ruleIndex, rScores);

    const sScores = bestBySection.get(entry.sectionIndex) ?? [];
    sScores.push(entry.score);
    bestBySection.set(entry.sectionIndex, sScores);
  }
  for (const scores of bestByRule.values()) scores.sort((a, b) => b - a);
  for (const scores of bestBySection.values()) scores.sort((a, b) => b - a);

  const sortedPairs = [...scoreMatrix].sort(
    (a, b) =>
      b.score - a.score ||
      a.ruleIndex - b.ruleIndex ||
      a.sectionIndex - b.sectionIndex
  );
  const assignedRules = new Set<number>();

  for (const pair of sortedPairs) {
    if (pair.score < minSimilarity) break;
    if (assignedRules.has(pair.ruleIndex)) continue;
    if (claimedSections.has(pair.sectionIndex)) continue;

    const rScores = bestByRule.get(pair.ruleIndex) ?? [];
    const sScores = bestBySection.get(pair.sectionIndex) ?? [];
    const secondCandidateForRule = rScores[1] ?? 0;
    const secondRuleForCandidate = sScores[1] ?? 0;

    // Require margin over competing candidate AND competing rule.
    if (pair.score - secondCandidateForRule < minMargin) continue;
    if (pair.score - secondRuleForCandidate < minMargin) continue;

    const rule = unmatchedRules[pair.ruleIndex];
    const section = sections[pair.sectionIndex];
    if (!rule || !section) continue;
    assignedRules.add(pair.ruleIndex);
    claimedSections.add(pair.sectionIndex);

    matchedByRule.set(rule.clauseId, {
      anchorMethod: 'similarity',
      blockIds: section.blockIds,
      clauseId: rule.clauseId,
      clauseOccurrenceId: section.clauseOccurrenceId,
      clauseVersion: section.clauseVersion,
      confidence: Number(pair.score.toFixed(3)),
      endIndex: section.endIndex,
      fingerprint: section.fingerprint,
      ...sectionMatchFields(section),
      isClauseContainer: section.isClauseContainer,
      locked: section.locked,
      metadataStripped: true,
      normalizedText: section.normalizedText,
      rawText: section.rawText,
      startIndex: section.startIndex,
    });
  }

  const matches: ClauseMatch[] = rules.map((rule) => {
    const matched = matchedByRule.get(rule.clauseId);
    const dups = duplicatesByRule.get(rule.clauseId);

    if (!matched) {
      return {
        anchorMethod: 'missing',
        blockIds: [],
        clauseId: rule.clauseId,
        confidence: 0,
        endIndex: -1,
        fingerprint: '',
        isClauseContainer: false,
        locked: false,
        metadataStripped: false,
        normalizedText: '',
        rawText: '',
        startIndex: -1,
      };
    }

    return dups && dups.length > 0
      ? { ...matched, duplicateOccurrences: dups }
      : matched;
  });

  const unclaimedSections: DocumentClauseSection[] = [];
  const unrecognizedSections: DocumentClauseSection[] = [];
  for (let sIdx = 0; sIdx < sections.length; sIdx += 1) {
    if (claimedSections.has(sIdx)) continue;
    const section = sections[sIdx];
    if (!section) continue;
    if (section.normalizedText.length > 0) {
      unclaimedSections.push(section);
    }
    if (section.normalizedText.length >= 20) {
      unrecognizedSections.push(section);
    }
  }

  return {
    budgetExceeded,
    candidateRulePairsEvaluated,
    matches,
    unclaimedSections,
    unrecognizedSections,
  };
}

export function stripLeadingRuleHeadingLine(
  rawText: string,
  rule: PlaybookClauseRule
): string {
  const lines = rawText.split('\n');
  if (lines.length <= 1) return rawText;
  const firstHeading = normalizeHeadingTitle(lines[0] ?? '');
  const titleSet = new Set(
    [rule.title, ...(rule.aliases ?? [])].map((t) => normalizeHeadingTitle(t))
  );
  if (!titleSet.has(firstHeading)) return rawText;
  return lines.slice(1).join('\n').trim();
}

function splitWords(text: string): readonly string[] {
  const trimmed = text.trim();
  if (trimmed.length === 0) return [];
  return trimmed.split(/\s+/u);
}

/**
 * Bounded LCS word-level blackline diff with common prefix/suffix trimming and
 * explicit `diffTruncated` / `budgetExceeded` reporting.
 */
export function computeWordBlackline(
  standardText: string,
  draftText: string,
  limits?: PlaybookLimits,
  remainingCellBudget?: { remaining: number }
): BlacklineResult {
  const resolved = resolveLimits(limits);
  const leftAll = splitWords(standardText);
  const rightAll = splitWords(draftText);

  let prefixLen = 0;
  const minLen = Math.min(leftAll.length, rightAll.length);
  while (
    prefixLen < minLen &&
    normalizeClauseText(leftAll[prefixLen] ?? '', 256) ===
      normalizeClauseText(rightAll[prefixLen] ?? '', 256)
  ) {
    prefixLen += 1;
  }

  let suffixLen = 0;
  while (
    suffixLen < minLen - prefixLen &&
    normalizeClauseText(leftAll[leftAll.length - 1 - suffixLen] ?? '', 256) ===
      normalizeClauseText(rightAll[rightAll.length - 1 - suffixLen] ?? '', 256)
  ) {
    suffixLen += 1;
  }

  const prefixTokens = leftAll.slice(0, prefixLen);
  const suffixTokens =
    suffixLen > 0 ? leftAll.slice(leftAll.length - suffixLen) : [];
  let leftMid = leftAll.slice(prefixLen, leftAll.length - suffixLen);
  let rightMid = rightAll.slice(prefixLen, rightAll.length - suffixLen);

  let diffTruncated = false;
  let budgetExceeded = false;

  if (leftMid.length > resolved.maxLcsTokens) {
    leftMid = leftMid.slice(0, resolved.maxLcsTokens);
    diffTruncated = true;
  }
  if (rightMid.length > resolved.maxLcsTokens) {
    rightMid = rightMid.slice(0, resolved.maxLcsTokens);
    diffTruncated = true;
  }

  const cellsNeeded = (leftMid.length + 1) * (rightMid.length + 1);
  const availableCells =
    remainingCellBudget?.remaining ?? resolved.maxTotalLcsCells;

  if (cellsNeeded > availableCells) {
    budgetExceeded = true;
    diffTruncated = true;
    const tokens: BlacklineToken[] = [];
    if (prefixTokens.length > 0) {
      tokens.push({ kind: 'equal', text: prefixTokens.join(' ') });
    }
    if (leftMid.length > 0) {
      tokens.push({ kind: 'delete', text: leftMid.join(' ') });
    }
    if (rightMid.length > 0) {
      tokens.push({ kind: 'insert', text: rightMid.join(' ') });
    }
    if (suffixTokens.length > 0) {
      tokens.push({ kind: 'equal', text: suffixTokens.join(' ') });
    }

    return {
      budgetExceeded,
      cellsEvaluated: 0,
      diffTruncated,
      tokens,
    };
  }

  if (remainingCellBudget) {
    remainingCellBudget.remaining -= cellsNeeded;
  }

  const m = leftMid.length;
  const n = rightMid.length;
  const leftNorm = leftMid.map((w) => normalizeClauseText(w, 256));
  const rightNorm = rightMid.map((w) => normalizeClauseText(w, 256));
  const width = n + 1;
  const dp = new Uint16Array((m + 1) * width);

  for (let i = m - 1; i >= 0; i -= 1) {
    const rowOffset = i * width;
    const nextRowOffset = (i + 1) * width;
    for (let j = n - 1; j >= 0; j -= 1) {
      if (leftNorm[i] === rightNorm[j]) {
        dp[rowOffset + j] = (dp[nextRowOffset + j + 1] ?? 0) + 1;
      } else {
        const down = dp[nextRowOffset + j] ?? 0;
        const right = dp[rowOffset + j + 1] ?? 0;
        dp[rowOffset + j] = down >= right ? down : right;
      }
    }
  }

  const rawTokens: BlacklineToken[] = [];
  if (prefixTokens.length > 0) {
    rawTokens.push({ kind: 'equal', text: prefixTokens.join(' ') });
  }

  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (leftNorm[i] === rightNorm[j]) {
      rawTokens.push({ kind: 'equal', text: rightMid[j] ?? '' });
      i += 1;
      j += 1;
    } else if (
      (dp[(i + 1) * width + j] ?? 0) >= (dp[i * width + (j + 1)] ?? 0)
    ) {
      rawTokens.push({ kind: 'delete', text: leftMid[i] ?? '' });
      i += 1;
    } else {
      rawTokens.push({ kind: 'insert', text: rightMid[j] ?? '' });
      j += 1;
    }
  }
  while (i < m) {
    rawTokens.push({ kind: 'delete', text: leftMid[i] ?? '' });
    i += 1;
  }
  while (j < n) {
    rawTokens.push({ kind: 'insert', text: rightMid[j] ?? '' });
    j += 1;
  }
  if (suffixTokens.length > 0) {
    rawTokens.push({ kind: 'equal', text: suffixTokens.join(' ') });
  }

  const merged: BlacklineToken[] = [];
  for (const token of rawTokens) {
    const prev = merged.at(-1);
    if (prev && prev.kind === token.kind) {
      merged[merged.length - 1] = {
        kind: prev.kind,
        text: `${prev.text} ${token.text}`,
      };
    } else {
      merged.push(token);
    }
  }

  return {
    budgetExceeded,
    cellsEvaluated: cellsNeeded,
    diffTruncated,
    tokens: merged,
  };
}
