import {
  type DocId,
  type DocProjectionSpec,
  type DocSummaryInput,
  parseDocId,
  parseDocUrl,
  parseStrictFrontmatter,
  type WorkspaceLinkKind,
  type WorkspaceLinkRef,
} from 'plitejs/workspace';

import {
  type Descendant,
  type EditorDocumentValue,
  type EditorJsonValue,
  ElementApi,
  TextApi,
} from '../core';
import { extractDocumentReferences } from '../features/reference';

const REF_QUERY_OR_HASH = /[?#]/;
const MARKDOWN_FRONTMATTER_KEY = 'markdown.frontmatter';

const parseSlashDocId = (ref: string): DocId | null => {
  if (!ref.startsWith('/')) return null;
  const rawTarget = ref.slice(1).split(REF_QUERY_OR_HASH, 1)[0]?.trim();

  if (!rawTarget || rawTarget.includes('/')) return null;

  return parseDocId(rawTarget);
};

const extractTextContent = (node: Descendant): string => {
  if (TextApi.isText(node)) return node.text;
  if (!ElementApi.isElement(node)) return '';

  return node.children.map(extractTextContent).join('');
};

const walkPlateDescendants = (
  nodes: readonly Descendant[],
  links: WorkspaceLinkRef[],
  tags: Set<string>,
  state: { title?: string },
  currentBlockId?: string,
  docId?: DocId
): void => {
  for (const node of nodes) {
    if (TextApi.isText(node)) {
      const record = node as Readonly<Record<string, unknown>>;

      if (typeof record.url === 'string') {
        const parsed = parseDocUrl(record.url);

        if (parsed) {
          links.push({
            kind: 'link',
            resolved: true,
            targetId: parsed.id,
            ...(parsed.blockId !== undefined
              ? { blockId: parsed.blockId }
              : {}),
            ...(node.text.trim().length > 0 ? { label: node.text.trim() } : {}),
            ...(parsed.root !== undefined ? { root: parsed.root } : {}),
            ...(currentBlockId !== undefined
              ? { sourceBlockId: currentBlockId }
              : {}),
          });
        }
      }
      continue;
    }

    if (!ElementApi.isElement(node)) continue;

    const record = node as Readonly<Record<string, unknown>>;
    const blockId = typeof record.id === 'string' ? record.id : currentBlockId;

    if (
      state.title === undefined &&
      ((record.type === 'heading' && record.level === 1) ||
        record.type === 'h1')
    ) {
      const headingText = extractTextContent(node).trim();

      if (headingText.length > 0) {
        state.title = headingText;
      }
    }

    if (record.type === 'tag' && typeof record.value === 'string') {
      const tag = record.value.trim();

      if (tag.length > 0) tags.add(tag);
    }

    if (record.type === 'mention' && typeof record.ref === 'string') {
      const parsedUrl = parseDocUrl(record.ref);

      if (parsedUrl) {
        links.push({
          kind: 'link',
          resolved: true,
          targetId: parsedUrl.id,
          ...(parsedUrl.blockId !== undefined
            ? { blockId: parsedUrl.blockId }
            : {}),
          ...(typeof record.value === 'string' && record.value.trim().length > 0
            ? { label: record.value.trim() }
            : {}),
          ...(parsedUrl.root !== undefined ? { root: parsedUrl.root } : {}),
          ...(blockId !== undefined ? { sourceBlockId: blockId } : {}),
        });
      } else {
        const slashId = parseSlashDocId(record.ref);

        if (slashId) {
          links.push({
            kind: 'link',
            resolved: true,
            targetId: slashId,
            ...(typeof record.value === 'string' &&
            record.value.trim().length > 0
              ? { label: record.value.trim() }
              : {}),
            ...(blockId !== undefined ? { sourceBlockId: blockId } : {}),
          });
        }
      }
    }

    const urlField =
      typeof record.docUrl === 'string'
        ? record.docUrl
        : typeof record.url === 'string'
          ? record.url
          : undefined;

    if (urlField !== undefined) {
      const parsed = parseDocUrl(urlField);

      if (parsed) {
        const hasChildRoots =
          typeof record.childRoots === 'object' &&
          record.childRoots !== null &&
          !Array.isArray(record.childRoots) &&
          Object.keys(record.childRoots).length > 0;
        const isSyncedPortal =
          record.type === 'synced_block' ||
          (hasChildRoots && typeof record.docUrl === 'string');

        // A synced portal carrying a self `docUrl` points to this page itself,
        // not an external embed edge.
        if (isSyncedPortal && docId !== undefined && parsed.id === docId) {
          walkPlateDescendants(
            node.children,
            links,
            tags,
            state,
            blockId,
            docId
          );
          continue;
        }

        const kind: WorkspaceLinkKind =
          record.type === 'embed' || isSyncedPortal ? 'embed' : 'link';

        links.push({
          kind,
          resolved: true,
          targetId: parsed.id,
          ...(parsed.blockId !== undefined ? { blockId: parsed.blockId } : {}),
          ...(parsed.root !== undefined ? { root: parsed.root } : {}),
          ...(blockId !== undefined ? { sourceBlockId: blockId } : {}),
        });
      }
    }

    walkPlateDescendants(node.children, links, tags, state, blockId, docId);
  }
};

const toStringList = (value: EditorJsonValue | undefined): string[] => {
  if (typeof value === 'string' && value.trim().length > 0) {
    return [value.trim()];
  }
  if (!Array.isArray(value)) return [];

  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
};

const extractFrontmatterMeta = (
  document: EditorDocumentValue
): Readonly<{
  aliases: readonly string[];
  properties?: Readonly<Record<string, EditorJsonValue>>;
  tags: readonly string[];
  title?: string;
}> => {
  const stored = document.meta?.[MARKDOWN_FRONTMATTER_KEY];

  if (
    typeof stored !== 'object' ||
    stored === null ||
    !('format' in stored) ||
    !('value' in stored) ||
    (stored.format !== 'yaml' && stored.format !== 'toml') ||
    typeof stored.value !== 'string'
  ) {
    return { aliases: [], tags: [] };
  }

  const fence = stored.format === 'toml' ? '+++' : '---';
  const parsed = parseStrictFrontmatter(
    `${fence}\n${stored.value}\n${fence}\n`
  );

  if (parsed.status !== 'valid') {
    return { aliases: [], tags: [] };
  }

  const { fields } = parsed;
  let title: string | undefined;
  const aliases: string[] = [];
  const tags: string[] = [];

  for (const [key, val] of Object.entries(fields)) {
    const lower = key.toLowerCase();

    if (lower === 'title' && typeof val === 'string' && val.trim().length > 0) {
      title = val.trim();
    } else if (lower === 'aliases' || lower === 'alias') {
      aliases.push(...toStringList(val));
    } else if (lower === 'tags' || lower === 'tag') {
      tags.push(...toStringList(val));
    }
  }

  return {
    aliases,
    ...(Object.keys(fields).length > 0 ? { properties: fields } : {}),
    tags,
    ...(title !== undefined ? { title } : {}),
  };
};

/**
 * Extracts a normalized workspace `DocSummaryInput` from a Plate `EditorDocumentValue`,
 * capturing `doc://` links and embeds, `ref:` and `[[wikilink]]`/`![[embed]]` document
 * references (`BaseReferencePlugin`), `mention` `/<docId>` links, frontmatter `title`,
 * `tags`, `aliases`, and `properties`, level-1 heading titles, and inline tags.
 */
export const extractPlateDocProjection = (
  document: EditorDocumentValue,
  docId?: DocId
): DocSummaryInput => {
  const links: WorkspaceLinkRef[] = [];
  const tags = new Set<string>();
  const state: { title?: string } = {};

  walkPlateDescendants(document.children, links, tags, state, undefined, docId);

  if (document.roots) {
    for (const rootChildren of Object.values(document.roots)) {
      if (Array.isArray(rootChildren)) {
        walkPlateDescendants(
          rootChildren,
          links,
          tags,
          state,
          undefined,
          docId
        );
      }
    }
  }

  const fmMeta = extractFrontmatterMeta(document);

  for (const tag of fmMeta.tags) tags.add(tag);

  for (const ref of extractDocumentReferences(document)) {
    const kind: WorkspaceLinkKind = ref.embed ? 'embed' : 'link';
    const parsedUrl = parseDocUrl(ref.ref);

    if (parsedUrl) {
      links.push({
        kind,
        resolved: true,
        targetId: parsedUrl.id,
        ...(parsedUrl.blockId !== undefined
          ? { blockId: parsedUrl.blockId }
          : {}),
        ...(ref.blockId !== undefined ? { blockId: ref.blockId } : {}),
        ...(parsedUrl.root !== undefined ? { root: parsedUrl.root } : {}),
        ...(ref.root !== undefined ? { root: ref.root } : {}),
        ...(ref.sourceBlockId !== undefined
          ? { sourceBlockId: ref.sourceBlockId }
          : {}),
      });
      continue;
    }

    const slashId = parseSlashDocId(ref.ref);

    if (slashId) {
      links.push({
        kind,
        resolved: true,
        targetId: slashId,
        ...(ref.blockId !== undefined ? { blockId: ref.blockId } : {}),
        ...(ref.root !== undefined ? { root: ref.root } : {}),
        ...(ref.sourceBlockId !== undefined
          ? { sourceBlockId: ref.sourceBlockId }
          : {}),
      });
      continue;
    }

    // Bare reference/wikilink targets stay `resolved: false` so `WorkspaceGraphStore.resolveAlias`
    // checks live DocIds first and then dynamically resolves Obsidian titles and aliases.
    const trimmed = ref.ref.trim();

    if (trimmed.length > 0) {
      links.push({
        kind,
        resolved: false,
        unresolvedTarget: trimmed,
        ...(ref.blockId !== undefined ? { blockId: ref.blockId } : {}),
        ...(ref.alias !== undefined ? { label: ref.alias } : {}),
        ...(ref.root !== undefined ? { root: ref.root } : {}),
        ...(ref.sourceBlockId !== undefined
          ? { sourceBlockId: ref.sourceBlockId }
          : {}),
      });
    }
  }

  const resolvedTitle = fmMeta.title ?? state.title;

  return {
    ...(fmMeta.aliases.length > 0 ? { aliases: fmMeta.aliases } : {}),
    links,
    ...(fmMeta.properties !== undefined
      ? { properties: fmMeta.properties }
      : {}),
    ...(tags.size > 0 ? { tags: [...tags] } : {}),
    ...(resolvedTitle !== undefined ? { title: resolvedTitle } : {}),
  };
};

/**
 * Creates an index-backed `DocProjectionSpec` for Plate workspaces that extracts
 * `doc://`, `ref:`, `[[wikilink]]`/`![[embed]]`, `mention` `/<docId>` links,
 * frontmatter metadata, level-1 heading titles, and tags.
 */
export const createPlateDocProjection = (): DocProjectionSpec =>
  Object.freeze({
    compute: (ctx, docId) => extractPlateDocProjection(ctx.value(), docId),
  });

export {
  acquireFolderAuthorityLock,
  type ApplyWorkspaceDiagnosticActionsOptions,
  applyWorkspaceDiagnosticActions,
  assertCloudSafeReceipt,
  type AttachTransclusionPortalInput,
  type AckExternalPushInput,
  type AckExternalPushResult,
  ackExternalPush,
  attachTransclusionPortal,
  type AttachWorkspaceTransclusionInput,
  type AttachWorkspaceTransclusionResult,
  type BlockIdSpanMap,
  type BlockSpanEntry,
  CANONICAL_AUTHORITY_LOCK_PATH,
  type CloudSafeDenialReason,
  type CloudSafeEvaluation,
  type CloudSafeFilePayload,
  type CloudSafePolicy,
  type CloudSafeReceipt,
  type CloudSafeResult,
  type ConnectWorkspaceDiagnosticsOptions,
  connectWorkspaceDiagnostics,
  type CoordinatedWorkspaceAuth,
  coordinatedWorkspaceTransport,
  type CoordinatedWorkspaceTransportOptions,
  type CreateExternalEntityStateInput,
  createExternalEntityState,
  type CreateExternalMountTriggerOptions,
  createExternalMountTrigger,
  createMemoryExternalMountStateStore,
  type CreateMultiBufferOptions,
  createMultiBuffer,
  createMultiBufferDiagnosticDecorationSource,
  type CreateWorkspaceOptions,
  createWorkspace,
  createWorkspaceTransclusion,
  createWorkspaceUndoManager,
  DEFAULT_CLOUD_SAFE_POLICY,
  DEFAULT_MAX_TRANSCLUSION_COMPONENTS,
  DEFAULT_MAX_TRANSCLUSION_DEPTH,
  DEFAULT_MAX_TRANSCLUSION_NODES,
  DEFAULT_TRANSCLUSION_ELEMENT_TYPE,
  DEFAULT_TRANSCLUSION_PARAGRAPH_TYPE,
  DEFAULT_TRANSCLUSION_ROOT_PREFIX,
  DEFAULT_TRANSCLUSION_ROOT_SLOT,
  defaultDocProjection,
  defineFieldOwnershipLedger,
  defineWorkspaceIndex,
  type DetachTransclusionPortalOptions,
  detachTransclusionPortal,
  type DirectoryEntryHandleLike,
  type DirectoryFileHandleLike,
  type DirectoryFileWritableLike,
  directoryHandleFileSystemAdapter,
  type DirectoryHandleFsOptions,
  type DirectoryHandleLike,
  type DocHandle,
  type DocHandleSnapshot,
  type DocHandleStatus,
  type DocId,
  type DocProjectionSpec,
  type DocSummary,
  type DocSummaryInput,
  type DocumentBlockBatch,
  type DocumentBlockQuery,
  type DocumentBlockRange,
  type DocumentBlockSource,
  type DocumentSkeleton,
  type DocumentSkeletonBlock,
  type DocumentSkeletonView,
  type DocumentSkeletonViewSnapshot,
  type DocumentSkeletonViewport,
  type DocUrl,
  evaluateShapeFilter,
  type ExcerptInput,
  type ExcerptRange,
  type ExcerptStatus,
  EXTERNAL_MOUNT_DEFAULT_MAX_OSCILLATIONS,
  EXTERNAL_MOUNT_MAX_SEEN_VERSIONS,
  EXTERNAL_MOUNT_ORIGIN_PREFIX,
  type ExternalCausalVector,
  type ExternalDeletePolicy,
  type ExternalEntityLifecycle,
  type ExternalEntityState,
  type ExternalFieldConflict,
  type ExternalInFlightPush,
  type ExternalMountAdapter,
  type ExternalMountEntity,
  type ExternalMountOutboxPayload,
  type ExternalMountPullResult,
  type ExternalMountPushRequest,
  type ExternalMountPushResult,
  type ExternalMountStatePutResult,
  type ExternalMountStateSnapshot,
  type ExternalMountStateStore,
  externalMountOrigin,
  externalMountTopic,
  type ExtractDocumentSkeletonOptions,
  extractDocumentSkeleton,
  extractTransclusionEdges,
  extractTransclusionIds,
  extractTransclusionIdsFromSlice,
  extractTransclusionSubgraph,
  failExternalPush,
  type FieldAuthority,
  type FieldConflictPolicy,
  type FieldOwnershipLedger,
  type FieldOwnershipLedgerSpec,
  type FieldOwnershipRule,
  type FileBridgeRecord,
  type FileReconcileMetrics,
  type InboundFieldRejection,
  markExternalLocalDelete,
  type OutboundFieldOmission,
  type PlanExternalOutboundInput,
  type PlanExternalOutboundResult,
  planExternalOutbound,
  type ReconcileExternalDeleteResult,
  type ReconcileExternalInboundInput,
  type ReconcileExternalInboundResult,
  reconcileExternalDelete,
  reconcileExternalInbound,
  type FileReconcileResult,
  type FileSystemAdapter,
  type FileSystemEntry,
  type FileSystemStat,
  flattenTransclusions,
  type FlattenTransclusionsOptions,
  type FlattenTransclusionsResult,
  type FolderAuthorityAcquireOptions,
  type FolderAuthorityAcquireResult,
  type FolderAuthorityCheckResult,
  type FolderAuthorityConflict,
  type FolderAuthorityLease,
  type FolderAuthorityLock,
  type FolderAuthorityRenewOptions,
  type FolderAuthorityVerifyOptions,
  type ForeignSyncSentinel,
  type ForeignSyncSentinelKind,
  formatDocUrl,
  type Frontiers,
  HARD_MAX_TRANSCLUSION_DEPTH,
  hasTransclusionRoots,
  type HydratedDocumentBlock,
  injectTransclusionRoots,
  inspectDocumentMetaCloudSafe,
  inspectFrontmatterCloudSafe,
  isCloudSafeReceipt,
  isDocUrl,
  isTransclusionEditorMutable,
  isTransclusionRootKey,
  isValidDocId,
  isValidTransclusionId,
  isValidTransclusionRole,
  isValidTransclusionScope,
  isValidVaultPath,
  locateMultiBufferDiagnostic,
  memoryFileSystemAdapter,
  type MergeTransclusionHostsOptions,
  mergeTransclusionHosts,
  mintRandomElementId,
  type MultiBuffer,
  type MultiBufferCreateEditorContext,
  type MultiBufferDiagnosticDecorationOptions,
  type MultiBufferDiagnosticLocation,
  type MultiBufferEditOptions,
  type MultiBufferEditRefusal,
  type MultiBufferEditResult,
  type MultiBufferExcerpt,
  type MultiBufferExcerptPatch,
  type MultiBufferLocation,
  type MultiBufferPointLocation,
  type MultiBufferRangeEdit,
  type MultiBufferRefusalReason,
  type MultiBufferSnapshot,
  type NormalizeTransclusionPasteSliceOptions,
  normalizeTransclusionPasteSlice,
  normalizeVaultPath,
  type OpenDocumentSkeletonOptions,
  openWorkspace,
  type OpenWorkspaceFilesystemBridgeResult,
  type OpenWorkspaceOptions,
  openWorkspaceFilesystemBridge,
  type ParsedBlockSpan,
  type ParsedDocUrl,
  parseDocId,
  parseDocUrl,
  parseStrictFrontmatter,
  parseTransclusionRootKey,
  readTransclusionPortal,
  rebindDocumentIds,
  type RebindDocumentIdsInput,
  type RebindDocumentIdsResult,
  replaceTransclusionSliceRoots,
  type ShapeCursor,
  type ShapeFilter,
  type ShapeSpec,
  type ShapeSubscriptionStatus,
  type SpanFidelity,
  type StagedDoc,
  stampTransclusionSliceOrigin,
  type StrictFrontmatterResult,
  stripTransclusionRoots,
  type TextSourceSpan,
  toTransclusionRootKey,
  type TransclusionDocumentInput,
  type TransclusionDocumentLike,
  type TransclusionGraphValidationOptions,
  type TransclusionGraphValidationResult,
  type TransclusionLocation,
  type TransclusionNodeConfig,
  type TransclusionPortalInfo,
  type TransclusionRole,
  type TransclusionRootKey,
  type TransclusionScope,
  type TransclusionSliceOrigin,
  unwrapTransclusionsInSlice,
  type UnwrapTransclusionsSliceOptions,
  validateTransclusionGraph,
  type VaultPath,
  type VaultReconcileReport,
  verifyCloudSafeFile,
  type VerifyCloudSafeFileOptions,
  createSkeletonSearchCursor,
  createWorkspaceSearchMultiBuffer,
  replaceInWorkspace,
  SearchRevisionMismatchError,
  searchWorkspace,
  type SkeletonBlockSource,
  type SkeletonSearchCursorOptions,
  type SkeletonSearchMatch,
  type StructuralNodeEdit,
  type Workspace,
  WORKSPACE_MULTIBUFFER_ORIGIN,
  WORKSPACE_TRANSCLUSION_ORIGIN,
  type WorkspaceAliasResolution,
  type WorkspaceBranch,
  type WorkspaceBranchBlockedReason,
  type WorkspaceBranchCheckpoint,
  type WorkspaceBranchConflict,
  type WorkspaceBranchDiff,
  type WorkspaceBranchMergeOptions,
  type WorkspaceBranchMergeResult,
  type WorkspaceBranchRebaseOptions,
  type WorkspaceBranchRebaseResult,
  type WorkspaceBridgeConflictPolicy,
  type WorkspaceBridgeConflictResolution,
  type WorkspaceBridgeDeletePolicy,
  type WorkspaceBridgeTarget,
  type WorkspaceBucketIndex,
  type WorkspaceCodecParseResult,
  type WorkspaceCodecSerializeResult,
  type WorkspaceCodecSerializeSpansInput,
  type WorkspaceCommit,
  type WorkspaceCreateDocOptions,
  type WorkspaceCreateEditorContext,
  type WorkspaceDelta,
  type WorkspaceDiagnosticBatchOutcome,
  type WorkspaceDiagnosticsConnection,
  type WorkspaceDocCohortOp,
  type WorkspaceDocDelta,
  type WorkspaceDocumentCodec,
  WorkspaceError,
  type WorkspaceErrorCode,
  type WorkspaceFilesystemBridge,
  type WorkspaceFilesystemBridgeOptions,
  type WorkspaceGraphEdge,
  type WorkspaceGraphReader,
  type WorkspaceIndex,
  type WorkspaceIndexContext,
  type WorkspaceIndexKey,
  type WorkspaceIndexReader,
  type WorkspaceKeyedIndex,
  type WorkspaceLinkKind,
  type WorkspaceLinkRef,
  type WorkspaceOpenOptions,
  type WorkspaceOplogHandle,
  type WorkspaceReachableNode,
  type WorkspaceRecordDelta,
  type WorkspaceRemoveReason,
  type WorkspaceReplaceDocOutcome,
  type WorkspaceReplaceDocStatus,
  type WorkspaceReplaceOptions,
  type WorkspaceReplaceResult,
  type WorkspaceReplaceSpec,
  type WorkspaceSearchHit,
  type WorkspaceSearchMultiBufferOptions,
  type WorkspaceSearchMultiBufferResult,
  type WorkspaceSearchOptions,
  type WorkspaceSearchPrefilter,
  type WorkspaceSearchQuery,
  type WorkspaceShapeOp,
  type WorkspaceShapeSnapshot,
  type WorkspaceShapeSubscription,
  type WorkspaceSubmitCreateEntry,
  type WorkspaceSubmitDocEntry,
  type WorkspaceSubmitReceipt,
  type WorkspaceTransclusionController,
  type WorkspaceTransclusionEntry,
  type WorkspaceTransclusionHost,
  type WorkspaceTransclusionOptions,
  type WorkspaceTransclusionSnapshot,
  type WorkspaceTransport,
  type WorkspaceUndoEntrySummary,
  type WorkspaceUndoManager,
  type WorkspaceUndoManagerOptions,
  type WorkspaceUndoResult,
  type WorkspaceUndoRevertTarget,
  type WorkspaceUnresolvedLink,
  type WorkspaceWireClientMessage,
  type WorkspaceWireServerMessage,
  applyWorkspacePatch,
  type CausalCheckpointOplog,
  type CausalCheckpointOplogEntry,
  type CheckpointBranch,
  type CheckpointBranchStore,
  type CheckpointBranchTreeNode,
  type CheckpointRestoreMode,
  type CheckpointSnapshotRef,
  type CreateCheckpointBranchInput,
  type CreateCheckpointOptions,
  createDocumentCheckpoints,
  type CreateWorkspaceCheckpointOptions,
  createWorkspaceCheckpoints,
  type DocumentCheckpointCompareResult,
  type DocumentCheckpointReadResult,
  type DocumentCheckpointRestoreResult,
  type DocumentCheckpoints,
  type DocumentCheckpointSeed,
  type DocumentCheckpointsOptions,
  type ListCheckpointsOptions,
  type ListWorkspaceCheckpointsOptions,
  type NamedCheckpoint,
  type NamedCheckpointDocPointer,
  packWorkspaceContext,
  type PackedWorkspaceContext,
  type PackWorkspaceContextOptions,
  type RankedWorkspaceDoc,
  rankWorkspaceGraph,
  type RankWorkspaceGraphOptions,
  type RestoreCheckpointOptions,
  type UpdateCheckpointBranchInput,
  type WorkspaceCheckpointCompareOptions,
  type WorkspaceCheckpointCompareResult,
  type WorkspaceCheckpointDocComparison,
  type WorkspaceCheckpointReadResult,
  type WorkspaceCheckpointRestoreResult,
  type WorkspaceCheckpoints,
  type WorkspaceCheckpointSeed,
  type WorkspaceCheckpointsOptions,
  type WorkspaceDocPatch,
  type WorkspaceStructuralPatchOptions,
  type WorkspaceStructuralPatchResult,
  type WorkspaceStructuralPatchSet,
} from 'plitejs/workspace';
