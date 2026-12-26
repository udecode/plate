'use client';

import { cn } from 'cn';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CalendarDaysIcon,
  ChartColumnIcon,
  ChartGanttIcon,
  ChevronDownIcon,
  ChevronsUpDown,
  Code2Icon,
  Columns3Icon,
  DownloadIcon,
  Grid2X2,
  Grid3x3Icon,
  GripVerticalIcon,
  LayoutGridIcon,
  Link2Icon,
  ListIcon,
  SearchIcon,
  TableIcon,
  TriangleAlertIcon,
  XIcon,
} from 'lucide-react';
import { nodesSet, getPluginStore } from 'platejs';
import {
  type BasesViewType,
  evaluateBasesQuery,
  evaluateRelationalWorkspace,
  exportRecordsRowsCsv,
  formatFormulaScalar,
  formatRoundedDecimal,
  type FormulaScalar,
  isBlockedPropertyKey,
  isDecimalValue,
  isFormulaError,
  parseBasesQuerySpec,
  type RecordFieldValue,
  type RelationalColumnDef,
  type RelationalEvaluation,
  type RelationalTableEvaluation,
  type RelationalWorkspaceInput,
  type WorkspaceRecord,
} from 'platejs/database/records';
import { isComposingKeyEvent } from 'platejs/dom';
import {
  type EditorElementProps,
  EditorElement,
  useEditor,
  useEditorReadOnly,
  useForeignSurface,
  usePluginStore,
  nodeView,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { observeResize } from '@/registry/lib/resize-observer';

import {
  type CalendarRecordCreateDraft,
  RecordsCalendarView,
  RecordsChartView,
  RecordsGalleryView,
  RecordsPivotView,
  RecordsTimelineView,
} from './records-dataviz';
import { BaseRecordsQueryPlugin } from './records-plugin';
import {
  formatLedgerDisplayValue,
  formatShortIsoDate,
  isCurrencyLedgerColumn,
} from './records-workbook';

const BOARD_CARD_MIME = 'application/x-records-board-card';
const EMPTY_RECORDS: readonly WorkspaceRecord[] = [];

export const RecordsQueryPlugin = BaseRecordsQueryPlugin;

const VIEW_TYPE_ICON: Record<BasesViewType, React.ReactNode> = {
  board: <Columns3Icon className="size-3.5" />,
  calendar: <CalendarDaysIcon className="size-3.5" />,
  cards: <Grid2X2 className="size-3.5" />,
  chart: <ChartColumnIcon className="size-3.5" />,
  gallery: <LayoutGridIcon className="size-3.5" />,
  list: <ListIcon className="size-3.5" />,
  pivot: <Grid3x3Icon className="size-3.5" />,
  table: <TableIcon className="size-3.5" />,
  timeline: <ChartGanttIcon className="size-3.5" />,
};

const SUMMARY_OPTIONS = ['None', 'Count', 'Sum', 'Avg', 'Min', 'Max'] as const;
type SummaryOption = (typeof SUMMARY_OPTIONS)[number];

function formatSummaryLabel(summaryRef: string): string {
  const upper = summaryRef.trim().toUpperCase();
  if (upper === 'AVERAGE' || upper === 'MEAN') return 'AVG';
  if (
    upper === 'SUM' ||
    upper === 'AVG' ||
    upper === 'MIN' ||
    upper === 'MAX' ||
    upper === 'COUNT'
  ) {
    return upper;
  }
  return summaryRef.trim();
}

const BOARD_WORKFLOW_STAGE_ORDER: Readonly<Record<string, number>> = {
  backlog: 0,
  discovery: 0,
  draft: 0,
  intake: 0,
  planned: 0,
  screen: 0,
  todo: 0,
  active: 1,
  'in progress': 1,
  onsite: 1,
  proposal: 1,
  'pending review': 2,
  pending: 2,
  review: 2,
  approved: 3,
  'closed won': 3,
  completed: 3,
  done: 3,
  offer: 3,
  won: 3,
};

const boardWorkflowRank = (label: string): number =>
  BOARD_WORKFLOW_STAGE_ORDER[label.trim().toLowerCase()] ?? 99;

function formatSummaryDisplay(value: FormulaScalar, currency = false): string {
  const formatted = isDecimalValue(value)
    ? formatRoundedDecimal(value.value, 2)
    : formatFormulaScalar(value);
  if (!formatted) return '-';
  return formatLedgerDisplayValue(formatted, currency);
}

const RECORDS_STATUS_COLUMN_RE = /\b(?:status|stage)\b/iu;

function getRecordsStatusTone(value: string): string {
  const lower = value.trim().toLowerCase();
  if (/^(?:done|won|approved|offer|completed|closed won)$/u.test(lower)) {
    return 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300';
  }
  if (/^(?:in progress|proposal|onsite|active)$/u.test(lower)) {
    return 'bg-sky-500/12 text-sky-700 dark:text-sky-300';
  }
  if (/^(?:review|screen|pending)$/u.test(lower)) {
    return 'bg-amber-500/15 text-amber-700 dark:text-amber-300';
  }
  return 'bg-muted text-muted-foreground';
}

function formatRecordsQueryCell(
  value: FormulaScalar,
  colLabel: string
): string {
  const raw = isDecimalValue(value)
    ? formatRoundedDecimal(value.value, 2)
    : formatFormulaScalar(value);
  if (!raw) return '';
  if (typeof value === 'number' || isDecimalValue(value)) {
    return formatLedgerDisplayValue(raw, isCurrencyLedgerColumn(colLabel));
  }
  return formatShortIsoDate(raw) ?? raw;
}

function normalizeSummaryOption(summaryRef: string | undefined): SummaryOption {
  if (!summaryRef) return 'None';
  const upper = summaryRef.trim().toUpperCase();
  if (upper === 'COUNT') return 'Count';
  if (upper === 'SUM') return 'Sum';
  if (upper === 'AVG' || upper === 'AVERAGE' || upper === 'MEAN') return 'Avg';
  if (upper === 'MIN') return 'Min';
  if (upper === 'MAX') return 'Max';
  return 'None';
}

function readRecordValue(
  values: Readonly<Record<string, FormulaScalar>>,
  col: string
): FormulaScalar {
  return Object.hasOwn(values, col) ? (values[col] ?? null) : null;
}

function readColumnLabel(
  columnLabels: Readonly<Record<string, string>>,
  col: string
): string {
  return Object.hasOwn(columnLabels, col) ? (columnLabels[col] ?? col) : col;
}

function RecordsEmptyState({
  hasSearch,
  hasSourceRecords,
  onClear,
}: {
  hasSearch: boolean;
  hasSourceRecords: boolean;
  onClear: () => void;
}) {
  return (
    <div
      className="flex flex-col items-center justify-center gap-2 px-3 py-6 text-center text-xs text-muted-foreground"
      data-records-empty="true"
    >
      <span>{hasSourceRecords ? 'No matching records' : 'No records yet'}</span>
      {hasSearch && (
        <Button
          className="h-7 px-2.5 text-xs"
          data-records-clear-filter="empty"
          size="sm"
          type="button"
          variant="outline"
          onClick={onClear}
        >
          Clear filter
        </Button>
      )}
    </div>
  );
}

export function RecordsQueryElement(
  props: EditorElementProps<typeof RecordsQueryPlugin>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const records =
    usePluginStore(RecordsQueryPlugin, 'records') ?? EMPTY_RECORDS;
  const currentRecord =
    usePluginStore(RecordsQueryPlugin, 'currentRecord') ?? null;
  const highlightedRecordId =
    usePluginStore(RecordsQueryPlugin, 'highlightedRecordId') ?? null;
  const source = props.element.source ?? '';

  const parsed = React.useMemo(() => parseBasesQuerySpec(source), [source]);
  const tabsId = React.useId();

  const [activeViewName, setActiveViewName] = React.useState<string>(
    () => parsed.spec.views[0]?.name ?? 'Table'
  );
  const [search, setSearch] = React.useState('');
  const [sortOverride, setSortOverride] = React.useState<{
    direction: 'asc' | 'desc';
    property: string;
  } | null>(null);
  const [summaryOverrides, setSummaryOverrides] = React.useState<
    Record<string, Record<string, SummaryOption>>
  >({});
  const [lastSource, setLastSource] = React.useState(source);
  const [editingSource, setEditingSource] = React.useState(false);
  const [copiedCsv, setCopiedCsv] = React.useState(false);
  const copyTimerRef = React.useRef<number | null>(null);
  const [draggedCardId, setDraggedCardId] = React.useState<string | null>(null);
  const [dropColumn, setDropColumn] = React.useState<string | null>(null);
  const draggedCardIdRef = React.useRef<string | null>(null);
  const [knownBoardColumns, setKnownBoardColumns] = React.useState<
    Record<string, readonly string[]>
  >({});
  const {
    attach: attachQuerySurface,
    exit: exitQuerySurface,
    surfaceProps: querySurfaceProps,
  } = useForeignSurface({
    at: props.element,
    exitOnEscape: readOnly ? false : 'block',
    onExit: () => {
      if (editingSource) {
        setEditingSource(false);
      }
      return false;
    },
    undo: readOnly ? undefined : { focusPolicy: 'preserve', mode: 'host' },
  });

  if (source !== lastSource) {
    setLastSource(source);
    if (sortOverride !== null) setSortOverride(null);
    if (Object.keys(summaryOverrides).length > 0) setSummaryOverrides({});
    if (Object.keys(knownBoardColumns).length > 0) setKnownBoardColumns({});
  }

  React.useEffect(
    () => () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    },
    []
  );

  const effectiveViewName = parsed.spec.views.some(
    (v) => v.name === activeViewName
  )
    ? activeViewName
    : (parsed.spec.views[0]?.name ?? 'Table');

  const activeViewSpec =
    parsed.spec.views.find((v) => v.name === effectiveViewName) ??
    parsed.spec.views[0];
  const viewSummaryOverrides = Object.hasOwn(
    summaryOverrides,
    effectiveViewName
  )
    ? summaryOverrides[effectiveViewName]
    : undefined;

  const querySpecWithOverrides = React.useMemo(() => {
    if (!sortOverride && !viewSummaryOverrides) return parsed.spec;
    return {
      ...parsed.spec,
      views: parsed.spec.views.map((v) => {
        if (v.name !== effectiveViewName) return v;
        let nextSummaries = v.summaries;
        if (viewSummaryOverrides) {
          const merged: Record<string, string> = Object.create(null);
          if (v.summaries) {
            for (const [k, val] of Object.entries(v.summaries)) {
              if (!isBlockedPropertyKey(k)) {
                merged[k] = val;
              }
            }
          }
          for (const [col, option] of Object.entries(viewSummaryOverrides)) {
            if (isBlockedPropertyKey(col)) continue;
            if (option === 'None') {
              delete merged[col];
            } else {
              merged[col] = option;
            }
          }
          nextSummaries = merged;
        }
        return {
          ...v,
          ...(sortOverride ? { sort: [sortOverride] } : {}),
          ...(nextSummaries ? { summaries: nextSummaries } : {}),
        };
      }),
    };
  }, [effectiveViewName, parsed.spec, sortOverride, viewSummaryOverrides]);

  const result = React.useMemo(
    () =>
      evaluateBasesQuery(querySpecWithOverrides, records, {
        currentRecord,
        search,
        viewName: effectiveViewName,
      }),
    [currentRecord, effectiveViewName, querySpecWithOverrides, records, search]
  );

  const defaultSort = activeViewSpec?.sort?.[0] ?? null;
  const activeSort = sortOverride ?? defaultSort;

  const toggleSort = React.useCallback(
    (property: string) => {
      setSortOverride((prev) => {
        if (defaultSort?.property === property) {
          if (prev?.property === property) {
            return null;
          }
          return {
            direction: defaultSort.direction === 'asc' ? 'desc' : 'asc',
            property,
          };
        }
        if (prev?.property === property) {
          if (prev.direction === 'asc') {
            return { direction: 'desc', property };
          }
          return null;
        }
        return { direction: 'asc', property };
      });
    },
    [defaultSort]
  );

  const setColumnSummary = React.useCallback(
    (col: string, option: SummaryOption) => {
      if (isBlockedPropertyKey(col)) return;
      setSummaryOverrides((prev) => {
        const currentView = Object.hasOwn(prev, effectiveViewName)
          ? prev[effectiveViewName]
          : undefined;
        const nextView: Record<string, SummaryOption> = Object.assign(
          Object.create(null),
          currentView
        );
        nextView[col] = option;
        const nextAll: Record<
          string,
          Record<string, SummaryOption>
        > = Object.assign(Object.create(null), prev);
        nextAll[effectiveViewName] = nextView;
        return nextAll;
      });
    },
    [effectiveViewName]
  );

  const handleExportCsv = React.useCallback(() => {
    const csv = exportRecordsRowsCsv(
      result.columns,
      result.columnLabels,
      result.rows.map((row) => row.values)
    );
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      return;
    }
    void navigator.clipboard
      .writeText(csv)
      .then(() => {
        setCopiedCsv(true);
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = window.setTimeout(() => {
          copyTimerRef.current = null;
          setCopiedCsv(false);
        }, 1800);
      })
      .catch(() => {});
  }, [result.columnLabels, result.columns, result.rows]);

  const updateSource = React.useCallback(
    (nextSource: string) => {
      if (readOnly) return;
      editor.update((tx) => {
        nodesSet(tx, { source: nextSource }, { at: props.element });
      });
    },
    [editor, props.element, readOnly]
  );

  const commitRecords = React.useCallback(
    (
      updater: (prev: readonly WorkspaceRecord[]) => readonly WorkspaceRecord[]
    ) => {
      if (readOnly) return;
      const store = getPluginStore(editor, RecordsQueryPlugin);
      const current = (store.get('records') ??
        EMPTY_RECORDS) as typeof EMPTY_RECORDS;
      const next = updater(current);
      if (next === current) return;
      store.set({ records: next });
      store.get('onRecordsChange')?.(next);
    },
    [editor, readOnly]
  );

  const updateRecordProperties = React.useCallback(
    (rowId: string, patch: Readonly<Record<string, RecordFieldValue>>) => {
      const safeEntries = Object.entries(patch).filter(
        ([key]) =>
          !isBlockedPropertyKey(key) &&
          !key.startsWith('file.') &&
          !key.startsWith('formula.')
      );
      if (safeEntries.length === 0) return;
      commitRecords((prev) => {
        let changed = false;
        const next = prev.map((record) => {
          if (record.id !== rowId) return record;
          let rowChanged = false;
          const nextProps: Record<string, RecordFieldValue> = {
            ...record.properties,
          };
          for (const [key, value] of safeEntries) {
            if (nextProps[key] !== value) {
              nextProps[key] = value;
              rowChanged = true;
            }
          }
          if (!rowChanged) return record;
          changed = true;
          return { ...record, properties: nextProps };
        });
        return changed ? next : prev;
      });
    },
    [commitRecords]
  );

  const createCalendarRecord = React.useCallback(
    (draft: CalendarRecordCreateDraft): string => {
      const store = getPluginStore(editor, RecordsQueryPlugin);
      const current = (store.get('records') ??
        EMPTY_RECORDS) as typeof EMPTY_RECORDS;
      const folder = current[0]?.file.folder ?? '';
      const slugBase =
        draft.title
          .toLowerCase()
          .replaceAll(/[^a-z0-9]+/g, '-')
          .replaceAll(/^-+|-+$/g, '') || 'event';
      const existingIds = new Set(current.map((record) => record.id));
      let id = slugBase;
      let suffix = 2;
      while (existingIds.has(id)) {
        id = `${slugBase}-${suffix}`;
        suffix += 1;
      }
      const properties: Record<string, RecordFieldValue> = {
        [draft.dateField]: draft.date,
        title: draft.title,
      };
      if (draft.statusField && draft.status) {
        properties[draft.statusField] = draft.status;
      }
      const path = folder ? `${folder}/${id}.md` : `${id}.md`;
      const created: WorkspaceRecord = {
        file: {
          ext: 'md',
          folder,
          name: id,
          path,
        },
        id,
        properties,
      };
      commitRecords((prev) => [...prev, created]);
      return id;
    },
    [commitRecords, editor]
  );

  const boardGroupProp =
    result.view.groupBy?.property ??
    result.columns.find((c) => c === 'status' || c === 'stage') ??
    result.columns[1] ??
    'file.folder';
  const canMoveBoardCards =
    !readOnly &&
    !boardGroupProp.startsWith('file.') &&
    !boardGroupProp.startsWith('formula.') &&
    !isBlockedPropertyKey(boardGroupProp);

  const boardGroups = React.useMemo(() => {
    if (result.view.type !== 'board' || result.groups.length === 0) {
      return result.groups;
    }
    const byLabel = new Map(result.groups.map((group) => [group.label, group]));
    const existing = Object.hasOwn(knownBoardColumns, effectiveViewName)
      ? (knownBoardColumns[effectiveViewName] ?? [])
      : [];
    const orderedLabels = [...existing];
    const incoming = result.groups.map((group) => group.label);
    if (RECORDS_STATUS_COLUMN_RE.test(boardGroupProp)) {
      incoming.sort((a, b) => {
        const diff = boardWorkflowRank(a) - boardWorkflowRank(b);
        return diff !== 0 ? diff : a.localeCompare(b);
      });
    }
    for (const label of incoming) {
      if (!orderedLabels.includes(label)) {
        orderedLabels.push(label);
      }
    }
    return orderedLabels.map(
      (label) => byLabel.get(label) ?? { key: label, label, rows: [] }
    );
  }, [
    boardGroupProp,
    effectiveViewName,
    knownBoardColumns,
    result.groups,
    result.view.type,
  ]);

  const moveBoardCard = React.useCallback(
    (cardId: string, targetColumn: string) => {
      if (!canMoveBoardCards) return;
      const snapshotLabels = boardGroups.map((group) => group.label);
      setKnownBoardColumns((prev) => {
        const current = Object.hasOwn(prev, effectiveViewName)
          ? (prev[effectiveViewName] ?? [])
          : [];
        const merged = [...current];
        for (const label of snapshotLabels) {
          if (!merged.includes(label)) merged.push(label);
        }
        if (merged.length === current.length) return prev;
        return { ...prev, [effectiveViewName]: merged };
      });
      updateRecordProperties(cardId, {
        [boardGroupProp]:
          targetColumn === 'Uncategorized' ? null : targetColumn,
      });
    },
    [
      boardGroupProp,
      boardGroups,
      canMoveBoardCards,
      effectiveViewName,
      updateRecordProperties,
    ]
  );

  const viewRows = result.projectionRows ?? result.rows;
  const calendarRows = React.useMemo(() => {
    if (result.view.type !== 'calendar') return viewRows;
    const typedRecords = records as typeof EMPTY_RECORDS;
    const byId = new Map(typedRecords.map((record) => [record.id, record]));
    return viewRows.map((row) => {
      const sourceRecord = byId.get(row.id);
      if (!sourceRecord) return row;
      return {
        ...row,
        values: {
          ...sourceRecord.properties,
          ...row.values,
        },
      };
    });
  }, [records, result.view.type, viewRows]);

  const calendarStatusOptions = React.useMemo(() => {
    const seen = new Set<string>();
    for (const record of records) {
      const raw = record.properties.status ?? record.properties.stage ?? null;
      const text = formatFormulaScalar(raw);
      if (text) seen.add(text);
    }
    return [...seen];
  }, [records]);

  const activeSummaries = result.view.summaries ?? {};
  const clearSearch = React.useCallback(() => setSearch(''), []);
  const activeTabIndex = Math.max(
    0,
    parsed.spec.views.findIndex((v) => v.name === result.view.name)
  );
  const selectView = (name: string) => {
    setActiveViewName(name);
    setSortOverride(null);
  };
  const handleTabKeyDown = (event: React.KeyboardEvent) => {
    const count = parsed.spec.views.length;
    const next =
      event.key === 'ArrowRight'
        ? (activeTabIndex + 1) % count
        : event.key === 'ArrowLeft'
          ? (activeTabIndex - 1 + count) % count
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? count - 1
              : null;
    const nextView = next === null ? undefined : parsed.spec.views[next];
    if (!nextView) return;
    event.preventDefault();
    selectView(nextView.name);
    const tabs =
      event.currentTarget.parentElement?.querySelectorAll<HTMLElement>(
        '[role="tab"]'
      );
    tabs?.item(next ?? 0)?.focus();
  };
  const emptyState = (
    <RecordsEmptyState
      hasSearch={search.length > 0}
      hasSourceRecords={records.length > 0}
      onClear={clearSearch}
    />
  );

  return (
    <EditorElement
      {...props}
      className="my-4 overflow-hidden rounded-lg border border-border bg-card text-card-foreground shadow-xs"
    >
      <div
        {...querySurfaceProps}
        ref={attachQuerySurface}
        className="select-none"
        data-records-query-view={result.view.type}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
          <div
            aria-label="Query views"
            className="flex max-w-full [scrollbar-width:none] flex-nowrap items-center gap-1 overflow-x-auto [&::-webkit-scrollbar]:hidden"
            role="tablist"
          >
            {parsed.spec.views.map((view, idx) => {
              const selected = idx === activeTabIndex;
              return (
                <Button
                  key={view.name}
                  aria-controls={`${tabsId}-panel`}
                  aria-label={view.name}
                  aria-selected={selected}
                  className={cn(
                    'h-7 shrink-0 gap-1.5 px-2 text-xs has-[>svg]:px-2 sm:px-2.5 sm:has-[>svg]:px-2.5',
                    !selected && 'text-muted-foreground hover:text-foreground'
                  )}
                  id={`${tabsId}-tab-${idx}`}
                  role="tab"
                  size="sm"
                  tabIndex={selected ? 0 : -1}
                  title={view.name}
                  type="button"
                  variant={selected ? 'secondary' : 'ghost'}
                  onClick={() => selectView(view.name)}
                  onKeyDown={handleTabKeyDown}
                >
                  {VIEW_TYPE_ICON[view.type]}
                  <span className={cn(!selected && 'hidden sm:inline')}>
                    {view.name}
                  </span>
                </Button>
              );
            })}
          </div>

          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <div className="relative min-w-0">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                aria-label="Filter records"
                className={cn(
                  'h-7 w-32 max-w-full pl-7 text-xs sm:w-36 md:text-xs',
                  search.length > 0 && 'pr-6'
                )}
                placeholder="Filter rows..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (isComposingKeyEvent(e)) return;
                  if (e.key === 'Escape') {
                    if (search.length > 0) {
                      e.preventDefault();
                      e.stopPropagation();
                      setSearch('');
                    } else if (!readOnly && exitQuerySurface('block')) {
                      e.preventDefault();
                      e.stopPropagation();
                    }
                  }
                }}
              />
              {search.length > 0 && (
                <button
                  aria-label="Clear filter"
                  className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
                  data-records-clear-filter="input"
                  type="button"
                  onClick={clearSearch}
                >
                  <XIcon className="size-3" />
                </button>
              )}
            </div>
            <span className="hidden text-xs whitespace-nowrap text-muted-foreground tabular-nums sm:inline">
              {result.rows.length} / {result.totalMatched}
            </span>
            <Button
              aria-label="Copy formula-safe CSV"
              className="h-7 gap-1 px-2 text-xs"
              data-records-export-csv="true"
              size="sm"
              type="button"
              variant="outline"
              onClick={handleExportCsv}
            >
              <DownloadIcon className="size-3" />
              <span className="hidden sm:inline">
                {copiedCsv ? 'Copied CSV' : 'CSV'}
              </span>
            </Button>
            {!readOnly && (
              <Button
                aria-expanded={editingSource}
                aria-label=".base query source"
                className="h-7 gap-1 px-2 text-xs"
                size="sm"
                type="button"
                variant={editingSource ? 'secondary' : 'outline'}
                onClick={() => setEditingSource((open) => !open)}
              >
                <Code2Icon className="size-3.5" />
                <span className="hidden sm:inline">.base</span>
              </Button>
            )}
          </div>
        </div>

        {editingSource && !readOnly && (
          <div className="border-b border-border bg-muted/30 p-3">
            <Textarea
              aria-label="Base query YAML"
              className="min-h-36 font-mono text-xs"
              value={source}
              onChange={(e) => updateSource(e.target.value)}
              onKeyDown={(e) => {
                if (isComposingKeyEvent(e)) return;
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setEditingSource(false);
                  exitQuerySurface('block');
                }
              }}
            />
          </div>
        )}

        {(parsed.diagnostics.length > 0 || result.diagnostics.length > 0) && (
          <div
            className="border-b border-border bg-destructive/10 px-3 py-1.5 text-xs text-destructive"
            role="alert"
          >
            {[...parsed.diagnostics, ...result.diagnostics].join(' · ')}
          </div>
        )}

        <div
          aria-labelledby={`${tabsId}-tab-${activeTabIndex}`}
          id={`${tabsId}-panel`}
          role="tabpanel"
        >
          {result.view.type === 'timeline' ? (
            viewRows.length === 0 ? (
              emptyState
            ) : (
              <RecordsTimelineView
                key={result.view.name}
                config={result.view.timeline}
                readOnly={readOnly}
                rows={viewRows}
              />
            )
          ) : result.view.type === 'calendar' ? (
            calendarRows.length === 0 ? (
              emptyState
            ) : (
              <RecordsCalendarView
                key={result.view.name}
                columnLabels={result.columnLabels}
                config={result.view.calendar}
                readOnly={readOnly}
                rows={calendarRows}
                statusOptions={calendarStatusOptions}
                onCreateRecord={createCalendarRecord}
                onUpdateRecord={updateRecordProperties}
              />
            )
          ) : result.view.type === 'gallery' ? (
            viewRows.length === 0 ? (
              emptyState
            ) : (
              <RecordsGalleryView
                key={result.view.name}
                columnLabels={result.columnLabels}
                config={result.view.gallery}
                rows={viewRows}
              />
            )
          ) : result.view.type === 'pivot' ? (
            viewRows.length === 0 ? (
              emptyState
            ) : (
              <RecordsPivotView
                key={result.view.name}
                columnLabels={result.columnLabels}
                config={result.view.pivot}
                rows={viewRows}
              />
            )
          ) : result.view.type === 'chart' ? (
            viewRows.length === 0 ? (
              emptyState
            ) : (
              <RecordsChartView
                key={result.view.name}
                columnLabels={result.columnLabels}
                config={result.view.chart}
                rows={viewRows}
              />
            )
          ) : result.view.type === 'board' ? (
            result.groups.length === 0 ? (
              <RecordsEmptyState
                hasSearch={search.length > 0}
                hasSourceRecords={records.length > 0}
                onClear={clearSearch}
              />
            ) : (
              <div className="grid grid-cols-[repeat(auto-fit,minmax(13rem,1fr))] gap-3 p-3">
                {boardGroups.map((group) => (
                  <div
                    key={group.key}
                    className="min-w-0 rounded-md border border-border bg-muted/30 p-2.5 transition-colors data-drop-active:border-primary data-drop-active:bg-primary/5"
                    data-drop-active={dropColumn === group.label || undefined}
                    data-records-board-column={group.label}
                    onDragLeave={(e) => {
                      e.stopPropagation();
                      if (
                        !e.currentTarget.contains(
                          e.relatedTarget as Node | null
                        )
                      ) {
                        setDropColumn((col) =>
                          col === group.label ? null : col
                        );
                      }
                    }}
                    onDragOver={(e) => {
                      if (!canMoveBoardCards) return;
                      e.preventDefault();
                      e.stopPropagation();
                      e.dataTransfer.dropEffect = 'move';
                      setDropColumn(group.label);
                    }}
                    onDrop={(e) => {
                      if (!canMoveBoardCards) return;
                      e.preventDefault();
                      e.stopPropagation();
                      const cardId =
                        e.dataTransfer.getData(BOARD_CARD_MIME) ||
                        draggedCardIdRef.current ||
                        e.dataTransfer.getData('text/plain');
                      setDropColumn(null);
                      setDraggedCardId(null);
                      draggedCardIdRef.current = null;
                      if (cardId) moveBoardCard(cardId, group.label);
                    }}
                  >
                    <div className="mb-2 flex min-w-0 items-center justify-between gap-2 text-xs font-semibold">
                      <span className="truncate">{group.label}</span>
                      <span className="shrink-0 rounded bg-background px-1.5 py-0.5 text-[11px] font-normal text-muted-foreground tabular-nums">
                        {group.rows.length}
                      </span>
                    </div>
                    <div className="flex min-h-12 flex-col gap-2">
                      {group.rows.length === 0 ? (
                        <p className="flex flex-1 items-center justify-center rounded border border-dashed border-border/80 px-2 py-4 text-center text-[11px] text-muted-foreground">
                          Drop a card here
                        </p>
                      ) : (
                        group.rows.map((row) => {
                          const cardTitle = formatFormulaScalar(
                            readRecordValue(
                              row.values,
                              result.columns[0] ?? 'file.name'
                            ) ?? row.file.name
                          );
                          return (
                            <div
                              key={row.id}
                              className={cn(
                                'group/card relative min-w-0 rounded border border-border bg-background p-2 text-xs shadow-2xs transition-[border-color,opacity]',
                                canMoveBoardCards &&
                                  'cursor-grab hover:border-foreground/25 active:cursor-grabbing',
                                draggedCardId === row.id && 'opacity-50'
                              )}
                              data-dragging={
                                draggedCardId === row.id || undefined
                              }
                              data-records-board-card={row.id}
                              draggable={canMoveBoardCards}
                              onDragEnd={(e) => {
                                e.stopPropagation();
                                draggedCardIdRef.current = null;
                                setDraggedCardId(null);
                                setDropColumn(null);
                              }}
                              onDragStart={(e) => {
                                if (!canMoveBoardCards) return;
                                e.stopPropagation();
                                draggedCardIdRef.current = row.id;
                                setDraggedCardId(row.id);
                                e.dataTransfer.setData(BOARD_CARD_MIME, row.id);
                                e.dataTransfer.setData('text/plain', row.id);
                                e.dataTransfer.effectAllowed = 'move';
                              }}
                            >
                              <div className="flex min-w-0 items-start gap-1">
                                {canMoveBoardCards && (
                                  <GripVerticalIcon
                                    aria-hidden
                                    className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/50 transition-colors group-hover/card:text-muted-foreground"
                                  />
                                )}
                                <div className="min-w-0 font-medium break-words text-foreground">
                                  {cardTitle}
                                </div>
                              </div>
                              {canMoveBoardCards && boardGroups.length > 1 && (
                                <DropdownMenu modal={false}>
                                  <DropdownMenuTrigger>
                                    <button
                                      aria-label={`Move ${cardTitle} to column`}
                                      className="absolute top-1.5 right-1.5 rounded bg-background/90 p-0.5 text-muted-foreground opacity-0 transition-opacity group-hover/card:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100 data-[state=open]:opacity-100"
                                      data-records-board-move={row.id}
                                      type="button"
                                    >
                                      <ChevronDownIcon className="size-3.5" />
                                    </button>
                                  </DropdownMenuTrigger>
                                  <DropdownMenuPortal>
                                    <DropdownMenuContent align="end">
                                      <DropdownMenuLabel>
                                        Move to{' '}
                                        {readColumnLabel(
                                          result.columnLabels,
                                          boardGroupProp
                                        )}
                                      </DropdownMenuLabel>
                                      <DropdownMenuRadioGroup
                                        value={group.label}
                                        onValueChange={(nextCol) => {
                                          if (
                                            typeof nextCol === 'string' &&
                                            nextCol &&
                                            nextCol !== group.label
                                          ) {
                                            moveBoardCard(row.id, nextCol);
                                          }
                                        }}
                                      >
                                        {boardGroups.map((colOption) => (
                                          <DropdownMenuRadioItem
                                            key={colOption.key}
                                            data-records-board-move-option={
                                              colOption.label
                                            }
                                            value={colOption.label}
                                          >
                                            {colOption.label}
                                          </DropdownMenuRadioItem>
                                        ))}
                                      </DropdownMenuRadioGroup>
                                    </DropdownMenuContent>
                                  </DropdownMenuPortal>
                                </DropdownMenu>
                              )}
                              <div className="mt-1 flex flex-wrap gap-1.5 text-[11px] text-muted-foreground">
                                {result.columns.slice(1).map((col) => {
                                  const colLabel = readColumnLabel(
                                    result.columnLabels,
                                    col
                                  );
                                  const display = formatRecordsQueryCell(
                                    readRecordValue(row.values, col),
                                    colLabel
                                  );
                                  if (!display) return null;
                                  return (
                                    <span
                                      key={col}
                                      className="max-w-full truncate rounded bg-muted px-1.5 py-0.5 tabular-nums"
                                    >
                                      {colLabel}: {display}
                                    </span>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : result.view.type === 'cards' ? (
            result.rows.length === 0 ? (
              <RecordsEmptyState
                hasSearch={search.length > 0}
                hasSourceRecords={records.length > 0}
                onClear={clearSearch}
              />
            ) : (
              <div className="grid grid-cols-[repeat(auto-fit,minmax(13rem,1fr))] gap-3 p-3">
                {result.rows.map((row) => (
                  <div
                    key={row.id}
                    className="min-w-0 rounded-md border border-border bg-background p-3 text-xs shadow-2xs"
                    data-records-card={row.id}
                  >
                    <div className="mb-2 text-sm font-semibold break-words text-foreground">
                      {formatFormulaScalar(
                        readRecordValue(
                          row.values,
                          result.columns[0] ?? 'file.name'
                        ) ?? row.file.name
                      )}
                    </div>
                    <dl className="grid grid-cols-2 gap-x-2 gap-y-1">
                      {result.columns.slice(1).map((col) => {
                        const colLabel = readColumnLabel(
                          result.columnLabels,
                          col
                        );
                        return (
                          <React.Fragment key={col}>
                            <dt className="truncate text-muted-foreground">
                              {colLabel}
                            </dt>
                            <dd className="truncate text-right text-foreground tabular-nums">
                              {formatRecordsQueryCell(
                                readRecordValue(row.values, col),
                                colLabel
                              ) || '-'}
                            </dd>
                          </React.Fragment>
                        );
                      })}
                    </dl>
                  </div>
                ))}
              </div>
            )
          ) : result.view.type === 'list' ? (
            <ul
              className="divide-y divide-border px-3 py-1 text-xs"
              data-records-list="true"
            >
              {result.rows.length === 0 ? (
                <li>
                  <RecordsEmptyState
                    hasSearch={search.length > 0}
                    hasSourceRecords={records.length > 0}
                    onClear={clearSearch}
                  />
                </li>
              ) : (
                result.rows.map((row) => (
                  <li
                    key={row.id}
                    className="flex flex-wrap items-center justify-between gap-2 py-2"
                    data-records-list-item={row.id}
                  >
                    <span className="font-medium text-foreground">
                      {formatFormulaScalar(
                        readRecordValue(
                          row.values,
                          result.columns[0] ?? 'file.name'
                        ) ?? row.file.name
                      )}
                    </span>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground tabular-nums">
                      {result.columns.slice(1).map((col) => {
                        const colLabel = readColumnLabel(
                          result.columnLabels,
                          col
                        );
                        const display = formatRecordsQueryCell(
                          readRecordValue(row.values, col),
                          colLabel
                        );
                        if (!display) return null;
                        return (
                          <span key={col}>
                            {colLabel}: {display}
                          </span>
                        );
                      })}
                    </div>
                  </li>
                ))
              )}
            </ul>
          ) : (
            <div className="relative">
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-border bg-muted/40">
                      {result.columns.map((col) => {
                        const colLabel = readColumnLabel(
                          result.columnLabels,
                          col
                        );
                        const isNumericColumn =
                          isCurrencyLedgerColumn(colLabel) ||
                          result.rows.some((row) => {
                            const v = readRecordValue(row.values, col);
                            return typeof v === 'number' || isDecimalValue(v);
                          });
                        const isSorted = activeSort?.property === col;
                        const direction = isSorted
                          ? activeSort.direction
                          : null;
                        return (
                          <th
                            key={col}
                            aria-sort={
                              direction === 'asc'
                                ? 'ascending'
                                : direction === 'desc'
                                  ? 'descending'
                                  : 'none'
                            }
                            className={cn(
                              'px-3 py-2 font-medium whitespace-nowrap',
                              isNumericColumn && 'text-right'
                            )}
                          >
                            <button
                              className={cn(
                                'inline-flex items-center gap-1 hover:text-foreground',
                                isNumericColumn && 'justify-end',
                                isSorted
                                  ? 'text-foreground'
                                  : 'text-muted-foreground'
                              )}
                              type="button"
                              onClick={() => toggleSort(col)}
                            >
                              {colLabel}
                              {direction === 'asc' ? (
                                <ArrowUpIcon className="size-3" />
                              ) : direction === 'desc' ? (
                                <ArrowDownIcon className="size-3" />
                              ) : (
                                <ChevronsUpDown className="size-3 opacity-50" />
                              )}
                            </button>
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {result.rows.length === 0 ? (
                      <tr>
                        <td
                          className="p-0"
                          colSpan={Math.max(1, result.columns.length)}
                        >
                          <RecordsEmptyState
                            hasSearch={search.length > 0}
                            hasSourceRecords={records.length > 0}
                            onClear={clearSearch}
                          />
                        </td>
                      </tr>
                    ) : (
                      result.rows.map((row) => {
                        const isHighlighted = highlightedRecordId === row.id;
                        return (
                          <tr
                            key={row.id}
                            className={cn(
                              'border-b border-border transition-colors last:border-b-0',
                              isHighlighted
                                ? 'bg-primary/[0.06] shadow-[inset_3px_0_0_var(--color-primary)]'
                                : 'hover:bg-muted/20'
                            )}
                            data-highlighted={isHighlighted || undefined}
                            data-record-id={row.id}
                          >
                            {result.columns.map((col, idx) => {
                              const colLabel = readColumnLabel(
                                result.columnLabels,
                                col
                              );
                              const value = readRecordValue(row.values, col);
                              const isNumeric =
                                typeof value === 'number' ||
                                isDecimalValue(value);
                              const formatted = formatRecordsQueryCell(
                                value,
                                colLabel
                              );
                              const isStatus =
                                RECORDS_STATUS_COLUMN_RE.test(colLabel) &&
                                typeof value === 'string' &&
                                formatted.length > 0;
                              return (
                                <td
                                  key={col}
                                  className={cn(
                                    'px-3 py-2 whitespace-nowrap',
                                    idx === 0 && 'font-medium text-foreground',
                                    isNumeric && 'text-right tabular-nums'
                                  )}
                                >
                                  {isStatus ? (
                                    <span
                                      className={cn(
                                        'inline-flex h-5 items-center rounded-full px-2 text-[11px] font-medium whitespace-nowrap',
                                        getRecordsStatusTone(formatted)
                                      )}
                                    >
                                      {formatted}
                                    </span>
                                  ) : (
                                    formatted
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                  {result.columns.length > 0 && (
                    <tfoot>
                      <tr
                        className="border-t border-border bg-muted/40"
                        data-records-summary-row="true"
                      >
                        {result.columns.map((col, colIdx) => {
                          const colLabel = readColumnLabel(
                            result.columnLabels,
                            col
                          );
                          const isCurrency = isCurrencyLedgerColumn(colLabel);
                          const isNumericColumn =
                            isCurrency ||
                            result.rows.some((row) => {
                              const v = readRecordValue(row.values, col);
                              return typeof v === 'number' || isDecimalValue(v);
                            });
                          const hasSummary = Object.hasOwn(
                            result.summaries,
                            col
                          );
                          const summaryRef = Object.hasOwn(activeSummaries, col)
                            ? activeSummaries[col]
                            : undefined;
                          const summaryLabel = summaryRef
                            ? formatSummaryLabel(summaryRef)
                            : null;
                          const summaryValue = hasSummary
                            ? formatSummaryDisplay(
                                result.summaries[col] ?? null,
                                isCurrency &&
                                  summaryLabel?.toUpperCase() !== 'COUNT'
                              )
                            : null;
                          const activeOption =
                            normalizeSummaryOption(summaryRef);
                          return (
                            <td
                              key={col}
                              aria-label={`${colLabel} summary`}
                              className={cn(
                                'group/summary relative h-8 px-2 py-1',
                                isNumericColumn && 'text-right'
                              )}
                            >
                              {colIdx === 0 && !hasSummary && (
                                <span className="px-1 text-xs font-medium text-muted-foreground transition-opacity group-hover/summary:opacity-0">
                                  Summary
                                </span>
                              )}
                              <DropdownMenu modal={false}>
                                <DropdownMenuTrigger>
                                  <button
                                    aria-label={`Calculate ${colLabel}`}
                                    className={cn(
                                      'group inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs transition-colors hover:bg-accent',
                                      hasSummary
                                        ? 'text-foreground'
                                        : 'absolute top-1/2 left-2 -translate-y-1/2 text-muted-foreground/70 opacity-0 transition-opacity group-hover/summary:opacity-100 hover:text-foreground focus-visible:opacity-100 data-[state=open]:opacity-100'
                                    )}
                                    data-records-summary-trigger={col}
                                    type="button"
                                  >
                                    {hasSummary ? (
                                      <>
                                        {summaryLabel && (
                                          <span className="text-[10px] font-medium text-muted-foreground uppercase">
                                            {summaryLabel}
                                          </span>
                                        )}
                                        <span className="font-medium tabular-nums">
                                          {summaryValue}
                                        </span>
                                      </>
                                    ) : (
                                      <span>Calculate</span>
                                    )}
                                    <ChevronDownIcon className="size-3 opacity-50 transition-opacity group-hover:opacity-100" />
                                  </button>
                                </DropdownMenuTrigger>
                                <DropdownMenuPortal>
                                  <DropdownMenuContent align="start">
                                    <DropdownMenuRadioGroup
                                      value={activeOption}
                                      onValueChange={(value) => {
                                        if (
                                          SUMMARY_OPTIONS.includes(
                                            value as SummaryOption
                                          )
                                        ) {
                                          setColumnSummary(
                                            col,
                                            value as SummaryOption
                                          );
                                        }
                                      }}
                                    >
                                      {SUMMARY_OPTIONS.map((option) => (
                                        <DropdownMenuRadioItem
                                          key={option}
                                          value={option}
                                        >
                                          {option}
                                        </DropdownMenuRadioItem>
                                      ))}
                                    </DropdownMenuRadioGroup>
                                  </DropdownMenuContent>
                                </DropdownMenuPortal>
                              </DropdownMenu>
                            </td>
                          );
                        })}
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 right-0 w-7 bg-linear-to-l from-card via-card/85 to-transparent sm:hidden"
              />
            </div>
          )}
        </div>
      </div>
      {props.children}
    </EditorElement>
  );
}

export const RecordsQueryKit = [
  RecordsQueryPlugin,
  nodeView({
    component: RecordsQueryElement,
    hydrate: 'eager',
    type: RecordsQueryPlugin.key,
  }),
];

type RowLabels = ReadonlyMap<string, ReadonlyMap<string, string>>;

function readRelationalRowLabels(evaluation: RelationalEvaluation): RowLabels {
  const labels = new Map<string, ReadonlyMap<string, string>>();
  for (const table of Object.values(evaluation.tables)) {
    const primary = table.primaryColumn ?? table.columns[0]?.id ?? '';
    labels.set(
      table.id,
      new Map(
        table.rows.map((row) => [
          row.id,
          formatFormulaScalar(readRecordValue(row.values, primary)) || row.id,
        ])
      )
    );
  }
  return labels;
}

function formatRelationalValue(
  value: FormulaScalar,
  colName?: string,
  agg?: string
): string {
  const raw =
    isDecimalValue(value) && value.value.includes('.')
      ? formatRoundedDecimal(value.value, 2)
      : formatFormulaScalar(value);
  if (!raw) return '';
  if (typeof value === 'number' || isDecimalValue(value)) {
    const currency =
      agg !== 'count' && Boolean(colName && isCurrencyLedgerColumn(colName));
    return formatLedgerDisplayValue(raw, currency);
  }
  return formatShortIsoDate(raw) ?? raw;
}

function setRelationLinks(
  workspace: RelationalWorkspaceInput,
  target: Readonly<{ columnId: string; rowId: string; tableId: string }>,
  ids: readonly string[],
  multiple: boolean
): RelationalWorkspaceInput {
  return {
    ...workspace,
    tables: workspace.tables.map((table) =>
      table.schema.id === target.tableId
        ? {
            ...table,
            rows: table.rows.map((row) =>
              row.id === target.rowId
                ? {
                    ...row,
                    cells: {
                      ...row.cells,
                      [target.columnId]: multiple ? ids : (ids[0] ?? null),
                    },
                  }
                : row
            ),
          }
        : table
    ),
  };
}

function RelationChips({
  ids,
  labels,
  variant,
}: {
  ids: readonly string[];
  labels: ReadonlyMap<string, string> | undefined;
  variant: 'backlink' | 'relation';
}) {
  if (ids.length === 0) {
    return <span className="text-muted-foreground/60">—</span>;
  }
  return (
    <span className="flex flex-nowrap gap-1 whitespace-nowrap">
      {ids.map((id) => (
        <span
          key={id}
          className={cn(
            'inline-flex max-w-40 items-center gap-1 truncate rounded px-1.5 py-0.5 text-[11px] font-medium',
            variant === 'relation'
              ? 'bg-primary/15 text-foreground'
              : 'bg-muted text-muted-foreground'
          )}
          data-relation-chip={variant}
        >
          {variant === 'backlink' && <Link2Icon className="size-3 shrink-0" />}
          {labels?.get(id) ?? id}
        </span>
      ))}
    </span>
  );
}

export function RelationalWorkspaceView({
  activeTableId,
  className,
  onActiveTableChange,
  onWorkspaceChange,
  workspace,
}: {
  activeTableId?: string;
  className?: string;
  onActiveTableChange?: (tableId: string) => void;
  onWorkspaceChange?: (next: RelationalWorkspaceInput) => void;
  workspace: RelationalWorkspaceInput;
}) {
  const evaluation = React.useMemo(
    () => evaluateRelationalWorkspace(workspace),
    [workspace]
  );
  const labels = React.useMemo(
    () => readRelationalRowLabels(evaluation),
    [evaluation]
  );
  const [localTableId, setLocalTableId] = React.useState(
    () => workspace.tables[0]?.schema.id ?? ''
  );
  const [copiedCsv, setCopiedCsv] = React.useState(false);
  const copyTimerRef = React.useRef<number | null>(null);
  const tableScrollRef = React.useRef<HTMLDivElement | null>(null);
  const [showTableRightFade, setShowTableRightFade] = React.useState(false);

  const syncTableRightFade = React.useCallback(() => {
    const el = tableScrollRef.current;
    if (!el) {
      setShowTableRightFade(false);
      return;
    }
    setShowTableRightFade(el.scrollWidth - el.clientWidth - el.scrollLeft > 4);
  }, []);

  React.useEffect(() => {
    const el = tableScrollRef.current;
    if (!el) return undefined;
    const stopScroller = observeResize(el, syncTableRightFade);
    const content = el.firstElementChild;
    const stopContent = content
      ? observeResize(content, syncTableRightFade)
      : undefined;
    return () => {
      stopScroller();
      stopContent?.();
    };
  }, [syncTableRightFade]);

  React.useEffect(
    () => () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    },
    []
  );

  const requestedId = activeTableId ?? localTableId;
  const table =
    (Object.hasOwn(evaluation.tables, requestedId)
      ? evaluation.tables[requestedId]
      : undefined) ??
    Object.values(evaluation.tables)[0] ??
    null;
  const backlinkColumns = (table?.backlinkColumns ?? []).filter(
    (backlink) => !table?.columns.some((col) => col.id === backlink.columnId)
  );
  const issueCount = evaluation.cycles.length + evaluation.orphanLinks.length;

  const selectTable = (tableId: string) => {
    setLocalTableId(tableId);
    onActiveTableChange?.(tableId);
  };

  const handleExportCsv = () => {
    if (!table) return;
    const columnLabels: Record<string, string> = Object.create(null);
    const columns: string[] = [];
    for (const col of table.columns) {
      columns.push(col.id);
      columnLabels[col.id] = col.name;
    }
    for (const backlink of backlinkColumns) {
      columns.push(backlink.columnId);
      columnLabels[backlink.columnId] =
        evaluation.tables[backlink.sourceTableId]?.name ?? backlink.columnId;
    }
    const rows = table.rows.map((row) => {
      const values: Record<string, FormulaScalar> = Object.create(null);
      for (const col of table.columns) {
        values[col.id] =
          col.kind === 'relation'
            ? (row.links[col.id] ?? [])
                .map((id) => labels.get(col.targetTable)?.get(id) ?? id)
                .join(', ')
            : readRecordValue(row.values, col.id);
      }
      for (const backlink of backlinkColumns) {
        values[backlink.columnId] = (row.backlinks[backlink.columnId] ?? [])
          .map((id) => labels.get(backlink.sourceTableId)?.get(id) ?? id)
          .join(', ');
      }
      return values;
    });
    const csv = exportRecordsRowsCsv(columns, columnLabels, rows);
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      return;
    }
    void navigator.clipboard
      .writeText(csv)
      .then(() => {
        setCopiedCsv(true);
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = window.setTimeout(() => {
          copyTimerRef.current = null;
          setCopiedCsv(false);
        }, 1800);
      })
      .catch(() => {});
  };

  const renderCell = (
    col: RelationalColumnDef,
    row: RelationalTableEvaluation['rows'][number]
  ) => {
    if (col.kind === 'relation') {
      const ids = row.links[col.id] ?? [];
      const chips = (
        <RelationChips
          ids={ids}
          labels={labels.get(col.targetTable)}
          variant="relation"
        />
      );
      const targetRows = evaluation.tables[col.targetTable]?.rows ?? [];
      if (!onWorkspaceChange || !table) return chips;
      const isMultiple = col.multiple !== false;
      const relink = (nextIds: readonly string[]) =>
        onWorkspaceChange(
          setRelationLinks(
            workspace,
            { columnId: col.id, rowId: row.id, tableId: table.id },
            nextIds,
            isMultiple
          )
        );
      return (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger>
            <button
              aria-label={`Edit ${col.name} for ${labels.get(table.id)?.get(row.id) ?? row.id}`}
              className="group -mx-1 flex w-full items-center justify-between gap-1 rounded px-1 py-0.5 text-left hover:bg-accent"
              data-relation-picker={`${row.id}.${col.id}`}
              type="button"
            >
              {chips}
              <ChevronDownIcon className="size-3 shrink-0 opacity-0 transition-opacity group-hover:opacity-60" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuPortal>
            <DropdownMenuContent align="start">
              <DropdownMenuLabel>
                Link {evaluation.tables[col.targetTable]?.name ?? col.name}
              </DropdownMenuLabel>
              {isMultiple ? (
                targetRows.map((target) => {
                  const linked = ids.includes(target.id);
                  return (
                    <DropdownMenuCheckboxItem
                      key={target.id}
                      checked={linked}
                      data-relation-option={target.id}
                      onSelect={(event) => {
                        // Keep the picker open while toggling several links.
                        event.preventDefault();
                        relink(
                          linked
                            ? ids.filter((id) => id !== target.id)
                            : [...ids, target.id]
                        );
                      }}
                    >
                      {labels.get(col.targetTable)?.get(target.id) ?? target.id}
                    </DropdownMenuCheckboxItem>
                  );
                })
              ) : (
                <DropdownMenuRadioGroup
                  value={ids[0] ?? ''}
                  onValueChange={(value) =>
                    relink(typeof value === 'string' && value ? [value] : [])
                  }
                >
                  {targetRows.map((target) => (
                    <DropdownMenuRadioItem
                      key={target.id}
                      data-relation-option={target.id}
                      value={target.id}
                    >
                      {labels.get(col.targetTable)?.get(target.id) ?? target.id}
                    </DropdownMenuRadioItem>
                  ))}
                  {ids.length > 0 && (
                    <DropdownMenuRadioItem
                      data-relation-option="__clear__"
                      value=""
                    >
                      None
                    </DropdownMenuRadioItem>
                  )}
                </DropdownMenuRadioGroup>
              )}
            </DropdownMenuContent>
          </DropdownMenuPortal>
        </DropdownMenu>
      );
    }
    const value = readRecordValue(row.values, col.id);
    const display = formatRelationalValue(
      value,
      col.name,
      col.kind === 'rollup' ? col.agg : undefined
    );
    if (col.kind === 'rollup') {
      return (
        <span className="inline-flex items-center gap-1.5">
          <span className="tabular-nums">{display || '—'}</span>
          <span
            className="rounded bg-muted px-1 py-px text-[9px] font-semibold tracking-wide text-muted-foreground uppercase"
            data-rollup-agg={col.agg}
          >
            {col.agg}
          </span>
        </span>
      );
    }
    if (col.kind === 'formula') {
      return (
        <span
          className={cn(
            'tabular-nums',
            isFormulaError(value)
              ? 'text-destructive'
              : 'font-medium text-foreground'
          )}
          title={`=${col.formula}`}
        >
          {display}
        </span>
      );
    }
    return (
      <span
        className={cn(
          (typeof value === 'number' || isDecimalValue(value)) && 'tabular-nums'
        )}
      >
        {display}
      </span>
    );
  };

  return (
    <div
      className={cn(
        'overflow-hidden rounded-lg border border-border bg-card text-card-foreground',
        className
      )}
      data-relational-workspace={table?.id}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
        <div
          aria-label="Tables"
          className="flex flex-wrap items-center gap-1"
          role="tablist"
        >
          {Object.values(evaluation.tables).map((entry) => {
            const selected = entry.id === table?.id;
            return (
              <Button
                key={entry.id}
                aria-selected={selected}
                className="h-7 gap-1.5 px-2.5 text-xs"
                data-relational-tab={entry.id}
                role="tab"
                size="sm"
                type="button"
                variant={selected ? 'secondary' : 'ghost'}
                onClick={() => selectTable(entry.id)}
              >
                <TableIcon className="size-3.5" />
                {entry.name}
                <span className="text-muted-foreground">
                  {entry.rows.length}
                </span>
              </Button>
            );
          })}
        </div>
        <div className="flex items-center gap-2">
          {issueCount > 0 && (
            <span
              className="inline-flex items-center gap-1 rounded-full bg-destructive/10 px-2 py-0.5 text-[11px] font-medium text-destructive"
              data-relational-issues={issueCount}
              role="status"
              title={[
                ...evaluation.cycles.map((cycle) => `Cycle: ${cycle}`),
                ...evaluation.orphanLinks.map(
                  (link) =>
                    `${link.tableId}.${link.columnId} → missing ${link.targetTableId}/${link.targetRowId}`
                ),
              ].join('\n')}
            >
              <TriangleAlertIcon className="size-3" />
              {evaluation.cycles.length > 0 &&
                `${evaluation.cycles.length} cycle${evaluation.cycles.length === 1 ? '' : 's'}`}
              {evaluation.cycles.length > 0 &&
                evaluation.orphanLinks.length > 0 &&
                ' · '}
              {evaluation.orphanLinks.length > 0 &&
                `${evaluation.orphanLinks.length} broken link${evaluation.orphanLinks.length === 1 ? '' : 's'}`}
            </span>
          )}
          <Button
            aria-label="Copy formula-safe CSV"
            className="h-7 gap-1 px-2 text-xs"
            data-relational-export-csv="true"
            size="sm"
            type="button"
            variant="outline"
            onClick={handleExportCsv}
          >
            <DownloadIcon className="size-3" />
            {copiedCsv ? 'Copied CSV' : 'CSV'}
          </Button>
        </div>
      </div>
      {table && (
        <div className="relative" role="tabpanel">
          <div
            ref={tableScrollRef}
            className="overflow-x-auto"
            onScroll={syncTableRightFade}
          >
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-border bg-muted/40 text-muted-foreground">
                  {table.columns.map((col) => {
                    const isNumericCol =
                      col.kind === 'number' ||
                      col.kind === 'formula' ||
                      (col.kind === 'rollup' &&
                        (col.agg === 'sum' ||
                          col.agg === 'count' ||
                          col.agg === 'avg'));
                    return (
                      <th
                        key={col.id}
                        className={cn(
                          'px-3 py-2 font-medium whitespace-nowrap',
                          isNumericCol && 'text-right'
                        )}
                      >
                        {col.name}
                      </th>
                    );
                  })}
                  {backlinkColumns.map((backlink) => (
                    <th
                      key={backlink.columnId}
                      className="px-3 py-2 font-medium"
                    >
                      <span className="inline-flex items-center gap-1">
                        <Link2Icon className="size-3" />
                        {evaluation.tables[backlink.sourceTableId]?.name ??
                          backlink.columnId}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.rows.map((row) => (
                  <tr
                    key={row.id}
                    className="border-b border-border last:border-b-0 hover:bg-muted/20"
                    data-relational-row={row.id}
                  >
                    {table.columns.map((col, idx) => {
                      const isNumericCol =
                        col.kind === 'number' ||
                        col.kind === 'formula' ||
                        (col.kind === 'rollup' &&
                          (col.agg === 'sum' ||
                            col.agg === 'count' ||
                            col.agg === 'avg'));
                      return (
                        <td
                          key={col.id}
                          className={cn(
                            'px-3 py-2 align-middle whitespace-nowrap',
                            idx === 0 && 'font-medium text-foreground',
                            isNumericCol && 'text-right'
                          )}
                          data-relational-cell={col.id}
                        >
                          {renderCell(col, row)}
                        </td>
                      );
                    })}
                    {backlinkColumns.map((backlink) => (
                      <td
                        key={backlink.columnId}
                        className="px-3 py-2 align-middle"
                        data-relational-cell={backlink.columnId}
                      >
                        <RelationChips
                          ids={row.backlinks[backlink.columnId] ?? []}
                          labels={labels.get(backlink.sourceTableId)}
                          variant="backlink"
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {showTableRightFade && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 right-0 w-7 bg-linear-to-l from-card via-card/85 to-transparent"
            />
          )}
        </div>
      )}
    </div>
  );
}
