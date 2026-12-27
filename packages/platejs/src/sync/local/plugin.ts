import {
  capabilityFacet,
  type CapabilitySlot,
  cloneValue,
  definePlugin,
  type DocumentValue,
  HOOK_ON_COMMIT,
  type PluginHandle,
  type PluginNode,
  provide,
  type SessionHost,
} from '../../core';
import { createPortToken } from '../../core/ports';
import { isTrustedEditorInit } from '../../core/trusted-remote';
import { rotateKeyEpoch, verifyKeyEpochGraph } from '../e2ee/e2ee';
import { compareEpochsByDepth } from '../e2ee/ratchet-geometry';
import type {
  EncryptedEnvelope,
  KeyEpochId,
  KeyEpochRecord,
  VerifiedKeyEpochGraph,
} from '../e2ee/types';
import { createAsyncQueue, UTF8_ENCODER } from '../e2ee/utf8';
import { createInternalLocalOplog } from './oplog';
import { memoryStorageAdapter } from './storage-adapters';
import type {
  InternalOplog,
  LocalSyncApi,
  LocalSyncConflict,
  LocalSyncPluginOptions,
  LocalSyncStatus,
  MergeEpochsOptions,
  OplogCompactOptions,
  OplogExportMode,
  OplogImportOptions,
  OplogImportResult,
} from './types';

const noop = () => undefined;

const AUTO_FLUSH_DEBOUNCE_MS = 80;
const AUTO_FLUSH_MAX_WAIT_MS = 250;

const LOCAL_SYNC_CAPABILITY_ID =
  /*#__PURE__*/
  Symbol.for('platejs.vnext.localSync');

/** Internal editor port token exposing the local-sync API. */
export const LOCAL_SYNC_INTERNAL_PORT =
  /*#__PURE__*/
  createPortToken<LocalSyncApi>('LocalSyncInternalPort');

