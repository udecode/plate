'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  ChevronDownIcon,
  EyeIcon,
  GitBranchIcon,
  PaletteIcon,
  PencilIcon,
  RotateCcwIcon,
  XIcon,
} from 'lucide-react';
import type {
  EditorApplicationSchema,
  EditorDocumentValue,
  PluginReference,
} from 'platejs';
import { historySnapshot, valueGet, hasPlugin } from 'platejs';
import {
  type AgentArtifactDescriptor,
  type ArtifactCheckpoint,
  diffArtifactDesignRecords,
} from 'platejs/ai/artifacts';
import {
  AuthoredPlugin,
  projectAuthoredDocument,
  authoredDecide,
  authoredChanges,
  authoredGroupOf,
} from 'platejs/authored';
import {
  type Editor,
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorSelector,
  useGlobalHistoryShortcuts,
} from 'platejs/react';
import type { SyncApi } from 'platejs/sync';
import { useSyncApi, useSyncStatus } from 'platejs/sync/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { observeResize } from '@/registry/lib/resize-observer';
import {
  escapeSuggestionCssString,
  sameStringArray,
} from '@/registry/lib/suggestion-review';

import { AgentArtifactWorkspaceStatic } from './agent-artifact-workspace-static';
import { cancelDetachedPreviewMedia } from './agent-workspace-shell';
import {
  type AgentWorkspaceLayout,
  ARTIFACT_FRAME_ID,
} from './agent-workspace-types';
import { renderKindIcon } from './artifact-chrome-menus';
import { writeCachedWorkspaceArtifact } from './artifact-hydration';
import {
  ARTIFACT_CANVAS_PADDING,
  ARTIFACT_HEADER_BUTTON,
  ARTIFACT_MENU_ITEM,
  ARTIFACT_SEGMENT,
  ARTIFACT_SEGMENT_GROUP,
  ARTIFACT_TYPOGRAPHY,
  ArtifactModalityShell,
} from './artifact-modality-shell';
import { isBlankArtifactDocument } from './artifact-storage-cache';
import {
  ArtifactDesignInspector,
  ArtifactDesignPlugin,
  ArtifactVersionPicker,
  getArtifactDesignClasses,
  readArtifactDesignRecord,
  readArtifactDesignState,
} from './artifact-ux';
import {
  useWorkspaceDerived,
  useWorkspaceHost,
  useWorkspaceState,
  useWorkspaceStore,
} from './artifact-workspace-store';
import { BasicNodesKit } from './basic-nodes';
import { CodeBlockKit } from './code-block';
import { DocumentDiff } from './diff';
import { SuggestionKit } from './suggestion';
import { SuggestionReviewBar } from './suggestion-review-bar';
import { SyncCanvasViewport } from './sync-status-indicator';

export const ARTIFACT_PLUGINS: readonly PluginReference[] = [
  ...BasicNodesKit,
  ...CodeBlockKit,
  AuthoredPlugin,
  ...SuggestionKit,
  ArtifactDesignPlugin,
];

export const isLiveSyncPlugin = (plugin: PluginReference) => {
  const { key } = plugin as { readonly key?: string };
  return key === 'sync' || key === 'localSync' || key === 'sync_react';
};

// Insertions read green and deletions red regardless of the author color.
// Scoped below ReviewTargetStyles's (0,5,0) active highlight rules so the
// active suggestion keeps a stronger fill and ring without !important fights.
const TRACKED_CHANGE_CSS = [
  '[data-slot="artifact-doc-pane"] [data-editor-authored-change][data-editor-authored-kind~=insert]{--suggestion-fg:var(--color-emerald-700);--suggestion-bg:color-mix(in oklab,var(--color-emerald-500) 14%,transparent);--suggestion-hover:color-mix(in oklab,var(--color-emerald-500) 22%,transparent);--suggestion-active-bg:color-mix(in oklab,var(--color-emerald-500) 28%,transparent);--suggestion-active-fg:var(--color-emerald-800);}',
  '[data-slot="artifact-doc-pane"] [data-editor-node=text][data-editor-authored-change][data-editor-authored-kind~=insert]{--suggestion-fg:var(--color-emerald-700);--suggestion-active-bg:color-mix(in oklab,var(--color-emerald-500) 28%,transparent);--suggestion-active-fg:var(--color-emerald-800);}',
  ':where(.dark) [data-slot="artifact-doc-pane"] [data-editor-authored-change][data-editor-authored-kind~=insert],:where(.dark) [data-slot="artifact-doc-pane"] [data-editor-node=text][data-editor-authored-change][data-editor-authored-kind~=insert]{--suggestion-fg:var(--color-emerald-300);--suggestion-active-fg:var(--color-emerald-200);}',
  '[data-slot="artifact-doc-pane"] [data-editor-authored-change][data-editor-authored-kind~=delete]{--suggestion-fg:var(--color-rose-700);--suggestion-bg:color-mix(in oklab,var(--color-rose-500) 12%,transparent);--suggestion-hover:color-mix(in oklab,var(--color-rose-500) 20%,transparent);}',
  ':where(.dark) [data-slot="artifact-doc-pane"] [data-editor-authored-change][data-editor-authored-kind~=delete]{--suggestion-fg:var(--color-rose-300);}',
  '[data-slot="artifact-doc-pane"] [data-editor-node=text][data-editor-authored-change][data-editor-authored-kind~=delete]{border-radius:2px;background-color:var(--suggestion-bg);}',
  '[data-slot="artifact-doc-pane"] [data-editor-node=text][data-editor-authored-change][data-editor-authored-kind~=delete]:hover{background-color:var(--suggestion-hover);}',
].join('');

