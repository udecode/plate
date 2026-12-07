import {
  CLAUSE_ELEMENT_TYPE,
  containsLockedNode,
  type DocumentClauseSection,
  extractBlocksRawText,
  extractBoldLeadIn,
  type ExtractionStats,
  extractNodeText,
  fingerprintClauseText,
  getHeadingLevel,
  isElementNode,
  LEADING_SECTION_NUMBER_RE,
  LEGAL_STOPWORDS,
  normalizeClauseText,
  normalizeHeadingTitle,
  type PlaybookClauseRule,
  type PlaybookDocumentInput,
  readOptionalString,
  type ResolvedPlaybookLimits,
} from './playbook-01';

export function extractDocumentSections(
  document: PlaybookDocumentInput,
  limits: ResolvedPlaybookLimits
): Readonly<{
  budgetExceeded: boolean;
  sections: readonly DocumentClauseSection[];
}> {
  const topBlocks = document.children;
  const cappedCount = Math.min(topBlocks.length, limits.maxBlocks);
  let budgetExceeded = topBlocks.length > limits.maxBlocks;
  const sections: DocumentClauseSection[] = [];

  let i = 0;
  while (i < cappedCount) {
    const block = topBlocks[i];
    if (!block) break;

    // Explicit `type: 'clause'` container is one atomic section.
    if (block.type === CLAUSE_ELEMENT_TYPE) {
      const firstChild = block.children.find(isElementNode);
      const headingText =
        firstChild && getHeadingLevel(firstChild) !== null
          ? extractNodeText(firstChild, 0, limits.maxNestingDepth, {
              remaining: 512,
            }).trim()
          : firstChild
            ? (extractBoldLeadIn(firstChild) ?? undefined)
            : undefined;
      const stats: ExtractionStats = { hasFields: false, truncated: false };
      const rawText = extractBlocksRawText([block], limits, 'value', stats);
      const normalizedText = normalizeClauseText(rawText, limits.maxTextLength);
      if (stats.truncated) budgetExceeded = true;
      const templateRawText = stats.hasFields
        ? extractBlocksRawText([block], limits, 'placeholder')
        : undefined;
      const templateNormalizedText = templateRawText
        ? normalizeClauseText(templateRawText, limits.maxTextLength)
        : undefined;
      sections.push({
        blockIds: typeof block.id === 'string' ? [block.id] : [],
        clauseId: readOptionalString(block, 'clauseId'),
        clauseOccurrenceId: readOptionalString(block, 'clauseOccurrenceId'),
        clauseVersion: readOptionalString(block, 'clauseVersion'),
        endIndex: i,
        fingerprint: fingerprintClauseText(rawText),
        ...(stats.hasFields ? { hasFields: true } : {}),
        ...(headingText ? { headingText } : {}),
        isClauseContainer: true,
        locked: containsLockedNode(block),
        normalizedText,
        rawText,
        startIndex: i,
        ...(templateNormalizedText ? { templateNormalizedText } : {}),
        ...(templateRawText ? { templateRawText } : {}),
        ...(stats.truncated ? { textTruncated: true } : {}),
      });
      i += 1;
      continue;
    }

    // Legacy contiguous blocks tagged with the same explicit clauseId.
    const explicitClauseId = readOptionalString(block, 'clauseId');
    if (explicitClauseId) {
      const explicitOccId = readOptionalString(block, 'clauseOccurrenceId');
      const start = i;
      let end = i;
      while (end + 1 < cappedCount) {
        const next = topBlocks[end + 1];
        if (!next || next.type === CLAUSE_ELEMENT_TYPE) break;
        const nextId = readOptionalString(next, 'clauseId');
        const nextOccId = readOptionalString(next, 'clauseOccurrenceId');
        if (nextId !== explicitClauseId) break;
        if (explicitOccId && nextOccId && nextOccId !== explicitOccId) break;
        end += 1;
      }
      const slice = topBlocks.slice(start, end + 1);
      const stats: ExtractionStats = { hasFields: false, truncated: false };
      const rawText = extractBlocksRawText(slice, limits, 'value', stats);
      if (stats.truncated) budgetExceeded = true;
      const templateRawText = stats.hasFields
        ? extractBlocksRawText(slice, limits, 'placeholder')
        : undefined;
      const templateNormalizedText = templateRawText
        ? normalizeClauseText(templateRawText, limits.maxTextLength)
        : undefined;
      sections.push({
        blockIds: slice
          .map((item) => item.id)
          .filter((id): id is string => typeof id === 'string'),
        clauseId: explicitClauseId,
        clauseOccurrenceId: explicitOccId,
        clauseVersion: readOptionalString(block, 'clauseVersion'),
        endIndex: end,
        fingerprint: fingerprintClauseText(rawText),
        ...(stats.hasFields ? { hasFields: true } : {}),
        isClauseContainer: false,
        locked: slice.some((item) => containsLockedNode(item)),
        normalizedText: normalizeClauseText(rawText, limits.maxTextLength),
        rawText,
        startIndex: start,
        ...(templateNormalizedText ? { templateNormalizedText } : {}),
        ...(templateRawText ? { templateRawText } : {}),
        ...(stats.truncated ? { textTruncated: true } : {}),
      });
      i = end + 1;
      continue;
    }

    // Untagged heading starts a flat leaf section until any next heading
    // (so a document title h1/h2 never swallows child clause h3 headings)
    // or explicit clause container.
    const headingLevel = getHeadingLevel(block);
    if (headingLevel !== null) {
      const start = i;
      let end = i;
      while (end + 1 < cappedCount) {
        const next = topBlocks[end + 1];
        if (!next || next.type === CLAUSE_ELEMENT_TYPE) break;
        if (readOptionalString(next, 'clauseId')) break;
        if (getHeadingLevel(next) !== null) break;
        end += 1;
      }
      const slice = topBlocks.slice(start, end + 1);
      const headingRaw = extractNodeText(block, 0, limits.maxNestingDepth, {
        remaining: 512,
      }).trim();
      const bodySlice = slice.slice(1);
      const stats: ExtractionStats = { hasFields: false, truncated: false };
      const bodyRaw =
        bodySlice.length > 0
          ? extractBlocksRawText(bodySlice, limits, 'value', stats)
          : headingRaw;
      if (stats.truncated) budgetExceeded = true;
      const templateRawText =
        stats.hasFields && bodySlice.length > 0
          ? extractBlocksRawText(bodySlice, limits, 'placeholder')
          : undefined;
      const templateNormalizedText = templateRawText
        ? normalizeClauseText(templateRawText, limits.maxTextLength)
        : undefined;
      const fullRaw = extractBlocksRawText(slice, limits);
      sections.push({
        blockIds: slice
          .map((item) => item.id)
          .filter((id): id is string => typeof id === 'string'),
        endIndex: end,
        fingerprint: fingerprintClauseText(fullRaw),
        ...(stats.hasFields ? { hasFields: true } : {}),
        headingText: headingRaw,
        isClauseContainer: false,
        locked: slice.some((item) => containsLockedNode(item)),
        normalizedText: normalizeClauseText(bodyRaw, limits.maxTextLength),
        rawText: bodyRaw,
        startIndex: start,
        ...(templateNormalizedText ? { templateNormalizedText } : {}),
        ...(templateRawText ? { templateRawText } : {}),
        ...(stats.truncated ? { textTruncated: true } : {}),
      });
      i = end + 1;
      continue;
    }

    // Standalone untagged block (or bold numbered lead-in paragraph).
    const stats: ExtractionStats = { hasFields: false, truncated: false };
    const rawText = extractBlocksRawText([block], limits, 'value', stats);
    const normalizedText = normalizeClauseText(rawText, limits.maxTextLength);
    if (stats.truncated) budgetExceeded = true;
    if (normalizedText.length > 0) {
      const boldLead = extractBoldLeadIn(block);
      const templateRawText = stats.hasFields
        ? extractBlocksRawText([block], limits, 'placeholder')
        : undefined;
      const templateNormalizedText = templateRawText
        ? normalizeClauseText(templateRawText, limits.maxTextLength)
        : undefined;
      sections.push({
        blockIds: typeof block.id === 'string' ? [block.id] : [],
        endIndex: i,
        fingerprint: fingerprintClauseText(rawText),
        ...(stats.hasFields ? { hasFields: true } : {}),
        ...(boldLead ? { headingText: boldLead } : {}),
        isClauseContainer: false,
        locked: containsLockedNode(block),
        normalizedText,
        rawText,
        startIndex: i,
        ...(templateNormalizedText ? { templateNormalizedText } : {}),
        ...(templateRawText ? { templateRawText } : {}),
        ...(stats.truncated ? { textTruncated: true } : {}),
      });
    }
    i += 1;
  }

  return { budgetExceeded, sections };
}

