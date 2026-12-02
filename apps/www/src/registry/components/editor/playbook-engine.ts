/**
 * Pure zero-dependency legal clause playbook evaluation, stripped-DOCX fuzzy
 * re-anchoring, bounded word-level blackline diffing, and slot-safe fallback
 * swap planning engine.
 *
 * Kept strictly import-free (ES2023 + DOM, zero Node APIs) so identical bytes
 * run in MIT copied registry UI, Pro Cloudflare Workers, and Business server
 * security kernels.
 */

export type PlaybookTextNode = Readonly<{
  [key: string]: unknown;
  text: string;
}>;

export type PlaybookElementNode = Readonly<{
  [key: string]: unknown;
  children: readonly PlaybookNode[];
  id?: string;
  type: string;
}>;

export type PlaybookNode = PlaybookElementNode | PlaybookTextNode;

export type PlaybookDocumentInput = Readonly<{
  children: readonly PlaybookElementNode[];
  roots?: Readonly<Record<string, readonly PlaybookElementNode[]>>;
}>;

export type ClausePresence = 'optional' | 'prohibited' | 'required';

export type ClauseLockMode = 'locked' | 'propose-only' | 'unlocked';

export type ClauseTier = 'fallback' | 'non-standard' | 'preferred';

export type ClauseStatus =
  | 'deviated'
  | 'duplicate'
  | 'fallback'
  | 'missing'
  | 'preferred'
  | 'prohibited';

export type ClauseRisk = 'critical' | 'high' | 'low' | 'medium';

export type ClauseAnchorMethod =
  | 'clause-container'
  | 'exact-text'
  | 'heading'
  | 'missing'
  | 'similarity';

export type ClausePosition = Readonly<{
  approvalRole?: string;
  blocks?: readonly PlaybookElementNode[];
  id: string;
  label: string;
  rationale?: string;
  text?: string;
}>;

export type PlaybookClauseRule = Readonly<{
  aliases?: readonly string[];
  clauseId: string;
  escalationRole?: string;
  fallbacks: readonly ClausePosition[];
  lockMode: ClauseLockMode;
  preferred: ClausePosition;
  presence: ClausePresence;
  redFlagTerms?: readonly string[];
  requiredTerms?: readonly string[];
  title: string;
}>;

export type PlaybookMatterScope = Readonly<{
  clientId?: string;
  ethicalWallBarrier?: string;
  matterId?: string;
  practiceGroup?: string;
}>;

export type ClausePlaybook = Readonly<{
  clauses: readonly PlaybookClauseRule[];
  description?: string;
  id: string;
  matterScope?: PlaybookMatterScope;
  name: string;
  version: string;
}>;

export type PlaybookLimits = Readonly<{
  maxBlocks?: number;
  maxCandidateRulePairs?: number;
  maxClauses?: number;
  maxFallbacksPerClause?: number;
  maxLcsTokens?: number;
  maxNestingDepth?: number;
  maxTextLength?: number;
  maxTotalLcsCells?: number;
}>;

export type ResolvedPlaybookLimits = Readonly<{
  maxBlocks: number;
  maxCandidateRulePairs: number;
  maxClauses: number;
  maxFallbacksPerClause: number;
  maxLcsTokens: number;
  maxNestingDepth: number;
  maxTextLength: number;
  maxTotalLcsCells: number;
}>;

export const DEFAULT_PLAYBOOK_LIMITS: ResolvedPlaybookLimits = {
  maxBlocks: 2000,
  maxCandidateRulePairs: 25_000,
  maxClauses: 256,
  maxFallbacksPerClause: 16,
  maxLcsTokens: 512,
  maxNestingDepth: 32,
  maxTextLength: 32_768,
  maxTotalLcsCells: 2_000_000,
};

export type BlacklineTokenKind = 'equal' | 'insert' | 'delete';

export type BlacklineToken = Readonly<{
  kind: BlacklineTokenKind;
  text: string;
}>;

export type BlacklineResult = Readonly<{
  budgetExceeded: boolean;
  cellsEvaluated: number;
  diffTruncated: boolean;
  tokens: readonly BlacklineToken[];
}>;

export type DocumentClauseSection = Readonly<{
  blockIds: readonly string[];
  clauseId?: string;
  clauseOccurrenceId?: string;
  clauseVersion?: string;
  endIndex: number;
  fingerprint: string;
  hasFields?: boolean;
  headingText?: string;
  isClauseContainer: boolean;
  locked: boolean;
  normalizedText: string;
  rawText: string;
  startIndex: number;
  templateNormalizedText?: string;
  templateRawText?: string;
  textTruncated?: boolean;
}>;

