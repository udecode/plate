'use client';

import * as CalendarPrimitive from '@ui-sdk/react/calendar';
import { cn } from 'cn';
import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import { parseCanonicalDateValue } from 'platejs';
import { resolveWindow } from 'platejs/dom';
import { useEditor } from 'platejs/react';
import * as React from 'react';

import { buttonVariants } from '@/registry/bases/ui-sdk/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/registry/bases/ui-sdk/ui/select';

const CALENDAR_DAY_WEEKDAY_FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  weekday: 'long',
});
const CALENDAR_DAY_MONTH_FORMAT = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  timeZone: 'UTC',
});

const formatEnglishOrdinal = (day: number): string => {
  const mod100 = day % 100;

  if (mod100 >= 11 && mod100 <= 13) return `${day}th`;

  const mod10 = day % 10;

  if (mod10 === 1) return `${day}st`;
  if (mod10 === 2) return `${day}nd`;
  if (mod10 === 3) return `${day}rd`;

  return `${day}th`;
};

const formatCalendarDayAriaLabel = (iso: string): string | undefined => {
  const parsed = parseCanonicalDateValue(iso);

  if (!parsed) return undefined;

  const weekday = CALENDAR_DAY_WEEKDAY_FORMAT.format(parsed);
  const month = CALENDAR_DAY_MONTH_FORMAT.format(parsed);

  return `${weekday}, ${month} ${formatEnglishOrdinal(parsed.getUTCDate())}, ${parsed.getUTCFullYear()}`;
};

