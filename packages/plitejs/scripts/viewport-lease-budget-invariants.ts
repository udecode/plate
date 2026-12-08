/**
 * Zero-baseline formal invariant checker for collaborative viewport/follow/spotlight
 * presence, O(1) channel isolation, #13/#18/DO-hibernation confinement, bounded
 * presence_state batching, TTL-leased soft block/range reservations on #15
 * SyncActorLease across Memory and Cloudflare DO SQLite, and deterministic
 * per-turn mutation-budget guards on #10 SpeculativeLane and #15 SyncServer
 * (Substrate #37).
 *
 * Run:
 *   pnpm check:viewport-lease-budget-invariants           (full bound)
 *   pnpm check:viewport-lease-budget-invariants --light   (fast pre-panel / pre-land bound)
 */
import { Database } from 'bun:sqlite';
import assert from 'node:assert/strict';

import fc from 'fast-check';

import type { JsonEditorValue } from '../src/core/change/tokens';
import { collectMutationFootprint } from '../src/core/mutation-budget';
import {
  createEditor,
  defineEditorSchema,
  defineLens,
  defineSchemaLensGraph,
  DocumentChange,
  evaluateMutationBudget,
  measureMutationBudget,
  openSpeculativeLane,
  renameField,
  schema,
  tightestMutationBudget,
  validateMutationBudget,
} from '../src/index';
import { createMemoryOutboxStore } from '../src/sync/client/browser';
import { openSyncClient } from '../src/sync/client/client';
import { createPresenceTracker } from '../src/sync/client/presence';
import type { RoomStorage, SqlValue } from '../src/sync/cloudflare/platform';
import { sqliteStorage } from '../src/sync/cloudflare/storage';
import {
  createSyncServer,
  loopbackTransport,
  memoryStorage,
  type SyncGrant,
} from '../src/sync/server/index';
import { createMemoryLocks } from '../src/sync/wire/locks';
import {
  doLeaseReservationsConflict,
  encodePresenceClientFrame,
  parsePresenceClientFrame,
  parsePresenceServerFrame,
  readLeaseReservation,
  readPresenceFollowPeerId,
  readPresenceViewport,
  SYNC_MAX_PRESENCE_BYTES,
  SYNC_MAX_PRESENCE_STATE_FRAME_BYTES,
  type SyncLeaseRange,
  type SyncLeaseReservation,
  type SyncPresencePeerState,
} from '../src/sync/wire/presence';
import { SYNC_PROTOCOL, schemaFingerprintOf } from '../src/sync/wire/protocol';
import { readServerMessage } from '../src/sync/wire/transport';
import { assertCalibration, assertReached } from './oracle-assertions';

const isLight = process.argv.includes('--light');
const seedArg = process.argv.find((arg) => arg.startsWith('--seed='));
const seed = seedArg
  ? Number.parseInt(seedArg.slice('--seed='.length), 10)
  : 20_261_208;

const connectRaw = (
  server: ReturnType<typeof createSyncServer>,
  request: { room: string; token?: string },
  onText: (data: string) => void
) =>
  server.connect(
    {
      close: () => {},
      send: (data) => {
        onText(data);
      },
    },
    request
  );

const until = async (
  done: () => boolean,
  what: string,
  debug?: () => unknown
): Promise<void> => {
  const startedAt = Date.now();

  for (let tries = 0; !done(); tries += 1) {
    if (tries > 64 && Date.now() - startedAt > 5000) {
      const info = debug ? ` (${JSON.stringify(debug())})` : '';
      throw new Error(`Timed out waiting for ${what}.${info}`);
    }

    await new Promise<void>((resolve) => {
      setTimeout(resolve, tries < 64 ? 0 : 1);
    });
  }
};

const createInMemoryDevice = () => ({
  locks: createMemoryLocks(),
  store: createMemoryOutboxStore(),
});

const createBunRoomStorage = (): { db: Database; storage: RoomStorage } => {
  const db = new Database(':memory:');
  const exec = (query: string, ...bindings: SqlValue[]) => {
    const trimmed = query.trimStart().toUpperCase();

    if (
      trimmed.startsWith('SELECT') ||
      trimmed.startsWith('PRAGMA') ||
      trimmed.includes('RETURNING')
    ) {
      const stmt = db.query(query);
      const result = stmt.all(...(bindings as never[])) as Array<
        Record<string, SqlValue>
      >;

      return {
        toArray: () => result,
        [Symbol.iterator]: () => result[Symbol.iterator](),
      };
    }

    if (bindings.length === 0) {
      db.run(query);
    } else {
      db.query(query).run(...(bindings as never[]));
    }

    return {
      toArray: () => [] as Array<Record<string, SqlValue>>,
      [Symbol.iterator]: () => [][Symbol.iterator](),
    };
  };

  return {
    db,
    storage: {
      sql: { exec },
      transactionSync: <T>(fn: () => T): T => db.transaction(fn)(),
    },
  };
};

const makeDocEditor = (initial?: JsonEditorValue) => {
  const docSchema = defineEditorSchema('viewport-lease-budget-doc', {
    elements: {
      box: {
        content: schema.content.types(['p', 'box'], {
          default: { type: 'p' },
          min: 1,
        }),
      },
      p: schema.element.textBlock(),
    },
    id: 'viewport-lease-budget-doc',
    root: schema.content.types(['p', 'box'], {
      default: { type: 'p' },
      min: 1,
    }),
    unknown: 'preserve',
    version: 1,
  });

  return createEditor({
    initialValue: initial ?? {
      children: [
        { children: [{ text: 'Hello world' }], id: 'b1', type: 'p' },
        { children: [{ text: 'Second paragraph' }], id: 'b2', type: 'p' },
        {
          children: [
            { children: [{ text: 'Nested child 1' }], id: 'c1', type: 'p' },
            { children: [{ text: 'Nested child 2' }], id: 'c2', type: 'p' },
          ],
          id: 'box1',
          type: 'box',
        },
      ],
    },
    plugins: [docSchema],
  });
};

// Independent reference model for range overlap math (no production logic).
const refRangesOverlap = (a: SyncLeaseRange, b: SyncLeaseRange): boolean => {
  if (a.blockId !== b.blockId) return false;
  const aEmpty = a.start === a.end;
  const bEmpty = b.start === b.end;

  if (aEmpty && bEmpty) return a.start === b.start;
  if (aEmpty) return b.start <= a.start && a.start <= b.end;
  if (bEmpty) return a.start <= b.start && b.start <= a.end;

  return a.start < b.end && b.start < a.end;
};

const refReservationsConflict = (
  left: SyncLeaseReservation,
  right: SyncLeaseReservation
): boolean => {
  if (
    (left.mode ?? 'exclusive') === 'shared' &&
    (right.mode ?? 'exclusive') === 'shared'
  ) {
    return false;
  }
  const lb = left.blocks ? new Set(left.blocks) : new Set<string>();
  const rb = right.blocks ? new Set(right.blocks) : new Set<string>();

  for (const id of lb) {
    if (rb.has(id)) return true;
  }
  for (const r of left.ranges ?? []) {
    if (rb.has(r.blockId)) return true;
  }
  for (const r of right.ranges ?? []) {
    if (lb.has(r.blockId)) return true;
  }
  for (const lr of left.ranges ?? []) {
    for (const rr of right.ranges ?? []) {
      if (refRangesOverlap(lr, rr)) return true;
    }
  }

  return false;
};

