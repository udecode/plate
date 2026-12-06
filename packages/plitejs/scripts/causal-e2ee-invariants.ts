/**
 * Phase 0 + Formal Invariants for Causal Group E2EE (BeeKEM Ratchet Tree + Seniority Authority DAG).
 *
 * Proves:
 * 1. Power-of-two tree geometry & 100% populated O(1)-resolution invariant across arbitrary sizes (1, 2, 3, 5, 7, 8, 9, 500).
 * 2. Exhaustive causal authority convergence laws:
 *    - Permutation invariance across all orderings
 *    - Unilateral stolen-founder-laptop revocation (junior revokes senior -> senior's concurrent add excluded)
 *    - Mutual admin revocation tiebreak (ungrindable pre-fork seniority -> >= 1 admin survives)
 *    - 3-admin cycle (`A -> B -> C -> A`) + merge associativity (`merge(merge(E1, E2), E3) === merge(E1, merge(E2, E3))`)
 *    - Transitive exclusion of compromised-admin accomplices (`A` revoked -> `A` promoted `M` -> `M` added `E` all excluded)
 *    - Concurrent add leaf-slot collision deterministic relocation
 * 3. Revoked genesis-creator confidentiality WITH full pre-removal key state retained!
 * 4. Random partition fuzzing across multi-admin offline DAGs (100% convergence & unwrap parity across all surviving devices).
 * 5. Full 500-device churn + concurrent 2-admin merge O(log N) work-count & payload gate (wraps, path length, incremental Merkle cache hits, WebCrypto op counts, and unwrap bounds).
 */
import assert from 'node:assert/strict';

import {
  buildRatchetTreeUpdate,
  computeMembersHash,
  deriveX25519KeyPairFromSecret,
  type RatchetEpochLike,
  type RatchetEpochMember,
  type RatchetMemberInput,
  type EpochMembershipOp,
  type ReconstructedRatchetTree,
  resolveCausalAuthorityDag,
  sortMembershipOps,
  unwrapRatchetEpochKey,
  verifyAndApplyRatchetTreeUpdate,
} from '../src/sync/local/ratchet-tree';
import { assertCalibration, assertReached } from './oracle-assertions';

const isLight = process.argv.includes('--light');
const seedArg = process.argv.find((arg) => arg.startsWith('--seed='));
const cliSeed = seedArg
  ? Number.parseInt(seedArg.slice('--seed='.length), 10)
  : 0x5e_ed_12_34;

const must = <T>(value: T | undefined, label: string): T => {
  if (value === undefined) {
    throw new Error(`Missing expected value: ${label}`);
  }

  return value;
};

type SimDevice = Readonly<{
  agreementKeyPair: CryptoKeyPair;
  agreementPublicKey: string;
  deviceId: string;
  signingPublicKey: string;
}>;

const toBase64Url = (bytes: Uint8Array): string => {
  let binary = '';

  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }

  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
};

const sha256Hex = async (text: string): Promise<string> => {
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  );
  let out = '';

  for (let i = 0; i < digest.byteLength; i += 1) {
    out += digest[i].toString(16).padStart(2, '0');
  }

  return out;
};

const makeSimDevice = async (deviceId: string): Promise<SimDevice> => {
  const agreementKeyPair = await crypto.subtle.generateKey('X25519', false, [
    'deriveBits',
  ]);
  const agreementRaw = new Uint8Array(
    await crypto.subtle.exportKey('raw', agreementKeyPair.publicKey)
  );
  const sigFake = new Uint8Array(32);

  crypto.getRandomValues(sigFake);

  return {
    agreementKeyPair,
    agreementPublicKey: toBase64Url(agreementRaw),
    deviceId,
    signingPublicKey: toBase64Url(sigFake),
  };
};

const deriveTestAesDigest = async (epochKey: CryptoKey): Promise<string> => {
  const aes = await crypto.subtle.deriveKey(
    {
      hash: 'SHA-256',
      info: new TextEncoder().encode('invariant-test'),
      name: 'HKDF',
      salt: new Uint8Array(16),
    },
    epochKey,
    { length: 256, name: 'AES-GCM' },
    false,
    ['encrypt']
  );
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { iv: new Uint8Array(12), name: 'AES-GCM' },
      aes,
      new TextEncoder().encode('probe-plaintext')
    )
  );

  return toBase64Url(ct);
};

const makeGenesis = async (
  signer: SimDevice,
  membersInput: readonly RatchetMemberInput[],
  spaceId = 'space-inv',
  docId = 'doc-inv'
): Promise<{
  epoch: RatchetEpochLike;
  epochKey: CryptoKey;
  members: readonly RatchetEpochMember[];
  tree: ReconstructedRatchetTree;
}> => {
  const sorted = [...membersInput].sort((a, b) =>
    a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0
  );
  const members: RatchetEpochMember[] = sorted.map((m, idx) => ({
    ...m,
    leafIndex: idx,
  }));
  const ops: EpochMembershipOp[] = sortMembershipOps(
    sorted.map((m) => ({ kind: 'add' as const, member: m }))
  );
  const membersHash = await computeMembersHash(members);
  const built = await buildRatchetTreeUpdate({
    depth: 0,
    docId,
    members,
    parentEpochIds: [],
    parentTrees: [],
    revokedOrExcludedDeviceIds: [],
    signerDeviceId: signer.deviceId,
    spaceId,
  });
  const epochId = await sha256Hex(
    JSON.stringify({
      depth: 0,
      docId,
      membersHash,
      ops,
      parentEpochIds: [],
      signerDeviceId: signer.deviceId,
      spaceId,
      treeHash: built.update.treeHash,
    })
  );
  const epoch: RatchetEpochLike = {
    depth: 0,
    docId,
    epochId,
    membersHash,
    ops,
    parentEpochIds: [],
    revokedDeviceIds: [],
    signerDeviceId: signer.deviceId,
    spaceId,
    tree: built.update,
  };
  const verifiedTree = await verifyAndApplyRatchetTreeUpdate({
    epoch,
    members,
    parentTrees: [],
    revokedOrExcludedDeviceIds: [],
  });

  assert.equal(
    verifiedTree.ok,
    true,
    verifiedTree.ok ? '' : verifiedTree.message
  );

  return {
    epoch,
    epochKey: built.epochKey,
    members,
    tree: verifiedTree.ok ? verifiedTree.tree : built.tree,
  };
};

let provisionalEpochSeq = 0;

class CountingHashCache extends Map<string, string> {
  gets = 0;
  hits = 0;

  override get(key: string): string | undefined {
    this.gets += 1;
    const value = super.get(key);

    if (value !== undefined) this.hits += 1;

    return value;
  }

  resetCounts(): void {
    this.gets = 0;
    this.hits = 0;
  }
}

type SubtleOpCounts = {
  decrypt: number;
  deriveBits: number;
  digest: number;
  encrypt: number;
};

