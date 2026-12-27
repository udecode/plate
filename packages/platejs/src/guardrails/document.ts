import { isRecord } from '../internal/engine-kit';
import { normalizeTextWithOffsetMap } from './normalization';
import type {
  GuardrailSeverity,
  GuardrailCategory,
  GuardrailEnforcement,
  GuardrailFix,
  CompiledBannedClaimRule,
  CompiledGuardrailRulepack,
} from './rulepack';
import { hasDisclosureInText, evaluateGuardrailText } from './text';

/** Document-scoped guardrail violation attributing a `GuardrailMatch` to its block ID, index, and path. */
export type GuardrailDocumentViolation = Readonly<{
  blockId?: string;
  blockIndex?: number;
  blockPath?: string;
  category: GuardrailCategory;
  dismissable: boolean;
  end: number;
  enforcement: GuardrailEnforcement;
  fixSafe: boolean;
  fixes: readonly GuardrailFix[];
  location: 'block' | 'caption' | 'metadata' | 'record';
  matchedText: string;
  message: string;
  normalizedText: string;
  propName?: string;
  recordSet?: string;
  root: string;
  ruleId: string;
  severity: GuardrailSeverity;
  start: number;
}>;

/** Minimal document shape (blocks, optional metadata, and optional records) evaluated by guardrail scanners. */
export type GuardrailDocumentInput = Readonly<{
  children: readonly unknown[];
  meta?: Readonly<Record<string, unknown>>;
  records?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  roots?: Readonly<Record<string, readonly unknown[]>>;
}>;

/** Aggregated guardrail scan report partitioning findings into advisory, commit-blocking, and export-blocking lists. */
export type GuardrailDocumentReport = Readonly<{
  advisoryFindings: readonly GuardrailDocumentViolation[];
  blockingCommitViolations: readonly GuardrailDocumentViolation[];
  blockingExportViolations: readonly GuardrailDocumentViolation[];
  countsByCategory: Readonly<Record<GuardrailCategory, number>>;
  ok: boolean;
  satisfiedDocumentDisclosures: readonly string[];
  violations: readonly GuardrailDocumentViolation[];
}>;

/** Options configuring code block types, inline void text extraction, and extra string props during node scanning. */
export type EvaluateGuardrailNodesOptions = Readonly<{
  additionalProps?: readonly string[];
  codeBlockTypes?: ReadonlySet<string>;
  inlineVoidTypes?: ReadonlySet<string>;
  root?: string;
  satisfiedDocumentDisclosures?: ReadonlySet<string>;
}>;

/** Options configuring block scanning behavior across a full document in `evaluateGuardrailDocument`. */
export type EvaluateGuardrailDocumentOptions = Readonly<{
  additionalProps?: readonly string[];
  codeBlockTypes?: ReadonlySet<string>;
  inlineVoidTypes?: ReadonlySet<string>;
  scanRecords?: boolean;
}>;

const MAX_DOCUMENT_DEPTH = 48;

const DEFAULT_CODE_BLOCK_TYPES = new Set([
  'code_block',
  'codeBlock',
  'code_line',
  'codeLine',
]);

const DEFAULT_INLINE_VOID_TYPES = new Set([
  'date',
  'footnote',
  'footnote_reference',
  'inline_equation',
  'mention',
  'reference',
]);

const DEFAULT_METADATA_STRING_PROPS = new Set([
  'alias',
  'alt',
  'caption',
  'href',
  'label',
  'name',
  'quote',
  'texExpression',
  'title',
  'url',
  'value',
]);

function isTextLeaf(
  node: unknown
): node is Record<string, unknown> & { text: string } {
  return isRecord(node) && typeof node.text === 'string';
}

function isElementNode(
  node: unknown
): node is Record<string, unknown> & { children: readonly unknown[] } {
  return isRecord(node) && Array.isArray(node.children);
}

const KNOWN_BLOCK_TYPES: ReadonlySet<string> = new Set([
  'audio',
  'blockquote',
  'callout',
  'code_block',
  'code_line',
  'codeBlock',
  'codeLine',
  'column',
  'column_group',
  'equation',
  'excalidraw',
  'file',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'image',
  'img',
  'li',
  'lic',
  'media_embed',
  'ol',
  'p',
  'paragraph',
  'slide',
  'table',
  'td',
  'th',
  'toc',
  'toggle',
  'tr',
  'ul',
  'video',
]);

const KNOWN_LEAF_BLOCK_TYPES: ReadonlySet<string> = new Set([
  'code_line',
  'codeLine',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'lic',
  'p',
  'paragraph',
]);