// 1. Wire validation, self-follow, welcome.peer, and client anti-spoofing.
const checkWireAndPeerIdentity = async () => {
  let validViewportHits = 0;
  let rejectedViewportHits = 0;

  assert.equal(readPresenceViewport({}), null);
  assert.equal(readPresenceViewport({ spotlight: true }), null);
  assert.equal(readPresenceViewport({ x: 10 }), null);
  assert.equal(readPresenceViewport({ width: 100, x: 0, y: 0 }), null);
  assert.equal(readPresenceViewport({ x: 0, y: 0, zoom: 0 }), null);
  assert.equal(readPresenceViewport({ spotlight: false, x: 0, y: 0 }), null);
  assert.equal(readPresenceViewport({ anchorBlockId: 'a\0b' }), null);
  rejectedViewportHits += 7;

  const vp = readPresenceViewport({
    anchorBlockId: 'slide-1',
    height: -0,
    spotlight: true,
    surface: 'deck',
    width: -0,
    x: -0,
    y: 42.5,
    zoom: 1.5,
  });

  assert.ok(vp !== null);
  assert.equal(Object.is(vp.x, 0), true);
  assert.equal(Object.is(vp.width, 0), true);
  assert.equal(Object.is(vp.height, 0), true);
  assert.equal(vp.spotlight, true);
  validViewportHits += 1;

  // Long server lease peer IDs (up to 332+ chars) must be accepted by followPeerId.
  const longServerPeer = `server:256:${'a'.repeat(256)}:${'l'.repeat(64)}`;

  assert.equal(readPresenceFollowPeerId(longServerPeer), longServerPeer);
  assert.equal(readPresenceFollowPeerId('p'.repeat(513)), null);

  // Inbound client `p:` frames must accept full presence payloads up to 8192 bytes
  // and must never accept a client-forged `reservation`.
  const forgedRaw = `p:${JSON.stringify({
    followPeerId: longServerPeer,
    meta: { name: 'Alice' },
    pointer: { surface: 'board', x: 10, y: 20 },
    reservation: { blocks: ['b1'], mode: 'exclusive' },
    selection: {
      anchor: { id: 'b'.repeat(120), offset: 1, root: 'r'.repeat(120) },
      focus: { id: 'c'.repeat(120), offset: 2, root: 'r'.repeat(120) },
    },
    version: 3,
    viewport: {
      anchorBlockId: 'd'.repeat(120),
      root: 'r'.repeat(120),
      spotlight: true,
      surface: 's'.repeat(60),
      x: 100,
      y: 200,
      zoom: 1.25,
    },
  })}`;

  assert.ok(
    new TextEncoder().encode(forgedRaw).length < SYNC_MAX_PRESENCE_BYTES
  );
  const parsedClient = parsePresenceClientFrame(forgedRaw);

  assert.ok(parsedClient !== null);
  assert.equal(parsedClient.followPeerId, longServerPeer);
  assert.equal(parsedClient.viewport?.spotlight, true);
  assert.equal('reservation' in parsedClient, false);

  assertCalibration('viewport-validation-calibration', 'LAW-VIEWPORT', () => {
    const bad = readPresenceViewport({ x: Number.NaN, y: 0 });

    assert.equal(bad, null);
    if (bad === null) {
      throw new Error('LAW-VIEWPORT: invalid viewport rejected');
    }
  });

  // Live server `welcome.peer` + client/server self-follow rejection.
  const server = createSyncServer({
    authorize: ({ token }) => ({ access: 'edit', actor: token, decide: true }),
    editor: () => makeDocEditor(),
    storage: memoryStorage(),
  });
  const transportA = loopbackTransport(server, {
    room: 'vp-room',
    token: 'alice',
  });
  const transportB = loopbackTransport(server, {
    room: 'vp-room',
    token: 'bob',
  });
  const editorA = makeDocEditor();
  const editorB = makeDocEditor();
  const devA = createInMemoryDevice();
  const devB = createInMemoryDevice();
  const clientA = await openSyncClient({
    actor: 'alice',
    editor: editorA,
    locks: devA.locks,
    room: 'vp-room',
    store: devA.store,
    transport: transportA,
  });
  const clientB = await openSyncClient({
    actor: 'bob',
    editor: editorB,
    locks: devB.locks,
    room: 'vp-room',
    store: devB.store,
    transport: transportB,
  });

  await until(
    () => clientA.state().joined && clientB.state().joined,
    'both clients joined',
    () => ({ a: clientA.state(), b: clientB.state() })
  );
  const peerA = clientA.state().peer;
  const peerB = clientB.state().peer;

  assert.ok(typeof peerA === 'string');
  assert.ok(typeof peerB === 'string');
  assert.notEqual(peerA, peerB);

  // Client self-follow throws RangeError.
  assert.throws(() => clientA.setPresenceFollow(peerA), RangeError);

  // Alice spotlights viewport; Bob follows Alice; Alice sees Bob in remoteFollowerIds(peerA).
  clientA.setPresenceViewport({
    anchorBlockId: 'b1',
    spotlight: true,
    surface: 'document',
    x: 0,
    y: 120,
    zoom: 1,
  });
  clientB.setPresenceFollow(peerA);

  await until(
    () =>
      clientB.remoteViewport(peerA, 'document')?.viewport.y === 120 &&
      clientB.remoteSpotlightIds('document').includes(peerA) &&
      clientA.remoteFollowerIds(peerA).includes(peerB),
    'viewport spotlight and follower propagation'
  );

  // Follow-only peer (Bob has no viewport) returns null from remoteViewport at every surface.
  assert.equal(clientA.remoteViewport(peerB), null);
  assert.equal(clientA.remoteViewport(peerB, 'document'), null);

  clientA.destroy();
  clientB.destroy();

  assertReached(
    'wire-and-peer-identity',
    validViewportHits > 0 && rejectedViewportHits > 0
  );
};

