import {
  cloneValue,
  type DocumentValue,
  isSafeObjectKey,
  sameValue,
  type SessionHost,
  valueGet,
} from '../../core';
import { buildDocumentDiffSteps } from '../../core/ot/diff';
import { validateSharedStateRecords } from '../../core/persistence';
import {
  decryptEnvelope,
  encryptEnvelope,
  unwrapEpochKey,
  verifyKeyEpochGraph,
} from '../e2ee/e2ee';
import type {
  EncryptedEnvelope,
  KeyEpochRecord,
  StorageKey,
  VerifyKeyEpochGraphResult,
  VersionVector,
} from '../e2ee/types';
import {
  cmpStr,
  createAsyncQueue,
  UTF8_DECODER,
  UTF8_ENCODER,
} from '../e2ee/utf8';
import {
  chunkSeq,
  concWinner,
  frontiersOf,
  isDocLike,
  isEnvLike,
  isFrame,
  isInt,
  isValidRevokedFrame,
  mergeDocuments,
  mergeVv,
  resolveExportState,
  vvDominates,
  vvSeq,
} from './cold-merge';
import { memoryStorageAdapter } from './storage-adapters';
import {
  type CreateLocalOplogOptions,
  type InternalOplog,
  type LocalOplog,
  type LocalSyncConflict,
  LocalSyncError,
  type OplogImportResult,
  type OplogState,
  type StoredFrame,
} from './types';

const noop = () => undefined;

