'use client';

import { PlusIcon } from 'lucide-react';
import { historyOf } from 'platejs';
import {
  type DatabasePerson,
  isReadOnlyPropertyType,
  isSelectProperty,
  linkHref,
  readCell,
  type RecordRow,
  type RecordSource,
  rowId as parseRowId,
  type ValueProperty,
} from 'platejs/database';
import { useDatabaseMetadata, useDatabaseSource } from 'platejs/database/react';
import { isComposingKeyEvent } from 'platejs/dom';
import { useEditor } from 'platejs/react';
import {
  useCallback,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { cn } from '@/lib/utils';

import {
  AutofillButton,
  canAutofill,
  type DatabaseAutofill,
  useDatabaseAutofill,
} from './database-autofill';
import {
  CellCheckbox,
  CellEditor,
  CellText,
  canEditAsText,
  type EditEnd,
  isTyping,
  PROPERTY_TYPES,
  type TableEdit,
  useDraftKey,
} from './database-cell';
import { AddPropertyMenu, ListValueCell, SelectCell } from './database-pickers';
import { useTableEdit } from './database-views';

function useRow(source: RecordSource | null, rowId: string) {
  const subscribe = useCallback(
    (listener: () => void) => source?.subscribe(listener) ?? (() => {}),
    [source]
  );
  const id = parseRowId(rowId);
  const read = () => (id && source?.rows()?.get(id)) || null;

  return useSyncExternalStore(subscribe, read, read);
}

export function DatabaseRowProperties({
  autoUpdating,
  databaseId,
  rowId,
}: {
  databaseId: string;
  rowId: string;
  /** Cells that the host fills by itself right now, as row ids by property id. */
  autoUpdating?: Readonly<Record<string, readonly string[]>>;
}) {
  const source = useDatabaseSource(databaseId);
  const model = useDatabaseMetadata(source).meta?.model;
  const row = useRow(source, rowId);
  const edit = useTableEdit(source);
  const editor = useEditor();
  const list = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const autofill = useDatabaseAutofill(source, edit, autoUpdating);
  const draftKey = useDraftKey(source, rowId);

  if (!model || !row) return null;

  const [, ...properties] = model.properties;

  if (properties.length === 0 && !edit) return null;

  const focusValue = (index: number) => {
    const property = properties[index];

    if (!property) return;
    list.current
      ?.querySelector<HTMLElement>(`[data-property="${property.id}"] button`)
      ?.focus();
  };

  const end = (index: number, to: EditEnd) => {
    setEditing(null);
    if (to === 'blur') return;
    requestAnimationFrame(() => {
      focusValue(
        to === 'right' ? index + 1 : to === 'left' ? index - 1 : index
      );
    });
  };

  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Keyboard shortcut container forwarding undo/redo from property controls.
    <div
      aria-label="Row properties"
      className="flex flex-col py-2 text-sm"
      data-row-properties=""
      role="region"
      onKeyDown={(event) => {
        if (
          event.defaultPrevented ||
          isComposingKeyEvent(event) ||
          isTyping(event.target) ||
          typeof event.key !== 'string'
        ) {
          return;
        }

        const mod = event.metaKey || event.ctrlKey;
        const key = event.key.toLowerCase();
        const redo =
          (mod && event.shiftKey && key === 'z') ||
          (event.ctrlKey && !event.metaKey && !event.shiftKey && key === 'y');
        const undo = mod && !event.shiftKey && key === 'z';

        if (event.altKey || !(undo || redo)) return;

        event.preventDefault();
        event.stopPropagation();
        if (!edit) return;
        const history = historyOf(editor);
        if (!history) return;
        if (redo) {
          if (history.route ? history.route.canRedo() : history.canRedo) {
            history.turn('redo');
          }
        } else if (history.route ? history.route.canUndo() : history.canUndo) {
          history.turn('undo');
        }
      }}
      ref={list}
    >
      {properties.map((property, index) => (
        <div
          className="flex min-h-12 items-start gap-2 md:min-h-8 pointer-coarse:min-h-12"
          data-property={property.id}
          key={property.id}
        >
          <div className="flex min-h-12 w-32 shrink-0 items-center gap-1.5 py-1.5 text-muted-foreground sm:w-40 md:min-h-0 pointer-coarse:min-h-12 [&_svg]:size-3.5 [&_svg]:shrink-0">
            {PROPERTY_TYPES[property.type].icon}
            <span className="truncate">{property.name}</span>
            {property.ai?.autoUpdate && (
              <span
                className="shrink-0 rounded-sm border border-amber-500/40 px-1 text-xs leading-4 font-medium text-amber-700 dark:border-primary/30 dark:text-primary"
                data-autofill-auto-update="on"
                title="AI fills this property again when the page changes"
              >
                Auto
              </span>
            )}
          </div>
          <div className="group/value relative flex min-h-12 min-w-0 flex-1 items-center gap-1 rounded px-1.5 has-[input:focus,textarea:focus]:bg-background has-[input:focus,textarea:focus]:ring-2 has-[input:focus,textarea:focus]:ring-ring/40 md:min-h-0 md:items-start md:py-1 pointer-coarse:min-h-12 pointer-coarse:items-center pointer-coarse:py-0">
            <div className="min-w-0 flex-1">
              <PropertyValue
                edit={edit}
                editing={editing === property.id}
                key={draftKey}
                onEdit={() => setEditing(property.id)}
                onEnd={(to) => end(index, to)}
                people={model.people}
                property={property}
                row={row}
              />
            </div>
            {edit && property.ai && canAutofill(property) && (
              <RowAutofillButton
                autofill={autofill}
                property={property}
                row={row}
              />
            )}
          </div>
        </div>
      ))}
      {edit && (
        <AddPropertyMenu edit={edit}>
          <button
            className="mt-1 flex h-12 w-fit items-center gap-1.5 rounded px-1.5 text-muted-foreground hover:bg-accent hover:text-foreground md:h-8 pointer-coarse:h-12"
            type="button"
          >
            <PlusIcon className="size-3.5" />
            Add a property
          </button>
        </AddPropertyMenu>
      )}
    </div>
  );
}