const DOC_STOP_MESSAGES: Readonly<Record<string, string>> = {
  auth: 'Your session expired before this document could sync. Recover to reconnect.',
  protocol:
    'A newer version is available. Refresh to keep syncing this document.',
  room: 'This document room is temporarily unavailable. Recover to retry.',
  unservable:
    'This document cannot sync with the server right now. Copy or export your content.',
};

type DiffBaseOption = Readonly<{
  description?: string;
  document: EditorDocumentValue;
  id: string;
  label: string;
}>;

function TurnDiff({
  after,
  baseOptions,
  before,
  currentLabel,
  designClassName,
  onBackToEdit,
  plugins,
  streaming = false,
}: Readonly<{
  after: EditorDocumentValue;
  baseOptions: readonly DiffBaseOption[];
  before: EditorDocumentValue;
  currentLabel: string;
  designClassName?: string;
  onBackToEdit?: () => void;
  plugins: readonly PluginReference[];
  streaming?: boolean;
}>) {
  const editor = useEditor();
  const syncApi = useSyncApi(editor);
  const syncStatus = useSyncStatus(syncApi ? editor : null);
  const [selectedBaseId, setSelectedBaseId] = React.useState<string | null>(
    null
  );
  const [basePickerOpen, setBasePickerOpen] = React.useState(false);
  const pendingCount = useEditorSelector(
    (current) =>
      hasPlugin(current, AuthoredPlugin)
        ? authoredChanges(current).items.length
        : 0,
    { dependsOn: 'document' }
  );
  const canDecide =
    pendingCount > 0 &&
    !(syncApi !== null && syncStatus.connection === 'opening') &&
    !(syncApi !== null && syncStatus.decide === false);

  const decidePending = (action: 'accept' | 'reject') => {
    if (!hasPlugin(editor, AuthoredPlugin)) return;
    const changes = authoredChanges(editor).items;
    if (changes.length === 0) return;
    editor.update((tx) => {
      tx.history.newBatch();
      authoredDecide(tx, [{ action, changes }]);
    });
  };

  // Pending suggestions count as part of the turn, so diff their proposed state.
  const proposed = React.useMemo(
    () => projectAuthoredDocument(after, { projection: 'proposed' }).document,
    [after]
  );

  const activeBase =
    baseOptions.find((option) => option.id === selectedBaseId) ??
    baseOptions[0] ??
    null;
  const effectiveBefore = activeBase?.document ?? before;
  const beforeLabel = activeBase?.label ?? 'Before this turn';

  const headerPrefix = activeBase ? (
    <div
      className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground"
      data-slot="document-diff-base"
    >
      {baseOptions.length > 1 ? (
        <Popover onOpenChange={setBasePickerOpen} open={basePickerOpen}>
          <PopoverTrigger asChild>
            <button
              aria-label={`Compare base version: ${activeBase.label}`}
              className="inline-flex h-6 items-center gap-1 rounded-sm border border-border bg-background px-1.5 font-medium text-foreground transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
              data-slot="document-diff-base-picker"
              type="button"
            >
              <span>{activeBase.label}</span>
              <ChevronDownIcon className="size-3 text-muted-foreground" />
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-60 p-1">
            <div className="px-2 py-1 text-xs font-medium text-muted-foreground">
              Compare against
            </div>
            <div className="flex flex-col gap-0.5">
              {baseOptions.map((option) => {
                const selected = option.id === activeBase.id;
                return (
                  <button
                    key={option.id}
                    aria-pressed={selected}
                    className={cn(
                      ARTIFACT_MENU_ITEM,
                      selected && 'bg-accent text-accent-foreground'
                    )}
                    onClick={() => {
                      setSelectedBaseId(option.id);
                      setBasePickerOpen(false);
                    }}
                    type="button"
                  >
                    <span className="w-7 shrink-0 font-mono text-xs font-medium">
                      {option.label}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                      {option.description ?? 'Checkpoint'}
                    </span>
                    {selected ? (
                      <CheckIcon className="size-3.5 shrink-0 text-foreground" />
                    ) : null}
                  </button>
                );
              })}
            </div>
          </PopoverContent>
        </Popover>
      ) : (
        <span className="font-medium text-foreground">{activeBase.label}</span>
      )}
      <span aria-hidden>→</span>
      <span className="font-medium text-foreground">
        {currentLabel.replace(/\s+Proposed$/u, '')}
      </span>
    </div>
  ) : null;

  const headerActions =
    !streaming && pendingCount > 0 ? (
      <div
        className="flex shrink-0 items-center gap-1"
        data-slot="document-diff-review-actions"
      >
        <Button
          aria-label={
            pendingCount > 1 ? 'Accept all suggestions' : 'Accept suggestion'
          }
          className="h-8 gap-1 px-2 text-xs hover:border-emerald-500/35 hover:bg-emerald-500/10 hover:text-emerald-700 md:h-6 dark:hover:border-emerald-400/35 dark:hover:bg-emerald-500/15 dark:hover:text-emerald-300"
          disabled={!canDecide}
          onClick={() => decidePending('accept')}
          size="xs"
          type="button"
          variant="outline"
        >
          <CheckIcon className="size-3.5" />
          <span>{pendingCount > 1 ? 'Accept all' : 'Accept'}</span>
        </Button>
        <Button
          aria-label={
            pendingCount > 1 ? 'Reject all suggestions' : 'Reject suggestion'
          }
          className="h-8 gap-1 px-2 text-xs hover:border-destructive/35 hover:bg-destructive/10 hover:text-destructive md:h-6 dark:hover:border-destructive/35 dark:hover:bg-destructive/15"
          disabled={!canDecide}
          onClick={() => decidePending('reject')}
          size="xs"
          type="button"
          variant="outline"
        >
          <XIcon className="size-3.5" />
          <span>{pendingCount > 1 ? 'Reject all' : 'Reject'}</span>
        </Button>
      </div>
    ) : null;

  return (
    <DocumentDiff
      key={activeBase?.id ?? 'default'}
      after={proposed}
      afterLabel={currentLabel}
      before={effectiveBefore}
      beforeLabel={beforeLabel}
      compactHeader
      contentClassName={ARTIFACT_TYPOGRAPHY}
      defaultView="unified"
      headerActions={headerActions}
      headerPrefix={headerPrefix}
      identity="reconcile"
      onBackToEdit={onBackToEdit}
      plugins={plugins}
      scrollOnMount
      unifiedContentClassName={cn(ARTIFACT_CANVAS_PADDING, designClassName)}
      variant="frameless"
    />
  );
}

