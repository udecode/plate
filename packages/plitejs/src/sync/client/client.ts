import {
  getAuthoredSyncCapability,
  getAuthoredUpdateView,
  readAuthoredView,
  withAuthoredUpdateView,
} from '../../core/authored-runtime';
import {
  bindV4DocumentChange,
  DocumentChange,
  type DocumentChangeJson,
  getV4Steps,
  withoutRetainedRecordSets,
  documentChangeBetween,
} from '../../core/change/document-change';
import { jsonEqual } from '../../core/change/json';
import type { JsonEditorValue } from '../../core/change/tokens';
import { gridSchemaSpecOf, stepsTouchGrid } from '../../core/change/v4/grid';
import {
  readRecordMeta,
  recordMetaKey,
} from '../../core/change/v4/record-steps';
import { V4_RECORD_META_SET } from '../../core/change/v4/types';
import { cloneValue } from '../../core/clone';
import { isEditorPublishingCommit } from '../../core/commit-observers';
import { getEditorLifetime } from '../../core/editor-lifetime';
import {
  getEditorRuntime,
  getEditorRuntimeOwner,
} from '../../core/editor-runtime';
import {
  forgetEditorHistoryStep,
  isEditorHistoryRestore,
  mintEditorCommitHistoryStep,
  readEditorCommitHistoryStep,
  replaceEditorUndoStep,
} from '../../core/history-bridge';
import { notifyObservers } from '../../core/lifecycle-error';
import { subscribe } from '../../core/listener-state';
import { suspendMovePlacement } from '../../core/moved-anchors';
import {
  documentReplacement,
  syncInternalConverge,
} from '../../core/owner-store';
import { getCompiledEditorSchema } from '../../core/plugin-registry';
import { withRecordConstraintReplayExempt } from '../../core/record-constraints';
import {
  applyRecordOps,
  collectValueRecords,
  getRecordIds,
  getValueRecords,
  recordPut,
  type RecordStore,
  withValueRecords,
} from '../../core/record-store';
import { publishEditorRefusal } from '../../core/refusal';
import {
  createElementIdMint,
  type ElementIdMint,
} from '../../core/reserved-element-id';
import {
  bindSharedRoom,
  registerSyncActorElementMint,
  registerSyncWriterScope,
  type SharedRoomCommitState,
  type SharedRoomConditionalCommitResult,
  type SharedRoomHead,
} from '../../core/shared-room';
import {
  type CommitAuthoredActors,
  readEditorSyncPolicy,
  type SyncAccess,
} from '../../core/sync-runtime';
import {
  computeSyncWireContract,
  SYNC_RULES,
} from '../../core/sync-wire-schema';
import {
  applyDocumentChange,
  applyUnnamedDocumentChange,
  createEditorDocumentChangeBuilder,
} from '../../core/transaction-step';
import { withoutUpdateTagContext } from '../../core/update-context';
import {
  REMOTE_SNAPSHOT_UPDATE,
  REMOTE_UPDATE,
} from '../../core/update-policy';
import { getViewAuthor } from '../../core/view-scope';
import {
  getOwnerCompositionScope,
  isOwnerComposing,
  subscribeOwnerComposition,
} from '../../core/view-state';
import { createAuthoredEditorView } from '../../editor-runtime-view';
import type { AnyEditor, EditorCommit } from '../../interfaces/editor';
import {
  documentDigestOf,
  documentOf,
  rebaseOver,
  sameDocument,
  schemaFingerprintOf,
  setValuedIn,
  type SyncDocumentSnapshot,
  type SyncRoomEvent,
} from '../protocol';
import { doesChangeIntersectComposition } from '../wire/composing-scope';
import {
  matchesDelegatedActorMatcher,
  normalizeDelegatedActorMatchers,
  type SyncDelegatedActorMatcher,
} from '../wire/delegated';
import {
  canonicalPresenceMeta,
  encodePresenceClientFrame,
  readPresenceFollowPeerId,
  readPresenceMeta,
  readPresencePointer,
  readPresenceRecordSelection,
  type SyncWireRecordSelection,
  readPresenceViewport,
  samePresencePointer,
  samePresenceViewport,
  type SyncPresenceMeta,
  type SyncPresencePointer,
  type SyncPresenceViewport,
} from '../wire/presence';
import { uuidForClock } from '../wire/transport';
import { type Fits, shownValue } from './chain';
import {
  type ClaimedOutbox,
  claimOutboxes,
  lockOf,
  type SyncLocks,
  type SyncRelease,
} from './claim';
import { type SyncDecisionOf, syncDecider, syncJudge } from './decision';
import { type Landing, openLandingGate } from './landing';
import {
  attachBrowserLifecycle,
  type SyncBrowserLifecycleTarget,
  type SyncDocumentLifecycleTarget,
} from './lifecycle';
import type {
  CommitDecision,
  KeptReason,
  OutboxRecord,
  OutboxStore,
  SavedBatch,
  StepRebuild,
} from './outbox';
import {
  createPresenceTracker,
  encodeSelectionToWire,
  type SyncRemoteCursor,
  type SyncRemotePointer,
  type SyncRemoteRecordSelection,
  type SyncRemoteReservation,
  type SyncRemoteViewport,
} from './presence';
import { previewOfChange, textOfChange } from './preview';
import {
  rebasedKept,
  refused,
  type SyncKeptAction,
  type SyncKeptResult,
} from './recovery';
import { remintIntroducedIds } from './scoped-origin';
import { type SyncClock, type SyncTransport, systemClock } from './transport';
import { createWriter, type SyncClientState } from './writer';

const AUTHORED_RECORD_SET_NAMES = new Set([
  'authored-contexts',
  'authored-events',
  'authored-meta',
  'authored-verdicts',
]);

const PLAIN_CLIENT_DECISIONS: SyncClientDecisions = Object.freeze({
  changesVerdicts: () => false,
  decisionOf: () => null,
  writesAuthored: () => false,
});

const resolveClientDecisions = (
  editor: AnyEditor,
  explicit?: SyncClientDecisions
): SyncClientDecisions => {
  const capability = explicit ?? getAuthoredSyncCapability(editor);

  if (capability) return capability;

  const compiled = getCompiledEditorSchema(editor);

  for (const setName of compiled.recordSets.keys()) {
    if (AUTHORED_RECORD_SET_NAMES.has(setName)) {
      throw new Error(
        `Sync editor schema declares authored record set "${setName}", so authored() must be installed on the editor.`
      );
    }
  }

  return PLAIN_CLIENT_DECISIONS;
};

/** One kept conflict item surfaced for user review (`apply`, `suggest`, or `discard`). */
export type SyncKeptItem = Readonly<{
  /** Lazily returns the stored canonical v4 change for lossless export. */
  exportChange: () => DocumentChangeJson;
  /** Opaque stable identifier (`<writerId>:<seq>`). */
  id: string;
  /** Single-line summary excerpt (<= 160 chars) or operation label. */
  preview: string;
  /** Lazily computes the rebased `{ before, after }` documents matching `apply`, or `null` when unavailable. */
  previewDocuments?: () => Readonly<{
    after: JsonEditorValue;
    before: JsonEditorValue;
  }> | null;
  /** Why this local batch could not merge automatically. */
  reason: KeptReason;
  /** Full uncompressed inserted plain text (one line per block; `''` if none). */
  text: string;
}>;

type SyncClientDecisions = Readonly<{
  commitAuthoredActors?: (
    step: Readonly<{
      after: JsonEditorValue;
      before: JsonEditorValue;
      change: DocumentChange;
    }>
  ) => CommitAuthoredActors;
  isCompoundWithdrawal?: (
    step: Readonly<{
      after: JsonEditorValue;
      before: JsonEditorValue;
      change: DocumentChange;
    }>,
    actor: string,
    schema: ReturnType<typeof getCompiledEditorSchema>
  ) => boolean;
  withdrawsOnlyActor?: (
    step: Readonly<{
      after: JsonEditorValue;
      before: JsonEditorValue;
      change: DocumentChange;
    }>,
    actor: string,
    schema: ReturnType<typeof getCompiledEditorSchema>
  ) => boolean;
  writesAuthored: (change: DocumentChange) => boolean;
  changesVerdicts: (change: DocumentChange) => boolean;
  decisionOf: SyncDecisionOf;
}>;