export function createInternalLocalOplog(
  options: CreateLocalOplogOptions,
  host?: SessionHost
): InternalOplog {
  const storage = options.storage ?? memoryStorageAdapter();
  const ns = options.namespace ?? 'oplog';
  const { docId } = options;
  const peer = options.peerId ?? options.e2ee?.identity.deviceId ?? 'local';
  const readLive = (): DocumentValue | undefined =>
    host
      ? host.getValue()
      : options.editor
        ? valueGet(options.editor)
        : undefined;
  let currentDoc: DocumentValue = cloneValue(
    options.initialValue ??
      readLive() ?? { children: [{ children: [{ text: '' }], type: 'p' }] }
  );
  const validateDoc = (doc: DocumentValue) => {
    if (!isDocLike(doc)) {
      throw new LocalSyncError('invalid-payload', 'Invalid document');
    }
    validateSharedStateRecords(doc.records);
    options.editor?.state.schema.assertDocument(doc, { unknown: 'preserve' });
  };
  validateDoc(currentDoc);

  let initial: OplogState = { counter: 0, doc: cloneValue(currentDoc), vv: {} };
  let base: Pick<OplogState, 'doc' | 'vv'> = initial;
  const ancestors: Array<Pick<OplogState, 'doc' | 'vv'>> = [initial];
  const rememberAncestor = (entry: Pick<OplogState, 'doc' | 'vv'>) => {
    const idx = ancestors.findIndex((a) => sameValue(a.vv, entry.vv));
    if (idx !== -1) ancestors.splice(idx, 1);
    ancestors.push({ doc: cloneValue(entry.doc), vv: { ...entry.vv } });
    if (ancestors.length > 32) ancestors.splice(1, ancestors.length - 32);
  };
  const stageAnc = (
    list: Array<Pick<OplogState, 'doc' | 'vv'>>,
    doc: DocumentValue,
    merged: DocumentValue,
    inc: VersionVector,
    cur: VersionVector,
    both: boolean
  ) => {
    const curEntry = { doc: merged, vv: { ...cur } };
    if (!e2ee || vvDominates(inc, cur, false)) {
      if (both) list.push(curEntry);
      const e = { doc, vv: inc };
      list.push(e);
      return e;
    }
    list.push(curEntry);
    return curEntry;
  };
  let flushed = initial;
  let counter = 0;
  let storageSeq = 0;
  let localCommits = 0;
  let flushedCommits = 0;
  let destroyed = false;
  let adopting = false;
  const pendingRelay: EncryptedEnvelope[] = [];
  const vv: Record<string, number> = {};
  const epochs: KeyEpochRecord[] = options.e2ee
    ? [...options.e2ee.initialEpochs]
    : [];
  const enqueueOp = createAsyncQueue();
  const snapKey: StorageKey = [ns, docId, 'snapshot'];
  const opsPrefix: StorageKey = [ns, docId, 'ops'];
  const { e2ee } = options;
  const e2eeScope = e2ee
    ? {
        docId,
        spaceId: e2ee.spaceId,
        trustedGenesisEpochId: e2ee.trustedGenesisEpochId,
      }
    : null;

  const adopt = (target: DocumentValue) => {
    const live = readLive();
    if (!live) return;
    const steps = buildDocumentDiffSteps(live, target);
    if (!steps.length) return;
    adopting = true;
    try {
      const m = { merge: false, origin: 'local-sync:hydrate', save: false };
      if (host) host.applySteps(steps, m);
      else options.editor?.applySteps(steps, m);
    } finally {
      adopting = false;
    }
  };

  const verifyEpochs = (
    cands: readonly KeyEpochRecord[]
  ): Promise<VerifyKeyEpochGraphResult> =>
    e2eeScope
      ? verifyKeyEpochGraph(cands, e2eeScope)
      : Promise.resolve({ message: 'No E2EE', ok: false, reason: 'invalid' });

  const liveState = (): OplogState => ({
    counter,
    doc: cloneValue(readLive() ?? currentDoc),
    vv: { ...vv },
  });

  const encodeFrame = async (
    kind: 'snapshot' | 'update',
    st: OplogState
  ): Promise<Uint8Array> => {
    const plain = UTF8_ENCODER.encode(
      JSON.stringify({
        doc: st.doc,
        frontiers: frontiersOf(st.vv),
        kind,
        peer,
        seq: st.counter,
        versionVector: st.vv,
      } satisfies StoredFrame)
    );
    if (!e2ee || !e2eeScope) return plain;
    if (!epochs.length) throw new Error('No key epochs');
    const v = await verifyEpochs(epochs);
    if (!v.ok) throw new Error(v.message);
    if (!v.safeWriteHead) throw new Error('Concurrent heads');
    const u = await unwrapEpochKey(v.safeWriteHead, e2ee.identity, {
      expectedDocId: docId,
      expectedSpaceId: e2eeScope.spaceId,
      trustedGenesisEpochId: e2eeScope.trustedGenesisEpochId,
      verifiedGraph: v,
    });
    if (!u.ok || u.role === 'read') throw new Error('Cannot encrypt frame');
    return UTF8_ENCODER.encode(
      JSON.stringify(
        await encryptEnvelope({
          docId,
          epochKey: u.epochKey,
          epochRecord: v.safeWriteHead,
          identity: e2ee.identity,
          kind: kind === 'snapshot' ? 'snap' : 'inc',
          plaintext: plain,
          spaceId: e2eeScope.spaceId,
        })
      )
    );
  };

  const parseJson = (b: Uint8Array): unknown => {
    try {
      return JSON.parse(UTF8_DECODER.decode(b));
    } catch {
      return undefined;
    }
  };

  type Decoded = Readonly<{
    doc: DocumentValue;
    frameKind?: 'snapshot' | 'update';
    peer?: string;
    revoked?: true;
    seq?: number;
    vv?: VersionVector;
    writer?: string;
  }>;

  const decodePayload = async (
    payload: Uint8Array,
    activeVv: Readonly<Record<string, number>>
  ): Promise<readonly [true, Decoded] | readonly [false, string]> => {
    let raw = parseJson(payload);
    if (raw === undefined) return [false, 'Malformed payload'];
    let writer: string | undefined;
    let cutoff: VersionVector | undefined;

    if (e2ee && e2eeScope) {
      if (!isEnvLike(raw)) return [false, 'Unencrypted payload under E2EE'];
      const v = await verifyEpochs(epochs);
      const dec = await decryptEnvelope({
        allowRevokedWithCutoff: true,
        envelope: raw,
        epochs,
        expectedDocId: docId,
        expectedSpaceId: e2eeScope.spaceId,
        identity: e2ee.identity,
        trustedGenesisEpochId: e2eeScope.trustedGenesisEpochId,
        ...(v.ok ? { verifiedGraph: v } : {}),
      });
      if (!dec.ok) return [false, `Decrypt failed: ${dec.reason}`];
      writer = raw.writerDeviceId;
      cutoff = dec.revokedCutoff;
      raw = parseJson(dec.plaintext);
      if (raw === undefined) return [false, 'Malformed decrypted payload'];
    } else if (isEnvLike(raw)) {
      return [false, 'Encrypted payload without E2EE'];
    }

    const obj = raw;
    if (isEnvLike(obj)) return [false, 'Nested envelopes forbidden'];
    const docCand = isFrame(obj) ? obj.doc : isDocLike(obj) ? obj : null;
    if (docCand) {
      try {
        validateDoc(docCand);
      } catch (error) {
        return [false, error instanceof Error ? error.message : String(error)];
      }
    }
    if (!isFrame(obj)) {
      return writer !== undefined || cutoff
        ? [false, 'Expected structured frame']
        : isDocLike(obj)
          ? [true, { doc: cloneValue(obj) }]
          : [false, 'Unsupported payload'];
    }
    if (writer !== undefined && (obj.peer !== writer || !isInt(obj.seq))) {
      return [false, 'Invalid E2EE frame'];
    }
    if (
      cutoff &&
      writer &&
      !isValidRevokedFrame(obj, writer, cutoff, activeVv)
    ) {
      return [false, 'Rejected revoked writer payload'];
    }
    return [
      true,
      {
        doc: cloneValue(obj.doc),
        frameKind: obj.kind,
        peer: typeof obj.peer === 'string' ? obj.peer : undefined,
        ...(cutoff ? { revoked: true as const } : {}),
        seq: isInt(obj.seq) ? obj.seq : undefined,
        vv: obj.versionVector,
        ...(writer !== undefined ? { writer } : {}),
      },
    ];
  };

  const recordLocal = (nextDoc: DocumentValue) => {
    if (destroyed || adopting) return;
    currentDoc = cloneValue(nextDoc);
    counter += 1;
    localCommits += 1;
    vv[peer] = Math.max(vvSeq(vv, peer), counter);
  };

  const unsubEditor =
    !host && options.editor
      ? options.editor.subscribe((c) => {
          if (options.editor && c?.meta?.origin !== 'local-sync:hydrate') {
            recordLocal(valueGet(options.editor));
          }
        })
      : null;

  const baseRes = () => ({
    document: currentDoc,
    frontiers: frontiersOf(vv),
    pendingCount: 0,
    versionVector: { ...vv },
  });
  const noopRes = (): OplogImportResult => ({ ...baseRes(), status: 'noop' });
  const conflictRes = (
    conflicts: readonly LocalSyncConflict[],
    mergeBase: DocumentValue,
    remoteDocument: DocumentValue
  ): OplogImportResult => ({
    ...baseRes(),
    conflicts,
    mergeBase: cloneValue(mergeBase),
    remoteDocument: cloneValue(remoteDocument),
    status: 'conflict',
  });
  const saveOp = async (wp: string, b: Uint8Array): Promise<StorageKey> => {
    const k: StorageKey = [
      ...opsPrefix,
      `${wp}:${String((storageSeq += 1)).padStart(12, '0')}`,
    ];
    await storage.save(k, b);
    return k;
  };

  const srcVec = (d: Decoded) => {
    const s = { ...d.vv };
    const w = d.writer ?? d.peer;
    if (w && isSafeObjectKey(w) && d.seq) s[w] = Math.max(vvSeq(s, w), d.seq);
    return s;
  };

  type Staged = {
    counter: number;
    readonly delta: Record<string, number>;
    readonly vv: Record<string, number>;
  };

  const runFrames = async (
    payloads: readonly Uint8Array[],
    mode: 'hydrate' | 'import',
    onApply: (
      dec: Decoded,
      doc: DocumentValue | undefined,
      writePeer: string,
      reencode: boolean,
      payload: Uint8Array,
      preVv: VersionVector,
      st: Staged
    ) => Promise<void> | void
  ): Promise<readonly [true, Staged] | readonly [false, string | null]> => {
    const st: Staged = { counter, delta: {}, vv: { ...vv } };
    const bump = (k: string, n: number) => {
      if (!isSafeObjectKey(k) || n <= 0) return;
      const m = Math.max(vvSeq(st.vv, k), n);
      st.vv[k] = m;
      st.delta[k] = Math.max(vvSeq(st.delta, k), m);
      if (k === peer && m > st.counter) st.counter = m;
    };
    const mergeIn = (inc?: VersionVector) => {
      mergeVv(st.vv, inc);
      mergeVv(st.delta, inc);
      st.counter = Math.max(st.counter, vvSeq(st.vv, peer));
    };

    for (const payload of payloads) {
      const dec = await decodePayload(payload, st.vv);
      if (destroyed) return [false, null];
      if (!dec[0]) return [false, dec[1]];
      const d = dec[1];
      const preVv = mode === 'import' ? { ...st.vv } : st.vv;
      let doc: DocumentValue | undefined = d.doc;
      let writePeer = peer;
      let reencode = false;

      const w = d.writer ?? d.peer;
      if (d.revoked && w) {
        const seq = d.seq ?? 0;
        if (seq <= vvSeq(st.vv, w)) {
          if (mode === 'import') return [false, 'Replayed revoked payload'];
          continue;
        }
        if (
          localCommits > 0 ||
          Object.entries(st.vv).some(([p, c]) => p !== w && c > 0)
        ) {
          doc = undefined;
        }
        bump(w, seq);
        writePeer = w;
      } else if (options.e2ee && d.writer) {
        const vw = d.writer;
        const wSeq = Math.max(d.seq ?? 0, vvSeq(d.vv, vw));
        const lSeq = vvSeq(st.vv, vw);
        const zDom =
          wSeq === 0 &&
          (lSeq > 0 ||
            Object.entries(st.vv).some(
              ([p, c]) => isSafeObjectKey(p) && c > 0
            ));
        const sDom = (wSeq > 0 && wSeq <= lSeq) || zDom;
        if (mode === 'import') {
          if (sDom || (wSeq === 0 && vvDominates(d.vv, st.vv, false))) continue;
          bump(vw, wSeq || 1);
        } else {
          const dom =
            vw === peer ? zDom || vvDominates(d.vv, st.vv, true) : sDom;
          if (vw === peer && d.frameKind === 'snapshot') mergeIn(d.vv);
          bump(vw, vw === peer ? wSeq : wSeq || 1);
          if (dom) doc = undefined;
        }
        writePeer = vw;
      } else {
        const src = srcVec(d);
        if (mode === 'import' && vvDominates(src, st.vv, false)) continue;
        if (mode === 'hydrate' && vvDominates(src, st.vv, true)) {
          doc = undefined;
        }
        mergeIn(src);
        reencode = mode === 'import';
      }

      await onApply(d, doc, writePeer, reencode, payload, preVv, st);
      if (destroyed) return [false, null];
    }
    return [true, st];
  };

  const hydrateCore = () =>
    enqueueOp(async () => {
      const empty = { hydrated: false as const };
      if (destroyed) return empty;
      const startCommits = localCommits;
      const [snap, chunks] = await Promise.all([
        storage.load(snapKey),
        storage.loadRange(opsPrefix),
      ]);
      if (destroyed) return empty;
      const sorted = [...chunks].sort(
        (a, b) =>
          chunkSeq(a) - chunkSeq(b) ||
          cmpStr(a.key.join('\0'), b.key.join('\0'))
      );
      const payloads = [...(snap ? [snap] : []), ...sorted.map((c) => c.data)];
      if (!payloads.length) return empty;

      let hydrated = false;
      let loaded: DocumentValue | null = null;
      const hydratedAncestors: Array<Pick<OplogState, 'doc' | 'vv'>> = [];
      const res = await runFrames(
        payloads,
        'hydrate',
        (d, doc, _wp, _re, _p, _pre, st) => {
          if (doc) {
            loaded = doc;
            stageAnc(hydratedAncestors, doc, doc, srcVec(d), st.vv, true);
          }
          hydrated = true;
        }
      );
      if (!res[0]) {
        if (res[1] === null) return empty;
        throw new LocalSyncError('invalid-payload', res[1]);
      }
      for (const c of sorted) storageSeq = Math.max(storageSeq, chunkSeq(c));
      mergeVv(vv, res[1].delta);
      counter = Math.max(counter, res[1].counter);
      if (hydrated && loaded) {
        flushed = { counter: res[1].counter, doc: loaded, vv: res[1].vv };
        if (localCommits === startCommits) {
          currentDoc = loaded;
          adopt(currentDoc);
        } else {
          const live = readLive();
          if (live) currentDoc = cloneValue(live);
        }
        base = flushed;
        for (const anc of hydratedAncestors) rememberAncestor(anc);
        rememberAncestor(flushed);
      }
      return hydrated
        ? { document: cloneValue(currentDoc), hydrated: true as const }
        : empty;
    });

  const oplog: InternalOplog = {
    addEpochs: async (records) => {
      if (!options.e2ee) throw new Error('E2EE not configured');
      const toAdd: KeyEpochRecord[] = [];
      for (const rec of records) {
        const ex = epochs.find((e) => e.epochId === rec.epochId);
        if (ex) {
          if (!sameValue(ex, rec)) throw new Error('Conflicting key epoch');
        } else {
          toAdd.push(rec);
        }
      }
      const v = await verifyEpochs([...epochs, ...toAdd]);
      if (!v.ok) throw new Error(v.message);
      epochs.push(...toAdd);
      return v;
    },
    applyResolvedDocument: (nextDoc) => {
      if (destroyed) return;
      const cloned = cloneValue(nextDoc);
      adopt(cloned);
      currentDoc = cloned;
      counter = Math.max(counter, vvSeq(vv, peer)) + 1;
      localCommits += 1;
      vv[peer] = Math.max(vvSeq(vv, peer), counter);
      base = { doc: cloned, vv: { ...vv } };
      rememberAncestor(base);
    },
    compact: (opts) =>
      enqueueOp(async () => {
        const out = (removedKeys: StorageKey[] = []) => ({
          frontiers: frontiersOf(vv),
          removedKeys,
          shallow: opts?.shallow ?? false,
          snapshotKey: snapKey,
        });
        if (destroyed) return out();
        const snap = liveState();
        const [ops, bytes] = await Promise.all([
          storage.loadRange(opsPrefix),
          encodeFrame('snapshot', snap),
        ]);
        if (destroyed) return out();
        await storage.save(snapKey, bytes);
        flushed = snap;
        rememberAncestor(snap);
        const removed: StorageKey[] = [];
        for (const c of ops) {
          if (destroyed) break;
          await storage.remove(c.key);
          removed.push(c.key);
        }
        return out(removed);
      }),
    destroy: () => {
      destroyed = true;
      ancestors.length = 0;
      unsubEditor?.();
    },
    document: () => currentDoc,
    export: async (mode) =>
      encodeFrame(
        mode.mode === 'snapshot' || mode.mode === 'shallow-snapshot'
          ? 'snapshot'
          : 'update',
        resolveExportState(mode, flushed, vv, liveState)
      ),
    flush: () =>
      enqueueOp(async () => {
        if (destroyed) return;
        const shouldWrite =
          localCommits > flushedCommits ||
          (!host && storageSeq === 0 && Object.keys(vv).length === 0);
        let parsedEnv: EncryptedEnvelope | null = null;
        if (shouldWrite) {
          const startCommits = localCommits;
          const live = readLive();
          const nextDoc = live ? cloneValue(live) : currentDoc;
          const nextCtr = Math.max(counter, vvSeq(vv, peer)) + 1;
          const next = {
            counter: nextCtr,
            doc: nextDoc,
            vv: { ...vv, [peer]: nextCtr },
          };
          const bytes = await encodeFrame('update', next);
          if (destroyed) return;
          await saveOp(peer, bytes);
          if (destroyed) return;
          flushed = next;
          flushedCommits = startCommits;
          rememberAncestor(next);
          if (localCommits === startCommits) currentDoc = nextDoc;
          counter = nextCtr + (localCommits - startCommits);
          vv[peer] = counter;
          const parsed = parseJson(bytes);
          if (isEnvLike(parsed)) parsedEnv = parsed;
        }
        const relay = options.e2ee?.relay;
        if (relay) {
          if (parsedEnv) {
            const last = pendingRelay.at(-1);
            if (
              last?.kind === 'inc' &&
              parsedEnv.kind === 'inc' &&
              last.epochId === parsedEnv.epochId
            ) {
              pendingRelay.pop();
            }
            pendingRelay.push(parsedEnv);
          }
          while (pendingRelay.length) {
            if (destroyed) break;
            try {
              const r = await relay.publishEnvelope(pendingRelay[0]);
              if (r && typeof r === 'object' && 'ok' in r && !r.ok) break;
              pendingRelay.shift();
            } catch {
              break;
            }
          }
        }
      }),
    frontiers: () => frontiersOf(vv),
    getEpochs: () => [...epochs],
    hydrateFromStorage: () => hydrateCore().then((r) => r.hydrated),
    importBatch: (payloads, importOptions) =>
      enqueueOp(async () => {
        if (destroyed) return noopRes();
        const strategy =
          importOptions?.strategy ?? options.mergeStrategy ?? 'auto';
        const startCommits = localCommits;
        const localSnap = cloneValue(readLive() ?? currentDoc);
        let stagedDoc = localSnap;
        let updated = false;
        const conflicts: LocalSyncConflict[] = [];
        let remoteDoc: DocumentValue | undefined;
        let stagedBase = base;
        let mergeBase = base.doc;
        let appliedCount = 0;
        const stagedAncestors: Array<Pick<OplogState, 'doc' | 'vv'>> =
          Object.keys(vv).length ? [{ doc: localSnap, vv: { ...vv } }] : [];
        const writes: Array<readonly [string, Uint8Array]> = [];

        const res = await runFrames(
          payloads,
          'import',
          async (d, doc, writePeer, reencode, payload, preVv, st) => {
            if (doc) {
              const inc = srcVec(d);
              const w = concWinner(preVv, inc);
              if (w) {
                let bestSum = -1;
                mergeBase = initial.doc;
                for (const s of [
                  flushed,
                  stagedBase,
                  ...stagedAncestors,
                  ...ancestors,
                ]) {
                  if (
                    vvDominates(s.vv, inc, false) &&
                    vvDominates(s.vv, preVv, false)
                  ) {
                    const sum = Object.values(s.vv).reduce((a, b) => a + b, 0);
                    if (sum > bestSum) {
                      bestSum = sum;
                      mergeBase = s.doc;
                    }
                  }
                }
                const [cs, merged] =
                  strategy === 'auto' && w === 'remote'
                    ? mergeDocuments(mergeBase, doc, stagedDoc)
                    : mergeDocuments(mergeBase, stagedDoc, doc);
                if (strategy === 'keep-conflicts' && cs.length) {
                  conflicts.push(...cs);
                  remoteDoc = doc;
                }
                stagedDoc = merged;
              } else {
                stagedDoc = doc;
              }
              stagedBase = stageAnc(
                stagedAncestors,
                doc,
                stagedDoc,
                inc,
                st.vv,
                Boolean(w)
              );
              updated = true;
            }
            const wState = { counter: st.counter, doc: stagedDoc, vv: st.vv };
            const bytes = reencode
              ? await encodeFrame('update', wState)
              : payload;
            if (destroyed) return;
            writes.push([writePeer, bytes]);
            if (options.e2ee && doc && !sameValue(stagedDoc, doc)) {
              writes.push([peer, await encodeFrame('snapshot', wState)]);
            }
            appliedCount += 1;
          }
        );

        if (!res[0]) {
          return res[1] === null
            ? noopRes()
            : { message: res[1], status: 'invalid' };
        }

        if (writes.length) {
          const written: StorageKey[] = [];
          const rollback = async () => {
            for (let i = written.length - 1; i >= 0; i -= 1) {
              await storage.remove(written[i]).catch(noop);
            }
          };
          try {
            for (const [wp, b] of writes) {
              if (destroyed) break;
              written.push(await saveOp(wp, b));
            }
          } catch (error) {
            await rollback();
            throw error;
          }
          if (destroyed) {
            await rollback();
            return noopRes();
          }
        }

        mergeVv(vv, res[1].delta);
        counter = Math.max(counter, res[1].counter);
        if (updated) {
          flushed = { counter: res[1].counter, doc: stagedDoc, vv: res[1].vv };
          for (const anc of stagedAncestors) rememberAncestor(anc);
          if (localCommits !== startCommits) {
            stagedDoc = mergeDocuments(
              localSnap,
              readLive() ?? currentDoc,
              stagedDoc
            )[1];
          }
          currentDoc = stagedDoc;
          adopt(stagedDoc);
          if (remoteDoc) return conflictRes(conflicts, mergeBase, remoteDoc);
          base = stagedBase;
          rememberAncestor(flushed);
          if (localCommits !== startCommits) {
            rememberAncestor({ doc: stagedDoc, vv: { ...vv } });
          }
        }
        return appliedCount
          ? { ...baseRes(), appliedCount, status: 'imported' }
          : noopRes();
      }),
    load: async () => {
      const r = await hydrateCore();
      return r.hydrated
        ? { document: r.document, status: 'loaded' }
        : { status: 'empty' };
    },
    mergeCold: ({ base: anc, remote, strategy = options.mergeStrategy }) => {
      validateDoc(anc);
      validateDoc(remote);
      if (
        destroyed ||
        sameValue(anc, remote) ||
        sameValue(currentDoc, remote)
      ) {
        return noopRes();
      }
      const [conflicts, next] = sameValue(anc, currentDoc)
        ? [[], remote]
        : mergeDocuments(anc, currentDoc, remote);
      if (strategy === 'keep-conflicts' && conflicts.length) {
        return conflictRes(conflicts, anc, remote);
      }
      if (sameValue(currentDoc, next)) return noopRes();
      validateDoc(next);
      oplog.applyResolvedDocument(next);
      return { ...baseRes(), appliedCount: 1, status: 'imported' };
    },
    recordSessionCommit: recordLocal,
    reseedInitialDocument: (nextDoc) => {
      if (
        destroyed ||
        adopting ||
        counter ||
        localCommits ||
        Object.keys(vv).length
      ) {
        return;
      }
      const next = cloneValue(nextDoc);
      validateDoc(next);
      currentDoc = next;
      initial = { counter: 0, doc: cloneValue(next), vv: {} };
      base = initial;
      ancestors.splice(0, ancestors.length, initial);
      flushed = initial;
      flushedCommits = 0;
    },
    versionVector: () => ({ ...vv }),
  };
  return oplog;
}

/** Creates a standalone `LocalOplog` instance for a document. */
export function createLocalOplog(options: CreateLocalOplogOptions): LocalOplog {
  return createInternalLocalOplog(options);
}