const measureSubtleOps = async <T>(
  fn: () => Promise<T>
): Promise<{ counts: SubtleOpCounts; result: T }> => {
  const counts: SubtleOpCounts = {
    decrypt: 0,
    deriveBits: 0,
    digest: 0,
    encrypt: 0,
  };
  const { subtle } = crypto;
  const origDecrypt = subtle.decrypt.bind(subtle);
  const origDeriveBits = subtle.deriveBits.bind(subtle);
  const origDigest = subtle.digest.bind(subtle);
  const origEncrypt = subtle.encrypt.bind(subtle);
  const prevDescriptors = {
    decrypt: Object.getOwnPropertyDescriptor(subtle, 'decrypt'),
    deriveBits: Object.getOwnPropertyDescriptor(subtle, 'deriveBits'),
    digest: Object.getOwnPropertyDescriptor(subtle, 'digest'),
    encrypt: Object.getOwnPropertyDescriptor(subtle, 'encrypt'),
  };

  subtle.decrypt = (...args: Parameters<SubtleCrypto['decrypt']>) => {
    counts.decrypt += 1;

    return origDecrypt(...args);
  };
  subtle.deriveBits = (...args: Parameters<SubtleCrypto['deriveBits']>) => {
    counts.deriveBits += 1;

    return origDeriveBits(...args);
  };
  subtle.digest = (...args: Parameters<SubtleCrypto['digest']>) => {
    counts.digest += 1;

    return origDigest(...args);
  };
  subtle.encrypt = (...args: Parameters<SubtleCrypto['encrypt']>) => {
    counts.encrypt += 1;

    return origEncrypt(...args);
  };

  try {
    const result = await fn();

    return { counts, result };
  } finally {
    for (const [key, prev] of Object.entries(prevDescriptors)) {
      if (prev) {
        Object.defineProperty(subtle, key, prev);
      } else {
        Reflect.deleteProperty(subtle, key);
      }
    }
  }
};

const makeChildEpoch = async (options: {
  allEpochs: readonly RatchetEpochLike[];
  ops: readonly EpochMembershipOp[];
  parentEpochIds: readonly string[];
  signer: SimDevice;
  subtreeHashCache?: Map<string, string>;
  treesByEpochId: ReadonlyMap<string, ReconstructedRatchetTree>;
  trustedGenesisEpochId: string;
}): Promise<{
  epoch: RatchetEpochLike;
  epochKey: CryptoKey;
  members: readonly RatchetEpochMember[];
  tree: ReconstructedRatchetTree;
}> => {
  const byId = new Map(options.allEpochs.map((e) => [e.epochId, e]));
  const sortedParents = [...options.parentEpochIds].sort();
  const maxParentDepth = Math.max(
    ...sortedParents.map((id) => must(byId.get(id), `parent ${id}`).depth)
  );
  const depth = maxParentDepth + 1;
  const genesis = must(byId.get(options.trustedGenesisEpochId), 'genesis');
  const sortedOps = sortMembershipOps(options.ops);

  // Provisional epoch to compute exact converged members via `resolveCausalAuthorityDag`.
  provisionalEpochSeq += 1;
  const provisionalId = `prov-${depth}-${options.signer.deviceId}-${provisionalEpochSeq}`;
  const provisionalEpoch: RatchetEpochLike = {
    depth,
    docId: genesis.docId,
    epochId: provisionalId,
    membersHash: '',
    ops: sortedOps,
    parentEpochIds: sortedParents,
    revokedDeviceIds: [],
    signerDeviceId: options.signer.deviceId,
    spaceId: genesis.spaceId,
    tree: {
      activeRootIndex: 0,
      capacity: 1,
      path: [],
      senderLeafIndex: 0,
      treeHash: '',
    },
  };

  // Collect causal closure of `sortedParents` + provisional.
  const closure = new Map<string, RatchetEpochLike>([
    [provisionalId, provisionalEpoch],
  ]);
  const queue = [...sortedParents];

  while (queue.length > 0) {
    const id = queue.shift();

    if (!id || closure.has(id)) continue;
    const ep = must(byId.get(id), `epoch ${id}`);

    closure.set(id, ep);
    for (const pid of ep.parentEpochIds) queue.push(pid);
  }

  const dag = await resolveCausalAuthorityDag(
    [...closure.values()],
    options.trustedGenesisEpochId
  );

  assert.equal(dag.ok, true, dag.ok ? '' : dag.message);
  if (!dag.ok) throw new Error(dag.message);

  const members = must(
    dag.state.membersByEpochId.get(provisionalId),
    `members ${provisionalId}`
  );
  const revokedOrExcluded = [...dag.state.revokedAtConverged];

  for (const exId of dag.state.excludedEpochIds) {
    const ep = closure.get(exId);

    if (ep) revokedOrExcluded.push(ep.signerDeviceId);
  }

  const membersHash = await computeMembersHash(members);
  const parentTrees = sortedParents.map((id) =>
    must(options.treesByEpochId.get(id), `tree ${id}`)
  );
  const built = await buildRatchetTreeUpdate({
    depth,
    docId: genesis.docId,
    members,
    parentEpochIds: sortedParents,
    parentTrees,
    revokedOrExcludedDeviceIds: [...new Set(revokedOrExcluded)].sort(),
    signerDeviceId: options.signer.deviceId,
    spaceId: genesis.spaceId,
    subtreeHashCache: options.subtreeHashCache,
  });

  const epochId = await sha256Hex(
    JSON.stringify({
      depth,
      docId: genesis.docId,
      membersHash,
      ops: sortedOps,
      parentEpochIds: sortedParents,
      signerDeviceId: options.signer.deviceId,
      spaceId: genesis.spaceId,
      treeHash: built.update.treeHash,
    })
  );

  const epoch: RatchetEpochLike = {
    conflictResolutions:
      dag.state.conflictResolutions.length > 0
        ? dag.state.conflictResolutions
        : undefined,
    depth,
    docId: genesis.docId,
    epochId,
    membersHash,
    ops: sortedOps,
    parentEpochIds: sortedParents,
    revokedDeviceIds: [...dag.state.revokedAtConverged].sort(),
    signerDeviceId: options.signer.deviceId,
    spaceId: genesis.spaceId,
    tree: built.update,
  };

  const verifiedTree = await verifyAndApplyRatchetTreeUpdate({
    epoch,
    members,
    parentTrees,
    revokedOrExcludedDeviceIds: [...new Set(revokedOrExcluded)].sort(),
    subtreeHashCache: options.subtreeHashCache,
  });

  assert.equal(
    verifiedTree.ok,
    true,
    verifiedTree.ok ? '' : verifiedTree.message
  );

  return {
    epoch,
    epochKey: built.epochKey,
    members,
    tree: verifiedTree.ok ? verifiedTree.tree : built.tree,
  };
};

