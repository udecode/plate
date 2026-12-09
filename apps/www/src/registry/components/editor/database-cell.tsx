'use client';

import { autoUpdate } from '@floating-ui/react';
import {
  CalendarIcon,
  CheckIcon,
  CheckSquareIcon,
  CircleDashedIcon,
  ClockIcon,
  ExternalLinkIcon,
  HashIcon,
  HistoryIcon,
  LinkIcon,
  ListIcon,
  PaperclipIcon,
  PlusIcon,
  TagsIcon,
  TextIcon,
  UserIcon,
  XIcon,
} from 'lucide-react';
import {
  type Cell,
  type DatabaseEdit,
  type DatabasePerson,
  type DatabaseRow,
  linkHref,
  MAX_NAME_LENGTH,
  MAX_TEXT_LENGTH,
  MAX_TITLE_LENGTH,
  type OptionColor,
  readCell,
  type SelectOption,
  type ValueProperty,
  type ValueType,
} from 'platejs/database';
import { isComposingKeyEvent } from 'platejs/dom';
import {
  type ChangeEventHandler,
  type ComponentProps,
  type FocusEventHandler,
  type KeyboardEvent,
  type KeyboardEventHandler,
  type ReactNode,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

import { cn } from '@/lib/utils';
import {
  FloatingPopover,
  FloatingPopoverContent,
  FloatingPopoverTrigger,
} from '@/registry/components/editor/floating-popover';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import { resolveOverlayPortalContainer } from '@/registry/components/editor/toolbar-overlay';

export type EditEnd = 'blur' | 'down' | 'left' | 'right' | 'stay';

/** Icon and label for every non-title property type. */
export const PROPERTY_TYPES: Record<
  ValueType,
  { icon: ReactNode; label: string }
> = {
  checkbox: { icon: <CheckSquareIcon />, label: 'Checkbox' },
  'created-time': { icon: <ClockIcon />, label: 'Created time' },
  date: { icon: <CalendarIcon />, label: 'Date' },
  'edited-time': { icon: <HistoryIcon />, label: 'Last edited time' },
  files: { icon: <PaperclipIcon />, label: 'Files & media' },
  'multi-select': { icon: <TagsIcon />, label: 'Multi-select' },
  number: { icon: <HashIcon />, label: 'Number' },
  person: { icon: <UserIcon />, label: 'Person' },
  select: { icon: <ListIcon />, label: 'Select' },
  status: { icon: <CircleDashedIcon />, label: 'Status' },
  text: { icon: <TextIcon />, label: 'Text' },
  url: { icon: <LinkIcon />, label: 'URL' },
};

export const OPTION_CLASSES: Record<OptionColor, string> = {
  blue: 'bg-blue-100 text-blue-900 dark:bg-blue-900/50 dark:text-blue-100',
  brown: 'bg-amber-100 text-amber-950 dark:bg-amber-950/60 dark:text-amber-100',
  gray: 'bg-muted text-foreground',
  green: 'bg-green-100 text-green-900 dark:bg-green-900/50 dark:text-green-100',
  orange:
    'bg-orange-100 text-orange-900 dark:bg-orange-900/50 dark:text-orange-100',
  pink: 'bg-pink-100 text-pink-900 dark:bg-pink-900/50 dark:text-pink-100',
  purple:
    'bg-purple-100 text-purple-900 dark:bg-purple-900/50 dark:text-purple-100',
  red: 'bg-red-100 text-red-900 dark:bg-red-900/50 dark:text-red-100',
  yellow:
    'bg-yellow-100 text-yellow-900 dark:bg-yellow-900/50 dark:text-yellow-100',
};

export const OPTION_DOT_CLASSES: Record<OptionColor, string> = {
  blue: 'bg-blue-500 dark:bg-blue-400',
  brown: 'bg-amber-700 dark:bg-amber-500',
  gray: 'bg-muted-foreground/60',
  green: 'bg-emerald-500 dark:bg-emerald-400',
  orange: 'bg-orange-500 dark:bg-orange-400',
  pink: 'bg-pink-500 dark:bg-pink-400',
  purple: 'bg-purple-500 dark:bg-purple-400',
  red: 'bg-red-500 dark:bg-red-400',
  yellow: 'bg-yellow-500 dark:bg-yellow-400',
};

export function OptionTag({
  className,
  option,
  status = false,
}: {
  option: SelectOption;
  className?: string;
  status?: boolean;
}) {
  return (
    <span
      className={cn(
        'inline-flex max-w-full min-w-0 items-center gap-1.5 rounded px-1.5 py-0.5 text-xs',
        status && 'rounded-full pr-2 pl-1.5',
        OPTION_CLASSES[option.color],
        className
      )}
    >
      {status && (
        <span
          aria-hidden="true"
          className={cn(
            'size-1.5 shrink-0 rounded-full',
            OPTION_DOT_CLASSES[option.color]
          )}
        />
      )}
      <span className="truncate">{option.name}</span>
    </span>
  );
}

const TIMESTAMP_FORMAT = new Intl.DateTimeFormat('en-US', {
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  month: 'short',
  year: 'numeric',
});

const DATE_FORMAT = new Intl.DateTimeFormat('en-US', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
  year: 'numeric',
});

