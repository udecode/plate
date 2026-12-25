'use client';

import { CheckIcon, PencilIcon, PlusIcon, XIcon } from 'lucide-react';
import {
  createDatabaseKey,
  type DatabaseAutofillAction,
  type DatabaseEdit,
  type DatabasePerson,
  type DatabaseRow,
  defaultStatusOptions,
  linkHref,
  MAX_NAME_LENGTH,
  MAX_TEXT_LENGTH,
  OPTION_COLORS,
  type OptionColor,
  readCell,
  type SelectOption,
  type SelectProperty,
  VALUE_TYPES,
  type ValueProperty,
  type ValueType,
} from 'platejs/database';
import { isComposingKeyEvent } from 'platejs/dom';
import { type ReactElement, useLayoutEffect, useRef, useState } from 'react';

import { cn } from '@/lib/utils';
import {
  FloatingPopover,
  FloatingPopoverContent,
  FloatingPopoverTrigger,
} from '@/registry/components/editor/floating-popover';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

import { AI_ACTIONS, defaultPropertyAI } from './database-autofill';
import {
  CellText,
  type EditEnd,
  FileChip,
  moveMenuFocusByArrow,
  OPTION_CLASSES,
  OptionTag,
  PersonChip,
  PROPERTY_TYPES,
  resolvePerson,
  stopNonEscapeKeys,
} from './database-cell';

const inputClassName =
  'w-full min-w-0 select-text bg-transparent outline-none placeholder:text-muted-foreground';

export function selectedOptions(property: SelectProperty, row: DatabaseRow) {
  const view = readCell(property, row.cells[property.id]);

  if (view.type === 'select' || view.type === 'status') {
    return view.value ? [view.value] : [];
  }

  return view.type === 'multi-select' ? view.value : [];
}

