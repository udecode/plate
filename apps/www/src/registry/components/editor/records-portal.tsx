'use client';

import { cn } from 'cn';
import {
  BracesIcon,
  CheckIcon,
  EyeOffIcon,
  LockIcon,
  LockOpenIcon,
  PencilIcon,
  RadicalIcon,
  TriangleAlertIcon,
  UsersIcon,
} from 'lucide-react';
import {
  evaluateIntakeFormState,
  evaluatePortalMutation,
  formatFormulaScalar,
  type FormulaScalar,
  isDecimalValue,
  isFormulaError,
  normalizePortalOwnerIdentity,
  type PortalActor,
  type PortalDefinition,
  type PortalMutationInput,
  type PortalProjectedColumn,
  type PortalProjectedRow,
  type PortalProjectionResult,
  projectPortalView,
  type RelationalRow,
  type RelationalWorkspaceInput,
  simulatePortalViewAs,
} from 'platejs/database/records';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';

/** A person the portal can be previewed as. */
export type PortalPersona = Readonly<{
  actor: PortalActor;
  label: string;
}>;

type PortalFeedback = Readonly<{ message: string; tone: 'error' | 'success' }>;

const NUMBER_FORMAT = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 2,
});
const WHOLE_CURRENCY_FORMAT = new Intl.NumberFormat('en-US', {
  currency: 'USD',
  maximumFractionDigits: 0,
  style: 'currency',
});
const CENTS_CURRENCY_FORMAT = new Intl.NumberFormat('en-US', {
  currency: 'USD',
  maximumFractionDigits: 2,
  minimumFractionDigits: 2,
  style: 'currency',
});
const PORTAL_CURRENCY_COLUMN_RE =
  /\(\$\)|\b(?:amount|tax|cost|price|budget|arr|mrr|usd|total)\b/iu;

const COMPUTED_KINDS = new Set(['formula', 'lookup', 'rollup']);

const isPortalCurrencyColumn = (column: PortalProjectedColumn) =>
  (column.kind === 'number' || COMPUTED_KINDS.has(column.kind)) &&
  PORTAL_CURRENCY_COLUMN_RE.test(column.name);

const isPortalNumericColumn = (column: PortalProjectedColumn) =>
  column.kind === 'number' || COMPUTED_KINDS.has(column.kind);

function formatPortalNumber(num: number, currency: boolean): string {
  if (!currency) return NUMBER_FORMAT.format(num);
  if (Math.abs(num) >= 1000 || Number.isInteger(num)) {
    return WHOLE_CURRENCY_FORMAT.format(num);
  }
  return CENTS_CURRENCY_FORMAT.format(num);
}

function formatPortalValue(
  value: FormulaScalar | undefined,
  currency = false
): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'number') return formatPortalNumber(value, currency);
  if (isDecimalValue(value)) {
    const num = Number(value.value);
    return Number.isFinite(num)
      ? formatPortalNumber(num, currency)
      : value.value;
  }
  return formatFormulaScalar(value);
}

function readCell(row: PortalProjectedRow, columnId: string) {
  if (Object.hasOwn(row.computedCells, columnId)) {
    return { value: row.computedCells[columnId], visible: true };
  }
  if (Object.hasOwn(row.cells, columnId)) {
    return { value: row.cells[columnId], visible: true };
  }
  return { value: null, visible: false };
}

function statusTone(value: string) {
  const text = value.toLowerCase();
  if (/approv|done|paid|accept/u.test(text)) {
    return 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300';
  }
  if (/submit|pending|review/u.test(text)) {
    return 'bg-amber-500/15 text-amber-700 dark:text-amber-300';
  }
  if (/change|reject|denied|block/u.test(text)) {
    return 'bg-destructive/10 text-destructive';
  }
  return 'bg-muted text-muted-foreground';
}

function readOwnerScope(portal: PortalDefinition, actor: PortalActor) {
  if (!portal.rowOwnerColumns?.length) return null;
  return normalizePortalOwnerIdentity(
    actor,
    portal.rowOwnerMatchKey ?? 'email'
  );
}

function commitRow(
  workspace: RelationalWorkspaceInput,
  tableId: string,
  row: RelationalRow
): RelationalWorkspaceInput {
  return {
    ...workspace,
    tables: workspace.tables.map((table) => {
      if (table.schema.id !== tableId) return table;
      const exists = table.rows.some((item) => item.id === row.id);
      return {
        ...table,
        rows: exists
          ? table.rows.map((item) => (item.id === row.id ? row : item))
          : [...table.rows, row],
      };
    }),
  };
}

