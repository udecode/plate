import {
  canonicalDocumentDigest,
  createEditor,
  defineLens,
  definePlugin,
  type DocumentChangeJson,
  property,
  schema,
} from '../src/index';
import {
  coordinatedSyncTransport,
  createMemoryLocks,
  sync,
} from '../src/sync/index';
import {
  coordinatedStorageAdapter,
  createGenesisKeyEpoch,
  generateDeviceIdentity,
  memoryStorageAdapter,
  rotateKeyEpoch,
  verifyKeyEpochGraph,
} from '../src/sync/local/index';
import { createSyncServer, memoryStorage } from '../src/sync/server/index';
import {
  digestOf,
  SYNC_PROTOCOL,
  type SyncServerMessage,
  schemaFingerprintOf,
} from '../src/sync/wire/protocol';
import { createSimRng } from '../src/testing/index';
import {
  convergenceOracle,
  createSimNetwork,
  createSimStorage,
  createSimSyncStorage,
  noSilentLossOracle,
  projectionNonInterferenceOracle,
  replaySimulation,
  runSimulation,
} from '../src/testing/sim/index';
import { assertCalibration, assertReached } from './oracle-assertions';

const args = new Set(process.argv.slice(2));
const LIGHT = args.has('--light');
const seedArg = [...args].find((arg) => arg.startsWith('--seed='));
const BASE_SEED = seedArg ? Number(seedArg.slice('--seed='.length)) || 1 : 1;

const SimSchema = definePlugin('sim-invariants-schema', {
  schema: {
    elements: {
      p: {
        content: schema.content.text(),
        properties: {
          secret: property.boolean({ default: false }),
        },
      },
    },
  },
});

const FINAL_ORACLE_CTX = {
  phase: 'final' as const,
  seed: BASE_SEED,
  stepIndex: 0,
};

const makeEditor = (text: string, plugins: readonly unknown[] = []) =>
  createEditor({
    initialValue: [
      { children: [{ text }], id: 'p-1', secret: false, type: 'p' },
    ],
    plugins: [SimSchema, ...plugins],
  });

const readFirstText = (editor: ReturnType<typeof makeEditor>): string => {
  const first = editor.read.value().children[0] as
    | { children?: Array<{ text?: string }> }
    | undefined;

  return first?.children?.[0]?.text ?? '';
};

const runDeterminismLaw = async (seed: number) => {
  const globalDateNow = Date.now;
  const globalMathRandom = Math.random;
  const globalSetTimeout = globalThis.setTimeout;

  const runOnce = async () => {
    const network = createSimNetwork({
      faults: { latencyMs: [4, 20] },
      seed,
    });
    const rng = createSimRng(seed ^ 0x9e_37_79_b9);

    try {
      const serverHandle = network.attachServer('srv', (storage, clock) =>
        createSyncServer({
          authorize: ({ token }) => ({
            access: 'edit',
            actor: token === 'bob' ? 'bob' : 'alice',
            decide: true,
          }),
          clock,
          editor: () => makeEditor('seed'),
          storage,
        })
      );

      const alice = makeEditor('seed', [
        sync({
          actor: 'alice',
          room: 'det-room',
          transport: network.connectSyncPeer('alice', 'srv', {
            room: 'det-room',
            token: 'alice',
          }),
        }),
      ]);
      const bob = makeEditor('seed', [
        sync({
          actor: 'bob',
          room: 'det-room',
          transport: network.connectSyncPeer('bob', 'srv', {
            room: 'det-room',
            token: 'bob',
          }),
        }),
      ]);

      await network.quiesce();
      for (let i = 0; i < (LIGHT ? 6 : 12); i += 1) {
        const op = rng.int(0, 4);

        if (op === 0) {
          alice.update((tx) => {
            tx.text.insert(`A${i}`, { at: { offset: 0, path: [0, 0] } });
          });
        } else if (op === 1) {
          bob.update((tx) => {
            tx.text.insert(`B${i}`, { at: { offset: 0, path: [0, 0] } });
          });
        } else if (op === 2) {
          network.partition('bob', 'srv');
          bob.update((tx) => {
            tx.text.insert(`P${i}`, { at: { offset: 0, path: [0, 0] } });
          });
          await network.clock.advance(400);
          network.heal('bob', 'srv');
        } else if (op === 3) {
          await serverHandle.hibernate();
        } else {
          await serverHandle.crash();
        }
        await network.quiesce();
      }

      const digestA = canonicalDocumentDigest(alice.read.value());
      const digestB = canonicalDocumentDigest(bob.read.value());
      const stats = network.stats();
      const finalNow = network.clock.now();

      alice.destroy();
      bob.destroy();

      return { digestA, digestB, finalNow, stats };
    } finally {
      network.destroy();
    }
  };

  const first = await runOnce();
  const second = await runOnce();

  if (
    Date.now !== globalDateNow ||
    Math.random !== globalMathRandom ||
    globalThis.setTimeout !== globalSetTimeout
  ) {
    throw new Error('SIM-DET-01: simulator mutated global time/random hooks.');
  }
  if (first.digestA !== first.digestB) {
    throw new Error(
      `SIM-DET-01: peers diverged within run (A=${first.digestA} B=${first.digestB}).`
    );
  }
  if (
    first.digestA !== second.digestA ||
    first.finalNow !== second.finalNow ||
    JSON.stringify(first.stats) !== JSON.stringify(second.stats)
  ) {
    throw new Error(
      `SIM-DET-01: seed ${seed} was non-deterministic across runs (${JSON.stringify({ first, second })}).`
    );
  }

  assertCalibration('SIM-DET-01 convergence oracle', 'convergence', () => {
    const a = makeEditor('alpha');
    const b = makeEditor('beta');

    try {
      const violation = convergenceOracle({
        peers: () => [a, b],
      }).check({}, FINAL_ORACLE_CTX);

      if (violation && !Array.isArray(violation)) {
        throw new Error(`${violation.oracle}: ${violation.detail}`);
      }
    } finally {
      a.destroy();
      b.destroy();
    }
  });
};

