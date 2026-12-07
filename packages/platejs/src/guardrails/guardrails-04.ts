import {
  type CompiledBannedClaimRule,
  type CompiledGuardrailRulepack,
  DEFAULT_CODE_BLOCK_TYPES,
  DEFAULT_INLINE_VOID_TYPES,
  DEFAULT_METADATA_STRING_PROPS,
  type EvaluateGuardrailDocumentOptions,
  type EvaluateGuardrailNodesOptions,
  type GuardrailCategory,
  type GuardrailDocumentInput,
  type GuardrailDocumentReport,
  type GuardrailDocumentViolation,
  MAX_DOCUMENT_DEPTH,
  normalizeTextWithOffsetMap,
} from './guardrails-01';
import {
  collectNodeFragments,
  evaluateGuardrailText,
  type ExtractedFragment,
  hasDisclosureInText,
  isElementNode,
  isPlainRecord,
  isTextLeaf,
} from './guardrails-03';

function collectRecordFragments(
  value: unknown,
  recordSet: string,
  codeBlockTypes: ReadonlySet<string>,
  inlineVoidTypes: ReadonlySet<string>,
  metadataProps: ReadonlySet<string>,
  out: ExtractedFragment[],
  depth = 0,
  propName?: string
): void {
  if (depth > MAX_DOCUMENT_DEPTH || value === null || value === undefined) {
    return;
  }
  if (typeof value === 'string') {
    if (value.length > 0) {
      out.push({
        isCodeBlock: false,
        location: 'record',
        ...(propName ? { propName } : {}),
        recordSet,
        root: `record:${recordSet}`,
        text: value,
      });
    }
    return;
  }
  if (Array.isArray(value)) {
    const looksLikeNodeArray =
      value.length > 0 &&
      value.every((item) => isTextLeaf(item) || isElementNode(item));
    if (looksLikeNodeArray) {
      collectNodeFragments(
        value,
        `record:${recordSet}`,
        codeBlockTypes,
        inlineVoidTypes,
        metadataProps,
        out,
        depth + 1,
        'record',
        recordSet
      );
      return;
    }
    for (const item of value) {
      collectRecordFragments(
        item,
        recordSet,
        codeBlockTypes,
        inlineVoidTypes,
        metadataProps,
        out,
        depth + 1,
        propName
      );
    }
    return;
  }
  if (isPlainRecord(value)) {
    for (const [key, entry] of Object.entries(value)) {
      if (
        key === 'id' ||
        key === 'authorId' ||
        key === 'createdAt' ||
        key === 'updatedAt' ||
        key === 'kind' ||
        key === 'status' ||
        key === 'type'
      ) {
        continue;
      }
      collectRecordFragments(
        entry,
        recordSet,
        codeBlockTypes,
        inlineVoidTypes,
        metadataProps,
        out,
        depth + 1,
        key
      );
    }
  }
}

function computeSatisfiedDocumentDisclosuresByRoot(
  compiled: CompiledGuardrailRulepack,
  fragments: readonly ExtractedFragment[]
): Map<string, Set<string>> {
  const byRoot = new Map<string, Set<string>>();
  if (compiled.documentDisclosureRuleIds.length === 0) return byRoot;

  const disclosureRules = compiled.rules.filter(
    (rule): rule is CompiledBannedClaimRule =>
      rule.kind === 'banned-claim' &&
      rule.disclosureScope === 'document' &&
      rule.disclosures.length > 0
  );
  if (disclosureRules.length === 0) return byRoot;

  const textByRoot = new Map<string, string[]>();
  for (const frag of fragments) {
    if (frag.location !== 'block' || frag.isCodeBlock) continue;
    let list = textByRoot.get(frag.root);
    if (!list) {
      list = [];
      textByRoot.set(frag.root, list);
    }
    list.push(normalizeTextWithOffsetMap(frag.text).normalized);
  }

  for (const [root, parts] of textByRoot) {
    const combinedNormalized = parts.join('\n');
    const satisfied = new Set<string>();
    for (const rule of disclosureRules) {
      if (hasDisclosureInText(combinedNormalized, rule.disclosures)) {
        satisfied.add(rule.id);
      }
    }
    byRoot.set(root, satisfied);
  }
  return byRoot;
}

function buildDocumentReport(
  compiled: CompiledGuardrailRulepack,
  fragments: readonly ExtractedFragment[],
  precomputedDisclosures?: ReadonlySet<string>,
  primaryRoot = 'main'
): GuardrailDocumentReport {
  const satisfiedByRoot = precomputedDisclosures
    ? undefined
    : computeSatisfiedDocumentDisclosuresByRoot(compiled, fragments);

  const violations: GuardrailDocumentViolation[] = [];
  const blockingCommitViolations: GuardrailDocumentViolation[] = [];
  const blockingExportViolations: GuardrailDocumentViolation[] = [];
  const advisoryFindings: GuardrailDocumentViolation[] = [];
  const countsByCategory: Record<GuardrailCategory, number> = {
    claim: 0,
    dlp: 0,
    style: 0,
    terminology: 0,
  };

  for (const frag of fragments) {
    const matches = evaluateGuardrailText(compiled, frag.text, {
      isCodeBlock: frag.isCodeBlock,
      satisfiedDocumentDisclosures:
        precomputedDisclosures ?? satisfiedByRoot?.get(frag.root),
    });
    for (const match of matches) {
      const violation: GuardrailDocumentViolation = {
        ...(frag.blockId ? { blockId: frag.blockId } : {}),
        ...(frag.blockIndex !== undefined
          ? { blockIndex: frag.blockIndex }
          : {}),
        ...(frag.blockPath ? { blockPath: frag.blockPath } : {}),
        category: match.category,
        dismissable: match.dismissable,
        end: match.end,
        enforcement: match.enforcement,
        fixSafe: match.fixSafe,
        fixes: match.fixes,
        location: frag.location,
        matchedText: match.matchedText,
        message: match.message,
        normalizedText: match.normalizedText,
        ...(frag.propName ? { propName: frag.propName } : {}),
        ...(frag.recordSet ? { recordSet: frag.recordSet } : {}),
        root: frag.root,
        ruleId: match.ruleId,
        severity: match.severity,
        start: match.start,
      };
      violations.push(violation);
      countsByCategory[violation.category] += 1;
      if (violation.enforcement === 'block-commit') {
        blockingCommitViolations.push(violation);
        blockingExportViolations.push(violation);
      } else if (violation.enforcement === 'block-export') {
        blockingExportViolations.push(violation);
      } else {
        advisoryFindings.push(violation);
      }
    }
  }

  const primarySatisfied =
    precomputedDisclosures ??
    satisfiedByRoot?.get(primaryRoot) ??
    new Set<string>();

  return {
    advisoryFindings,
    blockingCommitViolations,
    blockingExportViolations,
    countsByCategory,
    ok:
      blockingCommitViolations.length === 0 &&
      blockingExportViolations.length === 0,
    satisfiedDocumentDisclosures: [...primarySatisfied].sort(),
    violations,
  };
}

