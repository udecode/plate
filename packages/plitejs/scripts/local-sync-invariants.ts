import { Database } from 'bun:sqlite';
/**
 * Zero-baseline formal invariant checker for `plitejs/sync/local` (Substrate #7).
 *
 * Run:
 *   pnpm check:local-sync-invariants           (full bound)
 *   pnpm check:local-sync-invariants --light   (fast pre-panel / pre-land bound)
 */
import assert from 'node:assert/strict';

import fc from 'fast-check';

import {
  createEditor,
  definePlugin,
  defineRecordSet,
  type EditorDocumentValue,
  property,
} from '../src';
import { documentChangeBetween } from '../src/core/change/document-change';
import {
  createBlindRelay,
  createGenesisKeyEpoch,
  createLocalOplog,
  decryptEnvelope,
  deriveEpochSubkey,
  encryptEnvelope,
  exportDeviceIdentity,
  formatOpId,
  frontiersEqual,
  generateDeviceIdentity,
  generatePeerId,
  importDeviceIdentity,
  indexedDbStorageAdapter,
  type IndexedDbFactoryLike,
  LocalSyncError,
  memoryStorageAdapter,
  type OpfsDirectoryHandleLike,
  type OpfsFileHandleLike,
  opfsStorageAdapter,
  parsePeerId,
  type PeerId,
  rotateKeyEpoch,
  sqliteStorageAdapter,
  type StorageAdapter,
  unwrapEpochKey,
  verifyKeyEpochGraph,
} from '../src/sync/local';
import { assertCalibration, assertReached } from './oracle-assertions';

const mustPeerId = (raw: string): PeerId => {
  const parsed = parsePeerId(raw);

  assert.ok(parsed, `Expected valid PeerId "${raw}"`);

  return parsed;
};

const mustLastChanges = (editor: ReturnType<typeof createEditor>) => {
  const commit = editor.read.lastCommit();

  assert.ok(commit, 'Expected last commit');

  return commit.changes;
};

const mustBytes = (value: Uint8Array | null): Uint8Array => {
  assert.ok(value !== null, 'Expected non-null Uint8Array');

  return value;
};

const isLight = process.argv.includes('--light');
const seedArg = process.argv.find((arg) => arg.startsWith('--seed='));
const seed = seedArg
  ? Number.parseInt(seedArg.slice('--seed='.length), 10)
  : 20_261_205;

const createBunSqliteAdapter = (): Readonly<{
  adapter: StorageAdapter;
  close: () => void;
}> => {
  const db = new Database(':memory:');
  const adapter = sqliteStorageAdapter({
    exec: (sql, params = []) => {
      db.query(sql).run(...(params as never[]));
    },
    query: (sql, params = []) =>
      db.query(sql).all(...(params as never[])) as ReadonlyArray<
        Readonly<{ data: Uint8Array; storage_key: string }>
      >,
  });

  return {
    adapter,
    close: () => db.close(),
  };
};

const createMockOpfsDirectory = (name = 'root'): OpfsDirectoryHandleLike => {
  const dirs = new Map<string, OpfsDirectoryHandleLike>();
  const files = new Map<string, Uint8Array>();

  const notFound = (msg: string): Error => {
    const err = new Error(msg);

    err.name = 'NotFoundError';

    return err;
  };

  const makeFileHandle = (fileName: string): OpfsFileHandleLike => ({
    createWritable: () => {
      let buf = new Uint8Array(0);

      return Promise.resolve({
        close: () => {
          files.set(fileName, buf);

          return Promise.resolve();
        },
        write: (data) => {
          const copy = new Uint8Array(data.byteLength);

          copy.set(data);
          buf = copy;

          return Promise.resolve();
        },
      });
    },
    getFile: () => {
      const data = files.get(fileName);

      if (!data) return Promise.reject(notFound(`Missing file ${fileName}`));

      return Promise.resolve({
        arrayBuffer: () => {
          const out = new ArrayBuffer(data.byteLength);

          new Uint8Array(out).set(data);

          return Promise.resolve(out);
        },
      });
    },
    kind: 'file',
    name: fileName,
  });

  const handle: OpfsDirectoryHandleLike = {
    async *entries() {
      await Promise.resolve();
      for (const [k, d] of dirs) {
        yield [k, d] as const;
      }
      for (const k of files.keys()) {
        yield [k, makeFileHandle(k)] as const;
      }
    },
    getDirectoryHandle: (dirName, opts) => {
      let sub = dirs.get(dirName);

      if (!sub) {
        if (opts?.create) {
          sub = createMockOpfsDirectory(dirName);
          dirs.set(dirName, sub);
        } else {
          return Promise.reject(notFound(`Missing dir ${dirName}`));
        }
      }

      return Promise.resolve(sub);
    },
    getFileHandle: (fileName, opts) => {
      if (!files.has(fileName)) {
        if (opts?.create) {
          files.set(fileName, new Uint8Array(0));
        } else {
          return Promise.reject(notFound(`Missing file ${fileName}`));
        }
      }

      return Promise.resolve(makeFileHandle(fileName));
    },
    kind: 'directory',
    name,
    removeEntry: (entryName) => {
      if (files.delete(entryName) || dirs.delete(entryName)) {
        return Promise.resolve();
      }

      return Promise.reject(notFound(`Missing entry ${entryName}`));
    },
  };

  return handle;
};