function SelectPicker({
  edit,
  onClose,
  property,
  query: initialQuery,
  row,
}: {
  edit: DatabaseEdit;
  onClose: () => void;
  property: SelectProperty;
  query: string;
  row: DatabaseRow;
}) {
  const [query, setQuery] = useState(initialQuery);
  const input = useRef<HTMLInputElement>(null);
  const selected = new Set(
    selectedOptions(property, row).map((option) => option.id)
  );
  const multi = property.type === 'multi-select';
  const status = property.type === 'status';
  const search = query.trim().toLowerCase();
  const matches = property.options.filter((option) =>
    option.name.toLowerCase().includes(search)
  );
  const exact = property.options.find(
    (option) => option.name.toLowerCase() === search
  );

  const write = (ids: string[]) =>
    edit.write([
      { cells: { [property.id]: ids.length > 0 ? ids : null }, rowId: row.id },
    ]);

  const toggle = (optionId: string) => {
    if (selected.has(optionId)) {
      write([...selected].filter((id) => id !== optionId));
    } else {
      write(multi ? [...selected, optionId] : [optionId]);
    }
    if (!multi) onClose();
  };

  const create = () => {
    const name = query.trim();

    if (!name) return;

    const option: SelectOption = {
      color: OPTION_COLORS[property.options.length % OPTION_COLORS.length],
      id: createDatabaseKey(),
      name,
    };

    if (
      edit.changeSchema({ option, propertyId: property.id, type: 'addOption' })
    ) {
      write(multi ? [...selected, option.id] : [option.id]);
    }
    setQuery('');
    if (!multi) onClose();
  };

  useLayoutEffect(() => {
    const element = input.current;

    element?.focus({ preventScroll: true });
    element?.setSelectionRange(element.value.length, element.value.length);
  }, []);

  const [editingOption, setEditingOption] = useState<{
    color: OptionColor;
    id: string;
    name: string;
  } | null>(null);

  const commitOptionEdit = () => {
    if (!editingOption) return;

    const trimmed = editingOption.name.trim();

    if (trimmed.length > 0) {
      edit.changeSchema({
        color: editingOption.color,
        name: trimmed,
        optionId: editingOption.id,
        propertyId: property.id,
        type: 'updateOption',
      });
    }
    setEditingOption(null);
  };

  return (
    <>
      <input
        className={cn(
          inputClassName,
          'min-h-12 border-b border-border px-2 py-1.5 md:min-h-0 pointer-coarse:min-h-12 pointer-coarse:text-base'
        )}
        maxLength={MAX_NAME_LENGTH}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          stopNonEscapeKeys(event);

          if (event.key !== 'Enter' || isComposingKeyEvent(event)) {
            return;
          }

          event.preventDefault();

          if (exact) toggle(exact.id);
          else create();
        }}
        placeholder="Search or create an option"
        ref={input}
        value={query}
      />
      <div className="max-h-60 overflow-y-auto py-1">
        {matches.map((option) =>
          editingOption?.id === option.id ? (
            <div
              className="space-y-2 rounded bg-muted/60 p-2"
              data-option-editor=""
              key={option.id}
            >
              <input
                aria-label="Option name"
                autoFocus
                className="min-h-12 w-full rounded border border-input bg-background px-2 py-1 text-xs outline-none focus:ring-2 focus:ring-ring md:min-h-0 pointer-coarse:min-h-12 pointer-coarse:text-base"
                maxLength={MAX_NAME_LENGTH}
                onChange={(event) =>
                  setEditingOption((current) =>
                    current ? { ...current, name: event.target.value } : null
                  )
                }
                onKeyDown={(event) => {
                  stopNonEscapeKeys(event);
                  if (event.key === 'Enter' && !isComposingKeyEvent(event)) {
                    event.preventDefault();
                    commitOptionEdit();
                  } else if (event.key === 'Escape') {
                    event.preventDefault();
                    setEditingOption(null);
                  }
                }}
                type="text"
                value={editingOption.name}
              />
              <div className="grid grid-cols-3 gap-1 md:flex md:flex-wrap pointer-coarse:grid">
                {OPTION_COLORS.map((color) => (
                  <button
                    aria-label={`Color ${color}`}
                    aria-pressed={editingOption.color === color}
                    className={cn(
                      'min-h-12 rounded px-1.5 py-0.5 text-xs capitalize md:min-h-0 pointer-coarse:min-h-12',
                      OPTION_CLASSES[color],
                      editingOption.color === color && 'ring-2 ring-ring'
                    )}
                    key={color}
                    onClick={() =>
                      setEditingOption((current) =>
                        current ? { ...current, color } : null
                      )
                    }
                    type="button"
                  >
                    {color}
                  </button>
                ))}
              </div>
              <div className="flex justify-end gap-1">
                <button
                  className="min-h-12 rounded px-2 py-0.5 text-xs text-muted-foreground hover:bg-accent md:min-h-0 pointer-coarse:min-h-12"
                  onClick={() => setEditingOption(null)}
                  type="button"
                >
                  Cancel
                </button>
                <button
                  className="min-h-12 min-w-12 rounded bg-primary px-2 py-0.5 text-xs text-primary-foreground hover:opacity-90 md:min-h-0 md:min-w-0 pointer-coarse:min-h-12 pointer-coarse:min-w-12"
                  onClick={commitOptionEdit}
                  type="button"
                >
                  Save
                </button>
              </div>
            </div>
          ) : (
            <div
              className="group relative flex items-center gap-1 rounded px-2 focus-within:bg-accent hover:bg-accent md:py-1 pointer-coarse:py-0 pointer-coarse:pr-0 [@media(hover:none)]:pr-0"
              key={option.id}
            >
              <button
                className="flex min-h-12 min-w-0 flex-1 items-center gap-2 text-left md:min-h-0 pointer-coarse:min-h-12"
                onClick={() => toggle(option.id)}
                type="button"
              >
                <OptionTag option={option} status={status} />
                {selected.has(option.id) && (
                  <CheckIcon className="ml-auto size-3.5 shrink-0 text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:group-focus-within:invisible [@media(hover:hover)_and_(pointer:fine)]:group-hover:invisible" />
                )}
              </button>
              <div className="pointer-events-none absolute inset-y-0 right-1.5 flex items-center gap-1 rounded bg-accent pl-1.5 opacity-0 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:static pointer-coarse:shrink-0 pointer-coarse:bg-transparent pointer-coarse:pl-0 pointer-coarse:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:static [@media(hover:none)]:shrink-0 [@media(hover:none)]:bg-transparent [@media(hover:none)]:pl-0 [@media(hover:none)]:opacity-100">
                <button
                  aria-label={`Edit option ${option.name}`}
                  className="inline-flex size-12 shrink-0 items-center justify-center text-muted-foreground hover:text-foreground md:size-auto pointer-coarse:size-12"
                  data-arrow-skip=""
                  onClick={() =>
                    setEditingOption({
                      color: option.color,
                      id: option.id,
                      name: option.name,
                    })
                  }
                  type="button"
                >
                  <PencilIcon className="size-3" />
                </button>
                <button
                  aria-label={`Delete option ${option.name}`}
                  className="inline-flex size-12 shrink-0 items-center justify-center text-muted-foreground hover:text-foreground md:size-auto pointer-coarse:size-12"
                  data-arrow-skip=""
                  onClick={() =>
                    edit.changeSchema({
                      optionId: option.id,
                      propertyId: property.id,
                      type: 'deleteOption',
                    })
                  }
                  type="button"
                >
                  <XIcon className="size-3.5" />
                </button>
              </div>
            </div>
          )
        )}
        {query.trim() && !exact && (
          <button
            className="flex min-h-12 w-full items-center gap-2 rounded px-2 py-1 text-left hover:bg-accent md:min-h-0 pointer-coarse:min-h-12"
            onClick={create}
            type="button"
          >
            <PlusIcon className="size-3.5" />
            Create{' '}
            <OptionTag
              option={{ color: 'gray', id: '', name: query.trim() }}
              status={status}
            />
          </button>
        )}
      </div>
    </>
  );
}

