'use client';

import { cn } from 'cn';
import { QuoteIcon } from 'lucide-react';
import {
  PROMPT_CITE_MAX_COMMENT_LENGTH,
  type PromptCite,
  promptCiteLabel,
} from 'platejs/agent/prompt';
import { isComposingKeyEvent } from 'platejs/dom';
import * as React from 'react';

import { Button } from '@/components/ui/button';

import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from './floating-popover';
import {
  observePromptCiteCommentHighlight,
  type PromptCiteSourceAnchor,
} from './prompt-cite-dom';

const makeSourceVirtualAnchor = (anchor: PromptCiteSourceAnchor) => ({
  contextElement: anchor.source,
  getBoundingClientRect: () => {
    const rects = anchor.range.getClientRects();
    const rect =
      rects.item(rects.length - 1) ?? anchor.range.getBoundingClientRect();
    const bounds = anchor.source.getBoundingClientRect();

    if (bounds.width <= 0 || bounds.height <= 0) return rect;

    const left = Math.min(Math.max(rect.left, bounds.left), bounds.right);
    const right = Math.max(Math.min(rect.right, bounds.right), left);

    return new DOMRect(left, rect.top, right - left, rect.height);
  },
});

/**
 * Anchored comment popover for an inline cite chip. Anchors to the cited DOM
 * span when visible (highlighting it with CSS Custom Highlights) and falls back
 * to the inline chip element when scrolled away.
 */
export function PromptCiteCommentPopover({
  chipElement,
  cite,
  open,
  sourceAnchor,
  onCancel,
  onClose,
  onSave,
  onSaveAndSend,
}: {
  chipElement: HTMLElement | null;
  cite: PromptCite;
  open: boolean;
  sourceAnchor?: PromptCiteSourceAnchor;
  onCancel: () => void;
  onClose: () => void;
  onSave: (comment: string) => void;
  onSaveAndSend?: (comment: string) => void;
}) {
  const [draft, setDraft] = React.useState(cite.comment ?? '');
  const [unavailableAnchor, setUnavailableAnchor] =
    React.useState<PromptCiteSourceAnchor | null>(null);
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);
  const settledRef = React.useRef(false);
  const activeSourceAnchor =
    sourceAnchor && sourceAnchor !== unavailableAnchor
      ? sourceAnchor
      : undefined;

  const handleSourceUnavailable = React.useEffectEvent(() => {
    if (sourceAnchor) setUnavailableAnchor(sourceAnchor);
  });

  React.useEffect(() => {
    if (!open || !activeSourceAnchor) return undefined;

    return observePromptCiteCommentHighlight({
      anchor: activeSourceAnchor,
      cite,
      onUnavailable: handleSourceUnavailable,
    });
  }, [activeSourceAnchor, cite, open]);

  const tooLong = draft.length > PROMPT_CITE_MAX_COMMENT_LENGTH;

  const commitAndClose = () => {
    if (tooLong) return;
    settledRef.current = true;
    onSave(draft);
    onClose();
  };

  const commitAndSend = () => {
    if (tooLong) return;
    settledRef.current = true;
    if (onSaveAndSend) {
      onSaveAndSend(draft);
    } else {
      onSave(draft);
    }
    onClose();
  };

  const cancel = () => {
    settledRef.current = true;
    onCancel();
  };

  const virtualAnchor = React.useMemo(
    () =>
      activeSourceAnchor
        ? makeSourceVirtualAnchor(activeSourceAnchor)
        : chipElement,
    [activeSourceAnchor, chipElement]
  );

  if (!open || !virtualAnchor) return null;

  return (
    <FloatingPopover
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !settledRef.current) {
          if (!tooLong && draft.trim() !== (cite.comment ?? '').trim()) {
            onSave(draft);
          }
          onClose();
        }
      }}
    >
      <FloatingPopoverAnchor element={virtualAnchor} />
      <FloatingPopoverContent
        align="end"
        aria-label="Edit citation comment"
        className="w-80 max-w-[calc(100vw-1rem)] p-2.5"
        data-slot="prompt-cite-comment-popover"
        side={activeSourceAnchor ? 'bottom' : 'top'}
        sideOffset={6}
        onEscapeKeyDown={(event) => {
          event.preventDefault();
          cancel();
        }}
        onInitialFocus={(event) => {
          event.preventDefault();
          const input = textareaRef.current;

          if (input) {
            input.focus({ preventScroll: true });
            input.setSelectionRange(input.value.length, input.value.length);
            input.scrollTop = input.scrollHeight;
          }
        }}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <div className="mb-1.5 flex items-center gap-1.5 text-xs text-muted-foreground">
          <QuoteIcon className="size-3 shrink-0" />
          <span className="min-w-0 truncate">
            {promptCiteLabel({ ...cite, comment: undefined }, 72)}
          </span>
        </div>
        <textarea
          ref={textareaRef}
          aria-invalid={tooLong || undefined}
          aria-label="Comment on cited text"
          className="block max-h-36 min-h-14 w-full resize-none rounded-md border bg-background px-2 py-1.5 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
          data-slot="prompt-cite-comment-input"
          placeholder="Add an optional comment..."
          rows={2}
          value={draft}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (isComposingKeyEvent(event)) return;
            if (event.key === 'Escape') {
              event.preventDefault();
              cancel();

              return;
            }
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              if (event.metaKey || event.ctrlKey) {
                commitAndSend();
              } else {
                commitAndClose();
              }
            }
          }}
        />
        {tooLong ? (
          <p className="pt-1 text-xs text-destructive" role="status">
            Comments can contain up to{' '}
            {PROMPT_CITE_MAX_COMMENT_LENGTH.toLocaleString()} characters.
          </p>
        ) : null}
        <div className="mt-2 flex items-center justify-between gap-2">
          <span className="truncate text-xs text-muted-foreground">
            ↵ save · ⌘↵ send
          </span>
          <div className="flex shrink-0 gap-1.5">
            <Button
              size="xs"
              tabIndex={-1}
              type="button"
              variant="outline"
              onClick={cancel}
              onPointerDown={(event) => event.preventDefault()}
            >
              Cancel
            </Button>
            <Button
              data-slot="prompt-cite-comment-save"
              disabled={tooLong}
              size="xs"
              type="button"
              onClick={commitAndClose}
              onPointerDown={(event) => event.preventDefault()}
            >
              {tooLong ? 'Shorten' : 'Save'}
            </Button>
          </div>
        </div>
      </FloatingPopoverContent>
    </FloatingPopover>
  );
}

