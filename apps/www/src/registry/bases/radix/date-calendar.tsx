'use client';

import { formatDateValue, parseCanonicalDateValue } from 'platejs';

import { lazyComponent } from '@/registry/components/editor/lazy-component';

const Calendar = lazyComponent(
  async () => {
    const mod = await import('@/components/ui/calendar');
    return { default: mod.Calendar };
  },
  {
    fallback: () => <div aria-busy="true" className="h-72" />,
    failed: () => (
      <p role="status" className="p-3 text-sm">
        Reopen the calendar to try again.
      </p>
    ),
  }
);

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
