'use client';

import { FileTextIcon } from 'lucide-react';
import {
  type RecordRow,
  titleOf,
  type ViewConfigPatch,
} from 'platejs/database';
import { useLayoutEffect, useRef, useState } from 'react';

import { cn } from '@/lib/utils';

import { OPTION_DOT_CLASSES } from './database-cell';
import {
  dateProperties,
  dayKey,
  EmptyRows,
  type LayoutProps,
  MOBILE_BLEED_CLASS,
  NewRowButton,
  resolveDateProperty,
  rowAccent,
  rowDay,
  RowTitle,
  usePendingTitleEdit,
  ViewSelect,
} from './database-views';

type Scale = 'month' | 'quarter' | 'week';

const SCALES: Readonly<
  Record<
    Scale,
    { dayWidth: number; label: string; minDays: number; pad: number }
  >
> = {
  month: { dayWidth: 14, label: 'Month', minDays: 120, pad: 14 },
  quarter: { dayWidth: 5, label: 'Quarter', minDays: 365, pad: 45 },
  week: { dayWidth: 40, label: 'Week', minDays: 42, pad: 7 },
};

const DAY_MS = 86_400_000;
const ROW_HEIGHT = 36;

const dayNumber = (key: string) =>
  Math.round(Date.parse(`${key}T00:00:00Z`) / DAY_MS);

const dayFromNumber = (value: number) => new Date(value * DAY_MS);

const MONTH_LABEL = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  timeZone: 'UTC',
  year: 'numeric',
});

