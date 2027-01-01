'use client';

import { cn } from 'cn';
import { blockOf, ends, type NodeKey, type Span } from 'platejs';
import {
  authoredChange,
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
} from 'platejs/comments';
import { useActiveCommentIds, usePendingComment } from 'platejs/comments/react';
import {
  focusEditor as plateFocusEditor,
  hitTest,
  type Mounted,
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

import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import {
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
  DiscussionSheet,
  listenForTaps,
  useNarrowScreen,
} from '@/registry/components/editor/discussion-sheet';
import {
  DISCUSSION_PAGE_SIZE,
  type DiscussionItem,
  hasSameEditorAncestor,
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
  useCoarsePointer,
  useYieldFloatingToolbar,
} from '@/registry/components/editor/toolbar-overlay';
import { useVisibleAnchor } from '@/registry/hooks/use-visible-anchor';
import { observeResize } from '@/registry/lib/resize-observer';

const rangeStart = (r: Span) =>
  r.anchor.pos <= r.focus.pos ? r.anchor : r.focus;
const rangeEnd = (r: Span) =>
  r.anchor.pos <= r.focus.pos ? r.focus : r.anchor;

const rangeEquals = (a: Span | null, b: Span | null) =>
  sameCommentAnchor({ range: a, changeId: null }, { range: b, changeId: null });

function resolveSuggestionDOMRange(host: HTMLElement, id: string) {
  const el = host.querySelector(`[data-suggestion~="${CSS.escape(id)}"]`);
  if (!el) return null;
  const range = host.ownerDocument.createRange();
  range.selectNodeContents(el);
  return range;
}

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

const marginAttr = 'data-discussion-margin-active';
const marginStyle = buildDiscussionMarginStyle(
  marginAttr,
  '[data-discussion-popover]'
);

const pendingStyle = buildDiscussionPendingStyle(
  'data-discussion-pending-active',
  '[data-discussion-popover]'
);

function useMargin(host: HTMLElement, enabled: boolean, reservable: boolean) {
  const [mode, setMode] = React.useState<'natural' | 'reserve' | null>(null);
  React.useLayoutEffect(() => {
    const win = host.ownerDocument.defaultView;
    if (!win || !enabled) return undefined;
    const measure = () => {
      if (
        win.innerWidth < DISCUSSION_MARGIN_MIN_VIEWPORT_WIDTH ||
        !isDiscussionMarginVariantEligible(host.dataset.variant) ||
        host.closest('[data-editor-paged]')
      ) {
        setMode(null);
        return;
      }
      const padded =
        Number.parseFloat(win.getComputedStyle(host).paddingRight) >=
        DISCUSSION_MARGIN_MIN_NATURAL_PADDING_PX;
      const natural =
        padded && !host.closest('[data-discussion-margin-active]');
      setMode(
        natural
          ? 'natural'
          : reservable &&
              host.clientWidth >= DISCUSSION_MARGIN_MIN_EDITABLE_WIDTH
            ? 'reserve'
            : null
      );
    };
    measure();
    const off = observeResize(host, measure);
    win.addEventListener('resize', measure);
    return () => {
      off();
      win.removeEventListener('resize', measure);
    };
  }, [enabled, host, reservable]);
  return enabled && (mode !== 'reserve' || reservable) ? mode : null;
}

const COMMENT_HIT_CHANNELS = [
  'comment',
  'comment-2',
  'comment-hover',
  'comment-active',
] as const;

type AnnotationClickHit = Readonly<{
  changeId: string | null;
  commentIds: readonly string[];
}>;

const decodeHighlightKeys = (el: Element): readonly string[] => {
  const raw = el.getAttribute('data-highlight-key');
  if (!raw) return [];
  return raw.split(' ').flatMap((part) => {
    if (!part) return [];
    try {
      return [decodeURIComponent(part)];
    } catch {
      return [part];
    }
  });
};

const isCoveredByOpenSheet = (
  doc: Document,
  clientX: number,
  clientY: number
): boolean => {
  if (!doc.querySelector('dialog[data-discussion-sheet][open]')) return false;
  if (!(clientX || clientY)) return true;
  const top = doc.elementFromPoint(clientX, clientY);
  return Boolean(top?.closest('dialog[data-discussion-sheet][open]'));
};

function useAnnotations(
  editor: Editor,
  mounted: Mounted,
  enabled: boolean,
  suggestions: boolean,
  narrow: boolean
) {
  const { host } = mounted;
  const coarse = useCoarsePointer(host.ownerDocument);
  React.useEffect(() => {
    if (!enabled) return undefined;
    const owner = new AbortController();
    const options = { signal: owner.signal };
    const annotation = (
      target: EventTarget | null,
      clientX: number,
      clientY: number
    ): AnnotationClickHit | null => {
      if (
        !(target instanceof Element) ||
        target.closest(
          'dialog[data-discussion-sheet], [data-discussion-popover]'
        ) ||
        target.closest('[data-editor=true]') !== host ||
        target.closest('button,input,textarea,select')
      ) {
        return null;
      }

      const ids = new Set<string>();
      const geometryHit = hitTest(
        mounted,
        clientX,
        clientY,
        COMMENT_HIT_CHANNELS
      );
      if (geometryHit) {
        for (const entry of geometryHit.annotations) {
          if (commentsGetThread(editor, entry.key)) ids.add(entry.key);
        }
      }

      if (ids.size === 0) {
        const hostRect = host.getBoundingClientRect();
        if (
          !geometryHit ||
          !(clientX || clientY) ||
          !(hostRect.width || hostRect.height)
        ) {
          const highlightEl =
            target.closest('[data-highlight^="comment"][data-highlight-key]') ??
            target
              .closest('a')
              ?.querySelector(
                '[data-highlight^="comment"][data-highlight-key]'
              );
          for (
            let node: Element | null = highlightEl ?? null;
            node && host.contains(node);
            node = node.parentElement
          ) {
            if (!node.getAttribute('data-highlight')?.startsWith('comment')) {
              continue;
            }
            for (const id of decodeHighlightKeys(node)) {
              if (commentsGetThread(editor, id)) ids.add(id);
            }
          }
        }
      }

      const suggestionId = target
        .closest('[data-suggestion]')
        ?.getAttribute('data-suggestion')
        ?.split(' ')[0];
      const changeId =
        suggestions &&
        suggestionId &&
        authoredChange(editor, suggestionId)?.state === 'pending'
          ? suggestionId
          : null;

      if (!ids.size && !changeId) return null;
      return { changeId, commentIds: [...ids] };
    };
    const activate = (hit: AnnotationClickHit) => {
      if (!hit.commentIds.length && !hit.changeId) return false;
      commentsSetActive(editor, hit.commentIds);
      if (suggestions) {
        authoredSetView(editor, {
          activeId: hit.commentIds.length ? null : hit.changeId,
        });
      }
      return true;
    };
    const isEditablePlainTarget = (target: EventTarget | null) =>
      target instanceof Element &&
      !target.closest(
        'dialog[data-discussion-sheet], [data-discussion-popover]'
      ) &&
      target.closest('[data-editor=true]') === host &&
      !target.closest(
        'button,input,textarea,select,[data-discussion-block-trigger]'
      );
    let lastPointerDownWasPlain = false;
    host.addEventListener(
      'pointerdown',
      (event) => {
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          (narrow && event.pointerType === 'touch')
        ) {
          lastPointerDownWasPlain = false;
          return;
        }
        if (
          isCoveredByOpenSheet(host.ownerDocument, event.clientX, event.clientY)
        ) {
          lastPointerDownWasPlain = false;
          return;
        }
        const hit = annotation(event.target, event.clientX, event.clientY);
        if (hit) {
          lastPointerDownWasPlain = false;
          activate(hit);
          return;
        }
        if (isEditablePlainTarget(event.target)) {
          lastPointerDownWasPlain = true;
          if (commentsActiveIds(editor).length > 0) {
            commentsSetActive(editor, []);
          }
          if (suggestions) authoredSetView(editor, { activeId: null });
          return;
        }
        lastPointerDownWasPlain = false;
      },
      options
    );
    host.addEventListener(
      'click',
      (event) => {
        const wasPlain = lastPointerDownWasPlain;
        lastPointerDownWasPlain = false;
        if (
          !wasPlain ||
          event.defaultPrevented ||
          isCoveredByOpenSheet(
            host.ownerDocument,
            event.clientX,
            event.clientY
          ) ||
          !isEditablePlainTarget(event.target) ||
          annotation(event.target, event.clientX, event.clientY)
        ) {
          return;
        }
        if (commentsActiveIds(editor).length > 0) {
          commentsSetActive(editor, []);
        }
        if (suggestions) authoredSetView(editor, { activeId: null });
      },
      options
    );
    if (narrow) {
      listenForTaps(host, annotation, activate, owner.signal, coarse);
    }
    return () => owner.abort();
  }, [coarse, editor, enabled, host, mounted, narrow, suggestions]);
}

