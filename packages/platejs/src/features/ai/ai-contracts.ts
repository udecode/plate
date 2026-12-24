import {
  authoredChange,
  authoredChanges,
  authoredDecide,
  type AuthoredMark,
} from '../../authored';
import {
  AuthoredPolicyPort,
  cloneValue,
  type CommitAdmission,
  type CommitDraft,
  type Descendant,
  type DocumentValue,
  type Editor,
  EditorMarkdownApiPort,
  type ElementNode,
  getNodeAtDoc,
  getPlainText,
  getProjectedNodeOrigin,
  HOOK_PROJECT_READ,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  LockPolicyPort,
  type Path,
  pathCompare,
  pathEquals,
  pathIsAncestor,
  type Point,
  type Range,
  sameValue,
  type Selection,
  type TextNode,
  isNodeSelection,
  isRange,
  rangeEdges,
  rangeIsCollapsed,
  selectionRoot,
  childrenGet,
  nodeGet,
  nodesById,
  recordGet,
  selectionGet,
  textDeleteAt,
  textInsertAt,
  valueGet,
  nodesInsert,
  nodesReplaceChildren,
} from '../../core';
import { getRawDocumentValue } from '../../core/commit-pipeline';
import { getLegacyEditorRead } from '../../core/editor-read';
import { normalizeRoot } from '../../core/step-validate';
import { serializeMarkdown } from '../../markdown';
import { clipCitationSnippet } from './citations';
import {
  type AIContextRecordProvider,
  type AIContextRecordRef,
  type AIVisibilityLens,
  type EditorReadBlock,
  type EditorToolCall,
  createEditorAgent,
} from './editorAgent';

export { registerEditorTools } from './registerEditorTools';

export {
  type CitationEditMode,
  type CitationSourceBlock,
  type CitationSourceEntry,
  type CitationSources,
  citationSnippet,
  clipCitationSnippet,
  createCitationSources,
  type FinalizeCitationsOptions,
  type GroundedCitation,
  markdownToPlainText,
  normalizeMatchText,
  type SanitizeEditorEditsOptions,
  stripCitationMarkers,
  textMentionsTitleOrId,
  textReflectsBlocks,
} from './citations';

const INLINE_TEXT_ELEMENT_TYPES = new Set(
  'a badge code date em footnote inline_equation kbd link mark mention span strong sub sup tag'.split(
    ' '
  )
);

function walkOrigin<T>(
  node: unknown,
  visit: (cur: object) => T | undefined
): T | undefined {
  let cur: unknown = node;
  const seen = new WeakSet<object>();
  while (cur && typeof cur === 'object' && !seen.has(cur)) {
    seen.add(cur);
    const hit = visit(cur);
    if (hit !== undefined) return hit;
    const orig = getProjectedNodeOrigin(cur);
    if (!orig || orig === cur) break;
    cur = orig;
  }
  return undefined;
}

interface AiSuggestionRecord {
  readonly authorId: string;
  readonly createdAt: number;
  readonly groupId?: string;
  readonly id: string;
  readonly kind: 'delete' | 'insert';
  readonly offset: number;
  readonly path: Path;
  readonly root?: string;
  readonly text: string;
}

interface AiAuthoredPortLike {
  readonly acceptSuggestion?: (id: string) => boolean;
  readonly getMode?: () => 'editing' | 'suggesting';
  readonly getViewMode?: () => 'accepted' | 'proposed' | 'raw';
  readonly project?: (
    value: DocumentValue,
    mode: 'accepted' | 'proposed'
  ) => DocumentValue;
  readonly rejectSuggestion?: (id: string) => boolean;
  readonly withAuthor?: <T>(authorId: string, fn: () => T) => T;
  readonly withViewAuthored?: <T>(
    view: Readonly<{ readonly intent?: 'direct' | 'propose' }>,
    fn: () => T
  ) => T;
}

function readRootNodesSafe(
  doc: DocumentValue,
  root?: string
): readonly Descendant[] {
  if (!root || root === 'main') return doc.children;
  const { roots } = doc;
  return roots && Object.hasOwn(roots, root) ? (roots[root] ?? []) : [];
}

/** XML tag name used for locked block placeholders in AI context markdown. */
export const LOCKED_BLOCK_PLACEHOLDER_TAG = 'Locked';

/** Single unchanged, inserted, or deleted text segment in an AI draft diff. */
export type AIDiffSegment = Readonly<{
  kind: 'delete' | 'equal' | 'insert';
  text: string;
}>;

/** Structured diff output comparing text before and after an AI draft. */
export type AIDiffResult = Readonly<{
  hasChanges: boolean;
  segments: readonly AIDiffSegment[];
  truncated: boolean;
}>;

/** Token budget options for computing an AI draft diff. */
export type ComputeAIDraftDiffOptions = Readonly<{
  maxTokens?: number;
}>;

/** Placeholder reference pairing a locked block path with its tag ID. */
export type AILockedBlockRef = Readonly<{
  path: Path;
  ref: string;
}>;

/** Optional lens and locked-block hints for checking editable AI selections. */
export type HasEditableAISelectionRefs = Readonly<{
  lens?: AIVisibilityLens;
  lockedBlocks?: readonly AILockedBlockRef[];
  tableCells?: readonly AILockedBlockRef[];
}>;

/** Options controlling visibility lens and locked blocks when serializing AI context. */
export type SerializeAIEditContextOptions = Readonly<{
  lens?: AIVisibilityLens;
  lockedBlocks?: readonly AILockedBlockRef[];
}>;

/** Options controlling lens filtering and selection markers in serialized markdown. */
export type SerializeAISelectionMarkdownOptions = Readonly<{
  includeSelectionMarkers?: boolean;
  lens?: AIVisibilityLens;
}>;

/** Serialized AI prompt markdown with locked-block placeholders and summaries. */
export type SerializedAIEditContext = Readonly<{
  lockedContext?: string;
  markdown: string;
  refs: readonly AILockedBlockRef[];
}>;

/** Individual ink mark metadata attached to an ink passage result. */
export type EditorInkPassageMark = Readonly<{
  id: string;
  [key: string]: unknown;
}>;

/** WebMCP producer context capable of registering callable editor tools. */
export type WebMCPProducerContext = Readonly<{
  registerTool: (
    tool: Readonly<{
      annotations?: Readonly<Record<string, unknown>>;
      description: string;
      execute: (
        input: Readonly<Record<string, unknown>>,
        ctx?: Readonly<{ signal?: AbortSignal }>
      ) => Promise<unknown>;
      inputSchema: Readonly<Record<string, unknown>>;
      name: string;
      title?: string;
    }>,
    options?: Readonly<{ exposedTo?: readonly string[]; signal?: AbortSignal }>
  ) => Promise<void> | void;
}>;

/** Policy and target context options for registering editor agent tools. */
export type RegisterEditorToolsOptions = Readonly<{
  allow: (
    call: EditorToolCall,
    ctx: Readonly<{ signal?: AbortSignal }>
  ) => boolean | Promise<boolean>;
  exposedTo?: readonly string[];
  modelContext?:
    | WebMCPProducerContext
    | null
    | ReadonlyArray<WebMCPProducerContext | null | undefined>;
  onError?: (error: unknown) => void;
}>;

/** Target block, change ID, and span hunks for writing an artifact proposal. */
export type WriteArtifactProposalOptions = Readonly<{
  agentId: string;
  blockId: string;
  changeId: string;
  reason?: string;
  spans: ReadonlyArray<
    Readonly<{
      kind?: string;
      text?: string;
      [key: string]: unknown;
    }>
  >;
}>;

/** Read block entry annotated with whether it holds a pending suggestion. */
export type WorkspaceAiSnapshotBlock = EditorReadBlock &
  Readonly<{ hasPendingSuggestion?: boolean }>;

/** Projected workspace snapshot containing blocks, markdown, and context record refs. */
export type WorkspaceAiEditorSnapshot = Readonly<{
  blocks: readonly WorkspaceAiSnapshotBlock[];
  markdown: string;
  recordRefs: readonly AIContextRecordRef[];
}>;

/** Options configuring lens, author, and providers for a workspace AI snapshot. */
export type ReadWorkspaceAiEditorSnapshotOptions = Readonly<{
  authorId: string;
  lens: AIVisibilityLens;
  limit?: number;
  maxRecords?: number;
  recordProviders?: readonly AIContextRecordProvider[];
}>;

const DEFAULT_DIFF_MAX_TOKENS = 400;

type TokenDiffChunk = {
  items: string[];
  kind: 'delete' | 'equal' | 'insert';
};

