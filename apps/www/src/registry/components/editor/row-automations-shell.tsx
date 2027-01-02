import { cn } from 'cn';
import { LockIcon } from 'lucide-react';
import type {
  RowAutomationRow,
  RowAutomationRule,
  RowAutomationRunRecord,
  RowAutomationRunStatus,
  RowButtonDefinition,
  RowScalarValue,
} from 'platejs/labs/database/automations';

export type RowAutomationColumnDef = Readonly<{
  key: string;
  kind?: 'currency' | 'email' | 'status' | 'tags' | 'text';
  label: string;
}>;

/** Renders one row value as the text a table cell holds. */
export function formatRowCellValue(
  kind: RowAutomationColumnDef['kind'],
  value: RowScalarValue | undefined
) {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.join(', ');
  if (kind === 'currency' && typeof value === 'number') {
    return `$${value.toLocaleString('en-US')}`;
  }

  return String(value);
}

/** Describes a rule trigger in one short line. */
export function describeRowTrigger(rule: RowAutomationRule) {
  const { trigger } = rule;

  if (trigger.kind === 'button') return `Button ${trigger.buttonId}`;
  if (trigger.kind === 'fieldChange') {
    return `When ${trigger.fields.join(', ')} changes`;
  }
  if (trigger.kind === 'schedule') return `Cron ${trigger.cron} (UTC)`;

  return `${trigger.field} → ${trigger.to.join(' / ')}`;
}

export const ROW_STATUS_TONE: Readonly<Record<string, string>> = {
  Approved: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  Declined: 'bg-rose-500/15 text-rose-700 dark:text-rose-300',
  'Docs Requested': 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
  Draft: 'bg-muted text-muted-foreground',
  Escalated: 'bg-rose-500/15 text-rose-700 dark:text-rose-300',
  Intake: 'bg-muted text-muted-foreground',
  'Pending Review': 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
};

export const RUN_STATUS_TONE: Readonly<Record<RowAutomationRunStatus, string>> =
  {
    blocked: 'bg-rose-500/15 text-rose-700 dark:text-rose-300',
    executed: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
    'loop-capped': 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
    replayed: 'bg-muted text-muted-foreground',
  };

const rowLabel = (row: RowAutomationRow) => {
  const first = Object.values(row.values).find(
    (value) => typeof value === 'string' && value.trim()
  );

  return typeof first === 'string' ? first : row.id;
};

export function RowAutomationsStatic({
  buttons,
  rows,
  rules,
  runs,
  tableTitle,
}: {
  buttons: readonly RowButtonDefinition[];
  rows: readonly RowAutomationRow[];
  rules: readonly RowAutomationRule[];
  runs?: readonly RowAutomationRunRecord[];
  tableTitle?: string;
}) {
  return (
    <section
      aria-label={tableTitle ?? 'Row automations'}
      className="flex flex-col gap-4 rounded-lg border border-border bg-background p-4 text-sm text-foreground"
      data-slot="row-automations-static"
    >
      {tableTitle ? <h3 className="font-semibold">{tableTitle}</h3> : null}

      <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
        {rows.map((row) => {
          const status =
            typeof row.values.status === 'string' ? row.values.status : null;

          return (
            <li
              className="flex flex-wrap items-center gap-2 px-3 py-2"
              data-row-id={row.id}
              data-state={row.locked ? 'locked' : 'open'}
              key={row.id}
            >
              <span className="min-w-0 flex-1 truncate font-medium">
                {rowLabel(row)}
              </span>
              {status ? (
                <span
                  className={cn(
                    'rounded-full px-2 py-0.5 text-xs font-medium',
                    ROW_STATUS_TONE[status] ?? 'bg-muted text-muted-foreground'
                  )}
                >
                  {status}
                </span>
              ) : null}
              {row.locked ? (
                <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                  <LockIcon className="size-3" />
                  {row.lockApprovedBy
                    ? `Approved by ${row.lockApprovedBy}`
                    : 'Locked'}
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>

      <div className="flex flex-wrap gap-1.5">
        {buttons.map((button) => (
          <span
            className="rounded-md border border-border bg-muted/40 px-2 py-0.5 text-xs"
            key={button.id}
          >
            {button.label}
          </span>
        ))}
      </div>

      <ul className="flex flex-col gap-1">
        {rules.map((rule) => (
          <li
            className="flex items-baseline justify-between gap-3"
            data-state={rule.enabled ? 'enabled' : 'disabled'}
            key={rule.id}
          >
            <span>{rule.name}</span>
            <span className="shrink-0 font-mono text-xs text-muted-foreground">
              {describeRowTrigger(rule)}
            </span>
          </li>
        ))}
      </ul>

      {runs && runs.length > 0 ? (
        <ol className="flex flex-col gap-1 border-t border-border pt-3 text-xs">
          {runs.map((run) => (
            <li className="flex items-center gap-2" key={run.runId}>
              <span
                className={cn(
                  'rounded-full px-1.5 py-0.5 font-medium',
                  RUN_STATUS_TONE[run.status]
                )}
              >
                {run.status}
              </span>
              <span className="text-muted-foreground">
                {run.triggerKind} · {run.actorId}
              </span>
              {run.changedFields.length > 0 ? (
                <span className="truncate">{run.changedFields.join(', ')}</span>
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}