function VersionPreviewPane({
  againstLabel,
  againstProjection = 'proposed',
  againstSnapshot,
  artifact,
  checkpoint,
  compare,
  onExit,
  onRestore,
  onToggleCompare,
  plugins,
  projection = 'proposed',
  snapshot,
}: Readonly<{
  againstLabel: string;
  againstProjection?: 'accepted' | 'proposed';
  againstSnapshot: EditorDocumentValue;
  artifact: AgentArtifactDescriptor;
  checkpoint: ArtifactCheckpoint;
  compare: boolean;
  onExit: () => void;
  onRestore: () => void;
  onToggleCompare: () => void;
  plugins: readonly PluginReference[];
  projection?: 'accepted' | 'proposed';
  snapshot: EditorDocumentValue;
}>) {
  const designDiffs = diffArtifactDesignRecords(
    readArtifactDesignState(snapshot),
    readArtifactDesignState(againstSnapshot)
  );

  return (
    <div
      ref={cancelDetachedPreviewMedia}
      className="flex min-h-0 flex-1 flex-col"
      data-slot="artifact-version-preview"
      data-state={compare ? 'compare' : 'preview'}
    >
      <div
        className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b bg-muted/40 px-3 py-1.5"
        data-slot="artifact-preview-banner"
        role="status"
      >
        <EyeIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-xs font-medium">
          {compare
            ? `v${checkpoint.version} → ${againstLabel}`
            : `Previewing v${checkpoint.version} · read-only`}
        </span>
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            className={ARTIFACT_HEADER_BUTTON}
            data-slot="artifact-preview-exit"
            onClick={onExit}
            size="sm"
            type="button"
            variant="ghost"
          >
            Return to live
          </Button>
          <Button
            aria-pressed={compare}
            className={cn(
              ARTIFACT_HEADER_BUTTON,
              'aria-pressed:bg-background aria-pressed:shadow-xs'
            )}
            data-slot="artifact-preview-compare"
            onClick={onToggleCompare}
            size="sm"
            type="button"
            variant="ghost"
          >
            Compare
          </Button>
          <Button
            className={ARTIFACT_HEADER_BUTTON}
            data-slot="artifact-preview-restore"
            onClick={onRestore}
            size="sm"
            type="button"
            variant="outline"
          >
            <RotateCcwIcon className="size-3" />
            Restore
          </Button>
        </div>
      </div>
      {compare ? (
        <div
          ref={cancelDetachedPreviewMedia}
          className="flex min-h-0 flex-1 flex-col"
        >
          {designDiffs.length > 0 ? (
            <div className="flex shrink-0 flex-wrap gap-1.5 border-b px-3 py-1.5">
              {designDiffs.map((diff) => (
                <span
                  key={`${diff.targetId}:${diff.token}`}
                  className="inline-flex items-center gap-1 rounded-full border bg-background px-2 py-0.5 font-mono text-xs text-muted-foreground"
                  data-slot="artifact-design-diff-badge"
                >
                  {diff.token}
                  <span className="line-through">{diff.before}</span>→
                  <span className="font-medium text-emerald-700 dark:text-emerald-300">
                    {diff.after}
                  </span>
                </span>
              ))}
            </div>
          ) : null}
          <DocumentDiff
            after={
              projectAuthoredDocument(againstSnapshot, {
                projection: againstProjection,
              }).document
            }
            afterLabel={againstLabel}
            before={projectAuthoredDocument(snapshot, { projection }).document}
            beforeLabel={`v${checkpoint.version}`}
            contentClassName={ARTIFACT_TYPOGRAPHY}
            defaultView="unified"
            identity="reconcile"
            onBackToEdit={onExit}
            plugins={plugins}
            scrollOnMount
            unifiedContentClassName={cn(
              ARTIFACT_CANVAS_PADDING,
              getArtifactDesignClasses(
                readArtifactDesignRecord(againstSnapshot, ARTIFACT_FRAME_ID)
              )
            )}
            variant="frameless"
          />
        </div>
      ) : (
        <div
          ref={cancelDetachedPreviewMedia}
          className="min-h-0 flex-1 overflow-y-auto p-3"
        >
          <AgentArtifactWorkspaceStatic
            artifact={{
              ...artifact,
              document: snapshot,
              version: checkpoint.version,
            }}
            className={cn(
              getArtifactDesignClasses(
                readArtifactDesignRecord(snapshot, ARTIFACT_FRAME_ID)
              ),
              'm-0 sm:m-0'
            )}
            permissionTier={checkpoint.permissionTier}
            projection={projection}
          />
        </div>
      )}
    </div>
  );
}

