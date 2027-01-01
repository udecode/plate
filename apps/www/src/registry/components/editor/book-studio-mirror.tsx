'use client';

import { cn } from 'cn';
import {
  type Block,
  deleteRange,
  elementOf,
  insertText,
  isElementNode,
  type NodeJSON,
  point,
  type Point,
  span,
  type Transaction,
  valueOf,
} from 'platejs';
import {
  authoredAccept,
  authoredChanges,
  authoredPropose,
  authoredReject,
} from 'platejs/authored';
import { type Editor as PlateEditor, useEditorSelector } from 'platejs/react';
import * as React from 'react';

import { Button, buttonVariants } from '@/components/ui/button';
import {
  BOOK_3D_PERSPECTIVE_PX,
  BOOK_AUTHOR_ID,
  BOOK_DRAG_COMMIT_THRESHOLD,
  BOOK_DRAG_VELOCITY_THRESHOLD,
  type BookChapterMeta,
  type BookCoverPhase,
  type BookDocumentAsset,
  type BookFlipDirection,
  type BookPageSlice,
  type BookRewritePreset,
  type BookTurnSpec,
  buildRewriteHunk,
  buildScrubberChapterTicks,
  clamp01,
  findPageIndexForBlock,
  formatBookTransform,
  nodePlainText,
  PAGE_H,
  PAGE_W,
  resolveBookSpread,
  resolveScrubberPageIndex,
  sampleBookCover3D,
  sampleBookLeafTurn3D,
  TURN_MS,
  valueChildren,
} from '@/registry/components/editor/book-studio-model';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

const blocksOf = (
  reader: PlateEditor | Transaction,
  root?: string
): Block[] => {
  const { doc } = reader.state;
  const size = doc.size(root);
  if (size <= 0) return [];
  const out: Block[] = [];
  for (const [key, at] of doc.nodes(span(0, size, root))) {
    if (doc.resolve(at).length === 0) {
      const blk = elementOf(reader, key);
      if (blk) out.push(blk);
    }
  }
  return out;
};

const REWRITE_CTA_CONTENT = (
  <>
    <PlateAiIcon /> Rewrite Page 1 & watch reflow
  </>
);
const FEATURED_CHAPTER_CTA_LABEL = 'Jump to Lady Catherine’s Visit (Ch. LVI)';

function BookTitlePageActions({
  loading,
  onFeaturedChapter,
  onInspectReflow,
  onRewrite,
  pending,
  reflowFollowUpLabel,
}: {
  loading: boolean;
  onFeaturedChapter?: () => void;
  onInspectReflow?: () => void;
  onRewrite?: () => void;
  pending: boolean;
  reflowFollowUpLabel?: string | null;
}) {
  const interactive = Boolean(onRewrite && onFeaturedChapter);
  const rewriteClass =
    'rounded-full bg-(--book-ink) px-4 text-(--book-paper) hover:bg-(--book-ink)/90 has-[>svg]:px-4';
  const secondaryClass =
    'rounded-full text-(--book-muted) hover:bg-(--book-ink)/8 hover:text-(--book-ink) dark:hover:bg-(--book-ink)/8';

  if (pending) return null;

  return (
    <div
      aria-hidden={!interactive || undefined}
      className="mt-10 flex flex-col items-center gap-2 font-sans"
    >
      {reflowFollowUpLabel ? (
        interactive ? (
          <Button
            className={rewriteClass}
            size="sm"
            onClick={onInspectReflow}
            onMouseDown={(event) => event.preventDefault()}
          >
            {reflowFollowUpLabel}
          </Button>
        ) : (
          <span className={cn(buttonVariants({ size: 'sm' }), rewriteClass)}>
            {reflowFollowUpLabel}
          </span>
        )
      ) : interactive ? (
        <Button
          className={rewriteClass}
          size="sm"
          onClick={onRewrite}
          onMouseDown={(event) => event.preventDefault()}
        >
          {REWRITE_CTA_CONTENT}
        </Button>
      ) : (
        <span className={cn(buttonVariants({ size: 'sm' }), rewriteClass)}>
          {REWRITE_CTA_CONTENT}
        </span>
      )}
      {interactive ? (
        <Button
          className={secondaryClass}
          disabled={loading}
          size="sm"
          variant="ghost"
          onClick={onFeaturedChapter}
        >
          {FEATURED_CHAPTER_CTA_LABEL}
        </Button>
      ) : (
        <span
          className={cn(
            buttonVariants({ size: 'sm', variant: 'ghost' }),
            secondaryClass
          )}
        >
          {FEATURED_CHAPTER_CTA_LABEL}
        </span>
      )}
    </div>
  );
}

/** The rewrite that waits for a decision. */
export const pendingRewrite = (editor: PlateEditor) =>
  authoredChanges(editor, { author: BOOK_AUTHOR_ID })[0];

export function decideBookRewrite(
  editor: PlateEditor,
  action: 'accept' | 'reject'
) {
  const change = pendingRewrite(editor);

  if (!change) return;

  if (action === 'accept') {
    authoredAccept(editor, change.id);
  } else {
    authoredReject(editor, change.id);
  }
}

/** Text offset inside top-level block `blockIndex` to a document Point, clamped to its end. */
export function blockPoint(
  editor: PlateEditor,
  blockIndex: number,
  offset: number
): Point | null {
  const blk = blocksOf(editor)[blockIndex];
  if (!blk) return null;
  const clamped = Math.max(0, Math.min(offset, blk.end - blk.start));
  return point(blk.start + clamped, blk.root);
}