function diffTokenSequences(
  before: readonly string[],
  after: readonly string[],
  maxCells: number
): Readonly<{ chunks: TokenDiffChunk[]; truncated: boolean }> {
  const chunks: TokenDiffChunk[] = [];
  const append = (kind: TokenDiffChunk['kind'], item: string) => {
    const previous = chunks.at(-1);
    if (previous?.kind === kind) previous.items.push(item);
    else chunks.push({ items: [item], kind });
  };

  let prefixLen = 0;
  while (
    prefixLen < before.length &&
    prefixLen < after.length &&
    before[prefixLen] === after[prefixLen]
  ) {
    prefixLen += 1;
  }

  let beforeEnd = before.length;
  let afterEnd = after.length;
  while (
    beforeEnd > prefixLen &&
    afterEnd > prefixLen &&
    before[beforeEnd - 1] === after[afterEnd - 1]
  ) {
    beforeEnd -= 1;
    afterEnd -= 1;
  }

  for (const item of before.slice(0, prefixLen)) append('equal', item);

  const midBefore = before.slice(prefixLen, beforeEnd);
  const midAfter = after.slice(prefixLen, afterEnd);
  let truncated = false;

  const isSubsequence = (
    source: readonly string[],
    target: readonly string[]
  ): boolean => {
    let sourceIndex = 0;
    for (const item of target) {
      if (source[sourceIndex] === item) sourceIndex += 1;
    }
    return sourceIndex === source.length;
  };

  if (midBefore.length === 0) {
    for (const item of midAfter) append('insert', item);
  } else if (midAfter.length === 0) {
    for (const item of midBefore) append('delete', item);
  } else if (isSubsequence(midBefore, midAfter)) {
    let beforeIndex = 0;
    for (const item of midAfter) {
      if (midBefore[beforeIndex] === item) {
        append('equal', item);
        beforeIndex += 1;
      } else {
        append('insert', item);
      }
    }
  } else if (isSubsequence(midAfter, midBefore)) {
    let afterIndex = 0;
    for (const item of midBefore) {
      if (midAfter[afterIndex] === item) {
        append('equal', item);
        afterIndex += 1;
      } else {
        append('delete', item);
      }
    }
  } else if ((midBefore.length + 1) * (midAfter.length + 1) > maxCells) {
    truncated = true;
    for (const item of midBefore) append('delete', item);
    for (const item of midAfter) append('insert', item);
  } else {
    const rows = midBefore.length + 1;
    const cols = midAfter.length + 1;
    const lengths = new Uint32Array(rows * cols);

    for (let i = midBefore.length - 1; i >= 0; i -= 1) {
      const b = midBefore[i];
      for (let j = midAfter.length - 1; j >= 0; j -= 1) {
        lengths[i * cols + j] =
          b === midAfter[j]
            ? (lengths[(i + 1) * cols + j + 1] ?? 0) + 1
            : Math.max(
                lengths[(i + 1) * cols + j] ?? 0,
                lengths[i * cols + j + 1] ?? 0
              );
      }
    }

    let i = 0;
    let j = 0;
    while (i < midBefore.length || j < midAfter.length) {
      const b = midBefore[i];
      const a = midAfter[j];
      if (b !== undefined && a !== undefined && b === a) {
        append('equal', b);
        i += 1;
        j += 1;
      } else if (
        b !== undefined &&
        (j === midAfter.length ||
          (lengths[(i + 1) * cols + j] ?? 0) >=
            (lengths[i * cols + j + 1] ?? 0))
      ) {
        append('delete', b);
        i += 1;
      } else if (a !== undefined) {
        append('insert', a);
        j += 1;
      } else {
        break;
      }
    }
  }

  for (const item of before.slice(beforeEnd)) append('equal', item);

  return { chunks, truncated };
}

function extractInlinePlainText(nodes: readonly Descendant[]): string {
  let out = '';
  for (const node of nodes) {
    if (isTextNode(node)) {
      out += node.text;
    } else if (isElementNode(node)) {
      out += extractInlinePlainText(node.children);
    }
  }
  return out;
}

function collectBlockPlainLines(
  nodes: readonly Descendant[],
  lines: string[]
): void {
  let inlineBuffer = '';
  const flushInline = () => {
    if (inlineBuffer.length > 0) {
      lines.push(inlineBuffer);
      inlineBuffer = '';
    }
  };

  for (const node of nodes) {
    if (isTextNode(node)) {
      inlineBuffer += node.text;
      continue;
    }
    if (!isElementNode(node)) continue;
    const hasInlineChildren = node.children.some((child) => isTextNode(child));
    flushInline();
    if (hasInlineChildren) {
      lines.push(extractInlinePlainText(node.children));
    } else {
      collectBlockPlainLines(node.children, lines);
    }
  }
  flushInline();
}

/**
 * Extract plain text from a string or descendant list, joining sibling blocks
 * with newlines so words across adjacent blocks never fuse together.
 */
export function extractAIPlainText(
  input: string | readonly Descendant[]
): string {
  if (typeof input === 'string') return input;
  const lines: string[] = [];
  collectBlockPlainLines(input, lines);
  return lines.join('\n');
}

function tokenizeAIDiffText(text: string): string[] {
  if (text.length === 0) return [];
  return text.match(/\n|[ \t\r\f\v]+|[^\s]+/g) ?? [];
}

/** Computes a bounded word-and-whitespace-preserving diff between before and after AI draft values. */
export function computeAIDraftDiff(
  before: string | readonly Descendant[],
  after: string | readonly Descendant[],
  options?: ComputeAIDraftDiffOptions
): AIDiffResult {
  const beforeStr = extractAIPlainText(before);
  const afterStr = extractAIPlainText(after);
  if (beforeStr === afterStr) {
    return Object.freeze({
      hasChanges: false,
      segments:
        beforeStr.length > 0
          ? Object.freeze([
              Object.freeze({ kind: 'equal' as const, text: beforeStr }),
            ])
          : Object.freeze([]),
      truncated: false,
    });
  }
  if (beforeStr.length === 0) {
    return Object.freeze({
      hasChanges: true,
      segments: Object.freeze([
        Object.freeze({ kind: 'insert' as const, text: afterStr }),
      ]),
      truncated: false,
    });
  }
  if (afterStr.length === 0) {
    return Object.freeze({
      hasChanges: true,
      segments: Object.freeze([
        Object.freeze({ kind: 'delete' as const, text: beforeStr }),
      ]),
      truncated: false,
    });
  }
  const maxTokens =
    options?.maxTokens !== undefined && options.maxTokens > 0
      ? Math.floor(options.maxTokens)
      : DEFAULT_DIFF_MAX_TOKENS;
  const { chunks, truncated } = diffTokenSequences(
    tokenizeAIDiffText(beforeStr),
    tokenizeAIDiffText(afterStr),
    maxTokens * maxTokens
  );
  const frozenSegments = Object.freeze(
    chunks.map((chunk) =>
      Object.freeze({ kind: chunk.kind, text: chunk.items.join('') })
    )
  );
  return Object.freeze({
    hasChanges: frozenSegments.some((segment) => segment.kind !== 'equal'),
    segments: frozenSegments,
    truncated,
  });
}

/** Live editor instance or static document snapshot targeted by an editor agent. */
export type EditorAgentTarget =
  | Editor
  | Readonly<{
      readonly id: string;
      readonly value: DocumentValue;
    }>;

type LensObjectLike = Readonly<{
  checkWrite?: (draft: CommitDraft) => CommitAdmission;
  name?: string;
  project?: (
    nodes: readonly Descendant[],
    root?: string
  ) => readonly Descendant[];
  projectMeta?: (
    meta: Readonly<Record<string, unknown>>
  ) => Readonly<Record<string, unknown>>;
  projectRecords?: (
    records: NonNullable<DocumentValue['records']>
  ) => NonNullable<DocumentValue['records']>;
  projectValue?: (doc: DocumentValue) => DocumentValue;
  readOnly?: boolean;
}>;

interface ProjectedBlockEntry {
  readonly blockId: string;
  readonly projectedIndex: number;
  readonly projectedNode: Descendant;
  readonly rawIndex: number;
  readonly rawNode: Descendant;
  readonly readIndex: number;
}

function isCustomLens(lens?: AIVisibilityLens): boolean {
  return lens !== undefined && lens !== 'allow-all';
}

function isLensReadOnly(lens?: AIVisibilityLens): boolean {
  if (!isCustomLens(lens)) return false;
  if (typeof lens !== 'object' || lens === null) return true;
  const port = lens as LensObjectLike;
  return (
    port.readOnly === true ||
    (typeof port.projectValue !== 'function' &&
      typeof port.project !== 'function')
  );
}

function projectDocumentWithLens(
  value: DocumentValue,
  lens?: AIVisibilityLens
): DocumentValue {
  if (!isCustomLens(lens)) return value;
  if (typeof lens !== 'object' || lens === null) return { children: [] };
  const port = lens as LensObjectLike;
  if (typeof port.projectValue === 'function') return port.projectValue(value);
  if (typeof port.project !== 'function') return { children: [] };
  let nextRoots: Record<string, readonly Descendant[]> | undefined;
  if (value.roots) {
    nextRoots = Object.create(null) as Record<string, readonly Descendant[]>;
    for (const rKey of Object.keys(value.roots)) {
      if (isSafeObjectKey(rKey) && Object.hasOwn(value.roots, rKey)) {
        nextRoots[rKey] = port.project(value.roots[rKey], rKey);
      }
    }
  }
  const nextRecords =
    typeof port.projectRecords === 'function' && value.records
      ? port.projectRecords(value.records)
      : undefined;
  const nextMeta =
    typeof port.projectMeta === 'function' && value.meta
      ? port.projectMeta(value.meta)
      : undefined;
  return {
    children: port.project(value.children, 'main'),
    ...(nextRoots ? { roots: nextRoots } : {}),
    ...(nextRecords && Object.keys(nextRecords).length > 0
      ? { records: nextRecords }
      : {}),
    ...(nextMeta && Object.keys(nextMeta).length > 0 ? { meta: nextMeta } : {}),
  };
}