function createDefaultLocalSyncApi(
  options?: LocalSyncPluginOptions,
  host?: SessionHost
) {
  const docId = options?.docId ?? 'doc';
  const oplog = createInternalLocalOplog(
    {
      compactAfterOps: options?.compactAfterOps,
      docId,
      e2ee: options?.e2ee,
      mergeStrategy: options?.mergeStrategy,
      namespace: options?.namespace ?? 'oplog',
      peerId: options?.peerId,
      signaturePolicy: options?.signaturePolicy,
      storage: options?.storage ?? memoryStorageAdapter(),
    },
    host
  );

  const listeners = new Set<() => void>();
  const conflictItems: LocalSyncConflict[] = [];
  const scope = options?.e2ee
    ? {
        docId,
        spaceId: options.e2ee.spaceId,
        trustedGenesisEpochId: options.e2ee.trustedGenesisEpochId,
      }
    : undefined;

  let destroyed = false;
  let activeEpochId: KeyEpochId | null =
    oplog.getEpochs().at(-1)?.epochId ?? null;
  let headEpochIds: readonly KeyEpochId[] = activeEpochId
    ? [activeEpochId]
    : [];
  let needsEpochMerge = false;
  let phase: 'error' | 'hydrating' | 'ready' = 'hydrating';
  let phaseError: Error | undefined;
  const seenEnvs = new Set<string>();
  const enqueueRelay = createAsyncQueue();
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let flushMaxTimer: ReturnType<typeof setTimeout> | null = null;

  const clearFlushTimers = () => {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (flushMaxTimer !== null) {
      clearTimeout(flushMaxTimer);
      flushMaxTimer = null;
    }
  };

  const buildStatus = (): LocalSyncStatus => {
    const common = {
      activeEpochId,
      conflictCount: conflictItems.length,
      frontiers: oplog.frontiers(),
      headEpochIds,
      laggingWriterCount: 0,
      needsEpochMerge,
      pendingDepsCount: 0,
      unreadableCount: 0,
    };
    return phase === 'error'
      ? {
          ...common,
          error: phaseError ?? new Error('LocalSync hydration failed'),
          phase: 'error',
        }
      : { ...common, phase };
  };

  let snap = buildStatus();
  const notify = () => {
    if (destroyed) return;
    snap = buildStatus();
    for (const l of [...listeners]) l();
  };

  const applyHeads = (v: VerifiedKeyEpochGraph) => {
    activeEpochId = v.latestEpoch.epochId;
    headEpochIds = v.heads.map((h) => h.epochId);
    needsEpochMerge = v.hasConcurrentHeads;
  };

  const commitEpoch = async (rec: KeyEpochRecord) => {
    const v = await oplog.addEpochs([rec]);
    await options?.e2ee?.relay?.publishEpoch(rec);
    applyHeads(v);
    notify();
  };

  const importCore = async (
    payloads: readonly Uint8Array[],
    opts?: OplogImportOptions
  ): Promise<OplogImportResult> => {
    const res = await oplog.importBatch(payloads, opts);
    if (destroyed) return res;
    if (res.status === 'conflict') {
      for (const c of res.conflicts as readonly LocalSyncConflict[]) {
        const i = conflictItems.findIndex((x) => x.id === c.id);
        if (i !== -1) conflictItems[i] = c;
        else conflictItems.push(c);
      }
    }
    notify();
    return res;
  };

  const ingestEpochs = async (remote: readonly KeyEpochRecord[]) => {
    if (destroyed || !remote.length) return false;
    const known = new Set(oplog.getEpochs().map((e) => e.epochId));
    const pending = remote
      .filter((r) => !known.has(r.epochId) && (known.add(r.epochId), true))
      .sort(compareEpochsByDepth);
    if (!pending.length) return false;
    try {
      const v = await oplog.addEpochs(pending);
      if (destroyed) return false;
      applyHeads(v);
      notify();
      return true;
    } catch {
      let added = false;
      for (const rec of pending) {
        if (destroyed) break;
        try {
          applyHeads(await oplog.addEpochs([rec]));
          added = true;
        } catch {
          continue;
        }
      }
      if (added) notify();
      return added;
    }
  };

  const ingestEnv = async (env: EncryptedEnvelope, id: string) => {
    if (destroyed || seenEnvs.has(id)) return;
    const r = await importCore([UTF8_ENCODER.encode(JSON.stringify(env))]);
    if (!destroyed && r.status !== 'invalid') seenEnvs.add(id);
  };

  const pullRelay = async () => {
    const relay = options?.e2ee?.relay;
    if (!relay || destroyed) return;
    try {
      const eps = await relay.listEpochs();
      if (destroyed) return;
      await ingestEpochs(eps);
      let cursor: string | undefined;
      do {
        const page = await relay.listEnvelopes(cursor ? { cursor } : undefined);
        if (destroyed) return;
        for (const item of page.envelopes) {
          if (destroyed) return;
          await ingestEnv(item.envelope, item.id);
        }
        cursor = page.nextCursor ?? undefined;
        if (destroyed) break;
      } while (cursor);
    } catch {
      noop();
    }
  };

  const readyP = (async () => {
    try {
      await oplog.hydrateFromStorage();
      const eps = oplog.getEpochs();
      if (eps.length && options?.e2ee) {
        const v = await verifyKeyEpochGraph(eps, scope);
        if (v.ok) applyHeads(v);
      }
      await pullRelay();
      phase = 'ready';
      phaseError = undefined;
      notify();
    } catch (error) {
      phase = 'error';
      phaseError = error instanceof Error ? error : new Error(String(error));
      notify();
      throw phaseError;
    }
  })();
  void readyP.catch(noop);

  const afterReady =
    <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      await readyP;
      return fn(...args);
    };

  const relayUnsub = options?.e2ee?.relay?.subscribe((ev) => {
    if (destroyed) return;
    if (
      ev.type === 'envelope' &&
      ev.envelope.writerDeviceId === options.e2ee?.identity.deviceId
    ) {
      seenEnvs.add(ev.id);
      return;
    }
    void enqueueRelay(async () => {
      await readyP.catch(noop);
      if (destroyed) return;
      if (ev.type === 'epoch') {
        if (!(await ingestEpochs([ev.record])) && !destroyed) await pullRelay();
      } else {
        await ingestEnv(ev.envelope, ev.id);
      }
    });
  });

  const runAutoFlush = () => {
    clearFlushTimers();
    if (destroyed) return;
    void readyP
      .then(async () => {
        if (destroyed) return;
        await oplog.flush();
        notify();
      })
      .catch(noop);
  };

  const scheduleFlush = () => {
    if (destroyed) return;
    notify();
    if (flushTimer !== null) clearTimeout(flushTimer);
    flushTimer = setTimeout(runAutoFlush, AUTO_FLUSH_DEBOUNCE_MS);
    if (flushMaxTimer === null) {
      flushMaxTimer = setTimeout(runAutoFlush, AUTO_FLUSH_MAX_WAIT_MS);
    }
  };

  const api: LocalSyncApi = {
    compact: afterReady(async (o?: OplogCompactOptions) => {
      const r = await oplog.compact(o);
      notify();
      return r;
    }),
    conflicts: () => [...conflictItems],
    export: afterReady((m: OplogExportMode) => oplog.export(m)),
    flush: afterReady(async () => {
      clearFlushTimers();
      await oplog.flush();
      await enqueueRelay(pullRelay);
      notify();
    }),
    frontiers: () => oplog.frontiers(),
    importBatch: afterReady(importCore),
    laggingWriters: () => [],
    mergeEpochs: afterReady(async (o?: MergeEpochsOptions) => {
      const eps = oplog.getEpochs();
      if (!options?.e2ee || !scope || !eps.length) return null;
      const v = await verifyKeyEpochGraph(eps, scope);
      if (!v.ok) return null;
      const rot = await rotateKeyEpoch({
        ...o,
        adminIdentity: options.e2ee.identity,
        parentEpochIds: v.heads.map((h) => h.epochId),
        previousEpochs: eps,
        trustedGenesisEpochId: scope.trustedGenesisEpochId,
      });
      await commitEpoch(rot.epochRecord);
      return rot.epochRecord;
    }),
    resolveConflicts: afterReady(
      async (resolutions: Readonly<Record<string, unknown>>) => {
        const keys = new Set(Object.keys(resolutions));
        const val = cloneValue(host ? host.getValue() : oplog.document());
        const kids = [...val.children];
        let touched = false;
        for (let i = conflictItems.length - 1; i >= 0; i -= 1) {
          const it = conflictItems[i];
          const id = typeof it?.id === 'string' ? it.id : String(i);
          if (keys.size && !keys.has(id)) continue;
          const c = resolutions[id];
          const chosen =
            c === 'branch' || c === 'remote'
              ? (it.branchValue ?? it.remote)
              : (it.parentValue ?? it.local);
          const idx = it.path?.[0];
          if (typeof idx === 'number' && idx >= 0) {
            if (chosen === undefined) {
              if (idx < kids.length) {
                kids.splice(idx, 1);
                touched = true;
              }
            } else {
              kids[idx] = cloneValue(
                chosen as DocumentValue['children'][number]
              );
              touched = true;
            }
          }
          conflictItems.splice(i, 1);
        }
        if (touched || keys.size) {
          oplog.applyResolvedDocument({
            ...val,
            children: kids.length
              ? kids
              : [{ children: [{ text: '' }], type: 'paragraph' }],
          });
          await oplog.flush();
        }
        notify();
      }
    ),
    rotateEpoch: afterReady(commitEpoch),
    status: () => snap,
    subscribe: (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    unreadable: () => [],
    versionVector: () => oplog.versionVector(),
    whenReady: () => readyP,
  };

  return {
    api,
    destroy: () => {
      destroyed = true;
      clearFlushTimers();
      relayUnsub?.();
      oplog.destroy();
    },
    oplog,
    scheduleFlush,
  };
}