export function proposeBookRewrite(
  editor: PlateEditor,
  blockIndex: number,
  after: string,
  reason: string
) {
  const block = valueChildren(valueOf(editor))[blockIndex];

  if (!block || !isElementNode(block)) return false;

  const hunk = buildRewriteHunk(nodeText(block), after);

  if (!hunk) return false;

  authoredPropose(
    editor,
    (tx) => {
      const blk = blocksOf(tx)[blockIndex];
      if (!blk) return;
      const fromPos = Math.min(blk.end, blk.start + hunk.start);
      const toPos = Math.min(blk.end, blk.start + hunk.end);
      if (hunk.deleteText && toPos > fromPos) {
        deleteRange(tx, span(fromPos, toPos, blk.root));
      }
      if (hunk.insertText) {
        insertText(tx, hunk.insertText, span(fromPos, fromPos, blk.root));
      }
    },
    {
      data: { authorId: BOOK_AUTHOR_ID, reason },
      merge: false,
    }
  );

  return true;
}

export function pickRewriteTarget(
  children: readonly unknown[],
  slice: BookPageSlice | undefined,
  preset: BookRewritePreset
) {
  const isProse = (index: number) => {
    const type = (children[index] as { type?: string } | undefined)?.type;

    return type === 'paragraph' || type === 'blockquote';
  };

  if (preset.matchHint) {
    const hint = preset.matchHint;
    const hinted = children.findIndex(
      (node, index) => isProse(index) && nodePlainText(node).includes(hint)
    );

    if (hinted !== -1) return hinted;

    return children.findIndex((_, index) => isProse(index));
  }
  if (!slice) return -1;

  const start =
    slice.startBlockIndex >= 0
      ? slice.startBlockIndex
      : slice.firstCoveringBlockIndex;
  const end =
    slice.endBlockIndex >= 0
      ? slice.endBlockIndex
      : slice.lastCoveringBlockIndex;

  if (start < 0 || end < start) return -1;

  let fallback = -1;

  for (let i = start; i <= end; i += 1) {
    if (!isProse(i)) continue;
    if (fallback < 0) fallback = i;
    if (nodePlainText(children[i]).length > 120) return i;
  }

  return fallback;
}

type PageSlot = 'left' | 'right' | 'single';
export type RenderFace = (
  pageIndex: number | null,
  slot: PageSlot
) => React.ReactNode;

/** A still of one page of the live frame, for the leaf that turns. Nothing in it can be edited or selected. */
export function PageStill({
  frameRef,
  isAhead,
  left,
  top,
}: {
  frameRef: React.RefObject<HTMLElement | null>;
  /** The live frame goes to this page when the turn starts, and draws it in the next frame. */
  isAhead: boolean;
  left: number;
  top: number;
}) {
  const ref = React.useRef<HTMLDivElement>(null);

  React.useLayoutEffect(() => {
    const copy = () => {
      const frame = frameRef.current;
      const still = ref.current;

      if (!frame || !still) return;
      still.style.width = `${frame.clientWidth}px`;
      still.replaceChildren(
        ...Array.from(frame.childNodes, (node) => node.cloneNode(true))
      );
      for (const el of still.querySelectorAll('[contenteditable]')) {
        el.removeAttribute('contenteditable');
      }
    };

    if (!isAhead) {
      copy();

      return undefined;
    }
    const id = requestAnimationFrame(copy);

    return () => cancelAnimationFrame(id);
  }, [frameRef, isAhead]);

  return (
    <div
      aria-hidden
      className="absolute select-none"
      data-book-still="true"
      inert
      ref={ref}
      style={{ left: -left, top: -top }}
    />
  );
}

export function RunningHead({
  chapterTitle,
  hidden,
  pageIndex,
}: {
  chapterTitle: string;
  hidden: boolean;
  pageIndex: number;
}) {
  const verso = pageIndex % 2 === 1;

  return (
    <div
      className={cn(
        'pointer-events-none absolute inset-x-0 top-0 flex h-(--book-band-h,44px) items-start bg-(--book-paper) px-(--book-pad-x,36px) pt-(--book-head-pt,20px) text-[9.5px] tracking-[0.28em] text-(--book-muted) uppercase [font-family:var(--book-serif)]',
        verso ? 'justify-start' : 'justify-end'
      )}
    >
      {hidden ? null : verso ? 'Jane Austen' : chapterTitle}
    </div>
  );
}

export function SpineShade({ pageIndex }: { pageIndex: number }) {
  return (
    <div
      className={cn(
        'pointer-events-none absolute inset-y-0 w-14',
        pageIndex % 2 === 1
          ? 'right-0 bg-linear-to-l from-black/[0.07] to-transparent'
          : 'left-0 bg-linear-to-r from-black/[0.06] to-transparent'
      )}
    />
  );
}

