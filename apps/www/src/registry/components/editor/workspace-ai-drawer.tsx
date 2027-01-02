'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  EyeOffIcon,
  GitForkIcon,
  PaperclipIcon,
  PencilIcon,
} from 'lucide-react';
import { stripPromptTokens } from 'platejs/agent/prompt';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  PromptCiteSelectionPopover,
  useChatResizeScrollPin,
} from '@/registry/components/editor/chat-cite-reader';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { PromptMessageContent } from '@/registry/components/editor/prompt-token-chip';
import { WorkspaceAiComposer } from '@/registry/components/editor/workspace-ai-composer';
import {
  PageChip,
  getStarterPrompts,
  getWorkspaceStarterPrompts,
} from '@/registry/components/editor/workspace-ai-controls';
import { useWorkspaceAiDrawerController } from '@/registry/components/editor/workspace-ai-drawer-controller';
import {
  DEFAULT_WORKSPACE_AI_MODELS,
  MAX_WORKSPACE_AI_SYSTEM_INSTRUCTIONS_CHARS,
  type StarterPrompt,
  type WorkspaceAiActionMode,
  type WorkspaceAiAttachment,
  type WorkspaceAiAutomations,
  type WorkspaceAiCitation,
  type WorkspaceAiCompiledContext,
  type WorkspaceAiConnectorTestResult,
  type WorkspaceAiEdit,
  type WorkspaceAiLayoutMode,
  type WorkspaceAiMember,
  type WorkspaceAiModelOption,
  type WorkspaceAiPageAnchor,
  type WorkspaceAiReply,
  type WorkspaceAiRequest,
  type WorkspaceAiRespond,
  type WorkspaceAiStreamEvent,
  type WorkspaceAiThread,
  type WorkspaceAiToolActivity,
  type WorkspaceAiToolProposal,
  type WorkspaceAiTraceStep,
  type WorkspaceAiView,
  type WorkspaceEntityLabel,
  buildWorkspaceAiSystemInstructions,
  createDefaultWorkspaceAutomations,
  createWorkspaceAiThread,
  getModeCopy,
} from '@/registry/components/editor/workspace-ai-drawer-model';
import { applyWorkspaceAiEdits } from '@/registry/components/editor/workspace-ai-edits';
import {
  parseUserPromptBlocks,
  replyTitle,
} from '@/registry/components/editor/workspace-ai-formatting';
import { WorkspaceAiHeader } from '@/registry/components/editor/workspace-ai-header';
import {
  AgentAccessSettingsPanel,
  WorkspaceSearchOrAsk,
} from '@/registry/components/editor/workspace-ai-panels';
import {
  AssistantMessage,
  UserPromptEditor,
} from '@/registry/components/editor/workspace-ai-reply';
import {
  type UseLocalWorkspaceAiSessionOptions,
  type WorkspaceAiBranchTreeSlotProps,
  type WorkspaceAiDrawerProps,
  type WorkspaceAiDrawerSession,
  type WorkspaceAiDrawerSlots,
  type WorkspaceAiDrawerTools,
  type WorkspaceAiMemoryPanelSlotProps,
  type WorkspaceAiScheduledTasksSlotProps,
  type WorkspaceAiSkillStudioSlotProps,
  useLocalWorkspaceAiSession,
} from '@/registry/components/editor/workspace-ai-session';
import { WorkspaceAiToolsViews } from '@/registry/components/editor/workspace-ai-tools-views';
import { useFormatShortcut } from '@/registry/hooks/use-shortcut-props';

export {
  AgentAccessSettingsPanel,
  applyWorkspaceAiEdits,
  buildWorkspaceAiSystemInstructions,
  createDefaultWorkspaceAutomations,
  createWorkspaceAiThread,
  DEFAULT_WORKSPACE_AI_MODELS,
  MAX_WORKSPACE_AI_SYSTEM_INSTRUCTIONS_CHARS,
  useLocalWorkspaceAiSession,
  WorkspaceSearchOrAsk,
};

