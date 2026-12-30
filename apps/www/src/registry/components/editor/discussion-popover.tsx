'use client';

import { cn } from 'cn';
import {
  blockOf,
  ends,
  hasPlugin,
  type NodeKey,
  point,
  type Point,
  type Span,
} from 'platejs';
import {
  AuthoredPlugin,
  authoredChanges,
  authoredRanges,
  authoredReviewOf,
  authoredSetView,
} from 'platejs/authored';
import { useActiveAuthored } from 'platejs/authored/react';
import {
  commentsActiveIds,
  commentsAttachment,
  commentsCancel,
  commentsGetThread,
  commentsPendingRange,
  commentsSetActive,
  commentsSubscribeAttachments,
  commentsSubscribeThreads,
} from 'platejs/comments';
import { useActiveCommentIds, usePendingComment } from 'platejs/comments/react';
import {
  focusEditor as plateFocusEditor,
  getEditableElement,
  mountedOf,
  mountsOf,
  resolveDOMNode,
  scrollEditorIntoView,
} from 'platejs/dom';
import {
  type Editor,
  type SlotProps,
  useEditableClip,
  useEditor,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';
import { createPortal } from 'react-dom';

import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import {
  type CommentThreadActionHandler,
  CommentThreadCard,
  isFocusLostOrOnAncestor,
} from '@/registry/components/editor/comment';
import {
  commentAttachmentStart,
  compareDiscussionOrder,
  PendingCommentComposer,
} from '@/registry/components/editor/discussion-panel-model';
import {
  anchorRectsToEnclosingBlock,
  buildDiscussionMarginStyle,
  buildDiscussionPendingStyle,
  DISCUSSION_MARGIN_MIN_EDITABLE_WIDTH,
  DISCUSSION_MARGIN_MIN_NATURAL_PADDING_PX,
  DISCUSSION_MARGIN_MIN_VIEWPORT_WIDTH,
  DISCUSSION_MARGIN_SIDE_OFFSET_PX,
  isDiscussionMarginVariantEligible,
  resolveEnclosingBlockBounds,
  syncDiscussionHostAttr,
} from '@/registry/components/editor/discussion-shared';
import {
  type CommentItem,
  DISCUSSION_DOCUMENT_DEPENDENCIES,
  DISCUSSION_PAGE_SIZE,
  type DiscussionItem,
  type DiscussionSnapshot,
  type DiscussionTarget,
  NO_GROUPS,
  NO_IDS,
  PendingCommentFocusGuardProvider,
  readAuthoredViewMode,
  sameCommentAnchor,
  sameGroups,
  suggestionItemOf,
  SuggestionsInstalledContext,
  useCommentsPanelState,
  useDiscussionStore,
  useDiscussionThreadIndex,
  usePendingCommentHandoff,
} from '@/registry/components/editor/discussion-store';
import { SuggestionDiscussionCard } from '@/registry/components/editor/discussion-suggestion-card';
import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from '@/registry/components/editor/floating-popover';
import {
  softKeyboardUp,
  useCoarsePointer,
  useOverlayPortalContainer,
  useYieldFloatingToolbar,
  watchViewport,
} from '@/registry/components/editor/toolbar-overlay';
import { useVisibleAnchor } from '@/registry/hooks/use-visible-anchor';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

const rangeStart = (range: Span): Point => {
  const { from, root } = ends(range);
  return point(from, root);
};

const rangeEnd = (range: Span): Point => {
  const { root, to } = ends(range);
  return point(to, root);
};

const rangeEquals = (a: Span | null, b: Span | null): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.anchor.pos === b.anchor.pos &&
    a.anchor.root === b.anchor.root &&
    a.focus.pos === b.focus.pos &&
    a.focus.root === b.focus.root);

const resolveSuggestionDOMRange = (
  editable: HTMLElement | null,
  suggestionId: string
): Range | null => {
  if (!editable) return null;
  const escaped =
    typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape(suggestionId)
      : suggestionId.replaceAll('"', '\\"');
  const el = editable.querySelector<HTMLElement>(
    `[data-suggestion="${escaped}"]`
  );
  if (!el) return null;
  const domRange = el.ownerDocument.createRange();
  domRange.selectNodeContents(el);
  return domRange;
};

const resolveDOMRange = (editor: Editor, range: Span): Range | null => {
  const mounted = mountedOf(editor, { root: ends(range).root });
  if (!mounted) return null;
  const start = mounted.view.toDOM(rangeStart(range));
  const end = mounted.view.toDOM(rangeEnd(range));
  if (!start || !end) return null;
  const doc = mounted.host.ownerDocument;
  const domRange = doc.createRange();
  try {
    domRange.setStart(start[0], start[1]);
    domRange.setEnd(end[0], end[1]);
    return domRange;
  } catch {
    return null;
  }
};

const DISCUSSION_MARGIN_STYLE = buildDiscussionMarginStyle(
  'data-discussion-margin-active',
  '[data-discussion-popover]'
);

const DISCUSSION_PENDING_STYLE = buildDiscussionPendingStyle(
  'data-discussion-pending-active',
  '[data-discussion-popover]'
);

const NO_MARGIN = { margin: false, reserve: false };

/**
 * Whether an inline discussion opens in the right margin beside its text on
 * wide desktop pages, instead of in a popover below the text. Existing right
 * padding holds it with zero layout shift. Without that padding, only a new
 * comment (`allowReserve`) may reserve a margin, on wide default or demo
 * editors.
 */
const useMarginAnchor = (
  editableRef: React.RefObject<HTMLElement | null>,
  { allowReserve, enabled }: { allowReserve: boolean; enabled: boolean }
) => {
  const [state, setState] = React.useState<{
    margin: boolean;
    reserve: boolean;
  }>({ margin: false, reserve: false });
  const reservingRef = React.useRef(false);

  useIsomorphicLayoutEffect(() => {
    const editable = editableRef.current;
    const view = editable?.ownerDocument.defaultView;

    if (!allowReserve) reservingRef.current = false;
    if (!enabled || !editable || !view) {
      reservingRef.current = false;
      setState((previous) =>
        previous.margin || previous.reserve
          ? { margin: false, reserve: false }
          : previous
      );
      return undefined;
    }

    const measure = () => {
      const blockedVariant = !isDiscussionMarginVariantEligible(
        editable.dataset.variant
      );
      const isPaged = Boolean(editable.closest('[data-editor-paged]'));
      if (
        view.innerWidth < DISCUSSION_MARGIN_MIN_VIEWPORT_WIDTH ||
        blockedVariant ||
        isPaged
      ) {
        reservingRef.current = false;
        setState((previous) =>
          previous.margin || previous.reserve
            ? { margin: false, reserve: false }
            : previous
        );
        return;
      }

      const isReservingDom = Boolean(
        editable.parentElement?.querySelector(
          ':scope > [data-discussion-margin-reserve="true"]'
        )
      );
      const naturalPadding =
        !reservingRef.current &&
        !isReservingDom &&
        Number.parseFloat(view.getComputedStyle(editable).paddingRight) >=
          DISCUSSION_MARGIN_MIN_NATURAL_PADDING_PX;
      const canReserve =
        allowReserve &&
        !naturalPadding &&
        editable.clientWidth >= DISCUSSION_MARGIN_MIN_EDITABLE_WIDTH;
      const nextMargin = naturalPadding || canReserve;
      const nextReserve = canReserve;

      reservingRef.current = nextReserve;
      setState((previous) =>
        previous.margin === nextMargin && previous.reserve === nextReserve
          ? previous
          : { margin: nextMargin, reserve: nextReserve }
      );
    };
    const observer = new view.ResizeObserver(measure);

    observer.observe(editable);
    view.addEventListener('resize', measure);
    measure();

    return () => {
      observer.disconnect();
      view.removeEventListener('resize', measure);
    };
  }, [allowReserve, editableRef, enabled]);

  return enabled && (allowReserve || !state.reserve) ? state : NO_MARGIN;
};

const NARROW_VIEWPORT_QUERY = '(max-width: 639px)';

const matchNarrowViewport = (view: Window | null) =>
  view && 'matchMedia' in view ? view.matchMedia(NARROW_VIEWPORT_QUERY) : null;

/** Phone-width windows show discussions in a bottom sheet, not a popover. */
const useNarrowViewport = (view: Window | null) => {
  const subscribe = React.useCallback(
    (onChange: () => void) => {
      const query = matchNarrowViewport(view);

      query?.addEventListener('change', onChange);

      return () => query?.removeEventListener('change', onChange);
    },
    [view]
  );

  return React.useSyncExternalStore(
    subscribe,
    () => matchNarrowViewport(view)?.matches ?? false,
    () => false
  );
};

