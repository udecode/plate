/**
 * Zero-baseline formal invariant checker for spatial pointer presence, O(1)
 * pointer subscription isolation, #13/#18/hibernation confinement, #15 durable
 * lease pointers, and lifted + prefix-delegated 50+ multi-agent attribution
 * (Substrate #19).
 *
 * Run:
 *   pnpm check:spatial-pointer-agent-scale-invariants           (full bound)
 *   pnpm check:spatial-pointer-agent-scale-invariants --light   (fast pre-panel / pre-land bound)
 */
import { Database } from 'bun:sqlite';
import assert from 'node:assert/strict';

import fc from 'fast-check';

import { syncDecisionOf } from '../src/authored/facts/grant';
import {
  commitAuthoredActors,
  verdictBatchOf,
  writesAuthored,
} from '../src/authored/facts/replay';
import { authored } from '../src/authored/index';
import type { JsonEditorValue } from '../src/core/change/tokens';
import { createAuthoredEditorView } from '../src/editor-runtime-view';
import {
  createEditor,
  defineEditorSchema,
  defineLens,
  defineSchemaLensGraph,
  renameField,
  schema,
} from '../src/index';
import { createMemoryOutboxStore } from '../src/sync/client/browser';
import { openSyncClient } from '../src/sync/client/client';
import { createPresenceTracker } from '../src/sync/client/presence';
import { type Dial, socketTransport } from '../src/sync/client/transport';
import type { RoomStorage, SqlValue } from '../src/sync/cloudflare/platform';
import { sqliteStorage } from '../src/sync/cloudflare/storage';
import { delegatedAccessOf, readSyncGrant } from '../src/sync/server/grant';
import {
  SYNC_MAX_DELEGATED_ACTORS,
  SYNC_MAX_GRANT_BYTES,
  SYNC_MAX_GRANT_META_BYTES,
  SYNC_MAX_PRESENCE_SURFACE_LENGTH,
  type SyncDelegatedActor,
  type SyncGrant,
  createSyncServer,
  memoryStorage,
} from '../src/sync/server/index';
import { connectLoopback } from '../src/sync/server/loopback';
import { createMemoryLocks } from '../src/sync/wire/locks';
import {
  SYNC_PRESENCE_PREFIX,
  type SyncPresencePeerState,
  encodePresenceClientFrame,
  encodePresenceServerFrame,
  parsePresenceClientFrame,
  parsePresenceServerFrame,
  readPresencePeerState,
  readPresencePointer,
} from '../src/sync/wire/presence';
import { SYNC_PROTOCOL, schemaFingerprintOf } from '../src/sync/wire/protocol';
import { readServerMessage } from '../src/sync/wire/transport';
import { assertCalibration, assertReached } from './oracle-assertions';