export type {
  StarterPrompt,
  UseLocalWorkspaceAiSessionOptions,
  WorkspaceAiActionMode,
  WorkspaceAiAttachment,
  WorkspaceAiAutomations,
  WorkspaceAiBranchTreeSlotProps,
  WorkspaceAiCitation,
  WorkspaceAiCompiledContext,
  WorkspaceAiConnectorTestResult,
  WorkspaceAiDrawerProps,
  WorkspaceAiDrawerSession,
  WorkspaceAiDrawerSlots,
  WorkspaceAiDrawerTools,
  WorkspaceAiEdit,
  WorkspaceAiLayoutMode,
  WorkspaceAiMember,
  WorkspaceAiMemoryPanelSlotProps,
  WorkspaceAiModelOption,
  WorkspaceAiPageAnchor,
  WorkspaceAiReply,
  WorkspaceAiRequest,
  WorkspaceAiRespond,
  WorkspaceAiScheduledTasksSlotProps,
  WorkspaceAiSkillStudioSlotProps,
  WorkspaceAiStreamEvent,
  WorkspaceAiThread,
  WorkspaceAiToolActivity,
  WorkspaceAiToolProposal,
  WorkspaceAiTraceStep,
  WorkspaceAiView,
  WorkspaceEntityLabel,
};

/**
 * Docked workspace AI companion. The active-page chip follows document
 * switches while each chat thread stays open; replies stream in as Markdown,
 * and edits land as tracked suggestions or direct edits only as far as the
 * effective approval mode allows.
 */