export function DatabaseTimeline({
  database,
  edit,
  hasActiveQuery,
  onAddRow,
  onClearQuery,
  onPatchConfig,
  openPage,
  pendingNewRowId,
  rows,
  view,
}: LayoutProps & { onPatchConfig: (patch: ViewConfigPatch) => void }) {
  const [scale, setScale] = useState<Scale>('month');
  const [editingId, setEditingId] = usePendingTitleEdit(pendingNewRowId, rows);
  const scroller = useRef<HTMLDivElement>(null);
  const candidates = dateProperties(database.properties);
  const dateProperty = resolveDateProperty(database.properties, view);
  const { dayWidth, minDays, pad } = SCALES[scale];
  const [today] = useState(() => dayNumber(dayKey(new Date())));
  const dated: Array<{ day: number; row: RecordRow }> = [];
  const undated: RecordRow[] = [];

  for (const row of rows) {
    const day = rowDay(dateProperty, row);

    if (day) dated.push({ day: dayNumber(day), row });
    else undated.push(row);
  }

  const MAX_SPAN_DAYS = 730;
  let minDay = today;
  let maxDay = today;

  for (const item of dated) {
    if (item.day < minDay) minDay = item.day;
    if (item.day > maxDay) maxDay = item.day;
  }

  const clampedMinDay = Math.max(minDay, today - MAX_SPAN_DAYS);
  const firstDay = clampedMinDay - pad;
  const startDate = dayFromNumber(firstDay);
  const start = dayNumber(`${startDate.toISOString().slice(0, 7)}-01`);
  const rawEnd = Math.max(today, maxDay, start + minDays) + pad;
  const end = Math.min(rawEnd, start + MAX_SPAN_DAYS);
  const total = end - start + 1;
  const width = total * dayWidth;
  const ticks: Array<{ day: number; label: string | null; month: boolean }> =
    [];
  const months: Array<{ endDay: number; label: string; startDay: number }> = [];

  const todayX = (today - start) * dayWidth + dayWidth / 2;
  const todayDayLabel = String(dayFromNumber(today).getUTCDate());

  for (let day = start; day <= end; day += 1) {
    const date = dayFromNumber(day);
    const isMonthStart = date.getUTCDate() === 1;
    const showDay =
      scale === 'week' || (scale === 'month' && date.getUTCDay() === 1);
    const hiddenByToday =
      scale === 'month' && Math.abs((day - start) * dayWidth - todayX) < 26;

    if (isMonthStart || months.length === 0) {
      months.push({
        endDay: day,
        label: MONTH_LABEL.format(date),
        startDay: day,
      });
    } else {
      const currentMonth = months.at(-1);

      if (currentMonth) currentMonth.endDay = day;
    }

    if (isMonthStart || showDay) {
      ticks.push({
        day,
        label: showDay && !hiddenByToday ? String(date.getUTCDate()) : null,
        month: isMonthStart,
      });
    }
  }

  useLayoutEffect(() => {
    const element = scroller.current;

    if (!element) return;

    element.scrollLeft = Math.max(
      0,
      (today - start) * dayWidth - element.clientWidth / 3
    );
  }, [dayWidth, start, today]);

  return (
    <div className="space-y-2" data-database-timeline="">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          aria-label="Timeline scale"
          className="inline-flex rounded-md border border-border p-0.5"
          role="radiogroup"
        >
          {(Object.keys(SCALES) as Scale[]).map((key) => (
            <button
              aria-checked={scale === key}
              className={cn(
                'h-12 rounded px-2.5 text-xs transition-colors md:h-6 md:px-2 pointer-coarse:h-12 pointer-coarse:px-2.5',
                scale === key
                  ? 'bg-accent font-medium text-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              )}
              key={key}
              onClick={() => setScale(key)}
              role="radio"
              type="button"
            >
              {SCALES[key].label}
            </button>
          ))}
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

      {rows.length === 0 ? (
        <EmptyRows
          hasActiveQuery={hasActiveQuery}
          onClearQuery={onClearQuery}
        />
      ) : (
        <div
          className={cn(
            'flex overflow-hidden rounded-lg border border-border text-sm',
            MOBILE_BLEED_CLASS
          )}
        >
          <div className="w-28 shrink-0 border-r border-border sm:w-44">
            <div className="h-12 border-b border-border bg-muted/40" />
            {[...dated.map((item) => item.row), ...undated].map((row) => (
              <div
                className="relative flex min-w-0 items-center gap-1.5 border-b border-border/60 px-2 hover:bg-accent/60"
                key={row.id}
                style={{ height: ROW_HEIGHT }}
              >
                <span className="flex size-4 shrink-0 items-center justify-center text-xs text-muted-foreground">
                  {row.icon ?? <FileTextIcon className="size-3.5" />}
                </span>
                <RowTitle
                  className="min-w-0 flex-1 text-sm font-normal"
                  edit={edit}
                  editing={editingId === row.id}
                  onDone={() => setEditingId(null)}
                  openPage={openPage}
                  row={row}
                  stretch
                />
              </div>
            ))}
          </div>
          <div className="min-w-0 flex-1 overflow-x-auto" ref={scroller}>
            <div className="relative" style={{ width }}>
              <div className="sticky top-0 z-20 h-12 border-b border-border bg-muted">
                <div className="relative h-6">
                  {months.map((month, index) => (
                    <div
                      className={cn(
                        'absolute inset-y-0 flex items-center',
                        index > 0 && 'border-l border-border'
                      )}
                      data-timeline-month=""
                      key={month.startDay}
                      style={{
                        left: (month.startDay - start) * dayWidth,
                        width: (month.endDay - month.startDay + 1) * dayWidth,
                      }}
                    >
                      <span className="sticky left-1 inline-block px-1 text-xs font-medium whitespace-nowrap text-foreground tabular-nums">
                        {month.label}
                      </span>
                    </div>
                  ))}
                </div>
                {ticks.map((tick) => {
                  const isTodayTick = scale === 'week' && tick.day === today;

                  return (
                    <div
                      className="pointer-events-none absolute top-0 h-full"
                      key={tick.day}
                      style={{ left: (tick.day - start) * dayWidth }}
                    >
                      {tick.label && (
                        <span
                          className="absolute bottom-1 flex items-center justify-center text-xs whitespace-nowrap text-muted-foreground tabular-nums"
                          style={{
                            left: scale === 'week' ? 0 : -12,
                            width: scale === 'week' ? dayWidth : 24,
                          }}
                        >
                          {isTodayTick ? (
                            <span
                              className="inline-flex h-4 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-xs leading-4 font-medium text-primary-foreground"
                              data-timeline-today=""
                              title="Today"
                            >
                              {tick.label}
                            </span>
                          ) : (
                            tick.label
                          )}
                        </span>
                      )}
                      <span
                        className={cn(
                          'absolute bottom-0 h-2 w-px',
                          tick.month ? 'h-full bg-border' : 'bg-border/70'
                        )}
                      />
                    </div>
                  );
                })}
                {scale !== 'week' && (
                  <span
                    className="pointer-events-none absolute bottom-1 z-10 inline-flex h-4 min-w-5 -translate-x-1/2 items-center justify-center rounded-full bg-primary px-1.5 text-xs leading-4 font-medium whitespace-nowrap text-primary-foreground tabular-nums"
                    data-timeline-today=""
                    style={{ left: todayX }}
                    title="Today"
                  >
                    {scale === 'quarter' ? 'Today' : todayDayLabel}
                  </span>
                )}
              </div>
              <div
                aria-hidden="true"
                className="pointer-events-none absolute top-12 bottom-0 z-10 w-px bg-primary/70"
                style={{ left: todayX }}
              />
              {dated.map(({ day, row }) => {
                const accent = rowAccent(database.properties, row);
                const left = (day - start) * dayWidth;
                const barWidth = Math.max(dayWidth, 12);

                return (
                  <div
                    className="relative border-b border-border/60"
                    key={row.id}
                    style={{ height: ROW_HEIGHT }}
                  >
                    <button
                      aria-label={`${titleOf(row) || 'Untitled'}, ${dayFromNumber(
                        day
                      )
                        .toISOString()
                        .slice(0, 10)}`}
                      className="group/bar absolute top-1.5 flex h-6 items-center gap-1.5 text-left disabled:cursor-default"
                      disabled={!row.canOpen}
                      onClick={() => openPage(row.id)}
                      style={{ left }}
                      type="button"
                    >
                      <span
                        className={cn(
                          'h-5 shrink-0 rounded-md transition-opacity group-hover/bar:opacity-80',
                          accent ? OPTION_DOT_CLASSES[accent] : 'bg-primary/70'
                        )}
                        style={{ width: barWidth }}
                      />
                      <span className="max-w-60 truncate text-xs leading-5 whitespace-nowrap text-foreground group-hover/bar:underline">
                        {titleOf(row) || 'Untitled'}
                      </span>
                    </button>
                  </div>
                );
              })}
              {undated.map((row) => (
                <div
                  className="flex items-center border-b border-border/60 px-2 text-xs text-muted-foreground"
                  key={row.id}
                  style={{ height: ROW_HEIGHT }}
                >
                  <span className="sticky left-2">No date</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
      {onAddRow && (
        <NewRowButton
          aria-label="New item"
          onClick={() =>
            onAddRow(
              dateProperty?.type === 'date'
                ? { cells: { [dateProperty.id]: dayKey(new Date()) } }
                : undefined
            )
          }
        />
      )}
    </div>
  );
}
