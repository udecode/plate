'use client';

import { ChevronLeftIcon, ChevronRightIcon, PlusIcon } from 'lucide-react';
import {
  type DatabaseProperties,
  type DatabaseRow,
  type OptionColor,
  readCell,
  type ViewConfigPatch,
} from 'platejs/database';
import { useState } from 'react';

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { cn } from '@/lib/utils';

import { OPTION_DOT_CLASSES } from './database-cell';
import {
  dateProperties,
  dayKey,
  EmptyRows,
  type LayoutProps,
  NO_MOTION,
  parseDayKey,
  resolveDateProperty,
  rowDay,
  ViewSelect,
} from './database-views';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MAX_CHIPS = 3;

const MONTH_FORMAT = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  year: 'numeric',
});

/** Dot color from the first status (or select) value on a row. */
export function rowAccent(
  properties: DatabaseProperties,
  row: DatabaseRow
): OptionColor | null {
  const property =
    properties.find((candidate) => candidate.type === 'status') ??
    properties.find((candidate) => candidate.type === 'select');

  if (!property || property.type === 'title') return null;

  const view = readCell(property, row.cells[property.id], row);

  return (view.type === 'status' || view.type === 'select') && view.value
    ? view.value.color
    : null;
}

function EventChip({
  accent,
  onOpen,
  row,
}: {
  accent: OptionColor | null;
  onOpen: () => void;
  row: DatabaseRow;
}) {
  return (
    <button
      className="flex w-full min-w-0 items-center gap-1 rounded bg-muted px-1 py-0.5 text-left text-xs leading-4 text-foreground transition-colors hover:bg-accent disabled:cursor-default sm:text-xs"
      disabled={!row.canOpen}
      onClick={onOpen}
      title={row.title || 'Untitled'}
      type="button"
    >
      <span
        aria-hidden="true"
        className={cn(
          'size-1.5 shrink-0 rounded-full',
          accent ? OPTION_DOT_CLASSES[accent] : 'bg-muted-foreground/40'
        )}
      />
      <span className={cn('truncate', !row.title && 'text-muted-foreground')}>
        {row.title || 'Untitled'}
      </span>
    </button>
  );
}

export function DatabaseCalendar({
  database,
  hasActiveQuery,
  onAddRow,
  onClearQuery,
  onPatchConfig,
  openPage,
  rows,
  view,
}: LayoutProps & { onPatchConfig: (patch: ViewConfigPatch) => void }) {
  const [month, setMonth] = useState(() => {
    const today = new Date();

    return new Date(today.getFullYear(), today.getMonth(), 1);
  });
  const [undatedOpen, setUndatedOpen] = useState(false);
  const candidates = dateProperties(database.properties);
  const dateProperty = resolveDateProperty(database.properties, view);
  const canCreateOnDay = Boolean(onAddRow && dateProperty?.type === 'date');
  const today = dayKey(new Date());
  const byDay = new Map<string, DatabaseRow[]>();
  const undated: DatabaseRow[] = [];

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
          <h3 className="mr-1 text-sm font-semibold tabular-nums">
            {MONTH_FORMAT.format(month)}
          </h3>
          <button
            aria-label="Previous month"
            className="inline-flex size-7 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
            onClick={() => shiftMonth(-1)}
            type="button"
          >
            <ChevronLeftIcon className="size-4" />
          </button>
          <button
            className="inline-flex h-7 items-center rounded px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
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
            className="inline-flex size-7 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
            onClick={() => shiftMonth(1)}
            type="button"
          >
            <ChevronRightIcon className="size-4" />
          </button>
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

      <div className="overflow-hidden rounded-lg border border-border">
        <div className="grid grid-cols-7 border-b border-border bg-muted/40 text-xs text-muted-foreground">
          {WEEKDAYS.map((weekday) => (
            <div className="px-1.5 py-1 text-center sm:text-left" key={weekday}>
              {weekday}
            </div>
          ))}
        </div>
        <div className="grid grid-cols-7">
          {days.map((date, index) => {
            const key = dayKey(date);
            const events = byDay.get(key) ?? [];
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
                          : 'text-muted-foreground/60'
                    )}
                  >
                    {date.getDate()}
                  </span>
                  {canCreateOnDay && dateProperty && onAddRow && (
                    <button
                      aria-label={`New page on ${key}`}
                      className="inline-flex size-5 items-center justify-center rounded text-muted-foreground opacity-0 group-hover/day:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100"
                      onClick={() =>
                        onAddRow({ cells: { [dateProperty.id]: key } })
                      }
                      type="button"
                    >
                      <PlusIcon className="size-3.5" />
                    </button>
                  )}
                </div>
                {events.slice(0, MAX_CHIPS).map((row) => (
                  <EventChip
                    accent={rowAccent(database.properties, row)}
                    key={row.id}
                    onOpen={() => openPage(row.id)}
                    row={row}
                  />
                ))}
                {events.length > MAX_CHIPS && (
                  <Popover>
                    <PopoverTrigger asChild>
                      <button
                        className="rounded px-1 text-left text-xs text-muted-foreground tabular-nums hover:bg-accent hover:text-foreground"
                        type="button"
                      >
                        {`+${events.length - MAX_CHIPS} more`}
                      </button>
                    </PopoverTrigger>
                    <PopoverContent
                      align="start"
                      className={cn('w-56 space-y-0.5 p-1.5', NO_MOTION)}
                      onKeyDown={(event) => event.stopPropagation()}
                    >
                      <p className="px-1 pb-1 text-xs text-muted-foreground tabular-nums">
                        {parseDayKey(key).toDateString()}
                      </p>
                      {events.map((row) => (
                        <EventChip
                          accent={rowAccent(database.properties, row)}
                          key={row.id}
                          onOpen={() => openPage(row.id)}
                          row={row}
                        />
                      ))}
                    </PopoverContent>
                  </Popover>
                )}
              </div>
            );
          })}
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
                  key={row.id}
                  onOpen={() => openPage(row.id)}
                  row={row}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
