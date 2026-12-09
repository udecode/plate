import { Database } from 'bun:sqlite';

import fc from 'fast-check';

import {
  createEditor,
  defineLens,
  type EditorDocumentValue,
  type Value,
} from '../src/index';
import {
  coordinatedSyncTransport,
  createMemoryMultiTabHub,
  createMultiTabCoordinator,
  extractDocumentSkeleton,
  sync,
} from '../src/sync/index';
import {
  createBlindRelay,
  createGenesisKeyEpoch,
  encryptEnvelope,
  generateDeviceIdentity,
  memoryStorageAdapter,
} from '../src/sync/local/index';
import {
  createSyncServer,
  loopbackMuxDial,
  memoryStorage,
} from '../src/sync/server/index';
import {
  encodeChunkAck,
  encodeChunkData,
  encodeChunkStart,
  splitWirePayload,
} from '../src/sync/wire/chunk-codec';
import {
  createWireChunkBudget,
  createWireChunkReceiver,
  createWireChunkSender,
  createWireCreditPool,
  encodeChunkAbort,
  isChunkFrame,
  parseChunkFrame,
  SYNC_DEFAULT_CHUNK_BYTES,
  utf8ByteLength,
} from '../src/sync/wire/chunking';
import { encodeMuxData, SYNC_MUX_PREFIX } from '../src/sync/wire/multi-tab-mux';
import {
  schemaFingerprintOf,
  SYNC_PROTOCOL,
  type SyncServerMessage,
} from '../src/sync/wire/protocol';
import {
  buildIndexedDocumentBlocks,
  sliceIndexedDocumentBlocks,
} from '../src/sync/wire/skeleton';
import { socketTransport } from '../src/sync/wire/transport';
import {
  coordinatedWorkspaceTransport,
  createWorkspace,
  parseDocId,
} from '../src/workspace/index';
import {
  createWorkspaceQueryStore,
  createWorkspaceQueryWorkerClient,
  createWorkspaceQueryWorkerHost,
  type QueryMessagePortLike,
  type SqliteQueryDriver,
  type SqliteRow,
  type SqliteStatement,
  type SqliteValue,
} from '../src/workspace/query/index';
import {
  createWorkspaceSocketCodec,
  createWorkspaceSyncServer,
  loopbackWorkspaceMuxDial,
  loopbackWorkspaceTransport,
  multiplexWorkspaceSocket,
} from '../src/workspace/server/index';
import { assertCalibration, assertReached } from './oracle-assertions';

const isLight = process.argv.includes('--light');
const seedArg = process.argv.find((arg) => arg.startsWith('--seed='));
const seed = seedArg
  ? Number.parseInt(seedArg.slice('--seed='.length), 10)
  : 20_261_206;

const assert = (cond: boolean, message: string): void => {
  if (!cond) {
    throw new Error(`chunked-sync-hydration-invariants failed: ${message}`);
  }
};

const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const waitUntil = async (
  predicate: () => boolean | Promise<boolean>,
  label: string,
  timeoutMs = 5000
): Promise<void> => {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (await predicate()) return;
    await delay(10);
  }
  throw new Error(`Timed out waiting for: ${label}`);
};

const mustDocId = (raw: string) => {
  const parsed = parseDocId(raw);

  if (!parsed) throw new Error(`Invalid docId: ${raw}`);

  return parsed;
};

const createBunSqliteDriver = (
  db: Database,
  counters?: { blockWrites: number; totalWrites: number }
): SqliteQueryDriver => {
  const countSql = (sql: string): void => {
    if (!counters) return;
    if (/^\s*(?:INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql)) {
      counters.totalWrites += 1;
    }
    if (/\b(?:INSERT|UPDATE|DELETE)\b[^;]*doc_blocks\b/i.test(sql)) {
      counters.blockWrites += 1;
    }
  };

  return Object.freeze({
    batch: (statements: readonly SqliteStatement[]) => {
      const tx = db.transaction(() => {
        for (const stmt of statements) {
          countSql(stmt.sql);
          db.query(stmt.sql).run(...((stmt.params ?? []) as never[]));
        }
      });

      tx();
    },
    close: () => {
      db.close();
    },
    exec: (sql: string, params: readonly SqliteValue[] = []) => {
      countSql(sql);
      db.query(sql).run(...(params as never[]));
    },
    query: <TRow extends SqliteRow = SqliteRow>(
      sql: string,
      params: readonly SqliteValue[] = []
    ) => db.query(sql).all(...(params as never[])) as readonly TRow[],
  });
};

const makeLargeDoc = (
  blockCount: number,
  bodyPadding = 'x'.repeat(80),
  prefix = 'blk'
): EditorDocumentValue => ({
  children: Array.from({ length: blockCount }, (_, i) => ({
    children: [{ text: `Block ${i} ${bodyPadding}` }],
    id: `${prefix}-${i}`,
    type: i % 20 === 0 ? 'h2' : 'p',
  })),
});

const reached = new Set<string>();

// 1. Calibration: prove our oracle catches real corrupted states on the SUT.
const assertChunkTransferOk = (
  rx: ReturnType<typeof createWireChunkReceiver>,
  frames: readonly string[]
): string => {
  for (const frame of frames) {
    const res = rx.receive(frame);

    if (res.kind === 'aborted') {
      throw new Error(
        `LAW-CHUNK-${res.reason.toUpperCase()}: aborted (${res.reason})`
      );
    }
    if (res.kind === 'complete') return res.payload;
  }
  throw new Error('LAW-CHUNK-INCOMPLETE: transfer did not complete');
};

const runCalibration = async (): Promise<void> => {
  assertCalibration('forged-chunk-sha256-aborts', 'LAW-CHUNK-DIGEST', () => {
    const payload = 'a'.repeat(40_000);
    const split = splitWirePayload(payload, 16 * 1024);
    const rx = createWireChunkReceiver({ maxBytes: 1024 * 1024 });
    const frames = [
      `c:s:t1:${split.totalBytes}:${split.chunks.length}:${'0'.repeat(64)}`,
      ...split.chunks.map((chunk, i) => `c:d:t1:${i}:${chunk}`),
    ];

    assertChunkTransferOk(rx, frames);
  });

  assertCalibration('out-of-order-chunk-aborts', 'LAW-CHUNK-ORDER', () => {
    const payload = 'b'.repeat(40_000);
    const split = splitWirePayload(payload, 16 * 1024);
    const rx = createWireChunkReceiver({ maxBytes: 1024 * 1024 });

    assertChunkTransferOk(rx, [
      `c:s:t2:${split.totalBytes}:${split.chunks.length}:${split.sha256}`,
      `c:d:t2:1:${split.chunks[1]}`,
    ]);
  });

  assertCalibration('over-budget-aborts', 'LAW-CHUNK-SIZE', () => {
    const rx1 = createWireChunkReceiver({ maxBytes: 64 * 1024 });

    assertChunkTransferOk(rx1, [`c:s:big:${100 * 1024}:1:${'a'.repeat(64)}`]);
  });

  assertCalibration('aggregate-memory-aborts', 'LAW-CHUNK-MEMORY', () => {
    const budget = createWireChunkBudget(32 * 1024);
    const rx1 = createWireChunkReceiver({ budget, maxBytes: 64 * 1024 });
    const rx2 = createWireChunkReceiver({ budget, maxBytes: 64 * 1024 });

    rx1.receive(`c:s:m1:${24 * 1024}:2:${'a'.repeat(64)}`);
    try {
      assertChunkTransferOk(rx2, [`c:s:m2:${16 * 1024}:1:${'a'.repeat(64)}`]);
    } finally {
      rx1.reset();
      assert(budget.usedBytes() === 0, 'reset must release aggregate budget');
    }
  });

  assertCalibration(
    'revision-mismatch-rejected',
    'LAW-SKELETON-REVISION',
    () => {
      const indexed = buildIndexedDocumentBlocks(makeLargeDoc(5, 'abc'));
      const res = sliceIndexedDocumentBlocks(indexed, {
        expectedRevision: 'forged-stale-revision',
        range: { end: 5, start: 0 },
      });

      if (res.revisionMismatch || res.blocks.length === 0) {
        throw new Error('LAW-SKELETON-REVISION: mismatch detected');
      }
    }
  );

  // Pre-welcome chunk frame must be refused by SyncServer without advancing room state.
  const server = createSyncServer({
    authorize: () => ({ access: 'edit', actor: 'alice', decide: true }),
    editor: () =>
      createEditor({
        initialValue: [{ children: [{ text: 'hi' }], type: 'p' }],
      }),
    storage: memoryStorage(),
    unload: 'host',
  });
  let closedCode: number | undefined;
  const sentBeforeWelcome: string[] = [];
  const conn = server.connect(
    {
      close: (code) => {
        closedCode = code;
      },
      send: (frame) => {
        sentBeforeWelcome.push(frame);
      },
    },
    { room: 'r-pre-welcome', token: 'tok' }
  );

  await conn.receive(`c:s:evil:1024:1:${'a'.repeat(64)}`);
  assert(
    closedCode !== undefined ||
      sentBeforeWelcome.some(
        (f) => f.includes('"refused"') || f.startsWith('c:x:')
      ),
    'pre-welcome chunk frame must be refused or closed'
  );
  conn.close();
  reached.add('calibration');
};