export function Bookplate({
  asset,
  loading,
  onFeaturedChapter,
  onInspectReflow,
  onRewrite,
  pending = false,
  reflowFollowUpLabel = null,
  totalWords,
}: {
  asset: BookDocumentAsset;
  loading: boolean;
  onFeaturedChapter?: () => void;
  onInspectReflow?: () => void;
  onRewrite?: () => void;
  pending?: boolean;
  reflowFollowUpLabel?: string | null;
  totalWords?: number;
}) {
  const displayWords = totalWords ?? asset.totalWords;

  return (
    <div className="absolute inset-0 flex flex-col items-center justify-start bg-(--book-paper) px-12 pt-[198px] text-center [font-family:var(--book-serif)] text-(--book-ink)">
      <SpineShade pageIndex={1} />
      <p className="text-[10px] tracking-[0.36em] text-(--book-muted) uppercase">
        Jane Austen · 1813
      </p>
      <h1 className="mt-5 text-[38px] leading-[1.1] font-normal tracking-tight italic">
        {asset.title}
      </h1>
      <div className="my-6 flex items-center gap-2 text-(--book-accent)">
        <span className="h-px w-10 bg-current opacity-60" />
        <span className="size-1 rotate-45 bg-current" />
        <span className="h-px w-10 bg-current opacity-60" />
      </div>
      <p className="text-[13px] text-(--book-muted) tabular-nums">
        {loading
          ? 'Opening the full edition…'
          : `${asset.chapters.length} Chapters · ${displayWords.toLocaleString('en-US')} Words`}
      </p>
      <p className="mt-2 text-[9.5px] tracking-[0.26em] text-(--book-muted) uppercase">
        Public Domain · Live Plate Document
      </p>
      <BookTitlePageActions
        loading={loading}
        onFeaturedChapter={onFeaturedChapter}
        onInspectReflow={onInspectReflow}
        onRewrite={onRewrite}
        pending={pending}
        reflowFollowUpLabel={reflowFollowUpLabel}
      />
    </div>
  );
}

export type TurnSpec = BookTurnSpec;

function useSettleAnimation(
  initial: number,
  onSettle: (committed: boolean) => void,
  onFrame: (progress: number) => void
) {
  const progressRef = React.useRef(initial);
  const frameRef = React.useRef(0);
  const settleRef = React.useRef(onSettle);
  const frameCbRef = React.useRef(onFrame);

  React.useLayoutEffect(() => {
    settleRef.current = onSettle;
    frameCbRef.current = onFrame;
  });

  const cancel = () => {
    cancelAnimationFrame(frameRef.current);
  };
  const set = (value: number) => {
    progressRef.current = value;
    frameCbRef.current(value);
  };
  const animateTo = (target: 0 | 1) => {
    cancelAnimationFrame(frameRef.current);
    const from = progressRef.current;
    const start = performance.now();
    const duration = Math.max(140, TURN_MS * Math.abs(target - from));
    const tick = (now: number) => {
      const k = Math.min(1, (now - start) / duration);

      set(from + (target - from) * (1 - (1 - k) ** 3));
      if (k < 1) frameRef.current = requestAnimationFrame(tick);
      else settleRef.current(target === 1);
    };

    frameRef.current = requestAnimationFrame(tick);
  };

  React.useEffect(() => () => cancelAnimationFrame(frameRef.current), []);

  return { animateTo, cancel, progressRef, set };
}

/** Tracks one pointer drag and releases into a commit-or-snap-back animation. */
function trackDrag(
  pointerId: number,
  toProgress: (clientX: number) => number,
  onProgress: (value: number) => void,
  onRelease: (commit: boolean) => void,
  readProgress: () => number
) {
  let lastX = Number.NaN;
  let lastTime = performance.now();
  let velocity = 0;
  let moved = false;
  const startProgress = readProgress();

  const move = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    const now = performance.now();
    const value = toProgress(event.clientX);

    if (!Number.isNaN(lastX)) {
      velocity =
        (toProgress(event.clientX) - toProgress(lastX)) *
        (PAGE_W / Math.max(1, now - lastTime));
    }
    if (Math.abs(value - startProgress) > 0.01) moved = true;
    lastX = event.clientX;
    lastTime = now;
    onProgress(value);
  };
  const up = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    cleanup();
    const value = readProgress();
    const forward = startProgress < 0.5;
    const freshVelocity = performance.now() - lastTime <= 120 ? velocity : 0;

    if (!moved) {
      onRelease(forward);
    } else if (forward) {
      onRelease(
        value > BOOK_DRAG_COMMIT_THRESHOLD ||
          freshVelocity > BOOK_DRAG_VELOCITY_THRESHOLD
      );
    } else {
      onRelease(
        value > 1 - BOOK_DRAG_COMMIT_THRESHOLD &&
          freshVelocity > -BOOK_DRAG_VELOCITY_THRESHOLD
      );
    }
  };
  const onCancel = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    cleanup();
    onRelease(startProgress >= 0.5);
  };
  const cleanup = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', onCancel);
  };

  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', onCancel);

  return cleanup;
}