export function SelectCell({
  edit,
  onClose,
  onOpen,
  open,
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
  property: SelectProperty;
  query: string;
  returnFocus: boolean;
  row: DatabaseRow;
  stretch?: boolean;
  triggerTabIndex?: number;
}) {
  return (
    <FloatingPopover
      isInside={(target) => Boolean(target.closest('[data-option-editor]'))}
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
            'flex min-h-12 w-full min-w-0 flex-wrap content-center items-center gap-1 overflow-hidden py-1.5 text-left md:min-h-6 md:py-0 pointer-coarse:min-h-12 pointer-coarse:py-1.5',
            stretch && 'after:absolute after:inset-0'
          )}
          onClick={(event) => {
            if (event.shiftKey) event.preventDefault();
          }}
          tabIndex={triggerTabIndex}
          type="button"
        >
          {selectedOptions(property, row).map((option) => (
            <OptionTag
              key={option.id}
              option={option}
              status={property.type === 'status'}
            />
          ))}
        </button>
      </FloatingPopoverTrigger>
      <FloatingPopoverContent
        align="start"
        className="p-1"
        onEscapeKeyDown={(event) => {
          event.preventDefault();
          if (
            event.target instanceof Element &&
            event.target.closest('[data-option-editor]')
          ) {
            return;
          }
          onClose('stay');
        }}
        onFinalFocus={(event) => {
          if (!returnFocus) event.preventDefault();
        }}
        onInitialFocus={(event) => {
          event.preventDefault();
        }}
        onKeyDownCapture={(event) => {
          if (
            event.target instanceof Element &&
            event.target.closest('[data-option-editor]')
          ) {
            return;
          }
          if (event.key === 'Tab' && !isComposingKeyEvent(event)) {
            event.preventDefault();
            onClose(event.shiftKey ? 'left' : 'right');
          } else {
            moveMenuFocusByArrow(event);
          }
        }}
      >
        <SelectPicker
          edit={edit}
          onClose={() => onClose('stay')}
          property={property}
          query={query}
          row={row}
        />
      </FloatingPopoverContent>
    </FloatingPopover>
  );
}

/** Add a property of `type`, seeding status options or an AI rule. */
export function addProperty(
  edit: DatabaseEdit,
  type: ValueType,
  action?: DatabaseAutofillAction
) {
  const meta = action
    ? AI_ACTIONS.find((item) => item.action === action)
    : undefined;

  return edit.changeSchema({
    property: {
      id: createDatabaseKey(),
      name: meta?.propertyName ?? PROPERTY_TYPES[type].label,
      options: type === 'status' ? defaultStatusOptions() : [],
      type,
      ...(action ? { ai: defaultPropertyAI(action) } : {}),
    },
    type: 'addProperty',
  });
}

const tileClassName =
  'flex min-h-12 min-w-0 items-center gap-2 rounded px-2 py-1.5 text-left text-sm transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none md:min-h-0 pointer-coarse:min-h-12 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground';

