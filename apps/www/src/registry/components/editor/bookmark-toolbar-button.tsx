'use client';

import { BookmarkIcon, Check, Copy, HashIcon, Trash2Icon } from 'lucide-react';
import {
  blockOf,
  bookmarkCanSet,
  bookmarkCurrent,
  bookmarkFind,
  bookmarkJump,
  bookmarkList,
  BookmarkPlugin,
  bookmarkRemove,
  bookmarkRename,
  bookmarkSet,
  hasPlugin,
  isValidBookmarkSlug,
  normalizeBookmarkSlug,
  rangeOf,
  select,
  selectionOf,
  span,
  textOf,
} from 'platejs';
import { focusEditor, getEditableElement, mountedOf } from 'platejs/dom';
import {
  slotView,
  type Editor,
  type SlotProps,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useOptionalEditor,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Separator } from '@/components/ui/separator';
import {
  type BookmarkListItem,
  EMPTY_OVERLAY_STATE,
  measureBookmarkOverlay,
  type MeasuredBookmarkIndicator,
  type MeasuredOverlayState,
  POPOVER_GAP_PX,
  sameMeasuredOverlayState,
} from '@/registry/components/editor/bookmark-geometry';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useYieldFloatingToolbar } from '@/registry/components/editor/toolbar-overlay';
import { observeResize } from '@/registry/lib/resize-observer';

const stripLeadingHash = (value: string) => {
  const trimmed = value.trim();

  return trimmed.startsWith('#') ? trimmed.slice(1).trim() : trimmed;
};

type BookmarkIndicatorListener = (slug: string | null) => void;

const bookmarkIndicatorListeners = new Map<
  string,
  Set<BookmarkIndicatorListener>
>();

/** Open (or pass `null` to close) the edit-view bookmark ribbon popover for `slug`. */
export const openBookmarkIndicator = (
  editor: Pick<Editor, 'id'>,
  slug: string | null
): void => {
  const listeners = bookmarkIndicatorListeners.get(editor.id);

  if (!listeners) return;

  for (const listener of listeners) {
    listener(slug);
  }
};

function useCopyBookmarkLink(onError: (message: string | null) => void) {
  const [copiedSlug, setCopiedSlug] = React.useState<string | null>(null);
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    []
  );

  const copyLink = async (slug: string) => {
    const href = `#${slug}`;

    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      onError('Clipboard access is unavailable in this browser.');

      return;
    }

    try {
      await navigator.clipboard.writeText(href);
      onError(null);
      setCopiedSlug(slug);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        setCopiedSlug(null);
      }, 1600);
    } catch {
      onError(`Could not copy ${href} to the clipboard.`);
    }
  };

  return { copiedSlug, copyLink };
}

const readBookmarkItems = (editor: Editor): readonly BookmarkListItem[] =>
  hasPlugin(editor, BookmarkPlugin)
    ? bookmarkList(editor).map(({ href, key, slug, text }) => ({
        href,
        key: `${String(key)}:${slug}`,
        nodeKey: key,
        slug,
        text,
      }))
    : [];

const sameBookmarkItems = (
  previous: readonly BookmarkListItem[],
  next: readonly BookmarkListItem[]
) =>
  previous === next ||
  (previous.length === next.length &&
    previous.every(
      (item, index) =>
        item.key === next[index]?.key &&
        item.slug === next[index]?.slug &&
        item.text === next[index]?.text &&
        item.nodeKey === next[index]?.nodeKey
    ));
/**
 * Edit-view blue bookmark ribbon indicators anchored to each bookmarked block,
 * with a compact Copy link / Remove bookmark popover. Hidden in `@media print`.
 */
