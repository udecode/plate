import {
  type Descendant,
  type DocumentValue,
  type Editor,
  getNodeAtDoc,
  getProjectedNodeOrigin,
  isEditorProjected,
  isElementNode,
  isSafeObjectKey,
  LockPolicyPort,
  type Path,
  childrenGet,
  valueGet,
} from '../../../core';
import { getRawDocumentValue } from '../../../core/commit-pipeline';
import { normalizeRoot } from '../../../core/step-validate';
import {
  type AIContextRecordProvider,
  type AIContextRecordRef,
  type AIVisibilityLens,
  type EditorReadBlock,
  type EditorToolCall,
  createEditorAgent,
} from '../editorAgent';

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

/** Live editor instance or static document snapshot targeted by an editor agent. */
export type EditorAgentTarget =
  | Editor
  | Readonly<{
      readonly id: string;
      readonly value: DocumentValue;
    }>;

export interface AiSuggestionRecord {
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

export interface AiAuthoredPortLike {
  readonly acceptSuggestion?: (id: string) => boolean;
  readonly rejectSuggestion?: (id: string) => boolean;
  readonly withViewAuthored?: <T>(
    view: Readonly<{ readonly intent?: 'direct' | 'propose' }>,
    fn: () => T
  ) => T;
}

type LensObjectLike = Readonly<{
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

export function readRootNodesSafe(
  doc: DocumentValue,
  root?: string
): readonly Descendant[] {
  if (!root || root === 'main') return doc.children;
  const { roots } = doc;
  return roots && Object.hasOwn(roots, root) ? (roots[root] ?? []) : [];
}

function getBlockIdAt(node: Descendant, index: number): string {
  return isElementNode(node) &&
    typeof node.id === 'string' &&
    node.id.length > 0
    ? node.id
    : `block-${index}`;
}

export function isEditorReadOnly(editor: Editor): boolean {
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

export function isPathLockedOnEditor(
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

export function isCustomLens(lens?: AIVisibilityLens): boolean {
  return lens !== undefined && lens !== 'allow-all';
}

export function isLensReadOnly(lens?: AIVisibilityLens): boolean {
  if (!isCustomLens(lens)) return false;
  if (typeof lens !== 'object' || lens === null) return true;
  const port = lens as LensObjectLike;
  return (
    port.readOnly === true ||
    (typeof port.projectValue !== 'function' &&
      typeof port.project !== 'function')
  );
}

export function projectDocumentWithLens(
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

export function projectBlocksForTarget(
  target: EditorAgentTarget,
  lens?: AIVisibilityLens,
  root?: string
) {
  if ('~state' in target) {
    const rawDoc = getRawDocumentValue(target);
    const readDoc = valueGet(target);
    const editorHasProjection = isEditorProjected(target) || rawDoc !== readDoc;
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

export function resolveProjectedBlockEntry(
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
          read: editor.state,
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