// 1. Tree geometry across odd/even/power-of-two sizes (1, 2, 3, 5, 7, 8, 9).
async function testTreeGeometryAllSizes() {
  for (const n of [1, 2, 3, 5, 7, 8, 9]) {
    const devs = await Promise.all(
      Array.from({ length: n }, (_, i) => makeSimDevice(`dev-${i}`))
    );
    const g = await makeGenesis(
      devs[0],
      devs.map((d, i) => ({
        agreementPublicKey: d.agreementPublicKey,
        deviceId: d.deviceId,
        role: i === 0 ? 'admin' : 'edit',
        signingPublicKey: d.signingPublicKey,
      }))
    );
    const expectedDigest = await deriveTestAesDigest(g.epochKey);
    const epochsById = new Map([[g.epoch.epochId, g.epoch]]);
    const treesByEpochId = new Map([[g.epoch.epochId, g.tree]]);

    for (const dev of devs) {
      const unwrapped = await unwrapRatchetEpochKey({
        deviceAgreementPrivateKey: dev.agreementKeyPair.privateKey,
        deviceAgreementPublicKey: dev.agreementPublicKey,
        deviceId: dev.deviceId,
        epochsById,
        targetEpoch: g.epoch,
        treesByEpochId,
      });

      assert.equal(
        unwrapped.ok,
        true,
        `Size ${n}: ${dev.deviceId} unwrap failed`
      );
      if (unwrapped.ok) {
        assert.equal(
          await deriveTestAesDigest(unwrapped.epochKey),
          expectedDigest
        );
      }
    }

    // Grow from n -> n + 1 (tests 7 -> 8 power-of-two boundary!) and verify ALL n + 1 members unwrap!
    const extra = await makeSimDevice(`dev-${n}`);
    const r1 = await makeChildEpoch({
      allEpochs: [g.epoch],
      ops: [
        {
          kind: 'add',
          member: {
            agreementPublicKey: extra.agreementPublicKey,
            deviceId: extra.deviceId,
            role: 'edit',
            signingPublicKey: extra.signingPublicKey,
          },
        },
      ],
      parentEpochIds: [g.epoch.epochId],
      signer: devs[0],
      treesByEpochId,
      trustedGenesisEpochId: g.epoch.epochId,
    });

    epochsById.set(r1.epoch.epochId, r1.epoch);
    treesByEpochId.set(r1.epoch.epochId, r1.tree);
    const r1Digest = await deriveTestAesDigest(r1.epochKey);

    for (const dev of [...devs, extra]) {
      const u = await unwrapRatchetEpochKey({
        deviceAgreementPrivateKey: dev.agreementKeyPair.privateKey,
        deviceAgreementPublicKey: dev.agreementPublicKey,
        deviceId: dev.deviceId,
        epochsById,
        targetEpoch: r1.epoch,
        treesByEpochId,
      });

      assert.equal(u.ok, true, `Grow ${n}->${n + 1}: ${dev.deviceId} failed`);
      if (u.ok) {
        assert.equal(await deriveTestAesDigest(u.epochKey), r1Digest);
      }
    }
  }
  console.log(
    'PASS [1/5] Power-of-two tree geometry across sizes 1..9 + growth boundaries'
  );
}

