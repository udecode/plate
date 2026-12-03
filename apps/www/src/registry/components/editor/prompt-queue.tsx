'use client';

import { cn } from 'cn';
import {
  ArrowUpIcon,
  CheckIcon,
  ChevronDownIcon,
  FileTextIcon,
  ListPlusIcon,
  PencilIcon,
  QuoteIcon,
  SquareIcon,
  XIcon,
} from 'lucide-react';
import * as React from 'react';
import { createPortal } from 'react-dom';

import { Button } from '@/components/ui/button';
import { InputGroupButton } from '@/components/ui/input-group';

import { parsePromptMessage, type PromptQuote } from './prompt-message';

export {
  type PromptQuote,
  appendPromptQuote,
  formatQuotedPrompt,
  parseQuotedPrompt,
} from './prompt-message';

/** A message that waits its turn while the agent is still replying. */
export type QueuedPrompt = Readonly<{
  files?: readonly File[];
  id: string;
  quotes?: readonly PromptQuote[];
  text: string;
}>;

const COLLAPSED_QUEUE_COUNT = 3;
const QUOTE_MAX_CHARS = 400;
const VIEWPORT_PADDING = 8;
const QUOTE_BUTTON_HEIGHT = 32;
const QUOTE_BUTTON_WIDTH = 84;

/**
 * Whether the caret sits collapsed before any text of `field`, so `Alt+Up`
 * can recall a queued message without taking macOS `Option+Up` mid-text.
 */
export function isCaretAtStartOfField(field: HTMLElement) {
  const selection = field.ownerDocument.getSelection();

  if (!selection?.isCollapsed || selection.rangeCount === 0) return false;

  const caret = selection.getRangeAt(0);

  if (!field.contains(caret.startContainer)) return false;

  const before = field.ownerDocument.createRange();

  before.selectNodeContents(field);
  before.setEnd(caret.startContainer, caret.startOffset);

  return before.toString().replaceAll(/[​﻿]/g, '').length === 0;
}

type PromptDraft = Omit<QueuedPrompt, 'id'>;

/**
 * Queue & Steer for a chat composer. While a reply runs, a submit queues the
 * draft; each queued message sends once `status` is `'ready'`, unless Stop
 * paused the queue. `onKeyDown` adds `Cmd/Ctrl+Enter` (steer the draft), `+Shift` (steer
 * the first queued message), `Alt+Up` (edit the last one) and `Escape`.
 */