function toDraftValue(raw: string, numeric: boolean): unknown {
  const trimmed = raw.trim();
  if (!numeric) return raw;
  const num = Number(trimmed.replaceAll(/[$,\s]/gu, ''));
  return trimmed && Number.isFinite(num) ? num : raw;
}

function usePortalMutation({
  actor,
  onWorkspaceChange,
  portal,
  workspace,
}: {
  actor: PortalActor;
  onWorkspaceChange?: (next: RelationalWorkspaceInput) => void;
  portal: PortalDefinition;
  workspace: RelationalWorkspaceInput;
}) {
  const [feedback, setFeedback] = React.useState<PortalFeedback | null>(null);
  const run = (mutation: PortalMutationInput, success?: string) => {
    const decision = evaluatePortalMutation(workspace, portal, actor, mutation);
    if (!decision.ok) {
      setFeedback({ message: decision.reason, tone: 'error' });
      return decision;
    }
    if (decision.nextRow) {
      onWorkspaceChange?.(
        commitRow(workspace, portal.tableId, decision.nextRow)
      );
    }
    setFeedback(success ? { message: success, tone: 'success' } : null);
    return decision;
  };
  return { feedback, run, setFeedback };
}

function StatusPill({ value }: { value: string }) {
  return (
    <span
      className={cn(
        'inline-flex h-5 items-center rounded-full px-2 text-[11px] font-medium whitespace-nowrap',
        statusTone(value)
      )}
      data-slot="database-portal-status"
    >
      {value}
    </span>
  );
}

function FeedbackLine({ feedback }: { feedback: PortalFeedback | null }) {
  if (!feedback) return null;
  return (
    <p
      className={cn(
        'flex items-start gap-1.5 rounded-md px-2.5 py-1.5 text-xs',
        feedback.tone === 'error'
          ? 'bg-destructive/10 text-destructive'
          : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
      )}
      data-slot="database-portal-feedback"
      role={feedback.tone === 'error' ? 'alert' : 'status'}
    >
      {feedback.tone === 'error' ? (
        <TriangleAlertIcon className="mt-px size-3.5 shrink-0" />
      ) : (
        <CheckIcon className="mt-px size-3.5 shrink-0" />
      )}
      {feedback.message}
    </p>
  );
}

function PortalCell({
  column,
  row,
}: {
  column: PortalProjectedColumn;
  row: PortalProjectedRow;
}) {
  const { value, visible } = readCell(row, column.id);
  if (!visible) {
    return (
      <span className="inline-flex items-center gap-1 text-muted-foreground/70">
        <EyeOffIcon className="size-3" />
        Hidden
      </span>
    );
  }
  if (column.kind === 'select' && typeof value === 'string' && value) {
    return <StatusPill value={value} />;
  }
  const computed = COMPUTED_KINDS.has(column.kind);
  const numeric = typeof value === 'number' || isDecimalValue(value);
  const currency = isPortalCurrencyColumn(column);
  return (
    <span
      className={cn(
        (numeric || computed) && 'whitespace-nowrap tabular-nums',
        computed && 'font-medium text-foreground',
        isFormulaError(value) && 'text-destructive'
      )}
    >
      {formatPortalValue(value, currency) || (
        <span className="text-muted-foreground">—</span>
      )}
    </span>
  );
}

