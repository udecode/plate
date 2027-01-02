'use client';

import { formatDateValue, parseCanonicalDateValue } from 'platejs';
import * as React from 'react';

import { Calendar, CalendarDayButton } from '@/registry/bases/base/ui/calendar';

function FocusableCalendarDayButton(
  props: React.ComponentProps<typeof CalendarDayButton>
) {
  const wrapperRef = React.useRef<HTMLSpanElement>(null);

  React.useEffect(() => {
    if (props.modifiers.focused) {
      wrapperRef.current?.querySelector('button')?.focus();
    }
  }, [props.modifiers.focused]);

  return (
    <span className="contents" ref={wrapperRef}>
      <CalendarDayButton {...props} />
    </span>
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
  const selected = value
    ? (parseCanonicalDateValue(value) ?? undefined)
    : undefined;
  const first = parseCanonicalDateValue(min) ?? undefined;
  const last = parseCanonicalDateValue(max) ?? undefined;

  return (
    <Calendar
      captionLayout="dropdown"
      classNames={{ root: 'w-full' }}
      components={{ DayButton: FocusableCalendarDayButton }}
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