export function WorkspaceAiDrawer(props: WorkspaceAiDrawerProps) {
  const drawer = useWorkspaceAiDrawerController(props);
  const {
    access,
    actionModes,
    activateMode,
    activeAttached,
    activeConnectors,
    activeMode,
    activeModeOption,
    activePage,
    activePageId,
    activeThread,
    agentAccess,
    agentName,
    approvalMode,
    attachedPageIds,
    branchIndex,
    busy,
    canReadPage,
    capability,
    className,
    contextPages,
    copy,
    copyText,
    createPageFromReply,
    creatingPageId,
    decideMemoryProposal,
    editingMessageId,
    editor,
    embedded,
    emptyDescription,
    entityLabel,
    ephemeral,
    hero,
    hideActivePageChip,
    insertBlocks,
    insertText,
    jumpToCitation,
    jumpToCite,
    layoutMode,
    markdownEditor,
    memories,
    messages,
    onCreatePage,
    onInsertText,
    onOpenPage,
    onSearchOpenChange,
    open,
    openShortcut,
    openView,
    promptEditorRef,
    rerun,
    resolvePending,
    resolveToolProposal,
    retry,
    searchOpen,
    searchShortcut,
    selectBranch,
    send,
    setEditingMessageId,
    setIncognito,
    setOpen,
    slots,
    starterPrompts: customStarterPrompts,
    threadRef,
    toolDecision,
    view,
  } = drawer;

  const [launcherHovered, setLauncherHovered] = React.useState(false);
  const threadContentRef = React.useRef<HTMLDivElement>(null);

  useChatResizeScrollPin({
    active: busy,
    containerRef: threadRef,
    contentRef: threadContentRef,
    reversed: false,
  });
  const formatShortcut = useFormatShortcut();
  const launcherShortcut =
    !embedded && openShortcut !== false
      ? formatShortcut(openShortcut)
      : undefined;

  const hasTargetPage = Boolean(
    (activePage && activeAttached) || attachedPageIds.length > 0
  );
  const modeCopy = getModeCopy(entityLabel, { hasTargetPage });
  const editOutcomeDescription = hideActivePageChip
    ? approvalMode === 'always-ask'
      ? 'You confirm every edit before it is applied.'
      : approvalMode === 'auto'
        ? 'Allowed edits apply directly.'
        : 'Edits appear as suggestions you can accept or reject.'
    : capability.label === 'No access'
      ? `AI cannot access this ${entityLabel}.`
      : capability.label === 'Read-only'
        ? `AI can answer questions without editing this ${entityLabel}.`
        : approvalMode === 'always-ask'
          ? 'You confirm every edit before it is applied.'
          : capability.label === 'Direct edit'
            ? `Allowed edits apply directly to this ${entityLabel}.`
            : 'Edits appear as suggestions you can accept or reject.';

  const search = (
    <WorkspaceSearchOrAsk
      activePageId={activePageId}
      canReadPage={canReadPage}
      entityLabel={entityLabel}
      onAsk={(query, matchedPageIds) => {
        setOpen(true);
        openView('chat');
        void send(query, { pageIds: matchedPageIds });
      }}
      onOpenChange={onSearchOpenChange}
      onOpenPage={onOpenPage}
      open={searchOpen}
      pages={contextPages}
      resolvePageAgentAccess={agentAccess}
      shortcut={searchShortcut}
      spaceId={access.spaceId}
    />
  );

  if (!open) {
    return (
      <>
        {search}
        {!embedded && (
          <button
            aria-keyshortcuts={launcherShortcut?.ariaKeyShortcuts}
            aria-label={agentName}
            className="group/launcher extend-touch-target absolute end-5 bottom-[max(1.25rem,env(safe-area-inset-bottom))] z-20 inline-flex h-10 cursor-pointer items-center gap-2 rounded-full border border-border/80 bg-popover/95 px-3.5 text-[13px] font-medium tracking-[-0.01em] text-popover-foreground shadow-[0_2px_6px_-1px_rgb(0_0_0/0.06),0_8px_20px_-4px_rgb(0_0_0/0.08)] ring-1 ring-black/[0.03] backdrop-blur-md transition-[color,background-color,border-color,box-shadow,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] outline-none select-none hover:border-foreground/20 hover:bg-popover hover:shadow-[0_4px_12px_-2px_rgb(0_0_0/0.08),0_12px_28px_-6px_rgb(0_0_0/0.12)] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 active:scale-[0.97] motion-reduce:transition-none max-sm:end-4 max-sm:bottom-[max(1rem,env(safe-area-inset-bottom))] max-sm:size-11 max-sm:justify-center max-sm:gap-0 max-sm:p-0 dark:border-white/[0.12] dark:shadow-[0_2px_8px_rgb(0_0_0/0.4),0_10px_24px_-4px_rgb(0_0_0/0.55)] dark:ring-white/[0.04] dark:hover:border-white/20 dark:hover:bg-popover dark:hover:shadow-[0_4px_14px_rgb(0_0_0/0.5),0_14px_30px_-6px_rgb(0_0_0/0.65)]"
            data-workspace-ai-launcher=""
            onBlur={() => setLauncherHovered(false)}
            onClick={() => {
              setLauncherHovered(false);
              setOpen(true);
            }}
            onFocus={() => setLauncherHovered(true)}
            onMouseEnter={() => setLauncherHovered(true)}
            onMouseLeave={() => setLauncherHovered(false)}
            title={
              launcherShortcut
                ? `${agentName} (${launcherShortcut.label})`
                : agentName
            }
            type="button"
          >
            <PlateAiIcon
              blink
              className="size-4 shrink-0 text-foreground max-sm:size-[18px]"
              state={busy ? 'thinking' : launcherHovered ? 'listening' : 'idle'}
            />
            <span className="text-foreground/90 transition-colors duration-150 group-hover/launcher:text-foreground max-sm:sr-only">
              {agentName}
            </span>
            {launcherShortcut && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute end-0 bottom-[calc(100%+8px)] hidden items-center gap-1 rounded-md bg-foreground px-2 py-1 text-[11px] leading-none font-medium whitespace-nowrap text-background opacity-0 shadow-sm transition-opacity duration-150 ease-out group-focus-visible/launcher:opacity-100 motion-reduce:transition-none sm:inline-flex [@media(hover:hover)]:group-hover/launcher:opacity-100"
              >
                <kbd className="font-sans font-normal">
                  {launcherShortcut.label}
                </kbd>
              </span>
            )}
          </button>
        )}
      </>
    );
  }

  const starterPrompts: readonly StarterPrompt[] =
    activeMode && activeModeOption
      ? modeCopy[activeMode].starters.map((label) => ({
          icon: activeModeOption.icon,
          label,
        }))
      : customStarterPrompts
        ? customStarterPrompts
        : hideActivePageChip
          ? getWorkspaceStarterPrompts(entityLabel)
          : getStarterPrompts(entityLabel);

  const modeBar =
    actionModes.length > 0 ? (
      <div
        aria-label="Modes"
        className={cn(
          'flex min-w-0 flex-wrap gap-1.5',
          hero && 'justify-center'
        )}
        data-slot="workspace-ai-modes"
        role="toolbar"
      >
        {actionModes.map((mode) => (
          <button
            aria-pressed={
              mode.value === 'connections'
                ? undefined
                : mode.value === activeMode
            }
            className="inline-flex h-10 min-h-10 shrink-0 items-center gap-1.5 rounded-full border border-border/80 bg-background px-3 text-xs font-medium text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-foreground/20 aria-pressed:bg-muted aria-pressed:text-foreground md:h-7 md:min-h-0 md:px-2.5 pointer-coarse:h-10 pointer-coarse:min-h-10 pointer-coarse:px-3 [&_svg]:size-3.5 [&_svg]:shrink-0"
            data-workspace-ai-mode={mode.value}
            key={mode.value}
            onClick={() => activateMode(mode.value, true)}
            title={mode.description}
            type="button"
          >
            {mode.icon}
            {mode.label}
            {mode.value === 'connections' && activeConnectors.length > 0 && (
              <span
                className="rounded-full bg-muted px-1.5 text-xs leading-4 text-foreground tabular-nums"
                data-workspace-ai-connections-count={activeConnectors.length}
              >
                {activeConnectors.length}
              </span>
            )}
          </button>
        ))}
      </div>
    ) : null;

  const starters = starterPrompts.map((starter) => (
    <button
      className={cn(
        'flex min-h-10 items-center md:min-h-0 pointer-coarse:min-h-10 [&_svg]:shrink-0 [&_svg]:text-muted-foreground',
        hero
          ? 'h-10 gap-1.5 rounded-full border border-border/80 bg-background px-3 text-xs font-medium text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring md:h-7 md:px-2.5 pointer-coarse:h-10 pointer-coarse:px-3 [&_svg]:size-3.5'
          : 'gap-2 rounded-md px-2 py-2 text-start text-sm text-foreground/90 hover:bg-muted md:py-1.5 [&_svg]:size-4'
      )}
      data-workspace-ai-starter={starter.label}
      disabled={busy}
      key={starter.label}
      onClick={() => {
        if (starter.view) openView(starter.view);
        else void send(starter.label);
      }}
      type="button"
    >
      {starter.icon}
      {starter.label}
    </button>
  ));

  return (
    <aside
      aria-label={agentName}
      className={cn(
        'flex min-w-0 flex-col bg-background',
        embedded
          ? 'h-full w-full border-0'
          : 'w-full shrink-0 border-s md:w-[22rem]',
        className
      )}
      data-state={busy ? 'busy' : 'idle'}
      data-workspace-ai-drawer=""
      data-workspace-ai-current-view={view}
    >
      {search}
      <WorkspaceAiHeader drawer={drawer} />
      <WorkspaceAiToolsViews drawer={drawer} />
      {view === 'chat' && (
        <>
          {ephemeral && (
            <div
              className="flex min-w-0 shrink-0 items-center gap-2 border-b border-border/60 bg-muted/40 py-1 ps-3 pe-1.5 text-xs text-muted-foreground"
              data-workspace-ai-incognito-banner=""
              role="status"
            >
              <EyeOffIcon className="size-3.5 shrink-0" />
              <span className="min-w-0 flex-1">
                Incognito chat — turns aren't saved to history or memory.
              </span>
              <Button
                className="extend-touch-target h-6 shrink-0 px-2 text-xs"
                data-workspace-ai-incognito-exit=""
                onClick={() => setIncognito(false)}
                size="xs"
                variant="ghost"
              >
                Exit
              </Button>
            </div>
          )}
          {activeThread && activeThread.branches.length > 1 && (
            <div
              className="flex min-w-0 shrink-0 items-center gap-1 border-b border-border/60 py-1 ps-3 pe-1.5 text-xs text-muted-foreground"
              data-workspace-ai-branch-switcher=""
            >
              <GitForkIcon className="size-3.5 shrink-0" />
              <span className="min-w-0 flex-1 truncate">
                {activeThread.branches[branchIndex]?.label ?? 'Branch'}
              </span>
              <Button
                aria-label="Previous branch"
                className="extend-touch-target size-6 text-muted-foreground"
                data-workspace-ai-branch-prev=""
                disabled={busy || branchIndex <= 0}
                onClick={() => {
                  const previous = activeThread.branches[branchIndex - 1];

                  if (previous) selectBranch(previous.id);
                }}
                size="icon-sm"
                variant="ghost"
              >
                <ChevronLeftIcon />
              </Button>
              <span
                className="shrink-0 tabular-nums"
                data-workspace-ai-branch-position=""
              >
                {branchIndex + 1} / {activeThread.branches.length}
              </span>
              <Button
                aria-label="Next branch"
                className="extend-touch-target size-6 text-muted-foreground"
                data-workspace-ai-branch-next=""
                disabled={
                  busy || branchIndex >= activeThread.branches.length - 1
                }
                onClick={() => {
                  const next = activeThread.branches[branchIndex + 1];

                  if (next) selectBranch(next.id);
                }}
                size="icon-sm"
                variant="ghost"
              >
                <ChevronRightIcon />
              </Button>
            </div>
          )}
          <div
            className={cn(
              'flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto overscroll-contain px-3 py-4',
              layoutMode === 'fullscreen' && 'mx-auto w-full max-w-3xl'
            )}
            data-workspace-ai-thread=""
            ref={threadRef}
          >
            <div
              className="flex min-h-full min-w-0 flex-col gap-5"
              ref={threadContentRef}
            >
              {messages.length === 0 ? (
                <div
                  className={cn(
                    'mt-auto flex flex-col gap-3',
                    hero && 'items-center gap-4 pb-2 text-center'
                  )}
                  data-slot="workspace-ai-empty"
                  data-state={hero ? 'hero' : 'docked'}
                >
                  <PlateAiIcon
                    blink
                    className={cn(
                      'text-foreground',
                      hero ? 'size-9' : 'size-7'
                    )}
                  />
                  <div className="flex flex-col gap-1">
                    <p
                      className={cn(
                        'font-semibold',
                        hero ? 'text-2xl tracking-tight' : 'text-base'
                      )}
                    >
                      {activeMode
                        ? modeCopy[activeMode].title
                        : hideActivePageChip
                          ? 'Ask your workspace'
                          : 'What would you like to work on?'}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {activeModeOption
                        ? `${activeModeOption.description}.`
                        : (emptyDescription ??
                          `Ask about ${
                            hideActivePageChip
                              ? 'your workspace'
                              : (activePage?.title ?? `this ${entityLabel}`)
                          }, or ask for an edit. ${editOutcomeDescription}`)}
                    </p>
                  </div>
                  {!hero && modeBar}
                  {!hero && (
                    <div className="-mx-2 flex flex-col">{starters}</div>
                  )}
                </div>
              ) : (
                messages.map((message, index) =>
                  message.role === 'user' ? (
                    <div
                      className={cn(
                        'group/user relative flex min-w-0 flex-col items-end gap-1 self-end pointer-fine:mb-2',
                        editingMessageId === message.id ? 'w-full' : 'ms-10'
                      )}
                      data-workspace-ai-message="user"
                      key={message.id}
                    >
                      {editingMessageId === message.id ? (
                        <UserPromptEditor
                          defaultValue={stripPromptTokens(message.text)}
                          onCancel={() => setEditingMessageId(null)}
                          onSubmit={(text) => rerun(index, text)}
                        />
                      ) : (
                        <div className="max-w-full rounded-2xl bg-muted px-3.5 py-2 text-sm break-words text-foreground">
                          <PromptMessageContent
                            onJumpToCite={jumpToCite}
                            renderText={(segment, partIndex) => {
                              const blocks = parseUserPromptBlocks(segment);
                              if (
                                blocks.length === 1 &&
                                blocks[0]?.kind === 'text'
                              ) {
                                return blocks[0].text;
                              }
                              return blocks.map((block, blockIndex) =>
                                block.kind === 'quote' ? (
                                  <blockquote
                                    className="my-1 border-s-2 border-border/80 ps-2.5 text-xs whitespace-pre-wrap text-muted-foreground first:mt-0 last:mb-0"
                                    data-workspace-ai-quote=""
                                    key={`${partIndex}:q:${blockIndex}`}
                                  >
                                    {block.text}
                                  </blockquote>
                                ) : (
                                  <span
                                    className="block whitespace-pre-wrap"
                                    key={`${partIndex}:t:${blockIndex}`}
                                  >
                                    {block.text}
                                  </span>
                                )
                              );
                            }}
                            text={message.text}
                          />
                        </div>
                      )}
                      {message.attachments.length > 0 && (
                        <div className="flex max-w-full flex-wrap justify-end gap-1">
                          {message.attachments.map((attachment) => (
                            <PageChip
                              icon={
                                <PaperclipIcon className="size-3 shrink-0 text-muted-foreground" />
                              }
                              key={attachment.id}
                              truncate={false}
                            >
                              <MiddleTruncate>{attachment.name}</MiddleTruncate>
                            </PageChip>
                          ))}
                        </div>
                      )}
                      {editingMessageId !== message.id && (
                        <div
                          className="-me-1.5 flex items-center gap-0.5 opacity-0 transition-opacity group-focus-within/user:opacity-100 group-hover/user:opacity-100 pointer-fine:pointer-events-none pointer-fine:absolute pointer-fine:end-0 pointer-fine:top-full pointer-fine:z-10 pointer-fine:pt-0.5 pointer-fine:group-focus-within/user:pointer-events-auto pointer-fine:group-hover/user:pointer-events-auto [@media(pointer:coarse)]:opacity-100"
                          data-workspace-ai-user-actions=""
                        >
                          <Button
                            className="text-muted-foreground"
                            data-workspace-ai-user-copy=""
                            onClick={() =>
                              void copyText(
                                message.id,
                                stripPromptTokens(message.text)
                              )
                            }
                            size="xs"
                            variant="ghost"
                          >
                            {copy?.id === message.id && copy.ok ? (
                              <CheckIcon />
                            ) : (
                              <CopyIcon />
                            )}
                            {copy?.id === message.id
                              ? copy.ok
                                ? 'Copied'
                                : 'Copy failed'
                              : 'Copy'}
                          </Button>
                          <Button
                            className="text-muted-foreground"
                            data-workspace-ai-edit-prompt=""
                            disabled={busy}
                            onClick={() => setEditingMessageId(message.id)}
                            size="xs"
                            variant="ghost"
                          >
                            <PencilIcon />
                            Edit prompt
                          </Button>
                        </div>
                      )}
                    </div>
                  ) : (
                    <AssistantMessage
                      activePageId={activePageId}
                      agentId={access.agentId}
                      busy={busy}
                      copy={copy}
                      creatingPage={creatingPageId === message.id}
                      editor={editor}
                      entityLabel={entityLabel}
                      isLatestAppliedForPage={
                        message.outcome.kind === 'applied' &&
                        [...messages]
                          .reverse()
                          .find(
                            (item) =>
                              item.role === 'ai' &&
                              item.outcome.kind === 'applied' &&
                              (item.outcome.pageId ?? activePageId) ===
                                activePageId
                          )?.id === message.id
                      }
                      key={message.id}
                      markdownEditor={markdownEditor}
                      memories={memories}
                      message={message}
                      onCitationJump={jumpToCitation}
                      onCopy={() => void copyText(message.id, message.text)}
                      onCreatePage={
                        onCreatePage
                          ? (title?: string) => {
                              const prompt = messages
                                .slice(0, index)
                                .reverse()
                                .find((item) => item.role === 'user')?.text;

                              void createPageFromReply(
                                message,
                                title ??
                                  replyTitle(
                                    message.text,
                                    prompt && stripPromptTokens(prompt)
                                  )
                              );
                            }
                          : undefined
                      }
                      onInsert={
                        onInsertText || editor
                          ? () => insertText(message.text)
                          : undefined
                      }
                      onInsertBlocks={
                        editor && !hideActivePageChip ? insertBlocks : undefined
                      }
                      onManageMemory={() => openView('memory')}
                      onMemoryAction={decideMemoryProposal}
                      onOpenPage={onOpenPage}
                      onResolve={(pending, approve) =>
                        activeThread &&
                        resolvePending(
                          activeThread.id,
                          activeThread.activeBranchId,
                          message.id,
                          pending,
                          approve
                        )
                      }
                      onResolveTool={(proposal, decision) =>
                        void resolveToolProposal(message.id, proposal, decision)
                      }
                      onRetry={
                        message.status !== 'streaming' &&
                        messages
                          .slice(0, index)
                          .some((item) => item.role === 'user')
                          ? () => retry(index)
                          : undefined
                      }
                      renderDeckPresenter={slots?.renderDeckPresenter}
                      toolDenied={(toolName) =>
                        toolDecision(toolName) === 'deny'
                      }
                    />
                  )
                )
              )}
            </div>
          </div>

          <PromptCiteSelectionPopover
            containerRef={threadRef}
            onCite={(cite, sourceAnchor) =>
              promptEditorRef.current?.cite(cite, { sourceAnchor })
            }
          />
          <WorkspaceAiComposer
            drawer={drawer}
            modeBar={modeBar}
            starters={starters}
          />
        </>
      )}
    </aside>
  );
}