/**
 * Evaluate a detached Plate node array (such as `AIPlugin.draftNodes` or a
 * rich-text `BaseCommentsPlugin` reply `body`) against a compiled rulepack.
 */
export function evaluateGuardrailNodes(
  compiled: CompiledGuardrailRulepack,
  nodes: readonly unknown[],
  options?: EvaluateGuardrailNodesOptions
): GuardrailDocumentReport {
  const codeBlockTypes = options?.codeBlockTypes ?? DEFAULT_CODE_BLOCK_TYPES;
  const inlineVoidTypes = options?.inlineVoidTypes ?? DEFAULT_INLINE_VOID_TYPES;
  const metadataProps = options?.additionalProps
    ? new Set([...DEFAULT_METADATA_STRING_PROPS, ...options.additionalProps])
    : DEFAULT_METADATA_STRING_PROPS;
  const fragments: ExtractedFragment[] = [];

  collectNodeFragments(
    nodes,
    options?.root ?? 'main',
    codeBlockTypes,
    inlineVoidTypes,
    metadataProps,
    fragments
  );

  return buildDocumentReport(
    compiled,
    fragments,
    options?.satisfiedDocumentDisclosures,
    options?.root ?? 'main'
  );
}

/**
 * Evaluate an entire Plate document (`children`, all named `roots`, element
 * metadata props, rich-text `caption` arrays, and `records`) against a compiled
 * rulepack. Callers holding authored documents should also project `'accepted'`
 * and `'proposed'` views via `projectAuthoredDocument`.
 */
export function evaluateGuardrailDocument(
  compiled: CompiledGuardrailRulepack,
  document: GuardrailDocumentInput,
  options?: EvaluateGuardrailDocumentOptions
): GuardrailDocumentReport {
  const codeBlockTypes = options?.codeBlockTypes ?? DEFAULT_CODE_BLOCK_TYPES;
  const inlineVoidTypes = options?.inlineVoidTypes ?? DEFAULT_INLINE_VOID_TYPES;
  const metadataProps = options?.additionalProps
    ? new Set([...DEFAULT_METADATA_STRING_PROPS, ...options.additionalProps])
    : DEFAULT_METADATA_STRING_PROPS;
  const fragments: ExtractedFragment[] = [];

  if (Array.isArray(document.children)) {
    collectNodeFragments(
      document.children,
      'main',
      codeBlockTypes,
      inlineVoidTypes,
      metadataProps,
      fragments
    );
  }

  if (document.roots && isPlainRecord(document.roots)) {
    for (const rootName of Object.keys(document.roots).sort()) {
      const rootNodes = Object.hasOwn(document.roots, rootName)
        ? document.roots[rootName]
        : undefined;
      if (!Array.isArray(rootNodes)) continue;
      collectNodeFragments(
        rootNodes,
        rootName,
        codeBlockTypes,
        inlineVoidTypes,
        metadataProps,
        fragments
      );
    }
  }

  if (
    options?.scanRecords !== false &&
    document.records &&
    isPlainRecord(document.records)
  ) {
    for (const setName of Object.keys(document.records).sort()) {
      const setRecords = document.records[setName];
      if (!isPlainRecord(setRecords)) continue;
      for (const recordId of Object.keys(setRecords).sort()) {
        collectRecordFragments(
          setRecords[recordId],
          setName,
          codeBlockTypes,
          inlineVoidTypes,
          metadataProps,
          fragments
        );
      }
    }
  }

  if (document.meta && isPlainRecord(document.meta)) {
    const walkMeta = (value: unknown, depth: number, propName?: string) => {
      if (depth > MAX_DOCUMENT_DEPTH || value === null || value === undefined) {
        return;
      }
      if (typeof value === 'string') {
        if (value.length > 0) {
          fragments.push({
            isCodeBlock: false,
            location: 'metadata',
            ...(propName ? { propName } : {}),
            root: 'meta',
            text: value,
          });
        }
        return;
      }
      if (Array.isArray(value)) {
        for (const item of value) walkMeta(item, depth + 1, propName);
        return;
      }
      if (isPlainRecord(value)) {
        for (const key of Object.keys(value).sort()) {
          walkMeta(value[key], depth + 1, key);
        }
      }
    };
    walkMeta(document.meta, 0);
  }

  return buildDocumentReport(compiled, fragments);
}