const KNOWN_INLINE_TYPES: ReadonlySet<string> = new Set([
  'a',
  'comment',
  'date',
  'emoji',
  'footnote',
  'footnote_reference',
  'inline',
  'inline_equation',
  'kbd',
  'link',
  'mark',
  'mention',
  'reference',
  'span',
  'suggestion',
]);

function hasDirectInlineContent(
  children: readonly unknown[],
  inlineVoidTypes: ReadonlySet<string>,
  parentType?: string
): boolean {
  let hasNonEmptyElement = false;
  let hasKnownBlockChild = false;
  let hasKnownInlineChild = false;

  for (const child of children) {
    if (isTextLeaf(child)) return true;
    if (isElementNode(child)) {
      hasNonEmptyElement = true;
      const type = typeof child.type === 'string' ? child.type : '';
      if (inlineVoidTypes.has(type)) return true;
      if (KNOWN_BLOCK_TYPES.has(type)) {
        hasKnownBlockChild = true;
      } else if (KNOWN_INLINE_TYPES.has(type)) {
        hasKnownInlineChild = true;
      }
    }
  }

  if (hasKnownInlineChild && !hasKnownBlockChild) {
    return true;
  }

  if (
    parentType !== undefined &&
    KNOWN_LEAF_BLOCK_TYPES.has(parentType) &&
    hasNonEmptyElement &&
    !hasKnownBlockChild
  ) {
    return true;
  }

  return false;
}

function projectElementText(
  children: readonly unknown[],
  inlineVoidTypes: ReadonlySet<string>,
  depth = 0
): string {
  if (depth > MAX_DOCUMENT_DEPTH) return '';
  const chunks: string[] = [];
  for (const child of children) {
    if (typeof child === 'string') {
      chunks.push(child);
      continue;
    }
    if (isTextLeaf(child)) {
      chunks.push(child.text);
      continue;
    }
    if (!isElementNode(child)) continue;
    const type = typeof child.type === 'string' ? child.type : '';
    if (inlineVoidTypes.has(type)) {
      chunks.push('\uFFFC');
      continue;
    }
    const inner = projectElementText(
      child.children,
      inlineVoidTypes,
      depth + 1
    );
    if (KNOWN_BLOCK_TYPES.has(type)) {
      chunks.push('\uFFFC', inner, '\uFFFC');
    } else {
      chunks.push(inner);
    }
  }
  return chunks.join('');
}

type ExtractedFragment = Readonly<{
  blockId?: string;
  blockIndex?: number;
  blockPath?: string;
  isCodeBlock: boolean;
  location: 'block' | 'caption' | 'metadata' | 'record';
  propName?: string;
  recordSet?: string;
  root: string;
  text: string;
}>;

function walkInlineMetadataProps(
  children: readonly unknown[],
  root: string,
  codeBlockTypes: ReadonlySet<string>,
  inlineVoidTypes: ReadonlySet<string>,
  metadataProps: ReadonlySet<string>,
  out: ExtractedFragment[],
  depth: number,
  blockId?: string,
  blockIndex?: number,
  locationOverride?: 'caption' | 'record',
  recordSet?: string,
  blockPath?: string
): void {
  if (depth > MAX_DOCUMENT_DEPTH) return;
  for (const child of children) {
    if (!isRecord(child) || isTextLeaf(child)) continue;
    for (const [key, value] of Object.entries(child)) {
      if (key === 'children' || key === 'id' || key === 'type') continue;
      if (key === 'caption' && Array.isArray(value)) {
        collectNodeFragments(
          value,
          root,
          codeBlockTypes,
          inlineVoidTypes,
          metadataProps,
          out,
          depth + 1,
          'caption',
          recordSet,
          blockPath ? `${blockPath}:caption` : 'caption'
        );
        continue;
      }
      if (
        metadataProps.has(key) &&
        typeof value === 'string' &&
        value.length > 0
      ) {
        out.push({
          ...(blockId ? { blockId } : {}),
          ...(blockIndex !== undefined ? { blockIndex } : {}),
          ...(blockPath ? { blockPath } : {}),
          isCodeBlock: false,
          location: locationOverride ?? 'metadata',
          propName: key,
          ...(recordSet ? { recordSet } : {}),
          root,
          text: value,
        });
      }
    }
    if (Array.isArray(child.children)) {
      walkInlineMetadataProps(
        child.children,
        root,
        codeBlockTypes,
        inlineVoidTypes,
        metadataProps,
        out,
        depth + 1,
        blockId,
        blockIndex,
        locationOverride,
        recordSet,
        blockPath
      );
    }
  }
}

