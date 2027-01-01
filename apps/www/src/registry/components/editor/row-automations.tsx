'use client';

import { cn } from 'cn';
import {
  CalendarIcon,
  EyeOffIcon,
  LockIcon,
  MessageSquareTextIcon,
  XIcon,
} from 'lucide-react';
import {
  byId,
  elementOf,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  replace,
  type Reader,
} from 'platejs';
import {
  evaluateCronRules,
  evaluateRowTriggers,
  executeRowButton,
  isRowButtonDisabled,
  projectUpdateRequestView,
  type RowAutomationActor,
  type RowAutomationRow,
  type RowAutomationRule,
  type RowAutomationRunRecord,
  type RowButtonDefinition,
  type RowScalarValue,
  type RowUpdateRequest,
  type RowUpdateRequestDecision,
  submitRowUpdateRequest,
  unlockApprovedRow,
} from 'platejs/labs/database/automations';
import { lockNodes, unlockNodes } from 'platejs/lock';
import { useEditor, useEditorSelector } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

import {
  type RowAutomationColumnDef,
  describeRowTrigger,
  formatRowCellValue,
  ROW_STATUS_TONE,
  RUN_STATUS_TONE,
} from './row-automations-shell';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

export type { RowAutomationColumnDef } from './row-automations-shell';

type RowValues = Readonly<Record<string, RowScalarValue>>;

const CRON_LOOKBACK_MS = 72 * 60 * 60 * 1000;

const parseCell = (
  kind: RowAutomationColumnDef['kind'],
  text: string
): RowScalarValue => {
  const trimmed = text.trim();

  if (kind === 'tags') {
    return trimmed
      .split(',')
      .map((tag) => tag.trim())
      .filter(Boolean);
  }
  if (kind === 'currency' && /\d/.test(trimmed)) {
    const amount = Number(trimmed.replace(/[^\d.-]/g, ''));

    return Number.isFinite(amount) ? amount : trimmed;
  }

  return trimmed;
};

const findTable = (reader: Reader, tableId: string) => {
  const key = byId(reader, tableId);
  const node = key && elementOf(reader, key)?.node;
  return node?.type === 'table' ? node : undefined;
};

const isHeaderRow = (tr: NodeJSON): boolean =>
  isElementNode(tr) &&
  tr.children.length > 0 &&
  tr.children.every(
    (cell) =>
      isElementNode(cell) &&
      (cell.type === 'th' || Boolean((cell as { header?: boolean }).header))
  );

// Reads the table's data rows by their durable `tr.id`, one value per column.
const readTableValues = (
  table: NodeJSON | undefined,
  columns: readonly RowAutomationColumnDef[]
) => {
  const values = new Map<string, RowValues>();

  if (!table || !isElementNode(table)) return values;

  for (const tr of table.children) {
    if (!isElementNode(tr) || typeof tr.id !== 'string') continue;
    if (isHeaderRow(tr)) continue;

    const row: Record<string, RowScalarValue> = {};

    columns.forEach((column, index) => {
      const cell = tr.children[index];
      row[column.key] = parseCell(column.kind, cell ? nodeText(cell) : '');
    });
    values.set(tr.id, row);
  }

  return values;
};

const rowSignature = (
  columns: readonly RowAutomationColumnDef[],
  values: RowValues | undefined
) =>
  columns
    .map((column) => formatRowCellValue(column.kind, values?.[column.key]))
    .join('\u001F');

function Pill({
  children,
  tone,
}: {
  children: React.ReactNode;
  tone?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium',
        tone ?? 'bg-muted text-muted-foreground'
      )}
    >
      {children}
    </span>
  );
}

