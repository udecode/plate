'use client';

import { formatDateValue, parseCanonicalDateValue } from 'platejs';
import * as React from 'react';

import { lazyComponent } from '@/registry/components/editor/lazy-component';

type DateCalendarProps = {
  max: string;
  min: string;
  onConfirm: (day: string) => void;
  value: string | null;
};

function DateCalendarFallback({ onConfirm, value }: DateCalendarProps) {
  const ref = React.useRef<HTMLDivElement>(null);

  // Hold focus inside the popover while the calendar chunk loads so Radix does
  // not auto-focus the header's Today button and overwrite the date on Enter.
  React.useLayoutEffect(() => {
    ref.current?.focus({ preventScroll: true });
  }, []);

  return (
    <div
      ref={ref}
      aria-busy="true"
      aria-label="Loading calendar"
      className="h-72 outline-none"
      role="grid"
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        if (value) onConfirm(value);
      }}
    />
  );
}

function DateCalendarFailed() {
  const ref = React.useRef<HTMLParagraphElement>(null);

  React.useLayoutEffect(() => {
    ref.current?.focus({ preventScroll: true });
  }, []);

  return (
    <p
      ref={ref}
      className="p-3 text-sm outline-none"
      role="status"
      tabIndex={-1}
    >
      Reopen the calendar to try again.
    </p>
  );
}

const LoadedDateCalendar = lazyComponent<DateCalendarProps>(
  async () => {
    const { Calendar } = await import('@/components/ui/calendar');

    function RadixDateCalendar({
      max,
      min,
      onConfirm,
      value,
    }: DateCalendarProps) {
      const selected = value
        ? (parseCanonicalDateValue(value) ?? undefined)
        : undefined;
      const first = parseCanonicalDateValue(min) ?? undefined;
      const last = parseCanonicalDateValue(max) ?? undefined;

      return (
        <Calendar
          captionLayout="dropdown"
          classNames={{ root: 'w-full' }}
          defaultMonth={selected}
          disabled={[
            ...(first ? [{ before: first }] : []),
            ...(last ? [{ after: last }] : []),
          ]}
          endMonth={last}
          selected={selected}
          startMonth={first}
          onSelect={(day) => onConfirm(formatDateValue(day))}
          mode="single"
          autoFocus
          required
        />
      );
    }

    return { default: RadixDateCalendar };
  },
  {
    failed: DateCalendarFailed,
    fallback: DateCalendarFallback,
  }
);

/** Picks a `YYYY-MM-DD` day, and confirms the selected day again when pressed. */
export function DateCalendar(props: DateCalendarProps) {
  return <LoadedDateCalendar {...props} />;
}
