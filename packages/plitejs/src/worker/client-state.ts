import type {
  DocumentChange,
  DocumentChangeJson,
} from '../core/change/document-change';
import type { JsonEditorValue } from '../core/change/tokens';
import { cloneValue } from '../core/clone';
import type { createElementIdMint } from '../core/reserved-element-id';
import { isOwnerComposing } from '../core/view-state';
import type { Editor } from '../interfaces/editor';
import type { EditorSelection } from '../interfaces/selection';
import { getDefined } from '../internal/get-defined';
import type { SyncClock } from '../sync/wire/clock';
import { documentOf } from '../sync/wire/protocol';
import type { snapshotToEditorDocumentValue } from './converge';
import {
  type ClientDecorationItem,
  type ClientDecorationOwnerEntry,
  type DecorationStep,
  mapRemoteDecorationThroughSteps,
} from './decorations';
import type { BoundRemotePort } from './port';
import type {
  CreateRemoteEditorClientOptions,
  RemoteDecorationOwnerState,
  RemoteEditorClientSnapshot,
  RemoteEditorClientStatus,
  RemoteEditorError,
  RemoteRejectCode,
  RemoteSelectionPayload,
  RemoteSubmitResult,
  WorkerClientFrame,
  WorkerHostFrame,
} from './types';

/** @internal */
export const DEFAULT_MAX_DECORATIONS_PER_OWNER = 10_000;
/** @internal */
export const DEFAULT_MAX_HELD_COMPOSITION_EVENTS = 256;
/** @internal */
export const DEFAULT_MAX_HELD_COMPOSITION_BYTES = 4 * 1024 * 1024;
/** @internal */
export const DEFAULT_MAX_PENDING_CHANGES = 256;
/** @internal */
export const DEFAULT_MAX_PENDING_BYTES = 4 * 1024 * 1024;
/** @internal */
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
/** @internal */
export const MAX_CONFIRMED_HISTORY = 64;
/** @internal */
export const MAX_HELLO_RETRIES = 10;
/** @internal */
export const MAX_REJECTED_TX_HISTORY = 512;

const VALID_REJECT_CODES = new Set<string>([
  'conflict',
  'invalid-change',
  'limit-exceeded',
  'protocol-error',
  'read-only',
  'stale-base',
]);

/** @internal */
export const toRejectCode = (code: string): RemoteRejectCode =>
  VALID_REJECT_CODES.has(code) ? (code as RemoteRejectCode) : 'conflict';

/** @internal */
export type PendingEntry = {
  after: JsonEditorValue;
  author?: string;
  baseBefore: JsonEditorValue;
  baseRevision: number;
  bytes: number;
  change: DocumentChange;
  changeJson: DocumentChangeJson;
  origin?: string;
  rejectPromise?: (error: RemoteEditorError) => void;
  resolvePromise?: (result: RemoteSubmitResult) => void;
  rolledBack?: boolean;
  selectionAfter?: RemoteSelectionPayload | null;
  txSeq: number;
};

/** @internal */
export type PreWelcomeEntry = {
  after: JsonEditorValue;
  author?: string;
  baseBefore: JsonEditorValue;
  bytes: number;
  change: DocumentChange;
  origin?: string;
  selectionAfter?: RemoteSelectionPayload | null;
};

/** @internal */
export type HeldFrame = Readonly<{
  bytes: number;
  frame: WorkerHostFrame;
}>;

/** @internal */
export type PrefixWaiter = {
  reject: (error: RemoteEditorError) => void;
  resolve: () => void;
  targetTxSeq: number;
};

/** @internal */
export type RevisionWaiter = {
  reject: (error: RemoteEditorError) => void;
  resolve: () => void;
  targetRevision: number;
};

/** @internal */
export type HandshakeWaiter = Readonly<{
  reject: (error: RemoteEditorError) => void;
  resolve: () => void;
}>;

/** @internal */
export type ResyncWaiter = Readonly<{
  reject: (error: RemoteEditorError) => void;
  resolve: () => void;
}>;

/** @internal */
export type PendingRpc = {
  cancelTimer: (() => void) | null;
  cleanupAbort: (() => void) | null;
  onRevisionWaiter?: (cleanup: () => void) => void;
  reject: (error: RemoteEditorError) => void;
  resolve: (result: unknown) => void;
};