export type ClauseMatch = Readonly<{
  anchorMethod: ClauseAnchorMethod;
  blockIds: readonly string[];
  clauseId: string;
  clauseOccurrenceId?: string;
  clauseVersion?: string;
  confidence: number;
  duplicateOccurrences?: readonly DocumentClauseSection[];
  endIndex: number;
  fingerprint: string;
  hasFields?: boolean;
  isClauseContainer: boolean;
  locked: boolean;
  metadataStripped: boolean;
  normalizedText: string;
  rawText: string;
  startIndex: number;
  templateNormalizedText?: string;
  templateRawText?: string;
  textTruncated?: boolean;
}>;

export type ClauseMatchReport = Readonly<{
  budgetExceeded: boolean;
  candidateRulePairsEvaluated: number;
  matches: readonly ClauseMatch[];
  unclaimedSections?: readonly DocumentClauseSection[];
  unrecognizedSections: readonly DocumentClauseSection[];
}>;

export type PlaybookMatchOptions = Readonly<{
  limits?: PlaybookLimits;
  minMargin?: number;
  minSimilarity?: number;
  minSimilarityTokens?: number;
}>;

export type PlaybookEvaluateOptions = PlaybookMatchOptions &
  Readonly<{
    includeBlackline?: boolean;
  }>;

export type ClauseEvaluationResult = Readonly<{
  anchorMethod: ClauseAnchorMethod;
  blockIds: readonly string[];
  clauseId: string;
  clauseOccurrenceId?: string;
  clauseVersion?: string;
  confidence: number;
  diffTruncated: boolean;
  duplicateCount: number;
  endIndex: number;
  escalationRole?: string;
  fingerprint: string;
  isClauseContainer: boolean;
  lockMode: ClauseLockMode;
  locked: boolean;
  matchedFallbackRank?: number;
  matchedPositionId?: string;
  metadataStripped: boolean;
  missingRequiredTerms: readonly string[];
  presence: ClausePresence;
  rawText: string;
  redFlagHits: readonly string[];
  risk: ClauseRisk;
  startIndex: number;
  status: ClauseStatus;
  tier?: ClauseTier;
  title: string;
  versionDrifted: boolean;
  wordDiff: readonly BlacklineToken[];
}>;

export type PlaybookEscalation = Readonly<{
  clauseId: string;
  reason: string;
  risk: ClauseRisk;
  role: string;
  title: string;
}>;

export type PlaybookEvaluationSummary = Readonly<{
  deviatedCount: number;
  duplicateCount: number;
  fallbackCount: number;
  metadataStrippedCount: number;
  missingCount: number;
  preferredCount: number;
  prohibitedCount: number;
  redFlagCount: number;
  requiresEscalation: boolean;
  totalRules: number;
  unrecognizedSectionCount: number;
}>;

export type UnmatchedRedFlagHit = Readonly<{
  blockIds: readonly string[];
  clauseId: string;
  term: string;
}>;

export type PlaybookEvaluation = Readonly<{
  budgetExceeded: boolean;
  candidateRulePairsEvaluated: number;
  deviations: readonly ClauseEvaluationResult[];
  escalations: readonly PlaybookEscalation[];
  lcsCellsEvaluated: number;
  playbookId: string;
  playbookVersion: string;
  results: readonly ClauseEvaluationResult[];
  summary: PlaybookEvaluationSummary;
  unmatchedRedFlagHits: readonly UnmatchedRedFlagHit[];
  unrecognizedSections: readonly DocumentClauseSection[];
}>;

export type BuildClauseContainerOptions = Readonly<{
  clauseOccurrenceId?: string;
  fieldValues?: Readonly<Record<string, unknown>>;
  idFactory?: (prefix: string, index: number) => string;
  locked?: boolean;
  playbookVersion?: string;
}>;

export type FieldTransferRecord = Readonly<{
  kind: string;
  name: string;
  reason?: string;
  value: unknown;
}>;

export type PlanFallbackSwapOptions = Readonly<{
  clauseOccurrenceId?: string;
  idFactory?: (prefix: string, index: number) => string;
}>;