export type SyncClient = Readonly<{
  commitConditional: (
    input: Readonly<{
      change: DocumentChange;
      expectedHead: SharedRoomHead;
      view: AnyEditor;
    }>
  ) => Promise<SharedRoomConditionalCommitResult>;
  decide: (
    seq: number,
    action: SyncKeptAction,
    view: AnyEditor
  ) => Promise<SyncKeptResult>;
  decideById: (
    id: string,
    action: SyncKeptAction,
    view: AnyEditor
  ) => Promise<SyncKeptResult>;
  destroy: () => void;
  keptItems: () => readonly SyncKeptItem[];
  readCommitState: () => SharedRoomCommitState;
  readHead: () => SharedRoomHead | null;
  remoteCursor: (peer: string) => SyncRemoteCursor | null;
  remoteCursorIds: () => readonly string[];
  remoteCursors: () => readonly SyncRemoteCursor[];
  remoteFollowerIds: (targetPeer: string) => readonly string[];
  remotePointer: (peer: string, surface?: string) => SyncRemotePointer | null;
  remotePointerIds: (surface?: string) => readonly string[];
  remotePointers: (surface?: string) => readonly SyncRemotePointer[];
  remoteRecordSelection: (peer: string) => SyncRemoteRecordSelection | null;
  remoteRecordSelectionIds: () => readonly string[];
  remoteRecordSelections: () => readonly SyncRemoteRecordSelection[];
  remoteReservation: (peer: string) => SyncRemoteReservation | null;
  remoteReservationIds: () => readonly string[];
  remoteReservations: () => readonly SyncRemoteReservation[];
  remoteSpotlightIds: (surface?: string) => readonly string[];
  remoteViewport: (peer: string, surface?: string) => SyncRemoteViewport | null;
  remoteViewportIds: (surface?: string) => readonly string[];
  remoteViewports: (surface?: string) => readonly SyncRemoteViewport[];
  recover: () => Promise<void>;
  restart: () => void;
  setOnline: (online: boolean) => void;
  setPresenceFollow: (peer: string | null) => void;
  setPresenceMeta: (meta: SyncPresenceMeta | null) => void;
  setPresencePointer: (pointer: SyncPresencePointer | null) => void;
  setPresenceViewport: (viewport: SyncPresenceViewport | null) => void;
  state: () => SyncClientState & Readonly<{ draining: number }>;
  subscribe: (listener: () => void) => () => void;
  subscribeEvent: (listener: (event: SyncRoomEvent) => void) => () => void;
  subscribeRemoteCursor: (peer: string, listener: () => void) => () => void;
  subscribeRemoteCursorIds: (listener: () => void) => () => void;
  subscribeRemoteCursors: (listener: () => void) => () => void;
  subscribeRemoteFollowerIds: (
    targetPeer: string,
    listener: () => void
  ) => () => void;
  subscribeRemotePointer: (
    peer: string,
    listener: () => void,
    surface?: string
  ) => () => void;
  subscribeRemotePointerIds: (
    listener: () => void,
    surface?: string
  ) => () => void;
  subscribeRemotePointers: (
    listener: () => void,
    surface?: string
  ) => () => void;
  subscribeRemoteRecordSelection: (
    peer: string,
    listener: () => void
  ) => () => void;
  subscribeRemoteRecordSelectionIds: (listener: () => void) => () => void;
  subscribeRemoteRecordSelections: (listener: () => void) => () => void;
  subscribeRemoteReservation: (
    peer: string,
    listener: () => void
  ) => () => void;
  subscribeRemoteReservationIds: (listener: () => void) => () => void;
  subscribeRemoteReservations: (listener: () => void) => () => void;
  subscribeRemoteSelection: (peer: string, listener: () => void) => () => void;
  subscribeRemoteSpotlightIds: (
    listener: () => void,
    surface?: string
  ) => () => void;
  subscribeRemoteViewport: (
    peer: string,
    listener: () => void,
    surface?: string
  ) => () => void;
  subscribeRemoteViewportIds: (
    listener: () => void,
    surface?: string
  ) => () => void;
  subscribeRemoteViewports: (
    listener: () => void,
    surface?: string
  ) => () => void;
  whenSynced: () => Promise<void>;
}>;

type Writer = ReturnType<typeof createWriter>;

export class SyncOpenCancelledError extends Error {
  constructor() {
    super('Sync client open was cancelled before activation.');
    this.name = 'SyncOpenCancelledError';
  }
}

export type ClientOptions = Readonly<{
  actor: string;
  clock?: SyncClock;
  coalesceMs?: number;
  decisions?: SyncClientDecisions;
  delegatedActors?: readonly SyncDelegatedActorMatcher[];
  editor: AnyEditor;
  initial?: SyncDocumentSnapshot;
  initialOnline?: () => boolean;
  initialPresenceFollow?: () => string | undefined;
  initialPresenceMeta?: () => SyncPresenceMeta | undefined;
  initialPresencePointer?: () => SyncPresencePointer | undefined;
  initialPresenceViewport?: () => SyncPresenceViewport | undefined;
  isCancelled?: () => boolean;
  lifecycleDoc?: SyncDocumentLifecycleTarget | null;
  lifecycleWin?: SyncBrowserLifecycleTarget | null;
  locks: SyncLocks;
  onReady?: () => void;
  reopen?: string;
  room: string;
  runOwn?: <T>(fn: () => T) => T;
  runRestore?: <T>(fn: () => T) => T;
  store: OutboxStore;
  transport: SyncTransport;
}>;

const fitsIn =
  (editor: AnyEditor): Fits =>
  (before, change) => {
    try {
      editor.read.schema.assertDocument(before);

      const after = change.apply(before);

      void after;
      createEditorDocumentChangeBuilder(editor, before).applyCanonical(
        bindV4DocumentChange(change, before)
      );

      return true;
    } catch {
      return false;
    }
  };

const blocksOf = (value: JsonEditorValue) => {
  const { records: _records, ...blocks } = documentOf(value);

  return blocks;
};

const withMissingMutableRecordMeta = (
  editor: AnyEditor,
  records: RecordStore
): RecordStore => {
  const { recordSets } = getCompiledEditorSchema(editor);
  let next = records;

  for (const [setName, setSpec] of recordSets) {
    if (!setSpec.mutable) continue;
    for (const id of getRecordIds(records, setName)) {
      if (readRecordMeta(next, setName, id)) continue;
      next = applyRecordOps(
        next,
        recordPut(next, V4_RECORD_META_SET, recordMetaKey(setName, id), {
          baseWriteId: 'projected.0',
        })
      );
    }
  }

  return next;
};

const showsIn = (editor: AnyEditor, runOwn?: <T>(fn: () => T) => T) => {
  const show = (
    change: DocumentChange,
    diffed = false,
    policy: typeof REMOTE_UPDATE | typeof REMOTE_SNAPSHOT_UPDATE = REMOTE_UPDATE
  ) => {
    const beforeVersion = editor.read.runtime.snapshot().version;
    const owner = getEditorRuntimeOwner(editor);
    const run = () => {
      withRecordConstraintReplayExempt(() => {
        owner.update(policy, () => {
          if (diffed) {
            applyDocumentChange(owner, change);
          } else {
            applyUnnamedDocumentChange(owner, change);
          }
        });
      });
    };

    if (runOwn) {
      runOwn(run);
    } else {
      run();
    }

    const afterCommit = editor.read.lastCommit();

    return afterCommit !== null &&
      afterCommit.version === beforeVersion + 1 &&
      jsonEqual(afterCommit.changes.toJSON(), change.toJSON())
      ? 'exact'
      : 'rewritten';
  };
  let rewrote: Readonly<{
    asked: JsonEditorValue;
    shown: JsonEditorValue;
  }> | null = null;
  const showDocument = (
    document: JsonEditorValue,
    options?: Readonly<{ epochReset?: boolean; snapshot?: boolean }>
  ) => {
    const current = documentOf(editor.read.value());

    if (
      !options?.epochReset &&
      rewrote &&
      sameDocument(rewrote.asked, document) &&
      sameDocument(rewrote.shown, current)
    ) {
      return 'rewritten';
    }

    const target = withValueRecords(
      { ...document },
      withMissingMutableRecordMeta(editor, getValueRecords(document))
    );
    const change = documentChangeBetween(current, target, {
      isSetValued: setValuedIn(editor),
    });

    if (options?.epochReset) {
      const owner = getEditorRuntimeOwner(editor);
      const run = () => {
        withRecordConstraintReplayExempt(() => {
          owner.update(REMOTE_SNAPSHOT_UPDATE, (tx) => {
            if (!change.empty) {
              applyDocumentChange(owner, change);
            }
            tx.annotations.set(documentReplacement, true);
          });
        });
      };

      if (runOwn) {
        runOwn(run);
      } else {
        run();
      }

      const afterDoc = documentOf(editor.read.value());
      const shown = sameDocument(afterDoc, document) ? 'exact' : 'rewritten';

      rewrote =
        shown === 'rewritten' ? { asked: document, shown: afterDoc } : null;

      return shown;
    }

    if (change.empty) return 'exact';

    const shown = show(
      change,
      true,
      options?.snapshot ? REMOTE_SNAPSHOT_UPDATE : REMOTE_UPDATE
    );

    rewrote =
      shown === 'rewritten'
        ? { asked: document, shown: documentOf(editor.read.value()) }
        : null;

    return shown;
  };

  return { show, showDocument };
};

const noticeOutsideUpdate = (editor: AnyEditor, tell: () => void) => {
  let pending = false;
  let closed = false;
  const flush = () => {
    if (!pending) return;
    pending = false;
    withoutUpdateTagContext(editor, tell);
  };

  return {
    close: () => {
      closed = true;
      pending = false;
    },
    flush,
    flushOutermost: () => {
      if (!isEditorPublishingCommit(editor)) flush();
    },
    mark: () => {
      if (pending || closed) return;
      pending = true;
      queueMicrotask(flush);
    },
  };
};

const PRESENCE_THROTTLE_MS = 50;

