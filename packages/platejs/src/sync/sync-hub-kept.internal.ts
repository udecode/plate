import type {
  SyncConnectionState,
  SyncControllerApi,
  SyncKeptAction,
  SyncKeptItem,
  SyncKeptResult,
  SyncStatus,
  WireEnvelopeV4,
} from '.';
import {
  AuthoredPolicyPort,
  type AuthoredPolicyPortApi,
  blockCount as plateBlockCount,
  cloneValue,
  type Editor,
  nodesInsert,
  type Step,
  valueGet,
  valueReplace,
} from '../core';
import {
  clipKeptPreview,
  extractStepsText,
  previewKeptStepsDocuments,
} from './kept-preview.internal';
import type {
  ExtendedSyncTransport,
  InternalKeptEntry,
} from './sync-hub-presence.internal';

export function computeSyncStatus(params: {
  readonly connection: SyncConnectionState;
  readonly controllerOwnsTransport: boolean;
  readonly ctrl: SyncControllerApi | null;
  readonly transport: ExtendedSyncTransport | undefined;
}): SyncStatus {
  const { connection, controllerOwnsTransport, ctrl, transport } = params;
  const tStatus = transport?.getStatus?.();
  const cStatus = ctrl?.status?.();
  const rev = ctrl ? ctrl.getRevision() : (tStatus?.version ?? null);
  const unsent = ctrl
    ? ctrl.getPendingOutbound().length
    : (tStatus?.unsent ?? 0);
  const peer = cStatus?.peer ?? (ctrl ? ctrl.getActorId() : tStatus?.peer);
  const readOnly = ctrl?.isReadOnly() ?? false;
  const effectiveConnection =
    cStatus && (controllerOwnsTransport || !transport)
      ? cStatus.connection
      : tStatus && connection !== 'offline'
        ? tStatus.connection
        : connection;
  const access =
    cStatus?.access ?? tStatus?.access ?? (readOnly ? 'read' : 'edit');
  const decide =
    cStatus?.decide ??
    tStatus?.decide ??
    (!readOnly && access !== 'read' && access !== 'none');
  const stalled = cStatus?.stalled ?? tStatus?.stalled ?? false;
  const stoppedReason =
    effectiveConnection === 'stopped'
      ? (cStatus?.stoppedReason ?? tStatus?.stoppedReason)
      : undefined;
  return Object.freeze({
    access,
    connection: effectiveConnection,
    decide,
    ...(peer ? { peer } : {}),
    stalled,
    ...(stoppedReason ? { stoppedReason } : {}),
    unsent,
    version: rev,
  });
}

export function createPendingConflictTracker(deps: {
  readonly editor: Editor;
  readonly pushKeptItem: (item: SyncKeptItem, steps?: readonly Step[]) => void;
}) {
  const { editor, pushKeptItem } = deps;
  const pendingSnapshots = new Map<
    string,
    { readonly env: WireEnvelopeV4; readonly text: string }
  >();

  const recordPendingSnapshots = (ctrl: SyncControllerApi | null) => {
    if (!ctrl) return;
    const pendingList = ctrl.getPendingOutbound();
    const liveKeys = new Set<string>();
    for (const env of pendingList) {
      const key = `${env.actorId}:${env.clientSeq}`;
      liveKeys.add(key);
      if (
        env.encryptedPayload === undefined &&
        Array.isArray(env.steps) &&
        env.steps.length > 0
      ) {
        pendingSnapshots.set(key, {
          env: cloneValue(env),
          text: extractStepsText(env.steps),
        });
      }
    }
    for (const key of [...pendingSnapshots.keys()]) {
      if (!liveKeys.has(key)) {
        pendingSnapshots.delete(key);
      }
    }
  };

  const pushStepsKept = (
    env: Pick<WireEnvelopeV4, 'actorId' | 'clientSeq'>,
    id: string,
    stepsCopy: readonly Step[],
    text: string,
    fallbackPreview: string,
    reason: SyncKeptItem['reason']
  ) => {
    pushKeptItem(
      {
        createdAt: Date.now(),
        exportChange: () => ({
          actorId: env.actorId,
          clientSeq: env.clientSeq,
          steps: stepsCopy,
        }),
        id,
        preview: clipKeptPreview(text) || fallbackPreview,
        ...(stepsCopy.length > 0
          ? {
              previewDocuments: () =>
                previewKeptStepsDocuments(
                  () => cloneValue(valueGet(editor)),
                  stepsCopy
                ),
            }
          : {}),
        reason,
        text,
      },
      stepsCopy
    );
  };

  const detectWipedPendingConflicts = (ctrl: SyncControllerApi | null) => {
    if (!ctrl || pendingSnapshots.size === 0) return;
    for (const pending of [...ctrl.getPendingOutbound()]) {
      if (pending.encryptedPayload !== undefined) continue;
      if (Array.isArray(pending.steps) && pending.steps.length > 0) continue;
      const key = `${pending.actorId}:${pending.clientSeq}`;
      const saved = pendingSnapshots.get(key);
      if (!saved || saved.env.steps.length === 0) continue;
      pendingSnapshots.delete(key);
      try {
        ctrl.rejectPendingEnvelope(pending.actorId, pending.clientSeq);
      } catch {
        // Ignore if already removed.
      }
      pushStepsKept(
        saved.env,
        `kept:${key}`,
        cloneValue(saved.env.steps),
        saved.text,
        'Conflicting edit',
        { kind: 'conflict' }
      );
    }
  };

  const handlePermanentRejection = (
    env: WireEnvelopeV4,
    rec: Record<string, unknown>,
    capApi: SyncControllerApi,
    key: string
  ) => {
    let result: Readonly<{ rejected: boolean; steps: readonly Step[] }>;
    try {
      result = capApi.rejectPendingEnvelope(env.actorId, env.clientSeq);
    } catch {
      return;
    }
    if (!result.rejected) return;
    const reasonText = typeof rec.reason === 'string' ? rec.reason : 'refused';
    const stepsCopy = cloneValue(result.steps);
    pendingSnapshots.delete(key);
    pushStepsKept(
      env,
      typeof rec.id === 'string' ? rec.id : `kept:${key}`,
      stepsCopy,
      extractStepsText(stepsCopy),
      reasonText,
      {
        ...(typeof rec.code === 'string' && rec.code.length > 0
          ? { code: rec.code }
          : {}),
        kind: 'refused',
        reason: reasonText,
      }
    );
  };

  return {
    detectWipedPendingConflicts,
    handlePermanentRejection,
    recordPendingSnapshots,
  };
}

