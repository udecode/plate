'use client';

import { cn } from 'cn';
import {
  ChevronDownIcon,
  FileCodeIcon,
  FileTextIcon,
  GlobeIcon,
  ImageIcon,
  PinIcon,
  QuoteIcon,
} from 'lucide-react';
import { isComposingKeyEvent } from 'platejs/dom';
import type { Editor } from 'platejs/react';
import * as React from 'react';
import { createPortal } from 'react-dom';

import { Button } from '@/components/ui/button';

import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from './floating-popover';
import { MiddleTruncate } from './middle-truncate';
import {
  createChatResizeScrollPinController,
  createPromptCiteSelector,
  findPromptCiteText,
  getChatScrollEndTop,
  parsePromptMessage,
  parsePromptTurnMetadata,
  PROMPT_CITE_MAX_COMMENT_LENGTH,
  PROMPT_CITE_MAX_TEXT_LENGTH,
  type PromptCite,
  type PromptCiteSource,
  type PromptMessageAttachment,
  promptCiteLabel,
} from './prompt-message';

const CITE_COMMENT_HIGHLIGHT = 'prompt-cite-comment';
const CITE_COMMENT_HIGHLIGHT_ATTR = 'data-prompt-cite-comment-highlights';
const CITE_JUMP_HIGHLIGHT = 'prompt-cite-jump';
const CITE_JUMP_HIGHLIGHT_ATTR = 'data-prompt-cite-jump-highlights';
const CITE_STYLE_ATTR = 'data-prompt-cite-styles';
const VIEWPORT_PADDING = 8;
const CITE_BUTTON_HEIGHT = 30;
const CITE_BUTTON_WIDTH = 76;
const JUMP_HIGHLIGHT_MS = 2200;
const BLOCK_ANCHOR_HIGHLIGHT_MS = 2400;
const INLINE_CITE_CLOSE_GRACE_MS = 150;

/** Live DOM anchor for a cited span inside a scrollable message or document container. */
export type PromptCiteSourceAnchor = Readonly<{
  range: Range;
  source: HTMLElement;
  viewport: HTMLElement;
}>;

const ensureCiteHighlightStyles = (doc: Document) => {
  if (!doc.head || doc.head.querySelector(`style[${CITE_STYLE_ATTR}]`)) return;

  const style = doc.createElement('style');

  style.setAttribute(CITE_STYLE_ATTR, '');
  style.textContent = [
    `:root[${CITE_COMMENT_HIGHLIGHT_ATTR}] ::highlight(${CITE_COMMENT_HIGHLIGHT}) { background-color: color-mix(in oklab, var(--primary, #2563eb) 22%, transparent); }`,
    `:root[${CITE_JUMP_HIGHLIGHT_ATTR}] ::highlight(${CITE_JUMP_HIGHLIGHT}) { background-color: color-mix(in oklab, var(--primary, #2563eb) 28%, transparent); }`,
    `[data-cite-highlighted="true"] { background-color: color-mix(in oklab, var(--primary, #2563eb) 10%, transparent); transition: background-color 300ms ease; }`,
    `[data-prompt-cite-highlight="true"] { outline: 2px solid var(--editor-primary, var(--primary)); outline-offset: 2px; border-radius: 6px; }`,
  ].join('\n');
  doc.head.appendChild(style);
};

type TextRun = {
  end: number;
  node: Text;
  start: number;
};

const isIgnoredTextNode = (node: Text, source: HTMLElement): boolean => {
  for (
    let el = node.parentElement;
    el && el !== source;
    el = el.parentElement
  ) {
    if (el.hasAttribute('data-cite-ignore')) return true;
    const style = el.ownerDocument.defaultView?.getComputedStyle(el);

    if (style?.userSelect === 'none' || style?.display === 'none') return true;
  }

  return false;
};

const collectSourceTextRuns = (
  source: HTMLElement
): { runs: TextRun[]; text: string } => {
  const doc = source.ownerDocument;
  const walker = doc.createTreeWalker(source, NodeFilter.SHOW_TEXT);
  const runs: TextRun[] = [];
  let text = '';

  for (let current = walker.nextNode(); current; current = walker.nextNode()) {
    const textNode = current as Text;

    if (textNode.data.length === 0 || isIgnoredTextNode(textNode, source)) {
      continue;
    }

    const start = text.length;

    text += textNode.data;
    runs.push({ end: text.length, node: textNode, start });
  }

  return { runs, text };
};

const rawOffsetForDomPoint = (
  runs: readonly TextRun[],
  container: Node,
  offset: number
): number | null => {
  if (container.nodeType === Node.TEXT_NODE) {
    const run = runs.find((candidate) => candidate.node === container);

    if (!run) return null;

    return run.start + Math.max(0, Math.min(offset, run.node.data.length));
  }

  const doc = container.ownerDocument;

  if (!doc) return null;

  const probe = doc.createRange();

  probe.setStart(container, offset);
  probe.collapse(true);

  for (const run of runs) {
    const nodeRange = doc.createRange();

    nodeRange.selectNodeContents(run.node);
    if (probe.compareBoundaryPoints(Range.START_TO_START, nodeRange) <= 0) {
      return run.start;
    }
    if (probe.compareBoundaryPoints(Range.START_TO_END, nodeRange) <= 0) {
      return run.end;
    }
  }

  return runs.at(-1)?.end ?? 0;
};