function EditableCell({
  column,
  onCommit,
  row,
}: {
  column: PortalProjectedColumn;
  onCommit: (raw: string) => void;
  row: PortalProjectedRow;
}) {
  const rawValue = readCell(row, column.id).value;
  const initial = formatFormulaScalar(rawValue);
  const [draft, setDraft] = React.useState(initial);
  const [focused, setFocused] = React.useState(false);
  const numeric = column.kind === 'number';
  const currency = isPortalCurrencyColumn(column);
  const formattedDisplay = numeric
    ? formatPortalValue(rawValue, currency)
    : draft;
  if (!numeric) {
    return (
      <textarea
        aria-label={`${column.name} for ${row.id}`}
        className="-mx-1.5 -my-1 block [field-sizing:content] w-full min-w-28 resize-none overflow-hidden rounded-md border-0 bg-transparent px-1.5 py-1 text-xs leading-snug ring-1 ring-transparent transition-colors outline-none ring-inset hover:ring-border focus:bg-background focus:ring-2 focus:ring-ring/40"
        data-slot="database-portal-editable-cell"
        rows={1}
        value={draft}
        onBlur={() => {
          setFocused(false);
          if (draft !== initial) onCommit(draft);
        }}
        onChange={(event) => setDraft(event.target.value)}
        onFocus={() => setFocused(true)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            event.currentTarget.blur();
          }
          if (event.key === 'Escape') {
            setDraft(initial);
            event.currentTarget.blur();
          }
        }}
      />
    );
  }
  return (
    <input
      aria-label={`${column.name} for ${row.id}`}
      className="-mx-1.5 -my-1 h-7 w-20 rounded-md border-0 bg-transparent px-1.5 text-right text-xs tabular-nums ring-1 ring-transparent transition-colors outline-none ring-inset hover:ring-border focus:bg-background focus:ring-2 focus:ring-ring/40"
      data-slot="database-portal-editable-cell"
      inputMode="decimal"
      value={focused ? draft : formattedDisplay}
      onBlur={() => {
        setFocused(false);
        if (draft !== initial) onCommit(draft);
      }}
      onChange={(event) => setDraft(event.target.value)}
      onFocus={() => setFocused(true)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') {
          setDraft(initial);
          event.currentTarget.blur();
        }
      }}
    />
  );
}

function idleActionLabel(row: PortalProjectedRow): string {
  const { status } = row.cells;
  if (typeof status === 'string') {
    const lower = status.toLowerCase();
    if (/submit|pending|review/u.test(lower)) return 'Awaiting approver';
    if (/approv|done|paid|accept/u.test(lower)) return 'Complete';
  }
  return '—';
}