// 2. Surrogate-safe fast-check property + shared physical credit pool.
const runChunkingProperties = (): void => {
  fc.assert(
    fc.property(
      fc.array(
        fc.constantFrom('a', 'é', '文', '😀', '🚀', '"', '\\', '\n', '𝄞', '👨‍👩‍👧‍👦'),
        { maxLength: 600, minLength: 50 }
      ),
      fc.integer({ max: 8192, min: 1024 }),
      (tokens, chunkBytes) => {
        const payload = tokens.join('').repeat(30);
        const split = splitWirePayload(payload, chunkBytes);
        const rx = createWireChunkReceiver({
          maxBytes: split.totalBytes + 1024,
          maxChunkBytes: chunkBytes + 64,
        });

        // Verify no chunk ends on a lone high surrogate or starts on a lone low surrogate.
        for (const chunk of split.chunks) {
          const bLen = utf8ByteLength(chunk, chunkBytes);

          assert(
            bLen >= 0 && bLen <= chunkBytes,
            `chunk exceeded ${chunkBytes} UTF-8 bytes (${bLen})`
          );
          if (chunk.length > 0) {
            const last = chunk.charCodeAt(chunk.length - 1);
            const first = chunk.charCodeAt(0);

            assert(
              !(last >= 0xd8_00 && last <= 0xdb_ff),
              'chunk ended on lone high surrogate'
            );
            assert(
              !(first >= 0xdc_00 && first <= 0xdf_ff),
              'chunk started on lone low surrogate'
            );
          }
        }

        const frames: string[] = [];
        const sender = createWireChunkSender({
          chunkBytes,
          idPrefix: 'p',
          sendFrame: (f) => frames.push(f),
        });

        sender.enqueue({ payload });
        let reassembled: string | null = null;
        let idx = 0;

        while (idx < frames.length) {
          const frame = frames[idx];

          idx += 1;
          if (!isChunkFrame(frame)) {
            reassembled = frame;
            break;
          }
          const parsed = parseChunkFrame(frame);

          assert(parsed !== null, 'valid chunk frame must parse');
          const res = rx.receive(frame);

          if (res.kind === 'progress' && res.ackFrame) {
            const ack = parseChunkFrame(res.ackFrame);

            assert(ack?.kind === 'ack', 'expected ack frame');
            sender.onAck(ack.transferId, ack.ackedIndex);
          } else if (res.kind === 'complete') {
            const ack = parseChunkFrame(res.ackFrame);

            assert(ack?.kind === 'ack', 'expected final ack');
            sender.onAck(ack.transferId, ack.ackedIndex);
            reassembled = res.payload;
          } else if (res.kind === 'aborted') {
            throw new Error(`Unexpected chunk abort: ${res.reason}`);
          }
        }

        assert(reassembled === payload, 'reassembled payload mismatch');
      }
    ),
    { numRuns: isLight ? 15 : 40, seed }
  );

  // Shared per-physical-socket credit pool across 6 concurrent senders stays strictly <= 8 MiB.
  const creditPool = createWireCreditPool(6 * 1024 * 1024);
  const chunkBytes = SYNC_DEFAULT_CHUNK_BYTES;
  const maxAllowed = 6 * 1024 * 1024;
  let peakUnacked = 0;
  const inFlightAcks: Array<() => void> = [];

  for (let ch = 0; ch < 6; ch += 1) {
    const sender = createWireChunkSender({
      chunkBytes,
      creditPool,
      idPrefix: `ch${ch}`,
      sendFrame: (frame) => {
        peakUnacked = Math.max(peakUnacked, creditPool.usedBytes());
        assert(
          creditPool.usedBytes() <= maxAllowed,
          `creditPool exceeded ceiling: ${creditPool.usedBytes()} > ${maxAllowed}`
        );
        const parsed = parseChunkFrame(frame);

        if (parsed?.kind === 'data') {
          inFlightAcks.push(() => {
            sender.onAck(parsed.transferId, parsed.index);
          });
        }
      },
    });

    sender.enqueue({ payload: 'z'.repeat(2 * 1024 * 1024) });
  }
  while (inFlightAcks.length > 0) {
    const next = inFlightAcks.shift();

    next?.();
  }
  assert(
    peakUnacked > 0 && creditPool.usedBytes() === 0,
    `creditPool did not drain cleanly: peak=${peakUnacked}, remaining=${creditPool.usedBytes()}`
  );
  reached.add('chunking-properties');
};