function resolveRawIndexForProjectedNode(
  projectedNode: Descendant,
  projectedIndex: number,
  rawNodes: readonly Descendant[],
  rawIndexByRef: ReadonlyMap<object, number>,
  rawIdCounts: ReadonlyMap<string, number>,
  claimedRaw: ReadonlySet<number>,
  hasProjection: boolean
): number {
  const byRef = walkOrigin(projectedNode, (cur) => {
    const idx = rawIndexByRef.get(cur);
    return idx !== undefined && !claimedRaw.has(idx) ? idx : undefined;
  });
  if (byRef !== undefined) return byRef;
  if (
    isElementNode(projectedNode) &&
    typeof projectedNode.id === 'string' &&
    projectedNode.id.length > 0 &&
    rawIdCounts.get(projectedNode.id) === 1
  ) {
    return rawNodes.findIndex(
      (n, i) =>
        !claimedRaw.has(i) && isElementNode(n) && n.id === projectedNode.id
    );
  }
  return !hasProjection &&
    projectedIndex < rawNodes.length &&
    !claimedRaw.has(projectedIndex)
    ? projectedIndex
    : -1;
}

function buildRefAndIdIndex(nodes: readonly Descendant[]) {
  const indexByRef = new Map<object, number>();
  const idCounts = new Map<string, number>();
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (node && typeof node === 'object') indexByRef.set(node, i);
    if (
      isElementNode(node) &&
      typeof node.id === 'string' &&
      node.id.length > 0
    ) {
      idCounts.set(node.id, (idCounts.get(node.id) ?? 0) + 1);
    }
  }
  return { idCounts, indexByRef };
}

function projectBlocksWithOrigin(
  rawDoc: DocumentValue,
  lens?: AIVisibilityLens,
  root?: string,
  readDocOverride?: DocumentValue,
  editorHasProjection = false
): {
  readonly byRawIndex: ReadonlyMap<number, ProjectedBlockEntry>;
  readonly byReadIndex: ReadonlyMap<number, ProjectedBlockEntry>;
  readonly entries: readonly ProjectedBlockEntry[];
  readonly projectedDoc: DocumentValue;
  readonly rawDoc: DocumentValue;
  readonly readDoc: DocumentValue;
} {
  const docRoot = normalizeRoot(root);
  const readDoc = readDocOverride ?? rawDoc;
  const projectedDoc = projectDocumentWithLens(readDoc, lens);
  const rawNodes = readRootNodesSafe(rawDoc, docRoot);
  const readNodes = readRootNodesSafe(readDoc, docRoot);
  const projectedNodes = readRootNodesSafe(projectedDoc, docRoot);
  const hasLens = isCustomLens(lens);
  const hasProjection = hasLens || editorHasProjection;

  const { idCounts: rawIdCounts, indexByRef: rawIndexByRef } =
    buildRefAndIdIndex(rawNodes);
  const { idCounts: readIdCounts, indexByRef: readIndexByRef } =
    readDoc === rawDoc
      ? { idCounts: rawIdCounts, indexByRef: rawIndexByRef }
      : buildRefAndIdIndex(readNodes);

  const claimedRaw = new Set<number>();
  const claimedRead = new Set<number>();
  const entries: ProjectedBlockEntry[] = [];
  const byRawIndex = new Map<number, ProjectedBlockEntry>();
  const byReadIndex = new Map<number, ProjectedBlockEntry>();

  for (let pIdx = 0; pIdx < projectedNodes.length; pIdx += 1) {
    const projectedNode = projectedNodes[pIdx];
    const rawIndex = resolveRawIndexForProjectedNode(
      projectedNode,
      pIdx,
      rawNodes,
      rawIndexByRef,
      rawIdCounts,
      claimedRaw,
      hasProjection
    );
    if (rawIndex >= 0) claimedRaw.add(rawIndex);
    const readIndex =
      readDoc === rawDoc
        ? rawIndex
        : resolveRawIndexForProjectedNode(
            projectedNode,
            pIdx,
            readNodes,
            readIndexByRef,
            readIdCounts,
            claimedRead,
            hasLens
          );
    if (readIndex >= 0) claimedRead.add(readIndex);
    const entry: ProjectedBlockEntry = {
      blockId: getBlockIdAt(projectedNode, pIdx),
      projectedIndex: pIdx,
      projectedNode,
      rawIndex,
      rawNode: rawIndex >= 0 ? rawNodes[rawIndex] : projectedNode,
      readIndex,
    };
    entries.push(entry);
    if (rawIndex >= 0) byRawIndex.set(rawIndex, entry);
    if (readIndex >= 0) byReadIndex.set(readIndex, entry);
  }

  return { byRawIndex, byReadIndex, entries, projectedDoc, rawDoc, readDoc };
}

function projectBlocksForTarget(
  target: EditorAgentTarget,
  lens?: AIVisibilityLens,
  root?: string
) {
  if ('read' in target) {
    const rawDoc = getRawDocumentValue(target);
    const readDoc = valueGet(target);
    const editorHasProjection =
      ('kit' in target && (target.kit.hookMask & HOOK_PROJECT_READ) !== 0) ||
      rawDoc !== readDoc;
    return projectBlocksWithOrigin(
      rawDoc,
      lens,
      root,
      readDoc,
      editorHasProjection
    );
  }
  return projectBlocksWithOrigin(target.value, lens, root);
}

function resolveProjectedBlockEntry(
  entries: readonly ProjectedBlockEntry[],
  blockId: string
): ProjectedBlockEntry | null {
  for (const entry of entries) {
    if (
      (isElementNode(entry.projectedNode) &&
        entry.projectedNode.id === blockId) ||
      entry.blockId === blockId
    ) {
      return entry;
    }
  }
  const m = /^block-(\d+)$/.exec(blockId);
  if (m) {
    const idx = Number(m[1]);
    if (Number.isInteger(idx) && idx >= 0 && idx < entries.length) {
      return entries[idx];
    }
  }
  return null;
}

const SELECTION_START_MARKER = '<Selection>';

const SELECTION_END_MARKER = '</Selection>';

function isEditorReadOnly(editor: Editor): boolean {
  return Boolean(editor.state.readOnly);
}

function isNodeLockedFlag(node: Descendant | null | undefined): boolean {
  return Boolean(
    node &&
    isElementNode(node) &&
    (node as { readonly locked?: unknown }).locked === true
  );
}

function hasLockedDescendant(node: Descendant | null | undefined): boolean {
  if (!node) return false;
  if (isNodeLockedFlag(node)) return true;
  if (!isElementNode(node)) return false;
  return node.children.some(hasLockedDescendant);
}

function isPathLockedOnEditor(
  editor: Editor,
  path: Path,
  root?: string
): boolean {
  const docRoot = normalizeRoot(root);
  const lockPort = editor.getPort(LockPolicyPort);
  if (lockPort) {
    return lockPort.isPathLocked(path, docRoot, { includeDescendants: true });
  }
  const rawDoc = getRawDocumentValue(editor);
  for (let len = 1; len <= path.length; len += 1) {
    if (isNodeLockedFlag(getNodeAtDoc(rawDoc, path.slice(0, len), docRoot))) {
      return true;
    }
  }
  return hasLockedDescendant(getNodeAtDoc(rawDoc, path, docRoot));
}

function getBlockIdAt(node: Descendant, index: number): string {
  return isElementNode(node) &&
    typeof node.id === 'string' &&
    node.id.length > 0
    ? node.id
    : `block-${index}`;
}

function readPendingSuggestionsFromDoc(
  doc: DocumentValue
): AiSuggestionRecord[] {
  const col = doc.records?.suggestions;
  if (!col || typeof col !== 'object') return [];
  const out: AiSuggestionRecord[] = [];
  for (const [key, value] of Object.entries(col)) {
    if (!isSafeObjectKey(key) || !value || typeof value !== 'object') continue;
    const rec = value as Record<string, unknown>;
    if (
      typeof rec.id === 'string' &&
      (rec.kind === 'insert' || rec.kind === 'delete') &&
      typeof rec.offset === 'number' &&
      Array.isArray(rec.path) &&
      typeof rec.text === 'string'
    ) {
      out.push(rec as unknown as AiSuggestionRecord);
    }
  }
  return out;
}

/** Accepts or rejects a tracked authored change group or suggestion by ID. */
export function decideChange(
  editor: Editor,
  changeId: string,
  decision: 'accept' | 'reject'
): boolean {
  if (!changeId || isEditorReadOnly(editor)) return false;
  if (editor.kit.pluginsByKey.has('authored')) {
    const groupChanges = authoredChanges(editor, { group: changeId }).items;
    const singleChange =
      groupChanges.length === 0 ? authoredChange(editor, changeId) : null;
    const changes =
      groupChanges.length > 0
        ? groupChanges
        : singleChange
          ? [singleChange]
          : [];
    if (changes.length > 0) {
      const res = authoredDecide(editor, { action: decision, changes });
      return res?.status === 'applied' && !authoredChange(editor, changeId);
    }
  }
  const port = editor.getPort(AuthoredPolicyPort) as
    | AiAuthoredPortLike
    | undefined;
  if (port?.acceptSuggestion && port.rejectSuggestion) {
    return decision === 'accept'
      ? port.acceptSuggestion(changeId)
      : port.rejectSuggestion(changeId);
  }
  const sug = recordGet(editor, 'suggestions', changeId) as
    | AiSuggestionRecord
    | undefined;
  if (!sug) return false;
  const docRoot = normalizeRoot(sug.root);
  if (
    isPathLockedOnEditor(editor, sug.path, docRoot) ||
    (docRoot !== undefined && isPathLockedOnEditor(editor, [], 'main'))
  ) {
    return false;
  }
  if (decision === 'reject') {
    const committed = editor.tx(
      (tx) => {
        tx.deleteRecord('suggestions', changeId);
      },
      { merge: false, origin: 'authored:reject' }
    );
    return committed !== null;
  }
  const rawLeaf = getNodeAtDoc(getRawDocumentValue(editor), sug.path, docRoot);
  if (!rawLeaf || !isTextNode(rawLeaf)) return false;
  const committed = editor.tx(
    (tx) => {
      const clamped = Math.max(0, Math.min(sug.offset, rawLeaf.text.length));
      if (sug.kind === 'insert') {
        textInsertAt(
          tx,
          { offset: clamped, path: sug.path },
          sug.text,
          docRoot
        );
      } else if (sug.kind === 'delete') {
        const delLen = Math.min(sug.text.length, rawLeaf.text.length - clamped);
        if (delLen > 0) {
          textDeleteAt(
            tx,
            { offset: clamped, path: sug.path },
            delLen,
            docRoot
          );
        }
      }
      tx.deleteRecord('suggestions', changeId);
    },
    { merge: false, origin: 'authored:accept' }
  );
  return committed !== null;
}

