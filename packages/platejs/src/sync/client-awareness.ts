import {
  cloneValue,
  type Commit,
  type DocumentValue,
  HistoryReplayPort,
  sameValue,
  type SchemaIdentity,
  type SessionHost,
  type Step,
} from '../core';
import { cloneDocument } from '../core/clone';
import { buildDocumentDiffSteps } from '../core/ot/diff';
import { applyStep, getNodeAtDoc } from '../core/steps';
import { runWithTrustedRemote } from '../core/trusted-remote';
import {
  collectPendingWireBindings,
  EMPTY_KEPT_ITEMS,
  envelopeKey,
  isSyncIdle,
  type PersistedClientSyncState,
  type SyncRuntimeContext,
} from './client-types';
import type {
  KeptReason,
  SyncKeptItem,
  SyncPresenceMeta,
  SyncRemoteCursor,
  SyncStatus,
} from './contracts';
import {
  clipKeptPreview,
  extractStepsText,
  previewKeptStepsDocuments,
} from './kept-preview.internal';
import { isEncryptedEnvelope, type WireEnvelopeV4 } from './wire';

function recordMatches(
  rec: Readonly<Record<string, unknown>>,
  prev: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>>
): boolean {
  for (const k of Object.keys(next)) {
    if (!sameValue(rec[k], next[k])) return false;
  }
  for (const k of Object.keys(prev)) {
    if (
      !Object.hasOwn(next, k) &&
      Object.hasOwn(rec, k) &&
      rec[k] !== undefined
    ) {
      return false;
    }
  }
  return true;
}

function stepMatchesDoc(doc: DocumentValue, s: Step): boolean {
  if (s.kind === 'setProps' || s.kind === 'setLeafMarks') {
    const node = getNodeAtDoc(doc, s.path, s.root) as
      | Readonly<Record<string, unknown>>
      | undefined;
    return Boolean(node && recordMatches(node, s.prev, s.next));
  }
  if (s.kind === 'setMeta') {
    return recordMatches(doc.meta ?? {}, s.prev, s.next);
  }
  if (s.kind === 'recordOp') {
    return sameValue(doc.records?.[s.collection]?.[s.id], s.next);
  }
  return false;
}

export function applyTrustedRemoteSteps(
  ctx: SyncRuntimeContext,
  steps: readonly Step[],
  applySyncState: () => void,
  merge?: boolean,
  tags?: readonly string[]
): { readonly applied: boolean; readonly commit: Commit | null } {
  if (steps.length === 0) {
    applySyncState();
    return { applied: true, commit: null };
  }
  const curDoc = ctx.host.getValue();
  if (steps.every((s) => stepMatchesDoc(curDoc, s))) {
    applySyncState();
    return { applied: true, commit: null };
  }
  let committed = false;
  const gate = {
    applySyncState: () => {
      committed = true;
      applySyncState();
    },
  };
  ctx.activeRemoteApply = gate;
  try {
    const commit = runWithTrustedRemote(ctx.host, () =>
      ctx.host.applySteps(steps, {
        ...(merge !== undefined ? { merge } : {}),
        origin: 'sync:remote',
        save: false,
        ...(tags !== undefined ? { tags } : {}),
      })
    );
    if (!committed && commit === null) {
      let previewDoc = curDoc;
      for (const s of steps) previewDoc = applyStep(previewDoc, s);
      if (previewDoc === curDoc || sameValue(previewDoc, curDoc)) {
        applySyncState();
        return { applied: true, commit: null };
      }
    }
    return { applied: committed && commit !== null, commit };
  } finally {
    if (ctx.activeRemoteApply === gate) {
      ctx.activeRemoteApply = null;
    }
  }
}

function syncKeptCache(ctx: SyncRuntimeContext): void {
  ctx.cachedKept =
    ctx.keptEntries.length === 0
      ? EMPTY_KEPT_ITEMS
      : Object.freeze(ctx.keptEntries.map((entry) => entry.item));
}

