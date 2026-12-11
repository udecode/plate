import type {
  AnyEditor,
  HistoryReplayOptions,
  RootKey,
} from '../interfaces/editor';

/** Outcome returned by a coordinated external undo or redo callback. */
export type HistoryCoordinatorActionResult =
  | 'applied'
  | 'blocked'
  | 'skipped'
  | boolean
  | void;
/** External undoable action interleaved with attached editors on one timeline. */
export type HistoryCoordinatorAction = Readonly<{
  id?: string;
  label?: string;
  mergeKey?: string;
  mergeWindowMs?: number;
  redo: () =>
    | HistoryCoordinatorActionResult
    | Promise<HistoryCoordinatorActionResult>;
  scopeKey?: string;
  undo: () =>
    | HistoryCoordinatorActionResult
    | Promise<HistoryCoordinatorActionResult>;
}>;
/** Read-only summary of one entry on a history coordinator stack. */
export type HistoryCoordinatorEntry = Readonly<{
  id: string;
  key?: string;
  kind: 'action' | 'editor';
  label?: string;
  timestamp: number;
}>;
/** Notification emitted after a coordinated undo or redo step settles. */
export type HistoryCoordinatorStepEvent = Readonly<{
  direction: 'redo' | 'undo';
  entry: HistoryCoordinatorEntry;
  status: 'applied' | 'blocked' | 'failed' | 'revealed' | 'skipped';
}>;
/** Context passed to {@link HistoryCoordinatorOptions.ensureMounted} before replaying a retained editor or hidden root. */
export type HistoryCoordinatorEnsureMountedInfo = Readonly<{
  direction: 'redo' | 'undo';
  entry: HistoryCoordinatorEntry;
  root?: RootKey;
}>;
/** Outcome returned by {@link HistoryCoordinatorOptions.ensureMounted}. */
export type HistoryCoordinatorEnsureMountedResult = boolean | 'revealed';
/** Options for attaching an editor to a history coordinator. */
export type HistoryCoordinatorAttachOptions = Readonly<{
  label?: string;
  preserve?: boolean;
}>;
/** Options for replaying one coordinated undo or redo step. */
export type HistoryCoordinatorReplayOptions = HistoryReplayOptions &
  Readonly<{ editorId?: string }>;
/** Configuration options for {@link createHistoryCoordinator}. */
export type HistoryCoordinatorOptions = Readonly<{
  ensureMounted?: (
    key: string,
    info: HistoryCoordinatorEnsureMountedInfo
  ) =>
    | HistoryCoordinatorEnsureMountedResult
    | Promise<HistoryCoordinatorEnsureMountedResult>;
  id?: string;
  maxDepth?: number;
  maxRetainedBytes?: number;
  maxRetainedEditors?: number;
  onStep?: (event: HistoryCoordinatorStepEvent) => void;
}>;
/** Settled result returned by `HistoryCoordinator.undo` and `redo`. */
export type HistoryCoordinatorResult = Readonly<{
  entry?: HistoryCoordinatorEntry;
  status:
    | 'applied'
    | 'blocked'
    | 'busy'
    | 'empty'
    | 'failed'
    | 'revealed'
    | 'skipped';
}>;
/** Coordinates one undo and redo timeline across mounted editors and app actions. */
export interface HistoryCoordinator {
  readonly attach: (
    key: string,
    editor: AnyEditor,
    options?: HistoryCoordinatorAttachOptions
  ) => () => void;
  readonly canRedo: (options?: HistoryCoordinatorReplayOptions) => boolean;
  readonly canUndo: (options?: HistoryCoordinatorReplayOptions) => boolean;
  readonly clear: (key?: string) => void;
  readonly destroy: () => void;
  readonly entries: (
    branch?: 'redo' | 'undo'
  ) => readonly HistoryCoordinatorEntry[];
  readonly getActiveKey: () => string | null;
  readonly getRetainedKeys: () => readonly string[];
  readonly id?: string;
  readonly matchesEditorId: (editorId: string) => boolean;
  readonly record: (action: HistoryCoordinatorAction) => string;
  readonly redo: (
    options?: HistoryCoordinatorReplayOptions
  ) => Promise<HistoryCoordinatorResult>;
  readonly remove: (id: string) => boolean;
  readonly setActive: (key: string | null) => void;
  readonly subscribe: (listener: () => void) => () => void;
  readonly undo: (
    options?: HistoryCoordinatorReplayOptions
  ) => Promise<HistoryCoordinatorResult>;
  readonly undoAction: (id: string) => Promise<HistoryCoordinatorResult>;
}
