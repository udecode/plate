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

  const detectWipedPendingConflicts = (ctrl: SyncControllerApi | null) => {
    if (!ctrl || pendingSnapshots.size === 0) return;
    const pendingList = [...ctrl.getPendingOutbound()];
    for (const pending of pendingList) {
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
      const stepsCopy = cloneValue(saved.env.steps);
      const preview = clipKeptPreview(saved.text) || 'Conflicting edit';
      pushKeptItem(
        {
          createdAt: Date.now(),
          exportChange: () => ({
            actorId: saved.env.actorId,
            clientSeq: saved.env.clientSeq,
            steps: stepsCopy,
          }),
          id: `kept:${key}`,
          preview,
          previewDocuments: () =>
            previewKeptStepsDocuments(
              () => cloneValue(valueGet(editor)),
              stepsCopy
            ),
          reason: { kind: 'conflict' },
          text: saved.text,
        },
        stepsCopy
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
    const stepsText = extractStepsText(stepsCopy);
    const preview = clipKeptPreview(stepsText) || reasonText;
    pendingSnapshots.delete(key);
    pushKeptItem(
      {
        createdAt: Date.now(),
        exportChange: () => ({
          actorId: env.actorId,
          clientSeq: env.clientSeq,
          steps: stepsCopy,
        }),
        id: typeof rec.id === 'string' ? rec.id : `kept:${key}`,
        preview,
        ...(stepsCopy.length > 0
          ? {
              previewDocuments: () =>
                previewKeptStepsDocuments(
                  () => cloneValue(valueGet(editor)),
                  stepsCopy
                ),
            }
          : {}),
        reason: {
          ...(typeof rec.code === 'string' && rec.code.length > 0
            ? { code: rec.code }
            : {}),
          kind: 'refused',
          reason: reasonText,
        },
        text: stepsText,
      },
      stepsCopy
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

  if (cachedStatus.connection === 'stopped') {
    return Promise.resolve({ reason: 'stopped', status: 'refused' });
  }

  if (
    viewEditor.state.readOnly ||
    ctrl?.isReadOnly() ||
    cachedStatus.access === 'read' ||
    cachedStatus.access === 'none'
  ) {
    return Promise.resolve({ reason: 'blocked', status: 'refused' });
  }

  const entry = ctrl
    ? ctrl.getKeptEntry(id)
    : (fallbackKeptEntries.find((candidate) => candidate.item.id === id) ??
      null);
  if (!entry) {
    return Promise.resolve({ reason: 'missing', status: 'refused' });
  }
  if (action === 'discard') {
    resolveKeptItem(id, action);
    return Promise.resolve({ status: 'discarded' });
  }

  if (action === 'apply' && cachedStatus.access === 'suggest') {
    return Promise.resolve({ reason: 'blocked', status: 'refused' });
  }

  const authoredPort:
    | (AuthoredPolicyPortApi & {
        readonly withViewAuthored?: <T>(
          view: { readonly intent: 'direct' | 'edit' | 'propose' },
          fn: () => T
        ) => T;
      })
    | undefined = viewEditor.getPort(AuthoredPolicyPort);

  if (action === 'apply' && authoredPort?.getMode() === 'suggesting') {
    return Promise.resolve({ reason: 'suggesting', status: 'refused' });
  }
  const withViewAuthored =
    typeof authoredPort?.withViewAuthored === 'function'
      ? authoredPort.withViewAuthored.bind(authoredPort)
      : null;
  if (action === 'suggest' && !withViewAuthored) {
    return Promise.resolve({ reason: 'suggesting', status: 'refused' });
  }

  const runForAction = (fn: () => boolean): boolean => {
    if (action !== 'suggest') return fn();
    if (!withViewAuthored) return false;
    return withViewAuthored({ intent: 'propose' }, fn);
  };

  let committed = false;
  const origin = action === 'suggest' ? 'sync:kept:suggest' : 'sync:kept:apply';
  const preview = entry.item.previewDocuments?.();
  try {
    if (entry.steps && entry.steps.length > 0) {
      if (action === 'suggest') {
        const replaySteps = entry.steps;
        committed = runForAction(() => {
          const result = editor.tx(
            (tx) => {
              for (const step of replaySteps) {
                tx.pushStep(step);
              }
            },
            { origin }
          );
          return result !== null;
        });
      } else {
        const result = editor.applySteps(entry.steps, { origin });
        committed = result !== null;
      }
    } else if (action !== 'suggest' && preview?.after) {
      committed = runForAction(() => {
        const result = editor.tx(
          (tx) => {
            valueReplace(tx, preview.after);
          },
          { origin }
        );
        return result !== null;
      });
    } else if (entry.item.text) {
      committed = runForAction(() => {
        const result = editor.tx(
          (tx) => {
            const count = plateBlockCount(editor);
            nodesInsert(
              tx,
              [{ children: [{ text: entry.item.text }], type: 'paragraph' }],
              { at: [count] }
            );
          },
          { origin }
        );
        return result !== null;
      });
    } else {
      committed = action !== 'suggest';
    }
  } catch {
    return Promise.resolve({ reason: 'stale', status: 'refused' });
  }

  if (!committed) {
    return Promise.resolve({ reason: 'failed', status: 'refused' });
  }

  resolveKeptItem(id, action);
  flushOutboundToTransport();
  const seq = (readController()?.getRevision() ?? 0) + 1;
  return Promise.resolve({
    seq,
    status: action === 'suggest' ? 'suggested' : 'applied',
  });
}
