import type { HistoryEntryView, Selection, Step } from '../core/types';
import {
  getLiveHistoryConfig,
  type LinearEntry,
  type LinearRecorder,
} from './runtime';
import type { HistoryJSON } from './snapshot-types';

const isObj = (v: unknown): v is Record<string, unknown> =>
  Boolean(v && typeof v === 'object');
const EMPTY_FX: ReadonlyArray<{ readonly label: string }> = [];

/** Prunes history stack prefix entries referencing ink-copies absent after restore. */
export function pruneOrphanedInkEntries<T>(
  stack: T[],
  baseCopies: readonly string[],
  getSteps: (entry: T) => readonly Step[]
): void {
  const copies = new Set(baseCopies);
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const steps = getSteps(stack[i]);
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

/** Serializes a linear history recorder's undo/redo stacks into version-9 HistoryJSON. */
export function serializeLinearRecorder({
  host,
  instance,
}: LinearRecorder): HistoryJSON {
  const inv = host.steps.invertSteps;
  const ser = (st: readonly LinearEntry[], invert: boolean) =>
    st.map(({ effects, selectionAfter, selectionBefore, steps, view }) => {
      const { id: _id, ...meta } = view;
      return {
        ...meta,
        effects: effects.length
          ? effects.map(({ label }) => ({ label }))
          : EMPTY_FX,
        selectionAfter,
        selectionBefore,
        steps: invert ? inv(steps) : steps,
      };
    });
  return {
    redos: ser(instance.state.redoStack, false),
    schema: {},
    undos: ser(instance.state.undoStack, true),
    version: 9,
  };
}

/** Restores a serialized HistorySnapshot into a linear history recorder, pruning orphaned ink marks. */
export function restoreLinearRecorder(
  {
    effects,
    host,
    instance,
    listeners,
    markSeparate,
    nextId,
    options,
  }: LinearRecorder,
  snapshot: unknown
): boolean {
  if (
    !isObj(snapshot) ||
    !Array.isArray(snapshot.undos) ||
    !Array.isArray(snapshot.redos)
  ) {
    return false;
  }
  const { redoStack, undoStack } = instance.state;
  const inv = host.steps.invertSteps;
  const limit = Math.max(
    0,
    Math.floor(
      getLiveHistoryConfig(host.getEditor?.() as object, options)?.maxDepth ??
        options.maxDepth ??
        100
    )
  );
  const baseCopies = Object.keys(host.getValue().records?.['ink-copies'] ?? {});
  let fallbackId = 0;

  effects.length = 0;
  undoStack.length = 0;
  redoStack.length = 0;
  for (const [st, isUndo, raw] of [
    [undoStack, true, snapshot.undos],
    [redoStack, false, snapshot.redos],
  ] as const) {
    if (limit > 0) {
      for (const item of raw.slice(-limit)) {
        const r = isObj(item) ? item : {};
        const rawSteps = Array.isArray(r.steps)
          ? (r.steps as Step[]).slice()
          : [];
        st.push({
          effects: [],
          selectionAfter: (r.selectionAfter as Selection | null) ?? null,
          selectionBefore: (r.selectionBefore as Selection | null) ?? null,
          steps: isUndo ? inv(rawSteps) : rawSteps,
          view: {
            effects: EMPTY_FX,
            id: nextId ? nextId() : (fallbackId += 1),
            ...(typeof r.origin === 'string' && { origin: r.origin }),
            timestamp: typeof r.timestamp === 'number' ? r.timestamp : 0,
            ...(typeof r.userId === 'string' && { userId: r.userId }),
          } as HistoryEntryView,
        });
      }
    }
    pruneOrphanedInkEntries(st, baseCopies, (e) =>
      isUndo ? inv(e.steps) : e.steps
    );
  }
  markSeparate?.();
  for (const fn of listeners) {
    try {
      fn();
    } catch (error) {
      host.reportError?.(error);
    }
  }
  return true;
}
