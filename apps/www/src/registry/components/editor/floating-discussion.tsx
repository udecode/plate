'use client';

import { cn } from 'cn';
import { getEditorRuntimeOwner, type Range, RangeApi } from 'platejs';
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
  useIsomorphicLayoutEffect,
} from 'platejs/react';
import * as React from 'react';
import { toast } from 'sonner';

import {
  CommentComposer,
  CommentKit,
  type CommentThreadAction,
  CommentThreadCard,
  getPendingCommentDraft,
  setPendingCommentDraft,
} from '@/registry/components/editor/comment';
import {
  compareDiscussionOrder,
  type DiscussionOrderKey,
  DiscussionSlots,
  SuggestionDiscussionCard,
} from '@/registry/components/editor/discussion';
import {
  buildFloatingDiscussionHoverRule,
  computeFloatingDiscussionPositions,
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
const PENDING_ID = FLOATING_DISCUSSION_PENDING_ID;

type RuntimeEditor = ReturnType<typeof useEditor>;

type CommentsPanelState = Readonly<{ composer: boolean; open: boolean }>;
type CommentsPanelClaim = { composer: boolean };
type CommentsPanelRegistry = {
  claims: Set<CommentsPanelClaim>;
  listeners: Set<() => void>;
  snapshot: CommentsPanelState;
};

const EMPTY_COMMENTS_PANEL_STATE: CommentsPanelState = Object.freeze({
  composer: false,
  open: false,
});

const commentsPanelByOwner = new WeakMap<object, CommentsPanelRegistry>();

const getCommentsPanelOwner = (editor: RuntimeEditor): object => {
  try {
    return getEditorRuntimeOwner(editor);
  } catch {
    return editor;
  }
};

const getOrCreateCommentsPanelRegistry = (
  owner: object
): CommentsPanelRegistry => {
  let registry = commentsPanelByOwner.get(owner);
  if (!registry) {
    registry = {
      claims: new Set(),
      listeners: new Set(),
      snapshot: EMPTY_COMMENTS_PANEL_STATE,
    };
    commentsPanelByOwner.set(owner, registry);
  }
  return registry;
};

const syncCommentsPanelSnapshot = (
  owner: object,
  registry: CommentsPanelRegistry
) => {
  const open = registry.claims.size > 0;
  let composer = false;
  for (const claim of registry.claims) {
    if (claim.composer) {
      composer = true;
      break;
    }
  }
  const changed =
    registry.snapshot.open !== open || registry.snapshot.composer !== composer;
  if (changed) {
    registry.snapshot = open
      ? Object.freeze({ composer, open })
      : EMPTY_COMMENTS_PANEL_STATE;
    for (const listener of [...registry.listeners]) {
      listener();
    }
  }
  if (registry.claims.size === 0 && registry.listeners.size === 0) {
    commentsPanelByOwner.delete(owner);
  }
};

/**
 * Registers an application Comments sidebar panel for the current editor's
 * runtime owner so `FloatingDiscussion` yields margin cards (and pending
 * popovers when `composer` is true) strictly for that editor.
 */
export const useRegisterCommentsPanel = (
  options?: Readonly<{ composer?: boolean }>
) => {
  const editor = useEditor();
  const owner = getCommentsPanelOwner(editor);
  const composer = Boolean(options?.composer);
  const claimRef = React.useRef<CommentsPanelClaim | null>(null);

  useIsomorphicLayoutEffect(() => {
    const claim: CommentsPanelClaim = { composer };
    claimRef.current = claim;
    const registry = getOrCreateCommentsPanelRegistry(owner);
    registry.claims.add(claim);
    syncCommentsPanelSnapshot(owner, registry);

    return () => {
      if (claimRef.current === claim) {
        claimRef.current = null;
      }
      registry.claims.delete(claim);
      syncCommentsPanelSnapshot(owner, registry);
    };
  }, [owner]);

  useIsomorphicLayoutEffect(() => {
    const claim = claimRef.current;
    if (!claim || claim.composer === composer) return;
    claim.composer = composer;
    const registry = commentsPanelByOwner.get(owner);
    if (registry) {
      syncCommentsPanelSnapshot(owner, registry);
    }
  }, [composer, owner]);
};

/** Offers a one-click undo after a thread is resolved. */
export const announceCommentThreadAction = (
  editor: RuntimeEditor,
  action: CommentThreadAction,
  threadId: string
) => {
  if (action !== 'resolve') return;

  toast('Comment resolved', {
    action: {
      label: 'Undo',
      onClick: () => {
        void editor.plugin(CommentsPlugin).api.reopen(threadId);
      },
    },
  });
};

/** Whether an application Comments panel is registered for this editor's runtime owner. */
const useCommentsPanelState = (editor: RuntimeEditor): CommentsPanelState => {
  const owner = getCommentsPanelOwner(editor);
  const subscribe = React.useCallback(
    (listener: () => void) => {
      const registry = getOrCreateCommentsPanelRegistry(owner);
      registry.listeners.add(listener);
      return () => {
        registry.listeners.delete(listener);
        if (registry.claims.size === 0 && registry.listeners.size === 0) {
          commentsPanelByOwner.delete(owner);
        }
      };
    },
    [owner]
  );
  const getSnapshot = React.useCallback(
    () =>
      commentsPanelByOwner.get(owner)?.snapshot ?? EMPTY_COMMENTS_PANEL_STATE,
    [owner]
  );

  return React.useSyncExternalStore(
    subscribe,
    getSnapshot,
    () => EMPTY_COMMENTS_PANEL_STATE
  );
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
  }).toSorted((left, right) =>
    compareDiscussionOrder(
      itemOrderKey(editor, left),
      itemOrderKey(editor, right)
    )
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
  reserved: boolean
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
            const offsetParent =
              editable.offsetParent instanceof HTMLElement
                ? editable.offsetParent
                : container;
            const zoom = resolveFloatingDiscussionZoom(editable);
            const sheetRightPx = offsetParent
              ? (editable.getBoundingClientRect().right -
                  offsetParent.getBoundingClientRect().left) /
                zoom
              : undefined;
            const pagedLayout = resolveFloatingDiscussionColumn({
              containerClientWidth: offsetParent?.clientWidth,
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
    // A reserved margin changes the padding before the observer hears it, so
    // the column is measured again in the same frame.
  }, [editor, editableRef, reserved]);

  return column;
};