export function usePromptQueue({
  draft,
  status,
  onLoad,
  onSend,
}: {
  /** The composer's current content. */
  draft: PromptDraft;
  /** Puts a message into the composer, or clears it for `null`. */
  onLoad: (draft: PromptDraft | null) => void;
  /**
   * Sends a message, stopping the running reply first when `steer` is true.
   * Resolves once the chat holds the message.
   */
  onSend: (item: QueuedPrompt, steer: boolean) => Promise<void> | void;
  /** The chat's status, as AI SDK `useChat` reports it. */
  status: 'error' | 'ready' | 'streaming' | 'submitted';
}) {
  const busy = status === 'submitted' || status === 'streaming';
  const ready = status === 'ready';
  const [items, setItems] = React.useState<readonly QueuedPrompt[]>([]);
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [paused, setPaused] = React.useState(false);
  const [sending, setSending] = React.useState(false);
  // State lags a render, so a second keypress in the same tick reads this.
  const sendingRef = React.useRef(false);
  // Keeps drain from firing a second item before the chat flips out of ready.
  const awaitingTurnRef = React.useRef(false);
  const stashRef = React.useRef<PromptDraft | null>(null);
  const hasDraft =
    draft.text.trim().length > 0 || (draft.quotes?.length ?? 0) > 0;

  React.useLayoutEffect(() => {
    if (busy || status === 'error') {
      awaitingTurnRef.current = false;
    }
  }, [busy, status]);

  const send = (item: QueuedPrompt, steer: boolean) => {
    if (sendingRef.current) return false;

    sendingRef.current = true;
    awaitingTurnRef.current = true;
    setSending(true);
    setPaused(false);
    void Promise.resolve()
      .then(() => onSend(item, steer))
      .catch(() => {
        awaitingTurnRef.current = false;
      })
      .finally(() => {
        sendingRef.current = false;
        setSending(false);
      });

    return true;
  };

  const cancelEdit = () => {
    setEditingId(null);
    onLoad(stashRef.current);
    stashRef.current = null;
  };

  const edit = (item: QueuedPrompt) => {
    if (editingId === null) stashRef.current = draft;
    setEditingId(item.id);
    onLoad(item);
  };

  const remove = (item: QueuedPrompt) => {
    setItems((current) => current.filter(({ id }) => id !== item.id));
    if (editingId === item.id) cancelEdit();
  };

  const steer = (item: QueuedPrompt) => {
    if (send(item, busy)) remove(item);
  };

  const steerDraft = () => {
    if (!hasDraft) return;

    const item = { ...draft, id: editingId ?? crypto.randomUUID() };

    if (!send(item, busy)) return;
    if (editingId === null) onLoad(null);
    else remove(item);
  };

  const submit = () => {
    if (editingId !== null) {
      const id = editingId;

      setItems((current) =>
        hasDraft
          ? current.map((item) => (item.id === id ? { ...draft, id } : item))
          : current.filter((item) => item.id !== id)
      );
      cancelEdit();

      return;
    }
    if (!hasDraft) return;

    const item = { ...draft, id: crypto.randomUUID() };

    if (busy) {
      setItems((current) => [...current, item]);
      onLoad(null);
    } else if (send(item, false)) {
      onLoad(null);
    }
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    // oxlint-disable-next-line typescript/no-deprecated -- WebKit sends the IME confirmation Enter after compositionend with only this code.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;

    const mod = event.metaKey || event.ctrlKey;

    if (event.key === 'Enter' && mod && !event.altKey) {
      const target = event.shiftKey ? items[0] : undefined;

      if (
        event.shiftKey ? !target : editingId === null && !(busy && hasDraft)
      ) {
        return;
      }

      event.preventDefault();
      if (event.repeat) return;
      if (target) steer(target);
      else steerDraft();
    } else if (
      event.key === 'ArrowUp' &&
      event.altKey &&
      !mod &&
      !event.shiftKey &&
      items.length > 0 &&
      (draft.text.length === 0 || isCaretAtStartOfField(event.currentTarget))
    ) {
      const last = items.at(-1);

      event.preventDefault();
      if (last) edit(last);
    } else if (event.key === 'Escape' && editingId !== null) {
      event.preventDefault();
      cancelEdit();
    }
  };

  const drain = React.useEffectEvent(() => {
    const [next, ...rest] = items;

    if (!next || !ready || paused || editingId !== null) return;
    if (sendingRef.current || awaitingTurnRef.current) return;

    // oxlint-disable-next-line react-doctor/no-adjust-state-on-prop-change -- The queue drains when the chat (an external store) turns ready.
    setItems(rest);
    send(next, false);
  });

  React.useEffect(() => {
    drain();
  }, [editingId, items, paused, ready, sending]);

  return {
    /** Whether a reply is running, so a submit queues instead of sending. */
    busy,
    /** Leaves the edit and puts the stashed draft back. */
    cancelEdit,
    editingId,
    hasDraft,
    items,
    onKeyDown,
    /** The form's `onSubmit`: saves an edit, queues, or sends. */
    onSubmit: (event: React.FormEvent) => {
      event.preventDefault();
      submit();
    },
    /** Keeps queued messages from sending until the next send or steer. */
    pause: () => setPaused(true),
    paused,
    /** Props for `PromptQueueRail`. */
    railProps: {
      busy,
      editingId,
      items,
      onCancelEdit: cancelEdit,
      onEdit: edit,
      onRemove: remove,
      onSteer: steer,
    },
    /** Empties the queue and leaves any edit without restoring a draft. */
    reset: () => {
      setItems([]);
      setEditingId(null);
      setPaused(false);
      awaitingTurnRef.current = false;
      stashRef.current = null;
    },
    sending,
    steerDraft,
    submit,
  };
}

function QueuedPromptPreview({ item }: { item: QueuedPrompt }) {
  if (!item.text.trim()) {
    return (
      <span className="italic">{item.quotes?.[0]?.text ?? 'Attachments'}</span>
    );
  }

  return parsePromptMessage(item.text).map((part, index) =>
    part.type === 'text' ? (
      <React.Fragment key={`${index}-text`}>{part.text}</React.Fragment>
    ) : (
      <span
        key={`${index}-${part.ref}`}
        className="mx-0.5 rounded-sm bg-background/80 px-1 font-medium text-foreground ring-1 ring-border"
      >
        @{part.label}
      </span>
    )
  );
}

/**
 * The messages queued behind a running reply, each with Steer, Edit and
 * Remove. Renders nothing while the queue is empty.
 */