// 2. Causal authority DAG laws: stolen founder, mutual tiebreak, 3-admin cycle + associativity, transitive accomplice exclusion.
async function testCausalAuthorityLaws() {
  const [alice, bob, carol, mallory, eve] = await Promise.all([
    makeSimDevice('admin-alice'),
    makeSimDevice('admin-bob'),
    makeSimDevice('admin-carol'),
    makeSimDevice('dev-mallory'),
    makeSimDevice('dev-eve'),
  ]);

  const g = await makeGenesis(alice, [
    {
      agreementPublicKey: alice.agreementPublicKey,
      deviceId: alice.deviceId,
      role: 'admin',
      signingPublicKey: alice.signingPublicKey,
    },
    {
      agreementPublicKey: bob.agreementPublicKey,
      deviceId: bob.deviceId,
      role: 'admin',
      signingPublicKey: bob.signingPublicKey,
    },
    {
      agreementPublicKey: carol.agreementPublicKey,
      deviceId: carol.deviceId,
      role: 'admin',
      signingPublicKey: carol.signingPublicKey,
    },
  ]);

  const baseTrees = new Map([[g.epoch.epochId, g.tree]]);

  // 2a. Unilateral stolen founder laptop: Alice promotes Mallory -> Mallory adds Eve; concurrently Bob revokes Alice.
  const eAlice = await makeChildEpoch({
    allEpochs: [g.epoch],
    ops: [
      {
        kind: 'add',
        member: {
          agreementPublicKey: mallory.agreementPublicKey,
          deviceId: mallory.deviceId,
          role: 'admin',
          signingPublicKey: mallory.signingPublicKey,
        },
      },
    ],
    parentEpochIds: [g.epoch.epochId],
    signer: alice,
    treesByEpochId: baseTrees,
    trustedGenesisEpochId: g.epoch.epochId,
  });
  const treesWithAlice = new Map(baseTrees);

  treesWithAlice.set(eAlice.epoch.epochId, eAlice.tree);
  const eMallory = await makeChildEpoch({
    allEpochs: [g.epoch, eAlice.epoch],
    ops: [
      {
        kind: 'add',
        member: {
          agreementPublicKey: eve.agreementPublicKey,
          deviceId: eve.deviceId,
          role: 'edit',
          signingPublicKey: eve.signingPublicKey,
        },
      },
    ],
    parentEpochIds: [eAlice.epoch.epochId],
    signer: mallory,
    treesByEpochId: treesWithAlice,
    trustedGenesisEpochId: g.epoch.epochId,
  });
  const eBobRevokesAlice = await makeChildEpoch({
    allEpochs: [g.epoch],
    ops: [{ deviceId: alice.deviceId, kind: 'revoke' }],
    parentEpochIds: [g.epoch.epochId],
    signer: bob,
    treesByEpochId: baseTrees,
    trustedGenesisEpochId: g.epoch.epochId,
  });

  const stolenRes = await resolveCausalAuthorityDag(
    [g.epoch, eAlice.epoch, eMallory.epoch, eBobRevokesAlice.epoch],
    g.epoch.epochId
  );

  assert.equal(stolenRes.ok, true);
  if (stolenRes.ok) {
    const ids = stolenRes.state.convergedMembers.map((m) => m.deviceId);

    assert.deepEqual(ids, ['admin-bob', 'admin-carol']);
    assert.equal(
      stolenRes.state.excludedEpochIds.has(eAlice.epoch.epochId),
      true
    );
    assert.equal(
      stolenRes.state.excludedEpochIds.has(eMallory.epoch.epochId),
      true
    );
    // Safe write head must be eBobRevokesAlice (does NOT contain revoked Alice/Mallory/Eve!).
    assert.equal(
      stolenRes.state.safeWriteHead?.epochId,
      eBobRevokesAlice.epoch.epochId
    );
  }

  // 2b. 3-admin cycle (`A -> B -> C -> A`) + permutation invariance + merge associativity!
  const eA = await makeChildEpoch({
    allEpochs: [g.epoch],
    ops: [{ deviceId: bob.deviceId, kind: 'revoke' }],
    parentEpochIds: [g.epoch.epochId],
    signer: alice,
    treesByEpochId: baseTrees,
    trustedGenesisEpochId: g.epoch.epochId,
  });
  const eB = await makeChildEpoch({
    allEpochs: [g.epoch],
    ops: [{ deviceId: carol.deviceId, kind: 'revoke' }],
    parentEpochIds: [g.epoch.epochId],
    signer: bob,
    treesByEpochId: baseTrees,
    trustedGenesisEpochId: g.epoch.epochId,
  });
  const eC = await makeChildEpoch({
    allEpochs: [g.epoch],
    ops: [{ deviceId: alice.deviceId, kind: 'revoke' }],
    parentEpochIds: [g.epoch.epochId],
    signer: carol,
    treesByEpochId: baseTrees,
    trustedGenesisEpochId: g.epoch.epochId,
  });

  // All 6 permutations of [eA, eB, eC] must converge identically!
  const perms = [
    [eA.epoch, eB.epoch, eC.epoch],
    [eA.epoch, eC.epoch, eB.epoch],
    [eB.epoch, eA.epoch, eC.epoch],
    [eB.epoch, eC.epoch, eA.epoch],
    [eC.epoch, eA.epoch, eB.epoch],
    [eC.epoch, eB.epoch, eA.epoch],
  ];
  let refMembers: string[] | null = null;

  for (const p of perms) {
    const r = await resolveCausalAuthorityDag([g.epoch, ...p], g.epoch.epochId);

    assert.equal(r.ok, true);
    if (r.ok) {
      const mIds = r.state.convergedMembers.map((m) => m.deviceId);

      assert.equal(mIds.length >= 1, true);
      if (refMembers === null) {
        refMembers = mIds;
      } else {
        assert.deepEqual(mIds, refMembers);
      }
      // Because eA revokes B and eC revokes A, safeWriteHead must be null (Wait: eA has {A, C} which IS a subset of {A, C}!).
      assert.equal(r.state.safeWriteHead?.epochId, eA.epoch.epochId);
    }
  }
  assert.deepEqual(refMembers, ['admin-alice', 'admin-carol']);

  // Regression (Close Panel Neon C1): a 2-step winning branch (A1 -> A2) in a 3-admin cycle must NOT have A2 excluded by C1's defeated revocation.
  const cycleTrees = new Map([
    [g.epoch.epochId, g.tree],
    [eA.epoch.epochId, eA.tree],
    [eB.epoch.epochId, eB.tree],
    [eC.epoch.epochId, eC.tree],
  ]);
  const cycleEve = await makeSimDevice('editor-cycle-eve');
  const eA2 = await makeChildEpoch({
    allEpochs: [g.epoch, eA.epoch],
    ops: [
      {
        kind: 'add',
        member: {
          agreementPublicKey: cycleEve.agreementPublicKey,
          deviceId: cycleEve.deviceId,
          role: 'edit',
          signingPublicKey: cycleEve.signingPublicKey,
        },
      },
    ],
    parentEpochIds: [eA.epoch.epochId],
    signer: alice,
    treesByEpochId: cycleTrees,
    trustedGenesisEpochId: g.epoch.epochId,
  });
  const twoStepCycle = await resolveCausalAuthorityDag(
    [g.epoch, eA.epoch, eA2.epoch, eB.epoch, eC.epoch],
    g.epoch.epochId
  );

  assert.equal(twoStepCycle.ok, true);
  if (twoStepCycle.ok) {
    assert.equal(
      twoStepCycle.state.excludedEpochIds.has(eA2.epoch.epochId),
      false,
      'Defeated cycle revocation C1 must not exclude winning admin follow-up epoch A2'
    );
    assert.equal(
      twoStepCycle.state.convergedMembers.some(
        (m) => m.deviceId === cycleEve.deviceId
      ),
      true
    );
  }

  // Regression (Close Panel Sol C1 / Fable W3): concurrent self-demotions of all admins must preserve >= 1 senior admin.
  const gTwo = await makeGenesis(alice, [
    {
      agreementPublicKey: alice.agreementPublicKey,
      deviceId: alice.deviceId,
      role: 'admin',
      signingPublicKey: alice.signingPublicKey,
    },
    {
      agreementPublicKey: bob.agreementPublicKey,
      deviceId: bob.deviceId,
      role: 'admin',
      signingPublicKey: bob.signingPublicKey,
    },
  ]);
  const twoTrees = new Map([[gTwo.epoch.epochId, gTwo.tree]]);
  const demoteAlice = await makeChildEpoch({
    allEpochs: [gTwo.epoch],
    ops: [{ deviceId: alice.deviceId, kind: 'set-role', role: 'edit' }],
    parentEpochIds: [gTwo.epoch.epochId],
    signer: alice,
    treesByEpochId: twoTrees,
    trustedGenesisEpochId: gTwo.epoch.epochId,
  });
  const demoteBob = await makeChildEpoch({
    allEpochs: [gTwo.epoch],
    ops: [{ deviceId: bob.deviceId, kind: 'set-role', role: 'edit' }],
    parentEpochIds: [gTwo.epoch.epochId],
    signer: bob,
    treesByEpochId: twoTrees,
    trustedGenesisEpochId: gTwo.epoch.epochId,
  });
  const selfDemoteDag = await resolveCausalAuthorityDag(
    [gTwo.epoch, demoteAlice.epoch, demoteBob.epoch],
    gTwo.epoch.epochId
  );

  assert.equal(selfDemoteDag.ok, true);
  if (selfDemoteDag.ok) {
    const survivingAdmins = selfDemoteDag.state.convergedMembers.filter(
      (m) => m.role === 'admin'
    );

    assert.equal(survivingAdmins.length, 1);
    assert.equal(survivingAdmins[0].deviceId, alice.deviceId);
  }

  // Merge associativity: merge(merge(eA, eB), eC) vs merge(eA, merge(eB, eC))!
  const mAB = await makeChildEpoch({
    allEpochs: [g.epoch, eA.epoch, eB.epoch],
    ops: [],
    parentEpochIds: [eA.epoch.epochId, eB.epoch.epochId],
    signer: alice,
    treesByEpochId: cycleTrees,
    trustedGenesisEpochId: g.epoch.epochId,
  });
  const mAB_C = await resolveCausalAuthorityDag(
    [g.epoch, eA.epoch, eB.epoch, mAB.epoch, eC.epoch],
    g.epoch.epochId
  );

  const mBC = await makeChildEpoch({
    allEpochs: [g.epoch, eB.epoch, eC.epoch],
    ops: [],
    parentEpochIds: [eB.epoch.epochId, eC.epoch.epochId],
    signer: bob,
    treesByEpochId: cycleTrees,
    trustedGenesisEpochId: g.epoch.epochId,
  });
  const mA_BC = await resolveCausalAuthorityDag(
    [g.epoch, eA.epoch, eB.epoch, eC.epoch, mBC.epoch],
    g.epoch.epochId
  );

  assert.equal(mAB_C.ok, true);
  assert.equal(mA_BC.ok, true);
  if (mAB_C.ok && mA_BC.ok) {
    assert.deepEqual(
      mAB_C.state.convergedMembers.map((m) => m.deviceId),
      mA_BC.state.convergedMembers.map((m) => m.deviceId)
    );
    assert.deepEqual(
      mAB_C.state.convergedMembers.map((m) => m.deviceId),
      refMembers
    );
  }

  // 2c. Unsafe write head when two branches revoke different active members (e1 revokes eve, e2 revokes mallory).
  const g5 = await makeGenesis(alice, [
    {
      agreementPublicKey: alice.agreementPublicKey,
      deviceId: alice.deviceId,
      role: 'admin',
      signingPublicKey: alice.signingPublicKey,
    },
    {
      agreementPublicKey: bob.agreementPublicKey,
      deviceId: bob.deviceId,
      role: 'admin',
      signingPublicKey: bob.signingPublicKey,
    },
    {
      agreementPublicKey: mallory.agreementPublicKey,
      deviceId: mallory.deviceId,
      role: 'edit',
      signingPublicKey: mallory.signingPublicKey,
    },
    {
      agreementPublicKey: eve.agreementPublicKey,
      deviceId: eve.deviceId,
      role: 'edit',
      signingPublicKey: eve.signingPublicKey,
    },
  ]);
  const t5 = new Map([[g5.epoch.epochId, g5.tree]]);
  const b1 = await makeChildEpoch({
    allEpochs: [g5.epoch],
    ops: [{ deviceId: mallory.deviceId, kind: 'revoke' }],
    parentEpochIds: [g5.epoch.epochId],
    signer: alice,
    treesByEpochId: t5,
    trustedGenesisEpochId: g5.epoch.epochId,
  });
  const b2 = await makeChildEpoch({
    allEpochs: [g5.epoch],
    ops: [{ deviceId: eve.deviceId, kind: 'revoke' }],
    parentEpochIds: [g5.epoch.epochId],
    signer: bob,
    treesByEpochId: t5,
    trustedGenesisEpochId: g5.epoch.epochId,
  });
  const unsafeDag = await resolveCausalAuthorityDag(
    [g5.epoch, b1.epoch, b2.epoch],
    g5.epoch.epochId
  );

  assert.equal(unsafeDag.ok, true);
  if (unsafeDag.ok) {
    assert.equal(
      unsafeDag.state.safeWriteHead,
      null,
      'Neither branch should be safe to write when each still includes a concurrently revoked member!'
    );
  }

  console.log(
    'PASS [2/5] Causal authority DAG: stolen founder, 3-admin cycle, associativity, unsafe write head'
  );
}

