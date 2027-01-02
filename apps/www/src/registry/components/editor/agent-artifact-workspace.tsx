'use client';

import { LayoutGridIcon } from 'lucide-react';
import { hasPlugin } from 'platejs';
import {
  type ArtifactCheckpoint,
  type ArtifactReviewComment,
  permissionTierToAgentAccess,
} from 'platejs/agent/artifacts';
import { CommentsPlugin } from 'platejs/comments/react';
import type { Editor } from 'platejs/react';
import * as React from 'react';
import { toast } from 'sonner';

import { AgentWorkspaceChatPane } from './agent-workspace-chat-pane';
import {
  commentOnArtifactCaret,
  exportArtifact,
  importArtifactFile,
} from './agent-workspace-io';
import {
  AgentWorkspaceShell,
  cancelDetachedPreviewMedia,
} from './agent-workspace-shell';
import {
  type AgentArtifactWorkspaceProps,
  type AgentWorkspaceActiveContext,
  type AgentWorkspaceApi,
  type AgentWorkspaceMessage,
  type AgentWorkspaceModalityDescriptor,
  type AgentWorkspaceStarterPrompt,
  type ArtifactFileFormat,
  DEFAULT_KIND_STARTER_PROMPTS,
} from './agent-workspace-types';
import {
  ArtifactInlineHeader,
  ArtifactMoreMenu,
  ArtifactSharePopover,
  ArtifactSwitcher,
  renderKindIcon,
} from './artifact-chrome-menus';
import { DIFF_PLUGINS } from './artifact-diff-plugins';
import {
  ARTIFACT_PLUGINS,
  ArtifactDocPane,
  isLiveSyncPlugin,
  scrollProposedChangeIntoView,
} from './artifact-doc-pane';
import {
  type ArtifactHostChrome,
  ArtifactHostChromeProvider,
  type ArtifactMoreMenuItems,
} from './artifact-modality-shell';
import { useArtifactTurnController } from './artifact-turn-controller';
import {
  ArtifactWorkspaceProvider,
  type ArtifactWorkspaceStore,
  createArtifactWorkspaceStore,
  useWorkspaceDerived,
  useWorkspaceHost,
  useWorkspaceState,
  useWorkspaceStore,
} from './artifact-workspace-store';
import { UserDirectoryProvider } from './user-directory';

export type {
  AgentArtifactWorkspaceProps,
  AgentPanelMode,
  AgentTurnHandler,
  AgentWorkspaceActiveContext,
  AgentWorkspaceApi,
  AgentWorkspaceArtifact,
  AgentWorkspaceComposer,
  AgentWorkspaceItem,
  AgentWorkspaceMessage,
  AgentWorkspaceModalityDescriptor,
  AgentWorkspaceModalityRenderContext,
  AgentWorkspacePersistence,
  AgentWorkspaceSaved,
  AgentWorkspaceShare,
  AgentWorkspaceShareRenderContext,
  AgentWorkspaceSlot,
  AgentWorkspaceStarterPrompt,
  AgentWorkspaceTurnChangeEvent,
  ArtifactFileFormat,
} from './agent-workspace-types';

export { isWorkspaceModalityItem } from './agent-workspace-types';

export {
  AgentWorkspaceShell,
  cancelDetachedImage,
  cancelDetachedPreviewMedia,
  cancelDetachedVideo,
  installWorkspacePaneFocusRecovery,
} from './agent-workspace-shell';

export {
  readCachedWorkspaceArtifact,
  readCachedWorkspaceVersion,
  writeCachedWorkspaceArtifact,
  writeCachedWorkspaceVersion,
} from './artifact-hydration';

export {
  type ArtifactWorkspaceStore,
  useWorkspaceState,
  useWorkspaceStore,
} from './artifact-workspace-store';

const NO_MESSAGES: readonly AgentWorkspaceMessage[] = [];
const NO_COMMENTS: readonly ArtifactReviewComment[] = [];

function ModalityStageSlot({
  modality,
  onAppendPrompt,
  store,
}: Readonly<{
  modality: AgentWorkspaceModalityDescriptor;
  onAppendPrompt: (text: string) => void;
  store: ArtifactWorkspaceStore;
}>) {
  return (
    <div
      ref={cancelDetachedPreviewMedia}
      className="flex min-h-0 flex-1 flex-col"
    >
      {modality.render({ appendPrompt: onAppendPrompt, store })}
    </div>
  );
}