export function TurnLayer({
  onDisplayPageChange,
  onSettle,
  pageCount,
  pageHeight = PAGE_H,
  pageWidth = PAGE_W,
  renderFace,
  scale,
  spread,
  turn,
}: {
  onDisplayPageChange?: (pageIndex: number) => void;
  onSettle: (committed: boolean) => void;
  pageCount: number;
  pageHeight?: number;
  pageWidth?: number;
  renderFace: RenderFace;
  scale: number;
  spread: boolean;
  turn: TurnSpec;
}) {
  const castShadowRef = React.useRef<HTMLDivElement>(null);
  const leafRef = React.useRef<HTMLDivElement>(null);
  const frontShadeRef = React.useRef<HTMLDivElement>(null);
  const glintRef = React.useRef<HTMLDivElement>(null);
  const backHighlightRef = React.useRef<HTMLDivElement>(null);
  const reportedPageRef = React.useRef(turn.drag ? turn.from : turn.to);
  const displayPageCbRef = React.useRef(onDisplayPageChange);

  React.useLayoutEffect(() => {
    displayPageCbRef.current = onDisplayPageChange;
  });

  const reportDisplayPage = (pageIndex: number) => {
    if (reportedPageRef.current === pageIndex) return;
    reportedPageRef.current = pageIndex;
    displayPageCbRef.current?.(pageIndex);
  };

  const next = turn.direction === 'next';
  const leafLeft = spread && next ? pageWidth : 0;
  const poseDirection = spread ? turn.direction : 'next';

  const applyPose = (value: number) => {
    const pose = sampleBookLeafTurn3D(
      spread || next ? value : 1 - value,
      poseDirection
    );
    const { origin } = pose;
    const shadowWidth = (pageWidth * pose.castShadowWidthPct) / 100;

    if (castShadowRef.current) {
      castShadowRef.current.style.background = `linear-gradient(${origin === 'left' ? 'to right' : 'to left'}, rgb(0 0 0 / ${pose.castShadowOpacity}), transparent)`;
      castShadowRef.current.style.left = `${origin === 'left' ? leafLeft : pageWidth - shadowWidth}px`;
      castShadowRef.current.style.width = `${shadowWidth}px`;
    }
    if (leafRef.current) {
      leafRef.current.style.transform = `translateZ(${pose.liftZPx}px) rotateY(${pose.rotateYDeg}deg)`;
    }
    if (frontShadeRef.current) {
      frontShadeRef.current.style.background = `linear-gradient(${origin === 'left' ? 'to left' : 'to right'}, rgb(0 0 0 / ${pose.frontShade}), rgb(0 0 0 / ${pose.frontShade * 0.25}))`;
    }
    if (glintRef.current) {
      glintRef.current.style.opacity = String(pose.edgeGlintOpacity);
    }
    if (backHighlightRef.current) {
      backHighlightRef.current.style.background = `linear-gradient(${origin === 'left' ? 'to left' : 'to right'}, rgb(255 255 255 / ${pose.backHighlight}), transparent 65%)`;
    }
  };

  const { animateTo, progressRef, set } = useSettleAnimation(
    0,
    onSettle,
    applyPose
  );
  const start = React.useEffectEvent(() => {
    applyPose(0);
    if (!turn.drag) {
      animateTo(1);

      return undefined;
    }

    const { pointerId, startX } = turn.drag;
    const dragSpan = pageWidth * scale * (spread ? 1.6 : 1.1);
    const sign = turn.direction === 'next' ? -1 : 1;

    return trackDrag(
      pointerId,
      (clientX) => clamp01(((clientX - startX) * sign) / dragSpan),
      (value) => {
        set(value);
        reportDisplayPage(value >= 0.5 ? turn.to : turn.from);
      },
      (commit) => {
        reportDisplayPage(commit ? turn.to : turn.from);
        animateTo(commit ? 1 : 0);
      },
      () => progressRef.current
    );
  });

  React.useEffect(() => start(), []);

  const from = resolveBookSpread(turn.from, pageCount);
  const to = resolveBookSpread(turn.to, pageCount);
  const initialPose = sampleBookLeafTurn3D(
    spread || next ? 0 : 1,
    poseDirection
  );
  const { origin } = initialPose;
  const initialShadowWidth = (pageWidth * initialPose.castShadowWidthPct) / 100;

  /** What stays flat while the leaf turns. The live frame shows the pages that come. */
  let underlay: React.ReactNode;
  let front: React.ReactNode;
  let back: React.ReactNode;

  if (spread) {
    underlay = (
      <div
        className={cn('absolute inset-y-0 w-1/2', next ? 'left-0' : 'right-0')}
      >
        {next
          ? renderFace(from.leftPageIndex, 'left')
          : renderFace(from.rightPageIndex, 'right')}
      </div>
    );
    front = renderFace(
      next ? from.rightPageIndex : from.leftPageIndex,
      next ? 'right' : 'left'
    );
    back = renderFace(
      next ? to.leftPageIndex : to.rightPageIndex,
      next ? 'left' : 'right'
    );
  } else {
    underlay = next ? null : renderFace(turn.from, 'single');
    front = renderFace(next ? turn.from : turn.to, 'single');
    back = (
      <div className="absolute inset-0 bg-(--book-paper)">
        <div className="absolute inset-0 -scale-x-100 opacity-[0.06]">
          {front}
        </div>
      </div>
    );
  }

  return (
    <div
      className="pointer-events-none absolute inset-0 z-30 print:hidden"
      data-slot="book-turn"
      style={{ perspective: `${BOOK_3D_PERSPECTIVE_PX}px` }}
    >
      {underlay}
      <div
        className="absolute inset-y-0"
        ref={castShadowRef}
        style={{
          background: `linear-gradient(${origin === 'left' ? 'to right' : 'to left'}, rgb(0 0 0 / ${initialPose.castShadowOpacity}), transparent)`,
          left: origin === 'left' ? leafLeft : pageWidth - initialShadowWidth,
          width: initialShadowWidth,
        }}
      />
      <div
        className="absolute top-0 transform-3d"
        ref={leafRef}
        style={{
          height: pageHeight,
          left: leafLeft,
          transform: `translateZ(${initialPose.liftZPx}px) rotateY(${initialPose.rotateYDeg}deg)`,
          transformOrigin: origin === 'left' ? '0 50%' : '100% 50%',
          width: pageWidth,
        }}
      >
        <div className="absolute inset-0 overflow-hidden backface-hidden">
          {front}
          <div
            className="absolute inset-0"
            ref={frontShadeRef}
            style={{
              background: `linear-gradient(${origin === 'left' ? 'to left' : 'to right'}, rgb(0 0 0 / ${initialPose.frontShade}), rgb(0 0 0 / ${initialPose.frontShade * 0.25}))`,
            }}
          />
          <div
            className={cn(
              'absolute inset-y-0 w-px bg-white',
              origin === 'left' ? 'right-0' : 'left-0'
            )}
            ref={glintRef}
            style={{ opacity: initialPose.edgeGlintOpacity }}
          />
        </div>
        <div className="absolute inset-0 [transform:rotateY(180deg)] overflow-hidden backface-hidden">
          {back}
          <div
            className="absolute inset-0"
            ref={backHighlightRef}
            style={{
              background: `linear-gradient(${origin === 'left' ? 'to left' : 'to right'}, rgb(255 255 255 / ${initialPose.backHighlight}), transparent 65%)`,
            }}
          />
        </div>
      </div>
    </div>
  );
}

