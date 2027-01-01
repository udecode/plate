'use client';

import {
  ArrowDownToLineIcon,
  ArrowUpRightIcon,
  CheckIcon,
  CopyIcon,
  FilePlus2Icon,
  FileTextIcon,
  GitBranchIcon,
  GlobeIcon,
  Loader2Icon,
  RotateCcwIcon,
  SquareIcon,
} from 'lucide-react';
import { isElementNode, type NodeJSON } from 'platejs';
import type { AgentMemoryEntry } from 'platejs/agent/memory';
import { parseMarkdown } from 'platejs/markdown';
import type { Editor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import type { PromptInlineCitation } from '@/registry/components/editor/chat-inline-citations';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  MemoryProposalCard,
  ReadToolCard,
  ToolPill,
  ToolProposalCard,
} from '@/registry/components/editor/workspace-ai-controls';
import type {
  AiMessage,
  Outcome,
  WorkspaceAiToolProposal,
  WorkspaceEntityLabel,
} from '@/registry/components/editor/workspace-ai-drawer-model';
import {
  AppliedEditSummary,
  EditProposalCard,
} from '@/registry/components/editor/workspace-ai-edit-cards';
import {
  MAX_SHOWN_CITATIONS,
  MERMAID_FENCE_RE,
  hostnameOf,
  replyDeckPlan,
  toInlineCitations,
} from '@/registry/components/editor/workspace-ai-formatting';
import {
  DeckPreviewCard,
  REPLY_LINK_SCHEMES,
  REPLY_MARKDOWN_PLUGINS,
  ReplyCitationsContext,
  ReplyCodeBlockStatic,
  ReplyLinkStatic,
  WorkspaceAiMarkdown,
} from '@/registry/components/editor/workspace-ai-reply-markdown';
import type { WorkspaceAiDrawerSlots } from '@/registry/components/editor/workspace-ai-session';

export {
  DeckPreviewCard,
  REPLY_LINK_SCHEMES,
  REPLY_MARKDOWN_PLUGINS,
  ReplyCitationsContext,
  ReplyCodeBlockStatic,
  ReplyLinkStatic,
  WorkspaceAiMarkdown,
};

const INTERNAL_REJECTION_CODE_RE = /^[a-z0-9]+(?:[-_:][a-z0-9]+)+$/i;
const WRAPPED_ROOM_REJECTION_RE = /^rejected by room(?:\s*\(([^)]+)\))?$/i;

