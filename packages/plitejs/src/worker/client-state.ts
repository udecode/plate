import type {
  DocumentChange,
  DocumentChangeJson,
} from '../core/change/document-change';
import type { JsonEditorValue } from '../core/change/tokens';
import { cloneValue } from '../core/clone';
import { createElementIdMint } from '../core/reserved-element-id';
import { isOwnerComposing } from '../core/view-state';
import type { Editor } from '../interfaces/editor';
import type { EditorSelection } from '../interfaces/selection';
import { getDefined } from '../internal/get-defined';
import { type SyncClock, uuidForClock } from '../sync/wire/clock';
import { documentOf } from '../sync/wire/protocol';
import { snapshotToEditorDocumentValue } from './converge';
import {
  compactDecorationOwnersBeforeEviction,
  type DecorationOwnerMap,
  type DecorationStep,
  type RevisionedDecorationItem,
} from './decorations-map';
import type { BoundRemotePort } from './port';
import {
  DEFAULT_MAX_DECORATIONS_PER_OWNER,
  DEFAULT_MAX_MESSAGE_BYTES,
  resolveLimitInt,
} from './protocol';
import type {
  CreateRemoteEditorClientOptions,
  RemoteDecoration,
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

const DEFAULT_MAX_HELD_COMPOSITION_EVENTS = 256;
const DEFAULT_MAX_PENDING_CHANGES = 256;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const MAX_CONFIRMED_HISTORY = 64;
/** @internal */
export const MAX_HELLO_RETRIES = 10;

/** @internal */
export const estimateJsonBytes = (value: unknown): number =>
  JSON.stringify(value).length * 2;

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
  acceptedHostInstanceId: string | null;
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
  consecutiveApplyErrors: number;
  currentSelection: EditorSelection | null;
  readonly decorationListeners: Set<() => void>;
  readonly decorationOwners: Map<string, DecorationOwnerMap>;
  deferredSelectionPending: boolean;
  drainingComposition: boolean;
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
  reconnectFence: Readonly<{
    hostId: string;
    hostInstanceId: string | null;
    minConnectionGen: number;
  }> | null;
  reconnectPreviousHost: Readonly<{
    hostId: string | null;
    hostInstanceId: string | null;
  }> | null;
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
): boolean =>
  state.drainingComposition ||
  state.heldOverflow ||
  state.heldCompositionFrames.length > 0;

/** @internal */
export const rejectPendingEntry = (
  state: ClientRuntimeState<any, any>,
  entry: PendingEntry,
  code: RemoteRejectCode,
  error: RemoteEditorError,
  revision: number
) => {
  entry.resolvePromise?.({
    code,
    message: error.message,
    ok: false,
    revision,
    txSeq: entry.txSeq,
  });
  rejectPrefixWaitersAtOrAfter(state, entry.txSeq, error);
};

/** @internal */
export const rejectWaiterSet = <
  T extends Readonly<{ reject: (error: RemoteEditorError) => void }>,
>(
  waiters: Set<T>,
  error: RemoteEditorError
) => {
  for (const waiter of [...waiters]) {
    waiters.delete(waiter);
    waiter.reject(error);
  }
};

/** @internal */
export const rejectPendingRpcs = (
  state: ClientRuntimeState<any, any>,
  error: RemoteEditorError
) => {
  for (const [id, rpc] of [...state.pendingRpcs]) {
    state.pendingRpcs.delete(id);
    rpc.cancelTimer?.();
    rpc.cleanupAbort?.();
    rpc.reject(error);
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
export const getExpectedAttachedLocalDoc = (
  state: ClientRuntimeState<any, any>
): JsonEditorValue | null =>
  state.queuedTail.at(-1)?.after ?? state.inFlight?.after ?? state.confirmedDoc;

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

    compactDecorationOwnersBeforeEviction(
      state.decorationOwners,
      state.confirmedHistory,
      dropCount,
      rev
    );
    state.confirmedHistory.splice(0, dropCount);
  }
};