type CoverMode = BookCoverPhase;

export function CoverLayer({
  asset,
  bookRef,
  drag = null,
  loading = false,
  mode,
  onOpenStart,
  onSettle,
  pageWidth = PAGE_W,
  pending = false,
  reflowFollowUpLabel = null,
  scale,
  spread,
  totalWords,
}: {
  asset: BookDocumentAsset;
  bookRef: React.RefObject<HTMLDivElement | null>;
  drag?: TurnSpec['drag'];
  loading?: boolean;
  mode: CoverMode;
  onOpenStart?: () => void;
  onSettle: (open: boolean) => void;
  pageWidth?: number;
  pending?: boolean;
  reflowFollowUpLabel?: string | null;
  scale: number;
  spread: boolean;
  totalWords?: number;
}) {
  const initialProgress = mode === 'closing' ? 1 : 0;
  const castShadowRef = React.useRef<HTMLDivElement>(null);
  const coverBtnRef = React.useRef<HTMLButtonElement>(null);
  const sheenRef = React.useRef<HTMLSpanElement>(null);
  const tiltRef = React.useRef({ x: 0, y: 0 });
  const draggingRef = React.useRef(Boolean(drag));
  const dragCleanup = React.useRef<(() => void) | null>(null);

  const applyCoverPose = (value: number) => {
    const pose = sampleBookCover3D(value);
    const resting = mode === 'closed' && value === 0 && !draggingRef.current;
    const tilt = resting ? tiltRef.current : { x: 0, y: 0 };

    if (bookRef.current) {
      bookRef.current.style.transform = formatBookTransform(
        scale,
        spread ? `${(-pageWidth / 2) * (1 - value)}px` : '0px'
      );
    }
    if (castShadowRef.current) {
      castShadowRef.current.style.opacity = String(pose.castShadowOpacity);
      castShadowRef.current.style.transform = `scaleX(${pose.castShadowReachPct / 100})`;
    }
    if (coverBtnRef.current) {
      coverBtnRef.current.style.transform = `rotateY(${pose.rotateYDeg + tilt.y}deg) rotateX(${tilt.x}deg)`;
    }
    if (sheenRef.current) {
      sheenRef.current.style.opacity = String(pose.sheenOpacity);
      sheenRef.current.style.transform = `translateX(${pose.sheenXPercent * 1.5}%)`;
    }
  };

  const { animateTo, cancel, progressRef, set } = useSettleAnimation(
    initialProgress,
    onSettle,
    applyCoverPose
  );
  const start = React.useEffectEvent(() => {
    applyCoverPose(initialProgress);
    if (mode === 'opening') animateTo(1);
    if (mode === 'closing') {
      if (drag) {
        const { pointerId, startX } = drag;

        draggingRef.current = true;
        dragCleanup.current = trackDrag(
          pointerId,
          (clientX) =>
            clamp01(1 - (clientX - startX) / (pageWidth * scale * 1.3)),
          set,
          (keepOpen) => {
            draggingRef.current = false;
            animateTo(keepOpen ? 1 : 0);
          },
          () => progressRef.current
        );
      } else {
        animateTo(0);
      }
    }

    return () => dragCleanup.current?.();
  });

  React.useEffect(() => start(), []);

  const initialPose = sampleBookCover3D(initialProgress);

  return (
    <div
      className="pointer-events-auto absolute inset-y-0 z-40 print:hidden"
      data-slot="book-cover"
      style={{
        left: spread ? pageWidth : 0,
        perspective: `${BOOK_3D_PERSPECTIVE_PX}px`,
        width: pageWidth,
      }}
    >
      <div
        className="pointer-events-none absolute inset-0 origin-left bg-linear-to-r from-black to-transparent"
        ref={castShadowRef}
        style={{
          opacity: initialPose.castShadowOpacity,
          transform: `scaleX(${initialPose.castShadowReachPct / 100})`,
        }}
      />
      <button
        aria-label="Open the book"
        className="absolute inset-0 cursor-grab touch-none outline-none transform-3d focus-visible:ring-2 focus-visible:ring-[#c9a85c] active:cursor-grabbing"
        ref={coverBtnRef}
        style={{
          transform: `rotateY(${initialPose.rotateYDeg}deg) rotateX(0deg)`,
          transformOrigin: '0 50%',
        }}
        type="button"
        onKeyDown={(event) => {
          if (
            event.key === 'Enter' ||
            event.key === ' ' ||
            event.key === 'ArrowRight' ||
            event.key === 'PageDown' ||
            event.key === 'j'
          ) {
            event.preventDefault();
            onOpenStart?.();
            animateTo(1);
          }
        }}
        onPointerDown={(event) => {
          if (mode !== 'closed' || event.button !== 0) return;
          event.preventDefault();
          dragCleanup.current?.();
          cancel();
          draggingRef.current = true;
          tiltRef.current = { x: 0, y: 0 };
          onOpenStart?.();
          const startX = event.clientX;

          dragCleanup.current = trackDrag(
            event.pointerId,
            (clientX) =>
              clamp01((startX - clientX) / (pageWidth * scale * 1.3)),
            set,
            (commit) => {
              draggingRef.current = false;
              animateTo(commit ? 1 : 0);
            },
            () => progressRef.current
          );
        }}
        onPointerLeave={() => {
          if (draggingRef.current) return;
          tiltRef.current = { x: 0, y: 0 };
          applyCoverPose(progressRef.current);
        }}
        onPointerMove={(event) => {
          if (
            mode !== 'closed' ||
            draggingRef.current ||
            progressRef.current !== 0
          ) {
            return;
          }
          const rect = event.currentTarget.getBoundingClientRect();

          tiltRef.current = {
            x: ((event.clientY - rect.top) / rect.height - 0.5) * -5,
            y: ((event.clientX - rect.left) / rect.width - 0.5) * 6,
          };
          applyCoverPose(0);
        }}
      >
        <span className="absolute -inset-y-1.5 -right-1.5 left-0 flex flex-col items-center justify-center overflow-hidden rounded-e-[5px] bg-[#1c2e2a] bg-[repeating-linear-gradient(0deg,rgb(255_255_255/0.025)_0_1px,transparent_1px_3px),repeating-linear-gradient(90deg,rgb(0_0_0/0.08)_0_1px,transparent_1px_3px)] [font-family:var(--book-serif)] text-[#d8bd7a] shadow-[inset_6px_0_10px_rgb(0_0_0/0.35),0_18px_40px_rgb(0_0_0/0.35)] backface-hidden">
          <span className="absolute inset-5 rounded-[3px] border border-[#c9a85c]/60" />
          <span className="absolute inset-7 rounded-[2px] border border-[#c9a85c]/30" />
          <span className="text-xs tracking-[0.5em] uppercase opacity-80">
            A Novel
          </span>
          <span className="mt-6 text-center text-[34px] leading-[1.15] tracking-[0.12em] uppercase [text-shadow:0_1px_0_rgb(0_0_0/0.55),0_-1px_0_rgb(255_255_255/0.08)]">
            Pride
            <br />
            <span className="text-[16px] tracking-[0.4em]">and</span>
            <br />
            Prejudice
          </span>
          <span className="my-7 h-px w-16 bg-[#c9a85c]/70" />
          <span className="text-[12px] tracking-[0.42em] uppercase [text-shadow:0_1px_0_rgb(0_0_0/0.55)]">
            Jane Austen
          </span>
          <span
            className="pointer-events-none absolute inset-y-0 left-0 w-2/3 bg-linear-to-r from-transparent via-white to-transparent mix-blend-soft-light"
            ref={sheenRef}
            style={{
              opacity: initialPose.sheenOpacity,
              transform: `translateX(${initialPose.sheenXPercent * 1.5}%)`,
            }}
          />
          <span className="absolute inset-y-0 left-0 w-3 bg-linear-to-r from-black/40 to-transparent" />
        </span>
        <span className="absolute inset-0 [transform:rotateY(180deg)] overflow-hidden shadow-[0_14px_30px_-14px_rgb(0_0_0/0.36),0_2px_6px_rgb(0_0_0/0.1)] backface-hidden">
          {spread ? (
            <Bookplate
              asset={asset}
              loading={loading}
              pending={pending}
              reflowFollowUpLabel={reflowFollowUpLabel}
              totalWords={totalWords}
            />
          ) : (
            <span className="absolute inset-0 bg-(--book-paper)" />
          )}
        </span>
      </button>
    </div>
  );
}

