'use client';

import {
  getByPath,
  parseSpecStreamLine,
  type StateModel,
  type StateStore,
} from '@json-render/core';
import type { SetState } from '@json-render/react';
import type { Editor, Json } from 'platejs';
import { recordGet, recordPatch, recordSet as setRecordValue } from 'platejs';
import {
  buildExplainerWorkbookSnapshot,
  type ExplainerWhatIfCellOverride,
  evaluateExplainerWhatIfWorkbook,
  formatStepValue,
  type LiveBlockExplainerBinding,
  mergeLiveBlockState,
  normalizeLiveBlockRecordValue,
  type ResolveExplainerBindingsResult,
  resolveExplainerRecordBindings,
  sanitizeStatePath,
} from 'platejs/labs/explainer';
import * as React from 'react';

import {
  applySafeLiveBlockSpecPatches,
  createLiveBlockSpecStream,
  liveBlockDocStateSet,
  liveBlockSessionStateSet,
  type LiveBlockSpec,
  type SanitizeLiveBlockOptions,
} from './live-block-schema';
import { formatCell, isSameJson } from './live-block-shared';
import {
  type DocumentWorkbook,
  readDocumentWorkbook,
  writeLedgerTableCell,
} from './records-workbook';

/** Typing into the same field within this window stays one undo step. */
const TEXT_MERGE_MS = 500;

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
    key: string;
    notify: () => void;
    /** Show a bound value while dragging, without touching the document or history. */
    previewBound: (statePath: string, value: unknown, step?: number) => void;
    resetWhatIf: () => void;
    setState: SetState;
    setText: (path: string, value: unknown) => void;
  }>;

export type LiveBlockPatch = Readonly<{
  op: 'replace';
  path: string;
  value: unknown;
}>;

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
 * flattened JSON Pointer keys on the block's Plate record in one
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

    const workbook = readDocumentWorkbook(editor, authoredMode);

    if (
      boundCache &&
      boundCache.workbook === workbook &&
      boundCache.whatIf === whatIf
    ) {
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

    if (target && !target.isFormula && canCommitCells && !editor.readOnly) {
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

    if (mode === 'local' || editor.readOnly) {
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

    const result = editor.updateResult(
      (tx) => {
        const existing = recordGet(tx, recordSet, blockId);
        const recordVersion =
          typeof existing?.$v === 'number' && Number.isFinite(existing.$v)
            ? existing.$v
            : 1;
        const jsonChanges = changes as Readonly<Record<string, Json>>;
        if (!existing || recordVersion !== stateVersion) {
          setRecordValue(tx, recordSet, blockId, {
            $v: stateVersion,
            ...jsonChanges,
          });
        } else {
          const patch: Record<string, Json | null> = { ...jsonChanges };
          for (const key of unset) patch[key] = null;
          recordPatch(tx, recordSet, blockId, patch);
        }
      },
      { merge: mergeText }
    );
    if (result.status === 'committed') notify();
  };

  return {
    commitBound,
    get: (path) => getByPath(getSnapshot(), path),
    getServerSnapshot: getSnapshot,
    getSnapshot,
    hasWhatIfOverrides: () =>
      Object.keys(whatIf).some((path) => !previewing.has(path)),
    isBound: (path) => boundPaths.has(path),
    key: `${blockId}:${mode}:${scope}:${stateVersion}:${authoredMode}:${JSON.stringify(baseState ?? null)}:${JSON.stringify(bindings)}`,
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

export const createLiveBlockSurfaceStore = (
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

  const store: LiveBlockStore = {
    commitBound: (path, value) => emitUpdates({ [path]: value }),
    get: (path) => getByPath(state, path),
    getServerSnapshot: () => state,
    getSnapshot: () => state,
    hasWhatIfOverrides: () => false,
    isBound: () => false,
    key: 'surface',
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

export const LiveBlockRuntimeContext = React.createContext<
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
