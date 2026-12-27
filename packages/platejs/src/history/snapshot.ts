import { cloneValue, isSafeObjectKey } from '../core/clone';
import type { Editor } from '../core/editor-types';
import { isObj, isString } from '../core/plugin-utils';
import { HistoryReplayPort, type HistoryReplayPortApi } from '../core/ports';
import {
  isDenseArrayOf,
  isNonNegativeSafeInt,
  isPlainRecord,
  isSafeNonEmptyKey,
  isSafeStructuredValue,
  isValidSelectionValue,
  isValidStep,
} from '../core/step-validate';
import type { Commit, Step } from '../core/types';
import {
  allocEntryId,
  entryMeta,
  type ExtendedHistoryPort,
  getEffectKey,
  HISTORY_STATE_BY_PORT,
  type HistoryEntry,
  type HistoryJSON,
  type HistoryReplayOutcomeEvent,
  type HistorySnapshot,
  type HistoryState,
  historyRestoreRef,
  isHistoryMetaSkipped,
  isPlainObj,
  NOOP_EFFECT,
  type RecordedEffect,
} from './types';

const isHistoryRecord = (v: unknown): v is Record<string, unknown> =>
  isPlainObj(v) && Object.keys(v).every(isSafeObjectKey);

/** Prunes history stack prefix entries referencing ink-copies absent after restore. */
function pruneOrphanedInkEntries(
  stack: HistoryEntry[],
  baseCopies: readonly string[]
): void {
  const copies = new Set(baseCopies);
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const { steps } = stack[i];
    for (const s of steps) {
      if (s.kind === 'recordOp' && s.collection === 'ink-copies') {
        if (s.next === undefined) copies.delete(s.id);
        else copies.add(s.id);
      }
    }
    if (
      steps.some((s) => {
        const c =
          s.kind === 'recordOp' && s.collection === 'ink-marks'
            ? (s.next as { copies?: unknown } | null)?.copies
            : null;
        return (
          typeof c === 'string' &&
          c.split(' ').some((cid) => cid && !copies.has(cid))
        );
      })
    ) {
      stack.splice(0, i + 1);
      break;
    }
  }
}

const serializeStack = (stack: readonly HistoryEntry[]): unknown[] =>
  stack.map((e) => ({
    effects: e.effects.map((eff) => {
      const key = getEffectKey(eff.type);
      const t = isString(eff.type)
        ? eff.type
        : key !== undefined
          ? { key }
          : undefined;
      return {
        label: eff.label,
        ...(t !== undefined ? { type: t } : {}),
        ...(eff.value !== undefined ? { value: cloneValue(eff.value) } : {}),
      };
    }),
    ...entryMeta(e),
    ...(e.rebased !== undefined ? { rebased: e.rebased } : {}),
    selectionAfter: cloneValue(e.selectionAfter ?? null),
    selectionBefore: cloneValue(e.selectionBefore ?? null),
    steps: cloneValue(e.steps),
  }));

const makeHistoryJSON = (st?: HistoryState): HistoryJSON => ({
  redos: serializeStack(st?.redoStack ?? []),
  schema: {},
  undos: serializeStack(st?.undoStack ?? []),
  version: 9,
});

function normalizeDense<T>(
  raw: unknown,
  fn: (item: unknown) => T | null
): T[] | null {
  const out: T[] = [];
  return isDenseArrayOf(raw, (item) => {
    const n = fn(item);
    if (!n) return false;
    out.push(n);
    return true;
  })
    ? out
    : null;
}

function normalizeSerializedEffect(raw: unknown): RecordedEffect | null {
  if (
    !isHistoryRecord(raw) ||
    !isSafeNonEmptyKey(raw.label) ||
    (raw.undo !== undefined && raw.undo !== NOOP_EFFECT) ||
    (raw.redo !== undefined && raw.redo !== NOOP_EFFECT)
  ) {
    return null;
  }
  let type: string | { readonly key: string } | undefined;
  const { type: rawType } = raw;
  if (rawType !== undefined) {
    if (isSafeNonEmptyKey(rawType)) type = rawType;
    else if (
      isPlainRecord(rawType) &&
      isSafeStructuredValue(rawType) &&
      isSafeNonEmptyKey(rawType.key)
    ) {
      type = { key: rawType.key };
    } else return null;
  }
  if (raw.value !== undefined && !isSafeStructuredValue(raw.value)) return null;
  return {
    label: raw.label,
    redo: NOOP_EFFECT,
    ...(type !== undefined ? { type } : {}),
    undo: NOOP_EFFECT,
    ...(raw.value !== undefined ? { value: cloneValue(raw.value) } : {}),
  };
}

