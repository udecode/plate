'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  ChevronRightIcon,
  RotateCcwIcon,
  Undo2Icon,
  XIcon,
} from 'lucide-react';
import { createEditorView, type Range, SelectionApi } from 'platejs';
import {
  type AuthoredChangeGroup,
  AuthoredPlugin,
  suggestionColorOf,
} from 'platejs/authored';
import {
  AuthoredReactPlugin,
  useActiveAuthored,
  useAuthoredGroups,
} from 'platejs/authored/react';
import { BaseDetailsPlugin } from 'platejs/details';
import { isHotkey } from 'platejs/dom';
import {
  type Editor,
  type EditorRootAreas,
  useEditor,
  useEditorHistory,
  useEditorRootAreas,
  useEditorSelector,
} from 'platejs/react';
import { useSyncApi, useSyncStatus } from 'platejs/sync/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  buildMobileDiffCard,
  computeSwipeVelocityPxMs,
  computeSwipeVisuals,
  decideMobileDiffGroup,
  evaluateSwipeCommit,
  firstGroupRange,
  type MobileDiffCardData,
  type MobileDiffDecisionOutcome,
  type MobileDiffSegment,
  resolveSwipeAxisLock,
  type SwipeAxisLock,
  type SwipeDirection,
  type SwipeSample,
} from '@/registry/components/editor/mobile-diff-engine';
import { useUser } from '@/registry/components/editor/user-directory';

const FLY_OFF_MS = 155;
const MAX_VELOCITY_SAMPLES = 8;
const FORM_CONTROL_TAGS = new Set(['INPUT', 'OPTION', 'SELECT', 'TEXTAREA']);

export type MobileDiffDecisionEvent = Readonly<{
  action: SwipeDirection;
  card: MobileDiffCardData;
  elapsedMs: number;
  remaining: number;
}>;

type DragState = Readonly<{
  cardWidth: number;
  dx: number;
  dy: number;
  isDragging: boolean;
}>;

type FlyState = Readonly<{
  cardId: string;
  direction: SwipeDirection;
}>;

type DecisionRecord = Readonly<{
  action: SwipeDirection;
  groupId: string;
}>;

type OutcomeBanner = Readonly<{
  action: SwipeDirection;
  groupKey: string;
  result: MobileDiffDecisionOutcome;
}>;

const IDLE_DRAG: DragState = Object.freeze({
  cardWidth: 340,
  dx: 0,
  dy: 0,
  isDragging: false,
});

const prefersReducedMotion = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const revealInDetails = (view: Editor | null | undefined, range: Range) => {
  if (!view) return false;
  const details = view.plugin(BaseDetailsPlugin);

  return details.installed && details.api.reveal(range);
};

const scrollGroupRangeIntoView = ({
  areas,
  editor,
  range,
  scrollMargin,
}: {
  areas: EditorRootAreas<Editor>;
  editor: Editor;
  range: Range;
  scrollMargin: number;
}) => {
  const viewRoot = editor.read.view.root();
  const matchRoot = SelectionApi.root(range);
  const mountedNested =
    matchRoot && matchRoot !== viewRoot ? areas.nestedView(matchRoot) : null;
  const revealed =
    revealInDetails(editor, range) || revealInDetails(mountedNested, range);
  const target =
    matchRoot === viewRoot || !matchRoot
      ? editor
      : (mountedNested ??
        createEditorView(editor, { readOnly: true, root: matchRoot }));
  const run = () =>
    target.api.dom.scrollIntoView(range, {
      block: 'center',
      scrollMargin,
      scrollMode: 'if-needed',
    });

  if (!revealed || typeof requestAnimationFrame !== 'function') {
    return run();
  }

  let cancelScroll: (() => void) | undefined;
  const frame = requestAnimationFrame(() => {
    cancelScroll = run();
  });

  return () => {
    cancelAnimationFrame(frame);
    cancelScroll?.();
  };
};