/** Maps a normalized-whitespace index back to a raw UTF-16 offset in `rawText`. */
const normalizedToRawOffset = (rawText: string, normalizedOffset: number) => {
  let norm = 0;
  let inSpace = false;

  for (let i = 0; i < rawText.length; i += 1) {
    if (norm >= normalizedOffset) return i;

    const isSpace = /\s/.test(rawText[i] ?? '');

    if (isSpace) {
      if (!inSpace) {
        norm += 1;
        inSpace = true;
      }
    } else {
      norm += 1;
      inSpace = false;
    }
  }

  return rawText.length;
};

const domPointAtRawOffset = (
  runs: readonly TextRun[],
  rawOffset: number,
  bias: 'end' | 'start'
): { node: Text; offset: number } | null => {
  for (const run of runs) {
    const hit =
      bias === 'start'
        ? rawOffset >= run.start && rawOffset < run.end
        : rawOffset > run.start && rawOffset <= run.end;

    if (hit) {
      return { node: run.node, offset: rawOffset - run.start };
    }
  }

  const last = runs.at(-1);

  return last ? { node: last.node, offset: last.node.data.length } : null;
};

const citeSourceOf = (node: Node): HTMLElement | null =>
  (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>(
    '[data-cite-source]'
  ) ?? null;

const parseSourceKind = (value: string | undefined): PromptCiteSource => {
  if (value === 'document' || value === 'artifact') return value;

  return 'assistant';
};

/** Captures a DOM selection inside a `[data-cite-source]` element within `viewport`. */
export function capturePromptCiteSelection(
  viewport: HTMLElement,
  selection: Selection | null
): { cite: PromptCite; sourceAnchor: PromptCiteSourceAnchor } | null {
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    return null;
  }

  const range = selection.getRangeAt(0);
  const source = citeSourceOf(range.startContainer);

  if (
    !source ||
    source !== citeSourceOf(range.endContainer) ||
    !viewport.contains(source)
  ) {
    return null;
  }

  const sourceId = source.dataset.citeSource?.trim();

  if (!sourceId) return null;

  const { runs, text } = collectSourceTextRuns(source);

  if (runs.length === 0) return null;

  const rawStart = rawOffsetForDomPoint(
    runs,
    range.startContainer,
    range.startOffset
  );
  const rawEnd = rawOffsetForDomPoint(
    runs,
    range.endContainer,
    range.endOffset
  );

  if (rawStart === null || rawEnd === null || rawEnd <= rawStart) return null;

  const selector = createPromptCiteSelector(text, rawStart, rawEnd);

  if (!selector) return null;

  const blockId = source.dataset.citeBlockId?.trim() || undefined;
  const label = source.dataset.citeLabel?.trim() || undefined;
  const cite: PromptCite = {
    ...(blockId ? { blockId } : {}),
    ...(label ? { label } : {}),
    ...selector,
    source: parseSourceKind(source.dataset.citeKind),
    sourceId,
  };

  return {
    cite,
    sourceAnchor: {
      range: range.cloneRange(),
      source,
      viewport,
    },
  };
}

/** Resolves a `PromptCite` back to a live DOM `Range` inside its `source` element. */
export function resolvePromptCiteRange(
  source: HTMLElement,
  cite: PromptCite
): Range | null {
  const { runs, text } = collectSourceTextRuns(source);

  if (runs.length === 0) return null;

  const located = findPromptCiteText(text, cite);

  if (!located) return null;

  const rawStart = normalizedToRawOffset(text, located.start);
  const rawEnd = normalizedToRawOffset(text, located.end);
  const startPoint = domPointAtRawOffset(runs, rawStart, 'start');
  const endPoint = domPointAtRawOffset(runs, rawEnd, 'end');

  if (!startPoint || !endPoint) return null;

  const range = source.ownerDocument.createRange();

  range.setStart(startPoint.node, startPoint.offset);
  range.setEnd(endPoint.node, endPoint.offset);

  return range.collapsed ? null : range;
}

const findSourceElement = (
  root: ParentNode,
  cite: PromptCite
): HTMLElement | null => {
  const candidates = root.querySelectorAll<HTMLElement>('[data-cite-source]');

  for (const el of candidates) {
    if (el.dataset.citeSource === cite.sourceId) return el;
  }
  if (cite.blockId) {
    const blocks = root.querySelectorAll<HTMLElement>('[data-block-id]');

    for (const el of blocks) {
      if (el.dataset.blockId === cite.blockId) return el;
    }
  }

  return null;
};

/** Locates a live `PromptCiteSourceAnchor` for `cite` inside `container`. */
export function findPromptCiteSourceAnchor(
  container: HTMLElement | null,
  cite: PromptCite
): PromptCiteSourceAnchor | null {
  if (!container) return null;

  const source = findSourceElement(container, cite);

  if (!source) return null;

  const range = resolvePromptCiteRange(source, cite);

  if (!range) return null;

  return { range, source, viewport: container };
}

/**
 * Highlights a cited source span via CSS Custom Highlights while its comment
 * popover is open, repairing the range on DOM mutations.
 */
