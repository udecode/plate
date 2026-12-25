'use client';

import {
  getByPath,
  parseSpecStreamLine,
  type StateModel,
  type StateStore,
} from '@json-render/core';
import {
  type ComponentRegistry,
  defineRegistry,
  JSONUIProvider,
  Renderer,
  type SetState,
  useBoundProp,
} from '@json-render/react';

import 'katex/dist/katex.min.css';
import katex from 'katex';
import {
  ArrowDownToLineIcon,
  ArrowUpToLineIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  LockIcon,
  MinusIcon,
  MoreHorizontalIcon,
  PlusIcon,
  RotateCcwIcon,
  ShieldCheckIcon,
  Trash2Icon,
  UserIcon,
  UsersIcon,
} from 'lucide-react';
import { useTheme } from 'next-themes';
import type { Editor } from 'platejs';
import {
  indexGet,
  nodesById,
  nodesRemove,
  nodesSet,
  recordGet,
  hasPlugin,
  recordPatch,
} from 'platejs';
import {
  AuthoredPlugin,
  authoredReviewOf,
  authoredView,
} from 'platejs/authored';
import { BaseBoardPlugin } from 'platejs/board';
import {
  buildExplainerWorkbookSnapshot,
  type ExplainerWhatIfCellOverride,
  evaluateExplainerWhatIfWorkbook,
  explainerChartPointsToProjection,
  formatStepValue,
  interpolateExplainerLatex,
  isSafeLiveBlockUrl,
  LIVE_BLOCK_COMPUTED_FUNCTIONS,
  type LiveBlockExplainerBinding,
  MAX_LIVE_BLOCK_REPEAT_ITEMS,
  mergeLiveBlockState,
  normalizeLiveBlockRecordValue,
  normalizeLiveBlockSpec,
  renderMermaidFlowchartSvg,
  type ResolveExplainerBindingsResult,
  resolveExplainerRecordBindings,
  sanitizeExplainerBindings,
  sanitizeStatePath,
  setLiveBlockStateByPath,
  svgToSafeDataUrl,
  validateExplainerDiagramSource,
} from 'platejs/explainer';
import { useIsLocked } from 'platejs/lock/react';
import {
  EditorElement,
  type EditorElementProps,
  HistoryPlugin,
  useEditorReadOnly,
  useEditorSelector,
  usePath,
  nodeView,
  withReactExtensions,
} from 'platejs/react';
import * as React from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { Separator } from '@/components/ui/separator';
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cn } from '@/lib/utils';
import {
  readBoardAsMermaid,
  syncDiagramToBoard,
} from '@/registry/components/editor/code-block-diagram';
import { observeResize } from '@/registry/lib/resize-observer';

import {
  applySafeLiveBlockSpecPatches,
  BaseLiveBlockPlugin,
  createLiveBlockSpecStream,
  liveBlockCatalog,
  liveBlockDocStateSet,
  liveBlockSessionStateSet,
  type LiveBlockSpec,
  type SanitizeLiveBlockOptions,
  sanitizeLiveBlockSpec,
} from './live-block-schema';
import { RecordsChartSvg } from './records-static';
import {
  type DocumentWorkbook,
  documentWorkbookIndex,
  writeLedgerTableCell,
} from './records-workbook';

/**
 * Remote image hosts this app trusts. Relative URLs and raster `data:` images
 * always render; any other remote image is dropped until its host is listed.
 */
const TRUSTED_MEDIA_HOSTS: ReadonlySet<string> = new Set<string>();

const allowRemoteMediaUrl = (url: string) =>
  URL.canParse(url) && TRUSTED_MEDIA_HOSTS.has(new URL(url).hostname);

/** Typing into the same field within this window stays one undo step. */
const TEXT_MERGE_MS = 500;

const GAP_CLASSES: Readonly<Record<string, string>> = {
  lg: 'gap-4',
  md: 'gap-3',
  sm: 'gap-2',
  xs: 'gap-1.5',
};

const ALIGN_CLASSES: Readonly<Record<string, string>> = {
  baseline: 'items-baseline',
  center: 'items-center',
  end: 'items-end',
  start: 'items-start',
  stretch: 'items-stretch',
};

const JUSTIFY_CLASSES: Readonly<Record<string, string>> = {
  between: 'justify-between',
  center: 'justify-center',
  end: 'justify-end',
  start: 'justify-start',
};

const GRID_COL_CLASSES: Readonly<Record<number, string>> = {
  1: 'grid-cols-1',
  2: 'grid-cols-1 @[420px]/live-block:grid-cols-2',
  3: 'grid-cols-1 @[480px]/live-block:grid-cols-3',
  4: 'grid-cols-1 @[420px]/live-block:grid-cols-2 @[640px]/live-block:grid-cols-4',
};

const STATUS_PILL_CLASSES: Readonly<Record<string, string>> = {
  Blocked:
    'border border-red-200 bg-red-50 text-red-700 hover:bg-red-100 dark:border-red-800 dark:bg-red-950/60 dark:text-red-300',
  Done: 'border border-transparent bg-muted text-muted-foreground hover:bg-muted/80',
  'In progress':
    'border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300',
  'To do': 'border border-border bg-background text-foreground hover:bg-accent',
};

const STATUS_BADGE_READONLY_CLASSES: Readonly<Record<string, string>> = {
  Blocked:
    'border border-red-200 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950/60 dark:text-red-300',
  Done: 'border border-border/70 bg-muted text-foreground/80 dark:text-foreground/85',
  'In progress':
    'border border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300',
  'To do': 'border border-border bg-background text-foreground',
};

const BUTTON_SIZES = {
  default: 'sm',
  icon: 'icon-sm',
  lg: 'default',
  sm: 'xs',
} as const;

const isSameJson = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true;
  if (
    typeof left !== 'object' ||
    typeof right !== 'object' ||
    left === null ||
    right === null ||
    Array.isArray(left) !== Array.isArray(right)
  ) {
    return false;
  }

  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const keys = Object.keys(leftRecord);

  return (
    keys.length === Object.keys(rightRecord).length &&
    keys.every(
      (key) =>
        Object.hasOwn(rightRecord, key) &&
        isSameJson(leftRecord[key], rightRecord[key])
    )
  );
};

const formatCell = (value: unknown) =>
  typeof value === 'string' ||
  typeof value === 'number' ||
  typeof value === 'boolean'
    ? String(value)
    : '';

const isStateRecord = (value: unknown): value is StateModel =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Flatten what an updater changed into JSON Pointer keys. */
const collectChangedPointers = (
  prev: StateModel,
  next: StateModel,
  base: string,
  out: Record<string, unknown>
) => {
  for (const key of new Set([...Object.keys(prev), ...Object.keys(next)])) {
    const before = prev[key];
    const after = next[key];

    if (before === after) continue;

    const pointer = `${base}/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`;

    if (isStateRecord(before) && isStateRecord(after)) {
      collectChangedPointers(before, after, pointer, out);
    } else {
      out[pointer] = after;
    }
  }
};

/** Where a live block's state lives and whether this view may write it. */
export type LiveBlockStoreOptions = Readonly<{
  /** Which authored view the `$record` bindings read: `original` while previewing. */
  authoredMode?: 'accepted' | 'original';
  baseState?: StateModel;
  /** `$record` bindings: their paths come from the document's tables, never the record set. */
  bindings?: readonly LiveBlockExplainerBinding[];
  blockId: string;
  editor: Editor;
  /**
   * `write` patches the record set, `local` keeps changes in memory for
   * read-only and propose views, and `inert` drops every write.
   */
  mode: 'inert' | 'local' | 'write';
  /** `document` is shared with collaborators; `session` stays on this device. */
  scope: 'document' | 'session';
  stateVersion?: number;
}>;

/** Controlled json-render store backed by a live block's state record. */
export type LiveBlockStore = StateStore &
  Readonly<{
    /** Commit a bound value: a table cell write when allowed, else a what-if value. */
    commitBound: (statePath: string, value: unknown, step?: number) => void;
    /** Whether this view holds what-if values the document does not. */
    hasWhatIfOverrides: () => boolean;
    isBound: (statePath: string) => boolean;
    key: number;
    notify: () => void;
    /** Show a bound value while dragging, without touching the document or history. */
    previewBound: (statePath: string, value: unknown, step?: number) => void;
    resetWhatIf: () => void;
    setState: SetState;
    setText: (path: string, value: unknown) => void;
  }>;

let liveBlockStoreCount = 0;

type BoundSnapshot = Readonly<{
  overlay: Readonly<Record<string, unknown>>;
  writableTargets: ResolveExplainerBindingsResult['writableTargets'];
}>;

const EMPTY_BOUND: BoundSnapshot = { overlay: {}, writableTargets: {} };

// Without a step or precision, keep up to 6 decimals rather than rounding to integers.
const toCellText = (value: unknown, step?: number, precision?: number) =>
  typeof value === 'number'
    ? formatStepValue(
        value,
        step,
        precision ?? (step === undefined ? 6 : undefined)
      )
    : formatCell(value);

