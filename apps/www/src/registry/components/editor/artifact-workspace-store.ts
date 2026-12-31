'use client';

import type { DocumentJSON, NodeJSON } from 'platejs';
import {
  hasPlugin,
  historyOf,
  isElementNode,
  recordSet,
  rootsReplace,
  valueOf,
} from 'platejs';
import {
  type AgentPermissionTier,
  appendArtifactCheckpoint,
  type ArtifactCheckpoint,
  type ArtifactDesignTokenValues,
  type ArtifactReviewComment,
  buildArtifactTargetLabelMap,
  buildLocalArtifactFork,
  canonicalizeWorkspaceJson,
  resolvePermissionTier,
  resolveRewindCheckpoint,
  toggleCheckpointBookmark,
} from 'platejs/agent/artifacts';
import {
  AuthoredPlugin,
  authoredChanges,
  authoredOutcome,
  authoredReject,
  rewriteContent,
} from 'platejs/authored';
import type { Editor } from 'platejs/react';
import { SyncPlugin } from 'platejs/sync';
import * as React from 'react';

import { sha256Hex } from './agent-workspace-io';
import {
  type AgentPanelMode,
  type AgentWorkspaceArtifact,
  type AgentWorkspaceComposer,
  type AgentWorkspaceItem,
  type AgentWorkspaceLayout,
  type AgentWorkspaceMessage,
  type AgentWorkspaceModalityDescriptor,
  type AgentWorkspacePersistence,
  type AgentWorkspaceSaved,
  type AgentWorkspaceShare,
  type AgentWorkspaceTurn,
  type AgentWorkspaceTurnChangeEvent,
  ARTIFACT_FRAME_ID,
  type CheckpointHistory,
  type DesignStep,
  type EditorApplicationSchema,
  isWorkspaceModalityItem,
  TIER_LABEL,
  type VersionPreview,
} from './agent-workspace-types';
import {
  type ArtifactHydrationMap,
  buildInitialWorkspaceDocs,
  buildInitialWorkspaceHistory,
  createInitialHydrationMap,
  createSerializedPersistQueue,
  getArtifactHydratedRevision,
  getConfirmedArtifactVersion,
  getHydrationDisplayVersion,
  isArtifactVersionConfirmed,
  mergeHydratedWorkspaceHistory,
  reconcileMessageCheckpoints,
  reduceArtifactHydration,
  resolveHydratedWorkspaceDocument,
  writeCachedWorkspaceArtifact,
  writeCachedWorkspaceVersion,
} from './artifact-hydration';
import {
  applyArtifactDesignRecordUpdate,
  projectArtifactShareSnapshot,
} from './artifact-ux';

const readLastUndoId = (editor: Editor): string | undefined => {
  const saved = historyOf(editor)?.save();
  if (!saved) return undefined;
  const parsed = JSON.parse(saved) as {
    undo?: ReadonlyArray<Readonly<{ id: string }>>;
  };
  return parsed.undo?.at(-1)?.id;
};

export type ArtifactWorkspaceHostConfig = Readonly<{
  cap: AgentPermissionTier;
  items: readonly AgentWorkspaceItem[];
  onActiveArtifactChange?: (artifactId: string) => void;
  onDocumentChange?: (artifactId: string, document: DocumentJSON) => void;
  onPanelModeChange?: (mode: AgentPanelMode) => void;
  onPromptChange?: (prompt: string) => void;
  onTierChange?: (tier: AgentPermissionTier) => void;
  onTurnChange?: (event: AgentWorkspaceTurnChangeEvent) => void;
  persist?: AgentWorkspacePersistence;
  resolveShare?: AgentWorkspacePersistence['onShareResolve'];
  schema?: EditorApplicationSchema;
  userId: string;
}>;

export type ArtifactWorkspaceInit = ArtifactWorkspaceHostConfig &
  Readonly<{
    defaultArtifactId?: string;
    defaultLayout: AgentWorkspaceLayout;
    defaultPanelMode: AgentPanelMode;
    defaultTabId?: string;
    defaultTier: AgentPermissionTier;
    initialComposer: AgentWorkspaceComposer;
    initialMessages: readonly AgentWorkspaceMessage[];
    reviewComments: readonly ArtifactReviewComment[];
  }>;

export type ArtifactWorkspaceState = Readonly<{
  activeDocId: string;
  activeEditor: Editor | null;
  activeShare: AgentWorkspaceShare | null;
  activeSyncEditor: Editor | null;
  activeTabId: string;
  baselines: Readonly<Record<string, DocumentJSON>>;
  comments: readonly ArtifactReviewComment[];
  composer: AgentWorkspaceComposer;
  copied: boolean;
  designOpen: boolean;
  designSteps: readonly DesignStep[];
  diffInitialScrollTop: number;
  docs: Readonly<Record<string, DocumentJSON>>;
  forks: readonly AgentWorkspaceArtifact[];
  history: CheckpointHistory;
  hydration: ArtifactHydrationMap;
  layout: AgentWorkspaceLayout;
  messages: readonly AgentWorkspaceMessage[];
  notice: string | null;
  ownPanelMode: AgentPanelMode;
  paneMode: 'diff' | 'edit';
  preview: VersionPreview | null;
  requestedTier: AgentPermissionTier;
  shareBusy: boolean;
  shareOpen: boolean;
  targetLabels: Readonly<Record<string, string>>;
}>;

export type ArtifactWorkspaceDerived = Readonly<{
  activeCheckpoints: readonly ArtifactCheckpoint[];
  activeDoc: AgentWorkspaceArtifact | undefined;
  activeModality: AgentWorkspaceModalityDescriptor | null;
  activePreview: VersionPreview | null;
  againstSnapshot: DocumentJSON | undefined;
  allDocArtifacts: readonly AgentWorkspaceArtifact[];
  hydratedRevision: number;
  hydratingVersion: boolean;
  liveCheckpoint: ArtifactCheckpoint | undefined;
  liveDoc: DocumentJSON | undefined;
  modalities: readonly AgentWorkspaceModalityDescriptor[];
  previewCheckpoint: ArtifactCheckpoint | undefined;
  previewSnapshot: DocumentJSON | undefined;
  proposedCheckpointIds: ReadonlySet<string>;
  rejectedCheckpointIds: ReadonlySet<string>;
  savedVersion: number | undefined;
  streaming: boolean;
  tier: AgentPermissionTier;
  titles: Readonly<Record<string, string>>;
}>;

const splitItems = (items: readonly AgentWorkspaceItem[]) => {
  const docs: AgentWorkspaceArtifact[] = [];
  const modalities: AgentWorkspaceModalityDescriptor[] = [];
  for (const item of items) {
    if (isWorkspaceModalityItem(item)) modalities.push(item);
    else docs.push(item);
  }
  return { docs, modalities };
};