function notifyKeptListeners(ctx: SyncRuntimeContext): void {
  for (const listener of [...ctx.keptListeners]) {
    listener();
  }
}

export function pushKeptEntry(
  ctx: SyncRuntimeContext,
  item: SyncKeptItem,
  steps?: readonly Step[]
): boolean {
  if (ctx.keptEntries.some((entry) => entry.item.id === item.id)) {
    return false;
  }
  ctx.keptEntries.push({
    item,
    ...(steps !== undefined ? { steps: cloneValue(steps) } : {}),
  });
  syncKeptCache(ctx);
  notifyKeptListeners(ctx);
  return true;
}

export function resolveKeptEntry(ctx: SyncRuntimeContext, id: string): boolean {
  const idx = ctx.keptEntries.findIndex((entry) => entry.item.id === id);
  if (idx === -1) return false;
  ctx.keptEntries.splice(idx, 1);
  syncKeptCache(ctx);
  notifyKeptListeners(ctx);
  return true;
}

export function buildKeptItem(
  ctx: SyncRuntimeContext,
  options: Readonly<{
    readonly createdAt?: boolean;
    readonly exportPayload: Readonly<Record<string, unknown>>;
    readonly fallbackPreview?: string;
    readonly id: string;
    readonly includePreviewDocs?: boolean;
    readonly includeRecover?: boolean;
    readonly reason: KeptReason;
    readonly steps: readonly Step[];
  }>
): { readonly item: SyncKeptItem; readonly stepsCopy: Step[] } {
  const stepsCopy = cloneValue([...options.steps]);
  const text = extractStepsText(stepsCopy);
  const exportPayload = cloneValue({ ...options.exportPayload });
  return {
    item: {
      ...(options.createdAt ? { createdAt: Date.now() } : {}),
      exportChange: () => cloneValue(exportPayload),
      id: options.id,
      preview: clipKeptPreview(text) || options.fallbackPreview || '',
      ...(options.includePreviewDocs && stepsCopy.length > 0
        ? {
            previewDocuments: () =>
              previewKeptStepsDocuments(
                () => cloneDocument(ctx.host.getValue()),
                stepsCopy
              ),
          }
        : {}),
      ...(options.includeRecover && stepsCopy.length > 0
        ? {
            recover: () => ({
              steps: cloneValue(stepsCopy),
              text,
            }),
          }
        : {}),
      reason: options.reason,
      text,
    },
    stepsCopy,
  };
}

export function movePendingEnvelopesToKept(
  ctx: SyncRuntimeContext,
  envelopes: readonly WireEnvelopeV4[],
  reasonLabel: string
): void {
  for (const pending of envelopes) {
    const steps =
      !isEncryptedEnvelope(pending) && Array.isArray(pending.steps)
        ? pending.steps
        : [];
    const { item, stepsCopy } = buildKeptItem(ctx, {
      createdAt: true,
      exportPayload: pending,
      fallbackPreview: reasonLabel,
      id: `kept:${envelopeKey(pending.actorId, pending.clientSeq)}`,
      includeRecover: true,
      reason: { kind: 'conflict' },
      steps,
    });
    pushKeptEntry(ctx, item, stepsCopy.length > 0 ? stepsCopy : undefined);
  }
}

export function getLocalSchemaIdentity(
  ctx: SyncRuntimeContext
): SchemaIdentity | undefined {
  const fromHost = (
    ctx.host as SessionHost & {
      readonly getSchemaIdentity?: () => SchemaIdentity;
    }
  ).getSchemaIdentity?.();
  if (fromHost) return fromHost;
  return (
    ctx.host.getEditor?.() as
      | {
          readonly state?: {
            readonly schema?: {
              readonly identity?: () => SchemaIdentity;
            };
          };
        }
      | undefined
  )?.state?.schema?.identity?.();
}