/** Format an ISO timestamp as `Dec 5, 2026, 6:50 PM`. */
export function formatTimestamp(iso: string | null) {
  if (!iso) return '';

  const date = new Date(iso);

  return Number.isNaN(date.getTime()) ? '' : TIMESTAMP_FORMAT.format(date);
}

/** Format a `YYYY-MM-DD` date as `Jan 15, 2026`. */
export function formatDay(day: string | null) {
  if (!day) return '';

  const date = new Date(`${day}T00:00:00Z`);

  return Number.isNaN(date.getTime()) ? day : DATE_FORMAT.format(date);
}

export function personInitial(name: string) {
  return (name.trim()[0] ?? '').toUpperCase();
}

export function resolvePerson(
  value: string,
  people: readonly DatabasePerson[] | undefined
) {
  return (
    people?.find((person) => person.id === value || person.name === value) ?? {
      id: value,
      image: null,
      name: value,
    }
  );
}

export function PersonChip({
  name,
  onRemove,
}: {
  name: string;
  onRemove?: () => void;
}) {
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-1 rounded-full bg-muted py-0.5 pr-2 pl-0.5 text-xs text-foreground">
      <span
        aria-hidden="true"
        className="inline-flex size-4.5 shrink-0 items-center justify-center rounded-full bg-foreground/10 text-xs leading-none font-medium"
      >
        {personInitial(name) || '?'}
      </span>
      <span className="truncate">{name}</span>
      {onRemove && (
        <button
          aria-label={`Remove ${name}`}
          className="-mr-1 shrink-0 rounded-full p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
          data-arrow-skip=""
          onClick={(event) => {
            event.stopPropagation();
            onRemove();
          }}
          type="button"
        >
          <XIcon className="size-3" />
        </button>
      )}
    </span>
  );
}

