import type { StateStore } from '../core/facets';
import { LIVE_PLUGIN_STORES } from '../core/plugin-core';
import {
  type AuthoredPolicyPortApi,
  type CapabilitySlot,
  createPortToken,
  type HistoryReplayPortApi,
  type SessionHost,
} from '../core/ports';
import type { HistoryEntryView, Selection, Step } from '../core/types';

/** Live history store configuration shared by linear and collaborative history plugins. */
export interface HistoryConfig {
  readonly ignoredOrigins?: readonly string[] | null;
  readonly maxDepth: number;
  readonly newBatchDelay: number;
  readonly trackedOrigins?: readonly string[] | null;
}

/** Live config store bound per editor by `HistoryPlugin` / `CollabHistoryPlugin`. */
const liveHistoryConfig =
  /*#__PURE__*/
  new WeakMap<object, StateStore<HistoryConfig>>();

export const getLiveHistoryConfig = (
  editor: object | undefined,
  options?: HistoryOptions
): Partial<HistoryConfig> | undefined =>
  (editor
    ? (liveHistoryConfig.get(editor)?.get() ??
      (
        LIVE_PLUGIN_STORES.get(editor)?.get('history') as
          | StateStore<HistoryConfig>
          | undefined
      )?.get())
    : undefined) ?? options?.initialState;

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
  replayGuard?: ReturnType<
    NonNullable<AuthoredPolicyPortApi['captureReplayGuard']>
  >;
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
  readonly effects: LinearEffect[];
  readonly host: SessionHost;
  readonly instance: {
    readonly api: HistoryReplayPortApi;
    readonly state: {
      readonly redoStack: LinearEntry[];
      readonly undoStack: LinearEntry[];
    };
  };
  readonly listeners: Set<() => void>;
  readonly markSeparate?: () => void;
  readonly nextId?: () => number;
  readonly options: HistoryOptions;
}

export const linearRecorders =
  /*#__PURE__*/
  new WeakMap<HistoryReplayPortApi, LinearRecorder>();
