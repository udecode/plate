'use client';

import { cn } from 'cn';
import { type Range, RangeApi } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { AuthoredReactPlugin, useActiveAuthored } from 'platejs/authored/react';
import { BaseCommentsPlugin } from 'platejs/comments';
import {
  CommentsPlugin,
  useActiveCommentIds,
  useOpenCommentThreadIds,
  usePendingComment,
} from 'platejs/comments/react';
import {
  type EditableSiblingProps,
  NavigationFeedbackPlugin,
  requestMeasure,
  useEditor,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import {
  CommentComposer,
  CommentKit,
  CommentThreadCard,
  getPendingCommentDraft,
  setPendingCommentDraft,
} from '@/registry/components/editor/comment';
import {
  announceCommentThreadAction,
  compareDiscussionOrder,
  DiscussionBlockTrigger,
  type DiscussionOrderKey,
  DiscussionSlots,
  SuggestionDiscussionCard,
  useCommentsPanelState,
  useRegisterCommentsPanel,
} from '@/registry/components/editor/discussion';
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

const MARGIN_GAP = 32;
const MIN_MARGIN_GAP = 16;
const MIN_MARGIN_WIDTH = 256;
const PAGED_GAP = 16;
const PAGED_MIN_TOP = 12;
const PENDING_ID = FLOATING_DISCUSSION_PENDING_ID;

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
  const { api: comments } = editor.plugin(BaseCommentsPlugin);
  const createdAt =
    item.kind === 'suggestion'
      ? new Date(item.group.createdAt)
      : item.kind === 'comment'
        ? new Date(comments.getThread(item.id)?.createdAt ?? 0)
        : new Date();

  return { createdAt, start: RangeApi.start(item.range) };
};

const readItems = (
  editor: RuntimeEditor,
  openThreadIds: readonly string[],
  suggestions: boolean
): readonly FloatingItem[] =>
  readFloatingDiscussionItems(editor, {
    authoredPlugin: suggestions ? AuthoredPlugin : undefined,
    commentsPlugin: BaseCommentsPlugin,
    includeSuggestions: suggestions,
    visibleThreadIds: openThreadIds,
  }).toSorted(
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
    const { api: comments } = editor.plugin(CommentsPlugin);
    const unsubscribes = [
      comments.subscribeThreads(schedule),
      comments.subscribeAttachments(schedule),
      comments.subscribeSnapshot(schedule),
      editor.subscribeCommit((commit) => {
        if (commit.changed.hasAny('document')) schedule();
      }),
      ...(suggestions
        ? [editor.plugin(AuthoredPlugin).api.subscribeChanges(schedule)]
        : []),
    ];

    return () => {
      cancelAnimationFrame(frame);
      for (const unsubscribe of unsubscribes) unsubscribe();
    };
  }, [editor, suggestions, visibleThreadIds]);

  return items;
};

type MarginColumn = Readonly<{ left: number; width: number }>;