function UpdateRequestSheet({
  columns,
  onClose,
  onSubmit,
  request,
  row,
}: {
  columns: readonly RowAutomationColumnDef[];
  onClose: () => void;
  onSubmit: (
    patch: Record<string, RowScalarValue>,
    decision?: RowUpdateRequestDecision
  ) => void;
  request: RowUpdateRequest;
  row: RowAutomationRow;
}) {
  const view = projectUpdateRequestView(row, request);
  const kindOf = new Map(columns.map((column) => [column.key, column.kind]));
  const [draft, setDraft] = React.useState(() =>
    Object.fromEntries(
      view.editableFields.map((field) => [
        field,
        formatRowCellValue(kindOf.get(field), view.editableValues[field]),
      ])
    )
  );
  const shared = new Set([...view.visibleFields, ...view.editableFields]);
  const hidden = columns.filter((column) => !shared.has(column.key));
  const pending = view.status === 'pending';
  const submit = (decision?: RowUpdateRequestDecision) => {
    const patch: Record<string, RowScalarValue> = {};

    if (decision !== 'approve') {
      for (const field of view.editableFields) {
        patch[field] = parseCell(kindOf.get(field), draft[field] ?? '');
      }
    }
    onSubmit(patch, decision);
  };

  return (
    <div
      className="flex flex-col gap-3 p-3"
      data-request-id={view.requestId}
      data-slot="row-update-request"
      data-state={view.status}
    >
      <div className="flex items-start gap-2">
        <MessageSquareTextIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <p className="font-medium">External update request</p>
          <p className="truncate text-xs text-muted-foreground">
            Link sent to {view.recipientEmail}
          </p>
        </div>
        <Button
          aria-label="Close update request"
          size="icon-xs"
          type="button"
          variant="ghost"
          onClick={onClose}
        >
          <XIcon />
        </Button>
      </div>

      {view.message ? (
        <p className="rounded-md bg-muted/40 px-2.5 py-2 text-xs">
          {view.message}
        </p>
      ) : null}

      <div className="flex flex-col gap-2">
        {columns
          .filter((column) => shared.has(column.key))
          .map((column) => {
            const editable = view.editableFields.includes(column.key);

            return editable ? (
              <label className="flex flex-col gap-1" key={column.key}>
                <span className="text-xs text-muted-foreground">
                  {column.label} · editable
                </span>
                <Input
                  className="h-8 text-xs"
                  disabled={!pending}
                  value={draft[column.key] ?? ''}
                  onChange={(event) =>
                    setDraft((prev) => ({
                      ...prev,
                      [column.key]: event.target.value,
                    }))
                  }
                />
              </label>
            ) : (
              <div className="flex flex-col gap-1" key={column.key}>
                <span className="text-xs text-muted-foreground">
                  {column.label}
                </span>
                <span className="rounded-md border border-border px-2.5 py-1.5 text-xs">
                  {formatRowCellValue(
                    column.kind,
                    view.visibleValues[column.key]
                  ) || '—'}
                </span>
              </div>
            );
          })}
      </div>

      {hidden.length > 0 ? (
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <EyeOffIcon className="mt-0.5 size-3 shrink-0" />
          Hidden from recipient:{' '}
          {hidden.map((column) => column.label).join(', ')}
        </p>
      ) : null}

      {pending ? (
        <div className="flex flex-wrap gap-1.5">
          <Button size="xs" type="button" onClick={() => submit()}>
            Submit update
          </Button>
          {view.allowDecision ? (
            <>
              <Button
                size="xs"
                type="button"
                variant="outline"
                onClick={() => submit('approve')}
              >
                Approve
              </Button>
              <Button
                size="xs"
                type="button"
                variant="outline"
                onClick={() => submit('decline')}
              >
                Decline
              </Button>
            </>
          ) : null}
        </div>
      ) : (
        <Pill>Request {view.status}</Pill>
      )}
      <p className="text-xs text-muted-foreground">
        Expires {view.expiresAt.slice(0, 10)} · row revision {view.rowRevision}
      </p>
    </div>
  );
}