/**
 * Create the json-render `StateStore` for one live block. Writes land as
 * flattened JSON Pointer keys on the block's Plite record in one
 * `editor.update`, so every gesture is a single undo step. Paths bound to
 * `$record` cells read the document's tables and write back to them.
 */
export function createLiveBlockStore({
  authoredMode = 'accepted',
  baseState,
  bindings = [],
  blockId,
  editor,
  mode,
  scope,
  stateVersion = 1,
}: LiveBlockStoreOptions): LiveBlockStore {
  const recordSet =
    scope === 'session'
      ? liveBlockSessionStateSet.name
      : liveBlockDocStateSet.name;
  const boundPaths = new Set(bindings.map((binding) => binding.statePath));
  const canCommitCells = mode === 'write' && scope === 'document';
  const listeners = new Set<() => void>();
  let overlay: Record<string, unknown> = {};
  let whatIf: Record<string, unknown> = {};
  let previewing = new Set<string>();
  let cache:
    | Readonly<{
        bound: BoundSnapshot;
        overlay: Record<string, unknown>;
        record: unknown;
        snapshot: StateModel;
      }>
    | undefined;
  let boundCache:
    | Readonly<{
        bound: BoundSnapshot;
        whatIf: Record<string, unknown>;
        workbook: DocumentWorkbook | null;
      }>
    | undefined;
  let lastText: Readonly<{ at: number; path: string }> | undefined;

  const readBound = (): BoundSnapshot => {
    if (boundPaths.size === 0) return EMPTY_BOUND;

    const workbook = indexGet(editor, documentWorkbookIndex, authoredMode);

    if (boundCache?.workbook === workbook && boundCache.whatIf === whatIf) {
      return boundCache.bound;
    }

    const base = workbook
      ? buildExplainerWorkbookSnapshot(workbook.extraction, workbook.evaluation)
      : null;
    const resolved = resolveExplainerRecordBindings(bindings, base);
    const cellOverrides: ExplainerWhatIfCellOverride[] = [];
    const looseOverrides: Record<string, unknown> = {};

    for (const [path, value] of Object.entries(whatIf)) {
      const target = resolved.writableTargets[path];

      if (target && workbook) {
        cellOverrides.push({
          columnId: target.columnId,
          nextRawText: formatCell(value),
          row: target.rowIndex,
          ...(target.rowId ? { rowId: target.rowId } : {}),
          sheet: target.sheetName,
          ...(target.tableId ? { tableId: target.tableId } : {}),
        });
      } else {
        looseOverrides[path] = value;
      }
    }

    const whatIfResolved =
      workbook && cellOverrides.length > 0
        ? resolveExplainerRecordBindings(
            bindings,
            evaluateExplainerWhatIfWorkbook(
              workbook.extraction,
              workbook.evaluation,
              cellOverrides,
              { authoredMode }
            )
          )
        : resolved;
    const bound: BoundSnapshot = {
      overlay: { ...whatIfResolved.overlay, ...looseOverrides },
      writableTargets: resolved.writableTargets,
    };

    boundCache = { bound, whatIf, workbook };

    return bound;
  };

  const getSnapshot = (): StateModel => {
    const record = blockId ? recordGet(editor, recordSet, blockId) : undefined;
    const bound = readBound();

    if (
      cache &&
      cache.overlay === overlay &&
      cache.bound === bound &&
      isSameJson(cache.record, record)
    ) {
      return cache.snapshot;
    }

    const shared = mergeLiveBlockState(baseState, record, stateVersion);
    const snapshot = mergeLiveBlockState(
      shared,
      { ...overlay, ...bound.overlay, $v: stateVersion },
      stateVersion
    );

    cache = { bound, overlay, record, snapshot };

    return snapshot;
  };

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const setWhatIf = (path: string, value: unknown) => {
    if (isSameJson(whatIf[path], value)) return;
    whatIf = { ...whatIf, [path]: value };
    notify();
  };

  const clearWhatIf = (path: string) => {
    if (!Object.hasOwn(whatIf, path)) return;

    const { [path]: _cleared, ...rest } = whatIf;

    whatIf = rest;
    notify();
  };

  const previewBound = (rawPath: string, value: unknown, step?: number) => {
    const path = sanitizeStatePath(rawPath);

    if (mode === 'inert' || !path || !boundPaths.has(path)) return;

    const target = readBound().writableTargets[path];

    previewing = new Set(previewing).add(path);
    setWhatIf(path, target ? toCellText(value, step, target.precision) : value);
  };

  const commitBound = (rawPath: string, value: unknown, step?: number) => {
    const path = sanitizeStatePath(rawPath);

    if (mode === 'inert' || !path || !boundPaths.has(path)) return;

    const target = readBound().writableTargets[path];
    const next = target ? toCellText(value, step, target.precision) : value;

    const wasPreviewing = previewing.has(path);

    if (wasPreviewing) {
      previewing = new Set(previewing);
      previewing.delete(path);
    }

    if (
      target &&
      !target.isFormula &&
      canCommitCells &&
      !editor.state.readOnly
    ) {
      const result = writeLedgerTableCell(
        editor,
        {
          columnId: target.columnId,
          row: target.rowIndex,
          ...(target.rowId ? { rowId: target.rowId } : {}),
          sheet: target.sheetName,
          ...(target.tableId ? { tableId: target.tableId } : {}),
        },
        formatCell(next)
      );

      if (result.ok) {
        clearWhatIf(path);
        return;
      }
    }

    if (isSameJson(whatIf[path], next)) {
      if (wasPreviewing) notify();
      return;
    }
    setWhatIf(path, next);
  };

  const write = (
    updates: Readonly<Record<string, unknown>>,
    textPath?: string
  ) => {
    if (mode === 'inert' || !blockId) return;

    const current = getSnapshot();
    const changes: Record<string, unknown> = {};
    const unset: string[] = [];

    for (const [rawPath, rawValue] of Object.entries(updates)) {
      const path = sanitizeStatePath(rawPath);

      if (!path) continue;
      // Bound paths belong to the tables; the record set never stores them.
      if (boundPaths.has(path)) {
        commitBound(path, rawValue);
        continue;
      }

      const value = normalizeLiveBlockRecordValue(rawValue);

      if (value === undefined) {
        if (getByPath(current, path) !== undefined) unset.push(path);
      } else if (!isSameJson(getByPath(current, path), value)) {
        changes[path] = value;
      }
    }

    if (Object.keys(changes).length === 0 && unset.length === 0) return;

    if (mode === 'local' || editor.state.readOnly) {
      overlay = Object.fromEntries(
        Object.entries({ ...overlay, ...changes }).filter(
          ([path]) => !unset.includes(path)
        )
      );
      notify();
      return;
    }

    const now = Date.now();
    const mergeText =
      textPath !== undefined &&
      lastText?.path === textPath &&
      now - lastText.at < TEXT_MERGE_MS;

    lastText = textPath === undefined ? undefined : { at: now, path: textPath };

    editor.update((tx) => {
      if (hasPlugin(editor, HistoryPlugin)) {
        if (mergeText) {
          tx.history.merge();
        } else {
          tx.history.newBatch();
        }
      }
      const existing = recordGet(tx, recordSet, blockId);
      const recordVersion =
        typeof existing?.$v === 'number' && Number.isFinite(existing.$v)
          ? existing.$v
          : 1;
      if (!existing || recordVersion !== stateVersion) {
        tx.setRecord(recordSet, blockId, { $v: stateVersion, ...changes });
      } else {
        recordPatch(tx, recordSet, blockId, { set: changes, unset });
      }
    });
    notify();
  };

  liveBlockStoreCount += 1;

  return {
    commitBound,
    get: (path) => getByPath(getSnapshot(), path),
    getServerSnapshot: getSnapshot,
    getSnapshot,
    hasWhatIfOverrides: () =>
      Object.keys(whatIf).some((path) => !previewing.has(path)),
    isBound: (path) => boundPaths.has(path),
    key: liveBlockStoreCount,
    notify,
    previewBound,
    resetWhatIf: () => {
      if (Object.keys(whatIf).length === 0) return;
      whatIf = {};
      previewing = new Set();
      notify();
    },
    set: (path, value) => write({ [path]: value }),
    setState: (updater) => {
      const prev = getSnapshot();
      const updates: Record<string, unknown> = {};

      collectChangedPointers(prev, updater(prev), '', updates);
      write(updates);
    },
    setText: (path, value) => {
      const safePath = sanitizeStatePath(path);

      if (safePath) write({ [safePath]: value }, safePath);
    },
    subscribe: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    update: (updates) => write(updates),
  };
}

const LiveBlockRuntimeContext = React.createContext<
  Readonly<{
    canEdit: boolean;
    editor: Editor | null;
    inDiffView: boolean;
    inert: boolean;
    store: LiveBlockStore | null;
  }>
>({
  canEdit: false,
  editor: null,
  inDiffView: false,
  inert: true,
  store: null,
});

const clampToRange = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