function RowActions({
  actions,
  onAction,
  row,
  showIdleLabel = false,
}: {
  actions: PortalProjectionResult['approvalActions'];
  onAction: (actionId: string) => void;
  row: PortalProjectedRow;
  showIdleLabel?: boolean;
}) {
  const available = actions.filter((action) =>
    row.availableActionIds.includes(action.id)
  );
  if (available.length === 0) {
    if (!showIdleLabel) return null;
    return (
      <div className="flex h-7 items-center justify-end">
        <span className="text-xs whitespace-nowrap text-muted-foreground">
          {idleActionLabel(row)}
        </span>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap justify-end gap-1.5">
      {available.map((action) => (
        <Button
          key={action.id}
          className="h-7 px-2.5 text-xs whitespace-nowrap"
          data-portal-action={action.id}
          size="sm"
          type="button"
          variant={action.variant ?? 'outline'}
          onClick={() => onAction(action.id)}
        >
          {action.label}
        </Button>
      ))}
    </div>
  );
}

function EmptyRows({ action }: { action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-10 text-center text-xs text-muted-foreground">
      <EyeOffIcon className="size-4" />
      <span>No rows are shared with this person.</span>
      {action}
    </div>
  );
}

const PORTAL_ACTIONS_COL_WIDTH = 152;

function portalColWidthPx(column: PortalProjectedColumn, index: number) {
  if (index === 0) return 140;
  if (column.kind === 'select') return 84;
  if (isPortalNumericColumn(column)) return 78;
  return 156;
}

function RecordPortalTable({
  emptyAction,
  onAction,
  onEdit,
  projection,
  revision,
}: {
  emptyAction?: React.ReactNode;
  onAction: (rowId: string, actionId: string) => void;
  onEdit: (
    row: PortalProjectedRow,
    column: PortalProjectedColumn,
    raw: string
  ) => void;
  projection: PortalProjectionResult;
  revision: number;
}) {
  if (projection.rows.length === 0) return <EmptyRows action={emptyAction} />;
  const editableIds = new Set(
    projection.rows.flatMap((row) => row.editableColumns)
  );
  // Keep the Actions column mounted whenever the portal defines approval actions
  // so submitting the last draft row never collapses the column or shifts layout.
  const hasActions = projection.approvalActions.length > 0;
  const hasLockedRows = projection.rows.some((row) => !row.canUpdate);
  const columnWidths = projection.columns.map(portalColWidthPx);
  const tableMinWidth =
    columnWidths.reduce((sum, width) => sum + width, 0) +
    (hasActions ? PORTAL_ACTIONS_COL_WIDTH : 0);

  return (
    <div className="overflow-x-auto">
      <table
        className="w-full table-fixed border-collapse text-left text-xs"
        style={{ minWidth: `${tableMinWidth}px` }}
      >
        <colgroup>
          {projection.columns.map((column, index) => (
            <col
              key={column.id}
              style={{ width: `${columnWidths[index]}px` }}
            />
          ))}
          {hasActions && (
            <col style={{ width: `${PORTAL_ACTIONS_COL_WIDTH}px` }} />
          )}
        </colgroup>
        <thead>
          <tr className="border-b border-border bg-muted/40 text-muted-foreground">
            {projection.columns.map((column) => (
              <th
                key={column.id}
                className={cn(
                  'px-2.5 py-2 align-middle font-medium whitespace-nowrap',
                  isPortalNumericColumn(column) && 'text-right'
                )}
              >
                <span
                  className={cn(
                    'flex h-4 items-center gap-1.5 leading-4',
                    isPortalNumericColumn(column) && 'justify-end'
                  )}
                >
                  {COMPUTED_KINDS.has(column.kind) && (
                    <RadicalIcon className="size-3 shrink-0" />
                  )}
                  {editableIds.has(column.id) && (
                    <PencilIcon className="size-3 shrink-0" />
                  )}
                  {column.name}
                </span>
              </th>
            ))}
            {hasActions && (
              <th className="sticky right-0 z-10 border-l border-border/50 bg-[color-mix(in_oklab,var(--background)_60%,var(--muted))] px-2.5 py-2 text-right align-middle font-medium whitespace-nowrap before:pointer-events-none before:absolute before:inset-y-0 before:-left-4 before:w-4 before:bg-linear-to-l before:from-[color-mix(in_oklab,var(--background)_60%,var(--muted))] before:to-transparent">
                <span className="flex h-4 items-center justify-end leading-4">
                  Actions
                </span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {projection.rows.map((row) => (
            <tr
              key={row.id}
              className={cn(
                'group/portal-row border-b border-border last:border-b-0',
                row.canUpdate ? 'hover:bg-muted/20' : 'bg-muted/10'
              )}
              data-portal-row={row.id}
              data-portal-row-locked={row.canUpdate ? undefined : 'true'}
            >
              {projection.columns.map((column, idx) => {
                const numericCol = isPortalNumericColumn(column);
                return (
                  <td
                    key={column.id}
                    className={cn(
                      'px-2.5 py-2.5 align-middle leading-snug',
                      idx === 0 && 'font-medium',
                      numericCol && 'text-right'
                    )}
                    data-portal-cell={column.id}
                  >
                    <span
                      className={cn(
                        'flex items-center gap-1.5',
                        numericCol && 'justify-end'
                      )}
                    >
                      {idx === 0 &&
                        (!row.canUpdate ? (
                          <LockIcon
                            aria-label="Read-only row"
                            className="size-3 shrink-0 text-muted-foreground"
                          />
                        ) : hasLockedRows ? (
                          <span
                            aria-hidden="true"
                            className="size-3 shrink-0"
                          />
                        ) : null)}
                      {row.editableColumns.includes(column.id) ? (
                        <EditableCell
                          key={`${revision}:${formatFormulaScalar(readCell(row, column.id).value)}`}
                          column={column}
                          row={row}
                          onCommit={(raw) => onEdit(row, column, raw)}
                        />
                      ) : (
                        <PortalCell column={column} row={row} />
                      )}
                    </span>
                  </td>
                );
              })}
              {hasActions && (
                <td
                  className={cn(
                    'sticky right-0 z-10 border-l border-border/50 px-2.5 py-2.5 align-middle before:pointer-events-none before:absolute before:inset-y-0 before:-left-4 before:w-4 before:bg-linear-to-l before:to-transparent',
                    row.canUpdate
                      ? 'bg-background before:from-background group-hover/portal-row:bg-[color-mix(in_oklab,var(--background)_80%,var(--muted))]'
                      : 'bg-[color-mix(in_oklab,var(--background)_90%,var(--muted))] before:from-[color-mix(in_oklab,var(--background)_90%,var(--muted))]'
                  )}
                >
                  <RowActions
                    actions={projection.approvalActions}
                    row={row}
                    showIdleLabel
                    onAction={(actionId) => onAction(row.id, actionId)}
                  />
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ApprovalCards({
  emptyAction,
  onAction,
  projection,
}: {
  emptyAction?: React.ReactNode;
  onAction: (rowId: string, actionId: string) => void;
  projection: PortalProjectionResult;
}) {
  if (projection.rows.length === 0) return <EmptyRows action={emptyAction} />;
  const [titleColumn, ...rest] = projection.columns;
  const pillColumns = rest.filter((column) => column.kind === 'select');
  const detailColumns = rest.filter((column) => column.kind !== 'select');
  return (
    <ul className="divide-y divide-border">
      {projection.rows.map((row) => (
        <li
          key={row.id}
          className="flex flex-col gap-3 px-4 py-3.5 @2xl:flex-row @2xl:items-start @2xl:justify-between"
          data-portal-row={row.id}
        >
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-foreground">
                {titleColumn
                  ? formatPortalValue(readCell(row, titleColumn.id).value)
                  : row.id}
              </span>
              {pillColumns.map((column) => (
                <PortalCell key={column.id} column={column} row={row} />
              ))}
            </div>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-xs @lg:grid-cols-3 @3xl:grid-cols-4">
              {detailColumns.map((column) => {
                const isWideText =
                  column.kind === 'text' &&
                  /\b(?:note|notes|description|summary|comment)\b/iu.test(
                    `${column.id} ${column.name}`
                  );
                return (
                  <div
                    key={column.id}
                    className={cn(
                      'min-w-0',
                      isWideText && 'col-span-2 @lg:col-span-2 @3xl:col-span-3'
                    )}
                    data-portal-cell={column.id}
                  >
                    <dt className="text-muted-foreground">{column.name}</dt>
                    <dd className={isWideText ? 'break-words' : 'truncate'}>
                      <PortalCell column={column} row={row} />
                    </dd>
                  </div>
                );
              })}
            </dl>
          </div>
          <div className="flex shrink-0 items-center gap-2 @2xl:w-52 @2xl:justify-end">
            {row.availableActionIds.length === 0 && (
              <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                <LockIcon className="size-3" />
                No decision needed
              </span>
            )}
            <RowActions
              actions={projection.approvalActions}
              row={row}
              onAction={(actionId) => onAction(row.id, actionId)}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

function WirePayload({ projection }: { projection: PortalProjectionResult }) {
  const payload = JSON.stringify(projection, null, 2);
  return (
    <section
      aria-label="Wire payload"
      className="border-t border-border bg-muted/30"
      data-slot="database-portal-wire-payload"
    >
      <div className="flex items-center justify-between gap-2 px-4 py-2 text-xs">
        <span className="inline-flex items-center gap-1.5 font-medium">
          <BracesIcon className="size-3.5" />
          Wire payload
        </span>
        <span className="text-muted-foreground">
          {new TextEncoder().encode(payload).length.toLocaleString('en-US')}{' '}
          bytes sent to this browser
        </span>
      </div>
      <pre className="max-h-72 overflow-auto px-4 pb-4 font-mono text-[11px] leading-relaxed text-muted-foreground">
        {payload}
      </pre>
    </section>
  );
}

/** Switches the previewed persona and summarizes what that persona can see. */
export function PortalViewAsBar({
  actorId,
  className,
  onActorChange,
  onWirePayloadOpenChange,
  personas,
  portal,
  wirePayloadOpen = false,
  workspace,
}: {
  actorId: string;
  className?: string;
  onActorChange: (actorId: string) => void;
  onWirePayloadOpenChange?: (open: boolean) => void;
  personas: readonly PortalPersona[];
  portal: PortalDefinition;
  wirePayloadOpen?: boolean;
  workspace: RelationalWorkspaceInput;
}) {
  const persona =
    personas.find((item) => item.actor.id === actorId) ?? personas[0];
  const simulation = React.useMemo(
    () =>
      persona ? simulatePortalViewAs(workspace, portal, persona.actor) : null,
    [persona, portal, workspace]
  );
  if (!persona || !simulation) return null;
  const { diagnostics } = simulation;
  const columnNames = new Map(
    workspace.tables
      .find((table) => table.schema.id === portal.tableId)
      ?.schema.columns.map((column) => [column.id, column.name])
  );
  const hiddenNames = diagnostics.hiddenColumnIds.map(
    (id) => columnNames.get(id) ?? id
  );
  const locked = diagnostics.schemaLockedForActor;

  return (
    <div
      className={cn(
        'flex flex-col gap-2.5 border-b border-border px-4 py-3',
        className
      )}
      data-slot="database-portal-view-as"
    >
      <div className="flex items-center gap-2">
        <span className="shrink-0 text-xs font-medium text-muted-foreground">
          View as
        </span>
        <div
          aria-label="View as"
          className="flex max-w-full [scrollbar-width:none] flex-nowrap items-center gap-0.5 overflow-x-auto rounded-full border border-border/60 bg-muted/50 [mask-image:linear-gradient(to_right,black_calc(100%-24px),transparent)] p-0.5 sm:[mask-image:none] [&::-webkit-scrollbar]:hidden"
          role="radiogroup"
        >
          {personas.map((item) => {
            const selected = item.actor.id === persona.actor.id;
            return (
              <button
                key={item.actor.id}
                aria-checked={selected}
                className={cn(
                  'inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium whitespace-nowrap transition-colors',
                  selected
                    ? 'bg-background text-foreground shadow-2xs'
                    : 'text-muted-foreground hover:text-foreground'
                )}
                data-portal-persona={item.actor.id}
                role="radio"
                type="button"
                onClick={() => onActorChange(item.actor.id)}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          {(() => {
            const isApproverRestricted =
              portal.kind === 'approval-dashboard' &&
              !diagnostics.rowOwnerBypass &&
              diagnostics.visibleRowCount === 0 &&
              diagnostics.totalSourceRows > 0;
            const isCreateOnlyIntake =
              portal.kind === 'intake-form' &&
              diagnostics.visibleRowCount === 0;
            const scopeLabel = isApproverRestricted
              ? 'Approvers & admins only'
              : isCreateOnlyIntake
                ? 'Create-only form'
                : diagnostics.rowOwnerBypass || !portal.rowOwnerColumns?.length
                  ? 'All rows'
                  : diagnostics.actorRowOwnerIdentity
                    ? `Rows owned by ${diagnostics.actorRowOwnerIdentity}`
                    : 'No owner match';
            return (
              <span
                className="inline-flex h-6 items-center gap-1 rounded-md border border-border px-2"
                data-portal-row-scope={
                  isApproverRestricted
                    ? 'restricted'
                    : isCreateOnlyIntake
                      ? 'create-only'
                      : diagnostics.rowOwnerBypass
                        ? 'all'
                        : 'own'
                }
              >
                {diagnostics.rowOwnerBypass ||
                isApproverRestricted ||
                isCreateOnlyIntake ? (
                  <LockIcon className="size-3 text-muted-foreground" />
                ) : (
                  <UsersIcon className="size-3 text-muted-foreground" />
                )}
                {scopeLabel}
              </span>
            );
          })()}
          <span className="inline-flex h-6 items-center rounded-md border border-border px-2 tabular-nums">
            {diagnostics.visibleRowCount} of {diagnostics.totalSourceRows} rows
          </span>
          {hiddenNames.length > 0 && (
            <span
              className="inline-flex h-6 items-center gap-1 rounded-md border border-dashed border-border px-2 text-muted-foreground"
              data-portal-hidden-columns={diagnostics.hiddenColumnIds.join(' ')}
              title={hiddenNames.join(', ')}
            >
              <EyeOffIcon className="size-3" />
              {hiddenNames.length} hidden: {hiddenNames.join(', ')}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <span
            className={cn(
              'inline-flex h-6 items-center gap-1 rounded-md px-2 font-medium',
              locked
                ? 'bg-muted text-muted-foreground'
                : 'bg-primary/15 text-foreground'
            )}
            data-portal-schema={locked ? 'locked' : 'editable'}
          >
            {locked ? (
              <LockIcon className="size-3" />
            ) : (
              <LockOpenIcon className="size-3" />
            )}
            {locked ? 'Schema locked' : 'Schema editable'}
          </span>
          {onWirePayloadOpenChange && (
            <Button
              aria-expanded={wirePayloadOpen}
              className="h-6 gap-1 px-2 text-xs"
              size="sm"
              type="button"
              variant={wirePayloadOpen ? 'secondary' : 'ghost'}
              onClick={() => onWirePayloadOpenChange(!wirePayloadOpen)}
            >
              <BracesIcon className="size-3" />
              Wire payload
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Conditional intake form that creates rows through the portal rules. */
export function PortalIntakeForm({
  actor,
  className,
  onWorkspaceChange,
  portal,
  workspace,
}: {
  actor: PortalActor;
  className?: string;
  onWorkspaceChange?: (next: RelationalWorkspaceInput) => void;
  portal: PortalDefinition;
  workspace: RelationalWorkspaceInput;
}) {
  const [draft, setDraft] = React.useState<Record<string, string>>({});
  const [attempted, setAttempted] = React.useState(false);
  const { feedback, run, setFeedback } = usePortalMutation({
    actor,
    onWorkspaceChange,
    portal,
    workspace,
  });
  const table = workspace.tables.find(
    (item) => item.schema.id === portal.tableId
  );
  const numericIds = new Set(
    table?.schema.columns
      .filter((column) => column.kind === 'number')
      .map((column) => column.id)
  );
  const values: Record<string, unknown> = {};
  for (const [columnId, raw] of Object.entries(draft)) {
    if (raw.trim()) {
      values[columnId] = toDraftValue(raw, numericIds.has(columnId));
    }
  }
  const evaluation = evaluateIntakeFormState(portal, actor, values);
  const { canCreate } = React.useMemo(
    () => projectPortalView(workspace, portal, actor).permissions,
    [actor, portal, workspace]
  );
  const owner = readOwnerScope(portal, actor);

  const submit = (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    setAttempted(true);
    const cells: Record<string, unknown> = {};
    for (const field of evaluation.fields) {
      if (
        field.visible &&
        !field.locked &&
        Object.hasOwn(values, field.columnId)
      ) {
        cells[field.columnId] = values[field.columnId];
      }
    }
    const ids = new Set(table?.rows.map((row) => row.id));
    let index = ids.size + 1;
    while (ids.has(`${portal.tableId}-${index}`)) index += 1;
    const decision = run(
      { cells, kind: 'create', rowId: `${portal.tableId}-${index}` },
      portal.intake?.successMessage ?? 'Submitted.'
    );
    if (decision.ok) {
      setDraft({});
      setAttempted(false);
    }
  };

  if (!canCreate) {
    return (
      <div
        className={cn(
          'flex flex-col items-center gap-1.5 px-6 py-10 text-center text-xs text-muted-foreground',
          className
        )}
        data-slot="database-portal-intake"
      >
        <LockIcon className="size-4" />
        This form doesn't accept submissions from the {actor.role} role.
      </div>
    );
  }

  return (
    <form
      noValidate
      className={cn(
        'mx-auto flex w-full max-w-lg flex-col gap-4 px-4 py-5',
        className
      )}
      data-slot="database-portal-intake"
      onSubmit={submit}
    >
      {evaluation.fields
        .filter((field) => field.visible)
        .map((field) => {
          const id = `portal-intake-${portal.id}-${field.columnId}`;
          const error = attempted
            ? evaluation.fieldErrors[field.columnId]
            : undefined;
          const raw = draft[field.columnId] ?? '';
          const setValue = (next: string) => {
            setFeedback(null);
            setDraft((prev) => ({ ...prev, [field.columnId]: next }));
          };
          const multiline =
            !field.options &&
            !numericIds.has(field.columnId) &&
            table?.schema.primaryColumn !== field.columnId;
          return (
            <div
              key={field.columnId}
              className="flex flex-col gap-1.5"
              data-portal-field={field.columnId}
              data-portal-field-required={field.required ? 'true' : undefined}
            >
              <label
                className="flex items-center justify-between gap-2 text-xs font-medium"
                htmlFor={field.options ? undefined : id}
                id={`${id}-label`}
              >
                <span className="inline-flex items-center gap-1">
                  {field.locked && (
                    <LockIcon className="size-3 text-muted-foreground" />
                  )}
                  {field.label}
                </span>
                {field.required && (
                  <span className="text-[11px] font-normal text-muted-foreground">
                    Required
                  </span>
                )}
              </label>
              {field.locked ? (
                <div
                  className="flex h-9 items-center justify-between rounded-md border border-dashed border-border bg-muted/40 px-3 text-sm text-muted-foreground"
                  id={id}
                >
                  {field.value === null ? (
                    '—'
                  ) : (
                    <StatusPill value={formatPortalValue(field.value)} />
                  )}
                  <span className="text-[11px]">Set by the workspace</span>
                </div>
              ) : field.options ? (
                <div
                  aria-labelledby={`${id}-label`}
                  className="flex flex-wrap gap-1.5"
                  id={id}
                  role="radiogroup"
                >
                  {field.options.map((option) => (
                    <button
                      key={option}
                      aria-checked={raw === option}
                      className={cn(
                        'h-8 rounded-md border px-3 text-xs transition-colors',
                        raw === option
                          ? 'border-primary/60 bg-primary/15 font-medium text-foreground'
                          : 'border-border hover:bg-accent'
                      )}
                      role="radio"
                      type="button"
                      onClick={() => setValue(option)}
                    >
                      {option}
                    </button>
                  ))}
                </div>
              ) : multiline ? (
                <Textarea
                  aria-invalid={error ? true : undefined}
                  className="min-h-20 text-sm"
                  id={id}
                  placeholder={field.placeholder}
                  value={raw}
                  onChange={(event) => setValue(event.target.value)}
                />
              ) : (
                <Input
                  aria-invalid={error ? true : undefined}
                  id={id}
                  inputMode={
                    numericIds.has(field.columnId) ? 'decimal' : undefined
                  }
                  placeholder={field.placeholder}
                  value={raw}
                  onChange={(event) => setValue(event.target.value)}
                />
              )}
              {(error ?? field.helperText) && (
                <p
                  className={cn(
                    'text-[11px]',
                    error ? 'text-destructive' : 'text-muted-foreground'
                  )}
                >
                  {error ?? field.helperText}
                </p>
              )}
            </div>
          );
        })}
      <FeedbackLine feedback={feedback} />
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
        {owner ? (
          <span
            className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
            data-portal-owner-stamp={owner}
          >
            <UsersIcon className="size-3.5" />
            Owner {owner} is stamped on submit
          </span>
        ) : (
          <span />
        )}
        <Button size="sm" type="submit">
          {portal.intake?.submitLabel ?? 'Submit'}
        </Button>
      </div>
    </form>
  );
}

/** Renders a record portal, approval dashboard, or intake form for one person. */
export function DatabasePortalView({
  actor,
  className,
  emptyAction,
  onWorkspaceChange,
  portal,
  wirePayloadOpen = false,
  workspace,
}: {
  actor: PortalActor;
  className?: string;
  emptyAction?: React.ReactNode;
  onWorkspaceChange?: (next: RelationalWorkspaceInput) => void;
  portal: PortalDefinition;
  wirePayloadOpen?: boolean;
  workspace: RelationalWorkspaceInput;
}) {
  const projection = React.useMemo(
    () => projectPortalView(workspace, portal, actor),
    [actor, portal, workspace]
  );
  const [revision, setRevision] = React.useState(0);
  const { feedback, run } = usePortalMutation({
    actor,
    onWorkspaceChange,
    portal,
    workspace,
  });

  const runAction = (rowId: string, actionId: string) => {
    run({ actionId, kind: 'update', rowId });
  };
  const runEdit = (
    row: PortalProjectedRow,
    column: PortalProjectedColumn,
    raw: string
  ) => {
    const numeric = column.kind === 'number';
    const decision = run({
      kind: 'update',
      patch: { [column.id]: toDraftValue(raw, numeric) },
      rowId: row.id,
    });
    if (!decision.ok) setRevision((value) => value + 1);
  };

  return (
    <div
      className={cn('@container flex flex-col', className)}
      data-portal-kind={projection.kind}
      data-slot="database-portal"
    >
      {projection.kind !== 'intake-form' && feedback && (
        <div className="border-b border-border px-4 py-2">
          <FeedbackLine feedback={feedback} />
        </div>
      )}
      {projection.invalidPortal ? (
        <p
          className="px-4 py-8 text-center text-xs text-destructive"
          role="alert"
        >
          This portal's rules don't match the workspace.
        </p>
      ) : projection.kind === 'intake-form' ? (
        <PortalIntakeForm
          actor={actor}
          portal={portal}
          workspace={workspace}
          onWorkspaceChange={onWorkspaceChange}
        />
      ) : projection.kind === 'approval-dashboard' ? (
        <ApprovalCards
          emptyAction={emptyAction}
          projection={projection}
          onAction={runAction}
        />
      ) : (
        <RecordPortalTable
          emptyAction={emptyAction}
          projection={projection}
          revision={revision}
          onAction={runAction}
          onEdit={runEdit}
        />
      )}
      {wirePayloadOpen && <WirePayload projection={projection} />}
    </div>
  );
}