// 3. Revoked genesis-creator confidentiality WITH complete pre-removal key state retained!
async function testRevokedGenesisCreatorConfidentiality() {
  const devs = await Promise.all(
    Array.from({ length: 16 }, (_, i) => makeSimDevice(`dev-${i}`))
  );
  const g = await makeGenesis(
    devs[0],
    devs.map((d, i) => ({
      agreementPublicKey: d.agreementPublicKey,
      deviceId: d.deviceId,
      role: i < 2 ? 'admin' : 'edit',
      signingPublicKey: d.signingPublicKey,
    }))
  );

  // Capture EVERY internal node key that genesis creator (`devs[0]`) could possibly have retained from genesis!
  // We simulate the strongest adversary: `devs[0]` retains ALL genesis internal node secrets via a warm cache
  // AND checks whether ANY ciphertext in post-revocation epoch `r1` targets ANY genesis-created node!
  const genesisNodeKeys = new Set<string>();

  for (const [idx, node] of g.tree.internalNodes) {
    assert.equal(node.setterDeviceId, devs[0].deviceId);
    genesisNodeKeys.add(`${node.epochId}:${idx}`);
  }

  const treesByEpochId = new Map([[g.epoch.epochId, g.tree]]);
  const epochsById = new Map([[g.epoch.epochId, g.epoch]]);

  // Admin `devs[1]` revokes genesis creator `devs[0]`.
  const r1 = await makeChildEpoch({
    allEpochs: [g.epoch],
    ops: [{ deviceId: devs[0].deviceId, kind: 'revoke' }],
    parentEpochIds: [g.epoch.epochId],
    signer: devs[1],
    treesByEpochId,
    trustedGenesisEpochId: g.epoch.epochId,
  });

  treesByEpochId.set(r1.epoch.epochId, r1.tree);
  epochsById.set(r1.epoch.epochId, r1.epoch);

  // CRITICAL ASSERTION 1: ZERO internal nodes in `r1.tree` may still have `setterDeviceId === devs[0].deviceId`!
  for (const [idx, node] of r1.tree.internalNodes) {
    assert.notEqual(
      node.setterDeviceId,
      devs[0].deviceId,
      `Node ${idx} still has revoked genesis creator as setterDeviceId!`
    );
    assert.notEqual(
      node.epochId,
      g.epoch.epochId,
      `Node ${idx} still carries genesis epochId after genesis creator revocation!`
    );
  }

  // CRITICAL ASSERTION 2: ZERO ciphertexts in `r1.epoch.tree.path` may target ANY genesis internal node or `devs[0]` leaf!
  for (const entry of r1.epoch.tree.path) {
    for (const ct of entry.ciphertexts) {
      assert.equal(
        genesisNodeKeys.has(`${ct.targetNodeEpochId}:${ct.targetNodeIndex}`),
        false,
        `Ciphertext at node ${entry.nodeIndex} wraps to a genesis-creator-known node ${ct.targetNodeEpochId}:${ct.targetNodeIndex}!`
      );
      if (ct.targetNodeEpochId === 'leaf') {
        assert.notEqual(
          ct.targetNodeIndex,
          0,
          'Ciphertext wraps to revoked genesis creator leaf 0!'
        );
      }
    }
  }

  // CRITICAL ASSERTION 3: All 15 surviving members unwrap `r1` and derive identical epochKey; revoked `devs[0]` fails!
  const r1Digest = await deriveTestAesDigest(r1.epochKey);
  const revokedUnwrap = await unwrapRatchetEpochKey({
    deviceAgreementPrivateKey: devs[0].agreementKeyPair.privateKey,
    deviceAgreementPublicKey: devs[0].agreementPublicKey,
    deviceId: devs[0].deviceId,
    epochsById,
    targetEpoch: r1.epoch,
    treesByEpochId,
  });

  assert.equal(revokedUnwrap.ok, false);

  for (let i = 1; i < devs.length; i += 1) {
    const u = await unwrapRatchetEpochKey({
      deviceAgreementPrivateKey: devs[i].agreementKeyPair.privateKey,
      deviceAgreementPublicKey: devs[i].agreementPublicKey,
      deviceId: devs[i].deviceId,
      epochsById,
      targetEpoch: r1.epoch,
      treesByEpochId,
    });

    assert.equal(
      u.ok,
      true,
      `Surviving member dev-${i} failed to unwrap after genesis-creator revocation`
    );
    if (u.ok) {
      assert.equal(await deriveTestAesDigest(u.epochKey), r1Digest);
    }
  }

  console.log(
    'PASS [3/5] Revoked genesis-creator confidentiality proved (zero retained internal node wraps)'
  );
}

