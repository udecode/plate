'use client';

import {
  type DatabaseEdit,
  type DatabaseRow,
  isSelectProperty,
  readCell,
  type ValueProperty,
} from 'platejs/database';
import { DatabasePlugin } from 'platejs/database/react';
import { useEditor, useEditorReadOnly, usePluginStore } from 'platejs/react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';

import { Checkbox } from '@/components/ui/checkbox';

import {
  CellEditor,
  CellText,
  canEditAsText,
  type EditEnd,
} from './database-cell';
import {
  isTyping,
  OptionTag,
  SelectCell,
  selectedOptions,
} from './database-table';

export function DatabaseRowProperties({
  databaseId,
  rowId,
}: {
  databaseId: string;
  rowId: string;
}) {
  const useDatabase = usePluginStore(DatabasePlugin, 'useDatabase');
  const data = useDatabase(databaseId);
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const list = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<string | null>(null);

  if (data.status !== 'ready') return null;

  const row = data.database.rows.find((candidate) => candidate.id === rowId);
  const [, ...properties] = data.database.properties;

  if (!row || properties.length === 0) return null;

  const edit = readOnly ? null : data.edit;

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
          event.nativeEvent.isComposing ||
          isTyping(event.target)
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
        if (!edit) return;
        if (editor.read.history.pending() !== null) {
          toast.error('Still saving the last change.');

          return;
        }
        if (redo && !editor.read.history.hasRedo()) {
          if (editor.read.history().redos.length > 0) {
            toast.error('Still saving the last change.');
          }

          return;
        }
        if (editor.api.history[redo ? 'redo' : 'undo']().status === 'busy') {
          toast.error('Still saving the last change.');
        }
      }}
      ref={list}
    >
      {properties.map((property, index) => (
        <div
          className="flex min-h-8 items-center gap-2"
          data-property={property.id}
          key={property.id}
        >
          <div className="w-40 shrink-0 truncate text-muted-foreground">
            {property.name}
          </div>
          <div className="min-w-0 flex-1 px-1.5 py-1">
            <PropertyValue
              edit={edit}
              editing={editing === property.id}
              onEdit={() => setEditing(property.id)}
              onEnd={(to) => end(index, to)}
              property={property}
              row={row}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

function PropertyValue({
  edit,
  editing,
  onEdit,
  onEnd,
  property,
  row,
}: {
  edit: DatabaseEdit | null;
  editing: boolean;
  onEdit: () => void;
  onEnd: (to: EditEnd) => void;
  property: ValueProperty;
  row: DatabaseRow;
}) {
  if (property.type === 'checkbox') {
    const view = readCell(property, row.cells[property.id]);

    return (
      <Checkbox
        aria-label={property.name}
        checked={view.type === 'checkbox' && view.value}
        disabled={!edit}
        onCheckedChange={(checked) =>
          edit?.write([
            {
              cells: { [property.id]: checked === true ? true : null },
              rowId: row.id,
            },
          ])
        }
      />
    );
  }
  if (isSelectProperty(property)) {
    if (!edit) {
      return (
        <div className="flex flex-wrap gap-1">
          {selectedOptions(property, row).map((option) => (
            <OptionTag key={option.id} option={option} />
          ))}
        </div>
      );
    }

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
      />
    );
  }
  if (!canEditAsText(property)) return null;
  if (!edit) return <CellText property={property} row={row} />;
  if (editing) {
    return (
      <CellEditor
        edit={edit}
        onEnd={onEnd}
        property={property}
        row={row}
        text={null}
      />
    );
  }

  return (
    <button
      aria-label={property.name}
      className="block min-h-5 w-full text-left"
      onClick={onEdit}
      type="button"
    >
      <CellText property={property} row={row} />
    </button>
  );
}