const makeMockEventTarget = () => {
  const listeners = new Map<string, Array<() => void>>();

  return {
    addEventListener: (type: string, fn: () => void) => {
      const list = listeners.get(type);

      if (list) list.push(fn);
      else listeners.set(type, [fn]);
    },
    emit: (type: string) => {
      for (const fn of listeners.get(type) ?? []) fn();
    },
  };
};

const createMockIndexedDbFactory = (): IndexedDbFactoryLike => {
  const stores = new Map<string, Map<string, Uint8Array>>();

  return {
    open: (_name: string) => {
      const reqTarget = makeMockEventTarget();
      const req: Record<string, unknown> = {
        addEventListener: reqTarget.addEventListener,
        error: null,
        result: null,
      };
      const db = {
        createObjectStore: (storeName: string) => {
          if (!stores.has(storeName)) stores.set(storeName, new Map());
        },
        objectStoreNames: {
          contains: (storeName: string) => stores.has(storeName),
        },
        transaction: (storeName: string) => {
          const map = stores.get(storeName) ?? new Map<string, Uint8Array>();

          stores.set(storeName, map);
          const txTarget = makeMockEventTarget();
          const tx: Record<string, unknown> = {
            addEventListener: txTarget.addEventListener,
            error: null,
            objectStore: () => ({
              delete: (keyOrRange: unknown) => {
                const delTarget = makeMockEventTarget();
                const delReq: Record<string, unknown> = {
                  addEventListener: delTarget.addEventListener,
                  error: null,
                  result: undefined,
                };

                if (typeof keyOrRange === 'string') {
                  map.delete(keyOrRange);
                }
                queueMicrotask(() => {
                  delTarget.emit('success');
                  txTarget.emit('complete');
                });

                return delReq;
              },
              get: (key: string) => {
                const getTarget = makeMockEventTarget();
                const getReq: Record<string, unknown> = {
                  addEventListener: getTarget.addEventListener,
                  error: null,
                  result: map.get(key),
                };

                queueMicrotask(() => {
                  getTarget.emit('success');
                });

                return getReq;
              },
              openCursor: () => {
                const keys = [...map.keys()].sort();
                let idx = 0;
                const curTarget = makeMockEventTarget();
                const curReq: Record<string, unknown> = {
                  addEventListener: curTarget.addEventListener,
                  error: null,
                  result: null,
                };
                const step = () => {
                  if (idx >= keys.length) {
                    curReq.result = null;
                    curTarget.emit('success');
                    txTarget.emit('complete');

                    return;
                  }
                  const k = keys[idx];

                  idx += 1;
                  curReq.result = {
                    continue: () => queueMicrotask(step),
                    key: k,
                    value: map.get(k),
                  };
                  curTarget.emit('success');
                };

                queueMicrotask(step);

                return curReq;
              },
              put: (val: Uint8Array, key: string) => {
                const putTarget = makeMockEventTarget();
                const putReq: Record<string, unknown> = {
                  addEventListener: putTarget.addEventListener,
                  error: null,
                  result: key,
                };

                map.set(key, val);
                queueMicrotask(() => {
                  putTarget.emit('success');
                  txTarget.emit('complete');
                });

                return putReq;
              },
            }),
          };

          return tx;
        },
      };

      queueMicrotask(() => {
        req.result = db;
        reqTarget.emit('upgradeneeded');
        reqTarget.emit('success');
      });

      return req;
    },
  };
};

