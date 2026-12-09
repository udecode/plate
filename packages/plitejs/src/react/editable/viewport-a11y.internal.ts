import type { AnyEditor } from '../../interfaces/editor';
import type { GridCellCoord } from '../../layout/grid-window-map';
import {
  announceToEditorLiveRegion,
  canDeliverViewportJump,
} from '../components/editor-announcement-live-region';

/** 0-based visible-range transition reported when a virtualized 1D viewport jumps discontinuously. */
export type VirtualizedViewportJumpEvent = Readonly<{
  endIndex: number;
  previousEndIndex: number;
  previousStartIndex: number;
  reason: 'jump' | 'scroll';
  startIndex: number;
  targetIndex?: number;
  totalCount: number;
}>;

/** 0-based visible-window transition reported when a virtualized 2D grid jumps discontinuously. */
export type GridViewportJumpEvent = Readonly<{
  colEnd: number;
  colStart: number;
  previousColEnd: number;
  previousColStart: number;
  previousRowEnd: number;
  previousRowStart: number;
  reason: 'jump' | 'scroll';
  rowEnd: number;
  rowStart: number;
  targetCell?: GridCellCoord;
  totalCols: number;
  totalRows: number;
}>;

type ViewportJumpReason = 'jump' | 'scroll';

export type Range1D = Readonly<{
  endIndex: number;
  startIndex: number;
  totalCount: number;
}>;

export type Range2D = Readonly<{
  colEnd: number;
  colStart: number;
  rowEnd: number;
  rowStart: number;
  totalCols: number;
  totalRows: number;
}>;

export type ViewportJumpTimerScheduler = Readonly<{
  clear: (handle: unknown) => void;
  delayMs: number;
  schedule: (callback: () => void, delayMs: number) => unknown;
}>;

const DEFAULT_VIEWPORT_JUMP_COALESCE_MS = 150;