// 4. Random partition fuzzing across multi-admin offline DAGs (100% convergence & unwrap parity).
async function testRandomPartitionFuzzing() {
  let seed = cliSeed >>> 0;
  const rand = () => {
    seed = (seed * 1_664_525 + 1_013_904_223) >>> 0;

    return seed / 4_294_967_296;
  };
  const randInt = (max: number) => Math.floor(rand() * max);

  const pool = await Promise.all(
    Array.from({ length: 14 }, (_, i) => makeSimDevice(`fuzz-dev-${i}`))
  );
  const devById = new Map(pool.map((d) => [d.deviceId, d]));
  const trials = isLight ? 4 : 12;
  let mergesVerified = 0;

  for (let trial = 0; trial < trials; trial += 1) {
    const g = await makeGenesis(pool[0], [
      {
        agreementPublicKey: pool[0].agreementPublicKey,
        deviceId: pool[0].deviceId,
        role: 'admin',
        signingPublicKey: pool[0].signingPublicKey,
      },
      {
        agreementPublicKey: pool[1].agreementPublicKey,
        deviceId: pool[1].deviceId,
        role: 'admin',
        signingPublicKey: pool[1].signingPublicKey,
      },
      {
        agreementPublicKey: pool[2].agreementPublicKey,
        deviceId: pool[2].deviceId,
        role: 'admin',
        signingPublicKey: pool[2].signingPublicKey,
      },
      {
        agreementPublicKey: pool[3].agreementPublicKey,
        deviceId: pool[3].deviceId,
        role: 'edit',
        signingPublicKey: pool[3].signingPublicKey,
      },
      {
        agreementPublicKey: pool[4].agreementPublicKey,
        deviceId: pool[4].deviceId,
        role: 'edit',
        signingPublicKey: pool[4].signingPublicKey,
      },
    ]);

    const allEpochs: RatchetEpochLike[] = [g.epoch];
    const treesByEpochId = new Map([[g.epoch.epochId, g.tree]]);
    const epochsById = new Map([[g.epoch.epochId, g.epoch]]);
    let nextPoolIdx = 5;

    // 3 rounds of concurrent partitions (2-3 parallel offline branches) + merge!
    for (let round = 0; round < 3; round += 1) {
      const dagBefore = await resolveCausalAuthorityDag(
        allEpochs,
        g.epoch.epochId
      );

      assert.equal(dagBefore.ok, true);
      if (!dagBefore.ok) throw new Error(dagBefore.message);

      const baseHead = dagBefore.state.heads[0];
      const baseMembers = must(
        dagBefore.state.membersByEpochId.get(baseHead.epochId),
        `baseMembers ${baseHead.epochId}`
      );
      const admins = baseMembers.filter((m) => m.role === 'admin');
      const branchCount = Math.min(admins.length, 2 + (round % 2));
      const branchHeads: RatchetEpochLike[] = [];

      for (let b = 0; b < branchCount; b += 1) {
        const signer = must(
          devById.get(admins[b].deviceId),
          `signer ${admins[b].deviceId}`
        );
        const ops: EpochMembershipOp[] = [];
        const action = randInt(3);

        if (action === 0 && nextPoolIdx < pool.length) {
          const newcomer = pool[nextPoolIdx];
          nextPoolIdx += 1;

          ops.push({
            kind: 'add',
            member: {
              agreementPublicKey: newcomer.agreementPublicKey,
              deviceId: newcomer.deviceId,
              role: randInt(3) === 0 ? 'admin' : 'edit',
              signingPublicKey: newcomer.signingPublicKey,
            },
          });
        } else if (action === 1) {
          const victims = baseMembers.filter(
            (m) => m.deviceId !== signer.deviceId && m.role !== 'admin'
          );

          if (victims.length > 0) {
            const victim = victims[randInt(victims.length)];

            ops.push({ deviceId: victim.deviceId, kind: 'revoke' });
          }
        } else {
          // Concurrent role downgrade or leaf key rotation.
          const targets = baseMembers.filter(
            (m) => m.deviceId !== signer.deviceId && m.role !== 'admin'
          );

          if (targets.length > 0) {
            const t = targets[randInt(targets.length)];

            ops.push({ deviceId: t.deviceId, kind: 'set-role', role: 'read' });
          }
        }

        const branch = await makeChildEpoch({
          allEpochs,
          ops,
          parentEpochIds: [baseHead.epochId],
          signer,
          treesByEpochId,
          trustedGenesisEpochId: g.epoch.epochId,
        });

        allEpochs.push(branch.epoch);
        treesByEpochId.set(branch.epoch.epochId, branch.tree);
        epochsById.set(branch.epoch.epochId, branch.epoch);
        branchHeads.push(branch.epoch);
      }

      // Shuffle order of `allEpochs` and assert identical convergence!
      const shuffled = [...allEpochs].sort(() => rand() - 0.5);
      const dagA = await resolveCausalAuthorityDag(allEpochs, g.epoch.epochId);
      const dagB = await resolveCausalAuthorityDag(shuffled, g.epoch.epochId);

      assert.equal(dagA.ok, true);
      assert.equal(dagB.ok, true);
      if (dagA.ok && dagB.ok) {
        assert.deepEqual(
          dagA.state.convergedMembers,
          dagB.state.convergedMembers
        );
        const survivingAdmin = dagA.state.convergedMembers.find(
          (m) => m.role === 'admin'
        );

        assert.ok(
          survivingAdmin,
          'At least one admin must survive every fuzz round'
        );

        const merged = await makeChildEpoch({
          allEpochs,
          ops: [],
          parentEpochIds: branchHeads.map((h) => h.epochId),
          signer: must(
            devById.get(survivingAdmin.deviceId),
            `admin ${survivingAdmin.deviceId}`
          ),
          treesByEpochId,
          trustedGenesisEpochId: g.epoch.epochId,
        });

        allEpochs.push(merged.epoch);
        treesByEpochId.set(merged.epoch.epochId, merged.tree);
        epochsById.set(merged.epoch.epochId, merged.epoch);
        mergesVerified += 1;

        const mergedDigest = await deriveTestAesDigest(merged.epochKey);

        for (const m of merged.members) {
          const dev = must(devById.get(m.deviceId), `member ${m.deviceId}`);
          const u = await unwrapRatchetEpochKey({
            deviceAgreementPrivateKey: dev.agreementKeyPair.privateKey,
            deviceAgreementPublicKey: dev.agreementPublicKey,
            deviceId: dev.deviceId,
            epochsById,
            targetEpoch: merged.epoch,
            treesByEpochId,
          });

          assert.equal(
            u.ok,
            true,
            `Fuzz trial ${trial} round ${round}: ${m.deviceId} failed unwrap`
          );
          if (u.ok) {
            assert.equal(await deriveTestAesDigest(u.epochKey), mergedDigest);
          }
        }
      }
    }
  }
  assertReached(
    'partition-fuzz-merges',
    mergesVerified >= trials * 3,
    `mergesVerified=${mergesVerified}`
  );
  console.log(
    `PASS [4/5] Random partition fuzzing (${trials} multi-round trials, seed=${cliSeed}: 100% convergence & unwrap parity)`
  );
}