function tokenizeForSimilarity(normalizedText: string): readonly string[] {
  const rawTokens = normalizedText.match(/[a-z0-9]+(?:[.%-][a-z0-9]+)*/g) ?? [];
  const filtered: string[] = [];

  for (const token of rawTokens) {
    if (token.length < 2) continue;
    if (LEGAL_STOPWORDS.has(token)) continue;
    filtered.push(token);
  }

  return filtered;
}

export type TokenProfile = Readonly<{
  bigrams: ReadonlySet<string>;
  tokenCount: number;
  unigrams: ReadonlySet<string>;
}>;

export function buildTokenProfile(normalizedText: string): TokenProfile {
  const tokens = tokenizeForSimilarity(normalizedText);
  const unigrams = new Set<string>(tokens);
  const bigrams = new Set<string>();

  for (let i = 0; i + 1 < tokens.length; i += 1) {
    bigrams.add(`${tokens[i]} ${tokens[i + 1]}`);
  }

  return {
    bigrams,
    tokenCount: tokens.length,
    unigrams,
  };
}

function diceSimilarity(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>
): number {
  if (left.size === 0 || right.size === 0) return 0;

  let intersection = 0;
  const [smaller, larger] =
    left.size <= right.size ? [left, right] : [right, left];

  for (const item of smaller) {
    if (larger.has(item)) intersection += 1;
  }

  return (2 * intersection) / (left.size + right.size);
}