const IMAGE_EXTENSION = /\.(avif|gif|jpe?g|png|svg|webp)(?:[?#].*)?$/i;

/** Whether a stored file entry can render as an image preview. */
export function isImageSource(value: string) {
  if (value.startsWith('data:image/')) return true;

  return linkHref(value) !== null && IMAGE_EXTENSION.test(value);
}

export function fileName(value: string) {
  if (value.startsWith('data:')) return 'Embedded image';

  try {
    const url = new URL(value);
    const last = url.pathname.split('/').findLast(Boolean);

    return last ? decodeURIComponent(last) : url.hostname;
  } catch {
    return value;
  }
}

export function FileChip({
  onRemove,
  value,
}: {
  value: string;
  onRemove?: () => void;
}) {
  const href = linkHref(value);
  const image = isImageSource(value);
  const content = (
    <>
      {image ? (
        // oxlint-disable-next-line nextjs/no-img-element -- Registry component renders arbitrary user file URLs without a Next.js loader.
        <img
          alt=""
          className="size-4 shrink-0 rounded-sm object-cover"
          src={value}
        />
      ) : (
        <PaperclipIcon className="size-3 shrink-0 text-muted-foreground" />
      )}
      <MiddleTruncate>{fileName(value)}</MiddleTruncate>
    </>
  );

  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-xs text-foreground">
      {href ? (
        <a
          className="relative z-10 inline-flex min-w-0 items-center gap-1 hover:underline"
          href={href}
          onClick={(event) => event.stopPropagation()}
          rel="noreferrer noopener"
          tabIndex={-1}
          target="_blank"
        >
          {content}
        </a>
      ) : (
        <span className="inline-flex min-w-0 items-center gap-1">
          {content}
        </span>
      )}
      {onRemove && (
        <button
          aria-label={`Remove ${fileName(value)}`}
          className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
          data-arrow-skip=""
          onClick={(event) => {
            event.stopPropagation();
            onRemove();
          }}
          type="button"
        >
          <XIcon className="size-3" />
        </button>
      )}
    </span>
  );
}

const commitInputClassName =
  'w-full min-w-0 select-text bg-transparent outline-none placeholder:text-muted-foreground';

const autoResizeTextareaClassName =
  'col-start-1 row-start-1 w-full min-w-0 resize-none overflow-hidden bg-transparent whitespace-pre-wrap outline-none select-text placeholder:text-muted-foreground pointer-coarse:text-base';

const CELL_OVERLAY_MIN_WIDTH = 240;
const CELL_OVERLAY_MAX_HEIGHT = 320;
const CELL_OVERLAY_VIEWPORT_MARGIN = 8;

function stripLineBreaks(value: string, replacement: string) {
  return value.replace(/[\r\n]+/g, replacement);
}

function AutoResizeTextarea({
  'aria-invalid': ariaInvalid,
  'aria-label': ariaLabel,
  autoFocus,
  className,
  maxLength,
  onBlur,
  onChange,
  onKeyDown,
  placeholder,
  textareaRef,
  value,
  wrapClassName = 'break-words',
}: {
  'aria-invalid'?: boolean;
  'aria-label'?: string;
  autoFocus?: boolean;
  className?: string;
  maxLength?: number;
  onBlur?: FocusEventHandler<HTMLTextAreaElement>;
  onChange: ChangeEventHandler<HTMLTextAreaElement>;
  onKeyDown?: KeyboardEventHandler<HTMLTextAreaElement>;
  placeholder?: string;
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
  value: string;
  wrapClassName?: string;
}) {
  return (
    <div className="grid min-h-5 w-full">
      <span
        aria-hidden="true"
        className={cn(
          'invisible col-start-1 row-start-1 min-h-5 whitespace-pre-wrap',
          wrapClassName,
          className
        )}
      >
        {`${value}\u200B`}
      </span>
      <textarea
        aria-invalid={ariaInvalid}
        aria-label={ariaLabel}
        autoFocus={autoFocus}
        className={cn(autoResizeTextareaClassName, wrapClassName, className)}
        maxLength={maxLength}
        onBlur={onBlur}
        onChange={onChange}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        ref={textareaRef}
        rows={1}
        value={value}
      />
    </div>
  );
}

function CellOverlay({
  anchor,
  children,
  textareaRef,
}: {
  anchor: HTMLElement;
  children: ReactNode;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const overlayRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const overlay = overlayRef.current;

    if (!overlay) return undefined;

    const position = () => {
      const rect = anchor.getBoundingClientRect();
      const win = anchor.ownerDocument.defaultView;
      const viewportWidth = win?.innerWidth ?? 0;
      const viewportHeight = win?.innerHeight ?? 0;
      const margin = CELL_OVERLAY_VIEWPORT_MARGIN;
      const maxWidth =
        viewportWidth > margin * 2
          ? viewportWidth - margin * 2
          : Number.POSITIVE_INFINITY;
      const width = Math.min(
        Math.max(rect.width + 1, CELL_OVERLAY_MIN_WIDTH),
        maxWidth
      );
      const left =
        viewportWidth > margin * 2
          ? Math.max(
              margin,
              Math.min(rect.left - 1, viewportWidth - width - margin)
            )
          : rect.left - 1;
      const minHeight = Math.max(rect.height + 1, 32);
      const maxHeight =
        viewportHeight > margin * 2
          ? Math.min(CELL_OVERLAY_MAX_HEIGHT, viewportHeight - margin * 2)
          : CELL_OVERLAY_MAX_HEIGHT;

      overlay.style.left = `${left}px`;
      overlay.style.width = `${width}px`;
      overlay.style.minHeight = `${minHeight}px`;
      overlay.style.maxHeight = `${maxHeight}px`;

      const renderedHeight = Math.min(
        Math.max(overlay.scrollHeight, minHeight),
        maxHeight
      );
      const top =
        viewportHeight > margin * 2
          ? Math.max(
              margin,
              Math.min(rect.top - 1, viewportHeight - renderedHeight - margin)
            )
          : rect.top - 1;

      overlay.style.top = `${top}px`;
    };

    position();

    return autoUpdate(anchor, overlay, position);
  }, [anchor]);

  const portalRoot =
    resolveOverlayPortalContainer(anchor) ?? anchor.ownerDocument.body;

  return createPortal(
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- Overlay padding forwards clicks into the textarea without blurring it.
    <div
      className="fixed z-50 overflow-y-auto rounded-md border border-border bg-popover px-2 py-1.5 text-sm text-popover-foreground shadow-md ring-2 ring-ring/40"
      data-cell-editor=""
      onMouseDown={(event) => {
        if (event.target !== textareaRef.current) {
          event.preventDefault();
          textareaRef.current?.focus();
        }
      }}
      ref={overlayRef}
    >
      {children}
    </div>,
    portalRoot
  );
}