/**
 * Mounted ONLY inside the active `ArtifactDocPane`. Owns the live Plate editor,
 * debounced snapshot LRU writes once room sync connects, and editor history shortcuts.
 */
function ArtifactEditorHost({
  cacheArtifactId,
  cacheScope,
  children,
  initialValue,
  onEditorChange,
  onValueChange,
  plugins,
  schema,
  shortcutsEnabled = true,
  shortcutsScope,
  userId,
}: Readonly<{
  cacheArtifactId?: string;
  cacheScope?: string;
  children: (editor: Editor, hasLiveSync: boolean) => React.ReactNode;
  initialValue: EditorDocumentValue;
  onEditorChange: (editor: Editor | null, syncApi?: SyncApi | null) => void;
  onValueChange: (value: EditorDocumentValue) => void;
  plugins: readonly PluginReference[];
  schema?: EditorApplicationSchema;
  shortcutsEnabled?: boolean;
  shortcutsScope?: React.RefObject<HTMLElement | null>;
  userId: string;
}>) {
  const editor = useCreateEditor({
    initialValue,
    plugins,
    ...(schema ? { schema } : {}),
    userId,
  });
  const syncApi = useSyncApi(editor);
  const syncStatus = useSyncStatus(syncApi ? editor : null);
  const isSyncConnected = !syncApi || syncStatus.connection === 'connected';
  const pendingWriteRef = React.useRef<{
    timer: ReturnType<typeof setTimeout> | null;
    value: EditorDocumentValue | null;
  }>({ timer: null, value: null });

  React.useLayoutEffect(() => {
    onEditorChange(editor, syncApi);
    return () => onEditorChange(null, null);
  }, [editor, onEditorChange, syncApi]);

  const flushPendingWrite = React.useCallback(() => {
    const pending = pendingWriteRef.current;
    if (pending.timer) {
      clearTimeout(pending.timer);
      pending.timer = null;
    }
    if (pending.value && cacheScope && cacheArtifactId) {
      const next = pending.value;
      pending.value = null;
      writeCachedWorkspaceArtifact(cacheScope, cacheArtifactId, schema, next);
    }
  }, [cacheArtifactId, cacheScope, schema]);

  React.useEffect(() => {
    if (!isSyncConnected || !cacheScope || !cacheArtifactId) return undefined;
    writeCachedWorkspaceArtifact(
      cacheScope,
      cacheArtifactId,
      schema,
      valueGet(editor)
    );
    window.addEventListener('pagehide', flushPendingWrite);
    return () => {
      window.removeEventListener('pagehide', flushPendingWrite);
      flushPendingWrite();
    };
  }, [
    cacheArtifactId,
    cacheScope,
    editor,
    flushPendingWrite,
    isSyncConnected,
    schema,
  ]);

  useGlobalHistoryShortcuts({
    editor,
    enabled: shortcutsEnabled,
    scope: shortcutsScope,
  });

  return (
    <EditorRoot
      editor={editor}
      onValueChange={({ value }) => {
        onValueChange(value);
        if (isSyncConnected && cacheScope && cacheArtifactId) {
          const pending = pendingWriteRef.current;
          pending.value = value;
          if (pending.timer) clearTimeout(pending.timer);
          pending.timer = setTimeout(flushPendingWrite, 200);
        }
      }}
    >
      {children(editor, Boolean(syncApi))}
    </EditorRoot>
  );
}