function createLocalSyncCapability(
  options?: LocalSyncPluginOptions
): CapabilitySlot<{ readonly oplog: InternalOplog }, LocalSyncApi> {
  return {
    createSessionState: (host) => {
      const { api, destroy, oplog, scheduleFlush } = createDefaultLocalSyncApi(
        options,
        host
      );
      host.registerPort(LOCAL_SYNC_INTERNAL_PORT, api);
      return {
        api,
        onCommit: (commit) => {
          if (
            commit.meta.origin === 'local-sync:hydrate' ||
            !commit.docChanged
          ) {
            return;
          }
          if (isTrustedEditorInit(commit)) {
            oplog.reseedInitialDocument(host.getValue());
          } else {
            oplog.recordSessionCommit(host.getValue());
            scheduleFlush();
          }
        },
        onDestroy: destroy,
        state: { oplog },
      };
    },
    hookMask: HOOK_ON_COMMIT,
    id: LOCAL_SYNC_CAPABILITY_ID,
    priority: 40,
  };
}

const baseLocalSyncPlugin =
  /*#__PURE__*/
  definePlugin<LocalSyncPluginOptions>({
    build: ({ options }) => [
      provide(capabilityFacet, createLocalSyncCapability(options)),
    ],
    key: 'localSync',
    options: {
      autoMergeEpochs: undefined,
      compactAfterOps: undefined,
      docId: undefined,
      e2ee: undefined,
      mergeStrategy: undefined,
      namespace: undefined,
      peerId: undefined,
      signaturePolicy: undefined,
      storage: undefined,
    } as unknown as LocalSyncPluginOptions,
  });

/** Frozen Plate local-sync plugin bundle with `base` and `create` helpers. */
export const LocalSyncPlugin: PluginHandle<LocalSyncPluginOptions> & {
  readonly base: PluginHandle<LocalSyncPluginOptions>;
  readonly create: (options: LocalSyncPluginOptions) => PluginNode;
} =
  /*#__PURE__*/
  Object.freeze({
    ...baseLocalSyncPlugin,
    base: baseLocalSyncPlugin,
    create: (options: LocalSyncPluginOptions) =>
      baseLocalSyncPlugin.configure(options),
  });