export function decideSyncKeptAction(params: {
  readonly action: SyncKeptAction;
  readonly cachedStatus: SyncStatus;
  readonly ctrl: SyncControllerApi | null;
  readonly editor: Editor;
  readonly fallbackKeptEntries: readonly InternalKeptEntry[];
  readonly flushOutboundToTransport: () => void;
  readonly id: string;
  readonly readController: () => SyncControllerApi | null;
  readonly resolveKeptItem: (id: string, action: SyncKeptAction) => boolean;
  readonly viewEditor: Editor;
}): Promise<SyncKeptResult> {
  const {
    action,
    cachedStatus,
    ctrl,
    editor,
    fallbackKeptEntries,
    flushOutboundToTransport,
    id,
    readController,
    resolveKeptItem,
    viewEditor,
  } = params;
  const refuse = (
    reason: Extract<SyncKeptResult, { readonly status: 'refused' }>['reason']
  ): Promise<SyncKeptResult> => Promise.resolve({ reason, status: 'refused' });

  if (cachedStatus.connection === 'stopped') return refuse('stopped');
  if (
    viewEditor.state.readOnly ||
    ctrl?.isReadOnly() ||
    cachedStatus.access === 'read' ||
    cachedStatus.access === 'none'
  ) {
    return refuse('blocked');
  }

  const entry = ctrl
    ? ctrl.getKeptEntry(id)
    : (fallbackKeptEntries.find((candidate) => candidate.item.id === id) ??
      null);
  if (!entry) return refuse('missing');
  if (action === 'discard') {
    resolveKeptItem(id, action);
    return Promise.resolve({ status: 'discarded' });
  }
  if (action === 'apply' && cachedStatus.access === 'suggest') {
    return refuse('blocked');
  }

  const authoredPort:
    | (AuthoredPolicyPortApi & {
        readonly withViewAuthored?: <T>(
          view: { readonly intent: 'direct' | 'edit' | 'propose' },
          fn: () => T
        ) => T;
      })
    | undefined = viewEditor.getPort(AuthoredPolicyPort);

  if (action === 'apply' && authoredPort?.getView().intent === 'propose') {
    return refuse('suggesting');
  }
  const withViewAuthored =
    typeof authoredPort?.withViewAuthored === 'function'
      ? authoredPort.withViewAuthored.bind(authoredPort)
      : null;
  if (action === 'suggest' && !withViewAuthored) return refuse('suggesting');

  const runForAction = (fn: () => boolean): boolean =>
    action === 'suggest'
      ? Boolean(withViewAuthored?.({ intent: 'propose' }, fn))
      : fn();

  let committed = false;
  const origin = action === 'suggest' ? 'sync:kept:suggest' : 'sync:kept:apply';
  const preview = entry.item.previewDocuments?.();
  try {
    if (entry.steps && entry.steps.length > 0) {
      if (action === 'suggest') {
        const replaySteps = entry.steps;
        committed = runForAction(
          () =>
            editor.tx(
              (tx) => {
                for (const step of replaySteps) tx.pushStep(step);
              },
              { origin }
            ) !== null
        );
      } else {
        committed = editor.applySteps(entry.steps, { origin }) !== null;
      }
    } else if (action !== 'suggest' && preview?.after) {
      committed = runForAction(
        () =>
          editor.tx((tx) => valueReplace(tx, preview.after), { origin }) !==
          null
      );
    } else if (entry.item.text) {
      committed = runForAction(
        () =>
          editor.tx(
            (tx) => {
              nodesInsert(
                tx,
                [{ children: [{ text: entry.item.text }], type: 'paragraph' }],
                { at: [plateBlockCount(editor)] }
              );
            },
            { origin }
          ) !== null
      );
    } else {
      committed = action !== 'suggest';
    }
  } catch {
    return refuse('stale');
  }

  if (!committed) return refuse('failed');
  resolveKeptItem(id, action);
  flushOutboundToTransport();
  return Promise.resolve({
    seq: (readController()?.getRevision() ?? 0) + 1,
    status: action === 'suggest' ? 'suggested' : 'applied',
  });
}
