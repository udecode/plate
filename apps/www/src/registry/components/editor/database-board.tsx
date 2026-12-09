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

import { cn } from '@/lib/utils';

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

type Drag = { over: string | null; rowId: string };

function useCardDrag(
  root: RefObject<HTMLElement | null>,
  onDrop: (rowId: string, columnKey: string) => void
) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const active = useRef<AbortController | null>(null);

  useEffect(() => () => active.current?.abort(), []);

  const start = (event: ReactPointerEvent, rowId: string, source: string) => {
    if (
      event.button !== 0 ||
      !event.isPrimary ||
      event.pointerType === 'touch' ||
      active.current ||
      (event.target as Element).closest('input, [data-no-drag]')
    ) {
      return;
    }

    event.preventDefault();

    const controller = new AbortController();
    const { signal } = controller;
    const { pointerId } = event;
    const origin = { x: event.clientX, y: event.clientY };
    let point = origin;
    let moved = false;
    let over: string | null = null;

    active.current = controller;

    const aim = () => {
      const column = document
        .elementFromPoint(point.x, point.y)
        ?.closest<HTMLElement>('[data-board-column]');
      const next =
        column && root.current?.contains(column)
          ? (column.dataset.boardColumn ?? null)
          : null;

      if (next !== over) {
        over = next;
        setDrag({ over, rowId });
      }
    };

    const stop = (drop: boolean) => {
      controller.abort();
      active.current = null;
      setDrag(null);

      if (!(drop && moved)) return;

      const swallow = (click: MouseEvent) => click.stopPropagation();

      window.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => {
        window.removeEventListener('click', swallow, { capture: true });
      }, 0);

      if (over !== null && over !== source) onDrop(rowId, over);
    };

    window.addEventListener(
      'pointermove',
      (next) => {
        if (next.pointerId !== pointerId) return;

        point = { x: next.clientX, y: next.clientY };

        if (moved) {
          aim();
        } else if (
          Math.hypot(point.x - origin.x, point.y - origin.y) >= DRAG_DISTANCE
        ) {
          moved = true;
          startTransition(() => {
            setDrag({ over, rowId });
          });
          aim();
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

  return { drag, start };
}

function BoardCard({
  dragging,
  edit,
  editing,
  groupById,
  hiddenProperties,
  onDone,
  onKeyDown,
  onPointerDown,
  openPage,
  people,
  properties,
  row,
}: {
  dragging: boolean;
  edit: DatabaseEdit | null;
  editing: boolean;
  groupById: string;
  hiddenProperties: ReadonlySet<string>;
  onDone: () => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  onPointerDown: ((event: ReactPointerEvent) => void) | undefined;
  openPage: (pageId: string) => void;
  properties: DatabaseSnapshot['properties'];
  row: DatabaseRow;
  people?: DatabaseSnapshot['people'];
}) {
  const [, ...columns] = properties;
  const cardRef = useRef<HTMLDivElement>(null);

  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Board card is focusable for keyboard navigation, F2 rename, and pointer drag across columns.
    <div
      className={cn(
        'relative flex flex-col gap-1.5 rounded-md border border-border bg-background p-2.5 text-sm shadow-xs focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
        onPointerDown && 'cursor-grab',
        dragging && 'opacity-50'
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
          className="text-left font-medium after:absolute after:inset-0 after:rounded-[inherit] hover:underline disabled:no-underline"
          disabled={!row.canOpen}
          onClick={() => openPage(row.id)}
          tabIndex={-1}
          type="button"
        >
          {row.icon && <span className="mr-1">{row.icon}</span>}
          {row.title || 'Untitled'}
        </button>
      )}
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
  const hiddenProperties = useMemo(
    () => new Set(view.config.hiddenProperties),
    [view.config.hiddenProperties]
  );
  const columns = useMemo(() => groupRows(rows, groupBy), [rows, groupBy]);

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
  const { drag, start } = useCardDrag(root, (rowId, columnKey) => {
    pin(rowId);
    edit?.write([
      { cells: { [groupBy.id]: columnKey ? [columnKey] : null }, rowId },
    ]);
  });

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
    row: DatabaseRow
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
      <div className="flex gap-3 overflow-x-auto pb-2" ref={root}>
        {columns.map(({ option, rows: columnRows }, columnIndex) => {
          const key = option?.id ?? '';
          const limit = limits[key] ?? BOARD_PAGE_SIZE;
          const shown = [
            ...columnRows.slice(0, limit),
            ...columnRows.slice(limit).filter((row) => pinned.includes(row.id)),
          ];

          return (
            <section
              aria-label={option?.name ?? 'No value'}
              className={cn(
                'flex w-64 shrink-0 flex-col gap-2 rounded-md bg-muted/50 p-2',
                drag?.over === key && 'ring-2 ring-ring'
              )}
              data-board-column={key}
              key={key}
            >
              <header className="flex items-center gap-2 px-1 text-sm text-muted-foreground">
                {option ? (
                  <OptionTag
                    option={option}
                    status={groupBy.type === 'status'}
                  />
                ) : (
                  <span>No {groupBy.name}</span>
                )}
                <span className="tabular-nums">{columnRows.length}</span>
              </header>
              {shown.map((row, cardIndex) => (
                <BoardCard
                  dragging={drag?.rowId === row.id}
                  edit={edit}
                  editing={row.id === editingId}
                  groupById={groupBy.id}
                  hiddenProperties={hiddenProperties}
                  key={row.id}
                  onDone={() => setEditingId(null)}
                  onKeyDown={(event) =>
                    handleCardKeyDown(event, columnIndex, cardIndex, row)
                  }
                  onPointerDown={
                    edit ? (event) => start(event, row.id, key) : undefined
                  }
                  openPage={openPage}
                  people={database.people}
                  properties={database.properties}
                  row={row}
                />
              ))}
              {columnRows.length > shown.length && (
                <button
                  className="rounded px-1 py-1 text-left text-sm text-muted-foreground hover:bg-muted"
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
                  className="flex items-center gap-1 rounded px-1 py-1 text-sm text-muted-foreground hover:bg-muted"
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
    </div>
  );
}