export function formatWorkspaceAiBlockedReason(
  reason: string | undefined,
  entityLabel: WorkspaceEntityLabel = 'page'
): string {
  const raw = reason?.trim() ?? '';
  const fallback = `AI couldn't apply these edits to this ${entityLabel}. Try asking again.`;

  if (!raw) return fallback;

  const roomMatch = WRAPPED_ROOM_REJECTION_RE.exec(raw);
  const candidate = roomMatch ? (roomMatch[1]?.trim() ?? 'refused') : raw;
  const normalized = candidate.toLowerCase();
  const code = normalized.split(':')[0] ?? normalized;

  if (
    code === 'lens-read-only' ||
    code === 'lens-blocks-read-only' ||
    code === 'read-only-grant' ||
    normalized === 'the document is read-only.' ||
    normalized === 'this agent can only read.'
  ) {
    return `AI can only view this ${entityLabel}, not edit it.`;
  }
  if (
    code === 'suggest-grant-direct-edit-denied' ||
    normalized === 'this agent can only suggest changes.' ||
    normalized === 'this agent may only suggest.'
  ) {
    return `AI can only suggest edits on this ${entityLabel}, not edit it directly.`;
  }
  if (code === 'lens-block-insert-denied') {
    return `AI couldn't add that block type to this ${entityLabel}.`;
  }
  if (code === 'lens-block-remove-denied') {
    return `AI can't remove protected content in this ${entityLabel}.`;
  }
  if (
    code === 'lens-masked-block-write' ||
    code === 'lens-masked-meta-write' ||
    code === 'lens-masked-record-write' ||
    code === 'lens-suggestion-masked-block' ||
    normalized === 'a part of the block is hidden.'
  ) {
    return `AI can't edit protected or masked content in this ${entityLabel}.`;
  }
  if (
    code === 'lens-step-apply-failed' ||
    code === 'lens-unsupported-step' ||
    code === 'lens-resolution-failed'
  ) {
    return fallback;
  }
  if (
    code.startsWith('lens-') ||
    code === 'block-locked' ||
    code === 'denied' ||
    code === 'locked' ||
    code === 'policy' ||
    code === 'policy-blocked' ||
    code === 'admit-denied' ||
    code === 'invalid-admit-decision' ||
    normalized === 'the document does not allow this edit.' ||
    normalized === 'the edit reaches text that this agent cannot see.' ||
    normalized === 'the block cannot be changed.' ||
    normalized === 'the block is locked.'
  ) {
    return `AI couldn't apply edits to this ${entityLabel} because of editing restrictions.`;
  }
  if (
    code.startsWith('doc-share-') ||
    code === 'page-agent-access-disabled' ||
    code === 'missing-grant' ||
    code === 'missing-scheduled-grant' ||
    code === 'grant-required' ||
    code === 'grant-revoked' ||
    code === 'grant-expired' ||
    code === 'grant-binding-mismatch' ||
    code === 'invalid-grant-access' ||
    code === 'access-ceiling-none' ||
    code === 'effective-access-none' ||
    code === 'unauthorized' ||
    code === 'actor-mismatch'
  ) {
    return `AI doesn't have permission to edit this ${entityLabel}.`;
  }
  if (
    code === 'conflict' ||
    code === 'admit-contention' ||
    code === 'admit-contention-retry-exhausted' ||
    code === 'base-revision-compacted' ||
    code === 'room-head' ||
    code === 'epoch' ||
    code === 'stale'
  ) {
    return `This ${entityLabel} changed while AI was editing. Try asking again.`;
  }
  if (
    code === 'disconnected' ||
    code === 'unservable' ||
    code === 'protocol' ||
    code === 'stopped'
  ) {
    return `This ${entityLabel} is offline or reconnecting. Try again once it syncs.`;
  }
  if (
    code === 'refused' ||
    roomMatch ||
    INTERNAL_REJECTION_CODE_RE.test(candidate)
  ) {
    return fallback;
  }

  return raw;
}

export function CitationList({
  citations,
  onJump,
}: {
  citations: readonly PromptInlineCitation[];
  onJump?: (citation: PromptInlineCitation) => void;
}) {
  const [expanded, setExpanded] = React.useState(false);
  const shown = expanded ? citations : citations.slice(0, MAX_SHOWN_CITATIONS);
  const hidden = citations.length - shown.length;

  return (
    <div
      className="flex min-w-0 flex-col gap-1.5"
      data-slot="workspace-ai-citations"
    >
      {shown.map((citation) => {
        const web = citation.kind === 'web';
        const host = web && citation.url ? hostnameOf(citation.url) : null;

        return (
          <button
            className="flex w-full min-w-0 flex-col gap-0.5 rounded-lg border border-border/80 bg-muted/30 px-2.5 py-1.5 text-start hover:bg-muted/60"
            data-kind={web ? 'web' : 'page'}
            data-workspace-ai-citation={
              web ? citation.url : (citation.pageId ?? '')
            }
            data-workspace-ai-citation-index={citation.index}
            key={citation.index}
            onClick={() => onJump?.(citation)}
            type="button"
          >
            <span className="flex w-full min-w-0 items-center gap-1.5 text-xs text-foreground">
              <span
                aria-hidden
                className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-sm bg-muted px-1 text-xs leading-none font-medium text-muted-foreground tabular-nums"
              >
                {citation.index}
              </span>
              {web ? (
                <GlobeIcon className="size-3 shrink-0 text-muted-foreground" />
              ) : (
                <FileTextIcon className="size-3 shrink-0 text-muted-foreground" />
              )}
              <span className="min-w-0 flex-1 truncate font-medium">
                {citation.title}
              </span>
              {host && (
                <span
                  className="max-w-[45%] shrink-0 truncate rounded-sm bg-muted px-1 text-xs text-muted-foreground"
                  data-workspace-ai-citation-host=""
                >
                  {host}
                </span>
              )}
            </span>
            {citation.snippet && (
              <span
                className="line-clamp-2 text-xs text-muted-foreground"
                data-workspace-ai-citation-snippet=""
              >
                {citation.snippet}
              </span>
            )}
          </button>
        );
      })}
      {(hidden > 0 || expanded) && citations.length > MAX_SHOWN_CITATIONS && (
        <button
          aria-expanded={expanded}
          className="w-fit rounded-md px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
          data-workspace-ai-citations-toggle=""
          onClick={() => setExpanded(!expanded)}
          type="button"
        >
          {expanded ? 'Show fewer' : `+${hidden} more`}
        </button>
      )}
    </div>
  );
}

