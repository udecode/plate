import type { Transaction } from './editor';
import type {
  Commit,
  CommitAdmission,
  CommitDraft,
  CommitEffect,
  CommitMeta,
  Descendant,
  DocumentValue,
  HistoryReadSnapshot,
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
  readonly steps: typeof import('./session').sessionSteps;
  readonly applySteps: (
    steps: readonly Step[],
    meta: ReplayMeta
  ) => Commit | null;
  readonly canMutate?: () => boolean;
  readonly emitEffectCommit?: (payload: {
    readonly effects?: readonly CommitEffect[];
    readonly meta?: CommitMeta;
    readonly tags?: readonly string[];
  }) => void;
  readonly getEditor?: () => unknown;
  readonly getPort: <T>(token: PortToken<T>) => T | undefined;
  readonly getSchemaIdentity?: () =>
    | import('./schema').SchemaIdentity
    | undefined;
  readonly getSelection: () => Selection | null;
  readonly getValue: () => DocumentValue;
  readonly invalidateRead?: () => void;
  readonly isDryRun?: () => boolean;
  readonly isInTransaction?: () => boolean;
  readonly projectOtherReadCaps?: (
    view: ReadView,
    skipCapabilityId: symbol
  ) => ReadView;
  readonly registerPort: <T>(token: PortToken<T>, impl: T) => void;
  readonly reportError?: (error: unknown) => void;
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
  readonly projectTransaction?: import('./commit-pipeline').ProjectedTxWrapper;
  readonly surfaces?: ReadonlyArray<import('./surfaces').Surface>;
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
  readonly captureReplayGuard?: (commit?: Commit) =>
    | {
        readonly allow: (
          doc: DocumentValue,
          steps: readonly Step[],
          undo: boolean
        ) => boolean;
        readonly rebase: (
          steps: readonly Step[],
          rebased: Step[]
        ) => Step[] | null;
      }
    | undefined;
  readonly getMode: () => 'editing' | 'suggesting';
  readonly project: (
    value: DocumentValue,
    mode: 'accepted' | 'proposed'
  ) => DocumentValue;
  readonly reviewOf?: (node: unknown) => {
    readonly marks?: ReadonlyArray<{
      readonly key?: string;
      readonly kind?: string;
    }>;
  };
}

/** API surface registered under SyncPolicyPort. */
export interface SyncPolicyPortApi {
  readonly getActorAccess?: (actorId?: string) => string | undefined;
  readonly getRevision: () => number;
  readonly isReadOnly: () => boolean;
}

/** API surface registered under HistoryReplayPort. */
export interface HistoryReplayPortApi {
  readonly canRedo: (options?: Readonly<Record<string, unknown>>) => boolean;
  readonly canUndo: (options?: Readonly<Record<string, unknown>>) => boolean;
  readonly clear: () => void;
  readonly getSnapshot?: () => HistoryReadSnapshot;
  readonly recordEffect?: (
    label: string,
    undo: () => void,
    redo: () => void
  ) => void;
  readonly redo: (options?: Readonly<Record<string, unknown>>) => boolean;
  readonly restore?: (snapshot: unknown) => boolean;
  readonly subscribe?: (listener: () => void) => () => void;
  readonly toJSON?: () => unknown;
  readonly undo: (options?: Readonly<Record<string, unknown>>) => boolean;
}

