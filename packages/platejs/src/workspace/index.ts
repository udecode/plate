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
  createWorkspace,
  DEFAULT_CLOUD_SAFE_POLICY,
  defaultDocProjection,
  defineWorkspaceIndex,
  evaluateShapeFilter,
  formatDocUrl,
  inspectDocumentMetaCloudSafe,
  inspectFrontmatterCloudSafe,
  isDocUrl,
  isValidDocId,
  parseDocId,
  parseDocUrl,
  parseStrictFrontmatter,
  WorkspaceError,
} from 'plitejs/workspace';
export type * from 'plitejs/workspace';
export {
  buildExportContentDisposition,
  buildWorkspaceExportHtmlDocument,
  downloadWorkspaceExport,
  exportWorkspaceDocument,
  extractWorkspaceDatabaseIds,
  extractWorkspaceDocumentCsvRows,
  fetchWorkspacePdfExport,
  parseExportContentDispositionFilename,
  sanitizeExportFilename,
  sanitizeExportStem,
  serializeWorkspaceCsv,
  serializeWorkspaceDocumentJson,
  withWorkspaceDatabaseExportSnapshots,
  type WorkspaceCsvSerializeOptions,
  type WorkspaceDocxExportResult,
  type WorkspaceExportDiagnostic,
  type WorkspaceExportFilenameOptions,
  type WorkspaceExportFormat,
  type WorkspaceExportOptions,
  type WorkspaceExportPageFormat,
  type WorkspaceExportPayload,
  type WorkspaceExportResult,
  type WorkspaceHtmlDocumentOptions,
  type WorkspaceMarkdownExportResult,
  type WorkspacePdfExportResult,
} from './document-export';
export {
  type ActiveTitleFlushSlot,
  type CachedDocumentListSource,
  type CachedDocumentQueryEntry,
  classifyDocumentReplayError,
  createDocumentTitleBurstController,
  diffDocumentFields,
  type DocumentReplayErrorKind,
  type DocumentReplayResult,
  type DocumentTitleBurstController,
  type DocumentTitleBurstOptions,
  executeWorkspaceDocumentMove,
  type ExecuteWorkspaceDocumentMoveOptions,
  findCachedDocumentSummary,
  moveDocumentInLists,
  runDocumentReplay,
  type RunDocumentReplayOptions,
  type WorkspaceDocumentHistoryAction,
  type WorkspaceDocumentMoveResult,
} from './document-mutations';
export {
  createLocalDocumentSaver,
  type LocalDocumentSaver,
  type LocalDocumentSaverOptions,
  type WorkspacePageSaveHandle,
} from './document-saver';
export {
  attachDocumentRoomCatchUp,
  attachSyncedEditorHistory,
  computeDocumentSyncState,
  type ComputeDocumentSyncStateInput,
  createDocumentHistoryEffectHandler,
  type DocumentHistoryEffectHandler,
  hasUnsavedDocumentChanges,
  registerDocumentHistoryEffects,
  type WorkspaceDocumentSyncState,
  type WorkspaceHistoryCoordinatorLike,
  type WorkspaceSyncApiLike,
  type WorkspaceSyncStatusLike,
} from './document-session';
export {
  buildWorkspaceBreadcrumbs,
  type CoalescingWriteQueue,
  createCoalescingWriteQueue,
  createWorkspaceDocumentStore,
  filterWorkspaceLinkSuggestions,
  headerPatchMergeKey,
  mergeDefinedFields,
  resolveWorkspaceDocumentAccess,
  type WorkspaceArchiveMutationContext,
  type WorkspaceBreadcrumbItem,
  type WorkspaceBreadcrumbPageLike,
  type WorkspaceDocumentAccess,
  type WorkspaceDocumentAccessInput,
  type WorkspaceDocumentCacheLike,
  type WorkspaceDocumentHeaderAdapter,
  type WorkspaceDocumentListQueryData,
  type WorkspaceDocumentListSourceDescriptor,
  type WorkspaceDocumentQueryData,
  type WorkspaceDocumentQueryKeys,
  type WorkspaceDocumentRecordLike,
  type WorkspaceDocumentStore,
  type WorkspaceDocumentStoreHooks,
  type WorkspaceDocumentStoreMessages,
  type WorkspaceDocumentStoreOptions,
  type WorkspaceDocumentStoreTransport,
  type WorkspaceDocumentUpdateInput,
  type WorkspaceLinkSuggestionLike,
  type WorkspaceUpdateMutationContext,
} from './document-store';
export {
  isSafeImportLinkUrl,
  isSafeImportMediaUrl,
  type SafeImportLinkUrlOptions,
  type SafeImportMediaUrlOptions,
  sanitizeImportDocument,
  type SanitizeImportDocumentOptions,
  type SanitizeImportDocumentResult,
} from './import-sanitize';
export {
  createKeyedWriteQueue,
  createLocalWorkspaceStore,
  createLocalWriteQueue,
  type KeyedWriteQueue,
  type LocalWorkspaceStorageAdapter,
  type LocalWorkspaceStorageKey,
  type LocalWorkspaceStore,
  type LocalWorkspaceStoreOptions,
  type LocalWriteQueue,
  type LocalWriteQueueOptions,
} from './local-store';
export {
  createWorkspaceSaveQueue,
  isRetryableWorkspaceSaveError,
  isWorkspaceSaveAbortError,
  retryWorkspaceSaveUntilDecided,
  type WorkspaceSaveOutcome,
  type WorkspaceSaveQueue,
  type WorkspaceSaveQueueOptions,
  type WorkspaceSaveRetryOptions,
} from './save-queue';
export {
  createWorkspaceSessionModeController,
  isWorkspaceEmbed,
  type WorkspaceSessionMode,
  type WorkspaceSessionModeController,
  type WorkspaceSessionModeControllerOptions,
  type WorkspaceSessionQueryClientLike,
} from './session-mode';
export {
  mergeIdentifiedList3Way,
  type MergeIdentifiedList3WayOptions,
  mergeRecordMap3Way,
  type MergeRecordMap3WayOptions,
  type MergeRecordMapConflictContext,
} from './state-merge';
export {
  clampWorkspacePanelSize,
  closeWorkspaceRightPanel,
  computeWorkspacePanelResize,
  type ComputeWorkspacePanelResizeOptions,
  DEFAULT_WORKSPACE_LEFT_PANEL_SIZE,
  DEFAULT_WORKSPACE_RIGHT_PANEL_SIZE,
  openWorkspaceRightPanel,
  type ResolvedWorkspacePanelLayout,
  resolveWorkspaceLeftPanelPresentation,
  resolveWorkspaceRightPanelPresentation,
  shouldCloseWorkspaceRightPanelOnDocumentChange,
  toggleWorkspaceLeftPanel,
  toggleWorkspaceRightPanel,
  type WorkspacePanelBounds,
  type WorkspacePanelLayout,
  type WorkspacePanelLayoutMode,
  type WorkspacePanelPresentation,
  type WorkspacePanelSide,
  type WorkspaceRightPanelState,
  type WorkspaceRightPanelTransition,
  type WorkspaceSheetPresentation,
} from './panel-layout';
export {
  attachWorkspaceTreeDragGhost,
  buildWorkspaceTrashQuery,
  type BuildWorkspaceTrashQueryOptions,
  type CollapsedWorkspaceListResult,
  collectLoadedWorkspaceTreeSubtreeIds,
  computeWorkspaceListDropSlot,
  computeWorkspaceTreeDropTarget,
  createWorkspaceTreeDragCodec,
  dedupeWorkspaceRecentItems,
  ensureWorkspaceTreeExpandedIds,
  expandWorkspaceTreeSubtree,
  type ExpandWorkspaceTreeSubtreeOptions,
  getVisibleWorkspaceTreeItems,
  navigateWorkspaceTreeDom,
  type NavigateWorkspaceTreeDomOptions,
  orderWorkspaceSidebarItems,
  parseWorkspaceSidebarIds,
  parseWorkspaceSidebarPrefs,
  projectWorkspaceSidebarFavorites,
  type ProjectWorkspaceSidebarFavoritesOptions,
  projectWorkspaceSidebarRecents,
  type ProjectWorkspaceSidebarRecentsOptions,
  projectWorkspaceTreeRows,
  type ProjectWorkspaceTreeRowsOptions,
  removeWorkspaceTreeExpandedIds,
  reorderWorkspaceSidebarId,
  resolveCollapsedWorkspaceList,
  type ResolveCollapsedWorkspaceListOptions,
  resolveWorkspaceTreeDrop,
  type ResolveWorkspaceTreeDropOptions,
  resolveWorkspaceTreeFlatKeyAction,
  resolveWorkspaceTreeKeyAction,
  resolveWorkspaceTreeRovingFocusId,
  syncWorkspaceTreeRovingTabIndex,
  toggleWorkspaceTreeExpandedId,
  toggleWorkspaceTreeNodeExpansion,
  type ToggleWorkspaceTreeNodeExpansionOptions,
  type WorkspaceSidebarFavoritesProjection,
  type WorkspaceSidebarPrefs,
  type WorkspaceSidebarRecentsProjection,
  type WorkspaceTrashQueryResult,
  type WorkspaceTrashScope,
  type WorkspaceTreeDomKeyEvent,
  type WorkspaceTreeDragCodec,
  type WorkspaceTreeDragCodecOptions,
  type WorkspaceTreeDragGhostOptions,
  type WorkspaceTreeDragPayload,
  type WorkspaceTreeDragReader,
  type WorkspaceTreeDragWriter,
  type WorkspaceTreeDropResolution,
  type WorkspaceTreeDropTarget,
  type WorkspaceTreeFlatKeyAction,
  type WorkspaceTreeFlatRow,
  type WorkspaceTreeKeyAction,
  type WorkspaceTreeKeyEvent,
  type WorkspaceTreeKeyItem,
  type WorkspaceTreeProjection,
  type WorkspaceTreeRowGeometry,
} from './sidebar-tree';
export {
  filterWorkspaceHomeItems,
  formatWorkspaceBreadcrumb,
  formatWorkspaceDocumentTitle,
  formatWorkspaceHomeExcerpt,
  parseWorkspaceHomeViewMode,
  projectWorkspaceHomeCard,
  projectWorkspaceHomeLists,
  resolveWorkspaceHomeGreeting,
  resolveWorkspaceHomeTabKeyAction,
  type WorkspaceHomeAncestor,
  type WorkspaceHomeCard,
  type WorkspaceHomeCardInput,
  type WorkspaceHomeFormatOptions,
  type WorkspaceHomeGreetingOptions,
  type WorkspaceHomeLists,
  type WorkspaceHomeListsInput,
  type WorkspaceHomeSharedInput,
  type WorkspaceHomeViewMode,
} from './home-hub';
export {
  isWorkspaceDefaultTemplate,
  parseWorkspaceDefaultTemplate,
  type WorkspaceDefaultTemplateSelection,
  type WorkspaceTemplateKind,
} from './default-template';
export {
  extractWorkspaceTemplateVariables,
  filterWorkspaceTemplates,
  type FilterWorkspaceTemplatesOptions,
  matchesWorkspaceTemplateFilter,
  resolveWorkspaceTemplateAuthor,
  resolveWorkspaceTemplatePreview,
  type ResolveWorkspaceTemplatePreviewOptions,
  resolveWorkspaceTemplateText,
  resolveWorkspaceTemplateValue,
  type WorkspaceTemplateAuthor,
  type WorkspaceTemplateFilter,
  type WorkspaceTemplateGalleryState,
  type WorkspaceTemplateItem,
  type WorkspaceTemplatePreview,
  type WorkspaceTemplateVariableContext,
} from './template-gallery';
export {
  createWorkspaceVersionRestoreHistoryAction,
  executeWorkspaceVersionRestore,
  type ExecuteWorkspaceVersionRestoreOptions,
  type GroupableWorkspaceVersionEntry,
  groupWorkspaceVersionEntries,
  resolveWorkspaceVersionSelection,
  type WorkspaceVersionGroup,
  type WorkspaceVersionGroupMode,
  type WorkspaceVersionRestoreHistoryActionOptions,
  type WorkspaceVersionRestoreResult,
  type WorkspaceVersionSelection,
  type WorkspaceVersionViewMode,
} from './version-history';
export {
  type DispatchWorkspaceMenuActionCallbacks,
  dispatchWorkspaceMenuAction,
  filterWorkspaceMenuActions,
  type ResolvedWorkspaceMenuAction,
  resolveWorkspaceMenuActions,
  type WorkspaceMenuActionSpec,
  type WorkspaceMenuCatalog,
  type WorkspaceMenuCondition,
  type WorkspaceMenuSurface,
  type WorkspaceSearchableMenuAction,
} from './document-menu';
export {
  attachWorkspacePreviewExportGuard,
  type AttachWorkspacePreviewExportGuardOptions,
  resolveWorkspacePreviewBlockedShortcut,
  resolveWorkspacePreviewPolicy,
  shouldBlockWorkspacePreviewShortcut,
  type WorkspacePreviewBlockedKind,
  type WorkspacePreviewPolicy,
  type WorkspacePreviewPolicyInput,
  type WorkspacePreviewShortcutEvent,
} from './preview-guard';
export {
  buildWorkspaceCommentReplyRequest,
  classifyWorkspaceCommentMutationDecision,
  classifyWorkspaceInboxDateBucket,
  type CreateWorkspaceInboxControllerOptions,
  createWorkspaceInboxController,
  groupWorkspaceInboxItems,
  patchWorkspaceInboxItemArchive,
  patchWorkspaceInboxItemRead,
  patchWorkspaceInboxMarkAllRead,
  type ResolveWorkspaceInboxKeyActionOptions,
  resolveWorkspaceInboxKeyAction,
  resolveWorkspaceInboxSelection,
  resolveWorkspaceInboxTabKeyAction,
  stepWorkspaceInboxSelection,
  type WorkspaceCommentMutationDecisionResult,
  type WorkspaceInboxCommentThreadLike,
  type WorkspaceInboxController,
  type WorkspaceInboxControllerSnapshot,
  type WorkspaceInboxDateBucket,
  type WorkspaceInboxDateGroup,
  type WorkspaceInboxItemLike,
  type WorkspaceInboxKeyAction,
  type WorkspaceInboxKeyEvent,
  type WorkspaceInboxListState,
  type WorkspaceInboxSelection,
} from './inbox';
export {
  applyRemoteSyncedRoot,
  areSyncedRootValuesEqual,
  buildTransclusionHostEntries,
  collectTransclusionPortals,
  createWorkspaceTransclusionHost,
  deserializeSyncedRootSnapshots,
  diffLocalSyncedRootCommit,
  diffSyncedRootCommit,
  resolveSyncedRootReconciliation,
  type SerializedSyncedRootRow,
  SyncedRootCache,
  type SyncedRootCacheEntry,
  type SyncedRootCommitDiff,
  type SyncedRootReconciliation,
  SyncedRootSaveTracker,
  type SyncedRootSaveTrackerOptions,
  type SyncedRootSnapshot,
  type SyncedRootWrite,
  type TransclusionPortalSummary,
  type WorkspaceTransclusionContextPatch,
  type WorkspaceTransclusionEditorBinding,
  type WorkspaceTransclusionHostController,
  type WorkspaceTransclusionHostEntry,
  type WorkspaceTransclusionHostInfo,
  type WorkspaceTransclusionHostOptions,
  type WorkspaceTransclusionHostPeer,
  type WorkspaceTransclusionHostSnapshot,
  type WorkspaceTransclusionPeerCoordinator,
  type WorkspaceTransclusionReadResult,
} from './transclusion-host';