export function PageStack({
  activePage,
  disabled = false,
  layers,
  onScrub,
  pageCount,
  side,
  width,
}: {
  activePage: number;
  disabled?: boolean;
  layers: number;
  onScrub: (delta: number) => void;
  pageCount: number;
  side: 'left' | 'right';
  width: number;
}) {
  const [delta, setDelta] = React.useState<number | null>(null);
  const minDelta = -activePage;
  const maxDelta = Math.max(0, pageCount - 1 - activePage);
  const clampDelta = (raw: number) =>
    Math.min(maxDelta, Math.max(minDelta, raw));

  const visibleLayers = Math.max(1, Math.min(layers, Math.floor(width / 2)));

  return (
    <div
      aria-hidden
      className={cn(
        'absolute top-1 bottom-1 flex touch-none overflow-hidden bg-(--book-paper) shadow-[0_6px_14px_rgb(0_0_0/0.14)] print:hidden',
        disabled
          ? 'pointer-events-none'
          : 'pointer-events-auto cursor-ns-resize',
        side === 'left' ? 'rounded-s-[3px]' : 'rounded-e-[3px]'
      )}
      data-book-stack={side}
      style={{
        ...(side === 'left' ? { right: '100%' } : { left: '100%' }),
        width,
      }}
      onPointerDown={(event) => {
        if (disabled || event.button !== 0) return;
        event.preventDefault();
        const { pointerId } = event;
        const target = event.currentTarget;

        target.setPointerCapture(pointerId);
        const startY = event.clientY;

        setDelta(0);
        const move = (moveEvent: PointerEvent) => {
          if (moveEvent.pointerId !== pointerId) return;
          setDelta(clampDelta(Math.round((moveEvent.clientY - startY) / 3)));
        };
        const cleanup = () => {
          target.removeEventListener('pointermove', move);
          target.removeEventListener('pointerup', up);
          target.removeEventListener('pointercancel', cancel);
          target.removeEventListener('lostpointercapture', cancel);
          setDelta(null);
        };
        const cancel = (cancelEvent: PointerEvent) => {
          if (cancelEvent.pointerId !== pointerId) return;
          cleanup();
        };
        const up = (upEvent: PointerEvent) => {
          if (upEvent.pointerId !== pointerId) return;
          const amount = clampDelta(Math.round((upEvent.clientY - startY) / 3));

          cleanup();
          if (amount !== 0) onScrub(amount);
        };

        target.addEventListener('pointermove', move);
        target.addEventListener('pointerup', up);
        target.addEventListener('pointercancel', cancel);
        target.addEventListener('lostpointercapture', cancel);
      }}
    >
      {Array.from({ length: visibleLayers }, (_, idx) => (
        <span
          className={cn(
            'h-full flex-1 bg-(--book-paper)',
            side === 'left'
              ? 'border-s border-(--book-edge)'
              : 'border-e border-(--book-edge)'
          )}
          key={idx}
        />
      ))}
      {delta !== null && delta !== 0 && (
        <span className="absolute top-1/2 left-1/2 -translate-1/2 rounded-full bg-foreground px-2 py-0.5 font-sans text-[11px] whitespace-nowrap text-background tabular-nums">
          {`${delta > 0 ? '+' : ''}${delta} pp.`}
        </span>
      )}
    </div>
  );
}

