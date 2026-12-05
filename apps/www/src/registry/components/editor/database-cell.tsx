'use client';

import { ExternalLinkIcon } from 'lucide-react';
import {
  type Cell,
  type DatabaseEdit,
  type DatabaseRow,
  linkHref,
  MAX_TEXT_LENGTH,
  MAX_TITLE_LENGTH,
  readCell,
  type ValueProperty,
} from 'platejs/database';
import { useLayoutEffect, useRef, useState } from 'react';

import { cn } from '@/lib/utils';

export type EditEnd = 'blur' | 'down' | 'left' | 'right' | 'stay';

type Draft = {
  commit: (text: string) => boolean | 'invalid';
  label: string;
  type: 'date' | 'text' | 'url';
  value: string;
  inputMode?: 'decimal';
  maxLength?: number;
  placeholder?: string;
};

function draftFor(
  edit: DatabaseEdit,
  property: ValueProperty | { type: 'title' },
  row: DatabaseRow
): Draft | null {
  if (property.type === 'title') {
    return {
      commit: (text) => edit.write([{ rowId: row.id, title: text }]),
      label: 'Name',
      maxLength: MAX_TITLE_LENGTH,
      placeholder: 'Untitled',
      type: 'text',
      value: row.title ?? '',
    };
  }

  const view = readCell(property, row.cells[property.id]);
  const label = `${property.name}, ${row.title || 'Untitled'}`;
  const save = (cell: Cell | null) =>
    edit.write([{ cells: { [property.id]: cell }, rowId: row.id }]);

  switch (view.type) {
    case 'date': {
      return {
        commit: (text) => save(text || null),
        label,
        type: 'date',
        value: view.value ?? '',
      };
    }
    case 'number': {
      return {
        commit: (text) => {
          const trimmed = text.trim();
          const number = Number(trimmed.replace(',', '.'));

          if (trimmed === '') return save(null);
          if (Number.isFinite(number)) return save(number);

          return 'invalid';
        },
        inputMode: 'decimal',
        label,
        type: 'text',
        value: view.value === null ? '' : String(view.value),
      };
    }
    case 'text':
    case 'url': {
      return {
        commit: (text) => save(text || null),
        label,
        maxLength: MAX_TEXT_LENGTH,
        type: view.type === 'url' ? 'url' : 'text',
        value: view.value ?? '',
      };
    }
    default: {
      return null;
    }
  }
}

export function canEditAsText(property: ValueProperty | { type: 'title' }) {
  return (
    property.type === 'title' ||
    property.type === 'date' ||
    property.type === 'number' ||
    property.type === 'text' ||
    property.type === 'url'
  );
}

export function CellEditor({
  edit,
  onEnd,
  property,
  row,
  text,
}: {
  edit: DatabaseEdit;
  onEnd: (end: EditEnd) => void;
  property: ValueProperty | { type: 'title' };
  row: DatabaseRow;
  text: string | null;
}) {
  const [draft] = useState(() => draftFor(edit, property, row));
  const [invalid, setInvalid] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const ended = useRef(false);

  useLayoutEffect(() => {
    const element = input.current;

    if (!element) return;
    element.focus();
    if (element.type !== 'date') {
      element.setSelectionRange(element.value.length, element.value.length);
    }
  }, []);

  if (!draft) return null;

  const end = (value: string, to: EditEnd, revert: boolean) => {
    if (ended.current) return;
    if (value !== draft.value) {
      const saved = draft.commit(value);

      if (saved !== true && !revert) {
        setInvalid(saved === 'invalid');

        return;
      }
    }

    ended.current = true;
    onEnd(to);
  };

  return (
    <div>
      <input
        aria-invalid={invalid || undefined}
        aria-label={draft.label}
        className={cn(
          'w-full min-w-0 bg-transparent outline-none select-text placeholder:text-muted-foreground',
          property.type === 'number' && 'text-right',
          property.type === 'title' && 'font-medium'
        )}
        defaultValue={
          draft.type === 'date' ? draft.value : (text ?? draft.value)
        }
        inputMode={draft.inputMode}
        maxLength={draft.maxLength}
        onBlur={(event) => {
          if (document.hasFocus()) {
            end(event.currentTarget.value, 'blur', true);
          }
        }}
        onChange={() => setInvalid(false)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) {
            return;
          }

          const { value } = event.currentTarget;

          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            end(value, 'down', false);
          } else if (event.key === 'Tab') {
            event.preventDefault();
            end(value, event.shiftKey ? 'left' : 'right', false);
          } else if (event.key === 'Escape') {
            event.preventDefault();
            end(draft.value, 'stay', true);
          }
        }}
        placeholder={draft.placeholder}
        ref={input}
        type={draft.type}
      />
      {invalid && (
        <p className="text-xs text-destructive">
          Not a number. Press Escape to keep the old value.
        </p>
      )}
    </div>
  );
}

export function CellText({
  property,
  row,
}: {
  property: ValueProperty;
  row: DatabaseRow;
}) {
  const view = readCell(property, row.cells[property.id]);

  switch (view.type) {
    case 'date': {
      return <span>{view.value ?? ''}</span>;
    }
    case 'number': {
      return (
        <span className="block text-right">
          {view.value === null ? '' : String(view.value)}
        </span>
      );
    }
    case 'text': {
      return <span className="whitespace-pre-wrap">{view.value ?? ''}</span>;
    }
    case 'url': {
      const href = linkHref(view.value);

      return (
        <span className="flex items-center gap-1">
          <span className="min-w-0 truncate">{view.value ?? ''}</span>
          {href && (
            <a
              aria-label={`Open ${href}`}
              className="shrink-0 text-muted-foreground hover:text-foreground"
              href={href}
              onClick={(event) => event.stopPropagation()}
              rel="noreferrer noopener"
              tabIndex={-1}
              target="_blank"
            >
              <ExternalLinkIcon className="size-3.5" />
            </a>
          )}
        </span>
      );
    }
    default: {
      return null;
    }
  }
}