// 3. >4 MiB SyncServer/SyncClient convergence + concurrent commits + grant abort + hibernation wake.
const runLargeSyncAndBarrierInvariants = async (): Promise<void> => {
  const initialLarge = makeLargeDoc(isLight ? 4500 : 8000, 'm'.repeat(1000));
  const initialBytes = utf8ByteLength(
    JSON.stringify(initialLarge),
    64 * 1024 * 1024
  );

  assert(
    initialBytes > 4 * 1024 * 1024,
    `fixture must exceed 4 MiB, got ${initialBytes}`
  );

  const server = createSyncServer({
    authorize: ({ token }) => ({
      access: token === 'reader' ? 'read' : 'edit',
      actor: token ?? 'anon',
      decide: token !== 'reader',
    }),
    chunkBytes: SYNC_DEFAULT_CHUNK_BYTES,
    editor: () => createEditor({ initialValue: initialLarge }),
    maxChangeBytes: 12 * 1024 * 1024,
    maxDocumentBytes: 32 * 1024 * 1024,
    storage: memoryStorage(),
    unload: 'host',
  });

  // Measure every raw socket frame size across a live >4 MiB join + >4 MiB edit.
  let maxObservedRawFrameBytes = 0;
  let totalChunkFramesObserved = 0;

  const hub = createMemoryMultiTabHub();
  const rawMuxDial = loopbackMuxDial(server);
  const inspectedDial: typeof rawMuxDial = (events) => {
    const inner = rawMuxDial({
      closed: events.closed,
      open: events.open,
      text: (data) => {
        const len = utf8ByteLength(data, 64 * 1024 * 1024);

        maxObservedRawFrameBytes = Math.max(maxObservedRawFrameBytes, len);
        if (data.includes(':c:')) totalChunkFramesObserved += 1;
        events.text(data);
      },
    });

    return {
      close: inner.close,
      send: (data) => {
        const len = utf8ByteLength(data, 64 * 1024 * 1024);

        maxObservedRawFrameBytes = Math.max(maxObservedRawFrameBytes, len);
        if (data.includes(':c:')) totalChunkFramesObserved += 1;
        inner.send(data);
      },
    };
  };

  const coord = createMultiTabCoordinator({ hub, scope: 'chunked-sync-test' });
  const edA = createEditor({
    initialValue: [{ children: [{ text: '' }], type: 'p' }],
    plugins: [
      sync({
        actor: 'alice',
        room: 'big-room',
        transport: coordinatedSyncTransport({
          coordinator: coord,
          namespace: 'sync',
          openSocket: inspectedDial,
          room: 'big-room',
          token: 'alice',
        }),
      }),
    ],
  });
  const edB = createEditor({
    initialValue: [{ children: [{ text: '' }], type: 'p' }],
    plugins: [
      sync({
        actor: 'bob',
        room: 'big-room',
        transport: coordinatedSyncTransport({
          coordinator: coord,
          namespace: 'sync',
          openSocket: inspectedDial,
          room: 'big-room',
          token: 'bob',
        }),
      }),
    ],
  });

  try {
    await waitUntil(
      () =>
        edA.read.value().children.length === initialLarge.children.length &&
        edB.read.value().children.length === initialLarge.children.length,
      'both clients synced >4 MiB initial snapshot',
      15_000
    );
  } catch (error) {
    throw new Error(
      `${error instanceof Error ? error.message : String(error)} ` +
        `(edA=${edA.read.value().children.length} ${JSON.stringify(edA.api.sync.status())}, ` +
        `edB=${edB.read.value().children.length} ${JSON.stringify(edB.api.sync.status())}, ` +
        `chunks=${totalChunkFramesObserved}, maxFrame=${maxObservedRawFrameBytes})`,
      { cause: error }
    );
  }

  // Submit a >4.2 MiB edit from Alice and verify Bob converges over chunked entries.
  const hugePaste = 'P'.repeat(4_300_000);

  edA.update((tx) => {
    tx.text.insert(hugePaste, { at: { offset: 0, path: [0, 0] } });
  });

  await waitUntil(
    () => {
      const firstB = edB.read.value().children[0];

      return (
        'children' in firstB &&
        Array.isArray(firstB.children) &&
        'text' in firstB.children[0] &&
        typeof firstB.children[0].text === 'string' &&
        firstB.children[0].text.startsWith('PPPPPPPP') &&
        firstB.children[0].text.length > 4_300_000
      );
    },
    'Bob converged on >4.2 MiB chunked submit/entries',
    10_000
  );

  assert(
    maxObservedRawFrameBytes <= SYNC_DEFAULT_CHUNK_BYTES + 1024,
    `raw physical frame exceeded chunkBytes + overhead: ${maxObservedRawFrameBytes}`
  );
  assert(
    totalChunkFramesObserved > 20,
    `expected chunked frames on wire, observed ${totalChunkFramesObserved}`
  );

  edA.destroy();
  edB.destroy();
  await coord.close();

  // Hibernation restore with installing: true OR protocol: 2 tears down cleanly;
  // unknown c:a: after wake immediately returns c:x:<id>:wake.
  let restoredClosedCode: number | undefined;
  const restoredConn = server.connect(
    {
      close: (code) => {
        restoredClosedCode = code;
      },
      send: () => {},
    },
    { room: 'big-room', token: 'alice' },
    {
      epoch: 'e-restore',
      grant: { access: 'edit', actor: 'alice', decide: true },
      installing: true,
      kind: 'joined',
      peer: 'restored-installing',
      presence: null,
      protocol: SYNC_PROTOCOL,
      refused: 0,
      schema: 'schema-restore',
    }
  );

  assert(
    restoredClosedCode !== undefined,
    'restored peer with installing: true must be torn down immediately'
  );
  restoredConn.close();

  let preV3ClosedCode: number | undefined;
  const preV3Conn = server.connect(
    {
      close: (code) => {
        preV3ClosedCode = code;
      },
      send: () => {},
    },
    { room: 'big-room', token: 'alice' },
    {
      epoch: 'e-restore',
      grant: { access: 'edit', actor: 'alice', decide: true },
      kind: 'joined',
      peer: 'restored-prev3',
      presence: null,
      protocol: 2,
      refused: 0,
      schema: 'schema-restore',
    }
  );

  assert(
    preV3ClosedCode !== undefined,
    'restored peer with pre-v3 protocol must be torn down immediately'
  );
  preV3Conn.close();

  const wakeFrames: string[] = [];
  const wakeConn = server.connect(
    {
      close: () => {},
      send: (f) => wakeFrames.push(f),
    },
    { room: 'big-room', token: 'alice' },
    {
      epoch: 'e-restore',
      grant: { access: 'edit', actor: 'alice', decide: true },
      kind: 'joined',
      peer: 'restored-awake',
      presence: null,
      protocol: SYNC_PROTOCOL,
      refused: 0,
      schema: 'schema-restore',
    }
  );

  await wakeConn.receive(encodeChunkAck('stale-tx', 3));
  assert(
    wakeFrames.includes(encodeChunkAbort('stale-tx', 'wake')),
    `expected c:x:stale-tx:wake after hibernation, got ${JSON.stringify(wakeFrames)}`
  );
  wakeConn.close();

  // Mid-flight snapshot ordering barrier: commit arriving while snapshot is mid-transfer
  // must NOT starve or force rejoin; peer finishes snapshot and receives contiguous tail.
  const schema = await schemaFingerprintOf(
    createEditor({ initialValue: initialLarge })
  );
  const peerInbox: SyncServerMessage[] = [];
  const peerRawFrames: string[] = [];
  const peerRx = createWireChunkReceiver({ maxBytes: 32 * 1024 * 1024 });
  const pendingAcks: string[] = [];
  const slowPeer = server.connect(
    {
      close: () => {},
      send: (f) => {
        peerRawFrames.push(f);
        if (isChunkFrame(f)) {
          const res = peerRx.receive(f);

          if (res.kind === 'progress' && res.ackFrame) {
            pendingAcks.push(res.ackFrame);
          } else if (res.kind === 'complete') {
            pendingAcks.push(res.ackFrame);
            peerInbox.push(JSON.parse(res.payload));
          }
        } else {
          peerInbox.push(JSON.parse(f));
        }
      },
    },
    { room: 'big-room', token: 'slow-reader' }
  );

  await slowPeer.receive(
    JSON.stringify({
      epoch: null,
      protocol: SYNC_PROTOCOL,
      room: 'big-room',
      schema,
      type: 'hello',
      version: null,
    })
  );
  assert(
    pendingAcks.length > 0,
    'slow peer should have chunked snapshot in flight'
  );

  // Commit a concurrent live edit BEFORE slowPeer ACKs the snapshot!
  const midCommit = await server.update(
    'big-room',
    { access: 'edit', actor: 'alice', decide: true },
    (tx) => {
      tx.text.insert('TAIL!', { at: { offset: 0, path: [1, 0] } });
    }
  );

  assert(midCommit.status === 'accepted', 'mid-transfer commit must succeed');

  // Now drain ACKs — slowPeer must install snapshot AND receive contiguous tail entry!
  while (pendingAcks.length > 0) {
    const ack = pendingAcks.shift();

    if (ack) await slowPeer.receive(ack);
  }
  assert(
    peerInbox.some((m) => m.type === 'snapshot') &&
      peerInbox.some((m) => m.type === 'entries'),
    'slowPeer must receive snapshot followed by contiguous tail entries without starvation'
  );
  slowPeer.close();
  reached.add('large-sync-and-barrier');
};

