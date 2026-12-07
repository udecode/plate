import {
  type BlacklineToken,
  type BuildClauseContainerOptions,
  CLAUSE_ELEMENT_TYPE,
  type ClauseEvaluationResult,
  type ClausePlaybook,
  type ClausePosition,
  type ClauseRisk,
  type ClauseStatus,
  type ClauseTier,
  DEFAULT_PLAYBOOK_LIMITS,
  FIELD_ELEMENT_TYPE,
  type FieldTransferRecord,
  fingerprintClauseText,
  FORBIDDEN_KEYS,
  getPositionCanonicalText,
  getPositionTemplateText,
  isElementNode,
  isTextNode,
  normalizeClauseText,
  type PlaybookClauseRule,
  type PlaybookDocumentInput,
  type PlaybookElementNode,
  type PlaybookEscalation,
  type PlaybookEvaluateOptions,
  type PlaybookEvaluation,
  type PlaybookNode,
  readOptionalString,
  resolveLimits,
  type UnmatchedRedFlagHit,
} from './playbook-01';
import { hasBoundaryPhrase, matchesRulePositionText } from './playbook-02';
import {
  computeWordBlackline,
  matchDocumentClauses,
  stripLeadingRuleHeadingLine,
} from './playbook-03';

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

export type ExtractedFieldSlot = Readonly<{
  kind: string;
  name: string;
  value: unknown;
}>;

export function collectNamedFieldValues(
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

export function hydrateNamedFieldValues(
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

export function defaultIdFactory(prefix: string, index: number): string {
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
