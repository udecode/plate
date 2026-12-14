'use client';

import { cn } from 'cn';
import { XIcon } from 'lucide-react';
import { createEditorView, type NodeKey, RangeApi } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { useActiveAuthored } from 'platejs/authored/react';
import {
  CommentsPlugin,
  useActiveCommentIds,
  usePendingComment,
} from 'platejs/comments/react';
import {
  type EditableSiblingProps,
  useEditor,
  useEditorRootAreas,
  useEditorRootElement,
  useEditorSelector,
  useIsomorphicLayoutEffect,
  useModelEditor,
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
  DISCUSSION_MARGIN_MIN_VIEWPORT_WIDTH,
  isDiscussionMarginVariantEligible,
  resolveEnclosingBlockBounds,
} from '@/registry/components/editor/discussion-shared';
import {
  type CommentItem,
  DISCUSSION_DOCUMENT_DEPENDENCIES,
  DISCUSSION_PAGE_SIZE,
  type DiscussionItem,
  type DiscussionSnapshot,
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
} from '@/registry/components/editor/discussion-store';
import { SuggestionDiscussionCard } from '@/registry/components/editor/discussion-suggestion-card';
import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from '@/registry/components/editor/floating-popover';
import { useOverlayPortalContainer } from '@/registry/components/editor/toolbar-overlay';
import { useVisibleAnchor } from '@/registry/hooks/use-visible-anchor';

const DISCUSSION_MARGIN_STYLE = buildDiscussionMarginStyle(
  '[data-discussion-root][data-discussion-margin-reserve="true"]',
  '[data-discussion-popover]'
);

const DISCUSSION_PENDING_STYLE = buildDiscussionPendingStyle(
  '[data-discussion-root][data-discussion-pending="true"]',
  '[data-discussion-popover]'
);

/**
 * Whether an inline comment composer (and its immediately posted thread card)
 * opens in the right margin beside its text on wide desktop pages, instead of
 * in a popover below the text. Uses existing right padding with zero layout
 * shift when available, reserving margin only on wide default or demo editors.
 */