/** Serializer and deserializer pair registered for a format and node type. */
export interface CodecEntry {
  readonly __isMark?: boolean;
  readonly deserialize?: (input: unknown, context?: unknown) => unknown;
  readonly encode?: (context: unknown) => unknown;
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

/** Mounted DOM host contract registered by `platejs/dom` (`mountEditor`) without Layer 0 cycles. */
export interface DOMHostPortApi {
  readonly blur: () => void;
  readonly drag?: unknown;
  readonly editable: () => unknown;
  readonly findEventRange: (event: unknown) => unknown;
  readonly focus: (options?: Record<string, unknown>) => boolean;
  readonly isComposing: () => boolean;
  readonly isFocused: () => boolean;
  readonly isReadOnly: () => boolean;
  readonly redrawBlocks?: (keys?: ReadonlyArray<string | number>) => void;
  readonly resolveDOMNode: (node: unknown) => unknown;
  readonly resolveDOMPoint: (point: unknown) => unknown;
  readonly resolveDOMRange: (range: unknown) => unknown;
  readonly resolveEventRange: (event: unknown) => unknown;
  readonly resolveNode: (domNode: unknown) => unknown;
  readonly resolvePoint: (domNode: unknown, offset: number) => unknown;
  readonly resolveRange: (domRange: unknown) => unknown;
  readonly resolveRangeRect: (range: unknown) => unknown;
  readonly visibleRect?: (element: unknown) => unknown;
  readonly resolveWindow: () => unknown;
  readonly reveal: (target?: unknown, options?: unknown) => boolean;
  readonly root: () => unknown;
  readonly scroll: () => unknown;
  readonly scrollIntoView: (
    target?: unknown,
    options?: Record<string, unknown>
  ) => () => void;
  readonly select: (target: unknown) => void;
  readonly toDOMNode: (node: unknown) => unknown;
  readonly toDOMRange: (range: unknown) => unknown;
  readonly toEditorRange: (domRange: unknown) => unknown;
  readonly toNode: (domNode: unknown) => unknown;
  readonly toPath: (domNode: unknown) => readonly number[] | null;
}

/** HTML codec contract optionally registered by `platejs/html` without bloating bare `createEditor()`. */
export interface HtmlCodecPortApi {
  readonly parse: (html: string) => ReadonlyArray<import('./types').Descendant>;
  readonly serialize: (
    nodes: ReadonlyArray<import('./types').Descendant>
  ) => string;
}

/** API surface registered under LockPolicyPort. */
export interface LockPolicyPortApi {
  readonly isPathLocked: (
    path: readonly number[],
    root?: string,
    options?: { readonly includeDescendants?: boolean }
  ) => boolean;
  readonly isRootLocked: (root?: string) => boolean;
}

/** Port token exposing authored suggestion mode and projection policy. */
export const AuthoredPolicyPort =
  /*#__PURE__*/
  createPortToken<AuthoredPolicyPortApi>('AuthoredPolicyPort');
/** Port token exposing lock policy queries without private capability symbol pokes. */
export const LockPolicyPort =
  /*#__PURE__*/
  createPortToken<LockPolicyPortApi>('LockPolicyPort');
/** Port token exposing sync revision and read-only status. */
export const SyncPolicyPort =
  /*#__PURE__*/
  createPortToken<SyncPolicyPortApi>('SyncPolicyPort');
/** Port token exposing undo, redo, clear, and effect recording. */
export const HistoryReplayPort =
  /*#__PURE__*/
  createPortToken<HistoryReplayPortApi>('HistoryReplayPort');
/** Port token for looking up and registering interchange codecs. */
export const CodecRegistryPort =
  /*#__PURE__*/
  createPortToken<CodecRegistryPortApi>('CodecRegistryPort');
/** Port token registered by mounted DOM hosts (`mountEditor` / `PlateView`). */
export const DOMHostPort =
  /*#__PURE__*/
  createPortToken<DOMHostPortApi>('DOMHostPort');
/** Port token optionally registered by `HtmlPlugin` for full HTML parsing & serialization. */
export const HtmlCodecPort =
  /*#__PURE__*/
  createPortToken<HtmlCodecPortApi>('HtmlCodecPort');

// Deterministic ~30-LOC work counter hook for core performance gates.
/** Callback invoked with counter name and delta for deterministic work budgets. */
export type WorkCounterHook = (counter: string, delta?: number) => void;

interface WorkHookEntry {
  readonly fn: WorkCounterHook | null;
}

const workHookStack: WorkHookEntry[] = [];
const coreWorkCounts = new Map<string, number>();

/** Snapshot of deterministic core work counters. */
export interface CoreWorkSnapshot {
  readonly allocatedNodes: number;
  readonly canonicalNodes: number;
  readonly ownerPathWalks: number;
  readonly pathComponents: number;
  readonly tokenRangeVisits: number;
  readonly walkedSlots: number;
  readonly orderedRoots: number;
  readonly rootListCompares: number;
  readonly generatorDraws: number;
  readonly baselines: number;
  readonly copiedSlots: number;
  readonly snapshotIndexes: number;
  readonly wholeListPasses: number;
  readonly wholeReadNodes: number;
  readonly commitPublishes: number;
  readonly commitVetoes: number;
  readonly counters: Readonly<Record<string, number>>;
  readonly selectorVisits: number;
  readonly subscriberVisits: number;
  readonly identityPagesExamined: number;
  readonly uniqueHolderQueries: number;
}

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
  coreWorkCounts.set(counter, (coreWorkCounts.get(counter) ?? 0) + delta);
  const active = workHookStack.at(-1)?.fn;
  if (active !== undefined && active !== null) {
    active(counter, delta);
  }
}

/** Reads deterministic core work counters for perf probes and board diagnostics. */
export function readCoreWork(): CoreWorkSnapshot {
  const counters: Record<string, number> = {};
  for (const [k, v] of coreWorkCounts) counters[k] = v;
  return {
    allocatedNodes: counters.allocatedNodes ?? 0,
    canonicalNodes: counters.canonicalNodes ?? 0,
    ownerPathWalks: counters.ownerPathWalks ?? 0,
    pathComponents: counters.pathComponents ?? 0,
    tokenRangeVisits: counters.tokenRangeVisits ?? 0,
    walkedSlots: counters.walkedSlots ?? 0,
    orderedRoots: counters.orderedRoots ?? 0,
    rootListCompares: counters.rootListCompares ?? 0,
    generatorDraws: counters['id.generatorDraw'] ?? 0,
    baselines: counters['command.baseline'] ?? 0,
    copiedSlots: counters['sequence.copy'] ?? 0,
    snapshotIndexes: counters['snapshot.index'] ?? 0,
    wholeListPasses: counters['list.full'] ?? 0,
    wholeReadNodes: counters['read.nodes'] ?? 0,
    commitPublishes: counters['commit.publish'] ?? 0,
    commitVetoes: counters['commit.veto'] ?? 0,
    counters,
    selectorVisits: counters['selector.visit'] ?? 0,
    subscriberVisits: counters['subscriber.visit'] ?? 0,
    identityPagesExamined: counters['identity.pageExamined'] ?? 0,
    uniqueHolderQueries: counters['unique.holderQuery'] ?? 0,
  };
}

/** Structural lens port consumed by sync/server and workspace/server without Layer 3 cycles. */
export interface EditorLensPort {
  readonly blockParent?: (blocks: readonly Descendant[]) => number;
  readonly prepareInsert?: (node: Descendant) => Descendant;
  readonly checkWrite: (draft: CommitDraft) => CommitAdmission;
  readonly createLensError?: (message: string, code?: string) => Error;
  readonly definition?: {
    readonly allowWrite?: (draft: CommitDraft) => CommitAdmission;
  };
  readonly name: string;
  readonly projectValue: (value: DocumentValue) => DocumentValue;
  readonly readOnly: boolean;
}

/** Alias for a structured Selection or null. */
export type SelectionLike = Selection | null;