const flatText = (text: string) => text.replace(/\s+/g, ' ').trim();

const trimTrailingPartialWord = (text: string) => {
  const flat = flatText(text);
  if (!flat || /[.!?…"')\]]$/.test(flat)) return flat;
  const lastSpace = flat.lastIndexOf(' ');
  return lastSpace > 0 ? flat.slice(0, lastSpace) : flat;
};

/** A cited passage rendered inside a sent user message, with optional jump-back and comment. */
export function PromptCiteEmbed({
  cite,
  className,
  onJump,
}: {
  cite: PromptCite;
  className?: string;
  onJump?: (cite: PromptCite) => void;
}) {
  const wholeSource = cite.prefix === '' && cite.suffix === '';
  const prefixText = cite.prefix ? flatText(cite.prefix) : '';
  const suffixText = cite.suffix ? trimTrailingPartialWord(cite.suffix) : '';
  const prefixGap = /\s$/.test(cite.prefix) ? ' ' : '';
  const suffixGap = /^\s/.test(cite.suffix) ? ' ' : '';
  const body = wholeSource ? (
    flatText(cite.text)
  ) : (
    <>
      {prefixText ? `…${prefixText}${prefixGap}` : null}
      <mark className="rounded-sm bg-foreground/12 px-0.5 text-foreground">
        {flatText(cite.text)}
      </mark>
      {suffixText ? `${suffixGap}${suffixText}…` : null}
    </>
  );

  const cardClass = cn(
    'block w-full min-w-0 rounded-lg border bg-muted/45 px-2.5 py-1.5 text-start text-xs text-muted-foreground [overflow-wrap:anywhere] transition-colors',
    onJump &&
      'cursor-pointer hover:bg-muted/75 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none'
  );

  return (
    <span
      className={cn('my-1.5 block min-w-0 first:mt-0 last:mb-0', className)}
      data-cite-source-kind={cite.source}
      data-slot="prompt-cite-embed"
    >
      {onJump ? (
        <button
          aria-label={`Jump to cited text: ${promptCiteLabel({ ...cite, comment: undefined })}`}
          className={cardClass}
          data-slot="prompt-cite-jump"
          type="button"
          onClick={() => onJump(cite)}
        >
          {cite.label ? (
            <span className="mb-0.5 flex items-center gap-1 text-xs font-medium text-foreground/80">
              <QuoteIcon aria-hidden className="size-3 shrink-0" />
              <span className="truncate">{cite.label}</span>
            </span>
          ) : null}
          <span className="line-clamp-2">{body}</span>
        </button>
      ) : (
        <span className={cardClass}>
          {cite.label ? (
            <span className="mb-0.5 flex items-center gap-1 text-xs font-medium text-foreground/80">
              <QuoteIcon aria-hidden className="size-3 shrink-0" />
              <span className="truncate">{cite.label}</span>
            </span>
          ) : null}
          <span className="line-clamp-2">{body}</span>
        </span>
      )}
      {cite.comment ? (
        <span
          className="mt-1 block whitespace-pre-wrap text-foreground"
          data-slot="prompt-cite-comment-text"
        >
          {cite.comment}
        </span>
      ) : null}
    </span>
  );
}