export function UserPromptEditor({
  defaultValue,
  onCancel,
  onSubmit,
}: {
  defaultValue: string;
  onCancel: () => void;
  onSubmit: (text: string) => void;
}) {
  const [value, setValue] = React.useState(defaultValue);
  const submit = () => {
    if (value.trim()) onSubmit(value);
  };

  return (
    <div
      className="flex w-full min-w-0 flex-col gap-1.5"
      data-workspace-ai-edit-prompt-form=""
    >
      <Textarea
        aria-label="Edit prompt"
        autoFocus
        className="max-h-60 min-h-16 resize-none text-base md:text-sm"
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            submit();
          } else if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
          }
        }}
        value={value}
      />
      <div className="flex justify-end gap-1.5">
        <Button onClick={onCancel} size="xs" variant="ghost">
          Cancel
        </Button>
        <Button
          data-workspace-ai-edit-prompt-submit=""
          disabled={!value.trim()}
          onClick={submit}
          size="xs"
        >
          Save & run
        </Button>
      </div>
    </div>
  );
}

export function AssistantMessage({
  activePageId,
  agentId,
  busy,
  copy,
  creatingPage,
  editor,
  entityLabel = 'page',
  isLatestAppliedForPage,
  markdownEditor,
  memories,
  message,
  onCitationJump,
  onCopy,
  onCreatePage,
  onInsert,
  onInsertBlocks,
  onManageMemory,
  onMemoryAction,
  onOpenPage,
  onResolve,
  onResolveTool,
  onRetry,
  renderDeckPresenter,
  toolDenied,
}: {
  activePageId: string;
  agentId: string;
  busy: boolean;
  copy: Readonly<{ id: string; ok: boolean }> | null;
  creatingPage: boolean;
  editor: Editor | null;
  entityLabel?: WorkspaceEntityLabel;
  isLatestAppliedForPage: boolean;
  markdownEditor: Editor;
  memories: readonly AgentMemoryEntry[];
  message: AiMessage;
  onCitationJump: (citation: PromptInlineCitation) => void;
  onCopy: () => void;
  /** Creates a page from the reply, titled `title` when given. */
  onCreatePage?: (title?: string) => void;
  onInsert?: () => void;
  /** Inserts blocks, such as a reply's slides or diagram, into the page. */
  onInsertBlocks?: (blocks: readonly NodeJSON[]) => boolean;
  onManageMemory: () => void;
  onMemoryAction: (memoryId: string, type: 'confirm' | 'reject') => void;
  onOpenPage?: (pageId: string) => void;
  onResolve: (
    pending: Extract<Outcome, { kind: 'pending' }>,
    approve: boolean
  ) => void;
  onResolveTool?: (
    proposal: WorkspaceAiToolProposal,
    decision: 'approve' | 'skip'
  ) => void;
  onRetry?: () => void;
  renderDeckPresenter?: WorkspaceAiDrawerSlots['renderDeckPresenter'];
  toolDenied: (toolName: string) => boolean;
}) {
  const { outcome } = message;
  const copyState = copy?.id === message.id ? copy : null;
  const streaming = message.status === 'streaming';
  const stopped = message.status === 'stopped';
  const readTool = message.tools.find((tool) => tool.name === 'editor_read');
  const otherTools = message.tools.filter(
    (tool) =>
      tool.name !== 'editor_read' &&
      !(tool.name === 'editor_edit' && outcome.kind !== 'answer')
  );
  const inlineCitations = React.useMemo(
    () => toInlineCitations(message.citations),
    [message.citations]
  );
  const deckPlan = React.useMemo(
    () => (streaming ? null : replyDeckPlan(message.text, message.mode)),
    [message.mode, message.text, streaming]
  );
  const mermaidFence = streaming
    ? undefined
    : MERMAID_FENCE_RE.exec(message.text)?.[0];
  const [diagramFailed, setDiagramFailed] = React.useState(false);

  return (
    <div
      className="flex min-w-0 flex-col gap-2 text-sm"
      data-state={message.status}
      data-workspace-ai-message="ai"
      data-workspace-ai-outcome={outcome.kind}
    >
      {readTool ? (
        <ReadToolCard
          entityLabel={entityLabel}
          stopped={stopped}
          streaming={streaming}
          tool={readTool}
          trace={message.trace}
        />
      ) : (
        message.context && (
          <span
            className="text-xs text-muted-foreground"
            data-slot="workspace-ai-trace"
          >
            {message.context}
          </span>
        )
      )}
      {otherTools.map((tool) => (
        <ToolPill
          key={tool.id}
          stopped={stopped}
          streaming={streaming}
          tool={tool}
        />
      ))}
      {message.text ? (
        <div
          className="min-w-0"
          data-cite-source={message.id}
          data-cite-source-kind="assistant"
        >
          <WorkspaceAiMarkdown
            citations={inlineCitations}
            editor={markdownEditor}
            entityLabel={entityLabel}
            markdown={message.text}
            onCitationJump={onCitationJump}
            streaming={streaming}
          />
        </div>
      ) : (
        streaming && (
          <div
            className="flex items-center gap-2 text-sm text-muted-foreground"
            data-slot="workspace-ai-thinking"
          >
            <PlateAiIcon className="size-4" state="thinking" />
            Thinking…
          </div>
        )
      )}
      {stopped && (
        <span
          className="inline-flex w-fit items-center gap-1.5 text-xs text-muted-foreground"
          data-workspace-ai-stopped=""
        >
          <SquareIcon className="size-2.5 fill-current" />
          Stopped
        </span>
      )}
      {inlineCitations.length > 0 && (
        <CitationList citations={inlineCitations} onJump={onCitationJump} />
      )}
      {deckPlan && (
        <DeckPreviewCard
          citations={inlineCitations}
          creatingPage={creatingPage}
          entityLabel={entityLabel}
          markdownEditor={markdownEditor}
          onCitationJump={onCitationJump}
          onCreatePage={
            onCreatePage ? () => onCreatePage(deckPlan.title) : undefined
          }
          onInsert={onInsertBlocks}
          plan={deckPlan}
          renderPresenter={renderDeckPresenter}
        />
      )}
      {mermaidFence && onInsertBlocks && (
        <div
          className="flex min-w-0 items-center gap-2 rounded-lg border border-border/80 bg-muted/30 px-2.5 py-1.5 text-xs text-muted-foreground"
          data-workspace-ai-diagram=""
        >
          <GitBranchIcon className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">Mermaid diagram</span>
          <Button
            data-workspace-ai-insert-diagram=""
            onClick={() => {
              const parsed = parseMarkdown(mermaidFence, markdownEditor, {
                lossPolicy: 'allow',
                mode: 'slice',
              });

              if (
                parsed.ok &&
                parsed.slice.content.length > 0 &&
                parsed.slice.content.every(isElementNode)
              ) {
                setDiagramFailed(!onInsertBlocks(parsed.slice.content));
              }
            }}
            size="xs"
            variant="secondary"
          >
            <ArrowDownToLineIcon />
            Insert diagram
          </Button>
        </div>
      )}
      {diagramFailed && (
        <p className="text-xs text-destructive" role="alert">
          This {entityLabel} can't hold a diagram block.
        </p>
      )}
      {message.pendingTools?.map((proposal) => (
        <ToolProposalCard
          denied={toolDenied(proposal.toolName)}
          entityLabel={entityLabel}
          key={proposal.id}
          onOpenPage={onOpenPage}
          onResolve={
            onResolveTool
              ? (decision) => onResolveTool(proposal, decision)
              : undefined
          }
          proposal={proposal}
          state={message.toolResults?.[proposal.id]}
        />
      ))}
      {message.proposedMemories?.map((entry) => (
        <MemoryProposalCard
          entry={entry}
          key={entry.id}
          live={memories.find((memory) => memory.id === entry.id)}
          onAction={(type) => onMemoryAction(entry.id, type)}
          onManage={onManageMemory}
        />
      ))}
      {outcome.kind === 'applied' && (
        <AppliedEditSummary
          activePageId={activePageId}
          agentId={agentId}
          blocks={message.blocks}
          editor={editor}
          isLatestForPage={isLatestAppliedForPage}
          outcome={outcome}
        />
      )}
      {outcome.kind === 'blocked' && (
        <span
          className="text-xs text-muted-foreground"
          data-workspace-ai-blocked=""
        >
          {formatWorkspaceAiBlockedReason(outcome.reason, entityLabel)}
        </span>
      )}
      {outcome.kind === 'pending' && (
        <EditProposalCard
          activePageId={activePageId}
          blocks={message.blocks}
          editorReady={editor !== null}
          entityLabel={entityLabel}
          onOpenPage={onOpenPage}
          onResolve={(approve) => onResolve(outcome, approve)}
          pending={outcome}
        />
      )}
      {!streaming && (message.text || onRetry) && (
        <div className="-ms-1.5 flex min-w-0 flex-wrap items-center gap-0.5 text-muted-foreground">
          {message.text && (
            <Button
              className="text-muted-foreground"
              data-workspace-ai-copy=""
              onClick={onCopy}
              size="xs"
              variant="ghost"
            >
              {copyState?.ok ? <CheckIcon /> : <CopyIcon />}
              {copyState ? (copyState.ok ? 'Copied' : 'Copy failed') : 'Copy'}
            </Button>
          )}
          {message.text && onInsert && (
            <Button
              className="text-muted-foreground"
              data-workspace-ai-insert=""
              onClick={onInsert}
              size="xs"
              variant="ghost"
            >
              <ArrowDownToLineIcon />
              Insert into {entityLabel}
            </Button>
          )}
          {message.text &&
            (message.createdPage
              ? onOpenPage && (
                  <Button
                    className="text-muted-foreground"
                    data-workspace-ai-open-created-page={
                      message.createdPage.pageId
                    }
                    onClick={() =>
                      message.createdPage &&
                      onOpenPage(message.createdPage.pageId)
                    }
                    size="xs"
                    title={message.createdPage.title}
                    variant="ghost"
                  >
                    <ArrowUpRightIcon />
                    Open {entityLabel}
                  </Button>
                )
              : onCreatePage && (
                  <Button
                    className="text-muted-foreground"
                    data-workspace-ai-create-page=""
                    disabled={creatingPage}
                    onClick={() => onCreatePage()}
                    size="xs"
                    variant="ghost"
                  >
                    {creatingPage ? (
                      <Loader2Icon className="animate-spin" />
                    ) : (
                      <FilePlus2Icon />
                    )}
                    {creatingPage ? 'Creating…' : `Create ${entityLabel}`}
                  </Button>
                ))}
          {onRetry && (
            <Button
              className="text-muted-foreground"
              data-workspace-ai-retry=""
              disabled={busy}
              onClick={onRetry}
              size="xs"
              variant="ghost"
            >
              <RotateCcwIcon />
              Retry
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Unified Search-or-Ask modal. Opens on `mod+shift+k` by default so the
 * editor's `mod+k` link shortcut keeps working.
 */