const startClient = (
  {
    actor,
    clock = systemClock,
    coalesceMs,
    decisions,
    delegatedActors,
    editor,
    initialOnline,
    initialPresenceFollow,
    initialPresenceMeta,
    initialPresencePointer,
    initialPresenceViewport,
    lifecycleDoc,
    lifecycleWin,
    onReady,
    room,
    runOwn,
    runRestore,
    store,
    transport,
  }: ClientOptions,
  {
    adopted,
    initialProjected,
    opened,
    release,
    schema,
    seed,
    writerId,
  }: Readonly<{
    adopted: readonly ClaimedOutbox[];
    initialProjected: boolean;
    opened: OutboxRecord | null;
    release: SyncRelease;
    schema: string;
    seed: Readonly<{
      access?: SyncAccess;
      digest?: string;
      document: JsonEditorValue;
      epoch: string;
      projected?: true;
      source: 'ssr';
      version: number;
    }> | null;
    writerId: string;
  }>
): SyncClient => {
  const record: OutboxRecord = opened ?? {
    batches: [],
    confirmed: seed
      ? { document: seed.document, version: seed.version }
      : { document: documentOf(editor.read.value()), version: null },
    head: {
      actor,
      epoch: seed?.epoch ?? null,
      nextSeq: 1,
      offline: false,
      opened: clock.now(),
      ...(seed?.projected || initialProjected
        ? { projected: true as const }
        : {}),
      room,
      schema,
      stopped: false,
      writer: writerId,
    },
    rebuilds: [],
  };

  const listeners = new Set<() => void>();
  const eventListeners = new Set<(event: SyncRoomEvent) => void>();
  const syncWaiters = new Set<
    Readonly<{ reject: (error: Error) => void; resolve: () => void }>
  >();
  let destroyed = false;
  const currentState = () => {
    const primary = writer.state();
    let totalUnsent = primary.unsent;

    for (const other of draining.keys()) {
      totalUnsent += other.state().unsent;
    }

    return { ...primary, draining: draining.size, unsent: totalUnsent };
  };
  const settleSyncWaiters = () => {
    if (syncWaiters.size === 0) return;
    if (destroyed) {
      const error = new Error('Sync session was destroyed.');

      for (const waiter of [...syncWaiters]) {
        syncWaiters.delete(waiter);
        waiter.reject(error);
      }

      return;
    }

    const s = currentState();

    if (s.stopped !== null) {
      const reason =
        s.stopped.kind === 'join' ? s.stopped.reason : s.stopped.kind;
      const error = new Error(`Sync session stopped (${reason}).`);

      for (const waiter of [...syncWaiters]) {
        syncWaiters.delete(waiter);
        waiter.reject(error);
      }

      return;
    }
    if (s.offline) {
      const error = new Error('Sync session is offline.');

      for (const waiter of [...syncWaiters]) {
        syncWaiters.delete(waiter);
        waiter.reject(error);
      }

      return;
    }
    if (s.joined && s.caughtUp && s.unsent === 0) {
      for (const waiter of [...syncWaiters]) {
        syncWaiters.delete(waiter);
        waiter.resolve();
      }
    }
  };
  const notice = noticeOutsideUpdate(editor, () => {
    writerChanged();
    writer.send();
  });
  const changed = () => {
    settleSyncWaiters();
    if (destroyed) return;
    if (isEditorPublishingCommit(editor)) {
      notice.mark();
      return;
    }
    notifyObservers(editor, listeners, 'snapshot-listener', (listener) =>
      listener()
    );
  };
  const { show, showDocument } = showsIn(editor, runOwn ?? runRestore);
  const compiledSchema = getCompiledEditorSchema(editor);
  const resolvedDecisions = resolveClientDecisions(editor, decisions);
  const gridSpec = gridSchemaSpecOf(compiledSchema);
  const isSetValued = setValuedIn(editor);
  const rebaseOptions = { gridSpec, isSetValued };
  const judge = syncJudge(isSetValued);
  const decide = syncDecider(
    (step, submitActor) =>
      resolvedDecisions.decisionOf(step, submitActor ?? actor, compiledSchema),
    judge,
    rebaseOptions
  );
  const fits = fitsIn(editor);
  const asOpened = (document: JsonEditorValue) =>
    withValueRecords(
      { ...document },
      collectValueRecords(document, compiledSchema.recordSets)
    );
  const roomTakeBackOf = (logged: DocumentChange, before: JsonEditorValue) =>
    withoutRetainedRecordSets(logged.invert(before), compiledSchema.recordSets);
  const rebuild = (entry: StepRebuild) => {
    if ('forget' in entry) {
      forgetEditorHistoryStep(editor, entry.step);
    } else {
      const blocks = blocksOf(entry.base);

      replaceEditorUndoStep(
        editor,
        entry.step,
        bindV4DocumentChange(
          DocumentChange.fromJSON(entry.takeBack),
          entry.base
        ),
        (stepBase) => jsonEqual(blocksOf(stepBase), blocks)
      );
    }
  };

  const presence = createPresenceTracker();
  let localPresenceFollow: string | undefined = initialPresenceFollow?.();
  let localPresenceMeta: SyncPresenceMeta | undefined = initialPresenceMeta?.();
  let localPresencePointer: SyncPresencePointer | undefined =
    initialPresencePointer?.();
  let localPresenceViewport: SyncPresenceViewport | undefined =
    initialPresenceViewport?.();
  let lastSentPresence: string | null = null;
  let lastPresenceSentAt = Number.NEGATIVE_INFINITY;
  let cancelPresenceThrottle: (() => void) | null = null;
  let wasJoined = false;
  let cachedUnsentBatchesRef: readonly SavedBatch[] | null = null;
  let cachedUnsentChanges: readonly DocumentChange[] = [];
  let lastProjectedDoc: unknown = null;
  let lastProjectedBatches: readonly SavedBatch[] | null = null;
  const unsentOf = (): Readonly<{
    base: JsonEditorValue;
    changes: readonly DocumentChange[];
  }> => {
    const outbox = writer.outbox();

    if (outbox.batches !== cachedUnsentBatchesRef) {
      cachedUnsentBatchesRef = outbox.batches;
      cachedUnsentChanges = outbox.batches.flatMap((batch) =>
        batch.state === 'saved' || batch.state === 'sent'
          ? [DocumentChange.fromJSON(batch.change)]
          : []
      );
    }

    return {
      base: outbox.confirmed.document,
      changes: cachedUnsentChanges,
    };
  };
  const emitLocalPresenceNow = (force: boolean) => {
    if (destroyed) return;
    const { joined, offline, peer: ownPeer, stopped } = writer.state();

    if (!joined || offline || stopped) {
      lastSentPresence = null;

      return;
    }

    if (ownPeer !== undefined && localPresenceFollow === ownPeer) {
      localPresenceFollow = undefined;
    }

    const version = writer.outbox().confirmed.version ?? 0;
    const currentSelection = editor.read.selection.value();
    const wireSelection = encodeSelectionToWire(
      editor.read.value(),
      editor.read.selection(),
      editor.read.view.root()
    );
    let wireRecordSelection: SyncWireRecordSelection | undefined;

    if (currentSelection?.kind === 'record') {
      const declaredSet = getCompiledEditorSchema(editor).recordSets.get(
        currentSelection.recordSet
      );
      const hasScopeTags =
        declaredSet?.scopeTags !== undefined &&
        declaredSet.scopeTags.length > 0;

      if (declaredSet?.scope !== 'session' && !hasScopeTags) {
        const checked = readPresenceRecordSelection(currentSelection);

        if (checked) wireRecordSelection = checked;
      }
    }

    const buildPresenceFrame = (
      includeRecordSelection: boolean
    ): string | null =>
      encodePresenceClientFrame({
        ...(localPresenceFollow === undefined
          ? {}
          : { followPeerId: localPresenceFollow }),
        ...(localPresenceMeta === undefined ? {} : { meta: localPresenceMeta }),
        ...(localPresencePointer === undefined
          ? {}
          : { pointer: localPresencePointer }),
        ...(includeRecordSelection && wireRecordSelection !== undefined
          ? { recordSelection: wireRecordSelection }
          : {}),
        selection: wireSelection,
        version,
        ...(localPresenceViewport === undefined
          ? {}
          : { viewport: localPresenceViewport }),
      });

    // If the combined presence frame overflows SYNC_MAX_PRESENCE_BYTES, omit
    // only `recordSelection` so pointer, viewport, and text selection still send
    // and peers clear any prior record selection.
    const frame =
      buildPresenceFrame(true) ??
      (wireRecordSelection !== undefined ? buildPresenceFrame(false) : null);

    if (!frame) return;
    if (!force && frame === lastSentPresence) return;
    lastSentPresence = frame;
    lastPresenceSentAt = clock.now();
    writer.sendPresence(frame);
  };
  const sendLocalPresence = (force = false) => {
    if (destroyed) return;
    const { joined, offline, stopped } = writer.state();

    if (!joined || offline || stopped) {
      lastSentPresence = null;
      cancelPresenceThrottle?.();
      cancelPresenceThrottle = null;

      return;
    }
    if (force) {
      cancelPresenceThrottle?.();
      cancelPresenceThrottle = null;
      emitLocalPresenceNow(true);

      return;
    }

    const elapsed = clock.now() - lastPresenceSentAt;

    if (elapsed >= PRESENCE_THROTTLE_MS && cancelPresenceThrottle === null) {
      emitLocalPresenceNow(false);

      return;
    }
    if (cancelPresenceThrottle !== null) return;

    const waitMs = Math.max(1, PRESENCE_THROTTLE_MS - elapsed);

    cancelPresenceThrottle = clock.wait(waitMs, () => {
      cancelPresenceThrottle = null;
      emitLocalPresenceNow(false);
    });
  };

  const draining = new Map<Writer, SyncRelease>();
  const heldKept = new Map<
    string,
    Readonly<{ release: SyncRelease; writer: Writer }>
  >();
  const finish = (done: Writer, free: SyncRelease, skipPrune = false) => {
    void done.close(skipPrune ? { skipPrune: true } : undefined).then(free);
  };
  const finishDrains = () => {
    for (const [other, free] of draining) finish(other, free);
    draining.clear();
  };
  const finishHeldKept = () => {
    for (const { release: free, writer: other } of heldKept.values()) {
      finish(other, free);
    }
    heldKept.clear();
  };
  const gateDrainsOnEditor = () => {
    for (const other of draining.keys()) {
      const { joined, offline, stopped } = writer.state();

      if (stopped) {
        finishDrains();
        return;
      }
      if (!joined || offline) return;
      if (other.state().offline) other.setOffline(false);
      else other.connect();
    }
  };
  let wasProjected = false;
  const writerChanged = () => {
    const { joined, offline, stopped } = writer.state();
    const isProjected = writer.outbox().head.projected === true;

    if (joined && !wasJoined) {
      wasJoined = true;
      wasProjected = isProjected;
      sendLocalPresence(true);
    } else if ((!joined || offline || stopped) && wasJoined) {
      wasJoined = false;
      wasProjected = false;
      lastSentPresence = null;
      cancelPresenceThrottle?.();
      cancelPresenceThrottle = null;
      presence.clear();
    } else if (joined && wasProjected && !isProjected) {
      wasProjected = false;
      sendLocalPresence(true);
    } else {
      wasProjected = isProjected;
    }
    browserLifecycle?.syncBeforeUnload();
    gateDrainsOnEditor();
    changed();
  };

  let browserLifecycle: ReturnType<typeof attachBrowserLifecycle> | null = null;
  const { commitAuthoredActors } = resolvedDecisions;
  const isPlainEdit = commitAuthoredActors
    ? (
        step: Readonly<{
          after: JsonEditorValue;
          before: JsonEditorValue;
          change: DocumentChange;
        }>
      ) => commitAuthoredActors(step).hasPlainEdit
    : undefined;
  const configuredDelegated = normalizeDelegatedActorMatchers(delegatedActors);
  const delegatedWriters = new Map<string, string>();
  const delegatedMints = new Map<string, ElementIdMint>();

  const capabilities = () => computeSyncWireContract(editor, SYNC_RULES);

  const writer = createWriter({
    asOpened,
    capabilities,
    changed: writerChanged,
    clock,
    ...(coalesceMs === undefined ? {} : { coalesceMs }),
    compiledSchema,
    decide,
    deferInitialShow: Boolean(opened && !opened.head.offline),
    fits,
    fresh: !opened,
    gridSpec,
    initialAccess: seed?.access ?? (initialProjected ? 'read' : undefined),
    isComposing: () => isOwnerComposing(editor),
    isSetValued,
    judge,
    onConfirmedEntry: (entry, beforeDoc) => {
      const currentDoc = editor.read.value();
      const unsent = unsentOf();

      lastProjectedDoc = currentDoc;
      lastProjectedBatches = writer.outbox().batches;
      presence.recordConfirmedEntry(
        entry.version,
        DocumentChange.fromJSON(entry.change),
        beforeDoc,
        currentDoc,
        unsent.changes,
        unsent.base
      );
    },
    onDurabilityChange: () => {
      browserLifecycle?.syncBeforeUnload();
    },
    isPlainEdit,
    onDelegatedPruned: (actors) => {
      for (const name of actors) {
        delegatedWriters.delete(name);
        delegatedMints.delete(name);
      }
    },
    onEvent: (event) => {
      if (destroyed) return;
      withoutUpdateTagContext(editor, () => {
        notifyObservers(
          editor,
          eventListeners,
          'snapshot-listener',
          (listener) => {
            listener(event);
          }
        );
      });
    },
    onPresence: (frame) => {
      if (!presence.needsCursorProjection(frame)) {
        presence.handleFrame(frame);

        return;
      }

      const currentDoc = editor.read.value();
      const unsent = unsentOf();

      if (frame.type === 'presence_state') {
        lastProjectedDoc = currentDoc;
        lastProjectedBatches = writer.outbox().batches;
      }
      presence.handleFrame(frame, currentDoc, unsent.changes, unsent.base);
    },
    onProjectedGrant: () => {
      presence.clearPointers();
    },
    onSnapshot: (_doc, version) => {
      const currentDoc = editor.read.value();
      const unsent = unsentOf();

      lastProjectedDoc = currentDoc;
      lastProjectedBatches = writer.outbox().batches;
      presence.recordSnapshot(version, currentDoc, unsent.changes, unsent.base);
    },
    rebuild,
    record,
    schema,
    ...(seed?.digest === undefined ? {} : { seedDigest: seed.digest }),
    seedSource: seed?.source ?? null,
    show,
    showDocument,
    store,
    subscribeComposing: (listener) =>
      subscribeOwnerComposition(editor, listener),
    takeBack: roomTakeBackOf,
    touchesComposition: (doc, change) =>
      doesChangeIntersectComposition(
        doc,
        change,
        getOwnerCompositionScope(editor)
      ),
    transport,
    writesAuthored: resolvedDecisions.writesAuthored,
  });

  for (const claimed of adopted) {
    const adoptedId = claimed.record.head.writer;
    const hasUnsent = claimed.record.batches.some(
      (batch) => batch.state !== 'kept'
    );
    const isStoppedRecord =
      claimed.record.head.stopped ||
      (claimed.record.head.projected === true && !hasUnsent) ||
      (claimed.record.head.schema !== undefined &&
        claimed.record.head.schema !== schema);
    const other: Writer = createWriter({
      asOpened,
      capabilities,
      changed: () => {
        const { stopped, unsent } = other.state();

        if (draining.has(other) && (stopped || unsent === 0)) {
          draining.delete(other);
          browserLifecycle?.syncBeforeUnload();
          if (stopped) {
            other.keepUnsentOnStop();
          }

          const hasKept = other
            .outbox()
            .batches.some((batch) => batch.state === 'kept');

          if (hasKept) {
            other.setOffline(true);
            heldKept.set(adoptedId, {
              release: claimed.release,
              writer: other,
            });
          } else {
            finish(other, claimed.release);
          }
        }
        changed();
      },
      compiledSchema,
      decide,
      fits,
      fresh: false,
      gridSpec,
      isPlainEdit,
      isSetValued,
      judge,
      onDurabilityChange: () => {
        browserLifecycle?.syncBeforeUnload();
      },
      record: claimed.record,
      schema,
      show: () => 'exact',
      showDocument: () => 'exact',
      store,
      takeBack: roomTakeBackOf,
      transport,
      writesAuthored: resolvedDecisions.writesAuthored,
    });

    if (isStoppedRecord) {
      other.setOffline(true);
      if (hasUnsent) {
        other.keepUnsentOnStop();
      }
      if (other.outbox().batches.some((batch) => batch.state === 'kept')) {
        heldKept.set(adoptedId, { release: claimed.release, writer: other });
      } else {
        finish(other, claimed.release);
      }
    } else if (hasUnsent) {
      draining.set(other, claimed.release);
    } else if (claimed.record.batches.length > 0) {
      heldKept.set(adoptedId, { release: claimed.release, writer: other });
    } else {
      finish(other, claimed.release);
    }
  }

  for (const entry of writer.rebuilds()) rebuild(entry);

  const isConfiguredDelegated = (name: string): boolean =>
    matchesDelegatedActorMatcher(configuredDelegated, actor, name);

  const getOrCreateDelegatedWriter = (name: string): string | undefined => {
    if (!isConfiguredDelegated(name)) return undefined;

    let delegatedWriter = delegatedWriters.get(name);

    if (delegatedWriter === undefined) {
      const delegatedHead = writer.outbox().head.delegated;

      delegatedWriter =
        delegatedHead && Object.hasOwn(delegatedHead, name)
          ? (delegatedHead[name]?.writer ?? uuidForClock(clock))
          : uuidForClock(clock);
      delegatedWriters.set(name, delegatedWriter);
    }

    return delegatedWriter;
  };

  const getOrCreateDelegatedMint = (
    name: string
  ): ElementIdMint | undefined => {
    if (!isConfiguredDelegated(name)) return undefined;

    let mint = delegatedMints.get(name);

    if (mint === undefined) {
      mint = createElementIdMint();
      delegatedMints.set(name, mint);
    }

    return mint;
  };

  const routeDelegated = (
    change: DocumentChange,
    before: JsonEditorValue,
    after: JsonEditorValue
  ): Readonly<{ actor: string; writer: string }> | undefined => {
    const activeViewAuthor = getViewAuthor(getAuthoredUpdateView(editor));
    const onDelegatedView =
      activeViewAuthor !== undefined && isConfiguredDelegated(activeViewAuthor);

    if (
      activeViewAuthor !== undefined &&
      activeViewAuthor !== actor &&
      !onDelegatedView
    ) {
      throw new Error(
        `Delegated actor "${activeViewAuthor}" is not configured in sync({ delegatedActors }).`
      );
    }

    if (configuredDelegated.length === 0) return undefined;

    if (!resolvedDecisions.commitAuthoredActors) {
      if (onDelegatedView && activeViewAuthor !== undefined) {
        const delegatedWriter = getOrCreateDelegatedWriter(activeViewAuthor);

        if (delegatedWriter !== undefined) {
          return { actor: activeViewAuthor, writer: delegatedWriter };
        }
      }

      return undefined;
    }

    if (resolvedDecisions.changesVerdicts(change)) {
      if (onDelegatedView && activeViewAuthor !== undefined) {
        const delegatedWriter = getOrCreateDelegatedWriter(activeViewAuthor);

        if (
          delegatedWriter !== undefined &&
          resolvedDecisions.withdrawsOnlyActor?.(
            { after, before, change },
            activeViewAuthor,
            compiledSchema
          )
        ) {
          return {
            actor: activeViewAuthor,
            writer: delegatedWriter,
          };
        }

        throw new Error(
          'A delegated actor view cannot write authored verdicts.'
        );
      }

      return undefined;
    }

    const info = resolvedDecisions.commitAuthoredActors({
      after,
      before,
      change,
    });
    const mutatedActors = info.mutatedActors ?? info.actors;
    const mintedDelegated = info.mintedActors.filter((name) =>
      isConfiguredDelegated(name)
    );

    if (info.mintedActors.length > 1 && mintedDelegated.length > 0) {
      throw new Error(
        'A single commit cannot mix human and delegated actor writes.'
      );
    }
    if (info.mintedActors.length === 1) {
      const [only] = info.mintedActors;

      if (onDelegatedView && only !== activeViewAuthor) {
        throw new Error(
          'A delegated actor view cannot mint claims for another actor.'
        );
      }

      const delegatedWriter =
        only === undefined ? undefined : getOrCreateDelegatedWriter(only);

      if (only !== undefined && delegatedWriter !== undefined) {
        const mutatesOtherActor = mutatedActors.some((name) => name !== only);

        if (info.hasPlainEdit || mutatesOtherActor) {
          throw new Error(
            'A single commit cannot mix human and delegated actor writes.'
          );
        }

        return { actor: only, writer: delegatedWriter };
      }
      if (onDelegatedView) {
        throw new Error(
          'A delegated actor view cannot mint claims for another actor.'
        );
      }

      return undefined;
    }

    if (onDelegatedView && activeViewAuthor !== undefined) {
      const mutatesOtherActor = mutatedActors.some(
        (name) => name !== activeViewAuthor
      );
      const referencesOtherDelegate = info.actors.some(
        (name) => name !== activeViewAuthor && isConfiguredDelegated(name)
      );
      const foreignOnlyActors =
        info.actors.length > 0 && !info.actors.includes(activeViewAuthor);

      if (mutatesOtherActor || referencesOtherDelegate || foreignOnlyActors) {
        throw new Error(
          'A single commit cannot mix human and delegated actor writes.'
        );
      }
      if (info.hasPlainEdit && mutatedActors.length > 0) {
        throw new Error(
          'A single commit cannot mix plain edits and authored suggestion marks.'
        );
      }

      const delegatedWriter = getOrCreateDelegatedWriter(activeViewAuthor);

      if (
        delegatedWriter !== undefined &&
        (mutatedActors.length === 0 ||
          (!info.hasPlainEdit &&
            mutatedActors.length === 1 &&
            mutatedActors[0] === activeViewAuthor))
      ) {
        return {
          actor: activeViewAuthor,
          writer: delegatedWriter,
        };
      }
    }

    return undefined;
  };

  const save = (
    commit: EditorCommit,
    before: JsonEditorValue,
    after: JsonEditorValue,
    delegated?: Readonly<{ actor: string; writer: string }>
  ) => {
    const submitActor = delegated?.actor ?? actor;
    const verdicts = resolvedDecisions.changesVerdicts(commit.changes);
    const compoundWithdrawal =
      !verdicts &&
      resolvedDecisions.isCompoundWithdrawal?.(
        { after, before, change: commit.changes },
        submitActor,
        compiledSchema
      ) === true;
    const tracksOrigin = verdicts || compoundWithdrawal;
    const touchesGrid =
      !tracksOrigin &&
      stepsTouchGrid(getV4Steps(commit.changes), before, after, gridSpec);
    const step = (
      verdicts || touchesGrid
        ? mintEditorCommitHistoryStep
        : readEditorCommitHistoryStep
    )(editor, commit);
    const decision: CommitDecision | null = !tracksOrigin
      ? null
      : compoundWithdrawal || !step || step.how === 'merge'
        ? { kind: 'made', step: null }
        : { kind: step.how === 'push' ? 'made' : step.how, step: step.id };
    const historyStep =
      touchesGrid && step?.how === 'push' ? step.id : undefined;

    writer.saveCommit(
      commit.changes,
      decision,
      step?.how === 'merge' ? step.id : null,
      delegated,
      historyStep
    );
    notice.mark();
  };
  const findAdoptedWriter = (targetId: string): Writer | undefined => {
    const heldEntry = heldKept.get(targetId);

    if (heldEntry) return heldEntry.writer;
    for (const other of draining.keys()) {
      if (other.outbox().head.writer === targetId) return other;
    }

    return undefined;
  };

  const gate = openLandingGate({
    capture: (commit, change, before, after) => {
      const delegated = change.empty
        ? undefined
        : routeDelegated(change, before, after);
      const rebuilds = isEditorHistoryRestore(editor, commit)
        ? writer.rebuilds()
        : [];

      if (change.empty && rebuilds.length === 0) return undefined;

      return () => {
        if (!change.empty) save(commit, before, after, delegated);
        for (const entry of rebuilds) rebuild(entry);
      };
    },
    editor,
    install: (prepared) => {
      const revision = writer.land(prepared);

      if (revision === null) return null;
      if (prepared.also) {
        const adoptedWriter = findAdoptedWriter(prepared.also.writer);

        for (const seq of prepared.also.drop) {
          adoptedWriter?.dropLocal(seq);
        }
      }
      notice.mark();

      return revision;
    },
    keptAt: (seq, sourceWriter) => {
      const target = sourceWriter ? findAdoptedWriter(sourceWriter) : writer;

      return target?.outbox().batches.find((batch) => batch.seq === seq);
    },
    prepare: (seq, change, sourceWriter, delegated) => {
      if (!sourceWriter) return writer.prepareLand(seq, change, delegated);

      const target = findAdoptedWriter(sourceWriter);
      const outbox = target?.outbox();
      const targetBatch = outbox?.batches.find((batch) => batch.seq === seq);

      if (!outbox || targetBatch?.state !== 'kept') {
        throw new Error(`The outbox keeps no batch ${seq}.`);
      }

      const prune = outbox.batches.length === 1;

      return writer.prepareAdoptedLand(
        {
          drop: [seq],
          ...(prune ? { prune: true as const } : {}),
          writer: sourceWriter,
        },
        change,
        delegated
      );
    },
    stop: () => {
      notice.mark();
      writer.halt();
    },
  });
  const stop = editor.subscribeCommit(notice.flushOutermost);
  const stopSelection = subscribe(editor, () => {
    if (destroyed) return;
    if (presence.remoteCursorIds().length > 0) {
      const currentDoc = editor.read.value();
      const currentBatches = writer.outbox().batches;

      if (
        currentDoc !== lastProjectedDoc ||
        currentBatches !== lastProjectedBatches
      ) {
        lastProjectedDoc = currentDoc;
        lastProjectedBatches = currentBatches;
        const unsent = unsentOf();

        presence.reproject(currentDoc, unsent.changes, unsent.base);
      }
    }
    sendLocalPresence();
  });
  browserLifecycle = attachBrowserLifecycle({
    ...(lifecycleDoc === undefined ? {} : { doc: lifecycleDoc }),
    onForeground: () => {
      writer.ping();
    },
    onOnline: () => {
      writer.wake();
    },
    onPageHide: () => {
      writer.flushCoalesced();
    },
    shouldWarnBeforeUnload: () => {
      if (destroyed) return false;
      if (writer.state().unsent > 0) return true;
      for (const other of draining.keys()) {
        if (other.state().unsent > 0) return true;
      }

      return false;
    },
    ...(lifecycleWin === undefined ? {} : { win: lifecycleWin }),
  });
  const resumePlacement = suspendMovePlacement(getEditorRuntimeOwner(editor));
  const unbindRoom = bindSharedRoom(editor);
  const stopWriterScope = registerSyncWriterScope(editor, (name) =>
    name === actor ? writerId : (getOrCreateDelegatedWriter(name) ?? null)
  );
  const stopActorMint = registerSyncActorElementMint(
    editor,
    (name) => getOrCreateDelegatedMint(name) ?? null
  );

  const detach = () => {
    browserLifecycle?.dispose();
    browserLifecycle = null;
    cancelPresenceThrottle?.();
    cancelPresenceThrottle = null;
    stopSelection();
    stop();
    resumePlacement();
    stopActorMint();
    stopWriterScope();
    unbindRoom();
    gate.release();
    presence.clear();
  };
  const teardown = () => {
    detach();
    finish(writer, release);
    finishDrains();
    finishHeldKept();
  };
  let landing = false;
  const landNow = (next: Landing, view: AnyEditor) => {
    landing = true;
    try {
      return gate.land(next, view);
    } finally {
      landing = false;
      if (destroyed) teardown();
    }
  };

  const viewOf = (view: AnyEditor) =>
    getEditorRuntimeOwner(view) === getEditorRuntimeOwner(editor) &&
    getEditorLifetime(view) !== 'destroyed';

  const proposing = (view: AnyEditor) => {
    const authored = readAuthoredView(view);

    return (
      authored !== undefined &&
      'intent' in authored &&
      authored.intent === 'propose'
    );
  };

  const delegatedForView = (
    view: AnyEditor,
    required: 'edit' | 'write'
  ):
    | Readonly<{
        delegated?: Readonly<{ actor: string; writer: string }>;
        ok: true;
      }>
    | Readonly<{ ok: false }> => {
    const viewAuthor = getViewAuthor(view);
    const policy = readEditorSyncPolicy(view, viewAuthor);

    if (required === 'edit') {
      if (policy?.access !== undefined && policy.access !== 'edit') {
        return { ok: false };
      }
    } else if (policy?.access === 'read') {
      return { ok: false };
    }

    if (viewAuthor === undefined || viewAuthor === actor) {
      return { ok: true };
    }

    const delegatedWriter = getOrCreateDelegatedWriter(viewAuthor);

    if (!delegatedWriter) return { ok: false };
    if (policy === undefined) return { ok: false };

    return {
      delegated: { actor: viewAuthor, writer: delegatedWriter },
      ok: true,
    };
  };

  const decideNow = (
    seq: number,
    action: SyncKeptAction,
    view: AnyEditor
  ): SyncKeptResult => {
    const kept = writer.outbox().batches.find((batch) => batch.seq === seq);

    if (destroyed || writer.state().stopped) return refused('stopped');
    if (kept?.state !== 'kept') return refused('missing');
    if (!viewOf(view)) return refused('view');
    if (action === 'discard') {
      writer.discard(seq);
      notice.mark();

      return { status: 'discarded' };
    }
    if (kept.decision) return refused('decision');
    if (action === 'suggest') {
      if (readAuthoredView(editor) === undefined) return refused('suggesting');
      if (writer.state().access === 'read') {
        return refused('blocked');
      }
    } else if (proposing(view)) {
      return refused('suggesting');
    }

    const route = delegatedForView(
      view,
      action === 'suggest' ? 'write' : 'edit'
    );

    if (!route.ok) return refused('blocked');

    const coldMergeContext = () => {
      const schemaApi: Readonly<{
        assertDocument: (
          doc: Parameters<typeof editor.read.schema.assertDocument>[0]
        ) => void;
      }> = editor.read.schema;

      return {
        schema: getCompiledEditorSchema(editor),
        validateDocument: (
          doc: Parameters<typeof editor.read.schema.assertDocument>[0]
        ) => {
          schemaApi.assertDocument(doc);
        },
      };
    };
    const rebased = rebasedKept(
      writer.outbox(),
      kept,
      resolvedDecisions.writesAuthored,
      rebaseOptions,
      coldMergeContext()
    );

    if ('refused' in rebased) return refused(rebased.refused);
    if (rebased.authored) return refused('suggesting');
    if (sameDocument(rebased.draft, rebased.view)) return refused('unchanged');
    if (!sameDocument(editor.read.value(), rebased.view)) {
      return refused('stale');
    }

    const decideMint = route.delegated
      ? (getOrCreateDelegatedMint(route.delegated.actor) ??
        getCompiledEditorSchema(editor).elementIdMint)
      : getCompiledEditorSchema(editor).elementIdMint;
    const freshChange = remintIntroducedIds(rebased.change, rebased.view, () =>
      decideMint.next()
    );
    const freshDraft =
      freshChange === rebased.change
        ? rebased.draft
        : freshChange.apply(rebased.view);
    const landingView =
      action === 'suggest' && !proposing(view)
        ? createAuthoredEditorView(view, { authored: { intent: 'propose' } })
        : view;

    const { landedSeq, refusal, thrown, verdict } = landNow(
      {
        change: freshChange,
        ...(route.delegated ? { delegated: route.delegated } : {}),
        draft: freshDraft,
        head: rebased.view,
        kept,
        mode: action === 'suggest' ? 'suggest' : 'apply',
        seq,
      },
      landingView
    );

    if (landedSeq !== undefined) {
      return {
        seq: landedSeq,
        status: action === 'suggest' ? 'suggested' : 'applied',
        ...(thrown ? { threw: true } : {}),
      };
    }
    if (
      verdict === 'failed' ||
      verdict === 'rewritten' ||
      verdict === 'stopped'
    ) {
      return refused(verdict);
    }
    if (verdict === null && refusal === undefined && !thrown) {
      return refused('rewritten');
    }
    if (refusal !== undefined) publishEditorRefusal(editor, refusal);

    return refused('blocked', thrown !== null);
  };

  const keptIdOf = (wId: string, seq: number) => `${wId}:${seq}`;
  const keptItemCache = new WeakMap<SavedBatch, SyncKeptItem>();

  const itemOfKeptBatch = (
    targetId: string,
    targetWriter: Writer,
    batch: Extract<SavedBatch, { state: 'kept' }>
  ): SyncKeptItem => {
    const cached = keptItemCache.get(batch);

    if (cached) return cached;

    const text = textOfChange(batch.change);
    const item: SyncKeptItem = Object.freeze({
      exportChange: () => cloneValue(batch.change),
      id: keptIdOf(targetId, batch.seq),
      preview: previewOfChange(batch.change, text),
      previewDocuments: () => {
        if (destroyed) return null;
        const outbox = targetWriter.outbox();
        const liveBatch = outbox.batches.find(
          (entry) => entry.state === 'kept' && entry.seq === batch.seq
        );

        if (liveBatch?.state !== 'kept') return null;

        const schemaApi: Readonly<{
          assertDocument: (
            doc: Parameters<typeof editor.read.schema.assertDocument>[0]
          ) => void;
        }> = editor.read.schema;
        const rebased = rebasedKept(
          outbox,
          liveBatch,
          resolvedDecisions.writesAuthored,
          rebaseOptions,
          {
            schema: getCompiledEditorSchema(editor),
            validateDocument: (doc) => {
              schemaApi.assertDocument(doc);
            },
          }
        );

        if ('refused' in rebased || rebased.authored) return null;

        const currentDoc = documentOf(editor.read.value());

        if (sameDocument(currentDoc, rebased.view)) {
          return { after: rebased.draft, before: rebased.view };
        }
        try {
          const drift = documentChangeBetween(rebased.view, currentDoc, {
            isSetValued,
          });
          const moved = rebaseOver(
            [drift],
            rebased.change,
            rebased.view,
            rebaseOptions
          );

          if (moved.kind !== 'rebased') return null;

          return {
            after: moved.change.apply(currentDoc),
            before: currentDoc,
          };
        } catch {
          return null;
        }
      },
      reason: batch.reason,
      text,
    });

    keptItemCache.set(batch, item);

    return item;
  };

  const collectKeptItems = (): readonly SyncKeptItem[] => {
    const items: SyncKeptItem[] = [];
    const appendFrom = (targetWriter: Writer) => {
      const outbox = targetWriter.outbox();
      const targetId = outbox.head.writer;

      for (const batch of outbox.batches) {
        if (batch.state !== 'kept') continue;
        items.push(itemOfKeptBatch(targetId, targetWriter, batch));
      }
    };

    appendFrom(writer);
    for (const other of draining.keys()) appendFrom(other);
    for (const { writer: other } of heldKept.values()) appendFrom(other);

    return items;
  };

  const decideAdoptedNow = (
    targetId: string,
    seq: number,
    action: SyncKeptAction,
    view: AnyEditor
  ): SyncKeptResult => {
    const heldEntry = heldKept.get(targetId);
    const targetWriter = findAdoptedWriter(targetId);

    if (destroyed || writer.state().stopped) return refused('stopped');
    if (!targetWriter) return refused('missing');

    const kept = targetWriter
      .outbox()
      .batches.find((batch) => batch.seq === seq);

    if (kept?.state !== 'kept') return refused('missing');
    if (!viewOf(view)) return refused('view');

    const releaseIfEmpty = (durable: Promise<void>, skipPrune: boolean) => {
      if (
        heldEntry &&
        heldKept.get(targetId) === heldEntry &&
        heldEntry.writer.state().unsent === 0 &&
        heldEntry.writer.state().kept.length === 0
      ) {
        heldKept.delete(targetId);
        void durable.then(() => {
          finish(heldEntry.writer, heldEntry.release, skipPrune);
        });
      }
    };

    if (action === 'discard') {
      const rev = targetWriter.discard(seq);

      releaseIfEmpty(targetWriter.waitDurable(rev), false);
      notice.mark();

      return { status: 'discarded' };
    }

    if (kept.decision) return refused('decision');
    if (action === 'suggest') {
      if (readAuthoredView(editor) === undefined) return refused('suggesting');
      if (writer.state().access === 'read') {
        return refused('blocked');
      }
    } else if (proposing(view)) {
      return refused('suggesting');
    }

    const route = delegatedForView(
      view,
      action === 'suggest' ? 'write' : 'edit'
    );

    if (!route.ok) return refused('blocked');

    const adoptedSchemaApi: Readonly<{
      assertDocument: (
        doc: Parameters<typeof editor.read.schema.assertDocument>[0]
      ) => void;
    }> = editor.read.schema;
    const rebased = rebasedKept(
      targetWriter.outbox(),
      kept,
      resolvedDecisions.writesAuthored,
      rebaseOptions,
      {
        schema: getCompiledEditorSchema(editor),
        validateDocument: (doc) => {
          adoptedSchemaApi.assertDocument(doc);
        },
      }
    );

    if ('refused' in rebased) return refused(rebased.refused);
    if (rebased.authored) return refused('suggesting');
    if (sameDocument(rebased.draft, rebased.view)) return refused('unchanged');

    const currentDoc = documentOf(editor.read.value());
    let targetChange = rebased.change;
    let targetHead = rebased.view;
    let targetDraft = rebased.draft;

    if (!sameDocument(currentDoc, rebased.view)) {
      try {
        const drift = documentChangeBetween(rebased.view, currentDoc, {
          isSetValued,
        });
        const moved = rebaseOver(
          [drift],
          rebased.change,
          rebased.view,
          rebaseOptions
        );

        if (moved.kind !== 'rebased') return refused('conflict');
        targetChange = moved.change;
        targetHead = currentDoc;
        targetDraft = targetChange.apply(currentDoc);
        if (sameDocument(targetDraft, currentDoc)) return refused('unchanged');
      } catch {
        return refused('conflict');
      }
    }

    const adoptedMint = route.delegated
      ? (getOrCreateDelegatedMint(route.delegated.actor) ??
        getCompiledEditorSchema(editor).elementIdMint)
      : getCompiledEditorSchema(editor).elementIdMint;
    const freshChange = remintIntroducedIds(targetChange, targetHead, () =>
      adoptedMint.next()
    );
    const freshDraft =
      freshChange === targetChange
        ? targetDraft
        : freshChange.apply(targetHead);
    const landingView =
      action === 'suggest' && !proposing(view)
        ? createAuthoredEditorView(view, { authored: { intent: 'propose' } })
        : view;

    const { landedRevision, landedSeq, refusal, thrown, verdict } = landNow(
      {
        change: freshChange,
        ...(route.delegated ? { delegated: route.delegated } : {}),
        draft: freshDraft,
        head: targetHead,
        kept,
        mode: action === 'suggest' ? 'suggest' : 'apply',
        seq,
        sourceWriter: targetId,
      },
      landingView
    );

    if (landedSeq !== undefined) {
      releaseIfEmpty(
        landedRevision === undefined
          ? Promise.resolve()
          : writer.waitDurable(landedRevision),
        true
      );

      return {
        seq: landedSeq,
        status: action === 'suggest' ? 'suggested' : 'applied',
        ...(thrown ? { threw: true } : {}),
      };
    }
    if (
      verdict === 'failed' ||
      verdict === 'rewritten' ||
      verdict === 'stopped'
    ) {
      return refused(verdict);
    }
    if (verdict === null && refusal === undefined && !thrown) {
      return refused('rewritten');
    }
    if (refusal !== undefined) publishEditorRefusal(editor, refusal);

    return refused('blocked', thrown !== null);
  };

  const decideByIdNow = (
    id: string,
    action: SyncKeptAction,
    view: AnyEditor
  ): SyncKeptResult => {
    const splitAt = id.lastIndexOf(':');

    if (splitAt <= 0) return refused('missing');

    const targetId = id.slice(0, splitAt);
    const seq = Number(id.slice(splitAt + 1));

    if (!Number.isSafeInteger(seq) || seq <= 0) return refused('missing');
    if (targetId === writerId) return decideNow(seq, action, view);

    return decideAdoptedNow(targetId, seq, action, view);
  };

  let deciding: Promise<unknown> = Promise.resolve();

  try {
    if (!writer.state().deferredShow) {
      onReady?.();
    }
    const online = initialOnline?.();

    if (online === false) {
      writer.setOffline(true);
    } else if (online === true && record.head.offline) {
      writer.setOffline(false);
    } else {
      writer.connect();
    }
  } catch (error) {
    notice.close();
    detach();
    throw error;
  }

  return {
    commitConditional: ({ change, expectedHead, view }) => {
      if (destroyed) {
        return Promise.resolve({ kind: 'blocked', reason: 'room-unavailable' });
      }
      if (!viewOf(view)) {
        return Promise.resolve({ kind: 'blocked', reason: 'write-policy' });
      }

      const route = delegatedForView(view, 'edit');

      if (!route.ok) {
        return Promise.resolve({ kind: 'blocked', reason: 'write-policy' });
      }

      return writer.submitConditional({
        change,
        ...(route.delegated ? { delegated: route.delegated } : {}),
        expectedHead,
        onApply: (logged, targetDoc, isolate) => {
          const owner = getEditorRuntimeOwner(editor);
          const canLocalIsolate =
            isolate &&
            !editor.read.view.isReadOnly() &&
            !view.read.view.isReadOnly() &&
            !proposing(view);
          let converged = false;

          if (canLocalIsolate) {
            const run = () => {
              withoutUpdateTagContext(editor, () =>
                withAuthoredUpdateView(editor, view, () =>
                  gate.suppressCapture(() => {
                    getEditorRuntime(editor).update(
                      (tx) => {
                        tx.annotations.set(syncInternalConverge, true);
                        applyDocumentChange(owner, logged);
                      },
                      {
                        skipCorrections: true,
                        tags: [
                          'history-isolate',
                          'skip-dom-selection',
                          'skip-selection-focus',
                          'skip-scroll-into-view',
                        ],
                      }
                    );

                    converged = sameDocument(
                      documentOf(editor.read.value()),
                      targetDoc
                    );
                  })
                )
              );
            };

            try {
              if (runOwn) runOwn(run);
              else run();
            } catch {
              converged = false;
            }
          }

          if (!converged) {
            showDocument(targetDoc);
            if (!sameDocument(documentOf(editor.read.value()), targetDoc)) {
              const current = documentOf(editor.read.value());
              const target = withValueRecords(
                { ...targetDoc },
                getValueRecords(targetDoc)
              );
              const diff = documentChangeBetween(current, target, {
                isSetValued: setValuedIn(editor),
              });

              if (!diff.empty) {
                const forceShow = () => {
                  withoutUpdateTagContext(editor, () =>
                    gate.suppressCapture(() => {
                      getEditorRuntime(editor).update(
                        () => {
                          applyDocumentChange(owner, diff);
                        },
                        {
                          ignoreGuardRefusals: true,
                          skipCorrections: true,
                          tags: REMOTE_UPDATE.tags,
                        }
                      );
                    })
                  );
                };

                if (runOwn) runOwn(forceShow);
                else forceShow();
              }
            }
          }
        },
      });
    },
    decide: (seq, action, view) => {
      const decided = deciding.then(() => {
        try {
          return decideNow(seq, action, view);
        } finally {
          notice.flush();
        }
      });

      deciding = decided.catch(() => {});

      return decided;
    },
    decideById: (id, action, view) => {
      const decided = deciding.then(() => {
        try {
          return decideByIdNow(id, action, view);
        } finally {
          notice.flush();
        }
      });

      deciding = decided.catch(() => {});

      return decided;
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      settleSyncWaiters();
      notice.close();
      if (!landing) teardown();
    },
    keptItems: collectKeptItems,
    readCommitState: () =>
      destroyed ? { kind: 'unavailable' } : writer.readCommitState(),
    readHead: () => (destroyed ? null : writer.readHead()),
    remoteCursor: presence.remoteCursor,
    remoteCursorIds: presence.remoteCursorIds,
    remoteCursors: presence.remoteCursors,
    remoteFollowerIds: presence.remoteFollowerIds,
    remotePointer: presence.remotePointer,
    remotePointerIds: presence.remotePointerIds,
    remotePointers: presence.remotePointers,
    remoteRecordSelection: presence.remoteRecordSelection,
    remoteRecordSelectionIds: presence.remoteRecordSelectionIds,
    remoteRecordSelections: presence.remoteRecordSelections,
    remoteReservation: presence.remoteReservation,
    remoteReservationIds: presence.remoteReservationIds,
    remoteReservations: presence.remoteReservations,
    remoteSpotlightIds: presence.remoteSpotlightIds,
    remoteViewport: presence.remoteViewport,
    remoteViewportIds: presence.remoteViewportIds,
    remoteViewports: presence.remoteViewports,
    recover: () => {
      const recovered = deciding.then(() => writer.recover());

      deciding = recovered.catch(() => {});

      return recovered;
    },
    restart: () => {
      if (destroyed) return;
      writer.restart();
      gateDrainsOnEditor();
    },
    setOnline: (online) => {
      writer.setOffline(!online);
      if (online) return;
      for (const other of draining.keys()) other.setOffline(true);
    },
    setPresenceFollow: (peer) => {
      let nextFollow: string | undefined;

      if (peer !== null) {
        const parsed = readPresenceFollowPeerId(peer);

        if (!parsed) {
          throw new TypeError('Invalid sync presence followPeerId.');
        }
        const ownPeer = writer.state().peer;

        if (ownPeer !== undefined && parsed === ownPeer) {
          throw new RangeError('Cannot follow own sync peer ID.');
        }
        nextFollow = parsed;
      }
      if (localPresenceFollow === nextFollow) {
        return;
      }
      localPresenceFollow = nextFollow;
      sendLocalPresence(false);
    },
    setPresenceMeta: (meta) => {
      let nextMeta: SyncPresenceMeta | undefined;

      if (meta !== null) {
        const parsed = readPresenceMeta(meta);

        if (!parsed) {
          throw new TypeError(
            'Invalid or oversized sync presence metadata (max 256 bytes).'
          );
        }
        nextMeta = parsed;
      }
      if (
        canonicalPresenceMeta(localPresenceMeta) ===
        canonicalPresenceMeta(nextMeta)
      ) {
        return;
      }
      localPresenceMeta = nextMeta;
      sendLocalPresence(false);
    },
    setPresencePointer: (pointer) => {
      let nextPointer: SyncPresencePointer | undefined;

      if (pointer !== null) {
        const parsed = readPresencePointer(pointer);

        if (!parsed) {
          throw new TypeError('Invalid sync presence pointer.');
        }
        nextPointer = parsed;
      }
      if (samePresencePointer(localPresencePointer, nextPointer)) {
        return;
      }
      localPresencePointer = nextPointer;
      sendLocalPresence(false);
    },
    setPresenceViewport: (viewport) => {
      let nextViewport: SyncPresenceViewport | undefined;

      if (viewport !== null) {
        const parsed = readPresenceViewport(viewport);

        if (!parsed) {
          throw new TypeError('Invalid sync presence viewport.');
        }
        nextViewport = parsed;
      }
      if (samePresenceViewport(localPresenceViewport, nextViewport)) {
        return;
      }
      localPresenceViewport = nextViewport;
      sendLocalPresence(false);
    },
    state: currentState,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    subscribeEvent: (listener) => {
      eventListeners.add(listener);

      return () => eventListeners.delete(listener);
    },
    subscribeRemoteCursor: presence.subscribeCursor,
    subscribeRemoteCursorIds: presence.subscribeIds,
    subscribeRemoteCursors: presence.subscribeRemoteCursors,
    subscribeRemoteFollowerIds: presence.subscribeFollowerIds,
    subscribeRemotePointer: presence.subscribePointer,
    subscribeRemotePointerIds: presence.subscribePointerIds,
    subscribeRemotePointers: presence.subscribePointers,
    subscribeRemoteRecordSelection: presence.subscribeRecordSelection,
    subscribeRemoteRecordSelectionIds: presence.subscribeRecordSelectionIds,
    subscribeRemoteRecordSelections: presence.subscribeRecordSelections,
    subscribeRemoteReservation: presence.subscribeReservation,
    subscribeRemoteReservationIds: presence.subscribeReservationIds,
    subscribeRemoteReservations: presence.subscribeReservations,
    subscribeRemoteSelection: presence.subscribeSelection,
    subscribeRemoteSpotlightIds: presence.subscribeSpotlightIds,
    subscribeRemoteViewport: presence.subscribeViewport,
    subscribeRemoteViewportIds: presence.subscribeViewportIds,
    subscribeRemoteViewports: presence.subscribeViewports,
    whenSynced: () => {
      if (destroyed) {
        return Promise.reject(new Error('Sync session was destroyed.'));
      }

      const s = currentState();

      if (s.stopped !== null) {
        const reason =
          s.stopped.kind === 'join' ? s.stopped.reason : s.stopped.kind;

        return Promise.reject(new Error(`Sync session stopped (${reason}).`));
      }
      if (s.offline) {
        return Promise.reject(new Error('Sync session is offline.'));
      }
      if (s.joined && s.caughtUp && s.unsent === 0) {
        return Promise.resolve();
      }

      writer.flushCoalesced();
      for (const other of draining.keys()) {
        other.flushCoalesced();
      }

      return new Promise<void>((resolve, reject) => {
        syncWaiters.add({ reject, resolve });
      });
    },
  };
};