/** @internal */
export type ClientRuntimeState<
  TEditor extends Editor<any, any> = Editor,
  TWidget = never,
> = {
  acceptedConnectionGen: number;
  acceptedHostId: string | null;
  activeResyncId: number;
  readonly applyHostSelection: boolean;
  boundPort: BoundRemotePort;
  cachedDocRef: JsonEditorValue | null;
  cachedDocSnapshot: ReturnType<typeof snapshotToEditorDocumentValue> | null;
  cachedEditorVersion: number;
  cachedSnapshot: RemoteEditorClientSnapshot | null;
  cancelHelloTimer: (() => void) | null;
  clientId: string;
  readonly clock: SyncClock;
  closed: boolean;
  confirmedDoc: JsonEditorValue | null;
  readonly confirmedHistory: DecorationStep[];
  confirmedRevision: number;
  currentSelection: EditorSelection | null;
  readonly decorationListeners: Set<() => void>;
  readonly decorationOwners: Map<string, ClientDecorationOwnerEntry>;
  deferredSelectionPending: boolean;
  failFatal: (error: RemoteEditorError) => void;
  readonly handshakeWaiters: Set<HandshakeWaiter>;
  hasCompletedInitialHandshake: boolean;
  heldCompositionBytes: number;
  readonly heldCompositionFrames: HeldFrame[];
  heldOverflow: boolean;
  helloRetryCount: number;
  inFlight: PendingEntry | null;
  readonly initialDigest: string | undefined;
  readonly initialDoc: JsonEditorValue | null;
  lastDecSeq: number;
  lastSettledTxSeq: number;
  readonly maxDecorationsPerOwner: number;
  readonly maxHeldCompositionBytes: number;
  readonly maxHeldCompositionEvents: number;
  readonly maxMessageBytes: number;
  readonly maxPendingBytes: number;
  readonly maxPendingChanges: number;
  readonly mirrorSelection: boolean;
  nextResyncId: number;
  nextRpcId: number;
  nextTxSeq: number;
  readonly options: CreateRemoteEditorClientOptions<TEditor, TWidget>;
  readonly ownerEditor: Editor | null;
  ownersEpoch: number;
  pendingDecorationNotify: boolean;
  readonly pendingRpcs: Map<string, PendingRpc>;
  readonly prefixWaiters: Set<PrefixWaiter>;
  readonly preWelcomeJournal: PreWelcomeEntry[];
  readonly queuedTail: PendingEntry[];
  readonly rejectedTxErrors: Map<number, RemoteEditorError>;
  rejectReady: (error: RemoteEditorError) => void;
  readonly repairMint: ReturnType<typeof createElementIdMint>;
  readonly requestTimeoutMs: number;
  resolveReady: () => void;
  resyncInFlight: boolean;
  readonly resyncWaiters: Set<ResyncWaiter>;
  readonly revisionWaiters: Set<RevisionWaiter>;
  scheduleHelloRetry: () => void;
  readonly schemaFingerprint: string | undefined;
  sendHello: () => void;
  readonly snapshotListeners: Set<() => void>;
  status: RemoteEditorClientStatus;
  readonly strictSchema: boolean;
  suppressCaptureDepth: number;
  readonly syncSessionRecords: boolean;
};

/** @internal */
export const suppressCapture = <T>(
  state: ClientRuntimeState<any, any>,
  fn: () => T
): T => {
  state.suppressCaptureDepth += 1;
  try {
    return fn();
  } finally {
    state.suppressCaptureDepth -= 1;
  }
};

/** @internal */
export const emitError = (
  state: ClientRuntimeState<any, any>,
  error: RemoteEditorError
) => {
  try {
    state.options.onError?.(error);
  } catch {
    // Never propagate observer errors into transport loop.
  }
};

/** @internal */
export const notifySnapshot = (state: ClientRuntimeState<any, any>) => {
  state.cachedSnapshot = null;
  for (const listener of [...state.snapshotListeners]) {
    try {
      listener();
    } catch {
      // Ignore subscriber error.
    }
  }
};

/** @internal */
export const isCompositionHolding = (
  state: ClientRuntimeState<any, any>
): boolean => state.heldOverflow || state.heldCompositionFrames.length > 0;

