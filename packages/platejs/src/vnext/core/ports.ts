import type { Transaction } from './editor';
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
/** Bitmask flag indicating a capability subscribes to no pipeline hooks. */
export const HOOK_NONE = 0;
/** Bitmask flag enabling transaction middleware interception hooks. */
export const HOOK_INTERCEPT_TX = 1 << 0;
/** Bitmask flag enabling atomic beforeCommit admission veto hooks. */
export const HOOK_BEFORE_COMMIT = 1 << 1;
/** Bitmask flag enabling pre-publish prepareCommit hooks. */
export const HOOK_PREPARE_COMMIT = 1 << 2;
/** Bitmask flag enabling post-publish onCommit observer hooks. */
export const HOOK_ON_COMMIT = 1 << 3;
/** Bitmask flag enabling read-projection transformation hooks. */
export const HOOK_PROJECT_READ = 1 << 4;

/** Host bridge passed to capability instances for reading and replaying steps. */
export interface SessionHost {
  readonly applySteps: (
    steps: readonly Step[],
    meta: ReplayMeta
  ) => Commit | null;
  readonly getPort: <T>(token: PortToken<T>) => T | undefined;
  readonly getValue: () => DocumentValue;
  readonly invalidateRead?: () => void;
  readonly registerPort: <T>(token: PortToken<T>, impl: T) => void;
  readonly userId?: string;
}

/** Per-session runtime instance created by a CapabilitySlot. */
export interface CapabilityInstance<TState, TApi = unknown> {
  readonly api?: TApi;
  readonly beforeCommit?: (draft: CommitDraft) => CommitAdmission;
  readonly interceptTx?: (tx: Transaction, next: () => void) => void;
  readonly onAbort?: () => void;
  readonly onCommit?: (commit: Commit) => void;
  readonly onDestroy?: () => void;
  readonly onDetach?: () => void;
  readonly onResume?: () => void;
  readonly prepareCommit?: (draft: CommitDraft) => void;
  readonly projectRead?: (view: ReadView) => ReadView;
  readonly state: TState;
}

/** Ordered bitmask-gated session capability slot attached to an editor kit. */
export interface CapabilitySlot<TState = unknown, TApi = unknown> {
  readonly createSessionState: (
    host: SessionHost
  ) => CapabilityInstance<TState, TApi>;
  readonly hookMask: number;
  readonly id: symbol;
  readonly priority?: number;
}

// Zero-implementation Layer 3/4 port tokens keep Layer 0 acyclic.
/** Typed symbol token for acyclic Layer 0 to Layer 3/4 capability lookup. */
export interface PortToken<T> {
  readonly __portType?: T;
  readonly description: string;
  readonly id: symbol;
}

/** Creates a frozen nominal PortToken backed by a unique unforgeable symbol. */
export function createPortToken<T>(description: string): PortToken<T> {
  return Object.freeze({
    description,
    id: Symbol(`platejs.vnext.port.${description}`),
  });
}

/** API surface registered under AuthoredPolicyPort. */
export interface AuthoredPolicyPortApi {
  readonly getMode: () => 'editing' | 'suggesting';
  readonly project: (
    value: DocumentValue,
    mode: 'accepted' | 'proposed'
  ) => DocumentValue;
}

/** API surface registered under SyncPolicyPort. */
export interface SyncPolicyPortApi {
  readonly getRevision: () => number;
  readonly isReadOnly: () => boolean;
}

/** API surface registered under HistoryReplayPort. */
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

/** Serializer and deserializer pair registered for a format and node type. */
export interface CodecEntry {
  readonly deserialize?: (input: unknown, context?: unknown) => unknown;
  readonly serialize?: (node: unknown, context?: unknown) => unknown;
}

/** API surface registered under CodecRegistryPort. */
export interface CodecRegistryPortApi {
  readonly get: (format: string, nodeType: string) => CodecEntry | undefined;
  readonly register: (
    format: string,
    nodeType: string,
    entry: CodecEntry
  ) => void;
}

/** Port token exposing authored suggestion mode and projection policy. */
export const AuthoredPolicyPort =
  createPortToken<AuthoredPolicyPortApi>('AuthoredPolicyPort');
/** Port token exposing sync revision and read-only status. */
export const SyncPolicyPort =
  createPortToken<SyncPolicyPortApi>('SyncPolicyPort');
/** Port token exposing undo, redo, clear, and effect recording. */
export const HistoryReplayPort =
  createPortToken<HistoryReplayPortApi>('HistoryReplayPort');
/** Port token for looking up and registering interchange codecs. */
export const CodecRegistryPort =
  createPortToken<CodecRegistryPortApi>('CodecRegistryPort');

// Deterministic ~30-LOC work counter hook replacing legacy platejs/telemetry.
/** Callback invoked with counter name and delta for deterministic work budgets. */
export type WorkCounterHook = (counter: string, delta?: number) => void;

interface WorkHookEntry {
  readonly fn: WorkCounterHook | null;
}

const workHookStack: WorkHookEntry[] = [];

/** Installs a work counter hook (or scoped mute when null) and returns an order-independent disposer. */
export function setWorkCounterHook(hook: WorkCounterHook | null): () => void {
  const entry: WorkHookEntry = { fn: hook };
  workHookStack.push(entry);
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    const idx = workHookStack.indexOf(entry);
    if (idx !== -1) workHookStack.splice(idx, 1);
  };
}

/** Records a deterministic work increment when a work counter hook is active. */
export function countWork(counter: string, delta = 1): void {
  const active = workHookStack.at(-1)?.fn;
  if (active !== undefined && active !== null) {
    active(counter, delta);
  }
}

/** Structural lens port consumed by sync/server and workspace/server without Layer 3 cycles. */
export interface EditorLensPort {
  readonly checkWrite: (draft: CommitDraft) => CommitAdmission;
  readonly definition?: {
    readonly allowWrite?: (draft: CommitDraft) => CommitAdmission;
  };
  readonly name: string;
  readonly projectValue: (value: DocumentValue) => DocumentValue;
  readonly readOnly: boolean;
}

/** Alias for a structured Selection or null. */
export type SelectionLike = Selection | null;
