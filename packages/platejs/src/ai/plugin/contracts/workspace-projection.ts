import { authoredChanges, projectAuthoredDocument } from '../../../authored';
import {
  blocksIn,
  type DocumentJSON,
  type Editor,
  elementOf,
  hasPlugin,
  isElementNode,
  type NodeJSON,
  valueOf,
} from '../../../core';
import { selectionRoot } from '../../../core/tree-selection';
import {
  getEditorEffectiveLens,
  tryResolveAILensView,
} from '../aiPolicy.internal';
import {
  type IndexPath as Path,
  isLiveEditor,
  isSafeObjectKey,
  normalizeRoot,
  pathOfBlock,
  readRootChildrenFromDoc,
} from '../aiTree.internal';
import {
  type AIContextRecordProvider,
  type AIContextRecordRef,
  type AIVisibilityLens,
  createEditorAgent,
  type EditorReadBlock,
} from '../editorAgent';

/** Read block entry annotated with whether it holds a pending suggestion. */
export type WorkspaceAiSnapshotBlock = EditorReadBlock &
  Readonly<{ hasPendingSuggestion?: boolean }>;

/** Live editor instance or static document snapshot targeted by an editor agent. */
export type EditorAgentTarget =
  | Editor
  | Readonly<{
      readonly id: string;
      readonly value: DocumentJSON;
    }>;

type LensObjectLike = Readonly<{
  project?: (nodes: readonly NodeJSON[], root?: string) => readonly NodeJSON[];
  projectMeta?: (
    meta: Readonly<Record<string, unknown>>
  ) => Readonly<Record<string, unknown>>;
  projectRecords?: (
    records: NonNullable<DocumentJSON['records']>
  ) => NonNullable<DocumentJSON['records']>;
  projectValue?: (doc: DocumentJSON) => DocumentJSON;
  readOnly?: boolean;
}>;

interface ProjectedBlockEntry {
  readonly blockId: string;
  readonly projectedIndex: number;
  readonly projectedNode: NodeJSON;
  readonly rawIndex: number;
  readonly rawNode: NodeJSON;
  readonly readIndex: number;
}

export function readRootNodesSafe(
  doc: DocumentJSON,
  root?: string
): readonly NodeJSON[] {
  return readRootChildrenFromDoc(doc, root);
}

function getBlockIdAt(node: NodeJSON, index: number): string {
  return isElementNode(node) &&
    typeof node.id === 'string' &&
    node.id.length > 0
    ? node.id
    : `block-${index}`;
}

export function isEditorReadOnly(editor: Editor): boolean {
  return Boolean(editor.readOnly);
}