export function BookmarkOverlay({ mounted }: SlotProps) {
  const editableRef = React.useMemo(
    () => ({
      current:
        typeof HTMLDivElement !== 'undefined' &&
        mounted?.host instanceof HTMLDivElement
          ? mounted.host
          : null,
    }),
    [mounted]
  );
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const overlayRef = React.useRef<HTMLDivElement>(null);
  const popoverRef = React.useRef<HTMLDivElement>(null);
  const [openBookmark, setOpenBookmark] = React.useState<Readonly<{
    /** Whether the popover has been on screen since it was opened. */
    shown: boolean;
    slug: string;
  }> | null>(null);
  const openSlug = openBookmark?.slug ?? null;
  const [copyError, setCopyError] = React.useState<string | null>(null);
  const { copiedSlug, copyLink } = useCopyBookmarkLink(setCopyError);
  const [measured, setMeasured] =
    React.useState<MeasuredOverlayState>(EMPTY_OVERLAY_STATE);

  const bookmarks = useEditorSelector(readBookmarkItems, {
    dependsOn: ['document'],
    equalityFn: sameBookmarkItems,
  });

  React.useEffect(() => {
    let listeners = bookmarkIndicatorListeners.get(editor.id);

    if (!listeners) {
      listeners = new Set();
      bookmarkIndicatorListeners.set(editor.id, listeners);
    }

    const handleExternalOpen: BookmarkIndicatorListener = (slug) => {
      setCopyError(null);
      setOpenBookmark(slug === null ? null : { shown: false, slug });
    };

    listeners.add(handleExternalOpen);

    return () => {
      listeners.delete(handleExternalOpen);
      if (listeners.size === 0) bookmarkIndicatorListeners.delete(editor.id);
    };
  }, [editor.id]);

  React.useLayoutEffect(() => {
    if (bookmarks.length === 0) return undefined;

    const editable = editableRef.current;
    const overlay = overlayRef.current;

    if (!editable || !overlay) return undefined;

    const doc = editable.ownerDocument;
    const win = doc.defaultView;
    const rootNode = editable.getRootNode();
    const shadowRoot =
      typeof ShadowRoot === 'function' && rootNode instanceof ShadowRoot
        ? rootNode
        : null;
    let frameId = 0;

    const measure = () => {
      if (frameId !== 0) {
        cancelAnimationFrame(frameId);
        frameId = 0;
      }

      const { clippingAncestors, state } = measureBookmarkOverlay({
        bookmarks,
        editable,
        editor,
        overlay,
        popoverOffsetHeight: popoverRef.current?.offsetHeight,
      });

      setMeasured((previous) =>
        sameMeasuredOverlayState(previous, state) ? previous : state
      );

      return clippingAncestors;
    };

    const scheduleMeasure = () => {
      if (frameId !== 0) return;
      frameId = requestAnimationFrame(() => {
        frameId = 0;
        measure();
      });
    };

    const handleScroll = (event: Event) => {
      const { target } = event;
      const NodeCtor = win?.Node ?? Node;

      if (
        target &&
        target !== doc &&
        target !== win &&
        target !== shadowRoot &&
        target instanceof NodeCtor &&
        !target.contains(editable) &&
        !target.contains(overlay) &&
        !editable.contains(target)
      ) {
        return;
      }

      measure();
    };

    const initialClipAncestors = measure();
    const intermediateWrappers: HTMLElement[] = [];

    for (
      let parent = editable.parentElement;
      parent &&
      parent !== doc.body &&
      parent !== doc.documentElement &&
      !parent.contains(overlay);
      parent = parent.parentElement
    ) {
      intermediateWrappers.push(parent);
    }

    const stopResize = observeResize(
      [editable, overlay, ...intermediateWrappers, ...initialClipAncestors],
      scheduleMeasure
    );

    const mutationObserver =
      typeof MutationObserver === 'function'
        ? new MutationObserver(scheduleMeasure)
        : null;

    mutationObserver?.observe(editable, {
      attributes: true,
      childList: true,
      subtree: true,
    });

    const scrollTarget: EventTarget = win ?? doc;
    const visualViewport = win?.visualViewport ?? null;

    win?.addEventListener('resize', scheduleMeasure);
    scrollTarget.addEventListener('scroll', handleScroll, {
      capture: true,
      passive: true,
    });
    shadowRoot?.addEventListener('scroll', handleScroll, {
      capture: true,
      passive: true,
    });
    visualViewport?.addEventListener('scroll', handleScroll);
    visualViewport?.addEventListener('resize', scheduleMeasure);

    return () => {
      if (frameId !== 0) cancelAnimationFrame(frameId);
      stopResize();
      mutationObserver?.disconnect();
      win?.removeEventListener('resize', scheduleMeasure);
      scrollTarget.removeEventListener('scroll', handleScroll, true);
      shadowRoot?.removeEventListener('scroll', handleScroll, true);
      visualViewport?.removeEventListener('scroll', handleScroll);
      visualViewport?.removeEventListener('resize', scheduleMeasure);
    };
  }, [bookmarks, editableRef, editor]);

  const visibleMeasured = bookmarks.length === 0 ? [] : measured.indicators;
  const activeClip = bookmarks.length === 0 ? null : measured.clip;
  const activeItem = openSlug
    ? (visibleMeasured.find(
        (item) => item.slug.toLowerCase() === openSlug.toLowerCase()
      ) ?? null)
    : null;

  const popoverShown = activeItem !== null;

  useYieldFloatingToolbar(popoverShown);

  // `openBookmarkIndicator` may target a bookmark that is still off-screen, so
  // only a popover that was shown closes when its bookmark leaves the view.
  if (openBookmark && openBookmark.shown !== popoverShown) {
    setOpenBookmark(popoverShown ? { ...openBookmark, shown: true } : null);
  }

  React.useEffect(() => {
    if (!openSlug) return undefined;

    const doc = editableRef.current?.ownerDocument ?? document;

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;

      if (
        target &&
        (popoverRef.current?.contains(target) ||
          overlayRef.current?.contains(target))
      ) {
        return;
      }

      setOpenBookmark(null);
      setCopyError(null);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setOpenBookmark(null);
      setCopyError(null);
      focusEditor(editor);
    };

    doc.addEventListener('pointerdown', handlePointerDown, true);
    doc.addEventListener('keydown', handleKeyDown);

    return () => {
      doc.removeEventListener('pointerdown', handlePointerDown, true);
      doc.removeEventListener('keydown', handleKeyDown);
    };
  }, [editableRef, editor, openSlug]);

  if (!hasPlugin(editor, BookmarkPlugin) || bookmarks.length === 0) return null;

  const handleRemove = (slug: string) => {
    if (editor.readOnly) return;

    bookmarkRemove(editor, slug);
    setOpenBookmark(null);
    setCopyError(null);
    focusEditor(editor);
  };

  const renderIndicator = (item: MeasuredBookmarkIndicator) => {
    const isOpen = activeItem?.slug.toLowerCase() === item.slug.toLowerCase();
    const left = activeClip ? item.left - activeClip.left : item.left;
    const top = activeClip
      ? item.indicatorTop - activeClip.top
      : item.indicatorTop;

    return (
      <button
        key={item.key}
        aria-expanded={isOpen}
        aria-label={`Bookmark #${item.slug}`}
        className="pointer-events-auto absolute z-20 flex size-5 items-center justify-center rounded-sm text-blue-600 transition-colors hover:bg-blue-500/10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden dark:text-blue-400"
        data-bookmark-indicator={item.slug}
        data-slot="bookmark-indicator"
        data-state={isOpen ? 'open' : 'closed'}
        style={{ left, top }}
        title={`Bookmark #${item.slug}`}
        type="button"
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setCopyError(null);
          setOpenBookmark((current) =>
            current?.slug.toLowerCase() === item.slug.toLowerCase()
              ? null
              : { shown: true, slug: item.slug }
          );
        }}
        onMouseDown={(event) => {
          event.preventDefault();
        }}
      >
        <span
          className="inline-flex items-center justify-center"
          style={
            item.iconScale < 0.99
              ? { transform: `scale(${item.iconScale})` }
              : undefined
          }
        >
          <BookmarkIcon className="size-3.5 fill-current" />
        </span>
      </button>
    );
  };

  const popoverMinLeft = activeClip ? activeClip.left + 4 : 0;
  const popoverLeft = Math.max(popoverMinLeft, activeItem?.left ?? 0);
  // `100%` is the popover's own width here, so it stays inside the right edge
  // whatever its content, and never moves past its left limit.
  const popoverShift =
    measured.popoverRight === null
      ? '0px'
      : `max(${popoverMinLeft - popoverLeft}px, min(0px, calc(${measured.popoverRight - popoverLeft}px - 100%)))`;

  return (
    <div
      ref={overlayRef}
      className="pointer-events-none relative h-0 w-full overflow-visible print:hidden"
      data-slot="bookmark-overlay"
    >
      {activeClip ? (
        <div
          className="pointer-events-none absolute overflow-hidden"
          data-slot="bookmark-clip"
          style={{
            height: activeClip.height,
            left: activeClip.left,
            top: activeClip.top,
            width: activeClip.width,
          }}
        >
          {visibleMeasured.map(renderIndicator)}
        </div>
      ) : (
        visibleMeasured.map(renderIndicator)
      )}

      {activeItem && (
        <div
          ref={popoverRef}
          className="pointer-events-auto absolute z-50 flex max-w-[calc(100vw-1.5rem)] flex-col gap-1 rounded-xl border border-border/80 bg-popover p-1 text-sm text-popover-foreground shadow-[0_12px_28px_-6px_rgba(0,0,0,0.12),0_2px_6px_-1px_rgba(0,0,0,0.06)] dark:shadow-[0_12px_28px_-6px_rgba(0,0,0,0.45)] print:hidden"
          data-bookmark-popover={activeItem.slug}
          data-editor-keep-selection-visible=""
          data-slot="bookmark-popover"
          role="toolbar"
          aria-label={`Bookmark #${activeItem.slug} actions`}
          style={{
            left: popoverLeft,
            top: activeItem.popoverAbove
              ? activeItem.top - POPOVER_GAP_PX
              : activeItem.bottom + POPOVER_GAP_PX,
            transform: `translate(${popoverShift}, ${activeItem.popoverAbove ? '-100%' : '0px'})`,
          }}
        >
          <div className="flex items-center gap-0.5">
            <span className="flex min-w-0 items-center gap-1.5 px-2 text-sm">
              <BookmarkIcon className="size-3.5 shrink-0 fill-current text-blue-600 dark:text-blue-400" />
              {activeItem.text ? (
                <>
                  <span className="max-w-44 truncate font-medium text-foreground">
                    {activeItem.text}
                  </span>
                  <span className="shrink-0 font-mono text-xs text-muted-foreground">
                    {activeItem.href}
                  </span>
                </>
              ) : (
                <span className="shrink-0 font-mono text-xs font-medium text-foreground">
                  {activeItem.href}
                </span>
              )}
            </span>
            <Separator className="mx-0.5 h-4" orientation="vertical" />
            <Button
              aria-label="Copy link"
              className="rounded-md text-muted-foreground hover:text-foreground"
              size="icon-sm"
              title={copiedSlug === activeItem.slug ? 'Copied' : 'Copy link'}
              type="button"
              variant="ghost"
              onClick={() => {
                void copyLink(activeItem.slug);
              }}
              onMouseDown={(event) => {
                event.preventDefault();
              }}
            >
              {copiedSlug === activeItem.slug ? (
                <Check className="size-3.5" />
              ) : (
                <Copy className="size-3.5" />
              )}
            </Button>
            {!readOnly && (
              <Button
                aria-label="Remove bookmark"
                className="rounded-md text-muted-foreground hover:text-destructive"
                size="icon-sm"
                title="Remove bookmark"
                type="button"
                variant="ghost"
                onClick={() => {
                  handleRemove(activeItem.slug);
                }}
                onMouseDown={(event) => {
                  event.preventDefault();
                }}
              >
                <Trash2Icon className="size-3.5" />
              </Button>
            )}
          </div>
          {copyError && (
            <p className="px-1.5 text-xs text-destructive" role="alert">
              {copyError}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** Bookmark plugin configured with the edit-view blue ribbon indicator overlay. */
export const BookmarkKit = [
  BookmarkPlugin,
  slotView('afterEditable', BookmarkOverlay),
] as const;

export function BookmarkToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const editor = useOptionalEditor();

  if (!editor) {
    return (
      <ToolbarButton tooltip="Bookmark" {...props} disabled isDropdown>
        <BookmarkIcon />
      </ToolbarButton>
    );
  }

  return <MountedBookmarkToolbarButton {...props} />;
}

function readSuggestedBookmarkSlug(
  editor: ReturnType<typeof useEditor>,
  currentSlug: string | null
) {
  if (currentSlug) return currentSlug;

  const selRange = rangeOf(selectionOf(editor));
  const firstBlock = selRange ? blockOf(editor, selRange.anchor) : null;

  return firstBlock
    ? (normalizeBookmarkSlug(
        textOf(editor, firstBlock.key)
          .trim()
          .split(/\s+/u)
          .slice(0, 4)
          .join('_')
          .toLowerCase()
      ) ?? '')
    : '';
}

function MountedBookmarkToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const inputId = React.useId();
  const [open, setOpen] = React.useState(false);
  const [draftSlug, setDraftSlug] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const { copiedSlug, copyLink } = useCopyBookmarkLink(setError);

  useYieldFloatingToolbar(open);

  const snapshot = useEditorSelector(
    (current) => {
      const currentSlug = bookmarkCurrent(current)?.slug ?? null;

      return {
        bookmarks: readBookmarkItems(current),
        canSet: bookmarkCanSet(current),
        currentSlug,
        suggestedSlug: readSuggestedBookmarkSlug(current, currentSlug),
      };
    },
    { dependsOn: ['document', 'selection'] }
  );

  if (!hasPlugin(editor, BookmarkPlugin)) return null;

  const syncDomSelectionIfMissing = () => {
    if (selectionOf(editor)) return;

    const editable = getEditableElement(editor);
    const domSelection = editable?.ownerDocument.getSelection();

    if (
      !editable ||
      !domSelection ||
      domSelection.rangeCount === 0 ||
      !editable.contains(domSelection.anchorNode)
    ) {
      return;
    }

    const mounted = mountedOf(editor);
    const anchor =
      mounted && domSelection.anchorNode
        ? mounted.view.fromDOM(
            domSelection.anchorNode,
            domSelection.anchorOffset,
            1
          )
        : null;
    const focus =
      mounted && domSelection.focusNode
        ? mounted.view.fromDOM(
            domSelection.focusNode,
            domSelection.focusOffset,
            1
          )
        : null;

    if (anchor && focus && !editor.readOnly) {
      editor.update(
        (tx) => {
          select(tx, span(anchor.pos, focus.pos, anchor.root));
        },
        { save: false }
      );
    }
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      syncDomSelectionIfMissing();
      const currentSlug = bookmarkCurrent(editor)?.slug ?? null;
      setDraftSlug(readSuggestedBookmarkSlug(editor, currentSlug));
    }
    setOpen(nextOpen);
    setError(null);
  };

  const handleSubmit = (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (editor.readOnly) return;

    const clean = stripLeadingHash(draftSlug);

    if (!isValidBookmarkSlug(clean)) {
      setError(
        'Use 1-40 letters, digits, or underscores starting with a letter (not bookmark_N).'
      );

      return;
    }
    const collision = bookmarkFind(editor, clean);

    if (
      collision &&
      (!snapshot.currentSlug ||
        collision.slug.toLowerCase() !== snapshot.currentSlug.toLowerCase())
    ) {
      setError(`Bookmark #${collision.slug} already exists in this document.`);

      return;
    }

    const ok = snapshot.currentSlug
      ? bookmarkRename(editor, snapshot.currentSlug, clean)
      : bookmarkSet(editor, clean);

    if (!ok) {
      setError('Place the cursor in a paragraph or heading to add a bookmark.');

      return;
    }

    setError(null);
    setOpen(false);
    focusEditor(editor);
  };

  const handleRemove = (slug: string) => {
    if (editor.readOnly) return;

    bookmarkRemove(editor, slug);
    setError(null);
    if (snapshot.currentSlug?.toLowerCase() === slug.toLowerCase()) {
      setDraftSlug('');
    }
  };

  const handleJump = (slug: string) => {
    bookmarkJump(editor, slug);
    setOpen(false);
  };

  return (
    <DropdownMenu open={open} onOpenChange={handleOpenChange} modal={false}>
      <DropdownMenuTrigger
        disabled={props.disabled}
        onPointerDown={() => {
          syncDomSelectionIfMissing();
        }}
      >
        <ToolbarButton
          tooltip={
            snapshot.currentSlug
              ? `Bookmark (#${snapshot.currentSlug})`
              : 'Bookmark'
          }
          {...props}
          data-bookmark-active={snapshot.currentSlug ? '' : undefined}
          data-slot="bookmark-toolbar-button"
          pressed={open || Boolean(snapshot.currentSlug)}
          onMouseDown={(event) => {
            props.onMouseDown?.(event);
            event.preventDefault();
          }}
          isDropdown
        >
          <BookmarkIcon
            className={
              snapshot.currentSlug ? 'fill-current text-foreground' : undefined
            }
          />
        </ToolbarButton>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        align="start"
        className="w-96 max-w-[calc(100vw-1.5rem)] p-3"
        onFinalFocus={(event) => {
          event.preventDefault();
          focusEditor(editor);
        }}
      >
        {!readOnly && (
          <>
            <form className="flex flex-col gap-2" onSubmit={handleSubmit}>
              <label
                className="text-xs font-medium text-muted-foreground"
                htmlFor={inputId}
              >
                {snapshot.currentSlug
                  ? `Rename #${snapshot.currentSlug}`
                  : 'Bookmark current block'}
              </label>
              <div className="flex items-center gap-1.5">
                <div className="relative flex-1">
                  <HashIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    id={inputId}
                    aria-invalid={error ? true : undefined}
                    className="h-8 pl-7 font-mono text-xs"
                    disabled={!snapshot.canSet}
                    placeholder="section_intro"
                    type="text"
                    value={draftSlug}
                    onChange={(event) => {
                      setDraftSlug(event.target.value);
                      if (error) setError(null);
                    }}
                    // Keep dropdown typeahead from swallowing typed slug characters.
                    onKeyDown={(event) => {
                      if (event.key !== 'Escape') event.stopPropagation();
                    }}
                  />
                </div>
                <Button
                  disabled={!snapshot.canSet || !draftSlug.trim()}
                  size="sm"
                  type="submit"
                  variant="secondary"
                >
                  {snapshot.currentSlug ? 'Rename' : 'Add'}
                </Button>
              </div>
              {snapshot.currentSlug &&
                (() => {
                  const activeSlug = snapshot.currentSlug;

                  return (
                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <Button
                        size="xs"
                        type="button"
                        variant="ghost"
                        onClick={() => {
                          void copyLink(activeSlug);
                        }}
                      >
                        {copiedSlug === activeSlug ? (
                          <Check className="size-3.5" />
                        ) : (
                          <Copy className="size-3.5" />
                        )}
                        <span>
                          {copiedSlug === activeSlug ? 'Copied' : 'Copy link'}
                        </span>
                      </Button>
                      <Button
                        className="text-destructive hover:text-destructive"
                        size="xs"
                        type="button"
                        variant="ghost"
                        onClick={() => {
                          handleRemove(activeSlug);
                        }}
                      >
                        <Trash2Icon className="size-3.5" />
                        <span>Remove</span>
                      </Button>
                    </div>
                  );
                })()}
              {error && (
                <p
                  className="text-xs text-destructive"
                  data-slot="bookmark-error"
                  role="alert"
                >
                  {error}
                </p>
              )}
            </form>
            <DropdownMenuSeparator className="my-2.5" />
          </>
        )}

        <div className="flex flex-col gap-1" data-slot="bookmark-list">
          <div className="text-xs font-medium text-muted-foreground">
            Bookmarks ({snapshot.bookmarks.length})
          </div>
          {snapshot.bookmarks.length === 0 ? (
            <p className="py-2 text-xs text-muted-foreground">
              No bookmarks in this document.
            </p>
          ) : (
            <div className="-mx-1.5 flex max-h-56 flex-col gap-0.5 overflow-y-auto">
              {snapshot.bookmarks.map((item) => {
                const isCurrent =
                  snapshot.currentSlug?.toLowerCase() ===
                  item.slug.toLowerCase();

                return (
                  <div
                    key={item.key}
                    className="flex items-center gap-1 rounded-md px-1.5 py-1 hover:bg-accent"
                    data-current={isCurrent ? '' : undefined}
                  >
                    <button
                      aria-label={`Jump to #${item.slug}`}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left text-sm focus-visible:outline-none"
                      type="button"
                      onClick={() => {
                        handleJump(item.slug);
                      }}
                    >
                      <BookmarkIcon className="size-3.5 shrink-0 fill-current text-blue-600 dark:text-blue-400" />
                      <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                        {item.text || item.href}
                      </span>
                      {item.text && (
                        <span className="shrink-0 font-mono text-xs text-muted-foreground">
                          {item.href}
                        </span>
                      )}
                    </button>
                    <Button
                      aria-label={`Copy link #${item.slug}`}
                      className="text-muted-foreground hover:text-foreground"
                      size="icon-xs"
                      title={copiedSlug === item.slug ? 'Copied' : 'Copy link'}
                      type="button"
                      variant="ghost"
                      onClick={() => {
                        void copyLink(item.slug);
                      }}
                    >
                      {copiedSlug === item.slug ? (
                        <Check className="size-3.5" />
                      ) : (
                        <Copy className="size-3.5" />
                      )}
                    </Button>
                    {!readOnly && (
                      <Button
                        aria-label={`Remove bookmark #${item.slug}`}
                        className="text-muted-foreground hover:text-destructive"
                        size="icon-xs"
                        title="Remove bookmark"
                        type="button"
                        variant="ghost"
                        onClick={() => {
                          handleRemove(item.slug);
                        }}
                      >
                        <Trash2Icon className="size-3.5" />
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