/** The column's box in the editable's right margin, or null when it does not fit. */
const useMarginColumn = (
  editor: RuntimeEditor,
  editableRef: EditableSiblingProps['editableRef'],
  reserved: number | boolean
) => {
  const [column, setColumn] = React.useState<MarginColumn | null>(null);

  React.useLayoutEffect(() => {
    const editable = editableRef.current;
    if (!editable) return undefined;

    const container =
      editable.closest<HTMLElement>('[data-slot="editor-container"]') ??
      (editable.offsetParent instanceof HTMLElement
        ? editable.offsetParent
        : null);
    const key = {};
    let cancel: (() => void) | null = null;
    const schedule = () => {
      cancel?.();
      cancel = requestMeasure(editor, {
        key,
        read: () => {
          const paddingRight = Number.parseFloat(
            getComputedStyle(editable).paddingRight
          );

          if (editable.hasAttribute('data-editor-paged')) {
            // The column sits in the editor container, beside the paged shell,
            // so the sheet is measured from the container's edge.
            const zoom = resolveFloatingDiscussionZoom(editable);
            const sheetRightPx = container
              ? (editable.getBoundingClientRect().right -
                  container.getBoundingClientRect().left) /
                zoom
              : undefined;
            const pagedLayout = resolveFloatingDiscussionColumn({
              containerClientWidth: container?.clientWidth,
              editableOffsetLeft: editable.offsetLeft,
              editableOffsetWidth: editable.offsetWidth,
              editablePaddingRight: paddingRight,
              isPaged: true,
              sheetRightPx,
            });

            return pagedLayout.visible
              ? { left: pagedLayout.left, width: pagedLayout.width }
              : null;
          }

          if (paddingRight < MIN_MARGIN_WIDTH) return null;

          const width = Math.min(
            280,
            Math.max(248, Math.floor(paddingRight - 28))
          );
          const gap = Math.max(
            MIN_MARGIN_GAP,
            Math.min(MARGIN_GAP, paddingRight - width - 12)
          );
          const left =
            editable.offsetLeft + editable.offsetWidth - paddingRight + gap;

          return { left, width };
        },
        write: (next) => {
          cancel = null;
          setColumn((current) =>
            next === null
              ? current === null
                ? current
                : null
              : current?.left === next.left && current.width === next.width
                ? current
                : next
          );
        },
      });
    };
    const observer = new ResizeObserver(schedule);
    const attrObserver = new MutationObserver(schedule);

    observer.observe(editable);
    if (container && container !== editable) observer.observe(container);
    attrObserver.observe(editable, {
      attributeFilter: ['data-editor-paged', 'data-editor-paged-id'],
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
      observer.disconnect();
      attrObserver.disconnect();
    };
    // A reserved margin moves the page before the observer hears it, so the
    // column is measured again in the same frame.
  }, [editor, editableRef, reserved]);

  return column;
};

type MarginReservation = Readonly<{ pageless: boolean; pagedPx: number }>;

const NO_RESERVATION: MarginReservation = { pageless: false, pagedPx: 0 };

/**
 * How the page can make room for the column. A pageless page narrows its text
 * on a desktop window. A paged sheet moves left by `pagedPx` when its centered
 * margins are too narrow for the cards but the container fits both.
 */
const useMarginReservation = (
  editor: RuntimeEditor,
  editableRef: EditableSiblingProps['editableRef']
) => {
  const [reservation, setReservation] =
    React.useState<MarginReservation>(NO_RESERVATION);

  React.useLayoutEffect(() => {
    const editable = editableRef.current;
    const view = editable?.ownerDocument.defaultView;

    if (!editable || !view) return undefined;

    const container = editable.closest<HTMLElement>(
      '[data-slot="editor-container"]'
    );
    const key = {};
    let cancel: (() => void) | null = null;
    const schedule = () => {
      cancel?.();
      cancel = requestMeasure(editor, {
        key,
        read: (): MarginReservation => {
          if (!editable.hasAttribute('data-editor-paged')) {
            return {
              pageless:
                view.innerWidth >= 1200 &&
                editable.clientWidth >= 900 &&
                editable.dataset.variant !== 'fullWidth',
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
        write: (next) => {
          cancel = null;
          setReservation((current) =>
            current.pageless === next.pageless &&
            current.pagedPx === next.pagedPx
              ? current
              : next
          );
        },
      });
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
  }, [editor, editableRef]);

  return reservation;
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
const flashBlock = (editor: RuntimeEditor, range: Range) => {
  const index = Math.min(range.anchor.path[0], range.focus.path[0]);
  const key = editor.key([index]);

  if (key) {
    editor.plugin(NavigationFeedbackPlugin).api.flashTarget({
      attributes: { className: 'rounded-md bg-highlight/25' },
      key,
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
    // oxlint-disable-next-line react/set-state-in-effect, react-doctor/no-adjust-state-on-prop-change -- enable CSS transition only after initial anchor paint
    if (top !== undefined) setPlaced(true);
  }, [top]);

  return (
    <div
      className={cn(
        'pointer-events-auto absolute inset-x-0 top-0 rounded-xl border border-border bg-popover p-3 text-popover-foreground shadow-xs transition-[translate,opacity] duration-150 ease-out motion-reduce:transition-none',
        animate && placed && 'transition-[transform,translate,opacity]',
        'data-[active=true]:z-10 data-[active=true]:border-foreground/20 data-[active=true]:bg-popover data-[active=true]:shadow-md data-[active=true]:ring-1 data-[active=true]:ring-ring/25',
        'data-[hover=true]:border-foreground/15 data-[hover=true]:bg-popover',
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
  setActiveSuggestionId,
  suggestions,
}: EditableSiblingProps & {
  activeSuggestionId: string | null;
  column: MarginColumn;
  items: readonly FloatingItem[];
  setActiveSuggestionId: ((id: string | null) => void) | null;
  suggestions: boolean;
}) {
  const editor = useEditor();
  const { api: comments } = editor.plugin(CommentsPlugin);
  const activeCommentIds = useActiveCommentIds();
  const pending = usePendingComment();
  const [focusThreadId, setFocusThreadId] = React.useState<string | null>(null);
  const submittingPendingRef = React.useRef<PendingComment | null>(null);
  const activeFocusThreadId =
    focusThreadId !== null &&
    (pending || activeCommentIds.includes(focusThreadId))
      ? focusThreadId
      : null;
  const columnRef = React.useRef<HTMLDivElement>(null);
  const cardsRef = React.useRef(new Map<string, HTMLDivElement>());
  const [tops, setTops] = React.useState<ReadonlyMap<string, number>>(
    () => new Map()
  );
  const [columnHeight, setColumnHeight] = React.useState(0);
  const observerRef = React.useRef<ResizeObserver | null>(null);
  // The editor focuses only on its first autoFocus, so each new comment gets
  // a fresh composer, mounted with focus once its card sits at the selection.
  const [placedPending, setPlacedPending] =
    React.useState<PendingComment | null>(null);

  const resolvedActiveSuggestionGroupId = useEditorSelector(
    (current) =>
      activeSuggestionId && suggestions
        ? (current.plugin(AuthoredPlugin).read.groupOf(activeSuggestionId)
            ?.id ?? activeSuggestionId)
        : null,
    { dependsOn: 'authored' }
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
    const measureKey = {};
    let cancelMeasure: (() => void) | null = null;
    const scheduleLayout = () => {
      cancelMeasure?.();
      cancelMeasure = requestMeasure(editor, {
        key: measureKey,
        read: () => {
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
        write: (measured) => {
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
        },
      });
    };

    layoutRef.current = scheduleLayout;
    scheduleLayout();

    return () => {
      cancelMeasure?.();
    };
  }, [activeId, editableRef, editor, items, suggestions]);

  // One observer watches every card and the editable, so a card that grows and
  // text that reflows, such as after an image loads, both lay the column out
  // again.
  React.useEffect(() => {
    const editable = editableRef.current;
    const container = editable?.closest<HTMLElement>(
      '[data-slot="editor-container"]'
    );
    const view = editable?.ownerDocument.defaultView;
    const layout = () => layoutRef.current();
    const observer = new ResizeObserver(layout);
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

    return () => {
      observer.disconnect();
      zoomObserver.disconnect();
      view?.removeEventListener('resize', layout);
    };
  }, [editableRef]);

  React.useEffect(() => {
    const clearIfEnded = () => {
      setFocusThreadId((current) => {
        if (current === null) return null;
        if (comments.getSnapshot().pending) return current;
        return comments.activeIds().includes(current) ? current : null;
      });
    };
    const unsubActive = comments.subscribeActive(clearIfEnded);
    const unsubSnapshot = comments.subscribeSnapshot(clearIfEnded);

    return () => {
      unsubActive();
      unsubSnapshot();
    };
  }, [comments]);

  // Closing the composer unmounts the focused element; hand focus back to the
  // page unless a newly created thread card is taking focus or the user moved it.
  const hasPending = items.some((item) => item.kind === 'pending');
  const hadPendingRef = React.useRef(false);

  React.useEffect(() => {
    const closed = hadPendingRef.current && !hasPending;

    hadPendingRef.current = hasPending;
    if (
      !closed ||
      submittingPendingRef.current !== null ||
      activeFocusThreadId !== null
    ) {
      return;
    }

    const document = editableRef.current?.ownerDocument;

    if (document?.activeElement === document?.body) {
      editableRef.current?.focus({ preventScroll: true });
    }
  }, [activeFocusThreadId, editableRef, hasPending]);

  // Hovering a card or its text marks the pair, the way activating it does.
  const [hoverId, setHoverId] = React.useState<string | null>(null);
  React.useEffect(() => {
    const root = editableRef.current;
    if (!root) return undefined;

    const onMouseOver = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const mark = target?.closest(
        '[data-comment-id], [data-editor-authored-groups]'
      );
      const ids =
        mark?.getAttribute('data-comment-id')?.split(' ') ??
        mark?.getAttribute('data-editor-authored-groups')?.split(' ') ??
        [];
      const item = items.find(
        ({ id, kind }) => kind !== 'pending' && ids.includes(id)
      );

      setHoverId(item?.id ?? null);
    };
    // React runs a card's onMouseEnter before the page's native mouseleave,
    // so moving onto a card must not clear the hover it just set.
    const onMouseLeave = (event: MouseEvent) => {
      const next =
        event.relatedTarget instanceof Element ? event.relatedTarget : null;

      if (next?.closest('[data-floating-discussion-card]')) return;
      setHoverId(null);
    };

    root.addEventListener('mouseover', onMouseOver);
    root.addEventListener('mouseleave', onMouseLeave);

    return () => {
      root.removeEventListener('mouseover', onMouseOver);
      root.removeEventListener('mouseleave', onMouseLeave);
    };
  }, [editableRef, items]);

  const hoveredItem = items.find((item) => item.id === hoverId);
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
      if (!activeCommentIds.includes(item.id)) comments.setActive([item.id]);
      setActiveSuggestionId?.(null);
      return;
    }
    if (activeCommentIds.length > 0) comments.setActive([]);
    setActiveSuggestionId?.(item.id);
  };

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
        if (activeCommentIds.length > 0) comments.setActive([]);
        setActiveSuggestionId?.(null);
        editableRef.current?.focus({ preventScroll: true });
      }}
      ref={columnRef}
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
          onHover={setHoverId}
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
              createdAt={new Date(item.group.createdAt)}
              group={item.group}
              onDecisionApplied={() =>
                editableRef.current?.focus({ preventScroll: true })
              }
              threadIds={item.threadIds}
            />
          )}
          {item.kind === 'pending' && (
            <CommentComposer
              ariaLabel="New comment"
              autoFocus={placedPending === pending}
              initialBody={getPendingCommentDraft(editor, item.pending.id)}
              key={item.pending.id}
              onCancel={() => {
                setPendingCommentDraft(editor, item.pending.id, null);
                if (submittingPendingRef.current === item.pending) {
                  submittingPendingRef.current = null;
                }
                setFocusThreadId(null);
                comments.cancel();
              }}
              onDraftChange={(draft) =>
                setPendingCommentDraft(editor, item.pending.id, draft)
              }
              onSubmit={async (body) => {
                submittingPendingRef.current = item.pending;
                try {
                  const result = await comments.create(body);

                  if (result.status === 'applied') {
                    setPendingCommentDraft(editor, item.pending.id, null);
                  }
                  if (
                    result.status === 'applied' &&
                    comments.activeIds().includes(result.value)
                  ) {
                    setFocusThreadId(result.value);
                  } else {
                    setFocusThreadId(null);
                  }
                  return result;
                } finally {
                  if (submittingPendingRef.current === item.pending) {
                    submittingPendingRef.current = null;
                  }
                }
              }}
              placeholder="Write a comment..."
              variant="inline"
            />
          )}
        </FloatingCard>
      ))}
    </div>
  );
}