const CHILD_LAYER_SELECTOR =
  '[role="menu"], [role="listbox"], [role="alertdialog"]';
const SHEET_TOP_GAP_PX = 16;
const SHEET_MIN_HEIGHT_PX = 160;
const KEYBOARD_BOTTOM_INSET_PX = 120;
const COMMENT_TAP_MAX_MOVE_PX = 10;
const COMMENT_TAP_MAX_DURATION_MS = 350;

const sameViewportStyle = (
  left: React.CSSProperties | undefined,
  right: React.CSSProperties | undefined
) =>
  left === right ||
  (left !== undefined &&
    right !== undefined &&
    left.bottom === right.bottom &&
    left.left === right.left &&
    left.maxHeight === right.maxHeight &&
    left.maxWidth === right.maxWidth &&
    left.paddingBottom === right.paddingBottom &&
    left.right === right.right &&
    left.top === right.top &&
    left.transform === right.transform &&
    left.width === right.width);

const isInsideNestedCommentBoundary = (
  el: Element,
  editable: HTMLElement
): boolean => {
  let cur: Element | null = el;

  while (cur && cur !== editable) {
    if (
      cur.hasAttribute('data-editor-content-root-key') ||
      cur.hasAttribute('data-editor-root') ||
      cur.getAttribute('data-editor') === 'true' ||
      cur.matches('button, input, textarea, select')
    ) {
      return true;
    }

    cur = cur.parentElement;
  }

  return false;
};

const collectCommentIds = (
  commentEl: Element,
  editable: HTMLElement
): string[] => {
  const ids: string[] = [];
  let cur: Element | null = commentEl;

  while (cur && editable.contains(cur)) {
    const id = cur.getAttribute('data-comment-id');

    if (id && !ids.includes(id)) ids.push(id);
    cur = cur.parentElement?.closest('[data-comment-id]') ?? null;
  }

  return ids;
};

const hasExpandedDomSelection = (editable: HTMLElement): boolean => {
  const root = editable.getRootNode() as Document | ShadowRoot;
  const selection =
    'getSelection' in root
      ? root.getSelection()
      : editable.ownerDocument.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;

  return Boolean(
    range &&
    !range.collapsed &&
    selection?.toString() &&
    editable.contains(range.startContainer) &&
    editable.contains(range.endContainer)
  );
};

/**
 * A modal bottom sheet for phone-width windows. The native dialog traps focus,
 * keeps the page inert behind its backdrop and gives focus back on close.
 */
function DiscussionSheet({
  children,
  container,
  onDismiss,
  onFocus,
  onOpen,
  ref,
  title,
}: {
  children: React.ReactNode;
  container: Element | DocumentFragment;
  onDismiss: () => void;
  onFocus: React.FocusEventHandler<HTMLDivElement>;
  onOpen: () => void;
  ref: React.RefObject<HTMLDivElement | null>;
  title: string;
}) {
  const titleId = React.useId();
  const dialogRef = React.useRef<HTMLDialogElement>(null);
  const scrollBodyRef = React.useRef<HTMLDivElement>(null);
  const dismissRef = React.useRef(onDismiss);
  const openRef = React.useRef(onOpen);
  const [viewportStyle, setViewportStyle] = React.useState<
    React.CSSProperties | undefined
  >(undefined);

  useIsomorphicLayoutEffect(() => {
    dismissRef.current = onDismiss;
    openRef.current = onOpen;
  });

  // Closing before React removes the node lets the browser restore focus.
  // Run showModal before viewport measurement so dialog.offsetHeight is readable on frame 1.
  useIsomorphicLayoutEffect(() => {
    const dialog = dialogRef.current;

    if (!dialog) return undefined;

    try {
      if (!dialog.open) dialog.showModal();
    } catch {
      dialog.setAttribute('open', '');
    }
    ref.current?.focus({ preventScroll: true });
    openRef.current();

    // The panel fills the dialog, so only a backdrop tap targets the dialog.
    // Escape is the keyboard path, through `cancel`.
    const onBackdropClick = (event: MouseEvent) => {
      if (event.target === dialog) dismissRef.current();
    };

    dialog.addEventListener('click', onBackdropClick);

    return () => {
      dialog.removeEventListener('click', onBackdropClick);
      if (dialog.open) dialog.close();
    };
  }, [ref]);

  // Pin the top-layer dialog from visualViewport top instead of fixed bottom,
  // because iOS viewport-fit=cover anchors fixed bottom:0 to the large viewport
  // below doc.documentElement.clientHeight and buries the sheet behind the keyboard.
  useIsomorphicLayoutEffect(() => {
    const dialog = dialogRef.current;
    const doc = dialog?.ownerDocument;
    const view = doc?.defaultView;
    const vv = view?.visualViewport;

    if (!dialog || !doc || !view || !vv) return undefined;

    const unwatchViewport = watchViewport(doc);
    let revealFrame = 0;
    let settleFrame = 0;
    const settleTimers = new Set<ReturnType<typeof globalThis.setTimeout>>();

    const clearSettle = () => {
      view.cancelAnimationFrame(settleFrame);
      settleFrame = 0;
      for (const timer of settleTimers) globalThis.clearTimeout(timer);
      settleTimers.clear();
    };

    const revealFocusedControl = () => {
      const body = scrollBodyRef.current;
      const active = doc.activeElement;
      const ElementCtor = view.HTMLElement ?? HTMLElement;

      if (!body || !(active instanceof ElementCtor) || !body.contains(active)) {
        return;
      }

      const target =
        active.closest<HTMLElement>('[data-slot="comment-composer"]') ?? active;
      const bodyRect = body.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();

      if (targetRect.bottom > bodyRect.bottom) {
        body.scrollTop += Math.ceil(targetRect.bottom - bodyRect.bottom);
      } else if (targetRect.top < bodyRect.top) {
        body.scrollTop -= Math.ceil(bodyRect.top - targetRect.top);
      }
    };

    const scheduleReveal = () => {
      view.cancelAnimationFrame(revealFrame);
      revealFrame = view.requestAnimationFrame(() => {
        revealFrame = 0;
        revealFocusedControl();
      });
    };

    const syncViewport = () => {
      const layoutWidth = doc.documentElement.clientWidth || view.innerWidth;
      const visualWidth = Math.floor(vv.width);
      const left = Math.max(0, Math.round(vv.offsetLeft));
      const needsHorizontalPin =
        visualWidth > 0 &&
        (left > 0 ||
          Math.max(layoutWidth, doc.documentElement.scrollWidth) - visualWidth >
            1 ||
          vv.scale < 1);

      const layoutHeight = Math.max(
        doc.documentElement.clientHeight || 0,
        view.innerHeight || 0
      );
      const visualHeight = Math.floor(vv.height);
      const offsetTop = Math.max(0, Math.round(vv.offsetTop));
      const visualBottom = Math.max(0, offsetTop + visualHeight);
      const bottomInset = Math.max(0, Math.round(layoutHeight - visualBottom));
      const keyboardOpen =
        (vv.scale || 1) <= 1.05 &&
        (softKeyboardUp(doc) || bottomInset > KEYBOARD_BOTTOM_INSET_PX);
      const needsVerticalPin =
        visualHeight > 0 && (keyboardOpen || bottomInset > 1 || offsetTop > 1);
      const maxHeight = keyboardOpen
        ? Math.max(SHEET_MIN_HEIGHT_PX, visualHeight - SHEET_TOP_GAP_PX)
        : Math.max(
            SHEET_MIN_HEIGHT_PX,
            Math.min(
              Math.floor(visualHeight * 0.72),
              visualHeight - SHEET_TOP_GAP_PX
            )
          );
      const rawDialogHeight =
        dialog.offsetHeight || dialog.getBoundingClientRect().height;
      const measuredHeight =
        rawDialogHeight > 0
          ? Math.min(Math.ceil(rawDialogHeight), maxHeight)
          : 0;

      const nextStyle: React.CSSProperties | undefined =
        needsHorizontalPin || needsVerticalPin
          ? {
              ...(needsHorizontalPin
                ? {
                    left,
                    maxWidth: visualWidth,
                    right: 'auto',
                    width: visualWidth,
                  }
                : undefined),
              ...(needsVerticalPin
                ? measuredHeight > 0
                  ? {
                      bottom: 'auto',
                      maxHeight,
                      top: Math.max(
                        offsetTop + SHEET_TOP_GAP_PX,
                        visualBottom - measuredHeight
                      ),
                      ...(keyboardOpen ? { paddingBottom: 0 } : undefined),
                    }
                  : {
                      bottom: 'auto',
                      maxHeight,
                      top: visualBottom,
                      transform: 'translateY(-100%)',
                      ...(keyboardOpen ? { paddingBottom: 0 } : undefined),
                    }
                : undefined),
            }
          : undefined;

      setViewportStyle((current) =>
        sameViewportStyle(current, nextStyle) ? current : nextStyle
      );

      if (keyboardOpen) scheduleReveal();
    };

    const scheduleSettle = () => {
      clearSettle();
      settleFrame = view.requestAnimationFrame(() => {
        settleFrame = 0;
        syncViewport();
      });
      for (const delay of [150, 350]) {
        const timer = globalThis.setTimeout(() => {
          settleTimers.delete(timer);
          syncViewport();
        }, delay);
        settleTimers.add(timer);
      }
    };

    const onViewportChange = () => {
      syncViewport();
      scheduleSettle();
    };

    const onFocusIn = () => {
      syncViewport();
      scheduleSettle();
      scheduleReveal();
    };

    const ResizeObserverCtor = view.ResizeObserver ?? ResizeObserver;
    const observer = ResizeObserverCtor
      ? new ResizeObserverCtor(syncViewport)
      : null;

    syncViewport();
    scheduleSettle();
    observer?.observe(dialog);
    vv.addEventListener('resize', onViewportChange);
    vv.addEventListener('scroll', onViewportChange);
    view.addEventListener('resize', onViewportChange);
    view.addEventListener('scroll', onViewportChange);
    dialog.addEventListener('focusin', onFocusIn);

    return () => {
      clearSettle();
      view.cancelAnimationFrame(revealFrame);
      observer?.disconnect();
      unwatchViewport?.();
      vv.removeEventListener('resize', onViewportChange);
      vv.removeEventListener('scroll', onViewportChange);
      view.removeEventListener('resize', onViewportChange);
      view.removeEventListener('scroll', onViewportChange);
      dialog.removeEventListener('focusin', onFocusIn);
    };
  }, []);

  return createPortal(
    <dialog
      aria-labelledby={titleId}
      className={cn(
        'fixed inset-x-0 top-auto bottom-0 m-0 hidden max-h-[min(72dvh,calc(100dvh-4.5rem))] w-full max-w-none flex-col overflow-hidden overscroll-contain rounded-t-2xl border-0 bg-popover p-0 pb-[env(safe-area-inset-bottom)] text-popover-foreground shadow-xl ring-1 ring-border outline-none backdrop:bg-black/25 open:flex motion-reduce:animate-none',
        !viewportStyle?.transform &&
          'animate-in fade-in-0 [animation-duration:200ms] [animation-timing-function:cubic-bezier(0.32,0.72,0,1)] slide-in-from-bottom-4'
      )}
      data-discussion-popover=""
      data-discussion-sheet=""
      data-editor-keep-selection-visible
      style={viewportStyle}
      onCancel={(event) => {
        // Escape closes an open menu first, and the sheet decides itself.
        event.preventDefault();
        if (
          !event.currentTarget.ownerDocument.querySelector(CHILD_LAYER_SELECTOR)
        ) {
          onDismiss();
        }
      }}
      ref={dialogRef}
    >
      {/* WebKit collapses auto-height column-flex dialogs to 0px when flex children use flex-1 (flex-basis: 0%); flex-auto keeps intrinsic height while still shrinking to scroll under max-height. */}
      <div
        className="flex min-h-0 flex-auto flex-col outline-none"
        onFocus={onFocus}
        ref={ref}
        tabIndex={-1}
      >
        <div
          aria-hidden
          className="mx-auto mt-2.5 h-1 w-9 shrink-0 rounded-full bg-muted-foreground/25"
        />
        <div className="flex shrink-0 touch-none items-center justify-between border-b border-border/60 px-4 py-2.5">
          <h2 className="text-sm font-semibold" id={titleId}>
            {title}
          </h2>
          <Button
            aria-label="Close discussion"
            className="extend-touch-target -me-2 h-8 px-2.5 text-sm font-medium text-muted-foreground hover:text-foreground"
            onClick={onDismiss}
            size="sm"
            variant="ghost"
          >
            Done
          </Button>
        </div>
        <div
          className="min-h-0 flex-auto overflow-y-auto overscroll-contain"
          ref={scrollBodyRef}
        >
          {children}
        </div>
      </div>
    </dialog>,
    container
  );
}