/** Invariant 1: Exact cross-backend StorageAdapter parity across memory, IDB, OPFS, and SQLite. */
const checkStorageAdaptersParity = async () => {
  const sqlite = createBunSqliteAdapter();

  try {
    const adapters = [
      memoryStorageAdapter(),
      indexedDbStorageAdapter({ indexedDB: createMockIndexedDbFactory() }),
      opfsStorageAdapter({ directory: createMockOpfsDirectory() }),
      sqlite.adapter,
    ];

    const segArb = fc.string({
      maxLength: 6,
      minLength: 1,
      unit: fc.constantFrom(
        'a',
        'A',
        'x',
        'y',
        '/',
        '.',
        '%',
        '_',
        '-',
        '✨',
        '🚀',
        '\uFFFF'
      ),
    });
    const keyArb = fc.array(segArb, { maxLength: 3, minLength: 1 });
    const bytesArb = fc.uint8Array({ maxLength: 16, minLength: 0 });
    const opArb = fc.oneof(
      fc.record({
        data: bytesArb,
        key: keyArb,
        op: fc.constant('save' as const),
      }),
      fc.record({ key: keyArb, op: fc.constant('remove' as const) }),
      fc.record({
        prefix: fc.array(segArb, { maxLength: 2, minLength: 0 }),
        op: fc.constant('removeRange' as const),
      })
    );

    await fc.assert(
      fc.asyncProperty(
        fc.array(opArb, { maxLength: 20, minLength: 1 }),
        async (ops) => {
          for (const a of adapters) await a.removeRange([]);

          for (const op of ops) {
            if (op.op === 'save') {
              for (const a of adapters) await a.save(op.key, op.data);
            } else if (op.op === 'remove') {
              for (const a of adapters) await a.remove(op.key);
            } else {
              for (const a of adapters) await a.removeRange(op.prefix);
            }
          }

          const snapshots = await Promise.all(
            adapters.map((a) => a.loadRange([]))
          );
          const ref = snapshots[0];

          for (let i = 1; i < snapshots.length; i += 1) {
            assert.deepEqual(
              snapshots[i].map((c) => ({
                data: Array.from(c.data),
                key: [...c.key],
              })),
              ref.map((c) => ({
                data: Array.from(c.data),
                key: [...c.key],
              }))
            );
          }
        }
      ),
      { numRuns: isLight ? 25 : 80, seed }
    );

    // Explicit edge case: ['x'] alongside ['x', 'y'], case-sensitivity ['Doc'] vs ['doc'], SQL wildcards ['%']
    for (const a of adapters) {
      await a.removeRange([]);
      await a.save(['x'], new Uint8Array([1]));
      await a.save(['x', 'y'], new Uint8Array([2]));
      await a.save(['x2'], new Uint8Array([3]));
      await a.save(['Doc'], new Uint8Array([4]));
      await a.save(['doc'], new Uint8Array([5]));
      await a.save(['%'], new Uint8Array([6]));

      const rangeX = await a.loadRange(['x']);

      assert.equal(rangeX.length, 2);
      await a.remove(['x']);
      assert.equal(await a.load(['x']), null);
      assert.deepEqual(Array.from(mustBytes(await a.load(['x', 'y']))), [2]);
      await a.removeRange(['Doc']);
      assert.deepEqual(Array.from(mustBytes(await a.load(['doc']))), [5]);
      await a.removeRange(['%']);
      assert.deepEqual(Array.from(mustBytes(await a.load(['doc']))), [5]);
    }

    // Must reject unsafe SQLite tableName
    assert.throws(
      () =>
        sqliteStorageAdapter(
          { exec: () => {}, query: () => [] },
          { tableName: 'bad; DROP TABLE users;--' }
        ),
      (err) =>
        err instanceof LocalSyncError && err.code === 'invalid-storage-key'
    );
  } finally {
    sqlite.close();
  }
};

const tasksRecordSet = defineRecordSet('tasks', {
  fields: {
    tags: property.set(property.string(), { default: [] }),
    title: property.string({ default: '' }),
  },
  mutable: true,
});

const makeRecordSchemaPlugin = () =>
  definePlugin('tasks', {
    schema: {
      records: {
        tasks: tasksRecordSet,
      },
    },
  });

const makeBaseDoc = (text = 'base'): EditorDocumentValue => ({
  children: [{ children: [{ text }], id: 'p1', type: 'p' }],
});

