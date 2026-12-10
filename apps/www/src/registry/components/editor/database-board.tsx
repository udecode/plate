'use client';

import { PlusIcon } from 'lucide-react';
import {
  type BoardProperty,
  createDatabaseKey,
  type DatabaseEdit,
  type DatabaseRow,
  type DatabaseSnapshot,
  type DatabaseView,
  defaultRowValuesForFilters,
  groupRows,
  type OptionColor,
} from 'platejs/database';
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  startTransition,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

import { cn } from '@/lib/utils';
import { resolveOverlayPortalContainer } from '@/registry/components/editor/toolbar-overlay';

import { CellText, CommitInput, isCellEmpty, OptionTag } from './database-cell';
import type { AddRow } from './database-views';

const BOARD_PAGE_SIZE = 25;
const CARD_TYPES = new Set<string>([
  'date',
  'files',
  'multi-select',
  'number',
  'person',
  'select',
  'status',
]);
const DRAG_DISTANCE = 4;
const COLUMN_HIT_SLOP = 6;
const BOARD_VERTICAL_SLOP_TOP = 40;
const BOARD_VERTICAL_SLOP_BOTTOM = 80;
const AUTO_SCROLL_EDGE = 24;
const AUTO_SCROLL_MAX_SPEED = 8;
const JUST_DROPPED_MS = 500;

const OPTION_COLUMN_CLASSES: Record<OptionColor, string> = {
  blue: 'bg-blue-50/75 dark:bg-blue-950/30',
  brown: 'bg-amber-50/70 dark:bg-amber-950/25',
  gray: 'bg-muted/50',
  green: 'bg-green-50/75 dark:bg-green-950/30',
  orange: 'bg-orange-50/75 dark:bg-orange-950/25',
  pink: 'bg-pink-50/75 dark:bg-pink-950/25',
  purple: 'bg-purple-50/75 dark:bg-purple-950/25',
  red: 'bg-red-50/75 dark:bg-red-950/25',
  yellow: 'bg-yellow-50/75 dark:bg-yellow-950/25',
};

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