export function ForeEdgeScrubber({
  activePage,
  chapters,
  chapterPageIndices,
  dark = false,
  describePage,
  onCommit,
  onStep,
  pageCount,
}: {
  activePage: number;
  chapterPageIndices: readonly number[];
  chapters: readonly BookChapterMeta[];
  dark?: boolean;
  describePage: (pageIndex: number) => { text: string; title: string };
  onCommit: (pageIndex: number) => void;
  onStep: (direction: BookFlipDirection) => void;
  pageCount: number;
}) {
  const [scrub, setScrub] = React.useState<{
    page: number;
    percent: number;
  } | null>(null);
  const ticks = buildScrubberChapterTicks(
    chapters,
    chapterPageIndices,
    pageCount
  );
  const thumb = pageCount > 1 ? (activePage / (pageCount - 1)) * 100 : 0;
  const preview = scrub ? describePage(scrub.page) : null;

  const read = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const inset = Math.min(8, rect.width * 0.02);
    const trackSpan = Math.max(1, rect.width - inset * 2);
    const ratio = clamp01((event.clientX - (rect.left + inset)) / trackSpan);

    return {
      page: resolveScrubberPageIndex(ratio, pageCount),
      percent: ratio * 100,
    };
  };

  return (
    <div
      className={cn(
        'relative mx-auto w-full max-w-[920px] px-4 pt-1 pb-3 print:hidden',
        scrub ? 'z-30' : 'z-10'
      )}
    >
      <div
        aria-label="Scrub through the book"
        aria-valuemax={pageCount}
        aria-valuemin={1}
        aria-valuenow={activePage + 1}
        className={cn(
          'group relative h-7 cursor-ew-resize touch-none rounded-[3px] bg-(--book-paper) bg-[repeating-linear-gradient(90deg,var(--book-edge)_0_1px,transparent_1px_3px)] focus-visible:ring-2 focus-visible:ring-(--book-accent) focus-visible:outline-none sm:h-6',
          dark
            ? 'shadow-[inset_0_1px_2px_rgb(0_0_0/0.45),0_1px_0_rgb(255_255_255/0.06)]'
            : 'shadow-[inset_0_1px_2px_rgb(0_0_0/0.12),0_1px_0_rgb(255_255_255/0.5)]'
        )}
        role="slider"
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.key === 'ArrowRight') {
            event.preventDefault();
            onStep('next');
          } else if (event.key === 'ArrowLeft') {
            event.preventDefault();
            onStep('prev');
          } else if (event.key === 'Home') {
            event.preventDefault();
            onCommit(0);
          } else if (event.key === 'End') {
            event.preventDefault();
            onCommit(pageCount - 1);
          }
        }}
        onLostPointerCapture={() => setScrub(null)}
        onMouseDown={(event) => event.preventDefault()}
        onPointerCancel={() => setScrub(null)}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          setScrub(read(event));
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            setScrub(read(event));
          }
        }}
        onPointerUp={(event) => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
          const next = read(event);

          setScrub(null);
          onCommit(next.page);
        }}
      >
        <div
          className={cn(
            'absolute inset-y-0 left-0 rounded-s-[3px] bg-linear-to-r',
            dark
              ? 'from-white/[0.05] to-white/[0.12]'
              : 'from-black/[0.04] to-black/[0.09]'
          )}
          style={{ width: `${thumb}%` }}
        />
        {ticks.map((tick) => (
          <span
            className="absolute top-0 h-2 w-px bg-(--book-accent)/70"
            key={tick.chapterNumber}
            style={{ left: `${tick.percent}%` }}
          />
        ))}
        <span
          className={cn(
            'pointer-events-none absolute -top-1.5 -bottom-1.5 flex w-6 -translate-x-1/2 items-center justify-center',
            !scrub && 'transition-[left] duration-150'
          )}
          style={{ left: `${scrub ? scrub.percent : thumb}%` }}
        >
          <span className="h-full w-1 rounded-full bg-(--book-accent) shadow-[0_0_0_2px_var(--book-paper)]" />
        </span>
      </div>
      {scrub && preview && (
        <div
          className={cn(
            'pointer-events-none absolute bottom-full mb-2 w-64 -translate-x-1/2 rounded-lg border bg-popover px-3 py-2 text-popover-foreground shadow-lg',
            dark && 'dark'
          )}
          style={{
            left: `clamp(8rem, ${scrub.percent}%, calc(100% - 8rem))`,
          }}
        >
          <p className="truncate text-xs font-medium text-muted-foreground tabular-nums">
            {`${preview.title} · Page ${scrub.page + 1} of ${pageCount}`}
          </p>
          <p className="mt-1 line-clamp-2 h-[35px] overflow-hidden font-serif text-[12.5px] leading-[17.5px]">
            {preview.text}
          </p>
        </div>
      )}
    </div>
  );
}