function RowAutofillButton({
  autofill,
  property,
  row,
}: {
  autofill: DatabaseAutofill;
  property: ValueProperty;
  row: RecordRow;
}) {
  const busy = autofill.isRunning(property.id, row.id);

  return (
    <AutofillButton
      busy={busy}
      className={
        busy
          ? 'relative z-10'
          : 'relative z-10 opacity-0 group-hover/value:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100'
      }
      label={`Run AI autofill for ${property.name}`}
      onRun={() => autofill.run(property, [row])}
    />
  );
}

function PropertyValue({
  edit,
  editing,
  onEdit,
  onEnd,
  people,
  property,
  row,
}: {
  edit: TableEdit | null;
  editing: boolean;
  onEdit: () => void;
  onEnd: (to: EditEnd) => void;
  property: ValueProperty;
  row: RecordRow;
  people?: readonly DatabasePerson[];
}) {
  const checkboxId = useId();

  if (property.type === 'checkbox') {
    const view = readCell(property, row.cells[property.id]);

    return (
      <label
        className={cn(
          'flex min-h-12 w-full items-center md:min-h-5 pointer-coarse:min-h-12',
          edit && 'after:absolute after:inset-0'
        )}
        htmlFor={checkboxId}
      >
        <CellCheckbox
          aria-label={property.name}
          checked={view.type === 'checkbox' && view.value}
          disabled={!edit}
          id={checkboxId}
          onCheckedChange={(checked) =>
            edit?.setRow(row.id, {
              cells: { [property.id]: checked || null },
            })
          }
        />
      </label>
    );
  }
  if (!edit || isReadOnlyPropertyType(property.type)) {
    return (
      <CellText
        numberAlign="left"
        people={people}
        property={property}
        row={row}
      />
    );
  }
  if (isSelectProperty(property)) {
    return (
      <SelectCell
        edit={edit}
        onClose={onEnd}
        onOpen={onEdit}
        open={editing}
        property={property}
        query=""
        returnFocus={false}
        row={row}
        stretch
      />
    );
  }
  if (property.type === 'person' || property.type === 'files') {
    return (
      <ListValueCell
        edit={edit}
        onClose={onEnd}
        onOpen={onEdit}
        open={editing}
        people={people}
        property={property}
        query=""
        returnFocus={false}
        row={row}
        stretch
      />
    );
  }
  if (!canEditAsText(property)) {
    return (
      <CellText
        numberAlign="left"
        people={people}
        property={property}
        row={row}
      />
    );
  }
  if (editing) {
    return (
      <CellEditor
        edit={edit}
        numberAlign="left"
        onEnd={onEnd}
        property={property}
        row={row}
        text={null}
      />
    );
  }

  if (property.type === 'url') {
    const view = readCell(property, row.cells[property.id], row);
    const raw = view.type === 'url' ? view.value : null;
    const href = linkHref(raw);

    return (
      <div className="flex min-h-12 w-full items-center gap-1.5 md:min-h-5 pointer-coarse:min-h-12">
        <button
          aria-label={property.name}
          className="min-h-12 min-w-0 flex-1 py-1.5 text-left break-words after:absolute after:inset-0 md:min-h-0 md:py-0 pointer-coarse:min-h-12 pointer-coarse:py-1.5"
          onClick={onEdit}
          type="button"
        >
          {raw ? (
            <span className="break-all text-foreground underline decoration-muted-foreground/50 underline-offset-2">
              {raw}
            </span>
          ) : (
            <span className="text-muted-foreground">—</span>
          )}
        </button>
        {href && (
          <a
            aria-label={`Open ${href}`}
            className="relative z-10 shrink-0 text-xs text-muted-foreground underline hover:text-foreground"
            href={href}
            onClick={(event) => event.stopPropagation()}
            rel="noreferrer noopener"
            target="_blank"
          >
            Open
          </a>
        )}
      </div>
    );
  }

  return (
    <button
      aria-label={property.name}
      className="block min-h-12 w-full py-1.5 text-left break-words after:absolute after:inset-0 md:min-h-5 md:py-0 pointer-coarse:min-h-12 pointer-coarse:py-1.5"
      onClick={onEdit}
      type="button"
    >
      <CellText
        numberAlign="left"
        people={people}
        property={property}
        row={row}
      />
    </button>
  );
}
