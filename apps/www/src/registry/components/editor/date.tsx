'use client';

import * as CalendarPrimitive from '@ui-sdk/react/calendar';
import { cn } from 'cn';
import {
  AlarmClockIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
} from 'lucide-react';
import {
  type DateElement as DateNode,
  DatePlugin,
  elementOf,
  formatDateValue,
  parseCanonicalDateValue,
  point,
  select,
  selectionOf,
  setProps,
  widthOf,
} from 'platejs';
import { focusEditor, resolveWindow } from 'platejs/dom';
import {
  type EditorElementProps,
  EditorElement,
  useEditorReadOnly,
  nodeView,
} from 'platejs/react';
import * as React from 'react';

import { Button, buttonVariants } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import {
  type DateReminderValue,
  type ReminderPreset,
  formatDateChipLabel,
  formatDateReminderValue,
  isReminderPastDue,
  parseDateReminderValue,
  REMINDER_PRESETS,
  TIME_OPTIONS,
} from '@/registry/lib/date-reminder';
import { inlineSuggestionVariants } from '@/registry/lib/inline-suggestion';

// Without a time, only day-based reminders make sense.
const DAY_REMINDER_PRESETS = new Set<ReminderPreset>(['on-day', '1d']);
const DEFAULT_TIME = '09:00';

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

