import {
  type CapabilitySlot,
  createPortToken,
  type HistoryEntryView,
  type HistoryReplayPortApi,
  type Selection,
  type StateStore,
  type Step,
} from '../core';

/** Live history store configuration shared by linear and collaborative history plugins. */
export interface HistoryConfig {
  readonly ignoredOrigins?: readonly string[] | null;
  readonly maxDepth: number;
  readonly newBatchDelay: number;
  readonly trackedOrigins?: readonly string[] | null;
}

/** Live config store bound per editor by `HistoryPlugin` / `CollabHistoryPlugin`. */
export const liveHistoryConfig =
  /*#__PURE__*/
  new WeakMap<object, StateStore<HistoryConfig>>();

/** Controls retention and the time window for grouping adjacent edits. */
export interface HistoryOptions {
  readonly enabled?: boolean;
  readonly initialState?: Partial<HistoryConfig>;
  readonly maxDepth?: number;
  readonly mergeWindowMs?: number;
}

/** Session slot shared by linear and collaborative undo. */
export const HISTORY_CAPABILITY_ID =
  /*#__PURE__*/
  Symbol.for('platejs.vnext.history');

export interface LinearEntry {
  effects: LinearEffect[];
  view: Omit<HistoryEntryView, 'effects'>;
  selectionBefore: Selection | null;
  selectionAfter: Selection | null;
  steps: Step[];
}

export interface LinearEffect {
  readonly label: string;
  readonly undo: () => void;
  readonly redo: () => void;
}

export const HistoryRuntimePort =
  /*#__PURE__*/
  createPortToken<{
    create: (
      options: HistoryOptions
    ) => CapabilitySlot<unknown, HistoryReplayPortApi>;
  }>('HistoryRuntime');

export interface LinearRecorder {
  readonly instance: {
    readonly api: HistoryReplayPortApi;
    readonly state: {
      readonly undoStack: LinearEntry[];
      readonly redoStack: LinearEntry[];
    };
  };
  readonly host: import('../core').SessionHost;
  readonly options: HistoryOptions;
  readonly listeners: Set<() => void>;
  readonly effects: LinearEffect[];
}

export const linearRecorders =
  /*#__PURE__*/
  new WeakMap<HistoryReplayPortApi, LinearRecorder>();
