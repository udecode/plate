import {
  type CommitAuthoredActors,
  getAuthoredSyncCapability,
  getAuthoredUpdateView,
  readAuthoredView,
} from '../../core/authored-runtime';
import {
  bindV4DocumentChange,
  DocumentChange,
  getV4Steps,
  withoutRetainedRecordSets,
  documentChangeBetween,
} from '../../core/change/document-change';
import { jsonEqual } from '../../core/change/json';
import type { JsonEditorValue } from '../../core/change/tokens';
import { gridSchemaSpecOf, stepsTouchGrid } from '../../core/change/v4/grid';
import { getEditorLifetime } from '../../core/editor-lifetime';
import { getEditorRuntimeOwner } from '../../core/editor-runtime';
import { notifyObservers } from '../../core/lifecycle-error';
import { suspendMovePlacement } from '../../core/moved-anchors';
import { getCompiledEditorSchema } from '../../core/plugin-registry';
import {
  applyDocumentChange,
  applyUnnamedDocumentChange,
  createEditorDocumentChangeBuilder,
  forgetEditorHistoryStep,
  isEditorHistoryRestore,
  isEditorPublishingCommit,
  isOwnerComposing,
  mintEditorCommitHistoryStep,
  readEditorCommitHistoryStep,
  replaceEditorUndoStep,
  subscribe,
  subscribeOwnerComposition,
} from '../../core/public-state';
import {
  collectValueRecords,
  getValueRecords,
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
} from '../../core/shared-room';
import { withoutUpdateTagContext } from '../../core/update-context';
import { REMOTE_UPDATE } from '../../core/update-policy';
import { getViewAuthor } from '../../editor-runtime-view';
import type { AnyEditor, EditorCommit } from '../../interfaces/editor';
import { randomUuid } from '../../internal/random-uuid';
import {
  documentOf,
  sameDocument,
  schemaFingerprintOf,
  setValuedIn,
} from '../protocol';
import { encodePresenceClientFrame } from '../wire/presence';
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
import type {
  CommitDecision,
  KeptReason,
  OutboxRecord,
  OutboxStore,
  StepRebuild,
} from './outbox';
import {
  createPresenceTracker,
  encodeSelectionToWire,
  type SyncRemoteCursor,
} from './presence';
import { previewOfChange } from './preview';
import {
  rebasedKept,
  refused,
  type SyncKeptAction,
  type SyncKeptResult,
} from './recovery';
import { remintIntroducedIds } from './scoped-origin';
import { type Clock, type SyncTransport, systemClock } from './transport';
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

/** One kept conflict item surfaced for user review (`apply` or `discard`). */
export type SyncKeptItem = Readonly<{
  id: string;
  preview: string;
  reason: KeptReason;
}>;

export type SyncClientDecisions = Readonly<{
  commitAuthoredActors?: (
    step: Readonly<{
      after: JsonEditorValue;
      before: JsonEditorValue;
      change: DocumentChange;
    }>
  ) => CommitAuthoredActors;
  writesAuthored: (change: DocumentChange) => boolean;
  changesVerdicts: (change: DocumentChange) => boolean;
  decisionOf: SyncDecisionOf;
}>;