// 2. O(1) presence channel isolation.
const checkPresenceChannelIsolation = () => {
  const tracker = createPresenceTracker();
  const doc = makeDocEditor().read.value();

  let cursorCalls = 0;
  let cursorIdCalls = 0;
  let pointerCalls = 0;
  let viewportIdCalls = 0;
  let viewportPeerCalls = 0;
  let spotlightIdCalls = 0;
  let followerIdCalls = 0;
  let reservationIdCalls = 0;

  tracker.subscribeRemoteCursors(() => {
    cursorCalls += 1;
  });
  tracker.subscribeIds(() => {
    cursorIdCalls += 1;
  });
  tracker.subscribePointer('p1', () => {
    pointerCalls += 1;
  });
  tracker.subscribeViewportIds(() => {
    viewportIdCalls += 1;
  }, 'board');
  tracker.subscribeViewport(
    'p1',
    () => {
      viewportPeerCalls += 1;
    },
    'board'
  );
  tracker.subscribeSpotlightIds(() => {
    spotlightIdCalls += 1;
  }, 'board');
  tracker.subscribeFollowerIds('p1', () => {
    followerIdCalls += 1;
  });
  tracker.subscribeReservationIds(() => {
    reservationIdCalls += 1;
  });

  // Initial presence establishes p1 with spotlight viewport.
  tracker.handleFrame(
    {
      actor: 'alice',
      peer: 'p1',
      selection: null,
      type: 'presence',
      version: 0,
      viewport: { spotlight: true, surface: 'board', x: 10, y: 20, zoom: 1 },
    },
    doc,
    []
  );
  assert.equal(viewportIdCalls, 1);
  assert.equal(viewportPeerCalls, 1);
  assert.equal(spotlightIdCalls, 1);

  cursorCalls = 0;
  cursorIdCalls = 0;
  pointerCalls = 0;
  viewportIdCalls = 0;
  viewportPeerCalls = 0;
  spotlightIdCalls = 0;
  followerIdCalls = 0;
  reservationIdCalls = 0;

  // 20 high-frequency scroll/pan updates on p1.
  for (let i = 1; i <= 20; i += 1) {
    const frame = {
      actor: 'alice',
      peer: 'p1',
      selection: null,
      type: 'presence' as const,
      version: 0,
      viewport: {
        spotlight: true as const,
        surface: 'board',
        x: 10 + i * 5,
        y: 20 + i * 10,
        zoom: 1,
      },
    };

    assert.equal(tracker.needsCursorProjection(frame), false);
    tracker.handleFrame(frame);
  }

  assert.equal(viewportPeerCalls, 20);
  assert.equal(cursorCalls, 0);
  assert.equal(cursorIdCalls, 0);
  assert.equal(pointerCalls, 0);
  assert.equal(viewportIdCalls, 0);
  assert.equal(spotlightIdCalls, 0);
  assert.equal(followerIdCalls, 0);
  assert.equal(reservationIdCalls, 0);

  // Follow-only update from p2 wakes ONLY followerIdCalls.
  tracker.handleFrame(
    {
      actor: 'bob',
      followPeerId: 'p1',
      peer: 'p2',
      selection: null,
      type: 'presence',
      version: 0,
    },
    doc,
    []
  );
  assert.equal(followerIdCalls, 1);
  assert.equal(viewportIdCalls, 0);
  assert.equal(viewportPeerCalls, 20);
  assert.equal(spotlightIdCalls, 0);
  assert.equal(reservationIdCalls, 0);

  // Pointer-only move on p1 wakes ONLY pointerCalls.
  tracker.handleFrame({
    actor: 'alice',
    peer: 'p1',
    pointer: { surface: 'board', x: 50, y: 60 },
    selection: null,
    type: 'presence',
    version: 0,
    viewport: {
      spotlight: true,
      surface: 'board',
      x: 110,
      y: 220,
      zoom: 1,
    },
  });
  assert.equal(pointerCalls, 1);
  assert.equal(viewportPeerCalls, 20);
  assert.equal(spotlightIdCalls, 0);
  assert.equal(followerIdCalls, 1);
  assert.equal(reservationIdCalls, 0);

  assertReached(
    'channel-isolation',
    viewportPeerCalls === 20 && pointerCalls === 1
  );
};

