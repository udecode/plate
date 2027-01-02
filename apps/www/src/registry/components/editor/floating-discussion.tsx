'use client';

import { cn } from 'cn';
import {
  blockOf,
  ends,
  hasPlugin,
  point,
  rangeOf,
  selectionOf,
  type Span,
} from 'platejs';
import {
  AuthoredPlugin,
  authoredChange,
  authoredSetView,
} from 'platejs/authored';
import { AuthoredReactPlugin, useActiveAuthored } from 'platejs/authored/react';
import {
  CommentsPlugin as CoreCommentsPlugin,
  commentsGetSnapshot,
  commentsGetThread,
  commentsSetActive,
  commentsSetHovered,
  commentsSubscribeAttachments,
  commentsSubscribeSnapshot,
  commentsSubscribeThreads,
} from 'platejs/comments';
import {
  CommentsPlugin,
  useActiveCommentIds,
  useOpenCommentThreadIds,
  usePendingComment,
} from 'platejs/comments/react';
import { focusEditor, type Mounted, observeAnnotationHover } from 'platejs/dom';
import {
  navigationFeedbackClear,
  navigationFeedbackFlashTarget,
  NavigationFeedbackPlugin,
  requestMeasure,
  type SlotProps,
  slotView,
  useEditor,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import {
  CommentKit,
  CommentThreadCard,
} from '@/registry/components/editor/comment';
import {
  announceCommentThreadAction,
  compareDiscussionOrder,
  DiscussionBlockPlugin,
  DiscussionBlockTrigger,
  type DiscussionOrderKey,
  DiscussionSlots,
  PendingCommentComposer,
  SuggestionDiscussionCard,
  useCommentsPanelState,
  useRegisterCommentsPanel,
} from '@/registry/components/editor/discussion';
import {
  buildDiscussionMarginStyle,
  buildDiscussionPendingStyle,
  syncDiscussionHostAttr,
  DISCUSSION_MARGIN_MIN_EDITABLE_WIDTH,
  DISCUSSION_MARGIN_MIN_VIEWPORT_WIDTH,
  isDiscussionMarginVariantEligible,
} from '@/registry/components/editor/discussion-shared';
import {
  PendingCommentFocusGuardProvider,
  usePendingCommentHandoff,
} from '@/registry/components/editor/discussion-store';
import {
  buildFloatingDiscussionHoverRule,
  computeFloatingDiscussionPositions,
  FLOATING_DISCUSSION_EXPANDED_WIDTH,
  FLOATING_DISCUSSION_MIN_EXPANDED_WIDTH,
  FLOATING_DISCUSSION_PENDING_ID,
  type FloatingDiscussionItem,
  measureFloatingDiscussionAnchorTops,
  readFloatingDiscussionItems,
  resolveFloatingDiscussionColumn,
  resolveFloatingDiscussionZoom,
} from '@/registry/components/editor/floating-discussion-layout';
import {
  runWithOutsideFocusRestore,
  useAnnotationPanelRef,
  useRegisterAnnotationPanelHost,
} from '@/registry/components/editor/floating-popover';
import {
  createSharedResizeObserver,
  observeResize,
  type SharedResizeObserverHandle,
} from '@/registry/lib/resize-observer';

const PAGED_GAP = 16;
const PAGED_MIN_TOP = 12;
const PENDING_ID = FLOATING_DISCUSSION_PENDING_ID;
const COMMENT_HOVER_CHANNELS = [
  'comment',
  'comment-2',
  'comment-hover',
  'comment-active',
] as const;

type RuntimeEditor = ReturnType<typeof useEditor>;

export {
  announceCommentThreadAction,
  DiscussionBlockTrigger,
  useRegisterCommentsPanel,
};

type PendingComment = NonNullable<ReturnType<typeof usePendingComment>>;

type FloatingItem = FloatingDiscussionItem;

const sameTops = (
  left: ReadonlyMap<string, number>,
  right: ReadonlyMap<string, number>
) =>
  left.size === right.size &&
  [...left].every(([id, top]) => right.get(id) === top);

const itemOrderKey = (
  editor: RuntimeEditor,
  item: FloatingItem
): DiscussionOrderKey => {
  const createdAt =
    item.kind === 'suggestion'
      ? new Date(item.group.createdAt ?? 0)
      : item.kind === 'comment'
        ? new Date(commentsGetThread(editor, item.id)?.createdAt ?? 0)
        : new Date();
  const { from, root } = ends(item.range);

  return { createdAt, start: point(from, root) };
};

const readItems = (
  editor: RuntimeEditor,
  openThreadIds: readonly string[],
  suggestions: boolean
): readonly FloatingItem[] =>
  [
    ...readFloatingDiscussionItems(editor, {
      authoredPlugin: suggestions ? AuthoredPlugin : undefined,
      commentsPlugin: CoreCommentsPlugin,
      includeSuggestions: suggestions,
      visibleThreadIds: openThreadIds,
    }),
  ].sort(
    (left, right) =>
      compareDiscussionOrder(
        itemOrderKey(editor, left),
        itemOrderKey(editor, right)
      ) || left.id.localeCompare(right.id)
  );

/**
 * The column's cards, read again at most once a frame after any change that
 * can add, remove or move one.
 */
const useFloatingItems = (
  editor: RuntimeEditor,
  visibleThreadIds: readonly string[],
  suggestions: boolean
) => {
  const [items, setItems] = React.useState(() =>
    readItems(editor, visibleThreadIds, suggestions)
  );

  React.useEffect(() => {
    let frame = 0;
    const read = () => {
      frame = 0;
      setItems(readItems(editor, visibleThreadIds, suggestions));
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(read);
    };

    read();
    let lastPendingId = commentsGetSnapshot(editor).pending?.id ?? null;
    const onSnapshot = () => {
      const nextPendingId = commentsGetSnapshot(editor).pending?.id ?? null;
      if (nextPendingId !== lastPendingId) {
        lastPendingId = nextPendingId;
        cancelAnimationFrame(frame);
        read();
        return;
      }
      schedule();
    };
    const unsubscribeThreads = commentsSubscribeThreads(editor, schedule);
    const unsubscribeAttachments = commentsSubscribeAttachments(
      editor,
      schedule
    );
    const unsubscribeSnapshot = commentsSubscribeSnapshot(editor, onSnapshot);
    const unsubscribeEditor = editor.subscribe((receipt) => {
      if (receipt.dirty.length > 0 || suggestions) schedule();
    });

    return () => {
      cancelAnimationFrame(frame);
      unsubscribeThreads();
      unsubscribeAttachments();
      unsubscribeSnapshot();
      unsubscribeEditor();
    };
  }, [editor, suggestions, visibleThreadIds]);

  return items;
};

type MarginColumn = Readonly<{ left: number; width: number }>;

/** The column's box in the editable's right margin, or null when it does not fit. */
const useMarginColumn = (
  editableRef: React.RefObject<HTMLElement | null>,
  reserved: number | boolean
) => {
  const [state, setState] = React.useState<{
    column: MarginColumn | null;
    measuredReserved: number | boolean | null;
  }>({ column: null, measuredReserved: null });

  React.useLayoutEffect(() => {
    const editable = editableRef.current;
    if (!editable) return undefined;

    const container =
      editable.closest<HTMLElement>('[data-slot="editor-container"]') ??
      (editable.offsetParent instanceof HTMLElement
        ? editable.offsetParent
        : null);
    let cancel: (() => void) | null = null;
    const schedule = () => {
      cancel?.();
      cancel = requestMeasure(
        () => {
          const paddingRight = Number.parseFloat(
            getComputedStyle(editable).paddingRight
          );
          const isPaged = editable.hasAttribute('data-editor-paged');
          const zoom = isPaged ? resolveFloatingDiscussionZoom(editable) : 1;
          const layout = resolveFloatingDiscussionColumn({
            containerClientWidth: container?.clientWidth,
            editableOffsetLeft: editable.offsetLeft,
            editableOffsetWidth: editable.offsetWidth,
            editablePaddingRight: paddingRight,
            isPaged,
            sheetRightPx:
              isPaged && container
                ? (editable.getBoundingClientRect().right -
                    container.getBoundingClientRect().left) /
                  zoom
                : undefined,
          });

          return layout.visible
            ? { left: layout.left, width: layout.width }
            : null;
        },
        (next) => {
          cancel = null;
          setState((current) => {
            const sameColumn =
              next === null
                ? current.column === null
                : current.column?.left === next.left &&
                  current.column.width === next.width;

            if (sameColumn && current.measuredReserved === reserved) {
              return current;
            }

            return { column: next, measuredReserved: reserved };
          });
        }
      );
    };
    const stopResize = observeResize(
      [editable, container !== editable ? container : null],
      schedule
    );
    const attrObserver = new MutationObserver(schedule);

    attrObserver.observe(editable, {
      attributeFilter: ['data-editor-paged'],
      attributes: true,
    });
    if (container) {
      attrObserver.observe(container, {
        attributeFilter: ['data-editor-zoom'],
        attributes: true,
      });
    }
    schedule();

    return () => {
      cancel?.();
      stopResize();
      attrObserver.disconnect();
    };
    // A reserved margin moves the page before the observer hears it, so the
    // column is measured again in the same frame.
  }, [editableRef, reserved]);

  return {
    column: state.column,
    settled: state.measuredReserved === reserved,
  };
};

type MarginReservation = Readonly<{ pageless: boolean; pagedPx: number }>;

const NO_RESERVATION: MarginReservation = { pageless: false, pagedPx: 0 };

/**
 * How the page can make room for the column. A pageless page narrows its text
 * on a desktop window. A paged sheet moves left by `pagedPx` when its centered
 * margins are too narrow for the cards but the container fits both.
 */
const useMarginReservation = (
  editableRef: React.RefObject<HTMLElement | null>
) => {
  const [state, setState] = React.useState<{
    reservation: MarginReservation;
    settled: boolean;
  }>({ reservation: NO_RESERVATION, settled: false });

  React.useLayoutEffect(() => {
    const editable = editableRef.current;
    const view = editable?.ownerDocument.defaultView;

    if (!editable || !view) return undefined;

    const container = editable.closest<HTMLElement>(
      '[data-slot="editor-container"]'
    );
    let cancel: (() => void) | null = null;
    const schedule = () => {
      cancel?.();
      cancel = requestMeasure(
        (): MarginReservation => {
          if (!editable.hasAttribute('data-editor-paged')) {
            return {
              pageless:
                view.innerWidth >= DISCUSSION_MARGIN_MIN_VIEWPORT_WIDTH &&
                editable.clientWidth >= DISCUSSION_MARGIN_MIN_EDITABLE_WIDTH &&
                isDiscussionMarginVariantEligible(editable.dataset.variant),
              pagedPx: 0,
            };
          }
          if (!container) return NO_RESERVATION;

          // Both widths ignore zoom transforms, so they share one scale.
          const spare = container.clientWidth - editable.offsetWidth;
          const fullRight = FLOATING_DISCUSSION_EXPANDED_WIDTH + PAGED_GAP + 8;

          if (
            spare < FLOATING_DISCUSSION_MIN_EXPANDED_WIDTH + PAGED_GAP * 2 ||
            spare / 2 >= fullRight
          ) {
            return NO_RESERVATION;
          }

          // Shift the sheet just enough for full-width cards, keeping a
          // PAGED_GAP gutter on its left.
          return {
            pageless: false,
            pagedPx: Math.round(
              Math.min(fullRight * 2 - spare, spare - PAGED_GAP * 2)
            ),
          };
        },
        (next) => {
          cancel = null;
          setState((current) =>
            current.settled &&
            current.reservation.pageless === next.pageless &&
            current.reservation.pagedPx === next.pagedPx
              ? current
              : { reservation: next, settled: true }
          );
        }
      );
    };
    const observer = new view.ResizeObserver(schedule);
    const attrObserver = new view.MutationObserver(schedule);

    observer.observe(editable);
    if (container) observer.observe(container);
    attrObserver.observe(editable, {
      attributeFilter: ['data-editor-paged'],
      attributes: true,
    });
    view.addEventListener('resize', schedule);
    schedule();

    return () => {
      cancel?.();
      observer.disconnect();
      attrObserver.disconnect();
      view.removeEventListener('resize', schedule);
    };
  }, [editableRef]);

  return state;
};

/**
 * The lowest top a card may take: clear of the page edge on a paged sheet and
 * below a Find button over the column in the same container.
 */
const readColumnMinTop = (
  column: HTMLElement,
  editable: HTMLElement | null
) => {
  let minTop = editable?.hasAttribute('data-editor-paged') ? PAGED_MIN_TOP : 16;
  const scope =
    column.offsetParent instanceof HTMLElement ? column.offsetParent : null;
  const findButton = scope?.querySelector('[data-slot="find-button"]');

  if (findButton) {
    const columnRect = column.getBoundingClientRect();
    const findRect = findButton.getBoundingClientRect();
    const zoom = editable ? resolveFloatingDiscussionZoom(editable) : 1;

    if (
      findRect.left < columnRect.right &&
      findRect.right > columnRect.left &&
      findRect.bottom > columnRect.top
    ) {
      minTop = Math.max(minTop, (findRect.bottom - columnRect.top) / zoom + 8);
    }
  }

  return minTop;
};

/** Flashes the top-level block where a card's text starts, as the outline does. */
const flashBlock = (editor: RuntimeEditor, range: Span) => {
  const { from, root } = ends(range);
  const block = blockOf(editor, point(from, root));

  if (block) {
    navigationFeedbackFlashTarget(editor, {
      attributes: { className: 'rounded-md bg-highlight/25' },
      key: block.key,
    });
  }
};

function FloatingCard({
  active,
  animate,
  children,
  hovered,
  id,
  onActivate,
  onHover,
  registerCard,
  top,
}: React.PropsWithChildren<{
  active: boolean;
  animate: boolean;
  hovered: boolean;
  id: string;
  onActivate: () => void;
  onHover: (id: string | null) => void;
  registerCard: (id: string, element: HTMLDivElement | null) => void;
  top: number | undefined;
}>) {
  // A card appears at its anchor and only slides once it has been placed, so
  // focus inside it never lands while it is still on its way.
  const [placed, setPlaced] = React.useState(false);

  React.useEffect(() => {
    if (top === undefined || placed) return undefined;

    const frame = requestAnimationFrame(() => setPlaced(true));

    return () => cancelAnimationFrame(frame);
  }, [placed, top]);

  return (
    <div
      className={cn(
        'pointer-events-auto absolute inset-x-0 top-0 rounded-xl border border-border bg-popover p-3 text-popover-foreground shadow-xs transition-[translate,opacity] duration-150 ease-out motion-reduce:transition-none',
        animate && placed && 'transition-[transform,translate,opacity]',
        'data-[active=true]:z-10 data-[active=true]:-translate-x-1.5 data-[active=true]:border-foreground/20 data-[active=true]:bg-popover data-[active=true]:shadow-md data-[active=true]:ring-1 data-[active=true]:ring-ring/25',
        'data-[hover=true]:-translate-x-0.5 data-[hover=true]:border-foreground/15 data-[hover=true]:bg-popover',
        top === undefined && 'invisible'
      )}
      data-active={active}
      data-floating-discussion-card={id}
      data-hover={hovered && !active}
      onClickCapture={onActivate}
      onMouseEnter={() => onHover(id)}
      onMouseLeave={() => {
        // Leaving for the card's own menu keeps the card where the menu opened.
        if (document.activeElement?.closest('[role="menu"]')) return;
        onHover(null);
      }}
      ref={(element) => registerCard(id, element)}
      style={{ transform: `translateY(${top ?? 0}px)` }}
    >
      {children}
    </div>
  );
}

function FloatingColumn({
  activeSuggestionId,
  column,
  editableRef,
  items,
  mounted,
  setActiveSuggestionId,
  suggestions,
}: {
  activeSuggestionId: string | null;
  column: MarginColumn;
  editableRef: React.RefObject<HTMLDivElement | null>;
  items: readonly FloatingItem[];
  mounted: Mounted | null | undefined;
  setActiveSuggestionId: ((id: string | null) => void) | null;
  suggestions: boolean;
}) {
  const editor = useEditor();
  const activeCommentIds = useActiveCommentIds();
  const pending = usePendingComment();
  const {
    activeThreadId: activeFocusThreadId,
    isSubmitting,
    onCreated: handlePendingCreated,
    onSubmitFailed: handlePendingSubmitFailed,
    onSubmitStart: handlePendingSubmitStart,
  } = usePendingCommentHandoff({
    activeCommentIds,
    pending,
  });
  const [columnRef, setColumnRef] = useAnnotationPanelRef<HTMLDivElement>(
    editor,
    'floating-discussion',
    mounted
  );
  useRegisterAnnotationPanelHost(editor, 'floating-discussion');
  const cardsRef = React.useRef(new Map<string, HTMLDivElement>());
  const [tops, setTops] = React.useState<ReadonlyMap<string, number>>(
    () => new Map()
  );
  const [columnHeight, setColumnHeight] = React.useState(0);
  const observerRef = React.useRef<SharedResizeObserverHandle | null>(null);
  // The editor focuses only on its first autoFocus, so each new comment gets
  // a fresh composer, mounted with focus once its card sits at the selection.
  const [placedPending, setPlacedPending] =
    React.useState<PendingComment | null>(null);

  const resolvedActiveSuggestionGroupId = useEditorSelector(
    (current) =>
      activeSuggestionId && suggestions
        ? (authoredChange(current, activeSuggestionId)?.id ??
          activeSuggestionId)
        : null,
    { dependsOn: ['document', 'configuration'] }
  );
  const activeSuggestionGroup = resolvedActiveSuggestionGroupId
    ? (items.find(
        (item) =>
          item.kind === 'suggestion' &&
          (item.id === activeSuggestionId ||
            item.id === resolvedActiveSuggestionGroupId)
      )?.id ?? null)
    : null;
  const activeId = pending
    ? PENDING_ID
    : (activeCommentIds.find((id) => items.some((item) => item.id === id)) ??
      activeSuggestionGroup);

  const layoutRef = React.useRef(() => {});

  React.useLayoutEffect(() => {
    let cancelMeasure: (() => void) | null = null;
    const scheduleLayout = () => {
      cancelMeasure?.();
      cancelMeasure = requestMeasure(
        () => {
          const columnElement = columnRef.current;
          if (!columnElement) return null;

          const editable = editableRef.current;
          const anchorTops = measureFloatingDiscussionAnchorTops(
            editor,
            items,
            {
              anchorOffsetPx: 16,
              authoredPlugin: suggestions ? AuthoredPlugin : undefined,
              container: columnElement,
              editable,
            }
          );
          const anchors = items.flatMap((item) => {
            const anchorTop = anchorTops.get(item.id);

            return anchorTop === undefined
              ? []
              : [
                  {
                    anchorTop,
                    cardHeight:
                      cardsRef.current.get(item.id)?.offsetHeight ?? 0,
                    id: item.id,
                    isActive: item.id === activeId,
                  },
                ];
          });

          const positions = computeFloatingDiscussionPositions(anchors, 10, {
            minTop: readColumnMinTop(columnElement, editable),
            preserveOrder: true,
          });

          return {
            height: Math.max(
              0,
              ...positions.map(
                ({ id, top }) =>
                  top + (cardsRef.current.get(id)?.offsetHeight ?? 0) + 24
              )
            ),
            tops: new Map(positions.map(({ id, top }) => [id, top])),
          };
        },
        (measured) => {
          cancelMeasure = null;
          if (!measured) return;

          const { height, tops: next } = measured;
          const pendingItem = items.find((item) => item.kind === 'pending');

          setTops((current) => (sameTops(current, next) ? current : next));
          setColumnHeight(height);
          if (pendingItem?.kind === 'pending' && next.has(PENDING_ID)) {
            const { pending: nextPlacedPending } = pendingItem;

            setPlacedPending((current) =>
              current === nextPlacedPending ? current : nextPlacedPending
            );
          }
        }
      );
    };

    layoutRef.current = scheduleLayout;
    scheduleLayout();

    return () => {
      cancelMeasure?.();
    };
  }, [activeId, columnRef, editableRef, editor, items, suggestions]);

  // One observer watches every card and the editable, so a card that grows and
  // text that reflows, such as after an image loads, both lay the column out
  // again.
  React.useEffect(() => {
    let cancelled = false;
    const editable = editableRef.current;
    const doc = editable?.ownerDocument;
    const container = editable?.closest<HTMLElement>(
      '[data-slot="editor-container"]'
    );
    const view = doc?.defaultView;
    const fonts = doc?.fonts;
    const layout = () => {
      if (!cancelled) layoutRef.current();
    };
    const observer = createSharedResizeObserver(layout);
    const zoomObserver = new MutationObserver(layout);

    observerRef.current = observer;
    if (editable) observer.observe(editable);
    if (container) {
      observer.observe(container);
      zoomObserver.observe(container, {
        attributeFilter: ['data-editor-zoom'],
        attributes: true,
      });
    }
    for (const element of cardsRef.current.values()) observer.observe(element);
    view?.addEventListener('resize', layout);
    fonts?.addEventListener?.('loadingdone', layout);
    void fonts?.ready?.then(layout);

    return () => {
      cancelled = true;
      observer.disconnect();
      zoomObserver.disconnect();
      view?.removeEventListener('resize', layout);
      fonts?.removeEventListener?.('loadingdone', layout);
    };
  }, [editableRef]);

  // Closing the composer unmounts the focused element; hand focus back to the
  // page unless a newly created thread card is taking focus or the user moved it.
  const hasPending = items.some((item) => item.kind === 'pending');
  const hadPendingRef = React.useRef(false);

  React.useEffect(() => {
    const closed = hadPendingRef.current && !hasPending;

    hadPendingRef.current = hasPending;
    if (!closed || isSubmitting() || activeFocusThreadId !== null) {
      return;
    }

    const document = editableRef.current?.ownerDocument;

    if (document?.activeElement === document?.body) {
      editableRef.current?.focus({ preventScroll: true });
    }
  }, [activeFocusThreadId, editableRef, hasPending, isSubmitting]);

  // Hovering a card or its text marks the pair, the way activating it does.
  const [cardHoverId, setCardHoverId] = React.useState<string | null>(null);
  const [commentTextHoverId, setCommentTextHoverId] = React.useState<
    string | null
  >(null);
  const [suggestionTextHoverId, setSuggestionTextHoverId] = React.useState<
    string | null
  >(null);
  const itemsRef = React.useRef(items);
  React.useLayoutEffect(() => {
    itemsRef.current = items;
  }, [items]);

  React.useEffect(() => {
    if (!mounted) return undefined;

    return observeAnnotationHover(
      mounted,
      (hit) => {
        if (!hit) {
          setCommentTextHoverId(null);
          return;
        }
        const ids = new Set(
          hit.annotations.map((annotation) => annotation.key)
        );
        const item = itemsRef.current.find(
          ({ id, kind }) => kind === 'comment' && ids.has(id)
        );
        setCommentTextHoverId(item?.id ?? null);
      },
      COMMENT_HOVER_CHANNELS
    );
  }, [mounted]);

  React.useEffect(() => {
    const root = editableRef.current;
    if (!root || !suggestions) return undefined;

    const onMouseOver = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const mark = target?.closest('[data-suggestion]');
      const ids = mark?.getAttribute('data-suggestion')?.split(' ') ?? [];
      const item = itemsRef.current.find(
        ({ id, kind }) => kind === 'suggestion' && ids.includes(id)
      );

      setSuggestionTextHoverId(item?.id ?? null);
    };
    const onMouseLeave = () => {
      setSuggestionTextHoverId(null);
    };

    root.addEventListener('mouseover', onMouseOver);
    root.addEventListener('mouseleave', onMouseLeave);

    return () => {
      root.removeEventListener('mouseover', onMouseOver);
      root.removeEventListener('mouseleave', onMouseLeave);
    };
  }, [editableRef, suggestions]);

  const hoverId = cardHoverId ?? commentTextHoverId ?? suggestionTextHoverId;
  const hoveredItem = items.find((item) => item.id === hoverId);
  const hoveredCommentId =
    hoveredItem?.kind === 'comment' ? hoveredItem.id : null;

  React.useEffect(() => {
    commentsSetHovered(editor, hoveredCommentId ? [hoveredCommentId] : []);
  }, [editor, hoveredCommentId]);

  React.useEffect(() => () => commentsSetHovered(editor, []), [editor]);

  const hoverRule = hoveredItem
    ? buildFloatingDiscussionHoverRule(hoveredItem)
    : null;

  const registerCard = React.useCallback(
    (id: string, element: HTMLDivElement | null) => {
      const previous = cardsRef.current.get(id);

      if (previous === element) return;
      if (previous) observerRef.current?.unobserve(previous);
      if (element) {
        cardsRef.current.set(id, element);
        // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- the shared observer's effect disconnects it on unmount
        observerRef.current?.observe(element);
      } else {
        cardsRef.current.delete(id);
      }
    },
    []
  );

  const activate = (item: FloatingItem) => {
    if (item.kind === 'pending') return;
    if (item.id !== activeId) flashBlock(editor, item.range);
    if (item.kind === 'comment') {
      if (!activeCommentIds.includes(item.id)) {
        commentsSetActive(editor, [item.id]);
      }
      setActiveSuggestionId?.(null);
      return;
    }
    if (activeCommentIds.length > 0) commentsSetActive(editor, []);
    setActiveSuggestionId?.(item.id);
  };

  React.useLayoutEffect(
    () =>
      syncDiscussionHostAttr(
        editableRef.current,
        'data-floating-discussion-pending-active',
        hasPending
      ),
    [editableRef, hasPending]
  );

  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Keyboard shortcut container: Escape dismisses the active discussion card from any control inside the margin column.
    <div
      aria-label="Discussions"
      className="pointer-events-none absolute top-0 z-10"
      contentEditable={false}
      data-editor-keep-selection-visible=""
      data-floating-discussion=""
      data-floating-discussion-pending={hasPending || undefined}
      onKeyDown={(event) => {
        if (
          event.defaultPrevented ||
          event.key !== 'Escape' ||
          event.nativeEvent.isComposing ||
          // oxlint-disable-next-line typescript/no-deprecated -- Safari sends keyCode 229 for IME Escape cancellation.
          event.keyCode === 229 ||
          activeId === null ||
          activeId === PENDING_ID ||
          !(event.target instanceof Node) ||
          !event.currentTarget.contains(event.target) ||
          (event.target instanceof Element &&
            Boolean(
              event.target.closest(
                '[data-slot="comment-composer"][aria-busy="true"]'
              )
            ))
        ) {
          return;
        }
        event.preventDefault();
        if (activeCommentIds.length > 0) commentsSetActive(editor, []);
        setActiveSuggestionId?.(null);
        runWithOutsideFocusRestore(
          editableRef.current?.ownerDocument.documentElement,
          () => {
            const selRange = rangeOf(selectionOf(editor));
            const selRoot = selRange ? ends(selRange).root : undefined;
            if (
              !focusEditor(
                editor,
                selRoot && selRoot !== 'main' ? { root: selRoot } : undefined
              )
            ) {
              editableRef.current?.focus({ preventScroll: true });
            }
          }
        );
      }}
      ref={setColumnRef}
      role="region"
      style={{
        left: column.left,
        minHeight: columnHeight,
        width: column.width,
      }}
    >
      {hoverRule && <style>{hoverRule}</style>}
      {hasPending && (
        <style href="floating-discussion-pending" precedence="default">
          {PENDING_HIGHLIGHT_STYLE}
        </style>
      )}
      {items.map((item) => (
        <FloatingCard
          active={item.id === activeId}
          animate={item.kind !== 'pending'}
          hovered={item.id === hoverId}
          id={item.id}
          key={`${item.kind}-${item.id}`}
          onActivate={() => activate(item)}
          onHover={setCardHoverId}
          registerCard={registerCard}
          top={tops.get(item.id)}
        >
          {item.kind === 'comment' && (
            <CommentThreadCard
              autoFocusReply={
                item.id === activeFocusThreadId && tops.has(item.id)
              }
              id={item.id}
              onThreadAction={(action, threadId) => {
                announceCommentThreadAction(editor, action, threadId);
                requestAnimationFrame(() => {
                  const document = editableRef.current?.ownerDocument;

                  if (document?.activeElement === document?.body) {
                    editableRef.current?.focus({ preventScroll: true });
                  }
                });
              }}
              showReply={item.id === activeId}
            />
          )}
          {item.kind === 'suggestion' && (
            <SuggestionDiscussionCard
              createdAt={new Date(item.group.createdAt ?? 0)}
              group={item.group}
              onDecisionApplied={() => {
                if (hasPlugin(editor, NavigationFeedbackPlugin)) {
                  navigationFeedbackClear(editor);
                }
                if (activeId === item.id) setActiveSuggestionId?.(null);
                const selRange = rangeOf(selectionOf(editor));
                const selRoot = selRange ? ends(selRange).root : undefined;
                if (
                  !focusEditor(
                    editor,
                    selRoot && selRoot !== 'main'
                      ? { root: selRoot }
                      : undefined
                  )
                ) {
                  editableRef.current?.focus({ preventScroll: true });
                }
              }}
              threadIds={item.threadIds}
            />
          )}
          {item.kind === 'pending' && (
            <PendingCommentComposer
              autoFocus={placedPending === pending}
              key={item.pending.id}
              onCreated={handlePendingCreated}
              onSubmitFailed={handlePendingSubmitFailed}
              onSubmitStart={() => handlePendingSubmitStart(item.pending)}
              pending={item.pending}
              pendingRange={item.range}
            />
          )}
        </FloatingCard>
      ))}
    </div>
  );
}