export function CommitInput({
  className,
  keepDraftOnFailure = false,
  multiline = false,
  onCommit,
  onDone,
  value,
  ...props
}: Omit<
  ComponentProps<'input'>,
  'defaultValue' | 'onBlur' | 'onKeyDown' | 'value'
> & {
  keepDraftOnFailure?: boolean;
  multiline?: boolean;
  onCommit: (value: string) => unknown;
  onDone?: () => void;
  value: string;
}) {
  if (multiline) {
    return (
      <CommitTextarea
        aria-label={props['aria-label']}
        autoFocus={props.autoFocus}
        className={className}
        keepDraftOnFailure={keepDraftOnFailure}
        key={value}
        maxLength={props.maxLength}
        onCommit={onCommit}
        onDone={onDone}
        placeholder={props.placeholder}
        value={value}
      />
    );
  }

  return (
    <input
      {...props}
      className={cn(commitInputClassName, className)}
      defaultValue={value}
      key={value}
      onBlur={(event) => {
        const input = event.currentTarget;

        if (input.value !== value && onCommit(input.value) === false) {
          if (keepDraftOnFailure) return;

          input.value = value;
        }
        onDone?.();
      }}
      onKeyDown={(event) => {
        event.stopPropagation();

        if (isComposingKeyEvent(event)) return;
        if (event.key === 'Escape') event.currentTarget.value = value;
        if (event.key === 'Enter' || event.key === 'Escape') {
          event.currentTarget.blur();
        }
      }}
    />
  );
}