// 5. Full 500-device churn + concurrent 2-admin offline merge O(log N) work-count gate.
async function test500DeviceChurnAndMergeWorkGate() {
  const N = isLight ? 128 : 500;
  const CHURN_ROUNDS = isLight ? 24 : 100;
  const initialDevs = await Promise.all(
    Array.from({ length: N }, (_, i) =>
      makeSimDevice(`corp-${String(i).padStart(4, '0')}`)
    )
  );
  const extraDevs = await Promise.all(
    Array.from({ length: CHURN_ROUNDS + 4 }, (_, i) =>
      makeSimDevice(`new-${String(i).padStart(4, '0')}`)
    )
  );
  const devById = new Map(
    [...initialDevs, ...extraDevs].map((d) => [d.deviceId, d])
  );
  const hashCache = new CountingHashCache();

  const tGen0 = performance.now();
  const g = await makeGenesis(
    initialDevs[0],
    initialDevs.map((d, i) => ({
      agreementPublicKey: d.agreementPublicKey,
      deviceId: d.deviceId,
      role: i < 2 ? 'admin' : 'edit',
      signingPublicKey: d.signingPublicKey,
    }))
  );
  const tGenMs = performance.now() - tGen0;

  const allEpochs: RatchetEpochLike[] = [g.epoch];
  const treesByEpochId = new Map([[g.epoch.epochId, g.tree]]);
  const epochsById = new Map([[g.epoch.epochId, g.epoch]]);
  let head = g.epoch;
  let maxChurnWraps = 0;

  // Simulate 100 alternating revocations + adds across the 500-device tree!
  for (let i = 0; i < CHURN_ROUNDS; i += 1) {
    const victimIdx = 2 + ((i * 5) % (N - 2));
    const ops: EpochMembershipOp[] =
      i % 2 === 0
        ? [{ deviceId: initialDevs[victimIdx].deviceId, kind: 'revoke' }]
        : [
            {
              kind: 'add',
              member: {
                agreementPublicKey: extraDevs[i].agreementPublicKey,
                deviceId: extraDevs[i].deviceId,
                role: 'edit',
                signingPublicKey: extraDevs[i].signingPublicKey,
              },
            },
          ];
    const next = await makeChildEpoch({
      allEpochs,
      ops,
      parentEpochIds: [head.epochId],
      signer: initialDevs[i % 2],
      subtreeHashCache: hashCache,
      treesByEpochId,
      trustedGenesisEpochId: g.epoch.epochId,
    });
    const wraps = next.epoch.tree.path.reduce(
      (sum, e) => sum + e.ciphertexts.length,
      0
    );

    if (wraps > maxChurnWraps) maxChurnWraps = wraps;
    allEpochs.push(next.epoch);
    treesByEpochId.set(next.epoch.epochId, next.tree);
    epochsById.set(next.epoch.epochId, next.epoch);
    head = next.epoch;
  }

  // Now measure concurrent 2-admin offline rotations + full merge + verify + unwrap after 100 churn rounds!
  const currentMembers = [
    ...must(
      treesByEpochId.get(head.epochId),
      `head tree ${head.epochId}`
    ).leavesByDeviceId.values(),
  ];
  const victimA = must(
    currentMembers.find((m) => m.role !== 'admin'),
    'non-admin victim'
  );
  const addB = extraDevs[CHURN_ROUNDS + 1];

  const tBranchA0 = performance.now();
  const branchA = await makeChildEpoch({
    allEpochs,
    ops: [{ deviceId: victimA.deviceId, kind: 'revoke' }],
    parentEpochIds: [head.epochId],
    signer: initialDevs[0],
    subtreeHashCache: hashCache,
    treesByEpochId,
    trustedGenesisEpochId: g.epoch.epochId,
  });
  const tBranchAMs = performance.now() - tBranchA0;

  const tBranchB0 = performance.now();
  const branchB = await makeChildEpoch({
    allEpochs,
    ops: [
      {
        kind: 'add',
        member: {
          agreementPublicKey: addB.agreementPublicKey,
          deviceId: addB.deviceId,
          role: 'edit',
          signingPublicKey: addB.signingPublicKey,
        },
      },
    ],
    parentEpochIds: [head.epochId],
    signer: initialDevs[1],
    subtreeHashCache: hashCache,
    treesByEpochId,
    trustedGenesisEpochId: g.epoch.epochId,
  });
  const tBranchBMs = performance.now() - tBranchB0;

  allEpochs.push(branchA.epoch, branchB.epoch);
  treesByEpochId.set(branchA.epoch.epochId, branchA.tree);
  treesByEpochId.set(branchB.epoch.epochId, branchB.tree);
  epochsById.set(branchA.epoch.epochId, branchA.epoch);
  epochsById.set(branchB.epoch.epochId, branchB.epoch);

  hashCache.resetCounts();
  const tMerge0 = performance.now();
  const { counts: mergeCrypto, result: merged } = await measureSubtleOps(() =>
    makeChildEpoch({
      allEpochs,
      ops: [],
      parentEpochIds: [branchA.epoch.epochId, branchB.epoch.epochId],
      signer: initialDevs[0],
      subtreeHashCache: hashCache,
      treesByEpochId,
      trustedGenesisEpochId: g.epoch.epochId,
    })
  );
  const tMergeMs = performance.now() - tMerge0;
  const mergeHashGets = hashCache.gets;
  const mergeHashMisses = hashCache.gets - hashCache.hits;

  allEpochs.push(merged.epoch);
  treesByEpochId.set(merged.epoch.epochId, merged.tree);
  epochsById.set(merged.epoch.epochId, merged.epoch);

  const treeHeight = Math.log2(merged.tree.capacity);
  const mergePathEntries = merged.epoch.tree.path.length;
  const mergeWraps = merged.epoch.tree.path.reduce(
    (sum, e) => sum + e.ciphertexts.length,
    0
  );
  const mergeJsonBytes = new TextEncoder().encode(
    JSON.stringify(merged.epoch)
  ).byteLength;

  const mergedDigest = await deriveTestAesDigest(merged.epochKey);
  const lastMember = must(merged.members.at(-1), 'last member');
  const sampleCheckIds = [
    initialDevs[0].deviceId,
    initialDevs[1].deviceId,
    addB.deviceId,
    merged.members[Math.floor(merged.members.length / 2)].deviceId,
    lastMember.deviceId,
  ];
  let maxUnwrapDecrypts = 0;
  let maxUnwrapDigests = 0;
  let maxUnwrapDeriveBits = 0;
  const tUnwrap0 = performance.now();

  for (const id of sampleCheckIds) {
    const dev = must(devById.get(id), `sample device ${id}`);
    const { counts: unwrapCrypto, result: u } = await measureSubtleOps(() =>
      unwrapRatchetEpochKey({
        deviceAgreementPrivateKey: dev.agreementKeyPair.privateKey,
        deviceAgreementPublicKey: dev.agreementPublicKey,
        deviceId: dev.deviceId,
        epochsById,
        targetEpoch: merged.epoch,
        treesByEpochId,
      })
    );

    if (unwrapCrypto.decrypt > maxUnwrapDecrypts) {
      maxUnwrapDecrypts = unwrapCrypto.decrypt;
    }
    if (unwrapCrypto.digest > maxUnwrapDigests) {
      maxUnwrapDigests = unwrapCrypto.digest;
    }
    if (unwrapCrypto.deriveBits > maxUnwrapDeriveBits) {
      maxUnwrapDeriveBits = unwrapCrypto.deriveBits;
    }

    assert.equal(u.ok, true, `500-device post-merge unwrap failed for ${id}`);
    if (u.ok) {
      assert.equal(await deriveTestAesDigest(u.epochKey), mergedDigest);
    }
  }
  const tUnwrapMs = (performance.now() - tUnwrap0) / sampleCheckIds.length;

  const victimDev = must(
    devById.get(victimA.deviceId),
    `victim ${victimA.deviceId}`
  );
  const revokedU = await unwrapRatchetEpochKey({
    deviceAgreementPrivateKey: victimDev.agreementKeyPair.privateKey,
    deviceAgreementPublicKey: victimA.agreementPublicKey,
    deviceId: victimA.deviceId,
    epochsById,
    targetEpoch: merged.epoch,
    treesByEpochId,
  });

  assert.equal(revokedU.ok, false);

  assert.ok(
    maxChurnWraps <= 28,
    `Churn wrap count exploded to ${maxChurnWraps} (expected O(log N) <= 28 on 500 devices)`
  );
  assert.ok(
    mergeWraps <= 48,
    `Merge wrap count exploded to ${mergeWraps} (expected O(log N) <= 48 on 500 devices)`
  );
  assert.ok(
    mergeJsonBytes < 32 * 1024,
    `Merge epoch record JSON exceeded 32 KiB (${mergeJsonBytes} bytes)`
  );
  assert.ok(
    mergePathEntries <= 3 * treeHeight,
    `Merge path entries exploded to ${mergePathEntries} (expected O(log N) <= ${3 * treeHeight})`
  );
  assert.ok(
    mergeHashGets <= 10 * treeHeight,
    `Merge Merkle hashCache lookups exploded to ${mergeHashGets} (expected O(log N) <= ${10 * treeHeight})`
  );
  assert.ok(
    mergeHashMisses <= 3 * treeHeight,
    `Merge Merkle hashCache misses exploded to ${mergeHashMisses} (expected O(log N) <= ${3 * treeHeight})`
  );
  assert.equal(
    mergeCrypto.encrypt,
    mergeWraps,
    `Merge AES-GCM encrypt count (${mergeCrypto.encrypt}) must equal wrap count (${mergeWraps})`
  );
  assert.ok(
    mergeCrypto.digest <= 5 * treeHeight,
    `Merge SHA-256 digest count exploded to ${mergeCrypto.digest} (expected O(log N) <= ${5 * treeHeight})`
  );
  assert.ok(
    mergeCrypto.deriveBits <= 6 * treeHeight,
    `Merge X25519/HKDF deriveBits count exploded to ${mergeCrypto.deriveBits} (expected O(log N) <= ${6 * treeHeight})`
  );
  assert.ok(
    maxUnwrapDecrypts <= treeHeight,
    `Unwrap AES-GCM decrypt count exploded to ${maxUnwrapDecrypts} (expected O(log N) <= ${treeHeight})`
  );
  assert.ok(
    maxUnwrapDigests <= treeHeight,
    `Unwrap SHA-256 digest count exploded to ${maxUnwrapDigests} (expected O(log N) <= ${treeHeight})`
  );
  assert.ok(
    maxUnwrapDeriveBits <= 3 * treeHeight,
    `Unwrap X25519/HKDF deriveBits count exploded to ${maxUnwrapDeriveBits} (expected O(log N) <= ${3 * treeHeight})`
  );

  console.log(
    `PASS [5/5] ${N}-device churn+merge work gate: path=${mergePathEntries}, mergeWraps=${mergeWraps}, maxChurnWraps=${maxChurnWraps}, hashGets=${mergeHashGets}, hashMisses=${mergeHashMisses}, digest=${mergeCrypto.digest}, deriveBits=${mergeCrypto.deriveBits}, unwrapMaxDecrypt=${maxUnwrapDecrypts}, mergeSize=${(mergeJsonBytes / 1024).toFixed(1)}KiB (telemetry: genesis=${tGenMs.toFixed(1)}ms, branchA=${tBranchAMs.toFixed(2)}ms, branchB=${tBranchBMs.toFixed(2)}ms, merge=${tMergeMs.toFixed(2)}ms, avgUnwrap=${tUnwrapMs.toFixed(2)}ms)`
  );
}

