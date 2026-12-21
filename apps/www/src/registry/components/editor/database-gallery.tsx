'use client';

import { FileTextIcon, PlusIcon } from 'lucide-react';
import {
  type DatabaseRow,
  type DatabaseRowGroup,
  type DatabaseSnapshot,
  groupRowsByProperty,
  readCell,
  type ValueProperty,
} from 'platejs/database';
import { useState } from 'react';

import { CellText, isCellEmpty, isImageSource } from './database-cell';
import {
  EmptyRows,
  GroupHeader,
  type LayoutProps,
  RowTitle,
  useCollapsedGroups,
  usePendingTitleEdit,
  visibleValueProperties,
} from './database-views';

const GALLERY_PAGE_SIZE = 30;

function coverImage(database: DatabaseSnapshot, row: DatabaseRow) {
  for (const property of database.properties) {
    if (property.type !== 'files') continue;

    const view = readCell(property, row.cells[property.id], row);
    const image =
      view.type === 'files' ? view.value.find(isImageSource) : undefined;

    if (image) return image;
  }

  return null;
}

function GalleryCard({
  database,
  edit,
  editing,
  onDone,
  openPage,
  properties,
  row,
}: {
  database: DatabaseSnapshot;
  edit: LayoutProps['edit'];
  editing: boolean;
  onDone: () => void;
  openPage: (pageId: string) => void;
  properties: readonly ValueProperty[];
  row: DatabaseRow;
}) {
  const cover = coverImage(database, row);
  const shown = properties.filter((property) => !isCellEmpty(property, row));

  return (
    <article
      className="group/card relative flex min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-background transition-[border-color,box-shadow] duration-150 hover:border-ring/50 hover:shadow-sm has-focus-visible:ring-2 has-focus-visible:ring-ring"
      data-gallery-card=""
      data-row-id={row.id}
    >
      <div className="relative aspect-[16/7] w-full overflow-hidden border-b border-border bg-muted/60">
        {cover ? (
          // oxlint-disable-next-line nextjs/no-img-element -- Registry component renders arbitrary user file URLs without a Next.js loader.
          <img
            alt=""
            className="size-full object-cover"
            loading="lazy"
            src={cover}
          />
        ) : (
          <div className="flex size-full items-center justify-center text-2xl text-muted-foreground">
            {row.icon ?? <FileTextIcon className="size-6" />}
          </div>
        )}
      </div>
      <div className="flex min-w-0 flex-col gap-1.5 p-2.5">
        <div className="flex min-w-0 items-center gap-1.5 text-sm">
          {row.icon && cover && <span className="shrink-0">{row.icon}</span>}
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
          <dl className="flex min-w-0 flex-col gap-1 text-xs">
            {shown.map((property) => (
              <div className="flex min-w-0 items-start gap-2" key={property.id}>
                <dt className="sr-only">{property.name}</dt>
                <dd className="flex min-w-0 flex-wrap items-center gap-1 overflow-hidden">
                  <CellText
                    people={database.people}
                    property={property}
                    row={row}
                  />
                </dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </article>
  );
}

export function DatabaseGallery({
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

  const grid = (
    groupRows: readonly DatabaseRow[],
    group: DatabaseRowGroup | null
  ) => {
    const key = group?.key ?? '\u0000none';
    const limit = limits[key] ?? GALLERY_PAGE_SIZE;
    const remaining = groupRows.length - limit;

    return (
      <>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {groupRows.slice(0, limit).map((row) => (
            <GalleryCard
              database={database}
              edit={edit}
              editing={editingId === row.id}
              key={row.id}
              onDone={() => setEditingId(null)}
              openPage={openPage}
              properties={properties}
              row={row}
            />
          ))}
          {onAddRow && (
            <button
              aria-label={group ? `New item in ${group.label}` : 'New item'}
              className="flex min-h-28 items-center justify-center gap-1.5 rounded-lg border border-dashed border-border text-sm text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
              onClick={() =>
                onAddRow(
                  group && groupBy
                    ? { cells: { [groupBy.id]: group.valueForNewRow } }
                    : undefined
                )
              }
              type="button"
            >
              <PlusIcon className="size-4" />
              New
            </button>
          )}
        </div>
        {remaining > 0 && (
          <button
            className="mt-2 min-h-12 rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-accent/60 hover:text-foreground md:min-h-0 pointer-coarse:min-h-12"
            onClick={() =>
              setLimits((current) => ({
                ...current,
                [key]: limit + GALLERY_PAGE_SIZE,
              }))
            }
            type="button"
          >
            Show more (<span className="tabular-nums">{remaining}</span>)
          </button>
        )}
      </>
    );
  };

  return (
    <div className="space-y-3" data-database-gallery="">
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
            {!isCollapsed(group) && (
              <div className="pt-1">{grid(group.rows, group)}</div>
            )}
          </section>
        ) : (
          <div key="all">{grid(rows, null)}</div>
        )
      )}
    </div>
  );
}