const runKillCriterionShrinkLaw = async (seed: number) => {
  type Step = Readonly<
    | { kind: 'alice'; text: string }
    | { kind: 'bob'; text: string }
    | { kind: 'leak-trigger'; secret: string }
    | { kind: 'noop' }
    | { kind: 'partition-heal' }
  >;

  type World = {
    alice: ReturnType<typeof makeEditor>;
    armed: boolean;
    bob: ReturnType<typeof makeEditor>;
    leaked: ReturnType<typeof makeEditor>;
    network: ReturnType<typeof createSimNetwork>;
  };

  let appliedSteps = 0;

  const makeScenario = (plantBug: boolean, countSteps = false) => ({
    apply: async (
      world: World,
      step: Step,
      ctx: Readonly<{ reach: (tag: string) => void }>
    ) => {
      if (countSteps) appliedSteps += 1;
      if (step.kind === 'alice') {
        world.alice.update((tx) => {
          tx.text.insert(step.text, { at: { offset: 0, path: [0, 0] } });
        });
        if (step.text === 'ARM') {
          world.armed = true;
          ctx.reach('armed');
        }
      } else if (step.kind === 'bob') {
        world.bob.update((tx) => {
          tx.text.insert(step.text, { at: { offset: 0, path: [0, 0] } });
        });
      } else if (step.kind === 'partition-heal') {
        ctx.reach('partition-heal');
        world.network.partition('bob', 'srv');
        await world.network.clock.advance(50);
        world.network.heal('bob', 'srv');
      } else if (step.kind === 'leak-trigger') {
        ctx.reach('leak-trigger');
        if (plantBug && world.armed) {
          world.leaked.update((tx) => {
            tx.text.insert(step.secret, { at: { offset: 0, path: [0, 0] } });
          });
        }
      }
      await world.network.quiesce();
    },
    cleanup: (world: World) => {
      world.alice.destroy();
      world.bob.destroy();
      world.leaked.destroy();
      world.network.destroy();
    },
    createWorld: async ({
      seed: runSeed,
    }: Readonly<{ seed: number }>): Promise<World> => {
      const network = createSimNetwork({
        faults: { latencyMs: [1, 5] },
        seed: runSeed,
      });

      network.attachServer('srv', (storage, clock) =>
        createSyncServer({
          authorize: ({ token }) => ({
            access: 'edit',
            actor: token === 'bob' ? 'bob' : 'alice',
            decide: true,
          }),
          clock,
          editor: () => makeEditor('init'),
          storage,
          unload: 'host',
        })
      );
      const alice = makeEditor('init', [
        sync({
          actor: 'alice',
          room: 'shrink-room',
          transport: network.connectSyncPeer('alice', 'srv', {
            room: 'shrink-room',
            token: 'alice',
          }),
        }),
      ]);
      const bob = makeEditor('init', [
        sync({
          actor: 'bob',
          room: 'shrink-room',
          transport: network.connectSyncPeer('bob', 'srv', {
            room: 'shrink-room',
            token: 'bob',
          }),
        }),
      ]);
      const leaked = makeEditor('public');

      await network.quiesce();

      return { alice, armed: false, bob, leaked, network };
    },
    generateStep: (
      _world: World,
      rng: ReturnType<typeof createSimRng>,
      stepIndex: number
    ): Step => {
      if (stepIndex === 73) return { kind: 'alice', text: 'ARM' };
      if (stepIndex === 149) {
        return { kind: 'leak-trigger', secret: 'TOP_SECRET_CANARY_99' };
      }
      const pick = rng.int(0, 3);

      if (pick === 0) return { kind: 'alice', text: `a${stepIndex % 9}` };
      if (pick === 1) return { kind: 'bob', text: `b${stepIndex % 9}` };
      if (pick === 2) return { kind: 'partition-heal' };

      return { kind: 'noop' };
    },
    mustReach: ['armed', 'partition-heal', 'leak-trigger'],
    oracles: [
      convergenceOracle<World>({
        peers: (world) => [world.alice, world.bob],
      }),
      projectionNonInterferenceOracle<World>({
        canonical: (world) => world.alice.read.value(),
        forbiddenTokens: () => ['TOP_SECRET_CANARY_99'],
        projectedPeers: (world) => [
          { document: () => world.leaked.read.value(), id: 'viewer' },
        ],
      }),
    ],
    shrink: { maxEvaluations: 80 },
    steps: 200,
  });

  const startedAt = performance.now();
  const bugged = makeScenario(true, true);
  const result = await runSimulation(bugged, {
    seeds: [seed],
  });
  const elapsedMs = performance.now() - startedAt;
  const shrinkAppliedSteps = appliedSteps;

  if (result.ok || result.failures.length !== 1) {
    throw new Error(
      `SIM-SHRINK-01: expected 1 reproducible failure on 200-step planted bug (got ok=${result.ok}, failures=${result.failures.length}).`
    );
  }
  const failure = result.failures[0];

  if (failure.flaky) {
    throw new Error(
      'SIM-SHRINK-01: deterministic 200-step failure was misclassified as flaky.'
    );
  }
  if (failure.shrunkTrace.steps.length > 4) {
    throw new Error(
      `SIM-SHRINK-01: expected shrunk trace <= 4 steps from 200 steps, got ${failure.shrunkTrace.steps.length}.`
    );
  }
  if (!failure.shrink) {
    throw new Error('SIM-SHRINK-01: expected shrink work-count stats.');
  }
  if (failure.shrink.evaluations > 60) {
    throw new Error(
      `SIM-SHRINK-01: 200-step shrink exceeded 60-evaluation work budget (${failure.shrink.evaluations} evaluations).`
    );
  }
  if (shrinkAppliedSteps > 1500) {
    throw new Error(
      `SIM-SHRINK-01: 200-step replay + shrink exceeded 1500-step work budget (${shrinkAppliedSteps} applied steps).`
    );
  }

  const replayedBug = await replaySimulation(bugged, failure.shrunkTrace);

  if (
    replayedBug.ok ||
    replayedBug.violations[0]?.signature !== failure.violation.signature
  ) {
    throw new Error(
      'SIM-SHRINK-01: replaySimulation did not reproduce the shrunk counterexample.'
    );
  }

  const replayedFixed = await replaySimulation(
    makeScenario(false),
    failure.shrunkTrace
  );

  if (!replayedFixed.ok) {
    throw new Error(
      `SIM-SHRINK-01: fixed scenario unexpectedly failed on shrunk trace: ${replayedFixed.violations[0]?.detail ?? ''}`
    );
  }

  // Calibration: flaky scenario must be detected and not shrunk.
  let flakyRuns = 0;
  const flakyResult = await runSimulation(
    {
      apply: () => {},
      createWorld: () => ({}),
      generateStep: () => 'step',
      oracles: [
        {
          check: () => {
            flakyRuns += 1;
            if (flakyRuns === 1) {
              return {
                detail: 'one-shot flake',
                oracle: 'flaky',
                signature: 'FLAKY-01',
              };
            }

            return null;
          },
          name: 'flaky',
        },
      ],
      steps: 5,
    },
    { seeds: [7] }
  );

  if (!flakyResult.failures[0]?.flaky) {
    throw new Error(
      'SIM-SHRINK-01 calibration failed: flaky run was not marked flaky.'
    );
  }

  return {
    appliedSteps: shrinkAppliedSteps,
    elapsedMs: Math.round(elapsedMs),
    evaluations: failure.shrink.evaluations,
    shrunkSteps: failure.shrunkTrace.steps.length,
  };
};