const sheetTitleOf = (items: readonly DiscussionItem[]) => {
  const plural = items.length > 1;

  if (items.every((item) => item.kind === 'suggestion')) {
    return plural ? 'Suggestions' : 'Suggestion';
  }
  if (items.every((item) => item.kind === 'comment')) {
    return plural ? 'Comments' : 'Comment';
  }

  return 'Comments & suggestions';
};

function DiscussionCard({
  autoFocusReply = false,
  item,
  onDecisionApplied,
  onInteractionChange,
  onThreadAction,
}: {
  autoFocusReply?: boolean;
  item: DiscussionItem;
  onDecisionApplied: () => void;
  onInteractionChange?: (blocked: boolean) => void;
  onThreadAction?: CommentThreadActionHandler;
}) {
  return item.kind === 'comment' ? (
    <CommentThreadCard
      autoFocusReply={autoFocusReply}
      id={item.id}
      onInteractionChange={onInteractionChange}
      onThreadAction={onThreadAction}
    />
  ) : (
    <SuggestionDiscussionCard
      createdAt={item.createdAt}
      group={item.group}
      onDecisionApplied={onDecisionApplied}
      onInteractionChange={onInteractionChange}
      threadIds={item.threadIds}
    />
  );
}

function DiscussionPopover({
  activeSuggestionId,
  editableHost,
  editableRef,
  isPrimaryForRoot,
  setActiveSuggestionId,
  snapshot,
}: {
  activeSuggestionId: string | null;
  editableHost: HTMLDivElement | null;
  editableRef: React.RefObject<HTMLDivElement | null>;
  isPrimaryForRoot: boolean;
  setActiveSuggestionId?: (id: string | null) => void;
  snapshot: DiscussionSnapshot;
}) {
  const editor = useEditor();
  const presentationView = editor;
  const editableElement = editableHost ?? getEditableElement(editor);
  const store = useDiscussionStore();
  const threadIndex = useDiscussionThreadIndex();
  const popoverRef = React.useRef<HTMLDivElement>(null);
  const [commentsVersion, bumpCommentsVersion] = React.useReducer(
    (count: number) => count + 1,
    0
  );
  React.useEffect(() => {
    const stopAttachments = commentsSubscribeAttachments(
      presentationView,
      bumpCommentsVersion
    );
    const stopThreads = commentsSubscribeThreads(
      presentationView,
      bumpCommentsVersion
    );

    return () => {
      stopAttachments();
      stopThreads();
    };
  }, [presentationView]);
  const rawPending = usePendingComment();
  // React focus events bubble out of portals, so a menu opened from the
  // popover counts as a control inside it.
  const focusedControlRef = React.useRef<EventTarget | null>(null);
  // Safari focuses the popover itself, not a pressed button, so a press holds
  // the popover until the pointer is released.
  const pressingRef = React.useRef(false);
  const releasedPendingRef = React.useRef<typeof rawPending>(null);
  const commentsPanel = useCommentsPanelState(editor);
  const suppressSuggestions = commentsPanel.open && commentsPanel.suggestions;
  const rawActiveCommentIds = useActiveCommentIds();
  const activeCommentIds = isPrimaryForRoot ? rawActiveCommentIds : NO_IDS;
  const suggestions = React.useContext(SuggestionsInstalledContext);
  const targetKey = snapshot.target?.blockKey ?? null;
  const threads = threadIndex.groupThreads;
  // An edit before a change can move its range and keep its revision, so the
  // anchor reads each range through its own selector.
  const commentAnchor = useEditorSelector(
    (current) => {
      void commentsVersion;
      if (!isPrimaryForRoot || commentsPanel.open) return null;
      for (const id of activeCommentIds) {
        const attachment = commentsAttachment(presentationView, id);
        if (attachment?.type === 'range' && attachment.status === 'attached') {
          if (
            threadIndex.areaBlockIndexOf(rangeStart(attachment.range)) !==
            undefined
          ) {
            return { changeId: null, range: attachment.range };
          }
          continue;
        }
        if (
          attachment?.type === 'change' &&
          hasPlugin(current, AuthoredPlugin) &&
          attachment.status === 'pending'
        ) {
          for (const location of attachment.locations) {
            if (
              threadIndex.areaBlockIndexOf(rangeStart(location.range)) !==
              undefined
            ) {
              return {
                changeId: location.changeId,
                range: location.range,
              };
            }
          }
          if (
            attachment.locations.length === 0 &&
            attachment.activeChangeId !== null
          ) {
            const ranges = authoredRanges(current, attachment.activeChangeId);
            if (
              ranges.some(
                (range) =>
                  threadIndex.areaBlockIndexOf(rangeStart(range)) !== undefined
              )
            ) {
              return {
                changeId: attachment.activeChangeId,
                range: null,
              };
            }
          }
        }
      }
      return null;
    },
    {
      dependsOn: DISCUSSION_DOCUMENT_DEPENDENCIES,
      equalityFn: sameCommentAnchor,
    }
  );
  const changeId = commentsPanel.open
    ? null
    : (commentAnchor?.changeId ?? null);
  // Open cards read their summaries after each commit, so the revision a
  // decision sends stays current when another block changes the card. A
  // thread opened alone, such as from a list, opens its change's card.
  const activeGroups = useEditorSelector(
    (current) => {
      if (!isPrimaryForRoot || !suggestions || suppressSuggestions) {
        return NO_GROUPS;
      }
      const activeGroup = activeSuggestionId
        ? (authoredChanges(current).find((c) => c.id === activeSuggestionId) ??
          null)
        : null;

      if (activeGroup) {
        const range =
          authoredRanges(current, activeGroup.id)[0] ??
          activeGroup.parts[0]?.base;
        const rawRoot = editableRef.current?.dataset.editorRoot;
        const areaRoot = rawRoot && rawRoot !== 'main' ? rawRoot : undefined;

        if (
          !range ||
          threadIndex.areaBlockIndexOf(rangeStart(range)) !== undefined ||
          ends(range).root === areaRoot
        ) {
          return [activeGroup];
        }
      }

      const commentGroup = changeId
        ? (authoredChanges(current).find((c) => c.id === changeId) ?? null)
        : null;

      return commentGroup ? [commentGroup] : NO_GROUPS;
    },
    {
      dependsOn: DISCUSSION_DOCUMENT_DEPENDENCIES,
      equalityFn: sameGroups,
    }
  );
  const activeGroupId = activeGroups[0]?.id;
  const activeSuggestionRange = useEditorSelector(
    (current) =>
      activeGroupId
        ? (authoredRanges(current, activeGroupId)[0] ??
          authoredChanges(current).find((c) => c.id === activeGroupId)?.parts[0]
            ?.base ??
          null)
        : null,
    {
      dependsOn: DISCUSSION_DOCUMENT_DEPENDENCIES,
      equalityFn: (a, b) => rangeEquals(a, b),
    }
  );
  const targetGroups = useEditorSelector(
    (current) => {
      if (!suggestions || !targetKey || suppressSuggestions) {
        return NO_GROUPS;
      }

      return authoredReviewOf(current, targetKey);
    },
    {
      dependsOn: DISCUSSION_DOCUMENT_DEPENDENCIES,
      equalityFn: sameGroups,
    }
  );
  const activeThreadCreatedAt = useEditorSelector(
    () => {
      void commentsVersion;
      return new Map(
        activeCommentIds.flatMap((id) => {
          const createdAt = threadIndex.threadBlocks.has(id)
            ? commentsGetThread(presentationView, id)?.createdAt
            : undefined;

          return createdAt ? [[id, createdAt] as const] : [];
        })
      );
    },
    {
      dependsOn: DISCUSSION_DOCUMENT_DEPENDENCIES,
      equalityFn: (a, b) => {
        if (a.size !== b.size) return false;
        for (const [key, value] of a) {
          if (b.get(key) !== value) return false;
        }
        return true;
      },
    }
  );
  const activeItems: DiscussionItem[] = React.useMemo(() => {
    const activeOrder = new Map(
      activeCommentIds.map((id, index) => [id, index])
    );

    return [
      ...activeCommentIds.flatMap((id): readonly CommentItem[] => {
        const blockKeys = threadIndex.threadBlocks.get(id);
        const createdAt = activeThreadCreatedAt.get(id);
        if (!blockKeys || !createdAt) return [];

        return [
          {
            blockKeys,
            createdAt: new Date(createdAt),
            id,
            kind: 'comment' as const,
          },
        ];
      }),
      ...activeGroups.map((group) => suggestionItemOf(threads, group)),
    ].sort(
      (left, right) =>
        (activeOrder.get(left.id) ?? activeCommentIds.length) -
        (activeOrder.get(right.id) ?? activeCommentIds.length)
    );
  }, [
    activeCommentIds,
    activeGroups,
    activeThreadCreatedAt,
    threadIndex.threadBlocks,
    threads,
  ]);
  const targetOrderRevision = useEditorSelector(
    (current) => (targetKey ? current.state.version : null),
    { dependsOn: DISCUSSION_DOCUMENT_DEPENDENCIES }
  );
  const blockThreadIds = targetKey
    ? (threadIndex.blockThreads.get(targetKey) ?? NO_IDS)
    : NO_IDS;
  const targetThreadCreatedAt = useEditorSelector(
    () =>
      new Map(
        blockThreadIds.flatMap((id) => {
          const createdAt = commentsGetThread(presentationView, id)?.createdAt;

          return createdAt ? [[id, createdAt] as const] : [];
        })
      ),
    {
      dependsOn: DISCUSSION_DOCUMENT_DEPENDENCIES,
      equalityFn: (left, right) =>
        left.size === right.size &&
        [...left].every(([id, createdAt]) => right.get(id) === createdAt),
    }
  );
  const targetItems = React.useMemo(() => {
    void targetOrderRevision;
    if (!targetKey) return [];
    const startOf = (item: DiscussionItem) => {
      if (item.kind === 'comment') {
        return commentAttachmentStart(
          commentsAttachment(presentationView, item.id)
        );
      }

      const range = hasPlugin(presentationView, AuthoredPlugin)
        ? (authoredRanges(presentationView, item.id)[0] ??
          authoredChanges(presentationView).find((c) => c.id === item.id)
            ?.parts[0]?.base)
        : undefined;

      return range ? rangeStart(range) : null;
    };

    const blockComments = blockThreadIds.flatMap(
      (id): readonly CommentItem[] => {
        const createdAt = targetThreadCreatedAt.get(id);
        if (!createdAt) return [];

        return [
          {
            blockKeys: threadIndex.threadBlocks.get(id) ?? [],
            createdAt: new Date(createdAt),
            id,
            kind: 'comment' as const,
          },
        ];
      }
    );

    return [
      ...blockComments,
      ...targetGroups.map((group) => suggestionItemOf(threads, group)),
    ]
      .map((item) => ({
        createdAt: item.createdAt,
        item,
        start: startOf(item),
      }))
      .sort(compareDiscussionOrder)
      .map(({ item }) => item);
  }, [
    blockThreadIds,
    presentationView,
    targetGroups,
    targetKey,
    targetOrderRevision,
    targetThreadCreatedAt,
    threadIndex.threadBlocks,
    threads,
  ]);
  const pendingRange = useEditorSelector(
    () => {
      if (!rawPending || !isPrimaryForRoot) return null;

      const range = commentsPendingRange(presentationView);

      return range &&
        threadIndex.areaBlockIndexOf(rangeStart(range)) !== undefined
        ? range
        : null;
    },
    {
      dependsOn: 'document',
      equalityFn: (a, b) => rangeEquals(a, b),
    }
  );
  const pending = pendingRange ? rawPending : null;
  const effectivePending =
    commentsPanel.open && commentsPanel.composer ? null : pending;
  const effectivePendingRange = effectivePending ? pendingRange : null;
  const visibleActiveItems = React.useMemo(
    () =>
      commentsPanel.open
        ? suppressSuggestions
          ? []
          : activeItems.filter((item) => item.kind !== 'comment')
        : activeItems,
    [activeItems, commentsPanel.open, suppressSuggestions]
  );
  const visibleTargetItems = React.useMemo(
    () =>
      commentsPanel.open
        ? suppressSuggestions
          ? []
          : targetItems.filter((item) => item.kind !== 'comment')
        : targetItems,
    [commentsPanel.open, suppressSuggestions, targetItems]
  );
  const pendingId = effectivePending?.id ?? null;
  const {
    activeThreadId: activeHandoffThreadId,
    clearHandoff,
    handoff: submitHandoff,
    markFocusHandled,
    onCreated: handlePendingCreated,
    onSubmitFailed: handlePendingSubmitFailed,
    onSubmitStart: handlePendingSubmitStart,
  } = usePendingCommentHandoff({
    activeCommentIds,
    pending: effectivePending,
  });
  const target =
    !effectivePending && visibleActiveItems.length === 0
      ? snapshot.target
      : null;
  const [pagination, setPagination] = React.useState<{
    count: number;
    targetKey: NodeKey | null;
  }>({ count: DISCUSSION_PAGE_SIZE, targetKey });
  const visibleCount =
    pagination.targetKey === targetKey
      ? pagination.count
      : DISCUSSION_PAGE_SIZE;
  const shownItems =
    visibleActiveItems.length > 0
      ? visibleActiveItems
      : visibleTargetItems.slice(0, visibleCount);
  const view = useEditorSelector(readAuthoredViewMode, {});
  const preview = view?.startsWith('preview:') ?? false;
  // A suggestion's ranges are places of the stored document, so a preview
  // anchors on the block whose trigger was pressed last, and only while that
  // block still maps to the open card in the active view.
  const previewHidesRange =
    preview &&
    !effectivePendingRange &&
    (!commentsPanel.open && commentAnchor
      ? commentAnchor.changeId !== null
      : Boolean(activeSuggestionRange));
  const shownTrigger = useEditorSelector(
    (current) => {
      const key = snapshot.lastTrigger;

      if (!previewHidesRange || !key) return null;
      if (!hasPlugin(current, AuthoredPlugin)) return null;

      const openId = changeId
        ? authoredChanges(current).find((c) => c.id === changeId)?.id
        : activeGroupId;

      if (!openId) return null;

      return authoredReviewOf(current, key).some((c) => c.id === openId)
        ? key
        : null;
    },
    { dependsOn: DISCUSSION_DOCUMENT_DEPENDENCIES }
  );

  // Editing and Proposed can give a block one key, and a pressed block
  // belongs to the view it was pressed in.
  useIsomorphicLayoutEffect(() => {
    store.forgetTrigger();
  }, [store, view]);

  const anchorRange = previewHidesRange
    ? null
    : (effectivePendingRange ??
      (commentsPanel.open ? null : commentAnchor?.range) ??
      activeSuggestionRange ??
      null);
  const { margin: marginAnchor, reserve: reserveMargin } = useMarginAnchor(
    editableRef,
    {
      allowReserve:
        Boolean(effectivePending) ||
        (Boolean(submitHandoff?.keepMargin) && activeHandoffThreadId !== null),
      enabled:
        !commentsPanel.open &&
        (anchorRange !== null || Boolean(target?.anchor)),
    }
  );
  const focusEditor = React.useCallback(() => {
    if (!plateFocusEditor(editor)) {
      editableRef.current?.focus({ preventScroll: true });
    }
  }, [editableRef, editor]);
  // Resolving or removing a thread unmounts the control that held focus.
  const restoreFocusAfterThreadAction = React.useCallback(() => {
    requestAnimationFrame(() => {
      const editable = editableRef.current;

      if (
        editable &&
        isFocusLostOrOnAncestor(editable, editable.ownerDocument.activeElement)
      ) {
        editable.focus({ preventScroll: true });
      }
    });
  }, [editableRef]);
  const anchorRangeKey = useEditorSelector(
    (current) => {
      if (!anchorRange) return null;

      for (const id of activeCommentIds) {
        const mapped = threadIndex.threadBlocks.get(id)?.[0];
        if (mapped) return mapped;
      }

      return blockOf(current, rangeStart(anchorRange))?.key ?? null;
    },
    { dependsOn: DISCUSSION_DOCUMENT_DEPENDENCIES }
  );
  const anchorRangeEndKey = useEditorSelector(
    (current) => {
      if (!anchorRange) return null;

      return blockOf(current, rangeEnd(anchorRange))?.key ?? null;
    },
    { dependsOn: DISCUSSION_DOCUMENT_DEPENDENCIES }
  );
  const clip = useEditableClip({ editableRef });
  const anchorBlockKey = previewHidesRange ? shownTrigger : anchorRangeKey;
  const targetElement = target?.anchor ?? null;
  const targetBlockKey = target?.blockKey ?? null;
  const measureAnchor = React.useMemo(() => {
    // Only expand to enclosing block bounds while part of the anchor itself is
    // visible; otherwise keep its raw rects so a scrolled-off comment or block
    // trigger hides even while sibling lines remain visible.
    const clearEnclosingBlock = (
      rects: readonly DOMRectReadOnly[],
      ...bounds: Parameters<typeof resolveEnclosingBlockBounds>
    ) => {
      const editable = editableRef.current;
      const editableRect = editable?.isConnected
        ? editable.getBoundingClientRect()
        : null;
      const visible = clip(rects).some(
        (rect) =>
          !editableRect ||
          editableRect.height <= 0 ||
          (rect.bottom > editableRect.top && rect.top < editableRect.bottom)
      );

      return visible
        ? anchorRectsToEnclosingBlock(
            rects,
            resolveEnclosingBlockBounds(...bounds),
            editable?.ownerDocument.defaultView
          )
        : rects;
    };

    const projectToMargin = (rects: readonly DOMRectReadOnly[]) => {
      const editable = editableRef.current;

      if (!editable || rects.length === 0) return rects;

      const editableRect = editable.getBoundingClientRect();
      const contentRight =
        editableRect.right -
        Number.parseFloat(getComputedStyle(editable).paddingRight);
      const clippedEditable = clip([editableRect])[0];
      const maxX = (clippedEditable?.right ?? editableRect.right) - 1;
      const anchorX = Math.min(contentRight, maxX);

      return [...rects]
        .sort((left, right) => left.top - right.top)
        .map((rect) =>
          DOMRectReadOnly.fromRect({
            height: rect.height,
            width: 0,
            x: anchorX,
            y: rect.top,
          })
        );
    };

    if (targetElement) {
      return () => {
        const triggerRect = targetElement.getBoundingClientRect();

        if (marginAnchor) {
          return projectToMargin([triggerRect]);
        }

        return clearEnclosingBlock([triggerRect], null, {
          startFallback: targetBlockKey
            ? resolveDOMNode(editor, targetBlockKey)
            : null,
        });
      };
    }

    const range = anchorRange;
    const anchorSuggestionId = activeGroupId ?? changeId ?? null;

    if (!range) {
      if (anchorBlockKey) {
        return () => {
          const block = resolveDOMNode(editor, anchorBlockKey);

          return block ? [block.getBoundingClientRect()] : [];
        };
      }
      if (anchorSuggestionId && !preview) {
        return () => {
          const domRange = resolveSuggestionDOMRange(
            editableRef.current,
            anchorSuggestionId
          );
          if (domRange) {
            const rects = Array.from(domRange.getClientRects()).filter(
              ({ height, width }) => height > 0 || width > 0
            );
            if (rects.length > 0) return rects;
            return [domRange.getBoundingClientRect()];
          }
          return editableRef.current
            ? [editableRef.current.getBoundingClientRect()]
            : [];
        };
      }
      return null;
    }

    const measureRange = () => {
      const startBlock = blockOf(editor, rangeStart(range));
      const endBlock = blockOf(editor, rangeEnd(range));

      if (
        startBlock &&
        endBlock &&
        startBlock.key === endBlock.key &&
        editor.state.schema.nodes[startBlock.node.type]?.void === true
      ) {
        const blockEl =
          resolveDOMNode(editor, startBlock.key) ??
          (anchorBlockKey ? resolveDOMNode(editor, anchorBlockKey) : null);
        const blockRect = blockEl?.getBoundingClientRect();

        if (blockRect && (blockRect.height > 0 || blockRect.width > 0)) {
          return [blockRect];
        }
      }

      const domRange =
        range.anchor.pos === range.focus.pos && anchorSuggestionId
          ? (resolveSuggestionDOMRange(
              editableRef.current,
              anchorSuggestionId
            ) ?? resolveDOMRange(editor, range))
          : resolveDOMRange(editor, range);
      const lines = domRange
        ? Array.from(domRange.getClientRects()).filter(
            ({ height, width }) => height > 0 || width > 0
          )
        : [];
      const rangeRect =
        lines.length === 0 ? domRange?.getBoundingClientRect() : undefined;
      const paintedRects =
        lines.length > 0
          ? lines.reverse()
          : rangeRect && (rangeRect.height > 0 || rangeRect.width > 0)
            ? [rangeRect]
            : [];

      if (paintedRects.length > 0) {
        if (marginAnchor) return paintedRects;

        return clearEnclosingBlock(paintedRects, domRange, {
          endFallback: anchorRangeEndKey
            ? resolveDOMNode(editor, anchorRangeEndKey)
            : null,
          startFallback: anchorBlockKey
            ? resolveDOMNode(editor, anchorBlockKey)
            : null,
        });
      }

      const trigger = anchorBlockKey
        ? store.getBlockTrigger(anchorBlockKey)
        : null;

      if (trigger) return [trigger.getBoundingClientRect()];

      return rangeRect ? [rangeRect] : [];
    };

    if (!marginAnchor) return measureRange;

    // Project every text line to the margin's left edge without pre-clip
    // shifting or clamping, so `useVisibleAnchor` clips scrolled ranges
    // accurately before Floating UI applies `alignOffset`.
    return () => projectToMargin(measureRange());
  }, [
    activeGroupId,
    anchorBlockKey,
    anchorRange,
    anchorRangeEndKey,
    changeId,
    clip,
    editableRef,
    editor,
    marginAnchor,
    preview,
    store,
    targetBlockKey,
    targetElement,
  ]);
  const autoFocusThreadId =
    !effectivePending &&
    submitHandoff?.focusPending &&
    activeHandoffThreadId !== null &&
    visibleActiveItems.some(
      (item) => item.kind === 'comment' && item.id === activeHandoffThreadId
    )
      ? activeHandoffThreadId
      : null;
  const { anchor: anchorElement, hidden } = useVisibleAnchor({
    editableRef,
    keepShown: () => {
      const focusedControl = focusedControlRef.current;

      if (pressingRef.current) return true;
      if (
        Boolean(effectivePending) &&
        releasedPendingRef.current !== effectivePending
      ) {
        return true;
      }
      if (submitHandoff?.focusPending) {
        return true;
      }
      if (!focusedControl) return false;

      let active = editableRef.current?.ownerDocument.activeElement ?? null;

      while (active?.shadowRoot?.activeElement) {
        active = active.shadowRoot.activeElement;
      }

      return focusedControl === active;
    },
    measure: measureAnchor,
    union: !marginAnchor && !targetElement,
  });
  const open = Boolean(
    anchorElement &&
    (effectivePending ||
      visibleActiveItems.length > 0 ||
      visibleTargetItems.length > 0)
  );
  const openRef = React.useRef(open);
  const showingTargetRef = React.useRef<DiscussionTarget | null>(null);
  const blockedInteractionsRef = React.useRef<Set<string>>(new Set());
  const [placedAnchor, setPlacedAnchor] = React.useState<object | null>(null);
  const handledFocusThreadRef = React.useRef<string | null>(null);
  const scrolledHandoffThreadRef = React.useRef<string | null>(null);

  useIsomorphicLayoutEffect(() => {
    if (!autoFocusThreadId) {
      scrolledHandoffThreadRef.current = null;
      return;
    }
    if (scrolledHandoffThreadRef.current === autoFocusThreadId) return;
    scrolledHandoffThreadRef.current = autoFocusThreadId;

    if (anchorRange) {
      const start = rangeStart(anchorRange);
      void scrollEditorIntoView(editor, start);
      return;
    }

    if (anchorBlockKey) {
      const block = resolveDOMNode(editor, anchorBlockKey);

      if (block instanceof Element) {
        block.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    }
  }, [anchorBlockKey, anchorRange, autoFocusThreadId, editor]);

  React.useEffect(() => {
    const targetThreadId = submitHandoff?.focusPending
      ? submitHandoff.threadId
      : null;

    if (
      !targetThreadId ||
      effectivePending ||
      visibleActiveItems.some(
        (item) => item.kind === 'comment' && item.id === targetThreadId
      ) ||
      handledFocusThreadRef.current === targetThreadId
    ) {
      return;
    }

    handledFocusThreadRef.current = targetThreadId;
    markFocusHandled();
    const doc = editableRef.current?.ownerDocument ?? document;
    const active = doc.activeElement;
    if (isFocusLostOrOnAncestor(popoverRef.current, active)) {
      focusEditor();
    }
  }, [
    editableRef,
    effectivePending,
    focusEditor,
    markFocusHandled,
    submitHandoff,
    visibleActiveItems,
  ]);

  const pendingIdRef = React.useRef(pendingId);
  useIsomorphicLayoutEffect(() => {
    pendingIdRef.current = pendingId;
    for (const key of [...blockedInteractionsRef.current]) {
      if (key.startsWith('pending:') && key !== `pending:${pendingId}`) {
        blockedInteractionsRef.current.delete(key);
      }
    }
  }, [pendingId]);

  const setInteractionBlocked = React.useCallback(
    (key: string, blocked: boolean) => {
      if (blocked) blockedInteractionsRef.current.add(key);
      else blockedInteractionsRef.current.delete(key);
    },
    []
  );

  useIsomorphicLayoutEffect(() => {
    openRef.current = open;
    showingTargetRef.current =
      open &&
      !hidden &&
      !effectivePending &&
      visibleActiveItems.length === 0 &&
      visibleTargetItems.length > 0 &&
      target &&
      target.anchor.isConnected
        ? target
        : null;
  }, [
    effectivePending,
    hidden,
    open,
    target,
    visibleActiveItems.length,
    visibleTargetItems.length,
  ]);

  useIsomorphicLayoutEffect(() => {
    if (
      snapshot.target &&
      (effectivePending ||
        visibleActiveItems.length > 0 ||
        visibleTargetItems.length === 0 ||
        !snapshot.target.anchor.isConnected)
    ) {
      store.clearTarget();
    }
  }, [
    effectivePending,
    snapshot.target,
    store,
    visibleActiveItems.length,
    visibleTargetItems.length,
  ]);

  React.useEffect(() => {
    store.setPrepareSelection((blockKey, anchor) => {
      if (blockedInteractionsRef.current.size > 0) return false;
      const wasShowingBlock =
        showingTargetRef.current?.blockKey === blockKey &&
        showingTargetRef.current.anchor === anchor &&
        anchor.isConnected;
      clearHandoff();
      setPlacedAnchor(null);
      if (effectivePending) commentsCancel(presentationView);
      if (!commentsPanel.open && activeItems.length > 0) {
        commentsSetActive(presentationView, []);
      }
      if (!suppressSuggestions) setActiveSuggestionId?.(null);
      return wasShowingBlock ? 'toggle' : 'open';
    });

    return () => store.setPrepareSelection(null);
  }, [
    activeItems.length,
    clearHandoff,
    commentsPanel.open,
    effectivePending,
    presentationView,
    setActiveSuggestionId,
    store,
    suppressSuggestions,
  ]);

  const editorDecidesOpen = !effectivePending && visibleActiveItems.length > 0;
  const isBlockTrigger = React.useCallback(
    (element: Element) =>
      store.isBlockTrigger(element) ||
      Boolean(element.closest('[data-slot="suggestion-review-bar"]')),
    [store]
  );
  const narrow = useNarrowViewport(
    editableElement?.ownerDocument.defaultView ?? null
  );
  const coarsePointer = useCoarsePointer(editableElement?.ownerDocument);
  const sheetContainer = useOverlayPortalContainer(editableElement);

  useYieldFloatingToolbar(open && (narrow || Boolean(effectivePending)), {
    mode: 'all',
  });

  // Activate comments and suggestions on pointerdown so Safari tap sequences
  // (where a stray click fires on the common ancestor before the next press)
  // keep the discussion open and switch directly to the tapped annotation.
  React.useEffect(() => {
    if (!isPrimaryForRoot || commentsPanel.open || !editableElement) {
      return undefined;
    }

    const doc = editableElement.ownerDocument;
    const ownerWindow = doc.defaultView;
    const ElementCtor = ownerWindow?.Element ?? Element;
    const NodeCtor = ownerWindow?.Node ?? Node;

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const eventTarget = event.target;
      if (
        !(eventTarget instanceof NodeCtor) ||
        !editableElement.contains(eventTarget)
      ) {
        return;
      }
      const el =
        eventTarget instanceof ElementCtor
          ? eventTarget
          : eventTarget.parentElement;
      if (!el || isInsideNestedCommentBoundary(el, editableElement)) return;

      const commentEl =
        el.closest('[data-comment-id]') ??
        (el.tagName === 'A' ? el.querySelector('[data-comment-id]') : null);
      if (commentEl && editableElement.contains(commentEl)) {
        const ids = collectCommentIds(commentEl, editableElement).filter((id) =>
          Boolean(commentsGetThread(presentationView, id))
        );
        if (ids.length > 0) {
          commentsSetActive(presentationView, ids);
          if (!suppressSuggestions) setActiveSuggestionId?.(null);
          return;
        }
      }

      if (suggestions && !suppressSuggestions) {
        const suggestionEl = el.closest('[data-suggestion]');
        if (suggestionEl && editableElement.contains(suggestionEl)) {
          const groupId = suggestionEl
            .getAttribute('data-suggestion')
            ?.split(' ')[0];
          if (
            groupId &&
            authoredChanges(editor).some((c) => c.id === groupId)
          ) {
            if (commentsActiveIds(presentationView).length > 0) {
              commentsSetActive(presentationView, []);
            }
            setActiveSuggestionId?.(groupId);
          }
        }
      }
    };

    editableElement.addEventListener('pointerdown', onPointerDown);
    return () => {
      editableElement.removeEventListener('pointerdown', onPointerDown);
    };
  }, [
    commentsPanel.open,
    editableElement,
    editor,
    isPrimaryForRoot,
    presentationView,
    setActiveSuggestionId,
    suggestions,
    suppressSuggestions,
  ]);

  // On narrow touch viewports, tapping a commented or suggested span inside
  // contentEditable would focus the editor and pop up KeyboardToolbar (and the
  // soft keyboard) before click opens DiscussionSheet. Intercept clean taps on
  // live annotations so the sheet opens directly without focusing the editor.
  React.useEffect(() => {
    if (
      !isPrimaryForRoot ||
      !narrow ||
      !coarsePointer ||
      commentsPanel.open ||
      !editableElement
    ) {
      return undefined;
    }

    const doc = editableElement.ownerDocument;
    const ownerWindow = doc.defaultView;
    const ElementCtor = ownerWindow?.Element ?? Element;
    const NodeCtor = ownerWindow?.Node ?? Node;

    const resolveAnnotation = (
      eventTarget: EventTarget | null
    ):
      | { ids: string[]; kind: 'comment' }
      | { groupId: string; kind: 'suggestion' }
      | null => {
      if (
        !(eventTarget instanceof NodeCtor) ||
        !editableElement.contains(eventTarget)
      ) {
        return null;
      }

      const el =
        eventTarget instanceof ElementCtor
          ? eventTarget
          : eventTarget.parentElement;

      if (!el || isInsideNestedCommentBoundary(el, editableElement)) {
        return null;
      }

      const commentEl =
        el.closest('[data-comment-id]') ??
        (el.tagName === 'A' ? el.querySelector('[data-comment-id]') : null);

      if (commentEl && editableElement.contains(commentEl)) {
        const ids = collectCommentIds(commentEl, editableElement).filter((id) =>
          Boolean(commentsGetThread(presentationView, id))
        );

        if (ids.length > 0) {
          return { ids, kind: 'comment' };
        }
      }

      if (suggestions && !suppressSuggestions) {
        const suggestionEl = el.closest('[data-suggestion]');

        if (suggestionEl && editableElement.contains(suggestionEl)) {
          const groupId = suggestionEl
            .getAttribute('data-suggestion')
            ?.split(' ')[0];

          if (
            groupId &&
            authoredChanges(editor).some((c) => c.id === groupId)
          ) {
            return { groupId, kind: 'suggestion' };
          }
        }
      }

      return null;
    };

    let pendingTap: {
      annotation: NonNullable<ReturnType<typeof resolveAnnotation>>;
      cancelled: boolean;
      startTime: number;
      startX: number;
      startY: number;
      touchId: number;
    } | null = null;

    const onTouchStart = (event: TouchEvent) => {
      if (
        event.touches.length !== 1 ||
        hasExpandedDomSelection(editableElement)
      ) {
        pendingTap = null;

        return;
      }

      const touch = event.touches[0];
      const annotation = touch ? resolveAnnotation(event.target) : null;

      if (!touch || !annotation) {
        pendingTap = null;

        return;
      }

      pendingTap = {
        annotation,
        cancelled: false,
        startTime: Date.now(),
        startX: touch.clientX,
        startY: touch.clientY,
        touchId: touch.identifier,
      };
    };

    const onTouchMove = (event: TouchEvent) => {
      if (!pendingTap || pendingTap.cancelled) return;

      for (const touch of event.changedTouches) {
        if (touch.identifier !== pendingTap.touchId) continue;

        if (
          Math.hypot(
            touch.clientX - pendingTap.startX,
            touch.clientY - pendingTap.startY
          ) > COMMENT_TAP_MAX_MOVE_PX
        ) {
          pendingTap.cancelled = true;
        }
        break;
      }
    };

    const onTouchCancel = () => {
      pendingTap = null;
    };

    const onTouchEnd = (event: TouchEvent) => {
      const tap = pendingTap;

      pendingTap = null;
      if (
        !tap ||
        tap.cancelled ||
        event.defaultPrevented ||
        Date.now() - tap.startTime > COMMENT_TAP_MAX_DURATION_MS ||
        hasExpandedDomSelection(editableElement)
      ) {
        return;
      }

      event.preventDefault();
      if (doc.activeElement === editableElement) {
        editableElement.blur();
      }
      if (tap.annotation.kind === 'comment') {
        commentsSetActive(presentationView, tap.annotation.ids);
        setActiveSuggestionId?.(null);
      } else {
        if (commentsActiveIds(presentationView).length > 0) {
          commentsSetActive(presentationView, []);
        }
        setActiveSuggestionId?.(tap.annotation.groupId);
      }
    };

    const onMouseDown = (event: MouseEvent) => {
      if (
        event.button !== 0 ||
        hasExpandedDomSelection(editableElement) ||
        !resolveAnnotation(event.target)
      ) {
        return;
      }

      event.preventDefault();
    };

    editableElement.addEventListener('touchstart', onTouchStart, {
      passive: true,
    });
    editableElement.addEventListener('touchmove', onTouchMove, {
      passive: true,
    });
    editableElement.addEventListener('touchcancel', onTouchCancel, {
      passive: true,
    });
    editableElement.addEventListener('touchend', onTouchEnd, {
      passive: false,
    });
    editableElement.addEventListener('mousedown', onMouseDown);

    return () => {
      editableElement.removeEventListener('touchstart', onTouchStart);
      editableElement.removeEventListener('touchmove', onTouchMove);
      editableElement.removeEventListener('touchcancel', onTouchCancel);
      editableElement.removeEventListener('touchend', onTouchEnd);
      editableElement.removeEventListener('mousedown', onMouseDown);
    };
  }, [
    coarsePointer,
    commentsPanel.open,
    editableElement,
    editor,
    isPrimaryForRoot,
    narrow,
    presentationView,
    setActiveSuggestionId,
    suggestions,
    suppressSuggestions,
  ]);
  const dismiss = () => {
    if (blockedInteractionsRef.current.size > 0) return;

    clearHandoff();
    setPlacedAnchor(null);
    store.clearTarget();
    if (effectivePending) commentsCancel(presentationView);
    if (!commentsPanel.open && activeItems.length > 0) {
      commentsSetActive(presentationView, []);
    }
    if (!suppressSuggestions) setActiveSuggestionId?.(null);
  };
  const handleFocus = (event: React.FocusEvent<HTMLDivElement>) => {
    const onControl = event.target !== event.currentTarget;

    focusedControlRef.current = onControl ? event.target : null;
    if (onControl && effectivePending) {
      releasedPendingRef.current = effectivePending;
    }
    if (onControl && !effectivePending && submitHandoff?.focusPending) {
      markFocusHandled();
    }
  };
  const content =
    effectivePending && pendingId !== null ? (
      <PendingCommentComposer
        autoFocus={placedAnchor === anchorElement}
        className="px-3 py-2"
        key={pendingId}
        onCancel={focusEditor}
        onCreated={handlePendingCreated}
        onInteractionChange={(blocked) => {
          const key = `pending:${pendingId}`;
          setInteractionBlocked(
            key,
            blocked && pendingIdRef.current === pendingId
          );
        }}
        onSubmitFailed={handlePendingSubmitFailed}
        onSubmitStart={() =>
          handlePendingSubmitStart(effectivePending, {
            keepMargin: marginAnchor,
          })
        }
        pending={effectivePending}
        pendingRange={effectivePendingRange}
      />
    ) : (
      <>
        {shownItems.map((item, index) => (
          <React.Fragment key={`${item.kind}-${item.id}`}>
            <div className={marginAnchor ? 'p-3' : 'p-4'}>
              <DiscussionCard
                autoFocusReply={
                  item.kind === 'comment' && item.id === autoFocusThreadId
                }
                item={item}
                onInteractionChange={(blocked) =>
                  setInteractionBlocked(`${item.kind}-${item.id}`, blocked)
                }
                onDecisionApplied={() => {
                  if (item.kind === 'suggestion') {
                    const remainingActiveIds = commentsActiveIds(
                      presentationView
                    ).filter((id) => {
                      const attachment = commentsAttachment(
                        presentationView,
                        id
                      );

                      if (attachment?.type === 'range') {
                        return attachment.status === 'attached';
                      }
                      if (attachment?.type === 'change' && suggestions) {
                        return attachment.status === 'pending';
                      }

                      return false;
                    });

                    commentsSetActive(presentationView, remainingActiveIds);

                    const activeGroupStillPending =
                      activeSuggestionId !== null &&
                      authoredChanges(editor).some(
                        (c) => c.id === activeSuggestionId
                      );

                    if (!activeGroupStillPending) {
                      setActiveSuggestionId?.(null);
                    }

                    if (
                      !snapshot.target &&
                      remainingActiveIds.length === 0 &&
                      !activeGroupStillPending
                    ) {
                      focusEditor();
                      return;
                    }

                    requestAnimationFrame(() => {
                      popoverRef.current?.focus();
                    });
                    return;
                  }
                  popoverRef.current?.focus();
                }}
                onThreadAction={restoreFocusAfterThreadAction}
              />
            </div>
            {(index < shownItems.length - 1 ||
              (visibleActiveItems.length === 0 &&
                shownItems.length < visibleTargetItems.length)) && (
              <Separator data-discussion-separator="" />
            )}
          </React.Fragment>
        ))}
        {visibleActiveItems.length === 0 &&
          shownItems.length < visibleTargetItems.length && (
            <div className="p-3">
              <Button
                className="w-full"
                onClick={() =>
                  setPagination({
                    count: Math.min(
                      visibleCount + DISCUSSION_PAGE_SIZE,
                      visibleTargetItems.length
                    ),
                    targetKey,
                  })
                }
                size="sm"
                variant="ghost"
              >
                Show more discussion items
              </Button>
            </div>
          )}
      </>
    );

  useIsomorphicLayoutEffect(() => {
    const cleanups = [
      syncDiscussionHostAttr(
        editableRef.current,
        'data-discussion-margin-active',
        !narrow && reserveMargin
      ),
      syncDiscussionHostAttr(
        editableRef.current,
        'data-discussion-pending-active',
        !narrow && Boolean(effectivePending)
      ),
    ];
    return () => {
      for (const cleanup of cleanups) cleanup();
    };
  }, [editableRef, effectivePending, narrow, reserveMargin]);

  if (narrow) {
    return (
      <div data-discussion-root="">
        {open && sheetContainer && (
          <DiscussionSheet
            container={sheetContainer}
            onDismiss={dismiss}
            onFocus={handleFocus}
            onOpen={() => setPlacedAnchor(anchorElement)}
            ref={popoverRef}
            title={effectivePending ? 'New comment' : sheetTitleOf(shownItems)}
          >
            {effectivePending ? <div className="p-2">{content}</div> : content}
          </DiscussionSheet>
        )}
      </div>
    );
  }

  return (
    <div
      data-discussion-margin={marginAnchor || undefined}
      data-discussion-margin-reserve={reserveMargin || undefined}
      data-discussion-pending={Boolean(effectivePending) || undefined}
      data-discussion-root=""
    >
      {reserveMargin && (
        <style href="discussion-margin" precedence="default">
          {DISCUSSION_MARGIN_STYLE}
        </style>
      )}
      {Boolean(effectivePending) && (
        <style href="discussion-pending" precedence="default">
          {DISCUSSION_PENDING_STYLE}
        </style>
      )}
      <FloatingPopover
        insideElement={editorDecidesOpen ? editableElement : null}
        isInside={isBlockTrigger}
        modal={false}
        open={open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) dismiss();
        }}
      >
        {anchorElement && <FloatingPopoverAnchor element={anchorElement} />}
        <FloatingPopoverContent
          align={marginAnchor ? 'start' : 'center'}
          alignOffset={marginAnchor ? -12 : undefined}
          anchorHidden={hidden}
          aria-label={effectivePending ? 'New comment' : 'Discussion items'}
          boundary={marginAnchor ? undefined : editableElement}
          className={cn(
            'max-h-[min(75dvh,calc(-24px+var(--floating-popover-available-height)))] gap-0 overflow-y-auto overscroll-contain rounded-xl p-0 data-[state=closed]:opacity-0',
            marginAnchor
              ? 'w-[264px] max-w-[288px] min-w-[248px] border-border bg-popover shadow-md ring-1 ring-ring/15'
              : 'w-[380px] max-w-[calc(100vw-24px)] min-w-[130px]'
          )}
          data-discussion-popover=""
          data-editor-keep-selection-visible
          ref={popoverRef}
          tabIndex={-1}
          onFinalFocus={(event) => {
            event.preventDefault();
            const doc = editableRef.current?.ownerDocument;
            const active = doc?.activeElement;
            if (
              !openRef.current &&
              (!active ||
                active === doc?.body ||
                popoverRef.current?.contains(active))
            ) {
              focusEditor();
            }
          }}
          onFocus={handleFocus}
          onInitialFocus={(event) => event.preventDefault()}
          onPointerDown={(event) => {
            const release = new AbortController();
            const end = () => {
              pressingRef.current = false;
              release.abort();
            };

            pressingRef.current = true;
            for (const type of ['pointerup', 'pointercancel']) {
              event.currentTarget.ownerDocument.addEventListener(type, end, {
                capture: true,
                signal: release.signal,
              });
            }
          }}
          onPlaced={() => {
            setPlacedAnchor(anchorElement);
          }}
          side={marginAnchor ? 'right' : 'bottom'}
          sideOffset={marginAnchor ? DISCUSSION_MARGIN_SIDE_OFFSET_PX : 8}
        >
          {content}
        </FloatingPopoverContent>
      </FloatingPopover>
    </div>
  );
}