/** Popover listing AI autofill quick creators and every property type. */
export function AddPropertyMenu({
  children,
  edit,
}: {
  children: ReactElement;
  edit: DatabaseEdit;
}) {
  const [open, setOpen] = useState(false);
  const create = (type: ValueType, action?: DatabaseAutofillAction) => {
    addProperty(edit, type, action);
    setOpen(false);
  };

  return (
    <FloatingPopover onOpenChange={setOpen} open={open}>
      <FloatingPopoverTrigger>{children}</FloatingPopoverTrigger>
      <FloatingPopoverContent
        align="end"
        className="max-h-[min(70vh,28rem)] w-80 overflow-y-auto overscroll-contain p-1.5"
        data-add-property=""
        onKeyDownCapture={moveMenuFocusByArrow}
      >
        <p className="flex items-center gap-1.5 px-2 pt-0.5 pb-1 text-xs text-muted-foreground">
          <PlateAiIcon className="size-3.5" />
          AI autofill
        </p>
        <div className="grid grid-cols-1 gap-0.5">
          {AI_ACTIONS.map((item) => (
            <button
              className={tileClassName}
              key={item.action}
              onClick={() => create(item.propertyType, item.action)}
              type="button"
            >
              {item.icon}
              <span className="flex min-w-0 flex-col">
                <span className="truncate">{item.label}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {item.description}
                </span>
              </span>
            </button>
          ))}
        </div>
        <div className="my-1.5 border-t border-border" />
        <p className="px-2 pb-1 text-xs text-muted-foreground">Type</p>
        <div className="grid grid-cols-2 gap-0.5">
          {VALUE_TYPES.map((type) => (
            <button
              className={tileClassName}
              key={type}
              onClick={() => create(type)}
              type="button"
            >
              {PROPERTY_TYPES[type].icon}
              <span className="truncate">{PROPERTY_TYPES[type].label}</span>
            </button>
          ))}
        </div>
      </FloatingPopoverContent>
    </FloatingPopover>
  );
}

const pickerInputClassName =
  'min-h-12 w-full min-w-0 border-b border-border bg-transparent px-2 py-1.5 text-sm outline-none select-text placeholder:text-muted-foreground md:min-h-0 pointer-coarse:min-h-12 pointer-coarse:text-base';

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
          stopNonEscapeKeys(event);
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
            className="flex min-h-12 w-full items-center gap-2 rounded px-2 py-1 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none md:min-h-0 pointer-coarse:min-h-12"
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
            className="flex min-h-12 w-full items-center gap-2 rounded px-2 py-1 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none md:min-h-0 pointer-coarse:min-h-12"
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
          className="h-12 w-full min-w-0 rounded border border-input bg-background px-2 text-xs outline-none select-text placeholder:text-muted-foreground focus:ring-2 focus:ring-ring md:h-7 pointer-coarse:h-12 pointer-coarse:text-base"
          disabled={files.length >= MAX_FILES}
          maxLength={MAX_TEXT_LENGTH}
          onChange={(event) => {
            setDraft(event.target.value);
            setInvalid(false);
          }}
          onKeyDown={(event) => {
            stopNonEscapeKeys(event);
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
          className="h-12 min-w-12 shrink-0 rounded bg-primary px-2 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50 md:h-7 md:min-w-0 pointer-coarse:h-12 pointer-coarse:min-w-12"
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
      {property.type === 'files' ? (
        <div
          className={cn(
            'flex min-h-12 w-full min-w-0 flex-wrap content-center items-center gap-1 py-1.5 md:min-h-6 md:py-0 pointer-coarse:min-h-12 pointer-coarse:py-1.5',
            !stretch && 'relative'
          )}
        >
          <FloatingPopoverTrigger>
            <button
              aria-label={`${property.name}, ${row.title || 'Untitled'}`}
              className="absolute inset-0"
              onClick={(event) => {
                if (event.shiftKey) event.preventDefault();
              }}
              tabIndex={triggerTabIndex}
              type="button"
            />
          </FloatingPopoverTrigger>
          <CellText people={people} property={property} row={row} />
        </div>
      ) : (
        <FloatingPopoverTrigger>
          <button
            aria-label={`${property.name}, ${row.title || 'Untitled'}`}
            className={cn(
              'flex min-h-12 w-full min-w-0 flex-wrap content-center items-center gap-1 py-1.5 text-left md:min-h-6 md:py-0 pointer-coarse:min-h-12 pointer-coarse:py-1.5',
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
      )}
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
            moveMenuFocusByArrow(event);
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