export type FallbackSwapPlan = Readonly<{
  clauseId: string;
  clauseOccurrenceId: string;
  clauseVersion: string;
  expectedFingerprint: string;
  fieldsDropped: readonly FieldTransferRecord[];
  fieldsPreserved: readonly FieldTransferRecord[];
  positionId: string;
  replacementNode: PlaybookElementNode;
  targetBlockIds: readonly string[];
  targetEndIndex: number;
  targetStartIndex: number;
}>;

const CLAUSE_ELEMENT_TYPE = 'clause';
const FIELD_ELEMENT_TYPE = 'field';
const HEADING_TYPES = new Map<string, number>([
  ['h1', 1],
  ['h2', 2],
  ['h3', 3],
  ['h4', 4],
  ['h5', 5],
  ['h6', 6],
]);

const LEGAL_STOPWORDS = new Set([
  'a',
  'agreement',
  'all',
  'an',
  'and',
  'any',
  'are',
  'as',
  'at',
  'be',
  'by',
  'each',
  'for',
  'from',
  'has',
  'have',
  'herein',
  'in',
  'is',
  'it',
  'its',
  'may',
  'of',
  'on',
  'or',
  'parties',
  'party',
  'section',
  'shall',
  'such',
  'that',
  'the',
  'their',
  'this',
  'to',
  'under',
  'will',
  'with',
]);

const FORMAT_AND_ZERO_WIDTH_RE =
  /[\p{Default_Ignorable_Code_Point}\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/gu;
const SMART_DOUBLE_QUOTES_RE = /[\u201C\u201D\u201E\u201F\u00AB\u00BB]/gu;
const SMART_SINGLE_QUOTES_RE = /[\u2018\u2019\u201A\u201B]/gu;
const DASH_VARIANTS_RE = /[\u2010-\u2015\u2212]/gu;
const WHITESPACE_RE =
  /[\s\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+/gu;
const LEADING_SECTION_NUMBER_RE =
  /^(?:(?:section|article|clause)\s+)?(?:\d+(?:\.\d+)*|[a-z])(?:[.)]|:)?\s+/i;

const FORBIDDEN_KEYS = new Set([
  '__proto__',
  'approvalRole',
  'constructor',
  'escalationRole',
  'internalNotes',
  'playbookMeta',
  'prototype',
  'rationale',
  'tier',
]);

function resolveLimits(limits?: PlaybookLimits): ResolvedPlaybookLimits {
  return {
    maxBlocks: clampPositiveInt(
      limits?.maxBlocks,
      DEFAULT_PLAYBOOK_LIMITS.maxBlocks
    ),
    maxCandidateRulePairs: clampPositiveInt(
      limits?.maxCandidateRulePairs,
      DEFAULT_PLAYBOOK_LIMITS.maxCandidateRulePairs
    ),
    maxClauses: clampPositiveInt(
      limits?.maxClauses,
      DEFAULT_PLAYBOOK_LIMITS.maxClauses
    ),
    maxFallbacksPerClause: clampPositiveInt(
      limits?.maxFallbacksPerClause,
      DEFAULT_PLAYBOOK_LIMITS.maxFallbacksPerClause
    ),
    maxLcsTokens: clampPositiveInt(
      limits?.maxLcsTokens,
      DEFAULT_PLAYBOOK_LIMITS.maxLcsTokens
    ),
    maxNestingDepth: clampPositiveInt(
      limits?.maxNestingDepth,
      DEFAULT_PLAYBOOK_LIMITS.maxNestingDepth
    ),
    maxTextLength: clampPositiveInt(
      limits?.maxTextLength,
      DEFAULT_PLAYBOOK_LIMITS.maxTextLength
    ),
    maxTotalLcsCells: clampPositiveInt(
      limits?.maxTotalLcsCells,
      DEFAULT_PLAYBOOK_LIMITS.maxTotalLcsCells
    ),
  };
}

function clampPositiveInt(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
    return fallback;
  }

  return Math.floor(value);
}

function isElementNode(node: unknown): node is PlaybookElementNode {
  return (
    typeof node === 'object' &&
    node !== null &&
    typeof (node as { type?: unknown }).type === 'string' &&
    Array.isArray((node as { children?: unknown }).children)
  );
}

function isTextNode(node: unknown): node is PlaybookTextNode {
  return (
    typeof node === 'object' &&
    node !== null &&
    typeof (node as { text?: unknown }).text === 'string'
  );
}