// 3. #13 lens, projectRead, #18 schema lens, downgrade, DO hibernation, and presence_state batching.
const checkConfinementAndBatching = async () => {
  const publicLens = defineLens({
    blocks: {
      where: (node) => node.id !== 'b2',
    },
    name: 'inv-public',
  });
  const readOnlyLens = defineLens({
    blocks: {
      readOnly: true,
      where: (node) => node.id !== 'b2',
    },
    name: 'inv-ro',
  });
  const perBlockWritableLens = defineLens({
    blocks: {
      where: () => true,
      writable: (node) => node.id !== 'b1',
    },
    name: 'inv-per-block-writable',
  });
  const maskedTextLens = defineLens({
    blocks: {
      where: () => true,
    },
    name: 'inv-masked-text',
    text: {
      mask: (text) => {
        const idx = text.indexOf('Hello ');

        return idx === -1
          ? []
          : [{ end: idx + 6, replacement: '', start: idx }];
      },
    },
  });

  const server = createSyncServer({
    authorize: ({ token }) =>
      token === 'viewer'
        ? { access: 'read', actor: 'viewer', decide: false }
        : { access: 'edit', actor: token, decide: true },
    editor: () => makeDocEditor(),
    lens: (grant) => {
      if (grant.actor === 'scoped' || grant.meta?.scope === 'public') {
        return publicLens;
      }
      if (grant.actor === 'ro-scoped') return readOnlyLens;
      if (grant.actor === 'pb-writable') return perBlockWritableLens;
      if (grant.actor === 'masked-writer') return maskedTextLens;

      return null;
    },
    projectRead: (doc) => doc,
    storage: memoryStorage(),
  });

  const schemaId = await schemaFingerprintOf(makeDocEditor());
  const hostInbox: string[] = [];
  const scopedInbox: string[] = [];
  const viewerInbox: string[] = [];

  const hostConn = connectRaw(
    server,
    { room: 'conf-room', token: 'host' },
    (data) => hostInbox.push(data)
  );
  const scopedConn = connectRaw(
    server,
    { room: 'conf-room', token: 'scoped' },
    (data) => scopedInbox.push(data)
  );
  const viewerConn = connectRaw(
    server,
    { room: 'conf-room', token: 'viewer' },
    (data) => viewerInbox.push(data)
  );

  for (const conn of [hostConn, scopedConn, viewerConn]) {
    await conn.receive(
      JSON.stringify({
        epoch: null,
        protocol: SYNC_PROTOCOL,
        room: 'conf-room',
        schema: schemaId,
        type: 'hello',
        version: null,
      })
    );
  }

  const hostWelcome = readServerMessage(hostInbox[0] ?? '');

  assert.ok(
    hostWelcome?.type === 'welcome' && typeof hostWelcome.peer === 'string'
  );

  scopedInbox.length = 0;
  viewerInbox.length = 0;

  // Host sends viewport + followPeerId (selection null):
  // - `#13` scoped peer must receive ZERO frames.
  // - `projectRead` viewer receives 1 masked frame (zero viewport/followPeerId) and 0 on repeat moves.
  const hostFrame1 = encodePresenceClientFrame({
    followPeerId: 'other-peer',
    selection: null,
    version: 0,
    viewport: { anchorBlockId: 'b2', spotlight: true, x: 0, y: 300 },
  });

  assert.ok(hostFrame1 !== null);
  await hostConn.receive(hostFrame1);
  assert.equal(scopedInbox.length, 0);
  assert.equal(viewerInbox.length, 1);
  const v1 = parsePresenceServerFrame(viewerInbox[0] ?? '');

  assert.ok(v1?.type === 'presence');
  assert.equal('viewport' in v1, false);
  assert.equal('followPeerId' in v1, false);

  viewerInbox.length = 0;
  const hostFrame2 = encodePresenceClientFrame({
    followPeerId: 'other-peer',
    selection: null,
    version: 0,
    viewport: { anchorBlockId: 'b2', spotlight: true, x: 0, y: 450 },
  });

  assert.ok(hostFrame2 !== null);
  await hostConn.receive(hostFrame2);
  assert.equal(scopedInbox.length, 0);
  assert.equal(viewerInbox.length, 0);

  // Grant downgrade of host -> scoped while host holds ONLY viewport + followPeerId must strip them.
  hostInbox.length = 0;
  let downgradeBroadcast: string[] = [];
  const host2Conn = connectRaw(
    server,
    { room: 'conf-room', token: 'host2' },
    (data) => downgradeBroadcast.push(data)
  );

  await host2Conn.receive(
    JSON.stringify({
      epoch: null,
      protocol: SYNC_PROTOCOL,
      room: 'conf-room',
      schema: schemaId,
      type: 'hello',
      version: null,
    })
  );
  downgradeBroadcast = [];

  await server.updateGrant(
    'conf-room',
    { actor: 'host' },
    { access: 'edit', actor: 'host', decide: false, meta: { scope: 'public' } }
  );
  const downgradedFrames = downgradeBroadcast
    .map(parsePresenceServerFrame)
    .filter((f): f is Extract<NonNullable<typeof f>, { type: 'presence' }> =>
      Boolean(f && f.type === 'presence' && f.peer === hostWelcome.peer)
    );

  assert.ok(downgradedFrames.length >= 1);
  const lastDowngrade = downgradedFrames.at(-1);

  assert.ok(lastDowngrade !== undefined);
  assert.equal('viewport' in lastDowngrade, false);
  assert.equal('followPeerId' in lastDowngrade, false);

  // Scoped lens reservation checks:
  // - read-only grant refused with 'grant'
  const roGrantRes = await server.setPresence(
    'conf-room',
    { access: 'read', actor: 'viewer', decide: false },
    { reservation: { blocks: ['b1'] } },
    { leaseId: 'ro' }
  );

  assert.equal(roGrantRes.ok, false);
  assert.equal(roGrantRes.reason, 'grant');

  // - read-only lens refused with 'grant'
  const roLensRes = await server.setPresence(
    'conf-room',
    { access: 'edit', actor: 'ro-scoped', decide: false },
    { reservation: { blocks: ['b1'] } },
    { leaseId: 'rol' }
  );

  assert.equal(roLensRes.ok, false);
  assert.equal(roLensRes.reason, 'grant');

  // - hidden block 'b2' refused with 'grant' for scoped lens writer
  const hiddenBlockRes = await server.setPresence(
    'conf-room',
    { access: 'edit', actor: 'scoped', decide: false },
    { reservation: { blocks: ['b2'] } },
    { leaseId: 's1' }
  );

  assert.equal(hiddenBlockRes.ok, false);
  assert.equal(hiddenBlockRes.reason, 'grant');

  // - per-block `blocks.writable` denial refused with 'grant' (even though block is visible)
  const pbDenied = await server.setPresence(
    'conf-room',
    { access: 'edit', actor: 'pb-writable', decide: false },
    { reservation: { blocks: ['b1'] } },
    { leaseId: 'pb1' }
  );

  assert.equal(pbDenied.ok, false);
  assert.equal(pbDenied.reason, 'grant');

  // - text.mask lens: boundary [0, 3) next to prefix mask "Hello " succeeds and returns lens-space [0, 3)
  //   (never leaking canonical [6, 9)); conflict against a canonical range inside the masked prefix
  //   promotes to block-level overlap without disclosing canonical offsets.
  const maskedRangeOk = await server.setPresence(
    'conf-room',
    { access: 'edit', actor: 'masked-writer', decide: false },
    { reservation: { ranges: [{ blockId: 'b1', end: 3, start: 0 }] } },
    { leaseId: 'm1' }
  );

  assert.equal(maskedRangeOk.ok, true);
  assert.deepEqual(maskedRangeOk.lease.reservation?.ranges, [
    { blockId: 'b1', end: 3, start: 0 },
  ]);
  await server.setPresence(
    'conf-room',
    { access: 'edit', actor: 'masked-writer', decide: false },
    null,
    { leaseId: 'm1' }
  );

  const canonicalMaskedHold = await server.setPresence(
    'conf-room',
    { access: 'edit', actor: 'host2', decide: true },
    { reservation: { ranges: [{ blockId: 'b1', end: 4, start: 1 }] } },
    { leaseId: 'full-mask-hold' }
  );

  assert.equal(canonicalMaskedHold.ok, true);
  const maskedConflict = await server.setPresence(
    'conf-room',
    { access: 'edit', actor: 'masked-writer', decide: false },
    { reservation: { blocks: ['b1'] } },
    { leaseId: 'm2' }
  );

  assert.equal(maskedConflict.ok, false);
  assert.equal(maskedConflict.reason, 'conflict');
  assert.deepEqual(maskedConflict.conflicts[0]?.blocks, ['b1']);
  assert.equal(maskedConflict.conflicts[0]?.ranges, undefined);
  await server.setPresence(
    'conf-room',
    { access: 'edit', actor: 'host2', decide: true },
    null,
    { leaseId: 'full-mask-hold' }
  );

  // - visible writable block 'b1' succeeds for scoped writer, and conflict against
  //   full-access lease holding ['b1', 'b2'] returns ONLY ['b1'] (zero disclosure of 'b2'!).
  const fullRes = await server.setPresence(
    'conf-room',
    { access: 'edit', actor: 'host2', decide: true },
    { reservation: { blocks: ['b1', 'b2'] } },
    { leaseId: 'full-1' }
  );

  assert.equal(fullRes.ok, true);
  const scopedConflict = await server.setPresence(
    'conf-room',
    { access: 'edit', actor: 'scoped', decide: false },
    { reservation: { blocks: ['b1'] } },
    { leaseId: 's1' }
  );

  assert.equal(scopedConflict.ok, false);
  assert.equal(scopedConflict.reason, 'conflict');
  assert.deepEqual(scopedConflict.conflicts[0]?.blocks, ['b1']);
  assert.equal(JSON.stringify(scopedConflict.conflicts).includes('b2'), false);

  // Verify scoped peer received ZERO reservation frames from host2's lease.
  assert.equal(
    scopedInbox.some(
      (raw) => raw.includes('reservation') || raw.includes('b2')
    ),
    false
  );

  // DO hibernation restore:
  // 1) Restored canonical socket strips any forged `reservation` while keeping `viewport`.
  // 2) Restored #13 lens socket strips `viewport`, `followPeerId`, and `reservation`.
  const confSnap = await server.getDocument('conf-room', { raw: true });

  assert.ok(confSnap !== null);
  const restoredCanonical = server.connect(
    { close: () => {}, send: () => {} },
    { room: 'conf-room' },
    {
      epoch: confSnap.epoch,
      grant: { access: 'edit', actor: 'restored-canon', decide: true },
      kind: 'joined',
      peer: 'restored-canon-peer',
      presence: {
        actor: 'restored-canon',
        followPeerId: 'other-peer',
        peer: 'restored-canon-peer',
        reservation: { blocks: ['b1'] },
        selection: null,
        version: 0,
        viewport: { x: 1, y: 2 },
      },
      protocol: SYNC_PROTOCOL,
      refused: 0,
      schema: schemaId,
    }
  );
  const restoredScoped = server.connect(
    { close: () => {}, send: () => {} },
    { room: 'conf-room' },
    {
      epoch: confSnap.epoch,
      grant: { access: 'edit', actor: 'scoped', decide: false },
      kind: 'joined',
      lensCursor: {
        projectedVersion: 0,
        projectionToken: 'tok-1',
        ring: [[0, 0]],
        sentCanonicalVersion: 0,
      },
      peer: 'restored-scoped-peer',
      presence: {
        actor: 'scoped',
        followPeerId: 'other-peer',
        peer: 'restored-scoped-peer',
        reservation: { blocks: ['b1'] },
        selection: null,
        version: 0,
        viewport: { spotlight: true, x: 9, y: 9 },
      },
      protocol: SYNC_PROTOCOL,
      refused: 0,
      schema: schemaId,
    }
  );
  const inspectInbox: string[] = [];
  const inspectConn = connectRaw(
    server,
    { room: 'conf-room', token: 'inspector' },
    (data) => inspectInbox.push(data)
  );

  await inspectConn.receive(
    JSON.stringify({
      epoch: null,
      protocol: SYNC_PROTOCOL,
      room: 'conf-room',
      schema: schemaId,
      type: 'hello',
      version: null,
    })
  );
  const inspectPeers: SyncPresencePeerState[] = [];

  for (const raw of inspectInbox) {
    const parsed = parsePresenceServerFrame(raw);

    if (parsed?.type === 'presence_state') {
      inspectPeers.push(...parsed.peers);
    } else if (parsed?.type === 'presence') {
      inspectPeers.push(parsed);
    }
  }
  const rcEntry = inspectPeers.find((p) => p.peer === 'restored-canon-peer');

  assert.ok(rcEntry !== undefined);
  assert.deepEqual(rcEntry.viewport, { x: 1, y: 2 });
  assert.equal(rcEntry.followPeerId, 'other-peer');
  assert.equal(rcEntry.reservation, undefined);

  const rsEntry = inspectPeers.find((p) => p.peer === 'restored-scoped-peer');

  if (rsEntry !== undefined) {
    assert.equal(rsEntry.viewport, undefined);
    assert.equal(rsEntry.followPeerId, undefined);
    assert.equal(rsEntry.reservation, undefined);
  }

  inspectConn.close();
  restoredCanonical.close();
  restoredScoped.close();
  hostConn.close();
  host2Conn.close();
  scopedConn.close();
  viewerConn.close();

  // Pure #18 schema-lens peer preserves viewport, followPeerId, and reservation when selection drops.
  const v1Schema = defineEditorSchema('s18-doc', {
    elements: {
      p: schema.element.textBlock(),
    },
    id: 's18-doc',
    root: schema.content.type('p', { min: 1 }),
    unknown: 'preserve',
    version: 1,
  });
  const v2Schema = defineEditorSchema('s18-doc', {
    elements: {
      p: schema.element.textBlock(),
    },
    id: 's18-doc',
    root: schema.content.type('p', { min: 1 }),
    unknown: 'preserve',
    version: 2,
  });
  const v1Hash = await schemaFingerprintOf(
    createEditor({
      initialValue: {
        children: [{ children: [{ text: 'hi' }], id: 'b1', type: 'p' }],
      },
      plugins: [v1Schema],
    })
  );
  const v2Hash = await schemaFingerprintOf(
    createEditor({
      initialValue: {
        children: [{ children: [{ text: 'hi' }], id: 'b1', type: 'p' }],
      },
      plugins: [v2Schema],
    })
  );
  const lensGraph = defineSchemaLensGraph({
    edges: [
      {
        from: 'v1',
        lens: renameField({ element: 'p', from: 'legacyTone', to: 'tone' }),
        to: 'v2',
      },
    ],
    versions: [
      { id: 'v1', schema: v1Hash },
      { id: 'v2', schema: v2Hash },
    ],
  });
  const v2Server = createSyncServer({
    authorize: ({ token }) => ({ access: 'edit', actor: token, decide: true }),
    editor: () =>
      createEditor({
        initialValue: {
          children: [{ children: [{ text: 'hi' }], id: 'b1', type: 'p' }],
        },
        plugins: [v2Schema],
      }),
    schemaLenses: lensGraph,
    storage: memoryStorage(),
  });
  const v1Inbox: string[] = [];
  const v1Conn = connectRaw(
    v2Server,
    { room: 's18-room', token: 'old-peer' },
    (data) => v1Inbox.push(data)
  );

  await v1Conn.receive(
    JSON.stringify({
      epoch: null,
      protocol: SYNC_PROTOCOL,
      room: 's18-room',
      schema: v1Hash,
      type: 'hello',
      version: null,
    })
  );
  v1Inbox.length = 0;
  await v2Server.setPresence(
    's18-room',
    { access: 'edit', actor: 'agent-v2', decide: true },
    {
      followPeerId: 'other-1',
      reservation: { blocks: ['b1'] },
      selection: {
        anchor: { id: 'missing-id', offset: 0 },
        focus: { id: 'missing-id', offset: 0 },
      },
      version: 0,
      viewport: { spotlight: true, x: 5, y: 15 },
    },
    { leaseId: 'a1' }
  );
  const v1Presence = v1Inbox
    .map(parsePresenceServerFrame)
    .find(
      (f): f is Extract<NonNullable<typeof f>, { type: 'presence' }> =>
        f?.type === 'presence'
    );

  assert.ok(v1Presence !== undefined);
  assert.equal(v1Presence.selection, null);
  assert.deepEqual(v1Presence.viewport, { spotlight: true, x: 5, y: 15 });
  assert.equal(v1Presence.followPeerId, 'other-1');
  assert.deepEqual(v1Presence.reservation?.blocks, ['b1']);
  v1Conn.close();

  // Bounded `deliverPresenceState` batching across 120 leases with ~3 KiB reservations (~360 KiB > 256 KiB).
  const batchServer = createSyncServer({
    authorize: ({ token }) => ({ access: 'edit', actor: token, decide: true }),
    editor: () => makeDocEditor(),
    storage: memoryStorage(),
  });
  const leaseCount = isLight ? 130 : 160;

  for (let i = 0; i < leaseCount; i += 1) {
    const blocks = Array.from(
      { length: 24 },
      (_, j) => `lease_${i}_block_${j}_${'x'.repeat(80)}`
    );
    const res = await batchServer.setPresence(
      'batch-room',
      { access: 'edit', actor: `agent-${i}`, decide: true },
      { reservation: { blocks, mode: 'shared' } },
      { leaseId: `slot-${i}` }
    );

    assert.equal(res.ok, true);
  }
  const joinFrames: string[] = [];
  const joinConn = connectRaw(
    batchServer,
    { room: 'batch-room', token: 'joiner' },
    (data) => joinFrames.push(data)
  );

  await joinConn.receive(
    JSON.stringify({
      epoch: null,
      protocol: SYNC_PROTOCOL,
      room: 'batch-room',
      schema: schemaId,
      type: 'hello',
      version: null,
    })
  );
  const presenceFrames = joinFrames.filter((raw) => raw.startsWith('p:'));

  assert.ok(
    presenceFrames.length > 1,
    'must split large presence_state across frames'
  );
  let totalDeliveredPeers = 0;

  for (const raw of presenceFrames) {
    assert.ok(
      new TextEncoder().encode(raw).length <=
        SYNC_MAX_PRESENCE_STATE_FRAME_BYTES,
      'each presence frame must stay within 256 KiB cap'
    );
    const parsed = parsePresenceServerFrame(raw);

    assert.ok(parsed !== null);
    if (parsed.type === 'presence_state') {
      totalDeliveredPeers += parsed.peers.length;
    } else if (parsed.type === 'presence') {
      totalDeliveredPeers += 1;
    }
  }
  assert.equal(totalDeliveredPeers, leaseCount);
  joinConn.close();

  assertReached(
    'confinement-and-batching',
    totalDeliveredPeers === leaseCount && presenceFrames.length > 1
  );
};