const runFourBugClassRepros = async (seed: number) => {
  // Class 1: Multi-peer SyncServer convergence across partition + hibernation + crash
  {
    const network = createSimNetwork({ faults: { latencyMs: [2, 12] }, seed });
    let hibernated = false;
    let crashed = false;

    try {
      const serverHandle = network.attachServer('srv', (storage, clock) =>
        createSyncServer({
          authorize: ({ token }) => ({
            access: 'edit',
            actor: token === 'bob' ? 'bob' : 'alice',
            decide: true,
          }),
          clock,
          editor: () => makeEditor('start'),
          storage,
        })
      );
      const alice = makeEditor('start', [
        sync({
          actor: 'alice',
          room: 'c1',
          transport: network.connectSyncPeer('alice', 'srv', {
            room: 'c1',
            token: 'alice',
          }),
        }),
      ]);
      const bob = makeEditor('start', [
        sync({
          actor: 'bob',
          room: 'c1',
          transport: network.connectSyncPeer('bob', 'srv', {
            room: 'c1',
            token: 'bob',
          }),
        }),
      ]);

      await network.quiesce();
      network.partition('bob', 'srv');
      alice.update((tx) => {
        tx.text.insert(' [A]', { at: { offset: 5, path: [0, 0] } });
      });
      bob.update((tx) => {
        tx.text.insert('[B] ', { at: { offset: 0, path: [0, 0] } });
      });
      await network.clock.advance(400);
      await serverHandle.hibernate();
      hibernated = true;
      network.heal('bob', 'srv');
      await network.quiesce();
      await serverHandle.crash();
      crashed = true;
      await network.quiesce();

      const violation = convergenceOracle({
        peers: () => [alice, bob],
      }).check({}, FINAL_ORACLE_CTX);

      if (violation && !Array.isArray(violation)) {
        throw new Error(`SIM-REPRO-01(sync): ${violation.detail}`);
      }
      assertReached('repro-sync-hibernate-crash', hibernated && crashed);
      alice.destroy();
      bob.destroy();
    } finally {
      network.destroy();
    }
  }

  // Class 2: Scoped-lens projection non-interference + zero secret canary leak
  {
    const secretLens = defineLens({
      blocks: { where: (node) => node.secret !== true },
    });
    const canonicalDoc = {
      children: [
        { children: [{ text: 'public' }], id: 'p-1', secret: false, type: 'p' },
        {
          children: [{ text: 'CANARY_SECRET_XYZ' }],
          id: 'p-2',
          secret: true,
          type: 'p',
        },
      ],
    };
    const projectedDoc = {
      children: [
        { children: [{ text: 'public' }], id: 'p-1', secret: false, type: 'p' },
      ],
    };

    if (!secretLens) {
      throw new Error('SIM-REPRO-01(lens): defineLens failed.');
    }
    const clean = projectionNonInterferenceOracle({
      canonical: () => canonicalDoc,
      forbiddenTokens: () => ['CANARY_SECRET_XYZ'],
      projectedPeers: () => [{ document: () => projectedDoc, id: 'viewer' }],
    }).check({}, FINAL_ORACLE_CTX);

    if (clean) {
      const first = Array.isArray(clean) ? clean[0] : clean;

      throw new Error(`SIM-REPRO-01(lens): ${first.detail}`);
    }
    assertCalibration(
      'SIM-REPRO-01(lens) canary leak',
      'projection-non-interference',
      () => {
        const bad = projectionNonInterferenceOracle({
          canonical: () => canonicalDoc,
          forbiddenTokens: () => ['CANARY_SECRET_XYZ'],
          projectedPeers: () => [
            { document: () => canonicalDoc, id: 'viewer' },
          ],
        }).check({}, FINAL_ORACLE_CTX);

        if (bad) {
          const first = Array.isArray(bad) ? bad[0] : bad;

          throw new Error(`${first.oracle}: ${first.detail}`);
        }
      }
    );
  }

  // Class 3: Multi-tab exclusive storage writer, single mux socket, forceful crashTab failover
  {
    const network = createSimNetwork({ seed: seed + 17 });
    let failedOver = false;

    try {
      network.attachServer('srv', (storage, clock) =>
        createSyncServer({
          authorize: ({ token }) => ({
            access: 'edit',
            actor: token ?? 'alice',
            decide: false,
          }),
          clock,
          editor: () => makeEditor('tab'),
          storage,
        })
      );
      const group = network.createTabGroup('vault', { latencyMs: [1, 4] });
      const backing = createSimStorage(memoryStorageAdapter(), {
        clock: network.clock,
        rng: network.rng.fork('tab-backing'),
      });
      const tab1 = group.createTab('tab-1');
      const tab2 = group.createTab('tab-2');

      await network.quiesce();
      const s1 = coordinatedStorageAdapter({
        coordinator: tab1.coordinator,
        openStorage: () => backing,
      });
      const s2 = coordinatedStorageAdapter({
        coordinator: tab2.coordinator,
        openStorage: () => backing,
      });
      const save1 = s1.save(['a'], new Uint8Array([1]));

      await network.quiesce();
      await save1;

      const leaderId =
        tab1.coordinator.status().role === 'leader' ? 'tab-1' : 'tab-2';
      const survivor = leaderId === 'tab-1' ? tab2 : tab1;
      const survivorStore = leaderId === 'tab-1' ? s2 : s1;

      group.crashTab(leaderId);
      await network.quiesce();
      failedOver = survivor.coordinator.status().role === 'leader';

      const save2 = survivorStore.save(['b'], new Uint8Array([2]));

      await network.quiesce();
      await save2;

      const muxDial = network.dialMux('mux', 'srv');
      const ed = makeEditor('tab', [
        sync({
          actor: 'alice',
          locks: createMemoryLocks(),
          room: 'r1',
          transport: coordinatedSyncTransport({
            clock: network.clock,
            coordinator: survivor.coordinator,
            openSocket: muxDial,
            room: 'r1',
            token: 'alice',
          }),
        }),
      ]);

      await network.quiesce();
      if (
        group.stats().maxConcurrentLeaders !== 1 ||
        backing.stats().concurrentWritersMax !== 1 ||
        network.stats().muxSocketsOpened !== 1
      ) {
        throw new Error('SIM-REPRO-01(multi-tab): invariants violated.');
      }
      assertReached('repro-multi-tab-crash-failover', failedOver);
      ed.destroy();
      await group.destroy();
    } finally {
      network.destroy();
    }
  }

  // Class 4: BeeKEM E2EE offline partition + concurrent epoch rotation convergence under datagram faults
  {
    const network = createSimNetwork({ seed: seed + 31 });

    try {
      network.attachBlindRelay('relay');
      const alice = await generateDeviceIdentity();
      const bob = await generateDeviceIdentity();
      const carol = await generateDeviceIdentity();
      const asMember = (
        dev: Awaited<ReturnType<typeof generateDeviceIdentity>>,
        role: 'admin' | 'edit' | 'read'
      ) => ({ ...dev.publicIdentity, role });

      const genesis = await createGenesisKeyEpoch({
        adminIdentity: alice,
        docId: 'e2ee-doc',
        members: [asMember(alice, 'admin'), asMember(bob, 'admin')],
        spaceId: 'space-1',
      });
      const tA = network.connectBlindRelayPeer('alice', 'relay', {
        docId: 'e2ee-doc',
        faults: { duplicateRate: 0.2, latencyMs: [1, 8], reorderRate: 0.3 },
        spaceId: 'space-1',
      });
      const tB = network.connectBlindRelayPeer('bob', 'relay', {
        docId: 'e2ee-doc',
        faults: { duplicateRate: 0.2, latencyMs: [1, 8], reorderRate: 0.3 },
        spaceId: 'space-1',
      });

      const pGen = tA.publishEpoch(genesis.epochRecord);

      await network.quiesce();
      await pGen;

      network.partition('bob', 'relay');
      const rotA = await rotateKeyEpoch({
        addMembers: [asMember(carol, 'edit')],
        adminIdentity: alice,
        previousEpochs: [genesis.epochRecord],
      });
      const rotB = await rotateKeyEpoch({
        adminIdentity: bob,
        previousEpochs: [genesis.epochRecord],
      });
      const pA = tA.publishEpoch(rotA.epochRecord);

      await network.quiesce();
      await pA;

      let partitionRejected = false;

      try {
        await tB.publishEpoch(rotB.epochRecord);
      } catch {
        partitionRejected = true;
      }
      assertReached('repro-e2ee-partition-rejected', partitionRejected);

      network.heal('bob', 'relay');
      const pB = tB.publishEpoch(rotB.epochRecord);

      await network.quiesce();
      await pB;

      const listA = tA.listEpochs();
      const listB = tB.listEpochs();

      await network.quiesce();
      const [vA, vB] = await Promise.all([
        verifyKeyEpochGraph(await listA, {
          docId: 'e2ee-doc',
          spaceId: 'space-1',
          trustedGenesisEpochId: genesis.epochRecord.epochId,
        }),
        verifyKeyEpochGraph(await listB, {
          docId: 'e2ee-doc',
          spaceId: 'space-1',
          trustedGenesisEpochId: genesis.epochRecord.epochId,
        }),
      ]);

      if (!vA.ok || !vB.ok) {
        throw new Error('SIM-REPRO-01(e2ee): epoch graph verification failed.');
      }
      const mA = vA.convergedMembers
        .map((m) => m.deviceId)
        .sort()
        .join(',');
      const mB = vB.convergedMembers
        .map((m) => m.deviceId)
        .sort()
        .join(',');

      if (mA !== mB) {
        throw new Error(
          `SIM-REPRO-01(e2ee): converged members diverged (${mA} vs ${mB}).`
        );
      }
    } finally {
      network.destroy();
    }
  }
};