function CommitTextarea({
  'aria-label': ariaLabel,
  autoFocus,
  className,
  keepDraftOnFailure,
  maxLength,
  onCommit,
  onDone,
  placeholder,
  value,
}: {
  'aria-label'?: string;
  autoFocus?: boolean;
  className?: string;
  keepDraftOnFailure: boolean;
  maxLength?: number;
  onCommit: (value: string) => unknown;
  onDone?: () => void;
  placeholder?: string;
  value: string;
}) {
  const [draft, setDraft] = useState(value);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const revertedRef = useRef(false);

  useLayoutEffect(() => {
    const element = textareaRef.current;

    if (!autoFocus || !element) return;
    element.focus();
    element.setSelectionRange(element.value.length, element.value.length);
  }, [autoFocus]);

  return (
    <AutoResizeTextarea
      aria-label={ariaLabel}
      className={className}
      maxLength={maxLength}
      onBlur={() => {
        const next = revertedRef.current ? value : stripLineBreaks(draft, ' ');

        revertedRef.current = false;
        if (next !== value && onCommit(next) === false) {
          if (keepDraftOnFailure) return;

          setDraft(value);
        }
        onDone?.();
      }}
      onChange={(event) => {
        const raw = event.currentTarget.value;
        const composing = (event.nativeEvent as InputEvent).isComposing;

        setDraft(composing ? raw : stripLineBreaks(raw, ' '));
      }}
      onKeyDown={(event) => {
        event.stopPropagation();

        if (isComposingKeyEvent(event)) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          revertedRef.current = true;
          setDraft(value);
          event.currentTarget.blur();
        } else if (event.key === 'Enter') {
          event.preventDefault();
          event.currentTarget.blur();
        }
      }}
      placeholder={placeholder}
      textareaRef={textareaRef}
      value={draft}
    />
  );
}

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

  const view = readCell(property, row.cells[property.id], row);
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

export function canWrapInEditor(property: ValueProperty | { type: 'title' }) {
  return (
    property.type === 'text' ||
    property.type === 'title' ||
    property.type === 'url'
  );
}