export function clearRemoteCursors(ctx: SyncRuntimeContext): void {
  if (ctx.remoteCursorsMap.size === 0) return;
  ctx.remoteCursorsMap.clear();
  for (const listener of [...ctx.remoteCursorListeners]) {
    listener();
  }
}

export function publishCurrentPresence(
  ctx: SyncRuntimeContext,
  force = false
): void {
  if (
    ctx.destroyed ||
    ctx.manualOffline ||
    !ctx.options.transport?.sendPresence
  ) {
    return;
  }
  const sel = ctx.host.getSelection();
  const range =
    sel && sel.kind === 'text'
      ? {
          anchor: sel.anchor,
          focus: sel.focus,
          ...(sel.root && sel.root !== 'main' ? { root: sel.root } : {}),
        }
      : null;
  if (!force && !range && !ctx.localPresenceMeta) return;
  ctx.options.transport.sendPresence({
    actor: ctx.state.actorId,
    ...(ctx.localPresenceMeta ? { meta: ctx.localPresenceMeta } : {}),
    selection: range,
  });
}

export function handleRemotePresenceFrame(
  ctx: SyncRuntimeContext,
  rawFrame: unknown
): void {
  if (ctx.destroyed || !rawFrame || typeof rawFrame !== 'object') return;
  const rec = rawFrame as Record<string, unknown>;
  const peer =
    typeof rec.peer === 'string' && rec.peer.length > 0
      ? rec.peer
      : typeof rec.actor === 'string' && rec.actor.length > 0
        ? rec.actor
        : null;
  if (!peer) return;
  const cursor: SyncRemoteCursor = {
    actor:
      typeof rec.actor === 'string' && rec.actor.length > 0 ? rec.actor : peer,
    ...(rec.meta && typeof rec.meta === 'object'
      ? { meta: rec.meta as SyncPresenceMeta }
      : {}),
    peer,
    selection: (rec.selection as SyncRemoteCursor['selection']) ?? null,
  };
  if (
    rec.kind === 'peer:leave' ||
    (cursor.selection === null && (rec.removed === true || !cursor.meta))
  ) {
    ctx.remoteCursorsMap.delete(cursor.peer);
  } else {
    ctx.remoteCursorsMap.set(cursor.peer, cursor);
  }
  for (const listener of [...ctx.remoteCursorListeners]) {
    listener();
  }
}

function flushSyncedWaiters(ctx: SyncRuntimeContext): void {
  if (ctx.destroyed) {
    const waiters = ctx.syncedWaiters.splice(0);
    for (const w of waiters) w.resolve();
    return;
  }
  if (ctx.syncStatus.connection === 'stopped') {
    const err = new Error(
      `Sync stopped: ${ctx.syncStatus.stoppedReason ?? 'stopped'}`
    );
    const waiters = ctx.syncedWaiters.splice(0);
    for (const w of waiters) w.reject(err);
    return;
  }
  if (isSyncIdle(ctx)) {
    if (ctx.needsPresenceSync) {
      ctx.needsPresenceSync = false;
      publishCurrentPresence(ctx);
    }
    const waiters = ctx.syncedWaiters.splice(0);
    for (const w of waiters) w.resolve();
  }
}

export function persistLocalState(ctx: SyncRuntimeContext): void {
  if (!ctx.localStorage || ctx.destroyed || !ctx.storageReady) return;
  const { state } = ctx;
  const pendingWireBindings = collectPendingWireBindings(ctx);
  const payload = JSON.stringify({
    document: ctx.host.getValue(),
    syncState: {
      actorId: state.actorId,
      clientSeq: state.clientSeq,
      committedLog: state.committedLog,
      pendingOutbound: state.pendingOutbound,
      ...(pendingWireBindings.length > 0 ? { pendingWireBindings } : {}),
      revision: state.revision,
      ...(ctx.selectiveUndoKeys.size > 0
        ? { selectiveUndoKeys: [...ctx.selectiveUndoKeys] }
        : {}),
      ...(ctx.undoneKeys.size > 0 ? { undoneKeys: [...ctx.undoneKeys] } : {}),
    },
  });
  void ctx.localStorage
    .save(ctx.localStorageKey, ctx.textEncoder.encode(payload))
    .catch(() => {
      // Ignore local storage persistence failures
    });
}