function SuggestionFloatingColumn(
  props: EditableSiblingProps & {
    column: MarginColumn;
    items: readonly FloatingItem[];
  }
) {
  const { activeId, setActiveId } = useActiveAuthored();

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
  '*:has(> [data-floating-discussion]) [data-discussion-block-trigger] { display: none; }';

const PENDING_HIGHLIGHT_STYLE = `
*:has(> [data-floating-discussion][data-floating-discussion-pending="true"]) [data-editor="true"]:not([data-variant="comment"]):not([data-floating-discussion] *) [data-editor-inactive-selection] {
  border-bottom: 2px solid color-mix(in oklab, var(--color-highlight) 85%, transparent);
  background-color: color-mix(in oklab, var(--color-highlight) 35%, transparent);
}`;

// Room for the text column beside a 284px card column, with the text column
// centered when the page is wide enough. The page title follows the text.
const RESERVE_MARGIN = `
[data-document-surface]:not([data-editor-paged]):has([data-floating-discussion-margin="true"]) > [data-node-selection-start],
*:has(> [data-floating-discussion-margin="true"]) [data-editor="true"][data-variant="default"]:not([data-floating-discussion] *):not([data-editor-paged]):not([data-editor-paged] *),
*:has(> [data-floating-discussion-margin="true"]) [data-editor="true"][data-variant="demo"]:not([data-floating-discussion] *):not([data-editor-paged]):not([data-editor-paged] *),
*:has(> [data-floating-discussion-margin="true"]) > [contenteditable="true"]:not([data-variant="comment"]):not([data-variant="fullWidth"]):not([data-variant="select"]):not([data-variant="ai"]):not([data-variant="aiChat"]):not([data-variant="none"]):not([data-editor-paged]) {
  padding-inline-start: max(64px, calc(100% - 700px - max(284px, calc(50% - 350px)))) !important;
  padding-inline-end: max(284px, calc(50% - 350px)) !important;
}`;

// Narrows the paged shell from the right so the sheet and its page surfaces
// center together in the space left of the card column.
const reservePagedMarginRule = (px: number) =>
  `*:has(> [data-floating-discussion-paged-margin]) [data-editor-pagination-shell="true"][data-editor-paged="true"]:not([data-floating-discussion] *) { width: calc(100% - ${px}px) !important; }`;

/**
 * Right-margin floating discussion column: cards beside the editable when the
 * margin fits, otherwise the discussion popover. On desktop, a page with cards
 * makes room for the column by narrowing its text.
 */
function FloatingDiscussion({ editableRef }: EditableSiblingProps) {
  const editor = useEditor();
  const suggestions = useEditorSelector(
    (current) =>
      current.plugin(AuthoredPlugin).installed &&
      current.plugin(AuthoredReactPlugin).installed
  );
  const openThreadIds = useOpenCommentThreadIds();
  const items = useFloatingItems(editor, openThreadIds, suggestions);
  const commentsPanel = useCommentsPanelState(editor);
  const reservation = useMarginReservation(editor, editableRef);
  const hasCards = !commentsPanel.open && items.length > 0;
  const reserveMargin = hasCards && reservation.pageless;
  const reservePagedPx = hasCards ? reservation.pagedPx : 0;
  const column = useMarginColumn(
    editor,
    editableRef,
    reserveMargin || reservePagedPx
  );
  const PopoverDiscussion = DiscussionSlots.afterEditable;
  const showColumn = !commentsPanel.open && column !== null;

  return (
    <>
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
      {!showColumn ? (
        <PopoverDiscussion editableRef={editableRef} />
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
            />
          ) : (
            <FloatingColumn
              activeSuggestionId={null}
              column={column}
              editableRef={editableRef}
              items={items}
              setActiveSuggestionId={null}
              suggestions={false}
            />
          )}
        </>
      )}
    </>
  );
}

export const FloatingDiscussionSlots = {
  ...DiscussionSlots,
  afterEditable: FloatingDiscussion,
} satisfies typeof CommentsPlugin.slots;

const DiscussionRoot =
  FloatingDiscussionSlots.wrapRoot as React.ComponentType<React.PropsWithChildren>;

export function FloatingDiscussionRuntime({
  editableRef,
}: EditableSiblingProps) {
  return (
    <DiscussionRoot>
      <FloatingDiscussion editableRef={editableRef} />
    </DiscussionRoot>
  );
}

export const FloatingDiscussionKit = [
  ...CommentKit,
  CommentsPlugin.configure({ slots: FloatingDiscussionSlots }),
];