// 4. Workspace codec, >4 MiB cohort, openSkeleton project-before-slice lens parity, and revocation.
const runWorkspaceSkeletonAndLensInvariants = async (): Promise<void> => {
  const docId = mustDocId('lens-large-doc');
  const secretDoc: EditorDocumentValue = {
    children: [
      { children: [{ text: 'Public 0' }], id: 'pub-0', type: 'p' },
      { children: [{ text: 'Top Secret 1' }], id: 'sec-1', type: 'p' },
      { children: [{ text: 'Public 2' }], id: 'pub-2', type: 'p' },
      { children: [{ text: 'Top Secret 3' }], id: 'sec-3', type: 'p' },
      { children: [{ text: 'Public 4' }], id: 'pub-4', type: 'p' },
    ],
  };

  const publicOnlyLens = defineLens({
    blocks: {
      where: (node) =>
        typeof (node as { id?: unknown }).id === 'string' &&
        !(node as { id: string }).id.startsWith('sec-'),
    },
    name: 'public-only',
  });

  const server = createWorkspaceSyncServer({
    authorize: (req) => {
      if (req.actor === 'blocked') {
        return {
          access: () => 'none',
          actor: 'blocked',
          projectionKey: 'blocked',
        };
      }
      if (req.actor === 'restricted') {
        return {
          access: () => 'read',
          actor: 'restricted',
          lens: () => publicOnlyLens,
          projectionKey: 'public-only',
        };
      }

      return {
        access: () => 'edit',
        actor: req.actor,
        projectionKey: 'full',
      };
    },
    createEditor: ({ initialValue }) =>
      createEditor({ initialValue: initialValue as Value | undefined }),
  });

  server.createDoc({ id: docId, initialValue: secretDoc });

  // Restricted peer connects over multiplexed chunked workspace socket.
  const hub = createMemoryMultiTabHub();
  const coord = createMultiTabCoordinator({ hub, scope: 'ws-chunked' });
  const wsRestricted = createWorkspace({
    createEditor: ({ initialValue }) =>
      createEditor({ initialValue: initialValue as Value | undefined }),
    transport: coordinatedWorkspaceTransport({
      auth: { actor: 'restricted' },
      coordinator: coord,
      namespace: 'ws',
      openSocket: loopbackWorkspaceMuxDial(server),
    }),
  });
  const wsBlocked = createWorkspace({
    createEditor: ({ initialValue }) =>
      createEditor({ initialValue: initialValue as Value | undefined }),
    transport: loopbackWorkspaceTransport(server, { actor: 'blocked' }),
  });

  // Zero existence oracle: blocked peer gets identical null for existing & missing docs.
  const blockedExisting = await wsBlocked.openSkeleton(docId);
  const blockedMissing = await wsBlocked.openSkeleton(
    mustDocId('does-not-exist')
  );

  assert(
    blockedExisting === null && blockedMissing === null,
    'unauthorized and missing docs must return identical null'
  );

  // Restricted peer sees ONLY the 3 public blocks (project-before-slice!).
  const view = await wsRestricted.openSkeleton(docId);

  assert(view !== null, 'restricted peer should open skeleton');
  assert(
    view.snapshot().blockCount === 3,
    `expected 3 projected blocks, got ${view.snapshot().blockCount}`
  );
  const initialRev = view.snapshot().viewRevision;

  // knownHashes probing a hidden block ID must return it in missingIds, never unchangedIds!
  const secretHash = extractDocumentSkeleton(secretDoc).blocks[1].hash;
  const probeBatch = await view.blocks({
    blockIds: ['pub-0', 'sec-1'],
    knownHashes: { 'sec-1': secretHash },
  });

  assert(probeBatch !== null, 'probe batch should succeed');
  assert(
    probeBatch.blocks.length === 1 &&
      probeBatch.blocks[0].id === 'pub-0' &&
      probeBatch.missingIds.includes('sec-1') &&
      !probeBatch.unchangedIds.includes('sec-1'),
    'hidden block must be in missingIds and never leaked via knownHashes'
  );

  // Hidden-only canonical edit MUST NOT invalidate restricted skeleton view or bump viewRevision!
  server.updateDoc(docId, (ed) => {
    ed.update((tx) => {
      tx.text.insert(' (edited secret)', { at: { offset: 0, path: [1, 0] } });
    });
  });
  await delay(30);
  assert(
    view.snapshot().status === 'ready' &&
      view.snapshot().viewRevision === initialRev,
    'hidden-only canonical edit must not leak invalidation to lens skeleton peer'
  );

  // Visible edit invalidates skeleton view -> status becomes stale -> refresh updates viewRevision.
  server.updateDoc(docId, (ed) => {
    ed.update((tx) => {
      tx.text.insert(' updated', { at: { offset: 0, path: [0, 0] } });
    });
  });
  await waitUntil(
    () => view.snapshot().status === 'stale',
    'visible edit marks skeleton view stale'
  );
  const refreshed = await view.refresh();

  assert(
    refreshed !== null && refreshed.viewRevision !== initialRev,
    'refresh after visible edit must advance viewRevision'
  );

  // Grant revocation purges unopened skeleton view immediately!
  const restrictedPeerId =
    server.listPeerIds().find((id) => id !== 'peer-2') ??
    server.listPeerIds()[0];

  for (const peerId of server.listPeerIds()) {
    server.updateGrant(peerId, null);
  }
  await waitUntil(
    () => view.snapshot().status === 'revoked',
    `grant revocation purges unopened skeleton view (${restrictedPeerId})`
  );
  assert(
    view.snapshot().cachedBlockCount === 0 &&
      view.getCachedBlock('pub-0') === null,
    'revoked skeleton view must purge all cached blocks'
  );

  // Direct createWorkspaceSocketCodec >4 MiB atomic doc-cohort round-trip proof.
  const receivedFrames: unknown[] = [];
  const rawWireFrames: string[] = [];
  let rxCodec: ReturnType<typeof createWorkspaceSocketCodec>;
  const txCodec = createWorkspaceSocketCodec({
    chunkBytes: SYNC_DEFAULT_CHUNK_BYTES,
    maxMessageBytes: 16 * 1024 * 1024,
    onMessage: () => {},
    sendFrame: (frame) => {
      rawWireFrames.push(frame);
      rxCodec.receiveFrame(frame);
    },
  });

  rxCodec = createWorkspaceSocketCodec({
    chunkBytes: SYNC_DEFAULT_CHUNK_BYTES,
    maxMessageBytes: 16 * 1024 * 1024,
    onMessage: (msg) => receivedFrames.push(msg),
    sendFrame: (frame) => txCodec.receiveFrame(frame),
  });

  const hugeCohort = {
    grantGeneration: 1,
    ops: [{ docId, op: 'snapshot', payload: 'C'.repeat(4_500_000) }],
    type: 'doc-cohort',
  };

  txCodec.sendMessage(hugeCohort);
  assert(
    receivedFrames.length === 1 &&
      JSON.stringify(receivedFrames[0]) === JSON.stringify(hugeCohort),
    'atomic >4 MiB doc-cohort must round-trip intact through createWorkspaceSocketCodec'
  );
  assert(
    rawWireFrames.every(
      (f) => utf8ByteLength(f, SYNC_DEFAULT_CHUNK_BYTES + 1024) >= 0
    ),
    'every workspace codec frame must stay bounded by chunkBytes'
  );

  view.close();
  wsRestricted.destroy();
  wsBlocked.destroy();
  await coord.close();
  server.destroy();
  reached.add('workspace-skeleton-lens');
};

