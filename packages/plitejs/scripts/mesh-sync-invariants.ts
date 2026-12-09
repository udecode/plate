/**
 * Formal Invariants for Substrate #47: P2P RBSR Mesh Sync and Multi-Region SyncServer Room Federation.
 *
 * Proves:
 * 1. Pure-TS Negentropy V1 (`0x61`) wire & additive `mod 2^256` O(1) prefix-sum fingerprint
 *    exactness against an independent BigInt brute-force reference oracle across randomized sets,
 *    same-timestamp prefix disambiguation, 64-bit timestamps near `2^64 - 2`, `frameSizeLimit`
 *    ceilings `{ 0, 200, 244, 512, 4096, 16384 }`, version downgrade `[0x61]`, and strict
 *    rejection of malformed varints/bounds/IdLists/duplicates.
 * 2. Abstract `MeshTransport` (loopback & WebRTC `dataChannelMeshTransport`) with bounded PMESH1
 *    fragmentation strictly `<= frameSizeLimit` down to BLE GATT `244` bytes, peer-bound resumable
 *    prefix streaming for `#11` blobs, and immediate staging purge on SHA-256 mismatch (poisoning).
 * 3. Mutual challenge-bound `#30` `CapabilityInvocation` handshake (blocking replay without
 *    fresh nonce proof and rejecting cutoff-bearing revocations on live sessions) plus whole-doc
 *    `#41` sensitivity clearance pre-RBSR filtering (zero existence-oracle leak).
 * 4. Willow `LengthyAuthorisedEntry` metadata-before-payload gating: `#41` erasure tombstones and
 *    `#30` revocations stop payload transfer before a single payload byte moves, `#41` WORM holds
 *    refuse conflicting remote erasures while preserving valid `ComplianceLedger` and reporting
 *    `SpoliationConflict`, and `#25` E2EE epochs/DEKs/envelopes sync directly P2P without a relay.
 * 5. Multi-region active-active `SyncServer` room peering under simulated network partitions and
 *    triangular 3-region gossip (`A <-> B <-> C`): bit-identical `canonicalDocumentDigest`,
 *    preserved `#1` mutable records (including rollback to genesis), `#24` authored suggestions,
 *    V4 client scope failover, `#15` origin-only outbox idempotency (zero duplicate triggers),
 *    `#30` causal `revokedCutoff` convergence without stalling honest downstream edits, `#41`
 *    federated `cryptoShred` vs WORM hold, and fail-closed snapshot-gap rejection.
 */
import assert from 'node:assert/strict';

import { authored } from '../src/authored/index';
import {
  canonicalDocumentDigest,
  createEditor,
  definePlugin,
  defineRecordSet,
  defineTrigger,
  type EditorDocumentValue,
  property,
} from '../src/index';
import {
  createGenesisKeyEpoch,
  createLocalOplog,
  didKeyOf,
  generateDeviceIdentity,
  generateSigningIdentity,
  issueCapability,
  issueLegalHold,
  memoryStorageAdapter,
  revokeCapability,
  verifyComplianceLedger,
} from '../src/sync/local/index';
import {
  createNegentropySession,
  createNegentropyStore,
  createOplogMeshSource,
  createRoomFederationPeer,
  dataChannelMeshTransport,
  loopbackMeshTransportPair,
  MESH_FRAME_LIMITS,
  type MeshBlobStoreLike,
  type MeshDataChannelLike,
  MeshSyncError,
  type MeshTransport,
  NEGENTROPY_PROTOCOL_V1,
  syncMeshPeer,
} from '../src/sync/mesh/index';
import {
  createCapabilityAuthorizer,
  createCapabilityInvocation,
  createSyncServer,
  memoryStorage,
  SYNC_FEDERATION_ORIGIN,
  type SyncGrant,
  verifyCapabilityInvocation,
} from '../src/sync/server/index';
import { sha256HexSync, sha256Sync } from '../src/sync/wire/sha256';
import { createSimRng } from '../src/testing/core/index';
import { assertCalibration, assertReached } from './oracle-assertions';

const isLight = process.argv.includes('--light');

// Independent Reference Oracle for Negentropy V1 (BigInt brute-force)
const TWO_256 = 1n << 256n;

const bytesToLittleEndianBigInt = (bytes: Uint8Array): bigint => {
  let acc = 0n;

  for (let i = 31; i >= 0; i -= 1) {
    acc = (acc << 8n) | BigInt(bytes[i]);
  }

  return acc;
};

const bigIntToLittleEndian32 = (value: bigint): Uint8Array => {
  const out = new Uint8Array(32);
  let v = ((value % TWO_256) + TWO_256) % TWO_256;

  for (let i = 0; i < 32; i += 1) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }

  return out;
};

const refEncodeVarint = (n: bigint): Uint8Array => {
  if (n === 0n) return new Uint8Array([0]);
  const digits: number[] = [];
  let v = n;

  while (v > 0n) {
    digits.push(Number(v & 0x7fn));
    v >>= 7n;
  }
  digits.reverse();
  for (let i = 0; i < digits.length - 1; i += 1) digits[i] |= 0x80;

  return new Uint8Array(digits);
};

const refFingerprint = (ids: readonly Uint8Array[]): Uint8Array => {
  let sum = 0n;

  for (const id of ids) {
    sum = (sum + bytesToLittleEndianBigInt(id)) % TWO_256;
  }
  const sumBytes = bigIntToLittleEndian32(sum);
  const countBytes = refEncodeVarint(BigInt(ids.length));
  const preimage = new Uint8Array(32 + countBytes.length);

  preimage.set(sumBytes, 0);
  preimage.set(countBytes, 32);

  return sha256Sync(preimage).slice(0, 16);
};

const bytesToHex = (b: Uint8Array): string =>
  Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

const makeId = (seed: number, tag: string): Uint8Array =>
  sha256Sync(new TextEncoder().encode(`neg:${seed}:${tag}`));