/** @internal */
export const recordRejectedTx = (
  state: ClientRuntimeState<any, any>,
  txSeq: number,
  error: RemoteEditorError
) => {
  state.rejectedTxErrors.set(txSeq, error);
  if (state.rejectedTxErrors.size > MAX_REJECTED_TX_HISTORY) {
    const oldestKey = state.rejectedTxErrors.keys().next().value;

    if (oldestKey !== undefined) {
      state.rejectedTxErrors.delete(oldestKey);
    }
  }
};

/** @internal */
export const hasPendingAtOrBefore = (
  state: ClientRuntimeState<any, any>,
  targetTxSeq: number
): boolean => {
  if (state.inFlight && state.inFlight.txSeq <= targetTxSeq) return true;
  for (const entry of state.queuedTail) {
    if (entry.txSeq <= targetTxSeq) return true;
  }

  return false;
};

/** @internal */
export const advanceContiguousSettledWatermark = (
  state: ClientRuntimeState<any, any>,
  hintSeq?: number
) => {
  let minPending = Number.POSITIVE_INFINITY;

  if (state.inFlight) {
    minPending = Math.min(minPending, state.inFlight.txSeq);
  }
  for (const entry of state.queuedTail) {
    if (entry.txSeq < minPending) {
      minPending = entry.txSeq;
    }
  }

  const contiguousMax =
    minPending === Number.POSITIVE_INFINITY
      ? Math.max(state.nextTxSeq - 1, hintSeq ?? 0)
      : minPending - 1;

  if (contiguousMax > state.lastSettledTxSeq) {
    state.lastSettledTxSeq = contiguousMax;
  }
};

/** @internal */
export const notifyDecorations = (
  state: ClientRuntimeState<any, any>,
  force = false
) => {
  state.ownersEpoch += 1;
  state.cachedSnapshot = null;
  if (
    !force &&
    state.ownerEditor !== null &&
    isOwnerComposing(state.ownerEditor)
  ) {
    state.pendingDecorationNotify = true;

    return;
  }
  state.pendingDecorationNotify = false;
  for (const listener of [...state.decorationListeners]) {
    try {
      listener();
    } catch {
      // Ignore subscriber error.
    }
  }
  notifySnapshot(state);
};

/** @internal */
export const pendingBytesTotal = (
  state: ClientRuntimeState<any, any>
): number => {
  let total = state.inFlight ? state.inFlight.bytes : 0;

  for (const entry of state.queuedTail) total += entry.bytes;
  for (const entry of state.preWelcomeJournal) total += entry.bytes;

  return total;
};

/** @internal */
export const pendingCountTotal = (
  state: ClientRuntimeState<any, any>
): number =>
  (state.inFlight ? 1 : 0) +
  state.queuedTail.length +
  state.preWelcomeJournal.length;

/** @internal */
export const getCurrentLocalDoc = (
  state: ClientRuntimeState<any, any>
): JsonEditorValue | null => {
  if (state.ownerEditor) return documentOf(state.ownerEditor.read.value());

  // Headless mode exposes strictly host-confirmed state.
  return state.confirmedDoc;
};

/** @internal */
export const getExpectedAttachedLocalDoc = (
  state: ClientRuntimeState<any, any>
): JsonEditorValue | null =>
  state.queuedTail.at(-1)?.after ?? state.inFlight?.after ?? state.confirmedDoc;

const compactDecorationsBeforeEviction = (
  state: ClientRuntimeState<any, any>,
  dropCount: number
) => {
  if (
    state.decorationOwners.size === 0 ||
    state.confirmedHistory.length <= dropCount
  ) {
    return;
  }

  const firstOldRev = getDefined(state.confirmedHistory[0]).revision;
  const firstKeptRev = getDefined(state.confirmedHistory[dropCount]).revision;
  const targetRev = firstKeptRev - 1;

  for (const [owner, ownerMap] of [...state.decorationOwners]) {
    for (const [key, item] of [...ownerMap]) {
      if (item.hostRevision >= targetRev) continue;
      if (item.hostRevision + 1 < firstOldRev) {
        ownerMap.delete(key);
        continue;
      }
      const startIdx = item.hostRevision + 1 - firstOldRev;
      const steps = state.confirmedHistory.slice(startIdx, dropCount);
      const mapped = mapRemoteDecorationThroughSteps(item.dec, steps);

      if (mapped) {
        ownerMap.set(key, { dec: mapped, hostRevision: targetRev });
      } else {
        ownerMap.delete(key);
      }
    }
    if (ownerMap.size === 0) {
      state.decorationOwners.delete(owner);
    }
  }
};