function AuthoredTurnReconciler({
  artifactId,
  hasLiveSync,
}: Readonly<{
  artifactId: string;
  hasLiveSync: boolean;
}>) {
  const store = useWorkspaceStore();
  const editor = useEditor();
  const syncApi = useSyncApi(editor);
  const syncStatus = useSyncStatus(syncApi ? editor : null);
  const isSyncSettled =
    !hasLiveSync ||
    !syncApi ||
    (syncStatus.connection === 'connected' && syncStatus.version !== null);
  const settledLiveSync = Boolean(
    hasLiveSync &&
    syncApi &&
    syncStatus.connection === 'connected' &&
    syncStatus.version !== null &&
    syncStatus.version > 0
  );
  const authoredStateKey = useEditorSelector(
    (current) => {
      if (!hasPlugin(current, AuthoredPlugin)) return '';
      const pendingIds = authoredChanges(current)
        .items.map((item) => item.id)
        .join(',');
      const verdicts = valueGet(current).records?.['authored-verdicts'];
      const verdictKeys =
        verdicts && typeof verdicts === 'object'
          ? Object.keys(verdicts).sort().join(',')
          : '';
      return `${pendingIds}|${verdictKeys}`;
    },
    { dependsOn: 'document' }
  );

  React.useEffect(() => {
    if (!isSyncSettled) return;
    store.reconcileAuthoredTurns(editor, artifactId, {
      settledSync: settledLiveSync,
    });
  }, [
    artifactId,
    authoredStateKey,
    editor,
    isSyncSettled,
    settledLiveSync,
    store,
    syncStatus.version,
  ]);

  return null;
}

export function scrollProposedChangeIntoView(
  pane: HTMLElement | null,
  groupId?: string | null
): boolean {
  if (!pane) return false;
  const container = pane.querySelector<HTMLElement>(
    '[data-slot="editor-container"]'
  );
  const root = container ?? pane;
  const groupSelector = groupId
    ? `[data-editor-authored-change][data-editor-authored-groups~="${escapeSuggestionCssString(groupId)}"]`
    : null;
  const diffEl =
    (groupSelector ? root.querySelector<HTMLElement>(groupSelector) : null) ??
    root.querySelector<HTMLElement>('[data-editor-authored-kind]');
  if (!diffEl) return false;
  const diffRect = diffEl.getBoundingClientRect();
  if (diffRect.height <= 0) return false;
  if (container && container.scrollHeight > container.clientHeight) {
    const containerRect = container.getBoundingClientRect();
    if (containerRect.height <= 0) return false;
    const margin = 16;
    const fitsTop = diffRect.top >= containerRect.top + margin;
    const fitsBottom = diffRect.bottom <= containerRect.bottom - margin;
    if (fitsTop && fitsBottom) return true;
    if (
      diffRect.height > containerRect.height - margin * 2 &&
      fitsTop &&
      diffRect.top <= containerRect.top + containerRect.height / 2
    ) {
      return true;
    }
    const topInContainer =
      diffRect.top - containerRect.top + container.scrollTop;
    const targetTop = Math.max(
      0,
      topInContainer -
        Math.max(24, (containerRect.height - diffRect.height) / 3)
    );
    container.scrollTop = targetTop;
    return true;
  }
  diffEl.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  return true;
}