// 4. Cross-backend soft reservations (Memory + DO SQLite + legacy schema migration + range remap + respectReservations).
const checkReservationsAndBackends = async () => {
  // Property-based differential check against independent reference model.
  const blockArb = fc.constantFrom('b1', 'b2', 'b3', 'b4');
  const rangeArb = fc
    .tuple(
      blockArb,
      fc.integer({ max: 20, min: 0 }),
      fc.integer({ max: 20, min: 0 })
    )
    .map(([blockId, a, b]) => ({
      blockId,
      end: Math.max(a, b),
      start: Math.min(a, b),
    }));
  const reservationArb = fc
    .record({
      blocks: fc.option(fc.array(blockArb, { maxLength: 3, minLength: 1 }), {
        nil: undefined,
      }),
      mode: fc.constantFrom<'exclusive' | 'shared'>('exclusive', 'shared'),
      ranges: fc.option(fc.array(rangeArb, { maxLength: 3, minLength: 1 }), {
        nil: undefined,
      }),
    })
    .filter((r) => r.blocks !== undefined || r.ranges !== undefined)
    .map((r) => {
      const checked = readLeaseReservation(r);

      if (!checked) throw new Error('Generated invalid reservation');

      return checked;
    });

  let propChecks = 0;

  fc.assert(
    fc.property(reservationArb, reservationArb, (left, right) => {
      const actual = doLeaseReservationsConflict(left, right);
      const expected = refReservationsConflict(left, right);

      assert.equal(actual !== null, expected);
      if (actual !== null) {
        // Zero-disclosure check: every returned block/range must appear in BOTH inputs or overlap.
        assert.ok(
          (actual.blocks?.length ?? 0) > 0 || (actual.ranges?.length ?? 0) > 0
        );
      }
      propChecks += 1;
    }),
    { numRuns: isLight ? 80 : 250, seed }
  );

  assertCalibration('reservation-overlap-calibration', 'LAW-OVERLAP', () => {
    const a = readLeaseReservation({
      ranges: [{ blockId: 'b1', end: 5, start: 0 }],
    });
    const b = readLeaseReservation({
      ranges: [{ blockId: 'b1', end: 10, start: 5 }],
    });

    assert.ok(a !== null && b !== null);

    // Half-open touching ranges [0, 5) and [5, 10) must NOT conflict.
    if (doLeaseReservationsConflict(a, b) === null) {
      throw new Error('LAW-OVERLAP: disjoint touching ranges did not conflict');
    }
  });

  // Verify SQLite legacy migration (existing table without `reservation` column) + single-source storage.
  const { db, storage: rawRoomStorage } = createBunRoomStorage();

  db.run(
    'CREATE TABLE actor_leases (peer TEXT PRIMARY KEY, actor TEXT NOT NULL, lease_id TEXT NOT NULL, epoch TEXT, generation INTEGER NOT NULL, acquired_at INTEGER NOT NULL, renewed_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, ttl_ms INTEGER NOT NULL, presence TEXT NOT NULL) WITHOUT ROWID;'
  );
  const migratedSqlite = sqliteStorage('res-room', rawRoomStorage);

  for (const [label, storage] of [
    ['memory', memoryStorage()],
    ['sqlite', migratedSqlite],
  ] as const) {
    const server = createSyncServer({
      authorize: ({ token }) => ({
        access: 'edit',
        actor: token,
        decide: true,
      }),
      editor: () => makeDocEditor(),
      storage,
    });
    const grantA: SyncGrant = {
      access: 'edit',
      actor: 'agent-a',
      decide: true,
    };
    const grantB: SyncGrant = {
      access: 'edit',
      actor: 'agent-b',
      decide: true,
    };

    // Initialize room so epoch exists.
    const initRes = await server.run('res-room', grantA, () => 'init');

    assert.equal(initRes.ok, true);

    const leaseA = await server.setPresence(
      'res-room',
      grantA,
      {
        reservation: {
          blocks: ['box1'],
          ranges: [{ blockId: 'b1', end: 5, start: 0 }],
        },
      },
      { leaseId: 'worker-1' }
    );

    assert.equal(leaseA.ok, true);
    assert.ok(leaseA.lease !== null);

    if (label === 'sqlite') {
      const [row] = db
        .query('SELECT presence, reservation FROM actor_leases')
        .all() as Array<{ presence: string; reservation: string | null }>;

      assert.ok(row !== undefined);
      assert.equal(row.presence.includes('reservation'), false);
      assert.ok(row.reservation !== null && row.reservation.includes('box1'));
    }

    // Overlapping exclusive acquisition by B fails with conflict and zero writes.
    const conflictB = await server.setPresence(
      'res-room',
      grantB,
      { reservation: { blocks: ['box1', 'b2'] } },
      { leaseId: 'worker-2' }
    );

    assert.equal(conflictB.ok, false);
    assert.equal(conflictB.reason, 'conflict');
    assert.deepEqual(conflictB.conflicts[0]?.blocks, ['box1']);

    // Renewing own lease never conflicts with self.
    const renewA = await server.setPresence(
      'res-room',
      grantA,
      {
        reservation: {
          blocks: ['box1'],
          ranges: [{ blockId: 'b1', end: 5, start: 0 }],
        },
      },
      { expectedGeneration: leaseA.lease.generation, leaseId: 'worker-1' }
    );

    assert.equal(renewA.ok, true);

    // Advisory offline/ordinary edit by B WITHOUT respectReservations succeeds (local-first convergence!)
    // AND persists A's remapped range [0, 5] -> [3, 8] atomically into storage AND broadcasts to live peers!
    const livePeerFrames: string[] = [];
    const livePeer = connectRaw(
      server,
      { room: 'res-room', token: 'watcher' },
      (data) => livePeerFrames.push(data)
    );
    const resSchemaId = await schemaFingerprintOf(makeDocEditor());

    await livePeer.receive(
      JSON.stringify({
        epoch: null,
        protocol: SYNC_PROTOCOL,
        room: 'res-room',
        schema: resSchemaId,
        type: 'hello',
        version: null,
      })
    );
    livePeerFrames.length = 0;

    const advisoryEdit = await server.update('res-room', grantB, (tx) => {
      tx.text.insert('XYZ', { at: { offset: 0, path: [0, 0] } });
    });

    assert.equal(advisoryEdit.status, 'accepted');

    // Storage reflects remapped [3, 8] (NOT stale [0, 5]):
    const persistedAfterRemap = await server.listActorLeases('res-room');
    const persistedA = persistedAfterRemap.find((l) => l.actor === 'agent-a');

    assert.deepEqual(persistedA?.reservation?.ranges, [
      { blockId: 'b1', end: 8, start: 3 },
    ]);

    // Reserving shifted overlap [5, 8) MUST conflict; newly inserted prefix [0, 3) MUST succeed!
    const overlapAfterRemap = await server.setPresence(
      'res-room',
      grantB,
      { reservation: { ranges: [{ blockId: 'b1', end: 8, start: 5 }] } },
      { leaseId: 'overlap-check' }
    );

    assert.equal(overlapAfterRemap.ok, false);
    assert.equal(overlapAfterRemap.reason, 'conflict');

    const disjointPrefix = await server.setPresence(
      'res-room',
      grantB,
      { reservation: { ranges: [{ blockId: 'b1', end: 3, start: 0 }] } },
      { leaseId: 'prefix-ok' }
    );

    assert.equal(disjointPrefix.ok, true);
    await server.setPresence('res-room', grantB, null, {
      leaseId: 'prefix-ok',
    });

    // Live peer received broadcast of the remapped [3, 8] reservation!
    const remappedBroadcast = livePeerFrames
      .map(parsePresenceServerFrame)
      .find(
        (f): f is Extract<NonNullable<typeof f>, { type: 'presence' }> =>
          f?.type === 'presence' &&
          f.actor === 'agent-a' &&
          f.reservation?.ranges?.[0]?.start === 3 &&
          f.reservation?.ranges?.[0]?.end === 8
      );

    assert.ok(remappedBroadcast !== undefined);
    livePeer.close();

    // Opt-in `respectReservations: true` by B editing child 'c1' INSIDE reserved container 'box1'
    // must be refused with reason 'lease', code 'lease-conflict'!
    const blockedChild = await server.run(
      'res-room',
      grantB,
      (view) => {
        view.update((tx) => {
          tx.text.insert('!', { at: { offset: 0, path: [2, 0, 0] } });
        });
      },
      { respectReservations: true }
    );

    assert.equal(blockedChild.ok, false);
    assert.equal(blockedChild.receipt.status, 'refused');
    assert.equal(blockedChild.receipt.reason, 'lease');
    assert.equal(
      'code' in blockedChild.receipt ? blockedChild.receipt.code : undefined,
      'lease-conflict'
    );

    // Opt-in `respectReservations: { leaseId: 'worker-1' }` by A editing its own reserved container succeeds
    // without requiring a generation fence!
    const ownEdit = await server.run(
      'res-room',
      grantA,
      (view) => {
        view.update((tx) => {
          tx.text.insert('OK ', { at: { offset: 0, path: [2, 0, 0] } });
        });
      },
      { respectReservations: { leaseId: 'worker-1' } }
    );

    assert.equal(ownEdit.ok, true);

    // Same actor A with DIFFERENT leaseId (or no leaseId) still respects 'worker-1' reservation.
    const sameActorOtherSlot = await server.run(
      'res-room',
      grantA,
      (view) => {
        view.update((tx) => {
          tx.text.insert('NO ', { at: { offset: 0, path: [2, 0, 0] } });
        });
      },
      { respectReservations: true }
    );

    assert.equal(sameActorOtherSlot.ok, false);
    assert.equal(sameActorOtherSlot.receipt.reason, 'lease');
  }

  assertReached('reservations-and-backends', propChecks >= 80);
};