interface ProposalDiffHunk {
  readonly deleteText: string;
  readonly end: number;
  readonly insertText: string;
  readonly start: number;
}

function spansToProposalHunks(
  spans: ReadonlyArray<WriteArtifactProposalOptions['spans'][number]>
): readonly ProposalDiffHunk[] {
  const hunks: ProposalDiffHunk[] = [];
  let cursor = 0;
  let openStart: number | null = null;
  let openDel = '';
  let openIns = '';
  const flush = () => {
    if (openStart === null) return;
    if (openDel.length > 0 || openIns.length > 0) {
      hunks.push({
        deleteText: openDel,
        end: openStart + openDel.length,
        insertText: openIns,
        start: openStart,
      });
    }
    openStart = null;
    openDel = '';
    openIns = '';
  };
  for (let index = 0; index < spans.length; index += 1) {
    const span = spans[index];
    const text = typeof span.text === 'string' ? span.text : '';
    if (span.kind === 'equal' || span.kind === 'keep') {
      const next = spans[index + 1];
      if (
        openStart !== null &&
        next &&
        next.kind !== 'equal' &&
        next.kind !== 'keep' &&
        /^\s+$/.test(text)
      ) {
        openDel += text;
        openIns += text;
        cursor += text.length;
        continue;
      }
      flush();
      cursor += text.length;
    } else if (span.kind === 'delete' || span.kind === 'remove') {
      if (openStart === null) openStart = cursor;
      openDel += text;
      cursor += text.length;
    } else {
      if (openStart === null) openStart = cursor;
      openIns += text;
    }
  }
  flush();
  return hunks;
}

function sameTextLeafProps(a: TextNode, b: TextNode): boolean {
  const aKeys = Object.keys(a).filter(
    (k) => k !== 'text' && a[k] !== undefined
  );
  const bKeys = Object.keys(b).filter(
    (k) => k !== 'text' && b[k] !== undefined
  );
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((k) => sameValue(a[k], b[k]));
}

function mergeAdjacentProposalLeaves(
  nodes: readonly Descendant[]
): Descendant[] {
  const out: Descendant[] = [];
  for (const node of nodes) {
    const prev = out.at(-1);
    if (
      prev &&
      isTextNode(prev) &&
      isTextNode(node) &&
      sameTextLeafProps(prev, node)
    ) {
      out[out.length - 1] = { ...prev, text: prev.text + node.text };
    } else {
      out.push(node);
    }
  }
  return out.length > 0 ? out : [{ text: '' }];
}

function isMarkForProposalChange(mark: unknown, changeId: string): boolean {
  if (!mark || typeof mark !== 'object') return false;
  const rec = mark as Record<string, unknown>;
  return (
    rec.change === changeId || rec.id === changeId || rec.groupId === changeId
  );
}

function stripProposalMarksFromChildren(
  children: readonly Descendant[],
  changeId: string
): { readonly children: Descendant[]; readonly reverted: boolean } {
  let reverted = false;
  const result: Descendant[] = [];
  for (const child of children) {
    if (isTextNode(child)) {
      const rawAuthored = (child as { readonly authored?: unknown }).authored;
      if (Array.isArray(rawAuthored)) {
        const matching = rawAuthored.filter((m) =>
          isMarkForProposalChange(m, changeId)
        );
        if (matching.length > 0) {
          reverted = true;
          const isInserted = matching.some(
            (m) => (m as { readonly kind?: unknown }).kind === 'insert'
          );
          if (isInserted) {
            continue;
          }
          const remaining = rawAuthored.filter(
            (m) => !isMarkForProposalChange(m, changeId)
          );
          const nextLeaf: Record<string, unknown> = { ...child };
          if (remaining.length > 0) {
            nextLeaf.authored = remaining;
          } else {
            delete nextLeaf.authored;
          }
          result.push(nextLeaf as TextNode);
          continue;
        }
      }
      result.push(cloneValue(child));
      continue;
    }
    if (isElementNode(child)) {
      const inner = stripProposalMarksFromChildren(child.children, changeId);
      if (inner.reverted) reverted = true;
      result.push({
        ...cloneValue(child),
        children: inner.children,
      });
      continue;
    }
    result.push(cloneValue(child));
  }
  return {
    children: mergeAdjacentProposalLeaves(result),
    reverted,
  };
}

function applyProposalHunksToChildren(
  children: readonly Descendant[],
  hunks: readonly ProposalDiffHunk[],
  makeMark: (kind: 'delete' | 'insert') => AuthoredMark
): Descendant[] {
  let globalOffset = 0;
  let hunkIdx = 0;

  const basePropsOf = (leaf: TextNode): Record<string, unknown> => {
    const props: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(leaf)) {
      if (k !== 'text' && k !== 'authored' && v !== undefined) {
        props[k] = cloneValue(v);
      }
    }
    return props;
  };

  const withAddedMark = (
    leaf: TextNode,
    text: string,
    mark: AuthoredMark
  ): TextNode => {
    const rawAuthored = (leaf as unknown as { readonly authored?: unknown })
      .authored;
    const existing = Array.isArray(rawAuthored)
      ? (rawAuthored as readonly AuthoredMark[]).map((m) => cloneValue(m))
      : [];
    return {
      ...basePropsOf(leaf),
      authored: [...existing, mark],
      text,
    };
  };

  const emitInsert = (baseLeaf: TextNode, text: string): TextNode => ({
    ...basePropsOf(baseLeaf),
    authored: [makeMark('insert')],
    text,
  });

  const transformNodes = (nodes: readonly Descendant[]): Descendant[] => {
    const out: Descendant[] = [];
    for (const node of nodes) {
      if (isTextNode(node)) {
        const leafStart = globalOffset;
        const leafEnd = leafStart + node.text.length;
        let localPos = 0;

        while (hunkIdx < hunks.length) {
          const hunk = hunks[hunkIdx];
          if (hunk.start > leafEnd) break;

          // Zero-length insert at boundary inside or at end of this leaf
          if (hunk.start === hunk.end) {
            if (hunk.start > leafEnd) break;
            const splitAt = Math.max(localPos, hunk.start - leafStart);
            if (splitAt > localPos) {
              out.push({
                ...cloneValue(node),
                text: node.text.slice(localPos, splitAt),
              });
              localPos = splitAt;
            }
            if (hunk.insertText.length > 0) {
              out.push(emitInsert(node, hunk.insertText));
            }
            hunkIdx += 1;
            continue;
          }

          if (hunk.start >= leafEnd) break;

          const delStart = Math.max(localPos, hunk.start - leafStart);
          const delEnd = Math.min(node.text.length, hunk.end - leafStart);
          if (delStart > localPos) {
            out.push({
              ...cloneValue(node),
              text: node.text.slice(localPos, delStart),
            });
            localPos = delStart;
          }
          if (delEnd > delStart) {
            out.push(
              withAddedMark(
                node,
                node.text.slice(delStart, delEnd),
                makeMark('delete')
              )
            );
            localPos = delEnd;
          }
          if (leafStart + delEnd >= hunk.end) {
            if (hunk.insertText.length > 0) {
              out.push(emitInsert(node, hunk.insertText));
            }
            hunkIdx += 1;
          } else {
            break;
          }
        }

        if (localPos < node.text.length) {
          out.push({
            ...cloneValue(node),
            text: node.text.slice(localPos),
          });
        } else if (node.text.length === 0 && out.length === 0) {
          out.push(cloneValue(node));
        }

        globalOffset = leafEnd;
        continue;
      }

      if (isElementNode(node)) {
        out.push({
          ...cloneValue(node),
          children: transformNodes(node.children),
        });
        continue;
      }

      out.push(cloneValue(node));
    }
    return mergeAdjacentProposalLeaves(out);
  };

  const transformed = transformNodes(children);
  if (hunkIdx < hunks.length) {
    const trailing: Descendant[] = [];
    for (; hunkIdx < hunks.length; hunkIdx += 1) {
      const hunk = hunks[hunkIdx];
      if (hunk.insertText.length > 0) {
        trailing.push({
          authored: [makeMark('insert')],
          text: hunk.insertText,
        });
      }
    }
    if (trailing.length > 0) {
      return mergeAdjacentProposalLeaves([...transformed, ...trailing]);
    }
  }
  return transformed;
}