const until = async (done: () => boolean, what: string): Promise<void> => {
  const startedAt = Date.now();

  for (let tries = 0; !done(); tries += 1) {
    if (tries > 64 && Date.now() - startedAt > 10_000) {
      throw new Error(`Timed out waiting for ${what}.`);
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

const isLight = process.argv.includes('--light');
const seedArg = process.argv.find((arg) => arg.startsWith('--seed='));
const seed = seedArg
  ? Number.parseInt(seedArg.slice('--seed='.length), 10)
  : 20_261_206;

const makePlainEditor = (
  children: JsonEditorValue['children'] = [
    { children: [{ text: 'hello' }], id: 'p1', type: 'paragraph' },
    {
      children: [{ text: 'secret' }],
      id: 'p2',
      secret: true,
      type: 'paragraph',
    },
  ]
) =>
  createEditor({
    initialValue: { children } as never,
  });

const makeAuthoredEditor = (authorId: string) =>
  createEditor({
    initialValue: {
      children: [{ children: [{ text: 'root' }], id: 'p1', type: 'paragraph' }],
    },
    plugins: [
      authored({
        authorId,
      }),
    ],
  });

// 1. Pointer wire codec, normalization, and aggregate snapshot bounds
const checkPointerWireAndNormalization = () => {
  // Normalization: -0 -> 0 and { surface: undefined, x, y } omits surface.
  const negZero = readPresencePointer({ surface: undefined, x: -0, y: -0 });

  assert.ok(negZero !== null);
  assert.ok(Object.is(negZero.x, 0));
  assert.ok(Object.is(negZero.y, 0));
  assert.equal('surface' in negZero, false);

  // Reject malformed inputs fail-closed.
  const sym = Symbol('k');
  const badPointers: unknown[] = [
    null,
    undefined,
    42,
    [],
    { x: Number.NaN, y: 1 },
    { x: Number.POSITIVE_INFINITY, y: 1 },
    { x: 1, y: Number.NEGATIVE_INFINITY },
    { x: '1', y: 2 },
    { surface: '', x: 1, y: 2 },
    { surface: 'a'.repeat(SYNC_MAX_PRESENCE_SURFACE_LENGTH + 1), x: 1, y: 2 },
    { surface: 'bad\0surf', x: 1, y: 2 },
    { surface: 'bad\uD800surf', x: 1, y: 2 },
    { extra: 1, x: 1, y: 2 },
    { [sym]: 1, x: 1, y: 2 },
  ];

  for (const bad of badPointers) {
    assert.equal(readPresencePointer(bad), null);
    assert.equal(
      readPresencePeerState({
        actor: 'a',
        peer: 'p1',
        pointer: bad === undefined ? { x: Number.NaN, y: 0 } : bad,
        selection: null,
        version: 0,
      }),
      null
    );
  }

  // Property check: finite coords + valid surfaces round-trip cleanly.
  fc.assert(
    fc.property(
      fc.double({ noDefaultInfinity: true, noNaN: true }),
      fc.double({ noDefaultInfinity: true, noNaN: true }),
      fc.option(
        fc
          .string({ maxLength: SYNC_MAX_PRESENCE_SURFACE_LENGTH, minLength: 1 })
          .filter((s) => !s.includes('\0') && !/[\uD800-\uDFFF]/.test(s)),
        { nil: undefined }
      ),
      (x, y, surface) => {
        const ptr = readPresencePointer(
          surface === undefined ? { x, y } : { surface, x, y }
        );

        assert.ok(ptr !== null);
        const encoded = encodePresenceClientFrame({
          pointer: ptr,
          selection: null,
          version: 3,
        });

        assert.ok(encoded !== null);
        const parsed = parsePresenceClientFrame(encoded);

        assert.deepEqual(parsed, {
          pointer: ptr,
          selection: null,
          version: 3,
        });
      }
    ),
    { numRuns: isLight ? 40 : 120, seed }
  );

  // Aggregate presence_state for 60 peers (> 6 KiB) parses cleanly without 4 KiB truncation.
  const peers: SyncPresencePeerState[] = Array.from({ length: 60 }, (_, i) => ({
    actor: `agent:${i}`,
    meta: { status: 'active' },
    peer: `peer-${i}`,
    pointer: { surface: 'board', x: i * 10, y: i * 5 },
    selection: null,
    version: 1,
  }));
  const rawState = encodePresenceServerFrame({ peers, type: 'presence_state' });

  assert.ok(new TextEncoder().encode(rawState).length > 6000);
  const parsedState = parsePresenceServerFrame(rawState);

  assert.ok(parsedState?.type === 'presence_state');
  assert.equal(parsedState.peers.length, 60);
  assert.deepEqual(parsedState.peers[59]?.pointer, {
    surface: 'board',
    x: 590,
    y: 295,
  });
};

// 2. O(1) pointer subscription isolation & snapshot referential stability
const checkPointerSubscriptionAndO1Work = () => {
  const tracker = createPresenceTracker();
  const baseDoc: JsonEditorValue = {
    children: [
      { children: [{ text: 'hello world' }], id: 'p1', type: 'paragraph' },
    ],
  };

  let docChildrenReads = 0;
  const countedDoc: JsonEditorValue = {
    get children() {
      docChildrenReads += 1;

      return baseDoc.children;
    },
  };

  const surfaces = ['board', 'document', 'minimap'] as const;

  // Seed 50 peers with both text selections and spatial pointers across 3 surfaces.
  const initialPeers: SyncPresencePeerState[] = Array.from(
    { length: 50 },
    (_, i) => ({
      actor: `actor-${i}`,
      peer: `peer-${i}`,
      pointer: { surface: surfaces[i % 3], x: i, y: i * 2 },
      selection: {
        anchor: { id: 'p1', offset: 0 },
        focus: { id: 'p1', offset: 3 },
      },
      version: 1,
    })
  );

  tracker.handleFrame(
    { peers: initialPeers, type: 'presence_state' },
    baseDoc,
    []
  );

  // Snapshot referential stability before moves.
  const boardIdsBefore = tracker.remotePointerIds('board');
  const allIdsBefore = tracker.remotePointerIds();
  const docIdsBefore = tracker.remotePointerIds('document');

  assert.equal(tracker.remotePointerIds('board'), boardIdsBefore);
  assert.equal(tracker.remotePointerIds(), allIdsBefore);
  assert.equal(allIdsBefore.length, 50);

  let anyCursorCalls = 0;
  let selectionCalls = 0;
  let boardIdCalls = 0;
  let docIdCalls = 0;
  let allIdCalls = 0;
  let peer0BoardCalls = 0;
  let peer0DocCalls = 0;
  let peer1BoardCalls = 0;

  tracker.subscribeRemoteCursors(() => {
    anyCursorCalls += 1;
  });
  tracker.subscribeSelection('peer-0', () => {
    selectionCalls += 1;
  });
  tracker.subscribePointerIds(() => {
    boardIdCalls += 1;
  }, 'board');
  tracker.subscribePointerIds(() => {
    docIdCalls += 1;
  }, 'document');
  tracker.subscribePointerIds(() => {
    allIdCalls += 1;
  });
  tracker.subscribePointer(
    'peer-0',
    () => {
      peer0BoardCalls += 1;
    },
    'board'
  );
  tracker.subscribePointer(
    'peer-0',
    () => {
      peer0DocCalls += 1;
    },
    'document'
  );
  tracker.subscribePointer(
    'peer-1',
    () => {
      peer1BoardCalls += 1;
    },
    'board'
  );

  // Move peer-0 (on 'board') 20 times with unchanged selection: must do 0 doc reads and O(1) peer-0 board notifications.
  docChildrenReads = 0;
  for (let step = 1; step <= 20; step += 1) {
    tracker.handleFrame(
      {
        actor: 'actor-0',
        peer: 'peer-0',
        pointer: { surface: 'board', x: step * 5, y: step * 3 },
        selection: {
          anchor: { id: 'p1', offset: 0 },
          focus: { id: 'p1', offset: 3 },
        },
        type: 'presence',
        version: 1,
      },
      countedDoc,
      []
    );
  }

  assert.equal(
    docChildrenReads,
    0,
    'pointer-only moves must run 0 selection decodes'
  );
  assert.equal(
    anyCursorCalls,
    0,
    'pointer-only moves must emit 0 cursor notifications'
  );
  assert.equal(
    selectionCalls,
    0,
    'pointer-only moves must emit 0 selection geometry notifications'
  );
  assert.equal(
    boardIdCalls,
    0,
    'in-surface moves must emit 0 ID list notifications'
  );
  assert.equal(
    docIdCalls,
    0,
    'in-surface moves must emit 0 cross-surface notifications'
  );
  assert.equal(allIdCalls, 0);
  assert.equal(peer0BoardCalls, 20);
  assert.equal(peer0DocCalls, 0);
  assert.equal(peer1BoardCalls, 0);
  assert.equal(tracker.remotePointerIds('board'), boardIdsBefore);

  // Surface switch: peer-0 moves from 'board' to 'document'.
  tracker.handleFrame(
    {
      actor: 'actor-0',
      peer: 'peer-0',
      pointer: { surface: 'document', x: 10, y: 20 },
      selection: {
        anchor: { id: 'p1', offset: 0 },
        focus: { id: 'p1', offset: 3 },
      },
      type: 'presence',
      version: 1,
    },
    countedDoc,
    []
  );

  assert.equal(boardIdCalls, 1);
  assert.equal(docIdCalls, 1);
  assert.equal(
    allIdCalls,
    0,
    'global pointer peer set unchanged on surface switch'
  );
  assert.equal(peer0BoardCalls, 21);
  assert.equal(peer0DocCalls, 1);
  assert.equal(tracker.remotePointer('peer-0', 'board'), null);
  assert.deepEqual(tracker.remotePointer('peer-0', 'document')?.pointer, {
    surface: 'document',
    x: 10,
    y: 20,
  });
  assert.notEqual(tracker.remotePointerIds('board'), boardIdsBefore);
  assert.notEqual(tracker.remotePointerIds('document'), docIdsBefore);

  // Empty-surface cache pruning when a transient surface empties out.
  tracker.handleFrame(
    {
      actor: 'actor-temp',
      peer: 'peer-temp',
      pointer: { surface: 'ephemeral-surface', x: 1, y: 2 },
      selection: null,
      type: 'presence',
      version: 1,
    },
    baseDoc,
    []
  );
  assert.deepEqual(tracker.remotePointerIds('ephemeral-surface'), [
    'peer-temp',
  ]);
  tracker.handleFrame(
    { peer: 'peer-temp', type: 'presence_leave' },
    baseDoc,
    []
  );
  assert.deepEqual(tracker.remotePointerIds('ephemeral-surface'), []);

  // Lagging-version mergeIncomingPeer preserves incoming.pointer.
  tracker.recordSnapshot(10, baseDoc, []);
  tracker.handleFrame(
    {
      actor: 'actor-0',
      peer: 'peer-0',
      pointer: { surface: 'document', x: 99, y: 88 },
      selection: {
        anchor: { id: 'p1', offset: 0 },
        focus: { id: 'p1', offset: 3 },
      },
      type: 'presence',
      version: 1,
    },
    baseDoc,
    []
  );
  assert.deepEqual(tracker.remotePointer('peer-0', 'document')?.pointer, {
    surface: 'document',
    x: 99,
    y: 88,
  });

  // Work-count scaling law: a same-surface pointer move must perform 0 reads
  // of other peers' pointers whether the room has 50 peers or 500 peers.
  const measureOtherPeerReads = (peerCount: number): number => {
    const scaled = createPresenceTracker();
    let otherPeerSurfaceReads = 0;
    const peers: SyncPresencePeerState[] = Array.from(
      { length: peerCount },
      (_, i) => {
        const pointer = { x: i, y: i } as {
          surface: string;
          x: number;
          y: number;
        };

        Object.defineProperty(pointer, 'surface', {
          enumerable: true,
          get() {
            if (i > 0) otherPeerSurfaceReads += 1;

            return 'board';
          },
        });

        return {
          actor: `actor-${i}`,
          peer: `peer-${i}`,
          pointer,
          selection: null,
          version: 1,
        };
      }
    );

    scaled.handleFrame({ peers, type: 'presence_state' }, baseDoc, []);
    // Prime ID cache (as React's useSyncRemotePointerIds does on mount).
    const idsBefore = scaled.remotePointerIds('board');
    let peer0Notified = 0;
    const unsub = scaled.subscribePointer(
      'peer-0',
      () => {
        peer0Notified += 1;
      },
      'board'
    );

    otherPeerSurfaceReads = 0;
    try {
      scaled.handleFrame(
        {
          actor: 'actor-0',
          peer: 'peer-0',
          pointer: { surface: 'board', x: 777, y: 888 },
          selection: null,
          type: 'presence',
          version: 1,
        },
        baseDoc,
        []
      );
      const next = scaled.remotePointer('peer-0', 'board');
      const idsAfter = scaled.remotePointerIds('board');

      assert.equal(next?.pointer.x, 777);
      assert.equal(idsAfter, idsBefore);
      assert.equal(peer0Notified, 1);
    } finally {
      unsub();
    }

    return otherPeerSurfaceReads;
  };

  const readsAt50 = measureOtherPeerReads(50);
  const readsAt500 = measureOtherPeerReads(500);

  assert.equal(
    readsAt50,
    0,
    'same-surface move must touch 0 other peers at N=50'
  );
  assert.equal(
    readsAt500,
    0,
    'same-surface move must touch 0 other peers at N=500'
  );
};

// 3. #13 lens, projectRead, grant downgrade, DO restore/leave & #18 schema confinement
const checkConfinementAndHibernation = async () => {
  const secretLens = defineLens({
    blocks: {
      where: (node) => node.secret !== true,
    },
  });

  const grants = new Map<string, SyncGrant>([
    ['canonical', { access: 'edit', actor: 'alice', decide: true }],
    ['lens-peer', { access: 'edit', actor: 'bob', decide: false }],
    ['read-proj', { access: 'read', actor: 'viewer', decide: false }],
  ]);

  const storage = memoryStorage();
  const server = createSyncServer({
    authorize: ({ token }) => grants.get(token) ?? null,
    editor: makePlainEditor,
    lens: (grant) =>
      grant.actor === 'bob' ||
      (grant.meta as { scoped?: boolean } | undefined)?.scoped === true
        ? secretLens
        : null,
    projectRead: (doc) => ({
      ...doc,
      children: doc.children.filter(
        (n) => !('secret' in n && n.secret === true)
      ),
    }),
    storage,
  });

  const schemaHash = await schemaFingerprintOf(makePlainEditor());
  const receivedBy = new Map<string, string[]>();

  const attachPeer = async (token: string, room = 'r-confine') => {
    const frames: string[] = [];

    receivedBy.set(token, frames);
    const conn = server.connect(
      {
        close: () => {},
        send: (data) => frames.push(data),
      },
      { room, token }
    );

    await conn.receive(
      JSON.stringify({
        epoch: null,
        protocol: SYNC_PROTOCOL,
        room,
        schema: schemaHash,
        type: 'hello',
        version: 0,
      })
    );

    return { conn, frames };
  };

  const alice = await attachPeer('canonical');
  const bob = await attachPeer('lens-peer');
  const viewer = await attachPeer('read-proj');

  bob.frames.length = 0;
  viewer.frames.length = 0;

  // Alice sends 5 pointer-only moves on 'board'.
  for (let i = 1; i <= 5; i += 1) {
    const raw = encodePresenceClientFrame({
      pointer: { surface: 'board', x: i * 10, y: i * 20 },
      selection: null,
      version: 0,
    });

    assert.ok(raw !== null);
    await alice.conn.receive(raw);
  }

  // Lens peer Bob must receive ZERO frames for Alice's hidden pointer moves.
  assert.equal(
    bob.frames.filter((f) => f.startsWith(SYNC_PRESENCE_PREFIX)).length,
    0,
    'lens peer must receive 0 frames for pointer-only updates'
  );

  // projectRead Viewer must receive at most 1 masked frame (deduplicated) with zero pointer.
  const viewerPresence = viewer.frames
    .filter((f) => f.startsWith(SYNC_PRESENCE_PREFIX))
    .map((f) => parsePresenceServerFrame(f));

  assert.equal(
    viewerPresence.length,
    1,
    'projectRead must deduplicate repeated masked pointer moves'
  );
  assert.ok(viewerPresence[0]?.type === 'presence');
  assert.equal(viewerPresence[0].pointer, undefined);
  assert.equal(viewerPresence[0].selection, null);

  // Grant downgrade 1: Alice (holding pointer-only presence) is downgraded canonical -> lens.
  grants.set('observer', { access: 'edit', actor: 'charlie', decide: true });
  const charlie = await attachPeer('observer');

  alice.frames.length = 0;
  charlie.frames.length = 0;
  await server.updateGrant(
    'r-confine',
    { actor: 'alice' },
    { access: 'edit', actor: 'alice', decide: false, meta: { scoped: true } }
  );

  assert.ok(
    alice.frames.some(
      (f) =>
        !f.startsWith(SYNC_PRESENCE_PREFIX) &&
        (JSON.parse(f) as { projected?: boolean; type?: string }).type ===
          'grant' &&
        (JSON.parse(f) as { projected?: boolean }).projected === true
    ),
    'updateGrant must actually transition alice to projected lens grant'
  );
  const charlieAfterLensDowngrade = charlie.frames
    .filter((f) => f.startsWith(SYNC_PRESENCE_PREFIX))
    .map((f) => parsePresenceServerFrame(f));

  assert.ok(
    charlieAfterLensDowngrade.some(
      (f) =>
        f?.type === 'presence' && f.actor === 'alice' && f.pointer === undefined
    ),
    'canonical -> lens downgrade must broadcast stripped pointer to canonical peers'
  );

  // Grant downgrade 2: mapped-selection + pointer peer downgraded canonical -> lens keeps selection, strips pointer.
  grants.set('mapped-peer', { access: 'edit', actor: 'frank', decide: true });
  const frank = await attachPeer('mapped-peer');
  const frankRaw = encodePresenceClientFrame({
    pointer: { surface: 'board', x: 33, y: 44 },
    selection: {
      anchor: { id: 'p1', offset: 0 },
      focus: { id: 'p1', offset: 2 },
    },
    version: 0,
  });

  assert.ok(frankRaw !== null);
  await frank.conn.receive(frankRaw);
  frank.frames.length = 0;
  charlie.frames.length = 0;
  await server.updateGrant(
    'r-confine',
    { actor: 'frank' },
    { access: 'edit', actor: 'frank', decide: false, meta: { scoped: true } }
  );

  assert.ok(
    frank.frames.some(
      (f) =>
        !f.startsWith(SYNC_PRESENCE_PREFIX) &&
        (JSON.parse(f) as { projected?: boolean; type?: string }).type ===
          'grant' &&
        (JSON.parse(f) as { projected?: boolean }).projected === true
    ),
    'updateGrant must actually transition frank to projected lens grant'
  );
  const frankBroadcast = charlie.frames
    .filter((f) => f.startsWith(SYNC_PRESENCE_PREFIX))
    .map((f) => parsePresenceServerFrame(f))
    .find((f) => f?.type === 'presence' && f.actor === 'frank');

  assert.ok(frankBroadcast && frankBroadcast.type === 'presence');
  assert.equal(
    frankBroadcast.pointer,
    undefined,
    'mapped-selection lens downgrade must strip pointer'
  );
  assert.notEqual(
    frankBroadcast.selection,
    null,
    'mapped-selection lens downgrade keeps visible selection'
  );

  // Grant downgrade 3: canonical peer downgraded canonical -> projectRead strips pointer, selection, and meta.
  grants.set('downgrade-read', {
    access: 'edit',
    actor: 'grace',
    decide: true,
  });
  const grace = await attachPeer('downgrade-read');
  const graceRaw = encodePresenceClientFrame({
    meta: { status: 'here' },
    pointer: { surface: 'board', x: 11, y: 22 },
    selection: null,
    version: 0,
  });

  assert.ok(graceRaw !== null);
  await grace.conn.receive(graceRaw);
  grace.frames.length = 0;
  charlie.frames.length = 0;
  await server.updateGrant(
    'r-confine',
    { actor: 'grace' },
    { access: 'read', actor: 'grace', decide: false }
  );

  assert.ok(
    grace.frames.some(
      (f) =>
        !f.startsWith(SYNC_PRESENCE_PREFIX) &&
        (
          JSON.parse(f) as {
            access?: string;
            projected?: boolean;
            type?: string;
          }
        ).type === 'grant' &&
        (JSON.parse(f) as { access?: string }).access === 'read' &&
        (JSON.parse(f) as { projected?: boolean }).projected === true
    ),
    'updateGrant must actually transition grace to projectRead grant'
  );
  const graceBroadcast = charlie.frames
    .filter((f) => f.startsWith(SYNC_PRESENCE_PREFIX))
    .map((f) => parsePresenceServerFrame(f))
    .find((f) => f?.type === 'presence' && f.actor === 'grace');

  assert.ok(graceBroadcast && graceBroadcast.type === 'presence');
  assert.equal(graceBroadcast.pointer, undefined);
  assert.equal(graceBroadcast.meta, undefined);

  // Hibernation restore: restored lens peer strips persisted pointer (passed as 3rd arg to server.connect!).
  const docSnap = await server.getDocument('r-confine', { raw: true });

  assert.ok(docSnap !== null);
  const restoredFrames: string[] = [];
  const restoredLensConn = server.connect(
    {
      close: () => {},
      send: (data) => restoredFrames.push(data),
    },
    { room: 'r-confine' },
    {
      epoch: docSnap.epoch,
      grant: { access: 'edit', actor: 'bob', decide: false },
      kind: 'joined',
      lensCursor: {
        projectedVersion: 0,
        projectionToken: 'tok-1',
        ring: [[0, 0]],
        sentCanonicalVersion: 0,
      },
      peer: 'restored-lens',
      presence: {
        actor: 'bob',
        peer: 'restored-lens',
        pointer: { surface: 'board', x: 77, y: 88 },
        selection: null,
        version: 0,
      },
      protocol: SYNC_PROTOCOL,
      refused: 0,
      schema: schemaHash,
    }
  );

  // New canonical joiner verifies downgraded alice/frank/grace AND restored-lens all have pointer stripped.
  grants.set('late-join', { access: 'edit', actor: 'dana', decide: true });
  const dana = await attachPeer('late-join');
  const danaState = dana.frames
    .filter((f) => f.startsWith(SYNC_PRESENCE_PREFIX))
    .map((f) => parsePresenceServerFrame(f))
    .find((f) => f?.type === 'presence_state');

  assert.ok(danaState && danaState.type === 'presence_state');
  const danaPeers: readonly SyncPresencePeerState[] = danaState.peers;
  const restoredInState = danaPeers.find((p) => p.peer === 'restored-lens');

  assert.ok(
    restoredInState !== undefined,
    'restored lens peer must be live in presence_state'
  );
  assert.equal(
    restoredInState.pointer,
    undefined,
    'restored lens peer must have persisted pointer stripped'
  );
  for (const actorName of ['alice', 'frank', 'grace']) {
    const matchedPeer = danaPeers.find((entry) => entry.actor === actorName);

    assert.ok(
      matchedPeer !== undefined,
      `${actorName} must be present in presence_state`
    );
    assert.equal(
      matchedPeer.pointer,
      undefined,
      `${actorName} must have pointer stripped after downgrade`
    );
  }

  // Another canonical peer hovers with pointer-only and closes immediately: restored lens peer must NOT see presence_leave.
  grants.set('hover-only', { access: 'edit', actor: 'eve', decide: true });
  const eve = await attachPeer('hover-only');
  const eveRaw = encodePresenceClientFrame({
    pointer: { surface: 'board', x: 5, y: 6 },
    selection: null,
    version: 0,
  });

  assert.ok(eveRaw !== null);
  await eve.conn.receive(eveRaw);
  restoredFrames.length = 0;
  eve.conn.close();
  assert.equal(
    restoredFrames.filter((f) => f.startsWith(SYNC_PRESENCE_PREFIX)).length,
    0,
    'restored lens peer must not receive presence_leave for hidden pointer-only peer'
  );
  restoredLensConn.close();
  frank.conn.close();
  grace.conn.close();

  // Genuine cold-room confinement (slot.room === null, 0 storage.load calls!):
  // Seed room r-cold in shared storage first, then spin up a brand-new coldServer
  // whose slot starts completely unloaded (slot.room === null) with restored peers.
  await server.run(
    'r-cold',
    { access: 'edit', actor: 'owner', decide: true },
    () => {}
  );
  const coldRoomSnap = await server.getDocument('r-cold', { raw: true });

  assert.ok(coldRoomSnap !== null);
  const coldEpoch = coldRoomSnap.epoch;
  let coldLoads = 0;
  const coldStorage = {
    ...storage,
    load: async (...args: Parameters<typeof storage.load>) => {
      coldLoads += 1;

      return storage.load(...args);
    },
  };
  const coldServer = createSyncServer({
    authorize: ({ token }) => grants.get(token) ?? null,
    editor: makePlainEditor,
    lens: (grant) => (grant.actor === 'bob' ? secretLens : null),
    projectRead: (doc) => ({
      ...doc,
      children: doc.children.filter(
        (n) => !('secret' in n && n.secret === true)
      ),
    }),
    storage: coldStorage,
  });
  const coldViewerFrames: string[] = [];
  const coldViewerConn = coldServer.connect(
    {
      close: () => {},
      send: (data) => coldViewerFrames.push(data),
    },
    { room: 'r-cold' },
    {
      epoch: coldEpoch,
      grant: { access: 'read', actor: 'viewer', decide: false },
      kind: 'joined',
      peer: 'cold-viewer',
      presence: null,
      protocol: SYNC_PROTOCOL,
      refused: 0,
      schema: schemaHash,
    }
  );
  const coldLensFrames: string[] = [];
  const coldLensConn = coldServer.connect(
    {
      close: () => {},
      send: (data) => coldLensFrames.push(data),
    },
    { room: 'r-cold' },
    {
      epoch: coldEpoch,
      grant: { access: 'edit', actor: 'bob', decide: false },
      kind: 'joined',
      lensCursor: {
        projectedVersion: 0,
        projectionToken: 'tok-cold',
        ring: [[0, 0]],
        sentCanonicalVersion: 0,
      },
      peer: 'cold-lens',
      presence: null,
      protocol: SYNC_PROTOCOL,
      refused: 0,
      schema: schemaHash,
    }
  );
  const coldHiddenSender = coldServer.connect(
    { close: () => {}, send: () => {} },
    { room: 'r-cold' },
    {
      epoch: coldEpoch,
      grant: { access: 'edit', actor: 'alice', decide: true },
      kind: 'joined',
      peer: 'cold-alice',
      presence: {
        actor: 'alice',
        peer: 'cold-alice',
        selection: {
          anchor: { id: 'p2', offset: 0 },
          focus: { id: 'p2', offset: 1 },
        },
        version: 0,
      },
      protocol: SYNC_PROTOCOL,
      refused: 0,
      schema: schemaHash,
    }
  );

  await coldServer.setPresence(
    'r-cold',
    { access: 'edit', actor: 'agent:1', decide: false },
    { pointer: { surface: 'board', x: 42, y: 84 } }
  );
  assert.equal(coldLoads, 0, 'cold-room server.setPresence must not load room');
  const coldFrames = coldViewerFrames
    .filter((f) => f.startsWith(SYNC_PRESENCE_PREFIX))
    .map((f) => parsePresenceServerFrame(f));

  assert.equal(coldFrames.length, 1);
  assert.ok(coldFrames[0]?.type === 'presence');
  assert.equal(
    coldFrames[0].pointer,
    undefined,
    'cold-room projectRead peer must have pointer masked'
  );

  // Closing restored sender while room is cold must NOT leak unconfirmed leave to restored lens peer;
  // when a visible selection departs while cold and the room later loads, the queued leave resolves.
  const coldVisibleSender = coldServer.connect(
    { close: () => {}, send: () => {} },
    { room: 'r-cold' },
    {
      epoch: coldEpoch,
      grant: { access: 'edit', actor: 'visible-alice', decide: true },
      kind: 'joined',
      peer: 'cold-visible',
      presence: {
        actor: 'visible-alice',
        peer: 'cold-visible',
        selection: {
          anchor: { id: 'p1', offset: 0 },
          focus: { id: 'p1', offset: 1 },
        },
        version: 0,
      },
      protocol: SYNC_PROTOCOL,
      refused: 0,
      schema: schemaHash,
    }
  );

  coldLensFrames.length = 0;
  coldHiddenSender.close();
  coldVisibleSender.close();
  assert.equal(
    coldLensFrames.filter((f) => f.startsWith(SYNC_PRESENCE_PREFIX)).length,
    0,
    'cold restored lens peer must suppress unconfirmed presence_leave while cold'
  );
  // Wake room r-cold -> visible-alice leave resolves, hidden cold-alice stays suppressed!
  await coldServer.run(
    'r-cold',
    { access: 'edit', actor: 'owner', decide: true },
    () => {}
  );
  const resolvedColdLeaves = coldLensFrames
    .filter((f) => f.startsWith(SYNC_PRESENCE_PREFIX))
    .map((f) => parsePresenceServerFrame(f))
    .filter((f) => f?.type === 'presence_leave');

  assert.equal(resolvedColdLeaves.length, 1);
  assert.equal(resolvedColdLeaves[0]?.peer, 'cold-visible');
  coldViewerConn.close();
  coldLensConn.close();

  // #18 Pure schema-translated peer preserves pointer when selection element is absent, on BOTH join and live broadcast.
  const v1Schema = defineEditorSchema('schema-ptr-v', {
    elements: {
      paragraph: schema.element.textBlock(),
    },
    id: 'schema-ptr-v',
    root: schema.content.type('paragraph', { min: 1 }),
    unknown: 'preserve',
    version: 1,
  });
  const v2Schema = defineEditorSchema('schema-ptr-v', {
    elements: {
      paragraph: schema.element.textBlock(),
    },
    id: 'schema-ptr-v',
    root: schema.content.type('paragraph', { min: 1 }),
    unknown: 'preserve',
    version: 2,
  });
  const v1Hash = await schemaFingerprintOf(
    createEditor({
      initialValue: {
        children: [{ children: [{ text: 'v1' }], id: 'p1', type: 'paragraph' }],
      },
      plugins: [v1Schema],
    })
  );
  const v2Hash = await schemaFingerprintOf(
    createEditor({
      initialValue: {
        children: [{ children: [{ text: 'v2' }], id: 'p1', type: 'paragraph' }],
      },
      plugins: [v2Schema],
    })
  );
  const lensGraph = defineSchemaLensGraph({
    edges: [
      {
        from: 'v1',
        lens: renameField({
          element: 'paragraph',
          from: 'legacyLabel',
          to: 'label',
        }),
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
          children: [
            { children: [{ text: 'v2' }], id: 'p1', type: 'paragraph' },
          ],
        },
        plugins: [v2Schema],
      }),
    schemaLenses: lensGraph,
    storage: memoryStorage(),
  });

  const v2Inbox: string[] = [];
  const v2Peer = v2Server.connect(
    { close: () => {}, send: (d) => v2Inbox.push(d) },
    { room: 'r-schema', token: 'v2-user' }
  );

  await v2Peer.receive(
    JSON.stringify({
      epoch: null,
      protocol: SYNC_PROTOCOL,
      room: 'r-schema',
      schema: v2Hash,
      type: 'hello',
      version: 0,
    })
  );
  const v1Inbox: string[] = [];
  const v1Peer = v2Server.connect(
    { close: () => {}, send: (d) => v1Inbox.push(d) },
    { room: 'r-schema', token: 'v1-user' }
  );

  await v1Peer.receive(
    JSON.stringify({
      epoch: null,
      protocol: SYNC_PROTOCOL,
      room: 'r-schema',
      schema: v1Hash,
      type: 'hello',
      version: 0,
    })
  );
  v1Inbox.length = 0;

  // v2-user points on 'board' while holding a selection referencing a missing block id ('ghost-id').
  const v2PresenceRaw = encodePresenceClientFrame({
    meta: { note: 'hi' },
    pointer: { surface: 'board', x: 33, y: 44 },
    selection: {
      anchor: { id: 'ghost-id', offset: 0 },
      focus: { id: 'ghost-id', offset: 0 },
    },
    version: 0,
  });

  assert.ok(v2PresenceRaw !== null);
  await v2Peer.receive(v2PresenceRaw);

  const v1Live = v1Inbox
    .filter((f) => f.startsWith(SYNC_PRESENCE_PREFIX))
    .map((f) => parsePresenceServerFrame(f));

  assert.equal(v1Live.length, 1);
  assert.ok(v1Live[0]?.type === 'presence');
  assert.equal(
    v1Live[0].selection,
    null,
    'missing-id selection nulled on #18 peer'
  );
  assert.deepEqual(
    v1Live[0].pointer,
    { surface: 'board', x: 33, y: 44 },
    'schema-independent pointer preserved on live broadcast'
  );
  assert.deepEqual(v1Live[0].meta, { note: 'hi' });

  // Late v1 joiner must observe identical presence in presence_state.
  const v1LateInbox: string[] = [];
  const v1Late = v2Server.connect(
    { close: () => {}, send: (d) => v1LateInbox.push(d) },
    { room: 'r-schema', token: 'v1-late' }
  );

  await v1Late.receive(
    JSON.stringify({
      epoch: null,
      protocol: SYNC_PROTOCOL,
      room: 'r-schema',
      schema: v1Hash,
      type: 'hello',
      version: 0,
    })
  );
  const v1State = v1LateInbox
    .filter((f) => f.startsWith(SYNC_PRESENCE_PREFIX))
    .map((f) => parsePresenceServerFrame(f))
    .find((f) => f?.type === 'presence_state');

  assert.ok(v1State?.type === 'presence_state');
  const seenV2 = v1State.peers.find((p) => p.actor === 'v2-user');

  assert.ok(seenV2 !== undefined);
  assert.equal(seenV2.selection, null);
  assert.deepEqual(seenV2.pointer, { surface: 'board', x: 33, y: 44 });
  assert.deepEqual(seenV2.meta, { note: 'hi' });

  alice.conn.close();
  bob.conn.close();
  viewer.conn.close();
  charlie.conn.close();
  dana.conn.close();
  v2Peer.close();
  v1Peer.close();
  v1Late.close();
};

const createBunSqliteRoomStorage = (db: Database): RoomStorage => ({
  sql: {
    exec(query: string, ...bindings: SqlValue[]) {
      const upper = query.trimStart().toUpperCase();
      const returnsRows =
        upper.startsWith('SELECT') ||
        upper.startsWith('PRAGMA') ||
        upper.includes('RETURNING');

      if (!returnsRows && bindings.length === 0) {
        db.run(query);

        const empty: Array<Record<string, SqlValue>> = [];

        return {
          [Symbol.iterator]: () => empty[Symbol.iterator](),
          toArray: () => empty,
        };
      }

      const stmt = db.query(query);
      const rows = returnsRows
        ? (stmt.all(...(bindings as never[])) as Array<
            Record<string, SqlValue>
          >)
        : (() => {
            stmt.run(...(bindings as never[]));

            return [] as Array<Record<string, SqlValue>>;
          })();

      return {
        [Symbol.iterator]: () => rows[Symbol.iterator](),
        toArray: () => rows,
      };
    },
  },
  transactionSync: <T>(write: () => T): T => db.transaction(write)(),
});

// 4. Durable #15 server.setPresence pointer hydration without loading cold rooms
const checkDurableLeasePointerHydration = async () => {
  const rawStorage = memoryStorage();
  let loadCount = 0;
  const storage = {
    ...rawStorage,
    load: async (...args: Parameters<typeof rawStorage.load>) => {
      loadCount += 1;

      return rawStorage.load(...args);
    },
  };
  const server = createSyncServer({
    authorize: ({ token }) => ({ access: 'edit', actor: token, decide: true }),
    editor: makePlainEditor,
    storage,
  });

  // Omitted selection + -0 coordinates normalized cleanly with 0 storage.load calls.
  const res = await server.setPresence(
    'r-lease-ptr',
    { access: 'edit', actor: 'fairy:1', decide: false },
    { meta: { mood: 'happy' }, pointer: { surface: 'board', x: -0, y: 42 } }
  );

  assert.equal(loadCount, 0, 'pointer-only lease must not load cold room');
  assert.equal(res.ok, true);
  assert.ok(res.ok && res.lease !== null);
  assert.ok(Object.is(res.lease.presence.pointer?.x, 0));
  assert.equal(res.lease.presence.pointer?.y, 42);
  assert.equal(res.lease.presence.selection, null);

  // Full-replace semantics: omitting pointer clears prior pointer.
  const replaced = await server.setPresence(
    'r-lease-ptr',
    { access: 'edit', actor: 'fairy:1', decide: false },
    { meta: { mood: 'idle' } }
  );

  assert.equal(replaced.ok, true);
  assert.ok(replaced.ok && replaced.lease !== null);
  assert.equal(replaced.lease.presence.pointer, undefined);

  // Restore into a second server instance backed by the same storage and verify pointer hydrates.
  await server.setPresence(
    'r-lease-ptr',
    { access: 'edit', actor: 'fairy:1', decide: false },
    { pointer: { surface: 'board', x: 150, y: 250 } }
  );
  const server2 = createSyncServer({
    authorize: ({ token }) => ({ access: 'edit', actor: token, decide: true }),
    editor: makePlainEditor,
    storage: rawStorage,
  });
  const leases = await server2.listActorLeases('r-lease-ptr');

  assert.equal(leases.length, 1);
  assert.deepEqual(leases[0]?.presence.pointer, {
    surface: 'board',
    x: 150,
    y: 250,
  });

  // Also verify Cloudflare DO sqliteStorage durable pointer persistence & hydration.
  const db = new Database(':memory:');

  try {
    const roomSql = createBunSqliteRoomStorage(db);
    const doStorage1 = sqliteStorage('r-do-lease', roomSql);
    const doServer1 = createSyncServer({
      authorize: ({ token }) => ({
        access: 'edit',
        actor: token,
        decide: true,
      }),
      editor: makePlainEditor,
      storage: doStorage1,
    });
    const doRes = await doServer1.setPresence(
      'r-do-lease',
      { access: 'edit', actor: 'do-fairy:1', decide: false },
      { meta: { tag: 'do' }, pointer: { surface: 'board', x: -0, y: 314 } }
    );

    assert.equal(doRes.ok, true);
    assert.ok(doRes.ok && doRes.lease !== null);
    assert.ok(Object.is(doRes.lease.presence.pointer?.x, 0));

    // Re-open fresh sqliteStorage + SyncServer on the same SQLite DB (simulating DO eviction).
    const doStorage2 = sqliteStorage('r-do-lease', roomSql);
    const doServer2 = createSyncServer({
      authorize: ({ token }) => ({
        access: 'edit',
        actor: token,
        decide: true,
      }),
      editor: makePlainEditor,
      storage: doStorage2,
    });
    const hydratedDoLeases = await doServer2.listActorLeases('r-do-lease');

    assert.equal(hydratedDoLeases.length, 1);
    assert.deepEqual(hydratedDoLeases[0]?.presence.pointer, {
      surface: 'board',
      x: 0,
      y: 314,
    });
    assert.equal(hydratedDoLeases[0]?.presence.selection, null);
  } finally {
    db.close();
  }
};

// 5. Delegated actor scale (256 explicit, O(1) prefix), security, lazy lifecycle & grant narrowing
const checkDelegatedActorScaleSecurityAndLifecycle = async () => {
  // Explicit 256 delegates fit inside SYNC_MAX_GRANT_BYTES (16 KiB).
  const delegates256: SyncDelegatedActor[] = Array.from(
    { length: SYNC_MAX_DELEGATED_ACTORS },
    (_, i) => ({ access: 'edit', actor: `a${i}` })
  );
  const grant256 = readSyncGrant({
    access: 'edit',
    actor: 'owner',
    decide: true,
    delegatedActors: delegates256,
  });

  assert.ok(grant256 !== null);
  assert.equal(grant256.delegatedActors?.length, SYNC_MAX_DELEGATED_ACTORS);

  // Welcome wire frame with 256 delegates parses cleanly on client transport.
  const welcome256 = readServerMessage(
    JSON.stringify({
      access: 'edit',
      decide: true,
      delegatedActors: grant256.delegatedActors,
      epoch: 'e1',
      maxChangeBytes: 1024 * 1024,
      schema: 's1',
      type: 'welcome',
      version: 0,
    })
  );

  assert.ok(welcome256?.type === 'welcome');
  assert.equal(welcome256.delegatedActors?.length, SYNC_MAX_DELEGATED_ACTORS);

  // 257 delegates fails closed.
  assert.equal(
    readSyncGrant({
      access: 'edit',
      actor: 'owner',
      decide: true,
      delegatedActors: [...delegates256, { access: 'edit', actor: 'a256' }],
    }),
    null
  );

  // grant.meta > 1024 B fails closed even though grant budget is 16 KiB.
  assert.equal(
    readSyncGrant({
      access: 'edit',
      actor: 'owner',
      decide: true,
      meta: { pad: 'x'.repeat(SYNC_MAX_GRANT_META_BYTES + 10) },
    }),
    null
  );

  // Total grant > 16384 B fails closed.
  const oversize = Array.from({ length: 160 }, (_, i) =>
    `d${i}-`.padEnd(110, 'x')
  );

  assert.ok(
    new TextEncoder().encode(JSON.stringify({ delegatedActors: oversize }))
      .length > SYNC_MAX_GRANT_BYTES
  );
  assert.equal(
    readSyncGrant({
      access: 'edit',
      actor: 'owner',
      decide: true,
      delegatedActors: oversize,
    }),
    null
  );

  // Delimiter-terminated prefix safety: 'user-1' rejected; 'user-1:' never matches 'user-10' or bare 'user-1:'.
  const badPrefixes = [
    '',
    ':',
    '/',
    'user-1',
    'agent',
    'bad\0:',
    'bad\uD800:',
    `${'a'.repeat(128)}:`,
  ];

  for (const prefix of badPrefixes) {
    assert.equal(
      readSyncGrant({
        access: 'edit',
        actor: 'owner',
        decide: true,
        delegatedActors: [{ access: 'edit', prefix }],
      }),
      null,
      `prefix ${JSON.stringify(prefix)} must be rejected`
    );
  }

  // Mixed { actor, prefix }, duplicates, read-grant delegates, and suggest->edit escalation all fail closed.
  assert.equal(
    readSyncGrant({
      access: 'edit',
      actor: 'owner',
      decide: true,
      delegatedActors: [
        { access: 'edit', actor: 'a:1', prefix: 'a:' } as never,
      ],
    }),
    null
  );
  assert.equal(
    readSyncGrant({
      access: 'edit',
      actor: 'owner',
      decide: true,
      delegatedActors: [{ prefix: 'a:' }, { prefix: 'a:' }],
    }),
    null
  );
  assert.equal(
    readSyncGrant({
      access: 'suggest',
      actor: 'owner',
      decide: false,
      delegatedActors: [{ access: 'edit', prefix: 'a:' }],
    }),
    null
  );
  assert.equal(
    readSyncGrant({
      access: 'read',
      actor: 'owner',
      decide: false,
      delegatedActors: [{ prefix: 'a:' }] as never,
    }),
    null
  );

  // Disjoint exact actor 'agent:' + prefix 'agent:' permitted; precedence exact > longest prefix; parent self-excluded.
  const layeredGrant = readSyncGrant({
    access: 'edit',
    actor: 'agent:lead',
    decide: true,
    delegatedActors: [
      'agent:',
      { access: 'edit', prefix: 'agent:' },
      { access: 'suggest', prefix: 'agent:review/' },
      { access: 'edit', actor: 'agent:review/override' },
    ],
  });

  assert.ok(layeredGrant !== null);
  assert.equal(delegatedAccessOf(layeredGrant, 'agent:'), 'suggest');
  assert.equal(delegatedAccessOf(layeredGrant, 'agent:worker-1'), 'edit');
  assert.equal(
    delegatedAccessOf(layeredGrant, 'agent:review/bot-1'),
    'suggest'
  );
  assert.equal(
    delegatedAccessOf(layeredGrant, 'agent:review/override'),
    'edit'
  );
  assert.equal(
    delegatedAccessOf(layeredGrant, 'agent:lead'),
    null,
    'parent actor self-excluded'
  );
  assert.equal(
    delegatedAccessOf(layeredGrant, 'agent:'.padEnd(257, 'x')),
    null,
    'actor > 256 rejected'
  );
  assert.equal(delegatedAccessOf(layeredGrant, 'user-10'), null);

  // End-to-end 60 concurrent delegated peer agents under prefix 'swarm:' (verifying first-edit mint/scope + real authorId).
  const peerStorage = memoryStorage();
  let activeGrant: SyncGrant = {
    access: 'edit',
    actor: 'visitor',
    decide: true,
    delegatedActors: [{ access: 'edit', prefix: 'swarm:' }],
  };
  const peerServer = createSyncServer({
    authorize: () => activeGrant,
    editor: () => makeAuthoredEditor('room'),
    storage: peerStorage,
  });

  const dial: Dial = ({ closed, open, text }) => {
    const conn = connectLoopback(
      peerServer,
      { room: 'r-swarm', token: 'visitor' },
      (msg) => text(JSON.stringify(msg))
    );

    queueMicrotask(open);

    return {
      close: () => {
        conn.close();
        closed();
      },
      send: (data) => {
        if (data.startsWith(SYNC_PRESENCE_PREFIX)) return;
        void conn.send(JSON.parse(data));
      },
    };
  };

  const editor = makeAuthoredEditor('visitor');
  const device = createInMemoryDevice();
  const client = await openSyncClient({
    actor: 'visitor',
    decisions: {
      changesVerdicts: (change) => verdictBatchOf(change) !== null,
      commitAuthoredActors,
      decisionOf: syncDecisionOf,
      writesAuthored,
    },
    delegatedActors: [{ prefix: 'swarm:' }],
    editor,
    locks: device.locks,
    room: 'r-swarm',
    store: device.store,
    transport: socketTransport(dial),
  });

  try {
    await until(() => client.state().joined, 'swarm client join');

    const agentCount = 60;

    for (let i = 0; i < agentCount; i += 1) {
      const agentId = `swarm:agent-${i}`;
      const view = createAuthoredEditorView(editor, {
        authorId: agentId,
        authored: { intent: 'edit' },
      });

      view.update((tx) => {
        tx.nodes.insert(
          { children: [{ text: `line-${i}` }], type: 'paragraph' },
          { at: [editor.read.children().length] }
        );
      });
    }

    await until(
      () =>
        client.state().unsent === 0 && client.state().version === agentCount,
      '60 delegated swarm agents settle'
    );

    const entries = await peerStorage.entries('r-swarm', 0);

    assert.equal(entries.length, agentCount);
    const writers = new Set<string>();
    const actors = new Set<string>();

    for (const entry of entries) {
      const mark = await peerStorage.mark('r-swarm', entry.writer);

      assert.ok(mark !== null);
      assert.notEqual(
        mark.actor,
        'visitor',
        'no swarm agent may fall back to visitor'
      );
      writers.add(entry.writer);
      actors.add(mark.actor);
    }
    assert.equal(
      writers.size,
      agentCount,
      'every swarm agent uses its own writer UUID'
    );
    assert.equal(
      actors.size,
      agentCount,
      'all 60 swarm agents attributed to own authorId'
    );

    // Grant narrowing while offline: queue 10 edits for revoked 'swarm:revoked-*' + 1 edit for kept 'swarm:keep-1'.
    // On reconnect with narrowed grant, revoked batches convert to kept locally without triggering 8-refusal disconnect!
    client.setOnline(false);
    for (let i = 0; i < 10; i += 1) {
      const revokedView = createAuthoredEditorView(editor, {
        authorId: `swarm:revoked-${i}`,
        authored: { intent: 'edit' },
      });

      revokedView.update((tx) => {
        tx.nodes.insert(
          { children: [{ text: `revoked-${i}` }], type: 'paragraph' },
          { at: [editor.read.children().length] }
        );
      });
    }
    const keptView = createAuthoredEditorView(editor, {
      authorId: 'swarm:keep-1',
      authored: { intent: 'edit' },
    });

    keptView.update((tx) => {
      tx.nodes.insert(
        { children: [{ text: 'still-allowed' }], type: 'paragraph' },
        { at: [editor.read.children().length] }
      );
    });

    activeGrant = {
      access: 'edit',
      actor: 'visitor',
      decide: true,
      delegatedActors: [{ access: 'edit', actor: 'swarm:keep-1' }],
    };
    client.setOnline(true);

    await until(
      () =>
        client.state().joined &&
        client.state().unsent === 0 &&
        client.keptItems().length >= 1,
      'narrowed grant settles allowed agent and keeps revoked batches'
    );
    assert.equal(
      client.state().stopped,
      null,
      'grant narrowing must not trigger 8-refusal socket stop'
    );
    const postEntries = await peerStorage.entries('r-swarm', agentCount);

    assert.equal(postEntries.length, 1);
    const firstPostEntry = postEntries[0];

    assert.ok(firstPostEntry !== undefined);
    const keepMark = await peerStorage.mark('r-swarm', firstPostEntry.writer);

    assert.equal(keepMark?.actor, 'swarm:keep-1');
  } finally {
    client.destroy();
  }

  // Grant narrowing while an authorized head batch is in-flight with a dropped receipt:
  // keeping a revoked tail batch MUST NOT cancel the head's retry timer.
  const retryStorage = memoryStorage();
  const retryServer = createSyncServer({
    authorize: () => ({
      access: 'edit',
      actor: 'visitor',
      decide: true,
      delegatedActors: [
        { access: 'edit', actor: 'swarm:head' },
        { access: 'edit', actor: 'swarm:tail' },
      ],
    }),
    editor: () => makeAuthoredEditor('room'),
    storage: retryStorage,
  });
  let droppedFirstReceipt = false;
  const retryDial: Dial = ({ closed, open, text }) => {
    const conn = connectLoopback(
      retryServer,
      { room: 'r-retry', token: 'visitor' },
      (msg) => {
        if (
          !droppedFirstReceipt &&
          typeof msg === 'object' &&
          msg !== null &&
          'type' in msg &&
          msg.type === 'receipt'
        ) {
          droppedFirstReceipt = true;

          return;
        }
        text(JSON.stringify(msg));
      }
    );

    queueMicrotask(open);

    return {
      close: () => {
        conn.close();
        closed();
      },
      send: (data) => {
        if (data.startsWith(SYNC_PRESENCE_PREFIX)) return;
        void conn.send(JSON.parse(data));
      },
    };
  };
  const retryEditor = makeAuthoredEditor('visitor');
  const retryDevice = createInMemoryDevice();
  const retryClient = await openSyncClient({
    actor: 'visitor',
    decisions: {
      changesVerdicts: (change) => verdictBatchOf(change) !== null,
      commitAuthoredActors,
      decisionOf: syncDecisionOf,
      writesAuthored,
    },
    delegatedActors: ['swarm:head', 'swarm:tail'],
    editor: retryEditor,
    locks: retryDevice.locks,
    room: 'r-retry',
    store: retryDevice.store,
    transport: socketTransport(retryDial),
  });

  try {
    await until(() => retryClient.state().joined, 'retry client join');
    const headView = createAuthoredEditorView(retryEditor, {
      authorId: 'swarm:head',
      authored: { intent: 'edit' },
    });
    const tailView = createAuthoredEditorView(retryEditor, {
      authorId: 'swarm:tail',
      authored: { intent: 'edit' },
    });

    headView.update((tx) => {
      tx.text.insert('H', { at: { offset: 0, path: [0, 0] } });
    });
    tailView.update((tx) => {
      tx.text.insert('T', { at: { offset: 1, path: [0, 0] } });
    });
    await until(() => droppedFirstReceipt, 'first receipt dropped');

    await retryServer.updateGrant(
      'r-retry',
      { actor: 'visitor' },
      {
        access: 'edit',
        actor: 'visitor',
        decide: true,
        delegatedActors: [{ access: 'edit', actor: 'swarm:head' }],
      }
    );
    await until(
      () =>
        retryClient.state().unsent === 0 &&
        retryClient.keptItems().length === 1 &&
        retryClient.state().version === 1,
      'authorized in-flight head retries and settles after tail revocation'
    );
    assert.equal(retryClient.keptItems()[0]?.reason.kind, 'refused');
  } finally {
    retryClient.destroy();
  }

  // Headless #15 server.run path: 60 concurrent leased AI agents author under their own authorId.
  const headlessStorage = memoryStorage();
  const headlessServer = createSyncServer({
    authorize: () => ({ access: 'edit', actor: 'owner', decide: true }),
    editor: () => makeAuthoredEditor('room'),
    storage: headlessStorage,
  });

  await Promise.all(
    Array.from({ length: 60 }, async (_, i) => {
      const actor = `headless:${i}`;
      const grant: SyncGrant = { access: 'edit', actor, decide: false };
      const leaseRes = await headlessServer.setPresence('r-headless', grant, {
        pointer: { surface: 'board', x: i * 10, y: i * 20 },
      });

      assert.equal(leaseRes.ok, true);
      assert.ok(leaseRes.ok && leaseRes.lease !== null);

      const runRes = await headlessServer.run(
        'r-headless',
        grant,
        (view) => {
          view.update((tx) => {
            tx.nodes.insert(
              { children: [{ text: actor }], type: 'paragraph' },
              { at: [view.read.children().length] }
            );
          });
        },
        { lease: { generation: leaseRes.lease.generation } }
      );

      assert.equal(runRes.ok, true);
    })
  );

  const headlessEntries = await headlessStorage.entries('r-headless', 0);

  assert.equal(headlessEntries.length, 60);
  const headlessActors = new Set(headlessEntries.map((e) => e.writer));

  assert.equal(headlessActors.size, 60);
  const headlessLeases = await headlessServer.listActorLeases('r-headless');

  assert.equal(headlessLeases.length, 60);

  // OutboxHead.delegated pruning: settled idle entries past 256 are pruned LRU
  // and returning pruned actors allocate fresh writer UUIDs with 0 'reused' refusals.
  const pruneRefusals: string[] = [];
  const pruneStorage = memoryStorage();
  const pruneServer = createSyncServer({
    authorize: () => ({
      access: 'edit',
      actor: 'visitor',
      decide: true,
      delegatedActors: [
        { access: 'edit', actor: '__proto__' },
        { access: 'edit', prefix: 'ephemeral:' },
      ],
    }),
    editor: () => makeAuthoredEditor('room'),
    onRefused: (ev) => {
      pruneRefusals.push(`${ev.kind}:${ev.reason}:${ev.actor ?? ''}`);
    },
    storage: pruneStorage,
  });
  const pruneDial: Dial = ({ closed, open, text }) => {
    const conn = connectLoopback(
      pruneServer,
      { room: 'r-prune', token: 'visitor' },
      (msg) => text(JSON.stringify(msg))
    );

    queueMicrotask(open);

    return {
      close: () => {
        conn.close();
        closed();
      },
      send: (data) => {
        if (data.startsWith(SYNC_PRESENCE_PREFIX)) return;
        void conn.send(JSON.parse(data));
      },
    };
  };
  const pruneEditor = makeAuthoredEditor('visitor');
  const pruneDevice = createInMemoryDevice();
  const pruneClient = await openSyncClient({
    actor: 'visitor',
    decisions: {
      changesVerdicts: (change) => verdictBatchOf(change) !== null,
      commitAuthoredActors,
      decisionOf: syncDecisionOf,
      writesAuthored,
    },
    delegatedActors: ['__proto__', { prefix: 'ephemeral:' }],
    editor: pruneEditor,
    locks: pruneDevice.locks,
    room: 'r-prune',
    store: pruneDevice.store,
    transport: socketTransport(pruneDial),
  });

  try {
    await until(() => pruneClient.state().joined, 'prune client join');
    // Have ephemeral:0 land 12 prior edits so any writer-UUID reuse would trigger
    // repeated server 'reused' refusals and park as a kept card.
    const returningView = createAuthoredEditorView(pruneEditor, {
      authorId: 'ephemeral:0',
      authored: { intent: 'edit' },
    });

    for (let k = 0; k < 12; k += 1) {
      returningView.update((tx) => {
        tx.text.insert('r', { at: { offset: 0, path: [0, 0] } });
      });
    }
    await pruneClient.whenSynced();

    const totalAgents = SYNC_MAX_DELEGATED_ACTORS + 20;

    for (let i = 1; i < totalAgents; i += 1) {
      const view = createAuthoredEditorView(pruneEditor, {
        authorId: `ephemeral:${i}`,
        authored: { intent: 'edit' },
      });

      view.update((tx) => {
        tx.text.insert('a', { at: { offset: 0, path: [0, 0] } });
      });

      if (i % 16 === 0) {
        await pruneClient.whenSynced();
      }
    }

    await pruneClient.whenSynced();
    const expectedVersionAfterPrune = 12 + (totalAgents - 1);

    assert.equal(
      pruneClient.state().version,
      expectedVersionAfterPrune,
      'all ephemeral agent commits must settle'
    );

    const savedRecords = await pruneDevice.store.list('r-prune');
    const headDelegated = savedRecords[0]?.head.delegated ?? {};
    const headDelegatedCount = Object.keys(headDelegated).length;

    assert.ok(
      headDelegatedCount <= SYNC_MAX_DELEGATED_ACTORS,
      `head.delegated must stay bounded <= ${SYNC_MAX_DELEGATED_ACTORS}, got ${headDelegatedCount}`
    );
    assert.equal(
      headDelegated['ephemeral:0'],
      undefined,
      'oldest idle actor ephemeral:0 must have been evicted by LRU pruning'
    );

    // Same-session return of evicted actor ephemeral:0 must allocate a fresh
    // writer UUID and settle with ZERO 'reused' refusals and ZERO kept cards.
    returningView.update((tx) => {
      tx.text.insert('Z', { at: { offset: 0, path: [0, 0] } });
    });
    await pruneClient.whenSynced();
    // Verify __proto__ actor name preserves its own sequence counter across another actor's commit.
    const protoView = createAuthoredEditorView(pruneEditor, {
      authorId: '__proto__',
      authored: { intent: 'edit' },
    });
    const peerOtherView = createAuthoredEditorView(pruneEditor, {
      authorId: 'ephemeral:proto-sibling',
      authored: { intent: 'edit' },
    });

    protoView.update((tx) => {
      tx.text.insert('P', { at: { offset: 0, path: [0, 0] } });
    });
    peerOtherView.update((tx) => {
      tx.text.insert('S', { at: { offset: 0, path: [0, 0] } });
    });
    protoView.update((tx) => {
      tx.text.insert('2', { at: { offset: 0, path: [0, 0] } });
    });
    await pruneClient.whenSynced();
    assert.equal(pruneClient.state().version, expectedVersionAfterPrune + 4);
    assert.equal(pruneClient.keptItems().length, 0);
    assert.deepEqual(pruneRefusals, []);
  } finally {
    pruneClient.destroy();
  }
};

// Calibration canary: proves our invariant oracle rejects a deliberately corrupted observation.
const assertPrefixBoundaryLaw = (grant: SyncGrant | null, label: string) => {
  if (grant !== null) {
    throw new Error(
      `[LAW:PREFIX-DELIMITER] ${label} accepted non-delimiter prefix`
    );
  }
};

const runCalibration = () => {
  assertCalibration(
    'prefix boundary oracle catches corrupted grant',
    'LAW:PREFIX-DELIMITER',
    () => {
      assertPrefixBoundaryLaw(
        {
          access: 'edit',
          actor: 'owner',
          decide: true,
          delegatedActors: [{ prefix: 'user-1' }],
        },
        'corrupted'
      );
    }
  );
  assertPrefixBoundaryLaw(
    readSyncGrant({
      access: 'edit',
      actor: 'owner',
      decide: true,
      delegatedActors: [{ prefix: 'user-1' }],
    }),
    'live readSyncGrant'
  );
};

async function main() {
  let reached = 0;

  runCalibration();
  reached += 1;

  checkPointerWireAndNormalization();
  reached += 1;

  checkPointerSubscriptionAndO1Work();
  reached += 1;

  await checkConfinementAndHibernation();
  reached += 1;

  await checkDurableLeasePointerHydration();
  reached += 1;

  await checkDelegatedActorScaleSecurityAndLifecycle();
  reached += 1;

  assertReached('all 6 invariant families ran', reached === 6);
  console.log(
    `spatial-pointer-agent-scale-invariants: PASS (${isLight ? 'light' : 'full'}, seed=${seed})`
  );
}

await main();