/**
 * Inverted split/inline artifact workspace backed by a single headless
 * `ArtifactWorkspaceStore` (`useSyncExternalStore`) over unified doc artifacts
 * and declarative modality descriptors.
 */
export function AgentArtifactWorkspace(props: AgentArtifactWorkspaceProps) {
  const scopeKey = `${props.persistence?.cacheScope ?? ''}:${Boolean(
    props.persistence?.enabled !== false && props.persistence?.loadArtifact
  )}`;
  return <AgentArtifactWorkspaceRoot key={scopeKey} {...props} />;
}

function AgentArtifactWorkspaceRoot(props: AgentArtifactWorkspaceProps) {
  const cap = props.managedPolicyCap ?? 'auto';
  const persist =
    props.persistence?.enabled === false ? undefined : props.persistence;
  const userId = props.userId ?? 'you';

  const [store] = React.useState(() =>
    createArtifactWorkspaceStore({
      cap,
      defaultArtifactId: props.defaultArtifactId,
      defaultLayout: props.defaultLayout ?? 'split',
      defaultPanelMode: props.defaultPanelMode ?? 'sidebar',
      defaultTabId: props.defaultTabId,
      defaultTier: props.defaultTier ?? 'supervised',
      initialComposer: props.initialComposer ?? { comments: [], prompt: '' },
      initialMessages: props.initialMessages ?? NO_MESSAGES,
      items: props.artifacts,
      onActiveArtifactChange: props.onActiveArtifactChange,
      onDocumentChange: props.onDocumentChange,
      onPanelModeChange: props.onPanelModeChange,
      onPromptChange: props.onPromptChange,
      onTierChange: props.onTierChange,
      onTurnChange: props.onTurnChange,
      persist,
      resolveShare: props.persistence?.onShareResolve,
      reviewComments: props.reviewComments ?? NO_COMMENTS,
      schema: props.schema,
      userId,
    })
  );

  store.syncHost({
    cap,
    items: props.artifacts,
    onActiveArtifactChange: props.onActiveArtifactChange,
    onDocumentChange: props.onDocumentChange,
    onPanelModeChange: props.onPanelModeChange,
    onPromptChange: props.onPromptChange,
    onTierChange: props.onTierChange,
    onTurnChange: props.onTurnChange,
    persist,
    resolveShare: props.persistence?.onShareResolve,
    schema: props.schema,
    userId,
  });

  React.useEffect(() => {
    store.mount();
    return () => store.dispose();
  }, [store]);

  return (
    <ArtifactWorkspaceProvider value={store}>
      <AgentArtifactWorkspaceView {...props} />
    </ArtifactWorkspaceProvider>
  );
}

function filterCompletedStarterPrompts(
  prompts: readonly AgentWorkspaceStarterPrompt[] | undefined,
  messages: readonly AgentWorkspaceMessage[],
  checkpoints: readonly ArtifactCheckpoint[],
  activeDocId: string,
  activeModalityId?: string
): readonly AgentWorkspaceStarterPrompt[] | undefined {
  if (!prompts || prompts.length === 0) return prompts;

  const checkpointsByArtifact = new Map<string, ArtifactCheckpoint[]>();
  for (const cp of checkpoints) {
    const list = checkpointsByArtifact.get(cp.artifactId) ?? [];
    list.push(cp);
    checkpointsByArtifact.set(cp.artifactId, list);
  }
  const liveCheckpointsByArtifact = new Map<string, Set<string>>();
  for (const [artifactId, list] of checkpointsByArtifact) {
    const live = new Set<string>();
    for (let i = 0; i < list.length; i += 1) {
      const cp = list[i];
      if (cp.targetCheckpointId) {
        const targetIdx = list.findIndex(
          (item) => item.id === cp.targetCheckpointId
        );
        if (targetIdx !== -1) {
          for (let j = targetIdx + 1; j < i; j += 1) {
            live.delete(list[j].id);
          }
        }
      }
      live.add(cp.id);
    }
    liveCheckpointsByArtifact.set(artifactId, live);
  }

  const completed = new Set<string>();
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (msg.role !== 'agent' || !msg.turn) continue;
    const { artifactId, status } = msg.turn;
    if (status !== 'approved' && status !== 'applied') continue;
    if (msg.checkpointId) {
      const live = liveCheckpointsByArtifact.get(artifactId);
      if (live && !live.has(msg.checkpointId)) continue;
    }
    for (let j = i - 1; j >= 0; j -= 1) {
      const prev = messages[j];
      if (prev.role === 'agent') break;
      if (prev.role === 'user') {
        const normalized = prev.text.trim();
        if (normalized) {
          completed.add(`${artifactId}\0${normalized}`);
        }
        break;
      }
    }
  }

  if (completed.size === 0) return prompts;
  return prompts.filter((item) => {
    const normalized = item.prompt.trim();
    const targetArtifact = item.artifactId ?? activeDocId;
    return (
      !completed.has(`${targetArtifact}\0${normalized}`) &&
      (!activeModalityId ||
        !completed.has(`${activeModalityId}\0${normalized}`))
    );
  });
}