function isCustomLens(lens?: AIVisibilityLens): boolean {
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
  value: DocumentJSON,
  lens?: AIVisibilityLens
): DocumentJSON {
  if (!isCustomLens(lens)) return value;
  if (typeof lens !== 'object' || lens === null) return { children: [] };
  const port = lens as LensObjectLike;
  if (typeof port.projectValue === 'function') return port.projectValue(value);
  if (typeof port.project !== 'function') return { children: [] };
  let nextRoots: Record<string, readonly NodeJSON[]> | undefined;
  if (value.roots) {
    nextRoots = Object.create(null) as Record<string, readonly NodeJSON[]>;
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
      ? (port.projectMeta(value.meta) as DocumentJSON['meta'])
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
  projectedNode: NodeJSON,
  projectedIndex: number,
  rawNodes: readonly NodeJSON[],
  rawIndexByRef: ReadonlyMap<object, number>,
  rawIdCounts: ReadonlyMap<string, number>,
  claimedRaw: ReadonlySet<number>,
  hasProjection: boolean
): number {
  const byRef = rawIndexByRef.get(projectedNode);
  if (byRef !== undefined && !claimedRaw.has(byRef)) return byRef;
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

function buildRefAndIdIndex(nodes: readonly NodeJSON[]) {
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
  rawDoc: DocumentJSON,
  lens?: AIVisibilityLens,
  root?: string,
  baseForProjection?: DocumentJSON
): {
  readonly byRawIndex: ReadonlyMap<number, ProjectedBlockEntry>;
  readonly byReadIndex: ReadonlyMap<number, ProjectedBlockEntry>;
  readonly entries: readonly ProjectedBlockEntry[];
  readonly projectedDoc: DocumentJSON;
  readonly rawDoc: DocumentJSON;
  readonly readDoc: DocumentJSON;
} {
  const docRoot = normalizeRoot(root);
  const projectedDoc = projectDocumentWithLens(
    baseForProjection ?? rawDoc,
    lens
  );
  const rawNodes = readRootNodesSafe(rawDoc, docRoot);
  const projectedNodes = readRootNodesSafe(projectedDoc, docRoot);
  const hasLens = isCustomLens(lens);

  const { idCounts: rawIdCounts, indexByRef: rawIndexByRef } =
    buildRefAndIdIndex(rawNodes);

  const claimedRaw = new Set<number>();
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
      hasLens
    );
    if (rawIndex >= 0) claimedRaw.add(rawIndex);
    const entry: ProjectedBlockEntry = {
      blockId: getBlockIdAt(projectedNode, pIdx),
      projectedIndex: pIdx,
      projectedNode,
      rawIndex,
      rawNode: rawIndex >= 0 ? rawNodes[rawIndex] : projectedNode,
      readIndex: rawIndex,
    };
    entries.push(entry);
    if (rawIndex >= 0) {
      byRawIndex.set(rawIndex, entry);
      byReadIndex.set(rawIndex, entry);
    }
  }

  return {
    byRawIndex,
    byReadIndex,
    entries,
    projectedDoc,
    rawDoc,
    readDoc: rawDoc,
  };
}

export function projectBlocksForTarget(
  target: EditorAgentTarget,
  lens?: AIVisibilityLens,
  root?: string
) {
  if (isLiveEditor(target)) {
    const effective = getEditorEffectiveLens(target, lens) ?? 'allow-all';
    const rawDoc = valueOf(target);
    const authoredDoc = hasPlugin(target, 'authored')
      ? projectAuthoredDocument(target, 'accepted')
      : rawDoc;
    return projectBlocksWithOrigin(rawDoc, effective, root, authoredDoc);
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
  const pendingIds = new Set<string>();

  const confinedView = tryResolveAILensView(
    editor,
    options?.lens ?? 'allow-all',
    'annotatePendingAuthoredBlocks'
  );
  if (confinedView && hasPlugin(confinedView, 'authored')) {
    const { byRawIndex } = projectBlocksForTarget(confinedView, options?.lens);
    const changes = authoredChanges(confinedView, { state: 'pending' });
    for (const change of changes) {
      for (const part of change.parts) {
        if (normalizeRoot(selectionRoot(part.base)) !== undefined) continue;
        const touched = part.node
          ? [elementOf(confinedView, part.node)].filter(
              (b): b is NonNullable<typeof b> => b !== null
            )
          : blocksIn(confinedView, part.base);
        for (const blk of touched) {
          const path = pathOfBlock(confinedView, blk);
          const topIdx = path[0];
          if (topIdx === undefined) continue;
          const entry = byRawIndex.get(topIdx);
          if (entry) pendingIds.add(entry.blockId);
        }
      }
    }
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
  const view = tryResolveAILensView(
    editor,
    options?.lens ?? 'allow-all',
    'readWorkspaceAiRecordRefs'
  );
  if (!view) return [];
  const limit = options?.limit ?? 200;
  const maxRecords = options?.maxRecords ?? 100;
  const refs: AIContextRecordRef[] = [];
  const seen = new Set<string>();
  const { entries } = projectBlocksForTarget(view, options?.lens);
  const topBlocks = entries.slice(0, limit).map((e) => e.projectedNode);
  const walk = (nodes: readonly NodeJSON[], basePath: Path) => {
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
          read: view.state,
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
