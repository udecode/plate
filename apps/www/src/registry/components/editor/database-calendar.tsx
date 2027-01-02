'use client';

import {
  ChevronLeftIcon,
  ChevronRightIcon,
  MoreHorizontalIcon,
  PlusIcon,
} from 'lucide-react';
import {
  type OptionColor,
  type RecordRow,
  type RowId,
  titleOf,
  type ViewConfigPatch,
} from 'platejs/database';
import { type MouseEvent as ReactMouseEvent, useRef, useState } from 'react';

import { cn } from '@/lib/utils';
import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
  FloatingPopoverTrigger,
} from '@/registry/components/editor/floating-popover';

import { OPTION_DOT_CLASSES } from './database-cell';
import {
  dateProperties,
  dayKey,
  EmptyRows,
  type LayoutProps,
  MOBILE_BLEED_CLASS,
  NO_MOTION,
  parseDayKey,
  resolveDateProperty,
  rowAccent,
  RowActionsMenuContent,
  rowDay,
  RowTitle,
  usePendingTitleEdit,
  ViewSelect,
} from './database-views';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MAX_CHIPS = 3;

const MONTH_FORMAT = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  year: 'numeric',
});

type RowMenuAnchor = {
  contextElement?: Element;
  getBoundingClientRect: () => DOMRectReadOnly;
};

type RowMenuState = {
  anchor: RowMenuAnchor;
  rowId: string;
  trigger: 'button' | 'context';
  triggerEl: HTMLElement | null;
};

function pointAnchor(
  x: number,
  y: number,
  contextElement: Element
): RowMenuAnchor {
  const rect: DOMRectReadOnly = {
    bottom: y,
    height: 0,
    left: x,
    right: x,
    toJSON: () => ({}),
    top: y,
    width: 0,
    x,
    y,
  };

  return {
    contextElement,
    getBoundingClientRect: () => rect,
  };
}

function elementAnchor(element: HTMLElement): RowMenuAnchor {
  let lastRect = element.getBoundingClientRect();

  return {
    contextElement: element,
    getBoundingClientRect: () => {
      if (element.isConnected) {
        lastRect = element.getBoundingClientRect();
      }

      return lastRect;
    },
  };
}

function EventChip({
  accent,
  edit,
  editing = false,
  menuOpen = false,
  onDone,
  onOpen,
  onOpenContextMenu,
  onOpenKeyboardMenu,
  onToggleMenu,
  row,
}: {
  accent: OptionColor | null;
  onOpen: () => void;
  row: RecordRow;
  edit?: LayoutProps['edit'];
  editing?: boolean;
  menuOpen?: boolean;
  onDone?: () => void;
  onOpenContextMenu?: (event: ReactMouseEvent<HTMLElement>) => void;
  onOpenKeyboardMenu?: (target: HTMLElement) => void;
  onToggleMenu?: (button: HTMLButtonElement) => void;
}) {
  const title = titleOf(row);

  if (edit && editing) {
    return (
      <div className="flex w-full min-w-0 items-center gap-1 rounded bg-muted px-1 py-0.5 text-left text-xs leading-4 text-foreground">
        <span
          aria-hidden="true"
          className={cn(
            'size-1.5 shrink-0 rounded-full',
            accent ? OPTION_DOT_CLASSES[accent] : 'bg-muted-foreground/40'
          )}
        />
        <RowTitle
          className="h-4 min-w-0 flex-1 text-xs leading-4 font-normal"
          edit={edit}
          editing
          onDone={onDone ?? (() => {})}
          openPage={onOpen}
          row={row}
        />
      </div>
    );
  }

  return (
    <div
      className="group/chip relative flex w-full min-w-0 items-center"
      data-calendar-entry={row.id}
      onContextMenu={
        onOpenContextMenu
          ? (event) => {
              event.preventDefault();
              event.stopPropagation();
              onOpenContextMenu(event);
            }
          : undefined
      }
    >
      <button
        className={cn(
          'flex w-full min-w-0 items-center gap-1 rounded bg-muted px-1 py-0.5 text-left text-xs leading-4 text-foreground transition-colors group-hover/chip:bg-accent hover:bg-accent disabled:cursor-default sm:text-xs',
          menuOpen && 'bg-accent',
          onToggleMenu &&
            (menuOpen
              ? 'pr-5'
              : 'group-hover/chip:pr-5 group-focus-within/chip:pr-5 [@media(hover:none)]:pr-5')
        )}
        disabled={!row.canOpen}
        onClick={onOpen}
        onKeyDown={
          onOpenKeyboardMenu
            ? (event) => {
                if (
                  (event.shiftKey && event.key === 'F10') ||
                  event.key === 'ContextMenu'
                ) {
                  event.preventDefault();
                  event.stopPropagation();
                  onOpenKeyboardMenu(event.currentTarget);
                }
              }
            : undefined
        }
        title={title || 'Untitled'}
        type="button"
      >
        <span
          aria-hidden="true"
          className={cn(
            'size-1.5 shrink-0 rounded-full',
            accent ? OPTION_DOT_CLASSES[accent] : 'bg-muted-foreground/40'
          )}
        />
        <span className={cn('truncate', !title && 'text-muted-foreground')}>
          {title || 'Untitled'}
        </span>
      </button>
      {onToggleMenu && (
        <button
          aria-expanded={menuOpen}
          aria-haspopup="menu"
          aria-label={`Row actions for ${title || 'Untitled'}`}
          className={cn(
            'absolute top-1/2 right-0.5 inline-flex size-4 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:bg-background/80 hover:text-foreground',
            menuOpen
              ? 'opacity-100'
              : 'pointer-events-none opacity-0 group-hover/chip:pointer-events-auto group-hover/chip:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-60'
          )}
          data-calendar-row-actions={row.id}
          onClick={(event) => {
            event.stopPropagation();
            onToggleMenu(event.currentTarget);
          }}
          type="button"
        >
          <MoreHorizontalIcon className="size-3" />
        </button>
      )}
    </div>
  );
}

