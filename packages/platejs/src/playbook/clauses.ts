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

/** Read-only Plate element node shape accepted by legal clause playbook matchers and evaluators. */
export type PlaybookElementNode = Readonly<{
  [key: string]: unknown;
  children: readonly PlaybookNode[];
  id?: string;
  type: string;
}>;

/** Union of read-only element and text nodes inspected by the playbook engine. */
export type PlaybookNode = PlaybookElementNode | PlaybookTextNode;

/** Rooted document shape (main blocks plus optional child roots) evaluated against a `ClausePlaybook`. */
export type PlaybookDocumentInput = Readonly<{
  children: readonly PlaybookElementNode[];
  roots?: Readonly<Record<string, readonly PlaybookElementNode[]>>;
}>;

/** Policy requirement specifying whether a clause is `required`, `optional`, or `prohibited`. */
export type ClausePresence = 'optional' | 'prohibited' | 'required';

/** Editing restriction applied to matched clause containers (`unlocked`, `propose-only`, or `locked`). */
export type ClauseLockMode = 'locked' | 'propose-only' | 'unlocked';

/** Negotiation position tier (`preferred`, `fallback`, or `non-standard`). */
export type ClauseTier = 'fallback' | 'non-standard' | 'preferred';

/** Evaluated compliance outcome for a playbook clause (`preferred`, `fallback`, `deviated`, `missing`, `duplicate`, or `prohibited`). */
export type ClauseStatus =
  | 'deviated'
  | 'duplicate'
  | 'fallback'
  | 'missing'
  | 'preferred'
  | 'prohibited';

/** Risk severity assigned to a clause deviation or missing required clause (`low`, `medium`, `high`, or `critical`). */
export type ClauseRisk = 'critical' | 'high' | 'low' | 'medium';

/** Mechanism used to locate a clause in a document (`clause-container`, `heading`, `exact-text`, `similarity`, or `missing`). */
export type ClauseAnchorMethod =
  | 'clause-container'
  | 'exact-text'
  | 'heading'
  | 'missing'
  | 'similarity';

/** Approved preferred or fallback clause position containing template blocks, rationale, and approval role. */
export type ClausePosition = Readonly<{
  approvalRole?: string;
  blocks?: readonly PlaybookElementNode[];
  id: string;
  label: string;
  rationale?: string;
  text?: string;
}>;

/** Single clause rule in a legal playbook defining presence, preferred text, fallbacks, red flags, and escalation role. */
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

/** Client, matter, practice group, and ethical-wall scope governing playbook visibility. */
export type PlaybookMatterScope = Readonly<{
  clientId?: string;
  ethicalWallBarrier?: string;
  matterId?: string;
  practiceGroup?: string;
}>;

/** Versioned legal clause playbook containing ordered clause rules and optional matter scope. */
export type ClausePlaybook = Readonly<{
  clauses: readonly PlaybookClauseRule[];
  description?: string;
  id: string;
  matterScope?: PlaybookMatterScope;
  name: string;
  version: string;
}>;

/** Optional DoS caps limiting blocks, clauses, fallbacks, and candidate-rule pair comparisons. */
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

/** Concrete numeric evaluation caps resolved from `PlaybookLimits` and `DEFAULT_PLAYBOOK_LIMITS`. */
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

/** Default bounded evaluation limits protecting playbook matching and diffing against quadratic blowup. */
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

/** Diff token kind (`equal`, `insert`, or `delete`) in a word-level clause blackline. */
export type BlacklineTokenKind = 'equal' | 'insert' | 'delete';

/** Single token span in a clause comparison blackline. */
export type BlacklineToken = Readonly<{
  kind: BlacklineTokenKind;
  text: string;
}>;

/** Word-level clause blackline diff output with budget-tracking flags. */
export type BlacklineResult = Readonly<{
  budgetExceeded: boolean;
  cellsEvaluated: number;
  diffTruncated: boolean;
  tokens: readonly BlacklineToken[];
}>;

/** Candidate clause region extracted from a document with its block IDs, heading, and normalized text. */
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

/** Matched pairing between a `PlaybookClauseRule` and a document section, with anchor method and confidence. */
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

/** Full clause-matching report listing matched clauses, unmatched sections, and evaluation budget stats. */
export type ClauseMatchReport = Readonly<{
  budgetExceeded: boolean;
  candidateRulePairsEvaluated: number;
  matches: readonly ClauseMatch[];
  unclaimedSections?: readonly DocumentClauseSection[];
  unrecognizedSections: readonly DocumentClauseSection[];
}>;