function DateReminderControls({
  value,
  onChange,
}: {
  value: DateReminderValue;
  onChange: (next: DateReminderValue) => void;
}) {
  const timeSwitchId = React.useId();
  const presets = value.time
    ? REMINDER_PRESETS
    : REMINDER_PRESETS.filter((preset) =>
        DAY_REMINDER_PRESETS.has(preset.value)
      );

  return (
    <div className="flex flex-col gap-2 border-t px-3 py-2.5 text-sm">
      <div className="flex h-7 items-center justify-between gap-2">
        <label className="text-muted-foreground" htmlFor={timeSwitchId}>
          Include time
        </label>
        <Switch
          checked={value.time !== undefined}
          id={timeSwitchId}
          size="sm"
          onCheckedChange={(checked) => {
            onChange({
              ...value,
              remind:
                !checked &&
                value.remind &&
                !DAY_REMINDER_PRESETS.has(value.remind)
                  ? 'on-day'
                  : value.remind,
              time: checked ? (value.time ?? DEFAULT_TIME) : undefined,
            });
          }}
        />
      </div>
      {value.time ? (
        <div className="flex h-7 items-center justify-between gap-2">
          <span className="text-muted-foreground">Time</span>
          <Select
            value={value.time}
            onValueChange={(time) => {
              if (typeof time === 'string') onChange({ ...value, time });
            }}
          >
            <SelectTrigger
              aria-label="Time"
              className="h-7 gap-1 px-2 data-[size=sm]:h-7 [&_svg]:size-3.5"
              size="sm"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="max-h-60">
              {TIME_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}
      <div className="flex h-7 items-center justify-between gap-2">
        <span className="text-muted-foreground">Remind</span>
        <Select
          value={value.remind ?? 'none'}
          onValueChange={(remind) => {
            if (typeof remind !== 'string') return;

            onChange({
              ...value,
              remind:
                remind === 'none' ? undefined : (remind as ReminderPreset),
            });
          }}
        >
          <SelectTrigger
            aria-label="Remind"
            className="h-7 gap-1 px-2 data-[size=sm]:h-7 [&_svg]:size-3.5"
            size="sm"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">None</SelectItem>
            {presets.map((preset) => (
              <SelectItem key={preset.value} value={preset.value}>
                {preset.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {value.remind ? (
        <Button
          className="h-7 justify-start px-2 text-muted-foreground"
          size="sm"
          variant="ghost"
          onClick={() => onChange({ ...value, remind: undefined })}
        >
          Clear reminder
        </Button>
      ) : null}
    </div>
  );
}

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

export function DateElement(props: EditorElementProps<DateNode>) {
  const { editor, element, nodeKey } = props;
  const readOnly = useEditorReadOnly();
  const openRef = React.useRef(false);
  const openAtPointerDownRef = React.useRef(false);
  const outsideCloseRef = React.useRef(false);
  const prevOpenRef = React.useRef(false);
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const contentRef = React.useRef<HTMLDivElement>(null);
  const [open, setOpen] = React.useState(false);
  if (readOnly && open) {
    setOpen(false);
  }
  const isOpen = open && !readOnly;
  const [calendarController] = React.useState(() =>
    CalendarPrimitive.createCalendarController()
  );
  const parsed = parseDateReminderValue(element.value);
  const selectedIso = parsed?.date ?? null;
  const selectedDate = selectedIso
    ? parseCanonicalDateValue(selectedIso)
    : undefined;
  const [year] = React.useState(() => new Date().getFullYear());
  const selectedYear = selectedDate?.getFullYear() ?? year;
  const minIso = `${Math.min(year - 100, selectedYear)}-01-01`;
  const maxIso = `${Math.max(year + 100, selectedYear)}-12-31`;

  const setOpenState = React.useCallback((nextOpen: boolean) => {
    openRef.current = nextOpen;
    setOpen(nextOpen);
  }, []);

  React.useLayoutEffect(() => {
    openRef.current = isOpen;
  });

  React.useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = isOpen;
    if (!wasOpen || isOpen) return undefined;

    const closedOutside = outsideCloseRef.current;
    outsideCloseRef.current = false;
    if (closedOutside || readOnly) return undefined;

    const restoreFocus = () => {
      if (editor.readOnly) return;
      if (!selectionOf(editor)) {
        const blk = elementOf(editor, nodeKey);
        const after = blk
          ? point(blk.at + widthOf(editor.state, blk.node), blk.root)
          : null;
        if (after) {
          editor.update((tx) => {
            select(tx, after);
          });
        }
      }
      focusEditor(editor);
    };

    restoreFocus();

    const view =
      resolveWindow(editor) ?? (typeof window === 'undefined' ? null : window);
    if (!view) return undefined;

    const frame = view.requestAnimationFrame(() => {
      if (view.document.activeElement === triggerRef.current) {
        restoreFocus();
      }
    });

    return () => {
      view.cancelAnimationFrame(frame);
    };
  }, [editor, element, isOpen, nodeKey, readOnly]);

  React.useEffect(() => {
    if (!isOpen) return undefined;

    const view =
      resolveWindow(editor) ?? (typeof window === 'undefined' ? null : window);

    if (!view) return undefined;

    const frame = view.requestAnimationFrame(() => {
      calendarController.focus();
    });

    const onOutsidePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;

      if (!target) return;
      if (
        contentRef.current?.contains(target) ||
        triggerRef.current?.contains(target)
      ) {
        return;
      }

      const targetElement =
        target instanceof Element ? target : target.parentElement;

      if (
        targetElement?.closest('[data-slot="select-content"], [role="listbox"]')
      ) {
        return;
      }

      outsideCloseRef.current = true;
      setOpenState(false);
    };

    view.document.addEventListener('pointerdown', onOutsidePointerDown, true);

    return () => {
      view.cancelAnimationFrame(frame);
      view.document.removeEventListener(
        'pointerdown',
        onOutsidePointerDown,
        true
      );
    };
  }, [calendarController, editor, isOpen, setOpenState]);

  const confirmDate = React.useCallback(
    (day: string) => {
      const blk = elementOf(editor, nodeKey);
      const after = blk
        ? point(blk.at + widthOf(editor.state, blk.node), blk.root)
        : null;
      const value = formatDateReminderValue({
        ...parseDateReminderValue(element.value),
        date: day,
      });

      // Move the selection before saving, so undoing the save
      // keeps the caret outside the chip.
      if (after && !editor.readOnly) {
        editor.update((tx) => {
          select(tx, after);
        });
      }
      if (value !== element.value && !editor.readOnly) {
        editor.update((tx) => {
          setProps(tx, nodeKey, { value });
        });
      }
      outsideCloseRef.current = false;
      setOpenState(false);
    },
    [editor, element, nodeKey, setOpenState]
  );

  const reminder = parsed?.remind !== undefined;
  const className = cn(
    'w-fit rounded-sm px-1',
    reminder
      ? cn(
          'inline-flex items-center gap-1',
          isReminderPastDue(element.value)
            ? 'bg-destructive/10 text-destructive'
            : 'bg-blue-500/10 text-blue-700 hover:bg-blue-500/15 dark:bg-blue-500/15 dark:text-blue-400'
        )
      : 'bg-muted text-muted-foreground',
    inlineSuggestionVariants({ on: 'parent' })
  );
  const label = (
    <>
      {reminder ? <AlarmClockIcon className="size-3.5 shrink-0" /> : null}
      {formatDateChipLabel(element.value)}
    </>
  );

  return (
    <EditorElement
      {...props}
      className="inline-block indent-0"
      contentEditable={false}
    >
      {readOnly ? (
        <span className={className}>{label}</span>
      ) : (
        <Popover
          modal={false}
          open={isOpen}
          onOpenChange={(nextOpen) => {
            if (nextOpen) {
              outsideCloseRef.current = false;
            }
            setOpenState(nextOpen);
          }}
        >
          <PopoverTrigger
            ref={triggerRef}
            className={cn('cursor-pointer', className)}
            contentEditable={false}
            draggable={!isOpen}
            onClick={(event) => {
              const beganOpen =
                event.detail === 0
                  ? openRef.current
                  : openAtPointerDownRef.current;

              if (beganOpen) return;

              event.preventDefault();
              outsideCloseRef.current = false;
              setOpenState(true);
            }}
            onPointerDown={() => {
              openAtPointerDownRef.current = openRef.current;
            }}
            type="button"
          >
            {label}
          </PopoverTrigger>
          <PopoverContent
            ref={contentRef}
            align="start"
            className="w-72 p-0"
            side="bottom"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 border-b px-3 py-2 text-sm">
              <span className="truncate font-medium">
                {parsed
                  ? formatDateChipLabel(element.value, { relative: false })
                  : element.value}
              </span>
              <Button
                className="h-7 px-2"
                size="sm"
                variant="ghost"
                onClick={() => confirmDate(formatDateValue(new Date()))}
              >
                Today
              </Button>
            </div>
            <CalendarPrimitive.Calendar
              className="group/calendar w-full bg-transparent p-3 [--cell-radius:var(--radius-md)] [--cell-size:--spacing(8)]"
              controller={calendarController}
              deselectable={false}
              max={maxIso}
              min={minIso}
              mode="single"
              showOutsideDays
              value={selectedIso}
              onValueChange={(nextValue) => {
                if (typeof nextValue === 'string') {
                  confirmDate(nextValue);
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
                      <DateCalendarDropdown
                        controller={calendarController}
                        kind="month"
                      />
                      <DateCalendarDropdown
                        controller={calendarController}
                        kind="year"
                      />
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
                          if (cell.date === selectedIso) {
                            confirmDate(cell.date);
                          }
                        }}
                        onKeyDown={(event) => {
                          if (
                            cell.date === selectedIso &&
                            (event.key === 'Enter' || event.key === ' ')
                          ) {
                            event.preventDefault();
                            confirmDate(cell.date);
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
            {parsed ? (
              <DateReminderControls
                value={parsed}
                onChange={(next) => {
                  editor.update((tx) => {
                    setProps(tx, nodeKey, {
                      value: formatDateReminderValue(next),
                    });
                  });
                }}
              />
            ) : null}
          </PopoverContent>
        </Popover>
      )}
      {props.children}
    </EditorElement>
  );
}

export const DateKit = [
  DatePlugin,
  nodeView({ component: DateElement, type: DatePlugin.key }),
];