function AgentArtifactWorkspaceView({
  activeContext,
  agentId = 'agent',
  artifactStatus,
  canSubmit = false,
  chatExtras,
  chatOnly = false,
  className,
  composerControls,
  composerTools,
  composerTop,
  extraPlugins,
  extraPluginsForArtifact,
  messagesContainerRef,
  moreActions,
  onClosePanel,
  onComposerSubmit,
  onSubmitTurn,
  panelMode,
  ref,
  renderComposerInput,
  renderMessageActions,
  renderMessageBody,
  renderShare,
  reviewComments = NO_COMMENTS,
  schema,
  showThreadTitle = false,
  starterPrompts,
  streamIntervalMs = 55,
  submitLabel = 'Send',
  title,
  userId = 'you',
  users,
}: AgentArtifactWorkspaceProps) {
  const store = useWorkspaceStore();
  const state = useWorkspaceState();
  const derived = useWorkspaceDerived();
  const { persist, resolveShare } = useWorkspaceHost();

  const workspaceRef = React.useRef<HTMLDivElement>(null);
  const artifactPaneRef = React.useRef<HTMLElement>(null);
  const paneScrollTopRef = React.useRef<Record<string, number>>({});
  const composerRef = React.useRef<HTMLDivElement>(null);
  const importInputRef = React.useRef<HTMLInputElement>(null);
  const cancelPendingStarterRef = React.useRef<(() => void) | null>(null);

  React.useEffect(() => () => cancelPendingStarterRef.current?.(), []);

  const turns = useArtifactTurnController({
    agentId,
    extraPlugins,
    onSubmitTurn,
    store,
    streamIntervalMs,
    userId,
  });

  const active = derived.activeDoc;
  const activeId = active?.id ?? '';
  const loadArtifact = persist?.loadArtifact;
  const cacheScope = persist?.cacheScope;

  React.useEffect(
    () => store.hydrateArtifact(activeId),
    [activeId, cacheScope, loadArtifact, store]
  );

  React.useEffect(() => store.resolveShareFromUrl(), [resolveShare, store]);

  const artifactPlugins = React.useMemo(
    () => extraPluginsForArtifact?.(activeId) ?? [],
    [activeId, extraPluginsForArtifact]
  );
  const editorPlugins = React.useMemo(
    () => [...ARTIFACT_PLUGINS, ...(extraPlugins ?? []), ...artifactPlugins],
    [artifactPlugins, extraPlugins]
  );
  const diffPlugins = React.useMemo(
    () => [
      ...DIFF_PLUGINS,
      ...(extraPlugins ?? []),
      ...artifactPlugins.filter((plugin) => !isLiveSyncPlugin(plugin)),
    ],
    [artifactPlugins, extraPlugins]
  );

  React.useLayoutEffect(() => {
    if (
      state.paneMode !== 'edit' ||
      derived.activePreview !== null ||
      !activeId
    ) {
      return;
    }
    const saved = paneScrollTopRef.current[activeId];
    if (saved === undefined) return;
    const container = artifactPaneRef.current?.querySelector<HTMLElement>(
      '[data-slot="editor-container"]'
    );
    if (container) container.scrollTop = saved;
  }, [activeId, derived.activePreview, state.paneMode]);

  const focusComposer = () =>
    composerRef.current
      ?.querySelector<HTMLElement>('textarea, [contenteditable="true"]')
      ?.focus();

  const changePaneMode = (next: 'diff' | 'edit') => {
    if (!activeId) return;
    const hasPreview = store.getDerived().activePreview !== null;
    if (next === state.paneMode && !hasPreview) return;
    const scroller = hasPreview
      ? null
      : artifactPaneRef.current?.querySelector<HTMLElement>(
          state.paneMode === 'edit'
            ? '[data-slot="editor-container"]'
            : '[data-slot="document-diff-body"]'
        );
    const scrollTop =
      scroller?.scrollTop ?? paneScrollTopRef.current[activeId] ?? 0;
    if (scroller) paneScrollTopRef.current[activeId] = scrollTop;
    store.setPaneMode(next, next === 'diff' ? scrollTop : undefined);
  };

  const selectTab = (tabId: string) => {
    cancelPendingStarterRef.current?.();
    cancelPendingStarterRef.current = null;
    if (tabId !== store.getSnapshot().activeTabId) {
      turns.stopTurn('switched');
    }
    store.selectTab(tabId);
  };

  const handleSelectStarter = (
    prompt: string,
    blockId?: string,
    artifactId?: string,
    checkpointLabel?: string
  ) => {
    if (derived.streaming) return;
    cancelPendingStarterRef.current?.();
    cancelPendingStarterRef.current = null;

    if (!artifactId) {
      void turns.submitTurn(
        prompt,
        undefined,
        blockId,
        undefined,
        checkpointLabel
      );
      return;
    }

    const switching = artifactId !== store.getSnapshot().activeTabId;
    if (switching) {
      selectTab(artifactId);
    }
    if (store.getSnapshot().paneMode !== 'edit') {
      changePaneMode('edit');
    } else if (store.getDerived().activePreview !== null) {
      store.clearPreview();
    }

    const isTargetMounted = () => {
      const snap = store.getSnapshot();
      return (
        snap.activeDocId === artifactId &&
        !store.getDerived().activeModality &&
        Boolean(snap.activeEditor)
      );
    };

    if (!switching || isTargetMounted()) {
      void turns.submitTurn(
        prompt,
        undefined,
        blockId,
        undefined,
        checkpointLabel
      );
      return;
    }

    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const cleanup = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      unsub();
      if (cancelPendingStarterRef.current === cleanup) {
        cancelPendingStarterRef.current = null;
      }
    };
    const submitWhenReady = () => {
      cleanup();
      void turns.submitTurn(
        prompt,
        undefined,
        blockId,
        undefined,
        checkpointLabel
      );
    };
    const unsub = store.subscribe(() => {
      if (isTargetMounted()) submitWhenReady();
    });
    timer = setTimeout(submitWhenReady, 250);
    cancelPendingStarterRef.current = cleanup;
  };

  const appendPrompt = (text: string) => {
    store.appendPrompt(text);
    focusComposer();
  };

  const exportActiveArtifact = async (
    format: ArtifactFileFormat = 'markdown'
  ): Promise<boolean> => {
    const editor = store.getSnapshot().activeEditor;
    const doc = store.getDerived().activeDoc;
    if (!editor || !doc) {
      toast.info('Switch to a document tab to export.');
      return false;
    }
    return exportArtifact(editor, format, {
      plugins: editorPlugins,
      title: doc.title,
      users,
    });
  };

  const api: AgentWorkspaceApi = {
    editor: state.activeEditor,
    exportActiveArtifact,
    selectTab,
    sendPrompt: (prompt, options) =>
      void turns.submitTurn(prompt, undefined, undefined, options?.attachments),
    stop: () => turns.stopTurn('stopped'),
    streaming: derived.streaming,
  };

  React.useImperativeHandle(ref, () => api);

  if (!active || !derived.liveDoc) return null;

  const { activeModality, tier } = derived;
  const resolvedPanelMode = panelMode ?? state.ownPanelMode;
  const isDocPane = !chatOnly && !activeModality;
  const openComments = state.comments.filter(
    (item) => item.artifactId === active.id && !item.resolved
  );
  const canSend =
    (renderComposerInput
      ? canSubmit
      : state.composer.prompt.trim().length > 0) ||
    state.composer.comments.length > 0;

  const attachComment = (comment: ArtifactReviewComment) => {
    store.attachComment(comment);
    focusComposer();
  };

  const commentOnCaret = () => {
    const editor = store.getSnapshot().activeEditor;
    if (!editor) return;
    commentOnArtifactCaret(editor, {
      artifactId: active.id,
      artifactTitle: active.title,
      nextId: store.nextId,
      onAttach: attachComment,
      onNotice: store.setNotice,
      userId,
    });
  };

  const reviewTurnInArtifact = (artifactId: string) => {
    if (artifactId !== store.getSnapshot().activeTabId) {
      selectTab(artifactId);
    }
    if (store.getSnapshot().paneMode !== 'edit') {
      changePaneMode('edit');
    } else if (store.getDerived().activePreview !== null) {
      store.clearPreview();
    }
    const focusReviewBar = () => {
      scrollProposedChangeIntoView(artifactPaneRef.current);
      const bar = artifactPaneRef.current?.querySelector<HTMLElement>(
        '[data-slot="suggestion-review-bar"]'
      );
      if (!bar) return;
      bar.scrollIntoView({ block: 'nearest' });
      const acceptButton = bar.querySelector<HTMLElement>(
        'button[aria-label^="Accept suggestion"]'
      );
      acceptButton?.focus();
    };
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(focusReviewBar);
    } else {
      focusReviewBar();
    }
  };

  const handleRemix = async () => {
    turns.stopTurn('switched');
    await store.remix();
  };

  const handleRewind = (editor: Editor, checkpointId: string) => {
    turns.stopTurn('rewound');
    const rewound = store.rewind(editor, checkpointId);
    if (rewound) {
      turns.recordRewindEvent(rewound.artifact, rewound.checkpointLabel);
    }
  };

  const resolvedContext: AgentWorkspaceActiveContext = activeContext ?? {
    kind: 'artifact',
    label: activeModality?.title ?? active.title,
  };
  const resolvedContextIcon =
    resolvedContext.kind === 'page' ? (
      <LayoutGridIcon className="size-3.5 shrink-0 text-muted-foreground" />
    ) : !activeContext && activeModality?.icon ? (
      activeModality.icon
    ) : (
      renderKindIcon(active.kind, 'size-3.5 shrink-0 text-muted-foreground')
    );
  const agentName = users?.[agentId]?.name ?? 'Plate Agent';
  const emptyHeading = activeContext
    ? `Ask ${agentName} about ${activeContext.label}`
    : (activeModality?.emptyHeading ??
      (activeModality
        ? `Ask ${agentName} to work on ${activeModality.title}`
        : `Ask ${agentName} to draft or refine ${active.title}`));
  const rawActiveStarterPrompts =
    !activeContext && activeModality?.starterPrompts
      ? activeModality.starterPrompts
      : starterPrompts;
  const activeStarterPrompts = filterCompletedStarterPrompts(
    rawActiveStarterPrompts,
    state.messages,
    state.history.checkpoints,
    active.id,
    activeModality?.id
  );
  const emptyStarterPrompts = activeContext
    ? starterPrompts
    : (activeModality?.starterPrompts ??
      starterPrompts ??
      DEFAULT_KIND_STARTER_PROMPTS[active.kind]);

  const inlineCommentsInstalled = Boolean(
    state.activeEditor && hasPlugin(state.activeEditor, CommentsPlugin)
  );
  const showReviewComments =
    isDocPane &&
    openComments.length > 0 &&
    (!inlineCommentsInstalled || reviewComments.length > 0);

  const switcher = <ArtifactSwitcher onSelectTab={selectTab} />;
  const shareControl = (
    <ArtifactSharePopover onRemix={handleRemix} renderShare={renderShare} />
  );
  const renderMoreMenu = (extraItems?: ArtifactMoreMenuItems) => (
    <ArtifactMoreMenu
      api={api}
      extraItems={extraItems}
      importInputRef={importInputRef}
      inlineCommentsInstalled={inlineCommentsInstalled}
      isDocPane={isDocPane}
      moreActions={moreActions}
      onAttachComment={attachComment}
      onCommentCaret={commentOnCaret}
      onExport={(format) => void exportActiveArtifact(format)}
      onImportFile={(file) => {
        const editor = store.getSnapshot().activeEditor;
        if (editor) void importArtifactFile(editor, file, editorPlugins);
      }}
      openComments={openComments}
      showReviewComments={showReviewComments}
    />
  );

  const hostChrome: ArtifactHostChrome =
    state.layout === 'inline'
      ? { hideHeader: true, layout: 'inline' }
      : {
          layout: 'split',
          renderMoreMenu,
          shareControl,
          switcher,
        };

  const activeStagePane = activeModality ? (
    <ModalityStageSlot
      key={activeModality.id}
      modality={activeModality}
      onAppendPrompt={appendPrompt}
      store={store}
    />
  ) : (
    <ArtifactDocPane
      artifactStatus={artifactStatus}
      diffPlugins={diffPlugins}
      editorPlugins={editorPlugins}
      onChangePaneMode={changePaneMode}
      onRestoreCheckpoint={handleRewind}
      paneRef={artifactPaneRef}
      schema={schema}
      shortcutsScope={workspaceRef}
      userId={userId}
    />
  );

  const inlineHeader = (
    <ArtifactInlineHeader
      isDocPane={isDocPane}
      moreMenu={renderMoreMenu()}
      onRestore={(checkpointId) => {
        const editor = store.getSnapshot().activeEditor;
        if (editor) handleRewind(editor, checkpointId);
      }}
      switcher={switcher}
    />
  );

  const chatPane = (
    <AgentWorkspaceChatPane
      api={api}
      canSend={canSend}
      chatExtras={chatExtras}
      chatOnly={chatOnly}
      composerControls={composerControls}
      composerRef={composerRef}
      composerTools={composerTools}
      composerTop={composerTop}
      context={resolvedContext}
      contextIcon={resolvedContextIcon}
      emptyHeading={emptyHeading}
      emptyStarterPrompts={emptyStarterPrompts}
      fallbackTargetLabel={
        active.title ? `${active.title} paragraph` : 'target paragraph'
      }
      inlineCard={
        !chatOnly && state.layout === 'inline' ? (
          <ArtifactHostChromeProvider value={hostChrome}>
            <div
              className="overflow-hidden rounded-xl border bg-background shadow-xs"
              data-slot="agent-artifact-card"
            >
              <div
                className={
                  activeModality ? 'max-h-80 overflow-y-auto' : undefined
                }
                data-slot={
                  activeModality ? 'agent-artifact-extra-pane' : undefined
                }
              >
                {activeStagePane}
              </div>
            </div>
          </ArtifactHostChromeProvider>
        ) : null
      }
      messagesContainerRef={messagesContainerRef}
      onClosePanel={onClosePanel}
      onOpenArtifact={reviewTurnInArtifact}
      onRetryTurn={turns.retryTurn}
      onReviewTurn={reviewTurnInArtifact}
      onSelectStarter={handleSelectStarter}
      onSend={() => {
        if (onComposerSubmit) onComposerSubmit(api);
        else void turns.submitTurn();
      }}
      onStopTurn={() => turns.stopTurn('stopped')}
      panelMode={resolvedPanelMode}
      renderComposerInput={renderComposerInput}
      renderMessageActions={renderMessageActions}
      renderMessageBody={renderMessageBody}
      showThreadTitle={showThreadTitle}
      starterPrompts={activeStarterPrompts}
      submitLabel={submitLabel}
      threadTitle={title}
    />
  );

  if (chatOnly) {
    return (
      <UserDirectoryProvider initialUsers={users}>
        {chatPane}
      </UserDirectoryProvider>
    );
  }

  return (
    <UserDirectoryProvider initialUsers={users}>
      <AgentWorkspaceShell
        ref={workspaceRef}
        access={permissionTierToAgentAccess(tier)}
        ariaLabel={title}
        chat={chatPane}
        className={className}
        inlineHeader={inlineHeader}
        layout={state.layout}
        panelMode={resolvedPanelMode}
        stage={
          <ArtifactHostChromeProvider value={hostChrome}>
            {activeStagePane}
          </ArtifactHostChromeProvider>
        }
        stageAriaLabel={activeModality?.title ?? active.title}
        stageSlot={
          activeModality ? 'agent-artifact-extra-pane' : 'agent-artifact-pane'
        }
        streaming={derived.streaming}
        tier={tier}
      />
    </UserDirectoryProvider>
  );
}
