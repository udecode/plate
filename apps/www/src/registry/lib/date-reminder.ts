import { formatDateValue, parseCanonicalDateValue } from 'platejs/date';

/**
 * Date chips keep their whole state in `BaseDatePlugin`'s `value` string, so
 * every codec (HTML, Markdown, DOCX, plain text, sync) round-trips it as is:
 *
 * - `YYYY-MM-DD` plain date
 * - `YYYY-MM-DD HH:mm` date with time
 * - `YYYY-MM-DD [remind:<preset>]` or `YYYY-MM-DD HH:mm [remind:<preset>]`
 */
export const REMINDER_PRESETS = [
  { label: 'At time of event', value: 'at-time' },
  { label: '5 minutes before', value: '5m' },
  { label: '15 minutes before', value: '15m' },
  { label: '30 minutes before', value: '30m' },
  { label: '1 hour before', value: '1h' },
  { label: 'On day of event', value: 'on-day' },
  { label: '1 day before', value: '1d' },
] as const;

export type ReminderPreset = (typeof REMINDER_PRESETS)[number]['value'];

export type DateReminderValue = {
  /** Canonical `YYYY-MM-DD`. */
  date: string;
  remind?: ReminderPreset;
  /** 24-hour `HH:mm`. */
  time?: string;
};

const VALUE_REGEX =
  /^(\d{4}-\d{2}-\d{2})(?: ([01]\d|2[0-3]):([0-5]\d))?(?: \[remind:([a-z0-9-]+)\])?$/;
const DAY_MS = 86_400_000;
// Reminders without a time fire in the morning of their day.
const DEFAULT_REMINDER_TIME = '09:00';

const isReminderPreset = (value: string): value is ReminderPreset =>
  REMINDER_PRESETS.some((preset) => preset.value === value);

const formatTimeLabel = (time: string) => {
  const [hours, minutes] = time.split(':').map(Number);
  const period = hours < 12 ? 'AM' : 'PM';

  return `${hours % 12 === 0 ? 12 : hours % 12}:${String(minutes).padStart(2, '0')} ${period}`;
};

export const TIME_OPTIONS = Array.from({ length: 48 }, (_, index) => {
  const value = `${String(Math.floor(index / 2)).padStart(2, '0')}:${index % 2 === 0 ? '00' : '30'}`;

  return { label: formatTimeLabel(value), value };
});

/** Returns `undefined` for authored text that is not a date chip value. */
export const parseDateReminderValue = (
  value: string
): DateReminderValue | undefined => {
  const match = VALUE_REGEX.exec(value.trim());

  if (!match || !parseCanonicalDateValue(match[1])) return undefined;

  const [, date, hours, minutes, remind] = match;

  if (remind !== undefined && !isReminderPreset(remind)) return undefined;

  return {
    date,
    ...(hours === undefined ? {} : { time: `${hours}:${minutes}` }),
    ...(remind === undefined ? {} : { remind }),
  };
};

export const formatDateReminderValue = ({
  date,
  remind,
  time,
}: DateReminderValue) =>
  [date, time, remind ? `[remind:${remind}]` : undefined]
    .filter(Boolean)
    .join(' ');

export const createTomorrowReminderValue = (now = new Date()) =>
  formatDateReminderValue({
    date: formatDateValue(
      new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 12)
    ),
    remind: 'on-day',
    time: DEFAULT_REMINDER_TIME,
  });

const RELATIVE_DAYS: Partial<Record<number, string>> = {
  [-1]: 'Yesterday',
  0: 'Today',
  1: 'Tomorrow',
};

const longDateFormat = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'long',
  timeZone: 'UTC',
});

/**
 * Chip text such as `Today`, `Tomorrow 9:00 AM` or `December 5, 2026`.
 * `relative: false` always prints the full date, for server renders that
 * outlive the day they were made.
 */
export const formatDateChipLabel = (
  value: string,
  { now, relative = true }: { now?: Date; relative?: boolean } = {}
) => {
  const parsed = parseDateReminderValue(value);

  if (!parsed) return value;

  const day = Date.parse(parsed.date);
  const dateLabel =
    (relative
      ? RELATIVE_DAYS[
          (day - Date.parse(formatDateValue(now ?? new Date()))) / DAY_MS
        ]
      : undefined) ?? longDateFormat.format(day);

  return parsed.time
    ? `${dateLabel} ${formatTimeLabel(parsed.time)}`
    : dateLabel;
};

export const formatReminderPresetLabel = (preset: ReminderPreset) =>
  REMINDER_PRESETS.find((entry) => entry.value === preset)?.label ?? preset;

export const isReminderActive = (value: string) =>
  parseDateReminderValue(value)?.remind !== undefined;

/** Local time the event happens: its time, or the end of its day. */
const eventTime = ({ date, time }: DateReminderValue) => {
  const [year, month, day] = date.split('-').map(Number);

  if (!time) return new Date(year, month - 1, day + 1).getTime() - 1;

  const [hours, minutes] = time.split(':').map(Number);

  return new Date(year, month - 1, day, hours, minutes).getTime();
};

/** A reminder is past due once its event has passed. */
export const isReminderPastDue = (value: string, now = new Date()) => {
  const parsed = parseDateReminderValue(value);

  return parsed?.remind !== undefined && eventTime(parsed) < now.getTime();
};
