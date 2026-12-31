'use client';

import { formatDateValue, parseCanonicalDateValue } from 'platejs';

import { Calendar } from '@/components/ui/calendar';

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
