import assert from 'node:assert/strict';

import {
  packWireV4Async,
  unpackWireV4Async,
} from '../../../packages/platejs/src/vnext/sync/index';
import {
  buildRatchetTreeUpdate,
  computeMembersHash,
  createEpochAeadCipher,
  decryptAeadPayload,
  deriveX25519KeyPairFromSecret,
  encryptAeadPayload,
  type EpochMembershipOp,
  fromBase64Url,
  generateEd25519KeyPair,
  isPowerOfTwo,
  nextPowerOfTwo,
  type RatchetEpochLike,
  type RatchetEpochMember,
  type ReconstructedRatchetTree,
  signRatchetEpoch,
  sortMembershipOps,
  toBase64Url,
  unwrapRatchetEpochKey,
  verifyAndApplyRatchetTreeUpdate,
} from '../../../packages/platejs/src/vnext/sync/local/index';
import { must, type SuiteCases } from './helpers';

export interface SimDevice {
  readonly agreementKeyPair: CryptoKeyPair;
  readonly agreementPublicKey: string;
  readonly deviceId: string;
  readonly signingPrivateKey: CryptoKey;
  readonly signingPublicKey: string;
}

export async function makeSimDevice(deviceId: string): Promise<SimDevice> {
  const [agreementKeyPair, sigKp] = await Promise.all([
    crypto.subtle.generateKey('X25519', false, ['deriveBits']),
    generateEd25519KeyPair(),
  ]);
  const rawPub = new Uint8Array(
    await crypto.subtle.exportKey('raw', agreementKeyPair.publicKey)
  );
  return {
    agreementKeyPair,
    agreementPublicKey: toBase64Url(rawPub),
    deviceId,
    signingPrivateKey: sigKp.privateKey,
    signingPublicKey: sigKp.publicKeyRaw,
  };
}

async function epochKeyFingerprint(epochKey: CryptoKey): Promise<string> {
  const aes = await crypto.subtle.deriveKey(
    {
      hash: 'SHA-256',
      info: new TextEncoder().encode('fp'),
      name: 'HKDF',
      salt: new Uint8Array(16).fill(1),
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
      new TextEncoder().encode('probe')
    )
  );
  return toBase64Url(ct);
}

