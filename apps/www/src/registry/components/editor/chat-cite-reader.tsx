'use client';

import { cn } from 'cn';
import { QuoteIcon } from 'lucide-react';
import { getEditableElement, nodesById, resolveDOMNode } from 'platejs';
import {
  createPromptCiteSelector,
  PROMPT_CITE_MAX_TEXT_LENGTH,
  type PromptCite,
  type PromptCiteSource,
} from 'platejs/ai/prompt';
import { isComposingKeyEvent } from 'platejs/dom';
import type { Editor } from 'platejs/react';
import * as React from 'react';
import { createPortal } from 'react-dom';

import { Button } from '@/components/ui/button';
import { observeResize } from '@/registry/lib/resize-observer';

import {
  createChatResizeScrollPinController,
  getChatScrollEndTop,
} from './chat-turn-metadata';
import {
  capturePromptCiteSelection,
  type PromptCiteSourceAnchor,
  pulseJumpTarget,
  resolvePromptCiteRange,
} from './prompt-cite-dom';

const VIEWPORT_PADDING = 8;
const CITE_BUTTON_HEIGHT = 30;
const CITE_BUTTON_WIDTH = 76;
const BLOCK_ANCHOR_HIGHLIGHT_MS = 2400;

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
  mobileLabel,
  source = 'assistant',
  sourceId,
  text,
  onCite,
  ...props
}: Omit<React.ComponentProps<typeof Button>, 'onClick'> & {
  label?: string;
  mobileLabel?: string;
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
        mobileLabel &&
          'max-sm:h-7 max-sm:w-auto max-sm:gap-1.5 max-sm:rounded-md max-sm:bg-muted/60 max-sm:px-2 max-sm:text-foreground/75 pointer-coarse:h-7 pointer-coarse:w-auto pointer-coarse:gap-1.5 pointer-coarse:rounded-md pointer-coarse:bg-muted/60 pointer-coarse:px-2 pointer-coarse:text-foreground/75',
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
      {mobileLabel && (
        <span className="hidden text-xs font-medium max-sm:inline pointer-coarse:inline">
          {mobileLabel}
        </span>
      )}
    </Button>
  );
}

const trimExcerpt = (text: string) =>
  text
    .replace(/\s+/g, ' ')
    .replace(/^[.…\s]+|[.…\s]+$/g, '')
    .trim();

const textOf = (element: Element) =>
  (element.textContent ?? '').replace(/\s+/g, ' ');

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
 */
export function jumpToEditorBlockAnchor(
  editor: Editor,
  target: Readonly<{
    blockId?: string;
    quote?: string;
    root?: ParentNode | null;
  }>
): boolean {
  const root = target.root ?? getEditableElement(editor);
  const quote = target.quote ? trimExcerpt(target.quote) : '';
  let element: HTMLElement | null = null;

  if (target.blockId) {
    const entry = nodesById(editor, target.blockId);

    try {
      element = entry ? resolveDOMNode(editor, entry.key) : null;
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

    const unobserveContainer = observeResize(container, (entry) => {
      const width = entry.contentRect?.width ?? container.clientWidth;
      const height = entry.contentRect?.height ?? container.clientHeight;
      controller.onViewportResize(width, height);
    });
    const content = contentRef?.current ?? null;
    const unobserveContent =
      content && content !== container
        ? observeResize(content, (entry) => {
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