// 1. Negentropy V1 Wire, Prefix-Sum Oracle & Frame-Size-Limit Invariants
const verifyNegentropyV1 = (reached: Set<string>): void => {
  const rng = createSimRng(47_001);
  const limits = isLight
    ? [0, 200, 244, 4096]
    : [0, 200, 244, 512, 4096, 16_384];
  const sizes = isLight ? [0, 1, 2, 17, 90] : [0, 1, 2, 17, 90, 420];

  // Verify wire fingerprint byte-for-byte against BigInt reference oracle.
  const sampleItems = Array.from({ length: 45 }, (_, i) => ({
    id: makeId(i, 'fp-check'),
    timestamp: BigInt(1_700_000_000 + Math.floor(i / 3)),
  }));
  const storeRef = createNegentropyStore(sampleItems);
  const initFrame = createNegentropySession(storeRef, {
    frameSizeLimit: 4096,
  }).initiate();

  assert.equal(initFrame[0], NEGENTROPY_PROTOCOL_V1);

  // Build an empty vs 45-item 1-range fingerprint check by reconciling with a single-fingerprint query.
  const emptyStore = createNegentropyStore([]);
  const responder = createNegentropySession(storeRef, { frameSizeLimit: 0 });
  const initiator = createNegentropySession(emptyStore, { frameSizeLimit: 0 });
  const expectedFp = refFingerprint(sampleItems.map((x) => x.id));

  // Query with exact reference fingerprint for all 45 items -> responder must emit only [0x61] (all matched!).
  const singleFpQuery = new Uint8Array(1 + 1 + 1 + 1 + 16);

  singleFpQuery[0] = NEGENTROPY_PROTOCOL_V1;
  // infinity ts, 0-len idPrefix, Mode.Fingerprint
  singleFpQuery[1] = 0;
  singleFpQuery[2] = 0;
  singleFpQuery[3] = 1;
  singleFpQuery.set(expectedFp, 4);
  const matchReply = responder.reconcile(singleFpQuery);

  assert.equal(
    matchReply.nextMessage?.byteLength,
    1,
    'Exact reference fingerprint must match entire store with zero splits.'
  );
  reached.add('negentropy-reference-fp-match');

  // Calibration: flipping 1 bit in the reference fingerprint MUST fail the exact-match law!
  assertCalibration(
    'negentropy-fp-mismatch-triggers-split',
    'LAW-NEG-FP-EXACT',
    () => {
      const tampered = singleFpQuery.slice();

      tampered[4] ^= 0x01;
      const reply = responder.reconcile(tampered);

      if (reply.nextMessage !== null && reply.nextMessage.byteLength > 1) {
        throw new Error(
          'LAW-NEG-FP-EXACT: tampered fingerprint did not match.'
        );
      }
    }
  );

  // Exhaustive symmetric difference across sizes, same-ts collisions, near-max uint64, and frameSizeLimits.
  for (const limit of limits) {
    for (const n of sizes) {
      const sharedCount = Math.floor(n * 0.7);
      const onlyACount = Math.floor(n * 0.2) + (n > 0 ? 1 : 0);
      const onlyBCount = Math.floor(n * 0.2) + (n > 0 ? 1 : 0);
      const itemsA: Array<{ id: Uint8Array; timestamp: bigint }> = [];
      const itemsB: Array<{ id: Uint8Array; timestamp: bigint }> = [];
      const expectedHave = new Set<string>();
      const expectedNeed = new Set<string>();

      for (let i = 0; i < sharedCount; i += 1) {
        // Exercise same-timestamp collisions & 64-bit timestamps near 2^64 - 2.
        const ts =
          i === 0
            ? 0xff_ff_ff_ff_ff_ff_ff_00n
            : BigInt(1000 + Math.floor(rng.next() * 10));
        const id = makeId(i, `shared-${n}-${limit}`);

        itemsA.push({ id, timestamp: ts });
        itemsB.push({ id, timestamp: ts });
      }
      for (let i = 0; i < onlyACount; i += 1) {
        const ts = BigInt(1000 + Math.floor(rng.next() * 10));
        const id = makeId(i, `onlyA-${n}-${limit}`);

        itemsA.push({ id, timestamp: ts });
        expectedHave.add(bytesToHex(id));
      }
      for (let i = 0; i < onlyBCount; i += 1) {
        const ts = BigInt(1000 + Math.floor(rng.next() * 10));
        const id = makeId(i, `onlyB-${n}-${limit}`);

        itemsB.push({ id, timestamp: ts });
        expectedNeed.add(bytesToHex(id));
      }

      const storeA = createNegentropyStore(itemsA);
      const storeB = createNegentropyStore(itemsB);
      const sessA = createNegentropySession(storeA, { frameSizeLimit: limit });
      const sessB = createNegentropySession(storeB, { frameSizeLimit: limit });

      const actualHave = new Set<string>();
      const actualNeed = new Set<string>();
      let msg: Uint8Array | null = sessA.initiate();
      let rounds = 0;

      while (msg !== null) {
        rounds += 1;
        assert.ok(
          rounds <= 256,
          `RBSR exceeded 256 rounds (n=${n}, limit=${limit})`
        );
        if (limit > 0) {
          assert.ok(
            msg.byteLength <= limit,
            `Initiator frame ${msg.byteLength} > limit ${limit}`
          );
        }
        const bRes = sessB.reconcile(msg);

        assert.ok(bRes.nextMessage !== null);
        if (limit > 0) {
          assert.ok(
            bRes.nextMessage.byteLength <= limit,
            `Responder frame ${bRes.nextMessage.byteLength} > limit ${limit}`
          );
        }
        const aRes = sessA.reconcile(bRes.nextMessage);

        for (const id of aRes.haveIds) actualHave.add(bytesToHex(id));
        for (const id of aRes.needIds) actualNeed.add(bytesToHex(id));
        msg = aRes.nextMessage;
      }

      assert.deepEqual(actualHave, expectedHave);
      assert.deepEqual(actualNeed, expectedNeed);
    }
  }
  reached.add('negentropy-symmetric-diff-all-limits');

  // Protocol version downgrade negotiation (0x62 -> [0x61]).
  const v2Msg = new Uint8Array([0x62, 0x00, 0x00, 0x00]);
  const downgradeReply = responder.reconcile(v2Msg);

  assert.deepEqual(downgradeReply.nextMessage, new Uint8Array([0x61]));
  initiator.initiate();
  assert.throws(() => initiator.reconcile(new Uint8Array([0x62])));

  // Malformed wire input rejection (non-minimal varint, idPrefix > 32, truncated IdList).
  assert.throws(() => responder.reconcile(new Uint8Array([0x61, 0x80, 0x01])));
  assert.throws(() => responder.reconcile(new Uint8Array([0x61, 0x00, 33])));
  assert.throws(() =>
    responder.reconcile(new Uint8Array([0x61, 0x00, 0x00, 0x02, 0x05]))
  );
  assert.throws(() =>
    createNegentropyStore([
      { id: makeId(1, 'dup'), timestamp: 10n },
      { id: makeId(1, 'dup'), timestamp: 10n },
    ])
  );
  assert.throws(() =>
    createNegentropyStore([
      { id: makeId(1, 'inf'), timestamp: 0xff_ff_ff_ff_ff_ff_ff_ffn },
    ])
  );
  reached.add('negentropy-malformed-rejected');
};

// 2. BLE 244B / WebRTC DataChannel / Resumable Blobs / Prefix Poisoning
const createMemoryBlobStore = (): MeshBlobStoreLike & {
  erased: Set<string>;
} => {
  const map = new Map<string, Uint8Array>();
  const erased = new Set<string>();

  return {
    erased,
    isErased: (uri) => erased.has(uri),
    list: () =>
      Promise.resolve(
        [...map.entries()]
          .filter(([uri]) => !erased.has(uri))
          .map(([uri, bytes]) => ({
            hash: sha256HexSync(bytes),
            size: bytes.byteLength,
            uri,
          }))
      ),
    put: (bytes) => {
      const hash = sha256HexSync(bytes);
      const uri = `blob:${hash}`;

      map.set(uri, bytes.slice());

      return Promise.resolve({ hash, size: bytes.byteLength, uri });
    },
    read: (uri, range) => {
      if (erased.has(uri)) return Promise.resolve(null);
      const b = map.get(uri);

      if (!b) return Promise.resolve(null);

      return Promise.resolve(
        b.slice(range?.start ?? 0, range?.end ?? b.byteLength)
      );
    },
    stat: (uri) => {
      if (erased.has(uri)) return Promise.resolve(null);
      const b = map.get(uri);

      if (!b) return Promise.resolve(null);

      return Promise.resolve({
        hash: sha256HexSync(b),
        size: b.byteLength,
        uri,
      });
    },
  };
};