function useCardDrag(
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
    if (
      event.button !== 0 ||
      !event.isPrimary ||
      event.pointerType === 'touch' ||
      active.current ||
      (event.target as Element).closest('input, textarea, [data-no-drag]')
    ) {
      return;
    }

    const cardRect = event.currentTarget.getBoundingClientRect();

    event.preventDefault();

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
    let prevCursor = '';
    let cursorApplied = false;

    active.current = controller;

    const restoreCursor = () => {
      if (!cursorApplied) return;

      ownerDoc.documentElement.style.cursor = prevCursor;
      cursorApplied = false;
    };

    const stopScroll = () => {
      if (!scrollFrame) return;

      cancelAnimationFrame(scrollFrame);
      scrollFrame = 0;
    };

    signal.addEventListener(
      'abort',
      () => {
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

    const stop = (drop: boolean) => {
      const finalTarget = target;
      const didMove = moved;

      controller.abort();
      active.current = null;
      setDrag(null);

      if (!(drop && didMove)) return;

      const swallow = (click: MouseEvent) => click.stopPropagation();

      window.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => {
        window.removeEventListener('click', swallow, { capture: true });
      }, 0);

      if (finalTarget !== null) {
        onDropRef.current(rowId, sourceColumnKey, finalTarget);
      }
    };

    window.addEventListener(
      'pointermove',
      (next) => {
        if (next.pointerId !== pointerId) return;

        point = { x: next.clientX, y: next.clientY };

        if (moved) {
          positionPreview();
          aim();
          if (!scrollFrame) scrollFrame = requestAnimationFrame(tickAutoScroll);
        } else if (
          Math.hypot(point.x - origin.x, point.y - origin.y) >= DRAG_DISTANCE
        ) {
          moved = true;
          if (
            ownerDoc.activeElement instanceof HTMLElement &&
            root.current?.contains(ownerDoc.activeElement)
          ) {
            ownerDoc.activeElement.blur();
          }
          prevCursor = ownerDoc.documentElement.style.cursor;
          ownerDoc.documentElement.style.cursor = 'grabbing';
          cursorApplied = true;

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

function BoardCardProperties({
  groupById,
  hiddenProperties,
  people,
  properties,
  row,
}: {
  groupById: string;
  hiddenProperties: ReadonlySet<string>;
  properties: DatabaseSnapshot['properties'];
  row: DatabaseRow;
  people?: DatabaseSnapshot['people'];
}) {
  const [, ...columns] = properties;

  return (
    <>
      {columns.map((property) => {
        if (
          property.id === groupById ||
          hiddenProperties.has(property.id) ||
          !CARD_TYPES.has(property.type) ||
          isCellEmpty(property, row)
        ) {
          return null;
        }

        return (
          <div
            className="flex min-w-0 flex-wrap gap-1 text-xs"
            key={property.id}
            title={property.name}
          >
            <CellText people={people} property={property} row={row} />
          </div>
        );
      })}
    </>
  );
}

function DropLine({
  className,
  columnKey,
  index,
}: {
  className: string;
  columnKey: string;
  index: number;
}) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        'pointer-events-none absolute inset-x-0 z-50 h-[3px] rounded-full bg-editor-primary',
        className
      )}
      data-board-drop-indicator=""
      data-column={columnKey}
      data-index={index}
    />
  );
}

function BoardCard({
  boardDragging,
  dragging,
  edit,
  editing,
  groupById,
  hiddenProperties,
  justDropped,
  onDone,
  onKeyDown,
  onPointerDown,
  openPage,
  people,
  properties,
  row,
}: {
  boardDragging: boolean;
  dragging: boolean;
  edit: DatabaseEdit | null;
  editing: boolean;
  groupById: string;
  hiddenProperties: ReadonlySet<string>;
  justDropped: boolean;
  onDone: () => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  onPointerDown: ((event: ReactPointerEvent<HTMLElement>) => void) | undefined;
  openPage: (pageId: string) => void;
  properties: DatabaseSnapshot['properties'];
  row: DatabaseRow;
  people?: DatabaseSnapshot['people'];
}) {
  const cardRef = useRef<HTMLDivElement>(null);

  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Board card is focusable for keyboard navigation, F2 rename, and pointer drag across columns.
    <div
      className={cn(
        'relative flex flex-col gap-1.5 rounded-lg border border-border/80 bg-background p-2.5 text-sm shadow-xs transition-colors focus-visible:outline-none',
        !boardDragging && 'focus-visible:ring-2 focus-visible:ring-ring',
        onPointerDown && (boardDragging ? 'cursor-grabbing' : 'cursor-pointer'),
        !boardDragging && !dragging && 'hover:bg-accent/50',
        dragging && 'bg-muted/60 opacity-40 shadow-none',
        justDropped && 'border-editor-primary/40 bg-editor-primary/10'
      )}
      data-board-card=""
      data-row-id={row.id}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      ref={cardRef}
      role="group"
      tabIndex={editing ? -1 : 0}
    >
      {edit && editing ? (
        <CommitInput
          aria-label="Name"
          autoFocus
          className="font-medium"
          keepDraftOnFailure
          multiline
          onCommit={(title) => edit.write([{ rowId: row.id, title }])}
          onDone={() => {
            onDone();
            requestAnimationFrame(() => {
              if (
                document.activeElement === null ||
                document.activeElement === document.body
              ) {
                cardRef.current?.focus();
              }
            });
          }}
          placeholder="Untitled"
          value={row.title ?? ''}
        />
      ) : (
        <button
          className={cn(
            'text-left font-medium after:absolute after:inset-0 after:rounded-[inherit] disabled:cursor-default',
            !row.title && 'text-muted-foreground'
          )}
          disabled={!row.canOpen}
          onClick={() => openPage(row.id)}
          tabIndex={-1}
          type="button"
        >
          {row.icon && <span className="mr-1">{row.icon}</span>}
          {row.title || 'Untitled'}
        </button>
      )}
      <BoardCardProperties
        groupById={groupById}
        hiddenProperties={hiddenProperties}
        people={people}
        properties={properties}
        row={row}
      />
    </div>
  );
}