async function sha256Str(s: string): Promise<string> {
  const d = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  );
  return [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function createSignedEpoch(params: {
  readonly depth: number;
  readonly docId?: string;
  readonly hashCache?: Map<string, string>;
  readonly members: readonly RatchetEpochMember[];
  readonly ops: readonly EpochMembershipOp[];
  readonly parentEpochIds: readonly string[];
  readonly parentTrees: readonly ReconstructedRatchetTree[];
  readonly revokedDeviceIds?: readonly string[];
  readonly signer: SimDevice;
  readonly spaceId?: string;
}): Promise<{
  readonly epoch: RatchetEpochLike;
  readonly epochKey: CryptoKey;
  readonly tree: ReconstructedRatchetTree;
}> {
  const spaceId = params.spaceId ?? 'space-m2';
  const docId = params.docId ?? 'doc-m2';
  const revoked = params.revokedDeviceIds ?? [];
  const membersHash = await computeMembersHash(params.members);
  const built = await buildRatchetTreeUpdate({
    depth: params.depth,
    docId,
    hashCache: params.hashCache,
    members: params.members,
    parentEpochIds: params.parentEpochIds,
    parentTrees: params.parentTrees,
    revokedOrExcludedDeviceIds: revoked,
    signerDeviceId: params.signer.deviceId,
    spaceId,
  });
  const sortedOps = sortMembershipOps(params.ops);
  const epochId = await sha256Str(
    JSON.stringify({
      depth: params.depth,
      docId,
      membersHash,
      ops: sortedOps,
      parentEpochIds: params.parentEpochIds.slice().sort(),
      signerDeviceId: params.signer.deviceId,
      spaceId,
      treeHash: built.update.treeHash,
    })
  );
  const unsigned: RatchetEpochLike = {
    depth: params.depth,
    docId,
    epochId,
    membersHash,
    ops: sortedOps,
    parentEpochIds: params.parentEpochIds,
    revokedDeviceIds: revoked,
    signerDeviceId: params.signer.deviceId,
    spaceId,
    tree: built.update,
  };
  const signature = await signRatchetEpoch(
    unsigned,
    params.signer.signingPrivateKey
  );
  const epoch: RatchetEpochLike = { ...unsigned, signature };
  const verified = await verifyAndApplyRatchetTreeUpdate({
    epoch,
    hashCache: params.hashCache,
    members: params.members,
    parentTrees: params.parentTrees,
    requireSignature: true,
    revokedOrExcludedDeviceIds: revoked,
  });
  assert.equal(verified.ok, true, verified.ok ? '' : verified.message);
  return {
    epoch,
    epochKey: built.epochKey,
    tree: verified.ok ? verified.tree : built.tree,
  };
}

export function makeMockDagEpoch(params: {
  readonly depth: number;
  readonly id: string;
  readonly ops: readonly EpochMembershipOp[];
  readonly parents: readonly string[];
  readonly signer: string;
}): RatchetEpochLike {
  return {
    depth: params.depth,
    docId: 'doc-dag',
    epochId: params.id,
    membersHash: 'm',
    ops: params.ops,
    parentEpochIds: params.parents,
    revokedDeviceIds: [],
    signerDeviceId: params.signer,
    spaceId: 'space-dag',
    tree: {
      activeRootIndex: 0,
      capacity: 1,
      path: [],
      senderLeafIndex: 0,
      treeHash: 't',
    },
  };
}

export const causalE2eeTests: SuiteCases = [
  [
    'Third-eye Repro: Ed25519 signatures, RFC 7748 X25519 clamping, Encrypt-then-Sign AEAD wired via createEpochAeadCipher, rejects 1-byte IV and zero salt',
    async () => {
      // RFC 7748 clamping check
      const s1 = new Uint8Array(32).fill(0xff);
      const s2 = new Uint8Array(32).fill(0xff);
      s2[0] &= 248;
      s2[31] = (s2[31] & 127) | 64;
      const kp1 = await deriveX25519KeyPairFromSecret(s1);
      const kp2 = await deriveX25519KeyPairFromSecret(s2);
      assert.equal(kp1.publicKeyRaw, kp2.publicKeyRaw);
      await assert.rejects(() =>
        deriveX25519KeyPairFromSecret(new Uint8Array(32))
      );

      const [devA, devB] = await Promise.all([
        makeSimDevice('A'),
        makeSimDevice('B'),
      ]);
      const members: RatchetEpochMember[] = [
        {
          agreementPublicKey: devA.agreementPublicKey,
          deviceId: 'A',
          leafIndex: 0,
          role: 'admin',
          signingPublicKey: devA.signingPublicKey,
        },
        {
          agreementPublicKey: devB.agreementPublicKey,
          deviceId: 'B',
          leafIndex: 1,
          role: 'edit',
          signingPublicKey: devB.signingPublicKey,
        },
      ];
      const ep0 = await createSignedEpoch({
        depth: 0,
        members,
        ops: members.map((m) => ({ kind: 'add', member: m })),
        parentEpochIds: [],
        parentTrees: [],
        signer: devA,
      });

      // Forged Ed25519 signature rejected
      const forgedEpoch: RatchetEpochLike = {
        ...ep0.epoch,
        signature: toBase64Url(new Uint8Array(64).fill(7)),
      };
      const forgedCheck = await verifyAndApplyRatchetTreeUpdate({
        epoch: forgedEpoch,
        members,
        parentTrees: [],
        requireSignature: true,
        revokedOrExcludedDeviceIds: [],
      });
      assert.equal(forgedCheck.ok, false);

      // Wired async WebCrypto transport cipher (Encrypt-then-Sign + 128-bit random HKDF salt)
      const cipherA = createEpochAeadCipher(ep0.epochKey, {
        expectedSignerPublicKey: devA.signingPublicKey,
        signingPrivateKey: devA.signingPrivateKey,
      });
      const packed = await packWireV4Async({
        actorId: 'A',
        baseRevision: 0,
        cipher: cipherA,
        clientSeq: 1,
        steps: [
          {
            insert: 'secret',
            kind: 'spliceText',
            offset: 0,
            path: [0, 0],
            removed: '',
          },
        ],
      });
      const unpacked = await unpackWireV4Async(packed, cipherA);
      assert.equal(unpacked.length, 1);

      // 1-byte IV and all-zero salt strictly rejected
      const validEnc = await encryptAeadPayload(
        ep0.epochKey,
        'aad',
        'hello',
        devA.signingPrivateKey
      );
      assert.equal(
        await decryptAeadPayload(
          ep0.epochKey,
          'aad',
          validEnc,
          devA.signingPublicKey
        ),
        'hello'
      );
      await assert.rejects(() =>
        decryptAeadPayload(ep0.epochKey, 'aad', {
          ...validEnc,
          iv: toBase64Url(new Uint8Array([1])),
        })
      );
      await assert.rejects(() =>
        decryptAeadPayload(ep0.epochKey, 'aad', {
          ...validEnc,
          salt: toBase64Url(new Uint8Array(16)),
        })
      );
    },
  ],
  [
    'Third-eye Repro: rejects empty ciphertexts: [] lockout and forged entry.publicKey on unwrap, succeeds on 4-device multi-epoch unwrap',
    async () => {
      const [devA, devB, devC, devD] = await Promise.all([
        makeSimDevice('A'),
        makeSimDevice('B'),
        makeSimDevice('C'),
        makeSimDevice('D'),
      ]);
      const members0: RatchetEpochMember[] = [devA, devB, devC, devD].map(
        (d, i) => ({
          agreementPublicKey: d.agreementPublicKey,
          deviceId: d.deviceId,
          leafIndex: i,
          role: i % 2 === 0 ? 'admin' : 'edit',
          signingPublicKey: d.signingPublicKey,
        })
      );

      const ep0 = await createSignedEpoch({
        depth: 0,
        members: members0,
        ops: members0.map((m) => ({ kind: 'add', member: m })),
        parentEpochIds: [],
        parentTrees: [],
        signer: devA,
      });

      // Empty ciphertexts: [] lockout MUST fail verification
      const emptyCtEpoch: RatchetEpochLike = {
        ...ep0.epoch,
        signature: undefined,
        tree: {
          ...ep0.epoch.tree,
          path: ep0.epoch.tree.path.map((entry, idx) =>
            idx === 0 ? { ...entry, ciphertexts: [] } : entry
          ),
        },
      };
      const emptyCheck = await verifyAndApplyRatchetTreeUpdate({
        epoch: emptyCtEpoch,
        members: members0,
        parentTrees: [],
        revokedOrExcludedDeviceIds: [],
      });
      assert.equal(emptyCheck.ok, false);

      // Forged entry.publicKey MUST fail unwrap
      const forgedPubEpoch: RatchetEpochLike = {
        ...ep0.epoch,
        tree: {
          ...ep0.epoch.tree,
          path: ep0.epoch.tree.path.map((entry, idx) =>
            idx === 0
              ? { ...entry, publicKey: toBase64Url(new Uint8Array(32).fill(9)) }
              : entry
          ),
        },
      };
      await assert.rejects(() =>
        unwrapRatchetEpochKey({
          agreementPrivateKey: devA.agreementKeyPair.privateKey,
          deviceId: 'A',
          epoch: forgedPubEpoch,
          tree: ep0.tree,
        })
      );

      // Valid multi-epoch unwrap when different admin C revokes D
      const members1 = members0.filter((m) => m.deviceId !== 'D');
      const ep1 = await createSignedEpoch({
        depth: 1,
        members: members1,
        ops: [{ deviceId: 'D', kind: 'revoke' }],
        parentEpochIds: [ep0.epoch.epochId],
        parentTrees: [ep0.tree],
        revokedDeviceIds: ['D'],
        signer: devC,
      });
      const expectedFp1 = await epochKeyFingerprint(ep1.epochKey);
      const epochsById = new Map([
        [ep0.epoch.epochId, ep0.epoch],
        [ep1.epoch.epochId, ep1.epoch],
      ]);
      const treesByEpochId = new Map([
        [ep0.epoch.epochId, ep0.tree],
        [ep1.epoch.epochId, ep1.tree],
      ]);

      for (const dev of [devA, devB, devC]) {
        const k1 = await unwrapRatchetEpochKey({
          agreementPrivateKey: dev.agreementKeyPair.privateKey,
          deviceId: dev.deviceId,
          epoch: ep1.epoch,
          epochsById,
          tree: ep1.tree,
          treesByEpochId,
        });
        assert.equal(await epochKeyFingerprint(k1), expectedFp1);
      }
      await assert.rejects(() =>
        unwrapRatchetEpochKey({
          agreementPrivateKey: devD.agreementKeyPair.privateKey,
          deviceId: 'D',
          epoch: ep1.epoch,
          epochsById,
          tree: ep1.tree,
          treesByEpochId,
        })
      );
    },
  ],
  [
    '64-device warm Merkle digest gate (<=30) + 500-device churn+merge O(log N) work-count gate (<=48 wraps)',
    async () => {
      const measure = async <T>(fn: () => Promise<T>) => {
        const { subtle } = crypto;
        const origDigest = subtle.digest.bind(subtle);
        const origEncrypt = subtle.encrypt.bind(subtle);
        let digests = 0;
        let encrypts = 0;
        subtle.digest = (...args: Parameters<SubtleCrypto['digest']>) => {
          digests += 1;
          return origDigest(...args);
        };
        subtle.encrypt = (...args: Parameters<SubtleCrypto['encrypt']>) => {
          encrypts += 1;
          return origEncrypt(...args);
        };
        try {
          const result = await fn();
          return { digests, encrypts, result };
        } finally {
          subtle.digest = origDigest;
          subtle.encrypt = origEncrypt;
        }
      };

      const makePool = async (n: number) => {
        const out: SimDevice[] = [];
        for (let i = 0; i < n; i += 1) {
          out.push(await makeSimDevice(`dev-${String(i).padStart(4, '0')}`));
        }
        return out;
      };

      // Warm 64-device single update <= 30 SHA-256 digests
      {
        const devs64 = await makePool(64);
        const members64: RatchetEpochMember[] = devs64.map((d, i) => ({
          agreementPublicKey: d.agreementPublicKey,
          deviceId: d.deviceId,
          leafIndex: i,
          role: i < 2 ? 'admin' : 'edit',
          signingPublicKey: d.signingPublicKey,
        }));
        const cache = new Map<string, string>();
        const ep0 = await createSignedEpoch({
          depth: 0,
          docId: 'doc-64',
          hashCache: cache,
          members: members64,
          ops: [],
          parentEpochIds: [],
          parentTrees: [],
          signer: devs64[0],
          spaceId: 'space-64',
        });
        await buildRatchetTreeUpdate({
          depth: 1,
          docId: 'doc-64',
          epochId: 'ep1-64',
          hashCache: cache,
          members: members64.filter((m) => m.leafIndex !== 63),
          parentEpochIds: [ep0.epoch.epochId],
          parentTrees: [ep0.tree],
          revokedOrExcludedDeviceIds: [devs64[63].deviceId],
          signerDeviceId: devs64[1].deviceId,
          spaceId: 'space-64',
        });
        const { digests } = await measure(() =>
          buildRatchetTreeUpdate({
            depth: 2,
            docId: 'doc-64',
            epochId: 'ep2-64',
            hashCache: cache,
            members: members64.filter((m) => m.leafIndex < 62),
            parentEpochIds: [ep0.epoch.epochId],
            parentTrees: [ep0.tree],
            revokedOrExcludedDeviceIds: [
              devs64[63].deviceId,
              devs64[62].deviceId,
            ],
            signerDeviceId: devs64[1].deviceId,
            spaceId: 'space-64',
          })
        );
        assert.ok(
          digests > 0 && digests <= 30,
          `Warm 64-device digests=${digests} (expected 1..30)`
        );
      }

      // 500-device churn + 2-admin merge <= 48 wraps
      const N = 500;
      const pool = await makePool(N + 2);
      const initialMembers: RatchetEpochMember[] = pool
        .slice(0, N)
        .map((d, i) => ({
          agreementPublicKey: d.agreementPublicKey,
          deviceId: d.deviceId,
          leafIndex: i,
          role: i < 2 ? 'admin' : 'edit',
          signingPublicKey: d.signingPublicKey,
        }));
      const byId = new Map(pool.map((d) => [d.deviceId, d]));
      const cache500 = new Map<string, string>();

      const gen = await createSignedEpoch({
        depth: 0,
        docId: 'doc-500',
        hashCache: cache500,
        members: initialMembers,
        ops: [],
        parentEpochIds: [],
        parentTrees: [],
        signer: pool[0],
        spaceId: 'space-500',
      });
      const victimA = initialMembers[10];
      const addA = pool[N];
      const membersA = [
        ...initialMembers.filter((m) => m.leafIndex !== 10),
        {
          agreementPublicKey: addA.agreementPublicKey,
          deviceId: addA.deviceId,
          leafIndex: 10,
          role: 'edit' as const,
          signingPublicKey: addA.signingPublicKey,
        },
      ].sort((a, b) => a.leafIndex - b.leafIndex);
      const brA = await createSignedEpoch({
        depth: 1,
        docId: 'doc-500',
        hashCache: cache500,
        members: membersA,
        ops: [],
        parentEpochIds: [gen.epoch.epochId],
        parentTrees: [gen.tree],
        revokedDeviceIds: [victimA.deviceId],
        signer: pool[0],
        spaceId: 'space-500',
      });

      const victimB = initialMembers[400];
      const addB = pool[N + 1];
      const membersB = [
        ...initialMembers.filter((m) => m.leafIndex !== 400),
        {
          agreementPublicKey: addB.agreementPublicKey,
          deviceId: addB.deviceId,
          leafIndex: 400,
          role: 'edit' as const,
          signingPublicKey: addB.signingPublicKey,
        },
      ].sort((a, b) => a.leafIndex - b.leafIndex);
      const brB = await createSignedEpoch({
        depth: 1,
        docId: 'doc-500',
        hashCache: cache500,
        members: membersB,
        ops: [],
        parentEpochIds: [gen.epoch.epochId],
        parentTrees: [gen.tree],
        revokedDeviceIds: [victimB.deviceId],
        signer: pool[1],
        spaceId: 'space-500',
      });

      const mergedMembers = [
        ...initialMembers.filter(
          (m) => m.leafIndex !== 10 && m.leafIndex !== 400
        ),
        {
          agreementPublicKey: addA.agreementPublicKey,
          deviceId: addA.deviceId,
          leafIndex: 10,
          role: 'edit' as const,
          signingPublicKey: addA.signingPublicKey,
        },
        {
          agreementPublicKey: addB.agreementPublicKey,
          deviceId: addB.deviceId,
          leafIndex: 400,
          role: 'edit' as const,
          signingPublicKey: addB.signingPublicKey,
        },
      ].sort((a, b) => a.leafIndex - b.leafIndex);

      const { encrypts, result: mergeBuilt } = await measure(() =>
        buildRatchetTreeUpdate({
          depth: 2,
          docId: 'doc-500',
          epochId: 'ep-merge-500',
          hashCache: cache500,
          members: mergedMembers,
          parentEpochIds: [brA.epoch.epochId, brB.epoch.epochId],
          parentTrees: [brA.tree, brB.tree],
          revokedOrExcludedDeviceIds: [victimA.deviceId, victimB.deviceId],
          signerDeviceId: pool[0].deviceId,
          spaceId: 'space-500',
        })
      );
      const mergeWraps = mergeBuilt.update.path.reduce(
        (sum, e) => sum + e.ciphertexts.length,
        0
      );
      assert.ok(
        mergeWraps <= 48,
        `500-device merge wraps=${mergeWraps} (> 48)`
      );
      assert.equal(encrypts, mergeWraps);

      const mergeEp = await createSignedEpoch({
        depth: 2,
        docId: 'doc-500',
        hashCache: cache500,
        members: mergedMembers,
        ops: [],
        parentEpochIds: [brA.epoch.epochId, brB.epoch.epochId],
        parentTrees: [brA.tree, brB.tree],
        revokedDeviceIds: [victimA.deviceId, victimB.deviceId],
        signer: pool[0],
        spaceId: 'space-500',
      });
      const epochsById = new Map([
        [gen.epoch.epochId, gen.epoch],
        [brA.epoch.epochId, brA.epoch],
        [brB.epoch.epochId, brB.epoch],
        [mergeEp.epoch.epochId, mergeEp.epoch],
      ]);
      const treesByEpochId = new Map([
        [gen.epoch.epochId, gen.tree],
        [brA.epoch.epochId, brA.tree],
        [brB.epoch.epochId, brB.tree],
        [mergeEp.epoch.epochId, mergeEp.tree],
      ]);
      const expectedFp = await epochKeyFingerprint(mergeEp.epochKey);
      for (const id of [
        pool[0].deviceId,
        addA.deviceId,
        addB.deviceId,
        pool[250].deviceId,
      ]) {
        const dev = must(byId.get(id), id);
        const k = await unwrapRatchetEpochKey({
          agreementPrivateKey: dev.agreementKeyPair.privateKey,
          deviceId: id,
          epoch: mergeEp.epoch,
          epochsById,
          tree: mergeEp.tree,
          treesByEpochId,
        });
        assert.equal(await epochKeyFingerprint(k), expectedFp);
      }
    },
  ],
  [
    'Addendum Repro: 32-bit nextPowerOfTwo/isPowerOfTwo hang guard, fractional leafIndex rejection, non-canonical base64url rejection, rotate-leaf-key PCS, Merkle set-role parity & unpoisoned hashCache, cyclic unwrap rejection',
    async () => {
      assert.equal(isPowerOfTwo(2 ** 32), false);
      assert.equal(isPowerOfTwo(3 * 2 ** 32), false);
      assert.throws(() => nextPowerOfTwo(0x50_00_00_00));
      assert.throws(() => fromBase64Url('abc+def'));
      assert.throws(() => fromBase64Url('abc/def'));
      assert.throws(() => fromBase64Url('abc='));

      const [aOld, b, c, d] = await Promise.all([
        makeSimDevice('A'),
        makeSimDevice('B'),
        makeSimDevice('C'),
        makeSimDevice('D'),
      ]);
      const aNewSecret = new Uint8Array(32);
      crypto.getRandomValues(aNewSecret);
      const aNewAgree = await deriveX25519KeyPairFromSecret(aNewSecret);
      const aNew = {
        ...aOld,
        agreementKeyPair: aNewAgree,
        agreementPublicKey: aNewAgree.publicKeyRaw,
      };
      const m0: RatchetEpochMember[] = [
        {
          agreementPublicKey: aOld.agreementPublicKey,
          deviceId: 'A',
          leafIndex: 0,
          role: 'admin',
          signingPublicKey: aOld.signingPublicKey,
        },
        {
          agreementPublicKey: b.agreementPublicKey,
          deviceId: 'B',
          leafIndex: 1,
          role: 'admin',
          signingPublicKey: b.signingPublicKey,
        },
        {
          agreementPublicKey: c.agreementPublicKey,
          deviceId: 'C',
          leafIndex: 2,
          role: 'edit',
          signingPublicKey: c.signingPublicKey,
        },
        {
          agreementPublicKey: d.agreementPublicKey,
          deviceId: 'D',
          leafIndex: 3,
          role: 'edit',
          signingPublicKey: d.signingPublicKey,
        },
      ];
      const e0 = await createSignedEpoch({
        depth: 0,
        docId: 'pcs-doc',
        members: m0,
        ops: [],
        parentEpochIds: [],
        parentTrees: [],
        revokedDeviceIds: [],
        signer: aOld,
        spaceId: 'pcs-space',
      });
      const m1: RatchetEpochMember[] = [
        { ...m0[0], agreementPublicKey: aNew.agreementPublicKey },
        m0[1],
        m0[2],
        m0[3],
      ];
      const e1 = await createSignedEpoch({
        depth: 1,
        docId: 'pcs-doc',
        members: m1,
        ops: [],
        parentEpochIds: [e0.epoch.epochId],
        parentTrees: [e0.tree],
        revokedDeviceIds: [],
        signer: c,
        spaceId: 'pcs-space',
      });
      const epochsById = new Map([
        [e0.epoch.epochId, e0.epoch],
        [e1.epoch.epochId, e1.epoch],
      ]);
      const treesByEpochId = new Map([
        [e0.epoch.epochId, e0.tree],
        [e1.epoch.epochId, e1.tree],
      ]);
      const kNew = await unwrapRatchetEpochKey({
        agreementPrivateKey: aNew.agreementKeyPair.privateKey,
        deviceId: 'A',
        epoch: e1.epoch,
        epochsById,
        tree: e1.tree,
        treesByEpochId,
      });
      assert.equal(
        await epochKeyFingerprint(kNew),
        await epochKeyFingerprint(e1.epochKey)
      );
      await assert.rejects(() =>
        unwrapRatchetEpochKey({
          agreementPrivateKey: aOld.agreementKeyPair.privateKey,
          deviceId: 'A',
          epoch: e1.epoch,
          epochsById,
          tree: e1.tree,
          treesByEpochId,
        })
      );

      const warmCache = new Map<string, string>();
      const mRole: RatchetEpochMember[] = [
        m1[0],
        m1[1],
        { ...m1[2], role: 'read' },
        m1[3],
      ];
      const eRole = await createSignedEpoch({
        depth: 2,
        docId: 'pcs-doc',
        hashCache: warmCache,
        members: mRole,
        ops: [],
        parentEpochIds: [e1.epoch.epochId],
        parentTrees: [e1.tree],
        revokedDeviceIds: [],
        signer: b,
        spaceId: 'pcs-space',
      });
      const badEpoch = {
        ...eRole.epoch,
        tree: { ...eRole.epoch.tree, treeHash: '0'.repeat(64) },
      };
      const badRes = await verifyAndApplyRatchetTreeUpdate({
        epoch: badEpoch,
        hashCache: warmCache,
        members: mRole,
        parentTrees: [e1.tree],
        revokedOrExcludedDeviceIds: [],
      });
      assert.equal(badRes.ok, false);
      const warmRes = await verifyAndApplyRatchetTreeUpdate({
        epoch: eRole.epoch,
        hashCache: warmCache,
        members: mRole,
        parentTrees: [e1.tree],
        revokedOrExcludedDeviceIds: [],
      });
      const coldRes = await verifyAndApplyRatchetTreeUpdate({
        epoch: eRole.epoch,
        members: mRole,
        parentTrees: [e1.tree],
        revokedOrExcludedDeviceIds: [],
      });
      assert.equal(warmRes.ok, true);
      assert.equal(coldRes.ok, true);
      assert.equal(warmRes.tree?.treeHash, coldRes.tree?.treeHash);

      const fracRes = await verifyAndApplyRatchetTreeUpdate({
        epoch: e0.epoch,
        members: [{ ...m0[0], leafIndex: 1.5 }],
        parentTrees: [],
        revokedOrExcludedDeviceIds: [],
      });
      assert.equal(fracRes.ok, false);

      const cycA: RatchetEpochLike = {
        ...e1.epoch,
        epochId: 'cycA',
        parentEpochIds: ['cycB'],
        tree: {
          ...e1.epoch.tree,
          path: e1.epoch.tree.path.map((entry) => ({
            ...entry,
            ciphertexts: entry.ciphertexts.map((ct) => ({
              ...ct,
              targetNodeEpochId: 'cycB',
            })),
          })),
        },
      };
      const cycB: RatchetEpochLike = {
        ...e1.epoch,
        epochId: 'cycB',
        parentEpochIds: ['cycA'],
        tree: {
          ...e1.epoch.tree,
          path: e1.epoch.tree.path.map((entry) => ({
            ...entry,
            ciphertexts: entry.ciphertexts.map((ct) => ({
              ...ct,
              targetNodeEpochId: 'cycA',
            })),
          })),
        },
      };
      await assert.rejects(
        () =>
          unwrapRatchetEpochKey({
            agreementPrivateKey: b.agreementKeyPair.privateKey,
            deviceId: 'B',
            epoch: cycA,
            epochsById: new Map([
              ['cycA', cycA],
              ['cycB', cycB],
            ]),
            tree: e1.tree,
            treesByEpochId: new Map([
              ['cycA', e1.tree],
              ['cycB', e1.tree],
            ]),
          }),
        /Invalid ancestor epoch|Cyclic/
      );
    },
  ],
];