function LiveBlockSlider({
  bindings,
  props,
}: {
  bindings?: Record<string, string>;
  props: Readonly<{
    label?: string;
    max: number;
    min: number;
    step?: number;
    unit?: string;
    value?: number;
  }>;
}) {
  const { inDiffView, inert, store } = React.useContext(
    LiveBlockRuntimeContext
  );
  const id = React.useId();
  const path = bindings?.value;
  const step = props.step ?? 1;
  const value = clampToRange(props.value ?? props.min, props.min, props.max);
  const dirty = React.useRef(false);
  const lastPreview = React.useRef<number | null>(null);
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const percent =
    props.max > props.min
      ? ((value - props.min) / (props.max - props.min)) * 100
      : 0;

  const commit = (raw: string) => {
    if (!dirty.current || !path || !store) return;
    dirty.current = false;
    const next = lastPreview.current ?? Number(raw);
    lastPreview.current = null;
    store.commitBound(path, next, step);
  };

  const onNativeCommit = React.useEffectEvent((raw: string) => {
    commit(raw);
  });

  // React maps range `onChange` to the DOM `input` event; bind native `change`
  // so pointer releases outside the track and programmatic fills commit once.
  React.useEffect(() => {
    const input = inputRef.current;

    if (!input) return undefined;

    const onNativeChange = () => onNativeCommit(input.value);

    input.addEventListener('change', onNativeChange);

    return () => input.removeEventListener('change', onNativeChange);
  }, []);

  return (
    <div className="flex flex-col gap-1.5" data-slot="live-block-slider">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <label className="font-medium text-muted-foreground" htmlFor={id}>
          {props.label ?? 'Value'}
        </label>
        <span className="text-sm font-semibold text-foreground tabular-nums">
          {formatStepValue(value, step)}
          {props.unit ? (
            <span className="ms-0.5 text-xs font-normal text-muted-foreground">
              {props.unit}
            </span>
          ) : null}
        </span>
      </div>
      {inDiffView ? (
        <div className="relative h-1.5 w-full rounded-full bg-muted">
          <div
            className="h-full rounded-full bg-primary"
            style={{ width: `${percent}%` }}
          />
        </div>
      ) : (
        <input
          ref={inputRef}
          className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-muted accent-primary disabled:cursor-not-allowed disabled:opacity-50 [&::-moz-range-thumb]:size-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-primary [&::-moz-range-thumb]:bg-background [&::-webkit-slider-thumb]:size-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-primary [&::-webkit-slider-thumb]:bg-background [&::-webkit-slider-thumb]:shadow-sm"
          disabled={inert || !path}
          id={id}
          max={props.max}
          min={props.min}
          step={step}
          style={{
            background: `linear-gradient(to right, var(--primary) ${percent}%, var(--muted) ${percent}%)`,
          }}
          type="range"
          value={value}
          onBlur={(event) => commit(event.currentTarget.value)}
          onChange={(event) => {
            if (!path || !store) return;

            const next = Number(event.target.value);

            if (store.isBound(path)) {
              dirty.current = true;
              lastPreview.current = next;
              store.previewBound(path, next, step);
            } else {
              store.setText(path, next);
            }
          }}
          onKeyUp={(event) => commit(event.currentTarget.value)}
          onPointerUp={(event) => commit(event.currentTarget.value)}
        />
      )}
      <div className="flex justify-between text-xs text-muted-foreground tabular-nums">
        <span>{formatStepValue(props.min, step)}</span>
        <span>{formatStepValue(props.max, step)}</span>
      </div>
    </div>
  );
}

function LiveBlockChart({
  props,
}: {
  props: Readonly<{
    chartType?: 'area' | 'bar' | 'line' | 'pie';
    data: ReadonlyArray<
      Readonly<{
        display?: string;
        label: string;
        value: number;
      }>
    >;
    format?: 'currency' | 'number';
    height?: number;
    highlightLabel?: string;
    title?: string;
  }>;
}) {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const [measuredWidth, setMeasuredWidth] = React.useState<number | null>(null);

  React.useEffect(() => {
    const node = containerRef.current;
    if (!node) return undefined;

    const update = () => {
      const next = Math.round(node.clientWidth);
      if (next > 0) setMeasuredWidth(next);
    };

    update();
    return observeResize(node, update);
  }, []);

  const projection = React.useMemo(
    () =>
      explainerChartPointsToProjection(
        (props.data ?? []).map((point) => ({
          display: point.display ?? '',
          label: point.label,
          value: point.value,
        })),
        props.chartType ?? 'bar',
        props.title
      ),
    [props.chartType, props.data, props.title]
  );

  const chartWidth = measuredWidth ? Math.max(260, measuredWidth) : 640;
  const chartHeight =
    measuredWidth !== null && measuredWidth < 480
      ? Math.min(props.height ?? 180, 180)
      : (props.height ?? 220);

  return (
    <figure className="flex flex-col gap-1.5" data-slot="live-block-chart">
      {props.title ? (
        <figcaption className="text-xs font-medium text-muted-foreground">
          {props.title}
        </figcaption>
      ) : null}
      <div ref={containerRef} className="w-full">
        {projection.buckets.length > 0 ? (
          <RecordsChartSvg
            className="block h-auto w-full"
            format={props.format}
            height={chartHeight}
            highlightLabel={props.highlightLabel}
            projection={projection}
            title={props.title}
            width={chartWidth}
          />
        ) : (
          <div className="flex h-24 items-center justify-center rounded-md border border-dashed text-xs text-muted-foreground">
            No data yet
          </div>
        )}
      </div>
    </figure>
  );
}

const KATEX_OPTIONS = {
  maxExpand: 100,
  maxSize: 10,
  throwOnError: false,
  trust: false,
} as const;

function LiveBlockFormula({
  props,
}: {
  props: Readonly<{
    displayMode?: boolean;
    label?: string;
    latex: string;
    params?: Record<string, unknown>;
  }>;
}) {
  // Validate against the live state every render: params change after the spec was checked.
  const checked = interpolateExplainerLatex(props.latex, props.params);
  const latex = checked.ok ? checked.latex : null;
  const displayMode = props.displayMode ?? true;
  const html = React.useMemo(
    () =>
      latex === null
        ? null
        : katex.renderToString(latex, { ...KATEX_OPTIONS, displayMode }),
    [displayMode, latex]
  );

  return (
    <div className="flex flex-col gap-1" data-slot="live-block-formula">
      {props.label ? (
        <span className="text-xs font-medium text-muted-foreground">
          {props.label}
        </span>
      ) : null}
      {html === null ? (
        <span className="text-xs text-destructive">
          This formula was blocked by the safety check.
        </span>
      ) : (
        <div
          className="overflow-x-auto rounded-md bg-muted/40 px-3 py-2 text-foreground"
          // oxlint-disable-next-line react/no-danger -- KaTeX output with trust: false from a validated template.
          dangerouslySetInnerHTML={{ __html: html }}
        />
      )}
    </div>
  );
}

const SVG_SOURCE_RE = /^\s*(?:<svg|<\?xml|<!doctype)/i;

function DiagramBoardActions({
  boardId,
  canEdit,
  editor,
  nodeStatuses,
  source,
  sourcePath,
}: {
  boardId: string;
  canEdit: boolean;
  editor: Editor;
  nodeStatuses?: Record<string, unknown>;
  source: string;
  sourcePath?: string;
}) {
  const { store } = React.useContext(LiveBlockRuntimeContext);
  const boardFound = useEditorSelector(
    (current) =>
      hasPlugin(current, BaseBoardPlugin) &&
      nodesById(current, boardId) !== null
  );

  if (!canEdit || !boardFound) return null;

  return (
    <div className="flex shrink-0 items-center gap-0.5">
      <Button
        aria-label="Sync to Board"
        className="extend-touch-target h-9 gap-1 rounded-full px-2.5 text-xs text-muted-foreground md:h-6 md:px-2"
        size="xs"
        title="Draw this flowchart on the board; synced shapes update in place"
        type="button"
        variant="ghost"
        onClick={() =>
          syncDiagramToBoard(editor, { boardId, nodeStatuses, source })
        }
      >
        <ArrowDownToLineIcon className="size-3" />
        <span>
          Sync<span className="hidden sm:inline"> to Board</span>
        </span>
      </Button>
      {sourcePath && store ? (
        <Button
          aria-label="Pull from Board"
          className="extend-touch-target h-9 gap-1 rounded-full px-2.5 text-xs text-muted-foreground md:h-6 md:px-2"
          size="xs"
          title="Rewrite this flowchart from the board's shapes and arrows"
          type="button"
          variant="ghost"
          onClick={() => {
            const next = readBoardAsMermaid(editor, boardId, source);

            if (next !== null && next !== source) store.set(sourcePath, next);
          }}
        >
          <ArrowUpToLineIcon className="size-3" />
          <span>
            Pull<span className="hidden sm:inline"> from Board</span>
          </span>
        </Button>
      ) : null}
    </div>
  );
}