function formatInlineFieldText(node: PlaybookElementNode): string {
  const { value } = node;

  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  if (Array.isArray(value) && value.length > 0) {
    const items = value
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
    if (items.length > 0) return items.join(', ');
  }

  const label =
    typeof node.name === 'string' && node.name.trim().length > 0
      ? node.name.trim()
      : typeof node.label === 'string' && node.label.trim().length > 0
        ? node.label.trim()
        : 'field';

  return `[${label}]`;
}

/**
 * Normalizes clause prose for deterministic comparison and term matching:
 * Unicode NFKC, stripping zero-width/format characters, unifying typographic
 * quotes/dashes/spaces, collapsing whitespace, and lowercasing. Preserves
 * decimals, section numbers, and negation words.
 */
export function normalizeClauseText(
  text: string,
  maxLength = DEFAULT_PLAYBOOK_LIMITS.maxTextLength
): string {
  const bounded = text.length > maxLength ? text.slice(0, maxLength) : text;

  return bounded
    .normalize('NFKC')
    .replace(FORMAT_AND_ZERO_WIDTH_RE, '')
    .replace(SMART_DOUBLE_QUOTES_RE, '"')
    .replace(SMART_SINGLE_QUOTES_RE, "'")
    .replace(DASH_VARIANTS_RE, '-')
    .replace(WHITESPACE_RE, ' ')
    .trim()
    .toLowerCase();
}

function normalizeHeadingTitle(text: string): string {
  const normalized = normalizeClauseText(text, 512)
    .replace(LEADING_SECTION_NUMBER_RE, '')
    .replace(/[.:;\-\s]+$/g, '')
    .trim();

  return normalized;
}

/**
 * Fast non-cryptographic FNV-1a 64-bit hex fingerprint for UI caching and
 * live-editor staleness detection. Never use for security receipts, audit
 * chains, or clause equivalence classification (use normalized string equality
 * or WebCrypto SHA-256 instead).
 */
export function fingerprintClauseText(text: string): string {
  const normalized = normalizeClauseText(text);
  let hash = 0xcb_f2_9c_e4_84_22_23_25n;
  const prime = 0x1_00_00_00_01_b3n;
  const mask = 0xff_ff_ff_ff_ff_ff_ff_ffn;

  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= BigInt(normalized.charCodeAt(i));
    hash = (hash * prime) & mask;
  }

  return hash.toString(16).padStart(16, '0');
}

function formatInlineFieldPlaceholder(node: PlaybookElementNode): string {
  const label =
    typeof node.name === 'string' && node.name.trim().length > 0
      ? node.name.trim()
      : typeof node.label === 'string' && node.label.trim().length > 0
        ? node.label.trim()
        : 'field';

  return `[${label}]`;
}

type ExtractionStats = {
  hasFields: boolean;
  truncated: boolean;
};

function containsLockedNode(node: PlaybookNode, depth = 0): boolean {
  if (depth > 32 || !isElementNode(node)) return false;
  if (node.locked === true) return true;
  return node.children.some((child) => containsLockedNode(child, depth + 1));
}

function extractNodeText(
  node: PlaybookNode,
  depth: number,
  maxDepth: number,
  budget: { remaining: number },
  fieldMode: 'placeholder' | 'value' = 'value',
  stats?: ExtractionStats
): string {
  if (depth > maxDepth) {
    if (stats) stats.truncated = true;
    return '';
  }

  if (isTextNode(node)) {
    if (node.text.length === 0) return '';
    if (budget.remaining <= 0) {
      if (stats) stats.truncated = true;
      return '';
    }
    if (node.text.length > budget.remaining) {
      if (stats) stats.truncated = true;
      const slice = node.text.slice(0, budget.remaining);
      budget.remaining = 0;
      return slice;
    }
    budget.remaining -= node.text.length;
    return node.text;
  }

  if (!isElementNode(node)) return '';

  if (node.type === FIELD_ELEMENT_TYPE) {
    if (stats) stats.hasFields = true;
    const rendered =
      fieldMode === 'placeholder'
        ? formatInlineFieldPlaceholder(node)
        : formatInlineFieldText(node);
    if (rendered.length === 0) return '';
    if (budget.remaining <= 0) {
      if (stats) stats.truncated = true;
      return '';
    }
    if (rendered.length > budget.remaining) {
      if (stats) stats.truncated = true;
      const slice = rendered.slice(0, budget.remaining);
      budget.remaining = 0;
      return slice;
    }
    budget.remaining -= rendered.length;
    return rendered;
  }

  const parts: string[] = [];
  for (const child of node.children) {
    const text = extractNodeText(
      child,
      depth + 1,
      maxDepth,
      budget,
      fieldMode,
      stats
    );
    if (text.length > 0) parts.push(text);
    if (budget.remaining <= 0 && stats?.truncated) break;
  }

  return parts.join('');
}