/** Invariant 2: 3-peer permutation-invariant convergence + same-offset text preservation + #1 record CRDT join. */
const checkThreePeerConvergence = async () => {
  const plugin = makeRecordSchemaPlugin();
  const makeEd = (initialValue?: EditorDocumentValue) =>
    createEditor({
      initialValue: initialValue ?? makeBaseDoc(),
      plugins: [plugin],
    });

  const editArb = fc.record({
    appendText: fc.string({
      maxLength: 3,
      minLength: 1,
      unit: fc.constantFrom('a', 'b', 'c', 'X', 'Y', 'Z'),
    }),
    offset: fc.integer({ max: 4, min: 0 }),
    tag: fc.constantFrom('t1', 't2', 't3'),
    title: fc.constantFrom('alpha', 'beta', 'gamma'),
  });

  await fc.assert(
    fc.asyncProperty(editArb, editArb, editArb, async (eA, eB, eC) => {
      const base = makeBaseDoc('base');
      const peers = ['peer-a', 'peer-b', 'peer-c'].map(mustPeerId);
      const specs = [eA, eB, eC];
      const exports: Uint8Array[] = [];

      for (let i = 0; i < 3; i += 1) {
        const spec = specs[i];
        const ed = makeEd(base);
        const oplog = createLocalOplog({
          docId: 'conv-doc',
          editor: ed,
          initialValue: base,
          peerId: peers[i],
        });

        ed.update((tx) => {
          tx.text.insert(spec.appendText, {
            at: { offset: Math.min(spec.offset, 4), path: [0, 0] },
          });
          tx.records.put('tasks', 'r1', {
            tags: [spec.tag],
            title: spec.title,
          });
        });
        oplog.commit(mustLastChanges(ed));
        exports.push(await oplog.export({ mode: 'update' }));
        oplog.destroy();
        ed.destroy();
      }

      const permutations = [
        [0, 1, 2],
        [0, 2, 1],
        [1, 0, 2],
        [1, 2, 0],
        [2, 0, 1],
        [2, 1, 0],
      ];

      let referenceDoc: EditorDocumentValue | null = null;
      let referenceCrdt: unknown = null;

      for (const perm of permutations) {
        const replica = createLocalOplog({
          createEditor: makeEd,
          docId: 'conv-doc',
          initialValue: base,
          peerId: generatePeerId('r'),
        });

        for (const idx of perm) {
          const res = await replica.importBatch([exports[idx]]);

          assert.ok(res.status === 'imported' || res.status === 'noop');
        }
        const doc = replica.document();
        const crdt = replica.recordCrdtState();

        if (referenceDoc === null) {
          referenceDoc = doc;
          referenceCrdt = crdt;
        } else {
          assert.deepEqual(doc, referenceDoc);
          assert.deepEqual(crdt, referenceCrdt);
        }
        replica.destroy();
      }

      assert.ok(referenceDoc);
      // Explicitly verify same-offset concurrent inserts preserve ALL three peers' texts!
      const mergedText = (
        referenceDoc.children[0] as Readonly<{
          children: ReadonlyArray<Readonly<{ text: string }>>;
        }>
      ).children
        .map((c) => c.text)
        .join('');

      assert.equal(
        mergedText.length,
        4 + eA.appendText.length + eB.appendText.length + eC.appendText.length
      );
    }),
    { numRuns: isLight ? 12 : 40, seed }
  );
};