// 5. Opt-in #9 SQLite block cache, incremental 1-block write count, layout-keyed height hints, purge.
const runSqliteBlockCacheInvariants = async (): Promise<void> => {
  // Default storeBlocks: false -> zero block tables, blocksEnabled: false.
  const dbOff = new Database(':memory:');
  const storeOff = await createWorkspaceQueryStore({
    driver: createBunSqliteDriver(dbOff),
  });

  const statusOff = await storeOff.status();

  assert(!statusOff.blocksEnabled, 'storeBlocks must default to false');
  const tablesOff = dbOff
    .query("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all() as Array<{ name: string }>;

  assert(
    !tablesOff.some(
      (t) => t.name.includes('doc_blocks') || t.name.includes('doc_skeletons')
    ),
    'storeBlocks: false must not create block tables'
  );
  await storeOff.close();

  // Opt-in storeBlocks: true
  const dbOn = new Database(':memory:');
  const counters = { blockWrites: 0, totalWrites: 0 };
  const store = await createWorkspaceQueryStore({
    driver: createBunSqliteDriver(dbOn, counters),
    storeBlocks: true,
  });

  const statusOn = await store.status();

  assert(statusOn.blocksEnabled, 'blocksEnabled must be true');

  const docId = mustDocId('sqlite-doc');
  const blockCount = isLight ? 400 : 1000;
  const doc = makeLargeDoc(blockCount, 'body text for block');
  const summary = {
    aliases: [],
    id: docId,
    links: [],
    properties: {},
    summaryRevision: 1,
    tags: [],
    title: 'Big Note',
  };

  await store.ingest({
    upserts: [{ bodyText: 'body', document: doc, summary }],
  });

  const integrity = await store.verifyIntegrity();

  assert(
    integrity.ok,
    `verifyIntegrity failed: ${JSON.stringify(integrity.issues)}`
  );

  // Incremental 1-block edit write amplification: editing 1 of N blocks writes <= 2 rows in doc_blocks!
  const mutatedChildren = [...doc.children];

  mutatedChildren[10] = {
    children: [{ text: 'Edited ONLY block 10!' }],
    id: 'blk-10',
    type: 'p',
  };
  counters.blockWrites = 0;
  await store.ingest({
    upserts: [
      {
        bodyText: 'body edited',
        document: { children: mutatedChildren },
        summary: { ...summary, summaryRevision: 2 },
      },
    ],
  });
  assert(
    counters.blockWrites <= 2,
    `1-block edit wrote ${counters.blockWrites} rows in doc_blocks (expected O(1) <= 2)`
  );

  // Layout-keyed height hints MUST NOT bump indexGeneration or fire live IVM subscribers!
  const beforeStatus = await store.status();
  const genBefore = beforeStatus.indexGeneration;
  let changeEvents = 0;
  const unsub = store.subscribe(() => {
    changeEvents += 1;
  });

  await store.updateBlockHeightHints(docId, 'mobile-375', {
    'blk-0': 96,
    'blk-1': 64,
  });
  await store.updateBlockHeightHints(docId, 'desktop-1200', { 'blk-0': 42 });
  const afterStatus = await store.status();

  assert(
    afterStatus.indexGeneration === genBefore && changeEvents === 0,
    'updateBlockHeightHints must never bump indexGeneration or notify query subscribers'
  );
  unsub();

  const skMobile = await store.getDocumentSkeleton(docId, {
    layoutKey: 'mobile-375',
    limit: 5,
    start: 0,
  });
  const skDesktop = await store.getDocumentSkeleton(docId, {
    layoutKey: 'desktop-1200',
    limit: 5,
    start: 0,
  });

  assert(
    skMobile?.blocks[0].heightHint === 96 &&
      skDesktop?.blocks[0].heightHint === 42,
    'height hints must remain isolated per layoutKey'
  );

  // Workspace.openSkeleton backed by localSource hydrates viewport blocks and persists heights.
  const ws = createWorkspace({
    createEditor: ({ initialValue }) =>
      createEditor({ initialValue: initialValue as Value | undefined }),
  });
  const skView = await ws.openSkeleton(docId, {
    layoutKey: 'mobile-375',
    limit: 50,
    localSource: store,
  });

  assert(skView !== null, 'localSource openSkeleton must succeed');
  const vpBatch = await skView.hydrateViewport(0, 300);

  assert(
    vpBatch !== null && vpBatch.blocks.length > 0 && vpBatch.blocks.length < 30,
    `viewport hydration should fetch bounded blocks, got ${vpBatch?.blocks.length}`
  );
  await skView.recordMeasuredHeights({ 'blk-2': 118 });
  const skAfterMeasure = await store.getDocumentSkeleton(docId, {
    layoutKey: 'mobile-375',
    limit: 5,
    start: 0,
  });

  assert(
    skAfterMeasure?.blocks[2].heightHint === 118,
    'recordMeasuredHeights must persist into layout-scoped SQLite hints'
  );
  skView.close();
  ws.destroy();

  // Revocation via invalidateContent atomically purges skeleton, blocks, and height hints.
  await store.ingest({
    invalidateContent: [{ ...summary, summaryRevision: 3 }],
  });
  assert(
    (await store.getDocumentSkeleton(docId)) === null &&
      (await store.hydrateBlocks(docId, { range: { end: 5, start: 0 } })) ===
        null,
    'invalidateContent must purge cached skeleton and blocks'
  );

  // Re-ingest and reopen on same DB with storeBlocks: false -> drops block tables unconditionally!
  await store.ingest({
    upserts: [{ bodyText: 'body', document: doc, summary }],
  });
  const reopenOff = await createWorkspaceQueryStore({
    driver: createBunSqliteDriver(dbOn),
    storeBlocks: false,
  });
  const tablesAfterToggleOff = dbOn
    .query("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all() as Array<{ name: string }>;

  assert(
    !tablesAfterToggleOff.some(
      (t) =>
        t.name.includes('doc_blocks') ||
        t.name.includes('doc_skeletons') ||
        t.name.includes('doc_block_heights')
    ),
    'toggling storeBlocks off must unconditionally drop all block tables'
  );
  await reopenOff.close();
  reached.add('sqlite-block-cache');
};

// 6. BlindRelay E2EE verify-before-write >4 MiB chunked envelopes + zero-pollution witness.
const runBlindRelayChunkedInvariants = async (): Promise<void> => {
  const storage = memoryStorageAdapter();
  const relay = createBlindRelay({
    maxEnvelopeBytes: 16 * 1024 * 1024,
    storage,
  });
  const alice = await generateDeviceIdentity();
  const rogue = await generateDeviceIdentity();
  const genesis = await createGenesisKeyEpoch({
    adminIdentity: alice,
    docId: 'e2ee-big',
    members: [{ ...alice.publicIdentity, role: 'admin' }],
    spaceId: 'e2ee-space',
  });

  await relay.publishEpoch(genesis.epochRecord);

  // 1. Small envelope stays inline; >2 MiB envelope chunks into envelope-parts.
  const smallEnv = await encryptEnvelope({
    docId: 'e2ee-big',
    epochKey: genesis.epochKey,
    epochRecord: genesis.epochRecord,
    identity: alice,
    kind: 'inc',
    plaintext: new TextEncoder().encode('small-ciphertext'),
    spaceId: 'e2ee-space',
  });
  const smallRes = await relay.publishEnvelope(smallEnv);

  assert(
    smallRes.ok,
    `small envelope should be accepted: ${JSON.stringify(smallRes)}`
  );

  const bigBytes = new TextEncoder().encode('A'.repeat(3_500_000));
  const bigEnv = await encryptEnvelope({
    docId: 'e2ee-big',
    epochKey: genesis.epochKey,
    epochRecord: genesis.epochRecord,
    identity: alice,
    kind: 'snap',
    plaintext: bigBytes,
    spaceId: 'e2ee-space',
  });
  const bigRes = await relay.publishEnvelope(bigEnv);

  assert(
    bigRes.ok,
    `large >4 MiB encrypted envelope should be accepted, got ${JSON.stringify(bigRes)}`
  );

  const listed = await relay.listEnvelopes('e2ee-space', 'e2ee-big');
  const loadedBig =
    listed.envelopes.find((e) => e.id === bigRes.envelopeId)?.envelope ?? null;

  assert(
    loadedBig !== null && loadedBig.ciphertext === bigEnv.ciphertext,
    'large chunked envelope must round-trip byte-for-byte'
  );

  // 2. Unauthorized / unknown sender >4 MiB envelope rejected BEFORE writing any part keys!
  const beforeEntries = await storage.loadRange(['plite-blind-relay']);
  const keysBefore = beforeEntries.length;
  const rogueEnv = await encryptEnvelope({
    docId: 'e2ee-big',
    epochKey: genesis.epochKey,
    epochRecord: genesis.epochRecord,
    identity: rogue,
    kind: 'snap',
    plaintext: new TextEncoder().encode('B'.repeat(3_500_000)),
    spaceId: 'e2ee-space',
  });
  const rejected = await relay.publishEnvelope(rogueEnv);
  const afterEntries = await storage.loadRange(['plite-blind-relay']);
  const keysAfter = afterEntries.length;

  assert(
    !rejected.ok && keysAfter === keysBefore,
    `rejected >4 MiB envelope polluted storage: ok=${rejected.ok}, before=${keysBefore}, after=${keysAfter}`
  );
  reached.add('blind-relay-chunked');
};

// 7. Scale gate: 50,000 blocks (10,000 in --light) initial viewport bytes vs full snapshot + memo reuse.
const runScaleGate = async (): Promise<void> => {
  const totalBlocks = isLight ? 10_000 : 50_000;
  const hugeDoc = makeLargeDoc(totalBlocks, 'S'.repeat(80), 'sg');
  const fullSnapshotBytes = utf8ByteLength(
    JSON.stringify(hugeDoc),
    64 * 1024 * 1024
  );

  // WeakMap hash memoization: second extraction after 1-block mutation reuses 99.99% of hashes!
  const t0 = performance.now();
  const sk1 = extractDocumentSkeleton(hugeDoc, { limit: 200, start: 0 });
  const coldMs = performance.now() - t0;

  const nextChildren = [...hugeDoc.children];

  nextChildren[0] = {
    children: [{ text: 'Mutated block 0' }],
    id: 'sg-0',
    type: 'p',
  };
  const t1 = performance.now();
  const sk2 = extractDocumentSkeleton(
    { children: nextChildren },
    { limit: 200, start: 0 }
  );
  const warmMs = performance.now() - t1;

  assert(
    sk1.blocks[0].hash !== sk2.blocks[0].hash &&
      sk1.blocks[1].hash === sk2.blocks[1].hash &&
      sk1.viewRevision !== sk2.viewRevision,
    'skeleton memo must invalidate mutated block while keeping untouched block hashes identical'
  );

  // Measure actual bytes transferred over wire for openSkeleton(limit: 200) + hydrateViewport(0, 800).
  const docId = mustDocId('scale-doc');
  const server = createWorkspaceSyncServer({
    authorize: (req) => ({
      access: () => 'read',
      actor: req.actor,
      projectionKey: 'scale',
    }),
    createEditor: ({ initialValue }) =>
      createEditor({ initialValue: initialValue as Value | undefined }),
  });

  server.createDoc({ id: docId, initialValue: hugeDoc });

  let skeletonBytesOnWire = 0;
  const rawTransport = loopbackWorkspaceTransport(server, { actor: 'viewer' });
  const meteredTransport: typeof rawTransport = {
    connect: (handlers) => {
      const inner = rawTransport.connect({
        onClose: handlers.onClose,
        onMessage: (msg) => {
          skeletonBytesOnWire += utf8ByteLength(
            JSON.stringify(msg),
            64 * 1024 * 1024
          );
          handlers.onMessage(msg);
        },
      });

      return inner;
    },
  };

  const ws = createWorkspace({
    createEditor: ({ initialValue }) =>
      createEditor({ initialValue: initialValue as Value | undefined }),
    transport: meteredTransport,
  });

  const view = await ws.openSkeleton(docId, { limit: 200 });

  assert(view !== null, 'scale openSkeleton must succeed');
  const firstBatch = await view.hydrateViewport(0, 800);

  assert(
    firstBatch !== null &&
      firstBatch.blocks.length > 0 &&
      firstBatch.blocks.length <= 40,
    `expected bounded viewport batch, got ${firstBatch?.blocks.length}`
  );

  const savingsRatio = 1 - skeletonBytesOnWire / fullSnapshotBytes;

  assert(
    savingsRatio >= 0.9,
    `expected >=90% wire byte reduction on ${totalBlocks}-block open, got ${(savingsRatio * 100).toFixed(1)}% (${skeletonBytesOnWire} vs ${fullSnapshotBytes})`
  );

  view.close();
  ws.destroy();
  server.destroy();
  reached.add('scale-gate');

  console.log(
    `[chunked-sync-hydration-invariants] PASS (${isLight ? 'light' : 'full'}, seed=${seed}): ` +
      `${totalBlocks} blocks full=${Math.round(fullSnapshotBytes / 1024)} KiB vs ` +
      `skeleton+viewport=${Math.round(skeletonBytesOnWire / 1024)} KiB ` +
      `(${(savingsRatio * 100).toFixed(1)}% smaller, cold=${coldMs.toFixed(1)}ms warm=${warmMs.toFixed(1)}ms)`
  );
};

// 8. Close-panel security, liveness, framing, and cache-coherence regressions.
const runClosePanelRegressions = async (): Promise<void> => {
  // 8.1 Multi-byte UTF-8 chunk-count slack at chunkBytes = 1024 (3-byte CJK chars).
  {
    // 1,200,000 UTF-8 bytes
    const cjkPayload = 'あ'.repeat(400_000);
    const split = splitWirePayload(cjkPayload, 1024);
    const rx = createWireChunkReceiver({ maxBytes: 4 * 1024 * 1024 });
    let outcome = rx.receive(
      encodeChunkStart(
        'cjk1',
        split.totalBytes,
        split.chunks.length,
        split.sha256
      )
    );

    assert(
      outcome.kind === 'progress',
      `3-byte UTF-8 start rejected: ${JSON.stringify(outcome)}`
    );
    for (let i = 0; i < split.chunks.length; i += 1) {
      outcome = rx.receive(encodeChunkData('cjk1', i, split.chunks[i]));
    }
    assert(
      outcome.kind === 'complete' && outcome.payload === cjkPayload,
      `3-byte UTF-8 reassembly failed: ${outcome.kind}`
    );
  }

  // 8.2 Stale inbound transfer eviction frees WireChunkBudget after idleTimeoutMs.
  {
    let fakeNow = 1000;
    const budget = createWireChunkBudget(4096);
    const rx = createWireChunkReceiver({
      budget,
      idleTimeoutMs: 5000,
      maxBytes: 4096,
      now: () => fakeNow,
    });
    const splitA = splitWirePayload('A'.repeat(3000), 1024);
    const startA = rx.receive(
      encodeChunkStart(
        'staleA',
        splitA.totalBytes,
        splitA.chunks.length,
        splitA.sha256
      )
    );

    assert(
      startA.kind === 'progress' && budget.usedBytes() === 3000,
      'budget should reserve staleA'
    );
    const splitB = splitWirePayload('B'.repeat(3000), 1024);
    const rejectedB = rx.receive(
      encodeChunkStart(
        'liveB',
        splitB.totalBytes,
        splitB.chunks.length,
        splitB.sha256
      )
    );

    assert(
      rejectedB.kind === 'aborted' && rejectedB.reason === 'memory',
      'budget must reject concurrent liveB while staleA is fresh'
    );
    fakeNow += 6000;
    const acceptedB = rx.receive(
      encodeChunkStart(
        'liveB',
        splitB.totalBytes,
        splitB.chunks.length,
        splitB.sha256
      )
    );

    assert(
      acceptedB.kind === 'progress' && budget.usedBytes() === 3000,
      'evicting staleA after idleTimeoutMs must free budget for liveB'
    );
  }

  // 8.3 Bounded outbound queue + FIFO-safe coalesceTail across grant barriers.
  {
    const frames: string[] = [];
    let overflowed = false;
    const sender = createWireChunkSender<Readonly<{ kind: string }>>({
      chunkBytes: 1024,
      maxQueuedBytes: 16 * 1024 * 1024,
      onQueueOverflow: () => {
        overflowed = true;
      },
      sendFrame: (f) => frames.push(f),
    });

    // Block inFlight with a chunked snapshot so subsequent messages queue.
    sender.enqueue({ meta: { kind: 'snapshot' }, payload: 'S'.repeat(4096) });
    assert(sender.hasInFlight(), 'initial chunked snapshot must be in flight');
    sender.enqueue({ meta: { kind: 'grant' }, payload: '{"type":"grant"}' });
    sender.enqueue({ meta: { kind: 'snapshot' }, payload: '{"v":1}' });
    sender.enqueue({ meta: { kind: 'entries' }, payload: '{"v":2}' });
    const dropped = sender.coalesceTail(
      (m) => m?.kind === 'snapshot' || m?.kind === 'entries',
      { meta: { kind: 'snapshot' }, payload: '{"v":3}' }
    );

    assert(
      dropped === 2,
      `coalesceTail should drop trailing snapshot+entries, got ${dropped}`
    );
    sender.abortInFlight('test');
    const grantIdx = frames.indexOf('{"type":"grant"}');
    const v3Idx = frames.indexOf('{"v":3}');

    assert(
      grantIdx !== -1 && v3Idx !== -1 && grantIdx < v3Idx,
      'coalesceTail must never reorder a snapshot ahead of a queued grant'
    );

    // Overflow check
    sender.enqueue({ meta: { kind: 'snapshot' }, payload: 'X'.repeat(4096) });
    for (let i = 0; i < 6; i += 1) {
      sender.enqueue({
        meta: { kind: 'entries' },
        payload: 'E'.repeat(3_500_000),
      });
    }
    assert(overflowed, 'exceeding maxQueuedBytes must trigger onQueueOverflow');
    sender.clear();
  }

  // 8.4 Handshake welcome stays unchunked even at chunkBytes=1024 with 16 delegated actors.
  {
    const delegatedActors = Array.from({ length: 16 }, (_, i) => ({
      access: 'edit' as const,
      actor: `delegated-actor-with-very-long-identifier-${i}-${'x'.repeat(40)}`,
    }));
    const server = createSyncServer({
      authorize: () => ({
        access: 'edit',
        actor: 'alice',
        decide: true,
        delegatedActors,
      }),
      chunkBytes: 1024,
      editor: () =>
        createEditor({
          initialValue: [{ children: [{ text: 'hello' }], type: 'p' }],
        }),
      storage: memoryStorage(),
    });
    const transport = socketTransport((events) => {
      const conn = server.connect(
        {
          close: (code) => events.closed(code),
          send: (data) => queueMicrotask(() => events.text(data)),
        },
        { room: 'delegated-room', token: 'alice' }
      );

      queueMicrotask(() => events.open());

      return {
        close: () => conn.close(),
        send: (data) => void conn.receive(data),
      };
    });
    const ed = createEditor({
      initialValue: [{ children: [{ text: 'hello' }], type: 'p' }],
      plugins: [sync({ actor: 'alice', room: 'delegated-room', transport })],
    });

    await waitUntil(
      () => ed.api.sync.status().connection === 'connected',
      '16 delegated actors with chunkBytes=1024 must complete handshake'
    );
    ed.destroy();
  }

  // 8.5 Peer submit arriving mid-chunked-snapshot-install must NOT stop client with 'ahead'.
  {
    const bigInitial = makeLargeDoc(60, 'D'.repeat(200), 'mid');
    const server = createSyncServer({
      authorize: () => ({ access: 'edit', actor: 'alice', decide: true }),
      chunkBytes: 1024,
      editor: () => createEditor({ initialValue: bigInitial }),
      storage: memoryStorage(),
    });

    // Delay server->client chunk frames briefly so client submits BEFORE snapshot finishes.
    const transport = socketTransport((events) => {
      const conn = server.connect(
        {
          close: (code) => events.closed(code),
          send: (data) => {
            if (isChunkFrame(data)) {
              setTimeout(() => events.text(data), 5);
            } else {
              queueMicrotask(() => events.text(data));
            }
          },
        },
        { room: 'mid-install-room', token: 'alice' }
      );

      queueMicrotask(() => events.open());

      return {
        close: () => conn.close(),
        send: (data) => void conn.receive(data),
      };
    });
    const ed = createEditor({
      initialValue: [{ children: [{ text: 'seed' }], type: 'p' }],
      plugins: [sync({ actor: 'alice', room: 'mid-install-room', transport })],
    });

    // Wait for welcome (snapshot chunks are now in flight), then immediately type locally!
    await waitUntil(
      () => ed.api.sync.status().connection === 'connected',
      'client welcomed to mid-install-room'
    );
    ed.update((tx) => {
      tx.text.insert('MID-INSTALL ', { at: { offset: 0, path: [0, 0] } });
    });

    // Snapshot finishes installing and client stays connected (never stopped with 'ahead').
    await waitUntil(
      () => ed.read.value().children.length === bigInitial.children.length,
      'chunked snapshot finished installing after mid-install submit',
      8000
    );
    assert(
      ed.api.sync.status().connection === 'connected',
      `client must remain connected after mid-install submit, got ${JSON.stringify(ed.api.sync.status())}`
    );

    // Subsequent edit after snapshot install lands cleanly on the server.
    ed.update((tx) => {
      tx.text.insert('POST-INSTALL ', { at: { offset: 0, path: [0, 0] } });
    });

    await waitUntil(
      async () => {
        const snap = await server.getDocument('mid-install-room');

        if (!snap) return false;
        const first = snap.document.children[0];

        return (
          ed.api.sync.status().connection === 'connected' &&
          'children' in first &&
          Array.isArray(first.children) &&
          'text' in first.children[0] &&
          typeof first.children[0].text === 'string' &&
          first.children[0].text.includes('POST-INSTALL')
        );
      },
      'post-snapshot edit must land cleanly without ahead stop',
      8000
    );
    ed.destroy();
  }

  // 8.6 Oversized document growth refused at admission + client local maxDocumentBytes stops with 'size'.
  {
    const server = createSyncServer({
      authorize: () => ({ access: 'edit', actor: 'alice', decide: true }),
      chunkBytes: 1024,
      editor: () =>
        createEditor({
          initialValue: [{ children: [{ text: '' }], type: 'p' }],
        }),
      maxDocumentBytes: 12_000,
      storage: memoryStorage(),
    });
    const okRes = await server.update(
      'capped-room',
      { access: 'edit', actor: 'alice', decide: true },
      (tx) => {
        tx.text.insert('A'.repeat(4000), { at: { offset: 0, path: [0, 0] } });
      }
    );

    assert(
      okRes.status === 'accepted',
      '4 KiB growth under 12 KiB cap must succeed'
    );
    const overRes = await server.update(
      'capped-room',
      { access: 'edit', actor: 'alice', decide: true },
      (tx) => {
        tx.text.insert('B'.repeat(10_000), { at: { offset: 0, path: [0, 0] } });
      }
    );

    assert(
      overRes.status === 'refused' && overRes.reason === 'size',
      `growth past maxDocumentBytes must refuse with size, got ${JSON.stringify(overRes)}`
    );

    // Client with smaller local maxDocumentBytes (2048) receiving a 4 KiB snapshot stops with reason 'size'.
    const smallTransport = socketTransport(
      (events) => {
        const conn = server.connect(
          {
            close: (code) => events.closed(code),
            send: (data) => queueMicrotask(() => events.text(data)),
          },
          { room: 'capped-room', token: 'alice' }
        );

        queueMicrotask(() => events.open());

        return {
          close: () => conn.close(),
          send: (data) => void conn.receive(data),
        };
      },
      undefined,
      { maxDocumentBytes: 2048 }
    );
    const smallClientEd = createEditor({
      initialValue: [{ children: [{ text: '' }], type: 'p' }],
      plugins: [
        sync({
          actor: 'alice',
          room: 'capped-room',
          transport: smallTransport,
        }),
      ],
    });

    await waitUntil(
      () =>
        smallClientEd.api.sync.status().connection === 'stopped' &&
        smallClientEd.api.sync.status().stoppedReason === 'size',
      'oversized inbound snapshot must stop client with size refusal instead of hanging'
    );
    smallClientEd.destroy();
  }

  // 8.7 64-char Workspace mux channel + malformed mux payloads never throw.
  {
    const wsServer = createWorkspaceSyncServer({
      authorize: (req) => ({
        access: () => 'edit',
        actor: req.actor,
        projectionKey: 'mux',
      }),
      createEditor: ({ initialValue }) =>
        createEditor({ initialValue: initialValue as Value | undefined }),
    });
    const docId = mustDocId('mux-doc');

    wsServer.createDoc({
      id: docId,
      initialValue: makeLargeDoc(40, 'M'.repeat(120), 'm'),
    });
    const sent: string[] = [];
    const mux = multiplexWorkspaceSocket(wsServer, {
      send: (data) => sent.push(data),
    });
    const longCh = 'c'.repeat(64);

    mux.receive(
      `${SYNC_MUX_PREFIX}o:${longCh}:${JSON.stringify({ actor: 'alice' })}`
    );
    mux.receive(
      encodeMuxData(
        longCh,
        JSON.stringify({ docId, requestId: 'r1', type: 'doc-skeleton' })
      )
    );
    assert(
      sent.some((f) => f.includes('doc-skeleton-data')),
      '64-char mux channel ID must open and exchange workspace frames cleanly'
    );

    // Malformed frames must never throw out of mux.receive.
    mux.receive(encodeMuxData(longCh, 'null'));
    mux.receive(
      encodeMuxData(
        longCh,
        JSON.stringify({
          docId,
          query: { bad: true },
          requestId: 'r2',
          type: 'doc-blocks',
        })
      )
    );
    mux.receive(encodeMuxData(longCh, 'not-json'));
    mux.close();
    wsServer.destroy();
  }

  // 8.8 Workspace socket codec aborts old-grant in-flight snapshot on grantGeneration bump.
  {
    const wireOut: string[] = [];
    const codec = createWorkspaceSocketCodec({
      chunkBytes: 1024,
      onMessage: () => {},
      sendFrame: (f) => wireOut.push(f),
    });

    codec.sendMessage({
      docId: 'secret-doc',
      document: 'S'.repeat(8192),
      grantGeneration: 1,
      type: 'doc-snapshot',
    });
    assert(
      wireOut.some((f) => f.startsWith('c:s:')),
      'gen-1 snapshot should start chunked transfer'
    );
    codec.sendMessage({
      grantGeneration: 2,
      ops: [{ docId: 'secret-doc', op: 'revoked' }],
      type: 'doc-cohort',
    });
    assert(
      wireOut.some((f) => f.startsWith('c:x:') && f.endsWith(':grant')),
      'grantGeneration bump must immediately abort old-grant in-flight transfer with c:x:<id>:grant'
    );
    codec.close();
  }

  // 8.9 SkeletonView repeated refresh (activeRefresh clears) + narrowed-lens eviction + localSource SHA-256 hit.
  {
    const docId = mustDocId('refresh-doc');
    let lensMode: 'all' | 'narrow' = 'all';
    const narrowLens = defineLens({
      blocks: {
        where: (node) =>
          typeof (node as { id?: unknown }).id === 'string' &&
          (node as { id: string }).id === 'b-0',
      },
      name: 'only-b0',
    });
    const wsServer = createWorkspaceSyncServer({
      authorize: () => ({
        access: () => 'read',
        actor: 'viewer',
        lens: () => (lensMode === 'narrow' ? narrowLens : null),
        projectionKey: `mode-${lensMode}`,
      }),
      createEditor: ({ initialValue }) =>
        createEditor({ initialValue: initialValue as Value | undefined }),
    });
    const baseDoc: EditorDocumentValue = {
      children: [
        { children: [{ text: 'Block Zero' }], id: 'b-0', type: 'p' },
        { children: [{ text: 'Block One' }], id: 'b-1', type: 'p' },
      ],
    };

    wsServer.createDoc({ id: docId, initialValue: baseDoc });

    // Local #9 SQLite cache seeded with identical content (different viewRevision namespace!)
    const db = new Database(':memory:');
    const localCache = await createWorkspaceQueryStore({
      driver: createBunSqliteDriver(db),
      storeBlocks: true,
    });

    await localCache.ingest({
      upserts: [
        {
          bodyText: 'Block Zero Block One',
          document: baseDoc,
          summary: {
            aliases: [],
            id: docId,
            links: [],
            properties: {},
            summaryRevision: 1,
            tags: [],
            title: 'Refresh Doc',
          },
        },
      ],
    });

    let remoteBlockRpcs = 0;
    const rawTransport = loopbackWorkspaceTransport(wsServer, {
      actor: 'viewer',
    });
    const countingTransport: typeof rawTransport = {
      connect: (handlers) => {
        const inner = rawTransport.connect(handlers);

        return {
          close: inner.close,
          send: (msg) => {
            if (msg.type === 'doc-blocks') remoteBlockRpcs += 1;
            inner.send(msg);
          },
        };
      },
    };
    const ws = createWorkspace({
      createEditor: ({ initialValue }) =>
        createEditor({ initialValue: initialValue as Value | undefined }),
      transport: countingTransport,
    });

    const view = await ws.openSkeleton(docId, { localSource: localCache });

    assert(view !== null, 'openSkeleton with localSource should succeed');
    // Local SHA-256 verified cache hit -> 0 remote doc-blocks RPCs!
    const localHit = await view.blocks({ blockIds: ['b-0', 'b-1'] });

    assert(
      localHit !== null &&
        localHit.blocks.length === 2 &&
        remoteBlockRpcs === 0,
      `expected localSource SHA-256 cache hit with 0 remote RPCs, got blocks=${localHit?.blocks.length}, rpcs=${remoteBlockRpcs}`
    );
    assert(
      view.getCachedBlock('b-1') !== null,
      'b-1 should be cached before narrow'
    );

    // Refresh #1 after edit, then refresh #2 after narrowed lens -> proves activeRefresh clears & b-1 evicts!
    wsServer.updateDoc(docId, (ed) => {
      ed.update((tx) => {
        tx.text.insert(' v2', { at: { offset: 0, path: [0, 0] } });
      });
    });
    const r1 = await view.refresh();

    assert(r1 !== null, 'first refresh must succeed');
    lensMode = 'narrow';
    for (const pid of wsServer.listPeerIds()) {
      wsServer.updateGrant(pid, {
        access: () => 'read',
        actor: 'viewer',
        lens: () => narrowLens,
        projectionKey: 'mode-narrow',
      });
    }
    const r2 = await view.refresh();

    assert(
      r2 !== null &&
        r2.blockCount === 1 &&
        r2.viewRevision !== r1.viewRevision &&
        view.getCachedBlock('b-1') === null,
      'second refresh must run (activeRefresh cleared) and evict narrowed-out b-1 from getCachedBlock'
    );

    view.close();
    ws.destroy();
    await localCache.close();
    wsServer.destroy();
  }

  // 8.10 Worker client with storeBlocks: true forwards live edits to SQLite doc_blocks & fences revocations.
  {
    const db = new Database(':memory:');
    const hostStore = await createWorkspaceQueryStore({
      driver: createBunSqliteDriver(db),
      storeBlocks: true,
    });
    const listenersA = new Set<(event: Readonly<{ data?: unknown }>) => void>();
    const listenersB = new Set<(event: Readonly<{ data?: unknown }>) => void>();
    const portA: QueryMessagePortLike = {
      addEventListener: (t, l) => {
        if (t === 'message') listenersA.add(l);
      },
      postMessage: (data) => {
        queueMicrotask(() => {
          for (const l of [...listenersB]) l({ data });
        });
      },
      removeEventListener: (t, l) => {
        if (t === 'message') listenersA.delete(l);
      },
    };
    const portB: QueryMessagePortLike = {
      addEventListener: (t, l) => {
        if (t === 'message') listenersB.add(l);
      },
      postMessage: (data) => {
        queueMicrotask(() => {
          for (const l of [...listenersA]) l({ data });
        });
      },
      removeEventListener: (t, l) => {
        if (t === 'message') listenersB.delete(l);
      },
    };
    const workerHost = createWorkspaceQueryWorkerHost({
      ownsStore: true,
      port: portB,
      store: hostStore,
    });
    const workerClient = createWorkspaceQueryWorkerClient({
      port: portA,
      storeBlocks: true,
    });
    const ws = createWorkspace({
      createEditor: ({ initialValue }) =>
        createEditor({ initialValue: initialValue as Value | undefined }),
    });
    const docId = mustDocId('worker-live-doc');

    ws.create({
      id: docId,
      initialValue: {
        children: [
          { children: [{ text: 'Initial Worker Text' }], id: 'w-0', type: 'p' },
        ],
      },
    });
    await workerClient.rebuild(ws);
    const detach = workerClient.attach(ws, { reconcile: false });

    const ed = ws.doc(docId).editor();

    assert(ed !== null, 'created doc editor should be open');
    ed.update((tx) => {
      tx.text.insert('EDITED ', { at: { offset: 0, path: [0, 0] } });
    });
    await workerClient.flush();
    const batchAfterEdit = await workerClient.hydrateBlocks(docId, {
      blockIds: ['w-0'],
    });
    const textAfterEdit =
      batchAfterEdit?.blocks[0] &&
      'children' in batchAfterEdit.blocks[0].node &&
      Array.isArray(batchAfterEdit.blocks[0].node.children) &&
      'text' in batchAfterEdit.blocks[0].node.children[0]
        ? batchAfterEdit.blocks[0].node.children[0].text
        : '';

    assert(
      textAfterEdit === 'EDITED Initial Worker Text',
      `worker storeBlocks: true must forward live edits into doc_blocks, got "${String(textAfterEdit)}"`
    );

    detach();
    await workerClient.close();
    await workerHost.close();
    ws.destroy();
  }

  reached.add('close-panel-regressions');
};

await runCalibration();
runChunkingProperties();
await runLargeSyncAndBarrierInvariants();
await runWorkspaceSkeletonAndLensInvariants();
await runSqliteBlockCacheInvariants();
await runBlindRelayChunkedInvariants();
await runScaleGate();
await runClosePanelRegressions();

for (const target of [
  'calibration',
  'chunking-properties',
  'large-sync-and-barrier',
  'workspace-skeleton-lens',
  'sqlite-block-cache',
  'blind-relay-chunked',
  'scale-gate',
  'close-panel-regressions',
]) {
  assertReached(target, reached.has(target));
}