function DateCalendarDropdown({
  controller,
  kind,
}: {
  controller: CalendarPrimitive.CalendarController;
  kind: 'month' | 'year';
}) {
  const CalendarSelect =
    kind === 'month'
      ? CalendarPrimitive.CalendarMonthSelect
      : CalendarPrimitive.CalendarYearSelect;

  return (
    <CalendarSelect
      render={(_props, state) => (
        <Select
          disabled={state.disabled}
          value={String(state.value)}
          onValueChange={(nextValue) => {
            if (nextValue == null) return;

            const [year, month] = controller.getMonth().split('-');

            controller.setMonth(
              kind === 'month'
                ? `${year}-${nextValue.padStart(2, '0')}`
                : `${nextValue}-${month}`,
              { reason: 'select-change' }
            );
          }}
        >
          <SelectTrigger
            aria-label={kind === 'month' ? 'Month' : 'Year'}
            className="h-7 gap-1 px-2 font-medium data-[size=sm]:h-7 [&_svg]:size-3.5"
            size="sm"
          >
            <SelectValue>
              {state.options.find((option) => option.value === state.value)
                ?.label ?? state.value}
            </SelectValue>
          </SelectTrigger>
          <SelectContent className="max-h-60">
            {state.options.map((option) => (
              <SelectItem
                key={option.value}
                disabled={option.disabled}
                value={String(option.value)}
              >
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    />
  );
}

/** Picks a `YYYY-MM-DD` day, and confirms the selected day again when pressed. */
export function DateCalendar({
  max,
  min,
  onConfirm,
  value,
}: {
  max: string;
  min: string;
  onConfirm: (day: string) => void;
  value: string | null;
}) {
  const editor = useEditor();
  const [controller] = React.useState(() =>
    CalendarPrimitive.createCalendarController()
  );

  React.useEffect(() => {
    const view = resolveWindow(editor) ?? window;
    const frame = view.requestAnimationFrame(() => {
      controller.focus();
    });

    return () => view.cancelAnimationFrame(frame);
  }, [controller, editor]);

  return (
    <CalendarPrimitive.Calendar
      className="group/calendar w-full bg-transparent p-3 [--cell-radius:var(--radius-md)] [--cell-size:--spacing(8)]"
      controller={controller}
      deselectable={false}
      max={max}
      min={min}
      mode="single"
      showOutsideDays
      value={value}
      onValueChange={(nextValue) => {
        if (typeof nextValue === 'string') {
          onConfirm(nextValue);
        }
      }}
    >
      <div className="relative flex flex-col gap-4">
        <div className="pointer-events-none absolute inset-x-0 top-0 flex w-full items-center justify-between gap-1">
          <CalendarPrimitive.CalendarPrevious
            className={cn(
              buttonVariants({ variant: 'ghost' }),
              'pointer-events-auto z-10 size-(--cell-size) p-0 select-none data-disabled:opacity-50'
            )}
          >
            <ChevronLeftIcon className="size-4 rtl:rotate-180" />
          </CalendarPrimitive.CalendarPrevious>
          <CalendarPrimitive.CalendarNext
            className={cn(
              buttonVariants({ variant: 'ghost' }),
              'pointer-events-auto z-10 size-(--cell-size) p-0 select-none data-disabled:opacity-50'
            )}
          >
            <ChevronRightIcon className="size-4 rtl:rotate-180" />
          </CalendarPrimitive.CalendarNext>
        </div>

        <CalendarPrimitive.CalendarGrid className="w-full border-collapse">
          <caption className="mb-3">
            <div className="flex h-(--cell-size) w-full items-center justify-center gap-1.5 px-(--cell-size)">
              <DateCalendarDropdown controller={controller} kind="month" />
              <DateCalendarDropdown controller={controller} kind="year" />
            </div>
          </caption>
          <CalendarPrimitive.CalendarWeekdays className="[&>tr]:flex">
            {(index) => (
              <CalendarPrimitive.CalendarWeekday
                className="flex-1 rounded-(--cell-radius) text-[0.8rem] font-normal text-muted-foreground select-none"
                index={index}
              >
                {(state) => state.label.slice(0, 2)}
              </CalendarPrimitive.CalendarWeekday>
            )}
          </CalendarPrimitive.CalendarWeekdays>
          <CalendarPrimitive.CalendarWeeks className="[&>tr]:mt-2 [&>tr]:flex [&>tr]:w-full [&>tr>td]:flex-1">
            {(cell) => (
              <CalendarPrimitive.CalendarDay
                aria-label={formatCalendarDayAriaLabel(cell.date)}
                className={cn(
                  'group/day relative aspect-square h-full w-full rounded-(--cell-radius) p-0 text-center outline-none select-none',
                  'data-today:rounded-(--cell-radius) data-today:bg-muted data-today:text-foreground',
                  'data-outside:text-muted-foreground',
                  'data-disabled:text-muted-foreground data-disabled:opacity-50'
                )}
                value={cell.date}
                onClick={() => {
                  if (cell.date === value) {
                    onConfirm(cell.date);
                  }
                }}
                onKeyDown={(event) => {
                  if (
                    cell.date === value &&
                    (event.key === 'Enter' || event.key === ' ')
                  ) {
                    event.preventDefault();
                    onConfirm(cell.date);
                  }
                }}
              >
                {(state) => (
                  <span
                    className={cn(
                      buttonVariants({
                        size: 'icon',
                        variant: 'ghost',
                      }),
                      'relative isolate z-10 flex aspect-square size-auto w-full min-w-(--cell-size) flex-col border-0 leading-none font-normal group-focus-visible/day:z-10 group-focus-visible/day:ring-[3px] group-focus-visible/day:ring-ring/50 data-[selected-single=true]:bg-primary data-[selected-single=true]:text-primary-foreground data-[selected-single=true]:hover:bg-primary/90 data-[selected-single=true]:hover:text-primary-foreground'
                    )}
                    data-selected-single={state.selected}
                  >
                    {state.label}
                  </span>
                )}
              </CalendarPrimitive.CalendarDay>
            )}
          </CalendarPrimitive.CalendarWeeks>
        </CalendarPrimitive.CalendarGrid>
      </div>
    </CalendarPrimitive.Calendar>
  );
}