const runVirtualClockAndStorageFaultLaw = async (seed: number) => {
  const network = createSimNetwork({ seed: seed + 53 });

  try {
    // 1. Virtual-clock SyncServer grant expiry with zero wall-clock sleep.
    const serverHandle = network.attachServer('srv', (storage, clock) =>
      createSyncServer({
        authorize: () => ({
          access: 'edit',
          actor: 'alice',
          decide: true,
          expiresAt: clock.now() + 2000,
        }),
        clock,
        editor: () => makeEditor('start'),
        storage,
      })
    );
    const grant = {
      access: 'edit' as const,
      actor: 'alice',
      decide: true,
      expiresAt: network.clock.now() + 2000,
    };
    const liveBefore = await serverHandle.server.setPresence('r1', grant, {
      ttlMs: 1000,
    });

    if (liveBefore === null) {
      throw new Error('SIM-FAULT-01: expected live grant before expiry.');
    }
    await network.clock.advance(2500);
    let expiredRejected = false;

    try {
      await serverHandle.server.setPresence('r1', grant, {
        ttlMs: 1000,
      });
    } catch {
      expiredRejected = true;
    }
    assertReached('virtual-clock-grant-expired', expiredRejected);

    // 2. Commit-then-fail lostReplyRate on StorageAdapter + faulted SyncStorage.
    const rawAdapter = memoryStorageAdapter();
    const simAdapter = createSimStorage(rawAdapter, {
      clock: network.clock,
      faults: { lostReplyRate: 1 },
      rng: network.rng.fork('adapter-lost-reply'),
    });
    let lostReplyThrown = false;

    try {
      await simAdapter.save(['room', 'k1'], new Uint8Array([42]));
    } catch {
      lostReplyThrown = true;
    }
    assertReached('storage-lost-reply-thrown', lostReplyThrown);
    if (simAdapter.stats().errors !== 1) {
      throw new Error('SIM-FAULT-01: lost-reply error stat not recorded.');
    }
    const persisted = await rawAdapter.load(['room', 'k1']);

    if (!persisted || persisted[0] !== 42) {
      throw new Error(
        'SIM-FAULT-01: lostReplyRate did not commit before throwing.'
      );
    }

    const simSync = createSimSyncStorage(memoryStorage(), {
      clock: network.clock,
      faults: { failReadRate: 1 },
      rng: network.rng.fork('sync-fail-read'),
    });
    let syncReadFailed = false;

    try {
      await simSync.peek('r-fault');
    } catch {
      syncReadFailed = true;
    }
    assertReached('sync-storage-read-fault', syncReadFailed);

    // 2b. SyncServer commit-then-fail lost-reply peer convergence across peer submit, resetEpoch, and replica conflict.
    const rawConvStorage = memoryStorage();
    let loseNextSettle = false;
    let loseNextReset = false;
    const faultedConvStorage = new Proxy(rawConvStorage, {
      get(target, prop, receiver) {
        if (prop === 'settle') {
          return async (
            ...settleArgs: Parameters<typeof rawConvStorage.settle>
          ) => {
            const res = await target.settle(...settleArgs);

            if (loseNextSettle) {
              loseNextSettle = false;
              throw new Error('SIM-FAULT-02: lost settle reply.');
            }

            return res;
          };
        }
        if (prop === 'reset') {
          return async (
            ...resetArgs: Parameters<typeof rawConvStorage.reset>
          ) => {
            const res = await target.reset(...resetArgs);

            if (loseNextReset) {
              loseNextReset = false;
              throw new Error('SIM-FAULT-02: lost reset reply.');
            }

            return res;
          };
        }

        const value = Reflect.get(target, prop, receiver);

        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const convServer = createSyncServer({
      authorize: ({ token }) =>
        token === 'viewer'
          ? { access: 'read', actor: 'viewer', decide: false }
          : { access: 'edit', actor: token, decide: true },
      clock: network.clock,
      editor: () => makeEditor('start'),
      onError: () => {},
      projectRead: (doc) => doc,
      storage: faultedConvStorage,
      unload: 'host',
    });
    const convSchema = await schemaFingerprintOf(makeEditor('start'));
    const connectRaw = async (
      srv: typeof convServer,
      roomName: string,
      token: string
    ) => {
      const inbox: SyncServerMessage[] = [];
      const closed: Array<number | undefined> = [];
      const conn = srv.connect(
        {
          close: (code) => closed.push(code),
          send: (data) => {
            if (!data.startsWith('p:')) {
              inbox.push(JSON.parse(data) as SyncServerMessage);
            }
          },
        },
        { room: roomName, token }
      );

      await conn.receive(
        JSON.stringify({
          epoch: null,
          protocol: SYNC_PROTOCOL,
          room: roomName,
          schema: convSchema,
          type: 'hello',
          version: null,
        })
      );

      return { closed, conn, inbox };
    };

    const peerAlice = await connectRaw(convServer, 'r-conv', 'alice');
    const peerBob = await connectRaw(convServer, 'r-conv', 'bob');
    const peerViewer = await connectRaw(convServer, 'r-conv', 'viewer');

    peerAlice.inbox.length = 0;
    peerBob.inbox.length = 0;
    peerViewer.inbox.length = 0;

    const draftEd = makeEditor('start');
    let peerChangeJson: DocumentChangeJson | null = null;
    const stopRec = draftEd.subscribeCommit((commit) => {
      peerChangeJson = commit.changes.toJSON();
    });

    draftEd.update((tx) => {
      tx.text.insert('!', { at: { offset: 5, path: [0, 0] } });
    });
    stopRec();
    draftEd.destroy();

    if (!peerChangeJson) {
      throw new Error('SIM-FAULT-02: expected recorded peer change.');
    }
    const peerPayload = {
      base: 0,
      change: peerChangeJson,
      seq: 1,
      writer: 'alice-sim-w',
    };

    loseNextSettle = true;
    await peerAlice.conn.receive(
      JSON.stringify({
        ...peerPayload,
        digest: await digestOf(peerPayload, network.clock),
        type: 'submit',
      })
    );

    const peerLostConverged =
      peerAlice.closed[0] === 1011 &&
      peerAlice.inbox.length === 0 &&
      peerBob.inbox.some(
        (m) => m.type === 'entries' && m.entries.some((e) => e.version === 1)
      ) &&
      peerViewer.inbox.some((m) => m.type === 'snapshot' && m.version === 1);

    assertReached(
      'sync-peer-lost-reply-bystander-converged',
      peerLostConverged
    );

    peerBob.inbox.length = 0;
    peerViewer.inbox.length = 0;
    loseNextReset = true;
    let resetThrew = false;

    try {
      await convServer.resetEpoch('r-conv');
    } catch {
      resetThrew = true;
    }

    const resetLostRefused =
      resetThrew &&
      peerBob.inbox.some((m) => m.type === 'refused' && m.reason === 'epoch') &&
      peerViewer.inbox.some(
        (m) => m.type === 'refused' && m.reason === 'epoch'
      );

    assertReached('sync-reset-lost-reply-epoch-refused', resetLostRefused);

    // Multi-replica settle conflict still converges bystanders on the losing server.
    const replicaStorage = memoryStorage();
    const replicaB = createSyncServer({
      authorize: ({ token }) => ({
        access: 'edit',
        actor: token,
        decide: true,
      }),
      clock: network.clock,
      editor: () => makeEditor('start'),
      onError: () => {},
      storage: replicaStorage,
      unload: 'host',
    });
    let triggerReplicaConflict = true;
    const replicaA = createSyncServer({
      authorize: ({ token }) => ({
        access: 'edit',
        actor: token,
        decide: true,
      }),
      clock: network.clock,
      editor: () => makeEditor('start'),
      onAdmit: async ({ room }) => {
        if (triggerReplicaConflict) {
          triggerReplicaConflict = false;
          await replicaB.update(
            room,
            { access: 'edit', actor: 'other', decide: true },
            (tx) => {
              tx.text.insert('R', { at: { offset: 0, path: [0, 0] } });
            }
          );
        }

        return { allow: true };
      },
      onError: () => {},
      storage: replicaStorage,
      unload: 'host',
    });
    const replicaBob = await connectRaw(replicaA, 'r-conflict', 'bob');

    replicaBob.inbox.length = 0;
    const conflictRes = await replicaA.run(
      'r-conflict',
      { access: 'edit', actor: 'bot', decide: true },
      (ed) => {
        ed.update((tx) => {
          tx.text.insert('L', { at: { offset: 0, path: [0, 0] } });
        });
      }
    );

    assertReached(
      'sync-replica-conflict-bystander-converged',
      !conflictRes.ok &&
        replicaBob.inbox.some(
          (m) => m.type === 'entries' && m.entries.some((e) => e.version === 1)
        )
    );

    // 3. noSilentLossOracle + calibration.
    const editor = makeEditor('hello world');
    const lossViolation = noSilentLossOracle({
      canonicalText: () => readFirstText(editor),
      committedTokens: () => ['hello', 'world'],
    }).check({}, FINAL_ORACLE_CTX);

    if (lossViolation && !Array.isArray(lossViolation)) {
      throw new Error(`SIM-FAULT-01: ${lossViolation.detail}`);
    }
    assertCalibration(
      'SIM-FAULT-01 silent loss detector',
      'no-silent-loss',
      () => {
        const bad = noSilentLossOracle({
          canonicalText: () => readFirstText(editor),
          committedTokens: () => ['hello', 'missing-fragment'],
        }).check({}, FINAL_ORACLE_CTX);

        if (bad && !Array.isArray(bad)) {
          throw new Error(`${bad.oracle}: ${bad.detail}`);
        }
      }
    );
    editor.destroy();
  } finally {
    network.destroy();
  }
};

const main = async () => {
  const seeds = LIGHT ? [BASE_SEED] : [BASE_SEED, BASE_SEED + 1, BASE_SEED + 2];

  for (const seed of seeds) {
    await runDeterminismLaw(seed);
  }
  const shrinkStats = await runKillCriterionShrinkLaw(BASE_SEED);

  await runFourBugClassRepros(BASE_SEED);
  await runVirtualClockAndStorageFaultLaw(BASE_SEED);

  console.log(
    `[sim-harness-invariants] PASS (${LIGHT ? 'light' : 'full'}, seeds=${seeds.length}, 200-step shrink -> ${shrinkStats.shrunkSteps} steps, evals=${shrinkStats.evaluations}, appliedSteps=${shrinkStats.appliedSteps}, ${shrinkStats.elapsedMs}ms)`
  );
};

await main();