function RunTimeline({
  nameOf,
  runs,
}: {
  nameOf: (actorId: string) => string;
  runs: readonly RowAutomationRunRecord[];
}) {
  if (runs.length === 0) {
    return (
      <p className="p-3 text-xs text-muted-foreground">
        No runs yet. Press a row action to start one.
      </p>
    );
  }

  return (
    <ol
      className="flex flex-col divide-y divide-border"
      data-slot="row-run-log"
    >
      {runs.map((run) => (
        <li
          className="flex flex-col gap-1 px-3 py-2 text-xs"
          data-run-status={run.status}
          key={run.runId}
        >
          <div className="flex items-center gap-1.5">
            <Pill tone={RUN_STATUS_TONE[run.status]}>{run.status}</Pill>
            <span className="font-medium">{run.triggerKind}</span>
            <span className="truncate text-muted-foreground">
              {run.actorIsAgent ? (
                <PlateAiIcon className="mr-0.5 inline size-3" />
              ) : null}
              {nameOf(run.actorId)}
            </span>
            <span className="ms-auto shrink-0 text-muted-foreground">
              hop {run.hopDepth}
            </span>
          </div>
          <p className="text-muted-foreground">
            {run.rowId}
            {run.changedFields.length > 0
              ? ` · ${run.changedFields.join(', ')}`
              : ''}
            {run.webhookCount > 0 ? ` · ${run.webhookCount} webhook` : ''}
          </p>
          {run.status === 'blocked' && run.reason ? (
            <p className="text-rose-700 dark:text-rose-300">{run.reason}</p>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

function describeIdleRowState({
  actor,
  nameOf,
  row,
  status,
}: {
  actor: RowAutomationActor;
  nameOf: (actorId: string) => string;
  row: RowAutomationRow;
  status: string;
}): string {
  if (status === 'Draft') {
    if (row.createdBy && row.createdBy !== actor.actorId) {
      return `Draft · waiting for ${nameOf(row.createdBy)} to submit`;
    }
    return 'Draft · no actions available';
  }
  if (status === 'Pending Review') {
    return 'Pending review · awaiting approver';
  }
  if (status === 'Docs Requested') {
    return 'Awaiting vendor documents';
  }
  return 'No actions available for this role';
}

function RowActionCard({
  actor,
  buttons,
  label,
  nameOf,
  onOpenRequest,
  onRun,
  onUnlock,
  pendingRequest,
  row,
}: {
  actor: RowAutomationActor;
  buttons: readonly RowButtonDefinition[];
  label: string;
  nameOf: (actorId: string) => string;
  onOpenRequest: (requestId: string) => void;
  onRun: (row: RowAutomationRow, button: RowButtonDefinition) => void;
  onUnlock: (row: RowAutomationRow) => void;
  pendingRequest?: RowUpdateRequest;
  row: RowAutomationRow;
}) {
  const [confirming, setConfirming] =
    React.useState<RowButtonDefinition | null>(null);
  const status = typeof row.values.status === 'string' ? row.values.status : '';
  const actionableButtons = buttons.filter(
    (button) => !isRowButtonDisabled(row, button, actor).disabled
  );

  return (
    <li
      className="flex flex-col gap-2 px-3 py-2.5"
      data-row-id={row.id}
      data-state={row.locked ? 'locked' : 'open'}
    >
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-medium">{label}</span>
        {status ? <Pill tone={ROW_STATUS_TONE[status]}>{status}</Pill> : null}
      </div>

      {row.locked ? (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <LockIcon className="size-3 shrink-0" />
          <span className="min-w-0 flex-1 truncate">
            {row.lockApprovedBy
              ? `Approved by ${nameOf(row.lockApprovedBy)}`
              : (row.lockedReason ?? 'Locked')}
          </span>
          <button
            className="shrink-0 underline-offset-2 hover:text-foreground hover:underline"
            type="button"
            onClick={() => onUnlock(row)}
          >
            Dual-control unlock
          </button>
        </div>
      ) : confirming ? (
        <div className="flex flex-col gap-2 rounded-md border border-border bg-muted/40 p-2 text-xs">
          <p>{confirming.confirmMessage}</p>
          <div className="flex gap-1.5">
            <Button
              size="xs"
              type="button"
              variant={
                confirming.variant === 'destructive' ? 'destructive' : 'default'
              }
              onClick={() => {
                setConfirming(null);
                onRun(row, confirming);
              }}
            >
              {confirming.label}
            </Button>
            <Button
              size="xs"
              type="button"
              variant="ghost"
              onClick={() => setConfirming(null)}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : actionableButtons.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {actionableButtons.map((button) => (
            <Button
              key={button.id}
              data-button-id={button.id}
              size="xs"
              type="button"
              variant={button.variant ?? 'default'}
              onClick={() =>
                button.confirmMessage
                  ? setConfirming(button)
                  : onRun(row, button)
              }
            >
              {button.label}
            </Button>
          ))}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          {describeIdleRowState({ actor, nameOf, row, status })}
        </p>
      )}

      {pendingRequest ? (
        <button
          className="flex items-center gap-1.5 self-start text-xs text-sky-700 underline-offset-2 hover:underline dark:text-sky-300"
          type="button"
          onClick={() => onOpenRequest(pendingRequest.requestId)}
        >
          <MessageSquareTextIcon className="size-3" />
          Open update request · {pendingRequest.recipientEmail}
        </button>
      ) : null}
    </li>
  );
}

export function RowAutomationsWorkbench({
  actor,
  actorNames,
  buttons,
  className,
  columns,
  initialRows,
  onRowsChange,
  rules,
  tableId,
  tableTitle,
}: {
  actor: RowAutomationActor;
  actorNames?: Readonly<Record<string, string>>;
  buttons: readonly RowButtonDefinition[];
  className?: string;
  columns: readonly RowAutomationColumnDef[];
  initialRows: readonly RowAutomationRow[];
  onRowsChange?: (rows: readonly RowAutomationRow[]) => void;
  rules: readonly RowAutomationRule[];
  tableId: string;
  tableTitle?: string;
}) {
  const editor = useEditor();
  const table = useEditorSelector((ed) => findTable(ed, tableId), {
    dependsOn: 'document',
  });
  const [meta, setMeta] = React.useState(initialRows);
  const [runs, setRuns] = React.useState<readonly RowAutomationRunRecord[]>([]);
  const [requests, setRequests] = React.useState<readonly RowUpdateRequest[]>(
    []
  );
  const [tab, setTab] = React.useState<'activity' | 'automations' | 'rows'>(
    'rows'
  );
  const [openRequestId, setOpenRequestId] = React.useState<string | null>(null);
  const lastCronMsRef = React.useRef<number | null>(null);
  const [feedback, setFeedback] = React.useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  // Last table values this panel wrote or saw, so its own writes never re-trigger rules.
  const seenRef = React.useRef<Map<string, RowValues> | null>(null);

  const live = React.useMemo(
    () => readTableValues(table, columns),
    [table, columns]
  );
  const rows = React.useMemo(() => {
    const metaById = new Map(meta.map((row) => [row.id, row]));
    const derived: RowAutomationRow[] = [];

    for (const [id, liveValues] of live.entries()) {
      const existing = metaById.get(id);

      derived.push(
        existing
          ? { ...existing, values: { ...existing.values, ...liveValues } }
          : { id, revision: 1, values: liveValues }
      );
    }

    return derived;
  }, [live, meta]);
  const nameOf = (actorId: string) => actorNames?.[actorId] ?? actorId;

  const record = (
    nextRuns: readonly RowAutomationRunRecord[],
    created: readonly RowUpdateRequest[]
  ) => {
    setRuns((prev) => [...[...nextRuns].reverse(), ...prev].slice(0, 40));
    if (created.length > 0) setRequests((prev) => [...prev, ...created]);
  };

  const commit = (
    pairs: ReadonlyArray<readonly [RowAutomationRow, RowAutomationRow]>
  ) => {
    // The lock guard judges a transaction against the state it started from, so
    // an unlock must commit before the same row's cells can change.
    const unlocks = pairs.filter(
      ([before, after]) => before.locked && !after.locked
    );

    if (unlocks.length > 0) {
      let missingUnlockTarget = false;
      const unlocked = editor.updateResult((tx) => {
        for (const [, after] of unlocks) {
          const key = byId(tx, after.id);

          if (!key) {
            missingUnlockTarget = true;
            return;
          }
          unlockNodes(tx, { at: key });
        }
      });

      if (missingUnlockTarget || unlocked.status === 'refused') {
        setFeedback({ ok: false, text: 'The editor refused this row unlock.' });
        return false;
      }
    }

    let mutatedEditor = false;
    let missingTarget = false;
    const written = editor.updateResult((tx) => {
      for (const [before, after] of pairs) {
        const rowKey = byId(tx, after.id);
        const entry = rowKey ? elementOf(tx, rowKey) : null;

        if (!entry || !isElementNode(entry.node)) {
          missingTarget = true;
          return;
        }
        const cellKeys: NodeKey[] = [];
        for (const [key, at] of tx.state.doc.nodes({
          anchor: { assoc: 1, pos: entry.at, root: entry.root },
          focus: { assoc: -1, pos: entry.end, root: entry.root },
        })) {
          if (key === entry.key) continue;
          if (tx.state.doc.resolve(at).at(-1)?.key === entry.key) {
            cellKeys.push(key);
          }
        }
        columns.forEach((column, index) => {
          const cellKey = cellKeys[index];
          if (!cellKey || index >= entry.node.children.length) return;
          const text = formatRowCellValue(
            column.kind,
            after.values[column.key]
          );

          if (
            text === formatRowCellValue(column.kind, before.values[column.key])
          ) {
            return;
          }
          const cell = elementOf(tx, cellKey);
          if (!cell) return;
          mutatedEditor = true;
          replace(
            tx,
            cell.at + 1,
            Math.max(cell.at + 1, cell.end - 1),
            cell.root,
            [{ children: [{ text }], type: 'paragraph' }]
          );
        });
        if (!before.locked && after.locked) {
          mutatedEditor = true;
          lockNodes(tx, { at: entry.key });
        }
      }
    });

    seenRef.current = readTableValues(findTable(editor, tableId), columns);
    if (
      missingTarget ||
      written.status === 'refused' ||
      (mutatedEditor && written.status !== 'committed')
    ) {
      if (unlocks.length > 0) {
        editor.update((tx) => {
          for (const [, after] of unlocks) {
            const key = byId(tx, after.id);

            if (key) lockNodes(tx, { at: key });
          }
        });
      }
      setFeedback({ ok: false, text: 'The editor refused this row write.' });
      return false;
    }

    const next = new Map(pairs.map(([, after]) => [after.id, after]));
    setMeta((prev) => {
      const updated = prev.map((row) => next.get(row.id) ?? row);
      const seenIds = new Set(updated.map((row) => row.id));
      for (const [id, row] of next.entries()) {
        if (!seenIds.has(id)) updated.push(row);
      }
      return updated;
    });
    onRowsChange?.(rows.map((row) => next.get(row.id) ?? row));
    return true;
  };

  // A hand edit in the table runs status and field-change rules as the current viewer.
  const onTableEdit = React.useEffectEvent((seen: Map<string, RowValues>) => {
    const nowMs = Date.now();
    const pairs: Array<readonly [RowAutomationRow, RowAutomationRow]> = [];
    const allRuns: RowAutomationRunRecord[] = [];
    const created: RowUpdateRequest[] = [];

    let blockedReason: string | undefined;

    for (const row of rows) {
      if (row.locked) continue;
      const before = seen.get(row.id);
      const after = live.get(row.id);

      if (!before || !after) continue;
      if (rowSignature(columns, before) === rowSignature(columns, after)) {
        continue;
      }

      const beforeRow = { ...row, values: { ...row.values, ...before } };
      const afterRow = {
        ...row,
        lastEditedBy: actor.actorId,
        pendingProposers: [
          ...new Set([...(row.pendingProposers ?? []), actor.actorId]),
        ].sort(),
        revision: row.revision + 1,
        values: { ...row.values, ...after },
      };
      const result = evaluateRowTriggers({
        actor,
        afterRow,
        beforeRow,
        nowMs,
        rules,
        tableId,
      });

      allRuns.push(...result.runs);
      if (!result.ok) {
        blockedReason = result.reason ?? 'Automation cascade blocked.';
        continue;
      }
      created.push(...result.createdUpdateRequests);
      pairs.push([afterRow, result.row]);
    }

    if (blockedReason) {
      record(allRuns, []);
      setFeedback({ ok: false, text: blockedReason });
      return;
    }
    if (pairs.length === 0) return;
    if (!commit(pairs)) return;
    record(allRuns, created);
  });

  React.useEffect(() => {
    const seen = seenRef.current;
    seenRef.current = live;
    if (seen) onTableEdit(seen);
  }, [live]);

  const runButton = (row: RowAutomationRow, button: RowButtonDefinition) => {
    const nowMs = Date.now();
    const result = executeRowButton({
      actor,
      button,
      nowMs,
      row,
      rules,
      tableId,
    });

    if (!result.ok) {
      record(result.runs, []);
      setFeedback({ ok: false, text: result.reason ?? 'Action blocked.' });
      return;
    }
    if (!commit([[row, result.row]])) return;
    record(result.runs, result.createdUpdateRequests);

    const request = result.createdUpdateRequests[0];
    const primaryColumn = columns[0];
    const primaryValue = primaryColumn
      ? row.values[primaryColumn.key]
      : undefined;
    const rowTitle =
      formatRowCellValue(primaryColumn?.kind, primaryValue) || row.id;
    const shortTitle = rowTitle.split(/[,(]/u)[0]?.trim() || rowTitle;
    const suffix = result.pendingWebhooks.length > 0 ? ' · webhook queued' : '';

    if (request) setOpenRequestId(request.requestId);
    setFeedback({
      ok: true,
      text: result.row.locked
        ? `${shortTitle} approved and locked${suffix}.`
        : request
          ? `Update link sent to ${request.recipientEmail}.`
          : `${shortTitle}: ${button.label} completed${suffix}.`,
    });
  };

  const unlock = (row: RowAutomationRow) => {
    const nowMs = Date.now();
    const result = unlockApprovedRow({
      actor,
      nowMs,
      row,
      tableId,
    });

    if (!result.ok) {
      record(result.runs, []);
      setFeedback({ ok: false, text: result.reason ?? 'Unlock blocked.' });
      return;
    }
    if (!commit([[row, result.row]])) return;
    record(result.runs, []);
    setFeedback({
      ok: true,
      text: `${nameOf(actor.actorId)} unlocked the row.`,
    });
  };

  const runScheduledCheck = () => {
    const nowMs = Date.now();
    const result = evaluateCronRules({
      afterMs: lastCronMsRef.current ?? nowMs - CRON_LOOKBACK_MS,
      maxSlotsPerRule: 1,
      nowMs,
      rows,
      rules,
      tableId,
    });
    const pairs = rows.flatMap((row) => {
      const next = result.rows.find((item) => item.id === row.id);

      return next && next !== row ? [[row, next] as const] : [];
    });
    const capped = result.runs.filter((run) => run.status === 'loop-capped');
    const slots = Object.values(result.dueSlotsByRule).flat().length;

    if (pairs.length > 0 && !commit(pairs)) return;
    lastCronMsRef.current = nowMs;
    record(result.runs, result.createdUpdateRequests);
    setFeedback({
      ok: capped.length === 0,
      text:
        slots === 0
          ? 'No schedule slots due since the last check.'
          : `${slots} slot${slots === 1 ? '' : 's'} due, ${result.executedCount} row run${result.executedCount === 1 ? '' : 's'}${result.createdUpdateRequests.length > 0 ? `, ${result.createdUpdateRequests.length} update request sent` : ''}${capped.length > 0 ? `, ${capped.length} loop capped` : ''}.`,
    });
  };

  const submitRequest = (
    request: RowUpdateRequest,
    patch: Record<string, RowScalarValue>,
    decision?: RowUpdateRequestDecision
  ) => {
    const row = rows.find((item) => item.id === request.rowId);

    if (!row) return;

    const result = submitRowUpdateRequest({
      actor: { actorId: request.recipientEmail },
      decision,
      nowMs: Date.now(),
      patch,
      request,
      row,
      rules,
    });

    if (!result.ok) {
      if (result.request.status === 'expired') {
        setRequests((prev) =>
          prev.map((item) =>
            item.requestId === request.requestId ? result.request : item
          )
        );
      }
      record(result.runs, []);
      setFeedback({ ok: false, text: result.reason ?? 'Update refused.' });
      return;
    }
    if (!commit([[row, result.row]])) return;
    setRequests((prev) =>
      prev.map((item) =>
        item.requestId === request.requestId ? result.request : item
      )
    );
    record(result.runs, result.createdUpdateRequests);
    setOpenRequestId(null);
    setFeedback({
      ok: true,
      text: `${request.recipientEmail} ${decision ? `${decision}d` : 'submitted'} the update.`,
    });
  };

  const openRequest = requests.find(
    (request) => request.requestId === openRequestId
  );
  const openRow = openRequest
    ? rows.find((row) => row.id === openRequest.rowId)
    : undefined;
  const firstKey = columns[0]?.key ?? '';

  return (
    <aside
      aria-label="Row automations"
      className={cn(
        'flex min-h-0 w-full flex-col overflow-hidden rounded-lg border border-border bg-background text-sm text-foreground lg:h-full lg:w-[340px] lg:shrink-0',
        className
      )}
      data-slot="row-automations"
    >
      <div className="flex flex-col gap-1.5 border-b border-border bg-muted/40 px-3 py-2">
        <span className="truncate text-xs font-semibold">
          {tableTitle ?? 'Row automations'}
        </span>
        <div className="flex items-center gap-0.5" role="tablist">
          {(
            [
              ['rows', 'Rows'],
              ['automations', 'Automations'],
              [
                'activity',
                `Activity${runs.length > 0 ? ` ${runs.length}` : ''}`,
              ],
            ] as const
          ).map(([id, label]) => (
            <button
              aria-selected={tab === id && !openRequest}
              className={cn(
                'h-6 rounded-sm px-2 text-xs font-medium whitespace-nowrap transition-colors',
                tab === id && !openRequest
                  ? 'bg-background text-foreground shadow-2xs'
                  : 'text-muted-foreground hover:text-foreground'
              )}
              key={id}
              role="tab"
              type="button"
              onClick={() => {
                setOpenRequestId(null);
                setTab(id);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="max-h-[520px] min-h-0 flex-1 overflow-y-auto in-data-[block-preview]:max-h-none">
        {openRequest && openRow ? (
          <UpdateRequestSheet
            columns={columns}
            key={openRequest.requestId}
            request={openRequest}
            row={openRow}
            onClose={() => setOpenRequestId(null)}
            onSubmit={(patch, decision) =>
              submitRequest(openRequest, patch, decision)
            }
          />
        ) : tab === 'rows' ? (
          <ul className="flex flex-col divide-y divide-border">
            {rows.map((row) => (
              <RowActionCard
                actor={actor}
                buttons={buttons}
                key={row.id}
                label={
                  formatRowCellValue(columns[0]?.kind, row.values[firstKey]) ||
                  row.id
                }
                nameOf={nameOf}
                pendingRequest={[...requests]
                  .reverse()
                  .find(
                    (request) =>
                      request.rowId === row.id && request.status === 'pending'
                  )}
                row={row}
                onOpenRequest={setOpenRequestId}
                onRun={runButton}
                onUnlock={unlock}
              />
            ))}
          </ul>
        ) : tab === 'automations' ? (
          <div className="flex flex-col gap-3 p-3">
            <ul className="flex flex-col gap-2">
              {rules.map((rule) => (
                <li
                  className="flex flex-col gap-0.5"
                  data-rule-id={rule.id}
                  data-state={rule.enabled ? 'enabled' : 'disabled'}
                  key={rule.id}
                >
                  <span className="flex items-center gap-1.5 text-xs font-medium">
                    <span
                      className={cn(
                        'size-1.5 rounded-full',
                        rule.enabled ? 'bg-emerald-500' : 'bg-muted-foreground'
                      )}
                    />
                    {rule.name}
                  </span>
                  <span className="ps-3 font-mono text-xs text-muted-foreground">
                    {describeRowTrigger(rule)}
                  </span>
                </li>
              ))}
            </ul>
            <Button
              className="self-start"
              size="xs"
              type="button"
              variant="outline"
              onClick={runScheduledCheck}
            >
              <CalendarIcon />
              Run scheduled check
            </Button>
          </div>
        ) : (
          <RunTimeline nameOf={nameOf} runs={runs} />
        )}
      </div>

      {feedback ? (
        <p
          className={cn(
            'border-t border-border bg-muted/20 px-3 py-2 text-xs',
            feedback.ok
              ? 'text-emerald-700 dark:text-emerald-300'
              : 'text-rose-700 dark:text-rose-300'
          )}
          data-slot="row-automation-feedback"
          data-state={feedback.ok ? 'ok' : 'blocked'}
          role="status"
        >
          {feedback.text}
        </p>
      ) : null}
    </aside>
  );
}