export function CellEditor({
  anchor,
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
  anchor?: HTMLElement | null;
}) {
  const [draft] = useState(() => draftFor(edit, property, row));
  const [value, setValue] = useState(() =>
    draft ? (draft.type === 'date' ? draft.value : (text ?? draft.value)) : ''
  );
  const [invalid, setInvalid] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const ended = useRef(false);
  const wraps = canWrapInEditor(property);
  const allowsNewlines = property.type === 'text';

  useLayoutEffect(() => {
    const element = wraps ? textarea.current : input.current;

    if (!element) return;
    element.focus();
    if (!('type' in element) || element.type !== 'date') {
      element.setSelectionRange(element.value.length, element.value.length);
    }
  }, [wraps]);

  if (!draft) return null;

  const sanitize = (raw: string) =>
    allowsNewlines
      ? raw
      : stripLineBreaks(raw, property.type === 'url' ? '' : ' ');

  const end = (nextValue: string, to: EditEnd, revert: boolean) => {
    if (ended.current) return;

    const normalized = sanitize(nextValue);

    if (normalized !== draft.value) {
      const saved = draft.commit(normalized);

      if (saved !== true && !revert) {
        setInvalid(saved === 'invalid');

        return;
      }
    }

    ended.current = true;
    onEnd(to);
  };

  if (wraps) {
    const editorNode = (
      <AutoResizeTextarea
        aria-invalid={invalid || undefined}
        aria-label={draft.label}
        className={property.type === 'title' ? 'font-medium' : undefined}
        maxLength={draft.maxLength}
        onBlur={(event) => {
          if (document.hasFocus()) {
            end(event.currentTarget.value, 'blur', true);
          }
        }}
        onChange={(event) => {
          const raw = event.currentTarget.value;
          const composing = (event.nativeEvent as InputEvent).isComposing;

          setInvalid(false);
          setValue(composing || allowsNewlines ? raw : sanitize(raw));
        }}
        onKeyDown={(event) => {
          if (isComposingKeyEvent(event)) {
            return;
          }

          const current = event.currentTarget.value;

          if (event.key === 'Enter') {
            if (event.shiftKey && allowsNewlines) return;

            event.preventDefault();
            if (!event.shiftKey) {
              end(current, 'down', false);
            }
          } else if (event.key === 'Tab') {
            event.preventDefault();
            end(current, event.shiftKey ? 'left' : 'right', false);
          } else if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            end(draft.value, 'stay', true);
          }
        }}
        placeholder={draft.placeholder}
        textareaRef={textarea}
        value={value}
        wrapClassName={property.type === 'url' ? 'break-all' : 'break-words'}
      />
    );

    if (anchor) {
      return (
        <CellOverlay anchor={anchor} textareaRef={textarea}>
          {editorNode}
        </CellOverlay>
      );
    }

    return <div>{editorNode}</div>;
  }

  return (
    <div>
      <input
        aria-invalid={invalid || undefined}
        aria-label={draft.label}
        className={cn(
          'w-full min-w-0 bg-transparent outline-none select-text placeholder:text-muted-foreground pointer-coarse:text-base',
          property.type === 'number' && 'text-right tabular-nums'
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
          if (isComposingKeyEvent(event)) {
            return;
          }

          const { value: current } = event.currentTarget;

          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            end(current, 'down', false);
          } else if (event.key === 'Tab') {
            event.preventDefault();
            end(current, event.shiftKey ? 'left' : 'right', false);
          } else if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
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

/** Read-only rendering of any value property, shared by every layout. */
export function CellText({
  people,
  property,
  row,
}: {
  property: ValueProperty;
  row: DatabaseRow;
  people?: readonly DatabasePerson[];
}) {
  const view = readCell(property, row.cells[property.id], row);

  switch (view.type) {
    case 'checkbox': {
      return view.value ? (
        <CheckIcon aria-label="Checked" className="size-3.5" />
      ) : null;
    }
    case 'created-time':
    case 'edited-time': {
      return (
        <span className="text-muted-foreground tabular-nums">
          {formatTimestamp(view.value)}
        </span>
      );
    }
    case 'date': {
      return <span className="tabular-nums">{formatDay(view.value)}</span>;
    }
    case 'files': {
      return view.value.length > 0 ? (
        <span className="flex min-w-0 flex-wrap gap-1">
          {view.value.map((file) => (
            <FileChip key={file} value={file} />
          ))}
        </span>
      ) : null;
    }
    case 'multi-select': {
      return view.value.length > 0 ? (
        <span className="flex min-w-0 flex-wrap gap-1">
          {view.value.map((option) => (
            <OptionTag key={option.id} option={option} />
          ))}
        </span>
      ) : null;
    }
    case 'number': {
      return (
        <span className="block text-right tabular-nums">
          {view.value === null ? '' : view.value.toLocaleString('en-US')}
        </span>
      );
    }
    case 'person': {
      return view.value.length > 0 ? (
        <span className="flex min-w-0 flex-wrap gap-1">
          {view.value.map((value) => (
            <PersonChip key={value} name={resolvePerson(value, people).name} />
          ))}
        </span>
      ) : null;
    }
    case 'select':
    case 'status': {
      return view.value ? (
        <OptionTag option={view.value} status={view.type === 'status'} />
      ) : null;
    }
    case 'text': {
      return (
        <span className="break-words whitespace-pre-wrap">
          {view.value ?? ''}
        </span>
      );
    }
    case 'url': {
      const href = linkHref(view.value);

      return (
        <span className="flex items-center gap-1">
          <span className="min-w-0 truncate">{view.value ?? ''}</span>
          {href && (
            <a
              aria-label={`Open ${href}`}
              className="relative z-10 shrink-0 text-muted-foreground hover:text-foreground"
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

/** Whether a property's cell is empty for the given row. */
export function isCellEmpty(property: ValueProperty, row: DatabaseRow) {
  const view = readCell(property, row.cells[property.id], row);

  if (view.type === 'checkbox') return !view.value;
  if (Array.isArray(view.value)) return view.value.length === 0;

  return view.value === null || view.value === '';
}

function moveFocusByArrow(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;

  const items = [
    ...event.currentTarget.querySelectorAll<HTMLElement>(
      'input, button:not(:disabled):not([data-arrow-skip])'
    ),
  ];
  const index = items.indexOf(event.target as HTMLElement);
  const next = items[index + (event.key === 'ArrowDown' ? 1 : -1)];

  if (index === -1 || !next) return;

  event.preventDefault();
  next.focus();
}

const pickerInputClassName =
  'w-full min-w-0 border-b border-border bg-transparent px-2 py-1.5 text-sm outline-none select-text placeholder:text-muted-foreground pointer-coarse:text-base';

function cellValues(property: ValueProperty, row: DatabaseRow) {
  const view = readCell(property, row.cells[property.id], row);

  return view.type === 'person' || view.type === 'files' ? view.value : [];
}

function PersonPicker({
  edit,
  people,
  property,
  query: initialQuery,
  row,
}: {
  edit: DatabaseEdit;
  people: readonly DatabasePerson[];
  property: ValueProperty;
  query: string;
  row: DatabaseRow;
}) {
  const [query, setQuery] = useState(initialQuery);
  const input = useRef<HTMLInputElement>(null);
  const selected = cellValues(property, row);
  const search = query.trim().toLowerCase();
  const matches = people.filter((person) =>
    person.name.toLowerCase().includes(search)
  );
  const exact =
    people.some((person) => person.name.toLowerCase() === search) ||
    selected.some((name) => name.toLowerCase() === search);

  const write = (next: readonly string[]) =>
    edit.write([
      {
        cells: { [property.id]: next.length > 0 ? [...next] : null },
        rowId: row.id,
      },
    ]);
  const toggle = (name: string) =>
    write(
      selected.includes(name)
        ? selected.filter((value) => value !== name)
        : [...selected, name]
    );

  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
  }, []);

  return (
    <>
      {selected.length > 0 && (
        <div className="flex flex-wrap gap-1 border-b border-border px-2 py-1.5">
          {selected.map((value) => (
            <PersonChip
              key={value}
              name={resolvePerson(value, people).name}
              onRemove={() => toggle(value)}
            />
          ))}
        </div>
      )}
      <input
        aria-label="Search or add a person"
        className={pickerInputClassName}
        maxLength={MAX_NAME_LENGTH}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key !== 'Enter' || isComposingKeyEvent(event)) return;

          event.preventDefault();

          const name = query.trim();
          const match = matches[0];

          if (match && search) toggle(match.name);
          else if (name && !exact) toggle(name);
          setQuery('');
        }}
        placeholder="Search or add a person"
        ref={input}
        value={query}
      />
      <div className="max-h-60 overflow-y-auto p-1">
        {matches.map((person) => (
          <button
            className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
            key={person.id}
            onClick={() => toggle(person.name)}
            type="button"
          >
            <PersonChip name={person.name} />
            {selected.includes(person.name) && (
              <CheckIcon className="ml-auto size-3.5 text-muted-foreground" />
            )}
          </button>
        ))}
        {query.trim() && !exact && (
          <button
            className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
            onClick={() => {
              toggle(query.trim());
              setQuery('');
            }}
            type="button"
          >
            <PlusIcon className="size-3.5" />
            Add <PersonChip name={query.trim()} />
          </button>
        )}
        {matches.length === 0 && !query.trim() && (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">
            Type a name to add someone.
          </p>
        )}
      </div>
    </>
  );
}

const MAX_FILES = 20;
const NO_PEOPLE: readonly DatabasePerson[] = [];

function FilesPicker({
  edit,
  property,
  query: initialQuery,
  row,
}: {
  edit: DatabaseEdit;
  property: ValueProperty;
  query: string;
  row: DatabaseRow;
}) {
  const [draft, setDraft] = useState(initialQuery);
  const [invalid, setInvalid] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const files = cellValues(property, row);

  const write = (next: readonly string[]) =>
    edit.write([
      {
        cells: { [property.id]: next.length > 0 ? [...next] : null },
        rowId: row.id,
      },
    ]);

  const add = () => {
    const value = draft.trim();

    if (!value) return;
    if (!linkHref(value) && !value.startsWith('data:image/')) {
      setInvalid(true);

      return;
    }
    if (!files.includes(value) && write([...files, value])) setDraft('');
  };

  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
  }, []);

  return (
    <>
      {files.length > 0 && (
        <div className="flex flex-col gap-1 border-b border-border p-1.5">
          {files.map((file) => (
            <FileChip
              key={file}
              onRemove={() => write(files.filter((value) => value !== file))}
              value={file}
            />
          ))}
        </div>
      )}
      <div className="flex items-center gap-1 p-1.5">
        <input
          aria-invalid={invalid || undefined}
          aria-label="File or image link"
          className="h-7 w-full min-w-0 rounded border border-input bg-background px-2 text-xs outline-none select-text placeholder:text-muted-foreground focus:ring-2 focus:ring-ring pointer-coarse:text-base"
          disabled={files.length >= MAX_FILES}
          maxLength={MAX_TEXT_LENGTH}
          onChange={(event) => {
            setDraft(event.target.value);
            setInvalid(false);
          }}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === 'Enter' && !isComposingKeyEvent(event)) {
              event.preventDefault();
              add();
            }
          }}
          placeholder="Paste a file or image link"
          ref={input}
          type="url"
          value={draft}
        />
        <button
          className="h-7 shrink-0 rounded bg-primary px-2 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
          disabled={!draft.trim() || files.length >= MAX_FILES}
          onClick={add}
          type="button"
        >
          Add
        </button>
      </div>
      {invalid && (
        <p className="px-2 pb-1.5 text-xs text-destructive">
          Use an http, https, or mailto link.
        </p>
      )}
    </>
  );
}