/**
 * Extracts raw text from a single element or clause container using the same
 * field-aware, newline-separated traversal as playbook evaluation.
 */
export function extractPlaybookNodeText(
  node: PlaybookElementNode,
  maxTextLength = DEFAULT_PLAYBOOK_LIMITS.maxTextLength
): string {
  const limits = resolveLimits({ maxTextLength });
  return extractBlocksRawText([node], limits, 'value');
}

function extractBlocksRawText(
  blocks: readonly PlaybookElementNode[],
  limits: ResolvedPlaybookLimits,
  fieldMode: 'placeholder' | 'value' = 'value',
  stats?: ExtractionStats
): string {
  const budget = { remaining: limits.maxTextLength };
  const lines: string[] = [];

  for (const block of blocks) {
    if (block.type === CLAUSE_ELEMENT_TYPE) {
      const inner = block.children.filter(isElementNode);
      const text = extractBlocksRawText(
        inner,
        {
          ...limits,
          maxTextLength: budget.remaining,
        },
        fieldMode,
        stats
      );
      if (text.length > 0) {
        lines.push(text);
        budget.remaining = Math.max(0, budget.remaining - (text.length + 1));
      }
      if (budget.remaining <= 0 && stats?.truncated) break;
      continue;
    }

    const line = extractNodeText(
      block,
      0,
      limits.maxNestingDepth,
      budget,
      fieldMode,
      stats
    ).trim();
    if (line.length > 0) {
      lines.push(line);
      budget.remaining = Math.max(0, budget.remaining - 1);
    }
    if (budget.remaining <= 0 && stats?.truncated) break;
  }

  return lines.join('\n');
}

function getPositionTemplateText(
  position: ClausePosition,
  limits: ResolvedPlaybookLimits
): string {
  if (position.blocks && position.blocks.length > 0) {
    return extractBlocksRawText(position.blocks, limits, 'placeholder');
  }

  return position.text ?? '';
}

/**
 * Derives canonical plain text for a `ClausePosition` from `blocks` when
 * present, falling back to `text`, so `blocks` and `text` never disagree.
 */
export function getPositionCanonicalText(
  position: ClausePosition,
  limits: PlaybookLimits = DEFAULT_PLAYBOOK_LIMITS
): string {
  const resolved = resolveLimits(limits);

  if (position.blocks && position.blocks.length > 0) {
    return extractBlocksRawText(position.blocks, resolved);
  }

  return position.text ?? '';
}

function getHeadingLevel(node: PlaybookElementNode): number | null {
  const byType = HEADING_TYPES.get(node.type);
  if (byType !== undefined) return byType;

  if (node.type === 'heading' && typeof node.level === 'number') {
    const level = Math.floor(node.level);
    if (level >= 1 && level <= 6) return level;
  }

  return null;
}

function extractBoldLeadIn(node: PlaybookElementNode): string | null {
  if (node.type !== 'p' && node.type !== 'paragraph') return null;

  const first = node.children[0];
  if (!isTextNode(first) || first.bold !== true) return null;

  const candidate = first.text.trim();
  if (candidate.length < 3 || candidate.length > 100) return null;

  const normalized = normalizeHeadingTitle(candidate);
  return normalized.length >= 3 ? normalized : null;
}

function readOptionalString(
  obj: Readonly<Record<string, unknown>>,
  key: string
): string | undefined {
  const value = obj[key];
  return typeof value === 'string' && value.trim().length > 0
    ? value.trim()
    : undefined;
}

