import {
  applyDatabaseAutofillResult,
  type DatabaseAutofillAdapter,
  type DatabaseAutofillInput,
  formatDatabaseAutofillPrompt,
} from './databaseCalc';
import type {
  AddOption,
  DatabaseRowValues,
  DatabaseSnapshot,
  ValueProperty,
} from './databaseTypes';

const DEFAULT_DEBOUNCE_MS = 1200;
const DEFAULT_MAX_BURST_RERUNS = 2;
const MAX_AUTO_UPDATE_BATCH_ROWS = 30;
const EMPTY_RUNNING: Readonly<Record<string, readonly string[]>> =
  Object.freeze({});

/** Additional options and queue-head revalidation passed to `DatabaseAutoUpdateOptions.commit`. */
export type DatabaseAutoUpdateCommitAdditions = {
  options: AddOption[];
  revalidate?: () => {
    options: AddOption[];
    rows: DatabaseRowValues[];
  } | null;
  source: 'autofill';
};

/** Configuration for `createDatabaseAutoUpdateController`. */
export type DatabaseAutoUpdateOptions = {
  adapter: DatabaseAutofillAdapter;
  commit: (
    databaseId: string,
    rows: DatabaseRowValues[],
    additions: DatabaseAutoUpdateCommitAdditions
  ) => boolean | Promise<boolean>;
  getSnapshot: (databaseId: string) => DatabaseSnapshot | null;
  debounceMs?: number;
  getModel?: () => string | undefined;
  isOnline?: () => boolean;
  maxBurstReruns?: number;
  onError?: (
    error: unknown,
    context: { databaseId: string; propertyId: string }
  ) => void;
  prepareRows?: (
    databaseId: string,
    rowIds: readonly string[]
  ) => Promise<void>;
};

/** Debounced, loop-guarded auto-update controller for `DatabasePropertyAI.autoUpdate` columns. */
export type DatabaseAutoUpdateController = {
  cancel: (databaseId: string, propertyId?: string) => void;
  dispose: () => void;
  getRunning: (
    databaseId: string
  ) => Readonly<Record<string, readonly string[]>>;
  isRunning: (
    databaseId: string,
    propertyId: string,
    rowId?: string
  ) => boolean;
  schedulePageEdit: (databaseId: string, rowId: string) => void;
  scheduleRowEdits: (
    databaseId: string,
    rows: readonly DatabaseRowValues[],
    options?: { source?: 'autofill' | 'user' }
  ) => void;
  subscribe: (listener: () => void) => () => void;
};

type LaneState = {
  burstCount: number;
  databaseId: string;
  inFlight: {
    controller: AbortController;
    rowIds: readonly string[];
  } | null;
  pendingRowIds: Set<string>;
  propertyId: string;
  timer: ReturnType<typeof setTimeout> | null;
};

const laneKey = (databaseId: string, propertyId: string) =>
  `${databaseId}\u0000${propertyId}`;

const isAutoUpdateProperty = (
  property: DatabaseSnapshot['properties'][number]
): property is ValueProperty =>
  property.type !== 'title' && Boolean(property.ai?.autoUpdate);

/**
 * Coordinates debounced AI autofill runs when row fields or row page bodies
 * change, suppressing self-writes and capping in-flight trailing reruns so
 * auto-update columns can never loop.
 */