const outcomeMessageOf = (
  outcome: MobileDiffDecisionOutcome | null,
  relatedCount: number
): string | null => {
  if (!outcome) return null;

  switch (outcome.status) {
    case 'applied':
    case 'unchanged': {
      return null;
    }
    case 'blocked': {
      return `Affects ${relatedCount} related suggestion${relatedCount === 1 ? '' : 's'}.`;
    }
    case 'invalid': {
      return 'This decision would leave the document invalid.';
    }
    case 'locked': {
      return 'Unlock this block before accepting or rejecting.';
    }
    case 'refused': {
      return 'This suggestion could not be decided right now.';
    }
    case 'sync-decide-denied': {
      return "Room permission blocks deciding other authors' suggestions.";
    }
    case 'stale': {
      return 'This suggestion changed; swipe again to confirm.';
    }
    default: {
      return null;
    }
  }
};

const isEditableKeyTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof Element)) return false;
  if (FORM_CONTROL_TAGS.has(target.tagName)) return true;

  return Boolean(
    target.closest('[contenteditable="true"], [data-editor-root]')
  );
};

const triggerHaptic = () => {
  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.vibrate === 'function'
  ) {
    navigator.vibrate(10);
  }
};

function AuthorBadge({
  authorId,
  colorSlot,
}: {
  authorId: string;
  colorSlot: number;
}) {
  const user = useUser(authorId);
  const name = user?.name ?? authorId;
  const initial = name.slice(0, 1).toUpperCase();

  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <span
        aria-hidden="true"
        className="flex size-5 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-white"
        style={{
          backgroundColor: `var(--editor-suggestion-${colorSlot + 1})`,
        }}
      >
        {initial}
      </span>
      <span className="truncate text-xs font-medium text-foreground">
        {name}
      </span>
    </span>
  );
}

function DiffSegmentView({ segment }: { segment: MobileDiffSegment }) {
  switch (segment.kind) {
    case 'replace': {
      return (
        <span className="inline">
          {segment.before && (
            <del className="rounded-sm bg-rose-500/15 px-1 py-0.5 text-rose-700 decoration-rose-500/75 decoration-[1.5px] dark:bg-rose-500/20 dark:text-rose-300">
              {segment.before}
            </del>
          )}
          {segment.before && segment.after && (
            <span
              aria-hidden="true"
              className="mx-1 text-xs font-medium text-muted-foreground"
            >
              →
            </span>
          )}
          {segment.after && (
            <ins className="rounded-sm bg-emerald-500/16 px-1 py-0.5 font-medium text-emerald-800 no-underline dark:bg-emerald-500/22 dark:text-emerald-200">
              {segment.after}
            </ins>
          )}
        </span>
      );
    }
    case 'insert': {
      return (
        <ins className="rounded-sm bg-emerald-500/16 px-1 py-0.5 font-medium text-emerald-800 underline decoration-emerald-500/60 decoration-[1.5px] underline-offset-2 dark:bg-emerald-500/22 dark:text-emerald-200">
          {segment.text}
        </ins>
      );
    }
    case 'delete': {
      return (
        <del className="rounded-sm bg-rose-500/15 px-1 py-0.5 text-rose-700 decoration-rose-500/75 decoration-[1.5px] dark:bg-rose-500/20 dark:text-rose-300">
          {segment.text}
        </del>
      );
    }
    case 'property':
    case 'boundary':
    case 'enclosure': {
      return (
        <span className="inline-block rounded-sm bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
          {segment.label}
        </span>
      );
    }
    default: {
      const exhaustive: never = segment;

      throw new Error(`Unsupported segment: ${String(exhaustive)}`);
    }
  }
}