/** Invariant 3: Lock-free proof-of-coverage compaction + consistent inc-then-snap reads + 4-mode export + pending deps + OpId collision. */
const checkCompactionAndFourModeOplog = async () => {
  const storage = memoryStorageAdapter();
  const base = makeBaseDoc('hello');
  const edA = createEditor({ initialValue: base });
  const edB = createEditor({ initialValue: base });
  const tabA = createLocalOplog({
    docId: 'multi-tab',
    editor: edA,
    initialValue: base,
    peerId: mustPeerId('tab-a'),
    storage,
  });
  const tabB = createLocalOplog({
    docId: 'multi-tab',
    editor: edB,
    initialValue: base,
    peerId: mustPeerId('tab-b'),
    storage,
  });

  // Tab A writes & flushes op1; Tab B writes concurrent op2 during Tab A's compaction
  edA.update((tx) => tx.text.insert(' A', { at: { offset: 5, path: [0, 0] } }));
  const entryA = tabA.commit(mustLastChanges(edA));

  await tabA.flush();

  edB.update((tx) => tx.text.insert(' B', { at: { offset: 5, path: [0, 0] } }));
  tabB.commit(mustLastChanges(edB));
  await tabB.flush();

  // Tab A compacts (knowing only entryA) -> MUST NOT delete Tab B's uncovered chunk!
  const compacted = await tabA.compact({ shallow: false });

  assert.equal(compacted.removedKeys.length, 1);

  const reload = createLocalOplog({
    docId: 'multi-tab',
    initialValue: base,
    peerId: generatePeerId('re'),
    storage,
  });
  const loaded = await reload.load();

  assert.equal(loaded.status, 'loaded');
  const text = (
    loaded.document.children[0] as Readonly<{
      children: ReadonlyArray<Readonly<{ text: string }>>;
    }>
  ).children
    .map((c) => c.text)
    .join('');

  assert.equal(text, 'hello A B');

  // Out-of-order pending dependency queue + updates-in-range + OpId collision + shallow-root-mismatch
  const ed2 = createEditor({ initialValue: base });
  const src = createLocalOplog({
    docId: 'four-mode',
    editor: ed2,
    initialValue: base,
    peerId: mustPeerId('src-1'),
  });

  ed2.update((tx) => tx.text.insert('1', { at: { offset: 5, path: [0, 0] } }));
  const op1 = src.commit(mustLastChanges(ed2));

  ed2.update((tx) => tx.text.insert('2', { at: { offset: 6, path: [0, 0] } }));
  const op2 = src.commit(mustLastChanges(ed2));

  const onlyOp2 = await src.export({
    mode: 'updates-in-range',
    spans: [{ counter: op2.id.counter, len: 1, peer: op2.id.peer }],
  });
  const onlyOp1 = await src.export({
    mode: 'updates-in-range',
    spans: [{ counter: op1.id.counter, len: 1, peer: op1.id.peer }],
  });

  const dst = createLocalOplog({
    docId: 'four-mode',
    initialValue: base,
    peerId: generatePeerId('dst'),
  });
  const pendRes = await dst.importBatch([onlyOp2]);

  assert.equal(pendRes.status, 'pending');
  assert.equal(pendRes.pendingCount, 1);
  assert.deepEqual(dst.versionVector(), {});

  const doneRes = await dst.importBatch([onlyOp1]);

  assert.equal(doneRes.status, 'imported');
  assert.equal(doneRes.pendingCount, 0);
  assert.equal(frontiersEqual(dst.frontiers(), src.frontiers()), true);

  // OpId collision: mint different change under same peer & counter 1
  const colliderEd = createEditor({ initialValue: base });
  const collider = createLocalOplog({
    docId: 'four-mode',
    editor: colliderEd,
    initialValue: base,
    peerId: mustPeerId('src-1'),
  });

  colliderEd.update((tx) =>
    tx.text.insert('EVIL', { at: { offset: 0, path: [0, 0] } })
  );
  collider.commit(mustLastChanges(colliderEd));
  const collideRes = await dst.importBatch([
    await collider.export({ mode: 'update' }),
  ]);

  assert.equal(collideRes.status, 'invalid');

  // Shallow snapshot + shallow-root-mismatch guard
  const shallowBytes = await src.export({
    frontiers: [op2.id],
    mode: 'shallow-snapshot',
  });
  const shallowPeer = createLocalOplog({
    docId: 'four-mode',
    initialValue: base,
    peerId: generatePeerId('sh'),
  });
  const shImport = await shallowPeer.importBatch([shallowBytes]);

  assert.equal(shImport.status, 'imported');
  assert.deepEqual(shallowPeer.shallowRoot(), [op2.id]);

  // Pre-root branch entry depending on op1 (pruned before op2 shallowRoot) -> shallow-root-mismatch
  const stalePeerEd = createEditor({ initialValue: base });
  const stalePeer = createLocalOplog({
    docId: 'four-mode',
    editor: stalePeerEd,
    initialValue: base,
    peerId: mustPeerId('stale-p'),
  });

  await stalePeer.importBatch([onlyOp1]);
  const staleDocBefore = stalePeer.document();
  const staleDocAfter = {
    children: [{ children: [{ text: 'hello1-stale' }], id: 'p1', type: 'p' }],
  } as EditorDocumentValue;

  stalePeer.commit(documentChangeBetween(staleDocBefore, staleDocAfter, {}));
  const mismatch = await shallowPeer.importBatch([
    await stalePeer.export({
      from: { [op1.id.peer]: 1 },
      mode: 'update',
    }),
  ]);

  assert.equal(mismatch.status, 'shallow-root-mismatch');

  void formatOpId(entryA.id);
  tabA.destroy();
  tabB.destroy();
  reload.destroy();
  src.destroy();
  dst.destroy();
  collider.destroy();
  shallowPeer.destroy();
  stalePeer.destroy();
  edA.destroy();
  edB.destroy();
  ed2.destroy();
  colliderEd.destroy();
  stalePeerEd.destroy();
};