function extractDocumentSections(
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

type TokenProfile = Readonly<{
  bigrams: ReadonlySet<string>;
  tokenCount: number;
  unigrams: ReadonlySet<string>;
}>;

function buildTokenProfile(normalizedText: string): TokenProfile {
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

function computeCombinedSimilarity(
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

function matchesRulePositionText(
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

function hasBoundaryPhrase(normalizedText: string, rawTerm: string): boolean {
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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function cloneNodeWithFreshIds(
  node: PlaybookNode,
  idFactory: (prefix: string, index: number) => string,
  counter: { count: number },
  fieldIdRemap: Map<string, string>,
  depth: number,
  maxDepth: number
): PlaybookNode {
  if (depth > maxDepth || !isElementNode(node)) {
    return isTextNode(node) ? { ...node } : node;
  }

  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (FORBIDDEN_KEYS.has(key) || key === 'children' || key === 'id') continue;
    if (node.type === FIELD_ELEMENT_TYPE && key === 'fieldId') continue;
    out[key] = value;
  }

  if (node.type === FIELD_ELEMENT_TYPE) {
    const fieldIndex = counter.count;
    counter.count += 1;
    const freshFieldId = idFactory('fld', fieldIndex);
    if (typeof node.fieldId === 'string' && node.fieldId.length > 0) {
      fieldIdRemap.set(node.fieldId, freshFieldId);
    }
    out.fieldId = freshFieldId;
  }

  out.children = node.children.map((child) =>
    cloneNodeWithFreshIds(
      child,
      idFactory,
      counter,
      fieldIdRemap,
      depth + 1,
      maxDepth
    )
  );

  return out as PlaybookElementNode;
}

function remapFieldConditions(
  node: PlaybookNode,
  fieldIdRemap: ReadonlyMap<string, string>,
  depth: number,
  maxDepth: number
): PlaybookNode {
  if (depth > maxDepth || !isElementNode(node)) return node;

  const remappedChildren = node.children.map((child) =>
    remapFieldConditions(child, fieldIdRemap, depth + 1, maxDepth)
  );

  if (node.type === FIELD_ELEMENT_TYPE && isPlainRecord(node.condition)) {
    return {
      ...node,
      children: remappedChildren,
      condition: remapConditionObject(node.condition, fieldIdRemap, 0),
    };
  }

  return {
    ...node,
    children: remappedChildren,
  };
}

function remapConditionObject(
  condition: Record<string, unknown>,
  remap: ReadonlyMap<string, string>,
  depth: number
): Record<string, unknown> {
  if (depth > 8) return condition;
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(condition)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    if (key === 'ref' && typeof value === 'string' && remap.has(value)) {
      next[key] = remap.get(value);
    } else if ((key === 'all' || key === 'any') && Array.isArray(value)) {
      next[key] = value.map((item) =>
        isPlainRecord(item)
          ? remapConditionObject(item, remap, depth + 1)
          : item
      );
    } else {
      next[key] = value;
    }
  }
  return next;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidIsoCalendarDate(value: string): boolean {
  if (!ISO_DATE_RE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value)
  );
}

function readFieldOptionValues(
  fieldNode: PlaybookElementNode
): readonly string[] {
  if (!Array.isArray(fieldNode.options)) return [];
  const values: string[] = [];
  for (const opt of fieldNode.options) {
    if (isPlainRecord(opt) && typeof opt.value === 'string') {
      values.push(opt.value);
    } else if (typeof opt === 'string') {
      values.push(opt);
    }
  }
  return values;
}

/**
 * Validates whether a transferred inline `field` value satisfies Plate's
 * `fitsField` contract (`kind`, `options`, `max`, strict ISO calendar date,
 * no `-0`, no line breaks in `text`, no duplicate `multiple` entries).
 */
export function isFieldValueCompatible(
  fieldNode: PlaybookElementNode,
  value: unknown
): boolean {
  if (value === undefined) return true;
  if (value === null) return false;
  const kind = typeof fieldNode.kind === 'string' ? fieldNode.kind : 'text';

  switch (kind) {
    case 'boolean':
    case 'checkbox': {
      return typeof value === 'boolean';
    }
    case 'number': {
      return (
        typeof value === 'number' &&
        Number.isFinite(value) &&
        !Object.is(value, -0)
      );
    }
    case 'choice': {
      if (typeof value !== 'string') return false;
      const options = readFieldOptionValues(fieldNode);
      return options.includes(value);
    }
    case 'multiple': {
      if (!Array.isArray(value)) return false;
      if (!value.every((item): item is string => typeof item === 'string')) {
        return false;
      }
      if (
        typeof fieldNode.max === 'number' &&
        Number.isInteger(fieldNode.max) &&
        fieldNode.max >= 1 &&
        value.length > fieldNode.max
      ) {
        return false;
      }
      const allowed = new Set(readFieldOptionValues(fieldNode));
      const seen = new Set<string>();
      for (const entry of value) {
        if (!allowed.has(entry) || seen.has(entry)) return false;
        seen.add(entry);
      }
      return true;
    }
    case 'date': {
      return typeof value === 'string' && isValidIsoCalendarDate(value);
    }
    case 'text': {
      return typeof value === 'string' && !/[\n\r]/.test(value);
    }
    default: {
      return typeof value === 'string';
    }
  }
}

type ExtractedFieldSlot = Readonly<{
  kind: string;
  name: string;
  value: unknown;
}>;

function collectNamedFieldValues(
  nodes: readonly PlaybookNode[],
  depth: number,
  maxDepth: number,
  out: ExtractedFieldSlot[]
): void {
  if (depth > maxDepth) return;
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    if (node.type === FIELD_ELEMENT_TYPE) {
      const name = readOptionalString(node, 'name');
      if (name && node.value !== undefined) {
        out.push({
          kind: typeof node.kind === 'string' ? node.kind : 'text',
          name,
          value: node.value,
        });
      }
      continue;
    }
    collectNamedFieldValues(node.children, depth + 1, maxDepth, out);
  }
}

function hydrateNamedFieldValues(
  node: PlaybookNode,
  availableByName: Map<string, ExtractedFieldSlot[]>,
  preserved: FieldTransferRecord[],
  dropped: FieldTransferRecord[],
  depth: number,
  maxDepth: number
): PlaybookNode {
  if (depth > maxDepth || !isElementNode(node)) return node;

  if (node.type === FIELD_ELEMENT_TYPE) {
    const name = readOptionalString(node, 'name');
    if (name) {
      const queue = availableByName.get(name);
      const slot = queue?.shift();
      if (slot) {
        if (isFieldValueCompatible(node, slot.value)) {
          preserved.push({
            kind: typeof node.kind === 'string' ? node.kind : 'text',
            name,
            value: slot.value,
          });
          return {
            ...node,
            value: slot.value,
          };
        }
        dropped.push({
          kind: slot.kind,
          name,
          reason: `Incompatible target field kind "${typeof node.kind === 'string' ? node.kind : 'text'}".`,
          value: slot.value,
        });
      }
    }
    return node;
  }

  return {
    ...node,
    children: node.children.map((child) =>
      hydrateNamedFieldValues(
        child,
        availableByName,
        preserved,
        dropped,
        depth + 1,
        maxDepth
      )
    ),
  };
}

function defaultIdFactory(prefix: string, index: number): string {
  return `${prefix}_${Date.now().toString(36)}_${index.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Builds a registry-owned `type: 'clause'` container element carrying ONLY
 * opaque identifiers (`clauseId`, `clauseVersion`, `clauseOccurrenceId`) and
 * never internal strategy (`tier` or `rationale`).
 */
export function buildClauseContainer(
  rule: PlaybookClauseRule,
  position: ClausePosition,
  options?: BuildClauseContainerOptions
): PlaybookElementNode {
  const idFactory = options?.idFactory ?? defaultIdFactory;
  const counter = { count: 0 };
  const fieldIdRemap = new Map<string, string>();
  const occurrenceId =
    options?.clauseOccurrenceId ??
    `occ_${rule.clauseId}_${fingerprintClauseText(`${rule.clauseId}:${position.id}`).slice(0, 8)}`;

  const rawChildren: readonly PlaybookElementNode[] =
    position.blocks && position.blocks.length > 0
      ? position.blocks
      : [
          {
            children: [{ text: rule.title }],
            level: 3,
            type: 'heading',
          },
          ...(position.text ?? '')
            .split(/\n{2,}/)
            .map((para) => para.trim())
            .filter((para) => para.length > 0)
            .map((para) => ({
              children: [{ text: para }],
              type: 'paragraph',
            })),
        ];

  const clonedChildren = rawChildren.map((child) =>
    cloneNodeWithFreshIds(
      child,
      idFactory,
      counter,
      fieldIdRemap,
      0,
      DEFAULT_PLAYBOOK_LIMITS.maxNestingDepth
    )
  );
  const remappedChildren = clonedChildren.map((child) =>
    remapFieldConditions(
      child,
      fieldIdRemap,
      0,
      DEFAULT_PLAYBOOK_LIMITS.maxNestingDepth
    )
  ) as PlaybookElementNode[];

  let finalChildren: PlaybookElementNode[] = remappedChildren;
  if (options?.fieldValues) {
    const slotMap = new Map<string, ExtractedFieldSlot[]>();
    for (const [name, value] of Object.entries(options.fieldValues)) {
      slotMap.set(name, [{ kind: 'unknown', name, value }]);
    }
    const preserved: FieldTransferRecord[] = [];
    const dropped: FieldTransferRecord[] = [];
    finalChildren = remappedChildren.map(
      (child) =>
        hydrateNamedFieldValues(
          child,
          slotMap,
          preserved,
          dropped,
          0,
          DEFAULT_PLAYBOOK_LIMITS.maxNestingDepth
        ) as PlaybookElementNode
    );
  }

  return {
    children:
      finalChildren.length > 0
        ? finalChildren
        : [{ children: [{ text: '' }], type: 'paragraph' }],
    clauseId: rule.clauseId,
    clauseOccurrenceId: occurrenceId,
    ...(options?.playbookVersion
      ? { clauseVersion: options.playbookVersion }
      : {}),
    ...(options?.locked === true ? { locked: true } : {}),
    type: CLAUSE_ELEMENT_TYPE,
  };
}

/**
 * Plans a slot-safe tracked fallback swap for a confirmed clause match,
 * transferring filled inline `field` values by semantic `name` with type/bounds
 * validation, fresh unique `fieldId`s, intra-clause condition remapping, and
 * explicit `fieldsPreserved` / `fieldsDropped` accounting.
 */
export function planFallbackSwap(
  document: PlaybookDocumentInput,
  match: ClauseMatch,
  rule: PlaybookClauseRule,
  targetPosition: ClausePosition,
  playbookVersion: string,
  options?: PlanFallbackSwapOptions
): FallbackSwapPlan {
  const idFactory = options?.idFactory ?? defaultIdFactory;
  const counter = { count: 0 };
  let occurrenceId = options?.clauseOccurrenceId ?? match.clauseOccurrenceId;
  if (!occurrenceId) {
    const occIndex = counter.count;
    counter.count += 1;
    occurrenceId = idFactory('occ', occIndex);
  }

  const targetSlice =
    match.startIndex >= 0 && match.endIndex >= match.startIndex
      ? document.children.slice(match.startIndex, match.endIndex + 1)
      : [];

  const extractedSlots: ExtractedFieldSlot[] = [];
  collectNamedFieldValues(
    targetSlice,
    0,
    DEFAULT_PLAYBOOK_LIMITS.maxNestingDepth,
    extractedSlots
  );
  const availableByName = new Map<string, ExtractedFieldSlot[]>();
  for (const slot of extractedSlots) {
    const queue = availableByName.get(slot.name) ?? [];
    queue.push(slot);
    availableByName.set(slot.name, queue);
  }

  const remapped = buildClauseContainer(rule, targetPosition, {
    clauseOccurrenceId: occurrenceId,
    idFactory: (prefix, idx) => idFactory(prefix, idx + counter.count),
    locked: false,
    playbookVersion,
  });

  const fieldsPreserved: FieldTransferRecord[] = [];
  const fieldsDropped: FieldTransferRecord[] = [];
  const hydrated = hydrateNamedFieldValues(
    remapped,
    availableByName,
    fieldsPreserved,
    fieldsDropped,
    0,
    DEFAULT_PLAYBOOK_LIMITS.maxNestingDepth
  ) as PlaybookElementNode;

  // Any remaining extracted field values whose slot name is absent from the
  // fallback position are explicitly reported as dropped.
  for (const remaining of availableByName.values()) {
    for (const slot of remaining) {
      fieldsDropped.push({
        kind: slot.kind,
        name: slot.name,
        reason: `Target position "${targetPosition.label}" omits field "${slot.name}".`,
        value: slot.value,
      });
    }
  }

  return {
    clauseId: rule.clauseId,
    clauseOccurrenceId: occurrenceId,
    clauseVersion: playbookVersion,
    expectedFingerprint: match.fingerprint,
    fieldsDropped,
    fieldsPreserved,
    positionId: targetPosition.id,
    replacementNode: {
      ...hydrated,
      clauseId: rule.clauseId,
      clauseOccurrenceId: occurrenceId,
      clauseVersion: playbookVersion,
      type: CLAUSE_ELEMENT_TYPE,
    },
    targetBlockIds: match.blockIds,
    targetEndIndex: match.endIndex,
    targetStartIndex: match.startIndex,
  };
}
