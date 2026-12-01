'use client';

import { cn } from 'cn';
import { formatDateValue, parseCanonicalDateValue } from 'platejs/date';
import { DatePlugin } from 'platejs/date/react';
import {
  type EditorElementProps,
  EditorElement,
  useEditorReadOnly,
} from 'platejs/react';
import * as React from 'react';

import { Calendar } from '@/components/ui/calendar';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { inlineSuggestionVariants } from '@/registry/lib/inline-suggestion';

const DAY_MS = 86_400_000;
const RELATIVE_DAYS: Partial<Record<number, string>> = {
  [-1]: 'Yesterday',
  0: 'Today',
  1: 'Tomorrow',
};
const dateFormat = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'long',
  timeZone: 'UTC',
});

const getDateLabel = (value: string) => {
  if (!parseCanonicalDateValue(value)) return value;

  const day = Date.parse(value);
  const today = Date.parse(formatDateValue(new Date()));

  return RELATIVE_DAYS[(day - today) / DAY_MS] ?? dateFormat.format(day);
};

export function DateElement(props: EditorElementProps<typeof DatePlugin>) {
  const { editor, element } = props;
  const readOnly = useEditorReadOnly();
  const openRef = React.useRef(false);
  const openAtPointerDownRef = React.useRef(false);
  const pickedRef = React.useRef(false);
  const [open, setOpen] = React.useState(false);
  const selectedDate = parseCanonicalDateValue(element.value);
  const year = new Date().getFullYear();
  const selectedYear = selectedDate?.getFullYear() ?? year;
  const setOpenState = React.useCallback((nextOpen: boolean) => {
    openRef.current = nextOpen;
    setOpen(nextOpen);
  }, []);
  const className = cn(
    'w-fit rounded-sm bg-muted px-1 text-muted-foreground',
    inlineSuggestionVariants({ on: 'parent' })
  );
  const label = getDateLabel(element.value);

  return (
    <EditorElement
      {...props}
      className="inline-block"
      attributes={{
        ...props.attributes,
        contentEditable: false,
      }}
    >
      {readOnly ? (
        <span className={className}>{label}</span>
      ) : (
        <Popover open={open} onOpenChange={setOpenState}>
          <PopoverTrigger
            className={cn('cursor-pointer', className)}
            contentEditable={false}
            draggable={!open}
            onClick={(event) => {
              const beganOpen =
                event.detail === 0
                  ? openRef.current
                  : openAtPointerDownRef.current;

              if (beganOpen) return;

              event.preventDefault();
              pickedRef.current = false;
              setOpenState(true);
            }}
            onFocus={() => {
              if (!pickedRef.current) return;

              // The popover returns focus to the chip on close; after a
              // picked day, hand typing back to the caret after the date.
              pickedRef.current = false;
              editor.api.dom.focus();
            }}
            onPointerDown={() => {
              openAtPointerDownRef.current = openRef.current;
            }}
            type="button"
          >
            {label}
          </PopoverTrigger>
          <PopoverContent className="w-auto p-0">
            <Calendar
              captionLayout="dropdown"
              defaultMonth={selectedDate}
              endMonth={new Date(Math.max(year + 100, selectedYear), 11)}
              selected={selectedDate}
              startMonth={new Date(Math.min(year - 100, selectedYear), 0)}
              onSelect={(date) => {
                const value = formatDateValue(date);
                const point = editor.read.points.after(element);

                // Move the selection before saving, so undoing the save
                // keeps the caret outside the chip.
                if (point) editor.update.selection.set(point);
                if (value !== element.value) {
                  editor.update.nodes.set({ value }, { at: element });
                }
                pickedRef.current = true;
                setOpenState(false);
              }}
              mode="single"
              autoFocus
              required
            />
          </PopoverContent>
        </Popover>
      )}
      {props.children}
    </EditorElement>
  );
}

export const DateKit = [DatePlugin.configure({ component: DateElement })];