/** Thresholds and limits controlling similarity matching in `matchDocumentClauses`. */
export type PlaybookMatchOptions = Readonly<{
  limits?: PlaybookLimits;
  minMargin?: number;
  minSimilarity?: number;
  minSimilarityTokens?: number;
}>;

/** Matching options plus whether to compute word-level blackline diffs in `evaluateDocumentAgainstPlaybook`. */
export type PlaybookEvaluateOptions = PlaybookMatchOptions &
  Readonly<{
    includeBlackline?: boolean;
  }>;

/** Per-clause compliance evaluation reporting status, risk, matched tier, red flags, and optional blackline. */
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

/** Required legal escalation record generated when a clause triggers a deviation or red flag. */
export type PlaybookEscalation = Readonly<{
  clauseId: string;
  reason: string;
  risk: ClauseRisk;
  role: string;
  title: string;
}>;

/** Aggregate counts of preferred, fallback, deviated, missing, duplicate, and stripped clauses. */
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

/** Prohibited red-flag term discovered outside any matched playbook clause section. */
export type UnmatchedRedFlagHit = Readonly<{
  blockIds: readonly string[];
  clauseId: string;
  term: string;
}>;

/** Complete playbook compliance evaluation combining clause results, escalations, unmatched red flags, and summary. */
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

/** Options specifying occurrence ID, preserved field values, and deterministic ID generator when building a clause block. */
export type BuildClauseContainerOptions = Readonly<{
  clauseOccurrenceId?: string;
  fieldValues?: Readonly<Record<string, unknown>>;
  idFactory?: (prefix: string, index: number) => string;
  locked?: boolean;
  playbookVersion?: string;
}>;

/** Audit record capturing an inline field value carried over or skipped during a fallback clause swap. */
export type FieldTransferRecord = Readonly<{
  kind: string;
  name: string;
  reason?: string;
  value: unknown;
}>;

/** Options controlling occurrence ID and deterministic block ID generation when planning a fallback swap. */
export type PlanFallbackSwapOptions = Readonly<{
  clauseOccurrenceId?: string;
  idFactory?: (prefix: string, index: number) => string;
}>;

/** Deterministic tracked-proposal swap plan replacing a deviated clause with an approved fallback position. */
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

export const CLAUSE_ELEMENT_TYPE = 'clause';

export const FIELD_ELEMENT_TYPE = 'field';

const HEADING_TYPES = new Map<string, number>([
  ['h1', 1],
  ['h2', 2],
  ['h3', 3],
  ['h4', 4],
  ['h5', 5],
  ['h6', 6],
]);

const FORMAT_AND_ZERO_WIDTH_RE =
  /[\p{Default_Ignorable_Code_Point}\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/gu;

const SMART_DOUBLE_QUOTES_RE = /[\u201C\u201D\u201E\u201F\u00AB\u00BB]/gu;

const SMART_SINGLE_QUOTES_RE = /[\u2018\u2019\u201A\u201B]/gu;

const DASH_VARIANTS_RE = /[\u2010-\u2015\u2212]/gu;

const WHITESPACE_RE =
  /[\s\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+/gu;

export const LEADING_SECTION_NUMBER_RE =
  /^(?:(?:section|article|clause)\s+)?(?:\d+(?:\.\d+)*|[a-z])(?:[.)]|:)?\s+/i;

export const FORBIDDEN_KEYS = new Set([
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

function clampPositiveInt(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
    return fallback;
  }

  return Math.floor(value);
}

export function resolveLimits(limits?: PlaybookLimits): ResolvedPlaybookLimits {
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

export function isElementNode(node: unknown): node is PlaybookElementNode {
  return (
    typeof node === 'object' &&
    node !== null &&
    typeof (node as { type?: unknown }).type === 'string' &&
    Array.isArray((node as { children?: unknown }).children)
  );
}

export function isTextNode(node: unknown): node is PlaybookTextNode {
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

export function normalizeHeadingTitle(text: string): string {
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

export function getPositionTemplateText(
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

export function readOptionalString(
  obj: Readonly<Record<string, unknown>>,
  key: string
): string | undefined {
  const value = obj[key];
  return typeof value === 'string' && value.trim().length > 0
    ? value.trim()
    : undefined;
}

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