/** Writes or updates a tracked artifact proposal's span hunks on a block. */
export function writeProposal(
  editor: Editor,
  options: WriteArtifactProposalOptions
): boolean {
  if (isEditorReadOnly(editor)) return false;
  const { entries } = projectBlocksForTarget(editor);
  const entry = resolveProjectedBlockEntry(entries, options.blockId);
  let targetPath: Path | null =
    entry && entry.rawIndex >= 0 ? [entry.rawIndex] : null;
  let targetNode: ElementNode | null =
    entry && isElementNode(entry.rawNode) ? entry.rawNode : null;
  let targetRoot: string | undefined;

  if (!targetPath || !targetNode) {
    const byId = nodesById(editor, options.blockId);
    if (byId && isElementNode(byId.node)) {
      targetPath = byId.path;
      targetNode = byId.node;
      targetRoot = byId.root;
    }
  }
  if (!targetPath || !targetNode) return false;
  if (isPathLockedOnEditor(editor, targetPath, targetRoot)) return false;

  const hunks = spansToProposalHunks(options.spans);
  const { children: restoredChildren, reverted } =
    stripProposalMarksFromChildren(targetNode.children, options.changeId);
  if (hunks.length === 0 && !reverted) return false;

  const now = Date.now();
  const makeMark = (kind: 'delete' | 'insert'): AuthoredMark => ({
    at: now,
    author: options.agentId,
    authorId: options.agentId,
    change: options.changeId,
    createdAt: now,
    ...(options.reason ? { data: { reason: options.reason } } : {}),
    groupId: options.changeId,
    id: options.changeId,
    kind,
  });

  const nextChildren =
    hunks.length > 0
      ? applyProposalHunksToChildren(restoredChildren, hunks, makeMark)
      : restoredChildren;

  const port = editor.getPort(AuthoredPolicyPort) as
    | AiAuthoredPortLike
    | undefined;
  const runWrite = () =>
    editor.tx(
      (tx) => {
        const liveNode = getNodeAtDoc(tx.getValue(), targetPath, targetRoot);
        if (!liveNode || !isElementNode(liveNode)) return;
        if (liveNode.children.length > 0) {
          nodesReplaceChildren(tx, [], {
            at: targetPath,
            count: liveNode.children.length,
            index: 0,
            root: targetRoot,
          });
        }
        nodesInsert(tx, nextChildren, {
          at: [...targetPath, 0],
          root: targetRoot,
        });
      },
      {
        merge: false,
        origin: 'ai:proposal',
        save: false,
        userId: options.agentId,
      }
    );

  const committed = port?.withViewAuthored
    ? port.withViewAuthored({ intent: 'direct' }, runWrite)
    : runWrite();
  return committed !== null;
}

function resolveSelectionBlockBounds(
  sel: Selection | Range | null,
  rootNodesLength: number
): readonly [number, number] | null {
  if (!sel || rootNodesLength === 0) return null;
  if (isRange(sel)) {
    const [start, end] = rangeEdges(sel);
    const startIdx = Math.max(
      0,
      Math.min(start.path[0] ?? 0, rootNodesLength - 1)
    );
    const endIdx = Math.max(
      startIdx,
      Math.min(end.path[0] ?? startIdx, rootNodesLength - 1)
    );
    return [startIdx, endIdx];
  }
  if (isNodeSelection(sel) && sel.paths.length > 0) {
    let minIdx = Number.POSITIVE_INFINITY;
    let maxIdx = -1;
    for (const p of sel.paths) {
      const idx = p[0];
      if (typeof idx === 'number' && idx >= 0 && idx < rootNodesLength) {
        if (idx < minIdx) minIdx = idx;
        if (idx > maxIdx) maxIdx = idx;
      }
    }
    if (maxIdx >= minIdx) return [minIdx, maxIdx];
  }
  return null;
}

/** Resolved block targets for an active AI selection. */
export type AISelectedBlocksResult = Readonly<{
  entries: ReadonlyArray<readonly [ElementNode, Path]>;
  partialLockedContainer: boolean;
}>;

/** Resolves the active AI selection into sibling target block entries. */
export function resolveAISelectedBlocks(
  editor: Editor,
  explicitSelection?: Selection | null
): AISelectedBlocksResult {
  const sel =
    explicitSelection === undefined ? selectionGet(editor) : explicitSelection;
  if (!sel) return { entries: [], partialLockedContainer: false };
  const root = normalizeRoot(selectionRoot(sel));
  const rootNodes = readRootNodesSafe(valueGet(editor), root);
  if (rootNodes.length === 0) {
    return { entries: [], partialLockedContainer: false };
  }

  if (isNodeSelection(sel)) {
    const entries: Array<readonly [ElementNode, Path]> = [];
    for (const p of sel.paths) {
      const node = getNodeAtDoc(valueGet(editor), p, root);
      if (node && isElementNode(node)) entries.push([node, p]);
    }
    entries.sort(([, a], [, b]) => pathCompare(a, b));
    return { entries, partialLockedContainer: false };
  }

  if (!isRange(sel)) {
    return { entries: [], partialLockedContainer: false };
  }

  const [start, end] = rangeEdges(sel);
  const startIdx = Math.max(
    0,
    Math.min(start.path[0] ?? 0, rootNodes.length - 1)
  );
  const endIdx = Math.max(
    startIdx,
    Math.min(end.path[0] ?? startIdx, rootNodes.length - 1)
  );
  const entries: Array<readonly [ElementNode, Path]> = [];
  for (let i = startIdx; i <= endIdx; i += 1) {
    const node = rootNodes[i];
    if (node && isElementNode(node)) entries.push([node, [i]]);
  }
  return { entries, partialLockedContainer: false };
}

function hasHiddenLensDescendant(
  rawNode: Descendant,
  projectedNode: Descendant
): boolean {
  if (isTextNode(rawNode)) {
    return !isTextNode(projectedNode) || rawNode.text !== projectedNode.text;
  }
  if (!isElementNode(rawNode) || !isElementNode(projectedNode)) return true;
  if (rawNode.children.length !== projectedNode.children.length) return true;
  for (let i = 0; i < rawNode.children.length; i += 1) {
    if (
      hasHiddenLensDescendant(rawNode.children[i], projectedNode.children[i])
    ) {
      return true;
    }
  }
  return false;
}

function collectReferencedChildRootNodes(
  nodes: readonly Descendant[],
  roots: Readonly<Record<string, readonly Descendant[]>> | undefined,
  seenRoots = new Set<string>()
): Descendant[] {
  if (!roots) return [];
  const extra: Descendant[] = [];
  const walk = (list: readonly Descendant[]) => {
    for (const node of list) {
      if (!isElementNode(node)) continue;
      const { childRoots } = node as { readonly childRoots?: unknown };
      if (childRoots && typeof childRoots === 'object') {
        for (const rootKey of Object.values(
          childRoots as Record<string, unknown>
        )) {
          if (
            typeof rootKey === 'string' &&
            !seenRoots.has(rootKey) &&
            Object.hasOwn(roots, rootKey)
          ) {
            seenRoots.add(rootKey);
            const rootChildren = roots[rootKey];
            if (Array.isArray(rootChildren) && rootChildren.length > 0) {
              extra.push(...rootChildren);
              walk(rootChildren);
            }
          }
        }
      }
      if (node.children.length > 0) walk(node.children);
    }
  };
  walk(nodes);
  return extra;
}

function serializeNodesWithEditorMarkdown(
  editor: Editor,
  nodes: readonly Descendant[],
  lens?: AIVisibilityLens
): string {
  const markdownEntry = editor.kit?.pluginsByKey?.get('markdown');
  const mdApi = (editor.getPort(EditorMarkdownApiPort) ??
    (markdownEntry
      ? editor._resolvePlugin('markdown', markdownEntry.handle).api
      : undefined)) as
    | {
        readonly serialize?: (
          options?: Readonly<{
            readonly document?: DocumentValue;
            projection?: 'proposed';
          }>
        ) => unknown;
      }
    | undefined;
  const fullProjected = projectDocumentWithLens(valueGet(editor), lens);
  const serializeOne = (targetNodes: readonly Descendant[]): string => {
    const doc: DocumentValue = {
      children: targetNodes,
      ...(fullProjected.roots ? { roots: fullProjected.roots } : {}),
    };
    if (typeof mdApi?.serialize === 'function') {
      try {
        const res = mdApi.serialize({
          document: doc,
          projection: 'proposed',
        }) as
          | string
          | { readonly data?: unknown; readonly markdown?: unknown }
          | undefined;
        if (typeof res === 'string') return res;
        if (res && typeof res === 'object') {
          if (typeof res.data === 'string') return res.data;
          if (typeof res.markdown === 'string') return res.markdown;
        }
      } catch {
        // Fallback to standalone markdown serializer
      }
    }
    try {
      const result = serializeMarkdown(targetNodes, {
        lossPolicy: 'allow',
        projection: 'proposed',
      });
      if (result.ok) return result.data;
    } catch {
      // Malformed blocks must not crash AI context collection.
    }
    return getPlainText(targetNodes);
  };

  const primary = serializeOne(nodes);
  if (primary.trim().length > 0) return primary;

  const childRootNodes = collectReferencedChildRootNodes(
    nodes,
    fullProjected.roots
  );
  if (childRootNodes.length === 0) return primary;

  const flattenToTextBlocks = (list: readonly Descendant[]): Descendant[] => {
    const out: Descendant[] = [];
    for (const item of list) {
      if (!isElementNode(item)) continue;
      if (item.children.some((c) => isElementNode(c))) {
        out.push(...flattenToTextBlocks(item.children));
      } else if (getPlainText([item]).trim().length > 0) {
        out.push(item);
      }
    }
    return out;
  };
  const blocks = flattenToTextBlocks(childRootNodes);
  return blocks.length > 0 ? serializeOne(blocks) : primary;
}

