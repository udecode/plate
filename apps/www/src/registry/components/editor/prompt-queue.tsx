'use client';

import { cn } from 'cn';
import {
  ArrowUpIcon,
  CheckIcon,
  ChevronDownIcon,
  CornerDownRightIcon,
  FileTextIcon,
  ListPlusIcon,
  PencilIcon,
  QuoteIcon,
  SquareIcon,
  XIcon,
} from 'lucide-react';
import {
  parsePromptMessage,
  type PromptQueueItem,
  type PromptQueueState,
} from 'platejs/agent/prompt';
import { usesAppleDOMHotkeys } from 'platejs/dom';
import * as React from 'react';

import { Button } from '@/components/ui/button';

import { PromptMessageContent } from './prompt-token-chip';

const COLLAPSED_QUEUE_COUNT = 3;

export type PromptQueueRailProps = {
  /** Optional file counts keyed by item id when hosts store `File[]` outside `PromptQueueItem.attachments`. */
  attachmentCounts?: Readonly<Record<string, number>>;
  className?: string;
  /** The queued item currently being edited in the composer. */
  editingId?: string | null;
  /** Shows the Enter / Cmd+Enter / Alt+Up hint while running; only for hosts that bind them. */
  shortcutHint?: boolean;
  /** Shows the Working / Waiting status header even while running with an empty queue. */
  showStatus?: boolean;
  state: PromptQueueState;
  onBehaviorChange?: (behavior: 'queue' | 'steer') => void;
  onCancelEdit?: () => void;
  onEdit?: (item: PromptQueueItem) => void;
  onEditLatest?: () => void;
  onRemove: (itemId: string) => void;
  onSteer: (itemId?: string) => void;
};

function QueuedPromptPreview({ text }: { text: string }) {
  if (!text.trim()) {
    return <span className="italic">Attachments</span>;
  }

  return (
    <PromptMessageContent
      citeClassName="mx-0.5 rounded-sm border border-border bg-background/80 px-1 py-px align-baseline leading-4 font-medium text-foreground ring-0"
      citeVariant="inline"
      inline
      mentionClassName="mx-0.5 rounded-sm border border-border bg-background/80 px-1 py-px leading-4 font-medium text-foreground ring-0"
      mentionVariant="inline"
      showMetadata={false}
      text={text}
    />
  );
}

/**
 * Single Queue & Steer rail backed by `PromptQueueState`. Renders Working /
 * Waiting status, optional queue/steer mode toggle, in-flight steer banner,
 * unread-steer recovery badges, rich `PromptMessageContent` chips, 3-row
 * collapse, and per-item Steer/Send, Edit, and Remove actions.
 */