const defaultScheduler: ViewportJumpTimerScheduler = {
  clear: (handle) => {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
  delayMs: DEFAULT_VIEWPORT_JUMP_COALESCE_MS,
  schedule: (callback, delayMs) => setTimeout(callback, delayMs),
};

const isRange1DDiscontinuous = (
  prevStart: number,
  prevEnd: number,
  nextStart: number,
  nextEnd: number
): boolean => nextStart > prevEnd + 1 || nextEnd < prevStart - 1;

const isRange2DDiscontinuous = (prev: Range2D, next: Range2D): boolean => {
  const rowValid = prev.rowEnd >= prev.rowStart && next.rowEnd >= next.rowStart;
  const colValid = prev.colEnd >= prev.colStart && next.colEnd >= next.colStart;

  return (
    (rowValid &&
      isRange1DDiscontinuous(
        prev.rowStart,
        prev.rowEnd,
        next.rowStart,
        next.rowEnd
      )) ||
    (colValid &&
      isRange1DDiscontinuous(
        prev.colStart,
        prev.colEnd,
        next.colStart,
        next.colEnd
      ))
  );
};

export type ViewportJumpController<TRange, TTarget, TEvent> = Readonly<{
  dispose: () => void;
  noteExplicitJump: (target: TTarget) => void;
  recordRange: (
    next: TRange | null,
    context: Readonly<{
      editor?: AnyEditor | null;
      enabled: boolean;
      formatter?: (event: TEvent) => string | null;
      scrollElements?: ReadonlyArray<HTMLElement | null | undefined>;
      sourceElement?: HTMLElement | null;
    }>
  ) => void;
  reset: () => void;
}>;

const createViewportJumpController = <TRange, TTarget, TEvent>(
  config: Readonly<{
    buildEvent: (
      origin: TRange,
      next: TRange,
      reason: ViewportJumpReason,
      target: TTarget | undefined
    ) => TEvent;
    containsTarget: (range: TRange, target: TTarget) => boolean;
    isDiscontinuous: (prev: TRange, next: TRange) => boolean;
    isValidRange: (range: TRange) => boolean;
    scheduler?: ViewportJumpTimerScheduler;
    targetOutsideDiscontinuous: (origin: TRange, target: TTarget) => boolean;
  }>
): ViewportJumpController<TRange, TTarget, TEvent> => {
  const scheduler = config.scheduler ?? defaultScheduler;
  let baseline: TRange | null = null;
  let pendingOrigin: TRange | null = null;
  let pendingDestination: TRange | null = null;
  let pendingReason: ViewportJumpReason = 'scroll';
  let pendingTarget: TTarget | undefined;
  let explicitTarget: TTarget | undefined;
  let hasExplicitTarget = false;
  let timerHandle: unknown = null;
  let latestDelivery: Readonly<{
    editor: AnyEditor | null;
    formatter?: (event: TEvent) => string | null;
    scrollElements: ReadonlyArray<HTMLElement | null | undefined>;
    sourceElement: HTMLElement | null;
  }> = {
    editor: null,
    scrollElements: [],
    sourceElement: null,
  };

  const clearTimer = () => {
    if (timerHandle !== null) {
      scheduler.clear(timerHandle);
      timerHandle = null;
    }
  };

  const cancelPending = () => {
    clearTimer();
    pendingOrigin = null;
    pendingDestination = null;
    pendingReason = 'scroll';
    pendingTarget = undefined;
  };

  const flush = () => {
    timerHandle = null;
    const origin = pendingOrigin;
    const destination = pendingDestination;
    const reason = pendingReason;
    const target = pendingTarget;

    pendingOrigin = null;
    pendingDestination = null;
    pendingReason = 'scroll';
    pendingTarget = undefined;

    if (!origin || !destination) return;
    baseline = destination;

    const { editor, formatter, scrollElements, sourceElement } = latestDelivery;

    if (!formatter) return;
    if (
      !canDeliverViewportJump({
        reason,
        scrollElements,
        sourceElement,
      })
    ) {
      return;
    }

    const event = config.buildEvent(origin, destination, reason, target);
    const message = formatter(event);

    if (typeof message === 'string' && message.trim().length > 0 && editor) {
      announceToEditorLiveRegion(editor, message, sourceElement);
    }
  };

  const armTimer = () => {
    clearTimer();
    timerHandle = scheduler.schedule(flush, scheduler.delayMs);
  };

  return {
    dispose: () => {
      cancelPending();
      hasExplicitTarget = false;
      explicitTarget = undefined;
    },
    noteExplicitJump: (target) => {
      explicitTarget = target;
      hasExplicitTarget = true;
    },
    recordRange: (next, context) => {
      latestDelivery = {
        editor: context.editor ?? null,
        formatter: context.formatter,
        scrollElements: context.scrollElements ?? [],
        sourceElement: context.sourceElement ?? null,
      };

      if (!context.enabled || !next || !config.isValidRange(next)) {
        cancelPending();
        baseline = null;
        hasExplicitTarget = false;
        explicitTarget = undefined;
        return;
      }

      if (!baseline) {
        baseline = next;
        if (
          hasExplicitTarget &&
          config.containsTarget(next, explicitTarget as TTarget)
        ) {
          hasExplicitTarget = false;
          explicitTarget = undefined;
        }
        return;
      }

      const referenceOrigin = pendingOrigin ?? baseline;
      let matchedExplicitTarget: TTarget | undefined;
      let triggeredByExplicitJump = false;

      if (
        hasExplicitTarget &&
        config.containsTarget(next, explicitTarget as TTarget)
      ) {
        const candidate = explicitTarget as TTarget;

        hasExplicitTarget = false;
        explicitTarget = undefined;
        if (
          config.isDiscontinuous(referenceOrigin, next) ||
          config.targetOutsideDiscontinuous(referenceOrigin, candidate)
        ) {
          matchedExplicitTarget = candidate;
          triggeredByExplicitJump = true;
        }
      }

      const discontinuous = config.isDiscontinuous(referenceOrigin, next);

      if (!discontinuous && !triggeredByExplicitJump) {
        cancelPending();
        baseline = next;
        return;
      }

      if (!context.formatter) {
        cancelPending();
        baseline = next;
        return;
      }

      if (!pendingOrigin) {
        pendingOrigin = baseline;
      }
      pendingDestination = next;
      if (triggeredByExplicitJump) {
        pendingReason = 'jump';
        pendingTarget = matchedExplicitTarget;
      } else if (pendingReason !== 'jump') {
        pendingReason = 'scroll';
      }
      baseline = next;
      armTimer();
    },
    reset: () => {
      cancelPending();
      baseline = null;
      hasExplicitTarget = false;
      explicitTarget = undefined;
    },
  };
};

export const createBlockViewportJumpController = (
  scheduler?: ViewportJumpTimerScheduler
): ViewportJumpController<Range1D, number, VirtualizedViewportJumpEvent> =>
  createViewportJumpController<Range1D, number, VirtualizedViewportJumpEvent>({
    buildEvent: (origin, next, reason, targetIndex) =>
      Object.freeze({
        endIndex: next.endIndex,
        previousEndIndex: origin.endIndex,
        previousStartIndex: origin.startIndex,
        reason,
        startIndex: next.startIndex,
        ...(targetIndex !== undefined ? { targetIndex } : {}),
        totalCount: next.totalCount,
      }),
    containsTarget: (range, targetIndex) =>
      targetIndex >= range.startIndex && targetIndex <= range.endIndex,
    isDiscontinuous: (prev, next) =>
      isRange1DDiscontinuous(
        prev.startIndex,
        prev.endIndex,
        next.startIndex,
        next.endIndex
      ),
    isValidRange: (range) =>
      range.totalCount > 0 &&
      range.startIndex >= 0 &&
      range.endIndex >= range.startIndex,
    scheduler,
    targetOutsideDiscontinuous: (origin, targetIndex) =>
      targetIndex > origin.endIndex + 1 || targetIndex < origin.startIndex - 1,
  });

export const createGridViewportJumpController = (
  scheduler?: ViewportJumpTimerScheduler
): ViewportJumpController<Range2D, GridCellCoord, GridViewportJumpEvent> =>
  createViewportJumpController<Range2D, GridCellCoord, GridViewportJumpEvent>({
    buildEvent: (origin, next, reason, targetCell) =>
      Object.freeze({
        colEnd: next.colEnd,
        colStart: next.colStart,
        previousColEnd: origin.colEnd,
        previousColStart: origin.colStart,
        previousRowEnd: origin.rowEnd,
        previousRowStart: origin.rowStart,
        reason,
        rowEnd: next.rowEnd,
        rowStart: next.rowStart,
        ...(targetCell !== undefined ? { targetCell } : {}),
        totalCols: next.totalCols,
        totalRows: next.totalRows,
      }),
    containsTarget: (range, target) => {
      const rowOk =
        range.rowEnd < range.rowStart ||
        (target.row >= range.rowStart && target.row <= range.rowEnd);
      const colOk =
        range.colEnd < range.colStart ||
        (target.col >= range.colStart && target.col <= range.colEnd);

      return rowOk && colOk;
    },
    isDiscontinuous: isRange2DDiscontinuous,
    isValidRange: (range) =>
      range.totalRows > 0 &&
      range.totalCols > 0 &&
      (range.rowEnd >= range.rowStart || range.colEnd >= range.colStart),
    scheduler,
    targetOutsideDiscontinuous: (origin, target) => {
      const rowDiscontinuous =
        origin.rowEnd >= origin.rowStart &&
        (target.row > origin.rowEnd + 1 || target.row < origin.rowStart - 1);
      const colDiscontinuous =
        origin.colEnd >= origin.colStart &&
        (target.col > origin.colEnd + 1 || target.col < origin.colStart - 1);

      return rowDiscontinuous || colDiscontinuous;
    },
  });