function SuggestionDiscussion({
  editableHost,
  editableRef,
  isPrimaryForRoot,
  snapshot,
}: {
  editableHost: HTMLDivElement | null;
  editableRef: React.RefObject<HTMLDivElement | null>;
  isPrimaryForRoot: boolean;
  snapshot: DiscussionSnapshot;
}) {
  const editor = useEditor();
  const activeChange = useActiveAuthored();
  const activeId = activeChange?.id ?? null;
  const setActiveId = React.useCallback(
    (nextId: string | null) => {
      authoredSetView(editor, { activeId: nextId });
    },
    [editor]
  );

  return (
    <DiscussionPopover
      activeSuggestionId={activeId}
      editableHost={editableHost}
      editableRef={editableRef}
      isPrimaryForRoot={isPrimaryForRoot}
      setActiveSuggestionId={setActiveId}
      snapshot={snapshot}
    />
  );
}

function CommentDiscussion({
  editableHost,
  editableRef,
  isPrimaryForRoot,
  snapshot,
}: {
  editableHost: HTMLDivElement | null;
  editableRef: React.RefObject<HTMLDivElement | null>;
  isPrimaryForRoot: boolean;
  snapshot: DiscussionSnapshot;
}) {
  return (
    <DiscussionPopover
      activeSuggestionId={null}
      editableHost={editableHost}
      editableRef={editableRef}
      isPrimaryForRoot={isPrimaryForRoot}
      snapshot={snapshot}
    />
  );
}

