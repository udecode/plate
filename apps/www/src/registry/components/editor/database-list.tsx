'use client';

import { FileTextIcon } from 'lucide-react';
import {
  type DatabaseRow,
  type DatabaseRowGroup,
  groupRowsByProperty,
  type ValueProperty,
} from 'platejs/database';
import { useState } from 'react';

import { CellText, isCellEmpty } from './database-cell';
import {
  EmptyRows,
  GroupHeader,
  type LayoutProps,
  NewRowButton,
  RowTitle,
  useCollapsedGroups,
  usePendingTitleEdit,
  visibleValueProperties,
} from './database-views';

const LIST_PAGE_SIZE = 50;

function ListRow({
  edit,
  editing,
  onDone,
  openPage,
  people,
  properties,
  row,
}: {
  edit: LayoutProps['edit'];
  editing: boolean;
  onDone: () => void;
  openPage: (pageId: string) => void;
  properties: readonly ValueProperty[];
  row: DatabaseRow;
  people?: LayoutProps['database']['people'];
}) {
  const shown = properties.filter((property) => !isCellEmpty(property, row));

  return (
    <li
      className="relative flex min-w-0 flex-col gap-1 rounded-md px-2 py-1.5 transition-colors duration-100 hover:bg-accent/60 has-focus-visible:bg-accent/60 sm:flex-row sm:items-start sm:justify-between sm:gap-3"
      data-list-row=""
      data-row-id={row.id}
    >
      <div className="flex min-h-6 min-w-0 flex-1 items-center gap-2 text-sm">
        <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
          {row.icon ?? <FileTextIcon className="size-4" />}
        </span>
        <RowTitle
          className="flex-1"
          edit={edit}
          editing={editing}
          onDone={onDone}
          openPage={openPage}
          row={row}
          stretch
        />
      </div>
      {shown.length > 0 && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 pl-7 text-xs sm:max-w-[68%] sm:justify-end sm:pl-0">
          {shown.map((property) => {
            const isFreeText =
              property.type === 'text' || property.type === 'url';

            return (
              <span
                className={
                  isFreeText
                    ? 'max-w-44 min-w-0 truncate whitespace-nowrap text-muted-foreground [&>*]:block [&>*]:truncate'
                    : 'flex max-w-full min-w-0 shrink-0 items-center gap-1 whitespace-nowrap [&_.flex-wrap]:flex-nowrap'
                }
                key={property.id}
                title={property.name}
              >
                <CellText people={people} property={property} row={row} />
              </span>
            );
          })}
        </div>
      )}
    </li>
  );
}

export function DatabaseList({
  database,
  edit,
  groupBy,
  hasActiveQuery,
  onAddRow,
  onClearQuery,
  openPage,
  pendingNewRowId,
  rows,
  view,
}: LayoutProps) {
  const [editingId, setEditingId] = usePendingTitleEdit(pendingNewRowId, rows);
  const { isCollapsed, toggle } = useCollapsedGroups();
  const [limits, setLimits] = useState<Record<string, number>>({});
  const properties = visibleValueProperties(database.properties, view, [
    groupBy?.id,
  ]);
  const groups: ReadonlyArray<DatabaseRowGroup | null> = groupBy
    ? groupRowsByProperty(rows, groupBy)
    : [null];

  if (rows.length === 0 && (hasActiveQuery || !onAddRow)) {
    return (
      <EmptyRows hasActiveQuery={hasActiveQuery} onClearQuery={onClearQuery} />
    );
  }

  const list = (
    listRows: readonly DatabaseRow[],
    group: DatabaseRowGroup | null
  ) => {
    const key = group?.key ?? '\u0000none';
    const limit = limits[key] ?? LIST_PAGE_SIZE;
    const remaining = listRows.length - limit;

    return (
      <>
        <ul className="flex flex-col">
          {listRows.slice(0, limit).map((row) => (
            <ListRow
              edit={edit}
              editing={editingId === row.id}
              key={row.id}
              onDone={() => setEditingId(null)}
              openPage={openPage}
              people={database.people}
              properties={properties}
              row={row}
            />
          ))}
        </ul>
        {remaining > 0 && (
          <button
            className="min-h-12 rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-accent/60 hover:text-foreground md:min-h-0 pointer-coarse:min-h-12"
            onClick={() =>
              setLimits((current) => ({
                ...current,
                [key]: limit + LIST_PAGE_SIZE,
              }))
            }
            type="button"
          >
            Show more (<span className="tabular-nums">{remaining}</span>)
          </button>
        )}
        {onAddRow && (
          <NewRowButton
            aria-label={group ? `New item in ${group.label}` : 'New row'}
            onClick={() =>
              onAddRow(
                group && groupBy
                  ? { cells: { [groupBy.id]: group.valueForNewRow } }
                  : undefined
              )
            }
          />
        )}
      </>
    );
  };

  return (
    <div className="flex flex-col gap-1" data-database-list="">
      {groups.map((group) =>
        group ? (
          <section aria-label={group.label} key={group.key ?? '\u0000none'}>
            <GroupHeader
              collapsed={isCollapsed(group)}
              group={group}
              onAdd={
                onAddRow && groupBy
                  ? () =>
                      onAddRow({
                        cells: { [groupBy.id]: group.valueForNewRow },
                      })
                  : undefined
              }
              onToggle={() => toggle(group)}
            />
            {!isCollapsed(group) && list(group.rows, group)}
          </section>
        ) : (
          <div key="all">{list(rows, null)}</div>
        )
      )}
    </div>
  );
}