function CardBody({
  card,
  colorSlot,
  index,
  total,
}: {
  card: MobileDiffCardData;
  colorSlot: number;
  index: number;
  total: number;
}) {
  return (
    <div className="flex h-full flex-col justify-between gap-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <AuthorBadge authorId={card.authorId} colorSlot={colorSlot} />
          <span
            className={cn(
              'shrink-0 rounded-full px-2 py-0.5 text-xs font-medium',
              card.kind === 'delete'
                ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300'
                : card.kind === 'insert'
                  ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                  : 'bg-muted text-muted-foreground'
            )}
          >
            {card.kindLabel}
          </span>
        </div>
        <span className="shrink-0 font-mono text-xs font-medium text-muted-foreground tabular-nums">
          {index + 1} / {total}
        </span>
      </div>

      <div className="min-h-[68px] text-base leading-[1.55] text-foreground">
        {card.contextBefore && (
          <span className="text-muted-foreground">{card.contextBefore}</span>
        )}
        {card.segments.length > 0 ? (
          card.segments.map((segment, segmentIndex) => (
            <React.Fragment
              key={`${segment.kind}-${segmentIndex}-${
                segment.kind === 'replace'
                  ? `${segment.before}:${segment.after}`
                  : 'text' in segment
                    ? segment.text
                    : segment.label
              }`}
            >
              {segmentIndex > 0 && ' '}
              <DiffSegmentView segment={segment} />
            </React.Fragment>
          ))
        ) : (
          <span className="text-muted-foreground">Pending suggestion</span>
        )}
        {card.contextAfter && (
          <span className="text-muted-foreground">{card.contextAfter}</span>
        )}
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2 text-xs text-muted-foreground">
        {card.reason ? (
          <span className="truncate font-medium text-foreground/75">
            {card.reason}
          </span>
        ) : (
          <span className="truncate">
            Swipe left to reject · right to accept
          </span>
        )}
      </div>
    </div>
  );
}

/**
 * One-thumb mobile swipe review deck bound to live `AuthoredPlugin` suggestion
 * groups. Swipe right to accept, swipe left to reject, or tap the thumb-zone
 * buttons; locks horizontal drag cleanly against Safari vertical scrolling.
 */
export function MobileDiffReview({
  className,
  onDecision,
  onReset,
  scrollMargin = 64,
}: {
  className?: string;
  onDecision?: (event: MobileDiffDecisionEvent) => void;
  onReset?: () => void;
  scrollMargin?: number;
}) {
  const editor = useEditor();

  if (
    !editor.plugin(AuthoredPlugin).installed ||
    !editor.plugin(AuthoredReactPlugin).installed
  ) {
    return null;
  }

  return (
    <MobileDiffReviewDeck
      className={className}
      editor={editor}
      onDecision={onDecision}
      onReset={onReset}
      scrollMargin={scrollMargin}
    />
  );
}