export function Discussion({ mounted }: SlotProps) {
  const editor = useEditor();
  const isNested = Boolean(
    mounted?.host.parentElement?.closest('[data-editor="true"]')
  );
  const editableHost =
    typeof HTMLDivElement !== 'undefined' &&
    mounted?.host instanceof HTMLDivElement
      ? mounted.host
      : null;
  const editableRef = React.useMemo(
    () => ({
      current: editableHost,
    }),
    [editableHost]
  );
  if (isNested) return null;

  return (
    <DiscussionArea
      editableHost={editableHost}
      editableRef={editableRef}
      editor={editor}
      mounted={mounted}
    />
  );
}

function DiscussionArea({
  editableHost,
  editableRef,
  editor,
  mounted,
}: {
  editableHost: HTMLDivElement | null;
  editableRef: React.RefObject<HTMLDivElement | null>;
  editor: Editor;
  mounted: SlotProps['mounted'];
}) {
  const store = useDiscussionStore();
  const snapshot = React.useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot
  );
  const suggestionsInstalled = React.useContext(SuggestionsInstalledContext);
  const isPrimaryForRoot = React.useMemo(() => {
    if (!mounted) return true;
    const targetRoot = mounted.root ?? 'main';
    const matching = [...mountsOf(editor)].filter(
      (m) =>
        m.scope === mounted.scope &&
        (m.root ?? 'main') === targetRoot &&
        !m.host.parentElement?.closest('[data-editor="true"]')
    );
    return matching.length === 0 || matching[0] === mounted;
  }, [editor, mounted]);

  const contentNode = suggestionsInstalled ? (
    <SuggestionDiscussion
      editableHost={editableHost}
      editableRef={editableRef}
      isPrimaryForRoot={isPrimaryForRoot}
      snapshot={snapshot}
    />
  ) : (
    <CommentDiscussion
      editableHost={editableHost}
      editableRef={editableRef}
      isPrimaryForRoot={isPrimaryForRoot}
      snapshot={snapshot}
    />
  );

  return (
    <PendingCommentFocusGuardProvider editableRef={editableRef}>
      {contentNode}
    </PendingCommentFocusGuardProvider>
  );
}