export function computeCombinedSimilarity(
  candidate: TokenProfile,
  target: TokenProfile
): number {
  const uni = diceSimilarity(candidate.unigrams, target.unigrams);
  const bi = diceSimilarity(candidate.bigrams, target.bigrams);

  return 0.65 * uni + 0.35 * bi;
}

function stripOptionalHeadingPrefix(
  normalizedText: string,
  ruleTitle: string,
  aliases: readonly string[] | undefined
): string {
  const candidates = [ruleTitle, ...(aliases ?? [])]
    .map((item) => normalizeHeadingTitle(item))
    .filter((item) => item.length > 0);

  const withoutNum = normalizedText.replace(LEADING_SECTION_NUMBER_RE, '');

  for (const heading of candidates) {
    for (const sep of ['.', ':', ' - ', ' ']) {
      const prefix = `${heading}${sep}`;
      if (withoutNum.startsWith(prefix)) {
        return withoutNum.slice(prefix.length).trim();
      }
    }
  }

  return normalizedText;
}

export function matchesRulePositionText(
  sectionNormalizedText: string,
  sectionRawText: string,
  rule: PlaybookClauseRule,
  positionNormalizedText: string
): boolean {
  if (positionNormalizedText.length === 0) return false;

  if (sectionNormalizedText === positionNormalizedText) return true;

  // Handle clause container whose first child is the clause heading while the
  // position text stores body only (or vice versa, e.g. heading-anchored
  // section against a position whose `blocks` include the clause heading).
  const strippedSection = stripOptionalHeadingPrefix(
    sectionNormalizedText,
    rule.title,
    rule.aliases
  );
  const strippedPosition = stripOptionalHeadingPrefix(
    positionNormalizedText,
    rule.title,
    rule.aliases
  );
  if (
    strippedSection === positionNormalizedText ||
    sectionNormalizedText === strippedPosition ||
    (strippedSection.length > 0 && strippedSection === strippedPosition)
  ) {
    return true;
  }

  const lines = sectionRawText
    .split('\n')
    .map((line) => normalizeClauseText(line))
    .filter((line) => line.length > 0);
  if (lines.length > 1) {
    const firstHeading = normalizeHeadingTitle(lines[0] ?? '');
    const titleSet = new Set(
      [rule.title, ...(rule.aliases ?? [])].map((t) => normalizeHeadingTitle(t))
    );
    if (titleSet.has(firstHeading)) {
      const bodyOnly = lines.slice(1).join(' ');
      if (
        bodyOnly === positionNormalizedText ||
        bodyOnly === strippedPosition
      ) {
        return true;
      }
    }
  }

  return false;
}

export function hasBoundaryPhrase(
  normalizedText: string,
  rawTerm: string
): boolean {
  const needle = normalizeClauseText(rawTerm, 512);
  if (needle.length === 0) return false;

  let start = 0;
  while (start < normalizedText.length) {
    const idx = normalizedText.indexOf(needle, start);
    if (idx === -1) return false;

    const beforeChar = idx > 0 ? (normalizedText[idx - 1] ?? '') : '';
    const afterChar =
      idx + needle.length < normalizedText.length
        ? (normalizedText[idx + needle.length] ?? '')
        : '';
    const beforeOk = beforeChar === '' || !/[a-z0-9]/i.test(beforeChar);
    const afterOk = afterChar === '' || !/[a-z0-9]/i.test(afterChar);

    if (beforeOk && afterOk) return true;
    start = idx + 1;
  }

  return false;
}