type Area = {
  host: HTMLElement;
  mounted: Mounted;
  primary: boolean;
  root?: string;
};

function sheetTitle(items: DiscussionItem[]) {
  const comments = items.some((item) => item.kind === 'comment');
  if (items.some((item) => item.kind === 'suggestion')) {
    return comments ? 'Comments & suggestions' : 'Suggestion';
  }
  return comments ? 'Comment' : 'Discussion';
}

function DiscussionPopover({
  host,
  mounted,
  primary,
  root,
  activeId = null,
}: Area & { activeId?: string | null }) {
  const editor = useEditor();
  const store = useDiscussionStore();
  const snapshot = React.useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot
  );
  const index = useDiscussionThreadIndex();
  const editableRef = React.useMemo(() => ({ current: host }), [host]);
  const panel = useCommentsPanelState(editor);
  const suggestions =
    React.useContext(SuggestionsInstalledContext) &&
    !(panel.open && panel.suggestions);
  const rawIds = useActiveCommentIds();
  const activeCommentIds = primary && !panel.open ? rawIds : NO_IDS;
  const rawPending = usePendingComment();
  const view = useEditorSelector(readAuthoredViewMode);
  const narrow = useNarrowScreen(host);
  useAnnotations(editor, mounted, primary && !panel.open, suggestions, narrow);
  const inArea = (range: Span) =>
    index.areaBlockIndexOf(rangeStart(range)) !== undefined;
  const pendingRange = useEditorSelector(
    (current) => {
      if (!primary || !rawPending || (panel.open && panel.composer)) {
        return null;
      }
      const range = commentsPendingRange(current);
      return range && inArea(range) ? range : null;
    },
    { dependsOn: 'document', equalityFn: rangeEquals }
  );
  const pending = pendingRange ? rawPending : null;
  const handoff = usePendingCommentHandoff({ activeCommentIds, pending });
  const anchor = useEditorSelector(
    (current) => {
      for (const id of activeCommentIds) {
        const a = commentsAttachment(current, id);
        if (a?.type === 'range' && a.status === 'attached' && inArea(a.range)) {
          return { changeId: null, range: a.range };
        }
        if (a?.type === 'change' && a.status === 'pending' && suggestions) {
          const location = a.locations.find((loc) => inArea(loc.range));
          if (location) {
            return { changeId: location.changeId, range: location.range };
          }
          if (
            !a.locations.length &&
            a.activeChangeId &&
            authoredRanges(current, a.activeChangeId).some(inArea)
          ) {
            return { changeId: a.activeChangeId, range: null };
          }
        }
      }
      return null;
    },
    {
      dependsOn: 'document',
      equalityFn: sameCommentAnchor,
    }
  );
  const groupId =
    primary && suggestions ? (activeId ?? anchor?.changeId) : null;
  const group = useEditorSelector(
    (current) => {
      const change = groupId ? authoredChange(current, groupId) : null;
      if (change?.state !== 'pending') return null;
      const range =
        authoredRanges(current, change.id)[0] ?? change.parts[0]?.base;
      return !range || inArea(range) || ends(range).root === root
        ? change
        : null;
    },
    { dependsOn: 'document' }
  );
  const groupRange = useEditorSelector(
    (current) =>
      group
        ? (authoredRanges(current, group.id)[0] ?? group.parts[0]?.base ?? null)
        : null,
    { dependsOn: 'document', equalityFn: rangeEquals }
  );
  const target = !pending && !group && !anchor ? snapshot.target : null;
  const key = target?.blockKey;
  const groups = useEditorSelector(
    (current) =>
      key && suggestions ? authoredReviewOf(current, key) : NO_GROUPS,
    { dependsOn: 'document', equalityFn: sameGroups }
  );
  const ids =
    key && !panel.open
      ? (index.blockThreads.get(key) ?? NO_IDS)
      : activeCommentIds;
  const items = React.useMemo(() => {
    const list: DiscussionItem[] = [];
    for (const id of ids) {
      const blockKeys = index.threadBlocks.get(id);
      const thread = blockKeys && commentsGetThread(editor, id);
      if (thread) {
        list.push({
          id,
          kind: 'comment',
          blockKeys,
          createdAt: new Date(thread.createdAt),
        });
      }
    }
    for (const change of group ? [group] : groups) {
      list.push(suggestionItemOf(index.groupThreads, change));
    }
    if (!target) return list;
    return list
      .map((item) => {
        const range =
          item.kind === 'suggestion'
            ? (authoredRanges(editor, item.id)[0] ?? item.group.parts[0]?.base)
            : null;
        const start =
          item.kind === 'comment'
            ? commentAttachmentStart(commentsAttachment(editor, item.id))
            : range
              ? rangeStart(range)
              : null;
        return { item, createdAt: item.createdAt, start };
      })
      .sort(compareDiscussionOrder)
      .map((row) => row.item);
  }, [editor, group, groups, ids, index, target]);
  const [page, setPage] = React.useState({ key, count: DISCUSSION_PAGE_SIZE });
  const count = key && page.key === key ? page.count : DISCUSSION_PAGE_SIZE;
  const shown = target ? items.slice(0, count) : items;
  const preview =
    view?.startsWith('preview:') &&
    !pending &&
    !!(anchor?.changeId || (!anchor && group));
  const range = preview ? null : (pendingRange ?? anchor?.range ?? groupRange);
  const blockKey = useEditorSelector(
    (current) => {
      const trigger = snapshot.lastTrigger;
      if (preview) {
        return trigger &&
          authoredReviewOf(current, trigger).some((c) => c.id === groupId)
          ? trigger
          : null;
      }
      if (!range) return key;
      return (
        index.threadBlocks.get(activeCommentIds[0])?.[0] ??
        blockOf(current, rangeStart(range))?.key
      );
    },
    { dependsOn: 'document' }
  );
  const mode = useMargin(
    host,
    !narrow && !panel.open && !!(range || target),
    !!pending || !!(handoff.activeThreadId && handoff.handoff?.keepMargin)
  );
  const reserve = mode === 'reserve';
  const margin = !!mode;
  React.useLayoutEffect(() => store.forgetTrigger(), [store, view]);
  React.useLayoutEffect(() => {
    const offMargin = syncDiscussionHostAttr(host, marginAttr, reserve);
    const offPending = syncDiscussionHostAttr(
      host,
      'data-discussion-pending-active',
      !narrow && !!pending
    );
    return () => {
      offMargin();
      offPending();
    };
  }, [host, narrow, pending, reserve]);

  const clip = useEditableClip({ editableRef });
  const measure = React.useMemo(() => {
    if (!target && !range && !blockKey && (!group || preview)) return null;
    return () => {
      const block = blockKey ? resolveDOMNode(editor, blockKey) : null;
      if (preview && block) return [block.getBoundingClientRect()];
      const marked =
        group && (!range || range.anchor.pos === range.focus.pos)
          ? resolveSuggestionDOMRange(host, group.id)
          : null;
      const dom = marked ?? (range && resolveDOMRange(editor, range));
      let rects = dom
        ? [...dom.getClientRects()].filter((rect) => rect.width || rect.height)
        : [];
      if (!rects.length) {
        const box = dom?.getBoundingClientRect();
        const fallback =
          target?.anchor ??
          (blockKey && store.getBlockTrigger(blockKey)) ??
          block ??
          host;
        rects = [
          box && (box.width || box.height)
            ? box
            : fallback.getBoundingClientRect(),
        ];
      }
      if (margin) {
        const rect = host.getBoundingClientRect();
        const right =
          rect.right -
          (Number.parseFloat(getComputedStyle(host).paddingRight) || 0);
        const x = Math.min(right, (clip([rect])[0]?.right ?? rect.right) - 1);
        return rects.map(({ top: y, height }) =>
          DOMRectReadOnly.fromRect({ x, y, height, width: 0 })
        );
      }
      if (!clip(rects).length) return rects;
      const end = range && blockOf(editor, rangeEnd(range));
      const bounds = resolveEnclosingBlockBounds(dom, {
        startFallback: block,
        endFallback: end ? resolveDOMNode(editor, end.key) : null,
      });
      return anchorRectsToEnclosingBlock(
        rects,
        bounds,
        host.ownerDocument.defaultView
      );
    };
  }, [
    blockKey,
    clip,
    editor,
    group,
    host,
    margin,
    preview,
    range,
    store,
    target,
  ]);
  const focused = React.useRef<EventTarget | null>(null);
  const pressing = React.useRef(false);
  const { anchor: element, hidden } = useVisibleAnchor({
    editableRef,
    measure,
    union: !margin && !target,
    keepShown: () => {
      const active = host.ownerDocument.activeElement;
      return (
        pressing.current ||
        !!pending ||
        !!handoff.handoff?.focusPending ||
        (!!active && focused.current === active)
      );
    },
  });
  const open = !!element && !!(pending || items.length);
  const popover = React.useRef<HTMLDivElement>(null);
  const [placed, setPlaced] = React.useState<object | null>(null);
  const blocked = React.useRef(new Set<string>());
  const hold = (id: string, value: boolean) => {
    if (value) blocked.current.add(id);
    else blocked.current.delete(id);
  };
  const focus = () => {
    const targetRoot = range ? ends(range).root : root;
    if (
      !plateFocusEditor(editor, targetRoot ? { root: targetRoot } : undefined)
    ) {
      host.focus({ preventScroll: true });
    }
  };
  const restoreFocus = (node: HTMLElement | null = host) => {
    if (isFocusLostOrOnAncestor(node, host.ownerDocument.activeElement)) {
      focus();
    }
  };
  const dismiss = (clear = true) => {
    if (blocked.current.size) return false;
    handoff.clearHandoff();
    setPlaced(null);
    if (clear) store.clearTarget();
    if (pending) commentsCancel(editor);
    if (activeCommentIds.length) commentsSetActive(editor, []);
    if (suggestions) authoredSetView(editor, { activeId: null });
    return true;
  };
  const prepare = React.useEffectEvent(
    (block: NodeKey, button: HTMLElement) => {
      const toggle =
        open &&
        !hidden &&
        target?.blockKey === block &&
        target.anchor === button;
      if (!dismiss(false)) return false;
      return toggle ? ('toggle' as const) : ('open' as const);
    }
  );
  React.useLayoutEffect(() => {
    store.setPrepareSelection(prepare);
    return () => store.setPrepareSelection(null);
  }, [store]);
  React.useLayoutEffect(() => {
    if (
      snapshot.target &&
      (!target || !items.length || !target.anchor.isConnected)
    ) {
      store.clearTarget();
    }
  }, [items.length, snapshot.target, store, target]);
  const replyId = handoff.handoff?.focusPending ? handoff.activeThreadId : null;
  React.useLayoutEffect(() => {
    if (replyId && range) void scrollEditorIntoView(editor, rangeStart(range));
  }, [editor, range, replyId]);
  useYieldFloatingToolbar(open && (narrow || !!pending));
  const onFocus = (event: React.FocusEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget) return;
    focused.current = event.target;
    if (replyId) handoff.markFocusHandled();
  };
  const decided = () => {
    const remaining = commentsActiveIds(editor).filter((id) => {
      const a = commentsAttachment(editor, id);
      return a?.status === 'attached' || a?.status === 'pending';
    });
    commentsSetActive(editor, remaining);
    const active =
      activeId && authoredChange(editor, activeId)?.state === 'pending';
    if (!active) authoredSetView(editor, { activeId: null });
    if (!target && !remaining.length && !active) focus();
    else requestAnimationFrame(() => popover.current?.focus());
  };
  const content = pending ? (
    <PendingCommentComposer
      key={pending.id}
      pending={pending}
      pendingRange={pendingRange}
      className="px-3 py-2"
      autoFocus={placed === element}
      onCancel={focus}
      onCreated={handoff.onCreated}
      onSubmitFailed={handoff.onSubmitFailed}
      onSubmitStart={() =>
        handoff.onSubmitStart(pending, { keepMargin: margin })
      }
      onInteractionChange={(value) => hold(pending.id, value)}
    />
  ) : (
    <>
      {shown.map((item, i) => (
        <React.Fragment key={item.kind + item.id}>
          <div className={margin ? 'p-3' : 'p-4'}>
            {item.kind === 'comment' ? (
              <CommentThreadCard
                id={item.id}
                autoFocusReply={item.id === replyId}
                onInteractionChange={(value) => hold(item.id, value)}
                onThreadAction={() =>
                  requestAnimationFrame(() => restoreFocus())
                }
              />
            ) : (
              <SuggestionDiscussionCard
                createdAt={item.createdAt}
                group={item.group}
                threadIds={item.threadIds}
                onDecisionApplied={decided}
                onInteractionChange={(value) => hold(item.id, value)}
              />
            )}
          </div>
          {i < items.length - 1 && <Separator data-discussion-separator="" />}
        </React.Fragment>
      ))}
      {items.length > shown.length && (
        <Button
          className="w-full"
          variant="ghost"
          size="sm"
          onClick={() => setPage({ key, count: count + DISCUSSION_PAGE_SIZE })}
        >
          Show more discussion items
        </Button>
      )}
    </>
  );
  const onPlaced = () => setPlaced(element);
  return (
    <PendingCommentFocusGuardProvider editableRef={editableRef}>
      <div
        data-discussion-root=""
        data-discussion-margin={margin || undefined}
        data-discussion-margin-reserve={reserve || undefined}
        data-discussion-pending={!!pending || undefined}
      >
        {reserve && (
          <style href="discussion-margin" precedence="default">
            {marginStyle}
          </style>
        )}
        {pending && !narrow && (
          <style href="discussion-pending" precedence="default">
            {pendingStyle}
          </style>
        )}
        {narrow ? (
          open && (
            <DiscussionSheet
              host={host}
              onDismiss={() => {
                if (dismiss()) restoreFocus(popover.current);
              }}
              onFocus={onFocus}
              onOpen={onPlaced}
              ref={popover}
              title={pending ? 'New comment' : sheetTitle(items)}
            >
              {content}
            </DiscussionSheet>
          )
        ) : (
          <FloatingPopover
            modal={false}
            open={open}
            insideElement={!pending && !target ? host : null}
            isInside={(el) =>
              store.isBlockTrigger(el) ||
              !!el.closest('[data-slot="suggestion-review-bar"]')
            }
            onOpenChange={(next) => {
              if (!next) dismiss();
            }}
          >
            {element && <FloatingPopoverAnchor element={element} />}
            <FloatingPopoverContent
              ref={popover}
              data-discussion-popover=""
              data-editor-keep-selection-visible=""
              tabIndex={-1}
              aria-label={pending ? 'New comment' : 'Discussion items'}
              anchorHidden={hidden}
              align={margin ? 'start' : 'center'}
              alignOffset={margin ? -12 : undefined}
              boundary={margin ? undefined : host}
              side={margin ? 'right' : 'bottom'}
              sideOffset={margin ? DISCUSSION_MARGIN_SIDE_OFFSET_PX : 8}
              className={cn(
                'max-h-[min(75dvh,calc(-24px+var(--floating-popover-available-height)))] gap-0 overflow-y-auto overscroll-contain rounded-xl p-0',
                margin
                  ? 'w-[264px] min-w-[248px] border-border shadow-md ring-1 ring-ring/15'
                  : 'w-[380px] max-w-[calc(100vw-24px)] min-w-[130px]'
              )}
              onFocus={onFocus}
              onPlaced={onPlaced}
              onInitialFocus={(event) => event.preventDefault()}
              onFinalFocus={(event) => {
                event.preventDefault();
                restoreFocus(popover.current);
              }}
              onPointerDown={(event) => {
                pressing.current = true;
                const controller = new AbortController();
                const release = () => {
                  pressing.current = false;
                  controller.abort();
                };
                const doc = event.currentTarget.ownerDocument;
                const opts = { capture: true, signal: controller.signal };
                doc.addEventListener('pointerup', release, opts);
                doc.addEventListener('pointercancel', release, opts);
              }}
            >
              {content}
            </FloatingPopoverContent>
          </FloatingPopover>
        )}
      </div>
    </PendingCommentFocusGuardProvider>
  );
}