function LiveBlockDiagram({
  bindings,
  props,
}: {
  bindings?: Record<string, string>;
  props: Readonly<{
    activeStep?: number;
    boardId?: string;
    height?: number;
    nodeStatuses?: Record<string, unknown>;
    source: string;
    title?: string;
  }>;
}) {
  const { canEdit, editor, inDiffView, inert } = React.useContext(
    LiveBlockRuntimeContext
  );
  const { resolvedTheme } = useTheme();
  const [domDark, setDomDark] = React.useState(false);

  React.useEffect(() => {
    const root = document.documentElement;
    const sync = () => setDomDark(root.classList.contains('dark'));

    sync();

    const observer = new MutationObserver(sync);

    observer.observe(root, { attributeFilter: ['class'], attributes: true });

    return () => observer.disconnect();
  }, []);

  const containerRef = React.useRef<HTMLDivElement>(null);
  const [measuredWidth, setMeasuredWidth] = React.useState<number | null>(null);

  React.useEffect(() => {
    const node = containerRef.current;
    if (!node) return undefined;

    const update = () => {
      const next = Math.round(node.clientWidth);
      if (next > 0) setMeasuredWidth(next);
    };

    update();
    return observeResize(node, update);
  }, []);

  const isNarrow = measuredWidth !== null && measuredWidth < 480;
  const isDark = resolvedTheme === 'dark' || domDark;
  const [boundStep, setBoundStep] = useBoundProp(
    props.activeStep,
    bindings?.activeStep
  );
  const [localStep, setLocalStep] = React.useState(props.activeStep ?? 0);
  const activeStep = bindings?.activeStep ? (boundStep ?? 0) : localStep;
  const setStep = bindings?.activeStep ? setBoundStep : setLocalStep;
  const source = props.source ?? '';
  const isSvg = SVG_SOURCE_RE.test(source);
  const displaySource =
    !isSvg && isNarrow
      ? source.replace(/^(\s*(?:flowchart|graph)\s+)LR\b/iu, '$1TD')
      : source;
  const picture = React.useMemo(() => {
    // Validate against the live state every render: the source may come from state.
    const checked = validateExplainerDiagramSource(displaySource);

    if (!checked.ok) return checked;
    if (isSvg) {
      const svg = svgToSafeDataUrl(displaySource);

      return svg.ok ? { ...svg, activeStepInfo: null, steps: [] } : svg;
    }

    const rendered = renderMermaidFlowchartSvg(displaySource, {
      activeStep,
      nodeStatuses: props.nodeStatuses,
      theme: isDark ? 'dark' : 'light',
    });

    return rendered.ok ? { ...rendered, steps: rendered.ast.steps } : rendered;
  }, [activeStep, displaySource, isDark, isSvg, props.nodeStatuses]);
  const title = props.title ?? 'Interactive diagram';

  return (
    <figure className="flex flex-col gap-2" data-slot="live-block-diagram">
      <div className="flex min-h-6 items-center justify-between gap-2">
        <figcaption className="min-w-0 truncate text-xs font-medium text-muted-foreground">
          {title}
        </figcaption>
        {props.boardId && editor && !isSvg ? (
          <DiagramBoardActions
            boardId={props.boardId}
            canEdit={canEdit}
            editor={editor}
            nodeStatuses={props.nodeStatuses}
            source={source}
            sourcePath={bindings?.source}
          />
        ) : null}
      </div>
      {picture.ok ? (
        <div
          ref={containerRef}
          className="flex justify-center overflow-x-auto rounded-lg border bg-background p-1 sm:p-2"
        >
          {/* oxlint-disable-next-line nextjs/no-img-element -- Sanitized SVG travels only as a data: URL in <img>, never inline markup. */}
          <img
            alt={title}
            className="h-auto max-w-full"
            draggable={false}
            src={picture.url}
            style={{
              maxHeight: isNarrow
                ? Math.max(props.height ?? 360, 420)
                : (props.height ?? 360),
            }}
          />
        </div>
      ) : (
        <p className="rounded-md border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
          {picture.reason}
        </p>
      )}
      {picture.ok && picture.steps.length > 0 ? (
        <div className="flex flex-col gap-2">
          {!inDiffView ? (
            <div className="flex items-center gap-1 sm:gap-1.5">
              <Button
                aria-label="Previous step"
                className="extend-touch-target size-9 shrink-0 rounded-full md:size-7"
                disabled={inert || activeStep <= 0}
                size="icon-xs"
                type="button"
                variant="outline"
                onClick={() => setStep(Math.max(0, activeStep - 1))}
              >
                <ChevronLeftIcon className="size-3.5" />
              </Button>
              <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
                {picture.steps.map((step) => (
                  <button
                    key={step.index}
                    aria-current={
                      step.index === activeStep ? 'step' : undefined
                    }
                    className={cn(
                      'extend-touch-target h-9 shrink-0 rounded-full border px-2.5 text-xs font-medium transition-colors md:h-7',
                      step.index === activeStep
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'bg-background text-muted-foreground hover:bg-accent hover:text-foreground'
                    )}
                    disabled={inert}
                    type="button"
                    onClick={() => setStep(step.index)}
                  >
                    {step.index + 1}. {step.title}
                  </button>
                ))}
              </div>
              <Button
                aria-label="Next step"
                className="extend-touch-target size-9 shrink-0 rounded-full md:size-7"
                disabled={inert || activeStep >= picture.steps.length - 1}
                size="icon-xs"
                type="button"
                variant="outline"
                onClick={() =>
                  setStep(Math.min(picture.steps.length - 1, activeStep + 1))
                }
              >
                <ChevronRightIcon className="size-3.5" />
              </Button>
            </div>
          ) : null}
          {picture.activeStepInfo ? (
            <p className="text-sm text-muted-foreground">
              <span className="font-medium text-foreground">
                {picture.activeStepInfo.title}.
              </span>{' '}
              {picture.activeStepInfo.caption}
            </p>
          ) : null}
        </div>
      ) : null}
    </figure>
  );
}

const ignoreNavigation = () => {};

const setAt =
  (path: string, value: unknown) =>
  (prev: StateModel): StateModel =>
    setLiveBlockStateByPath(prev, path, value);

