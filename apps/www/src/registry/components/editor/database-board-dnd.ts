'use client';

import type { DatabaseRow } from 'platejs/database';
import {
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  startTransition,
  useEffect,
  useRef,
  useState,
} from 'react';

import { resolveOverlayPortalContainer } from '@/registry/components/editor/toolbar-overlay';

const DRAG_DISTANCE = 4;
const TOUCH_HOLD_MS = 220;
const TOUCH_HOLD_SLOP = 8;
const COLUMN_HIT_SLOP = 6;
const BOARD_VERTICAL_SLOP_TOP = 40;
const BOARD_VERTICAL_SLOP_BOTTOM = 80;
const AUTO_SCROLL_EDGE = 24;
const AUTO_SCROLL_MAX_SPEED = 8;

export type BoardDropTarget = {
  columnKey: string;
  index: number;
};

export type BoardColumnMetrics = {
  cardRects: ReadonlyArray<{
    rect: { height: number; top: number };
    rowId: string;
  }>;
  key: string;
  rect: { bottom: number; left: number; right: number; top: number };
};

export function resolveBoardDropTarget({
  canReorder,
  columns,
  dragRowId,
  point,
  sourceColumnKey,
}: {
  canReorder: boolean;
  columns: readonly BoardColumnMetrics[];
  dragRowId: string;
  point: { x: number; y: number };
  sourceColumnKey: string;
}): BoardDropTarget | null {
  if (columns.length === 0) return null;

  let minTop = Number.POSITIVE_INFINITY;
  let maxBottom = Number.NEGATIVE_INFINITY;

  for (const column of columns) {
    if (column.rect.top < minTop) minTop = column.rect.top;
    if (column.rect.bottom > maxBottom) maxBottom = column.rect.bottom;
  }

  if (
    point.y < minTop - BOARD_VERTICAL_SLOP_TOP ||
    point.y > maxBottom + BOARD_VERTICAL_SLOP_BOTTOM
  ) {
    return null;
  }

  let matched: BoardColumnMetrics | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const column of columns) {
    if (
      point.x < column.rect.left - COLUMN_HIT_SLOP ||
      point.x > column.rect.right + COLUMN_HIT_SLOP
    ) {
      continue;
    }

    const center = (column.rect.left + column.rect.right) / 2;
    const distance = Math.abs(point.x - center);

    if (distance < bestDistance) {
      bestDistance = distance;
      matched = column;
    }
  }

  if (!matched) return null;

  if (!canReorder) {
    if (matched.key === sourceColumnKey) return null;

    return { columnKey: matched.key, index: matched.cardRects.length };
  }

  let index = matched.cardRects.length;

  for (let i = 0; i < matched.cardRects.length; i += 1) {
    const { rect } = matched.cardRects[i];

    if (point.y < rect.top + rect.height / 2) {
      index = i;
      break;
    }
  }

  if (matched.key === sourceColumnKey) {
    const sourceIndex = matched.cardRects.findIndex(
      (card) => card.rowId === dragRowId
    );

    if (
      sourceIndex !== -1 &&
      (index === sourceIndex || index === sourceIndex + 1)
    ) {
      return null;
    }
  }

  return { columnKey: matched.key, index };
}

export function resolveBoardAfterRowId(
  allRows: readonly DatabaseRow[],
  targetColumnRows: readonly DatabaseRow[],
  rowId: string,
  targetIndex: number
): { afterRowId: string | null; needsReorder: boolean } {
  if (targetColumnRows.length === 0) {
    return { afterRowId: null, needsReorder: false };
  }

  let afterRowId: string | null;

  if (targetIndex <= 0) {
    const firstTarget = targetColumnRows[0];
    const remaining = allRows.filter((row) => row.id !== rowId);
    const firstIndex = remaining.findIndex((row) => row.id === firstTarget.id);

    afterRowId = firstIndex > 0 ? remaining[firstIndex - 1].id : null;
  } else {
    const beforeCard =
      targetColumnRows[Math.min(targetIndex, targetColumnRows.length) - 1];

    afterRowId = beforeCard.id;
  }

  const currentIndex = allRows.findIndex((row) => row.id === rowId);
  const currentPrevId = currentIndex > 0 ? allRows[currentIndex - 1].id : null;

  return {
    afterRowId,
    needsReorder: currentPrevId !== afterRowId && rowId !== afterRowId,
  };
}