export type SyncClient = Readonly<{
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
  remoteCursor: (peer: string) => SyncRemoteCursor | null;
  remoteCursorIds: () => readonly string[];
  remoteCursors: () => readonly SyncRemoteCursor[];
  setOnline: (online: boolean) => void;
  state: () => SyncClientState & Readonly<{ draining: number }>;
  subscribe: (listener: () => void) => () => void;
  subscribeRemoteCursor: (peer: string, listener: () => void) => () => void;
  subscribeRemoteCursorIds: (listener: () => void) => () => void;
  subscribeRemoteCursors: (listener: () => void) => () => void;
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
  clock?: Clock;
  decisions?: SyncClientDecisions;
  delegatedActors?: readonly string[];
  editor: AnyEditor;
  initialOnline?: () => boolean;
  isCancelled?: () => boolean;
  locks: SyncLocks;
  onReady?: () => void;
  reopen?: string;
  room: string;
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

const showsIn = (editor: AnyEditor) => {
  const show = (change: DocumentChange, diffed = false) => {
    const committed: DocumentChange[] = [];
    const stop = editor.subscribeCommit((commit) => {
      committed.push(commit.changes);
    });

    try {
      editor.update(REMOTE_UPDATE, () => {
        if (diffed) {
          applyDocumentChange(getEditorRuntimeOwner(editor), change);
        } else {
          applyUnnamedDocumentChange(getEditorRuntimeOwner(editor), change);
        }
      });
    } finally {
      stop();
    }

    return committed.length === 1 &&
      jsonEqual(committed[0].toJSON(), change.toJSON())
      ? 'exact'
      : 'rewritten';
  };
  let rewrote: Readonly<{
    asked: JsonEditorValue;
    shown: JsonEditorValue;
  }> | null = null;
  const showDocument = (document: JsonEditorValue) => {
    const current = documentOf(editor.read.value());

    if (
      rewrote &&
      sameDocument(rewrote.asked, document) &&
      sameDocument(rewrote.shown, current)
    ) {
      return 'rewritten';
    }

    const target = withValueRecords({ ...document }, getValueRecords(document));
    const change = documentChangeBetween(current, target, {
      isSetValued: setValuedIn(editor),
    });

    if (change.empty) return 'exact';

    const shown = show(change, true);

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

const startClient = (
  {
    actor,
    clock = systemClock,
    decisions,
    delegatedActors,
    editor,
    initialOnline,
    onReady,
    room,
    store,
    transport,
  }: ClientOptions,
  {
    adopted,
    opened,
    release,
    schema,
    writerId,
  }: Readonly<{
    adopted: readonly ClaimedOutbox[];
    opened: OutboxRecord | null;
    release: SyncRelease;
    schema: string;
    writerId: string;
  }>
): SyncClient => {
  const record: OutboxRecord = opened ?? {
    batches: [],
    confirmed: { document: documentOf(editor.read.value()), version: null },
    head: {
      actor,
      epoch: null,
      nextSeq: 1,
      offline: false,
      opened: clock.now(),
      room,
      stopped: false,
      writer: writerId,
    },
    rebuilds: [],
  };

  const listeners = new Set<() => void>();
  let destroyed = false;
  const notice = noticeOutsideUpdate(editor, () => {
    writerChanged();
    writer.send();
  });
  const changed = () => {
    if (destroyed) return;
    if (isEditorPublishingCommit(editor)) {
      notice.mark();
      return;
    }
    notifyObservers(editor, listeners, 'snapshot-listener', (listener) =>
      listener()
    );
  };
  const { show, showDocument } = showsIn(editor);
  const compiledSchema = getCompiledEditorSchema(editor);
  const resolvedDecisions = resolveClientDecisions(editor, decisions);
  const gridSpec = gridSchemaSpecOf(compiledSchema);
  const isSetValued = setValuedIn(editor);
  const rebaseOptions = { gridSpec, isSetValued };
  const judge = syncJudge(isSetValued);
  const decide = syncDecider(
    (step) => resolvedDecisions.decisionOf(step, actor, compiledSchema),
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
  let lastSentPresence: string | null = null;
  let wasJoined = false;
  const unsentOf = (): Readonly<{
    base: JsonEditorValue;
    changes: DocumentChange[];
  }> => {
    const outbox = writer.outbox();

    return {
      base: outbox.confirmed.document,
      changes: outbox.batches.flatMap((batch) =>
        batch.state === 'saved' || batch.state === 'sent'
          ? [DocumentChange.fromJSON(batch.change)]
          : []
      ),
    };
  };
  const sendLocalPresence = (force = false) => {
    if (destroyed) return;
    const { joined, offline, stopped } = writer.state();

    if (!joined || offline || stopped) {
      lastSentPresence = null;

      return;
    }

    const version = writer.outbox().confirmed.version ?? 0;
    const wireSelection = encodeSelectionToWire(
      editor.read.value(),
      editor.read.selection(),
      editor.read.view.root()
    );
    const frame = encodePresenceClientFrame({
      selection: wireSelection,
      version,
    });

    if (!frame) return;
    if (!force && frame === lastSentPresence) return;
    lastSentPresence = frame;
    writer.sendPresence(frame);
  };

  const draining = new Map<Writer, SyncRelease>();
  const heldKept = new Map<
    string,
    Readonly<{ release: SyncRelease; writer: Writer }>
  >();
  const finish = (done: Writer, free: SyncRelease) => {
    void done.close().then(free);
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
  const writerChanged = () => {
    const { joined, offline, stopped } = writer.state();

    if (joined && !wasJoined) {
      wasJoined = true;
      sendLocalPresence(true);
    } else if ((!joined || offline || stopped) && wasJoined) {
      wasJoined = false;
      lastSentPresence = null;
      presence.clear();
    }
    gateDrainsOnEditor();
    changed();
  };
  const writer = createWriter({
    asOpened,
    changed: writerChanged,
    compiledSchema,
    decide,
    fits,
    fresh: !opened,
    gridSpec,
    isComposing: () => isOwnerComposing(editor),
    isSetValued,
    judge,
    onConfirmedEntry: (entry, beforeDoc) => {
      const unsent = unsentOf();

      presence.recordConfirmedEntry(
        entry.version,
        DocumentChange.fromJSON(entry.change),
        beforeDoc,
        editor.read.value(),
        unsent.changes,
        unsent.base
      );
    },
    onPresence: (frame) => {
      const unsent = unsentOf();

      presence.handleFrame(
        frame,
        editor.read.value(),
        unsent.changes,
        unsent.base
      );
    },
    onSnapshot: (_doc, version) => {
      const unsent = unsentOf();

      presence.recordSnapshot(
        version,
        editor.read.value(),
        unsent.changes,
        unsent.base
      );
    },
    rebuild,
    record,
    schema,
    show,
    showDocument,
    store,
    subscribeComposing: (listener) =>
      subscribeOwnerComposition(editor, listener),
    takeBack: roomTakeBackOf,
    transport,
  });

  for (const claimed of adopted) {
    const adoptedId = claimed.record.head.writer;
    const hasUnsent = claimed.record.batches.some(
      (batch) => batch.state !== 'kept'
    );
    const other: Writer = createWriter({
      asOpened,
      changed: () => {
        const { stopped, unsent } = other.state();

        if (draining.has(other) && (stopped || unsent === 0)) {
          draining.delete(other);
          const hasRecoverableKept =
            !stopped &&
            other
              .outbox()
              .batches.some(
                (batch) =>
                  batch.state === 'kept' &&
                  !(batch.reason.kind === 'expired' && batch.origin?.gap)
              );

          if (hasRecoverableKept) {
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
      isSetValued,
      judge,
      record: claimed.record,
      schema,
      show: () => 'exact',
      showDocument: () => 'exact',
      store,
      takeBack: roomTakeBackOf,
      transport,
    });

    if (hasUnsent) {
      draining.set(other, claimed.release);
    } else if (claimed.record.batches.length > 0) {
      heldKept.set(adoptedId, { release: claimed.release, writer: other });
    } else {
      finish(other, claimed.release);
    }
  }

  for (const entry of writer.rebuilds()) rebuild(entry);

  const delegatedSet = new Set(
    (delegatedActors ?? []).filter((name) => name.length > 0 && name !== actor)
  );
  const delegatedWriters = new Map<string, string>();
  const delegatedMints = new Map<string, ElementIdMint>();

  for (const name of delegatedSet) {
    delegatedWriters.set(
      name,
      record.head.delegated?.[name]?.writer ?? randomUuid()
    );
    delegatedMints.set(name, createElementIdMint());
  }

  const routeDelegated = (
    change: DocumentChange,
    before: JsonEditorValue,
    after: JsonEditorValue
  ): Readonly<{ actor: string; writer: string }> | undefined => {
    if (delegatedSet.size === 0 || !resolvedDecisions.commitAuthoredActors) {
      return undefined;
    }

    const activeViewAuthor = getViewAuthor(getAuthoredUpdateView(editor));
    const onDelegatedView =
      activeViewAuthor !== undefined && delegatedSet.has(activeViewAuthor);

    if (resolvedDecisions.changesVerdicts(change)) {
      if (onDelegatedView) {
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
    const mintedDelegated = info.mintedActors.filter((name) =>
      delegatedSet.has(name)
    );

    if (info.mintedActors.length > 1 && mintedDelegated.length > 0) {
      throw new Error(
        'A single commit cannot mix human and delegated actor writes.'
      );
    }
    if (info.mintedActors.length === 1) {
      const [only] = info.mintedActors;
      const delegatedWriter =
        only === undefined ? undefined : delegatedWriters.get(only);

      if (only !== undefined && delegatedWriter !== undefined) {
        const hasOtherActor = info.actors.some((name) => name !== only);

        if (info.hasPlainEdit || hasOtherActor) {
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
      if (
        info.hasPlainEdit ||
        info.actors.some((name) => name !== activeViewAuthor)
      ) {
        throw new Error(
          'A single commit cannot mix human and delegated actor writes.'
        );
      }

      const delegatedWriter = delegatedWriters.get(activeViewAuthor);

      if (
        delegatedWriter !== undefined &&
        info.actors.length === 1 &&
        info.actors[0] === activeViewAuthor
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
    const verdicts = resolvedDecisions.changesVerdicts(commit.changes);
    const touchesGrid =
      !verdicts &&
      stepsTouchGrid(getV4Steps(commit.changes), before, after, gridSpec);
    const step = (
      verdicts || touchesGrid
        ? mintEditorCommitHistoryStep
        : readEditorCommitHistoryStep
    )(editor, commit);
    const decision: CommitDecision | null = !verdicts
      ? null
      : !step || step.how === 'merge'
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
      if (!writer.land(prepared)) return false;
      notice.mark();

      return true;
    },
    keptAt: (seq) => writer.outbox().batches.find((batch) => batch.seq === seq),
    prepare: writer.prepareLand,
    stop: () => {
      notice.mark();
      writer.halt();
    },
  });
  const stop = editor.subscribeCommit(notice.flushOutermost);
  const stopSelection = subscribe(editor, () => {
    if (destroyed) return;
    if (presence.remoteCursorIds().length > 0) {
      const unsent = unsentOf();

      presence.reproject(editor.read.value(), unsent.changes, unsent.base);
    }
    sendLocalPresence();
  });
  const resumePlacement = suspendMovePlacement(getEditorRuntimeOwner(editor));
  const unbindRoom = bindSharedRoom(editor);
  const stopWriterScope = registerSyncWriterScope(editor, (name) =>
    name === actor ? writerId : (delegatedWriters.get(name) ?? null)
  );
  const stopActorMint = registerSyncActorElementMint(
    editor,
    (name) => delegatedMints.get(name) ?? null
  );

  const detach = () => {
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
    if (proposing(view)) return refused('suggesting');

    const rebased = rebasedKept(
      writer.outbox(),
      kept,
      resolvedDecisions.writesAuthored,
      rebaseOptions
    );

    if ('refused' in rebased) return refused(rebased.refused);
    if (rebased.authored) return refused('suggesting');
    if (sameDocument(rebased.draft, rebased.view)) return refused('unchanged');
    if (!sameDocument(editor.read.value(), rebased.view)) {
      return refused('stale');
    }

    const freshChange = remintIntroducedIds(rebased.change, rebased.view, () =>
      getCompiledEditorSchema(editor).elementIdMint.next()
    );
    const freshDraft =
      freshChange === rebased.change
        ? rebased.draft
        : freshChange.apply(rebased.view);

    const { landedSeq, refusal, thrown, verdict } = landNow(
      {
        change: freshChange,
        draft: freshDraft,
        head: rebased.view,
        kept,
        seq,
      },
      view
    );

    if (landedSeq !== undefined) {
      return {
        seq: landedSeq,
        status: 'applied',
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

  const collectKeptItems = (): readonly SyncKeptItem[] => {
    const items: SyncKeptItem[] = [];
    const appendFrom = (targetWriter: Writer) => {
      const outbox = targetWriter.outbox();
      const targetId = outbox.head.writer;

      for (const batch of outbox.batches) {
        if (batch.state !== 'kept') continue;
        items.push({
          id: keptIdOf(targetId, batch.seq),
          preview: previewOfChange(batch.change),
          reason: batch.reason,
        });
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
    let targetWriter = heldEntry?.writer;

    if (!targetWriter) {
      for (const other of draining.keys()) {
        if (other.outbox().head.writer === targetId) {
          targetWriter = other;
          break;
        }
      }
    }

    if (destroyed || writer.state().stopped) return refused('stopped');
    if (!targetWriter) return refused('missing');

    const kept = targetWriter
      .outbox()
      .batches.find((batch) => batch.seq === seq);

    if (kept?.state !== 'kept') return refused('missing');
    if (!viewOf(view)) return refused('view');

    const releaseIfEmpty = () => {
      if (
        heldEntry &&
        heldKept.get(targetId) === heldEntry &&
        heldEntry.writer.state().unsent === 0 &&
        heldEntry.writer.state().kept.length === 0
      ) {
        heldKept.delete(targetId);
        finish(heldEntry.writer, heldEntry.release);
      }
    };

    if (action === 'discard') {
      targetWriter.discard(seq);
      releaseIfEmpty();
      notice.mark();

      return { status: 'discarded' };
    }

    if (kept.decision) return refused('decision');
    if (proposing(view)) return refused('suggesting');

    const rebased = rebasedKept(
      targetWriter.outbox(),
      kept,
      resolvedDecisions.writesAuthored,
      rebaseOptions
    );

    if ('refused' in rebased) return refused(rebased.refused);
    if (rebased.authored) return refused('suggesting');
    if (sameDocument(rebased.draft, rebased.view)) return refused('unchanged');

    const currentDoc = documentOf(editor.read.value());

    if (!sameDocument(currentDoc, rebased.view)) {
      return refused('stale');
    }

    const freshChange = remintIntroducedIds(rebased.change, rebased.view, () =>
      getCompiledEditorSchema(editor).elementIdMint.next()
    );
    const freshDraft =
      freshChange === rebased.change
        ? rebased.draft
        : freshChange.apply(rebased.view);

    // Apply onto the live editor (queued into primary writer) and atomically drop
    // from the adopted outbox.
    const nextSeqBefore = writer.outbox().head.nextSeq;

    try {
      view.update(() => {
        applyDocumentChange(getEditorRuntimeOwner(view), freshChange);
      });
    } catch {
      return refused('blocked', true);
    }

    if (!sameDocument(documentOf(editor.read.value()), freshDraft)) {
      return refused('rewritten');
    }

    targetWriter.discard(seq);
    releaseIfEmpty();
    notice.mark();

    return { seq: nextSeqBefore, status: 'applied' };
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
    onReady?.();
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
      notice.close();
      if (!landing) teardown();
    },
    keptItems: collectKeptItems,
    remoteCursor: presence.remoteCursor,
    remoteCursorIds: presence.remoteCursorIds,
    remoteCursors: presence.remoteCursors,
    setOnline: (online) => {
      writer.setOffline(!online);
      if (online) return;
      for (const other of draining.keys()) other.setOffline(true);
    },
    state: () => ({ ...writer.state(), draining: draining.size }),
    subscribe: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    subscribeRemoteCursor: presence.subscribeCursor,
    subscribeRemoteCursorIds: presence.subscribeIds,
    subscribeRemoteCursors: presence.subscribeRemoteCursors,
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
  const claiming = claimOutboxes({ actor, clock, locks, reopen, room, store });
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
    const { showDocument } = showsIn(editor);
    const shows = ({ record }: ClaimedOutbox) => {
      try {
        const value = shownValue(record.confirmed.document, record.batches);

        if (options.runRestore) {
          options.runRestore(() => showDocument(value));
        } else {
          showDocument(value);
        }

        return true;
      } catch {
        return false;
      }
    };
    const [oldest] = claimed;
    const opened =
      oldest && !oldest.record.head.adoptOnly && shows(oldest)
        ? oldest
        : undefined;
    const adopted = claimed.filter((claim) => claim !== opened);
    const writerId = opened?.record.head.writer ?? randomUuid();
    const release =
      opened?.release ?? (await locks.holdIfFree(lockOf(writerId)));

    if (!release) throw new Error('A new outbox found its lock taken.');
    if (!opened) held.push(release);
    if (options.isCancelled?.()) {
      throw new SyncOpenCancelledError();
    }

    return startClient(options, {
      adopted,
      opened: opened?.record ?? null,
      release,
      schema,
      writerId,
    });
  } catch (error) {
    for (const free of held) free();
    throw error;
  }
};