export function hasEditableAISelection(
  editor: Editor,
  refs?: HasEditableAISelectionRefs
): boolean {
  if (isEditorReadOnly(editor) || isLensReadOnly(refs?.lens)) return false;
  const { byReadIndex, readNodes, root, sel } = resolveSelectionContext(
    editor,
    refs?.lens
  );
  if (!sel || readNodes.length === 0) return false;

  const checkReadIndex = (readIdx: number): boolean => {
    if (readIdx < 0 || readIdx >= readNodes.length) return false;
    const entry = byReadIndex.get(readIdx);
    if (!entry || entry.rawIndex < 0) return false;
    if (
      isCustomLens(refs?.lens) &&
      hasHiddenLensDescendant(entry.rawNode, entry.projectedNode)
    ) {
      return false;
    }
    const rawBlockPath: Path = [entry.rawIndex];
    return (
      !isPathLockedOnEditor(editor, rawBlockPath, root) &&
      !refs?.lockedBlocks?.some(
        (lb) =>
          pathEquals(lb.path, rawBlockPath) ||
          pathIsAncestor(lb.path, rawBlockPath) ||
          pathEquals(lb.path, [readIdx]) ||
          pathIsAncestor(lb.path, [readIdx])
      )
    );
  };

  if (refs?.tableCells) {
    if (refs.tableCells.length === 0) return false;
    return refs.tableCells.some(
      (cellRef) => !isPathLockedOnEditor(editor, cellRef.path, root)
    );
  }

  if (sel.kind === 'grid') {
    if (!Array.isArray(sel.tablePath) || sel.tablePath.length === 0) {
      return false;
    }
    if (isPathLockedOnEditor(editor, sel.tablePath, root)) return false;
    const gridPaths = (sel as { readonly paths?: readonly Path[] }).paths;
    if (Array.isArray(gridPaths) && gridPaths.length > 0) {
      return gridPaths.some((p) => !isPathLockedOnEditor(editor, p, root));
    }
    return true;
  }

  if (isNodeSelection(sel)) {
    if (sel.paths.length === 0) return false;
    const sortedTopIndices = [...new Set(sel.paths.map((p) => p[0]))]
      .filter((idx): idx is number => typeof idx === 'number')
      .toSorted((a, b) => a - b);
    for (let i = 1; i < sortedTopIndices.length; i += 1) {
      if (sortedTopIndices[i] !== sortedTopIndices[i - 1] + 1) {
        return false;
      }
    }
    return sel.paths.some((p) => {
      const idx = p[0];
      if (typeof idx !== 'number' || !checkReadIndex(idx)) return false;
      const entry = byReadIndex.get(idx);
      return Boolean(
        entry &&
        entry.rawIndex >= 0 &&
        !isPathLockedOnEditor(editor, [entry.rawIndex, ...p.slice(1)], root)
      );
    });
  }

  if (
    !isRange(sel) ||
    !nodeGet(editor, sel.anchor.path, root) ||
    !nodeGet(editor, sel.focus.path, root)
  ) {
    return false;
  }
  const [start, end] = rangeEdges(sel);
  const startIdx = start.path[0] ?? 0;
  const endIdx = end.path[0] ?? startIdx;
  if (startIdx < 0 || endIdx >= readNodes.length) return false;
  if (startIdx === endIdx) {
    if (!checkReadIndex(startIdx)) return false;
    const entry = byReadIndex.get(startIdx);
    if (!entry || entry.rawIndex < 0) return false;
    const rawStartPath: Path = [entry.rawIndex, ...start.path.slice(1)];
    const rawEndPath: Path = [entry.rawIndex, ...end.path.slice(1)];
    return (
      !isPathLockedOnEditor(editor, rawStartPath, root) ||
      !isPathLockedOnEditor(editor, rawEndPath, root)
    );
  }
  for (let i = startIdx; i <= endIdx; i += 1) {
    if (checkReadIndex(i)) return true;
  }
  return false;
}

function spliceMarkerIntoNode(
  node: Descendant,
  relativePath: Path,
  offset: number,
  marker: string
): Descendant {
  if (relativePath.length === 0) {
    if (!isTextNode(node)) return node;
    const clamped = Math.max(0, Math.min(offset, node.text.length));
    return {
      ...node,
      text: `${node.text.slice(0, clamped)}${marker}${node.text.slice(clamped)}`,
    };
  }
  if (!isElementNode(node)) return node;
  const [childIdx, ...rest] = relativePath;
  if (
    childIdx === undefined ||
    childIdx < 0 ||
    childIdx >= node.children.length
  ) {
    return node;
  }
  return {
    ...node,
    children: node.children.map((child, idx) =>
      idx === childIdx
        ? spliceMarkerIntoNode(child, rest, offset, marker)
        : child
    ),
  };
}

function sliceNodeTextRange(
  node: Descendant,
  basePath: Path,
  start: Point,
  end: Point
): Descendant | null {
  if (isTextNode(node)) {
    if (
      pathCompare(basePath, start.path) < 0 ||
      pathCompare(basePath, end.path) > 0
    ) {
      return null;
    }
    const lo = pathEquals(basePath, start.path)
      ? Math.max(0, Math.min(start.offset, node.text.length))
      : 0;
    const hi = pathEquals(basePath, end.path)
      ? Math.max(lo, Math.min(end.offset, node.text.length))
      : node.text.length;
    return { ...node, text: node.text.slice(lo, hi) };
  }
  if (isElementNode(node)) {
    const nextChildren: Descendant[] = [];
    for (let i = 0; i < node.children.length; i += 1) {
      const sliced = sliceNodeTextRange(
        node.children[i],
        [...basePath, i],
        start,
        end
      );
      if (sliced) nextChildren.push(sliced);
    }
    if (nextChildren.length === 0) return null;
    return { ...node, children: nextChildren };
  }
  return null;
}

function getRelativeDescendant(
  node: Descendant,
  relativePath: Path
): Descendant | null {
  let cur: Descendant = node;
  for (const seg of relativePath) {
    if (!isElementNode(cur) || seg < 0 || seg >= cur.children.length) {
      return null;
    }
    cur = cur.children[seg];
  }
  return cur;
}

function buildForbiddenReplacementMask(a: string, b: string): Uint8Array {
  const mask = new Uint8Array(b.length);
  let hasBracketToken = false;
  const bracketRe = /\[[^[\]\r\n]{1,64}\]|<[^<>\r\n]{1,64}>/g;
  let m: RegExpExecArray | null;
  while ((m = bracketRe.exec(b)) !== null) {
    if (!a.includes(m[0])) {
      hasBracketToken = true;
      mask.fill(1, m.index, m.index + m[0].length);
    }
  }
  if (!hasBracketToken && !/\s/.test(b) && !a.includes(b)) return mask.fill(1);
  const wordRe = /\S+/g;
  while ((m = wordRe.exec(b)) !== null) {
    if (!m[0].includes('[') && !m[0].includes('<') && !a.includes(m[0])) {
      mask.fill(1, m.index, m.index + m[0].length);
    }
  }
  return mask;
}

function findLongestCommonSubstring(a: string, b: string) {
  if (a.length < 2 || b.length < 2 || a.length * b.length > 200_000) {
    return null;
  }
  const forbiddenB = buildForbiddenReplacementMask(a, b);
  const prev = new Int32Array(b.length + 1);
  let bestLen = 0;
  let bestA = 0;
  let bestB = 0;
  for (let i = 1; i <= a.length; i += 1) {
    const chA = a.charCodeAt(i - 1);
    for (let j = b.length; j >= 1; j -= 1) {
      if (forbiddenB[j - 1] === 0 && chA === b.charCodeAt(j - 1)) {
        const cur = prev[j - 1] + 1;
        prev[j] = cur;
        if (cur > bestLen) {
          bestLen = cur;
          bestA = i - cur;
          bestB = j - cur;
        }
      } else {
        prev[j] = 0;
      }
    }
  }
  return bestLen >= 2 ? { aIdx: bestA, bIdx: bestB, len: bestLen } : null;
}

function mapRawOffsetInSlice(
  rawText: string,
  projText: string,
  rawStart: number,
  rawEnd: number,
  projStart: number,
  projEnd: number,
  rawOffset: number,
  isEnd: boolean
): number {
  let pre = 0;
  const maxPre = Math.min(rawEnd - rawStart, projEnd - projStart);
  while (
    pre < maxPre &&
    rawText.charCodeAt(rawStart + pre) === projText.charCodeAt(projStart + pre)
  ) {
    pre += 1;
  }
  if (rawOffset <= rawStart + pre) {
    return projStart + Math.max(0, rawOffset - rawStart);
  }
  let suf = 0;
  const maxSuf = Math.min(rawEnd - rawStart - pre, projEnd - projStart - pre);
  while (
    suf < maxSuf &&
    rawText.charCodeAt(rawEnd - 1 - suf) ===
      projText.charCodeAt(projEnd - 1 - suf)
  ) {
    suf += 1;
  }
  if (rawOffset >= rawEnd - suf) return projEnd - (rawEnd - rawOffset);
  const midRS = rawStart + pre;
  const midRE = rawEnd - suf;
  const midPS = projStart + pre;
  const midPE = projEnd - suf;
  const lcs = findLongestCommonSubstring(
    rawText.slice(midRS, midRE),
    projText.slice(midPS, midPE)
  );
  if (!lcs) return isEnd ? midPE : midPS;
  const aS = midRS + lcs.aIdx;
  const bS = midPS + lcs.bIdx;
  if (rawOffset < aS) {
    return mapRawOffsetInSlice(
      rawText,
      projText,
      midRS,
      aS,
      midPS,
      bS,
      rawOffset,
      isEnd
    );
  }
  if (rawOffset <= aS + lcs.len) return bS + (rawOffset - aS);
  return mapRawOffsetInSlice(
    rawText,
    projText,
    aS + lcs.len,
    midRE,
    bS + lcs.len,
    midPE,
    rawOffset,
    isEnd
  );
}