function MobileDiffReviewDeck({
  className,
  editor,
  onDecision,
  onReset,
  scrollMargin,
}: {
  className?: string;
  editor: Editor;
  onDecision?: (event: MobileDiffDecisionEvent) => void;
  onReset?: () => void;
  scrollMargin: number;
}) {
  const areas = useEditorRootAreas(editor);
  const { canUndo, undo } = useEditorHistory();
  const groups = useAuthoredGroups();
  const { activeId, setActiveId } = useActiveAuthored();

  const readOnly = useEditorSelector(
    (current) => current.read.view.isReadOnly(),
    { dependsOn: 'readOnly' }
  );
  const view = useEditorSelector(
    (current) => current.plugin(AuthoredPlugin).read.view(),
    { dependsOn: 'authored' }
  );
  const isPreview = 'preview' in view;

  const syncApi = useSyncApi(editor);
  const syncStatus = useSyncStatus(syncApi ? editor : null);
  const syncDecideDenied = syncApi !== null && syncStatus.decide === false;

  const cardRef = React.useRef<HTMLDivElement | null>(null);
  const cancelScrollRef = React.useRef<(() => void) | null>(null);
  const flyTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingCommitRef = React.useRef<(() => void) | null>(null);

  const pointerIdRef = React.useRef<number | null>(null);
  const startPointRef = React.useRef<Readonly<{ x: number; y: number }> | null>(
    null
  );
  const axisLockRef = React.useRef<SwipeAxisLock>('none');
  const samplesRef = React.useRef<SwipeSample[]>([]);
  const reviewStartedAtRef = React.useRef<number | null>(null);

  const [drag, setDrag] = React.useState<DragState>(IDLE_DRAG);
  const [flying, setFlying] = React.useState<FlyState | null>(null);
  const [decisions, setDecisions] = React.useState<readonly DecisionRecord[]>(
    []
  );
  const [elapsedMs, setElapsedMs] = React.useState<number>(0);
  const [outcome, setOutcome] = React.useState<OutcomeBanner | null>(null);
  const [lastIndex, setLastIndex] = React.useState(0);

  const activeIndex = activeId
    ? groups.findIndex((group) => group.id === activeId)
    : -1;

  if (activeIndex >= 0 && lastIndex !== activeIndex) {
    setLastIndex(activeIndex);
  }

  const effectiveIndex =
    activeIndex >= 0
      ? activeIndex
      : groups.length > 0
        ? Math.min(lastIndex, groups.length - 1)
        : -1;

  const activeGroup: AuthoredChangeGroup | null =
    effectiveIndex >= 0 ? (groups[effectiveIndex] ?? null) : null;
  const activeGroupKey = activeGroup
    ? `${activeGroup.id}:${activeGroup.revision}`
    : null;

  const visibleOutcome =
    outcome && outcome.groupKey === activeGroupKey ? outcome : null;

  const isOwnActive =
    activeGroup !== null &&
    editor.userId !== undefined &&
    activeGroup.authorId === editor.userId;
  const canAccept =
    !readOnly && !isPreview && !syncDecideDenied && activeGroup !== null;
  const canReject =
    !readOnly &&
    !isPreview &&
    (!syncDecideDenied || isOwnActive) &&
    activeGroup !== null;

  const orderedGroups = React.useMemo(() => {
    if (groups.length === 0 || effectiveIndex <= 0) return groups;

    return [
      ...groups.slice(effectiveIndex),
      ...groups.slice(0, effectiveIndex),
    ];
  }, [effectiveIndex, groups]);

  const deckCards = useEditorSelector(
    (current) =>
      orderedGroups.slice(0, 3).map((group) => ({
        card: buildMobileDiffCard(current, group),
        colorSlot: suggestionColorOf(group.authorId, {
          userId: current.userId,
        }),
        group,
      })),
    { dependsOn: ['document', 'authored'] }
  );

  const topEntry = deckCards[0] ?? null;
  const nextEntry = deckCards[1] ?? null;
  const thirdEntry = deckCards[2] ?? null;

  const scrollToGroup = React.useCallback(
    (groupId: string) => {
      if (isPreview) return;
      const range = firstGroupRange(editor, groupId);

      if (!range) return;
      cancelScrollRef.current?.();
      cancelScrollRef.current = scrollGroupRangeIntoView({
        areas,
        editor,
        range,
        scrollMargin,
      });
    },
    [areas, editor, isPreview, scrollMargin]
  );

  React.useEffect(() => {
    if (activeGroup && activeId !== activeGroup.id) {
      setActiveId(activeGroup.id);
      scrollToGroup(activeGroup.id);
    }
  }, [activeGroup, activeId, scrollToGroup, setActiveId]);

  React.useEffect(
    () => () => {
      cancelScrollRef.current?.();
      cancelScrollRef.current = null;
      if (flyTimerRef.current) {
        clearTimeout(flyTimerRef.current);
        flyTimerRef.current = null;
      }
    },
    []
  );

  // Prevent iOS Safari from hijacking a locked horizontal card drag into vertical scroll.
  React.useEffect(() => {
    const element = cardRef.current;

    if (!element) return undefined;

    const onTouchMove = (event: TouchEvent) => {
      if (axisLockRef.current === 'horizontal' && event.cancelable) {
        event.preventDefault();
      }
    };

    element.addEventListener('touchmove', onTouchMove, { passive: false });

    return () => {
      element.removeEventListener('touchmove', onTouchMove);
    };
  }, [topEntry?.card.id]);

  const flushPendingCommit = React.useCallback(() => {
    if (flyTimerRef.current) {
      clearTimeout(flyTimerRef.current);
      flyTimerRef.current = null;
    }
    const pending = pendingCommitRef.current;

    pendingCommitRef.current = null;
    pending?.();
  }, []);

  const commitDecision = React.useCallback(
    (
      action: SwipeDirection,
      group: AuthoredChangeGroup,
      card: MobileDiffCardData,
      related: readonly string[] = []
    ) => {
      const now = Date.now();

      if (reviewStartedAtRef.current === null) {
        reviewStartedAtRef.current = now;
      }

      const result = decideMobileDiffGroup({
        action,
        editor,
        group,
        related,
        syncDecideDenied,
      });

      if (result.status === 'applied' || result.status === 'unchanged') {
        const remainingGroups = editor.plugin(AuthoredPlugin).read.groups();
        const nextIdx = Math.min(
          Math.max(0, effectiveIndex),
          Math.max(0, remainingGroups.length - 1)
        );
        const nextGroup = remainingGroups[nextIdx] ?? null;
        const duration = Math.max(0, now - reviewStartedAtRef.current);

        setOutcome(null);
        setFlying(null);
        setDrag(IDLE_DRAG);
        setDecisions((prev) => [...prev, { action, groupId: group.id }]);
        setElapsedMs(duration);
        setLastIndex(nextIdx);
        setActiveId(nextGroup?.id ?? null);
        if (nextGroup) {
          scrollToGroup(nextGroup.id);
        }
        onDecision?.({
          action,
          card,
          elapsedMs: duration,
          remaining: remainingGroups.length,
        });
        return;
      }

      setFlying(null);
      setDrag(IDLE_DRAG);
      setOutcome({
        action,
        groupKey: `${group.id}:${group.revision}`,
        result,
      });
    },
    [
      editor,
      effectiveIndex,
      onDecision,
      scrollToGroup,
      setActiveId,
      syncDecideDenied,
    ]
  );

  const launchDecision = React.useCallback(
    (action: SwipeDirection, related: readonly string[] = []) => {
      flushPendingCommit();

      if (!topEntry) return;
      if (action === 'accept' && !canAccept) return;
      if (action === 'reject' && !canReject) return;

      const { card, group } = topEntry;

      triggerHaptic();

      if (prefersReducedMotion()) {
        commitDecision(action, group, card, related);
        return;
      }

      setDrag(IDLE_DRAG);
      setFlying({ cardId: card.id, direction: action });

      const finish = () => {
        flyTimerRef.current = null;
        pendingCommitRef.current = null;
        commitDecision(action, group, card, related);
      };

      pendingCommitRef.current = finish;
      flyTimerRef.current = setTimeout(finish, FLY_OFF_MS);
    },
    [canAccept, canReject, commitDecision, flushPendingCommit, topEntry]
  );

  const stepNext = React.useCallback(() => {
    flushPendingCommit();
    if (groups.length <= 1) return;

    const nextIdx = (Math.max(0, effectiveIndex) + 1) % groups.length;
    const nextGroup = groups[nextIdx];

    if (!nextGroup) return;

    setOutcome(null);
    setDrag(IDLE_DRAG);
    setLastIndex(nextIdx);
    setActiveId(nextGroup.id);
    scrollToGroup(nextGroup.id);
  }, [effectiveIndex, flushPendingCommit, groups, scrollToGroup, setActiveId]);

  const handleUndo = React.useCallback(() => {
    flushPendingCommit();
    if (!canUndo) return;

    const lastDecision = decisions.at(-1) ?? null;

    undo();
    setOutcome(null);
    setFlying(null);
    setDrag(IDLE_DRAG);
    setDecisions((prev) => prev.slice(0, -1));

    if (lastDecision) {
      const restoredGroups = editor.plugin(AuthoredPlugin).read.groups();
      const restoredIndex = restoredGroups.findIndex(
        (group) => group.id === lastDecision.groupId
      );

      if (restoredIndex !== -1) {
        setLastIndex(restoredIndex);
        setActiveId(lastDecision.groupId);
        scrollToGroup(lastDecision.groupId);
      }
    }
  }, [
    canUndo,
    decisions,
    editor,
    flushPendingCommit,
    scrollToGroup,
    setActiveId,
    undo,
  ]);

  React.useEffect(() => {
    if (groups.length === 0) return undefined;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isEditableKeyTarget(event.target)) return;

      if (isHotkey(['arrowright', 'mod+shift+y'], event) && canAccept) {
        event.preventDefault();
        launchDecision('accept');
      } else if (isHotkey(['arrowleft', 'mod+shift+u'], event) && canReject) {
        event.preventDefault();
        launchDecision('reject');
      } else if (isHotkey(['arrowdown', 'f7'], event) && groups.length > 1) {
        event.preventDefault();
        stepNext();
      }
    };

    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [canAccept, canReject, groups.length, launchDecision, stepNext]);

  const dragWidthRef = React.useRef<number>(340);

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || flying || !topEntry) return;
    if (readOnly || isPreview) return;

    pointerIdRef.current = event.pointerId;
    startPointRef.current = { x: event.clientX, y: event.clientY };
    dragWidthRef.current =
      event.currentTarget.getBoundingClientRect().width || 340;
    axisLockRef.current = 'none';
    samplesRef.current = [{ timeMs: event.timeStamp, x: event.clientX }];
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (pointerIdRef.current !== event.pointerId || !startPointRef.current) {
      return;
    }

    const dx = event.clientX - startPointRef.current.x;
    const dy = event.clientY - startPointRef.current.y;

    if (axisLockRef.current === 'none') {
      const nextLock = resolveSwipeAxisLock(dx, dy);

      if (nextLock === 'none') return;

      axisLockRef.current = nextLock;

      if (nextLock === 'vertical') {
        pointerIdRef.current = null;
        startPointRef.current = null;
        return;
      }

      event.currentTarget.setPointerCapture(event.pointerId);
    }

    if (axisLockRef.current !== 'horizontal') return;

    const samples = samplesRef.current;

    samples.push({ timeMs: event.timeStamp, x: event.clientX });
    if (samples.length > MAX_VELOCITY_SAMPLES) {
      samples.splice(0, samples.length - MAX_VELOCITY_SAMPLES);
    }

    setDrag({ cardWidth: dragWidthRef.current, dx, dy, isDragging: true });
  };

  const finishPointer = (
    event: React.PointerEvent<HTMLDivElement>,
    cancelled: boolean
  ) => {
    if (pointerIdRef.current !== event.pointerId) return;

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    const lockedHorizontal = axisLockRef.current === 'horizontal';
    const start = startPointRef.current;
    const dx = start ? event.clientX - start.x : drag.dx;
    const velocityX = computeSwipeVelocityPxMs(samplesRef.current);

    pointerIdRef.current = null;
    startPointRef.current = null;
    axisLockRef.current = 'none';
    samplesRef.current = [];

    if (cancelled || !lockedHorizontal) {
      setDrag(IDLE_DRAG);
      return;
    }

    const cardWidth = dragWidthRef.current;
    const direction = evaluateSwipeCommit({ cardWidth, dx, velocityX });

    if (direction === 'accept' && canAccept) {
      launchDecision('accept');
    } else if (direction === 'reject' && canReject) {
      launchDecision('reject');
    } else {
      setDrag(IDLE_DRAG);
    }
  };

  const visuals = computeSwipeVisuals({
    cardWidth: drag.cardWidth,
    dx: drag.dx,
    dy: drag.dy,
  });

  const acceptedCount = decisions.filter(
    (item) => item.action === 'accept'
  ).length;
  const rejectedCount = decisions.filter(
    (item) => item.action === 'reject'
  ).length;
  const totalSlots = decisions.length + groups.length;
  const elapsedLabel =
    elapsedMs >= 100 ? `${(elapsedMs / 1000).toFixed(1)}s` : null;

  const isFlyingTop = Boolean(flying && topEntry?.card.id === flying.cardId);
  const activeDirection = isFlyingTop
    ? (flying?.direction ?? null)
    : visuals.direction;
  const activeProgress = isFlyingTop ? 1 : visuals.progress;

  const topCardTransform = isFlyingTop
    ? `translate3d(${flying?.direction === 'accept' ? 420 : -420}px, -16px, 0) rotate(${
        flying?.direction === 'accept' ? 18 : -18
      }deg)`
    : `translate3d(${visuals.x}px, ${visuals.y}px, 0) rotate(${visuals.rotationDeg}deg)`;

  const peekProgress = activeProgress;
  const nextScale = 0.95 + peekProgress * 0.05;
  const nextTranslateY = 10 - peekProgress * 10;

  const relatedIds =
    visibleOutcome?.result.status === 'blocked'
      ? visibleOutcome.result.with
      : [];
  const outcomeMessage = outcomeMessageOf(
    visibleOutcome?.result ?? null,
    relatedIds.length
  );

  return (
    <section
      aria-label="Swipe suggestion review"
      className={cn(
        'relative z-10 flex shrink-0 flex-col gap-3 border-t bg-muted/30 px-4 pt-3 pb-4 select-none',
        className
      )}
      data-editor-keep-selection-visible=""
      data-slot="mobile-diff-review"
    >
      {totalSlots > 0 && (
        <div
          aria-label="Review progress"
          className="flex items-center gap-1"
          data-slot="mobile-diff-progress"
        >
          {decisions.map((item, idx) => (
            <span
              className={cn(
                'h-1 flex-1 rounded-full transition-colors duration-200',
                item.action === 'accept' ? 'bg-emerald-500' : 'bg-rose-500'
              )}
              data-decision={item.action}
              key={`${item.groupId}-${idx}`}
            />
          ))}
          {groups.map((group, idx) => (
            <span
              className={cn(
                'h-1 flex-1 rounded-full transition-colors duration-200',
                idx === 0 ? 'bg-foreground/55' : 'bg-border'
              )}
              data-decision="pending"
              key={group.id}
            />
          ))}
        </div>
      )}

      {topEntry ? (
        <>
          <div className="relative min-h-[178px] touch-pan-y">
            {thirdEntry && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-0 h-full rounded-2xl border bg-card/75 p-4 opacity-55 shadow-xs"
                style={{
                  transform: 'translate3d(0, 18px, 0) scale(0.9)',
                }}
              />
            )}

            {nextEntry && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-0 h-full rounded-2xl border bg-card/90 p-4 shadow-sm"
                style={{
                  opacity: 0.72 + peekProgress * 0.28,
                  transform: `translate3d(0, ${nextTranslateY}px, 0) scale(${nextScale})`,
                  transition: drag.isDragging
                    ? 'none'
                    : 'transform 200ms cubic-bezier(0.22, 1, 0.36, 1), opacity 200ms ease',
                }}
              >
                <CardBody
                  card={nextEntry.card}
                  colorSlot={nextEntry.colorSlot}
                  index={(effectiveIndex + 1) % groups.length}
                  total={groups.length}
                />
              </div>
            )}

            <div
              ref={cardRef}
              className={cn(
                'relative z-10 min-h-[178px] cursor-grab touch-pan-y rounded-2xl border bg-card p-4 shadow-md active:cursor-grabbing',
                activeDirection === 'accept' &&
                  'border-emerald-500/75 shadow-emerald-500/10',
                activeDirection === 'reject' &&
                  'border-rose-500/75 shadow-rose-500/10'
              )}
              data-group-id={topEntry.card.id}
              data-slot="mobile-diff-card"
              data-swipe-direction={activeDirection ?? 'idle'}
              onPointerCancel={(event) => finishPointer(event, true)}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={(event) => finishPointer(event, false)}
              style={{
                opacity: isFlyingTop ? 0 : 1,
                transform: topCardTransform,
                transition: drag.isDragging
                  ? 'none'
                  : isFlyingTop
                    ? `transform ${FLY_OFF_MS}ms cubic-bezier(0.22, 1, 0.36, 1), opacity ${FLY_OFF_MS}ms ease-out`
                    : 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1), border-color 150ms ease',
              }}
            >
              {activeDirection === 'accept' && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 rounded-2xl bg-emerald-500/10"
                  style={{ opacity: activeProgress }}
                />
              )}
              {activeDirection === 'reject' && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 rounded-2xl bg-rose-500/10"
                  style={{ opacity: activeProgress }}
                />
              )}

              {activeDirection === 'accept' && activeProgress > 0.08 && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute top-3 left-3 z-20 -rotate-12 rounded-md border-2 border-emerald-600 bg-background/95 px-2.5 py-0.5 text-xs font-bold tracking-wider text-emerald-600 uppercase shadow-xs dark:border-emerald-400 dark:text-emerald-400"
                  data-slot="mobile-diff-stamp-accept"
                  style={{
                    opacity: Math.min(1, activeProgress * 1.25),
                    transform: `scale(${0.88 + activeProgress * 0.14})`,
                  }}
                >
                  Accept
                </span>
              )}

              {activeDirection === 'reject' && activeProgress > 0.08 && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute top-3 right-3 z-20 rotate-12 rounded-md border-2 border-rose-600 bg-background/95 px-2.5 py-0.5 text-xs font-bold tracking-wider text-rose-600 uppercase shadow-xs dark:border-rose-400 dark:text-rose-400"
                  data-slot="mobile-diff-stamp-reject"
                  style={{
                    opacity: Math.min(1, activeProgress * 1.25),
                    transform: `scale(${0.88 + activeProgress * 0.14})`,
                  }}
                >
                  Reject
                </span>
              )}

              <CardBody
                card={topEntry.card}
                colorSlot={topEntry.colorSlot}
                index={effectiveIndex}
                total={groups.length}
              />
            </div>
          </div>

          {outcomeMessage && (
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive"
              data-slot="mobile-diff-outcome"
              role="status"
            >
              <span>{outcomeMessage}</span>
              {visibleOutcome?.result.status === 'blocked' &&
                relatedIds.length > 0 && (
                  <Button
                    onClick={() =>
                      launchDecision(visibleOutcome.action, relatedIds)
                    }
                    size="xs"
                    type="button"
                    variant="outline"
                  >
                    {visibleOutcome.action === 'accept'
                      ? 'Accept related'
                      : 'Reject related'}
                  </Button>
                )}
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-1">
            <Button
              aria-label="Reject suggestion"
              className="h-11 flex-1 gap-1.5 rounded-full border-rose-500/35 text-sm font-medium text-rose-600 hover:border-rose-500/60 hover:bg-rose-500/10 hover:text-rose-700 dark:text-rose-400 dark:hover:text-rose-300"
              data-action="reject"
              disabled={!canReject}
              onClick={() => launchDecision('reject')}
              type="button"
              variant="outline"
            >
              <XIcon className="size-4" />
              Reject
            </Button>

            <Button
              aria-label="Undo last decision"
              className="size-11 shrink-0 rounded-full"
              data-action="undo"
              disabled={!canUndo}
              onClick={handleUndo}
              size="icon"
              title="Undo last decision"
              type="button"
              variant="outline"
            >
              <Undo2Icon className="size-4" />
            </Button>

            {groups.length > 1 && (
              <Button
                aria-label="Skip to next suggestion"
                className="size-11 shrink-0 rounded-full"
                data-action="skip"
                onClick={stepNext}
                size="icon"
                title="Next suggestion"
                type="button"
                variant="outline"
              >
                <ChevronRightIcon className="size-4" />
              </Button>
            )}

            <Button
              aria-label="Accept suggestion"
              className="h-11 flex-1 gap-1.5 rounded-full bg-emerald-600 text-sm font-medium text-white hover:bg-emerald-700 dark:bg-emerald-600 dark:hover:bg-emerald-500"
              data-action="accept"
              disabled={!canAccept}
              onClick={() => launchDecision('accept')}
              type="button"
            >
              <CheckIcon className="size-4" />
              Accept
            </Button>
          </div>
        </>
      ) : (
        <div
          className="flex flex-col items-center gap-3 rounded-2xl border bg-card px-5 py-6 text-center shadow-xs"
          data-slot="mobile-diff-complete"
          role="status"
        >
          <div className="flex size-10 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
            <CheckIcon className="size-5" />
          </div>

          <div className="space-y-1">
            <p className="text-sm font-semibold text-foreground">
              {decisions.length > 0
                ? `All ${decisions.length} suggestions reviewed`
                : 'No pending suggestions'}
            </p>
            {decisions.length > 0 && (
              <p className="text-xs text-muted-foreground tabular-nums">
                <span className="font-medium text-emerald-600 dark:text-emerald-400">
                  {acceptedCount} accepted
                </span>
                {' · '}
                <span className="font-medium text-rose-600 dark:text-rose-400">
                  {rejectedCount} rejected
                </span>
                {elapsedLabel && (
                  <>
                    {' · '}
                    <span>{elapsedLabel}</span>
                  </>
                )}
              </p>
            )}
          </div>

          <div className="flex items-center gap-2 pt-1">
            {canUndo && (
              <Button
                className="h-9 gap-1.5 rounded-full px-3.5 text-xs"
                data-action="undo"
                onClick={handleUndo}
                type="button"
                variant="outline"
              >
                <Undo2Icon className="size-3.5" />
                Undo last
              </Button>
            )}
            {onReset && (
              <Button
                className="h-9 gap-1.5 rounded-full px-3.5 text-xs"
                data-action="replay"
                onClick={onReset}
                type="button"
                variant="default"
              >
                <RotateCcwIcon className="size-3.5" />
                Replay 5 hunks
              </Button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
