'use client';

import { cn } from 'cn';
import {
  ArrowUpIcon,
  ArrowUpRightIcon,
  CheckIcon,
  GitBranchIcon,
  LockIcon,
  QuoteIcon,
  RotateCcwIcon,
  ShieldCheckIcon,
  SquareIcon,
  TriangleAlertIcon,
  XIcon,
  ZapIcon,
} from 'lucide-react';
import {
  type AgentPermissionTier,
  type ArtifactReviewComment,
  formatReviewCommentChip,
  humanizeArtifactBlockIds,
  permissionTierRank,
} from 'platejs/agent/artifacts';
import { isComposingKeyEvent } from 'platejs/dom';
import { type Editor, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/registry/components/editor/popover';

import {
  AgentChatComposerCard,
  AgentChatMessageList,
  AgentChatMessageRow,
} from './agent-chat-thread';
import { AgentChatHeader } from './agent-workspace-shell';
import {
  type AgentPanelMode,
  type AgentWorkspaceActiveContext,
  type AgentWorkspaceApi,
  type AgentWorkspaceMessage,
  type AgentWorkspaceSlot,
  type AgentWorkspaceStarterPrompt,
  type AgentWorkspaceTurn,
  EMPTY_THREAD_HINT,
  renderSlot,
  TIER_HINT,
  TIER_LABEL,
  TIERS,
  truncateText,
} from './agent-workspace-types';
import {
  AGENT_COMPOSER_CHIP,
  AGENT_COMPOSER_SUBMIT_BUTTON,
  ARTIFACT_MENU_ITEM,
} from './artifact-chrome-tokens';
import { ArtifactVersionPills } from './artifact-ux';
import {
  useWorkspaceDerived,
  useWorkspaceHost,
  useWorkspaceState,
  useWorkspaceStore,
} from './artifact-workspace-store';
import { PlateAiIcon } from './plate-ai-icon';
import {
  STREAMING_MARKDOWN_PLUGINS,
  StreamingMarkdown,
} from './streaming-markdown';

const renderTierIcon = (tier: AgentPermissionTier, className: string) => {
  if (tier === 'auto') return <ZapIcon className={className} />;
  if (tier === 'supervised') return <ShieldCheckIcon className={className} />;
  return <GitBranchIcon className={className} />;
};

const WORKSPACE_MARKDOWN_CLASSNAME =
  'text-sm leading-6 [&_[data-editor-node=element]:first-child]:mt-0 [&_[data-editor-node=element]:first-child]:pt-0 [&_[data-editor-node=element]:last-child]:mb-0 [&_[data-editor-node=element]:last-child]:pb-0 [&_[data-slot=editor-content]]:p-0 [&_code]:mx-0 [&_code]:box-decoration-clone [&_code]:px-[0.3em] [&_code]:py-[0.05em] [&_code]:text-[0.85em] [&_h1]:mt-2 [&_h1]:text-base [&_h1]:font-semibold [&_h2]:mt-2 [&_h2]:text-sm [&_h2]:font-semibold [&_h3]:mt-1.5 [&_h3]:text-sm [&_h3]:font-semibold [&_strong]:font-semibold';

function AgentChatEmptyState({
  contextIcon,
  contextLabel,
  disabled,
  heading,
  hint,
  onSelectStarter,
  starterPrompts,
}: Readonly<{
  contextIcon: React.ReactNode;
  contextLabel?: string;
  disabled: boolean;
  heading: string;
  hint: string;
  onSelectStarter: (
    prompt: string,
    blockId?: string,
    artifactId?: string,
    label?: string
  ) => void;
  starterPrompts?: readonly AgentWorkspaceStarterPrompt[];
}>) {
  return (
    <div
      className="mx-auto flex w-full max-w-sm flex-col items-center gap-3 px-2 py-6 text-center"
      data-slot="agent-empty-thread"
    >
      <PlateAiIcon blink className="size-7 text-foreground" />
      {contextLabel ? (
        <span
          className="inline-flex max-w-full min-w-0 items-center gap-1.5 text-xs font-medium text-muted-foreground"
          data-slot="agent-empty-context-chip"
          title={contextLabel}
        >
          <span className="grid size-3.5 shrink-0 place-items-center text-muted-foreground [&_svg]:size-3.5">
            {contextIcon}
          </span>
          <span className="truncate">{contextLabel}</span>
        </span>
      ) : null}
      <div className="flex flex-col items-center gap-1">
        <p className="text-sm font-medium tracking-tight text-balance text-foreground">
          {heading}
        </p>
        <p className="max-w-xs text-xs leading-relaxed text-pretty text-muted-foreground">
          {hint}
        </p>
      </div>
      {starterPrompts && starterPrompts.length > 0 ? (
        <div
          className="flex flex-wrap items-center justify-center gap-2 pt-1"
          data-slot="agent-starter-prompts"
        >
          {starterPrompts.map((item) => (
            <Button
              key={item.label}
              className={cn(
                AGENT_COMPOSER_CHIP,
                'bg-background shadow-2xs hover:bg-accent'
              )}
              disabled={disabled}
              onClick={() =>
                onSelectStarter(
                  item.prompt,
                  item.blockId,
                  item.artifactId,
                  item.label
                )
              }
              size="sm"
              title={item.prompt}
              type="button"
              variant="outline"
            >
              {item.label}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function TierPicker() {
  const store = useWorkspaceStore();
  const { cap } = useWorkspaceHost();
  const { tier } = useWorkspaceDerived();
  const [open, setOpen] = React.useState(false);
  const capped = permissionTierRank(cap) < permissionTierRank('auto');

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger
        aria-label={`Agent permission: ${TIER_LABEL[tier]}`}
        className="h-7 min-w-0 gap-1 rounded-full px-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
        data-capped={capped || undefined}
        data-tier={tier}
        render={
          <Button data-slot="artifact-tier-trigger" size="sm" variant="ghost" />
        }
      >
        {renderTierIcon(tier, 'size-3.5 shrink-0')}
        <span className="truncate">{TIER_LABEL[tier]}</span>
        {capped ? (
          <LockIcon aria-hidden className="size-2.5 shrink-0 opacity-70" />
        ) : null}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 gap-0 p-1.5" side="top">
        <div
          aria-label="Agent permission"
          className="flex flex-col gap-0.5"
          data-slot="agent-permission-tier"
          role="radiogroup"
        >
          {TIERS.map((option) => {
            const locked = permissionTierRank(option) > permissionTierRank(cap);
            const checked = option === tier;

            return (
              <button
                key={option}
                aria-checked={checked}
                aria-disabled={locked || undefined}
                aria-label={TIER_LABEL[option]}
                className={cn(
                  ARTIFACT_MENU_ITEM,
                  'items-start',
                  checked && 'bg-muted'
                )}
                data-locked={locked || undefined}
                onClick={() => {
                  store.requestTier(option);
                  setOpen(false);
                }}
                role="radio"
                type="button"
              >
                {renderTierIcon(
                  option,
                  cn(
                    'mt-0.5 size-4 shrink-0',
                    locked
                      ? 'text-muted-foreground/60'
                      : 'text-muted-foreground'
                  )
                )}
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className={cn(locked && 'text-muted-foreground')}>
                    {TIER_LABEL[option]}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {locked ? 'Locked by workspace policy' : TIER_HINT[option]}
                  </span>
                </span>
                {checked ? (
                  <CheckIcon className="mt-0.5 size-3.5 shrink-0" />
                ) : locked ? (
                  <LockIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                ) : null}
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function CommentChip({
  comment,
  onRemove,
}: Readonly<{
  comment: ArtifactReviewComment;
  onRemove?: () => void;
}>) {
  const chip = formatReviewCommentChip(comment);

  return (
    <span
      className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-lg border bg-muted/40 py-1 ps-2 pe-1 text-xs"
      data-ref={chip.ref}
      data-slot="agent-comment-chip"
      title={comment.quote}
    >
      <QuoteIcon className="size-3 shrink-0 text-muted-foreground" />
      {comment.lineStart === undefined ? null : (
        <span className="shrink-0 font-mono text-xs text-muted-foreground">
          L{comment.lineStart}
        </span>
      )}
      <span className="min-w-0 truncate">
        {truncateText(comment.body || comment.quote.trim(), 24)}
      </span>
      {onRemove ? (
        <button
          aria-label="Remove quote"
          className="flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
          onClick={onRemove}
          type="button"
        >
          <XIcon className="size-3" />
        </button>
      ) : null}
    </span>
  );
}

function TurnStatus({
  active,
  onOpen,
  onRetry,
  onReview,
  title,
  turn,
}: Readonly<{
  active: boolean;
  onOpen: () => void;
  onRetry?: () => void;
  onReview: () => void;
  title: string;
  turn: AgentWorkspaceTurn;
}>) {
  const row =
    'flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground';

  if (turn.status === 'streaming') {
    return (
      <div className={row} role="status">
        <span className="size-1.5 animate-pulse rounded-full bg-emerald-500" />
        Streaming into {title}
        <span className="tabular-nums">
          {turn.totalWords > 0
            ? `${turn.words}/${turn.totalWords} words`
            : `${turn.words} ${turn.words === 1 ? 'word' : 'words'}`}
        </span>
      </div>
    );
  }

  if (turn.status === 'failed') {
    return (
      <div className={row} data-slot="agent-turn-failed" role="status">
        <TriangleAlertIcon className="size-3.5 shrink-0 text-destructive" />
        Turn failed
        {onRetry ? (
          <Button
            className="h-7 gap-1 px-2 text-xs"
            onClick={onRetry}
            size="sm"
            type="button"
            variant="outline"
          >
            <RotateCcwIcon className="size-3.5" />
            Retry
          </Button>
        ) : null}
      </div>
    );
  }

  if (turn.status === 'approval') {
    const changeCount = Math.max(1, turn.changeIds?.length ?? 1);
    const label = active
      ? changeCount === 1
        ? '1 change to review'
        : `${changeCount} changes to review`
      : `Open ${title} to review`;

    return (
      <div className={row} data-slot="agent-turn-review-link">
        <Button
          className="h-7 gap-1.5 px-2.5 text-xs font-medium text-foreground"
          onClick={active ? onReview : onOpen}
          size="sm"
          type="button"
          variant="outline"
        >
          <GitBranchIcon className="size-3.5 shrink-0 text-muted-foreground" />
          {label}
          <ArrowUpRightIcon className="size-3 shrink-0 text-muted-foreground" />
        </Button>
      </div>
    );
  }

  if (turn.status === 'review') {
    return (
      <div className={row}>
        <GitBranchIcon className="size-3.5 shrink-0" />
        Tracked changes in {title}. Accept or reject each hunk there.
      </div>
    );
  }

  if (turn.status === 'stopped') {
    return (
      <div className={row}>
        <SquareIcon className="size-3 shrink-0" />
        Partial suggestions stay in {title} for review.
      </div>
    );
  }

  if (turn.status === 'rewound') {
    return (
      <div className={row}>
        <RotateCcwIcon className="size-3.5 shrink-0" />
        Rewound.
      </div>
    );
  }

  return (
    <div className={row}>
      {turn.status === 'rejected' ? (
        <XIcon className="size-3.5 shrink-0" />
      ) : (
        <CheckIcon className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
      )}
      {turn.status === 'applied' ? `Applied directly to ${title}.` : null}
      {turn.status === 'approved' ? 'Approved.' : null}
      {turn.status === 'rejected' ? 'Rejected.' : null}
    </div>
  );
}

function WorkspaceMessage({
  actions,
  body,
  chatOnly = false,
  markdownEditor,
  message,
  onOpen,
  onRetry,
  onReview,
}: Readonly<{
  actions?: React.ReactNode;
  body?: React.ReactNode;
  chatOnly?: boolean;
  markdownEditor: Editor;
  message: AgentWorkspaceMessage;
  onOpen: (artifactId: string) => void;
  onRetry?: () => void;
  onReview: (artifactId: string) => void;
}>) {
  const store = useWorkspaceStore();
  const state = useWorkspaceState();
  const {
    activeDoc,
    activeModality,
    activePreview,
    proposedCheckpointIds,
    rejectedCheckpointIds,
    titles,
  } = useWorkspaceDerived();
  if (message.role === 'event') {
    return <AgentChatMessageRow kind="event" text={message.text} />;
  }

  if (message.role === 'user') {
    return (
      <AgentChatMessageRow
        beforeBody={message.comments?.map((comment) => (
          <CommentChip key={comment.id} comment={comment} />
        ))}
        body={message.text ? body : undefined}
        kind="user"
        text={message.text}
      />
    );
  }

  const { turn } = message;
  const { checkpoints } = state.history;
  const checkpoint = message.checkpointId
    ? checkpoints.find((item) => item.id === message.checkpointId)
    : undefined;
  const liveCheckpointId = turn
    ? [...checkpoints]
        .reverse()
        .find(
          (item) =>
            item.artifactId === turn.artifactId &&
            !proposedCheckpointIds.has(item.id) &&
            !rejectedCheckpointIds.has(item.id)
        )?.id
    : undefined;

  return (
    <AgentChatMessageRow
      actions={actions}
      body={
        body ?? (
          <StreamingMarkdown
            citeKind="assistant"
            citeSource={message.id}
            className="min-w-0 space-y-2"
            dataSlot="agent-workspace-markdown"
            editor={markdownEditor}
            editorClassName={WORKSPACE_MARKDOWN_CLASSNAME}
            markdown={message.text}
            streaming={turn?.status === 'streaming'}
          />
        )
      }
      footer={
        turn || checkpoint ? (
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            {turn ? (
              <TurnStatus
                active={
                  !activeModality &&
                  !chatOnly &&
                  Boolean(state.activeEditor) &&
                  turn.artifactId === (activeDoc?.id ?? '')
                }
                onOpen={() => onOpen(turn.artifactId)}
                onRetry={onRetry}
                onReview={() => onReview(turn.artifactId)}
                title={titles[turn.artifactId] ?? 'the artifact'}
                turn={turn}
              />
            ) : null}
            {checkpoint ? (
              <ArtifactVersionPills
                liveId={liveCheckpointId ?? ''}
                onSelect={store.previewVersion}
                onToggleBookmark={store.toggleBookmark}
                previewId={activePreview?.checkpointId ?? null}
                proposedIds={proposedCheckpointIds}
                versions={[checkpoint]}
              />
            ) : null}
          </div>
        ) : null
      }
      kind="agent"
      state={turn?.status}
    />
  );
}

/**
 * Self-contained chat rail for `AgentArtifactWorkspace`. Reads workspace state
 * directly from `ArtifactWorkspaceStore` instead of 40-prop drilling.
 */
export function AgentWorkspaceChatPane({
  api,
  canSend,
  chatExtras,
  chatOnly = false,
  composerControls,
  composerRef,
  composerTools,
  composerTop,
  context,
  contextIcon,
  emptyHeading,
  emptyStarterPrompts,
  fallbackTargetLabel,
  inlineCard,
  messagesContainerRef,
  onClosePanel,
  onOpenArtifact,
  onRetryTurn,
  onReviewTurn,
  onSelectStarter,
  onSend,
  onStopTurn,
  panelMode,
  renderComposerInput,
  renderMessageActions,
  renderMessageBody,
  showThreadTitle = false,
  starterPrompts,
  submitLabel,
  threadTitle,
}: Readonly<{
  api: AgentWorkspaceApi;
  canSend: boolean;
  chatExtras?: AgentWorkspaceSlot;
  chatOnly?: boolean;
  composerControls?: AgentWorkspaceSlot;
  composerRef: React.RefObject<HTMLDivElement | null>;
  composerTools?: AgentWorkspaceSlot;
  composerTop?: AgentWorkspaceSlot;
  context: AgentWorkspaceActiveContext;
  contextIcon: React.ReactNode;
  emptyHeading: string;
  emptyStarterPrompts?: readonly AgentWorkspaceStarterPrompt[];
  fallbackTargetLabel: string;
  inlineCard?: React.ReactNode;
  messagesContainerRef?: React.RefObject<HTMLDivElement | null>;
  onClosePanel?: () => void;
  onOpenArtifact: (artifactId: string) => void;
  onRetryTurn: (message: AgentWorkspaceMessage) => (() => void) | undefined;
  onReviewTurn: (artifactId: string) => void;
  onSelectStarter: (
    prompt: string,
    blockId?: string,
    artifactId?: string,
    label?: string
  ) => void;
  onSend: () => void;
  onStopTurn: () => void;
  panelMode: AgentPanelMode;
  renderComposerInput?: (api: AgentWorkspaceApi) => React.ReactNode;
  renderMessageActions?: (message: AgentWorkspaceMessage) => React.ReactNode;
  renderMessageBody?: (message: AgentWorkspaceMessage) => React.ReactNode;
  showThreadTitle?: boolean;
  starterPrompts?: readonly AgentWorkspaceStarterPrompt[];
  submitLabel: string;
  threadTitle?: string;
}>) {
  const store = useWorkspaceStore();
  const state = useWorkspaceState();
  const { streaming, tier } = useWorkspaceDerived();
  const markdownEditor = useCreateEditor({
    plugins: STREAMING_MARKDOWN_PLUGINS,
  });

  const layout = chatOnly ? 'split' : state.layout;
  const centered = layout === 'inline' || panelMode === 'fullscreen';
  const isEmptyThread =
    state.messages.length === 0 && !streaming && layout !== 'inline';

  const sendButton = !streaming ? (
    <Button
      key="submit"
      aria-label={submitLabel}
      className={AGENT_COMPOSER_SUBMIT_BUTTON}
      data-slot="agent-composer-submit"
      disabled={!canSend}
      size="icon"
      title={submitLabel}
      type="submit"
    >
      <ArrowUpIcon className="size-4" />
    </Button>
  ) : canSend ? (
    <>
      <Button
        key="stop"
        aria-label="Stop response"
        className={AGENT_COMPOSER_SUBMIT_BUTTON}
        data-slot="agent-composer-stop"
        onClick={onStopTurn}
        size="icon"
        title="Stop response"
        type="button"
        variant="outline"
      >
        <SquareIcon className="size-3 fill-current" />
      </Button>
      <Button
        key="queue"
        aria-label="Queue follow-up"
        className={AGENT_COMPOSER_SUBMIT_BUTTON}
        data-slot="agent-composer-queue"
        size="icon"
        title="Enter to queue · Cmd+Enter to steer"
        type="submit"
      >
        <ArrowUpIcon className="size-4" />
      </Button>
    </>
  ) : (
    <Button
      key="stop"
      aria-label="Stop response"
      className={AGENT_COMPOSER_SUBMIT_BUTTON}
      data-slot="agent-composer-stop"
      onClick={onStopTurn}
      size="icon"
      title="Stop response"
      type="button"
      variant="outline"
    >
      <SquareIcon className="size-3 fill-current" />
    </Button>
  );

  return (
    <>
      {layout === 'split' ? (
        <AgentChatHeader
          context={context}
          icon={contextIcon}
          mode={panelMode}
          onClose={onClosePanel}
          onModeChange={store.changePanelMode}
          showThreadTitle={showThreadTitle}
          threadTitle={threadTitle}
        />
      ) : null}

      <AgentChatMessageList
        ref={messagesContainerRef}
        centered={centered}
        className={
          layout === 'split' && panelMode === 'sidebar'
            ? 'max-h-72 md:max-h-none'
            : undefined
        }
        contentClassName={isEmptyThread ? 'mt-auto' : undefined}
        streaming={streaming}
      >
        {isEmptyThread ? (
          <AgentChatEmptyState
            contextIcon={contextIcon}
            contextLabel={
              panelMode === 'fullscreen' ? context.label : undefined
            }
            disabled={streaming}
            heading={emptyHeading}
            hint={EMPTY_THREAD_HINT[tier]}
            onSelectStarter={onSelectStarter}
            starterPrompts={emptyStarterPrompts}
          />
        ) : (
          state.messages.map((message) => {
            const displayMessage =
              message.role === 'agent'
                ? {
                    ...message,
                    text: humanizeArtifactBlockIds(
                      message.text,
                      state.targetLabels,
                      fallbackTargetLabel
                    ),
                  }
                : message;

            return (
              <WorkspaceMessage
                key={message.id}
                actions={renderMessageActions?.(displayMessage)}
                body={renderMessageBody?.(displayMessage)}
                chatOnly={chatOnly}
                markdownEditor={markdownEditor}
                message={displayMessage}
                onOpen={onOpenArtifact}
                onRetry={onRetryTurn(message)}
                onReview={onReviewTurn}
              />
            );
          })
        )}
        {renderSlot(chatExtras, api)}
        {inlineCard}
      </AgentChatMessageList>

      <form
        className={cn(
          'flex shrink-0 flex-col gap-1.5 border-t bg-background p-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] sm:p-3 sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]',
          centered && 'md:px-[max(0.75rem,calc((100%-48rem)/2))]'
        )}
        onSubmit={(event) => {
          event.preventDefault();
          onSend();
        }}
      >
        {state.notice ? (
          <p
            className="px-1 text-xs text-amber-700 dark:text-amber-300"
            role="status"
          >
            {state.notice}
          </p>
        ) : null}
        {!isEmptyThread && starterPrompts && starterPrompts.length > 0 ? (
          <div
            className="flex min-w-0 [scrollbar-width:none] gap-1.5 overflow-x-auto"
            data-slot="agent-starter-prompts"
          >
            {starterPrompts.map((item) => (
              <Button
                key={item.label}
                className={AGENT_COMPOSER_CHIP}
                disabled={streaming}
                onClick={() =>
                  onSelectStarter(
                    item.prompt,
                    item.blockId,
                    item.artifactId,
                    item.label
                  )
                }
                size="sm"
                title={item.prompt}
                type="button"
                variant="outline"
              >
                {item.label}
              </Button>
            ))}
          </div>
        ) : null}
        <AgentChatComposerCard
          ref={composerRef}
          footerLeft={
            <>
              {renderSlot(composerTools, api)}
              <TierPicker />
            </>
          }
          footerRight={
            <>
              {renderSlot(composerControls, api)}
              {sendButton}
            </>
          }
          top={
            <>
              {renderSlot(composerTop, api)}
              {state.composer.comments.length > 0 ? (
                <div className="flex min-w-0 flex-wrap gap-1.5">
                  {state.composer.comments.map((comment) => (
                    <CommentChip
                      key={comment.id}
                      comment={comment}
                      onRemove={() => store.removeComment(comment.id)}
                    />
                  ))}
                </div>
              ) : null}
            </>
          }
        >
          {renderComposerInput ? (
            renderComposerInput(api)
          ) : (
            <textarea
              aria-label="Message the agent"
              className="min-h-12 w-full resize-none bg-transparent px-0.5 py-0.5 text-sm leading-6 outline-none placeholder:text-muted-foreground"
              onChange={(event) => store.setPrompt(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key === 'Enter' &&
                  !event.shiftKey &&
                  !isComposingKeyEvent(event)
                ) {
                  event.preventDefault();
                  if (!streaming) onSend();
                }
              }}
              placeholder="Ask for a rewrite, or quote a block to steer it"
              rows={2}
              value={state.composer.prompt}
            />
          )}
        </AgentChatComposerCard>
      </form>
    </>
  );
}
