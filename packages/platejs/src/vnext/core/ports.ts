import type {
  Commit,
  CommitAdmission,
  CommitDraft,
  DocumentValue,
  ReadView,
  ReplayMeta,
  Selection,
  Step,
} from './types';

// Capability hook bitflags for O(1) dead-branch skips in Editor.tx / Editor.read.
export const HOOK_NONE = 0;
export const HOOK_INTERCEPT_TX = 1 << 0;
export const HOOK_BEFORE_COMMIT = 1 << 1;
export const HOOK_PREPARE_COMMIT = 1 << 2;
export const HOOK_ON_COMMIT = 1 << 3;
export const HOOK_PROJECT_READ = 1 << 4;

export interface SessionHost {
  readonly applySteps: (
    steps: readonly Step[],
    meta: ReplayMeta
  ) => Commit | null;
  readonly getPort: <T>(token: PortToken<T>) => T | undefined;
  readonly getValue: () => DocumentValue;
  readonly registerPort: <T>(token: PortToken<T>, impl: T) => void;
  readonly userId?: string;
}

export interface CapabilityInstance<TState, TApi = unknown> {
  readonly api?: TApi;
  readonly beforeCommit?: (draft: CommitDraft) => CommitAdmission;
  readonly interceptTx?: (tx: unknown, next: () => void) => void;
  readonly onCommit?: (commit: Commit) => void;
  readonly onDestroy?: () => void;
  readonly onDetach?: () => void;
  readonly onResume?: () => void;
  readonly prepareCommit?: (draft: CommitDraft) => void;
  readonly projectRead?: (view: ReadView) => ReadView;
  readonly state: TState;
}

export interface CapabilitySlot<TState = unknown, TApi = unknown> {
  readonly createSessionState: (
    host: SessionHost
  ) => CapabilityInstance<TState, TApi>;
  readonly hookMask: number;
  readonly id: symbol;
  readonly priority?: number;
}

// Zero-implementation Layer 3/4 port tokens keep Layer 0 acyclic.
export interface PortToken<T> {
  readonly __portType?: T;
  readonly description: string;
  readonly id: symbol;
}

export function createPortToken<T>(description: string): PortToken<T> {
  return Object.freeze({
    description,
    id: Symbol.for(`platejs.vnext.port.${description}`),
  });
}

export interface AuthoredPolicyPortApi {
  readonly getMode: () => 'editing' | 'suggesting';
  readonly project: (
    value: DocumentValue,
    mode: 'accepted' | 'proposed'
  ) => DocumentValue;
}

export interface SyncPolicyPortApi {
  readonly getRevision: () => number;
  readonly isReadOnly: () => boolean;
}

export interface HistoryReplayPortApi {
  readonly canRedo: () => boolean;
  readonly canUndo: () => boolean;
  readonly clear: () => void;
  readonly recordEffect?: (
    label: string,
    undo: () => void,
    redo: () => void
  ) => void;
  readonly redo: () => boolean;
  readonly undo: () => boolean;
}

export interface CodecEntry {
  readonly deserialize?: (input: unknown, context?: unknown) => unknown;
  readonly serialize?: (node: unknown, context?: unknown) => unknown;
}

export interface CodecRegistryPortApi {
  readonly get: (format: string, nodeType: string) => CodecEntry | undefined;
  readonly register: (
    format: string,
    nodeType: string,
    entry: CodecEntry
  ) => void;
}

export const AuthoredPolicyPort =
  createPortToken<AuthoredPolicyPortApi>('AuthoredPolicyPort');
export const SyncPolicyPort =
  createPortToken<SyncPolicyPortApi>('SyncPolicyPort');
export const HistoryReplayPort =
  createPortToken<HistoryReplayPortApi>('HistoryReplayPort');
export const CodecRegistryPort =
  createPortToken<CodecRegistryPortApi>('CodecRegistryPort');

// Deterministic ~30-LOC work counter hook replacing legacy platejs/telemetry.
export type WorkCounterHook = (counter: string, delta?: number) => void;

let activeWorkHook: WorkCounterHook | null = null;

export function setWorkCounterHook(hook: WorkCounterHook | null): () => void {
  const prev = activeWorkHook;
  activeWorkHook = hook;
  return () => {
    if (activeWorkHook === hook) activeWorkHook = prev;
  };
}

export function countWork(counter: string, delta = 1): void {
  if (activeWorkHook !== null) {
    activeWorkHook(counter, delta);
  }
}

export type SelectionLike = Selection | null;