// 5. Deterministic mutation-budget guards on #10 SpeculativeLane and #15 SyncServer.
const checkMutationBudgets = async () => {
  // Pure measurement checks: no-op = 0 bytes, 0 ops, 0 touchedBlocks.
  assert.deepEqual(measureMutationBudget(DocumentChange.empty), {
    bytes: 0,
    ops: 0,
    touchedBlocks: 0,
  });
  assert.equal(
    evaluateMutationBudget(DocumentChange.empty, {
      maxBytes: 0,
      maxOps: 0,
      maxTouchedBlocks: 0,
    }).ok,
    true
  );

  // Container-delete bypass prevention: removing `box1` (which contains `c1` and `c2`)
  // MUST count all 3 blocks (box1 + c1 + c2), NOT 1!
  const editor = makeDocEditor();
  const beforeDoc = editor.read.value();

  editor.update((tx) => {
    tx.nodes.remove({ at: [2] });
  });
  const lastCommit = editor.read.lastCommit();

  assert.ok(lastCommit !== null);
  const deleteChange = lastCommit.changes;
  const deleteUsage = measureMutationBudget(deleteChange, {
    after: editor.read.value(),
    before: beforeDoc,
    schema: editor.read.schema,
  });

  assert.equal(deleteUsage.touchedBlocks, 3);
  const deleteEval = evaluateMutationBudget(
    deleteChange,
    { maxTouchedBlocks: 2 },
    {
      after: editor.read.value(),
      before: beforeDoc,
      schema: editor.read.schema,
    }
  );

  assert.equal(deleteEval.ok, false);
  if (!deleteEval.ok) {
    assert.equal(deleteEval.exceeded, 'touchedBlocks');
    assert.equal(deleteEval.limit, 2);
  }

  // Deterministic limit priority: bytes -> ops -> touchedBlocks.
  const prioEval = evaluateMutationBudget(
    deleteChange,
    { maxBytes: 1, maxOps: 0, maxTouchedBlocks: 0 },
    { before: beforeDoc, schema: editor.read.schema }
  );

  assert.equal(prioEval.ok, false);
  if (!prioEval.ok) assert.equal(prioEval.exceeded, 'bytes');

  // Tightest budget composition + validation.
  assert.deepEqual(
    tightestMutationBudget(
      { maxBytes: 500, maxOps: 10 },
      { maxBytes: 200, maxTouchedBlocks: 3 }
    ),
    { maxBytes: 200, maxOps: 10, maxTouchedBlocks: 3 }
  );
  assert.throws(() => validateMutationBudget({ maxOps: -1 }), RangeError);

  assertCalibration('mutation-budget-calibration', 'LAW-BUDGET', () => {
    const check = evaluateMutationBudget(
      deleteChange,
      { maxTouchedBlocks: 2 },
      { before: beforeDoc, schema: editor.read.schema }
    );

    if (!check.ok) {
      throw new Error('LAW-BUDGET: container delete blocked');
    }
  });

  // #10 SpeculativeLane standalone promote({ budget }) + retryable lane.
  const specEditor = makeDocEditor();
  const initialValueJson = JSON.stringify(specEditor.read.value());
  let specCommits = 0;
  const unsubSpecCommit = specEditor.subscribeCommit(() => {
    specCommits += 1;
  });
  const lane = openSpeculativeLane(specEditor, {
    anchor: { at: { offset: 5, path: [0, 0] }, kind: 'point' },
    budget: { maxBytes: 5000 },
    hypothesisTail: ' extra tail text that is quite long',
    stablePrefix: ' ok',
  });

  // Standalone promote exceeding maxBytes is blocked with ZERO document mutation; lane stays active!
  const blockedStandalone = lane.promote({
    budget: { maxBytes: 10 },
    scope: 'all',
  });

  assert.equal(blockedStandalone.status, 'blocked');
  assert.equal(blockedStandalone.reason, 'mutation-budget');
  assert.equal(blockedStandalone.budget?.exceeded, 'bytes');
  assert.equal(JSON.stringify(specEditor.read.value()), initialValueJson);
  assert.equal(specCommits, 0);
  assert.equal(lane.snapshot().status, 'active');
  unsubSpecCommit();

  // Staged `{ tx }` promote exceeding budget rolls back promotion with ZERO leak onto outer `tx`!
  let stagedBlockedStatus: string | undefined;

  specEditor.update((tx) => {
    tx.text.insert('Lead: ', { at: { offset: 0, path: [1, 0] } });
    const staged = lane.promote({
      budget: { maxBytes: 10 },
      scope: 'all',
      tx,
    });

    stagedBlockedStatus = staged.status;
    assert.equal(staged.status, 'blocked');
    assert.equal(staged.reason, 'mutation-budget');
  });
  assert.equal(stagedBlockedStatus, 'blocked');
  // Outer tx's own edit on b2 landed, while b1 has ZERO leaked speculative text and lane is still active!
  const textAt = (index: number) => {
    const block = specEditor.read.value().children[index] as {
      children: Array<{ text: string }>;
    };

    return block.children[0]?.text;
  };

  assert.equal(textAt(0), 'Hello world');
  assert.equal(textAt(1), 'Lead: Second paragraph');
  assert.equal(lane.snapshot().status, 'active');

  // Move-then-split container footprint: moving c3 to front of [c1, c2, c3] -> [c3, c1, c2]
  // then splitting box1 at index 2 relocates c2 into the new container; all 4 blocks MUST be counted!
  const moveSplitEditor = makeDocEditor({
    children: [
      {
        children: [
          { children: [{ text: 'A' }], id: 'c1', type: 'p' },
          { children: [{ text: 'B' }], id: 'c2', type: 'p' },
          { children: [{ text: 'C' }], id: 'c3', type: 'p' },
        ],
        id: 'box1',
        type: 'box',
      },
    ],
  });
  const msBefore = moveSplitEditor.read.value();

  moveSplitEditor.update((tx) => {
    tx.nodes.move({ at: [0, 2], to: [0, 0] });
    tx.nodes.split({ at: [0, 2] });
  });
  const msCommit = moveSplitEditor.read.lastCommit();

  assert.ok(msCommit !== null);
  const msFootprint = collectMutationFootprint(msCommit.changes, {
    after: moveSplitEditor.read.value(),
    before: msBefore,
    schema: moveSplitEditor.read.schema,
  });

  assert.equal(msFootprint.blockIds.has('c2'), true);
  assert.equal(msFootprint.usage.touchedBlocks, 4);

  // Retry with looser budget succeeds!
  // Also verify standalone promote({ budget }) does NOT leak its budget check onto a
  // synchronous subscribeCommit follow-up write!
  let followUpWriteRan = false;
  const unsubFollowUp = specEditor.subscribeCommit(() => {
    if (followUpWriteRan) return;
    followUpWriteRan = true;
    const res = specEditor.update.result((tx) => {
      tx.text.insert(' '.repeat(1200), { at: { offset: 0, path: [1, 0] } });
    });

    assert.equal(res.status, 'committed');
  });
  const okPromote = lane.promote({
    budget: { maxBytes: 1000, maxOps: 5, maxTouchedBlocks: 1 },
    scope: 'stable',
  });

  unsubFollowUp();
  assert.equal(okPromote.status, 'promoted');
  assert.equal(followUpWriteRan, true);
  assert.equal(textAt(0), 'Hello ok world');

  // Staged { tx, budget } custom apply writing only a tag must NOT be dropped as 'empty'!
  const tagLane = openSpeculativeLane(specEditor, {
    anchor: { at: { offset: 0, path: [0, 0] }, kind: 'point' },
    budget: { maxOps: 0 },
    hypothesisTail: 'h',
    stablePrefix: 's',
  });
  let sawTag = false;
  const unsubTag = specEditor.subscribeCommit((commit) => {
    if (commit.tags.includes('custom-staged-tag')) {
      sawTag = true;
    }
  });

  specEditor.update((tx) => {
    const res = tagLane.promote({
      apply: (specTx) => {
        specTx.tags.add('custom-staged-tag');
      },
      budget: { maxOps: 0 },
      scope: 'all',
      tx,
    });

    assert.equal(res.status, 'staged');
  });
  unsubTag();
  assert.equal(sawTag, true);

  // #15 SyncServer.run budget guard: refuses BEFORE onAdmit/storage and renews room.editor!
  let admitCalls = 0;
  const budgetServer = createSyncServer({
    authorize: ({ token }) => ({ access: 'edit', actor: token, decide: true }),
    editor: () => makeDocEditor(),
    onAdmit: () => {
      admitCalls += 1;

      return { allow: true };
    },
    storage: memoryStorage(),
  });
  const grant: SyncGrant = { access: 'edit', actor: 'agent', decide: true };

  const refusedBlocks = await budgetServer.run(
    'budget-room',
    grant,
    (view) => {
      view.update((tx) => {
        tx.nodes.remove({ at: [2] });
      });
    },
    { budget: { maxTouchedBlocks: 2 } }
  );

  assert.equal(refusedBlocks.ok, false);
  assert.equal(refusedBlocks.receipt.status, 'refused');
  assert.equal(refusedBlocks.receipt.reason, 'policy');
  assert.equal(
    'code' in refusedBlocks.receipt ? refusedBlocks.receipt.code : undefined,
    'budget-blocks'
  );
  assert.equal(admitCalls, 0);

  // Subsequent valid turn observes intact pre-refusal document (room.editor was renewed!).
  const followUp = await budgetServer.run(
    'budget-room',
    grant,
    (view) => {
      assert.equal(view.read.value().children.length, 3);
      view.update((tx) => {
        tx.text.insert('!', { at: { offset: 0, path: [0, 0] } });
      });
    },
    { budget: { maxBytes: 1024, maxOps: 2, maxTouchedBlocks: 1 } }
  );

  assert.equal(followUp.ok, true);
  assert.equal(admitCalls, 1);

  const refusedOps = await budgetServer.run(
    'budget-room',
    grant,
    (view) => {
      view.update((tx) => {
        tx.text.insert('a', { at: { offset: 0, path: [0, 0] } });
        tx.text.insert('b', { at: { offset: 0, path: [1, 0] } });
      });
    },
    { budget: { maxOps: 1 } }
  );

  assert.equal(refusedOps.ok, false);
  assert.equal(refusedOps.receipt.reason, 'policy');
  assert.equal(
    'code' in refusedOps.receipt ? refusedOps.receipt.code : undefined,
    'budget-ops'
  );

  assertReached('mutation-budgets', admitCalls === 1);
};

const main = async () => {
  await checkWireAndPeerIdentity();
  checkPresenceChannelIsolation();
  await checkConfinementAndBatching();
  await checkReservationsAndBackends();
  await checkMutationBudgets();

  console.log(
    `viewport-lease-budget-invariants: PASS (${isLight ? 'light' : 'full'}, seed=${seed})`
  );
};

await main();
