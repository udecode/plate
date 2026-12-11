import { cn } from 'cn';
import { ArrowRightIcon } from 'lucide-react';
import {
  type DecimalValue,
  formatFormulaScalar,
  type FormulaScalar,
  isDecimalValue,
  type RelationalTableInput,
  type TableMergeDiffPlan,
  type TableMergeDiffSummary,
  type TableMergeRowAction,
} from 'platejs/database/records';
import * as React from 'react';

const NUMBER_FORMAT = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 4,
});

const ACTION_TONE: Record<TableMergeRowAction, string> = {
  conflict: 'bg-destructive/10 text-destructive',
  create: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
  delete: 'bg-destructive/10 text-destructive',
  error: 'bg-destructive/10 text-destructive',
  skip: 'bg-muted text-muted-foreground',
  update: 'bg-primary/15 text-foreground',
};

const SUMMARY_PILLS = [
  ['creates', 'Create', 'Creates', 'create'],
  ['updates', 'Update', 'Updates', 'update'],
  ['skips', 'Skip', 'Skips', 'skip'],
  ['conflicts', 'Conflict', 'Conflicts', 'conflict'],
  ['deletes', 'Delete', 'Deletes', 'delete'],
] as const;

/** Formats an imported or stored cell value for display. */
export function formatTableIoValue(
  value: DecimalValue | FormulaScalar | readonly string[] | undefined
): string {
  if (value === undefined || value === null) return '';
  if (isDecimalValue(value)) {
    const num = Number(value.value);
    return Number.isFinite(num) ? NUMBER_FORMAT.format(num) : value.value;
  }
  if (Array.isArray(value)) return value.join(', ');
  return formatFormulaScalar(value);
}

/** Counts of each dry-run action, as compact pills. */
export function TableMergeSummaryPills({
  summary,
}: {
  summary: TableMergeDiffSummary;
}) {
  return (
    <ul
      aria-label="Dry-run summary"
      className="flex flex-wrap gap-1.5"
      data-slot="table-merge-summary"
    >
      {SUMMARY_PILLS.map(([key, singular, plural, action]) => {
        const count =
          key === 'conflicts'
            ? summary.conflicts + summary.errors
            : summary[key];
        return (
          <li
            key={key}
            className={cn(
              'inline-flex h-6 items-center gap-1.5 rounded-md px-2 text-xs font-medium',
              count > 0
                ? ACTION_TONE[action]
                : 'bg-muted/60 text-muted-foreground'
            )}
            data-merge-summary={key}
          >
            <span className="tabular-nums">{count}</span>
            {count === 1 ? singular : plural}
          </li>
        );
      })}
    </ul>
  );
}

/** Per-row dry-run actions with cell-level before and after values. */
export function TableMergeDiffRows({
  columnNames,
  limit = 50,
  plan,
}: {
  columnNames: ReadonlyMap<string, string>;
  limit?: number;
  plan: TableMergeDiffPlan;
}) {
  const entries = plan.entries.slice(0, limit);
  const hidden = plan.entries.length - entries.length;

  if (entries.length === 0) {
    return (
      <p className="px-4 py-8 text-center text-xs text-muted-foreground">
        The source has no rows to merge.
      </p>
    );
  }

  return (
    <ol className="divide-y divide-border" data-slot="table-merge-diff">
      {entries.map((entry) => (
        <li
          key={`${entry.sourceRowIndex}:${entry.targetRowId}`}
          className="grid gap-1.5 px-4 py-2.5 sm:grid-cols-[5.5rem_minmax(0,1fr)]"
          data-merge-action={entry.action}
          data-merge-row={entry.targetRowId || undefined}
        >
          <div className="flex items-start">
            <span
              className={cn(
                'inline-flex h-5 items-center rounded px-1.5 text-[11px] font-semibold capitalize',
                ACTION_TONE[entry.action]
              )}
            >
              {entry.action}
            </span>
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-baseline gap-x-2 text-xs">
              <span className="font-medium text-foreground">
                {entry.primaryKeyValue || `Row ${entry.sourceRowIndex + 1}`}
              </span>
              {entry.sourceRowIndex >= 0 && (
                <span className="text-muted-foreground">
                  source row {entry.sourceRowIndex + 1}
                </span>
              )}
            </div>
            {entry.reason && (
              <p className="mt-0.5 text-xs text-muted-foreground">
                {entry.reason}
              </p>
            )}
            {entry.changes.length > 0 && (
              <ul className="mt-1.5 flex flex-wrap gap-1">
                {entry.changes.map((change) => (
                  <li
                    key={change.columnId}
                    className="inline-flex max-w-full items-center gap-1 rounded-md border border-border bg-background px-1.5 py-0.5 text-xs"
                    data-merge-change={change.columnId}
                  >
                    <span className="text-muted-foreground">
                      {columnNames.get(change.columnId) ?? change.columnId}
                    </span>
                    {change.before !== undefined && (
                      <>
                        <span className="truncate text-muted-foreground line-through">
                          {formatTableIoValue(change.before) || 'empty'}
                        </span>
                        <ArrowRightIcon className="size-3 shrink-0 text-muted-foreground" />
                      </>
                    )}
                    <span className="truncate font-medium text-foreground">
                      {formatTableIoValue(change.after) || 'empty'}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </li>
      ))}
      {hidden > 0 && (
        <li className="px-4 py-2 text-xs text-muted-foreground">
          {hidden} more rows in this merge
        </li>
      )}
    </ol>
  );
}

/** Server-safe merge report for one dry-run plan against its target table. */
export function TableIoStatic({
  className,
  plan,
  sourceName,
  table,
}: {
  className?: string;
  plan: TableMergeDiffPlan;
  sourceName: string;
  table: RelationalTableInput;
}) {
  const columnNames = new Map<string, string>([
    ...table.schema.columns.map((column) => [column.id, column.name] as const),
    ...plan.newColumns.map((column) => [column.id, column.name] as const),
  ]);

  return (
    <section
      aria-label={`Merge ${sourceName} into ${table.schema.name}`}
      className={cn(
        'overflow-hidden rounded-lg border border-border bg-background',
        className
      )}
      data-merge-mode={plan.mode}
      data-slot="table-io-static"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-2.5">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-foreground">
            {sourceName} → {table.schema.name}
          </h3>
          <p className="text-xs text-muted-foreground">
            {plan.summary.totalSourceRows} source rows · {plan.mode} mode
            {plan.newColumns.length > 0 &&
              ` · ${plan.newColumns.length} new columns`}
          </p>
        </div>
        <TableMergeSummaryPills summary={plan.summary} />
      </header>
      {plan.blockedReason && (
        <p className="border-b border-border bg-destructive/5 px-4 py-2 text-xs text-destructive">
          {plan.blockedReason}
        </p>
      )}
      <TableMergeDiffRows columnNames={columnNames} plan={plan} />
    </section>
  );
}