function normalizeHistoryEntry(raw: unknown): HistoryEntry | null {
  if (
    !isHistoryRecord(raw) ||
    !isDenseArrayOf(raw.steps, isValidStep) ||
    (raw.timestamp !== undefined &&
      (typeof raw.timestamp !== 'number' || !Number.isFinite(raw.timestamp))) ||
    !isValidSelectionValue(raw.selectionBefore) ||
    !isValidSelectionValue(raw.selectionAfter) ||
    (raw.origin !== undefined && !isString(raw.origin)) ||
    (raw.userId !== undefined && !isString(raw.userId)) ||
    (raw.rebased !== undefined && typeof raw.rebased !== 'boolean')
  ) {
    return null;
  }
  const effects =
    raw.effects === undefined
      ? []
      : normalizeDense(raw.effects, normalizeSerializedEffect);
  if (!effects) return null;
  return {
    effects,
    id: allocEntryId(),
    ...entryMeta({
      origin: raw.origin,
      timestamp: raw.timestamp ?? 0,
      userId: raw.userId,
    }),
    ...(raw.rebased !== undefined ? { rebased: raw.rebased } : {}),
    selectionAfter: cloneValue(raw.selectionAfter ?? null),
    selectionBefore: cloneValue(raw.selectionBefore ?? null),
    steps: cloneValue(raw.steps as Step[]),
  };
}

const historyErrors = {
  entry: 'encountered malformed history entry',
  payload: 'requires a history JSON object',
  revision: 'requires a non-negative integer revision',
  schema: 'requires a plain schema object',
  stacks: 'requires "undos" and "redos" arrays',
  version: 'requires version 9',
};

function parseHistoryPayload(raw: unknown, limit?: number) {
  if (!isHistoryRecord(raw)) return 'payload' as const;
  if (raw.version !== 9 && (limit === undefined || raw.version !== undefined)) {
    return 'version' as const;
  }
  if (
    raw.schema !== undefined &&
    (!isPlainRecord(raw.schema) || !isSafeStructuredValue(raw.schema))
  ) {
    return 'schema' as const;
  }
  if (!Array.isArray(raw.undos) || !Array.isArray(raw.redos)) {
    return 'stacks' as const;
  }
  if (raw.revision !== undefined && !isNonNegativeSafeInt(raw.revision)) {
    return 'revision' as const;
  }
  const parseStack = (items: readonly unknown[]) =>
    normalizeDense(
      limit === undefined ? items : limit <= 0 ? [] : items.slice(-limit),
      normalizeHistoryEntry
    );
  const undos = parseStack(raw.undos);
  const redos = parseStack(raw.redos);
  return !undos || !redos
    ? ('entry' as const)
    : {
        redos,
        revision: raw.revision ?? 0,
        schema: cloneValue(raw.schema ?? {}),
        undos,
      };
}

function restoreHistoryIntoState(st: HistoryState, snapshot: unknown): boolean {
  const parsed = parseHistoryPayload(snapshot, Math.max(0, st.maxDepth));
  if (isString(parsed)) return false;
  st.undoStack.length = 0;
  st.redoStack.length = 0;
  st.pendingEffects.length = 0;
  st.undoStack.push(...parsed.undos);
  const topUndo = st.undoStack.at(-1);
  if (topUndo && topUndo.rebased === undefined) topUndo.rebased = true;
  st.redoStack.push(...parsed.redos);
  return true;
}

const getEditorHistoryPort = (
  editor: unknown
): ExtendedHistoryPort | undefined =>
  isObj(editor)
    ? (
        editor as {
          readonly getPort?: (
            token: typeof HistoryReplayPort
          ) => ExtendedHistoryPort | undefined;
        }
      ).getPort?.(HistoryReplayPort)
    : undefined;

/** Runtime history interface extending the replay port with stack inspection and listeners. */
export type History = HistoryReplayPortApi & {
  readonly redos?: readonly HistoryEntry[];
  readonly subscribeReplayOutcome?: (
    listener: (event: HistoryReplayOutcomeEvent) => void
  ) => () => void;
  readonly undos?: readonly HistoryEntry[];
};