/**
 * Whether the page is wide enough to make room for the column: a desktop
 * window and a page that is not full width.
 */
const useCanReserveMargin = (
  editor: RuntimeEditor,
  editableRef: EditableSiblingProps['editableRef']
) => {
  const [canReserve, setCanReserve] = React.useState(false);

  React.useLayoutEffect(() => {
    const editable = editableRef.current;
    const view = editable?.ownerDocument.defaultView;

    if (!editable || !view) return undefined;

    const key = {};
    let cancel: (() => void) | null = null;
    const schedule = () => {
      cancel?.();
      cancel = requestMeasure(editor, {
        key,
        read: () =>
          view.innerWidth >= 1200 &&
          editable.clientWidth >= 900 &&
          editable.dataset.variant !== 'fullWidth' &&
          !editable.hasAttribute('data-editor-paged'),
        write: (next) => {
          cancel = null;
          setCanReserve(next);
        },
      });
    };
    const observer = new view.ResizeObserver(schedule);
    const attrObserver = new view.MutationObserver(schedule);

    observer.observe(editable);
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

  return canReserve;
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

          const anchorTops = measureFloatingDiscussionAnchorTops(
            editor,
            items,
            {
              anchorOffsetPx: 16,
              authoredPlugin: suggestions ? AuthoredPlugin : undefined,
              container: columnElement,
              editable: editableRef.current,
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

          return new Map(
            computeFloatingDiscussionPositions(anchors, 10, {
              preserveOrder: true,
            }).map(({ id, top }) => [id, top])
          );
        },
        write: (next) => {
          cancelMeasure = null;
          if (!next) return;

          const pendingItem = items.find((item) => item.kind === 'pending');

          setTops((current) => (sameTops(current, next) ? current : next));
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
    const observer = new ResizeObserver(() => layoutRef.current());

    observerRef.current = observer;
    if (editableRef.current) observer.observe(editableRef.current);
    for (const element of cardsRef.current.values()) observer.observe(element);

    return () => observer.disconnect();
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
    <div
      className="pointer-events-none absolute top-0 z-10"
      contentEditable={false}
      data-editor-keep-selection-visible=""
      data-floating-discussion=""
      ref={columnRef}
      style={{ left: column.left, width: column.width }}
    >
      {hoverRule && <style>{hoverRule}</style>}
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

// Room for the text column beside a 284px card column, with the text column
// centered when the page is wide enough. The page title follows the text.
const RESERVE_MARGIN = `
[data-document-surface]:not([data-editor-paged]):has([data-floating-discussion-margin="true"]) > [data-node-selection-start],
*:has(> [data-floating-discussion-margin="true"]) [data-editor="true"][data-variant="default"]:not([data-floating-discussion] *):not([data-editor-paged]):not([data-editor-paged] *),
*:has(> [data-floating-discussion-margin="true"]) [data-editor="true"][data-variant="demo"]:not([data-floating-discussion] *):not([data-editor-paged]):not([data-editor-paged] *),
*:has(> [data-floating-discussion-margin="true"]) > [contenteditable="true"]:not([data-variant="comment"]):not([data-variant="fullWidth"]):not([data-editor-paged]) {
  padding-inline-start: max(64px, calc(100% - 700px - max(284px, calc(50% - 350px)))) !important;
  padding-inline-end: max(284px, calc(50% - 350px)) !important;
}`;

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
  const canReserveMargin = useCanReserveMargin(editor, editableRef);
  const reserveMargin =
    !commentsPanel.open && canReserveMargin && items.length > 0;
  const column = useMarginColumn(editor, editableRef, reserveMargin);
  const pending = usePendingComment();
  const activeCommentIds = useActiveCommentIds();
  const PopoverDiscussion = DiscussionSlots.afterEditable;
  // A registered Comments panel already lists threads (and composes new
  // comments when registered with `composer: true`), so hide duplicate
  // floating cards and popovers while it is open.
  const suppressPopover =
    commentsPanel.open &&
    ((Boolean(pending) && commentsPanel.composer) ||
      (!pending && activeCommentIds.length > 0));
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
      {!showColumn ? (
        !suppressPopover && <PopoverDiscussion editableRef={editableRef} />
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

export const FloatingDiscussionKit = [
  ...CommentKit,
  CommentsPlugin.configure({ slots: FloatingDiscussionSlots }),
];