const computeTargetLabels = (
  artifacts: readonly AgentWorkspaceArtifact[],
  docs: Readonly<Record<string, DocumentJSON>>
): Readonly<Record<string, string>> => {
  const merged: Record<string, string> = {};
  for (const item of artifacts) {
    Object.assign(
      merged,
      buildArtifactTargetLabelMap(docs[item.id] ?? item.document, {
        artifactTitle: item.title,
      })
    );
  }
  return merged;
};

/**
 * Headless workspace store backing `AgentArtifactWorkspace`. Owns hydration,
 * checkpoints, version preview, share links, composer/review state, and one
 * serialized persist queue shared across docs and snapshot modalities.
 */
export function createArtifactWorkspaceStore(init: ArtifactWorkspaceInit) {
  let host: ArtifactWorkspaceHostConfig = {
    cap: init.cap,
    items: init.items,
    onActiveArtifactChange: init.onActiveArtifactChange,
    onDocumentChange: init.onDocumentChange,
    onPanelModeChange: init.onPanelModeChange,
    onPromptChange: init.onPromptChange,
    onTierChange: init.onTierChange,
    onTurnChange: init.onTurnChange,
    persist: init.persist,
    resolveShare: init.resolveShare,
    schema: init.schema,
    userId: init.userId,
  };

  const { docs: initDocs, modalities: initModalities } = splitItems(init.items);
  const cacheScope = init.persist?.cacheScope;
  const hasLoader = Boolean(init.persist?.loadArtifact);
  const initialDocs = buildInitialWorkspaceDocs(
    initDocs,
    cacheScope,
    init.schema
  );
  const firstDocId =
    initDocs.find((item) => item.id === init.defaultTabId)?.id ??
    init.defaultArtifactId ??
    initDocs[0]?.id ??
    '';
  const initialModalityId =
    initModalities.find((item) => item.id === init.defaultTabId)?.id ?? null;

  const initialHistory = buildInitialWorkspaceHistory(initDocs, initialDocs, {
    cacheScope,
    cap: init.cap,
    defaultTier: init.defaultTier,
    hasLoader,
    userId: init.userId,
  });

  let state: ArtifactWorkspaceState = {
    activeDocId: firstDocId,
    activeEditor: null,
    activeShare: null,
    activeSyncEditor: null,
    activeTabId: initialModalityId ?? firstDocId,
    baselines: Object.fromEntries(initDocs.map((i) => [i.id, i.document])),
    comments: init.reviewComments,
    composer: init.initialComposer,
    copied: false,
    designOpen: false,
    designSteps: [],
    diffInitialScrollTop: 0,
    docs: initialDocs,
    forks: [],
    history: initialHistory,
    hydration: createInitialHydrationMap(initDocs, { cacheScope, hasLoader }),
    layout: init.defaultLayout,
    messages: reconcileMessageCheckpoints(
      init.initialMessages,
      initialHistory.checkpoints
    ),
    notice: null,
    ownPanelMode: init.defaultPanelMode,
    paneMode: 'edit',
    preview: null,
    requestedTier: init.defaultTier,
    shareBusy: false,
    shareOpen: false,
    targetLabels: computeTargetLabels(initDocs, initialDocs),
  };

  const persistQueue = createSerializedPersistQueue();
  const listeners = new Set<() => void>();
  const loadGens = new Map<string, number>();
  let instanceId: string | null = null;
  let seq = 0;
  let shareResolveGen = 0;
  let copiedTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const update = (
    patch:
      | Partial<ArtifactWorkspaceState>
      | ((prev: ArtifactWorkspaceState) => Partial<ArtifactWorkspaceState>)
  ) => {
    state = {
      ...state,
      ...(typeof patch === 'function' ? patch(state) : patch),
    };
    for (const listener of listeners) listener();
  };

  const getAllDocs = () => {
    const base = splitItems(host.items).docs;
    return state.forks.length > 0 ? [...base, ...state.forks] : base;
  };
  const getActiveDoc = () => {
    const all = getAllDocs();
    return all.find((item) => item.id === state.activeDocId) ?? all[0];
  };
  const getTier = () =>
    resolvePermissionTier(state.requestedTier, host.cap).effective;
  const nextId = (prefix: string) => {
    instanceId ??=
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID().slice(0, 8)
        : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    return `${prefix}-${instanceId}-${(seq += 1)}`;
  };
  const notifyTurnChange = (messageId: string) => {
    const { onTurnChange } = host;
    if (!onTurnChange) return;
    const msg = state.messages.find((item) => item.id === messageId);
    if (!msg?.turn) return;
    const cp = msg.checkpointId
      ? state.history.checkpoints.find((item) => item.id === msg.checkpointId)
      : undefined;
    const checkpointVersion = cp?.version ?? msg.turn.checkpointVersion;
    onTurnChange({
      artifactId: msg.turn.artifactId,
      blockId: msg.turn.blockId,
      changeIds:
        msg.turn.changeIds && msg.turn.changeIds.length > 0
          ? msg.turn.changeIds
          : [msg.turn.changeId],
      ...(msg.checkpointId ? { checkpointId: msg.checkpointId } : {}),
      ...(checkpointVersion !== undefined ? { checkpointVersion } : {}),
      messageId: msg.id,
      reply: msg.text,
      status: msg.turn.status,
      tier: msg.turn.tier,
    });
  };
  const latestCp = (artifactId: string) =>
    [...state.history.checkpoints]
      .reverse()
      .find((item) => item.artifactId === artifactId);

  const enqueueTask = <T>(key: string, run: () => Promise<T>): Promise<T> =>
    persistQueue.enqueue(key, run);

  const enqueuePersist = (
    artifactId: string,
    task: (expectedVersion: number) => Promise<AgentWorkspaceSaved | null>,
    options?: Readonly<{ allowDowngrade?: boolean }>
  ) =>
    persistQueue.enqueue(artifactId, async () => {
      const expected =
        getHydrationDisplayVersion(state.hydration[artifactId]) ?? 0;
      const saved = await task(expected);
      if (saved && !disposed) {
        const confirmed = getConfirmedArtifactVersion(
          state.hydration[artifactId]
        );
        const stale =
          !options?.allowDowngrade &&
          confirmed !== undefined &&
          saved.version < confirmed;
        const remappedMessageIds: string[] = [];
        update((prev) => {
          const nextHistory =
            !stale && saved.checkpoints?.length
              ? mergeHydratedWorkspaceHistory(prev.history, artifactId, saved)
              : prev.history;
          let nextPreview = prev.preview;
          if (
            nextPreview &&
            nextPreview.artifactId === artifactId &&
            !nextHistory.snapshots[nextPreview.checkpointId]
          ) {
            const oldCp = prev.history.checkpoints.find(
              (item) => item.id === nextPreview?.checkpointId
            );
            const matched = oldCp
              ? nextHistory.checkpoints.find(
                  (item) =>
                    item.artifactId === artifactId &&
                    item.version === oldCp.version
                )
              : undefined;
            nextPreview = matched
              ? { ...nextPreview, checkpointId: matched.id }
              : null;
          }
          const nextMessages =
            nextHistory === prev.history
              ? prev.messages
              : reconcileMessageCheckpoints(
                  prev.messages,
                  nextHistory.checkpoints,
                  prev.history.checkpoints
                );
          if (nextMessages !== prev.messages) {
            for (let idx = 0; idx < nextMessages.length; idx += 1) {
              const nextMsg = nextMessages[idx];
              const prevMsg = prev.messages[idx];
              if (
                nextMsg?.turn &&
                nextMsg.checkpointId !== prevMsg?.checkpointId
              ) {
                remappedMessageIds.push(nextMsg.id);
              }
            }
          }
          return {
            history: nextHistory,
            hydration: reduceArtifactHydration(prev.hydration, {
              allowDowngrade: options?.allowDowngrade,
              artifactId,
              saved,
              type: 'persist-saved',
            }),
            messages: nextMessages,
            preview: nextPreview,
          };
        });
        for (const remappedId of remappedMessageIds) {
          notifyTurnChange(remappedId);
        }
        if (!stale) {
          writeCachedWorkspaceVersion(host.persist?.cacheScope, artifactId, {
            checkpoints: saved.checkpoints,
            version: saved.version,
          });
        }
      }
      return saved;
    });

  const setDoc = (
    artifactId: string,
    document: DocumentJSON,
    options?: Readonly<{ markDirty?: boolean }>
  ) => {
    update((prev) => {
      const docs = { ...prev.docs, [artifactId]: document };
      return {
        docs,
        ...(options?.markDirty
          ? {
              hydration: reduceArtifactHydration(prev.hydration, {
                artifactId,
                type: 'mark-dirty',
              }),
            }
          : {}),
        targetLabels: computeTargetLabels(getAllDocs(), docs),
      };
    });
    host.onDocumentChange?.(artifactId, document);
  };

  const handleEditorDocChange = (artifactId: string, value: DocumentJSON) => {
    const prevDoc = state.docs[artifactId];
    setDoc(artifactId, value, {
      markDirty: Boolean(
        prevDoc &&
        canonicalizeWorkspaceJson(value) !== canonicalizeWorkspaceJson(prevDoc)
      ),
    });
  };

  const setBaseline = (artifactId: string, document: DocumentJSON) =>
    update((prev) => ({
      baselines: { ...prev.baselines, [artifactId]: document },
    }));

  const hydrateArtifact = (artifactId: string) => {
    const loadArtifact = host.persist?.loadArtifact;
    if (!loadArtifact || !artifactId) return () => {};
    const gen = (loadGens.get(artifactId) ?? 0) + 1;
    loadGens.set(artifactId, gen);
    const scope = host.persist?.cacheScope;
    const synced = reduceArtifactHydration(state.hydration, {
      artifactId,
      type: 'start-sync',
    });
    if (synced !== state.hydration) update({ hydration: synced });

    const isStale = () => disposed || loadGens.get(artifactId) !== gen;
    void loadArtifact(artifactId)
      .then((saved) => {
        if (isStale()) return;
        if (!saved) {
          update((prev) => ({
            hydration: reduceArtifactHydration(prev.hydration, {
              artifactId,
              hydratedDocument: false,
              saved: null,
              type: 'load-settled',
            }),
          }));
          return;
        }
        const confirmed = getConfirmedArtifactVersion(
          state.hydration[artifactId]
        );
        const staleVersion =
          confirmed !== undefined && saved.version < confirmed;
        let nextHistory = state.history;
        if (!staleVersion) {
          writeCachedWorkspaceVersion(scope, artifactId, {
            checkpoints: saved.checkpoints,
            version: saved.version,
          });
          nextHistory = mergeHydratedWorkspaceHistory(
            state.history,
            artifactId,
            saved
          );
        }
        const isLiveSynced =
          state.activeSyncEditor !== null && state.activeDocId === artifactId;
        const hydratedDoc =
          staleVersion || isLiveSynced
            ? null
            : resolveHydratedWorkspaceDocument(
                saved,
                state.docs[artifactId],
                state.baselines[artifactId] ?? initialDocs[artifactId],
                state.hydration[artifactId]
              );
        const nextDocs = hydratedDoc
          ? { ...state.docs, [artifactId]: hydratedDoc }
          : state.docs;
        update((prev) => ({
          ...(hydratedDoc
            ? {
                baselines: { ...prev.baselines, [artifactId]: hydratedDoc },
                docs: nextDocs,
                targetLabels: computeTargetLabels(getAllDocs(), nextDocs),
              }
            : {}),
          history: nextHistory,
          hydration: reduceArtifactHydration(prev.hydration, {
            artifactId,
            hydratedDocument: Boolean(hydratedDoc),
            saved,
            type: 'load-settled',
          }),
          messages:
            nextHistory === prev.history
              ? prev.messages
              : reconcileMessageCheckpoints(
                  prev.messages,
                  nextHistory.checkpoints,
                  prev.history.checkpoints
                ),
        }));
        if (hydratedDoc) {
          host.onDocumentChange?.(artifactId, hydratedDoc);
        }
      })
      .catch(() => {
        if (!isStale()) {
          update((prev) => ({
            hydration: reduceArtifactHydration(prev.hydration, {
              artifactId,
              type: 'load-failed',
            }),
          }));
        }
      });

    return () => {
      if (loadGens.get(artifactId) === gen) loadGens.set(artifactId, gen + 1);
    };
  };

  const resolveShareFromUrl = () => {
    const { resolveShare } = host;
    if (!resolveShare || typeof window === 'undefined') return () => {};
    const token = new URLSearchParams(window.location.search).get('share');
    if (!token) return () => {};
    shareResolveGen += 1;
    const gen = shareResolveGen;
    void resolveShare(token).then((resolved) => {
      if (disposed || gen !== shareResolveGen) return;
      if (!resolved) {
        update({
          notice:
            'That share link is invalid, expired, or belongs to another workspace.',
        });
        return;
      }
      const id = `shared-${resolved.shareId.slice(0, 8)}`;
      const nextForks = state.forks.some((item) => item.id === id)
        ? state.forks
        : [
            ...state.forks,
            {
              document: resolved.document,
              id,
              kind: resolved.kind,
              title: `${resolved.title} (Shared)`,
              updatedAt: Date.now(),
              version: 1,
            },
          ];
      const nextDocs = { ...state.docs, [id]: resolved.document };
      update({
        activeDocId: id,
        activeTabId: id,
        baselines: { ...state.baselines, [id]: resolved.document },
        designSteps: [],
        docs: nextDocs,
        forks: nextForks,
        notice: `Loaded shared snapshot “${resolved.title}”.`,
        targetLabels: computeTargetLabels(
          [...splitItems(host.items).docs, ...nextForks],
          nextDocs
        ),
      });
      host.onActiveArtifactChange?.(id);
    });
    return () => {
      shareResolveGen += 1;
    };
  };

  const nextTurnIndex = (artifactId: string) =>
    Math.max(
      0,
      ...state.history.checkpoints
        .filter((item) => item.artifactId === artifactId)
        .map((item) => item.turnIndex)
    ) + 1;

  const recordCheckpointFromDoc = (
    document: DocumentJSON,
    artifact: AgentWorkspaceArtifact,
    options: Readonly<{
      label: string;
      targetCheckpointId?: string;
      tier: AgentPermissionTier;
      turnIndex: number;
    }>
  ) => {
    const clonedDoc = structuredClone(document);
    const id = nextId(`${artifact.id}:checkpoint`);
    const createdAt = Date.now();
    update((prev) => {
      const parent = [...prev.history.checkpoints]
        .reverse()
        .find((item) => item.artifactId === artifact.id);
      return {
        history: {
          checkpoints: appendArtifactCheckpoint(prev.history.checkpoints, {
            artifactId: artifact.id,
            authorId: host.userId,
            createdAt,
            documentJson: canonicalizeWorkspaceJson(clonedDoc),
            id,
            label: options.label,
            parentCheckpointId: parent?.id,
            permissionTier: options.tier,
            targetCheckpointId: options.targetCheckpointId,
            turnIndex: options.turnIndex,
            version: (parent?.version ?? artifact.version) + 1,
          }),
          snapshots: { ...prev.history.snapshots, [id]: clonedDoc },
        },
      };
    });
    if (!options.targetCheckpointId && host.persist?.onCheckpoint) {
      const saveCheckpoint = host.persist.onCheckpoint;
      const baseline = state.baselines[artifact.id];
      const shouldSeedBaseline =
        !getHydrationDisplayVersion(state.hydration[artifact.id]) &&
        Boolean(baseline) &&
        canonicalizeWorkspaceJson(baseline) !==
          canonicalizeWorkspaceJson(clonedDoc);
      if (shouldSeedBaseline && baseline) {
        const baselineCopy = structuredClone(baseline);
        void enqueuePersist(artifact.id, (expectedVersion) =>
          expectedVersion === 0
            ? saveCheckpoint({
                artifact,
                document: baselineCopy,
                expectedVersion: 0,
                label: 'Turn 0',
                mutationId: `baseline-${artifact.id}-${createdAt}`,
                tier: options.tier,
              })
            : Promise.resolve(null)
        );
      }
      void enqueuePersist(artifact.id, (expectedVersion) =>
        saveCheckpoint({
          artifact,
          document: clonedDoc,
          expectedVersion,
          label: options.label,
          mutationId: `checkpoint-${id}-${createdAt}`,
          tier: options.tier,
        })
      );
    }
    return id;
  };

  const selectTab = (tabId: string) => {
    if (splitItems(host.items).modalities.some((item) => item.id === tabId)) {
      update({ activeTabId: tabId, notice: null, preview: null });
      return;
    }
    if (
      !getAllDocs().some((item) => item.id === tabId) ||
      tabId === state.activeTabId
    ) {
      return;
    }
    const docChanged = tabId !== state.activeDocId;
    update({
      activeDocId: tabId,
      activeTabId: tabId,
      ...(docChanged ? { activeShare: null, designSteps: [] } : {}),
      notice: null,
      preview: null,
    });
    if (docChanged) host.onActiveArtifactChange?.(tabId);
  };

  const previewVersion = (checkpointId: string) => {
    const active = getActiveDoc();
    const cp = state.history.checkpoints.find((i) => i.id === checkpointId);
    if (!active || !cp) return;
    const curPreview =
      state.preview?.artifactId === active.id &&
      state.history.snapshots[state.preview.checkpointId]
        ? state.preview
        : null;
    if (curPreview?.compare && cp.artifactId === curPreview.artifactId) {
      update({
        activeTabId: active.id,
        preview: {
          ...curPreview,
          againstId:
            checkpointId === latestCp(active.id)?.id ? null : checkpointId,
        },
      });
      return;
    }
    const docChanged = cp.artifactId !== active.id;
    update({
      activeDocId: cp.artifactId,
      activeTabId: cp.artifactId,
      ...(docChanged ? { activeShare: null, designSteps: [] } : {}),
      layout: 'split',
      notice: null,
      preview:
        checkpointId === latestCp(cp.artifactId)?.id
          ? null
          : {
              againstId: null,
              artifactId: cp.artifactId,
              checkpointId,
              compare: false,
            },
    });
    if (docChanged) host.onActiveArtifactChange?.(cp.artifactId);
  };

  const toggleBookmark = (checkpointId: string) => {
    const cp = state.history.checkpoints.find((i) => i.id === checkpointId);
    update((prev) => ({
      history: {
        ...prev.history,
        checkpoints: toggleCheckpointBookmark(
          prev.history.checkpoints,
          checkpointId
        ),
      },
    }));
    if (!cp || !host.persist?.onBookmark) return;
    const { onBookmark } = host.persist;
    void enqueuePersist(cp.artifactId, (expectedVersion) =>
      onBookmark({
        artifactId: cp.artifactId,
        bookmarked: !cp.bookmarked,
        checkpointId,
        expectedVersion,
        mutationId: `bookmark-${checkpointId}-${Date.now()}`,
      })
    );
  };

  const isModalityActive = () =>
    splitItems(host.items).modalities.some(
      (item) => item.id === state.activeTabId
    );

  const copyShareLink = async () => {
    if (isModalityActive()) return;
    const active = getActiveDoc();
    const liveDoc = active ? (state.docs[active.id] ?? active.document) : null;
    if (!active || !liveDoc) return;
    const liveCp = latestCp(active.id);
    const shareId = `share-${active.id}-v${liveCp?.version ?? active.version}`;
    const savedVersion = getHydrationDisplayVersion(state.hydration[active.id]);
    update({ notice: null, shareBusy: true });
    try {
      let url = `${window.location.origin}${window.location.pathname}#${shareId}`;
      if (host.persist?.onShareCreate) {
        if (!savedVersion && host.persist.onCheckpoint) {
          const { onCheckpoint } = host.persist;
          await enqueuePersist(active.id, () =>
            onCheckpoint({
              artifact: active,
              document: liveDoc,
              expectedVersion: 0,
              label: liveCp?.label ?? 'Current snapshot',
              mutationId: `share-seed-${active.id}-${Date.now()}`,
              tier: getTier(),
            })
          );
          if (disposed) return;
        }
        const created = await host.persist.onShareCreate({
          artifactId: active.id,
        });
        if (disposed) return;
        if (!created) {
          update({ notice: 'Could not create a share link.' });
          return;
        }
        update({ activeShare: created });
        url = `${window.location.origin}${window.location.pathname}?share=${encodeURIComponent(created.token)}`;
      }
      try {
        await navigator.clipboard.writeText(url);
        if (disposed) return;
        update({ copied: true });
        if (copiedTimer) clearTimeout(copiedTimer);
        copiedTimer = setTimeout(() => {
          if (!disposed) update({ copied: false });
        }, 1600);
      } catch {
        if (!disposed) {
          update({
            notice: host.persist?.onShareCreate
              ? `Share link ready: ${url}`
              : 'Copy failed. Your browser blocked clipboard access.',
          });
        }
      }
    } finally {
      if (!disposed) update({ shareBusy: false });
    }
  };

  const revokeShare = async () => {
    if (!state.activeShare || !host.persist?.onShareRevoke) return;
    update({ shareBusy: true });
    try {
      const revoked = await host.persist.onShareRevoke(state.activeShare);
      if (disposed) return;
      if (revoked) {
        update({ activeShare: null, notice: 'Revoked the share link.' });
      }
    } finally {
      if (!disposed) update({ shareBusy: false });
    }
  };

  const remix = async () => {
    if (isModalityActive()) return;
    const active = getActiveDoc();
    const liveDoc = active ? (state.docs[active.id] ?? active.document) : null;
    if (!active || !liveDoc) return;
    const shareId = `share-${active.id}-v${latestCp(active.id)?.version ?? active.version}`;
    let document = projectArtifactShareSnapshot(liveDoc);
    let newArtifactId = nextId(`${active.id}-remix`);
    let remixTitle = `${active.title} remix`;
    if (host.persist?.onRemix) {
      update({ notice: null, shareBusy: true });
      let remixed: Readonly<{
        document?: DocumentJSON;
        id: string;
        title?: string;
        version?: number;
      }> | null = null;
      try {
        remixed = await host.persist.onRemix({
          document,
          kind: active.kind,
          language: active.language,
          sourceArtifactId: active.id,
          title: remixTitle,
        });
      } finally {
        if (!disposed) update({ shareBusy: false });
      }
      if (disposed) return;
      if (!remixed) {
        update({
          notice: 'Could not remix this document.',
          shareOpen: false,
        });
        return;
      }
      newArtifactId = remixed.id;
      if (remixed.document) ({ document } = remixed);
      if (remixed.title) remixTitle = remixed.title;
    } else if (state.activeShare && host.persist?.onShareFork) {
      const { onShareFork } = host.persist;
      const share = state.activeShare;
      void enqueuePersist(newArtifactId, () =>
        onShareFork({
          mutationId: `fork-${newArtifactId}-${Date.now()}`,
          newArtifactId,
          share,
          title: remixTitle,
        })
      );
    }
    const snapshotSha256 = await sha256Hex(canonicalizeWorkspaceJson(document));
    if (disposed) return;
    const fork = buildLocalArtifactFork({
      document: document as unknown as Readonly<Record<string, unknown>>,
      forkedAt: Date.now(),
      forkedBy: host.userId,
      kind: active.kind,
      language: active.language,
      newArtifactId,
      shareId: state.activeShare?.shareId ?? shareId,
      snapshotSha256,
      title: remixTitle,
    });
    const { id } = fork.artifact;
    const nextForks = [...state.forks, { ...fork.artifact, document }];
    const nextDocs = { ...state.docs, [id]: document };
    update({
      activeDocId: id,
      activeShare: null,
      activeTabId: id,
      baselines: { ...state.baselines, [id]: document },
      designSteps: [],
      docs: nextDocs,
      forks: nextForks,
      history: {
        checkpoints: appendArtifactCheckpoint(
          state.history.checkpoints,
          fork.checkpoint
        ),
        snapshots: {
          ...state.history.snapshots,
          [fork.checkpoint.id]: document,
        },
      },
      notice: null,
      preview: null,
      shareOpen: false,
      targetLabels: computeTargetLabels(
        [...splitItems(host.items).docs, ...nextForks],
        nextDocs
      ),
    });
    host.onActiveArtifactChange?.(id);
  };

  const stripLegacyAuthoredNodes = (nodes: readonly NodeJSON[]): NodeJSON[] => {
    const out: NodeJSON[] = [];
    for (const node of nodes) {
      const raw = node as Record<string, unknown>;
      const marks = Array.isArray(raw.authored)
        ? (raw.authored as ReadonlyArray<Readonly<{ kind?: string }>>)
        : null;
      if (marks?.some((entry) => entry?.kind === 'insert')) {
        continue;
      }
      const { authored: _drop, ...rest } = raw;
      if (isElementNode(node)) {
        const nextChildren = stripLegacyAuthoredNodes(node.children);
        out.push({
          ...rest,
          children: nextChildren.length > 0 ? nextChildren : [{ text: '' }],
        } as unknown as NodeJSON);
      } else {
        out.push(rest as unknown as NodeJSON);
      }
    }
    return out;
  };

  const rewind = (editor: Editor, checkpointId: string) => {
    const active = getActiveDoc();
    if (!active) return null;
    const found = resolveRewindCheckpoint(
      state.history.checkpoints.filter((i) => i.artifactId === active.id),
      checkpointId
    );
    const snapshot = found
      ? state.history.snapshots[found.checkpoint.id]
      : undefined;
    if (!found || !snapshot) return null;
    const cloned = structuredClone(snapshot);
    const cleanSnapshot: DocumentJSON = {
      ...cloned,
      children: stripLegacyAuthoredNodes(cloned.children),
      ...(cloned.roots
        ? {
            roots: Object.fromEntries(
              Object.entries(cloned.roots).map(([name, children]) => [
                name,
                stripLegacyAuthoredNodes(children),
              ])
            ),
          }
        : {}),
    };
    const pendingChanges = hasPlugin(editor, AuthoredPlugin)
      ? authoredChanges(editor)
      : [];
    update({ designSteps: [], preview: null });
    if (pendingChanges.length > 0) {
      authoredReject(
        editor,
        pendingChanges.map((item) => item.id)
      );
    }
    editor.update(
      (tx) => {
        rewriteContent(tx, structuredClone(cleanSnapshot.children));
        for (const [name, children] of Object.entries(
          cleanSnapshot.roots ?? {}
        )) {
          rootsReplace(tx, name, structuredClone(children));
        }
      },
      { merge: false }
    );
    const turnIndex = nextTurnIndex(active.id);
    setDoc(active.id, cleanSnapshot);
    setBaseline(active.id, cleanSnapshot);
    host.onDocumentChange?.(active.id, cleanSnapshot);
    writeCachedWorkspaceArtifact(
      host.persist?.cacheScope,
      active.id,
      host.schema,
      cleanSnapshot
    );
    const rewoundMessageIds: string[] = [];
    update((prev) => ({
      messages: prev.messages.map((item) => {
        if (
          item.turn &&
          item.turn.artifactId === active.id &&
          (item.turn.status === 'approval' || item.turn.status === 'review')
        ) {
          rewoundMessageIds.push(item.id);
          return { ...item, turn: { ...item.turn, status: 'rewound' } };
        }
        return item;
      }),
    }));
    for (const rewoundId of rewoundMessageIds) notifyTurnChange(rewoundId);
    const rewindLabel = `Turn ${turnIndex} · rewind to ${found.checkpoint.label}`;
    recordCheckpointFromDoc(cleanSnapshot, active, {
      label: rewindLabel,
      targetCheckpointId: found.checkpoint.id,
      tier: getTier(),
      turnIndex,
    });
    if (host.persist?.onRewind || host.persist?.onCheckpoint) {
      const saveRewind = host.persist.onRewind;
      const saveCheckpoint = host.persist.onCheckpoint;
      const tier = getTier();
      const mutationStamp = Date.now();
      void enqueuePersist(
        active.id,
        async (expectedVersion) => {
          if (saveRewind) {
            const rewound = await saveRewind({
              artifactId: active.id,
              expectedVersion,
              mutationId: `rewind-${checkpointId}-${mutationStamp}`,
              targetCheckpointId: found.checkpoint.id,
            });
            if (rewound) return rewound;
          }
          if (saveCheckpoint) {
            return saveCheckpoint({
              artifact: active,
              document: cleanSnapshot,
              expectedVersion,
              label: rewindLabel,
              mutationId: `rewind-fallback-${checkpointId}-${mutationStamp}`,
              tier,
            });
          }
          return null;
        },
        { allowDowngrade: true }
      );
    }
    return { artifact: active, checkpointLabel: found.checkpoint.label };
  };

  const seenPendingChanges = new Set<string>();
  const liveSessionChangeIds = new Set<string>();
  const pendingStatusByChangeId = new Map<string, 'approval' | 'review'>();

  const updateCheckpointSnapshot = (
    checkpointId: string,
    document: DocumentJSON,
    label?: string
  ) => {
    const matchedCp = state.history.checkpoints.find(
      (item) => item.id === checkpointId
    );
    if (!matchedCp || latestCp(matchedCp.artifactId)?.id !== checkpointId) {
      return;
    }
    const clonedDoc = structuredClone(document);
    const documentJson = canonicalizeWorkspaceJson(clonedDoc);
    update((prev) => {
      if (!prev.history.checkpoints.some((item) => item.id === checkpointId)) {
        return {};
      }
      return {
        history: {
          checkpoints: prev.history.checkpoints.map((item) =>
            item.id === checkpointId
              ? { ...item, documentJson, ...(label ? { label } : {}) }
              : item
          ),
          snapshots: { ...prev.history.snapshots, [checkpointId]: clonedDoc },
        },
      };
    });
    if (host.persist?.onCheckpointUpdate) {
      const saveUpdate = host.persist.onCheckpointUpdate;
      void enqueuePersist(matchedCp.artifactId, () =>
        saveUpdate({
          artifactId: matchedCp.artifactId,
          checkpointId,
          document: clonedDoc,
        })
      );
    }
  };

  const reconcileAuthoredTurns = (
    editor: Editor,
    artifactId: string,
    options?: Readonly<{ settledSync?: boolean }>
  ) => {
    if (!hasPlugin(editor, AuthoredPlugin)) return;
    const isPendingStatus = (
      status: AgentWorkspaceTurn['status']
    ): status is 'approval' | 'review' =>
      status === 'approval' || status === 'review';
    const isSettledStatus = (
      status: AgentWorkspaceTurn['status']
    ): status is 'applied' | 'approved' | 'rejected' =>
      status === 'approved' || status === 'rejected' || status === 'applied';
    const hasReconcilableTurn = state.messages.some(
      (item) =>
        item.turn &&
        item.turn.artifactId === artifactId &&
        (isPendingStatus(item.turn.status) || isSettledStatus(item.turn.status))
    );
    if (!hasReconcilableTurn) return;
    const latestCheckpointId = latestCp(artifactId)?.id;
    let changed = false;
    let hasDocSync = false;
    let liveSettledCheckpointId: string | null = null;
    const changedMessageIds: string[] = [];
    const resolveSettledOutcome = (
      outcomes: ReadonlyArray<ReturnType<typeof authoredOutcome>>
    ): 'approved' | 'rejected' | null => {
      if (outcomes.every((outcome) => outcome === 'accepted')) {
        return 'approved';
      }
      if (outcomes.every((outcome) => outcome === 'rejected')) {
        return 'rejected';
      }
      if (outcomes.some((outcome) => outcome === 'accepted')) {
        return 'approved';
      }
      if (outcomes.some((outcome) => outcome === 'rejected')) {
        return 'rejected';
      }
      return null;
    };
    const pendingIdSet = new Set(
      authoredChanges(editor).map((change) => change.id)
    );
    const persistedVerdicts = valueOf(editor).records?.['authored-verdicts'] as
      | Readonly<Record<string, unknown>>
      | undefined;
    const readOutcome = (id: string): ReturnType<typeof authoredOutcome> => {
      const live = authoredOutcome(editor, id);
      if (live) return live;
      const saved = persistedVerdicts?.[id];
      const raw =
        typeof saved === 'string'
          ? saved
          : saved && typeof saved === 'object' && 'outcome' in saved
            ? (saved as { outcome?: unknown }).outcome
            : undefined;
      return raw === 'accepted' || raw === 'rejected' || raw === 'withdrawn'
        ? raw
        : null;
    };
    const newlySettledVerdicts: Array<
      readonly [string, 'accepted' | 'rejected']
    > = [];
    const nextMessages = state.messages.map((item) => {
      if (!item.turn || item.turn.artifactId !== artifactId) return item;
      const pending = isPendingStatus(item.turn.status);
      const settled = isSettledStatus(item.turn.status);
      if (!pending && !settled) return item;
      const ids =
        item.turn.changeIds && item.turn.changeIds.length > 0
          ? item.turn.changeIds
          : [item.turn.changeId];
      const hasPending = ids.some((id) => pendingIdSet.has(id));
      if (pending) {
        if (hasPending) {
          seenPendingChanges.add(item.turn.changeId);
          pendingStatusByChangeId.set(item.turn.changeId, item.turn.status);
          return item;
        }
        const wasPending = seenPendingChanges.has(item.turn.changeId);
        const outcomes = ids.map(readOutcome);
        const nextStatus =
          resolveSettledOutcome(outcomes) ??
          (options?.settledSync || wasPending ? 'approved' : null);
        if (!nextStatus) return item;
        if (wasPending) {
          const verdict = nextStatus === 'rejected' ? 'rejected' : 'accepted';
          for (const id of ids) newlySettledVerdicts.push([id, verdict]);
        }
        pendingStatusByChangeId.set(item.turn.changeId, item.turn.status);
        seenPendingChanges.delete(item.turn.changeId);
        const isLiveSessionTurn = liveSessionChangeIds.delete(
          item.turn.changeId
        );
        changed = true;
        hasDocSync = true;
        changedMessageIds.push(item.id);
        // Only rewrite the latest checkpoint when decided live in this session;
        // reload reconciliation of historical turns must leave prior snapshots intact.
        if (
          (wasPending || isLiveSessionTurn) &&
          item.checkpointId &&
          item.checkpointId === latestCheckpointId
        ) {
          liveSettledCheckpointId = item.checkpointId;
        }
        return { ...item, turn: { ...item.turn, status: nextStatus } };
      }
      if (hasPending) {
        const restoredStatus =
          pendingStatusByChangeId.get(item.turn.changeId) ??
          (item.turn.tier === 'supervised' ? 'approval' : 'review');
        seenPendingChanges.add(item.turn.changeId);
        liveSessionChangeIds.add(item.turn.changeId);
        changed = true;
        hasDocSync = true;
        changedMessageIds.push(item.id);
        if (item.checkpointId && item.checkpointId === latestCheckpointId) {
          liveSettledCheckpointId = item.checkpointId;
        }
        return { ...item, turn: { ...item.turn, status: restoredStatus } };
      }
      const outcomes = ids.map(readOutcome);
      const settledOutcome = resolveSettledOutcome(outcomes);
      if (
        settledOutcome &&
        settledOutcome !== item.turn.status &&
        !(item.turn.status === 'applied' && settledOutcome === 'approved')
      ) {
        changed = true;
        hasDocSync = true;
        changedMessageIds.push(item.id);
        if (item.checkpointId && item.checkpointId === latestCheckpointId) {
          liveSettledCheckpointId = item.checkpointId;
        }
        return { ...item, turn: { ...item.turn, status: settledOutcome } };
      }
      return item;
    });
    if (newlySettledVerdicts.length > 0 && !hasPlugin(editor, SyncPlugin)) {
      editor.update(
        (tx) => {
          for (const [id, outcome] of newlySettledVerdicts) {
            recordSet(tx, 'authored-verdicts', id, { outcome });
          }
        },
        { save: false }
      );
    }
    if (changed) {
      if (liveSettledCheckpointId) {
        const checkpointId = liveSettledCheckpointId;
        const settledDoc = structuredClone(valueOf(editor));
        const documentJson = canonicalizeWorkspaceJson(settledDoc);
        update((prev) => ({
          docs: { ...prev.docs, [artifactId]: settledDoc },
          history: {
            checkpoints: prev.history.checkpoints.map((cp) =>
              cp.id === checkpointId ? { ...cp, documentJson } : cp
            ),
            snapshots: {
              ...prev.history.snapshots,
              [checkpointId]: settledDoc,
            },
          },
          messages: nextMessages,
        }));
        if (host.persist?.onCheckpointUpdate) {
          const saveUpdate = host.persist.onCheckpointUpdate;
          void enqueuePersist(artifactId, () =>
            saveUpdate({
              artifactId,
              checkpointId,
              document: settledDoc,
            })
          );
        }
        host.onDocumentChange?.(artifactId, settledDoc);
      } else if (hasDocSync) {
        const settledDoc = structuredClone(valueOf(editor));
        update((prev) => ({
          docs: { ...prev.docs, [artifactId]: settledDoc },
          messages: nextMessages,
        }));
        host.onDocumentChange?.(artifactId, settledDoc);
      } else {
        update({ messages: nextMessages });
      }
      for (const changedId of changedMessageIds) notifyTurnChange(changedId);
    }
  };

  const setPrompt = (prompt: string) => {
    update((prev) => ({ composer: { ...prev.composer, prompt } }));
    host.onPromptChange?.(prompt);
  };

  let derivedCache: Readonly<{
    derived: ArtifactWorkspaceDerived;
    host: ArtifactWorkspaceHostConfig;
    state: ArtifactWorkspaceState;
  }> | null = null;

  const getDerived = (): ArtifactWorkspaceDerived => {
    if (
      derivedCache &&
      derivedCache.state === state &&
      derivedCache.host === host
    ) {
      return derivedCache.derived;
    }
    const { docs: baseDocs, modalities } = splitItems(host.items);
    const allDocArtifacts =
      state.forks.length > 0 ? [...baseDocs, ...state.forks] : baseDocs;
    const activeModality: AgentWorkspaceModalityDescriptor | null =
      modalities.find((item) => item.id === state.activeTabId) ?? null;
    const activeDoc =
      allDocArtifacts.find((item) => item.id === state.activeDocId) ??
      allDocArtifacts[0];
    const activeCheckpoints = activeDoc
      ? state.history.checkpoints.filter((i) => i.artifactId === activeDoc.id)
      : [];
    const proposedCheckpointIds = new Set<string>();
    const rejectedCheckpointIds = new Set<string>();
    for (const msg of state.messages) {
      if (!msg.checkpointId || !msg.turn) continue;
      if (msg.turn.status === 'approval' || msg.turn.status === 'review') {
        proposedCheckpointIds.add(msg.checkpointId);
      } else if (msg.turn.status === 'rejected') {
        rejectedCheckpointIds.add(msg.checkpointId);
      }
    }
    const liveCheckpoint = [...activeCheckpoints]
      .reverse()
      .find(
        (cp) =>
          !proposedCheckpointIds.has(cp.id) && !rejectedCheckpointIds.has(cp.id)
      );
    const liveDoc = activeDoc
      ? (state.docs[activeDoc.id] ?? activeDoc.document)
      : undefined;
    const activePreview =
      activeDoc &&
      state.preview?.artifactId === activeDoc.id &&
      state.history.snapshots[state.preview.checkpointId]
        ? state.preview
        : null;
    const activeHydration = activeDoc
      ? state.hydration[activeDoc.id]
      : undefined;
    const derived: ArtifactWorkspaceDerived = {
      activeCheckpoints,
      activeDoc,
      activeModality,
      activePreview,
      againstSnapshot:
        (activePreview?.againstId
          ? state.history.snapshots[activePreview.againstId]
          : undefined) ?? liveDoc,
      allDocArtifacts,
      hydratedRevision: getArtifactHydratedRevision(activeHydration),
      hydratingVersion: Boolean(
        host.persist?.loadArtifact &&
        !isArtifactVersionConfirmed(activeHydration)
      ),
      liveCheckpoint,
      liveDoc,
      modalities,
      previewCheckpoint: activePreview
        ? activeCheckpoints.find((i) => i.id === activePreview.checkpointId)
        : undefined,
      previewSnapshot: activePreview
        ? state.history.snapshots[activePreview.checkpointId]
        : undefined,
      proposedCheckpointIds,
      rejectedCheckpointIds,
      savedVersion: getHydrationDisplayVersion(activeHydration),
      streaming: state.messages.some((i) => i.turn?.status === 'streaming'),
      tier: getTier(),
      titles: Object.fromEntries(allDocArtifacts.map((i) => [i.id, i.title])),
    };
    derivedCache = { derived, host, state };
    return derived;
  };

  return {
    appendPrompt: (text: string) => {
      const addition = text.trim();
      if (!addition) return;
      const cur = state.composer.prompt.trimEnd();
      setPrompt(cur ? `${cur} ${addition}` : addition);
    },
    attachCheckpointToMessage: (messageId: string, checkpointId: string) => {
      update((prev) => ({
        messages: prev.messages.map((i) =>
          i.id === messageId ? { ...i, checkpointId } : i
        ),
      }));
      notifyTurnChange(messageId);
    },
    attachComment: (comment: ArtifactReviewComment) =>
      update((prev) => ({
        composer: {
          ...prev.composer,
          comments: [
            comment,
            ...prev.composer.comments.filter(
              (i) => i.blockId !== comment.blockId
            ),
          ],
        },
        notice: null,
      })),
    changePanelMode: (mode: AgentPanelMode) => {
      update({ ownPanelMode: mode });
      host.onPanelModeChange?.(mode);
    },
    clearComposer: (
      options: Readonly<{ clearComments: boolean; clearPrompt: boolean }>
    ) => {
      update((prev) => ({
        composer: {
          comments: options.clearComments ? [] : prev.composer.comments,
          prompt: options.clearPrompt ? '' : prev.composer.prompt,
        },
      }));
      if (options.clearPrompt) host.onPromptChange?.('');
    },
    clearPreview: () => update({ preview: null }),
    copyShareLink,
    dispose: () => {
      disposed = true;
      if (copiedTimer) {
        clearTimeout(copiedTimer);
        copiedTimer = null;
      }
      loadGens.clear();
      persistQueue.reset();
    },
    enqueuePersist,
    enqueueTask,
    getDerived,
    getHost: () => host,
    getSnapshot: () => state,
    handleEditorDocChange,
    hydrateArtifact,
    mount: () => {
      disposed = false;
    },
    nextId,
    nextTurnIndex,
    patchTurn: (
      messageId: string,
      patch: Partial<AgentWorkspaceTurn>,
      text?: string
    ) => {
      update((prev) => ({
        messages: prev.messages.map((i) => {
          if (i.id !== messageId || !i.turn) return i;
          const nextTurn = { ...i.turn, ...patch };
          if (nextTurn.status === 'review' || nextTurn.status === 'approval') {
            liveSessionChangeIds.add(nextTurn.changeId);
            pendingStatusByChangeId.set(nextTurn.changeId, nextTurn.status);
          }
          return { ...i, text: text ?? i.text, turn: nextTurn };
        }),
      }));
      if (patch.status && patch.status !== 'streaming') {
        notifyTurnChange(messageId);
      }
    },
    previewVersion,
    reconcileAuthoredTurns,
    recordCheckpointFromDoc,
    remix,
    removeComment: (commentId: string) =>
      update((prev) => ({
        composer: {
          ...prev.composer,
          comments: prev.composer.comments.filter((i) => i.id !== commentId),
        },
      })),
    requestTier: (next: AgentPermissionTier) => {
      const res = resolvePermissionTier(next, host.cap);
      if (res.escalated) {
        update({
          notice: `Workspace policy caps agents at ${TIER_LABEL[res.cap]}.`,
        });
        return;
      }
      update({ notice: null, requestedTier: res.effective });
      host.onTierChange?.(res.effective);
    },
    resolveComments: (commentIds: readonly string[]) =>
      update((prev) => ({
        comments: prev.comments.map((i) =>
          commentIds.includes(i.id) ? { ...i, resolved: true } : i
        ),
      })),
    resolveShareFromUrl,
    revokeShare,
    rewind,
    selectTab,
    setActiveEditor: (activeEditor: Editor | null, hasLiveSync?: boolean) => {
      const nextSyncEditor =
        activeEditor && (hasLiveSync ?? hasPlugin(activeEditor, SyncPlugin))
          ? activeEditor
          : null;
      if (
        state.activeEditor !== activeEditor ||
        state.activeSyncEditor !== nextSyncEditor
      ) {
        update({ activeEditor, activeSyncEditor: nextSyncEditor });
      }
    },
    setBaseline,
    setDesignOpen: (designOpen: boolean) => update({ designOpen }),
    setDoc,
    setLayout: (layout: AgentWorkspaceLayout) => update({ layout }),
    setMessages: (
      updater: (
        prev: readonly AgentWorkspaceMessage[]
      ) => readonly AgentWorkspaceMessage[]
    ) => update((prev) => ({ messages: updater(prev.messages) })),
    setNotice: (notice: string | null) => update({ notice }),
    setPaneMode: (paneMode: 'diff' | 'edit', diffInitialScrollTop?: number) =>
      update({
        ...(diffInitialScrollTop !== undefined ? { diffInitialScrollTop } : {}),
        paneMode,
        preview: null,
      }),
    setPrompt,
    setShareOpen: (shareOpen: boolean) => update({ shareOpen }),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    syncHost: (next: ArtifactWorkspaceHostConfig) => {
      if (
        Object.is(host.cap, next.cap) &&
        Object.is(host.items, next.items) &&
        Object.is(host.onActiveArtifactChange, next.onActiveArtifactChange) &&
        Object.is(host.onDocumentChange, next.onDocumentChange) &&
        Object.is(host.onPanelModeChange, next.onPanelModeChange) &&
        Object.is(host.onPromptChange, next.onPromptChange) &&
        Object.is(host.onTierChange, next.onTierChange) &&
        Object.is(host.onTurnChange, next.onTurnChange) &&
        Object.is(host.persist, next.persist) &&
        Object.is(host.resolveShare, next.resolveShare) &&
        Object.is(host.schema, next.schema) &&
        Object.is(host.userId, next.userId)
      ) {
        return;
      }
      host = next;
    },
    toggleBookmark,
    toggleCompare: () => {
      if (!state.preview) return;
      update({
        preview: {
          ...state.preview,
          againstId: null,
          compare: !state.preview.compare,
        },
      });
    },
    undoDesign: (editor: Editor) => {
      if (readLastUndoId(editor) !== state.designSteps.at(-1)) {
        return;
      }
      historyOf(editor)?.undo();
      update((prev) => ({ designSteps: prev.designSteps.slice(0, -1) }));
    },
    updateCheckpointSnapshot,
    updateDesign: (editor: Editor, patch: ArtifactDesignTokenValues) => {
      if (!applyArtifactDesignRecordUpdate(editor, ARTIFACT_FRAME_ID, patch)) {
        return;
      }
      const step = readLastUndoId(editor);
      if (step) {
        update((prev) => ({ designSteps: [...prev.designSteps, step] }));
      }
    },
  };
}

export type ArtifactWorkspaceStore = ReturnType<
  typeof createArtifactWorkspaceStore
>;

const ArtifactWorkspaceStoreContext =
  React.createContext<ArtifactWorkspaceStore | null>(null);

export const ArtifactWorkspaceProvider = ArtifactWorkspaceStoreContext.Provider;

export function useWorkspaceStore(): ArtifactWorkspaceStore {
  const store = React.useContext(ArtifactWorkspaceStoreContext);
  if (!store) {
    throw new Error(
      'useWorkspaceStore must be used inside ArtifactWorkspaceProvider.'
    );
  }
  return store;
}

export function useWorkspaceState(): ArtifactWorkspaceState {
  const store = useWorkspaceStore();
  return React.useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot
  );
}

export function useWorkspaceDerived(): ArtifactWorkspaceDerived {
  const store = useWorkspaceStore();
  return React.useSyncExternalStore(
    store.subscribe,
    store.getDerived,
    store.getDerived
  );
}

export function useWorkspaceHost(): ArtifactWorkspaceHostConfig {
  const store = useWorkspaceStore();
  return React.useSyncExternalStore(
    store.subscribe,
    store.getHost,
    store.getHost
  );
}
