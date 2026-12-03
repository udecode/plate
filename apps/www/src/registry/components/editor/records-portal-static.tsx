import { EyeOffIcon, LockIcon, LockOpenIcon } from 'lucide-react';
import * as React from 'react';

import {
  type PortalActor,
  type PortalDefinition,
  type PortalProjectedRow,
  projectPortalView,
} from './portal-engine';
import {
  type FormulaScalar,
  type RelationalWorkspaceInput,
  formatFormulaScalar,
  isDecimalValue,
} from './records-engine';

const NUMBER_FORMAT = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 2,
});

function formatStaticPortalValue(value: FormulaScalar | undefined): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'number') return NUMBER_FORMAT.format(value);
  if (isDecimalValue(value)) {
    const num = Number(value.value);
    return Number.isFinite(num) ? NUMBER_FORMAT.format(num) : value.value;
  }
  return formatFormulaScalar(value);
}

function readStaticCell(row: PortalProjectedRow, columnId: string) {
  if (Object.hasOwn(row.computedCells, columnId)) {
    return row.computedCells[columnId];
  }
  if (Object.hasOwn(row.cells, columnId)) return row.cells[columnId];
  return null;
}

/** Server-safe preview of what one person sees through a database portal. */
export function DatabasePortalStatic({
  actor,
  className,
  portal,
  workspace,
}: {
  actor: PortalActor;
  className?: string;
  portal: PortalDefinition;
  workspace: RelationalWorkspaceInput;
}) {
  const projection = projectPortalView(workspace, portal, actor);
  const locked = projection.schemaLocked;
  const fields = projection.intake?.fields.filter((field) => field.visible);

  return (
    <section
      aria-label={projection.name}
      className={className}
      data-portal-kind={projection.kind}
      data-slot="database-portal-static"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold">{projection.name}</h3>
          {projection.description && (
            <p className="text-xs text-muted-foreground">
              {projection.description}
            </p>
          )}
        </div>
        <span
          className="inline-flex h-6 items-center gap-1 rounded-md bg-muted px-2 text-xs font-medium text-muted-foreground"
          data-portal-schema={locked ? 'locked' : 'editable'}
        >
          {locked ? (
            <LockIcon className="size-3" />
          ) : (
            <LockOpenIcon className="size-3" />
          )}
          {locked ? 'Schema locked' : 'Schema editable'}
        </span>
      </header>
      {projection.kind === 'intake-form' ? (
        <dl className="grid gap-2 px-3 py-2 text-xs">
          {(fields ?? []).map((field) => (
            <div
              key={field.columnId}
              className="grid grid-cols-[minmax(0,10rem)_1fr] gap-3 border-b border-border py-1.5"
              data-portal-field={field.columnId}
            >
              <dt className="font-medium">
                {field.label}
                {field.required && (
                  <span className="text-muted-foreground"> (required)</span>
                )}
              </dt>
              <dd className="text-muted-foreground">
                {field.locked
                  ? formatStaticPortalValue(field.value)
                  : field.options?.join(' / ') || field.placeholder || '—'}
              </dd>
            </div>
          ))}
        </dl>
      ) : projection.rows.length === 0 ? (
        <p className="flex items-center gap-1.5 px-3 py-6 text-xs text-muted-foreground">
          <EyeOffIcon className="size-3.5" />
          No rows are shared with this person.
        </p>
      ) : (
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-border bg-muted/40">
              {projection.columns.map((column) => (
                <th key={column.id} className="px-3 py-2 font-medium">
                  {column.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {projection.rows.map((row) => (
              <tr
                key={row.id}
                className="border-b border-border"
                data-portal-row={row.id}
              >
                {projection.columns.map((column) => (
                  <td
                    key={column.id}
                    className="px-3 py-2"
                    data-portal-cell={column.id}
                  >
                    {formatStaticPortalValue(readStaticCell(row, column.id))}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