function DocCanvasBody({
  designClassName,
  hasLiveSync,
  layout,
  paneRef,
  streaming = false,
  title,
}: Readonly<{
  designClassName: string;
  hasLiveSync: boolean;
  layout: AgentWorkspaceLayout;
  paneRef: React.RefObject<HTMLElement | null>;
  streaming?: boolean;
  title: string;
}>) {
  const editor = useEditor();
  const hasDocContent = useEditorSelector(
    (current) => !isBlankArtifactDocument(valueGet(current)),
    { dependsOn: 'document' }
  );
  const pendingChangeIds = useEditorSelector(
    (current) => {
      if (!hasPlugin(current, AuthoredPlugin)) return [];
      return authoredChanges(current).items.map((item) => item.id);
    },
    { dependsOn: 'document', equalityFn: sameStringArray }
  );
  const [pendingTracker, setPendingTracker] = React.useState<{
    focusedGroupId: string | null;
    initialized: boolean;
    seenIds: readonly string[];
  }>({
    focusedGroupId: null,
    initialized: false,
    seenIds: [],
  });

  if (!streaming) {
    if (pendingChangeIds.length === 0) {
      if (
        pendingTracker.focusedGroupId !== null ||
        pendingTracker.seenIds.length > 0 ||
        !pendingTracker.initialized
      ) {
        setPendingTracker({
          focusedGroupId: null,
          initialized: true,
          seenIds: [],
        });
      }
    } else if (!sameStringArray(pendingTracker.seenIds, pendingChangeIds)) {
      const seen = new Set(pendingTracker.seenIds);
      const addedIds = pendingChangeIds.filter((id) => !seen.has(id));
      const targetChangeId =
        addedIds.length > 0
          ? pendingTracker.initialized
            ? (addedIds.at(-1) ?? pendingChangeIds[0])
            : (addedIds[0] ?? pendingChangeIds[0])
          : null;
      const nextFocusedGroupId =
        targetChangeId !== null
          ? (authoredGroupOf(editor, targetChangeId)?.id ?? targetChangeId)
          : pendingTracker.focusedGroupId;
      setPendingTracker({
        focusedGroupId: nextFocusedGroupId,
        initialized: true,
        seenIds: pendingChangeIds,
      });
    }
  }

  const { focusedGroupId } = pendingTracker;
  const lastScrolledGroupIdRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    if (!focusedGroupId) {
      lastScrolledGroupIdRef.current = null;
      return undefined;
    }
    if (streaming || lastScrolledGroupIdRef.current === focusedGroupId) {
      return undefined;
    }

    let cancelled = false;
    let stopResize: (() => void) | null = null;
    let frameId: number | null = null;

    const tryScroll = (): boolean => {
      if (cancelled) return true;
      if (scrollProposedChangeIntoView(paneRef.current, focusedGroupId)) {
        lastScrolledGroupIdRef.current = focusedGroupId;
        stopResize?.();
        stopResize = null;
        return true;
      }
      return false;
    };

    const run = () => {
      if (tryScroll() || !paneRef.current) return;
      stopResize = observeResize(paneRef.current, () => {
        tryScroll();
      });
    };

    if (typeof requestAnimationFrame === 'function') {
      frameId = requestAnimationFrame(run);
    } else {
      run();
    }

    return () => {
      cancelled = true;
      if (frameId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(frameId);
      }
      stopResize?.();
    };
  }, [focusedGroupId, paneRef, streaming]);

  return (
    <>
      <style data-editor-tracked-colors="">{TRACKED_CHANGE_CSS}</style>
      {!streaming ? (
        <SuggestionReviewBar
          focusGroupId={focusedGroupId}
          showViewToggle={layout !== 'inline'}
          suppressDecisionToast
        />
      ) : null}
      <SyncCanvasViewport
        ariaLabel={title}
        cardClassName="m-4 sm:m-5"
        className={cn('overflow-x-hidden', layout === 'inline' && 'max-h-80')}
        connectingLabel="Connecting document…"
        connectingSlot="docs-connecting-state"
        containerSlot="editor-container"
        contentClassName={cn(
          'min-h-full outline-none **:data-editor-inactive-selection:bg-editor-primary/20 dark:**:data-editor-inactive-selection:bg-editor-primary/25',
          ARTIFACT_TYPOGRAPHY,
          layout === 'inline' ? 'px-4 py-3 ps-9' : ARTIFACT_CANVAS_PADDING
        )}
        frameClassName={cn(
          'transition-[margin,padding,background-color,border-color,border-radius,box-shadow] duration-300',
          designClassName
        )}
        frameDataArtifactNode={ARTIFACT_FRAME_ID}
        hasContent={hasDocContent}
        messages={DOC_STOP_MESSAGES}
        pausedTitle="Document sync paused"
        recoverySlot="docs-recovery-state"
        syncEnabled={hasLiveSync}
      />
    </>
  );
}

/**
 * Self-contained Docs/Plan/Code modality pane. Reads workspace state directly
 * from `ArtifactWorkspaceStore` and renders inside `ArtifactModalityShell`.
 */
