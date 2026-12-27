import type { Editor } from '../core/editor-types';
import { asObject, asString, isObj } from '../core/plugin-utils';
import type {
  AuthoredPolicyPortApi,
  HistoryReplayPortApi,
  SessionHost,
} from '../core/ports';
import type {
  HistoryEffectRegistration,
  HistoryEntryView,
  HistoryReplayExtensions,
  Selection,
  Step,
} from '../core/types';

/** Live history store configuration bound per editor by `HistoryPlugin`. */
export interface HistoryConfig {
  readonly ignoredOrigins?: readonly string[] | null;
  readonly maxDepth: number;
  readonly newBatchDelay: number;
  readonly trackedOrigins?: readonly string[] | null;
}

/** Controls retention and the time window for grouping adjacent edits. */
export interface HistoryOptions {
  readonly enabled?: boolean;
  readonly initialState?: Partial<HistoryConfig>;
  readonly maxDepth?: number;
  readonly mergeWindowMs?: number;
}

/** Versioned JSON serialization format for persisted undo and redo stacks. */
export interface HistoryJSON {
  readonly redos: readonly unknown[];
  readonly schema: Readonly<Record<string, unknown>>;
  readonly undos: readonly unknown[];
  readonly version: 9;
}

/** In-memory snapshot of undo and redo stacks at a specific revision. */
export interface HistorySnapshot {
  readonly redos: readonly unknown[];
  readonly revision: number;
  readonly schema: Readonly<Record<string, unknown>>;
  readonly undos: readonly unknown[];
}

/** Context provided when replaying a recorded editor effect during undo or redo. */
export interface EditorEffectHistoryReplayContext<T = unknown> {
  readonly direction?: 'redo' | 'undo';
  readonly editor: Editor;
  readonly firstWrite: Promise<EditorEffectHistoryReplayResult<T>> | null;
}

/** Outcome union returned by an editor effect replay handler. */
export type EditorEffectHistoryReplayResult<T = unknown> =
  | Readonly<{
      readonly cascade?: boolean;
      readonly ok?: boolean;
      readonly reason?: string;
      readonly status: 'blocked' | 'skipped';
    }>
  | Readonly<{
      readonly ok?: boolean;
      readonly status: 'applied';
      readonly value: T;
    }>;

export interface RecordedEffect {
  readonly firstWrite?: Promise<unknown>;
  readonly invert?: (v: unknown) => unknown;
  readonly label: string;
  readonly redo?: () => unknown;
  readonly registered?: boolean;
  readonly trusted?: boolean;
  readonly type?: unknown;
  readonly undo?: () => unknown;
  value?: unknown;
}

/** Event emitted after a history undo or redo replay attempt finishes. */
export interface HistoryReplayOutcomeEvent {
  readonly direction: 'redo' | 'undo';
  readonly reason?: string;
  readonly status:
    | 'applied'
    | 'blocked'
    | 'busy'
    | 'empty'
    | 'failed'
    | 'skipped';
}

export interface ReplayOutcome {
  readonly cascade?: boolean;
  readonly reason?: string;
  readonly status: 'applied' | 'blocked' | 'failed' | 'skipped';
  readonly value?: unknown;
}

export interface HistoryEntry {
  readonly effects: RecordedEffect[];
  firstWriteBlockedReason?: string;
  firstWriteSettled?: boolean;
  readonly id: number;
  readonly origin?: string;
  provisional?: boolean;
  rebased?: boolean;
  replayGuard?: ReturnType<
    NonNullable<AuthoredPolicyPortApi['captureReplayGuard']>
  >;
  selectionAfter: Selection | null;
  selectionBefore: Selection | null;
  steps: Step[];
  timestamp: number;
  readonly userId?: string;
  viewCache?: {
    readonly effectsCount: number;
    readonly timestamp: number;
    readonly view: HistoryEntryView;
  };
  readonly visible?: (editor: Editor) => boolean | 'unavailable';
}

interface FlushRegistration {
  readonly effect: unknown;
  readonly flush: () => void;
}

/** Internal session state tracking undo/redo stacks and registered effect handlers. */
export interface HistoryState {
  canMutate?: () => boolean;
  clearDeferred?: () => void;
  readonly effectHandlers: Map<unknown, HistoryEffectRegistration>;
  readonly flushHandlers: Set<FlushRegistration>;
  host?: SessionHost;
  readonly maxDepth: number;
  readonly mergeWindowMs: number;
  onRestore?: (host: SessionHost) => void;
  pendingDirection: 'redo' | 'undo' | null;
  pendingEffects: RecordedEffect[];
  readonly provisionalEntries: Set<HistoryEntry>;
  readonly redoStack: HistoryEntry[];
  readonly replayHandlers: Map<
    unknown,
    NonNullable<HistoryEffectRegistration['replay']>
  >;
  readonly undoStack: HistoryEntry[];
  writeGeneration: number;
}

export type ExtendedHistoryPort = HistoryReplayPortApi &
  HistoryReplayExtensions & {
    readonly hasActiveProjection?: () => boolean;
    readonly subscribeReplayOutcome?: (
      listener: (event: HistoryReplayOutcomeEvent) => void
    ) => () => void;
    readonly topEntry?: (dir: 'redo' | 'undo') => HistoryEntry | undefined;
  };

/** Session capability slot ID for `HistoryPlugin`. */
export const HISTORY_CAPABILITY_ID =
  /*#__PURE__*/
  Symbol.for('platejs.vnext.history');

export const HISTORY_STATE_BY_PORT =
  /*#__PURE__*/
  new WeakMap<HistoryReplayPortApi, HistoryState>();

export const NOOP_EFFECT = () => {};

let nextHistoryEntryId = 0;
export const allocEntryId = () => (nextHistoryEntryId += 1);

export const dirName = (isUndo: boolean): 'redo' | 'undo' =>
  isUndo ? 'undo' : 'redo';

export const dirOrigin = (isUndo: boolean): 'history:redo' | 'history:undo' =>
  isUndo ? 'history:undo' : 'history:redo';

export const ownProp = (
  obj: Readonly<Record<string, unknown>> | undefined,
  key: string
): unknown => (obj && Object.hasOwn(obj, key) ? obj[key] : undefined);

export const isPlainObj = (v: unknown): v is Record<string, unknown> =>
  isObj(v) && !Array.isArray(v);

export const isThenable = (v: unknown): v is Promise<unknown> =>
  v !== null &&
  (typeof v === 'object' || typeof v === 'function') &&
  typeof (v as { then?: unknown }).then === 'function';

export const getEffectKey = (effect: unknown): string | undefined =>
  asString(effect) ?? asString(asObject(effect)?.key);

export const propKeys = (step: { prev: object; next: object }) =>
  new Set([...Object.keys(step.prev), ...Object.keys(step.next)]);

export const entryMeta = ({
  origin,
  timestamp,
  userId,
}: Pick<HistoryEntry, 'origin' | 'timestamp' | 'userId'>) => ({
  ...(origin !== undefined ? { origin } : {}),
  timestamp,
  ...(userId !== undefined ? { userId } : {}),
});

export const hasEntryContent = (e: HistoryEntry): boolean =>
  e.steps.length > 0 || e.effects.length > 0;

export const isNonNegFinite = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0;

export const historyRestoreRef: {
  fn?: (st: HistoryState, snapshot: unknown) => boolean;
} = {};