export function PromptQueueRail({
  busy = false,
  className,
  editingId = null,
  items,
  onCancelEdit,
  onEdit,
  onRemove,
  onSteer,
}: {
  /** Whether a reply is running, which turns Send now into Steer now. */
  busy?: boolean;
  className?: string;
  /** The queued message the composer is editing. */
  editingId?: string | null;
  items: readonly QueuedPrompt[];
  onCancelEdit: () => void;
  onEdit: (item: QueuedPrompt) => void;
  onRemove: (item: QueuedPrompt) => void;
  onSteer: (item: QueuedPrompt) => void;
}) {
  const [expanded, setExpanded] = React.useState(false);

  if (items.length === 0) return null;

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
      className={cn('flex min-w-0 flex-col gap-1.5', className)}
      data-slot="prompt-queue-rail"
      data-state={busy ? 'busy' : 'idle'}
    >
      <p aria-live="polite" className="sr-only" role="status">
        {`${items.length} queued message${items.length === 1 ? '' : 's'}`}
      </p>
      <div className="flex min-h-6 items-center gap-2 px-1 text-xs text-muted-foreground">
        <span className="font-medium text-foreground/80">
          Queued ({items.length})
        </span>
        <span aria-hidden className="hidden truncate sm:inline">
          Alt+↑ edit · ⌘↵ steer
        </span>
        {collapsible && (
          <button
            aria-expanded={expanded}
            className="ms-auto inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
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
        )}
      </div>
      <ol className="flex min-w-0 flex-col gap-1.5">
        {visible.map((item) => {
          const editing = item.id === editingId;
          const quoteCount = item.quotes?.length ?? 0;
          const fileCount = item.files?.length ?? 0;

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
              <div className="flex min-w-0 flex-1 flex-col gap-1 py-0.5">
                <p className="line-clamp-2 [overflow-wrap:anywhere] whitespace-pre-wrap">
                  <QueuedPromptPreview item={item} />
                </p>
                {(quoteCount > 0 || fileCount > 0) && (
                  <div className="flex flex-wrap gap-1">
                    {quoteCount > 0 && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-background/70 px-1.5 py-px text-[11px] ring-1 ring-border">
                        <QuoteIcon aria-hidden className="size-3" />
                        {quoteCount} quote{quoteCount === 1 ? '' : 's'}
                      </span>
                    )}
                    {fileCount > 0 && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-background/70 px-1.5 py-px text-[11px] ring-1 ring-border">
                        <FileTextIcon aria-hidden className="size-3" />
                        {fileCount} file{fileCount === 1 ? '' : 's'}
                      </span>
                    )}
                  </div>
                )}
              </div>
              {editing ? (
                <div className="flex shrink-0 items-center gap-1">
                  <span className="rounded-full bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary">
                    Editing
                  </span>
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
                </div>
              ) : (
                <div className="flex shrink-0 items-center gap-0.5 opacity-70 transition-opacity group-focus-within/queue-item:opacity-100 group-hover/queue-item:opacity-100 motion-reduce:transition-none max-sm:opacity-100 pointer-coarse:opacity-100">
                  <Button
                    aria-label={busy ? 'Steer now' : 'Send now'}
                    className="text-muted-foreground hover:text-foreground"
                    data-slot="prompt-queue-steer"
                    size="icon-xs"
                    title={busy ? 'Interrupt and send now' : 'Send now'}
                    type="button"
                    variant="ghost"
                    onClick={() => onSteer(item)}
                  >
                    <ArrowUpIcon />
                  </Button>
                  <Button
                    aria-label="Edit queued message"
                    className="text-muted-foreground hover:text-foreground"
                    data-slot="prompt-queue-edit"
                    size="icon-xs"
                    title="Edit"
                    type="button"
                    variant="ghost"
                    onClick={() => onEdit(item)}
                  >
                    <PencilIcon />
                  </Button>
                  <Button
                    aria-label="Remove queued message"
                    className="text-muted-foreground hover:text-destructive"
                    data-slot="prompt-queue-remove"
                    size="icon-xs"
                    title="Remove"
                    type="button"
                    variant="ghost"
                    onClick={() => onRemove(item)}
                  >
                    <XIcon />
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/**
 * The composer's trailing buttons for `usePromptQueue`: Save while editing a
 * queued message, Steer, Stop and Queue while a reply runs, Send otherwise.
 */
export function PromptComposerActions({
  canSend,
  className,
  queue,
  onStop,
}: {
  /** Whether Send is enabled while idle. Defaults to a non-empty draft. */
  canSend?: boolean;
  className?: string;
  queue: {
    busy: boolean;
    cancelEdit: () => void;
    editingId: string | null;
    hasDraft: boolean;
    pause: () => void;
    sending: boolean;
    steerDraft: () => void;
  };
  onStop: () => void;
}) {
  const { busy } = queue;
  const editing = queue.editingId !== null;
  const sendEnabled = canSend ?? (queue.hasDraft && !queue.sending);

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
          <InputGroupButton size="xs" type="button" onClick={queue.cancelEdit}>
            Cancel
          </InputGroupButton>
        </>
      )}
      {busy && !editing && queue.hasDraft && (
        <InputGroupButton
          data-slot="composer-steer"
          size="xs"
          title="Interrupt and send now (⌘↵)"
          type="button"
          onClick={queue.steerDraft}
        >
          <ArrowUpIcon />
          Steer
        </InputGroupButton>
      )}
      {busy && !editing && (
        <InputGroupButton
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
        </InputGroupButton>
      )}
      {(editing || !busy || queue.hasDraft) && (
        <InputGroupButton
          aria-label={
            editing ? 'Save queued message' : busy ? 'Queue message' : 'Send'
          }
          className="rounded-full"
          disabled={!editing && !busy && !sendEnabled}
          size="icon-sm"
          title={editing ? undefined : busy ? 'Queue message (↵)' : undefined}
          type="submit"
          variant="default"
        >
          {editing ? <CheckIcon /> : busy ? <ListPlusIcon /> : <ArrowUpIcon />}
        </InputGroupButton>
      )}
    </div>
  );
}

/**
 * A one-click Quote for a finished reply. It shows while a
 * `group/quote-source` ancestor is hovered or focused, and always on touch.
 */
export function PromptQuoteReplyButton({
  className,
  label = 'Assistant reply',
  text,
  onQuote,
  ...props
}: Omit<React.ComponentProps<typeof Button>, 'onClick'> & {
  label?: string;
  text: string;
  onQuote: (quote: Omit<PromptQuote, 'id'>) => void;
}) {
  return (
    <Button
      aria-label="Quote reply"
      className={cn(
        'size-6 text-muted-foreground opacity-0 transition-opacity group-focus-within/quote-source:opacity-100 group-hover/quote-source:opacity-100 hover:text-foreground focus-visible:opacity-100 motion-reduce:transition-none max-sm:opacity-70 pointer-coarse:opacity-100',
        className
      )}
      data-slot="prompt-quote-reply"
      size="icon-xs"
      title="Quote reply"
      type="button"
      variant="ghost"
      {...props}
      onClick={() =>
        onQuote({
          label,
          source: 'assistant',
          text: text.replaceAll(/\s+/g, ' ').trim().slice(0, QUOTE_MAX_CHARS),
        })
      }
    >
      <QuoteIcon />
    </Button>
  );
}

/** The quotes a draft carries, as removable chips above the message field. */
export function PromptQuoteChips({
  className,
  quotes,
  onRemove,
}: {
  className?: string;
  quotes: readonly PromptQuote[];
  onRemove: (quote: PromptQuote) => void;
}) {
  if (quotes.length === 0) return null;

  return (
    <div
      className={cn('flex w-full min-w-0 flex-wrap gap-1.5', className)}
      data-slot="prompt-quote-chips"
    >
      {quotes.map((quote) => (
        <span
          key={quote.id}
          className="inline-flex h-7 max-w-full min-w-0 items-center gap-1.5 rounded-lg border bg-muted/40 ps-2 pe-0.5 text-xs text-foreground sm:max-w-80"
          data-quote-source={quote.source}
          data-slot="prompt-quote-chip"
        >
          <QuoteIcon aria-hidden className="size-3 shrink-0 text-primary" />
          <span className="max-w-28 shrink-0 truncate rounded bg-background px-1 py-px text-[11px] font-medium text-muted-foreground ring-1 ring-border">
            {quote.label}
          </span>
          <span className="min-w-0 truncate text-muted-foreground">
            {quote.text}
          </span>
          <Button
            aria-label={`Remove quote from ${quote.label}`}
            className="size-6 shrink-0 text-muted-foreground hover:text-foreground"
            size="icon-xs"
            type="button"
            variant="ghost"
            onClick={() => onRemove(quote)}
          >
            <XIcon />
          </Button>
        </span>
      ))}
    </div>
  );
}

/** The quotes of a sent message, shown above its text. */
export function PromptQuoteEmbed({
  className,
  quotes,
}: {
  className?: string;
  quotes: readonly PromptQuote[];
}) {
  if (quotes.length === 0) return null;

  return (
    <div
      className={cn('mb-1.5 flex min-w-0 flex-col gap-1.5', className)}
      data-slot="prompt-quote-embed"
    >
      {quotes.map((quote) => (
        <blockquote
          key={quote.id}
          className="flex min-w-0 flex-col gap-0.5 border-l-2 border-primary/50 ps-2 text-xs"
          data-quote-source={quote.source}
        >
          <span className="inline-flex items-center gap-1 font-medium text-foreground/80">
            <QuoteIcon aria-hidden className="size-3 shrink-0" />
            <span className="truncate">{quote.label}</span>
          </span>
          <span className="line-clamp-3 [overflow-wrap:anywhere] text-muted-foreground">
            {quote.text}
          </span>
        </blockquote>
      ))}
    </div>
  );
}

const quoteSourceOf = (node: Node) =>
  (node instanceof Element ? node : node.parentElement)?.closest(
    '[data-assistant-quote-source]'
  ) ?? null;

/**
 * A floating Quote button over text selected inside a
 * `[data-assistant-quote-source]` element of `containerRef`.
 */
export function PromptSelectionQuotePopover({
  containerRef,
  onQuote,
}: {
  containerRef: React.RefObject<HTMLElement | null>;
  onQuote: (quote: Omit<PromptQuote, 'id'>) => void;
}) {
  const [anchor, setAnchor] = React.useState<{
    left: number;
    text: string;
    top: number;
  } | null>(null);

  React.useEffect(() => {
    const container = containerRef.current;

    if (!container) return undefined;

    const doc = container.ownerDocument;
    const view = doc.defaultView;
    const read = (show: boolean) => {
      const selection = doc.getSelection();

      if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
        setAnchor(null);

        return;
      }

      const range = selection.getRangeAt(0);
      const source = quoteSourceOf(range.startContainer);
      const text = selection
        .toString()
        .replaceAll(/\s+/g, ' ')
        .trim()
        .slice(0, QUOTE_MAX_CHARS);

      if (
        !source ||
        source !== quoteSourceOf(range.endContainer) ||
        !container.contains(source) ||
        !text
      ) {
        setAnchor(null);

        return;
      }
      if (!show) return;

      const rect = range.getBoundingClientRect();
      const maxLeft =
        (view?.innerWidth ?? rect.right) -
        QUOTE_BUTTON_WIDTH -
        VIEWPORT_PADDING;
      const above = rect.top - QUOTE_BUTTON_HEIGHT - VIEWPORT_PADDING;

      setAnchor({
        left: Math.max(
          VIEWPORT_PADDING,
          Math.min(rect.left + rect.width / 2 - QUOTE_BUTTON_WIDTH / 2, maxLeft)
        ),
        text,
        top: above >= VIEWPORT_PADDING ? above : rect.bottom + VIEWPORT_PADDING,
      });
    };
    let pointerDown = false;
    const onPointerDown = () => {
      pointerDown = true;
    };
    const onSelectionChange = () => read(!pointerDown);
    const onPointerUp = () => {
      pointerDown = false;
      read(true);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') read(true);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setAnchor(null);
    };
    const dismiss = () => setAnchor(null);

    doc.addEventListener('pointerdown', onPointerDown);
    doc.addEventListener('selectionchange', onSelectionChange);
    doc.addEventListener('pointerup', onPointerUp);
    doc.addEventListener('mouseup', onPointerUp);
    doc.addEventListener('keyup', onKeyUp);
    doc.addEventListener('keydown', onKeyDown);
    view?.addEventListener('scroll', dismiss, true);

    return () => {
      doc.removeEventListener('pointerdown', onPointerDown);
      doc.removeEventListener('selectionchange', onSelectionChange);
      doc.removeEventListener('pointerup', onPointerUp);
      doc.removeEventListener('mouseup', onPointerUp);
      doc.removeEventListener('keyup', onKeyUp);
      doc.removeEventListener('keydown', onKeyDown);
      view?.removeEventListener('scroll', dismiss, true);
    };
  }, [containerRef]);

  if (!anchor) return null;

  return createPortal(
    <Button
      className="fixed z-50 h-8 gap-1.5 rounded-full px-3 shadow-md"
      data-slot="quote-selection-button"
      size="sm"
      style={{ left: anchor.left, top: anchor.top }}
      type="button"
      onClick={() => {
        onQuote({
          label: 'Assistant reply',
          source: 'assistant',
          text: anchor.text,
        });
        containerRef.current?.ownerDocument.getSelection()?.removeAllRanges();
        setAnchor(null);
      }}
      onMouseDown={(event) => event.preventDefault()}
    >
      <QuoteIcon />
      Quote
    </Button>,
    document.body
  );
}