export function DatabaseBoard({
  database,
  edit,
  groupBy,
  hasActiveQuery,
  onAddRow,
  onClearQuery,
  onPinRows,
  openPage,
  pendingNewRowId,
  rows,
  view,
}: {
  database: DatabaseSnapshot;
  edit: DatabaseEdit | null;
  groupBy: BoardProperty;
  hasActiveQuery: boolean;
  onClearQuery: () => void;
  onPinRows: (rowIds: readonly string[]) => void;
  openPage: (pageId: string) => void;
  rows: readonly DatabaseRow[];
  view: DatabaseView;
  onAddRow?: AddRow;
  pendingNewRowId?: string | null;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [limits, setLimits] = useState<Record<string, number>>({});
  const [pinned, setPinned] = useState<readonly string[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [handledNewRowId, setHandledNewRowId] = useState<string | null>(null);
  const [justDroppedId, setJustDroppedId] = useState<string | null>(null);
  const dropFlashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const canReorder = view.config.sorts.length === 0;
  const hiddenProperties = useMemo(
    () => new Set(view.config.hiddenProperties),
    [view.config.hiddenProperties]
  );
  const columns = useMemo(() => groupRows(rows, groupBy), [rows, groupBy]);

  useEffect(
    () => () => {
      if (dropFlashTimer.current) clearTimeout(dropFlashTimer.current);
    },
    []
  );

  if (
    pendingNewRowId &&
    pendingNewRowId !== handledNewRowId &&
    rows.some((row) => row.id === pendingNewRowId)
  ) {
    setHandledNewRowId(pendingNewRowId);
    setEditingId(pendingNewRowId);
  }

  const pin = (rowId: string) => {
    setPinned((current) =>
      current.includes(rowId) ? current : [...current, rowId]
    );
    onPinRows([rowId]);
  };

  const flashDropped = (rowId: string) => {
    if (dropFlashTimer.current) clearTimeout(dropFlashTimer.current);

    setJustDroppedId(rowId);
    dropFlashTimer.current = setTimeout(() => {
      dropFlashTimer.current = null;
      setJustDroppedId(null);
    }, JUST_DROPPED_MS);
  };

  const shownByColumn = useMemo(() => {
    const map = new Map<string, readonly DatabaseRow[]>();

    for (const { option, rows: columnRows } of columns) {
      const key = option?.id ?? '';
      const limit = limits[key] ?? BOARD_PAGE_SIZE;

      map.set(key, [
        ...columnRows.slice(0, limit),
        ...columnRows.slice(limit).filter((row) => pinned.includes(row.id)),
      ]);
    }

    return map;
  }, [columns, limits, pinned]);

  const { drag, previewRef, start } = useCardDrag(
    root,
    canReorder,
    (rowId, sourceColumnKey, target) => {
      if (!edit) return;

      const targetShown = shownByColumn.get(target.columnKey) ?? [];
      const changedColumn = target.columnKey !== sourceColumnKey;

      if (changedColumn) {
        const cellChange = [
          {
            cells: {
              [groupBy.id]: target.columnKey ? [target.columnKey] : null,
            },
            rowId,
          },
        ];
        const reorder =
          canReorder && targetShown.length > 0
            ? resolveBoardAfterRowId(
                database.rows,
                targetShown,
                rowId,
                target.index
              )
            : null;
        const wrote =
          reorder?.needsReorder && edit.writeAndReorder
            ? edit.writeAndReorder(cellChange, {
                afterRowId: reorder.afterRowId,
                rowId,
              })
            : edit.write(cellChange);

        if (!wrote) return;

        pin(rowId);

        if (reorder?.needsReorder && !edit.writeAndReorder) {
          edit.reorderRows(rowId, reorder.afterRowId);
        }

        flashDropped(rowId);

        return;
      }

      if (!canReorder) return;

      const { afterRowId, needsReorder } = resolveBoardAfterRowId(
        database.rows,
        targetShown,
        rowId,
        target.index
      );

      if (needsReorder) {
        edit.reorderRows(rowId, afterRowId);
        flashDropped(rowId);
      }
    }
  );

  const draggedRow = useMemo(
    () => (drag ? (rows.find((row) => row.id === drag.rowId) ?? null) : null),
    [drag, rows]
  );

  const focusCardById = (rowId: string) => {
    requestAnimationFrame(() => {
      const target = root.current?.querySelector<HTMLElement>(
        `[data-board-card][data-row-id="${CSS.escape(rowId)}"]`
      );
      target?.focus();
    });
  };

  const handleCardKeyDown = (
    event: ReactKeyboardEvent<HTMLDivElement>,
    columnIndex: number,
    cardIndex: number,
    row: DatabaseRow,
    columnShown: readonly DatabaseRow[]
  ) => {
    if (editingId === row.id) return;

    const columnCount = columns.length;
    const isMoveModifier =
      event.shiftKey && (event.metaKey || event.ctrlKey || event.altKey);

    if (
      isMoveModifier &&
      (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
    ) {
      if (!edit) return;

      const delta = event.key === 'ArrowRight' ? 1 : -1;
      const targetColumnIndex = columnIndex + delta;

      if (targetColumnIndex < 0 || targetColumnIndex >= columnCount) return;

      event.preventDefault();
      event.stopPropagation();

      const targetColumn = columns[targetColumnIndex];
      const targetKey = targetColumn.option?.id ?? '';

      const wrote = edit.write([
        {
          cells: { [groupBy.id]: targetKey ? [targetKey] : null },
          rowId: row.id,
        },
      ]);

      if (wrote) {
        pin(row.id);
        focusCardById(row.id);
      }

      return;
    }

    if (
      isMoveModifier &&
      canReorder &&
      (event.key === 'ArrowUp' || event.key === 'ArrowDown')
    ) {
      if (!edit) return;

      const delta = event.key === 'ArrowDown' ? 1 : -1;
      const targetSlot = delta < 0 ? cardIndex - 1 : cardIndex + 2;

      if (targetSlot < 0 || targetSlot > columnShown.length) return;

      event.preventDefault();
      event.stopPropagation();

      const { afterRowId, needsReorder } = resolveBoardAfterRowId(
        database.rows,
        columnShown,
        row.id,
        targetSlot
      );

      if (needsReorder) {
        edit.reorderRows(row.id, afterRowId);
        focusCardById(row.id);
      }

      return;
    }

    if (
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      (event.key === 'ArrowDown' || event.key === 'ArrowUp')
    ) {
      const section = event.currentTarget.closest<HTMLElement>(
        '[data-board-column]'
      );
      const cards = section
        ? [...section.querySelectorAll<HTMLElement>('[data-board-card]')]
        : [];
      const nextIndex = cardIndex + (event.key === 'ArrowDown' ? 1 : -1);

      if (nextIndex >= 0 && nextIndex < cards.length) {
        event.preventDefault();
        event.stopPropagation();
        cards[nextIndex]?.focus();
      }

      return;
    }

    if (
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
    ) {
      const delta = event.key === 'ArrowRight' ? 1 : -1;
      const sections = root.current
        ? [...root.current.querySelectorAll<HTMLElement>('[data-board-column]')]
        : [];

      for (
        let nextCol = columnIndex + delta;
        nextCol >= 0 && nextCol < sections.length;
        nextCol += delta
      ) {
        const cards = [
          ...sections[nextCol].querySelectorAll<HTMLElement>(
            '[data-board-card]'
          ),
        ];

        if (cards.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          cards[Math.min(cardIndex, cards.length - 1)]?.focus();

          return;
        }
      }

      return;
    }

    if (event.key === 'Enter' && row.canOpen) {
      event.preventDefault();
      event.stopPropagation();
      openPage(row.id);

      return;
    }

    if (event.key === 'F2' && edit) {
      event.preventDefault();
      event.stopPropagation();
      setEditingId(row.id);
    }
  };

  const isDragging = drag !== null;

  return (
    <div className="space-y-2">
      {rows.length === 0 && hasActiveQuery && (
        <div className="flex items-center gap-2 rounded border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
          <span>No matching rows.</span>
          <button
            className="rounded border border-border bg-background px-2 py-0.5 text-xs text-foreground hover:bg-accent"
            onClick={onClearQuery}
            type="button"
          >
            Clear search and filters
          </button>
        </div>
      )}
      <div
        className="flex items-start gap-3 overflow-x-auto pb-2 max-sm:mr-[calc(50%-50vw)] max-sm:pr-4"
        data-dragging={isDragging ? '' : undefined}
        ref={root}
      >
        {columns.map(({ option, rows: columnRows }, columnIndex) => {
          const key = option?.id ?? '';
          const limit = limits[key] ?? BOARD_PAGE_SIZE;
          const shown = shownByColumn.get(key) ?? [];
          const isTargetColumn = drag?.target?.columnKey === key;
          const dropIndex =
            canReorder && isTargetColumn ? (drag?.target?.index ?? null) : null;

          return (
            <section
              aria-label={option?.name ?? 'No value'}
              className={cn(
                'flex w-64 shrink-0 flex-col gap-2 rounded-xl p-2',
                option ? OPTION_COLUMN_CLASSES[option.color] : 'bg-muted/50',
                !canReorder && isTargetColumn && 'ring-2 ring-editor-primary/40'
              )}
              data-board-column={key}
              key={key}
            >
              <header className="relative flex items-center gap-2 px-1 text-sm text-muted-foreground">
                {option ? (
                  <OptionTag
                    option={option}
                    status={groupBy.type === 'status'}
                  />
                ) : (
                  <span>No {groupBy.name}</span>
                )}
                <span className="tabular-nums">{columnRows.length}</span>
                {shown.length === 0 && dropIndex === 0 && (
                  <DropLine
                    className="-bottom-[5.5px]"
                    columnKey={key}
                    index={0}
                  />
                )}
              </header>
              {shown.length > 0 && (
                <div
                  className="relative flex flex-col gap-2"
                  data-board-cards=""
                >
                  {shown.map((row, cardIndex) => (
                    <div className="relative" key={row.id}>
                      {dropIndex === cardIndex && (
                        <DropLine
                          className="-top-[5.5px]"
                          columnKey={key}
                          index={cardIndex}
                        />
                      )}
                      <BoardCard
                        boardDragging={isDragging}
                        dragging={drag?.rowId === row.id}
                        edit={edit}
                        editing={row.id === editingId}
                        groupById={groupBy.id}
                        hiddenProperties={hiddenProperties}
                        justDropped={justDroppedId === row.id}
                        onDone={() => setEditingId(null)}
                        onKeyDown={(event) =>
                          handleCardKeyDown(
                            event,
                            columnIndex,
                            cardIndex,
                            row,
                            shown
                          )
                        }
                        onPointerDown={
                          edit
                            ? (event) => start(event, row.id, key)
                            : undefined
                        }
                        openPage={openPage}
                        people={database.people}
                        properties={database.properties}
                        row={row}
                      />
                      {cardIndex === shown.length - 1 &&
                        dropIndex === shown.length && (
                          <DropLine
                            className="-bottom-[5.5px]"
                            columnKey={key}
                            index={shown.length}
                          />
                        )}
                    </div>
                  ))}
                </div>
              )}
              {columnRows.length > shown.length && (
                <button
                  className={cn(
                    'rounded-md px-1.5 py-1 text-left text-sm text-muted-foreground',
                    !isDragging && 'hover:bg-muted/80'
                  )}
                  onClick={() =>
                    setLimits((current) => ({
                      ...current,
                      [key]: limit + BOARD_PAGE_SIZE,
                    }))
                  }
                  type="button"
                >
                  Show more ({columnRows.length - shown.length})
                </button>
              )}
              {edit && (
                <button
                  className={cn(
                    'flex items-center gap-1 rounded-md px-1.5 py-1 text-sm text-muted-foreground',
                    !isDragging && 'hover:bg-muted/80'
                  )}
                  onClick={() => {
                    if (onAddRow) {
                      onAddRow({
                        cells: { [groupBy.id]: option ? [option.id] : null },
                      });

                      return;
                    }

                    const rowId = createDatabaseKey();
                    const defaults = defaultRowValuesForFilters(
                      database.properties,
                      view
                    );
                    const cells = { ...defaults.cells };

                    if (option) {
                      cells[groupBy.id] = [option.id];
                    } else {
                      delete cells[groupBy.id];
                    }

                    if (
                      !edit.write([], {
                        added: [
                          {
                            cells,
                            rowId,
                            ...(defaults.title !== undefined
                              ? { title: defaults.title }
                              : {}),
                          },
                        ],
                      })
                    ) {
                      return;
                    }

                    pin(rowId);
                    setEditingId(rowId);
                  }}
                  type="button"
                >
                  <PlusIcon className="size-4" />
                  New
                </button>
              )}
            </section>
          );
        })}
      </div>
      {drag &&
        draggedRow &&
        drag.portalContainer &&
        createPortal(
          <div
            aria-hidden="true"
            className="pointer-events-none fixed top-0 [left:0] z-40 flex flex-col gap-1.5 rounded-lg border border-border/80 bg-background/65 p-2.5 text-sm opacity-75 shadow-md select-none"
            data-board-drag-preview=""
            ref={previewRef}
            style={{
              transform: `translate3d(${drag.x - drag.offsetX}px, ${drag.y - drag.offsetY}px, 0)`,
              width: drag.width,
            }}
          >
            <div
              className={cn(
                'text-left font-medium',
                !draggedRow.title && 'text-muted-foreground'
              )}
            >
              {draggedRow.icon && (
                <span className="mr-1">{draggedRow.icon}</span>
              )}
              {draggedRow.title || 'Untitled'}
            </div>
            <BoardCardProperties
              groupById={groupBy.id}
              hiddenProperties={hiddenProperties}
              people={database.people}
              properties={database.properties}
              row={draggedRow}
            />
          </div>,
          drag.portalContainer
        )}
    </div>
  );
}