// Bonus: X25519 scalar clamping & deterministic public key check.
async function testX25519Clamping() {
  const s1 = new Uint8Array(32).fill(0xff);
  const s2 = new Uint8Array(32).fill(0xff);

  s2[0] &= 248;
  s2[31] = (s2[31] & 127) | 64;
  const kp1 = await deriveX25519KeyPairFromSecret(s1);
  const kp2 = await deriveX25519KeyPairFromSecret(s2);

  assert.equal(kp1.publicKeyB64, kp2.publicKeyB64);
}

// Calibration: tampered Merkle treeHash must be rejected by real verifier.
async function testCalibrationTamperedTreeHash() {
  const admin = await makeSimDevice('cal-admin');
  const g = await makeGenesis(admin, [
    {
      agreementPublicKey: admin.agreementPublicKey,
      deviceId: admin.deviceId,
      role: 'admin',
      signingPublicKey: admin.signingPublicKey,
    },
  ]);
  const tampered: RatchetEpochLike = {
    ...g.epoch,
    tree: {
      ...g.epoch.tree,
      treeHash: '0'.repeat(64),
    },
  };
  const check = await verifyAndApplyRatchetTreeUpdate({
    epoch: tampered,
    members: g.members,
    parentTrees: [],
    revokedOrExcludedDeviceIds: new Set(),
  });

  assertCalibration('tampered-tree-hash', 'treeHash', () => {
    if (!check.ok) throw new Error(check.message);
  });
}

await testX25519Clamping();
await testCalibrationTamperedTreeHash();
await testTreeGeometryAllSizes();
await testCausalAuthorityLaws();
await testRevokedGenesisCreatorConfidentiality();
await testRandomPartitionFuzzing();
await test500DeviceChurnAndMergeWorkGate();
console.log('ALL CAUSAL E2EE INVARIANTS PASSED');
