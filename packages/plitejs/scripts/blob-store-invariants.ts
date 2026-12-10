/**
 * Zero-baseline formal invariant checker for `plitejs/workspace/blobs` (Substrate #11).
 *
 * Run:
 *   pnpm check:blob-store-invariants           (full bound)
 *   pnpm check:blob-store-invariants --light   (fast pre-panel / pre-land bound)
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import fc from 'fast-check';

import { createEditor, type EditorDocumentValue } from '../src';
import { sha256BitLengthWords } from '../src/core/sha256';
import {
  createGenesisKeyEpoch,
  generateDeviceIdentity,
  memoryStorageAdapter,
  rotateKeyEpoch,
  type StorageAdapter,
  unwrapEpochKey,
} from '../src/sync/local';
import { createWorkspace } from '../src/workspace';
import {
  type BlobE2eeConfig,
  BlobStoreError,
  type BlobUri,
  collectWorkspaceBlobGarbage,
  createBlobStore,
  createBlobUrlCache,
  createMemoryBlobRemote,
  createSha256Hasher,
  deriveBlobSlotId,
  fileSystemBlobStorageAdapter,
  formatBlobUri,
  isBlobUri,
  parseBlobHash,
  scanDocumentBlobRefs,
  sniffSafeBlobMimeType,
  syncWorkspaceBlobs,
} from '../src/workspace/blobs';
import { memoryFileSystemAdapter } from '../src/workspace/fs';
import { assertCalibration, assertReached } from './oracle-assertions';

const isLight = process.argv.includes('--light');
const seedArg = process.argv.find((arg) => arg.startsWith('--seed='));
const seed = seedArg
  ? Number.parseInt(seedArg.slice('--seed='.length), 10)
  : 20_261_211;
const runs = isLight ? 18 : 60;

const nodeSha256Hex = (bytes: Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex');

const concatBytes = (parts: readonly Uint8Array[]): Uint8Array => {
  let total = 0;

  for (const p of parts) total += p.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;

  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }

  return out;
};

const collectStream = async (
  stream: AsyncIterable<Uint8Array>
): Promise<Uint8Array> => {
  const parts: Uint8Array[] = [];

  for await (const chunk of stream) parts.push(chunk.slice());

  return concatBytes(parts);
};

const reached = new Set<string>();

// 1. Differential 64-bit streaming SHA-256 oracle.
const checkStreamingSha256 = (): void => {
  fc.assert(
    fc.property(
      fc.array(fc.uint8Array({ maxLength: 1024, minLength: 0 }), {
        maxLength: 16,
        minLength: 0,
      }),
      (chunks) => {
        const hasher = createSha256Hasher();

        for (const chunk of chunks) {
          hasher.update(chunk);
        }
        const full = concatBytes(chunks);
        const expected = nodeSha256Hex(full);
        const actual = hasher.digestHex();

        assert.equal(actual, expected);
        // Digest is non-mutating: calling twice returns identical output.
        assert.equal(hasher.digestHex(), expected);
        assert.equal(hasher.byteLength, full.byteLength);
      }
    ),
    { numRuns: runs, seed }
  );

  // Verify 64-bit bit-length words across 512 MiB (2^29) and 4 GiB (2^32) boundaries.
  const boundaryCases: readonly number[] = [
    0, 1, 55, 56, 64, 0x1f_ff_ff_ff, 0x20_00_00_00, 0xff_ff_ff_ff,
    0x1_00_00_00_00, 0x1_20_00_00_01,
  ];

  for (const byteLen of boundaryCases) {
    const highBytes = Math.floor(byteLen / 0x1_00_00_00_00);
    const lowBytes = byteLen - highBytes * 0x1_00_00_00_00;
    const [hi, lo] = sha256BitLengthWords(highBytes, lowBytes);
    const expectedBits = BigInt(byteLen) * 8n;
    const expectedHi = Number((expectedBits >> 32n) & 0xff_ff_ff_ffn);
    const expectedLo = Number(expectedBits & 0xff_ff_ff_ffn);

    assert.equal(hi, expectedHi, `high word mismatch at ${byteLen}`);
    assert.equal(lo, expectedLo, `low word mismatch at ${byteLen}`);
  }
  reached.add('sha256-streaming-64bit');
};

// 2. Chunked streaming write/read, half-open ranges, poisoning, and 0-byte empty blobs.
const checkChunkedWriteReadRanges = async (): Promise<void> => {
  await fc.assert(
    fc.asyncProperty(
      fc.uint8Array({ maxLength: 24_576, minLength: 0 }),
      fc.integer({ max: 8192, min: 4096 }),
      fc.array(fc.integer({ max: 2048, min: 1 }), {
        maxLength: 8,
        minLength: 1,
      }),
      fc.integer({ max: 30_000, min: 0 }),
      fc.option(fc.integer({ max: 30_000, min: 0 }), { nil: undefined }),
      async (payload, chunkSize, splitSizes, rawStart, rawEnd) => {
        const storage = memoryStorageAdapter();
        const store = createBlobStore({ chunkSize, storage });
        const stream = await store.openWrite();

        let cursor = 0;
        let splitIdx = 0;

        while (cursor < payload.byteLength) {
          const step = splitSizes[splitIdx % splitSizes.length];

          splitIdx += 1;
          await stream.write(payload.subarray(cursor, cursor + step));
          cursor += step;
        }

        const manifest = await stream.commit();

        assert.equal(manifest.hash, nodeSha256Hex(payload));
        assert.equal(manifest.uri, formatBlobUri(manifest.hash));
        assert.equal(manifest.size, payload.byteLength);
        assert.equal(
          manifest.chunkCount,
          payload.byteLength === 0
            ? 0
            : Math.ceil(payload.byteLength / chunkSize)
        );
        assert.equal(isBlobUri(manifest.uri), true);

        const fullRead = await collectStream(store.openRead(manifest.uri));

        assert.deepEqual(fullRead, payload);

        // Half-open range semantics.
        const start = Math.min(rawStart, payload.byteLength);
        const end = rawEnd === undefined ? undefined : Math.max(start, rawEnd);
        const expectedSlice = payload.subarray(
          start,
          end === undefined
            ? payload.byteLength
            : Math.min(end, payload.byteLength)
        );
        const actualRange = await store.read(manifest.uri, {
          range: { end, start },
        });

        assert.deepEqual(actualRange, expectedSlice);
      }
    ),
    { numRuns: runs, seed: seed + 1 }
  );

  // Explicit 0-byte empty blob and invalid-range rejection before storage access.
  const store = createBlobStore({
    chunkSize: 4096,
    storage: memoryStorageAdapter(),
  });
  const empty = await store.put(new Uint8Array(0));

  assert.equal(empty.size, 0);
  assert.equal(empty.chunkCount, 0);
  assert.deepEqual(
    await store.read(empty.uri, { range: { end: 0, start: 0 } }),
    new Uint8Array(0)
  );
  await assert.rejects(
    () => store.read(empty.uri, { range: { start: -1 } }),
    (err: unknown) =>
      err instanceof BlobStoreError && err.code === 'invalid-range'
  );
  await assert.rejects(
    () => store.read(empty.uri, { range: { end: 1, start: 2 } }),
    (err: unknown) =>
      err instanceof BlobStoreError && err.code === 'invalid-range'
  );
  await assert.rejects(
    () => store.read(empty.uri, { range: { start: Number.NaN } }),
    (err: unknown) =>
      err instanceof BlobStoreError && err.code === 'invalid-range'
  );

  // Write stream poisoning on storage failure prevents digest/IV corruption.
  let failSaves = false;
  const inner = memoryStorageAdapter();
  const flakyStorage: StorageAdapter = {
    load: (k) => inner.load(k),
    loadRange: (k) => inner.loadRange(k),
    remove: (k) => inner.remove(k),
    removeRange: (k) => inner.removeRange(k),
    save: async (k, d) => {
      if (failSaves) throw new Error('QuotaExceededError');
      await inner.save(k, d);
    },
  };
  const flakyStore = createBlobStore({
    chunkSize: 4096,
    storage: flakyStorage,
  });
  const poisonedStream = await flakyStore.openWrite();

  failSaves = true;
  await assert.rejects(() => poisonedStream.write(new Uint8Array(5000)));
  failSaves = false;
  await assert.rejects(
    () => poisonedStream.write(new Uint8Array(10)),
    (err: unknown) =>
      err instanceof BlobStoreError && err.code === 'already-closed'
  );
  await poisonedStream.abort();

  reached.add('chunked-ranges-and-poisoning');
};

// 3. Object-owned isolation: concurrent abort + GC never corrupts committed or in-flight blobs.
const checkObjectIsolationAndGc = async (): Promise<void> => {
  let clock = 1000;
  const storage = memoryStorageAdapter();
  const store = createBlobStore({
    chunkSize: 4096,
    now: () => clock,
    storage,
  });

  const sharedBytes = new Uint8Array(9000).fill(42);
  const streamA = await store.openWrite();
  const streamB = await store.openWrite();

  await streamA.write(sharedBytes.subarray(0, 5000));
  await streamB.write(sharedBytes);
  const committedB = await streamB.commit();

  // Tab A aborts after writing identical chunk bytes — must NOT corrupt B!
  await streamA.abort();
  assert.deepEqual(await store.read(committedB.uri), sharedBytes);

  // In-flight stream C within gracePeriodMs survives GC.
  const streamC = await store.openWrite();

  await streamC.write(new Uint8Array(5000).fill(7));
  clock += 10_000;
  const gc1 = await store.collectGarbage({
    gracePeriodMs: 60_000,
    liveRefs: [committedB.uri],
  });

  assert.equal(gc1.deletedObjects, 0);
  const committedC = await streamC.commit();

  assert.deepEqual(
    await store.read(committedC.uri),
    new Uint8Array(5000).fill(7)
  );

  // Dedup hit renews lease and keeps object alive.
  const secondPut = await store.put(sharedBytes);

  assert.equal(secondPut.uri, committedB.uri);

  // After grace period expires, dead blob C is collected while live blob B survives.
  clock += 120_000;
  const gc2 = await store.collectGarbage({
    gracePeriodMs: 60_000,
    liveRefs: [committedB.uri],
  });

  assert.equal(gc2.deletedObjects, 1);
  assert.equal(gc2.keptObjects, 1);
  assert.deepEqual(await store.read(committedB.uri), sharedBytes);
  assert.equal(await store.stat(committedC.uri), null);

  // Slow writer past grace period that gets reaped by GC MUST fail commit() fail-closed
  // instead of publishing a dangling manifest whose chunks were deleted.
  const staleWriter = await store.openWrite();

  await staleWriter.write(new Uint8Array(5000).fill(55));
  clock += 120_000;
  const gcReapStale = await store.collectGarbage({
    gracePeriodMs: 60_000,
    liveRefs: [committedB.uri],
  });

  assert.equal(gcReapStale.deletedObjects, 1);
  await assert.rejects(
    () => staleWriter.commit(),
    (err: unknown) => err instanceof BlobStoreError && err.code === 'aborted'
  );
  const staleHash = parseBlobHash(nodeSha256Hex(new Uint8Array(5000).fill(55)));

  assert.ok(staleHash);
  assert.equal(
    await store.stat(formatBlobUri(staleHash), { fetchRemote: false }),
    null
  );

  // Active slow writer that keeps writing small slices past gracePeriodMs refreshes its
  // lease by elapsed time and survives GC.
  const slowLive = await store.openWrite();
  const slowData = new Uint8Array(6000).fill(66);

  await slowLive.write(slowData.subarray(0, 1500));
  clock += 30_000;
  await slowLive.write(slowData.subarray(1500, 3000));
  clock += 30_000;
  await slowLive.write(slowData.subarray(3000, 4500));
  clock += 30_000;
  await slowLive.write(slowData.subarray(4500));
  const gcLiveSlow = await store.collectGarbage({
    gracePeriodMs: 60_000,
    liveRefs: [committedB.uri],
  });

  assert.equal(gcLiveSlow.deletedObjects, 0);
  const committedSlow = await slowLive.commit();

  assert.deepEqual(await store.read(committedSlow.uri), slowData);

  // Concurrent abort() while commit() is paused on storage.save never leaves a published
  // manifest with deleted chunks.
  let releaseSave: (() => void) | undefined;
  let savePausedResolve: (() => void) | undefined;
  const savePaused = new Promise<void>((resolve) => {
    savePausedResolve = resolve;
  });
  const baseStorage = memoryStorageAdapter();
  let interceptSlotSave = false;
  const gatedStorage: StorageAdapter = {
    load: (k) => baseStorage.load(k),
    loadRange: (k) => baseStorage.loadRange(k),
    remove: (k) => baseStorage.remove(k),
    removeRange: (k) => baseStorage.removeRange(k),
    save: async (k, d) => {
      if (interceptSlotSave && k[1] === 'slot') {
        interceptSlotSave = false;
        savePausedResolve?.();
        await new Promise<void>((resolve) => {
          releaseSave = resolve;
        });
      }
      await baseStorage.save(k, d);
    },
  };
  const raceStore = createBlobStore({ chunkSize: 4096, storage: gatedStorage });
  const raceStream = await raceStore.openWrite();
  const raceBytes = new Uint8Array(5000).fill(77);

  await raceStream.write(raceBytes);
  interceptSlotSave = true;
  const commitPromise = raceStream.commit();

  await savePaused;
  const abortPromise = raceStream.abort();

  releaseSave?.();
  const raceManifest = await commitPromise;

  await abortPromise;
  // Since commit() already reached slot publication before abort(), abort() must NOT wipe its chunks.
  assert.deepEqual(await raceStore.read(raceManifest.uri), raceBytes);

  // Dedup hit when an existing slot's head was deleted falls through to commit the fresh object.
  const orphanStorage = memoryStorageAdapter();
  const orphanStore = createBlobStore({
    chunkSize: 4096,
    storage: orphanStorage,
  });
  const orphanData = new Uint8Array(5000).fill(88);
  const firstOrphan = await orphanStore.put(orphanData);

  // Wipe heads & objects while leaving the stale plaintext slot behind.
  await orphanStorage.removeRange(['blobs', 'heads']);
  await orphanStorage.removeRange(['blobs', 'obj']);
  const repairedOrphan = await orphanStore.put(orphanData);

  assert.equal(repairedOrphan.uri, firstOrphan.uri);
  assert.deepEqual(await orphanStore.read(repairedOrphan.uri), orphanData);

  // Malicious remote manifest claiming size: 0 for a non-empty hash is rejected fail-closed,
  // and pull() preserves pendingPush on an unpushed local blob.
  const evilRemote = createMemoryBlobRemote();
  const evilStore = createBlobStore({
    chunkSize: 4096,
    remote: evilRemote,
    storage: memoryStorageAdapter(),
  });
  const fakeHash = parseBlobHash(nodeSha256Hex(new Uint8Array([9, 9, 9])));

  assert.ok(fakeHash);

  await evilRemote.putManifest(
    fakeHash,
    new TextEncoder().encode(
      JSON.stringify({
        chunkCount: 0,
        chunkSize: 4096,
        hash: fakeHash,
        objectId: 'fake-obj',
        size: 0,
        version: 1,
      })
    )
  );
  await assert.rejects(
    () => evilStore.read(formatBlobUri(fakeHash)),
    (err: unknown) =>
      err instanceof BlobStoreError && err.code === 'corrupt-manifest'
  );

  // pull() on an already-local unpushed blob keeps its pendingPush flag so sync() still pushes it.
  const pendingLocal = await evilStore.put(new Uint8Array([1, 2, 3, 4, 5]));

  await evilStore.pull(pendingLocal.uri);
  const syncAfterPull = await evilStore.sync();

  assert.ok(
    syncAfterPull.pushed.some((entry) => entry.uri === pendingLocal.uri)
  );

  // Default in-process lock serialization (without options.locks): commit() vs concurrent GC
  // never leaves an unreadable slot, AND interrupted GC (removeRange fails once) leaves the
  // head intact so the next GC sweep deletes all remaining chunks with zero orphans.
  let raceClock = 1000;
  let failRemoveRangeOnce = false;
  let headSaves = 0;
  const inProcBase = memoryStorageAdapter();
  const inProcStorage: StorageAdapter = {
    load: (k) => inProcBase.load(k),
    loadRange: (k) => inProcBase.loadRange(k),
    remove: (k) => inProcBase.remove(k),
    removeRange: async (k) => {
      if (failRemoveRangeOnce && k[1] === 'obj') {
        failRemoveRangeOnce = false;
        throw new Error('Transient removeRange failure');
      }
      await inProcBase.removeRange(k);
    },
    save: async (k, d) => {
      if (k[1] === 'heads') headSaves += 1;
      await inProcBase.save(k, d);
    },
  };
  const inProcStore = createBlobStore({
    chunkSize: 4096,
    now: () => raceClock,
    storage: inProcStorage,
  });

  // 50 small sub-chunk writes at a constant clock must NOT rewrite the head 50 times.
  headSaves = 0;
  const tinyStream = await inProcStore.openWrite();

  for (let i = 0; i < 50; i += 1) {
    await tinyStream.write(new Uint8Array(64).fill(i));
  }
  assert.equal(headSaves, 1);
  const tinyManifest = await tinyStream.commit();

  // Interrupted GC fails on removeRange once, then next GC cleans up 0 remaining obj keys.
  raceClock += 120_000;
  failRemoveRangeOnce = true;
  await assert.rejects(() =>
    inProcStore.collectGarbage({ gracePeriodMs: 60_000, liveRefs: [] })
  );
  const recoveryGc = await inProcStore.collectGarbage({
    gracePeriodMs: 60_000,
    liveRefs: [],
  });

  assert.equal(recoveryGc.deletedObjects, 1);
  const leftoverObj = await inProcBase.loadRange(['blobs', 'obj']);

  assert.equal(leftoverObj.length, 0);
  assert.equal(
    await inProcStore.stat(tinyManifest.uri, { fetchRemote: false }),
    null
  );

  // Pull vs GC: a slow pull whose writing head is reaped mid-flight rejects commit fail-closed
  // instead of publishing a chunkless slot that sync({ pullRefs }) would permanently skip.
  const pullRemote = createMemoryBlobRemote();
  const pullSeedStore = createBlobStore({
    chunkSize: 4096,
    remote: pullRemote,
    storage: memoryStorageAdapter(),
  });
  const pullPayload = new Uint8Array(10_000).fill(0x44);
  const pullManifest = await pullSeedStore.put(pullPayload);

  await pullSeedStore.push(pullManifest.uri);

  let pullClock = 1000;
  const pullStorage = memoryStorageAdapter();
  let triggerPullGcOnce = true;
  let pullStoreRef: ReturnType<typeof createBlobStore> | undefined;
  const gatedPullRemote: typeof pullRemote = {
    getChunk: async (objId, idx, opts) => {
      if (idx === 1 && triggerPullGcOnce && pullStoreRef) {
        triggerPullGcOnce = false;
        pullClock += 120_000;
        await pullStoreRef.collectGarbage({
          gracePeriodMs: 60_000,
          liveRefs: [pullManifest.uri],
        });
      }

      return pullRemote.getChunk(objId, idx, opts);
    },
    getManifest: (s, opts) => pullRemote.getManifest(s, opts),
    hasChunk: (o, i, opts) => pullRemote.hasChunk(o, i, opts),
    hasManifest: (s, opts) => pullRemote.hasManifest(s, opts),
    putChunk: (o, i, d, opts) => pullRemote.putChunk(o, i, d, opts),
    putManifest: (s, d, opts) => pullRemote.putManifest(s, d, opts),
    stats: () => pullRemote.stats(),
  };

  pullStoreRef = createBlobStore({
    chunkSize: 4096,
    now: () => pullClock,
    remote: gatedPullRemote,
    storage: pullStorage,
  });
  await assert.rejects(
    () => pullStoreRef.pull(pullManifest.uri),
    (err: unknown) => err instanceof BlobStoreError && err.code === 'aborted'
  );
  assert.equal(
    await pullStoreRef.stat(pullManifest.uri, { fetchRemote: false }),
    null
  );
  // Subsequent sync({ pullRefs }) still pulls cleanly!
  const recoveredSync = await pullStoreRef.sync({
    pullRefs: [pullManifest.uri],
  });

  assert.deepEqual(recoveredSync.pulled, [pullManifest.uri]);
  assert.deepEqual(
    await pullStoreRef.read(pullManifest.uri, { fetchRemote: false }),
    pullPayload
  );

  reached.add('object-isolation-and-gc');
};

// 4. E2EE authorization-domain slots, role rejection, O(1) rewrap, streaming reencrypt, key-unavailable.
const checkE2eeSlotsRewrapAndSecurity = async (): Promise<void> => {
  const admin = await generateDeviceIdentity({ deviceId: 'admin-dev' });
  const reader = await generateDeviceIdentity({ deviceId: 'read-dev' });
  const joiner = await generateDeviceIdentity({ deviceId: 'join-dev' });

  const epoch1 = await createGenesisKeyEpoch({
    adminIdentity: admin,
    docId: 'vault-domain-1',
    members: [
      { ...admin.publicIdentity, role: 'admin' },
      { ...reader.publicIdentity, role: 'read' },
    ],
    spaceId: 'space-a',
  });
  const epoch2 = await rotateKeyEpoch({
    addMembers: [{ ...joiner.publicIdentity, role: 'edit' }],
    adminIdentity: admin,
    previousEpochs: [epoch1.epochRecord],
  });
  const epoch3 = await rotateKeyEpoch({
    adminIdentity: admin,
    previousEpochs: [epoch1.epochRecord, epoch2.epochRecord],
    revokeDeviceIds: [reader.deviceId],
  });

  let adminActive = epoch1.epochRecord;
  let adminChain = [epoch1.epochRecord];
  const remote = createMemoryBlobRemote();

  const adminConfig: BlobE2eeConfig = {
    activeEpoch: () => adminActive,
    domainId: 'vault-domain-1',
    epochs: () => adminChain,
    identity: admin,
    spaceId: 'space-a',
    trustedGenesisEpochId: epoch1.epochRecord.epochId,
  };

  const adminStore = createBlobStore({
    chunkSize: 4096,
    e2ee: adminConfig,
    remote,
    storage: memoryStorageAdapter(),
  });

  const payload = new Uint8Array(10_000);

  for (let i = 0; i < payload.length; i += 1) payload[i] = (i * 31) & 0xff;

  const manifest1 = await adminStore.put(payload);

  assert.equal(manifest1.encrypted, true);
  assert.equal(manifest1.epochId, epoch1.epochRecord.epochId);

  const pushRes = await adminStore.push(manifest1.uri);

  assert.equal(pushRes.chunksUploaded, 3);
  assert.equal(pushRes.manifestUploaded, true);
  // Blind remote never stores plaintext hash as manifest key!
  assert.equal(await remote.hasManifest(manifest1.hash), false);
  assert.equal(await remote.hasManifest(pushRes.slotId), true);

  // Joiner at epoch2 cannot read epoch1 blob yet -> throws key-unavailable (not null!).
  const joinerStore = createBlobStore({
    chunkSize: 4096,
    e2ee: {
      activeEpoch: () => epoch2.epochRecord,
      domainId: 'vault-domain-1',
      epochs: () => [epoch1.epochRecord, epoch2.epochRecord],
      identity: joiner,
      spaceId: 'space-a',
      trustedGenesisEpochId: epoch1.epochRecord.epochId,
    },
    remote,
    storage: memoryStorageAdapter(),
  });

  await assert.rejects(
    () => joinerStore.stat(manifest1.uri),
    (err: unknown) =>
      err instanceof BlobStoreError && err.code === 'key-unavailable'
  );

  // O(1) rewrap on member join: rewrites slot ONLY, ZERO chunk re-uploads!
  adminActive = epoch2.epochRecord;
  adminChain = [epoch1.epochRecord, epoch2.epochRecord];
  const chunkPutsBeforeRewrap = remote.stats().chunkPuts;
  const rewrapped = await adminStore.rewrap(
    manifest1.uri,
    epoch2.epochRecord.epochId
  );

  assert.equal(rewrapped.epochId, epoch2.epochRecord.epochId);
  assert.equal(remote.stats().chunkPuts, chunkPutsBeforeRewrap);

  // Joiner now lazily pulls & decrypts exact payload + range!
  assert.deepEqual(await joinerStore.read(manifest1.uri), payload);
  assert.deepEqual(
    await joinerStore.read(manifest1.uri, {
      range: { end: 5000, start: 4000 },
    }),
    payload.subarray(4000, 5000)
  );

  // Read-only member is rejected fail-closed both on write and on tampered remote slots!
  const readerRemote = createMemoryBlobRemote();
  const readerStore = createBlobStore({
    chunkSize: 4096,
    e2ee: {
      activeEpoch: () => epoch1.epochRecord,
      domainId: 'vault-domain-1',
      epochs: () => [epoch1.epochRecord],
      identity: reader,
      spaceId: 'space-a',
      trustedGenesisEpochId: epoch1.epochRecord.epochId,
    },
    remote: readerRemote,
    storage: memoryStorageAdapter(),
  });

  await assert.rejects(
    () => readerStore.put(new Uint8Array([1, 2, 3, 4])),
    (err: unknown) =>
      err instanceof BlobStoreError && err.code === 'unauthorized-writer'
  );

  // Even if a malicious read-only client crafts an unsigned or tampered slot directly on the remote,
  // adminVerifierStore MUST reject it fail-closed with corrupt-manifest / unauthorized-writer!
  const readerUnwrap = await unwrapEpochKey(epoch1.epochRecord, reader);

  assert.equal(readerUnwrap.ok, true);
  if (!readerUnwrap.ok) throw new Error('Expected reader unwrap');
  const forgedHash = parseBlobHash(nodeSha256Hex(new Uint8Array([1, 2, 3, 4])));

  assert.ok(forgedHash);
  const forgedSlotId = await deriveBlobSlotId(readerUnwrap.epochKey, {
    domainId: 'vault-domain-1',
    epochId: epoch1.epochRecord.epochId,
    hash: forgedHash,
    spaceId: 'space-a',
  });

  await readerRemote.putManifest(
    forgedSlotId,
    new TextEncoder().encode(
      JSON.stringify({
        algorithm: 'aes-256-gcm+hkdf',
        ciphertext: 'AAAA',
        docId: 'vault-domain-1',
        epochId: epoch1.epochRecord.epochId,
        iv: 'AAAAAAAAAAAAAAAA',
        kind: 'blob',
        salt: 'AAAAAAAAAAAAAAAAAAAAAA',
        spaceId: 'space-a',
        version: 1,
        writerDeviceId: reader.deviceId,
      })
    )
  );

  const adminVerifierStore = createBlobStore({
    chunkSize: 4096,
    e2ee: {
      activeEpoch: () => epoch1.epochRecord,
      domainId: 'vault-domain-1',
      epochs: () => [epoch1.epochRecord],
      identity: admin,
      spaceId: 'space-a',
      trustedGenesisEpochId: epoch1.epochRecord.epochId,
    },
    remote: readerRemote,
    storage: memoryStorageAdapter(),
  });

  await assert.rejects(
    () => adminVerifierStore.stat(formatBlobUri(forgedHash)),
    (err: unknown) =>
      err instanceof BlobStoreError &&
      (err.code === 'corrupt-manifest' || err.code === 'unauthorized-writer')
  );

  // Full streaming reencrypt under epoch3 allocates fresh objectId + ciphertext chunks.
  adminActive = epoch3.epochRecord;
  adminChain = [epoch1.epochRecord, epoch2.epochRecord, epoch3.epochRecord];
  const chunkPutsBeforeReencrypt = remote.stats().chunkPuts;
  const reencrypted = await adminStore.reencrypt(
    manifest1.uri,
    epoch3.epochRecord.epochId
  );

  assert.equal(reencrypted.epochId, epoch3.epochRecord.epochId);
  assert.equal(remote.stats().chunkPuts, chunkPutsBeforeReencrypt + 3);
  assert.deepEqual(await adminStore.read(manifest1.uri), payload);

  // Reencrypting again for the SAME epoch succeeds (overwrites remote slot with ifAbsent: false),
  // targeting a pre-revocation epoch (which still includes revoked `editor`) is refused fail-closed,
  // and reencrypting for a non-active safe epoch targets that requested epoch rather than activeEpoch().
  const reencryptedSame = await adminStore.reencrypt(
    manifest1.uri,
    epoch3.epochRecord.epochId
  );

  assert.equal(reencryptedSame.epochId, epoch3.epochRecord.epochId);
  await assert.rejects(
    () => adminStore.reencrypt(manifest1.uri, epoch2.epochRecord.epochId),
    (err: unknown) =>
      err instanceof BlobStoreError && err.code === 'unauthorized-writer'
  );

  const epoch3b = await rotateKeyEpoch({
    adminIdentity: admin,
    previousEpochs: [
      epoch1.epochRecord,
      epoch2.epochRecord,
      epoch3.epochRecord,
    ],
  });

  adminActive = epoch3b.epochRecord;
  adminChain = [
    epoch1.epochRecord,
    epoch2.epochRecord,
    epoch3.epochRecord,
    epoch3b.epochRecord,
  ];
  const reencryptedTargetE3 = await adminStore.reencrypt(
    manifest1.uri,
    epoch3.epochRecord.epochId
  );

  assert.equal(reencryptedTargetE3.epochId, epoch3.epochRecord.epochId);
  adminActive = epoch3.epochRecord;
  adminChain = [epoch1.epochRecord, epoch2.epochRecord, epoch3.epochRecord];
  assert.deepEqual(await joinerStore.read(manifest1.uri), payload);

  // Post-genesis member (cannot unwrap epoch1) pulls epoch2 blobs via sync({ pullRefs })
  // without failing on unwrappable genesis epoch1.
  const freshJoinerStore = createBlobStore({
    chunkSize: 4096,
    e2ee: {
      activeEpoch: () => epoch2.epochRecord,
      domainId: 'vault-domain-1',
      epochs: () => [epoch1.epochRecord, epoch2.epochRecord],
      identity: joiner,
      spaceId: 'space-a',
      trustedGenesisEpochId: epoch1.epochRecord.epochId,
    },
    remote,
    storage: memoryStorageAdapter(),
  });
  const joinerSync = await freshJoinerStore.sync({ pullRefs: [manifest1.uri] });

  assert.deepEqual(joinerSync.failed, []);
  assert.deepEqual(joinerSync.pulled, [manifest1.uri]);
  assert.deepEqual(
    await freshJoinerStore.read(manifest1.uri, { fetchRemote: false }),
    payload
  );

  // Revoking an editor (joiner) in epoch4 does NOT brick admin's read/rewrap/reencrypt
  // of blobs written by joiner while joiner was an active editor in epoch2!
  const joinerBlobData = new Uint8Array(6000).fill(0xcd);
  const joinerBlob = await joinerStore.put(joinerBlobData);

  await joinerStore.push(joinerBlob.uri);
  const epoch4 = await rotateKeyEpoch({
    adminIdentity: admin,
    previousEpochs: [
      epoch1.epochRecord,
      epoch2.epochRecord,
      epoch3.epochRecord,
    ],
    revokeDeviceIds: [joiner.deviceId],
  });

  adminActive = epoch4.epochRecord;
  adminChain = [
    epoch1.epochRecord,
    epoch2.epochRecord,
    epoch3.epochRecord,
    epoch4.epochRecord,
  ];
  assert.deepEqual(await adminStore.read(joinerBlob.uri), joinerBlobData);
  const reencryptedRevoked = await adminStore.reencrypt(
    joinerBlob.uri,
    epoch4.epochRecord.epochId
  );

  assert.equal(reencryptedRevoked.epochId, epoch4.epochRecord.epochId);
  assert.deepEqual(await adminStore.read(joinerBlob.uri), joinerBlobData);

  // rewrap() on an unpushed local blob uploads missing chunks before publishing the new slot,
  // and GC cleans up both old and new slots (no orphaned slot keys).
  const unpushedStorage = memoryStorageAdapter();
  const unpushedRemote = createMemoryBlobRemote();
  let unpushedActive = epoch1.epochRecord;
  let unpushedChain = [epoch1.epochRecord];
  const unpushedAdmin = createBlobStore({
    chunkSize: 4096,
    e2ee: {
      activeEpoch: () => unpushedActive,
      domainId: 'vault-domain-1',
      epochs: () => unpushedChain,
      identity: admin,
      spaceId: 'space-a',
      trustedGenesisEpochId: epoch1.epochRecord.epochId,
    },
    remote: unpushedRemote,
    storage: unpushedStorage,
  });
  const unpushedData = new Uint8Array(5500).fill(0xef);
  const unpushedManifest = await unpushedAdmin.put(unpushedData);

  // Do NOT push() before rewrap().
  unpushedActive = epoch2.epochRecord;
  unpushedChain = [epoch1.epochRecord, epoch2.epochRecord];
  await unpushedAdmin.rewrap(unpushedManifest.uri, epoch2.epochRecord.epochId);

  const unpushedJoiner = createBlobStore({
    chunkSize: 4096,
    e2ee: {
      activeEpoch: () => epoch2.epochRecord,
      domainId: 'vault-domain-1',
      epochs: () => [epoch1.epochRecord, epoch2.epochRecord],
      identity: joiner,
      spaceId: 'space-a',
      trustedGenesisEpochId: epoch1.epochRecord.epochId,
    },
    remote: unpushedRemote,
    storage: memoryStorageAdapter(),
  });

  assert.deepEqual(
    await unpushedJoiner.read(unpushedManifest.uri),
    unpushedData
  );

  // GC deletes BOTH epoch1 and epoch2 slots for the rewrapped object.
  const gcRewrapped = await unpushedAdmin.collectGarbage({
    gracePeriodMs: 0,
    liveRefs: [],
  });

  assert.equal(gcRewrapped.deletedObjects, 1);
  const remainingSlots = await unpushedStorage.loadRange(['blobs', 'slot']);

  assert.equal(remainingSlots.length, 0);

  // Encrypted GC verifies slot readability BEFORE deleting chunks: corrupting a slot
  // even when the epoch key is available skips deletion instead of wiping chunks.
  const corruptGcStorage = memoryStorageAdapter();
  const corruptGcStore = createBlobStore({
    chunkSize: 4096,
    e2ee: {
      activeEpoch: () => epoch1.epochRecord,
      domainId: 'vault-domain-1',
      epochs: () => [epoch1.epochRecord],
      identity: admin,
      spaceId: 'space-a',
      trustedGenesisEpochId: epoch1.epochRecord.epochId,
    },
    storage: corruptGcStorage,
  });

  await corruptGcStore.put(new Uint8Array(5000).fill(0x33));
  const savedSlots = await corruptGcStorage.loadRange(['blobs', 'slot']);

  assert.equal(savedSlots.length, 1);
  await corruptGcStorage.save(
    savedSlots[0].key,
    new TextEncoder().encode('{"corrupt":true}')
  );
  const corruptGcReport = await corruptGcStore.collectGarbage({
    gracePeriodMs: 0,
    liveRefs: [],
  });

  assert.equal(corruptGcReport.deletedObjects, 0);
  assert.equal(corruptGcReport.skippedUnreadable, 1);
  const survivingObjEntries = await corruptGcStorage.loadRange([
    'blobs',
    'obj',
  ]);

  assert.ok(survivingObjEntries.length > 0);

  // Remote-only rewrap works O(1) even when optional BlobRemote.hasChunk is omitted, and never
  // fabricates a chunkless local slot that would break subsequent sync({ pullRefs }) / local reads.
  const noHasChunkRemote = createMemoryBlobRemote();
  const strippedRemote = {
    getChunk: noHasChunkRemote.getChunk,
    getManifest: noHasChunkRemote.getManifest,
    hasManifest: noHasChunkRemote.hasManifest,
    putChunk: noHasChunkRemote.putChunk,
    putManifest: noHasChunkRemote.putManifest,
  };
  const publisherA = createBlobStore({
    chunkSize: 4096,
    e2ee: {
      activeEpoch: () => epoch1.epochRecord,
      domainId: 'vault-domain-1',
      epochs: () => [epoch1.epochRecord],
      identity: admin,
      spaceId: 'space-a',
      trustedGenesisEpochId: epoch1.epochRecord.epochId,
    },
    remote: strippedRemote,
    storage: memoryStorageAdapter(),
  });
  const remoteOnlyData = new Uint8Array(6500).fill(0x7a);
  const publishedA = await publisherA.put(remoteOnlyData);

  await publisherA.push(publishedA.uri);

  const remoteOnlyAdminB = createBlobStore({
    chunkSize: 4096,
    e2ee: {
      activeEpoch: () => epoch2.epochRecord,
      domainId: 'vault-domain-1',
      epochs: () => [epoch1.epochRecord, epoch2.epochRecord],
      identity: admin,
      spaceId: 'space-a',
      trustedGenesisEpochId: epoch1.epochRecord.epochId,
    },
    remote: strippedRemote,
    storage: memoryStorageAdapter(),
  });
  const chunkPutsBeforeRemoteRewrap = noHasChunkRemote.stats().chunkPuts;

  await remoteOnlyAdminB.rewrap(publishedA.uri, epoch2.epochRecord.epochId);
  assert.equal(noHasChunkRemote.stats().chunkPuts, chunkPutsBeforeRemoteRewrap);
  assert.equal(
    await remoteOnlyAdminB.stat(publishedA.uri, { fetchRemote: false }),
    null
  );
  const syncAfterRemoteRewrap = await remoteOnlyAdminB.sync({
    pullRefs: [publishedA.uri],
  });

  assert.deepEqual(syncAfterRemoteRewrap.pulled, [publishedA.uri]);
  assert.deepEqual(
    await remoteOnlyAdminB.read(publishedA.uri, { fetchRemote: false }),
    remoteOnlyData
  );

  // Failed reencrypt() (remote refuses manifest update once) preserves pendingPush + overwriteRemote
  // retry state so a subsequent sync() retries with ifAbsent: false and succeeds.
  let refuseNextOverwrite = false;
  const flakyReencryptBase = createMemoryBlobRemote();
  const flakyReencryptRemote: typeof flakyReencryptBase = {
    getChunk: (o, i, opts) => flakyReencryptBase.getChunk(o, i, opts),
    getManifest: (s, opts) => flakyReencryptBase.getManifest(s, opts),
    hasChunk: (o, i, opts) => flakyReencryptBase.hasChunk(o, i, opts),
    hasManifest: (s, opts) => flakyReencryptBase.hasManifest(s, opts),
    putChunk: (o, i, d, opts) => flakyReencryptBase.putChunk(o, i, d, opts),
    putManifest: async (s, d, opts) => {
      if (refuseNextOverwrite && opts?.ifAbsent === false) {
        refuseNextOverwrite = false;

        return false;
      }

      return flakyReencryptBase.putManifest(s, d, opts);
    },
    stats: () => flakyReencryptBase.stats(),
  };
  const retryStore = createBlobStore({
    chunkSize: 4096,
    e2ee: {
      activeEpoch: () => epoch3.epochRecord,
      domainId: 'vault-domain-1',
      epochs: () => [
        epoch1.epochRecord,
        epoch2.epochRecord,
        epoch3.epochRecord,
      ],
      identity: admin,
      spaceId: 'space-a',
      trustedGenesisEpochId: epoch1.epochRecord.epochId,
    },
    remote: flakyReencryptRemote,
    storage: memoryStorageAdapter(),
  });
  const retryData = new Uint8Array(5000).fill(0x6b);
  const retryManifest = await retryStore.put(retryData);

  await retryStore.push(retryManifest.uri);
  refuseNextOverwrite = true;
  await assert.rejects(
    () => retryStore.reencrypt(retryManifest.uri, epoch3.epochRecord.epochId),
    (err: unknown) =>
      err instanceof BlobStoreError && err.code === 'remote-unavailable'
  );
  // Subsequent sync() MUST retry the pending overwrite and update the remote slot!
  const retrySync = await retryStore.sync();

  assert.deepEqual(retrySync.failed, []);
  assert.equal(retrySync.pushed.length, 1);
  assert.equal(retrySync.pushed[0].manifestUploaded, true);

  // Unlinkable slot IDs across epochs / domains.
  const hash = parseBlobHash(manifest1.hash);

  assert.ok(hash);
  const slotE1 = await deriveBlobSlotId(epoch1.epochKey, {
    domainId: 'vault-domain-1',
    epochId: epoch1.epochRecord.epochId,
    hash,
    spaceId: 'space-a',
  });
  const slotE2 = await deriveBlobSlotId(epoch2.epochKey, {
    domainId: 'vault-domain-1',
    epochId: epoch2.epochRecord.epochId,
    hash,
    spaceId: 'space-a',
  });

  assert.notEqual(slotE1, slotE2);
  assert.notEqual(slotE1, hash);

  reached.add('e2ee-slots-rewrap-reencrypt-and-auth');
};

// 5. Workspace fail-closed GC, ref-driven egress gating, filesystem adapter, and safe URL cache.
const checkWorkspaceFsAndUrlCache = async (): Promise<void> => {
  const fs = memoryFileSystemAdapter();
  const fsStorage = fileSystemBlobStorageAdapter(fs, '.plite/blobs');
  const remote = createMemoryBlobRemote();
  let clock = 1000;
  const blobs = createBlobStore({
    chunkSize: 4096,
    now: () => clock,
    remote,
    storage: fsStorage,
  });

  const publicBytes = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4,
  ]);
  const privateBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 5, 6, 7]);
  const htmlBytes = new TextEncoder().encode('<script>alert(1)</script>');

  const pubManifest = await blobs.put(publicBytes);
  const privManifest = await blobs.put(privateBytes);
  const htmlManifest = await blobs.put(htmlBytes);

  // MIME sniffing allows safe PNG/PDF and refuses active HTML/SVG -> octet-stream.
  assert.equal(sniffSafeBlobMimeType(publicBytes), 'image/png');
  assert.equal(sniffSafeBlobMimeType(privateBytes), 'application/pdf');
  assert.equal(sniffSafeBlobMimeType(htmlBytes), 'application/octet-stream');

  // Refcounted URL cache coalesces concurrent acquires and revokes only on refcount 0.
  let nextUrlId = 0;
  const activeUrls = new Set<string>();
  const urlCache = createBlobUrlCache(blobs, {
    urlApi: {
      createObjectURL: (blob) => {
        nextUrlId += 1;
        const url = `blob:mock/${nextUrlId}:${blob.type}`;

        activeUrls.add(url);

        return url;
      },
      revokeObjectURL: (url) => {
        activeUrls.delete(url);
      },
    },
  });

  const [h1, h2] = await Promise.all([
    urlCache.acquire(pubManifest.uri),
    urlCache.acquire(pubManifest.uri),
  ]);

  assert.ok(h1 && h2);
  assert.equal(h1.url, h2.url);
  assert.equal(h1.mimeType, 'image/png');
  assert.equal(activeUrls.size, 1);
  h1.release();
  assert.equal(activeUrls.size, 1);
  h2.release();
  assert.equal(activeUrls.size, 0);

  const htmlHandle = await urlCache.acquire(htmlManifest.uri);

  assert.ok(htmlHandle);
  assert.equal(htmlHandle.mimeType, 'application/octet-stream');
  urlCache.dispose();
  assert.equal(activeUrls.size, 0);

  // Workspace scan covers children, roots, records, meta (cycle-safe).
  const cyclicMeta: Record<string, unknown> = {
    banner: `cover ${pubManifest.uri}`,
  };

  cyclicMeta.self = cyclicMeta;
  const syntheticDoc: EditorDocumentValue = {
    children: [{ children: [{ text: `see ${privManifest.uri}` }], type: 'p' }],
    meta: cyclicMeta,
    records: {},
    roots: {},
  };
  const scanned = scanDocumentBlobRefs(syntheticDoc);

  assert.equal(scanned.has(pubManifest.uri), true);
  assert.equal(scanned.has(privManifest.uri), true);

  // Workspace ref-driven sync excludes private doc blobs from remote egress!
  const workspace = createWorkspace({
    createEditor: ({ initialValue }) => createEditor({ initialValue }),
  });

  const pubHandle = workspace.create({
    initialValue: {
      children: [{ children: [{ text: pubManifest.uri }], type: 'p' }],
    },
  });
  const privHandle = workspace.create({
    initialValue: {
      children: [{ children: [{ text: privManifest.uri }], type: 'p' }],
    },
  });

  const syncRes = await syncWorkspaceBlobs({
    authorizeDoc: (docId) => docId !== privHandle.id,
    blobs,
    workspace,
  });

  assert.equal(syncRes.pushed.length, 1);
  assert.equal(syncRes.pushed[0].uri, pubManifest.uri);
  assert.equal(await remote.hasManifest(pubManifest.hash), true);
  assert.equal(await remote.hasManifest(privManifest.hash), false);

  // Workspace GC retains both live doc blobs and deletes unreferenced htmlManifest.
  clock += 120_000;
  const gcReport = await collectWorkspaceBlobGarbage({
    blobs,
    gracePeriodMs: 60_000,
    workspace,
  });

  assert.equal(gcReport.deletedObjects, 1);
  assert.equal(gcReport.keptObjects, 2);
  assert.equal(
    await blobs.stat(htmlManifest.uri, { fetchRemote: false }),
    null
  );
  assert.ok(await blobs.stat(pubManifest.uri, { fetchRemote: false }));
  assert.ok(await blobs.stat(privManifest.uri, { fetchRemote: false }));
  assert.ok(pubHandle.id !== privHandle.id);

  workspace.destroy();
  reached.add('workspace-fs-egress-and-url-cache');
};

const run = async (): Promise<void> => {
  checkStreamingSha256();
  await checkChunkedWriteReadRanges();
  await checkObjectIsolationAndGc();
  await checkE2eeSlotsRewrapAndSecurity();
  await checkWorkspaceFsAndUrlCache();

  // Must-fail oracle calibrations proving guards catch real defects.
  assertCalibration('invalid-uri-rejected', 'invalid-argument', () => {
    const store = createBlobStore({ storage: memoryStorageAdapter() });

    try {
      store.openRead('blob:https://example.com/uuid' as BlobUri);
    } catch (error) {
      if (error instanceof BlobStoreError) {
        throw new Error(`${error.code}: ${error.message}`, { cause: error });
      }
      throw error;
    }
  });

  await assert.rejects(
    async () => {
      const storage = memoryStorageAdapter();
      const store = createBlobStore({ chunkSize: 4096, storage });
      const manifest = await store.put(new Uint8Array(6000).fill(9));
      const objChunks = await storage.loadRange(['blobs', 'obj']);
      const firstChunk = objChunks.find((c) => c.key[3] === 'c');

      assert.ok(firstChunk);
      const corrupted = firstChunk.data.slice();

      corrupted[0] ^= 0xff;
      await storage.save(firstChunk.key, corrupted);
      await store.read(manifest.uri);
    },
    (err: unknown) =>
      err instanceof BlobStoreError && err.code === 'corrupt-chunk'
  );

  await assert.rejects(
    async () => {
      const remote = createMemoryBlobRemote();
      const store = createBlobStore({
        authorizeEgress: () => false,
        remote,
        storage: memoryStorageAdapter(),
      });
      const m = await store.put(new Uint8Array([1, 2, 3]));

      await store.push(m.uri);
    },
    (err: unknown) =>
      err instanceof BlobStoreError && err.code === 'egress-denied'
  );

  for (const stateName of [
    'sha256-streaming-64bit',
    'chunked-ranges-and-poisoning',
    'object-isolation-and-gc',
    'e2ee-slots-rewrap-reencrypt-and-auth',
    'workspace-fs-egress-and-url-cache',
  ]) {
    assertReached(stateName, reached.has(stateName));
  }

  console.info(
    `[check:blob-store-invariants] PASS (${isLight ? 'light' : 'full'}, seed=${seed}, runs=${runs})`
  );
};

await run();