function measureBoardColumns(container: HTMLElement): BoardColumnMetrics[] {
  const sections = [
    ...container.querySelectorAll<HTMLElement>('[data-board-column]'),
  ];
  const columns: BoardColumnMetrics[] = [];

  for (const section of sections) {
    const rect = section.getBoundingClientRect();

    if (rect.width === 0 && rect.height === 0) continue;

    const cardRects = [
      ...section.querySelectorAll<HTMLElement>('[data-board-card]'),
    ].map((card) => {
      const cardRect = card.getBoundingClientRect();

      return {
        rect: { height: cardRect.height, top: cardRect.top },
        rowId: card.dataset.rowId ?? '',
      };
    });

    columns.push({
      cardRects,
      key: section.dataset.boardColumn ?? '',
      rect: {
        bottom: rect.bottom,
        left: rect.left,
        right: rect.right,
        top: rect.top,
      },
    });
  }

  return columns;
}

type ActiveDrag = {
  offsetX: number;
  offsetY: number;
  portalContainer: DocumentFragment | Element | null;
  rowId: string;
  sourceColumnKey: string;
  target: BoardDropTarget | null;
  width: number;
  x: number;
  y: number;
};

export function useCardDrag(
  root: RefObject<HTMLElement | null>,
  canReorder: boolean,
  onDrop: (
    rowId: string,
    sourceColumnKey: string,
    target: BoardDropTarget
  ) => void
) {
  const [drag, setDrag] = useState<ActiveDrag | null>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const active = useRef<AbortController | null>(null);
  const canReorderRef = useRef(canReorder);
  const onDropRef = useRef(onDrop);

  useEffect(() => {
    canReorderRef.current = canReorder;
  }, [canReorder]);

  useEffect(() => {
    onDropRef.current = onDrop;
  }, [onDrop]);

  useEffect(() => () => active.current?.abort(), []);

  const start = (
    event: ReactPointerEvent<HTMLElement>,
    rowId: string,
    sourceColumnKey: string
  ) => {
    const isTouch = event.pointerType === 'touch';

    if (
      (!isTouch && event.button !== 0) ||
      !event.isPrimary ||
      active.current ||
      (event.target as Element).closest(
        'a[href], input, textarea, [data-no-drag], [data-editing]'
      )
    ) {
      return;
    }

    const cardRect = event.currentTarget.getBoundingClientRect();

    if (!isTouch) {
      event.preventDefault();
    }

    const controller = new AbortController();
    const { signal } = controller;
    const { pointerId } = event;
    const origin = { x: event.clientX, y: event.clientY };
    const offsetX = origin.x - cardRect.left;
    const offsetY = origin.y - cardRect.top;
    const { width } = cardRect;
    const ownerDoc = event.currentTarget.ownerDocument;
    const portalContainer =
      resolveOverlayPortalContainer(root.current) ?? ownerDoc.body;

    let point = origin;
    let moved = false;
    let target: BoardDropTarget | null = null;
    let scrollFrame = 0;
    let holdTimer: ReturnType<typeof setTimeout> | null = null;
    let prevCursor = '';
    let prevTouchAction = '';
    let cursorApplied = false;
    let touchActionApplied = false;

    active.current = controller;

    const clearHoldTimer = () => {
      if (!holdTimer) return;

      clearTimeout(holdTimer);
      holdTimer = null;
    };

    const restoreCursor = () => {
      if (cursorApplied) {
        ownerDoc.documentElement.style.cursor = prevCursor;
        cursorApplied = false;
      }
      if (touchActionApplied) {
        ownerDoc.documentElement.style.touchAction = prevTouchAction;
        touchActionApplied = false;
      }
    };

    const stopScroll = () => {
      if (!scrollFrame) return;

      cancelAnimationFrame(scrollFrame);
      scrollFrame = 0;
    };

    signal.addEventListener(
      'abort',
      () => {
        clearHoldTimer();
        stopScroll();
        restoreCursor();
      },
      { once: true }
    );

    const positionPreview = () => {
      const node = previewRef.current;

      if (!node) return;

      node.style.transform = `translate3d(${point.x - offsetX}px, ${point.y - offsetY}px, 0)`;
    };

    const aim = () => {
      const container = root.current;
      const next = container
        ? resolveBoardDropTarget({
            canReorder: canReorderRef.current,
            columns: measureBoardColumns(container),
            dragRowId: rowId,
            point,
            sourceColumnKey,
          })
        : null;

      if (
        next?.columnKey !== target?.columnKey ||
        next?.index !== target?.index
      ) {
        target = next;
        setDrag((current) =>
          current ? { ...current, target, x: point.x, y: point.y } : current
        );
      }
    };

    const tickAutoScroll = () => {
      scrollFrame = 0;

      const container = root.current;

      if (
        !moved ||
        !container ||
        container.scrollWidth <= container.clientWidth
      ) {
        return;
      }

      const rect = container.getBoundingClientRect();

      if (point.y < rect.top || point.y > rect.bottom) return;

      let delta = 0;

      if (point.x < rect.left + AUTO_SCROLL_EDGE && container.scrollLeft > 0) {
        const ratio = Math.min(
          1,
          (rect.left + AUTO_SCROLL_EDGE - point.x) / AUTO_SCROLL_EDGE
        );

        delta = -Math.ceil(ratio * AUTO_SCROLL_MAX_SPEED);
      } else if (
        point.x > rect.right - AUTO_SCROLL_EDGE &&
        container.scrollLeft + container.clientWidth < container.scrollWidth
      ) {
        const ratio = Math.min(
          1,
          (point.x - (rect.right - AUTO_SCROLL_EDGE)) / AUTO_SCROLL_EDGE
        );

        delta = Math.ceil(ratio * AUTO_SCROLL_MAX_SPEED);
      }

      if (delta !== 0) {
        container.scrollLeft += delta;
        aim();
        scrollFrame = requestAnimationFrame(tickAutoScroll);
      }
    };

    const engageDrag = () => {
      if (moved || signal.aborted) return;

      clearHoldTimer();
      moved = true;
      if (
        ownerDoc.activeElement instanceof HTMLElement &&
        root.current?.contains(ownerDoc.activeElement)
      ) {
        ownerDoc.activeElement.blur();
      }
      if (isTouch) {
        prevTouchAction = ownerDoc.documentElement.style.touchAction;
        ownerDoc.documentElement.style.touchAction = 'none';
        touchActionApplied = true;
      } else {
        prevCursor = ownerDoc.documentElement.style.cursor;
        ownerDoc.documentElement.style.cursor = 'grabbing';
        cursorApplied = true;
      }

      const container = root.current;

      target = container
        ? resolveBoardDropTarget({
            canReorder: canReorderRef.current,
            columns: measureBoardColumns(container),
            dragRowId: rowId,
            point,
            sourceColumnKey,
          })
        : null;

      startTransition(() => {
        setDrag({
          offsetX,
          offsetY,
          portalContainer,
          rowId,
          sourceColumnKey,
          target,
          width,
          x: point.x,
          y: point.y,
        });
      });
      if (!scrollFrame) scrollFrame = requestAnimationFrame(tickAutoScroll);
    };

    const stop = (drop: boolean) => {
      const finalTarget = target;
      const didMove = moved;

      controller.abort();
      active.current = null;
      setDrag(null);

      if (!(drop && didMove)) return;

      const swallow = (click: MouseEvent) => {
        click.preventDefault();
        click.stopPropagation();
      };

      window.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => {
        window.removeEventListener('click', swallow, { capture: true });
      }, 0);

      if (finalTarget !== null) {
        onDropRef.current(rowId, sourceColumnKey, finalTarget);
      }
    };

    if (isTouch) {
      holdTimer = setTimeout(engageDrag, TOUCH_HOLD_MS);
      window.addEventListener(
        'touchmove',
        (touchEvent) => {
          if (moved && touchEvent.cancelable) {
            touchEvent.preventDefault();
          }
        },
        { passive: false, signal }
      );
    }

    window.addEventListener(
      'pointermove',
      (next) => {
        if (next.pointerId !== pointerId) return;

        point = { x: next.clientX, y: next.clientY };

        if (moved) {
          positionPreview();
          aim();
          if (!scrollFrame) scrollFrame = requestAnimationFrame(tickAutoScroll);
        } else if (isTouch) {
          if (
            Math.hypot(point.x - origin.x, point.y - origin.y) >=
            TOUCH_HOLD_SLOP
          ) {
            // Finger moved before hold completed — yield cleanly to native scroll.
            stop(false);
          }
        } else if (
          Math.hypot(point.x - origin.x, point.y - origin.y) >= DRAG_DISTANCE
        ) {
          engageDrag();
        }
      },
      { signal }
    );
    window.addEventListener(
      'pointerup',
      (next) => next.pointerId === pointerId && stop(true),
      { signal }
    );
    window.addEventListener(
      'pointercancel',
      (next) => next.pointerId === pointerId && stop(false),
      { signal }
    );
    window.addEventListener(
      'keydown',
      (key) => key.key === 'Escape' && stop(false),
      { signal }
    );
    window.addEventListener('scroll', () => moved && aim(), {
      capture: true,
      signal,
    });
  };

  return { drag, previewRef, start };
}