/** @internal */
export const pushConfirmedHistory = (
  state: ClientRuntimeState<any, any>,
  rev: number,
  baseDoc: JsonEditorValue,
  afterDoc: JsonEditorValue,
  change: DocumentChange
) => {
  state.confirmedHistory.push({ afterDoc, baseDoc, change, revision: rev });
  if (state.confirmedHistory.length > MAX_CONFIRMED_HISTORY) {
    const dropCount = state.confirmedHistory.length - MAX_CONFIRMED_HISTORY;

    compactDecorationsBeforeEviction(state, dropCount);
    state.confirmedHistory.splice(0, dropCount);
  }
};

/** @internal */
export const getForwardStepsSince = (
  state: ClientRuntimeState<any, any>,
  hostRev: number
): readonly DecorationStep[] | null => {
  // Reject future host revisions (e.g. decorations arriving ahead of a
  // composition-held delta or resync) so coordinates never paint onto an
  // older document revision.
  if (hostRev > state.confirmedRevision) return null;

  const steps: DecorationStep[] = [];

  if (hostRev < state.confirmedRevision) {
    if (state.confirmedHistory.length === 0) return null;
    const firstRev = getDefined(state.confirmedHistory[0]).revision;

    if (hostRev + 1 < firstRev) return null;
    const startIndex = hostRev + 1 - firstRev;

    for (let i = startIndex; i < state.confirmedHistory.length; i += 1) {
      steps.push(getDefined(state.confirmedHistory[i]));
    }
  }

  if (
    state.inFlight &&
    !state.inFlight.rolledBack &&
    !state.inFlight.change.empty
  ) {
    steps.push({
      afterDoc: state.inFlight.after,
      baseDoc: state.inFlight.baseBefore,
      change: state.inFlight.change,
      revision: state.confirmedRevision,
    });
  }
  for (const entry of state.queuedTail) {
    steps.push({
      afterDoc: entry.after,
      baseDoc: entry.baseBefore,
      change: entry.change,
      revision: state.confirmedRevision,
    });
  }

  return steps;
};

/** @internal */
export const settlePrefixWaiters = (state: ClientRuntimeState<any, any>) => {
  for (const waiter of [...state.prefixWaiters]) {
    if (
      !hasPendingAtOrBefore(state, waiter.targetTxSeq) &&
      state.lastSettledTxSeq >= waiter.targetTxSeq
    ) {
      state.prefixWaiters.delete(waiter);
      waiter.resolve();
    }
  }
};

/** @internal */
export const rejectPrefixWaitersAtOrAfter = (
  state: ClientRuntimeState<any, any>,
  txSeq: number,
  error: RemoteEditorError
) => {
  for (const waiter of [...state.prefixWaiters]) {
    if (waiter.targetTxSeq >= txSeq) {
      state.prefixWaiters.delete(waiter);
      waiter.reject(error);
    }
  }
};

/** @internal */
export const settleRevisionWaiters = (state: ClientRuntimeState<any, any>) => {
  if (isCompositionHolding(state)) return;
  for (const waiter of [...state.revisionWaiters]) {
    if (state.confirmedRevision >= waiter.targetRevision) {
      state.revisionWaiters.delete(waiter);
      waiter.resolve();
    }
  }
};

/** @internal */
export const safePost = (
  state: ClientRuntimeState<any, any>,
  frame: WorkerClientFrame
): boolean => {
  if (state.closed) return false;

  return state.boundPort.post(frame);
};

/** @internal */
export const hydrateDecorations = (
  state: ClientRuntimeState<any, any>,
  list: readonly RemoteDecorationOwnerState[] | undefined,
  rev: number
) => {
  state.decorationOwners.clear();
  state.lastDecSeq = 0;
  if (list) {
    for (const entry of list) {
      let map = state.decorationOwners.get(entry.owner);

      if (!map) {
        map = new Map<string, ClientDecorationItem>();
        state.decorationOwners.set(entry.owner, map);
      }
      const entryRev = entry.revision ?? rev;

      for (const dec of entry.decorations) {
        map.set(dec.key, {
          dec: cloneValue(dec),
          hostRevision: entryRev,
        });
      }
      if (map.size === 0) {
        state.decorationOwners.delete(entry.owner);
      }
    }
  }
  notifyDecorations(state);
};
