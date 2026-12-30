'use no memo';

import { cn } from 'cn';
import { AlarmClockIcon } from 'lucide-react';
import { DatePlugin } from 'platejs';
import { type EditorElementProps, EditorElement } from 'platejs/static';

import {
  formatDateChipLabel,
  isReminderActive,
} from '@/registry/lib/date-reminder';

export function DateElementStatic(props: EditorElementProps) {
  const { element } = props;
  const value = typeof element.value === 'string' ? element.value : '';
  const reminder = isReminderActive(value);

  return (
    <EditorElement as="span" className="inline-block" {...props}>
      <span
        className={cn(
          'w-fit rounded-sm px-1',
          reminder
            ? 'inline-flex items-center gap-1 bg-blue-500/10 text-blue-700 dark:bg-blue-500/15 dark:text-blue-400'
            : 'bg-muted text-muted-foreground'
        )}
      >
        {reminder ? <AlarmClockIcon className="size-3.5 shrink-0" /> : null}
        {formatDateChipLabel(value, { relative: false })}
      </span>
      {props.children}
    </EditorElement>
  );
}

export const BaseDateKit = [
  DatePlugin.configure({ component: DateElementStatic }),
];
