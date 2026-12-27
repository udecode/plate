import {
  type PlaybookClauseRule,
  normalizeHeadingTitle,
  type PlaybookLimits,
  type BlacklineResult,
  resolveLimits,
  normalizeClauseText,
  type BlacklineToken,
  type PlaybookDocumentInput,
  type ClausePlaybook,
  type PlaybookEvaluateOptions,
  type PlaybookEvaluation,
  type ClauseEvaluationResult,
  type PlaybookEscalation,
  getPositionCanonicalText,
  getPositionTemplateText,
  type ClauseStatus,
  type ClauseRisk,
  type ClauseTier,
  type ClausePosition,
  type UnmatchedRedFlagHit,
} from './clauses';
import {
  matchDocumentClauses,
  hasBoundaryPhrase,
  matchesRulePositionText,
} from './matching';

function stripLeadingRuleHeadingLine(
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

/**
 * Evaluates a projected document (`'proposed'` or `'accepted'`) against a
 * versioned firm playbook.
 */
export function evaluatePlaybook(
  document: PlaybookDocumentInput,
  playbook: ClausePlaybook,
  options?: PlaybookEvaluateOptions
): PlaybookEvaluation {
  const limits = resolveLimits(options?.limits);
  const includeBlackline = options?.includeBlackline ?? true;
  const matchReport = matchDocumentClauses(document, playbook, options);

  const lcsBudget = { remaining: limits.maxTotalLcsCells };
  let totalLcsCellsEvaluated = 0;
  let { budgetExceeded } = matchReport;

  const rulesById = new Map<string, PlaybookClauseRule>();
  for (const rule of playbook.clauses.slice(0, limits.maxClauses)) {
    rulesById.set(rule.clauseId, rule);
  }

  const results: ClauseEvaluationResult[] = [];
  const deviations: ClauseEvaluationResult[] = [];
  const escalations: PlaybookEscalation[] = [];

  let preferredCount = 0;
  let fallbackCount = 0;
  let deviatedCount = 0;
  let missingCount = 0;
  let prohibitedCount = 0;
  let duplicateCount = 0;
  let redFlagCount = 0;
  let metadataStrippedCount = 0;

  for (const match of matchReport.matches) {
    const rule = rulesById.get(match.clauseId);
    if (!rule) continue;

    if (match.metadataStripped) metadataStrippedCount += 1;

    const preferredText = getPositionCanonicalText(rule.preferred, limits);
    const preferredNorm = normalizeClauseText(
      preferredText,
      limits.maxTextLength
    );
    const preferredTemplateNorm = normalizeClauseText(
      getPositionTemplateText(rule.preferred, limits),
      limits.maxTextLength
    );

    if (match.anchorMethod === 'missing') {
      const isRequired = rule.presence === 'required';
      const status: ClauseStatus = isRequired ? 'missing' : 'preferred';
      const risk: ClauseRisk = isRequired ? 'high' : 'low';
      if (isRequired) missingCount += 1;

      const entry: ClauseEvaluationResult = {
        anchorMethod: 'missing',
        blockIds: [],
        clauseId: rule.clauseId,
        confidence: 0,
        diffTruncated: false,
        duplicateCount: 0,
        endIndex: -1,
        escalationRole: isRequired ? rule.escalationRole : undefined,
        fingerprint: '',
        isClauseContainer: false,
        lockMode: rule.lockMode,
        locked: false,
        metadataStripped: false,
        missingRequiredTerms: isRequired ? (rule.requiredTerms ?? []) : [],
        presence: rule.presence,
        rawText: '',
        redFlagHits: [],
        risk,
        startIndex: -1,
        status,
        title: rule.title,
        versionDrifted: false,
        wordDiff: [],
      };
      results.push(entry);

      if (isRequired) {
        deviations.push(entry);
        if (rule.escalationRole) {
          escalations.push({
            clauseId: rule.clauseId,
            reason: `Required clause "${rule.title}" is missing.`,
            risk: 'high',
            role: rule.escalationRole,
            title: rule.title,
          });
        }
      }
      continue;
    }

    const dupCount = match.duplicateOccurrences?.length ?? 0;
    const versionDrifted =
      match.clauseVersion !== undefined &&
      match.clauseVersion !== playbook.version;
    const truncated =
      match.textTruncated === true ||
      (match.duplicateOccurrences?.some((d) => d.textTruncated === true) ??
        false);
    if (truncated) budgetExceeded = true;

    const allOccurrenceNormalizedTexts = [
      match.normalizedText,
      ...(match.duplicateOccurrences?.map((d) => d.normalizedText) ?? []),
    ];
    const redFlagHits = (rule.redFlagTerms ?? []).filter((term) =>
      allOccurrenceNormalizedTexts.some((text) => hasBoundaryPhrase(text, term))
    );
    const missingRequiredTerms = (rule.requiredTerms ?? []).filter(
      (term) => !hasBoundaryPhrase(match.normalizedText, term)
    );

    if (redFlagHits.length > 0) redFlagCount += redFlagHits.length;

    let status: ClauseStatus = 'deviated';
    let tier: ClauseTier = 'non-standard';
    let matchedPositionId: string | undefined;
    let matchedFallbackRank: number | undefined;
    let risk: ClauseRisk = 'medium';
    let escalationRole: string | undefined = rule.escalationRole;

    const matchesPosition = (
      positionNorm: string,
      positionTemplateNorm: string
    ): boolean =>
      !truncated &&
      (matchesRulePositionText(
        match.normalizedText,
        match.rawText,
        rule,
        positionNorm
      ) ||
        Boolean(
          match.hasFields &&
          match.templateNormalizedText &&
          match.templateRawText &&
          matchesRulePositionText(
            match.templateNormalizedText,
            match.templateRawText,
            rule,
            positionTemplateNorm
          )
        ));

    if (rule.presence === 'prohibited') {
      status = 'prohibited';
      risk = 'critical';
      prohibitedCount += 1;
    } else if (dupCount > 0) {
      status = 'duplicate';
      risk = redFlagHits.length > 0 ? 'critical' : 'high';
      duplicateCount += 1;
    } else if (truncated) {
      status = 'deviated';
      tier = 'non-standard';
      risk = redFlagHits.length > 0 ? 'critical' : 'high';
      deviatedCount += 1;
    } else if (
      redFlagHits.length === 0 &&
      missingRequiredTerms.length === 0 &&
      matchesPosition(preferredNorm, preferredTemplateNorm)
    ) {
      status = 'preferred';
      tier = 'preferred';
      matchedPositionId = rule.preferred.id;
      risk = 'low';
      escalationRole = undefined;
      preferredCount += 1;
    } else {
      const fallbacks = rule.fallbacks.slice(0, limits.maxFallbacksPerClause);
      let matchedFallback: ClausePosition | undefined;
      let matchedRank: number | undefined;

      for (let fIdx = 0; fIdx < fallbacks.length; fIdx += 1) {
        const fb = fallbacks[fIdx];
        if (!fb) continue;
        const fbNorm = normalizeClauseText(
          getPositionCanonicalText(fb, limits),
          limits.maxTextLength
        );
        const fbTemplateNorm = normalizeClauseText(
          getPositionTemplateText(fb, limits),
          limits.maxTextLength
        );
        if (matchesPosition(fbNorm, fbTemplateNorm)) {
          matchedFallback = fb;
          matchedRank = fIdx + 1;
          break;
        }
      }

      if (
        matchedFallback &&
        redFlagHits.length === 0 &&
        missingRequiredTerms.length === 0
      ) {
        status = 'fallback';
        tier = 'fallback';
        matchedPositionId = matchedFallback.id;
        matchedFallbackRank = matchedRank;
        risk = 'low';
        escalationRole = matchedFallback.approvalRole;
        fallbackCount += 1;
      } else {
        status = 'deviated';
        tier = 'non-standard';
        risk =
          redFlagHits.length > 0
            ? 'critical'
            : missingRequiredTerms.length > 0
              ? 'high'
              : 'medium';
        deviatedCount += 1;
      }
    }

    let wordDiff: readonly BlacklineToken[] = [];
    let diffTruncated = false;
    if (
      includeBlackline &&
      status !== 'preferred' &&
      preferredText.length > 0
    ) {
      const diff = computeWordBlackline(
        stripLeadingRuleHeadingLine(preferredText, rule),
        stripLeadingRuleHeadingLine(match.rawText, rule),
        limits,
        lcsBudget
      );
      ({ diffTruncated } = diff);
      wordDiff = diff.tokens;
      totalLcsCellsEvaluated += diff.cellsEvaluated;
      if (diff.budgetExceeded) budgetExceeded = true;
    }

    const entry: ClauseEvaluationResult = {
      anchorMethod: match.anchorMethod,
      blockIds: match.blockIds,
      clauseId: rule.clauseId,
      clauseOccurrenceId: match.clauseOccurrenceId,
      clauseVersion: match.clauseVersion,
      confidence: match.confidence,
      diffTruncated,
      duplicateCount: dupCount,
      endIndex: match.endIndex,
      escalationRole,
      fingerprint: match.fingerprint,
      isClauseContainer: match.isClauseContainer,
      lockMode: rule.lockMode,
      locked: match.locked,
      matchedFallbackRank,
      matchedPositionId,
      metadataStripped: match.metadataStripped,
      missingRequiredTerms,
      presence: rule.presence,
      rawText: match.rawText,
      redFlagHits,
      risk,
      startIndex: match.startIndex,
      status,
      tier,
      title: rule.title,
      versionDrifted,
      wordDiff,
    };
    results.push(entry);

    if (status !== 'preferred') {
      deviations.push(entry);
      if (escalationRole && (status !== 'fallback' || escalationRole)) {
        escalations.push({
          clauseId: rule.clauseId,
          reason:
            status === 'prohibited'
              ? `Prohibited clause "${rule.title}" detected.`
              : status === 'duplicate'
                ? `Duplicate occurrences (${dupCount + 1}) of clause "${rule.title}".`
                : redFlagHits.length > 0
                  ? `Red-flag terms (${redFlagHits.join(', ')}) in "${rule.title}".`
                  : status === 'fallback'
                    ? `Fallback #${matchedFallbackRank} used in "${rule.title}".`
                    : `Non-standard deviation in "${rule.title}".`,
          risk,
          role: escalationRole,
          title: rule.title,
        });
      }
    }
  }

  const unmatchedRedFlagHits: UnmatchedRedFlagHit[] = [];
  for (const section of matchReport.unclaimedSections ??
    matchReport.unrecognizedSections) {
    if (section.textTruncated) budgetExceeded = true;
    for (const rule of rulesById.values()) {
      for (const term of rule.redFlagTerms ?? []) {
        if (hasBoundaryPhrase(section.normalizedText, term)) {
          unmatchedRedFlagHits.push({
            blockIds: section.blockIds,
            clauseId: rule.clauseId,
            term,
          });
        }
      }
    }
  }

  return {
    budgetExceeded,
    candidateRulePairsEvaluated: matchReport.candidateRulePairsEvaluated,
    deviations,
    escalations,
    lcsCellsEvaluated: totalLcsCellsEvaluated,
    playbookId: playbook.id,
    playbookVersion: playbook.version,
    results,
    summary: {
      deviatedCount,
      duplicateCount,
      fallbackCount,
      metadataStrippedCount,
      missingCount,
      preferredCount,
      prohibitedCount,
      redFlagCount: redFlagCount + unmatchedRedFlagHits.length,
      requiresEscalation:
        escalations.length > 0 || unmatchedRedFlagHits.length > 0,
      totalRules: results.length,
      unrecognizedSectionCount: matchReport.unrecognizedSections.length,
    },
    unmatchedRedFlagHits,
    unrecognizedSections: matchReport.unrecognizedSections,
  };
}