function SuggestionFloatingColumn(props: {
  column: MarginColumn;
  editableRef: React.RefObject<HTMLDivElement | null>;
  items: readonly FloatingItem[];
  mounted: Mounted | null | undefined;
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
    <FloatingColumn
      {...props}
      activeSuggestionId={activeId}
      setActiveSuggestionId={setActiveId}
      suggestions
    />
  );
}

// While the column shows every card, the block buttons that open the popover
// would only duplicate it.
const HIDE_BLOCK_TRIGGERS =
  '[data-floating-discussion-active="true"] [data-discussion-block-trigger] { display: none; }';

const PENDING_HIGHLIGHT_STYLE = buildDiscussionPendingStyle(
  'data-floating-discussion-pending-active',
  '[data-floating-discussion]'
);

// Room for the text column beside a 284px card column, with the text column
// centered when the page is wide enough. The page title follows the text.
const RESERVE_MARGIN = buildDiscussionMarginStyle(
  'data-floating-discussion-margin-active',
  '[data-floating-discussion]'
);

// Narrows the paged shell from the right so the sheet and its page surfaces
// center together in the space left of the card column.
const reservePagedMarginRule = (px: number) =>
  `[data-floating-discussion-paged-active="true"] [data-editor-pagination-shell="true"][data-editor-paged="true"]:not([data-floating-discussion] *) { width: calc(100% - ${px}px) !important; }`;