export const openSyncClient = async (
  options: ClientOptions
): Promise<SyncClient> => {
  const {
    actor,
    clock = systemClock,
    editor,
    locks,
    reopen,
    room,
    store,
  } = options;
  const initialProjected = options.initial?.projected === true;
  const claiming = initialProjected
    ? Promise.resolve<ClaimedOutbox[]>([])
    : claimOutboxes({ actor, clock, locks, reopen, room, store });
  const [schema, claimed] = await Promise.all([
    schemaFingerprintOf(editor),
    claiming,
  ]).catch(async (error: unknown) => {
    for (const { release } of await claiming.catch(() => [])) release();
    throw error;
  });
  const held = claimed.map(({ release }) => release);

  try {
    if (options.isCancelled?.()) {
      throw new SyncOpenCancelledError();
    }
    const { showDocument } = showsIn(
      editor,
      options.runOwn ?? options.runRestore
    );
    const shows = ({ record }: ClaimedOutbox) => {
      try {
        const value = shownValue(record.confirmed.document, record.batches);

        if (record.head.offline) {
          showDocument(value, { snapshot: true });
        }

        return true;
      } catch {
        return false;
      }
    };
    const [oldest] = claimed;
    const opened =
      !initialProjected &&
      oldest &&
      !oldest.record.head.adoptOnly &&
      !oldest.record.head.stopped &&
      oldest.record.head.projected !== true &&
      (oldest.record.head.epoch === null ||
        oldest.record.head.schema === undefined ||
        oldest.record.head.schema === schema) &&
      shows(oldest)
        ? oldest
        : undefined;
    type ClientSeed = Readonly<{
      access?: SyncAccess;
      digest?: string;
      document: JsonEditorValue;
      epoch: string;
      projected?: true;
      source: 'ssr';
      version: number;
    }>;

    let seed: ClientSeed | null = null;

    if (!opened) {
      const priorDoc = documentOf(editor.read.value());
      const snapshot = options.initial;
      let validInitial: ClientSeed | null = null;

      if (
        snapshot &&
        typeof snapshot === 'object' &&
        snapshot.schema === schema &&
        typeof snapshot.epoch === 'string' &&
        snapshot.epoch.length > 0 &&
        Number.isSafeInteger(snapshot.version) &&
        snapshot.version >= 0 &&
        typeof snapshot.digest === 'string' &&
        snapshot.digest.length > 0 &&
        typeof snapshot.document === 'object' &&
        snapshot.document !== null
      ) {
        try {
          const candidateDoc = documentOf(snapshot.document);
          const schemaReader: Readonly<{
            assertDocument: (value: unknown) => void;
          }> = editor.read.schema;

          schemaReader.assertDocument(candidateDoc);

          const actualDigest = await documentDigestOf(
            candidateDoc,
            options.clock
          );

          if (actualDigest === snapshot.digest) {
            validInitial = {
              ...(snapshot.projected ? { access: 'read' as const } : {}),
              digest: snapshot.digest,
              document: candidateDoc,
              epoch: snapshot.epoch,
              ...(snapshot.projected ? { projected: true as const } : {}),
              source: 'ssr',
              version: snapshot.version,
            };
          }
        } catch {
          validInitial = null;
        }
      }

      if (options.isCancelled?.()) {
        throw new SyncOpenCancelledError();
      }

      if (validInitial) {
        try {
          const shown = showDocument(validInitial.document, { snapshot: true });

          if (shown === 'rewritten') {
            try {
              showDocument(priorDoc);
            } catch {
              // Ignore restore error if prior placeholder cannot re-apply.
            }
          } else {
            seed = validInitial;
          }
        } catch {
          // Fall back to live snapshot catch-up.
        }
      }
    }

    const adopted = claimed.filter((claim) => claim !== opened);
    const writerId =
      opened?.record.head.writer ?? uuidForClock(options.clock ?? systemClock);
    const release =
      opened?.release ?? (await locks.holdIfFree(lockOf(writerId)));

    if (!release) throw new Error('A new outbox found its lock taken.');
    if (!opened) held.push(release);
    if (options.isCancelled?.()) {
      throw new SyncOpenCancelledError();
    }

    return startClient(options, {
      adopted,
      initialProjected,
      opened: opened?.record ?? null,
      release,
      schema,
      seed,
      writerId,
    });
  } catch (error) {
    for (const free of held) free();
    throw error;
  }
};