export function createDatabaseAutoUpdateController(
  options: DatabaseAutoUpdateOptions
): DatabaseAutoUpdateController {
  const debounceMs = Math.max(0, options.debounceMs ?? DEFAULT_DEBOUNCE_MS);
  const maxBurstReruns = Math.max(
    0,
    options.maxBurstReruns ?? DEFAULT_MAX_BURST_RERUNS
  );
  const lanes = new Map<string, LaneState>();
  const runningCache = new Map<
    string,
    Readonly<Record<string, readonly string[]>>
  >();
  const listeners = new Set<() => void>();
  let disposed = false;

  const rebuildRunningCache = (databaseId: string) => {
    const next: Record<string, readonly string[]> = {};
    let hasAny = false;

    for (const lane of lanes.values()) {
      if (lane.databaseId !== databaseId || !lane.inFlight) continue;
      next[lane.propertyId] = lane.inFlight.rowIds;
      hasAny = true;
    }

    if (hasAny) {
      runningCache.set(databaseId, Object.freeze(next));
    } else {
      runningCache.delete(databaseId);
    }
  };

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const getOrCreateLane = (databaseId: string, propertyId: string) => {
    const key = laneKey(databaseId, propertyId);
    let lane = lanes.get(key);

    if (!lane) {
      lane = {
        burstCount: 0,
        databaseId,
        inFlight: null,
        pendingRowIds: new Set(),
        propertyId,
        timer: null,
      };
      lanes.set(key, lane);
    }

    return lane;
  };

  const armTimer = (lane: LaneState) => {
    if (disposed || lane.pendingRowIds.size === 0) return;
    if (lane.timer !== null) clearTimeout(lane.timer);

    lane.timer = setTimeout(() => {
      lane.timer = null;
      void flushLane(lane);
    }, debounceMs);
  };

  const enqueue = (
    databaseId: string,
    propertyId: string,
    rowIds: readonly string[]
  ) => {
    if (disposed || rowIds.length === 0) return;

    const lane = getOrCreateLane(databaseId, propertyId);

    for (const rowId of rowIds) {
      if (rowId) lane.pendingRowIds.add(rowId);
    }

    if (!lane.inFlight) {
      armTimer(lane);
    }
  };

  const cleanupIdleLane = (lane: LaneState) => {
    if (
      lane.timer === null &&
      lane.inFlight === null &&
      lane.pendingRowIds.size === 0
    ) {
      lanes.delete(laneKey(lane.databaseId, lane.propertyId));
    }
  };

  const flushLane = async (lane: LaneState) => {
    if (disposed || lane.inFlight || lane.pendingRowIds.size === 0) return;
    if (options.isOnline && !options.isOnline()) {
      lane.pendingRowIds.clear();
      lane.burstCount = 0;
      cleanupIdleLane(lane);

      return;
    }

    const initialSnapshot = options.getSnapshot(lane.databaseId);

    if (!initialSnapshot || initialSnapshot.role === 'reader') {
      lane.pendingRowIds.clear();
      lane.burstCount = 0;
      cleanupIdleLane(lane);

      return;
    }

    const initialProperty = initialSnapshot.properties.find(
      (candidate): candidate is ValueProperty =>
        candidate.type !== 'title' && candidate.id === lane.propertyId
    );

    if (!initialProperty?.ai?.autoUpdate) {
      lane.pendingRowIds.clear();
      lane.burstCount = 0;
      cleanupIdleLane(lane);

      return;
    }

    const existingRows = new Set(initialSnapshot.rows.map((row) => row.id));
    const batchRowIds: string[] = [];

    for (const rowId of lane.pendingRowIds) {
      if (!existingRows.has(rowId)) continue;
      batchRowIds.push(rowId);
      if (batchRowIds.length >= MAX_AUTO_UPDATE_BATCH_ROWS) break;
    }
    for (const rowId of batchRowIds) lane.pendingRowIds.delete(rowId);
    for (const rowId of [...lane.pendingRowIds]) {
      if (!existingRows.has(rowId)) lane.pendingRowIds.delete(rowId);
    }

    if (batchRowIds.length === 0) {
      lane.burstCount = 0;
      cleanupIdleLane(lane);

      return;
    }

    const controller = new AbortController();

    lane.inFlight = { controller, rowIds: Object.freeze(batchRowIds) };
    rebuildRunningCache(lane.databaseId);
    notify();

    try {
      if (options.prepareRows) {
        await options.prepareRows(lane.databaseId, batchRowIds);
      }
      if (disposed || controller.signal.aborted) return;

      const beforeSnapshot = options.getSnapshot(lane.databaseId);

      if (!beforeSnapshot || beforeSnapshot.role === 'reader') return;

      const beforeProperty = beforeSnapshot.properties.find(
        (candidate): candidate is ValueProperty =>
          candidate.type !== 'title' && candidate.id === lane.propertyId
      );

      if (!beforeProperty?.ai?.autoUpdate) return;

      const activeRowIds = batchRowIds.filter((rowId) =>
        beforeSnapshot.rows.some((row) => row.id === rowId)
      );

      if (activeRowIds.length === 0) return;

      const prompt = formatDatabaseAutofillPrompt(beforeProperty.ai);
      const model = options.getModel?.()?.trim() || undefined;
      const input: DatabaseAutofillInput = {
        action: beforeProperty.ai.action,
        database: beforeSnapshot,
        propertyId: beforeProperty.id,
        rowIds: activeRowIds,
        signal: controller.signal,
        ...(model ? { model } : {}),
        ...(prompt ? { prompt } : {}),
        ...(beforeProperty.ai.targetLanguage
          ? { targetLanguage: beforeProperty.ai.targetLanguage }
          : {}),
      };

      const result = await options.adapter.run(input);

      if (disposed || controller.signal.aborted) return;

      const revalidate = () => {
        if (disposed || controller.signal.aborted) return null;

        const currentSnapshot = options.getSnapshot(lane.databaseId);

        if (!currentSnapshot || currentSnapshot.role === 'reader') return null;

        const currentProperty = currentSnapshot.properties.find(
          (candidate): candidate is ValueProperty =>
            candidate.type !== 'title' && candidate.id === lane.propertyId
        );

        if (!currentProperty?.ai?.autoUpdate) return null;

        const fresh = applyDatabaseAutofillResult(
          currentSnapshot,
          input,
          result
        );

        return fresh.rows.length > 0
          ? { options: fresh.options, rows: fresh.rows }
          : null;
      };

      const applied = revalidate();

      if (applied) {
        await options.commit(lane.databaseId, applied.rows, {
          options: applied.options,
          revalidate,
          source: 'autofill',
        });
      }
    } catch (error) {
      if (!controller.signal.aborted && !disposed) {
        options.onError?.(error, {
          databaseId: lane.databaseId,
          propertyId: lane.propertyId,
        });
      }
    } finally {
      lane.inFlight = null;
      rebuildRunningCache(lane.databaseId);
      notify();

      if (!disposed && lane.pendingRowIds.size > 0) {
        if (lane.burstCount < maxBurstReruns) {
          lane.burstCount += 1;
          armTimer(lane);
        } else {
          lane.pendingRowIds.clear();
          lane.burstCount = 0;
        }
      } else {
        lane.burstCount = 0;
      }

      cleanupIdleLane(lane);
    }
  };

  return {
    cancel: (databaseId, propertyId) => {
      let changed = false;

      for (const [key, lane] of lanes) {
        if (lane.databaseId !== databaseId) continue;
        if (propertyId !== undefined && lane.propertyId !== propertyId) {
          continue;
        }
        if (lane.timer !== null) {
          clearTimeout(lane.timer);
          lane.timer = null;
        }
        lane.pendingRowIds.clear();
        lane.burstCount = 0;
        if (lane.inFlight) {
          lane.inFlight.controller.abort();
          lane.inFlight = null;
          changed = true;
        }
        lanes.delete(key);
      }

      if (changed) {
        rebuildRunningCache(databaseId);
        notify();
      }
    },
    dispose: () => {
      disposed = true;
      for (const lane of lanes.values()) {
        if (lane.timer !== null) clearTimeout(lane.timer);
        lane.inFlight?.controller.abort();
      }
      lanes.clear();
      runningCache.clear();
      listeners.clear();
    },
    getRunning: (databaseId) => runningCache.get(databaseId) ?? EMPTY_RUNNING,
    isRunning: (databaseId, propertyId, rowId) => {
      const rows = runningCache.get(databaseId)?.[propertyId];

      if (!rows) return false;

      return rowId === undefined || rows.includes(rowId);
    },
    schedulePageEdit: (databaseId, rowId) => {
      if (disposed || !rowId) return;

      const snapshot = options.getSnapshot(databaseId);

      if (!snapshot || snapshot.role === 'reader') return;
      if (!snapshot.rows.some((row) => row.id === rowId)) return;

      for (const prop of snapshot.properties) {
        if (!isAutoUpdateProperty(prop)) continue;
        enqueue(databaseId, prop.id, [rowId]);
      }
    },
    scheduleRowEdits: (databaseId, rows, scheduleOptions) => {
      if (
        disposed ||
        scheduleOptions?.source === 'autofill' ||
        rows.length === 0
      ) {
        return;
      }

      const snapshot = options.getSnapshot(databaseId);

      if (!snapshot || snapshot.role === 'reader') return;

      for (const prop of snapshot.properties) {
        if (!isAutoUpdateProperty(prop)) continue;

        const dirtyRowIds: string[] = [];

        for (const row of rows) {
          const titleEdited = row.title !== undefined;
          const otherCellEdited = Boolean(
            row.cells && Object.keys(row.cells).some((key) => key !== prop.id)
          );

          if (!titleEdited && !otherCellEdited) continue;
          dirtyRowIds.push(row.rowId);
        }

        if (dirtyRowIds.length > 0) {
          enqueue(databaseId, prop.id, dirtyRowIds);
        }
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  };
}
