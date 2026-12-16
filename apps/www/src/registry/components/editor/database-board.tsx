'use client';

import {
  type BoardProperty,
  type DatabaseEdit,
  type DatabaseRow,
  type DatabaseSnapshot,
  type DatabaseView,
  groupRows,
  type OptionColor,
} from 'platejs/database';
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

import { cn } from '@/lib/utils';
import { observeResize } from '@/registry/lib/resize-observer';

import {
  resolveBoardAfterRowId,
  resolveBoardDropTarget,
  useCardDrag,
} from './database-board-dnd';
import { CellText, CommitInput, isCellEmpty, OptionTag } from './database-cell';
import {
  type AddRow,
  EmptyRows,
  MOBILE_BLEED_CLASS,
  NewRowButton,
  useHorizontalScrollFade,
  usePendingTitleEdit,
} from './database-views';

export { resolveBoardAfterRowId, resolveBoardDropTarget };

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
const JUST_DROPPED_MS = 500;

function useDesktopRightBleed(hostRef: RefObject<HTMLDivElement | null>) {
  const [rightBleed, setRightBleed] = useState(0);

  useEffect(() => {
    const host = hostRef.current;
    const editorRoot = host?.closest<HTMLElement>(
      '[data-editor-root]:not([data-editor-node="element"]):not([data-editor-node="text"])'
    );

    if (!host || !editorRoot) return undefined;

    const update = () => {
      const style = window.getComputedStyle(editorRoot);

      if (style.direction === 'rtl') {
        setRightBleed(0);

        return;
      }

      const paddingRight = Number.parseFloat(style.paddingRight) || 0;
      const editorRect = editorRoot.getBoundingClientRect();
      const hostRect = host.getBoundingClientRect();
      const flushWithEditor =
        Math.abs(editorRect.right - paddingRight - hostRect.right) < 8;
      const next = flushWithEditor ? Math.max(0, Math.floor(paddingRight)) : 0;

      setRightBleed((current) => (current === next ? current : next));
    };

    const frame = window.requestAnimationFrame(update);
    const stopResize = observeResize([editorRoot, host], update);
    window.addEventListener('resize', update, { passive: true });

    return () => {
      window.cancelAnimationFrame(frame);
      stopResize();
      window.removeEventListener('resize', update);
    };
  }, [hostRef]);

  return rightBleed;
}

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
      data-editing={editing ? '' : undefined}
      data-row-id={row.id}
      onKeyDown={onKeyDown}
      onPointerDown={editing ? undefined : onPointerDown}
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
  const [limits, setLimits] = useState<Record<string, number>>({});
  const [pinned, setPinned] = useState<readonly string[]>([]);
  const [editingId, setEditingId] = usePendingTitleEdit(pendingNewRowId, rows);
  const [justDroppedId, setJustDroppedId] = useState<string | null>(null);
  const dropFlashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const canReorder = view.config.sorts.length === 0;
  const hiddenProperties = useMemo(
    () => new Set(view.config.hiddenProperties),
    [view.config.hiddenProperties]
  );
  const columns = useMemo(() => groupRows(rows, groupBy), [rows, groupBy]);
  const boardHostRef = useRef<HTMLDivElement>(null);
  const desktopRightBleed = useDesktopRightBleed(boardHostRef);
  const {
    attach: attachBoardScroll,
    canScrollLeft,
    canScrollRight,
    scrollElement,
    scrollRef: root,
  } = useHorizontalScrollFade<HTMLDivElement>(
    `${columns.length}:${desktopRightBleed}`
  );

  useEffect(
    () => () => {
      if (dropFlashTimer.current) clearTimeout(dropFlashTimer.current);
    },
    []
  );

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
    <div className="space-y-2" ref={boardHostRef}>
      {rows.length === 0 && hasActiveQuery && (
        <EmptyRows
          hasActiveQuery={hasActiveQuery}
          onClearQuery={onClearQuery}
        />
      )}
      <div
        className={cn('relative', MOBILE_BLEED_CLASS)}
        style={
          desktopRightBleed > 0
            ? { marginRight: -desktopRightBleed }
            : undefined
        }
      >
        <div
          className="flex items-start gap-3 overflow-x-auto pr-4 pb-2 sm:pr-6"
          data-dragging={isDragging ? '' : undefined}
          ref={attachBoardScroll}
        >
          {columns.map(({ option, rows: columnRows }, columnIndex) => {
            const key = option?.id ?? '';
            const limit = limits[key] ?? BOARD_PAGE_SIZE;
            const shown = shownByColumn.get(key) ?? [];
            const isTargetColumn = drag?.target?.columnKey === key;
            const dropIndex =
              canReorder && isTargetColumn
                ? (drag?.target?.index ?? null)
                : null;

            return (
              <section
                aria-label={option?.name ?? 'No value'}
                className={cn(
                  'flex w-64 shrink-0 flex-col gap-2 rounded-xl p-2',
                  option ? OPTION_COLUMN_CLASSES[option.color] : 'bg-muted/50',
                  !canReorder &&
                    isTargetColumn &&
                    'ring-2 ring-editor-primary/40'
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
                      'min-h-10 rounded-md px-1.5 py-1 text-left text-sm text-muted-foreground md:min-h-0 pointer-coarse:min-h-10',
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
                {edit && onAddRow && (
                  <NewRowButton
                    className={cn(
                      'gap-1 px-1.5 py-1',
                      isDragging ? 'hover:bg-transparent' : 'hover:bg-muted/80'
                    )}
                    onClick={() =>
                      onAddRow({
                        cells: { [groupBy.id]: option ? [option.id] : null },
                      })
                    }
                  />
                )}
              </section>
            );
          })}
        </div>
        {scrollElement && canScrollLeft && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-0 z-30 w-10 bg-linear-to-r from-background/90 via-background/40 to-transparent shadow-[inset_10px_0_12px_-10px_rgba(0,0,0,0.16)] sm:w-12 dark:shadow-[inset_10px_0_12px_-10px_rgba(0,0,0,0.45)]"
            data-database-scroll-fade="left"
          />
        )}
        {scrollElement && canScrollRight && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 z-30 w-10 bg-linear-to-l from-background/90 via-background/40 to-transparent shadow-[inset_-10px_0_12px_-10px_rgba(0,0,0,0.16)] sm:w-12 dark:shadow-[inset_-10px_0_12px_-10px_rgba(0,0,0,0.45)]"
            data-database-scroll-fade="right"
          />
        )}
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