function mapSelectionPointToProjected(
  point: Point,
  sourceNode: Descendant,
  projectedNode: Descendant,
  isEnd: boolean
): Point {
  const rel = point.path.slice(1);
  const srcLeaf = getRelativeDescendant(sourceNode, rel);
  const projLeaf = getRelativeDescendant(projectedNode, rel);
  if (!srcLeaf || !projLeaf || !isTextNode(srcLeaf) || !isTextNode(projLeaf)) {
    return point;
  }
  const clamped = Math.max(0, Math.min(point.offset, srcLeaf.text.length));
  if (srcLeaf.text === projLeaf.text) {
    return clamped === point.offset ? point : { ...point, offset: clamped };
  }
  const mappedOffset = mapRawOffsetInSlice(
    srcLeaf.text,
    projLeaf.text,
    0,
    srcLeaf.text.length,
    0,
    projLeaf.text.length,
    clamped,
    isEnd
  );
  return { ...point, offset: mappedOffset };
}

function resolveSelectionContext(editor: Editor, lens?: AIVisibilityLens) {
  const sel = selectionGet(editor);
  const root = sel ? normalizeRoot(selectionRoot(sel)) : undefined;
  const readNodes = readRootNodesSafe(valueGet(editor), root);
  const { byReadIndex } = projectBlocksForTarget(editor, lens, root);
  return { byReadIndex, readNodes, root, sel };
}

/** Serializes selected editor blocks to markdown with locked block placeholders. */
export function serializeAIEditContext(
  editor: Editor,
  options?: SerializeAIEditContextOptions
): SerializedAIEditContext {
  const { byReadIndex, readNodes, root, sel } = resolveSelectionContext(
    editor,
    options?.lens
  );
  const [startIdx, endIdx] = resolveSelectionBlockBounds(
    sel,
    readNodes.length
  ) ?? [0, readNodes.length - 1];

  const providedByPath = new Map(
    (options?.lockedBlocks ?? []).map((entry) => [
      entry.path.join(','),
      entry.ref,
    ])
  );
  const usedRefs = new Set(providedByPath.values());
  let nextRefIndex = 1;
  const allocateRef = (): string => {
    while (usedRefs.has(`l${nextRefIndex}`)) {
      nextRefIndex += 1;
    }
    const ref = `l${nextRefIndex}`;
    usedRefs.add(ref);
    nextRefIndex += 1;
    return ref;
  };

  // Partial intra-block selection: serialize only the trimmed inline selection
  if (sel && isRange(sel) && !rangeIsCollapsed(sel) && startIdx === endIdx) {
    const entry = byReadIndex.get(startIdx);
    if (entry && isElementNode(entry.projectedNode)) {
      const rawPath: Path = [entry.rawIndex >= 0 ? entry.rawIndex : startIdx];
      const providedRef =
        providedByPath.get(rawPath.join(',')) ??
        providedByPath.get(String(startIdx));
      const locked =
        entry.rawIndex < 0 ||
        providedRef !== undefined ||
        isPathLockedOnEditor(editor, rawPath, root);
      const isTextBearing =
        entry.projectedNode.children.length > 0 &&
        entry.projectedNode.children.every(
          (child) =>
            isTextNode(child) ||
            (isElementNode(child) && INLINE_TEXT_ELEMENT_TYPES.has(child.type))
        );
      if (!locked && isTextBearing) {
        const [rawStart, rawEnd] = rangeEdges(sel);
        const fullText = getPlainText([entry.projectedNode]);
        const sliced = sliceNodeTextRange(
          entry.projectedNode,
          [startIdx],
          rawStart,
          rawEnd
        );
        if (sliced && isElementNode(sliced)) {
          const slicedText = getPlainText([sliced]);
          if (slicedText.length > 0 && slicedText.length < fullText.length) {
            const trimmedChildren = sliced.children.map((child) =>
              cloneValue(child)
            );
            const firstChild = trimmedChildren[0];
            if (firstChild && isTextNode(firstChild)) {
              trimmedChildren[0] = {
                ...firstChild,
                text: firstChild.text.trimStart(),
              };
            }
            const lastIdx = trimmedChildren.length - 1;
            const lastChild = trimmedChildren[lastIdx];
            if (lastChild && isTextNode(lastChild)) {
              trimmedChildren[lastIdx] = {
                ...lastChild,
                text: lastChild.text.trimEnd(),
              };
            }
            const inlineParagraph: ElementNode = {
              children: trimmedChildren,
              type: 'paragraph',
            };
            return Object.freeze({
              lockedContext: '',
              markdown: serializeNodesWithEditorMarkdown(
                editor,
                [inlineParagraph],
                options?.lens
              ).trim(),
              refs: Object.freeze([]),
            });
          }
        }
      }
    }
  }

  const parts: string[] = [];
  const lockedSummaries: string[] = [];
  const refs: AILockedBlockRef[] = [];
  let unlockedRun: Descendant[] = [];

  const flushUnlocked = () => {
    if (unlockedRun.length === 0) return;
    const md = serializeNodesWithEditorMarkdown(
      editor,
      unlockedRun,
      options?.lens
    ).trim();
    if (md) parts.push(md);
    unlockedRun = [];
  };

  for (let i = startIdx; i <= endIdx; i += 1) {
    const entry = byReadIndex.get(i);
    if (!entry) continue;
    const { projectedNode } = entry;
    const rawPath: Path = [entry.rawIndex >= 0 ? entry.rawIndex : i];
    const providedRef =
      providedByPath.get(rawPath.join(',')) ?? providedByPath.get(String(i));
    const locked =
      entry.rawIndex < 0 ||
      providedRef !== undefined ||
      isPathLockedOnEditor(editor, rawPath, root);
    if (!locked) {
      unlockedRun.push(projectedNode);
      continue;
    }
    flushUnlocked();
    const ref = providedRef ?? allocateRef();
    refs.push({ path: rawPath, ref });
    parts.push(`<${LOCKED_BLOCK_PLACEHOLDER_TAG} ref="${ref}" />`);
    const summary = clipCitationSnippet(getPlainText([projectedNode]));
    lockedSummaries.push(
      `<${LOCKED_BLOCK_PLACEHOLDER_TAG} ref="${ref}" />: ${summary}`
    );
  }
  flushUnlocked();

  return Object.freeze({
    lockedContext: lockedSummaries.join('\n'),
    markdown: parts.join('\n\n'),
    refs: Object.freeze(refs),
  });
}

/** Serializes the active editor selection to markdown with optional selection markers. */
export function serializeAISelectionMarkdown(
  editor: Editor,
  options?: SerializeAISelectionMarkdownOptions
): string {
  const { byReadIndex, readNodes, sel } = resolveSelectionContext(
    editor,
    options?.lens
  );
  if (!sel || readNodes.length === 0) return '';

  if (isNodeSelection(sel)) {
    const picked: Descendant[] = [];
    const seenIdx = new Set<number>();
    for (const p of sel.paths) {
      const idx = p[0];
      if (typeof idx !== 'number' || seenIdx.has(idx)) continue;
      seenIdx.add(idx);
      const entry = byReadIndex.get(idx);
      if (entry) picked.push(cloneValue(entry.projectedNode));
    }
    return picked.length > 0
      ? serializeNodesWithEditorMarkdown(editor, picked, options?.lens)
      : '';
  }

  if (!isRange(sel)) return '';

  const [rawStart, rawEnd] = rangeEdges(sel);
  const [startIdx, endIdx] = resolveSelectionBlockBounds(
    sel,
    readNodes.length
  ) ?? [0, readNodes.length - 1];

  const selectedEntries: Array<{
    readonly idx: number;
    readonly node: Descendant;
    readonly sourceNode: Descendant;
  }> = [];
  for (let i = startIdx; i <= endIdx; i += 1) {
    const entry = byReadIndex.get(i);
    if (!entry) continue;
    selectedEntries.push({
      idx: i,
      node: cloneValue(entry.projectedNode),
      sourceNode:
        entry.rawIndex >= 0 ? entry.rawNode : (readNodes[i] ?? entry.rawNode),
    });
  }
  if (selectedEntries.length === 0) return '';

  const entryByIdx = new Map(selectedEntries.map((e) => [e.idx, e]));
  const mapPoint = (pt: Point, isEnd: boolean) => {
    const e = entryByIdx.get(pt.path[0] ?? -1);
    return e
      ? mapSelectionPointToProjected(pt, e.sourceNode, e.node, isEnd)
      : pt;
  };
  const start = mapPoint(rawStart, false);
  const end = mapPoint(rawEnd, true);

  const expanded = !rangeIsCollapsed(sel);
  if (options?.includeSelectionMarkers && expanded) {
    const blocks = selectedEntries.map((e) => e.node);
    const posByIdx = new Map(selectedEntries.map((e, pos) => [e.idx, pos]));
    for (const [marker, point] of [
      [SELECTION_END_MARKER, end],
      [SELECTION_START_MARKER, start],
    ] as const) {
      const pos = posByIdx.get(point.path[0] ?? -1);
      if (pos !== undefined) {
        blocks[pos] = spliceMarkerIntoNode(
          blocks[pos],
          point.path.slice(1),
          point.offset,
          marker
        );
      }
    }
    return serializeNodesWithEditorMarkdown(editor, blocks, options?.lens)
      .replace(/\\?<Selection\\?>/g, SELECTION_START_MARKER)
      .replace(/\\?<\/Selection\\?>/g, SELECTION_END_MARKER);
  }
  if (expanded) {
    const sliced = selectedEntries
      .map((e) => sliceNodeTextRange(e.node, [e.idx], start, end))
      .filter((s): s is Descendant => s !== null);
    return sliced.length > 0
      ? serializeNodesWithEditorMarkdown(editor, sliced, options?.lens)
      : '';
  }
  return serializeNodesWithEditorMarkdown(
    editor,
    selectedEntries.map((e) => e.node),
    options?.lens
  );
}