export function observePromptCiteCommentHighlight({
  anchor,
  cite,
  onUnavailable,
}: {
  anchor: PromptCiteSourceAnchor;
  cite: PromptCite;
  onUnavailable: () => void;
}): () => void {
  const { range, source, viewport } = anchor;
  const doc = source.ownerDocument;
  const registry = typeof CSS !== 'undefined' ? CSS.highlights : undefined;
  let highlight: Highlight | null = null;
  let stopped = false;

  const dispose = () => {
    if (stopped) return;
    stopped = true;
    observer.disconnect();
    if (!highlight || !registry) return;
    highlight.delete(range);
    if (
      highlight.size === 0 &&
      registry.get(CITE_COMMENT_HIGHLIGHT) === highlight
    ) {
      registry.delete(CITE_COMMENT_HIGHLIGHT);
      doc.documentElement.removeAttribute(CITE_COMMENT_HIGHLIGHT_ATTR);
    }
  };

  const unavailable = () => {
    if (stopped) return;
    dispose();
    onUnavailable();
  };

  const validate = (sourceChanged: boolean): boolean => {
    if (!source.isConnected || !viewport.contains(source)) {
      unavailable();

      return false;
    }
    if (
      sourceChanged ||
      range.collapsed ||
      !source.contains(range.startContainer) ||
      !source.contains(range.endContainer)
    ) {
      const repaired = resolvePromptCiteRange(source, cite);

      if (!repaired) {
        unavailable();

        return false;
      }
      range.setStart(repaired.startContainer, repaired.startOffset);
      range.setEnd(repaired.endContainer, repaired.endOffset);
    }

    return true;
  };

  const observer = new MutationObserver((records) => {
    if (stopped) return;
    const sourceChanged = records.some((record) =>
      source.contains(record.target)
    );

    validate(sourceChanged);
  });

  if (!validate(false)) return dispose;

  ensureCiteHighlightStyles(doc);
  if (typeof Highlight !== 'undefined' && registry) {
    const existing = registry.get(CITE_COMMENT_HIGHLIGHT);

    highlight = existing ?? new Highlight();
    highlight.add(range);
    if (!existing) registry.set(CITE_COMMENT_HIGHLIGHT, highlight);
    doc.documentElement.setAttribute(CITE_COMMENT_HIGHLIGHT_ATTR, '');
  }
  observer.observe(viewport, {
    characterData: true,
    childList: true,
    subtree: true,
  });

  return dispose;
}

const activeJumpCleanup = new WeakMap<Document, () => void>();

/**
 * Scrolls `source` into centered view and pulses a highlight on it for
 * `durationMs`: a CSS Custom Highlight over `range` when given, plus the
 * `data-*` attribute styled by `ensureCiteHighlightStyles`. Starting a new
 * pulse ends the previous one in the same document.
 */
const pulseJumpTarget = (
  source: HTMLElement,
  range: Range | null,
  attribute: 'data-cite-highlighted' | 'data-prompt-cite-highlight',
  durationMs: number
) => {
  const doc = source.ownerDocument;
  const view = doc.defaultView;

  activeJumpCleanup.get(doc)?.();
  ensureCiteHighlightStyles(doc);

  const reducedMotion =
    view?.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

  source.scrollIntoView({
    behavior: reducedMotion ? 'auto' : 'smooth',
    block: 'center',
  });

  const registry = typeof CSS !== 'undefined' ? CSS.highlights : undefined;
  let highlight: Highlight | null = null;

  if (range && typeof Highlight !== 'undefined' && registry) {
    highlight = new Highlight(range);
    registry.set(CITE_JUMP_HIGHLIGHT, highlight);
    doc.documentElement.setAttribute(CITE_JUMP_HIGHLIGHT_ATTR, '');
  }
  source.setAttribute(attribute, 'true');

  const cleanup = () => {
    clearTimeout(timer);
    if (highlight && registry?.get(CITE_JUMP_HIGHLIGHT) === highlight) {
      registry.delete(CITE_JUMP_HIGHLIGHT);
      doc.documentElement.removeAttribute(CITE_JUMP_HIGHLIGHT_ATTR);
    }
    source.removeAttribute(attribute);
    if (activeJumpCleanup.get(doc) === cleanup) {
      activeJumpCleanup.delete(doc);
    }
  };

  const timer = setTimeout(cleanup, durationMs);

  activeJumpCleanup.set(doc, cleanup);
};

/**
 * Scrolls to `cite`'s source inside `container` and briefly pulses a highlight
 * over the exact cited span using CSS Custom Highlights (with a subtle source
 * highlight fallback when `CSS.highlights` is unavailable).
 */
export function scrollAndHighlightCite(
  container: HTMLElement | null,
  cite: PromptCite
): boolean {
  if (!container) return false;

  const source = findSourceElement(container, cite);

  if (!source) return false;

  pulseJumpTarget(
    source,
    resolvePromptCiteRange(source, cite),
    'data-cite-highlighted',
    JUMP_HIGHLIGHT_MS
  );

  return true;
}

const isRectVisibleInBounds = (rect: DOMRect, bounds: DOMRect): boolean =>
  rect.width > 0 &&
  rect.height > 0 &&
  rect.bottom > bounds.top &&
  rect.top < bounds.bottom &&
  rect.right > bounds.left &&
  rect.left < bounds.right;

/**
 * Floating "Cite" button that appears over text selected inside any
 * `[data-cite-source]` element within `containerRef`.
 */