const liveBlockDefinition = defineRegistry(liveBlockCatalog, {
  // json-render runs setState, pushState and removeState itself through the
  // store; these mirror them for `executeAction` callers.
  actions: {
    cycleState: (params, setState, state) => {
      const path = sanitizeStatePath(params?.statePath);
      const values = params?.values ?? [];

      if (path && values.length > 0) {
        const current = getByPath(state, path);
        const index = values.findIndex((value) => Object.is(value, current));

        setState(setAt(path, values[(index + 1) % values.length]));
      }

      return Promise.resolve();
    },
    pushState: (params, setState, state) => {
      const path = sanitizeStatePath(params?.statePath);

      if (path) {
        const items = getByPath(state, path);

        setState(
          setAt(path, [...(Array.isArray(items) ? items : []), params?.value])
        );
      }

      return Promise.resolve();
    },
    removeState: (params, setState, state) => {
      const path = sanitizeStatePath(params?.statePath);
      const items = path ? getByPath(state, path) : undefined;

      if (path && Array.isArray(items)) {
        setState(
          setAt(
            path,
            items.filter((_, index) => index !== params?.index)
          )
        );
      }

      return Promise.resolve();
    },
    setState: (params, setState) => {
      const path = sanitizeStatePath(params?.statePath);

      if (path) setState(setAt(path, params?.value));

      return Promise.resolve();
    },
    stepState: (params, setState, state) => {
      const path = sanitizeStatePath(params?.statePath);

      if (path && params) {
        const current = Number(getByPath(state, path));
        const next = (Number.isFinite(current) ? current : 0) + params.delta;

        setState(
          setAt(
            path,
            Math.min(
              params.max ?? Number.POSITIVE_INFINITY,
              Math.max(params.min ?? Number.NEGATIVE_INFINITY, next)
            )
          )
        );
      }

      return Promise.resolve();
    },
  },
  components: {
    Badge: ({ props }) => (
      <Badge variant={props.variant ?? 'secondary'}>{props.label}</Badge>
    ),
    Button: ({ emit, props }) => {
      const { inDiffView, inert } = React.useContext(LiveBlockRuntimeContext);
      const isMinus = props.label === '-';
      const isPlus = props.label === '+';
      const isStepIcon = isMinus || isPlus;
      const statusPillClass =
        typeof props.label === 'string'
          ? STATUS_PILL_CLASSES[props.label]
          : undefined;
      const statusBadgeClass =
        typeof props.label === 'string'
          ? STATUS_BADGE_READONLY_CLASSES[props.label]
          : undefined;
      const isSelectTier =
        typeof props.label === 'string' && props.label.startsWith('Select ');
      const isTierAction = isSelectTier || props.label === 'Selected';
      const sizeKey = props.size ?? 'sm';

      if (inDiffView) {
        if (isStepIcon || isTierAction) return null;
        if (statusBadgeClass) {
          return (
            <span
              className={cn(
                'inline-flex h-7 shrink-0 items-center justify-center rounded-full px-2.5 text-xs font-medium',
                statusBadgeClass
              )}
              data-slot="live-block-status-badge"
            >
              {props.label}
            </span>
          );
        }
        if (props.active) {
          return (
            <span
              className="mt-auto inline-flex h-8 w-full items-center justify-center rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:mt-0 @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:w-auto @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:min-w-[84px] @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:px-3"
              data-slot="live-block-active-badge"
              data-state="active"
            >
              {props.label}
            </span>
          );
        }
        return (
          <span
            className="inline-flex h-7 shrink-0 items-center justify-center rounded-md border border-border bg-muted/60 px-2.5 text-xs font-medium text-foreground"
            data-slot="live-block-readonly-badge"
          >
            {props.label}
          </span>
        );
      }

      return (
        <Button
          aria-label={isStepIcon || isSelectTier ? props.label : undefined}
          aria-pressed={props.active}
          className={cn(
            'extend-touch-target shadow-none',
            isStepIcon
              ? 'size-9 p-0 md:size-7'
              : statusPillClass
                ? cn(
                    'h-9 rounded-full px-3 text-xs md:h-7 md:px-2.5',
                    statusPillClass
                  )
                : sizeKey === 'icon'
                  ? 'size-9 p-0 md:size-7'
                  : sizeKey === 'lg'
                    ? 'h-10 md:h-9'
                    : 'h-9 md:h-8'
          )}
          disabled={inert || props.disabled}
          size={isStepIcon ? 'icon-sm' : BUTTON_SIZES[sizeKey]}
          type="button"
          variant={
            statusPillClass
              ? 'ghost'
              : (props.variant ?? (props.active ? 'default' : 'outline'))
          }
          onClick={() => emit('press')}
        >
          {isMinus ? (
            <MinusIcon className="size-3.5 md:size-3" />
          ) : isPlus ? (
            <PlusIcon className="size-3.5 md:size-3" />
          ) : isSelectTier ? (
            <>
              <span className="@max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:hidden">
                {props.label}
              </span>
              <span className="hidden @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:inline">
                Select
              </span>
            </>
          ) : (
            props.label
          )}
        </Button>
      );
    },
    Card: ({ children, props }) => {
      const { inDiffView } = React.useContext(LiveBlockRuntimeContext);
      const hasHeader = Boolean(props.title || props.description);
      const showSelectedBadge = inDiffView && Boolean(props.active);

      return (
        <Card
          className={cn(
            'flex h-full flex-col gap-2 py-3.5 shadow-xs transition-colors',
            hasHeader &&
              '@max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:h-auto @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:flex-row @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:items-center @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:justify-between @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:gap-2 @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:px-3 @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:py-2.5 @max-[300px]/live-block:group-data-[compact-cards=true]/tier-grid:flex-col @max-[300px]/live-block:group-data-[compact-cards=true]/tier-grid:items-stretch @[480px]/live-block:group-data-[compact-cards=true]/tier-grid:row-span-2 @[480px]/live-block:group-data-[compact-cards=true]/tier-grid:grid @[480px]/live-block:group-data-[compact-cards=true]/tier-grid:grid-rows-subgrid @[480px]/live-block:group-data-[compact-cards=true]/tier-grid:gap-y-2',
            props.active && 'border-primary ring-1 ring-primary/30',
            props.highlighted && !props.active && 'border-foreground/30'
          )}
          data-state={props.active ? 'active' : 'idle'}
        >
          {hasHeader ? (
            <CardHeader className="gap-0.5 px-3.5 @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:min-w-0 @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:flex-1 @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:grid-cols-[minmax(0,1fr)] @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:overflow-hidden @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:p-0 @max-[300px]/live-block:group-data-[compact-cards=true]/tier-grid:flex-none">
              {props.title ? (
                <div className="flex h-5 items-center justify-between gap-2">
                  <CardTitle className="text-sm leading-5 font-medium text-foreground @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:truncate">
                    {props.title}
                  </CardTitle>
                  {showSelectedBadge ? (
                    <span
                      className="inline-flex h-4 shrink-0 items-center rounded-full bg-primary/10 px-1.5 text-[11px] leading-none font-medium text-primary"
                      data-slot="live-block-active-badge"
                      data-state="active"
                    >
                      Selected
                    </span>
                  ) : null}
                </div>
              ) : null}
              {props.description ? (
                <CardDescription className="text-xs @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:truncate">
                  {props.description}
                </CardDescription>
              ) : null}
            </CardHeader>
          ) : null}
          <CardContent
            className={cn(
              'flex flex-1 flex-col gap-2 px-3.5 [&>button:last-child]:mt-auto [&>button:last-child]:w-full',
              hasHeader &&
                '@max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:flex-none @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:flex-row @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:items-center @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:gap-2.5 @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:p-0 @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:[&>button:last-child]:mt-0 @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:[&>button:last-child]:w-auto @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:[&>button:last-child]:min-w-[84px] @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:[&>button:last-child]:px-3 @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:[&>p[data-bullet=true]]:hidden @max-[300px]/live-block:group-data-[compact-cards=true]/tier-grid:w-full @max-[300px]/live-block:group-data-[compact-cards=true]/tier-grid:justify-between'
            )}
          >
            {children}
          </CardContent>
        </Card>
      );
    },
    CardContent: ({ children }) => (
      <div className="flex flex-col gap-2">{children}</div>
    ),
    Chart: ({ props }) => <LiveBlockChart props={props} />,
    Diagram: ({ bindings, props }) => (
      <LiveBlockDiagram bindings={bindings} props={props} />
    ),
    Formula: ({ props }) => <LiveBlockFormula props={props} />,
    Slider: ({ bindings, props }) => (
      <LiveBlockSlider bindings={bindings} props={props} />
    ),
    CardFooter: ({ children }) => (
      <CardFooter className="gap-2 px-0 pt-1">{children}</CardFooter>
    ),
    CardHeader: ({ children, props }) => (
      <div className="flex flex-col gap-0.5">
        {props.title ? (
          <div className="text-sm font-semibold">{props.title}</div>
        ) : null}
        {props.description ? (
          <div className="text-xs text-muted-foreground">
            {props.description}
          </div>
        ) : null}
        {children}
      </div>
    ),
    Grid: ({ children, props }) => (
      <div
        className={cn(
          'grid',
          props.columns === 3 && 'group/tier-grid',
          GRID_COL_CLASSES[props.columns ?? 2],
          GAP_CLASSES[props.gap ?? 'sm']
        )}
        data-compact-cards={props.columns === 3 ? 'true' : undefined}
      >
        {children}
      </div>
    ),
    Heading: ({ props }) => {
      if (props.level === 'h2') {
        return (
          <h2 className="text-base font-semibold tracking-tight">
            {props.text}
          </h2>
        );
      }
      if (props.level === 'h4') {
        return (
          <h4 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            {props.text}
          </h4>
        );
      }

      return <h3 className="text-sm font-semibold">{props.text}</h3>;
    },
    Image: ({ props }) =>
      isSafeLiveBlockUrl(props.src, 'image', { allowRemoteMediaUrl }) ? (
        // oxlint-disable-next-line nextjs/no-img-element -- Copied registry UI renders spec-supplied images without the Next image loader.
        <img
          alt={props.alt ?? ''}
          className="max-h-64 w-full rounded-md border object-cover"
          src={props.src}
        />
      ) : null,
    Input: ({ bindings, props }) => {
      const { inDiffView, inert, store } = React.useContext(
        LiveBlockRuntimeContext
      );
      const id = React.useId();
      const path = bindings?.value;

      if (inDiffView) {
        return (
          <div className="flex flex-col gap-1.5">
            {props.label ? (
              <span className="text-xs font-medium text-muted-foreground">
                {props.label}
              </span>
            ) : null}
            <span className="rounded-md border border-border bg-muted/40 px-2.5 py-1.5 text-sm text-foreground">
              {props.value === undefined
                ? (props.placeholder ?? '')
                : String(props.value)}
            </span>
          </div>
        );
      }

      return (
        <div className="flex flex-col gap-1.5">
          {props.label ? (
            <label
              className="text-xs font-medium text-muted-foreground"
              htmlFor={id}
            >
              {props.label}
            </label>
          ) : null}
          <Input
            className="h-9 text-base md:h-8 md:text-sm"
            disabled={inert}
            id={id}
            inputMode={props.type === 'number' ? 'numeric' : undefined}
            placeholder={props.placeholder}
            type={props.type ?? 'text'}
            value={props.value === undefined ? '' : String(props.value)}
            onChange={(event) => {
              if (!path || !store) return;

              const raw = event.target.value;
              const numeric = Number(raw);

              if (props.type !== 'number') {
                store.setText(path, raw);
              } else if (raw !== '' && Number.isFinite(numeric)) {
                store.setText(path, numeric);
              }
            }}
          />
        </div>
      );
    },
    Link: ({ props }) =>
      isSafeLiveBlockUrl(props.href, 'navigation') ? (
        <a
          className="text-sm font-medium text-foreground underline decoration-foreground/40 underline-offset-4 transition-colors hover:decoration-foreground"
          href={props.href}
          rel="noopener noreferrer"
          target="_blank"
        >
          {props.label}
        </a>
      ) : (
        <span className="text-sm text-muted-foreground">{props.label}</span>
      ),
    Metric: ({ props }) => (
      <div className="flex min-w-0 flex-col gap-0.5">
        {props.label ? (
          <span className="text-xs text-muted-foreground">{props.label}</span>
        ) : null}
        <div className="flex flex-col gap-0.5 @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:items-end @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:leading-tight @max-[300px]/live-block:group-data-[compact-cards=true]/tier-grid:items-start">
          <span className="text-xl font-semibold tracking-tight tabular-nums @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:text-base">
            {props.value}
          </span>
          {props.caption ? (
            <span className="text-xs text-muted-foreground @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:text-[11px]">
              {props.caption}
            </span>
          ) : null}
        </div>
      </div>
    ),
    Progress: ({ props }) => {
      const value = Math.max(0, Math.min(100, props.value));

      return (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{props.label ?? 'Progress'}</span>
            <span className="font-medium text-foreground tabular-nums">
              {value}%
            </span>
          </div>
          <div
            aria-label={props.label ?? 'Progress'}
            aria-valuemax={100}
            aria-valuemin={0}
            aria-valuenow={value}
            className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
            role="progressbar"
          >
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-300"
              style={{ width: `${value}%` }}
            />
          </div>
        </div>
      );
    },
    Separator: () => <Separator className="my-1" />,
    Stack: ({ children, props }) => (
      <div
        className={cn(
          'flex min-w-0',
          props.direction === 'horizontal' ? 'flex-row' : 'flex-col',
          GAP_CLASSES[props.gap ?? 'sm'],
          props.align && ALIGN_CLASSES[props.align],
          props.justify && JUSTIFY_CLASSES[props.justify],
          props.wrap && 'flex-wrap'
        )}
      >
        {children}
      </div>
    ),
    Switch: ({ bindings, emit, props }) => {
      const { inDiffView, inert } = React.useContext(LiveBlockRuntimeContext);
      const [checked, setChecked] = useBoundProp(
        props.checked,
        bindings?.checked
      );

      if (inDiffView) {
        const isChecked = checked ?? false;

        return (
          <div
            className="inline-flex items-center gap-2 text-sm text-foreground"
            data-slot="live-block-switch-readonly"
            data-state={isChecked ? 'checked' : 'unchecked'}
          >
            <span
              aria-hidden="true"
              className={cn(
                'inline-flex h-4 w-7 items-center rounded-full border p-0.5',
                isChecked
                  ? 'justify-end border-primary bg-primary'
                  : 'justify-start border-border bg-muted'
              )}
            >
              <span className="size-3 rounded-full bg-background shadow-xs" />
            </span>
            {props.label ? <span>{props.label}</span> : null}
          </div>
        );
      }

      return (
        <label className="inline-flex items-center gap-2 text-sm">
          <Switch
            checked={checked ?? false}
            disabled={inert}
            onCheckedChange={(next) => {
              setChecked(next);
              emit('change');
            }}
          />
          {props.label}
        </label>
      );
    },
    Table: ({ props }) => (
      <div className="overflow-hidden rounded-md border">
        <Table className="text-xs">
          <TableHeader className="bg-muted/50">
            <TableRow>
              {props.columns.map((column) => (
                <TableHead key={column.key} className="h-8 px-3">
                  {column.label}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {props.rows
              .slice(0, MAX_LIVE_BLOCK_REPEAT_ITEMS)
              .map((row, index) => (
                // oxlint-disable-next-line react-doctor/no-array-index-as-key -- Spec rows are read-only display data with no id.
                <TableRow key={index}>
                  {props.columns.map((column) => (
                    <TableCell key={column.key} className="px-3 py-2">
                      {formatCell(row[column.key])}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
          </TableBody>
        </Table>
      </div>
    ),
    Tabs: ({ bindings, emit, props }) => {
      const { inDiffView, inert } = React.useContext(LiveBlockRuntimeContext);
      const [value, setValue] = useBoundProp(props.value, bindings?.value);

      if (inDiffView) {
        if (bindings?.value === '/filter') return null;

        const currentValue = value ?? props.options[0]?.value;
        const activeOption =
          props.options.find((option) => option.value === currentValue) ??
          props.options[0];

        if (!activeOption) return null;

        return (
          <span
            className="inline-flex h-7 items-center rounded-full border border-border bg-muted/60 px-2.5 text-xs font-medium text-foreground"
            data-slot="live-block-readonly-tab"
          >
            {activeOption.label}
          </span>
        );
      }

      return (
        <Tabs
          value={value ?? props.options[0]?.value}
          onValueChange={(next) => {
            if (next === null) return;
            setValue(next);
            emit('change');
          }}
        >
          <TabsList className="h-10! rounded-full bg-muted p-0.5 md:h-7!">
            {props.options.map((option) => (
              <TabsTrigger
                key={option.value}
                className="extend-touch-target h-9 rounded-full px-2 text-xs data-[selected]:bg-background data-[selected]:text-foreground data-[selected]:shadow-xs data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-xs md:h-6 md:px-2.5"
                disabled={inert}
                value={option.value}
              >
                {option.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      );
    },
    Text: ({ props }) => {
      const isBullet = props.content.startsWith('• ');

      return (
        <p
          className={cn(
            'm-0!',
            isBullet
              ? 'flex items-start gap-1.5 text-xs! leading-snug'
              : 'text-sm!',
            props.tone === 'muted'
              ? 'text-muted-foreground!'
              : 'text-foreground!',
            props.tone === 'muted' && !isBullet && 'line-through',
            props.tone === 'strong' && 'leading-none font-medium! tabular-nums'
          )}
          data-bullet={isBullet ? 'true' : undefined}
        >
          {isBullet ? (
            <>
              <span aria-hidden className="shrink-0">
                •
              </span>
              <span className="min-w-0">{props.content.slice(2)}</span>
            </>
          ) : (
            props.content
          )}
        </p>
      );
    },
  },
});

const liveBlockRegistry: ComponentRegistry = Object.assign(
  Object.create(null) as ComponentRegistry,
  liveBlockDefinition.registry
);

type LiveBlockPatch = Readonly<{
  op: 'replace';
  path: string;
  value: unknown;
}>;

const createLiveBlockSurfaceStore = (
  initialState: StateModel,
  initialOnPatches: (patches: readonly LiveBlockPatch[]) => void
) => {
  let state = initialState;
  let onPatches = initialOnPatches;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const emitUpdates = (updates: Record<string, unknown>) => {
    const patches: LiveBlockPatch[] = [];

    for (const [rawPath, rawValue] of Object.entries(updates)) {
      const path = sanitizeStatePath(rawPath);
      const value = normalizeLiveBlockRecordValue(rawValue);

      if (!path || value === undefined) continue;
      if (!isSameJson(getByPath(state, path), value)) {
        patches.push({ op: 'replace', path, value });
      }
    }
    if (patches.length > 0) onPatches(patches);
  };

  liveBlockStoreCount += 1;

  const store: LiveBlockStore = {
    commitBound: (path, value) => emitUpdates({ [path]: value }),
    get: (path) => getByPath(state, path),
    getServerSnapshot: () => state,
    getSnapshot: () => state,
    hasWhatIfOverrides: () => false,
    isBound: () => false,
    key: liveBlockStoreCount,
    notify,
    previewBound: (path, value) => emitUpdates({ [path]: value }),
    resetWhatIf: () => {},
    set: (path, value) => emitUpdates({ [path]: value }),
    setState: (updater) => {
      const updates: Record<string, unknown> = {};

      collectChangedPointers(state, updater(state), '', updates);
      emitUpdates(updates);
    },
    setText: (path, value) => emitUpdates({ [path]: value }),
    subscribe: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    update: emitUpdates,
  };

  return {
    store,
    sync: (
      nextState: StateModel,
      nextOnPatches: (patches: readonly LiveBlockPatch[]) => void
    ) => {
      state = nextState;
      onPatches = nextOnPatches;
      notify();
    },
  };
};

/** Render a sanitized `LiveBlockSpec` backed by a caller-owned state store. */
export function LiveBlockSurface({
  onPatches,
  spec,
  state,
}: {
  onPatches: (patches: readonly LiveBlockPatch[]) => void;
  spec: LiveBlockSpec;
  state: StateModel;
}) {
  const [surface] = React.useState(() =>
    createLiveBlockSurfaceStore(state, onPatches)
  );
  const { store } = surface;

  React.useLayoutEffect(() => {
    surface.sync(state, onPatches);
  }, [onPatches, state, surface]);

  const handlers = React.useMemo(
    () => liveBlockDefinition.handlers(() => store.setState, store.getSnapshot),
    [store]
  );
  const runtime = React.useMemo(
    () => ({
      canEdit: true,
      editor: null,
      inDiffView: false,
      inert: false,
      store,
    }),
    [store]
  );

  return (
    <div className="@container/live-block" data-slot="live-block-surface">
      <LiveBlockRuntimeContext.Provider value={runtime}>
        <JSONUIProvider
          key={store.key}
          functions={LIVE_BLOCK_COMPUTED_FUNCTIONS}
          handlers={handlers}
          navigate={ignoreNavigation}
          registry={liveBlockRegistry}
          store={store}
        >
          <Renderer registry={liveBlockRegistry} spec={spec} />
        </JSONUIProvider>
      </LiveBlockRuntimeContext.Provider>
    </div>
  );
}

/**
 * Apply one JSONL SpecStream line (an RFC 6902 patch) to a live block spec.
 * Returns `null` when the line is not a safe patch or the result does not
 * sanitize, so callers keep the previous spec.
 */
export function applyLiveBlockSpecStreamLine(
  spec: LiveBlockSpec,
  line: string,
  options?: SanitizeLiveBlockOptions
): LiveBlockSpec | null {
  const patch = parseSpecStreamLine(line);

  return patch ? applySafeLiveBlockSpecPatches(spec, [patch], options) : null;
}

/**
 * Stateful progressive JSONL SpecStream reader for multi-line RFC 6902 patch
 * streams where elements are added on one line and attached on the next.
 */
export function createLiveBlockJsonlStream(
  initialSpec: LiveBlockSpec,
  options?: SanitizeLiveBlockOptions
) {
  const stream = createLiveBlockSpecStream(initialSpec, options);

  return {
    pushLine: (line: string): LiveBlockSpec | null => {
      const patch = parseSpecStreamLine(line);

      return patch ? stream.pushPatch(patch) : null;
    },
  };
}

const pillClass =
  'inline-flex h-6 items-center gap-1 rounded-full border bg-muted/60 px-2 text-[11px] font-medium text-muted-foreground';

const LIVE_BLOCK_DIFF_TONES = {
  delete: {
    badge:
      'border-rose-600/35 bg-rose-50/95 text-rose-900 dark:border-rose-500/35 dark:bg-rose-950/75 dark:text-rose-200',
    bar: 'bg-rose-600',
    card: 'border-rose-600/45 bg-rose-500/[0.03] group-data-[diff-active-hunk=true]/selected:border-rose-600/75 group-data-[diff-active-hunk=true]/selected:ring-1 group-data-[diff-active-hunk=true]/selected:ring-rose-600/35 group-data-[diff-active-hunk=true]/selected:ring-inset',
    dot: 'bg-rose-600',
    header: 'border-rose-600/25 bg-rose-500/[0.08]',
  },
  edit: {
    badge:
      'border-amber-600/35 bg-amber-50/95 text-amber-900 dark:border-amber-500/35 dark:bg-amber-950/75 dark:text-amber-200',
    bar: 'bg-amber-500',
    card: 'border-amber-500/45 bg-amber-500/[0.025] group-data-[diff-active-hunk=true]/selected:border-amber-500/75 group-data-[diff-active-hunk=true]/selected:ring-1 group-data-[diff-active-hunk=true]/selected:ring-amber-500/35 group-data-[diff-active-hunk=true]/selected:ring-inset',
    dot: 'bg-amber-500',
    header: 'border-amber-500/25 bg-amber-500/[0.08]',
  },
  insert: {
    badge:
      'border-emerald-600/35 bg-emerald-50/95 text-emerald-900 dark:border-emerald-500/35 dark:bg-emerald-950/75 dark:text-emerald-200',
    bar: 'bg-emerald-600',
    card: 'border-emerald-600/45 bg-emerald-500/[0.03] group-data-[diff-active-hunk=true]/selected:border-emerald-600/75 group-data-[diff-active-hunk=true]/selected:ring-1 group-data-[diff-active-hunk=true]/selected:ring-emerald-600/35 group-data-[diff-active-hunk=true]/selected:ring-inset',
    dot: 'bg-emerald-600',
    header: 'border-emerald-600/25 bg-emerald-500/[0.08]',
  },
} as const;

/** Interactive `liveBlock` element rendered from its sanitized spec. */
export function LiveBlockElement(
  props: EditorElementProps<typeof BaseLiveBlockPlugin>
) {
  const { editor, element } = props;
  const path = usePath();
  const readOnly = useEditorReadOnly();
  const locked = useIsLocked(path);
  const proposing = useEditorSelector(
    (current) => {
      if (!hasPlugin(current, AuthoredPlugin)) return false;

      const view = authoredView(current);

      return 'intent' in view && view.intent === 'propose';
    },
    { dependsOn: 'authored' }
  );
  const pending = useEditorSelector(
    (current) =>
      hasPlugin(current, AuthoredPlugin) &&
      authoredReviewOf(current, element).marks.some(
        (mark) => mark.kind === 'insert'
      ),
    { dependsOn: 'authored' }
  );

  const attrs = props.attributes as Record<string, unknown>;
  const rawDiffKind = attrs['data-diff-change-kind'];
  const diffChangeKind =
    rawDiffKind === 'insert' ||
    rawDiffKind === 'delete' ||
    rawDiffKind === 'edit'
      ? rawDiffKind
      : null;
  const rawDiffSummary = attrs['data-diff-change-summary'];
  const diffChangeSummary =
    typeof rawDiffSummary === 'string' && rawDiffSummary.length > 0
      ? rawDiffSummary
      : null;
  const rawDiffSide = attrs['data-diff-side'];
  const diffSide =
    rawDiffSide === 'before' || rawDiffSide === 'after' ? rawDiffSide : null;
  const inDiffView =
    attrs['data-diff-view'] === 'true' || diffChangeKind !== null;

  const blockId = typeof element.id === 'string' ? element.id : '';
  const stateMode = element.stateMode === 'local' ? 'local' : 'document';
  const stateVersion =
    typeof element.stateVersion === 'number' ? element.stateVersion : 1;
  const scope = locked || stateMode === 'local' ? 'session' : 'document';
  const mode =
    pending || inDiffView ? 'inert' : readOnly || proposing ? 'local' : 'write';
  const canEdit = mode === 'write';
  const recordSet =
    scope === 'session'
      ? liveBlockSessionStateSet.name
      : liveBlockDocStateSet.name;

  // Accepted-preview shows the original document, so bindings read that view.
  const authoredMode = useEditorSelector(
    (current) => {
      const view = hasPlugin(current, AuthoredPlugin)
        ? authoredView(current)
        : null;

      return view && 'preview' in view && view.preview === 'accepted'
        ? 'original'
        : 'accepted';
    },
    { dependsOn: 'authored' }
  );
  const bindings = React.useMemo(
    () => sanitizeExplainerBindings(element.bindings),
    [element.bindings]
  );
  const bound = bindings.length > 0;

  // Re-render and notify json-render's external store when this block's record
  // changes through undo, redo, or a peer.
  const liveRecord = useEditorSelector(
    (current) => recordGet(current, recordSet, blockId),
    {
      dependsOn: { id: blockId, recordSet },
    }
  );
  // Only bound blocks pay for the workbook: it changes on every table edit.
  const workbook = useEditorSelector(
    (current) =>
      bound ? indexGet(current, documentWorkbookIndex, authoredMode) : null,
    { dependsOn: { index: documentWorkbookIndex, key: authoredMode } }
  );

  const spec = React.useMemo(() => {
    const sanitized = sanitizeLiveBlockSpec(element.spec, {
      allowRemoteMediaUrl,
    });

    return sanitized ? normalizeLiveBlockSpec(sanitized) : null;
  }, [element.spec]);
  const store = React.useMemo(
    () =>
      createLiveBlockStore({
        authoredMode,
        baseState: spec?.state,
        bindings,
        blockId,
        editor,
        mode,
        scope,
        stateVersion,
      }),
    [authoredMode, bindings, blockId, editor, mode, scope, spec, stateVersion]
  );

  React.useLayoutEffect(() => {
    store.notify();
  }, [liveRecord, store, workbook]);
  const hasWhatIf = React.useSyncExternalStore(
    store.subscribe,
    store.hasWhatIfOverrides,
    () => false
  );
  const handlers = React.useMemo(
    () => liveBlockDefinition.handlers(() => store.setState, store.getSnapshot),
    [store]
  );
  const runtime = React.useMemo(
    () => ({
      canEdit: mode === 'write',
      editor,
      inDiffView,
      inert: mode === 'inert',
      store,
    }),
    [editor, inDiffView, mode, store]
  );
  const title = spec?.title || element.title || 'Live block';
  const diffToneKey = diffChangeKind
    ? diffChangeKind === 'insert'
      ? 'insert'
      : diffChangeKind === 'delete'
        ? 'delete'
        : diffSide === 'before'
          ? 'delete'
          : diffSide === 'after'
            ? 'insert'
            : 'edit'
    : null;
  const diffTone = diffToneKey ? LIVE_BLOCK_DIFF_TONES[diffToneKey] : null;
  const headerMetaTextClass = diffTone
    ? 'text-foreground/80'
    : 'text-muted-foreground';
  const diffLabel =
    diffChangeKind === 'insert'
      ? 'Added'
      : diffChangeKind === 'delete'
        ? 'Removed'
        : diffChangeKind === 'edit'
          ? 'Edited'
          : null;

  return (
    <EditorElement
      {...props}
      attributes={{ ...props.attributes, 'data-diff-live-block': 'true' }}
      className="group/selected my-3 rounded-xl [--editor-block-radius:var(--radius-xl)]"
    >
      <div
        aria-disabled={(pending && !inDiffView) || undefined}
        className={cn(
          'group/live-block @container/live-block relative overflow-hidden rounded-xl border bg-card text-card-foreground shadow-xs transition-shadow group-data-[editor-selection-mode~=node]/selected:ring-2 group-data-[editor-selection-mode~=node]/selected:ring-ring/40',
          diffTone?.card,
          diffChangeKind === 'delete' && 'opacity-85',
          pending && !inDiffView && 'pointer-events-none opacity-80'
        )}
        contentEditable={false}
        data-diff-change-kind={diffChangeKind ?? undefined}
        data-diff-tone={diffToneKey ?? undefined}
        data-live-block-id={blockId || undefined}
        data-live-block-mode={stateMode}
        data-slot="live-block"
        data-state={pending && !inDiffView ? 'pending' : mode}
      >
        {diffTone ? (
          <span
            aria-hidden="true"
            className={cn(
              'pointer-events-none absolute inset-y-0 left-0 w-[3px]',
              diffTone.bar
            )}
            data-slot="live-block-diff-bar"
          />
        ) : null}
        <div
          className={cn(
            'flex flex-col gap-0 border-b px-3 pt-1.5 pb-2.5 sm:px-4 md:gap-0.5 md:py-2.5',
            diffTone?.header
          )}
          data-slot="live-block-diff-header"
        >
          <div className="flex items-center justify-between gap-2">
            <div
              className="min-w-0 truncate text-sm font-semibold"
              data-slot="live-block-title"
            >
              {title}
            </div>
            <div
              className="flex shrink-0 items-center gap-0.5"
              data-slot="live-block-header-actions"
            >
              {hasWhatIf ? (
                <Button
                  className="extend-touch-target h-9 gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 text-xs text-amber-700 hover:bg-amber-500/20 md:h-6 md:px-2 dark:text-amber-300"
                  size="xs"
                  title="These values are a local what-if scenario. The document is unchanged."
                  type="button"
                  variant="ghost"
                  onClick={store.resetWhatIf}
                >
                  <RotateCcwIcon className="size-3" />
                  Reset scenario
                </Button>
              ) : null}
              {pending && !diffChangeKind ? (
                <span className={pillClass}>Pending suggestion</span>
              ) : locked ? (
                <span className={pillClass}>
                  <LockIcon className="size-3" />
                  Locked · Personal
                </span>
              ) : canEdit ? (
                <Button
                  aria-label={
                    stateMode === 'document' ? 'Collaborative' : 'Personal'
                  }
                  className="extend-touch-target h-9 gap-1 rounded-full px-2 text-[11px] text-muted-foreground md:h-6"
                  size="xs"
                  title={
                    stateMode === 'document'
                      ? 'Everyone sees the same values. Switch to keep changes on this device.'
                      : 'Changes stay on this device. Switch to share them.'
                  }
                  type="button"
                  variant="ghost"
                  onClick={() =>
                    editor.update((tx) =>
                      nodesSet(
                        tx,
                        {
                          stateMode:
                            stateMode === 'document' ? 'local' : 'document',
                        },
                        { at: element }
                      )
                    )
                  }
                >
                  {stateMode === 'document' ? (
                    <UsersIcon className="size-3" />
                  ) : (
                    <UserIcon className="size-3" />
                  )}
                  {stateMode === 'document' ? (
                    <span>
                      Collab
                      <span className="hidden @[340px]/live-block:inline">
                        orative
                      </span>
                    </span>
                  ) : (
                    <span>Personal</span>
                  )}
                </Button>
              ) : (
                <span
                  aria-label={
                    !inDiffView && readOnly && mode === 'local'
                      ? 'What-if'
                      : stateMode === 'document'
                        ? 'Collaborative'
                        : 'Personal'
                  }
                  className={cn(
                    'inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11px]',
                    headerMetaTextClass
                  )}
                  title={
                    !inDiffView && readOnly && mode === 'local'
                      ? 'What-if mode: changes stay local and leave the document unchanged.'
                      : undefined
                  }
                >
                  {!inDiffView && readOnly && mode === 'local' ? (
                    <>
                      <UserIcon className="size-3" />
                      <span>What-if</span>
                    </>
                  ) : (
                    <>
                      {stateMode === 'document' ? (
                        <UsersIcon className="size-3" />
                      ) : (
                        <UserIcon className="size-3" />
                      )}
                      {stateMode === 'document' ? (
                        <span>
                          Collab
                          <span className="hidden @[340px]/live-block:inline">
                            orative
                          </span>
                        </span>
                      ) : (
                        <span>Personal</span>
                      )}
                    </>
                  )}
                </span>
              )}
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    aria-label="How this block stays safe"
                    className={cn(
                      'extend-touch-target size-9 rounded-full md:size-6',
                      headerMetaTextClass
                    )}
                    size="icon-xs"
                    type="button"
                    variant="ghost"
                  >
                    <ShieldCheckIcon className="size-3.5" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-64 p-3 text-xs">
                  <div className="mb-1 flex items-center gap-1.5 font-semibold">
                    <ShieldCheckIcon className="size-3.5 text-foreground" />
                    CSP-safe
                  </div>
                  <p className="text-muted-foreground">
                    Rendered from a sanitized JSON spec: allowlisted components,
                    checked URLs, and no scripts or eval. Values save to the
                    document, so undo and collaboration just work.
                  </p>
                </PopoverContent>
              </Popover>
              {canEdit && !locked ? (
                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      aria-label="Block actions"
                      className="extend-touch-target size-9 rounded-full text-muted-foreground md:size-6"
                      size="icon-xs"
                      type="button"
                      variant="ghost"
                    >
                      <MoreHorizontalIcon className="size-3.5" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent align="end" className="w-40 p-1">
                    <button
                      aria-label="Remove block"
                      className="extend-touch-target flex min-h-9 w-full items-center gap-2 rounded-sm px-2 py-1.5 text-xs text-destructive transition-colors hover:bg-accent md:min-h-0"
                      type="button"
                      onClick={() =>
                        editor.update((tx) => nodesRemove(tx, { at: element }))
                      }
                    >
                      <Trash2Icon className="size-3.5" />
                      Remove block
                    </button>
                  </PopoverContent>
                </Popover>
              ) : null}
            </div>
          </div>
          {spec?.subtitle && !inDiffView ? (
            <div className={cn('text-xs text-pretty', headerMetaTextClass)}>
              {spec.subtitle}
            </div>
          ) : null}
          {diffTone && diffLabel ? (
            <div
              className="mt-1 flex flex-wrap items-center gap-1.5"
              data-slot="live-block-diff-status"
            >
              <span
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] leading-4 font-medium',
                  diffTone.badge
                )}
                data-slot="live-block-diff-badge"
              >
                <span
                  aria-hidden="true"
                  className={cn('size-1.5 shrink-0 rounded-full', diffTone.dot)}
                  data-slot="live-block-diff-dot"
                />
                {diffLabel}
              </span>
              {diffChangeSummary ? (
                <span
                  className="inline-flex max-w-full items-center rounded-md border border-border/75 bg-background/85 px-1.5 py-0.5 text-[11px] leading-4 font-medium break-words text-foreground"
                  data-slot="live-block-diff-summary"
                  title={diffChangeSummary}
                >
                  {diffChangeSummary}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
        <div className="p-3 sm:p-4">
          {spec ? (
            <LiveBlockRuntimeContext.Provider value={runtime}>
              <JSONUIProvider
                key={store.key}
                functions={LIVE_BLOCK_COMPUTED_FUNCTIONS}
                handlers={handlers}
                navigate={ignoreNavigation}
                registry={liveBlockRegistry}
                store={store}
              >
                <Renderer registry={liveBlockRegistry} spec={spec} />
              </JSONUIProvider>
            </LiveBlockRuntimeContext.Provider>
          ) : (
            <p className="text-xs text-muted-foreground">
              This block’s spec did not validate, so nothing renders.
            </p>
          )}
        </div>
      </div>
      {props.children}
    </EditorElement>
  );
}

/** React descriptor for `liveBlock`, rendered by `LiveBlockElement`. */
export const LiveBlockPlugin = withReactExtensions(BaseLiveBlockPlugin, () => [
  nodeView({
    component: LiveBlockElement,
    hydrate: 'eager',
    type: BaseLiveBlockPlugin.key,
  }),
]);

export const LiveBlockKit = [LiveBlockPlugin];