const useMarginAnchor = (
  editableRef: EditableSiblingProps['editableRef'],
  enabled: boolean
) => {
  const [state, setState] = React.useState<{
    margin: boolean;
    reserve: boolean;
  }>({ margin: false, reserve: false });
  const reservingRef = React.useRef(false);

  useIsomorphicLayoutEffect(() => {
    const editable = editableRef.current;
    const view = editable?.ownerDocument.defaultView;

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
        Number.parseFloat(view.getComputedStyle(editable).paddingRight) >= 268;
      const canReserve =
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
  }, [editableRef, enabled]);

  return enabled ? state : { margin: false, reserve: false };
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
  const dismissRef = React.useRef(onDismiss);
  const openRef = React.useRef(onOpen);

  useIsomorphicLayoutEffect(() => {
    dismissRef.current = onDismiss;
    openRef.current = onOpen;
  });

  // Closing before React removes the node lets the browser restore focus.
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

  return createPortal(
    <dialog
      aria-labelledby={titleId}
      className="fixed inset-x-0 top-auto bottom-0 m-0 hidden max-h-[min(72dvh,calc(100dvh-4.5rem))] w-full max-w-none animate-in flex-col overflow-hidden overscroll-contain rounded-t-2xl border-0 bg-popover p-0 pb-[env(safe-area-inset-bottom)] text-popover-foreground shadow-xl ring-1 ring-border fade-in-0 outline-none [animation-duration:200ms] [animation-timing-function:cubic-bezier(0.32,0.72,0,1)] slide-in-from-bottom-4 backdrop:bg-black/25 open:flex motion-reduce:animate-none"
      data-discussion-popover=""
      data-discussion-sheet=""
      data-editor-keep-selection-visible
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
      <div
        className="flex min-h-0 flex-1 flex-col outline-none"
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
            className="extend-touch-target -me-2 text-muted-foreground"
            onClick={onDismiss}
            size="icon-sm"
            variant="ghost"
          >
            <XIcon />
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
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
  editableRef,
  setActiveSuggestionId,
  snapshot,
}: EditableSiblingProps & {
  activeSuggestionId: string | null;
  setActiveSuggestionId?: (id: string | null) => void;
  snapshot: DiscussionSnapshot;
}) {
  const editor = useEditor();
  const model = useModelEditor();
  const { isPrimaryForRoot, nestedView } = useEditorRootAreas(editor);
  const viewRoot = useEditorSelector((current) => current.read.view.root(), {
    dependsOn: 'readOnly',
  });
  const presentationView = React.useMemo(
    () =>
      viewRoot === undefined
        ? editor
        : createEditorView(editor, { readOnly: true }),
    [editor, viewRoot]
  );
  const rootElement = useEditorRootElement(editor);
  const [editableElement, setEditableElement] =
    React.useState<HTMLElement | null>(null);
  useIsomorphicLayoutEffect(() => {
    const { current } = editableRef;
    if (current !== editableElement) setEditableElement(current);
  });
  const store = useDiscussionStore();
  const threadIndex = useDiscussionThreadIndex();
  const popoverRef = React.useRef<HTMLDivElement>(null);
  const { api: comments } = presentationView.plugin(CommentsPlugin);
  const rawPending = usePendingComment();
  // React focus events bubble out of portals, so a menu opened from the
  // popover counts as a control inside it.
  const focusedControlRef = React.useRef<EventTarget | null>(null);
  // Safari focuses the popover itself, not a pressed button, so a press holds
  // the popover until the pointer is released.
  const pressingRef = React.useRef(false);
  const releasedPendingRef = React.useRef<typeof rawPending>(null);
  const commentsPanel = useCommentsPanelState(editor);
  const rawActiveCommentIds = useActiveCommentIds();
  const activeCommentIds = isPrimaryForRoot ? rawActiveCommentIds : NO_IDS;
  const suggestions = React.useContext(SuggestionsInstalledContext);
  const targetKey = snapshot.target?.blockKey ?? null;
  const threads = threadIndex.groupThreads;
  // An edit before a change can move its range and keep its revision, so the
  // anchor reads each range through its own selector.
  const commentAnchor = useEditorSelector(
    (current) => {
      if (!isPrimaryForRoot || commentsPanel.open) return null;

      const authored = current.plugin(AuthoredPlugin);

      for (const id of activeCommentIds) {
        const attachment = comments.attachment(id);
        if (attachment?.type === 'range' && attachment.status === 'attached') {
          if (
            threadIndex.areaBlockIndexOf(RangeApi.start(attachment.range)) !==
            undefined
          ) {
            return { changeId: null, range: attachment.range };
          }
          continue;
        }
        if (
          attachment?.type === 'change' &&
          authored.installed &&
          attachment.status === 'pending'
        ) {
          for (const location of attachment.locations) {
            if (
              threadIndex.areaBlockIndexOf(RangeApi.start(location.range)) !==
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
            const activeChange = authored.read.change(
              attachment.activeChangeId
            );
            if (
              activeChange?.ranges.some(
                (range) =>
                  threadIndex.areaBlockIndexOf(RangeApi.start(range)) !==
                  undefined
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
      if (!isPrimaryForRoot || !suggestions) return NO_GROUPS;

      const { read } = current.plugin(AuthoredPlugin);
      const activeGroup = activeSuggestionId
        ? read.groupOf(activeSuggestionId)
        : null;

      if (activeGroup) {
        const range = read.changes({
          group: activeGroup.id,
          limit: 1,
        }).items[0]?.ranges[0];

        if (
          !range ||
          threadIndex.areaBlockIndexOf(RangeApi.start(range)) !== undefined
        ) {
          return [activeGroup];
        }
      }

      const commentGroup = changeId ? read.groupOf(changeId) : null;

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
        ? (current.plugin(AuthoredPlugin).read.changes({
            group: activeGroupId,
            limit: 1,
          }).items[0]?.ranges[0] ?? null)
        : null,
    {
      dependsOn: DISCUSSION_DOCUMENT_DEPENDENCIES,
      equalityFn: RangeApi.equals,
    }
  );
  const targetGroups = useEditorSelector(
    (current) =>
      suggestions && targetKey
        ? current
            .plugin(AuthoredPlugin)
            .read.groups({ anchored: true, at: targetKey })
        : NO_GROUPS,
    {
      dependsOn: DISCUSSION_DOCUMENT_DEPENDENCIES,
      equalityFn: sameGroups,
    }
  );
  const activeThreadCreatedAt = useEditorSelector(
    () =>
      new Map(
        activeCommentIds.flatMap((id) => {
          const createdAt = threadIndex.threadBlocks.has(id)
            ? comments.getThread(id)?.createdAt
            : undefined;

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
    ].toSorted(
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
    (current) => (targetKey ? current.read.revision() : null),
    { dependsOn: DISCUSSION_DOCUMENT_DEPENDENCIES }
  );
  const blockThreadIds = targetKey
    ? (threadIndex.blockThreads.get(targetKey) ?? NO_IDS)
    : NO_IDS;
  const targetThreadCreatedAt = useEditorSelector(
    () =>
      new Map(
        blockThreadIds.flatMap((id) => {
          const createdAt = comments.getThread(id)?.createdAt;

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

    const authored = presentationView.plugin(AuthoredPlugin);
    const startOf = (item: DiscussionItem) => {
      if (item.kind === 'comment') {
        return commentAttachmentStart(comments.attachment(item.id));
      }

      const range = authored.installed
        ? authored.read.changes({ group: item.id, limit: 1 }).items[0]
            ?.ranges[0]
        : undefined;

      return range ? RangeApi.start(range) : null;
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
      .toSorted(compareDiscussionOrder)
      .map(({ item }) => item);
  }, [
    blockThreadIds,
    comments,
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

      const range = comments.pendingRange();

      return range &&
        threadIndex.areaBlockIndexOf(RangeApi.start(range)) !== undefined
        ? range
        : null;
    },
    {
      dependsOn: 'document',
      equalityFn: RangeApi.equals,
    }
  );
  const pending = pendingRange ? rawPending : null;
  const effectivePending =
    commentsPanel.open && commentsPanel.composer ? null : pending;
  const effectivePendingRange = effectivePending ? pendingRange : null;
  const visibleActiveItems = React.useMemo(
    () =>
      commentsPanel.open
        ? activeItems.filter((item) => item.kind !== 'comment')
        : activeItems,
    [activeItems, commentsPanel.open]
  );
  const visibleTargetItems = React.useMemo(
    () =>
      commentsPanel.open
        ? targetItems.filter((item) => item.kind !== 'comment')
        : targetItems,
    [commentsPanel.open, targetItems]
  );
  const pendingId = effectivePending?.id ?? null;
  const submitTokenRef = React.useRef(0);
  const [submitHandoff, setSubmitHandoff] = React.useState<{
    focusPending: boolean;
    keepMargin: boolean;
    knownThreadIds: ReadonlySet<string>;
    pending: NonNullable<typeof pending>;
    threadId: string | null;
    token: number;
  } | null>(null);
  const activeHandoffThreadId =
    !effectivePending && submitHandoff
      ? submitHandoff.threadId !== null
        ? activeCommentIds.includes(submitHandoff.threadId)
          ? submitHandoff.threadId
          : null
        : (activeCommentIds.find(
            (id) => !submitHandoff.knownThreadIds.has(id)
          ) ?? null)
      : null;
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
  const view = useEditorSelector(readAuthoredViewMode, {
    dependsOn: 'authored',
  });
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

      const authored = current.plugin(AuthoredPlugin);

      if (!authored.installed) return null;

      const openId = changeId
        ? authored.read.groupOf(changeId)?.id
        : activeGroupId;

      if (!openId) return null;

      return authored.read
        .viewBlocks({ groupId: openId })
        .some((block) => block.key === key)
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
  const wantsMargin =
    !commentsPanel.open &&
    anchorRange !== null &&
    RangeApi.start(anchorRange).root === viewRoot &&
    (Boolean(effectivePending) ||
      (Boolean(submitHandoff?.keepMargin) && activeHandoffThreadId !== null));
  const { margin: marginAnchor, reserve: reserveMargin } = useMarginAnchor(
    editableRef,
    wantsMargin
  );
  const focusEditor = React.useCallback(() => {
    const selection = model.read.selection();
    const root = selection ? RangeApi.start(selection).root : undefined;

    if (!selection || root === editor.read.view.root()) {
      editableRef.current?.focus();
    } else {
      (
        (root ? nestedView(root) : null) ?? createEditorView(editor, { root })
      ).api.dom.focus();
    }
  }, [editableRef, editor, model, nestedView]);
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

      const index = threadIndex.areaBlockIndexOf(RangeApi.start(anchorRange));

      return index === undefined ? null : current.key([index]);
    },
    { dependsOn: DISCUSSION_DOCUMENT_DEPENDENCIES }
  );
  const anchorRangeEndKey = useEditorSelector(
    (current) => {
      if (!anchorRange) return null;

      const index = threadIndex.areaBlockIndexOf(RangeApi.end(anchorRange));

      return index === undefined ? null : current.key([index]);
    },
    { dependsOn: DISCUSSION_DOCUMENT_DEPENDENCIES }
  );
  const anchorBlockKey = previewHidesRange ? shownTrigger : anchorRangeKey;
  const targetElement = target?.anchor ?? null;
  const measureAnchor = React.useMemo(() => {
    if (targetElement) return () => [targetElement.getBoundingClientRect()];

    const range = anchorRange;

    if (!range) {
      if (!anchorBlockKey) return null;

      return () => {
        const block = editor.api.dom.resolveDOMNode(anchorBlockKey);

        return block ? [block.getBoundingClientRect()] : [];
      };
    }

    const { root } = RangeApi.start(range);
    const fallbackView =
      root === viewRoot
        ? editor
        : createEditorView(editor, { readOnly: true, root });

    const measureRange = () => {
      const rangeView =
        root === viewRoot
          ? editor
          : ((root ? nestedView(root) : null) ?? fallbackView);
      const domRange = rangeView.api.dom.resolveDOMRange(range);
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

        const blockBounds = resolveEnclosingBlockBounds(domRange, {
          endFallback:
            root === viewRoot && anchorRangeEndKey
              ? editor.api.dom.resolveDOMNode(anchorRangeEndKey)
              : null,
          startFallback:
            root === viewRoot && anchorBlockKey
              ? editor.api.dom.resolveDOMNode(anchorBlockKey)
              : null,
        });

        return anchorRectsToEnclosingBlock(
          paintedRects,
          blockBounds,
          editableRef.current?.ownerDocument.defaultView
        );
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
    return () => {
      const editable = editableRef.current;
      const rects = measureRange();

      if (!editable || rects.length === 0) return rects;

      const editableRect = editable.getBoundingClientRect();
      const contentRight =
        editableRect.right -
        Number.parseFloat(getComputedStyle(editable).paddingRight);

      return rects
        .toSorted((left, right) => left.top - right.top)
        .map((rect) =>
          DOMRectReadOnly.fromRect({
            height: rect.height,
            width: 0,
            x: contentRight + 16,
            y: rect.top,
          })
        );
    };
  }, [
    anchorBlockKey,
    anchorRange,
    anchorRangeEndKey,
    editableRef,
    editor,
    marginAnchor,
    nestedView,
    store,
    targetElement,
    viewRoot,
  ]);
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
  const blockedInteractionsRef = React.useRef<Set<string>>(new Set());
  const [placedAnchor, setPlacedAnchor] = React.useState<object | null>(null);
  const handledFocusThreadRef = React.useRef<string | null>(null);
  const autoFocusThreadId =
    !effectivePending &&
    submitHandoff?.focusPending &&
    activeHandoffThreadId !== null &&
    visibleActiveItems.some(
      (item) => item.kind === 'comment' && item.id === activeHandoffThreadId
    )
      ? activeHandoffThreadId
      : null;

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
    const doc = editableRef.current?.ownerDocument ?? document;
    const active = doc.activeElement;
    if (isFocusLostOrOnAncestor(popoverRef.current, active)) {
      focusEditor();
    }
  }, [
    editableRef,
    effectivePending,
    focusEditor,
    submitHandoff,
    visibleActiveItems,
  ]);

  React.useEffect(() => {
    const clearIfEnded = () => {
      setSubmitHandoff((current) => {
        if (!current) return null;

        const livePending = comments.getSnapshot().pending;
        if (livePending) {
          return livePending === current.pending ? current : null;
        }

        const liveActiveIds = comments.activeIds();
        if (current.threadId !== null) {
          return liveActiveIds.includes(current.threadId) ? current : null;
        }

        const createdId =
          liveActiveIds.find((id) => !current.knownThreadIds.has(id)) ?? null;

        return createdId !== null ? { ...current, threadId: createdId } : null;
      });
    };
    const unsubActive = comments.subscribeActive(clearIfEnded);
    const unsubSnapshot = comments.subscribeSnapshot(clearIfEnded);

    return () => {
      unsubActive();
      unsubSnapshot();
    };
  }, [comments]);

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
  }, [open]);

  React.useEffect(() => {
    if (
      snapshot.target &&
      (effectivePending ||
        visibleActiveItems.length > 0 ||
        visibleTargetItems.length === 0)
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
    store.setPrepareSelection(() => {
      if (blockedInteractionsRef.current.size > 0) return false;
      setSubmitHandoff(null);
      setPlacedAnchor(null);
      if (effectivePending) comments.cancel();
      if (!commentsPanel.open && activeItems.length > 0) comments.setActive([]);
      setActiveSuggestionId?.(null);
      return true;
    });

    return () => store.setPrepareSelection(null);
  }, [
    activeItems.length,
    comments,
    commentsPanel.open,
    effectivePending,
    setActiveSuggestionId,
    store,
  ]);

  const editorDecidesOpen = !effectivePending && visibleActiveItems.length > 0;
  const isBlockTrigger = React.useCallback(
    (element: Element) => store.isBlockTrigger(element),
    [store]
  );
  const narrow = useNarrowViewport(
    editableElement?.ownerDocument.defaultView ?? null
  );
  const sheetContainer = useOverlayPortalContainer(editableElement);
  const dismiss = () => {
    if (blockedInteractionsRef.current.size > 0) return;

    setSubmitHandoff(null);
    setPlacedAnchor(null);
    store.clearTarget();
    if (effectivePending) comments.cancel();
    if (!commentsPanel.open && activeItems.length > 0) {
      comments.setActive([]);
    }
    setActiveSuggestionId?.(null);
  };
  const handleFocus = (event: React.FocusEvent<HTMLDivElement>) => {
    const onControl = event.target !== event.currentTarget;

    focusedControlRef.current = onControl ? event.target : null;
    if (onControl && effectivePending) {
      releasedPendingRef.current = effectivePending;
    }
    if (onControl && !effectivePending && submitHandoff?.focusPending) {
      setSubmitHandoff((previous) =>
        previous ? { ...previous, focusPending: false } : null
      );
    }
  };
  const content =
    effectivePending && pendingId !== null ? (
      <PendingCommentComposer
        autoFocus={placedAnchor === anchorElement}
        className="px-3 py-2"
        key={pendingId}
        onCancel={focusEditor}
        onCreated={(threadId, token) => {
          setSubmitHandoff((previous) => {
            if (!previous || previous.token !== token) return previous;
            if (!comments.activeIds().includes(threadId)) return null;
            return {
              ...previous,
              threadId,
            };
          });
        }}
        onInteractionChange={(blocked) => {
          const key = `pending:${pendingId}`;
          setInteractionBlocked(
            key,
            blocked && pendingIdRef.current === pendingId
          );
        }}
        onSubmitFailed={(token) => {
          setSubmitHandoff((previous) => {
            if (!previous) return null;
            if (token === -1) return null;
            if (previous.token !== token) return previous;
            // Keep handoff alive if a remote-first upsert already opened and locked the new thread.
            if (
              previous.threadId !== null &&
              comments.activeIds().includes(previous.threadId)
            ) {
              return previous;
            }
            return null;
          });
        }}
        onSubmitStart={() => {
          submitTokenRef.current += 1;
          const token = submitTokenRef.current;
          setSubmitHandoff({
            focusPending: true,
            keepMargin: marginAnchor,
            knownThreadIds: new Set(comments.getSnapshot().threadIds),
            pending: effectivePending,
            threadId: null,
            token,
          });
          return token;
        }}
        pending={effectivePending}
        pendingRange={effectivePendingRange}
      />
    ) : (
      <>
        {shownItems.map((item, index) => (
          <React.Fragment key={`${item.kind}-${item.id}`}>
            <div className="p-4">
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
                    const remainingActiveIds = comments
                      .activeIds()
                      .filter((id) => {
                        const attachment = comments.attachment(id);

                        if (attachment?.type === 'range') {
                          return attachment.status === 'attached';
                        }
                        if (attachment?.type === 'change' && suggestions) {
                          return attachment.status === 'pending';
                        }

                        return false;
                      });

                    comments.setActive(remainingActiveIds);

                    const activeGroupStillPending =
                      activeSuggestionId !== null &&
                      Boolean(
                        editor
                          .plugin(AuthoredPlugin)
                          .read.groupOf(activeSuggestionId)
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
        insideElement={editorDecidesOpen ? rootElement : null}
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
            'max-h-[min(50dvh,calc(-24px+var(--floating-popover-available-height)))] gap-0 overflow-y-auto overscroll-contain rounded-xl p-0 data-[state=closed]:opacity-0',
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
          sideOffset={marginAnchor ? 0 : 8}
        >
          {content}
        </FloatingPopoverContent>
      </FloatingPopover>
    </div>
  );
}

function SuggestionDiscussion({
  editableRef,
  snapshot,
}: EditableSiblingProps & { snapshot: DiscussionSnapshot }) {
  const { activeId, setActiveId } = useActiveAuthored();

  return (
    <DiscussionPopover
      activeSuggestionId={activeId}
      editableRef={editableRef}
      setActiveSuggestionId={setActiveId}
      snapshot={snapshot}
    />
  );
}

function CommentDiscussion({
  editableRef,
  snapshot,
}: EditableSiblingProps & { snapshot: DiscussionSnapshot }) {
  return (
    <DiscussionPopover
      activeSuggestionId={null}
      editableRef={editableRef}
      snapshot={snapshot}
    />
  );
}

export function Discussion({ editableRef }: EditableSiblingProps) {
  const store = useDiscussionStore();
  const snapshot = React.useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot
  );
  const suggestionsInstalled = React.useContext(SuggestionsInstalledContext);

  const contentNode = suggestionsInstalled ? (
    <SuggestionDiscussion editableRef={editableRef} snapshot={snapshot} />
  ) : (
    <CommentDiscussion editableRef={editableRef} snapshot={snapshot} />
  );

  return (
    <PendingCommentFocusGuardProvider editableRef={editableRef}>
      {contentNode}
    </PendingCommentFocusGuardProvider>
  );
}