/**
 * Right-margin floating discussion column: cards beside the editable when the
 * margin fits, otherwise the discussion popover. On desktop, a page with cards
 * makes room for the column by narrowing its text.
 */
function FloatingDiscussion(slotProps: SlotProps) {
  const { mounted } = slotProps;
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
  const suggestions = useEditorSelector(
    (current) =>
      hasPlugin(current, AuthoredPlugin) &&
      hasPlugin(current, AuthoredReactPlugin)
  );
  const openThreadIds = useOpenCommentThreadIds();
  const items = useFloatingItems(editor, openThreadIds, suggestions);
  const commentsPanel = useCommentsPanelState(editor);
  const { reservation, settled: reservationSettled } =
    useMarginReservation(editableRef);
  const hasCards = !commentsPanel.open && items.length > 0;
  const reserveMargin = hasCards && reservation.pageless;
  const reservePagedPx = hasCards ? reservation.pagedPx : 0;
  const { column, settled: columnSettled } = useMarginColumn(
    editableRef,
    reserveMargin || reservePagedPx
  );
  const PopoverDiscussion = DiscussionSlots.afterEditable;
  const layoutSettled = reservationSettled && columnSettled;
  const showColumn = !commentsPanel.open && column !== null;

  React.useLayoutEffect(() => {
    const cleanups = [
      syncDiscussionHostAttr(
        editableRef.current,
        'data-floating-discussion-margin-active',
        reserveMargin
      ),
      syncDiscussionHostAttr(
        editableRef.current,
        'data-floating-discussion-paged-active',
        reservePagedPx > 0
      ),
      syncDiscussionHostAttr(
        editableRef.current,
        'data-floating-discussion-active',
        Boolean(layoutSettled && showColumn)
      ),
    ];
    return () => {
      for (const cleanup of cleanups) cleanup();
    };
  }, [editableRef, layoutSettled, reserveMargin, reservePagedPx, showColumn]);

  return (
    <PendingCommentFocusGuardProvider editableRef={editableRef}>
      {reserveMargin && (
        <>
          <span className="hidden" data-floating-discussion-margin="true" />
          <style href="floating-discussion-margin" precedence="default">
            {RESERVE_MARGIN}
          </style>
        </>
      )}
      {reservePagedPx > 0 && (
        <>
          <span className="hidden" data-floating-discussion-paged-margin="" />
          <style>{reservePagedMarginRule(reservePagedPx)}</style>
        </>
      )}
      {!commentsPanel.open && !layoutSettled ? null : !showColumn ? (
        <PopoverDiscussion {...slotProps} />
      ) : (
        <>
          <style href="floating-discussion" precedence="default">
            {HIDE_BLOCK_TRIGGERS}
          </style>
          {suggestions ? (
            <SuggestionFloatingColumn
              column={column}
              editableRef={editableRef}
              items={items}
              mounted={mounted}
            />
          ) : (
            <FloatingColumn
              activeSuggestionId={null}
              column={column}
              editableRef={editableRef}
              items={items}
              mounted={mounted}
              setActiveSuggestionId={null}
              suggestions={false}
            />
          )}
        </>
      )}
    </PendingCommentFocusGuardProvider>
  );
}

export const FloatingDiscussionSlots = {
  ...DiscussionSlots,
  afterEditable: FloatingDiscussion,
} satisfies Record<string, unknown>;

const DiscussionRoot =
  FloatingDiscussionSlots.wrapRoot as React.ComponentType<SlotProps>;

export function FloatingDiscussionRuntime(slotProps: SlotProps) {
  return (
    <DiscussionRoot {...slotProps}>
      <FloatingDiscussion {...slotProps} />
    </DiscussionRoot>
  );
}

export const FloatingDiscussionKit = [
  ...CommentKit,
  CommentsPlugin,
  DiscussionBlockPlugin,
  slotView('afterEditable', FloatingDiscussion),
  slotView('wrapRoot', DiscussionRoot),
];