/** Reads editable workspace blocks visible through the configured AI visibility lens. */
export function readWorkspaceAiEditableBlocks(
  editor: Editor,
  options: Readonly<{
    authorId: string;
    lens: AIVisibilityLens;
    limit?: number;
  }>
): readonly EditorReadBlock[] {
  const agent = createEditorAgent(editor, options);
  try {
    const res = agent.executeSync('editor_read', {
      limit: options.limit ?? 200,
    });
    return res.ok && res.kind === 'read' ? res.blocks : [];
  } finally {
    agent.dispose();
  }
}

/** Marks read blocks that currently contain pending authored suggestions. */
export function annotatePendingAuthoredBlocks(
  editor: Editor,
  blocks: readonly EditorReadBlock[],
  options?: Readonly<{ lens?: AIVisibilityLens }>
): readonly WorkspaceAiSnapshotBlock[] {
  const { byRawIndex, projectedDoc } = projectBlocksForTarget(
    editor,
    options?.lens
  );
  const pendingIds = new Set<string>();
  for (const sug of readPendingSuggestionsFromDoc(projectedDoc)) {
    if (normalizeRoot(sug.root) !== undefined) continue;
    const entry =
      sug.path[0] !== undefined ? byRawIndex.get(sug.path[0]) : undefined;
    if (entry) pendingIds.add(entry.blockId);
  }
  return pendingIds.size === 0
    ? blocks
    : blocks.map((b) =>
        pendingIds.has(b.id) ? { ...b, hasPendingSuggestion: true } : b
      );
}

/** Extracts deduplicated external context record references from editor blocks. */
export function readWorkspaceAiRecordRefs(
  editor: Editor,
  options?: Readonly<{
    authorId?: string;
    lens?: AIVisibilityLens;
    limit?: number;
    maxRecords?: number;
    recordProviders?: readonly AIContextRecordProvider[];
  }>
): readonly AIContextRecordRef[] {
  const providers = options?.recordProviders;
  if (!providers?.length) return [];
  const limit = options?.limit ?? 200;
  const maxRecords = options?.maxRecords ?? 100;
  const refs: AIContextRecordRef[] = [];
  const seen = new Set<string>();
  const topBlocks = childrenGet(editor).slice(0, limit);
  const walk = (nodes: readonly Descendant[], basePath: Path) => {
    for (let i = 0; i < nodes.length && refs.length < maxRecords; i += 1) {
      const node = nodes[i];
      if (!isElementNode(node)) continue;
      const path = [...basePath, i];
      const blockId = getBlockIdAt(node, i);
      for (const provider of providers) {
        const extracted = provider.extract?.({
          blockId,
          node,
          path,
          read: getLegacyEditorRead(editor),
        });
        if (!extracted) continue;
        for (const ref of Array.isArray(extracted) ? extracted : [extracted]) {
          const metaKey = ref.metadata ? JSON.stringify(ref.metadata) : '';
          const key = `${ref.kind}:${ref.id}:${metaKey}`;
          if (seen.has(key)) continue;
          seen.add(key);
          refs.push(ref);
          if (refs.length >= maxRecords) return;
        }
      }
      walk(node.children, path);
    }
  };
  walk(topBlocks, []);
  return refs;
}

/** Captures a projected workspace snapshot of blocks, markdown, and context refs. */
export function readWorkspaceAiEditorSnapshot(
  editor: Editor,
  options: ReadWorkspaceAiEditorSnapshotOptions
): WorkspaceAiEditorSnapshot {
  const rawBlocks = readWorkspaceAiEditableBlocks(editor, options);
  const blocks = annotatePendingAuthoredBlocks(editor, rawBlocks, {
    lens: options.lens,
  });
  const recordRefs = readWorkspaceAiRecordRefs(editor, options);
  const markdown = rawBlocks
    .map((block) => block.markdown)
    .filter(Boolean)
    .join('\n\n');
  return {
    blocks,
    markdown,
    recordRefs,
  };
}

/** Execution lifecycle status of a displayed AI tool activity item. */
export type AIToolActivityStatus = 'done' | 'error' | 'running';

/** Status record describing a single AI tool invocation for UI display. */
export type AIToolActivity = Readonly<{
  counts?: Readonly<{ blocks?: number; pages?: number; records?: number }>;
  detail?: string;
  id: string;
  items?: readonly string[];
  label?: string;
  name: string;
  status: AIToolActivityStatus;
}>;

/** AI tool activity record narrowed to a completed done or error status. */
export type SettledAIToolActivity<T extends AIToolActivity = AIToolActivity> =
  Omit<T, 'status'> &
    Readonly<{
      status: Exclude<AIToolActivityStatus, 'running'>;
    }>;

/** Final turn outcome used when settling running AI tool activity labels. */
export type AIToolActivityTurnOutcome = 'aborted' | 'done' | 'error';

/** Options specifying the turn outcome when finalizing AI tool activities. */
export type FinalizeAIToolActivitiesOptions = Readonly<{
  outcome?: AIToolActivityTurnOutcome;
}>;

const TRAILING_ELLIPSIS_RE = /\s*(?:\.{3}|…)\s*$/u;

const LEADING_WORD_RE = /^([A-Za-z]+)(.*)$/u;

const PROGRESSIVE_VERB_ROWS =
  'analyzing:analyze:Analyzed calling:call:Called checking:check:Checked creating:create:Created deleting:delete:Deleted drafting:draft:Drafted editing:edit:Edited fetching:fetch:Fetched finding:find:Found generating:generate:Generated loading:load:Loaded opening:open:Opened proposing:propose:Proposed querying:query:Queried reading:read:Read refreshing:refresh:Refreshed running:run:Ran saving:save:Saved searching:search:Searched sending:send:Sent summarizing:summarize:Summarized syncing:sync:Synced updating:update:Updated verifying:verify:Verified writing:write:Wrote';

let progressiveVerbMap: Map<string, readonly [string, string]> | undefined;

const lookupProgressiveVerb = (word: string) => {
  if (!progressiveVerbMap) {
    progressiveVerbMap = new Map(
      PROGRESSIVE_VERB_ROWS.split(' ').map((r) => {
        const [k, b, p] = r.split(':');
        return [k, [b, p] as const];
      })
    );
  }
  return progressiveVerbMap.get(word);
};

const settleToolLabel = (
  label: string,
  outcome: AIToolActivityTurnOutcome
): string => {
  const trimmed = label.replace(TRAILING_ELLIPSIS_RE, '').trim();
  if (!trimmed) return label;
  const match = LEADING_WORD_RE.exec(trimmed);
  if (match) {
    const [, word, rest] = match;
    const verb = lookupProgressiveVerb(word.toLowerCase());
    if (verb) {
      if (outcome === 'done') return `${verb[1]}${rest}`;
      if (outcome === 'error') return `Could not ${verb[0]}${rest}`;
      return `Stopped ${word.toLowerCase()}${rest}`;
    }
  }
  if (outcome === 'done') return trimmed;
  if (outcome === 'error') {
    return /\bfailed$/iu.test(trimmed) ? trimmed : `${trimmed} failed`;
  }
  return /\bstopped$/iu.test(trimmed) ? trimmed : `${trimmed} stopped`;
};

/** Inserts or replaces an AI tool activity entry by matching ID. */
export const upsertAIToolActivity = <T extends AIToolActivity>(
  tools: readonly T[],
  tool: T
): T[] =>
  tools.some((item) => item.id === tool.id)
    ? tools.map((item) => (item.id === tool.id ? tool : item))
    : [...tools, tool];

/** Transitions a running AI tool activity to done or error with past-tense label. */
export const finalizeAIToolActivity = <T extends AIToolActivity>(
  tool: T,
  options?: FinalizeAIToolActivitiesOptions
): SettledAIToolActivity<T> => {
  if (tool.status !== 'running') return tool as T & SettledAIToolActivity<T>;
  const outcome = options?.outcome ?? 'done';
  return {
    ...tool,
    ...(tool.label !== undefined
      ? { label: settleToolLabel(tool.label, outcome) }
      : {}),
    status: outcome === 'done' ? 'done' : 'error',
  };
};

/** Settles every still-running AI tool activity entry in a list. */
export const finalizeAIToolActivities = <T extends AIToolActivity>(
  tools: readonly T[],
  options?: FinalizeAIToolActivitiesOptions
): ReadonlyArray<SettledAIToolActivity<T>> =>
  tools.every((t) => t.status !== 'running')
    ? (tools as ReadonlyArray<T & SettledAIToolActivity<T>>)
    : tools.map((tool) => finalizeAIToolActivity(tool, options));