export function PromptQueueRail({
  attachmentCounts,
  className,
  editingId = null,
  shortcutHint = false,
  showStatus = false,
  state,
  onBehaviorChange,
  onCancelEdit,
  onEdit,
  onEditLatest,
  onRemove,
  onSteer,
}: PromptQueueRailProps) {
  const [expanded, setExpanded] = React.useState(false);
  const running = Boolean(state.activeRunId);
  const hasStatusHeader = Boolean(
    showStatus || onBehaviorChange || state.inFlightSteer
  );
  const { items } = state;

  if (
    items.length === 0 &&
    !state.inFlightSteer &&
    !(running && hasStatusHeader)
  ) {
    return null;
  }

  const steerDisabled =
    running && (state.stopReachedRun || Boolean(state.inFlightSteer));
  const collapsible = items.length > COLLAPSED_QUEUE_COUNT;
  const visible =
    collapsible && !expanded
      ? items.filter(
          (item, index) =>
            index < COLLAPSED_QUEUE_COUNT || item.id === editingId
        )
      : items;

  return (
    <section
      aria-label="Queued messages"
      className={cn(
        'flex min-w-0 flex-col gap-1.5',
        hasStatusHeader && 'rounded-lg border bg-background/80 p-2 shadow-xs',
        className
      )}
      data-slot="prompt-queue-rail"
      data-state={running ? 'busy' : 'idle'}
    >
      {items.length > 0 ? (
        <p aria-live="polite" className="sr-only" role="status">
          {`${items.length} queued message${items.length === 1 ? '' : 's'}`}
        </p>
      ) : null}

      <div className="flex min-h-6 min-w-0 items-center gap-1.5 px-1 text-xs text-muted-foreground">
        {hasStatusHeader ? (
          <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-muted-foreground">
            <span
              className="size-1.5 shrink-0 rounded-full bg-muted-foreground/40 data-[running=true]:animate-pulse data-[running=true]:bg-emerald-500"
              data-running={running}
            />
            <span className="truncate">{running ? 'Working' : 'Waiting'}</span>
          </span>
        ) : (
          <span className="font-medium text-foreground/80">
            Queued ({items.length})
          </span>
        )}

        {onBehaviorChange ? (
          <div
            aria-label="Follow-up behavior"
            className="inline-flex shrink-0 rounded-md border p-0.5"
            role="group"
          >
            {(['queue', 'steer'] as const).map((behavior) => (
              <button
                key={behavior}
                aria-pressed={state.followUpBehavior === behavior}
                className="extend-touch-target h-5 rounded-sm px-1.5 text-xs font-medium text-muted-foreground capitalize aria-pressed:bg-muted aria-pressed:text-foreground"
                type="button"
                onClick={() => onBehaviorChange(behavior)}
              >
                {behavior}
              </button>
            ))}
          </div>
        ) : (
          <span aria-hidden className="hidden truncate sm:inline">
            Alt+↑ edit · ⌘↵ steer
          </span>
        )}

        <div className="ms-auto flex shrink-0 items-center gap-1">
          {collapsible ? (
            <button
              aria-expanded={expanded}
              className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
              data-slot="prompt-queue-toggle"
              type="button"
              onClick={() => setExpanded((current) => !current)}
            >
              {expanded ? 'Show fewer' : `Show all ${items.length} queued`}
              <ChevronDownIcon
                className={cn(
                  'size-3.5 transition-transform motion-reduce:transition-none',
                  expanded && 'rotate-180'
                )}
              />
            </button>
          ) : null}

          {items.length > 0 && onEditLatest ? (
            <Button
              aria-label="Edit latest queued message"
              className="extend-touch-target size-6"
              size="icon-xs"
              title="Edit latest queued message"
              type="button"
              variant="ghost"
              onClick={onEditLatest}
            >
              <PencilIcon />
            </Button>
          ) : null}

          {items.length > 0 && hasStatusHeader ? (
            <Button
              className="extend-touch-target h-6 px-2 text-xs"
              disabled={steerDisabled}
              size="xs"
              type="button"
              variant="outline"
              onClick={() => onSteer()}
            >
              <CornerDownRightIcon />
              {running ? 'Steer now' : 'Send now'}
            </Button>
          ) : null}
        </div>
      </div>

      {running && shortcutHint ? (
        <p
          className="truncate px-1 text-xs text-muted-foreground"
          data-slot="prompt-queue-hint"
        >
          Enter queue · {usesAppleDOMHotkeys() ? '⌘↵' : 'Ctrl+↵'} steer ·{' '}
          {usesAppleDOMHotkeys() ? '⌥↑' : 'Alt+↑'} edit
        </p>
      ) : null}

      {state.inFlightSteer ? (
        <div
          className="flex min-w-0 items-center gap-1.5 px-1 text-xs text-muted-foreground"
          data-slot="prompt-queue-steering"
        >
          <CornerDownRightIcon className="size-3 shrink-0" />
          <span className="min-w-0 truncate">
            Steering: <QueuedPromptPreview text={state.inFlightSteer.message} />
          </span>
        </div>
      ) : null}

      {items.length > 0 ? (
        <ol className="flex min-w-0 flex-col gap-1.5">
          {visible.map((item) => {
            const editing = item.id === editingId;
            const citeCount = parsePromptMessage(item.message).filter(
              (part) => part.type === 'cite'
            ).length;
            const fileCount =
              attachmentCounts?.[item.id] ?? item.attachments?.length ?? 0;

            return (
              <li
                key={item.id}
                aria-current={editing ? 'true' : undefined}
                className={cn(
                  'group/queue-item flex min-w-0 items-start gap-2 rounded-xl border border-dashed px-3 py-2 text-xs transition-colors motion-reduce:transition-none',
                  editing
                    ? 'border-primary/60 bg-primary/5 text-foreground'
                    : 'border-muted-foreground/35 bg-muted/25 text-muted-foreground hover:border-muted-foreground/60 hover:text-foreground'
                )}
                data-slot="prompt-queue-item"
                data-state={editing ? 'editing' : 'queued'}
              >
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <p className="line-clamp-2 leading-6 [overflow-wrap:anywhere] whitespace-pre-wrap">
                    <QueuedPromptPreview text={item.message} />
                  </p>
                  {item.recovered || citeCount > 0 || fileCount > 0 ? (
                    <div className="flex flex-wrap gap-1">
                      {item.recovered ? (
                        <span className="inline-flex items-center rounded-md bg-amber-500/10 px-1.5 py-px text-[11px] font-medium text-amber-700 dark:text-amber-300">
                          Unread steer
                        </span>
                      ) : null}
                      {citeCount > 0 ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-background/70 px-1.5 py-px text-[11px] ring-1 ring-border">
                          <QuoteIcon aria-hidden className="size-3" />
                          {citeCount} cite{citeCount === 1 ? '' : 's'}
                        </span>
                      ) : null}
                      {fileCount > 0 ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-background/70 px-1.5 py-px text-[11px] ring-1 ring-border">
                          <FileTextIcon aria-hidden className="size-3" />
                          {fileCount} file{fileCount === 1 ? '' : 's'}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                </div>
                {editing ? (
                  <div className="flex shrink-0 items-center gap-1">
                    <span className="rounded-full bg-primary/15 px-1.5 py-0.5 text-[11px] font-medium text-foreground">
                      Editing
                    </span>
                    {onCancelEdit ? (
                      <Button
                        className="h-6 px-2 text-xs"
                        data-slot="prompt-queue-cancel-edit"
                        size="xs"
                        type="button"
                        variant="ghost"
                        onClick={onCancelEdit}
                      >
                        Cancel
                      </Button>
                    ) : null}
                  </div>
                ) : (
                  <div className="flex shrink-0 items-center gap-0.5 opacity-70 transition-opacity group-focus-within/queue-item:opacity-100 group-hover/queue-item:opacity-100 motion-reduce:transition-none max-sm:opacity-100 pointer-coarse:opacity-100">
                    <Button
                      aria-label={running ? 'Steer now' : 'Send now'}
                      className="extend-touch-target text-muted-foreground hover:text-foreground"
                      data-slot="prompt-queue-steer"
                      disabled={steerDisabled}
                      size="icon-xs"
                      title={running ? 'Interrupt and send now' : 'Send now'}
                      type="button"
                      variant="ghost"
                      onClick={() => onSteer(item.id)}
                    >
                      <ArrowUpIcon />
                    </Button>
                    {onEdit ? (
                      <Button
                        aria-label="Edit queued message"
                        className="extend-touch-target text-muted-foreground hover:text-foreground"
                        data-slot="prompt-queue-edit"
                        size="icon-xs"
                        title="Edit"
                        type="button"
                        variant="ghost"
                        onClick={() => onEdit(item)}
                      >
                        <PencilIcon />
                      </Button>
                    ) : null}
                    <Button
                      aria-label="Remove queued message"
                      className="extend-touch-target text-muted-foreground hover:text-destructive"
                      data-slot="prompt-queue-remove"
                      size="icon-xs"
                      title="Remove"
                      type="button"
                      variant="ghost"
                      onClick={() => onRemove(item.id)}
                    >
                      <XIcon />
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      ) : null}
    </section>
  );
}

/**
 * The composer's trailing buttons for `usePromptComposer`: Save while editing a
 * queued message, Steer, Stop and Queue while a reply runs, Send otherwise.
 */
export function PromptComposerActions({
  canSend,
  className,
  labeled,
  queue,
  onStop,
}: {
  /** Whether Send is enabled while idle. Defaults to a non-empty draft. */
  canSend?: boolean;
  className?: string;
  /** Renders the submit button as a text pill (`Send`, `Queue`, `Save`) instead of an icon. */
  labeled?: boolean;
  queue: {
    busy: boolean;
    cancelEdit: () => void;
    editingId: string | null;
    hasDraft: boolean;
    pause: () => void;
    sending: boolean;
    state?: Pick<PromptQueueState, 'inFlightSteer' | 'stopReachedRun'>;
    steerDraft: () => void;
  };
  onStop: () => void;
}) {
  const { busy } = queue;
  const editing = queue.editingId !== null;
  const sendEnabled = canSend ?? (queue.hasDraft && !queue.sending);
  const steerDisabled =
    queue.sending ||
    Boolean(queue.state?.stopReachedRun || queue.state?.inFlightSteer);

  return (
    <div
      className={cn('ms-auto flex min-w-0 items-center gap-1', className)}
      data-slot="prompt-composer-actions"
      data-state={editing ? 'editing' : busy ? 'busy' : 'idle'}
    >
      {editing && (
        <>
          <span
            className="min-w-0 truncate text-xs text-muted-foreground"
            data-slot="composer-editing-banner"
          >
            Editing queued message
          </span>
          <Button
            size="xs"
            type="button"
            variant="ghost"
            onClick={queue.cancelEdit}
          >
            Cancel
          </Button>
        </>
      )}
      {busy && !editing && queue.hasDraft && (
        <Button
          data-slot="composer-steer"
          disabled={steerDisabled}
          size="xs"
          title="Interrupt and send now (⌘↵)"
          type="button"
          variant="ghost"
          onClick={queue.steerDraft}
        >
          <ArrowUpIcon />
          Steer
        </Button>
      )}
      {busy && !editing && (
        <Button
          aria-label="Stop"
          className="rounded-full"
          size="icon-sm"
          type="button"
          variant="outline"
          onClick={() => {
            queue.pause();
            onStop();
          }}
        >
          <SquareIcon />
        </Button>
      )}
      {(editing || !busy || queue.hasDraft) && (
        <Button
          aria-label={
            editing ? 'Save queued message' : busy ? 'Queue message' : 'Send'
          }
          className={cn('rounded-full', labeled && 'h-7 shrink-0 ps-3 pe-2.5')}
          disabled={!editing && !busy && !sendEnabled}
          size={labeled ? 'sm' : 'icon-sm'}
          title={editing ? undefined : busy ? 'Queue message (↵)' : undefined}
          type="submit"
          variant="default"
        >
          {labeled ? (editing ? 'Save' : busy ? 'Queue' : 'Send') : null}
          {editing ? (
            <CheckIcon
              aria-hidden
              className={labeled ? 'size-3.5' : undefined}
            />
          ) : busy ? (
            <ListPlusIcon
              aria-hidden
              className={labeled ? 'size-3.5' : undefined}
            />
          ) : (
            <ArrowUpIcon
              aria-hidden
              className={labeled ? 'size-3.5' : undefined}
            />
          )}
        </Button>
      )}
    </div>
  );
}