function restoreHistoryPortState(st: HistoryState, snapshot: unknown): boolean {
  if (st.canMutate && !st.canMutate()) return false;
  if (!restoreHistoryIntoState(st, snapshot)) return false;
  if (st.host) {
    const baseCopies = Object.keys(
      st.host.getValue().records?.['ink-copies'] ?? {}
    );
    for (const stack of [st.undoStack, st.redoStack]) {
      pruneOrphanedInkEntries(stack, baseCopies);
    }
    st.clearDeferred?.();
    st.provisionalEntries.clear();
    st.onRestore?.(st.host);
  }
  return true;
}

/** Helper namespace for serializing and restoring editor history snapshots. */
export const History =
  /*#__PURE__*/
  Object.freeze({
    fromJSON(
      _editor: unknown,
      json: unknown,
      _options?: Readonly<Record<string, unknown>>
    ): HistorySnapshot {
      historyRestoreRef.fn = restoreHistoryPortState;
      const parsed = parseHistoryPayload(json);
      if (isString(parsed)) {
        throw new TypeError(`History.fromJSON ${historyErrors[parsed]}`);
      }
      return parsed;
    },
    isHistory(value: unknown): value is HistorySnapshot {
      return (
        isPlainRecord(value) &&
        Array.isArray(value.undos) &&
        Array.isArray(value.redos)
      );
    },
    restore(editor: unknown, snapshot: HistorySnapshot): boolean {
      historyRestoreRef.fn = restoreHistoryPortState;
      const port = getEditorHistoryPort(editor);
      if (port?.restore) return port.restore(snapshot);
      const st = port ? HISTORY_STATE_BY_PORT.get(port) : undefined;
      return Boolean(st && restoreHistoryPortState(st, snapshot));
    },
    toJSON(editor: unknown): HistoryJSON {
      historyRestoreRef.fn = restoreHistoryPortState;
      const port = getEditorHistoryPort(editor);
      if (port?.hasActiveProjection?.()) return makeHistoryJSON();
      if (port?.toJSON) return port.toJSON() as HistoryJSON;
      return makeHistoryJSON(
        port ? HISTORY_STATE_BY_PORT.get(port) : undefined
      );
    },
  });

export function restoreEditorHistorySnapshot(
  editor: unknown,
  snapshot: HistorySnapshot,
  preserveActiveBatch = false
): boolean {
  if (!preserveActiveBatch || !snapshot.undos.length) {
    return History.restore(editor, snapshot);
  }
  const last = snapshot.undos.at(-1);
  if (!isObj(last) || 'rebased' in last) {
    return History.restore(editor, snapshot);
  }
  return History.restore(editor, {
    ...snapshot,
    undos: [...snapshot.undos.slice(0, -1), { ...last, rebased: false }],
  });
}

interface HistoryLike {
  readonly canRedo?: () => boolean;
  readonly canUndo?: () => boolean;
  readonly clear?: () => void;
  readonly redo?: () => boolean | { readonly status?: string };
  readonly undo?: () => boolean | { readonly status?: string };
}

export const isAttachableEditor = (value: unknown): value is Editor =>
  isObj(value) && typeof value.subscribeCommit === 'function';

export function toHistoryPort(
  target: Editor | HistoryReplayPortApi | Record<string, unknown>
): HistoryReplayPortApi {
  const t = target as HistoryReplayPortApi & {
    readonly getPort?: (
      token: typeof HistoryReplayPort
    ) => HistoryLike | undefined;
    readonly history?: HistoryLike;
  };
  if (typeof t?.undo === 'function' && typeof t.redo === 'function') return t;
  const hist = t?.getPort?.(HistoryReplayPort) ?? t?.history;
  const run = (dir: 'redo' | 'undo') => () => {
    const r = hist?.[dir]?.();
    return typeof r === 'boolean'
      ? r
      : r?.status === 'applied' || r?.status === 'pending';
  };
  return {
    canRedo: () => Boolean(hist?.canRedo?.()),
    canUndo: () => Boolean(hist?.canUndo?.()),
    clear: () => hist?.clear?.(),
    redo: run('redo'),
    undo: run('undo'),
  };
}

const SKIP_COMMIT_ORIGINS =
  /*#__PURE__*/
  new Set<string>([
    'editor:init',
    'history:redo',
    'history:undo',
    'session:swap',
    'sync:hydrate',
    'sync:remote',
  ]);

export function isRecordableEditorCommit({
  docChanged,
  meta,
  steps,
}: Commit): boolean {
  if (
    !docChanged ||
    (typeof meta?.origin === 'string' && SKIP_COMMIT_ORIGINS.has(meta.origin))
  ) {
    return false;
  }
  return (
    !isHistoryMetaSkipped(meta) && steps.some((s) => s.kind !== 'setSelection')
  );
}
