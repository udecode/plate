'use client';

import { cn } from 'cn';
import {
  ArrowRightIcon,
  CheckIcon,
  DownloadIcon,
  FileCodeIcon,
  FileTextIcon,
  FileUpIcon,
  RadicalIcon,
  RotateCcwIcon,
  TableIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import {
  applyTableMerge,
  exportStyledXlsxWorkbook,
  parseAirtableSource,
  parseCsvSource,
  parseXlsxSource,
  planTableMerge,
  type RelationalScalarColumnDef,
  type RelationalTableInput,
  type RelationalWorkspaceInput,
  type StyledXlsxExportOptions,
  suggestColumnMappings,
  type TableIoColumnMapping,
  type TableIoFormat,
  type TableIoParsedTable,
  type TableIoParseResult,
  type TableMergeDuplicateKeyPolicy,
  type TableMergeEmptyCellPolicy,
  type TableMergeMode,
} from 'platejs/database/records';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';

import {
  TableMergeDiffRows,
  TableMergeSummaryPills,
} from './records-tableio-shell';

/** A one-click import source the workbench can load and preview. */
export type TableIoSource = Readonly<{
  description: string;
  fileName: string;
  format: TableIoFormat;
  id: string;
  label: string;
  load: () => Promise<TableIoParseResult> | TableIoParseResult;
  targetTableId: string;
}>;

type ScalarKind = RelationalScalarColumnDef['kind'];

type ImportDraft = Readonly<{
  fileName: string;
  formulaHeaders: ReadonlySet<string>;
  mappings: readonly TableIoColumnMapping[];
  parse: TableIoParseResult;
  primaryKeyColumnId: string;
  sourceId: string;
  tableIndex: number;
  targetTableId: string;
}>;

type Feedback = Readonly<{
  draft: ImportDraft | null;
  message: string;
  tone: 'error' | 'success';
  workspace: RelationalWorkspaceInput;
}>;

const SCALAR_KINDS: readonly ScalarKind[] = [
  'text',
  'number',
  'date',
  'select',
  'boolean',
];

const XLSX_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const MODE_OPTIONS = [
  ['upsert', 'Upsert by Key'],
  ['append', 'Append'],
  ['replace', 'Replace'],
] as const;

const EMPTY_OPTIONS = [
  ['skip', 'Keep existing'],
  ['clear', 'Clear cell'],
] as const;

const DUPLICATE_OPTIONS = [
  ['conflict', 'Flag conflict'],
  ['first-wins', 'First wins'],
  ['last-wins', 'Last wins'],
] as const;

const FORMULA_OPTIONS = [
  ['values-only', 'Values only'],
  ['compiled-formulas', 'Compiled Excel A1 formulas'],
] as const;

const NEUTRALIZE_OPTIONS = [
  ['quote-prefix', 'OOXML quotePrefix'],
  ['apostrophe', 'Apostrophe prefix'],
] as const;

const WORKBENCH_TABS = [
  ['import', 'Import & Merge'],
  ['export', 'Export .xlsx'],
] as const;

const UPLOAD_ACCEPT = '.csv,.tsv,.txt,.xlsx,.json,.zip';

function columnLettersToIndex(letters: string) {
  let index = 0;
  for (const char of letters.toUpperCase()) {
    index = index * 26 + (char.charCodeAt(0) - 64);
  }
  return index - 1;
}

function readFormulaHeaders(table: TableIoParsedTable | undefined) {
  const headers = new Set<string>();
  for (const formula of table?.detectedFormulas ?? []) {
    if (formula.sheetName !== table?.name) continue;
    const letters = /^\$?([A-Za-z]{1,3})/u.exec(formula.cellRef)?.[1];
    const header = letters
      ? table.headers[columnLettersToIndex(letters)]
      : undefined;
    if (header) headers.add(header);
  }
  return headers;
}

function findTable(workspace: RelationalWorkspaceInput, tableId: string) {
  return (
    workspace.tables.find((table) => table.schema.id === tableId) ??
    workspace.tables[0]
  );
}

function pickPrimaryKey(
  table: RelationalTableInput | undefined,
  mappings: readonly TableIoColumnMapping[]
) {
  const active = mappings.filter((mapping) => !mapping.skip);
  const primary = table?.schema.primaryColumn;
  if (primary && active.some((mapping) => mapping.targetColumnId === primary)) {
    return primary;
  }
  return active[0]?.targetColumnId ?? '';
}

function createDraft({
  fileName,
  parse,
  sourceId,
  tableIndex = 0,
  targetTableId,
  workspace,
}: {
  fileName: string;
  parse: TableIoParseResult;
  sourceId: string;
  tableIndex?: number;
  targetTableId: string;
  workspace: RelationalWorkspaceInput;
}): ImportDraft {
  const table = findTable(workspace, targetTableId);
  const source = parse.ok ? parse.tables[tableIndex] : undefined;
  // Cached formula results are derived data; import them only on request.
  const formulaHeaders = readFormulaHeaders(source);
  const mappings = source
    ? suggestColumnMappings(source.inferredColumns, table?.schema).map(
        (mapping) =>
          formulaHeaders.has(mapping.sourceHeader)
            ? { ...mapping, skip: true }
            : mapping
      )
    : [];

  return {
    fileName,
    formulaHeaders,
    mappings,
    parse,
    primaryKeyColumnId: pickPrimaryKey(table, mappings),
    sourceId,
    tableIndex,
    targetTableId: table?.schema.id ?? targetTableId,
  };
}

function replaceTable(
  workspace: RelationalWorkspaceInput,
  table: RelationalTableInput
): RelationalWorkspaceInput {
  return {
    ...workspace,
    tables: workspace.tables.map((item) =>
      item.schema.id === table.schema.id ? table : item
    ),
  };
}

async function parseUpload(file: File): Promise<TableIoParseResult> {
  const name = file.name.toLowerCase();
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (name.endsWith('.xlsx')) return parseXlsxSource(bytes);
  if (name.endsWith('.zip')) return parseAirtableSource(bytes);
  if (name.endsWith('.json')) {
    return parseAirtableSource(new TextDecoder().decode(bytes));
  }
  return parseCsvSource(bytes, {
    tableName: file.name.replace(/\.[^.]+$/u, ''),
  });
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: ReadonlyArray<readonly [T, string]>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div className="grid gap-1.5">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <div
        aria-label={label}
        className="flex rounded-md bg-muted p-0.5"
        role="radiogroup"
      >
        {options.map(([optionValue, optionLabel]) => {
          const checked = optionValue === value;
          return (
            <button
              key={optionValue}
              aria-checked={checked}
              className={cn(
                'h-7 flex-1 rounded px-2 text-xs font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
                checked
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              )}
              role="radio"
              type="button"
              onClick={() => onChange(optionValue)}
            >
              {optionLabel}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function ToggleRow({
  checked,
  description,
  label,
  onCheckedChange,
}: {
  checked: boolean;
  description: string;
  label: string;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <button
      aria-checked={checked}
      aria-label={label}
      className="flex min-h-10 w-full items-center justify-between gap-3 rounded-md px-2 py-2 text-left transition-colors outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/50"
      role="switch"
      type="button"
      onClick={() => onCheckedChange(!checked)}
    >
      <span className="min-w-0">
        <span className="block text-sm font-medium text-foreground">
          {label}
        </span>
        <span className="block text-xs text-muted-foreground">
          {description}
        </span>
      </span>
      <span
        className={cn(
          'inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors',
          checked ? 'bg-primary' : 'bg-input dark:bg-input/80'
        )}
      >
        <span
          className={cn(
            'size-4 rounded-full bg-background shadow-sm transition-transform',
            checked && 'translate-x-4'
          )}
        />
      </span>
    </button>
  );
}

function Chip({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex h-5 items-center gap-1 rounded px-1.5 text-[11px] font-medium',
        className ?? 'bg-muted text-muted-foreground'
      )}
    >
      {children}
    </span>
  );
}

function Panel({
  actions,
  children,
  className,
  title,
}: {
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  title: string;
}) {
  return (
    <section
      aria-label={title}
      className={cn(
        'flex min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-background',
        className
      )}
    >
      <header className="flex min-h-11 flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2">
        <h4 className="text-sm font-semibold text-foreground">{title}</h4>
        {actions}
      </header>
      {children}
    </section>
  );
}

function ColumnMapper({
  draft,
  source,
  table,
  onMappingsChange,
}: {
  draft: ImportDraft;
  source: TableIoParsedTable;
  table: RelationalTableInput;
  onMappingsChange: (mappings: readonly TableIoColumnMapping[]) => void;
}) {
  const existing = new Map(
    table.schema.columns.map((column) => [column.id, column] as const)
  );
  const update = (index: number, patch: Partial<TableIoColumnMapping>) =>
    onMappingsChange(
      draft.mappings.map((mapping, i) =>
        i === index ? { ...mapping, ...patch } : mapping
      )
    );

  return (
    <div className="relative">
      <div className="max-h-[26rem] overflow-y-auto pb-2">
        <div
          className="sticky top-0 z-10 hidden grid-cols-[minmax(12rem,1.4fr)_minmax(5.5rem,0.8fr)_minmax(10rem,1.2fr)_minmax(4.5rem,0.6fr)_3.25rem] bg-muted/60 text-xs text-muted-foreground backdrop-blur sm:grid"
          role="row"
        >
          <div className="px-4 py-2 font-medium" role="columnheader">
            Source header
          </div>
          <div className="px-2 py-2 font-medium" role="columnheader">
            Inferred
          </div>
          <div className="px-2 py-2 font-medium" role="columnheader">
            Target column
          </div>
          <div className="px-2 py-2 font-medium" role="columnheader">
            Kind
          </div>
          <div className="px-4 py-2 text-right font-medium" role="columnheader">
            Skip
          </div>
        </div>
        <div className="divide-y divide-border text-xs">
          {draft.mappings.map((mapping, index) => {
            const inferred = source.inferredColumns.find(
              (column) => column.header === mapping.sourceHeader
            );
            const target = existing.get(mapping.targetColumnId);
            const isFormula = draft.formulaHeaders.has(mapping.sourceHeader);
            return (
              <div
                key={mapping.sourceHeader}
                className={cn(
                  'grid grid-cols-[minmax(0,1fr)_auto_auto] items-start gap-x-2 gap-y-2 border-t border-border px-3 py-2.5 first:border-t-0 sm:grid-cols-[minmax(12rem,1.4fr)_minmax(5.5rem,0.8fr)_minmax(10rem,1.2fr)_minmax(4.5rem,0.6fr)_3.25rem] sm:gap-0 sm:border-t sm:px-0 sm:py-0 sm:first:border-t',
                  mapping.skip && 'opacity-55'
                )}
                data-mapping={mapping.sourceHeader}
              >
                <div className="col-span-2 min-w-0 sm:col-span-1 sm:px-4 sm:py-2.5">
                  <div className="flex items-center gap-1.5 font-medium text-foreground">
                    {mapping.sourceHeader}
                    {(isFormula || inferred?.readOnly) && (
                      <RadicalIcon
                        aria-label="Computed in source"
                        className="size-3.5 text-muted-foreground"
                      />
                    )}
                  </div>
                  <div className="mt-0.5 truncate text-muted-foreground sm:max-w-48">
                    {inferred?.sampleValues.join(' · ') || 'No values'}
                  </div>
                </div>
                <div className="flex flex-wrap items-start justify-end gap-1 sm:justify-start sm:px-2 sm:py-2.5">
                  <Chip className="bg-primary/15 text-foreground">
                    {inferred?.kind ?? mapping.targetKind}
                  </Chip>
                  {inferred &&
                    inferred.formatHint !== 'plain' &&
                    inferred.formatHint !==
                      (inferred.kind ?? mapping.targetKind) && (
                      <Chip>{inferred.formatHint}</Chip>
                    )}
                </div>
                <div className="min-w-0 sm:px-2 sm:py-2">
                  <Input
                    aria-label={`Target column for ${mapping.sourceHeader}`}
                    className="h-8 font-mono text-xs md:text-xs"
                    disabled={mapping.skip}
                    spellCheck={false}
                    value={mapping.targetColumnId}
                    onChange={(event) =>
                      update(index, { targetColumnId: event.target.value })
                    }
                  />
                  <div className="mt-1 text-[11px] text-muted-foreground">
                    {target ? `→ ${target.name}` : 'Creates a new column'}
                  </div>
                </div>
                <div className="sm:px-2 sm:py-2">
                  {target !== undefined ? (
                    <span className="inline-flex h-8 items-center text-xs text-muted-foreground">
                      {target.kind}
                    </span>
                  ) : (
                    <Select
                      disabled={mapping.skip}
                      value={mapping.targetKind}
                      onValueChange={(next) =>
                        update(index, { targetKind: next as ScalarKind })
                      }
                    >
                      <SelectTrigger
                        aria-label={`Kind for ${mapping.sourceHeader}`}
                        className="h-8 w-full bg-background px-2 text-xs text-foreground data-[size=sm]:h-8 [&_svg]:size-3.5"
                        size="sm"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {SCALAR_KINDS.map((kind) => (
                          <SelectItem
                            key={kind}
                            className="text-xs"
                            value={kind}
                          >
                            {kind}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </div>
                <div className="flex justify-end sm:px-4 sm:py-2.5">
                  <div className="inline-flex h-8 items-center justify-end gap-1.5">
                    <span
                      aria-hidden="true"
                      className="text-[11px] text-muted-foreground sm:hidden"
                    >
                      Skip
                    </span>
                    <Checkbox
                      aria-label={`Skip ${mapping.sourceHeader}`}
                      checked={mapping.skip === true}
                      onCheckedChange={(checked) =>
                        update(index, { skip: checked === true })
                      }
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
      {draft.mappings.length > 5 && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-linear-to-t from-background via-background/80 to-transparent"
        />
      )}
    </div>
  );
}

function ImportPanel({
  baseline,
  sources,
  workspace,
  onWorkspaceChange,
}: {
  baseline: RelationalWorkspaceInput;
  sources: readonly TableIoSource[];
  workspace: RelationalWorkspaceInput;
  onWorkspaceChange: (workspace: RelationalWorkspaceInput) => void;
}) {
  const [draft, setDraft] = React.useState<ImportDraft | null>(() => {
    const first = sources[0];
    const parse = first?.load();
    if (!first || !parse || parse instanceof Promise) return null;
    return createDraft({
      fileName: first.fileName,
      parse,
      sourceId: first.id,
      targetTableId: first.targetTableId,
      workspace,
    });
  });
  const [loadingId, setLoadingId] = React.useState<string | null>(null);
  const [mode, setMode] = React.useState<TableMergeMode>('upsert');
  const [emptyPolicy, setEmptyPolicy] =
    React.useState<TableMergeEmptyCellPolicy>('skip');
  const [duplicatePolicy, setDuplicatePolicy] =
    React.useState<TableMergeDuplicateKeyPolicy>('conflict');
  const [feedback, setFeedback] = React.useState<Feedback | null>(null);
  const loadRequest = React.useRef(0);
  const fileInput = React.useRef<HTMLInputElement>(null);

  const targetTable = findTable(
    workspace,
    draft?.targetTableId ?? workspace.tables[0]?.schema.id ?? ''
  );
  const source =
    draft?.parse.ok === true ? draft.parse.tables[draft.tableIndex] : undefined;

  const plan = React.useMemo(() => {
    if (!draft || !source || !targetTable) return null;
    return planTableMerge(targetTable, source, {
      columnMappings: draft.mappings,
      duplicateSourceKeyPolicy: duplicatePolicy,
      emptyCellPolicy: emptyPolicy,
      mode,
      primaryKeyColumnId:
        mode === 'append' ? undefined : draft.primaryKeyColumnId || undefined,
      workspace,
    });
  }, [
    draft,
    duplicatePolicy,
    emptyPolicy,
    mode,
    source,
    targetTable,
    workspace,
  ]);

  const load = async (
    sourceId: string,
    fileName: string,
    targetTableId: string,
    read: () => Promise<TableIoParseResult> | TableIoParseResult
  ) => {
    loadRequest.current += 1;
    const request = loadRequest.current;
    setLoadingId(sourceId);
    const parse = await read();
    if (request !== loadRequest.current) return;
    setLoadingId(null);
    setDraft(
      createDraft({ fileName, parse, sourceId, targetTableId, workspace })
    );
  };

  const redraft = (patch: { tableIndex?: number; targetTableId?: string }) => {
    if (!draft) return;
    setDraft(
      createDraft({
        fileName: draft.fileName,
        parse: draft.parse,
        sourceId: draft.sourceId,
        tableIndex: patch.tableIndex ?? draft.tableIndex,
        targetTableId: patch.targetTableId ?? draft.targetTableId,
        workspace,
      })
    );
  };

  const setMappings = (mappings: readonly TableIoColumnMapping[]) => {
    if (!draft) return;
    const keepKey = mappings.some(
      (mapping) =>
        !mapping.skip && mapping.targetColumnId === draft.primaryKeyColumnId
    );
    setDraft({
      ...draft,
      mappings,
      primaryKeyColumnId: keepKey
        ? draft.primaryKeyColumnId
        : pickPrimaryKey(targetTable, mappings),
    });
  };

  const apply = () => {
    if (!plan || !targetTable) return;
    const result = applyTableMerge(targetTable, plan);
    if (!result.ok) {
      setFeedback({ draft, message: result.message, tone: 'error', workspace });
      return;
    }
    const next = replaceTable(workspace, result.table);
    onWorkspaceChange(next);
    const { creates, deletes, updates } = plan.summary;
    setFeedback({
      draft,
      message: `Merged into ${targetTable.schema.name}: ${creates} created, ${updates} updated, ${deletes} deleted.`,
      tone: 'success',
      workspace: next,
    });
  };

  const revert = () => {
    onWorkspaceChange(baseline);
    setFeedback({
      draft,
      message: 'Restored the baseline workspace.',
      tone: 'success',
      workspace: baseline,
    });
  };

  const summary = plan?.summary;
  const writes = summary
    ? summary.creates + summary.updates + summary.deletes
    : 0;
  const blockers = summary ? summary.conflicts + summary.errors : 0;
  const blocked = !!plan?.blockedReason || blockers > 0;
  const canApply = !!plan && !blocked && writes > 0;
  const notice =
    feedback?.workspace === workspace && feedback.draft === draft
      ? feedback
      : null;
  const status = !plan
    ? ''
    : plan.blockedReason
      ? plan.blockedReason
      : blockers > 0
        ? `Resolve ${blockers} ${blockers === 1 ? 'conflict' : 'conflicts'} before applying.`
        : writes === 0
          ? `${targetTable?.schema.name} already matches this source.`
          : `Ready to write ${writes} ${writes === 1 ? 'row' : 'rows'} into ${targetTable?.schema.name}.`;
  const keyOptions = (draft?.mappings ?? []).filter((mapping) => !mapping.skip);
  const columnNames = new Map<string, string>([
    ...(targetTable?.schema.columns ?? []).map(
      (column) => [column.id, column.name] as const
    ),
    ...(plan?.newColumns ?? []).map(
      (column) => [column.id, column.name] as const
    ),
  ]);

  return (
    <div className="grid gap-4" data-slot="table-io-import">
      <div className="grid gap-2 @3xl:grid-cols-[repeat(3,minmax(0,1fr))_auto]">
        {sources.map((item) => {
          const selected = draft?.sourceId === item.id;
          return (
            <button
              key={item.id}
              aria-pressed={selected}
              className={cn(
                'group flex min-w-0 items-start gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
                selected
                  ? 'border-primary/40 bg-primary/5'
                  : 'border-border bg-background hover:bg-muted/40'
              )}
              type="button"
              onClick={() =>
                void load(item.id, item.fileName, item.targetTableId, item.load)
              }
            >
              <FileTextIcon
                className={cn(
                  'mt-0.5 size-4 shrink-0',
                  selected ? 'text-foreground' : 'text-muted-foreground'
                )}
              />
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium text-foreground">
                  {loadingId === item.id ? 'Reading…' : item.label}
                </span>
                <span className="block truncate text-xs text-muted-foreground">
                  {item.description}
                </span>
              </span>
            </button>
          );
        })}
        <Button
          className="h-auto min-h-14 gap-2 border-dashed"
          type="button"
          variant="outline"
          onClick={() => fileInput.current?.click()}
        >
          <FileUpIcon className="size-4" />
          Upload file
        </Button>
        <input
          ref={fileInput}
          accept={UPLOAD_ACCEPT}
          aria-label="Upload a CSV, Excel, or Airtable export"
          className="sr-only"
          tabIndex={-1}
          type="file"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (!file) return;
            void load('upload', file.name, draft?.targetTableId ?? '', () =>
              parseUpload(file)
            );
          }}
        />
      </div>

      {draft && !draft.parse.ok && (
        <p
          className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive"
          role="alert"
        >
          <TriangleAlertIcon className="size-4 shrink-0" />
          {draft.fileName}: {draft.parse.message}
        </p>
      )}

      {draft?.parse.ok && source && targetTable && plan && (
        <>
          <div className="grid gap-4 @4xl:grid-cols-[minmax(0,1fr)_17rem]">
            <Panel
              actions={
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span className="inline-flex min-w-0 items-center gap-1">
                    <MiddleTruncate>{draft.fileName}</MiddleTruncate>
                    <span className="shrink-0">
                      · {draft.mappings.length}{' '}
                      {draft.mappings.length === 1 ? 'column' : 'columns'} ·{' '}
                      {source.rows.length}{' '}
                      {source.rows.length === 1 ? 'row' : 'rows'}
                    </span>
                  </span>
                  {draft.parse.tables.length > 1 && (
                    <Select
                      value={String(draft.tableIndex)}
                      onValueChange={(next) =>
                        redraft({ tableIndex: Number(next) })
                      }
                    >
                      <SelectTrigger
                        aria-label="Source sheet"
                        className="h-7 w-auto gap-1 bg-background px-2 text-xs text-foreground data-[size=sm]:h-7 [&_svg]:size-3.5"
                        size="sm"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {draft.parse.tables.map((table, index) => (
                          <SelectItem
                            key={table.name}
                            className="text-xs"
                            value={String(index)}
                          >
                            {table.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </div>
              }
              title="Column mapping"
            >
              <ColumnMapper
                draft={draft}
                source={source}
                table={targetTable}
                onMappingsChange={setMappings}
              />
              {source.warnings.length > 0 && (
                <ul className="border-t border-border bg-muted/30 px-4 py-2 text-xs text-muted-foreground">
                  {source.warnings.slice(0, 3).map((warning) => (
                    <li key={warning}>{warning}</li>
                  ))}
                </ul>
              )}
            </Panel>

            <Panel title="Merge settings">
              <div className="grid gap-4 p-4">
                <div className="grid gap-1.5">
                  <span className="text-xs font-medium text-muted-foreground">
                    Target table
                  </span>
                  <Select
                    value={targetTable.schema.id}
                    onValueChange={(next) => redraft({ targetTableId: next })}
                  >
                    <SelectTrigger
                      aria-label="Target table"
                      className="h-8 w-full bg-background px-2.5 text-xs text-foreground data-[size=sm]:h-8 [&_svg]:size-3.5"
                      size="sm"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {workspace.tables.map((table) => (
                        <SelectItem
                          key={table.schema.id}
                          className="text-xs"
                          value={table.schema.id}
                        >
                          {table.schema.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <Segmented
                  label="Mode"
                  options={MODE_OPTIONS}
                  value={mode}
                  onChange={setMode}
                />
                <div className="grid gap-1.5">
                  <span className="text-xs font-medium text-muted-foreground">
                    Primary key
                  </span>
                  <Select
                    disabled={mode === 'append'}
                    value={draft.primaryKeyColumnId}
                    onValueChange={(next) =>
                      setDraft({
                        ...draft,
                        primaryKeyColumnId: next,
                      })
                    }
                  >
                    <SelectTrigger
                      aria-label="Primary key"
                      className="h-8 w-full bg-background px-2.5 text-xs text-foreground data-[size=sm]:h-8 [&_svg]:size-3.5"
                      size="sm"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {keyOptions.map((mapping) => (
                        <SelectItem
                          key={mapping.targetColumnId}
                          className="text-xs"
                          value={mapping.targetColumnId}
                        >
                          {columnNames.get(mapping.targetColumnId) ??
                            mapping.sourceHeader}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <Segmented
                  label="Empty cells"
                  options={EMPTY_OPTIONS}
                  value={emptyPolicy}
                  onChange={setEmptyPolicy}
                />
                <Segmented
                  label="Duplicate keys"
                  options={DUPLICATE_OPTIONS}
                  value={duplicatePolicy}
                  onChange={setDuplicatePolicy}
                />
              </div>
            </Panel>
          </div>

          <Panel
            actions={
              <div className="flex flex-wrap items-center gap-2">
                <TableMergeSummaryPills summary={plan.summary} />
                {workspace !== baseline && (
                  <Button
                    className="h-7 gap-1 px-2 text-xs"
                    size="sm"
                    type="button"
                    variant="ghost"
                    onClick={revert}
                  >
                    <RotateCcwIcon className="size-3.5" />
                    Revert
                  </Button>
                )}
                <Button
                  className="h-7 gap-1.5 px-2.5 text-xs"
                  disabled={!canApply}
                  size="sm"
                  type="button"
                  onClick={apply}
                >
                  <ArrowRightIcon className="size-3.5" />
                  Apply Merge
                </Button>
              </div>
            }
            title="Dry-run preview"
          >
            {(notice || blocked) && (
              <div className="border-b border-border bg-muted/30 px-4 py-2">
                <p
                  className={cn(
                    'flex min-w-0 items-center gap-1.5 text-xs',
                    notice?.tone === 'error' || (!notice && blocked)
                      ? 'text-destructive'
                      : 'text-muted-foreground'
                  )}
                  role="status"
                >
                  {notice?.tone === 'success' ? (
                    <CheckIcon className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <TriangleAlertIcon className="size-3.5 shrink-0" />
                  )}
                  {notice?.message ?? status}
                </p>
              </div>
            )}
            <div className="max-h-[22rem] overflow-auto">
              <TableMergeDiffRows columnNames={columnNames} plan={plan} />
            </div>
          </Panel>
        </>
      )}
    </div>
  );
}

function ExportPanel({
  columnFormats,
  title,
  workspace,
}: {
  columnFormats?: StyledXlsxExportOptions['columnFormats'];
  title: string;
  workspace: RelationalWorkspaceInput;
}) {
  const [excluded, setExcluded] = React.useState<ReadonlySet<string>>(
    () => new Set()
  );
  const [freezeHeader, setFreezeHeader] = React.useState(true);
  const [autoFilter, setAutoFilter] = React.useState(true);
  const [totalsRow, setTotalsRow] = React.useState(true);
  const [summarySheet, setSummarySheet] = React.useState(true);
  const [formulaMode, setFormulaMode] = React.useState<
    'compiled-formulas' | 'values-only'
  >('compiled-formulas');
  const [neutralization, setNeutralization] = React.useState<
    'apostrophe' | 'quote-prefix'
  >('quote-prefix');

  const fileName = `${title.toLowerCase().replaceAll(/[^a-z0-9]+/gu, '-')}.xlsx`;

  const workbook = React.useMemo(
    () =>
      exportStyledXlsxWorkbook(workspace, {
        autoFilter,
        columnFormats,
        formulaMode,
        freezeHeader,
        includeTotalsRow: totalsRow,
        stringNeutralizationMode: neutralization,
        ...(summarySheet ? { summarySheet: { title } } : {}),
        tableIds: workspace.tables
          .map((table) => table.schema.id)
          .filter((id) => !excluded.has(id)),
      }),
    [
      autoFilter,
      columnFormats,
      excluded,
      formulaMode,
      freezeHeader,
      neutralization,
      summarySheet,
      title,
      totalsRow,
      workspace,
    ]
  );

  const download = () => {
    if (!workbook.ok) return;
    const url = URL.createObjectURL(
      new Blob([new Uint8Array(workbook.bytes)], { type: XLSX_MIME })
    );
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const toggleTable = (id: string, include: boolean) => {
    const next = new Set(excluded);
    if (include) next.delete(id);
    else next.add(id);
    setExcluded(next);
  };

  return (
    <div
      className="grid gap-4 @4xl:grid-cols-[19rem_minmax(0,1fr)]"
      data-slot="table-io-export"
    >
      <Panel title="Workbook options">
        <div className="grid gap-4 p-3">
          <fieldset className="grid gap-1">
            <legend className="px-2 pb-1 text-xs font-medium text-muted-foreground">
              Sheets
            </legend>
            {workspace.tables.map((table) => (
              <label
                key={table.schema.id}
                className="flex items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-muted/50"
              >
                <Checkbox
                  checked={!excluded.has(table.schema.id)}
                  onCheckedChange={(checked) =>
                    toggleTable(table.schema.id, checked === true)
                  }
                />
                <span className="flex-1 text-sm text-foreground">
                  {table.schema.name}
                </span>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {table.rows.length} rows
                </span>
              </label>
            ))}
          </fieldset>
          <div className="grid gap-0.5 border-t border-border pt-3">
            <ToggleRow
              checked={freezeHeader}
              description="Keep column titles visible"
              label="Freeze Header"
              onCheckedChange={setFreezeHeader}
            />
            <ToggleRow
              checked={autoFilter}
              description="Filter buttons on every header"
              label="AutoFilter"
              onCheckedChange={setAutoFilter}
            />
            <ToggleRow
              checked={totalsRow}
              description="SUM row under numeric columns"
              label="Totals Row"
              onCheckedChange={setTotalsRow}
            />
            <ToggleRow
              checked={summarySheet}
              description="Cover sheet with sheet counts"
              label="Executive Summary Sheet"
              onCheckedChange={setSummarySheet}
            />
          </div>
          <div className="grid gap-3 border-t border-border px-1 pt-3">
            <Segmented
              label="Formula mode"
              options={FORMULA_OPTIONS}
              value={formulaMode}
              onChange={setFormulaMode}
            />
            <Segmented
              label="Neutralization mode"
              options={NEUTRALIZE_OPTIONS}
              value={neutralization}
              onChange={setNeutralization}
            />
          </div>
        </div>
      </Panel>

      <Panel
        actions={
          <Button
            className="gap-1.5"
            disabled={!workbook.ok}
            size="sm"
            type="button"
            onClick={download}
          >
            <DownloadIcon className="size-3.5" />
            Download .xlsx
          </Button>
        }
        title="Workbook package"
      >
        {workbook.ok ? (
          <div
            className="grid gap-4 p-4"
            data-xlsx-bytes={workbook.bytes.length}
          >
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
              <span className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
                <FileCodeIcon className="size-4 shrink-0 text-muted-foreground" />
                <MiddleTruncate>{fileName}</MiddleTruncate>
              </span>
              <span className="text-xs text-muted-foreground tabular-nums">
                {formatBytes(workbook.bytes.length)} ·{' '}
                {workbook.partNames.length} parts · {workbook.sheets.length}{' '}
                sheets
              </span>
            </div>
            <div className="overflow-x-auto rounded-md border border-border">
              <table className="w-full min-w-[30rem] border-collapse text-left text-xs">
                <thead className="bg-muted/40 text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 font-medium">Sheet</th>
                    <th className="px-3 py-2 text-right font-medium">Rows</th>
                    <th className="px-3 py-2 text-right font-medium">
                      Columns
                    </th>
                    <th className="px-3 py-2 text-right font-medium">
                      Formulas
                    </th>
                    <th className="px-3 py-2 text-right font-medium">
                      Neutralized
                    </th>
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  {workbook.sheets.map((sheet) => (
                    <tr
                      key={sheet.tableId}
                      className="border-t border-border"
                      data-xlsx-sheet={sheet.tableId}
                    >
                      <td className="px-3 py-2 font-medium text-foreground">
                        <span className="flex items-center gap-1.5">
                          <TableIcon className="size-3.5 text-muted-foreground" />
                          {sheet.sheetName}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-right">{sheet.rowCount}</td>
                      <td className="px-3 py-2 text-right">
                        {sheet.columnCount}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {sheet.compiledFormulaCount}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {sheet.neutralizedCellCount}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div>
              <h5 className="mb-1.5 text-xs font-medium text-muted-foreground">
                ECMA-376 parts
              </h5>
              <ul className="grid gap-x-4 gap-y-1 font-mono text-xs text-foreground @2xl:grid-cols-2">
                {workbook.partNames.map((part) => (
                  <li key={part} className="flex min-w-0" data-xlsx-part={part}>
                    <MiddleTruncate>{part}</MiddleTruncate>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        ) : (
          <p className="flex items-center gap-2 px-4 py-8 text-sm text-muted-foreground">
            <TriangleAlertIcon className="size-4" />
            {workbook.message}
          </p>
        )}
      </Panel>
    </div>
  );
}

/** Import, merge, and export workbench for a relational workspace. */
export function TableIoWorkbench({
  baseline,
  className,
  columnFormats,
  sources,
  title,
}: {
  baseline: RelationalWorkspaceInput;
  className?: string;
  columnFormats?: StyledXlsxExportOptions['columnFormats'];
  sources: readonly TableIoSource[];
  title: string;
}) {
  const [edit, setEdit] = React.useState<{
    baseline: RelationalWorkspaceInput;
    workspace: RelationalWorkspaceInput;
  } | null>(null);
  const [tab, setTab] = React.useState<'export' | 'import'>('import');
  // A new baseline from the host discards edits made against the old one.
  const workspace = edit?.baseline === baseline ? edit.workspace : baseline;
  const setWorkspace = (next: RelationalWorkspaceInput) =>
    setEdit({ baseline, workspace: next });

  return (
    <div
      className={cn(
        '@container overflow-hidden rounded-xl border border-border bg-background',
        className
      )}
      data-slot="table-io-workbench"
    >
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/20 px-3 py-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <h3 className="text-sm font-semibold text-foreground">{title}</h3>
          <ul aria-label="Workspace tables" className="flex flex-wrap gap-1.5">
            {workspace.tables.map((table) => (
              <li
                key={table.schema.id}
                className="inline-flex h-6 items-center gap-1.5 rounded-md bg-muted/60 px-2 text-xs text-muted-foreground"
                data-table-stats={table.schema.id}
              >
                <TableIcon className="size-3" />
                <span className="font-medium text-foreground">
                  {table.schema.name}
                </span>
                <span className="tabular-nums">
                  {table.rows.length} rows · {table.schema.columns.length} cols
                </span>
              </li>
            ))}
          </ul>
        </div>
        <div
          className="inline-flex items-center gap-0.5 rounded-md border border-border/60 bg-muted/50 p-0.5"
          role="tablist"
        >
          {WORKBENCH_TABS.map(([value, label]) => (
            <button
              key={value}
              aria-selected={tab === value}
              className={cn(
                'inline-flex h-6 items-center gap-1.5 rounded-sm px-2.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
                tab === value
                  ? 'bg-background text-foreground shadow-2xs'
                  : 'text-muted-foreground hover:text-foreground'
              )}
              role="tab"
              type="button"
              onClick={() => setTab(value)}
            >
              {value === 'import' ? (
                <FileUpIcon className="size-3.5" />
              ) : (
                <DownloadIcon className="size-3.5" />
              )}
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="bg-muted/20 p-4">
        <div hidden={tab !== 'import'} role="tabpanel">
          <ImportPanel
            baseline={baseline}
            sources={sources}
            workspace={workspace}
            onWorkspaceChange={setWorkspace}
          />
        </div>
        <div hidden={tab !== 'export'} role="tabpanel">
          <ExportPanel
            columnFormats={columnFormats}
            title={title}
            workspace={workspace}
          />
        </div>
      </div>
    </div>
  );
}