export function DatabaseCalendar({
  database,
  edit,
  hasActiveQuery,
  onAddRow,
  onClearQuery,
  onPatchConfig,
  onPinRows,
  openPage,
  pendingNewRowId,
  rows,
  view,
}: LayoutProps & { onPatchConfig: (patch: ViewConfigPatch) => void }) {
  const [month, setMonth] = useState(() => {
    const today = new Date();

    return new Date(today.getFullYear(), today.getMonth(), 1);
  });
  const [undatedOpen, setUndatedOpen] = useState(false);
  const [openOverflowDay, setOpenOverflowDay] = useState<string | null>(null);
  const [editingId, setEditingId] = usePendingTitleEdit(pendingNewRowId, rows);
  const [revealedEditId, setRevealedEditId] = useState<string | null>(null);
  const [rowMenu, setRowMenu] = useState<RowMenuState | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const activeMenuRow = rowMenu
    ? (rows.find((row) => row.id === rowMenu.rowId) ?? null)
    : null;
  const activeRowMenu =
    edit && rowMenu && activeMenuRow
      ? { ...rowMenu, row: activeMenuRow }
      : null;

  const duplicateRow = async (row: RowId) => {
    const result = await edit?.commit([{ kind: 'duplicate', row }]);

    if (result?.ok) onPinRows?.(result.created);
  };

  const openContextMenu = (
    row: RecordRow,
    event: ReactMouseEvent<HTMLElement>
  ) => {
    returnFocusRef.current =
      event.currentTarget.querySelector<HTMLElement>('button') ??
      event.currentTarget;
    setRowMenu({
      anchor: pointAnchor(event.clientX, event.clientY, event.currentTarget),
      rowId: row.id,
      trigger: 'context',
      triggerEl: null,
    });
  };

  const openKeyboardMenu = (row: RecordRow, target: HTMLElement) => {
    returnFocusRef.current = target;
    setRowMenu({
      anchor: elementAnchor(target),
      rowId: row.id,
      trigger: 'context',
      triggerEl: null,
    });
  };

  const toggleButtonMenu = (row: RecordRow, button: HTMLButtonElement) => {
    if (activeRowMenu?.rowId === row.id && activeRowMenu.trigger === 'button') {
      setRowMenu(null);

      return;
    }

    returnFocusRef.current = button;
    setRowMenu({
      anchor: elementAnchor(button),
      rowId: row.id,
      trigger: 'button',
      triggerEl: button,
    });
  };

  const chipMenuProps = (row: RecordRow) =>
    edit
      ? {
          menuOpen: activeRowMenu?.rowId === row.id,
          onOpenContextMenu: (event: ReactMouseEvent<HTMLElement>) =>
            openContextMenu(row, event),
          onOpenKeyboardMenu: (target: HTMLElement) =>
            openKeyboardMenu(row, target),
          onToggleMenu: (button: HTMLButtonElement) =>
            toggleButtonMenu(row, button),
        }
      : {};
  const candidates = dateProperties(database.properties);
  const dateProperty = resolveDateProperty(database.properties, view);
  const canCreateOnDay = Boolean(onAddRow && dateProperty?.type === 'date');
  const [today] = useState(() => dayKey(new Date()));
  const byDay = new Map<string, RecordRow[]>();
  const undated: RecordRow[] = [];

  for (const row of rows) {
    const day = rowDay(dateProperty, row);

    if (!day) {
      undated.push(row);
      continue;
    }

    const bucket = byDay.get(day) ?? [];

    bucket.push(row);
    byDay.set(day, bucket);
  }

  if (editingId && editingId !== revealedEditId) {
    const editingRow = rows.find((row) => row.id === editingId);

    if (editingRow) {
      setRevealedEditId(editingId);
      const editingDay = rowDay(dateProperty, editingRow);

      if (!editingDay) {
        if (!undatedOpen) setUndatedOpen(true);
      } else {
        const parsed = parseDayKey(editingDay);

        if (
          parsed.getFullYear() !== month.getFullYear() ||
          parsed.getMonth() !== month.getMonth()
        ) {
          setMonth(new Date(parsed.getFullYear(), parsed.getMonth(), 1));
        }
      }
    }
  }

  const offset = month.getDay();
  const daysInMonth = new Date(
    month.getFullYear(),
    month.getMonth() + 1,
    0
  ).getDate();
  const cellCount = Math.ceil((offset + daysInMonth) / 7) * 7;
  const days = Array.from(
    { length: cellCount },
    (_, index) =>
      new Date(month.getFullYear(), month.getMonth(), index - offset + 1)
  );
  const shiftMonth = (delta: number) =>
    setMonth(
      (current) =>
        new Date(current.getFullYear(), current.getMonth() + delta, 1)
    );

  return (
    <div className="space-y-2" data-database-calendar="">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <button
            aria-label="Previous month"
            className="inline-flex size-12 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground md:size-7 pointer-coarse:size-12"
            onClick={() => shiftMonth(-1)}
            type="button"
          >
            <ChevronLeftIcon className="size-4" />
          </button>
          <button
            className="inline-flex h-12 items-center rounded px-3 text-xs text-muted-foreground hover:bg-accent hover:text-foreground md:h-7 md:px-2 pointer-coarse:h-12 pointer-coarse:px-3"
            onClick={() => {
              const now = new Date();

              setMonth(new Date(now.getFullYear(), now.getMonth(), 1));
            }}
            type="button"
          >
            Today
          </button>
          <button
            aria-label="Next month"
            className="inline-flex size-12 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground md:size-7 pointer-coarse:size-12"
            onClick={() => shiftMonth(1)}
            type="button"
          >
            <ChevronRightIcon className="size-4" />
          </button>
          <h3 className="ml-1 text-sm font-semibold tabular-nums">
            {MONTH_FORMAT.format(month)}
          </h3>
        </div>
        {candidates.length > 1 ? (
          <ViewSelect
            label="Date by"
            onValueChange={(value) => onPatchConfig({ datePropertyId: value })}
            options={candidates.map((property) => ({
              label: property.name,
              value: property.id,
            }))}
            value={dateProperty?.id ?? ''}
          />
        ) : (
          <span className="text-xs text-muted-foreground">
            Date by {dateProperty?.name ?? 'Created time'}
          </span>
        )}
      </div>

      {rows.length === 0 && hasActiveQuery && (
        <EmptyRows hasActiveQuery onClearQuery={onClearQuery} />
      )}

      <div className={cn('relative', MOBILE_BLEED_CLASS)}>
        <div className="overflow-x-auto max-sm:pr-4">
          <div className="min-w-[680px] overflow-hidden rounded-lg border border-border">
            <div className="grid grid-cols-7 border-b border-border bg-muted/40 text-xs text-muted-foreground">
              {WEEKDAYS.map((weekday) => (
                <div
                  className="px-1.5 py-1 text-center sm:text-left"
                  key={weekday}
                >
                  {weekday}
                </div>
              ))}
            </div>
            <div className="grid grid-cols-7">
              {days.map((date, index) => {
                const key = dayKey(date);
                const events = byDay.get(key) ?? [];
                const editingIndex = editingId
                  ? events.findIndex((row) => row.id === editingId)
                  : -1;
                const editingEvent =
                  editingIndex >= MAX_CHIPS ? events[editingIndex] : undefined;
                const visibleEvents = editingEvent
                  ? [...events.slice(0, MAX_CHIPS - 1), editingEvent]
                  : events.slice(0, MAX_CHIPS);
                const inMonth = date.getMonth() === month.getMonth();
                const isToday = key === today;

                return (
                  <div
                    aria-label={parseDayKey(key).toDateString()}
                    className={cn(
                      'group/day relative flex min-h-16 min-w-0 flex-col gap-0.5 border-border p-0.5 sm:min-h-24 sm:p-1',
                      index % 7 !== 6 && 'border-r',
                      index < days.length - 7 && 'border-b',
                      !inMonth && 'bg-muted/30'
                    )}
                    data-calendar-day={key}
                    key={key}
                    role="group"
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className={cn(
                          'inline-flex size-5 items-center justify-center rounded-full text-xs tabular-nums sm:size-6 sm:text-xs',
                          isToday
                            ? 'bg-primary font-medium text-primary-foreground'
                            : inMonth
                              ? 'text-foreground'
                              : 'text-muted-foreground'
                        )}
                      >
                        {date.getDate()}
                      </span>
                      {canCreateOnDay && dateProperty && onAddRow && (
                        <button
                          aria-label={`New page on ${key}`}
                          className="inline-flex size-5 items-center justify-center rounded text-muted-foreground opacity-0 group-hover/day:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
                          onClick={() =>
                            onAddRow({ cells: { [dateProperty.id]: key } })
                          }
                          type="button"
                        >
                          <PlusIcon className="size-3.5" />
                        </button>
                      )}
                    </div>
                    {visibleEvents.map((row) => (
                      <EventChip
                        accent={rowAccent(database.properties, row)}
                        edit={edit}
                        editing={editingId === row.id}
                        key={row.id}
                        onDone={() => setEditingId(null)}
                        onOpen={() => openPage(row.id)}
                        row={row}
                        {...chipMenuProps(row)}
                      />
                    ))}
                    {events.length > MAX_CHIPS && (
                      <FloatingPopover
                        isInside={(target) =>
                          target.closest('[role="menu"]') !== null
                        }
                        onOpenChange={(open) => {
                          if (open) {
                            setOpenOverflowDay(key);
                            return;
                          }
                          setRowMenu(null);
                          setOpenOverflowDay((current) =>
                            current === key ? null : current
                          );
                        }}
                        open={openOverflowDay === key}
                      >
                        <FloatingPopoverTrigger>
                          <button
                            className="rounded px-1 text-left text-xs text-muted-foreground tabular-nums hover:bg-accent hover:text-foreground"
                            type="button"
                          >
                            {`+${events.length - MAX_CHIPS} more`}
                          </button>
                        </FloatingPopoverTrigger>
                        <FloatingPopoverContent
                          align="start"
                          className={cn('w-56 space-y-0.5 p-1.5', NO_MOTION)}
                          data-slot="popover-content"
                        >
                          <p className="px-1 pb-1 text-xs text-muted-foreground tabular-nums">
                            {parseDayKey(key).toDateString()}
                          </p>
                          {events.map((row) => (
                            <EventChip
                              accent={rowAccent(database.properties, row)}
                              key={row.id}
                              onOpen={() => {
                                setOpenOverflowDay(null);
                                openPage(row.id);
                              }}
                              row={row}
                              {...chipMenuProps(row)}
                            />
                          ))}
                        </FloatingPopoverContent>
                      </FloatingPopover>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {undated.length > 0 && (
        <div className="rounded-lg border border-border">
          <button
            aria-expanded={undatedOpen}
            className="flex w-full items-center gap-1.5 px-2 py-1.5 text-left text-xs text-muted-foreground hover:bg-accent/60"
            onClick={() => setUndatedOpen((open) => !open)}
            type="button"
          >
            <ChevronRightIcon
              className={cn(
                'size-3.5 transition-transform duration-150',
                undatedOpen && 'rotate-90'
              )}
            />
            No date
            <span className="tabular-nums">{undated.length}</span>
          </button>
          {undatedOpen && (
            <div className="grid grid-cols-1 gap-1 border-t border-border p-1.5 sm:grid-cols-2 lg:grid-cols-3">
              {undated.map((row) => (
                <EventChip
                  accent={rowAccent(database.properties, row)}
                  edit={edit}
                  editing={editingId === row.id}
                  key={row.id}
                  onDone={() => setEditingId(null)}
                  onOpen={() => openPage(row.id)}
                  row={row}
                  {...chipMenuProps(row)}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {edit && (
        <FloatingPopover
          insideElement={activeRowMenu?.triggerEl ?? null}
          onOpenChange={(open) => {
            if (!open) setRowMenu(null);
          }}
          open={activeRowMenu !== null}
        >
          <FloatingPopoverAnchor element={activeRowMenu?.anchor ?? null} />
          {activeRowMenu && (
            <RowActionsMenuContent
              onArchive={() => {
                edit.write([{ kind: 'archive', row: activeRowMenu.row.id }]);
              }}
              onDuplicate={() => {
                void duplicateRow(activeRowMenu.row.id);
              }}
              onOpenChange={(open) => {
                if (!open) setRowMenu(null);
              }}
              onReturnFocus={() => {
                const target = returnFocusRef.current;

                if (target?.isConnected) {
                  target.focus({ preventScroll: true });
                }
              }}
              openPage={(pageId) => {
                setOpenOverflowDay(null);
                openPage(pageId);
              }}
              row={activeRowMenu.row}
            />
          )}
        </FloatingPopover>
      )}
    </div>
  );
}