/** Invariant 4: WebCrypto E2EE tamper, read-role rejection, genesis pin, causal DAG merge, revocation cutoff, and zero plaintext leak on BlindRelay. */
const checkE2eeAndBlindRelayInvariants = async () => {
  const admin = await generateDeviceIdentity({
    deviceId: 'admin-1',
    extractable: true,
  });
  const editorDev = await generateDeviceIdentity({ deviceId: 'edit-1' });
  const readerDev = await generateDeviceIdentity({ deviceId: 'read-1' });
  const attacker = await generateDeviceIdentity({ deviceId: 'evil-1' });

  // Export/import round-trip for extractable DeviceIdentity
  const serialized = await exportDeviceIdentity(admin);
  const restoredAdmin = await importDeviceIdentity(serialized);

  assert.deepEqual(restoredAdmin.publicIdentity, admin.publicIdentity);

  const genesis = await createGenesisKeyEpoch({
    adminIdentity: admin,
    docId: 'secret-doc',
    members: [
      { ...admin.publicIdentity, role: 'admin' },
      { ...editorDev.publicIdentity, role: 'edit' },
      { ...readerDev.publicIdentity, role: 'read' },
    ],
    spaceId: 'personal-space',
  });

  // Non-extractable HKDF epochKey + #11 subkey derivation works
  assert.equal(genesis.epochKey.extractable, false);
  const salt16 = new Uint8Array(16).fill(7);
  const subkey = await deriveEpochSubkey(genesis.epochKey, {
    context: 'blob:sha256:abc',
    salt: salt16,
  });

  assert.equal(subkey.extractable, false);

  // Pinned genesis rejects attacker-forged genesis chain
  const fakeGenesis = await createGenesisKeyEpoch({
    adminIdentity: attacker,
    docId: 'secret-doc',
    members: [{ ...attacker.publicIdentity, role: 'admin' }],
    spaceId: 'personal-space',
  });
  const mitmCheck = await verifyKeyEpochGraph([fakeGenesis.epochRecord], {
    docId: 'secret-doc',
    spaceId: 'personal-space',
    trustedGenesisEpochId: genesis.epochRecord.epochId,
  });

  assert.equal(mitmCheck.ok, false);

  // Reader device can unwrap key to decrypt, CANNOT publish or forge an accepted write!
  const readerUnwrap = await unwrapEpochKey(genesis.epochRecord, readerDev);

  assert.equal(readerUnwrap.ok, true);
  await assert.rejects(
    () =>
      encryptEnvelope({
        docId: 'secret-doc',
        epochKey: readerUnwrap.ok ? readerUnwrap.epochKey : genesis.epochKey,
        epochRecord: genesis.epochRecord,
        identity: readerDev,
        kind: 'inc',
        plaintext: new TextEncoder().encode('forged'),
        spaceId: 'personal-space',
      }),
    (err) => err instanceof LocalSyncError && err.code === 'unauthorized'
  );

  // BlindRelay stores ciphertext only, zero plaintext secret appears anywhere in raw storage
  const relayStorage = memoryStorageAdapter();
  const relay = createBlindRelay({ storage: relayStorage });
  const secretNeedle = 'TOP_SECRET_CONFIDENTIAL_CONTENT_99182';

  const pubGenesis = await relay.publishEpoch(genesis.epochRecord);

  assert.equal(pubGenesis.ok, true);
  const env = await encryptEnvelope({
    docId: 'secret-doc',
    epochKey: genesis.epochKey,
    epochRecord: genesis.epochRecord,
    identity: admin,
    kind: 'inc',
    plaintext: new TextEncoder().encode(secretNeedle),
    spaceId: 'personal-space',
  });
  const pub = await relay.publishEnvelope(env);

  assert.equal(pub.ok, true);

  const rawChunks = await relayStorage.loadRange([]);
  const decoder = new TextDecoder('utf-8', { fatal: false });

  for (const chunk of rawChunks) {
    assert.equal(
      decoder.decode(chunk.data).includes(secretNeedle),
      false,
      'Plaintext secret leaked into BlindRelay storage!'
    );
  }

  // Tampering with ciphertext or AAD field fails verification/decryption
  const tampered = { ...env, kind: 'snap' as const };
  const tamperedRes = await decryptEnvelope({
    envelope: tampered,
    epochs: [genesis.epochRecord],
    expectedDocId: 'secret-doc',
    expectedSpaceId: 'personal-space',
    identity: readerDev,
  });

  assert.equal(tamperedRes.ok, false);

  // Conflicting genesis at depth 0 is still rejected with `epoch-conflict`.
  const conflictGenesisPub = await relay.publishEpoch(fakeGenesis.epochRecord);

  assert.equal(conflictGenesisPub.ok, false);
  assert.equal(conflictGenesisPub.reason, 'epoch-conflict');

  // Concurrent offline rotations form a causal DAG (no fork error), hold safeWriteHead=null
  // while branches revoke different members, and converge cleanly on merge.
  const rot1 = await rotateKeyEpoch({
    adminIdentity: admin,
    previousEpochs: [genesis.epochRecord],
    revokeDeviceIds: [editorDev.deviceId],
  });
  const rot2 = await rotateKeyEpoch({
    adminIdentity: admin,
    previousEpochs: [genesis.epochRecord],
    revokeDeviceIds: [readerDev.deviceId],
  });

  const dagCheck = await verifyKeyEpochGraph(
    [genesis.epochRecord, rot1.epochRecord, rot2.epochRecord],
    {
      docId: 'secret-doc',
      spaceId: 'personal-space',
      trustedGenesisEpochId: genesis.epochRecord.epochId,
    }
  );

  assert.equal(dagCheck.ok, true);
  if (dagCheck.ok) {
    assert.equal(dagCheck.hasConcurrentHeads, true);
    assert.equal(dagCheck.heads.length, 2);
    assert.equal(dagCheck.safeWriteHead, null);
    assert.deepEqual(
      dagCheck.convergedMembers.map((m) => m.deviceId),
      [admin.deviceId]
    );
  }

  const pubRot1 = await relay.publishEpoch(rot1.epochRecord);

  assert.equal(pubRot1.ok, true);
  const pubRot2 = await relay.publishEpoch(rot2.epochRecord);

  assert.equal(pubRot2.ok, true);

  // Merge epoch resolves concurrent heads into one safe write head.
  const merged = await rotateKeyEpoch({
    adminIdentity: admin,
    previousEpochs: [genesis.epochRecord, rot1.epochRecord, rot2.epochRecord],
  });

  assert.equal(merged.epochRecord.depth, 2);
  assert.equal(merged.epochRecord.parentEpochIds.length, 2);
  const pubMerged = await relay.publishEpoch(merged.epochRecord);

  assert.equal(pubMerged.ok, true);

  // Revoked editorDev cannot unwrap rot1 or merged and cannot write stale epoch to BlindRelay.
  const revokedUnwrap = await unwrapEpochKey(rot1.epochRecord, editorDev, {
    epochs: [genesis.epochRecord, rot1.epochRecord],
  });

  assert.deepEqual(revokedUnwrap, { ok: false, reason: 'key-unavailable' });

  const staleEnv = await encryptEnvelope({
    docId: 'secret-doc',
    epochKey: genesis.epochKey,
    epochRecord: genesis.epochRecord,
    identity: editorDev,
    kind: 'inc',
    plaintext: new TextEncoder().encode('post-revoke'),
    spaceId: 'personal-space',
  });
  const stalePub = await relay.publishEnvelope(staleEnv);

  assert.equal(stalePub.ok, false);
  assert.equal(stalePub.reason, 'stale-epoch');

  const staleDecrypt = await decryptEnvelope({
    envelope: staleEnv,
    epochs: [genesis.epochRecord, rot1.epochRecord],
    expectedDocId: 'secret-doc',
    expectedSpaceId: 'personal-space',
    identity: admin,
  });

  assert.equal(staleDecrypt.ok, false);
  if (!staleDecrypt.ok) {
    assert.equal(staleDecrypt.reason, 'stale-epoch');
  }
};