/** Popover cell editor for `person` and `files` properties. */
export function ListValueCell({
  edit,
  onClose,
  onOpen,
  open,
  people = NO_PEOPLE,
  property,
  query,
  returnFocus,
  row,
  stretch = false,
  triggerTabIndex,
}: {
  edit: DatabaseEdit;
  onClose: (end: EditEnd) => void;
  onOpen: () => void;
  open: boolean;
  property: ValueProperty;
  query: string;
  returnFocus: boolean;
  row: DatabaseRow;
  people?: readonly DatabasePerson[];
  stretch?: boolean;
  triggerTabIndex?: number;
}) {
  return (
    <FloatingPopover
      onOpenChange={(next) => {
        if (next) onOpen();
        else onClose('blur');
      }}
      open={open}
    >
      <FloatingPopoverTrigger>
        <button
          aria-label={`${property.name}, ${row.title || 'Untitled'}`}
          className={cn(
            'flex min-h-6 w-full min-w-0 flex-wrap gap-1 text-left',
            stretch && 'after:absolute after:inset-0'
          )}
          onClick={(event) => {
            if (event.shiftKey) event.preventDefault();
          }}
          tabIndex={triggerTabIndex}
          type="button"
        >
          <CellText people={people} property={property} row={row} />
        </button>
      </FloatingPopoverTrigger>
      <FloatingPopoverContent
        align="start"
        className="w-64 p-0"
        onEscapeKeyDown={(event) => {
          event.preventDefault();
          onClose('stay');
        }}
        onFinalFocus={(event) => {
          if (!returnFocus) event.preventDefault();
        }}
        onInitialFocus={(event) => event.preventDefault()}
        onKeyDownCapture={(event) => {
          if (event.key === 'Tab' && !isComposingKeyEvent(event)) {
            event.preventDefault();
            onClose(event.shiftKey ? 'left' : 'right');
          } else {
            moveFocusByArrow(event);
          }
        }}
      >
        {property.type === 'person' ? (
          <PersonPicker
            edit={edit}
            people={people}
            property={property}
            query={query}
            row={row}
          />
        ) : (
          <FilesPicker
            edit={edit}
            property={property}
            query={query}
            row={row}
          />
        )}
      </FloatingPopoverContent>
    </FloatingPopover>
  );
}