export function ArtifactDocPane({
  artifactStatus,
  diffPlugins,
  editorPlugins,
  onChangePaneMode,
  onRestoreCheckpoint,
  paneRef,
  schema,
  shortcutsScope,
  userId,
}: Readonly<{
  artifactStatus?: React.ReactNode;
  diffPlugins: readonly PluginReference[];
  editorPlugins: readonly PluginReference[];
  onChangePaneMode: (mode: 'diff' | 'edit') => void;
  onRestoreCheckpoint: (editor: Editor, checkpointId: string) => void;
  paneRef: React.RefObject<HTMLElement | null>;
  schema?: EditorApplicationSchema;
  shortcutsScope: React.RefObject<HTMLElement | null>;
  userId: string;
}>) {
  const store = useWorkspaceStore();
  const state = useWorkspaceState();
  const derived = useWorkspaceDerived();
  const host = useWorkspaceHost();
  const {
    activeCheckpoints,
    activeDoc: active,
    activePreview,
    againstSnapshot,
    hydratedRevision,
    hydratingVersion,
    liveCheckpoint,
    liveDoc,
    previewCheckpoint,
    previewSnapshot,
    proposedCheckpointIds,
    rejectedCheckpointIds,
    savedVersion,
  } = derived;
  const baselineDoc = active
    ? (state.baselines[active.id] ?? active.document)
    : undefined;
  const acceptedBaseline = React.useMemo(
    () =>
      baselineDoc
        ? projectAuthoredDocument(baselineDoc, {
            projection: 'accepted',
          }).document
        : undefined,
    [baselineDoc]
  );
  const proposedLive = React.useMemo(
    () =>
      liveDoc
        ? projectAuthoredDocument(liveDoc, {
            projection: 'proposed',
          }).document
        : undefined,
    [liveDoc]
  );
  const hasCurrentChanges = React.useMemo(
    () =>
      Boolean(
        acceptedBaseline &&
        proposedLive &&
        (proposedCheckpointIds.size > 0 ||
          JSON.stringify(proposedLive) !== JSON.stringify(acceptedBaseline))
      ),
    [acceptedBaseline, proposedCheckpointIds.size, proposedLive]
  );
  const diffBaseOptions: readonly DiffBaseOption[] = React.useMemo(() => {
    const earlierBaseOptions: DiffBaseOption[] = [...activeCheckpoints]
      .reverse()
      .flatMap((cp) => {
        if (cp.id === liveCheckpoint?.id || proposedCheckpointIds.has(cp.id)) {
          return [];
        }
        const snapshot = state.history.snapshots[cp.id];
        if (!snapshot) return [];
        const projection = rejectedCheckpointIds.has(cp.id)
          ? 'accepted'
          : 'proposed';
        return [
          {
            description: cp.label,
            document: projectAuthoredDocument(snapshot, {
              projection,
            }).document,
            id: cp.id,
            label: `v${cp.version}`,
          },
        ];
      });
    return hasCurrentChanges && acceptedBaseline
      ? [
          {
            description: liveCheckpoint ? liveCheckpoint.label : 'Before edits',
            document: acceptedBaseline,
            id: 'baseline',
            label: liveCheckpoint
              ? `v${liveCheckpoint.version}`
              : 'Before turn',
          },
          ...earlierBaseOptions,
        ]
      : earlierBaseOptions;
  }, [
    acceptedBaseline,
    activeCheckpoints,
    hasCurrentChanges,
    liveCheckpoint,
    proposedCheckpointIds,
    rejectedCheckpointIds,
    state.history.snapshots,
  ]);
  if (!active || !liveDoc || !baselineDoc) return null;

  const cacheScope = host.persist?.cacheScope;
  const latestCheckpoint = activeCheckpoints.at(-1);
  const currentDiffLabel =
    latestCheckpoint && proposedCheckpointIds.has(latestCheckpoint.id)
      ? `v${latestCheckpoint.version} Proposed`
      : liveCheckpoint
        ? `v${liveCheckpoint.version}`
        : `v${active.version}`;
  const canDiff = diffBaseOptions.length > 0;
  const designRecord = readArtifactDesignRecord(liveDoc, ARTIFACT_FRAME_ID);
  const designDiffs = diffArtifactDesignRecords(
    readArtifactDesignState(
      liveCheckpoint ? state.history.snapshots[liveCheckpoint.id] : undefined
    ),
    readArtifactDesignState(liveDoc)
  );

  return (
    <ArtifactEditorHost
      key={`${active.id}:${hydratedRevision}`}
      cacheArtifactId={active.id}
      cacheScope={cacheScope}
      initialValue={liveDoc}
      onEditorChange={store.setActiveEditor}
      onValueChange={(value) => store.handleEditorDocChange(active.id, value)}
      plugins={editorPlugins}
      schema={schema}
      shortcutsEnabled={activePreview === null && state.paneMode === 'edit'}
      shortcutsScope={shortcutsScope}
      userId={userId}
    >
      {(editor, hasLiveSync) => {
        const versionSavedLabel =
          latestCheckpoint && proposedCheckpointIds.has(latestCheckpoint.id)
            ? `v${latestCheckpoint.version} awaiting review`
            : savedVersion
              ? `Saved v${savedVersion}`
              : undefined;

        const versionPicker =
          activeCheckpoints.length > 0 || hydratingVersion ? (
            <ArtifactVersionPicker
              artifactKey={active.id}
              className="extend-touch-target h-9 gap-0.5 px-0.5 md:h-7 md:gap-1 md:px-1.5 @[520px]:px-2"
              compareActive={activePreview?.compare ?? false}
              hydrating={hydratingVersion}
              liveId={liveCheckpoint?.id}
              onCompare={activePreview ? store.toggleCompare : undefined}
              onExitPreview={store.clearPreview}
              onRestore={(checkpointId) =>
                onRestoreCheckpoint(editor, checkpointId)
              }
              onSelect={store.previewVersion}
              onToggleBookmark={store.toggleBookmark}
              previewId={activePreview?.checkpointId ?? null}
              proposedIds={proposedCheckpointIds}
              savedLabel={versionSavedLabel}
              versions={activeCheckpoints}
            />
          ) : null;

        const isEditActive =
          activePreview === null && state.paneMode === 'edit';
        const isDiffActive =
          activePreview === null && state.paneMode === 'diff';

        const headerActions = (
          <>
            <div
              aria-label="Artifact view"
              className={ARTIFACT_SEGMENT_GROUP}
              role="group"
            >
              <button
                aria-label="Edit"
                aria-pressed={isEditActive}
                className={ARTIFACT_SEGMENT}
                data-state={isEditActive ? 'on' : 'off'}
                onClick={() => onChangePaneMode('edit')}
                title="Edit"
                type="button"
              >
                <PencilIcon className="size-4 md:size-3.5" />
                <span className="hidden @[520px]:inline">Edit</span>
              </button>
              <button
                aria-label="Diff"
                aria-pressed={isDiffActive}
                className={cn(
                  ARTIFACT_SEGMENT,
                  'disabled:cursor-not-allowed disabled:opacity-45'
                )}
                data-state={isDiffActive ? 'on' : 'off'}
                disabled={!canDiff && !isDiffActive}
                onClick={() => onChangePaneMode('diff')}
                title={
                  canDiff || isDiffActive
                    ? 'Diff'
                    : 'No earlier version or pending changes to compare'
                }
                type="button"
              >
                <GitBranchIcon className="size-4 md:size-3.5" />
                <span className="hidden @[520px]:inline">Diff</span>
              </button>
            </div>
            <Popover onOpenChange={store.setDesignOpen} open={state.designOpen}>
              <PopoverTrigger asChild>
                <Button
                  aria-label="Design"
                  aria-pressed={state.designOpen}
                  className="extend-touch-target hidden size-9 gap-1.5 px-0 text-xs md:size-7 @[440px]:inline-flex @[700px]:h-9 @[700px]:w-auto @[700px]:px-2 md:@[700px]:h-7 md:@[700px]:w-auto md:@[700px]:px-2"
                  data-slot="artifact-design-toggle"
                  data-state={state.designOpen ? 'on' : 'off'}
                  size="sm"
                  title="Restyle the artifact without a model turn"
                  type="button"
                  variant="ghost"
                >
                  <PaletteIcon className="size-4 md:size-3.5" />
                  <span className="hidden @[700px]:inline">Design</span>
                </Button>
              </PopoverTrigger>
              <PopoverContent
                align="end"
                className="w-auto border-0 bg-transparent p-0 shadow-none ring-0"
              >
                <ArtifactDesignInspector
                  canUndo={
                    state.designSteps.length > 0 &&
                    historySnapshot(editor).undos.at(-1) ===
                      state.designSteps.at(-1)
                  }
                  diffs={designDiffs}
                  locked={activePreview !== null}
                  lockedReason="Previewing"
                  onChange={(patch) => store.updateDesign(editor, patch)}
                  onUndo={() => store.undoDesign(editor)}
                  target="Artifact frame"
                  value={designRecord ?? {}}
                />
              </PopoverContent>
            </Popover>
          </>
        );

        return (
          <>
            <AuthoredTurnReconciler
              artifactId={active.id}
              hasLiveSync={hasLiveSync}
            />
            <ArtifactModalityShell
              ref={paneRef}
              dataSlot="artifact-doc-pane"
              dataState={
                activePreview
                  ? activePreview.compare
                    ? 'compare'
                    : 'preview'
                  : state.paneMode
              }
              headerActions={headerActions}
              headerLeftExtra={versionPicker}
              icon={renderKindIcon(
                active.kind,
                'size-4 shrink-0 text-muted-foreground'
              )}
              moreMenuItems={({ close }) => (
                <button
                  className={cn(ARTIFACT_MENU_ITEM, '@[440px]:hidden')}
                  onClick={() => {
                    close();
                    store.setDesignOpen(true);
                  }}
                  role="menuitem"
                  type="button"
                >
                  <PaletteIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">Design</span>
                </button>
              )}
              status={artifactStatus}
              title={active.title}
            >
              {activePreview && previewSnapshot && previewCheckpoint ? (
                <VersionPreviewPane
                  againstLabel={
                    activePreview.againstId
                      ? `v${activeCheckpoints.find((item) => item.id === activePreview.againstId)?.version ?? '?'}`
                      : `v${liveCheckpoint?.version ?? active.version} live`
                  }
                  againstProjection={
                    activePreview.againstId &&
                    rejectedCheckpointIds.has(activePreview.againstId)
                      ? 'accepted'
                      : 'proposed'
                  }
                  againstSnapshot={againstSnapshot ?? liveDoc}
                  artifact={active}
                  checkpoint={previewCheckpoint}
                  compare={activePreview.compare}
                  onExit={store.clearPreview}
                  onRestore={() =>
                    onRestoreCheckpoint(editor, activePreview.checkpointId)
                  }
                  onToggleCompare={store.toggleCompare}
                  plugins={diffPlugins}
                  projection={
                    rejectedCheckpointIds.has(activePreview.checkpointId)
                      ? 'accepted'
                      : 'proposed'
                  }
                  snapshot={previewSnapshot}
                />
              ) : state.paneMode === 'edit' ? (
                <DocCanvasBody
                  designClassName={getArtifactDesignClasses(designRecord)}
                  hasLiveSync={hasLiveSync}
                  layout={state.layout}
                  paneRef={paneRef}
                  streaming={derived.streaming}
                  title={active.title}
                />
              ) : (
                <div
                  ref={cancelDetachedPreviewMedia}
                  className="flex min-h-0 flex-1 flex-col"
                >
                  <TurnDiff
                    after={liveDoc}
                    baseOptions={diffBaseOptions}
                    before={baselineDoc}
                    currentLabel={currentDiffLabel}
                    designClassName={getArtifactDesignClasses(designRecord)}
                    onBackToEdit={() => onChangePaneMode('edit')}
                    plugins={diffPlugins}
                    streaming={derived.streaming}
                  />
                </div>
              )}
            </ArtifactModalityShell>
          </>
        );
      }}
    </ArtifactEditorHost>
  );
}