const checkOracleGapBoundaries = async () => {
  // 1. Concurrent identical block IDs force remint during replay (`oplog.ts:474`)
  const baseDoc: EditorDocumentValue = {
    children: [{ children: [{ text: 'seed' }], id: 'p0', type: 'p' }],
    records: {},
  };
  const makeEd = (initialValue: EditorDocumentValue) =>
    createEditor({ initialValue });
  const oplogA = createLocalOplog({
    createEditor: makeEd,
    docId: 'remint-doc',
    initialValue: baseDoc,
    peerId: generatePeerId('peer-a'),
  });
  const oplogB = createLocalOplog({
    createEditor: makeEd,
    docId: 'remint-doc',
    initialValue: baseDoc,
    peerId: generatePeerId('peer-b'),
  });

  const docA: EditorDocumentValue = {
    children: [
      { children: [{ text: 'seed' }], id: 'p0', type: 'p' },
      { children: [{ text: 'from-A' }], id: 'dup-id', type: 'p' },
    ],
    records: {},
  };
  const docB: EditorDocumentValue = {
    children: [
      { children: [{ text: 'seed' }], id: 'p0', type: 'p' },
      { children: [{ text: 'from-B' }], id: 'dup-id', type: 'p' },
    ],
    records: {},
  };

  oplogA.commit(documentChangeBetween(baseDoc, docA, {}));
  oplogB.commit(documentChangeBetween(baseDoc, docB, {}));
  await oplogA.importBatch([await oplogB.export({ mode: 'update' })]);
  await oplogB.importBatch([await oplogA.export({ mode: 'update' })]);

  const textsA = oplogA
    .document()
    .children.map(
      (c) => (c as { children: Array<{ text: string }> }).children[0]?.text
    );
  const textsB = oplogB
    .document()
    .children.map(
      (c) => (c as { children: Array<{ text: string }> }).children[0]?.text
    );

  assert.equal(oplogA.document().children.length, 3);
  assert.deepEqual(textsA, textsB);
  assert.ok(textsA.includes('from-A') && textsA.includes('from-B'));
  assertReached(
    'local-sync-id-remint-preserved-both',
    oplogA.document().children.length === 3 &&
      textsA.includes('from-A') &&
      textsA.includes('from-B') &&
      JSON.stringify(textsA) === JSON.stringify(textsB)
  );
  oplogA.destroy();
  oplogB.destroy();

  // 2. mergeCold strategy 'keep-conflicts' returns conflicts vs 'auto' (`oplog.ts:2395`)
  const coldBase: EditorDocumentValue = {
    children: [{ children: [{ text: 'hello' }], id: 'p0', type: 'p' }],
    records: {},
  };
  const oplogCold = createLocalOplog({
    createEditor: makeEd,
    docId: 'cold-doc',
    initialValue: coldBase,
    peerId: generatePeerId('peer-cold'),
  });
  const coldLocal: EditorDocumentValue = {
    children: [{ children: [{ text: 'local-edit' }], id: 'p0', type: 'p' }],
    records: {},
  };
  const coldRemote: EditorDocumentValue = {
    children: [{ children: [{ text: 'remote-edit' }], id: 'p0', type: 'p' }],
    records: {},
  };

  oplogCold.commit(documentChangeBetween(coldBase, coldLocal, {}));
  const keepRes = oplogCold.mergeCold({
    base: coldBase,
    remote: coldRemote,
    strategy: 'keep-conflicts',
  });

  assert.equal(keepRes.status, 'conflict');
  assert.ok(keepRes.conflicts.length > 0);
  assertReached(
    'local-sync-merge-cold-keep-conflicts',
    keepRes.status === 'conflict' && keepRes.conflicts.length > 0
  );
  oplogCold.destroy();

  // 3. Ciphertext 16-byte boundary (empty plaintext AES-GCM tag = 16 bytes) & oversized relay envelope (`crypto.ts:1567,1692`, `relay.ts:287`)
  const admin = await generateDeviceIdentity();
  const genesis = await createGenesisKeyEpoch({
    adminIdentity: admin,
    docId: 'edge-doc',
    members: [{ ...admin.publicIdentity, role: 'admin' }],
    spaceId: 'edge-space',
  });
  const emptyEnv = await encryptEnvelope({
    docId: 'edge-doc',
    epochKey: genesis.epochKey,
    epochRecord: genesis.epochRecord,
    identity: admin,
    kind: 'inc',
    plaintext: new Uint8Array(0),
    spaceId: 'edge-space',
  });
  const emptyDec = await decryptEnvelope({
    envelope: emptyEnv,
    epochs: [genesis.epochRecord],
    expectedDocId: 'edge-doc',
    expectedSpaceId: 'edge-space',
    identity: admin,
  });

  assert.equal(emptyDec.ok, true);
  if (emptyDec.ok) {
    assert.equal(emptyDec.plaintext.byteLength, 0);
  }

  const tinyRelay = createBlindRelay({
    maxEnvelopeBytes: 128,
    storage: memoryStorageAdapter(),
  });

  const assertBlindRelaySizeCap = (
    res: Readonly<{ ok: boolean; reason?: string }>,
    envelopeBytes: number,
    maxBytes: number
  ) => {
    if (envelopeBytes > maxBytes && (res.ok || res.reason !== 'size')) {
      throw new Error(
        `size-cap: BlindRelay accepted oversized envelope (${envelopeBytes} > ${maxBytes}, ok=${String(res.ok)}, reason=${String(res.reason)})`
      );
    }
  };
  const emptyEnvBytes = new TextEncoder().encode(
    JSON.stringify(emptyEnv)
  ).byteLength;

  await tinyRelay.publishEpoch(genesis.epochRecord);
  const bigRes = await tinyRelay.publishEnvelope(emptyEnv);

  assertBlindRelaySizeCap(bigRes, emptyEnvBytes, 128);
  assertReached(
    'local-sync-empty-ciphertext-and-size-cap',
    emptyDec.ok &&
      emptyDec.plaintext.byteLength === 0 &&
      !bigRes.ok &&
      bigRes.reason === 'size'
  );

  assertCalibration('local-sync-size-cap', 'size-cap', () => {
    assertBlindRelaySizeCap({ ...bigRes, ok: true }, emptyEnvBytes, 128);
  });
};

const run = async () => {
  await checkStorageAdaptersParity();
  await checkThreePeerConvergence();
  await checkCompactionAndFourModeOplog();
  await checkE2eeAndBlindRelayInvariants();
  await checkOracleGapBoundaries();
  console.log(
    `local-sync-invariants passed (mode=${isLight ? 'light' : 'full'}, seed=${seed}): 5/5 invariant suites green.`
  );
};

await run();