export function updateSyncStatus(
  ctx: SyncRuntimeContext,
  patch?: Partial<SyncStatus>
): void {
  ctx.syncStatus = Object.freeze({
    ...ctx.syncStatus,
    ...patch,
    unsent: ctx.state.pendingOutbound.length,
    version: ctx.state.revision,
  });
  if (
    ctx.syncStatus.connection === 'offline' ||
    ctx.syncStatus.connection === 'stopped'
  ) {
    clearRemoteCursors(ctx);
  }
  for (const listener of [...ctx.statusListeners]) {
    listener();
  }
  flushSyncedWaiters(ctx);
}

export function hydrateSnapshotValue(
  ctx: SyncRuntimeContext,
  targetValue: DocumentValue,
  targetRevision?: number,
  hydrateOptions?: Readonly<{
    readonly historyRebase?: Readonly<{
      readonly pendingPairs: ReadonlyArray<{
        readonly nextSteps: readonly Step[];
        readonly prevSteps: readonly Step[];
      }>;
      readonly rawRemoteSteps: readonly Step[];
    }>;
    readonly reset?: boolean;
    readonly steps?: readonly Step[];
  }>
): void {
  const shouldAdoptRevision = (rev: number | undefined): rev is number =>
    typeof rev === 'number' &&
    (hydrateOptions?.reset === true || rev > ctx.state.revision);
  const historyRebase = hydrateOptions?.historyRebase;
  const hasHistoryRebase = Boolean(
    historyRebase && historyRebase.pendingPairs.length > 0
  );
  const curDoc = ctx.host.getValue();
  if (!sameValue(curDoc, targetValue)) {
    let hydrateSteps: readonly Step[] | null = null;
    if (hydrateOptions?.steps && hydrateOptions.steps.length > 0) {
      try {
        let appliedDoc = curDoc;
        for (const s of hydrateOptions.steps) {
          appliedDoc = applyStep(appliedDoc, s);
        }
        if (sameValue(appliedDoc, targetValue)) {
          hydrateSteps = hydrateOptions.steps;
        }
      } catch {
        hydrateSteps = null;
      }
    }
    hydrateSteps ??= buildDocumentDiffSteps(curDoc, targetValue, {
      fineGrained: true,
    });
    const sanitizedHydrateSteps: Step[] = [];
    for (const step of hydrateSteps) {
      if (
        step.kind === 'setProps' &&
        Object.hasOwn(step.next, 'id') &&
        step.next.id === undefined
      ) {
        const nextProps = { ...step.next };
        const prevProps = { ...step.prev };
        delete nextProps.id;
        delete prevProps.id;
        if (Object.keys(nextProps).length > 0) {
          sanitizedHydrateSteps.push({
            ...step,
            next: nextProps,
            prev: prevProps,
          });
        }
        continue;
      }
      sanitizedHydrateSteps.push(step);
    }
    if (sanitizedHydrateSteps.length > 0) {
      const gate = {
        applySyncState: () => {
          if (shouldAdoptRevision(targetRevision)) {
            ctx.state.revision = targetRevision;
          }
          if (hasHistoryRebase && historyRebase) {
            ctx.host
              .getPort(HistoryReplayPort)
              ?.rebasePendingRemote?.(
                historyRebase.rawRemoteSteps,
                sanitizedHydrateSteps,
                historyRebase.pendingPairs
              );
          }
        },
      };
      ctx.activeRemoteApply = gate;
      try {
        runWithTrustedRemote(ctx.host, () =>
          ctx.host.applySteps(sanitizedHydrateSteps, {
            origin: 'sync:remote',
            save: false,
            tags: hasHistoryRebase
              ? [
                  'collaboration-snapshot',
                  'collaboration',
                  'remote',
                  'history:rebased',
                ]
              : ['collaboration-snapshot', 'collaboration', 'remote'],
          })
        );
      } finally {
        if (ctx.activeRemoteApply === gate) {
          ctx.activeRemoteApply = null;
        }
      }
      return;
    }
  }
  if (shouldAdoptRevision(targetRevision)) {
    ctx.state.revision = targetRevision;
  }
  if (hasHistoryRebase && historyRebase) {
    ctx.host
      .getPort(HistoryReplayPort)
      ?.rebasePendingRemote?.(
        historyRebase.rawRemoteSteps,
        [],
        historyRebase.pendingPairs
      );
  }
}