/** @internal */
export const getConfirmedStepsSince = (
  state: ClientRuntimeState<any, any>,
  hostRev: number
): readonly DecorationStep[] | null => {
  // Reject future host revisions (e.g. decorations arriving ahead of a
  // composition-held delta or resync) so coordinates never paint onto an
  // older document revision.
  if (hostRev > state.confirmedRevision) return null;
  if (hostRev === state.confirmedRevision) return [];
  if (state.confirmedHistory.length === 0) return null;

  const firstRev = getDefined(state.confirmedHistory[0]).revision;

  if (hostRev + 1 < firstRev) return null;

  return state.confirmedHistory.slice(hostRev + 1 - firstRev);
};

/** @internal */
export const getOptimisticSteps = (
  state: ClientRuntimeState<any, any>
): readonly DecorationStep[] | null => {
  // During IME overflow, inFlight may have been cleared without advancing
  // confirmedDoc, breaking the step chain until compositionend resyncs.
  if (state.heldOverflow) return null;

  const steps: DecorationStep[] = [];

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
export const getForwardStepsSince = (
  state: ClientRuntimeState<any, any>,
  hostRev: number
): readonly DecorationStep[] | null => {
  const confirmed = getConfirmedStepsSince(state, hostRev);

  if (confirmed === null) return null;
  const optimistic = getOptimisticSteps(state);

  if (optimistic === null) return null;

  return optimistic.length === 0 ? confirmed : [...confirmed, ...optimistic];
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
export const createClientRuntimeState = <
  TEditor extends Editor<any, any>,
  TWidget,
>(
  params: Readonly<{
    clock: SyncClock;
    initialDigest: string | undefined;
    initialDoc: JsonEditorValue | null;
    options: CreateRemoteEditorClientOptions<TEditor, TWidget>;
    ownerEditor: Editor | null;
    rejectReady: (error: RemoteEditorError) => void;
    resolveReady: () => void;
    schemaFingerprint: string | undefined;
  }>
): ClientRuntimeState<TEditor, TWidget> => {
  const { clock, options, ownerEditor } = params;

  return {
    acceptedConnectionGen: 0,
    acceptedHostId: null,
    acceptedHostInstanceId: null,
    activeResyncId: 0,
    applyHostSelection: options.applyHostSelection ?? true,
    boundPort: null as unknown as BoundRemotePort,
    cachedDocRef: null,
    cachedDocSnapshot: null,
    cachedEditorVersion: -1,
    cachedSnapshot: null,
    cancelHelloTimer: null,
    clientId: options.clientId ?? `client:${uuidForClock(clock)}`,
    clock,
    closed: false,
    confirmedDoc: params.initialDoc,
    confirmedHistory: [],
    confirmedRevision: 0,
    consecutiveApplyErrors: 0,
    currentSelection: ownerEditor ? ownerEditor.read.selection.value() : null,
    decorationListeners: new Set(),
    decorationOwners: new Map(),
    deferredSelectionPending: false,
    drainingComposition: false,
    failFatal: () => {},
    handshakeWaiters: new Set(),
    hasCompletedInitialHandshake: false,
    heldCompositionBytes: 0,
    heldCompositionFrames: [],
    heldOverflow: false,
    helloRetryCount: 0,
    inFlight: null,
    initialDigest: params.initialDigest,
    initialDoc: params.initialDoc,
    lastDecSeq: 0,
    lastSettledTxSeq: 0,
    maxDecorationsPerOwner: resolveLimitInt(
      options.limits?.maxDecorationsPerOwner,
      DEFAULT_MAX_DECORATIONS_PER_OWNER,
      'maxDecorationsPerOwner'
    ),
    maxHeldCompositionBytes: resolveLimitInt(
      options.limits?.maxHeldCompositionBytes,
      DEFAULT_MAX_MESSAGE_BYTES,
      'maxHeldCompositionBytes'
    ),
    maxHeldCompositionEvents: resolveLimitInt(
      options.limits?.maxHeldCompositionEvents,
      DEFAULT_MAX_HELD_COMPOSITION_EVENTS,
      'maxHeldCompositionEvents'
    ),
    maxMessageBytes: resolveLimitInt(
      options.limits?.maxMessageBytes,
      DEFAULT_MAX_MESSAGE_BYTES,
      'maxMessageBytes'
    ),
    maxPendingBytes: resolveLimitInt(
      options.limits?.maxPendingBytes,
      DEFAULT_MAX_MESSAGE_BYTES,
      'maxPendingBytes'
    ),
    maxPendingChanges: resolveLimitInt(
      options.limits?.maxPendingChanges,
      DEFAULT_MAX_PENDING_CHANGES,
      'maxPendingChanges'
    ),
    mirrorSelection: options.mirrorSelection ?? true,
    nextResyncId: 0,
    nextRpcId: 1,
    nextTxSeq: 1,
    options,
    ownerEditor,
    ownersEpoch: 0,
    pendingDecorationNotify: false,
    pendingRpcs: new Map(),
    prefixWaiters: new Set(),
    preWelcomeJournal: [],
    queuedTail: [],
    reconnectFence: null,
    reconnectPreviousHost: null,
    rejectReady: params.rejectReady,
    repairMint: createElementIdMint(),
    requestTimeoutMs: options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
    resolveReady: params.resolveReady,
    resyncInFlight: false,
    resyncWaiters: new Set(),
    revisionWaiters: new Set(),
    scheduleHelloRetry: () => {},
    schemaFingerprint: params.schemaFingerprint,
    sendHello: () => {},
    snapshotListeners: new Set(),
    status: 'connecting',
    strictSchema: options.strictSchema ?? true,
    suppressCaptureDepth: 0,
    syncSessionRecords: options.syncSessionRecords ?? false,
  };
};

/** @internal */
export const buildClientSnapshot = (
  state: ClientRuntimeState<any, any>
): RemoteEditorClientSnapshot => {
  if (state.cachedSnapshot) return state.cachedSnapshot;

  const decMap = new Map<string, readonly RemoteDecoration[]>();

  for (const [owner, ownerMap] of state.decorationOwners) {
    const items: RemoteDecoration[] = [];

    for (const item of ownerMap.values()) {
      items.push(item.dec);
    }
    decMap.set(owner, items);
  }

  let docSnapshot = state.cachedDocSnapshot;

  if (state.ownerEditor) {
    const editorVersion = state.ownerEditor.read.runtime.snapshot().version;

    if (editorVersion !== state.cachedEditorVersion) {
      state.cachedEditorVersion = editorVersion;
      const doc = documentOf(state.ownerEditor.read.value());

      state.cachedDocRef = doc;
      state.cachedDocSnapshot = snapshotToEditorDocumentValue(doc);
      docSnapshot = state.cachedDocSnapshot;
    }
  } else {
    const doc = state.confirmedDoc;

    if (doc !== state.cachedDocRef) {
      state.cachedDocRef = doc;
      state.cachedDocSnapshot = doc ? snapshotToEditorDocumentValue(doc) : null;
      docSnapshot = state.cachedDocSnapshot;
    }
  }

  state.cachedSnapshot = Object.freeze({
    decorations: decMap,
    document: docSnapshot,
    heldCompositionCount: state.heldCompositionFrames.length,
    pendingCount: pendingCountTotal(state),
    revision: state.confirmedRevision,
    selection: state.currentSelection,
    status: state.status,
  });

  return state.cachedSnapshot;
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
        map = new Map<string, RevisionedDecorationItem>();
        state.decorationOwners.set(entry.owner, map);
      }
      const entryRev = entry.revision ?? rev;

      for (const dec of entry.decorations) {
        map.set(dec.key, {
          dec: cloneValue(dec),
          revision: entryRev,
        });
      }
      if (map.size === 0) {
        state.decorationOwners.delete(entry.owner);
      }
    }
  }
  notifyDecorations(state);
};