function Review(props: Area) {
  const change = useActiveAuthored();
  return <DiscussionPopover {...props} activeId={change?.id} />;
}

function NestedAreaAnnotations({ mounted }: { mounted: Mounted }) {
  const editor = useEditor();
  const panel = useCommentsPanelState(editor);
  const suggestions =
    React.useContext(SuggestionsInstalledContext) &&
    !(panel.open && panel.suggestions);
  const narrow = useNarrowScreen(mounted.host);
  useAnnotations(editor, mounted, !panel.open, suggestions, narrow);
  return null;
}

export function Discussion({ mounted }: SlotProps) {
  const editor = useEditor();
  const suggestions = React.useContext(SuggestionsInstalledContext);
  if (!mounted) {
    return null;
  }
  const { host, root, scope } = mounted;
  if (hasSameEditorAncestor(editor, host)) {
    return <NestedAreaAnnotations mounted={mounted} />;
  }
  const first = [...mountsOf(editor)].find(
    (m) =>
      m.scope === scope &&
      (m.root ?? 'main') === (root ?? 'main') &&
      !hasSameEditorAncestor(editor, m.host)
  );
  const AreaComponent = suggestions ? Review : DiscussionPopover;
  return (
    <AreaComponent
      host={host}
      mounted={mounted}
      root={root}
      primary={!first || first === mounted}
    />
  );
}