export type FindMatch = {
  blockIndex: number;
  endOffset: number;
  offset: number;
  snippet: [string, string, string];
};

export function findBookMatches(
  editor: PlateEditor,
  value: ReturnType<typeof valueOf>,
  query: string,
  limit = 60
): { matches: FindMatch[]; needleLength: number; total: number } {
  const needle = query.trim().toLowerCase();

  if (needle.length < 2) return { matches: [], needleLength: 0, total: 0 };
  const matches: FindMatch[] = [];
  let total = 0;

  valueChildren(value).forEach((node, blockIndex) => {
    if (!isElementNode(node)) return;

    const visibleText = nodeText(node);
    const lower = visibleText.toLowerCase();
    let visOffset = lower.indexOf(needle);

    while (visOffset >= 0) {
      total += 1;
      if (matches.length < limit) {
        matches.push({
          blockIndex,
          endOffset: visOffset + needle.length,
          offset: visOffset,
          snippet: [
            visibleText.slice(Math.max(0, visOffset - 48), visOffset),
            visibleText.slice(visOffset, visOffset + needle.length),
            visibleText.slice(
              visOffset + needle.length,
              visOffset + needle.length + 64
            ),
          ],
        });
      }
      visOffset = lower.indexOf(needle, visOffset + needle.length);
    }
  });

  return { matches, needleLength: needle.length, total };
}

export function FindResults({
  onPick,
  query,
  slices,
}: {
  onPick: (match: FindMatch) => void;
  query: string;
  slices: readonly BookPageSlice[];
}) {
  const selector = React.useCallback(
    (current: PlateEditor) => findBookMatches(current, valueOf(current), query),
    [query]
  );
  const { matches, needleLength, total } = useEditorSelector(selector, {
    dependsOn: 'document',
  });

  if (needleLength < 2) {
    return (
      <p className="px-3 py-6 text-center text-xs text-muted-foreground">
        Search all 61 chapters of the live document.
      </p>
    );
  }

  return (
    <div>
      <p className="border-b px-3 py-1.5 text-xs text-muted-foreground tabular-nums">
        {total === 0
          ? 'No matches'
          : `${total.toLocaleString('en-US')} matches${total > matches.length ? ` · first ${matches.length}` : ''}`}
      </p>
      <div className="max-h-80 overflow-y-auto p-1">
        {matches.map((match) => {
          const page = findPageIndexForBlock(slices, match.blockIndex);
          const title = slices[page]?.chapterTitle ?? 'Chapter I';

          return (
            <button
              className="block w-full rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
              key={`${match.blockIndex}:${match.offset}`}
              type="button"
              onClick={() => onPick(match)}
            >
              <span className="block text-xs text-muted-foreground tabular-nums">
                {`${title} · p. ${page + 1}`}
              </span>
              <span className="line-clamp-2 font-serif text-[12.5px] leading-snug">
                {match.snippet[0]}
                <mark className="rounded-xs bg-amber-200/80 px-px text-foreground dark:bg-amber-400/40">
                  {match.snippet[1]}
                </mark>
                {match.snippet[2]}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Where the pages start in the frame, and how much smaller than the document they are drawn. */
export function readScrollMetrics(
  frame: HTMLElement,
  editable: HTMLElement | null
): Readonly<{ fitZoom: number; offset: number }> {
  const desk = editable?.closest<HTMLElement>('[data-page-desk]');

  if (!desk?.offsetWidth) return { fitZoom: 1, offset: 0 };
  const { top, width } = desk.getBoundingClientRect();

  return {
    fitZoom: width / desk.offsetWidth || 1,
    offset: top - frame.getBoundingClientRect().top + frame.scrollTop,
  };
}