function collectNodeFragments(
  nodes: readonly unknown[],
  root: string,
  codeBlockTypes: ReadonlySet<string>,
  inlineVoidTypes: ReadonlySet<string>,
  metadataProps: ReadonlySet<string>,
  out: ExtractedFragment[],
  depth = 0,
  locationOverride?: 'caption' | 'record',
  recordSet?: string,
  pathPrefix = '',
  insideCodeBlock = false
): void {
  if (depth > MAX_DOCUMENT_DEPTH) return;

  // If the node array itself holds inline content (e.g., top-level inline leaves
  // in an AI draft fragment or rich-text comment slice), project it contiguously
  // so inline formatting or custom inline wrappers never fragment matches.
  if (hasDirectInlineContent(nodes, inlineVoidTypes)) {
    const text = projectElementText(nodes, inlineVoidTypes, depth);
    const resolvedPath = pathPrefix || '0';
    if (text.length > 0) {
      out.push({
        blockIndex: 0,
        blockPath: resolvedPath,
        isCodeBlock: insideCodeBlock,
        location: locationOverride ?? 'block',
        ...(recordSet ? { recordSet } : {}),
        root,
        text,
      });
    }
    walkInlineMetadataProps(
      nodes,
      root,
      codeBlockTypes,
      inlineVoidTypes,
      metadataProps,
      out,
      depth + 1,
      undefined,
      0,
      locationOverride,
      recordSet,
      resolvedPath
    );
    return;
  }

  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];
    const currentPath = pathPrefix ? `${pathPrefix}.${index}` : String(index);
    if (typeof node === 'string') {
      if (node.length > 0) {
        out.push({
          blockIndex: index,
          blockPath: currentPath,
          isCodeBlock: insideCodeBlock,
          location: locationOverride ?? 'block',
          ...(recordSet ? { recordSet } : {}),
          root,
          text: node,
        });
      }
      continue;
    }
    if (!isElementNode(node)) continue;

    const blockId = typeof node.id === 'string' ? node.id : undefined;
    const type = typeof node.type === 'string' ? node.type : '';
    const isCodeBlock = insideCodeBlock || codeBlockTypes.has(type);

    // Scan element string metadata props and rich-text caption node arrays.
    for (const [key, value] of Object.entries(node)) {
      if (key === 'children' || key === 'id' || key === 'type') continue;
      if (key === 'caption' && Array.isArray(value)) {
        collectNodeFragments(
          value,
          root,
          codeBlockTypes,
          inlineVoidTypes,
          metadataProps,
          out,
          depth + 1,
          'caption',
          recordSet,
          `${currentPath}:caption`
        );
        continue;
      }
      if (
        metadataProps.has(key) &&
        typeof value === 'string' &&
        value.length > 0
      ) {
        out.push({
          ...(blockId ? { blockId } : {}),
          blockIndex: index,
          blockPath: currentPath,
          isCodeBlock: false,
          location: locationOverride ?? 'metadata',
          propName: key,
          ...(recordSet ? { recordSet } : {}),
          root,
          text: value,
        });
      }
    }

    // In Slate/Plate, any element whose children contain inline leaves/elements
    // (or a known text block holding non-block inline wrappers) is a text block.
    if (hasDirectInlineContent(node.children, inlineVoidTypes, type)) {
      const text = projectElementText(
        node.children,
        inlineVoidTypes,
        depth + 1
      );
      if (text.length > 0) {
        out.push({
          ...(blockId ? { blockId } : {}),
          blockIndex: index,
          blockPath: currentPath,
          isCodeBlock,
          location: locationOverride ?? 'block',
          ...(recordSet ? { recordSet } : {}),
          root,
          text,
        });
      }
      walkInlineMetadataProps(
        node.children,
        root,
        codeBlockTypes,
        inlineVoidTypes,
        metadataProps,
        out,
        depth + 1,
        blockId,
        index,
        locationOverride,
        recordSet,
        currentPath
      );
      continue;
    }

    collectNodeFragments(
      node.children,
      root,
      codeBlockTypes,
      inlineVoidTypes,
      metadataProps,
      out,
      depth + 1,
      locationOverride,
      recordSet,
      currentPath,
      isCodeBlock
    );
  }
}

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
  if (isRecord(value)) {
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

  if (document.roots && isRecord(document.roots)) {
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
    isRecord(document.records)
  ) {
    for (const setName of Object.keys(document.records).sort()) {
      const setRecords = document.records[setName];
      if (!isRecord(setRecords)) continue;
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

  if (document.meta && isRecord(document.meta)) {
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
      if (isRecord(value)) {
        for (const key of Object.keys(value).sort()) {
          walkMeta(value[key], depth + 1, key);
        }
      }
    };
    walkMeta(document.meta, 0);
  }

  return buildDocumentReport(compiled, fragments);
}