export function applyPersistedStorageBytes(
  ctx: SyncRuntimeContext,
  bytes: Uint8Array
): void {
  const parsed = JSON.parse(ctx.textDecoder.decode(bytes)) as {
    document?: DocumentValue;
    syncState?: PersistedClientSyncState;
  };
  const persistedActorId = parsed.syncState?.actorId;
  const persistedActorMismatch =
    Boolean(ctx.explicitActorId) &&
    ((typeof persistedActorId === 'string' &&
      persistedActorId.length > 0 &&
      !ctx.isLocalActorId(persistedActorId)) ||
      (Array.isArray(parsed.syncState?.pendingOutbound) &&
        parsed.syncState.pendingOutbound.some(
          (env) =>
            typeof env?.actorId === 'string' &&
            env.actorId.length > 0 &&
            !ctx.isLocalActorId(env.actorId)
        )));
  if (persistedActorMismatch) {
    void ctx.localStorage?.remove?.(ctx.localStorageKey).catch(() => {});
    return;
  }
  if (parsed.syncState) {
    ctx.state.revision = parsed.syncState.revision ?? ctx.state.revision;
    ctx.state.clientSeq = parsed.syncState.clientSeq ?? ctx.state.clientSeq;
    if (Array.isArray(parsed.syncState.pendingOutbound)) {
      ctx.state.pendingOutbound.length = 0;
      ctx.state.pendingOutbound.push(
        ...cloneValue([...parsed.syncState.pendingOutbound])
      );
      // Restored pending edits may already be committed on the
      // server under their persisted wire seq; keep them frozen
      // so new typing never merges into an ack-cleared envelope.
      for (const env of ctx.state.pendingOutbound) {
        ctx.frozenRestoredKeys.add(envelopeKey(env.actorId, env.clientSeq));
      }
    }
    if (Array.isArray(parsed.syncState.pendingWireBindings)) {
      for (const binding of parsed.syncState.pendingWireBindings) {
        if (
          typeof binding?.actorId === 'string' &&
          typeof binding?.clientSeq === 'number' &&
          typeof binding?.wireClientSeq === 'number' &&
          Number.isSafeInteger(binding.wireClientSeq) &&
          binding.wireClientSeq > 0
        ) {
          ctx.pendingWireSeqByKey.set(
            envelopeKey(binding.actorId, binding.clientSeq),
            binding.wireClientSeq
          );
        }
      }
    }
    if (Array.isArray(parsed.syncState.committedLog)) {
      ctx.state.committedLog.length = 0;
      ctx.state.committedLog.push(
        ...cloneValue([...parsed.syncState.committedLog])
      );
      for (const env of ctx.state.committedLog) {
        ctx.state.seenKeys.add(envelopeKey(env.actorId, env.clientSeq));
      }
    }
  }
  if (parsed.document) {
    hydrateSnapshotValue(ctx, parsed.document, ctx.state.revision);
  }
}