export function PromptCiteSelectionPopover({
  containerRef,
  onCite,
}: {
  containerRef: React.RefObject<HTMLElement | null>;
  onCite: (cite: PromptCite, sourceAnchor: PromptCiteSourceAnchor) => void;
}) {
  const [selectionState, setSelectionState] = React.useState<{
    cite: PromptCite;
    left: number;
    sourceAnchor: PromptCiteSourceAnchor;
    tooLong: boolean;
    top: number;
  } | null>(null);
  const buttonRef = React.useRef<HTMLButtonElement>(null);

  React.useEffect(() => {
    const container = containerRef.current;

    if (!container) return undefined;

    const doc = container.ownerDocument;
    const view = doc.defaultView;

    const read = (show: boolean) => {
      const captured = capturePromptCiteSelection(
        container,
        doc.getSelection()
      );

      if (!captured) {
        setSelectionState(null);

        return;
      }
      if (!show) return;

      const rect = captured.sourceAnchor.range.getBoundingClientRect();
      const bounds = container.getBoundingClientRect();

      if (
        rect.width === 0 &&
        rect.height === 0 &&
        bounds.width === 0 &&
        bounds.height === 0
      ) {
        // Headless DOM tests without layout rects still position cleanly.
      } else if (
        bounds.width > 0 &&
        bounds.height > 0 &&
        !isRectVisibleInBounds(rect, bounds)
      ) {
        setSelectionState(null);

        return;
      }

      const maxLeft =
        (view?.innerWidth ?? rect.right) - CITE_BUTTON_WIDTH - VIEWPORT_PADDING;
      const above = rect.top - CITE_BUTTON_HEIGHT - VIEWPORT_PADDING;

      setSelectionState({
        cite: captured.cite,
        left: Math.max(
          VIEWPORT_PADDING,
          Math.min(rect.left + rect.width / 2 - CITE_BUTTON_WIDTH / 2, maxLeft)
        ),
        sourceAnchor: captured.sourceAnchor,
        tooLong: captured.cite.text.length > PROMPT_CITE_MAX_TEXT_LENGTH,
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
      if (event.key === 'Escape') {
        setSelectionState(null);

        return;
      }
      const button = buttonRef.current;

      if (
        event.key === 'Tab' &&
        !event.shiftKey &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !isComposingKeyEvent(event) &&
        button &&
        !button.disabled &&
        !button.contains(event.target as Node)
      ) {
        event.preventDefault();
        button.focus({ preventScroll: true });
      }
    };
    const dismiss = () => setSelectionState(null);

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

  if (!selectionState) return null;

  return createPortal(
    <Button
      ref={buttonRef}
      aria-label={
        selectionState.tooLong
          ? 'Selection is too long to cite'
          : 'Cite selection in composer'
      }
      className="fixed z-50 h-7.5 gap-1.5 rounded-full px-3 text-xs shadow-md"
      data-slot="cite-selection-button"
      disabled={selectionState.tooLong}
      size="sm"
      style={{ left: selectionState.left, top: selectionState.top }}
      type="button"
      onClick={() => {
        if (selectionState.tooLong) return;
        const { cite, sourceAnchor } = selectionState;

        containerRef.current?.ownerDocument.getSelection()?.removeAllRanges();
        setSelectionState(null);
        onCite(cite, sourceAnchor);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          setSelectionState(null);
        }
      }}
      onMouseDown={(event) => event.preventDefault()}
    >
      <QuoteIcon className="size-3.5" />
      {selectionState.tooLong ? 'Shorten selection' : 'Cite'}
    </Button>,
    document.body
  );
}

/**
 * One-click Cite button for a finished reply. Shows while a
 * `group/cite-source` ancestor is hovered or focused, and always on touch.
 */
export function PromptCiteReplyButton({
  className,
  label,
  source = 'assistant',
  sourceId,
  text,
  onCite,
  ...props
}: Omit<React.ComponentProps<typeof Button>, 'onClick'> & {
  label?: string;
  source?: PromptCiteSource;
  sourceId: string;
  text: string;
  onCite: (cite: PromptCite) => void;
}) {
  return (
    <Button
      aria-label="Cite reply"
      className={cn(
        'extend-touch-target size-6 text-muted-foreground opacity-0 transition-opacity group-focus-within/cite-source:opacity-100 group-hover/cite-source:opacity-100 hover:text-foreground focus-visible:opacity-100 motion-reduce:transition-none max-sm:size-7 max-sm:opacity-100 pointer-coarse:opacity-100',
        className
      )}
      data-slot="prompt-cite-reply"
      size="icon-xs"
      title="Cite reply"
      type="button"
      variant="ghost"
      {...props}
      onClick={() => {
        const trimmed = text.trim().slice(0, PROMPT_CITE_MAX_TEXT_LENGTH);
        const selector = createPromptCiteSelector(trimmed, 0, trimmed.length);

        if (!selector) return;
        onCite({
          ...(label ? { label } : {}),
          ...selector,
          source,
          sourceId,
        });
      }}
    >
      <QuoteIcon className="size-3 max-sm:size-3.5" />
    </Button>
  );
}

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
  const body = wholeSource ? (
    flatText(cite.text)
  ) : (
    <>
      {cite.prefix ? `…${flatText(cite.prefix)} ` : null}
      <mark className="rounded-sm bg-foreground/12 px-0.5 text-foreground">
        {flatText(cite.text)}
      </mark>
      {cite.suffix ? ` ${flatText(cite.suffix)}…` : null}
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

const ATTACHMENT_CODE_FILE_RE =
  /\.(?:md|mdx|json|jsonc|csv|tsv|ya?ml|toml|xml|html?|css|scss|[cm]?[jt]sx?|py|rb|go|rs|java|kt|swift|c|cc|cpp|h|hpp|cs|php|sh|sql|graphql)$/i;

const ATTACHMENT_CODE_MIME_RE =
  /(?:json|csv|markdown|xml|yaml|javascript|typescript|x-sh|sql|html|css)/i;

const META_CHIP_CLASS =
  'inline-flex h-6 max-w-full min-w-0 items-center gap-1 rounded-md border border-border/80 bg-background px-2 text-xs font-medium text-foreground shadow-2xs';

function PromptAttachmentChipIcon({
  attachment,
}: {
  attachment: PromptMessageAttachment;
}) {
  const iconClass = 'size-3 shrink-0 text-muted-foreground';

  if (attachment.mimeType?.startsWith('image/')) {
    return <ImageIcon aria-hidden className={iconClass} />;
  }
  if (
    (attachment.mimeType &&
      ATTACHMENT_CODE_MIME_RE.test(attachment.mimeType)) ||
    ATTACHMENT_CODE_FILE_RE.test(attachment.name)
  ) {
    return <FileCodeIcon aria-hidden className={iconClass} />;
  }

  return <FileTextIcon aria-hidden className={iconClass} />;
}

/**
 * Renders a sent prompt string with collapsed tool/attachment chips, inline
 * mentions, and clickable `PromptCiteEmbed` cards.
 */
export function PromptMessageContent({
  className,
  mentionClassName,
  text,
  onJumpToCite,
}: {
  className?: string;
  mentionClassName?: string;
  text: string;
  onJumpToCite?: (cite: PromptCite) => void;
}) {
  const [expandedAttachment, setExpandedAttachment] = React.useState<
    number | null
  >(null);
  const meta = parsePromptTurnMetadata(text);
  const parts = parsePromptMessage(meta.body);
  const hasMeta =
    meta.webSearch ||
    meta.reviewComment ||
    meta.skills.length > 0 ||
    meta.attachments.length > 0;

  if (!hasMeta && parts.length === 0) return null;

  const activeAttachment =
    expandedAttachment !== null
      ? meta.attachments[expandedAttachment]
      : undefined;

  return (
    <div
      className={cn(
        'min-w-0',
        hasMeta && parts.length > 0 && 'flex flex-col gap-1.5',
        className
      )}
    >
      {hasMeta ? (
        <div className="flex min-w-0 flex-col gap-1.5">
          <div
            className="flex min-w-0 flex-wrap items-center gap-1.5"
            data-slot="prompt-message-meta"
          >
            {meta.webSearch ? (
              <span
                className={META_CHIP_CLASS}
                data-kind="web-search"
                data-slot="prompt-meta-chip"
              >
                <GlobeIcon
                  aria-hidden
                  className="size-3 shrink-0 text-muted-foreground"
                />
                <span>Web search</span>
              </span>
            ) : null}
            {meta.reviewComment ? (
              <span
                className={META_CHIP_CLASS}
                data-kind="review-comment"
                data-slot="prompt-meta-chip"
              >
                <QuoteIcon
                  aria-hidden
                  className="size-3 shrink-0 text-muted-foreground"
                />
                <span>Review note</span>
              </span>
            ) : null}
            {meta.skills.map((skill) => (
              <span
                key={skill}
                className={META_CHIP_CLASS}
                data-kind="skill"
                data-slot="prompt-meta-chip"
              >
                <PinIcon
                  aria-hidden
                  className="size-3 shrink-0 text-muted-foreground"
                />
                <span className="truncate">${skill}</span>
              </span>
            ))}
            {meta.attachments.map((attachment, index) => {
              const expandable = Boolean(attachment.body);
              const expanded = expandedAttachment === index;
              const content = (
                <>
                  <PromptAttachmentChipIcon attachment={attachment} />
                  <span className="max-w-44 min-w-0">
                    <MiddleTruncate title="">{attachment.name}</MiddleTruncate>
                  </span>
                  {attachment.sizeLabel ? (
                    <span className="shrink-0 font-normal text-muted-foreground tabular-nums">
                      {attachment.sizeLabel}
                    </span>
                  ) : null}
                  {expandable ? (
                    <ChevronDownIcon
                      aria-hidden
                      className={cn(
                        'size-3 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none',
                        expanded && 'rotate-180'
                      )}
                    />
                  ) : null}
                </>
              );

              return expandable ? (
                <button
                  // oxlint-disable-next-line react-doctor/no-array-index-as-key -- A sent message's attachments never reorder.
                  key={`att-${attachment.name}-${index}`}
                  aria-expanded={expanded}
                  className={cn(
                    META_CHIP_CLASS,
                    'cursor-pointer transition-colors hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none'
                  )}
                  data-kind="attachment"
                  data-slot="prompt-meta-chip"
                  data-state={expanded ? 'open' : 'closed'}
                  title={attachment.name}
                  type="button"
                  onClick={() =>
                    setExpandedAttachment((prev) =>
                      prev === index ? null : index
                    )
                  }
                >
                  {content}
                </button>
              ) : (
                <span
                  // oxlint-disable-next-line react-doctor/no-array-index-as-key -- A sent message's attachments never reorder.
                  key={`att-${attachment.name}-${index}`}
                  className={META_CHIP_CLASS}
                  data-kind="attachment"
                  data-slot="prompt-meta-chip"
                  title={attachment.name}
                >
                  {content}
                </span>
              );
            })}
          </div>
          {activeAttachment?.body ? (
            <pre
              className="max-h-40 overflow-auto rounded-lg border border-border/80 bg-background px-2.5 py-2 text-start font-mono text-xs leading-5 [overflow-wrap:anywhere] whitespace-pre-wrap text-muted-foreground"
              data-slot="prompt-attachment-preview"
            >
              {activeAttachment.body}
              {activeAttachment.truncated ? '\n…(truncated)' : ''}
            </pre>
          ) : null}
        </div>
      ) : null}
      {parts.length > 0 ? (
        <div className="min-w-0 whitespace-pre-wrap">
          {parts.map((part, index) => {
            if (part.type === 'text') {
              return (
                <React.Fragment key={`text-${index}`}>
                  {part.text}
                </React.Fragment>
              );
            }
            if (part.type === 'mention') {
              return (
                <span
                  key={`mention-${index}`}
                  className={cn(
                    'mx-0.5 inline-flex rounded-sm bg-background/80 px-1 font-medium text-foreground ring-1 ring-border',
                    mentionClassName
                  )}
                  data-mention-ref={part.ref}
                >
                  @{part.label}
                </span>
              );
            }

            return (
              <PromptCiteEmbed
                // oxlint-disable-next-line react-doctor/no-array-index-as-key -- A sent message's parts never reorder.
                key={`cite-${index}`}
                cite={part.cite}
                onJump={onJumpToCite}
              />
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

/** A numbered source an assistant reply cites inline as `[1]`, `[2]`. */
export type PromptInlineCitation = Readonly<{
  blockId?: string;
  index: number;
  kind?: 'page' | 'web';
  pageId?: string;
  quote?: string;
  snippet?: string;
  title: string;
  url?: string;
}>;

/** Link scheme `linkifyInlineCitations` gives each inline `[n]` marker. */
export const PROMPT_INLINE_CITE_HREF_PREFIX = 'prompt-cite-ref://';

const INLINE_CITE_HREF_RE = /^prompt-cite-ref:\/\/([1-9]\d{0,3})$/;

/** The 1-based citation index of a `prompt-cite-ref://<n>` href, or `null`. */
export function parseInlineCitationHref(href: string): number | null {
  const match = INLINE_CITE_HREF_RE.exec(href);

  return match ? Number(match[1]) : null;
}

const CODE_FENCE_RE = /^\s{0,3}(`{3,}|~{3,})/;
const LINK_DEFINITION_RE = /^\s{0,3}\[(\d+)\]:/;
const INLINE_CODE_RE = /(`+)[\s\S]*?(?<!`)\1(?!`)/g;
// `[1]` or `[1, 2]`, neither escaped nor already a link. Reference links
// (`[text][1]`) are skipped through their `[1]: url` definitions.
const INLINE_CITE_MARKER_RE = /(?<!\\)\[(\d+(?:\s*,\s*\d+)*)\](?!\()/g;

/**
 * Turns bare `[1]` and `[1, 2]` markers into `prompt-cite-ref://` links so a
 * Markdown renderer can draw them as citation chips. Leaves fenced code,
 * inline code, existing links, link definitions and indexes outside
 * `1..citations.length` alone.
 */
export function linkifyInlineCitations(
  markdown: string,
  citations: readonly PromptInlineCitation[]
): string {
  const count = citations.length;

  if (count === 0 || !markdown.includes('[')) return markdown;

  const lines = markdown.split('\n');
  const defined = new Set(
    lines.flatMap((line) => LINK_DEFINITION_RE.exec(line)?.[1] ?? [])
  );
  const citable = (value: string) => {
    const index = Number(value);

    return index >= 1 && index <= count && !defined.has(value);
  };
  const linkText = (text: string) =>
    text.replace(INLINE_CITE_MARKER_RE, (match, list: string) => {
      const values = list.split(',').map((part) => part.trim());

      return values.some(citable)
        ? values
            .map((value) =>
              citable(value)
                ? `[${Number(value)}](${PROMPT_INLINE_CITE_HREF_PREFIX}${Number(value)})`
                : `[${value}]`
            )
            .join(' ')
        : match;
    });
  let fence: string | null = null;

  return lines
    .map((line) => {
      const marker = CODE_FENCE_RE.exec(line)?.[1];

      if (fence) {
        if (
          marker?.[0] === fence[0] &&
          marker.length >= fence.length &&
          line.trim() === marker
        ) {
          fence = null;
        }

        return line;
      }
      if (marker) {
        fence = marker;

        return line;
      }
      if (LINK_DEFINITION_RE.test(line) || !line.includes('[')) return line;

      let result = '';
      let last = 0;

      for (const code of line.matchAll(INLINE_CODE_RE)) {
        result += linkText(line.slice(last, code.index)) + code[0];
        last = code.index + code[0].length;
      }

      return result + linkText(line.slice(last));
    })
    .join('\n');
}

const citationHost = (url: string | undefined) => {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
};

/**
 * Inline `[n]` badge for a reply citation. Hover or focus shows the source
 * (no open or close animation, 150ms close grace); clicking calls `onJump`.
 */
export function PromptInlineCitationChip({
  citation,
  className,
  onJump,
}: {
  citation: PromptInlineCitation;
  className?: string;
  onJump?: (citation: PromptInlineCitation) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const closeTimerRef = React.useRef<number | null>(null);
  const previewId = React.useId();
  const web = citation.kind === 'web' || (!citation.kind && !!citation.url);
  const host = web ? citationHost(citation.url) : null;
  const excerpt = citation.quote ?? citation.snippet;
  const hint = web
    ? 'Open source'
    : citation.blockId || excerpt
      ? 'Jump to block'
      : 'Open page';

  const cancelClose = () => {
    if (closeTimerRef.current === null) return;
    window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = null;
  };
  const show = () => {
    cancelClose();
    setOpen(true);
  };
  const scheduleClose = () => {
    cancelClose();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setOpen(false);
    }, INLINE_CITE_CLOSE_GRACE_MS);
  };

  React.useEffect(() => cancelClose, []);

  return (
    <FloatingPopover onOpenChange={setOpen} open={open}>
      <FloatingPopoverAnchor
        element={
          <button
            aria-describedby={open ? previewId : undefined}
            aria-label={`Source ${citation.index}: ${citation.title}`}
            className={cn(
              'extend-touch-target relative -top-px mx-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-sm bg-muted px-1 align-baseline text-xs leading-none font-medium text-muted-foreground tabular-nums outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50',
              open && 'bg-accent text-foreground',
              className
            )}
            data-cite-ignore=""
            data-kind={web ? 'web' : 'page'}
            data-prompt-inline-cite={citation.index}
            onBlur={scheduleClose}
            onClick={() => {
              cancelClose();
              setOpen(false);
              onJump?.(citation);
            }}
            onFocus={show}
            onPointerEnter={(event) => {
              if (event.pointerType !== 'touch') show();
            }}
            onPointerLeave={scheduleClose}
            type="button"
          >
            {citation.index}
          </button>
        }
      />
      {open && (
        <FloatingPopoverContent
          align="start"
          className="flex w-72 max-w-[calc(100vw-2rem)] flex-col gap-1.5 p-2.5 text-xs"
          data-slot="prompt-inline-cite-preview"
          id={previewId}
          onFinalFocus={(event) => event.preventDefault()}
          onInitialFocus={(event) => event.preventDefault()}
          onPointerEnter={cancelClose}
          onPointerLeave={scheduleClose}
          role="tooltip"
          side="top"
          sideOffset={6}
        >
          <span className="flex min-w-0 items-center gap-1.5 text-foreground">
            {web ? (
              <GlobeIcon className="size-3.5 shrink-0 text-muted-foreground" />
            ) : (
              <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            <span className="min-w-0 flex-1 truncate font-medium">
              {citation.title}
            </span>
            <span
              className="max-w-[45%] shrink-0 truncate rounded-sm bg-muted px-1 text-muted-foreground"
              data-slot="prompt-inline-cite-source"
            >
              {host ?? (web ? 'Web' : 'Workspace page')}
            </span>
          </span>
          {excerpt && (
            <span className="line-clamp-2 [overflow-wrap:anywhere] text-muted-foreground">
              {excerpt}
            </span>
          )}
          <span className="text-muted-foreground/80">{hint}</span>
        </FloatingPopoverContent>
      )}
    </FloatingPopover>
  );
}

const trimExcerpt = (text: string) =>
  text
    .replace(/\s+/g, ' ')
    .replace(/^[.…\s]+|[.…\s]+$/g, '')
    .trim();

const textOf = (element: Element) =>
  (element.textContent ?? '').replace(/\s+/g, ' ');

/** The innermost editor element whose text holds `quote`, in document order. */
const findQuoteElement = (
  root: ParentNode,
  quote: string
): HTMLElement | null => {
  let best: HTMLElement | null = null;

  for (const element of root.querySelectorAll<HTMLElement>(
    '[data-editor-node="element"], [data-block-id]'
  )) {
    if (!textOf(element).includes(quote)) continue;
    if (!best || best.contains(element)) best = element;
  }

  return best;
};

/**
 * Scrolls a block of `editor` into centered view and pulses a ring on it for
 * about 2.4s, highlighting `quote` inside it when it resolves to a text range.
 * Finds the block by `blockId` (Plate node id or `data-block-id`), then by
 * `quote` text. Returns `false` when nothing matched.
 */
export function jumpToEditorBlockAnchor(
  editor: Editor,
  target: Readonly<{
    blockId?: string;
    quote?: string;
    root?: ParentNode | null;
  }>
): boolean {
  const root = target.root ?? editor.api.dom.editable();
  const quote = target.quote ? trimExcerpt(target.quote) : '';
  let element: HTMLElement | null = null;

  if (target.blockId) {
    const entry = editor.read.nodes.byId(target.blockId);

    try {
      element = entry ? editor.api.dom.resolveDOMNode(entry.key) : null;
    } catch {
      element = null;
    }
    element ??=
      [...(root?.querySelectorAll<HTMLElement>('[data-block-id]') ?? [])].find(
        (candidate) => candidate.dataset.blockId === target.blockId
      ) ?? null;
  }
  if (!element && root && quote) {
    element =
      findQuoteElement(root, quote) ??
      (quote.length > 60 ? findQuoteElement(root, quote.slice(0, 60)) : null);
  }
  if (!element) return false;

  const selector = (text: string) => ({
    end: text.length,
    prefix: '',
    start: 0,
    suffix: '',
    text,
  });
  const range = quote
    ? (resolvePromptCiteRange(element, {
        ...selector(quote),
        source: 'document',
        sourceId: target.blockId ?? '',
      }) ??
      (quote.length > 60
        ? resolvePromptCiteRange(element, {
            ...selector(quote.slice(0, 60)),
            source: 'document',
            sourceId: target.blockId ?? '',
          })
        : null))
    : null;

  pulseJumpTarget(
    element,
    range,
    'data-prompt-cite-highlight',
    BLOCK_ANCHOR_HIGHLIGHT_MS
  );

  return true;
}

type SharedResizeCallback = (entry: ResizeObserverEntry) => void;

type SharedResizePool = {
  listeners: Map<Element, Set<SharedResizeCallback>>;
  observer: ResizeObserver;
};

const sharedResizePools = new WeakMap<Window, SharedResizePool>();

function observeElementResize(
  element: Element,
  callback: SharedResizeCallback
): () => void {
  const view = element.ownerDocument.defaultView;
  if (!view?.ResizeObserver) return () => {};

  let pool = sharedResizePools.get(view);
  if (!pool) {
    const listeners = new Map<Element, Set<SharedResizeCallback>>();
    const observer = new view.ResizeObserver((entries) => {
      for (const entry of entries) {
        const set = listeners.get(entry.target);
        if (!set) continue;
        for (const listener of set) listener(entry);
      }
    });
    pool = { listeners, observer };
    sharedResizePools.set(view, pool);
  }

  let set = pool.listeners.get(element);
  if (!set) {
    set = new Set();
    pool.listeners.set(element, set);
    pool.observer.observe(element);
  }
  set.add(callback);

  return () => {
    const activeSet = pool.listeners.get(element);
    if (!activeSet) return;
    activeSet.delete(callback);
    if (activeSet.size === 0) {
      pool.listeners.delete(element);
      pool.observer.unobserve(element);
    }
  };
}

/**
 * Keeps a chat scroll container pinned to its latest end across viewport/panel
 * resizes and bottom-inset shrinks without queueing smooth scroll animations.
 */
export function useChatResizeScrollPin({
  active = false,
  containerRef,
  contentRef,
  contentVersion = 0,
  insetAdjustment,
  onPinEnd,
  reversed = false,
  threshold,
}: Readonly<{
  active?: boolean;
  containerRef: React.RefObject<HTMLElement | null>;
  contentRef?: React.RefObject<HTMLElement | null>;
  contentVersion?: number;
  insetAdjustment?: number;
  onPinEnd?: () => void;
  reversed?: boolean;
  threshold?: number;
}>) {
  const activeRef = React.useRef(active);
  const onPinEndRef = React.useRef(onPinEnd);
  const controllerRef = React.useRef<ReturnType<
    typeof createChatResizeScrollPinController
  > | null>(null);

  React.useLayoutEffect(() => {
    activeRef.current = active;
    onPinEndRef.current = onPinEnd;
  }, [active, onPinEnd]);

  React.useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;

    const controller = createChatResizeScrollPinController({
      active: activeRef.current,
      getMetrics: () => {
        const el = containerRef.current;
        if (!el) return null;

        return {
          clientHeight: el.clientHeight,
          reversed,
          scrollHeight: el.scrollHeight,
          scrollTop: el.scrollTop,
        };
      },
      onPinEnd: () => {
        if (onPinEndRef.current) {
          onPinEndRef.current();
          return;
        }
        const el = containerRef.current;
        if (!el) return;
        const target = getChatScrollEndTop({
          clientHeight: el.clientHeight,
          reversed,
          scrollHeight: el.scrollHeight,
        });
        if (typeof el.scrollTo === 'function') {
          el.scrollTo({ behavior: 'auto', top: target });
        } else {
          el.scrollTop = target;
        }
      },
      reversed,
      threshold,
    });
    controllerRef.current = controller;

    const handleScroll = () => controller.onScroll();
    container.addEventListener('scroll', handleScroll, { passive: true });

    const unobserveContainer = observeElementResize(container, (entry) => {
      const width = entry.contentRect?.width ?? container.clientWidth;
      const height = entry.contentRect?.height ?? container.clientHeight;
      controller.onViewportResize(width, height);
    });
    const content = contentRef?.current ?? null;
    const unobserveContent =
      content && content !== container
        ? observeElementResize(content, (entry) => {
            const width = entry.contentRect?.width ?? content.clientWidth;
            const height = entry.contentRect?.height ?? content.clientHeight;
            controller.onContentResize(width, height);
          })
        : null;

    return () => {
      container.removeEventListener('scroll', handleScroll);
      unobserveContainer();
      unobserveContent?.();
      controller.dispose();
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    };
  }, [containerRef, contentRef, reversed, threshold]);

  React.useEffect(() => {
    controllerRef.current?.setActive(active);
  }, [active]);

  React.useEffect(() => {
    if (insetAdjustment === undefined) return;
    controllerRef.current?.onInsetChange(insetAdjustment, contentVersion);
  }, [contentVersion, insetAdjustment]);
}