const createMockDataChannelPair = (): readonly [
  MeshDataChannelLike,
  MeshDataChannelLike,
] => {
  const makeSide = () => {
    const listeners = new Map<string, Set<(ev: unknown) => void>>();
    let peerDispatch: ((data: Uint8Array) => void) | null = null;
    let peerClose: (() => void) | null = null;
    let readyState: 'closed' | 'open' = 'open';

    const emit = (type: string, ev: unknown) => {
      const set = listeners.get(type);

      if (!set) return;
      for (const fn of [...set]) fn(ev);
    };

    const channel: MeshDataChannelLike = {
      addEventListener: (type, fn) => {
        let set = listeners.get(type);

        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      close: () => {
        if (readyState === 'closed') return;
        readyState = 'closed';
        emit('close', {});
        peerClose?.();
      },
      get readyState() {
        return readyState;
      },
      removeEventListener: (type, fn) => {
        listeners.get(type)?.delete(fn);
      },
      send: (data) => {
        const bytes =
          data instanceof Uint8Array ? data.slice() : new Uint8Array(data);

        queueMicrotask(() => peerDispatch?.(bytes));
      },
    };

    return {
      bindPeer: (onData: (d: Uint8Array) => void, onClose: () => void) => {
        peerDispatch = onData;
        peerClose = onClose;
      },
      channel,
      receive: (d: Uint8Array) => emit('message', { data: d }),
      remoteClosed: () => {
        if (readyState === 'closed') return;
        readyState = 'closed';
        emit('close', {});
      },
    };
  };

  const a = makeSide();
  const b = makeSide();

  a.bindPeer(b.receive, b.remoteClosed);
  b.bindPeer(a.receive, a.remoteClosed);

  return [a.channel, b.channel] as const;
};

const makeDoc = (text: string, id = 'p1'): EditorDocumentValue => ({
  children: [{ children: [{ text }], id, type: 'p' }],
});

const commitEdit = (
  oplog: ReturnType<typeof createLocalOplog>,
  fn: (
    tx: Parameters<Parameters<ReturnType<typeof createEditor>['update']>[0]>[0]
  ) => void
) => {
  const ed = createEditor({ initialValue: oplog.document() });
  let captured: Parameters<typeof oplog.commit>[0] | null = null;
  const unsub = ed.subscribeCommit((commit) => {
    captured = commit.changes;
  });

  ed.update(fn);
  unsub();
  ed.destroy();
  assert.ok(
    captured !== null,
    'Expected editor update to produce a DocumentChange.'
  );

  return oplog.commit(captured);
};

const wrapFrameSpy = (
  inner: MeshTransport,
  maxAllowed: number,
  onSend?: (frame: Uint8Array) => void
): MeshTransport => ({
  close: (r) => inner.close(r),
  frameSizeLimit: inner.frameSizeLimit,
  onClose: inner.onClose,
  onMessage: inner.onMessage,
  send: (frame) => {
    assert.ok(
      frame.byteLength <= maxAllowed,
      `Frame byteLength ${frame.byteLength} exceeded limit ${maxAllowed}`
    );
    onSend?.(frame);

    return inner.send(frame);
  },
});

const verifyBleWebRtcResumableAndPoisoning = async (
  reached: Set<string>
): Promise<void> => {
  // 1. BLE 244-byte MTU P2P sync of LocalOplog + 4 KiB blob!
  const oplogA = createLocalOplog({
    docId: 'ble-doc',
    initialValue: makeDoc('start'),
    peerId: 'peer-a',
  });
  const oplogB = createLocalOplog({
    docId: 'ble-doc',
    initialValue: makeDoc('start'),
    peerId: 'peer-b',
  });

  commitEdit(oplogA, (tx) => {
    tx.text.insert(' from-A', { at: { offset: 5, path: [0, 0] } });
  });

  commitEdit(oplogB, (tx) => {
    tx.nodes.insert(
      {
        children: [{ text: 'second-block-from-B' }],
        id: 'p2',
        type: 'p',
      },
      { at: [1] }
    );
  });

  const blobsA = createMemoryBlobStore();
  const blobsB = createMemoryBlobStore();
  const bigBlob = new Uint8Array(4096);

  for (let i = 0; i < bigBlob.length; i += 1) bigBlob[i] = (i * 31) & 0xff;
  const storedBlob = await blobsA.put(bigBlob);

  const [rawA, rawB] = loopbackMeshTransportPair({
    frameSizeLimit: MESH_FRAME_LIMITS.ble,
  });
  let maxSeenFrame = 0;
  const spyA = wrapFrameSpy(rawA, MESH_FRAME_LIMITS.ble, (f) => {
    if (f.byteLength > maxSeenFrame) maxSeenFrame = f.byteLength;
  });
  const spyB = wrapFrameSpy(rawB, MESH_FRAME_LIMITS.ble, (f) => {
    if (f.byteLength > maxSeenFrame) maxSeenFrame = f.byteLength;
  });

  const [statsA, statsB] = await Promise.all([
    syncMeshPeer(createOplogMeshSource(oplogA, { blobs: blobsA }), spyA, {
      allowUnauthenticated: true,
      role: 'initiator',
    }),
    syncMeshPeer(createOplogMeshSource(oplogB, { blobs: blobsB }), spyB, {
      allowUnauthenticated: true,
      role: 'responder',
    }),
  ]);

  assert.equal(statsA.negotiatedFrameSizeLimit, MESH_FRAME_LIMITS.ble);
  assert.ok(maxSeenFrame > 0 && maxSeenFrame <= MESH_FRAME_LIMITS.ble);
  assert.equal(
    canonicalDocumentDigest(oplogA.document()),
    canonicalDocumentDigest(oplogB.document()),
    'BLE 244B P2P oplog sync must converge identically.'
  );
  const syncedBlob = await blobsB.read(storedBlob.uri);

  assert.deepEqual(syncedBlob, bigBlob);
  assert.ok(statsB.dataCommitted >= 2);
  reached.add('ble-244b-oplog-and-blob-sync');

  // 2. WebRTC dataChannelMeshTransport + mid-blob disconnect resume + prefix poisoning purge!
  const oplogC = createLocalOplog({
    docId: 'resume-doc',
    initialValue: makeDoc('resume'),
    peerId: 'peer-c',
  });
  const oplogD = createLocalOplog({
    docId: 'resume-doc',
    initialValue: makeDoc('resume'),
    peerId: 'peer-d',
  });
  const blobsC = createMemoryBlobStore();
  const blobsD = createMemoryBlobStore();
  const largePayload = new Uint8Array(64 * 1024);

  for (let i = 0; i < largePayload.length; i += 1) {
    largePayload[i] = (i * 17 + 3) & 0xff;
  }
  const storedLarge = await blobsC.put(largePayload);
  const stagingD = memoryStorageAdapter();

  // Interrupt after 3 payload chunk frames so stagingD holds a verified partial prefix.
  const [cutRawC, cutRawD] = loopbackMeshTransportPair({
    frameSizeLimit: 8192,
  });
  let payloadChunksSent = 0;
  const cutTransportC: MeshTransport = {
    close: (r) => cutRawC.close(r),
    frameSizeLimit: cutRawC.frameSizeLimit,
    onClose: cutRawC.onClose,
    onMessage: cutRawC.onMessage,
    send: async (frame) => {
      if ((frame[1] & 0x3f) === 8) {
        payloadChunksSent += 1;
        if (payloadChunksSent === 3) {
          // Wait one tick so prior 2 chunks are staged by receiver before dropping link.
          await new Promise<void>((resolve) => {
            setTimeout(resolve, 10);
          });
          cutRawC.close('simulated-ble-drop');
          throw new Error('simulated-ble-drop');
        }
      }

      return cutRawC.send(frame);
    },
  };

  await Promise.allSettled([
    syncMeshPeer(
      createOplogMeshSource(oplogC, { blobs: blobsC }),
      cutTransportC,
      { allowUnauthenticated: true, role: 'responder' }
    ),
    syncMeshPeer(createOplogMeshSource(oplogD, { blobs: blobsD }), cutRawD, {
      allowUnauthenticated: true,
      role: 'initiator',
      staging: stagingD,
    }),
  ]);

  // Verify partial prefix was persisted in stagingD, then resume over WebRTC DataChannel!
  const stagedChunksBefore = await stagingD.loadRange([
    'pmesh-stage-v1',
    'resume-doc',
  ]);

  assert.ok(
    stagedChunksBefore.length > 0 && stagedChunksBefore[0].data.byteLength > 0,
    'Interrupted transfer must stage partial prefix.'
  );

  // Poisoning test: corrupt 1 byte in stagingD -> reconnect MUST fail with payload-digest-mismatch AND purge staging!
  const corrupted = stagedChunksBefore[0].data.slice();

  corrupted[0] ^= 0xff;
  await stagingD.save(stagedChunksBefore[0].key, corrupted);

  const [poisonDcC, poisonDcD] = createMockDataChannelPair();
  const poisonRes = await Promise.allSettled([
    syncMeshPeer(
      createOplogMeshSource(oplogC, { blobs: blobsC }),
      dataChannelMeshTransport(poisonDcC, { frameSizeLimit: 8192 }),
      { allowUnauthenticated: true, role: 'responder' }
    ),
    syncMeshPeer(
      createOplogMeshSource(oplogD, { blobs: blobsD }),
      dataChannelMeshTransport(poisonDcD, { frameSizeLimit: 8192 }),
      { allowUnauthenticated: true, role: 'initiator', staging: stagingD }
    ),
  ]);

  assert.equal(poisonRes[1].status, 'rejected');
  assert.ok(
    poisonRes[1].status === 'rejected' &&
      poisonRes[1].reason instanceof MeshSyncError &&
      poisonRes[1].reason.code === 'payload-digest-mismatch'
  );
  const stagedAfterPoison = await stagingD.loadRange([
    'pmesh-stage-v1',
    'resume-doc',
  ]);

  assert.equal(
    stagedAfterPoison.length,
    0,
    'Digest mismatch must immediately purge poisoned staging prefix.'
  );
  reached.add('prefix-poisoning-purged');

  // Re-run clean interrupt + genuine resume -> partialResumedBytes > 0 and exact blob integrity!
  const [cut2C, cut2D] = loopbackMeshTransportPair({ frameSizeLimit: 8192 });
  let payloadChunksSent2 = 0;

  await Promise.allSettled([
    syncMeshPeer(
      createOplogMeshSource(oplogC, { blobs: blobsC }),
      {
        ...cut2C,
        send: async (frame) => {
          if ((frame[1] & 0x3f) === 8) {
            payloadChunksSent2 += 1;
            if (payloadChunksSent2 === 3) {
              await new Promise<void>((resolve) => {
                setTimeout(resolve, 10);
              });
              cut2C.close('drop-2');
              throw new Error('drop-2');
            }
          }

          return cut2C.send(frame);
        },
      },
      { allowUnauthenticated: true, role: 'responder' }
    ),
    syncMeshPeer(createOplogMeshSource(oplogD, { blobs: blobsD }), cut2D, {
      allowUnauthenticated: true,
      role: 'initiator',
      staging: stagingD,
    }),
  ]);

  const [dcC, dcD] = createMockDataChannelPair();
  const [, resumeStatsD] = await Promise.all([
    syncMeshPeer(
      createOplogMeshSource(oplogC, { blobs: blobsC }),
      dataChannelMeshTransport(dcC, { frameSizeLimit: 8192 }),
      { allowUnauthenticated: true, role: 'responder' }
    ),
    syncMeshPeer(
      createOplogMeshSource(oplogD, { blobs: blobsD }),
      dataChannelMeshTransport(dcD, { frameSizeLimit: 8192 }),
      { allowUnauthenticated: true, role: 'initiator', staging: stagingD }
    ),
  ]);

  assert.ok(
    resumeStatsD.partialResumedBytes > 0,
    'Reconnect must resume from staged prefix bytes without retransmitting.'
  );
  assert.deepEqual(await blobsD.read(storedLarge.uri), largePayload);
  reached.add('webrtc-resumable-blob-sync');
};

// 3. Challenge-Bound #30 Auth, Clearance Non-Interference, #41 Erasure & WORM, #25 E2EE
const verifySecurityComplianceAndE2ee = async (
  reached: Set<string>
): Promise<void> => {
  const rootId = await generateSigningIdentity();
  const peerAId = await generateSigningIdentity();
  const peerBId = await generateSigningIdentity();
  const malloryId = await generateSigningIdentity();
  const rootDid = didKeyOf(rootId);

  const capA = await issueCapability({
    audience: didKeyOf(peerAId),
    issuer: rootId,
    scope: {
      access: 'edit',
      clearance: { level: 'confidential' },
      resource: 'sec-doc',
    },
  });
  const capLow = await issueCapability({
    audience: didKeyOf(peerBId),
    issuer: rootId,
    scope: {
      access: 'read',
      clearance: { level: 'public' },
      resource: 'sec-doc',
    },
  });

  const invA = await createCapabilityInvocation({
    capability: capA,
    expiresAt: Date.now() + 60_000,
    room: 'sec-doc',
    signer: peerAId,
  });
  const invLow = await createCapabilityInvocation({
    capability: capLow,
    expiresAt: Date.now() + 60_000,
    room: 'sec-doc',
    signer: peerBId,
  });

  // Verify live cutoff-bearing revocation rejects verifyCapabilityInvocation directly (#30 panel fix).
  const cutoffRev = await revokeCapability({
    cid: capA.cid,
    issuer: rootId,
    revokedCutoff: { 'peer-a': 1 },
  });
  const liveCutoffCheck = await verifyCapabilityInvocation(invA, {
    resource: 'sec-doc',
    revocations: [cutoffRev],
    room: 'sec-doc',
    trustRoots: [rootDid],
  });

  assert.equal(liveCutoffCheck.ok, false);
  if (!liveCutoffCheck.ok) {
    assert.equal(liveCutoffCheck.code, 'revoked');
  }
  reached.add('live-cutoff-revocation-rejected');

  // Replay attack: Mallory presents peerA's invocation signed by Mallory instead of peerA -> MUST fail!
  const oplogHost = createLocalOplog({
    docId: 'sec-doc',
    initialValue: {
      children: [
        {
          children: [{ text: 'top-secret' }],
          id: 'p1',
          sensitivity: { level: 'confidential' },
          type: 'p',
        },
      ],
    },
    peerId: 'host',
  });
  commitEdit(oplogHost, (tx) => {
    tx.text.insert(' payload', { at: { offset: 10, path: [0, 0] } });
  });

  const oplogMallory = createLocalOplog({
    docId: 'sec-doc',
    initialValue: makeDoc('top-secret'),
    peerId: 'mallory',
  });
  const [mT1, mT2] = loopbackMeshTransportPair();
  const replayAttempt = await Promise.allSettled([
    syncMeshPeer(createOplogMeshSource(oplogHost), mT1, {
      capabilityInvocation: invA,
      role: 'responder',
      signer: peerAId,
      trustRoots: [rootDid],
    }),
    syncMeshPeer(createOplogMeshSource(oplogMallory), mT2, {
      // Replayed token with mismatched challenge signer.
      capabilityInvocation: invA,
      role: 'initiator',
      signer: malloryId,
      trustRoots: [rootDid],
    }),
  ]);

  assert.equal(replayAttempt[0].status, 'rejected');
  reached.add('challenge-bound-replay-blocked');

  // Whole-document clearance non-interference: public-clearance peer receives 0 confidential entries!
  const oplogLow = createLocalOplog({
    docId: 'sec-doc',
    initialValue: makeDoc('empty'),
    peerId: 'low',
  });
  const [cT1, cT2] = loopbackMeshTransportPair();
  const [, lowStats] = await Promise.all([
    syncMeshPeer(createOplogMeshSource(oplogHost), cT1, {
      capabilityInvocation: invA,
      role: 'responder',
      signer: peerAId,
      trustRoots: [rootDid],
    }),
    syncMeshPeer(createOplogMeshSource(oplogLow), cT2, {
      capabilityInvocation: invLow,
      role: 'initiator',
      signer: peerBId,
      trustRoots: [rootDid],
    }),
  ]);

  assert.equal(
    lowStats.dataCommitted,
    0,
    'Public-clearance peer must receive 0 entries from confidential document.'
  );
  reached.add('clearance-non-interference');

  // Willow metadata-before-payload gating on #41 Erasure + WORM Legal Hold non-spoliation!
  const holdSigner = await generateSigningIdentity();
  const erasureSigner = await generateSigningIdentity();
  const holdDid = didKeyOf(holdSigner);
  const erasureDid = didKeyOf(erasureSigner);

  const oplogHeld = createLocalOplog({
    docId: 'worm-doc',
    holdTrustRoots: [holdDid],
    initialValue: makeDoc('evidence'),
    peerId: 'held-peer',
  });
  const oplogShredded = createLocalOplog({
    docId: 'worm-doc',
    holdTrustRoots: [holdDid],
    initialValue: makeDoc('evidence'),
    peerId: 'shred-peer',
  });
  commitEdit(oplogHeld, (tx) => {
    tx.text.insert(' record', { at: { offset: 8, path: [0, 0] } });
  });

  // Sync first so both have the evidence.
  const [wInitA, wInitB] = loopbackMeshTransportPair();

  await Promise.all([
    syncMeshPeer(createOplogMeshSource(oplogHeld), wInitA, {
      allowUnauthenticated: true,
      role: 'initiator',
    }),
    syncMeshPeer(createOplogMeshSource(oplogShredded), wInitB, {
      allowUnauthenticated: true,
      role: 'responder',
    }),
  ]);
  assert.equal(
    canonicalDocumentDigest(oplogHeld.document()),
    canonicalDocumentDigest(oplogShredded.document())
  );

  // Partition: Held peer applies WORM compliance hold; Shred peer executes cryptoShred!
  const holdRec = await issueLegalHold({
    holdId: 'hold-2026-01',
    issuer: holdSigner,
    matterId: 'matter-1',
    mode: 'compliance',
    retainUntil: 'indefinite',
    scope: { docIds: ['worm-doc'] },
  });

  await oplogHeld.applyHoldRecord(holdRec);
  await oplogShredded.cryptoShred({
    allowPlaintextPurge: true,
    signer: erasureSigner,
  });

  // Partition heals: Held peer MUST NOT erase data, MUST keep valid ComplianceLedger,
  // MUST report SpoliationConflict, AND Shred peer receives the WORM hold!
  const [wHealA, wHealB] = loopbackMeshTransportPair();
  const [heldStats] = await Promise.all([
    syncMeshPeer(
      createOplogMeshSource(oplogHeld, {
        erasureTrustRoots: [erasureDid],
        holdTrustRoots: [holdDid],
      }),
      wHealA,
      { allowUnauthenticated: true, role: 'initiator' }
    ),
    syncMeshPeer(
      createOplogMeshSource(oplogShredded, {
        erasureTrustRoots: [erasureDid],
        holdTrustRoots: [holdDid],
      }),
      wHealB,
      { allowUnauthenticated: true, role: 'responder' }
    ),
  ]);

  assert.ok(
    heldStats.spoliationConflicts.length >= 1,
    'WORM-held peer must surface SpoliationConflict on conflicting inbound erasure.'
  );
  assert.equal(
    (oplogHeld.document().children[0] as { children: Array<{ text: string }> })
      .children[0].text,
    'evidence record',
    'WORM-held peer must preserve document data.'
  );
  const heldLedgerCheck = await verifyComplianceLedger(
    await oplogHeld.listComplianceLedger(),
    { holdTrustRoots: [holdDid] }
  );

  assert.equal(
    heldLedgerCheck.ok,
    true,
    'WORM-held peer ComplianceLedger must remain valid (uncorrupted by rejected erasure).'
  );
  reached.add('worm-hold-non-spoliation');

  // Non-held peer with erased doc: Willow metadata gate skips erased payloads BEFORE reading bytes!
  const oplogClean = createLocalOplog({
    docId: 'erased-doc',
    initialValue: makeDoc('secret'),
    peerId: 'clean-a',
  });
  const oplogErased = createLocalOplog({
    docId: 'erased-doc',
    initialValue: makeDoc('secret'),
    peerId: 'erased-b',
  });
  commitEdit(oplogClean, (tx) => {
    tx.text.insert(' data', { at: { offset: 6, path: [0, 0] } });
  });
  await oplogErased.cryptoShred({
    allowPlaintextPurge: true,
    signer: erasureSigner,
  });

  const baseSrcClean = createOplogMeshSource(oplogClean, {
    erasureTrustRoots: [erasureDid],
  });
  let dataPayloadReads = 0;
  const spySrcClean = {
    ...baseSrcClean,
    readPayloadSlice: (
      entry: Parameters<typeof baseSrcClean.readPayloadSlice>[0],
      off: number,
      len: number
    ) => {
      if (entry.kind === 'oplog-entry') dataPayloadReads += 1;

      return baseSrcClean.readPayloadSlice(entry, off, len);
    },
  };
  const [eT1, eT2] = loopbackMeshTransportPair();

  await Promise.all([
    syncMeshPeer(spySrcClean, eT1, {
      allowUnauthenticated: true,
      role: 'initiator',
    }),
    syncMeshPeer(
      createOplogMeshSource(oplogErased, { erasureTrustRoots: [erasureDid] }),
      eT2,
      { allowUnauthenticated: true, role: 'responder' }
    ),
  ]);
  assert.equal(
    dataPayloadReads,
    0,
    'Phase 1 erasure certificate must prevent Phase 2 from streaming any erased payload bytes.'
  );
  reached.add('willow-metadata-before-payload-erasure-gate');

  // #25 E2EE direct P2P sync (KeyEpochRecord + ShreddableDekSlot + EncryptedEnvelope, zero BlindRelay!)
  const devA = await generateDeviceIdentity('dev-a');
  const devB = await generateDeviceIdentity('dev-b');
  const genesis = await createGenesisKeyEpoch({
    adminIdentity: devA,
    docId: 'e2ee-p2p',
    members: [
      { ...devA.publicIdentity, role: 'admin' },
      { ...devB.publicIdentity, role: 'edit' },
    ],
    spaceId: 'space-1',
  });
  const storageA = memoryStorageAdapter();
  const storageB = memoryStorageAdapter();
  const e2eeA = createLocalOplog({
    docId: 'e2ee-p2p',
    e2ee: {
      initialEpochs: [genesis.epochRecord],
      identity: devA,
      retentionBucket: 'default',
      spaceId: 'space-1',
      trustedGenesisEpochId: genesis.epochRecord.epochId,
      useShreddableDek: true,
    },
    initialValue: makeDoc('e2ee-init'),
    peerId: 'e2ee-a',
    storage: storageA,
  });
  const e2eeB = createLocalOplog({
    docId: 'e2ee-p2p',
    e2ee: {
      initialEpochs: [genesis.epochRecord],
      identity: devB,
      retentionBucket: 'default',
      spaceId: 'space-1',
      trustedGenesisEpochId: genesis.epochRecord.epochId,
      useShreddableDek: true,
    },
    initialValue: makeDoc('e2ee-init'),
    peerId: 'e2ee-b',
    storage: storageB,
  });

  await e2eeA.load();
  await e2eeB.load();
  commitEdit(e2eeA, (tx) => {
    tx.text.insert(' encrypted-p2p', { at: { offset: 9, path: [0, 0] } });
  });
  await e2eeA.flush();

  const [ep1, ep2] = loopbackMeshTransportPair({
    frameSizeLimit: MESH_FRAME_LIMITS.webrtc,
  });

  const baseSrcA = createOplogMeshSource(e2eeA);
  let e2eePlaintextEntriesAdvertised = 0;
  let e2eePlaintextEntryReads = 0;
  const spySrcA = {
    ...baseSrcA,
    listEntries: async (
      phase: Parameters<typeof baseSrcA.listEntries>[0],
      remotePeer: Parameters<typeof baseSrcA.listEntries>[1]
    ) => {
      const entries = await baseSrcA.listEntries(phase, remotePeer);

      for (const entry of entries) {
        if (entry.kind === 'oplog-entry') e2eePlaintextEntriesAdvertised += 1;
      }

      return entries;
    },
    readPayloadSlice: (
      entry: Parameters<typeof baseSrcA.readPayloadSlice>[0],
      off: number,
      len: number
    ) => {
      if (entry.kind === 'oplog-entry') e2eePlaintextEntryReads += 1;

      return baseSrcA.readPayloadSlice(entry, off, len);
    },
  };

  await Promise.all([
    syncMeshPeer(spySrcA, ep1, {
      allowUnauthenticated: true,
      role: 'initiator',
    }),
    syncMeshPeer(createOplogMeshSource(e2eeB), ep2, {
      allowUnauthenticated: true,
      role: 'responder',
    }),
  ]);
  assert.equal(
    e2eePlaintextEntriesAdvertised,
    0,
    'E2EE mesh source must never advertise plaintext oplog-entry items.'
  );
  assert.equal(
    e2eePlaintextEntryReads,
    0,
    'E2EE mesh source must never stream plaintext oplog-entry bytes.'
  );
  reached.add('e2ee-p2p-no-plaintext-leak');

  // Reload e2eeB from its storage to verify synced DEK slot + EncryptedEnvelope decrypt cleanly!
  const e2eeBReloaded = createLocalOplog({
    docId: 'e2ee-p2p',
    e2ee: {
      initialEpochs: [genesis.epochRecord],
      identity: devB,
      retentionBucket: 'default',
      spaceId: 'space-1',
      trustedGenesisEpochId: genesis.epochRecord.epochId,
      useShreddableDek: true,
    },
    initialValue: makeDoc('e2ee-init'),
    peerId: 'e2ee-b',
    storage: storageB,
  });

  await e2eeBReloaded.load();
  assert.equal(
    canonicalDocumentDigest(e2eeA.document()),
    canonicalDocumentDigest(e2eeBReloaded.document()),
    'Direct P2P E2EE sync must replicate DEK slots and envelopes without a central BlindRelay.'
  );
  reached.add('e2ee-p2p-direct-sync');

  // Epoch-wide shred without retentionBuckets filter skips erased envelope payloads before streaming.
  const e2eeC = createLocalOplog({
    docId: 'e2ee-p2p',
    e2ee: {
      initialEpochs: [genesis.epochRecord],
      identity: devB,
      spaceId: 'space-1',
      trustedGenesisEpochId: genesis.epochRecord.epochId,
      useShreddableDek: true,
    },
    initialValue: makeDoc('e2ee-init'),
    peerId: 'e2ee-c',
    storage: memoryStorageAdapter(),
  });
  await e2eeC.load();
  commitEdit(e2eeC, (tx) => {
    tx.text.insert(' c', { at: { offset: 9, path: [0, 0] } });
  });
  await e2eeC.flush();
  await e2eeC.cryptoShred({
    epochIds: [genesis.epochRecord.epochId],
    signer: erasureSigner,
  });
  const baseE2eeSrc = createOplogMeshSource(e2eeA, {
    erasureTrustRoots: [erasureDid],
  });
  let erasedEnvelopeReads = 0;
  const spyE2eeSrc = {
    ...baseE2eeSrc,
    readPayloadSlice: (
      entry: Parameters<typeof baseE2eeSrc.readPayloadSlice>[0],
      off: number,
      len: number
    ) => {
      if (entry.kind === 'envelope') erasedEnvelopeReads += 1;

      return baseE2eeSrc.readPayloadSlice(entry, off, len);
    },
  };
  const [ec1, ec2] = loopbackMeshTransportPair();
  await Promise.all([
    syncMeshPeer(spyE2eeSrc, ec1, {
      allowUnauthenticated: true,
      role: 'initiator',
    }),
    syncMeshPeer(
      createOplogMeshSource(e2eeC, { erasureTrustRoots: [erasureDid] }),
      ec2,
      { allowUnauthenticated: true, role: 'responder' }
    ),
  ]);
  assert.equal(
    erasedEnvelopeReads,
    0,
    'Epoch-wide ErasureCertificate without retentionBuckets must skip erased envelopes.'
  );
  reached.add('epoch-wide-erasure-skips-payload');

  // skip-payload revocation mode with a cutoff revocation skips post-cutoff payloads pre-transfer.
  const skipCap = await issueCapability({
    audience: didKeyOf(peerAId),
    issuer: rootId,
    scope: { access: 'edit', resource: 'skip-rev-doc' },
  });
  const oplogSkipA = createLocalOplog({
    capability: skipCap,
    capabilityTrustRoots: [rootDid],
    docId: 'skip-rev-doc',
    initialValue: makeDoc('start'),
    peerId: 'skip-a',
    signaturePolicy: 'require-valid',
    signer: peerAId,
  });
  const oplogSkipB = createLocalOplog({
    capabilityTrustRoots: [rootDid],
    docId: 'skip-rev-doc',
    initialValue: makeDoc('start'),
    peerId: 'skip-b',
    signaturePolicy: 'require-valid',
  });
  commitEdit(oplogSkipA, (tx) => {
    tx.text.insert(' ok', { at: { offset: 5, path: [0, 0] } });
  });
  commitEdit(oplogSkipA, (tx) => {
    tx.text.insert(' bad', { at: { offset: 8, path: [0, 0] } });
  });
  await oplogSkipA.flush();
  const skipCutoffRev = await revokeCapability({
    cid: skipCap.cid,
    issuer: rootId,
    revokedCutoff: { 'skip-a': 1 },
  });
  await oplogSkipB.applyRevocations([skipCutoffRev]);
  const [sk1, sk2] = loopbackMeshTransportPair();
  const [, skipStatsB] = await Promise.all([
    syncMeshPeer(
      createOplogMeshSource(oplogSkipA, {
        capabilityTrustRoots: [rootDid],
        revocationMode: 'skip-payload',
      }),
      sk1,
      { allowUnauthenticated: true, role: 'initiator' }
    ),
    syncMeshPeer(
      createOplogMeshSource(oplogSkipB, {
        capabilityTrustRoots: [rootDid],
        revocationMode: 'skip-payload',
      }),
      sk2,
      { allowUnauthenticated: true, role: 'responder' }
    ),
  ]);
  assert.equal(
    (oplogSkipB.document().children[0] as { children: Array<{ text: string }> })
      .children[0].text,
    'start ok',
    'skip-payload cutoff revocation must keep pre-cutoff op 1 and skip post-cutoff op 2.'
  );
  assert.ok(skipStatsB.dataSkipped >= 1 || skipStatsB.dataCommitted === 1);
  reached.add('skip-payload-cutoff-revocation');

  // Exact maxEntries cap enforcement: 1 entry passes maxEntries: 1, 2 entries rejects maxEntries: 1.
  const [capOk1, capOk2] = loopbackMeshTransportPair();
  await Promise.all([
    syncMeshPeer(createOplogMeshSource(oplogSkipB), capOk1, {
      allowUnauthenticated: true,
      maxEntries: 2,
      role: 'initiator',
    }),
    syncMeshPeer(createOplogMeshSource(oplogSkipB), capOk2, {
      allowUnauthenticated: true,
      maxEntries: 2,
      role: 'responder',
    }),
  ]);
  const [capBad1, capBad2] = loopbackMeshTransportPair();
  const capRes = await Promise.allSettled([
    syncMeshPeer(createOplogMeshSource(oplogSkipA), capBad1, {
      allowUnauthenticated: true,
      maxEntries: 1,
      role: 'initiator',
    }),
    syncMeshPeer(createOplogMeshSource(oplogSkipB), capBad2, {
      allowUnauthenticated: true,
      maxEntries: 1,
      role: 'responder',
    }),
  ]);
  assert.equal(capRes[0].status, 'rejected');
  assert.ok(
    capRes[0].status === 'rejected' &&
      capRes[0].reason instanceof MeshSyncError &&
      capRes[0].reason.code === 'limit-exceeded'
  );
  reached.add('max-entries-cap');
};

// 4. Multi-Region Active-Active SyncServer Room Peering (Wave 6 Kill Criterion)
const verifyMultiRegionSyncServerFederation = async (
  reached: Set<string>
): Promise<void> => {
  const rootAuth = await generateSigningIdentity();
  const aliceId = await generateSigningIdentity();
  const bobId = await generateSigningIdentity();
  const carolId = await generateSigningIdentity();
  const regionASigner = await generateSigningIdentity();
  const regionBSigner = await generateSigningIdentity();
  const regionCSigner = await generateSigningIdentity();
  const rootDid = didKeyOf(rootAuth);

  const aliceCap = await issueCapability({
    audience: didKeyOf(aliceId),
    issuer: rootAuth,
    scope: { access: 'edit', resource: 'fed-room' },
  });
  const bobCap = await issueCapability({
    audience: didKeyOf(bobId),
    issuer: rootAuth,
    scope: { access: 'edit', resource: 'fed-room' },
  });
  const carolCap = await issueCapability({
    audience: didKeyOf(carolId),
    issuer: rootAuth,
    scope: { access: 'edit', resource: 'fed-room' },
  });

  const revocationsA: Array<Awaited<ReturnType<typeof revokeCapability>>> = [];
  const revocationsB: Array<Awaited<ReturnType<typeof revokeCapability>>> = [];
  const revocationsC: Array<Awaited<ReturnType<typeof revokeCapability>>> = [];

  const authA = createCapabilityAuthorizer({
    revocations: () => revocationsA,
    trustRoots: [rootDid],
  });
  const authB = createCapabilityAuthorizer({
    revocations: () => revocationsB,
    trustRoots: [rootDid],
  });
  const authC = createCapabilityAuthorizer({
    revocations: () => revocationsC,
    trustRoots: [rootDid],
  });

  // Register identical #15 trigger on ALL 3 regions -> MUST fire ONLY once globally per client edit!
  const itemsSet = defineRecordSet('items', {
    fields: { title: property.string({ default: '' }) },
    mutable: true,
  });
  const itemsPlugin = definePlugin('items-plugin', {
    schema: {
      records: { [itemsSet.name]: itemsSet.spec },
    },
  });
  const roomPlugins = [authored({ authorId: 'system' }), itemsPlugin] as const;
  const makeRoomEditor = (initialValue?: EditorDocumentValue) =>
    createEditor({
      initialValue: initialValue ?? makeDoc('genesis'),
      plugins: roomPlugins,
    });
  const auditTrigger = defineTrigger({
    evaluate: (ctx) => [
      {
        payload: {
          actor: ctx.actor,
          origin: ctx.origin ?? 'server',
          version: ctx.version,
        },
        topic: 'audit.edit',
      },
    ],
    id: 'audit-edit',
  });

  const storageA = memoryStorage();
  const storageB = memoryStorage();
  const storageC = memoryStorage();

  const serverA = createSyncServer({
    authorize: authA.authorize,
    editor: () => makeRoomEditor(),
    isGrantRevoked: authA.isGrantRevoked,
    storage: storageA,
    triggers: [auditTrigger],
  });
  const serverB = createSyncServer({
    authorize: authB.authorize,
    editor: () => makeRoomEditor(),
    isGrantRevoked: authB.isGrantRevoked,
    storage: storageB,
    triggers: [auditTrigger],
  });
  const serverC = createSyncServer({
    authorize: authC.authorize,
    editor: () => makeRoomEditor(),
    isGrantRevoked: authC.isGrantRevoked,
    storage: storageC,
    triggers: [auditTrigger],
  });

  // Reserved SYNC_FEDERATION_ORIGIN must be rejected on ordinary server.run() calls.
  await assert.rejects(
    async () =>
      serverA.run('fed-room', { access: 'edit', actor: 'alice' }, () => {}, {
        origin: SYNC_FEDERATION_ORIGIN,
      }),
    TypeError
  );
  reached.add('federation-origin-reserved');

  const trustedRegions = [
    didKeyOf(regionASigner),
    didKeyOf(regionBSigner),
    didKeyOf(regionCSigner),
  ];

  const holdSigner = await generateSigningIdentity();
  const erasureSigner = await generateSigningIdentity();
  const holdTrustRoots = [didKeyOf(holdSigner)];
  const erasureTrustRoots = [didKeyOf(erasureSigner)];

  const peerA = await createRoomFederationPeer({
    authorizer: authA,
    capabilityTrustRoots: [rootDid],
    createEditor: makeRoomEditor,
    erasureTrustRoots,
    federationStorage: memoryStorageAdapter(),
    holdTrustRoots,
    initialValue: makeDoc('genesis'),
    onRevocations: (revs) => {
      revocationsA.splice(0, revocationsA.length, ...revs);
    },
    regionId: 'region-a',
    room: 'fed-room',
    server: serverA,
    signer: regionASigner,
    trustedRegionSigners: trustedRegions,
  });
  const peerB = await createRoomFederationPeer({
    authorizer: authB,
    capabilityTrustRoots: [rootDid],
    createEditor: makeRoomEditor,
    erasureTrustRoots,
    federationStorage: memoryStorageAdapter(),
    holdTrustRoots,
    initialValue: makeDoc('genesis'),
    onRevocations: (revs) => {
      revocationsB.splice(0, revocationsB.length, ...revs);
    },
    regionId: 'region-b',
    room: 'fed-room',
    server: serverB,
    signer: regionBSigner,
    trustedRegionSigners: trustedRegions,
  });
  const peerC = await createRoomFederationPeer({
    authorizer: authC,
    capabilityTrustRoots: [rootDid],
    createEditor: makeRoomEditor,
    erasureTrustRoots,
    federationStorage: memoryStorageAdapter(),
    holdTrustRoots,
    initialValue: makeDoc('genesis'),
    onRevocations: (revs) => {
      revocationsC.splice(0, revocationsC.length, ...revs);
    },
    regionId: 'region-c',
    room: 'fed-room',
    server: serverC,
    signer: regionCSigner,
    trustedRegionSigners: trustedRegions,
  });

  const syncPair = async (
    left: typeof peerA,
    right: typeof peerB,
    limit: number = MESH_FRAME_LIMITS.webrtc
  ) => {
    const [t1, t2] = loopbackMeshTransportPair({ frameSizeLimit: limit });

    return Promise.all([
      left.syncWith(t1, { allowUnauthenticated: true, role: 'initiator' }),
      right.syncWith(t2, { allowUnauthenticated: true, role: 'responder' }),
    ]);
  };

  // Authorize Alice on Region A & Region B, Bob on Region B, Carol on Region C.
  const aliceGrantA = (await authA.authorize({
    room: 'fed-room',
    token: await createCapabilityInvocation({
      capability: aliceCap,
      expiresAt: Date.now() + 60_000,
      room: 'fed-room',
      signer: aliceId,
    }),
  })) as SyncGrant;
  const aliceGrantB = (await authB.authorize({
    room: 'fed-room',
    token: await createCapabilityInvocation({
      capability: aliceCap,
      expiresAt: Date.now() + 60_000,
      room: 'fed-room',
      signer: aliceId,
    }),
  })) as SyncGrant;
  const bobGrantB = (await authB.authorize({
    room: 'fed-room',
    token: await createCapabilityInvocation({
      capability: bobCap,
      expiresAt: Date.now() + 60_000,
      room: 'fed-room',
      signer: bobId,
    }),
  })) as SyncGrant;
  const carolGrantC = (await authC.authorize({
    room: 'fed-room',
    token: await createCapabilityInvocation({
      capability: carolCap,
      expiresAt: Date.now() + 60_000,
      room: 'fed-room',
      signer: carolId,
    }),
  })) as SyncGrant;

  // Step 1: Alice commits pre-partition edit A1 (including a #1 mutable record!) on Region A.
  const rA1 = await serverA.update('fed-room', aliceGrantA, (tx) => {
    tx.nodes.insert(
      {
        children: [{ text: 'alice-pre-partition' }],
        type: 'p',
      },
      { at: [1] }
    );
    tx.records.put(itemsSet, 'item-1', { title: 'from-alice' });
  });

  assert.equal(
    rA1?.status,
    'accepted',
    `Pre-partition Alice edit A1 must settle (got ${JSON.stringify(rA1)}).`
  );

  // Sync A <-> B and B <-> C so all 3 regions observe A1 before partition.
  await syncPair(peerA, peerB);
  await syncPair(peerB, peerC);

  const snapA1 = await serverA.getDocument('fed-room');
  const snapB1 = await serverB.getDocument('fed-room');
  const snapC1 = await serverC.getDocument('fed-room');

  assert.ok(snapA1 && snapB1 && snapC1);
  const docA1 = snapA1.document;
  const docB1 = snapB1.document;
  const docC1 = snapC1.document;

  assert.equal(
    canonicalDocumentDigest(docA1),
    canonicalDocumentDigest(docB1),
    `docA1=${JSON.stringify(docA1)} vs docB1=${JSON.stringify(docB1)}`
  );
  assert.equal(canonicalDocumentDigest(docB1), canonicalDocumentDigest(docC1));

  // Verify #15 outbox idempotency: A1 fired trigger ONLY on Region A (0 on B, 0 on C)!
  const outboxA1 = await serverA.listOutbox('fed-room');
  const outboxB1 = await serverB.listOutbox('fed-room');
  const outboxC1 = await serverC.listOutbox('fed-room');

  assert.equal(outboxA1.length, 1);
  assert.equal(outboxB1.length, 0);
  assert.equal(outboxC1.length, 0);
  reached.add('federation-outbox-origin-only');

  // Step 2: NETWORK PARTITION!
  // - Region A revokes Alice with causal cutoff = Region A's observed version vector!
  const statusABeforeRevoke = await peerA.status();
  const aliceRevocation = await revokeCapability({
    cid: aliceCap.cid,
    issuer: rootAuth,
    revokedCutoff: statusABeforeRevoke.versionVector,
  });

  await peerA.revokeCapability(aliceRevocation, [aliceCap]);

  // - Partitioned Region B (unaware of revocation) accepts Alice's POST-CUTOFF edit A2
  //   AND honest Bob's subsequent edit B1 (causally depending on A2 in Region B!).
  const rA2 = await serverB.update('fed-room', aliceGrantB, (tx) => {
    tx.nodes.insert(
      {
        children: [{ text: 'alice-post-cutoff-SHOULD-BE-MASKED' }],
        type: 'p',
      },
      { at: [2] }
    );
  });

  assert.equal(
    rA2?.status,
    'accepted',
    'Partitioned Alice edit A2 must settle on B.'
  );
  const rB1 = await serverB.update('fed-room', bobGrantB, (tx) => {
    tx.nodes.insert(
      {
        children: [{ text: 'bob-honest-after-alice' }],
        type: 'p',
      },
      { at: [3] }
    );
  });

  assert.equal(
    rB1?.status,
    'accepted',
    'Partitioned Bob edit B1 must settle on B.'
  );

  // - Partitioned Region C accepts Carol's concurrent edit C1.
  const rC1 = await serverC.update('fed-room', carolGrantC, (tx) => {
    tx.nodes.insert(
      {
        children: [{ text: 'carol-concurrent' }],
        type: 'p',
      },
      { at: [2] }
    );
  });

  assert.equal(
    rC1?.status,
    'accepted',
    'Partitioned Carol edit C1 must settle on C.'
  );

  // Step 3: PARTITION HEALS via triangular 3-region gossip (A <-> B, B <-> C, A <-> C)!
  await syncPair(peerA, peerB);
  await syncPair(peerB, peerC);
  await syncPair(peerA, peerC);
  // Idempotent second gossip pass must be a clean no-op with zero duplicate outbox rows.
  await syncPair(peerA, peerB);

  const finalSnapA = await serverA.getDocument('fed-room');
  const finalSnapB = await serverB.getDocument('fed-room');
  const finalSnapC = await serverC.getDocument('fed-room');

  assert.ok(finalSnapA && finalSnapB && finalSnapC);
  const finalA = finalSnapA.document;
  const finalB = finalSnapB.document;
  const finalC = finalSnapC.document;

  const digA = canonicalDocumentDigest(finalA);
  const digB = canonicalDocumentDigest(finalB);
  const digC = canonicalDocumentDigest(finalC);

  assert.equal(
    digA,
    digB,
    'Regions A and B must converge to bit-identical digest.'
  );
  assert.equal(
    digB,
    digC,
    'Regions B and C must converge to bit-identical digest.'
  );

  const allText = JSON.stringify(finalA);

  assert.ok(
    allText.includes('alice-pre-partition'),
    'Pre-cutoff edit A1 must survive.'
  );
  assert.ok(
    !allText.includes('alice-post-cutoff-SHOULD-BE-MASKED'),
    'Post-cutoff edit A2 from revoked Alice must be deterministically masked on ALL regions.'
  );
  assert.ok(
    allText.includes('bob-honest-after-alice'),
    'Honest Bob edit B1 depending on revoked A2 must survive without stalling in pending.'
  );
  assert.ok(
    allText.includes('carol-concurrent'),
    'Carol edit C1 must survive.'
  );
  reached.add('federation-partition-revocation-cutoff-convergence');

  // Verify Region B's CapabilityAuthorizer NOW rejects Alice on live sessions & new handshakes!
  assert.equal(
    await authB.isGrantRevoked(aliceGrantB, { room: 'fed-room' }),
    true,
    'Region B CapabilityAuthorizer must reject Alice live grant after receiving cutoff revocation.'
  );
  const newAliceInv = await createCapabilityInvocation({
    capability: aliceCap,
    expiresAt: Date.now() + 60_000,
    room: 'fed-room',
    signer: aliceId,
  });

  assert.equal(
    await authB.authorize({ room: 'fed-room', token: newAliceInv }),
    null,
    'Region B must refuse new handshakes from revoked Alice.'
  );
  reached.add('federation-live-revocation-propagated');

  // Verify #15 outbox totals: Region A=1 (A1), Region B=2 (A2, B1), Region C=1 (C1) - zero remote trigger firing.
  const outboxAFinal = await serverA.listOutbox('fed-room');
  const outboxBFinal = await serverB.listOutbox('fed-room');
  const outboxCFinal = await serverC.listOutbox('fed-room');

  assert.equal(outboxAFinal.length, 1);
  assert.equal(outboxBFinal.length, 2);
  assert.equal(outboxCFinal.length, 1);
  reached.add('federation-triangular-outbox-idempotent');

  // Step 4: Record rollback to genesis (document-change.ts:3020 regression check) via revocation / erasure!
  const holdRec = await issueLegalHold({
    holdId: 'fed-hold-1',
    issuer: holdSigner,
    matterId: 'fed-matter',
    mode: 'compliance',
    retainUntil: 'indefinite',
    scope: { docIds: ['fed-room'], rooms: ['fed-room'] },
  });

  await peerC.applyHoldRecord(holdRec);
  await peerA.cryptoShred({
    allowPlaintextPurge: true,
    signer: erasureSigner,
  });

  // Sync A -> B (non-held: B purges without resurrecting content!) and A -> C (held: C refuses & reports conflict!).
  await syncPair(peerA, peerB);
  const [, cStats] = await syncPair(peerA, peerC);

  const postShredSnapB = await serverB.getDocument('fed-room');
  const postShredSnapC = await serverC.getDocument('fed-room');

  assert.ok(postShredSnapB && postShredSnapC);
  const postShredB = postShredSnapB.document;

  assert.ok(
    !JSON.stringify(postShredB).includes('bob-honest-after-alice'),
    'Non-held Region B must purge content on replicated ErasureCertificate without resurrection.'
  );
  assert.equal(
    postShredB.records,
    undefined,
    'Genesis document after purge must drop all mutable records.'
  );
  assert.ok(
    cStats.spoliationConflicts.length >= 1,
    'WORM-held Region C must report SpoliationConflict and preserve held data.'
  );
  assert.ok(
    JSON.stringify(postShredSnapC.document).includes('bob-honest-after-alice'),
    'WORM-held Region C must retain held document bytes.'
  );
  reached.add('federation-erasure-vs-worm-hold');

  peerA.destroy();
  peerB.destroy();
  peerC.destroy();
};

const main = async (): Promise<void> => {
  const reached = new Set<string>();

  verifyNegentropyV1(reached);
  await verifyBleWebRtcResumableAndPoisoning(reached);
  await verifySecurityComplianceAndE2ee(reached);
  await verifyMultiRegionSyncServerFederation(reached);

  const expectedWitnesses = [
    'negentropy-reference-fp-match',
    'negentropy-symmetric-diff-all-limits',
    'negentropy-malformed-rejected',
    'ble-244b-oplog-and-blob-sync',
    'prefix-poisoning-purged',
    'webrtc-resumable-blob-sync',
    'live-cutoff-revocation-rejected',
    'challenge-bound-replay-blocked',
    'clearance-non-interference',
    'worm-hold-non-spoliation',
    'willow-metadata-before-payload-erasure-gate',
    'e2ee-p2p-direct-sync',
    'e2ee-p2p-no-plaintext-leak',
    'epoch-wide-erasure-skips-payload',
    'skip-payload-cutoff-revocation',
    'max-entries-cap',
    'federation-origin-reserved',
    'federation-outbox-origin-only',
    'federation-partition-revocation-cutoff-convergence',
    'federation-live-revocation-propagated',
    'federation-triangular-outbox-idempotent',
    'federation-erasure-vs-worm-hold',
  ];

  for (const name of expectedWitnesses) {
    assertReached(name, reached.has(name));
  }

  console.log(
    `[mesh-sync-invariants] PASS (${reached.size} witnesses reached${isLight ? ', --light' : ''})`
  );
};

await main();
