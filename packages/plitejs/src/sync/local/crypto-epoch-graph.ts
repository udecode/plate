import { fromBase64Url } from '../wire/did-key';
import { isPlainObject } from '../wire/json';
import type { VersionVector } from './coordinates';
import {
  type E2eeEpochMember,
  type EpochConflictResolution,
  type EpochMembershipOp,
  type KeyEpochId,
  type KeyEpochRecord,
  type RatchetTreeUpdate,
  type TreePathCiphertext,
  type VerifiedKeyEpochGraph,
  type VerifyKeyEpochGraphResult,
  canonicalJsonString,
  computeEpochId,
  epochSignatureBytes,
  graphInternalsMap,
  isNonEmptyString,
  isValidKeyEpochId,
  isValidRole,
  mustMapGet,
  toPublicEpochMembers,
  verifyEd25519,
} from './crypto-identity';
import {
  computeMembersHash,
  type RatchetEpochLike,
  type RatchetEpochMember,
  type ReconstructedRatchetTree,
  resolveCausalAuthorityDag,
  verifyAndApplyRatchetTreeUpdate,
} from './ratchet-tree';

const isValidMembershipOp = (op: unknown): op is EpochMembershipOp => {
  if (!isPlainObject(op) || typeof op.kind !== 'string') return false;
  if (op.kind === 'add') {
    if (!isPlainObject(op.member)) return false;
    if (
      !isNonEmptyString(op.member.deviceId) ||
      !isValidRole(op.member.role) ||
      !isNonEmptyString(op.member.signingPublicKey) ||
      !isNonEmptyString(op.member.agreementPublicKey)
    ) {
      return false;
    }
    const s = fromBase64Url(op.member.signingPublicKey);
    const a = fromBase64Url(op.member.agreementPublicKey);

    return (
      s !== null && s.byteLength === 32 && a !== null && a.byteLength === 32
    );
  }
  if (op.kind === 'revoke') {
    return isNonEmptyString(op.deviceId);
  }
  if (op.kind === 'set-role') {
    return isNonEmptyString(op.deviceId) && isValidRole(op.role);
  }
  if (op.kind === 'rotate-leaf-key') {
    if (
      !isNonEmptyString(op.deviceId) ||
      !isNonEmptyString(op.agreementPublicKey)
    ) {
      return false;
    }
    const a = fromBase64Url(op.agreementPublicKey);

    return a !== null && a.byteLength === 32;
  }

  return false;
};

const isValidTreeCiphertext = (ct: unknown): ct is TreePathCiphertext => {
  if (!isPlainObject(ct)) return false;
  if (
    !isNonEmptyString(ct.ciphertext) ||
    !isNonEmptyString(ct.ephemeralPublicKey) ||
    !isNonEmptyString(ct.iv) ||
    typeof ct.targetNodeIndex !== 'number' ||
    !Number.isSafeInteger(ct.targetNodeIndex) ||
    ct.targetNodeIndex < 0
  ) {
    return false;
  }
  const targetEpoch = ct.targetNodeEpochId;

  return (
    targetEpoch === 'leaf' ||
    targetEpoch === 'self' ||
    isValidKeyEpochId(targetEpoch)
  );
};

const VALID_CONFLICT_RESOLUTION_KINDS = new Set<string>([
  'compromised-admin-branch-excluded',
  'leaf-slot-relocated',
  'mutual-admin-tiebreak',
  'revoke-beats-add',
  'role-downgrade-wins',
]);

const MAX_VERIFIED_SIG_CACHE = 4096;
const verifiedEpochSigCache = new Map<string, true>();

const verifyCachedEpochEd25519 = async (
  epochId: KeyEpochId,
  signingPublicKey: string,
  sig: string,
  payload: Uint8Array<ArrayBuffer>
): Promise<boolean> => {
  const key = `${epochId}:${signingPublicKey}:${sig}`;

  if (verifiedEpochSigCache.has(key)) return true;
  const ok = await verifyEd25519(signingPublicKey, sig, payload);

  if (ok) {
    if (verifiedEpochSigCache.size >= MAX_VERIFIED_SIG_CACHE) {
      const oldest = verifiedEpochSigCache.keys().next().value;

      if (oldest !== undefined) verifiedEpochSigCache.delete(oldest);
    }
    verifiedEpochSigCache.set(key, true);
  }

  return ok;
};

const isValidRevokedCutoff = (value: unknown): value is VersionVector => {
  if (!isPlainObject(value)) return false;
  for (const [peer, count] of Object.entries(value)) {
    if (
      !isNonEmptyString(peer) ||
      typeof count !== 'number' ||
      !Number.isSafeInteger(count) ||
      count < 0
    ) {
      return false;
    }
  }

  return true;
};

const isValidConflictResolutions = (
  value: unknown
): value is readonly EpochConflictResolution[] => {
  if (!Array.isArray(value)) return false;
  for (const entry of value) {
    if (
      !isPlainObject(entry) ||
      !isNonEmptyString(entry.deviceId) ||
      typeof entry.kind !== 'string' ||
      !VALID_CONFLICT_RESOLUTION_KINDS.has(entry.kind) ||
      !isValidKeyEpochId(entry.winningEpochId)
    ) {
      return false;
    }
  }

  return true;
};

export const validateOpsWithinEpoch = (
  ops: readonly EpochMembershipOp[]
): string | null => {
  const membershipOpByDevice = new Map<string, 'add' | 'revoke' | 'set-role'>();
  const rotatedKeyDevices = new Set<string>();

  for (const op of ops) {
    if (op.kind === 'add') {
      const id = op.member.deviceId;

      if (membershipOpByDevice.has(id)) {
        return `Duplicate or conflicting membership op for device "${id}" in one epoch.`;
      }
      if (rotatedKeyDevices.has(id)) {
        return `Device "${id}" cannot combine add and rotate-leaf-key in one epoch.`;
      }
      membershipOpByDevice.set(id, 'add');
    } else if (op.kind === 'revoke' || op.kind === 'set-role') {
      const id = op.deviceId;

      if (membershipOpByDevice.has(id)) {
        return `Duplicate or conflicting membership op for device "${id}" in one epoch.`;
      }
      if (op.kind === 'revoke' && rotatedKeyDevices.has(id)) {
        return `Device "${id}" cannot combine revoke and rotate-leaf-key in one epoch.`;
      }
      membershipOpByDevice.set(id, op.kind);
    } else if (op.kind === 'rotate-leaf-key') {
      const id = op.deviceId;

      if (rotatedKeyDevices.has(id)) {
        return `Duplicate rotate-leaf-key op for device "${id}" in one epoch.`;
      }
      const existingKind = membershipOpByDevice.get(id);

      if (existingKind === 'add' || existingKind === 'revoke') {
        return `Device "${id}" cannot combine ${existingKind} and rotate-leaf-key in one epoch.`;
      }
      rotatedKeyDevices.add(id);
    }
  }

  return null;
};

export const validateOpsAgainstAuthority = (
  ops: readonly EpochMembershipOp[],
  authorityMembers: readonly RatchetEpochMember[],
  depth: number
): string | null => {
  if (depth === 0) return null;
  const memberIds = new Set(authorityMembers.map((m) => m.deviceId));

  for (const op of ops) {
    if (op.kind === 'add') {
      if (memberIds.has(op.member.deviceId)) {
        return `Cannot add device "${op.member.deviceId}" because it is already an active member.`;
      }
    } else if (!memberIds.has(op.deviceId)) {
      return `Cannot apply ${op.kind} to non-member device "${op.deviceId}".`;
    }
  }

  return null;
};

export const computeSetterInvalidationDeviceIds = (
  options: Readonly<{
    epochsById?: ReadonlyMap<string, RatchetEpochLike>;
    excludedEpochIds?: ReadonlySet<string>;
    nextMemberIds: ReadonlySet<string>;
    parentEpochCount: number;
    revokedAtParentConverged?: ReadonlySet<string>;
    revokedDeviceIds: readonly string[];
  }>
): readonly string[] => {
  const set = new Set<string>(options.revokedDeviceIds);

  if (options.parentEpochCount > 1) {
    for (const rev of options.revokedAtParentConverged ?? []) {
      if (!options.nextMemberIds.has(rev)) {
        set.add(rev);
      }
    }
    for (const exId of options.excludedEpochIds ?? []) {
      const ex = options.epochsById?.get(exId);

      if (ex && !options.nextMemberIds.has(ex.signerDeviceId)) {
        set.add(ex.signerDeviceId);
      }
    }
  }

  return [...set].sort();
};

const isValidRatchetTreeUpdateShape = (
  tree: unknown
): tree is RatchetTreeUpdate => {
  if (!isPlainObject(tree)) return false;
  if (
    typeof tree.activeRootIndex !== 'number' ||
    !Number.isSafeInteger(tree.activeRootIndex) ||
    tree.activeRootIndex < 0 ||
    typeof tree.capacity !== 'number' ||
    !Number.isSafeInteger(tree.capacity) ||
    tree.capacity < 1 ||
    typeof tree.senderLeafIndex !== 'number' ||
    !Number.isSafeInteger(tree.senderLeafIndex) ||
    tree.senderLeafIndex < 0 ||
    !isNonEmptyString(tree.treeHash) ||
    !Array.isArray(tree.path)
  ) {
    return false;
  }
  if (
    tree.senderWrap !== undefined &&
    !isValidTreeCiphertext(tree.senderWrap)
  ) {
    return false;
  }
  for (const entry of tree.path) {
    if (
      !isPlainObject(entry) ||
      typeof entry.nodeIndex !== 'number' ||
      !Number.isSafeInteger(entry.nodeIndex) ||
      !isNonEmptyString(entry.publicKey) ||
      !isNonEmptyString(entry.secretCommit) ||
      !Array.isArray(entry.ciphertexts) ||
      (entry.derivedFromChild !== undefined &&
        (typeof entry.derivedFromChild !== 'number' ||
          !Number.isSafeInteger(entry.derivedFromChild) ||
          entry.derivedFromChild < 0))
    ) {
      return false;
    }
    for (const ct of entry.ciphertexts) {
      if (!isValidTreeCiphertext(ct)) return false;
    }
  }

  return true;
};

/**
 * Extracts the minimal causal ancestry subgraph (`Anc([epochId]) U {epochId}`) from `epochs`.
 * Used by `#11` `workspace/blobs` so historical content-addressed blobs remain readable across DAG branches.
 */
export const ancestorEpochsOf = (
  epochs: readonly KeyEpochRecord[],
  epochId: KeyEpochId
): readonly KeyEpochRecord[] => {
  const byId = new Map<KeyEpochId, KeyEpochRecord>();

  for (const ep of epochs) {
    byId.set(ep.epochId, ep);
  }
  const visited = new Set<KeyEpochId>();
  const queue: KeyEpochId[] = [epochId];

  const result: KeyEpochRecord[] = [];

  while (queue.length > 0) {
    const id = queue.shift();

    if (id === undefined || visited.has(id)) continue;
    const ep = byId.get(id);

    if (!ep) continue;
    visited.add(id);
    result.push(ep);
    for (const pid of ep.parentEpochIds) {
      queue.push(pid);
    }
  }

  return Object.freeze(
    result.sort((a, b) =>
      a.depth !== b.depth
        ? a.depth - b.depth
        : a.epochId < b.epochId
          ? -1
          : a.epochId > b.epochId
            ? 1
            : 0
    )
  );
};

/**
 * Verifies a causal DAG of signed v2 BeeKEM `KeyEpochRecord`s anchored at `trustedGenesisEpochId`.
 * Validates schema, parent acyclicity, monotonic depths, content-addressed `epochId`s,
 * deterministic seniority-ordered authority convergence, `membersHash`, Ed25519 admin signatures,
 * revoked-setter blanking, and RFC 9420 §7.8 Merkle `treeHash`es.
 */
export const verifyKeyEpochGraph = async (
  records: readonly KeyEpochRecord[],
  options: Readonly<{
    docId: string;
    spaceId: string;
    trustedGenesisEpochId: KeyEpochId;
  }>
): Promise<VerifyKeyEpochGraphResult> => {
  if (records.length === 0) {
    return Object.freeze({
      message: 'Empty key epoch graph.',
      ok: false,
      reason: 'invalid' as const,
    });
  }

  const dedupedById = new Map<KeyEpochId, KeyEpochRecord>();

  for (const record of records) {
    if (
      !isPlainObject(record) ||
      record.version !== 2 ||
      !isValidKeyEpochId(record.epochId) ||
      !Number.isSafeInteger(record.depth) ||
      record.depth < 0 ||
      record.spaceId !== options.spaceId ||
      record.docId !== options.docId ||
      !Array.isArray(record.parentEpochIds) ||
      !Array.isArray(record.ops) ||
      !Array.isArray(record.revokedDeviceIds) ||
      !isNonEmptyString(record.membersHash) ||
      !isNonEmptyString(record.signerDeviceId) ||
      !isNonEmptyString(record.sig) ||
      typeof record.createdAt !== 'number' ||
      !Number.isFinite(record.createdAt) ||
      (record.revokedCutoff !== undefined &&
        !isValidRevokedCutoff(record.revokedCutoff)) ||
      (record.conflictResolutions !== undefined &&
        !isValidConflictResolutions(record.conflictResolutions)) ||
      (record.checkpointEnvelopeId !== undefined &&
        !isNonEmptyString(record.checkpointEnvelopeId)) ||
      !isValidRatchetTreeUpdateShape(record.tree)
    ) {
      return Object.freeze({
        ...(isPlainObject(record) && isValidKeyEpochId(record.epochId)
          ? { failedEpochId: record.epochId }
          : {}),
        message: 'Malformed v2 KeyEpochRecord.',
        ok: false,
        reason: 'invalid' as const,
      });
    }

    for (const pid of record.parentEpochIds) {
      if (!isValidKeyEpochId(pid)) {
        return Object.freeze({
          failedEpochId: record.epochId,
          message: `Malformed parentEpochId in epoch ${record.epochId}.`,
          ok: false,
          reason: 'invalid' as const,
        });
      }
    }
    for (let i = 1; i < record.parentEpochIds.length; i += 1) {
      if (record.parentEpochIds[i - 1] >= record.parentEpochIds[i]) {
        return Object.freeze({
          failedEpochId: record.epochId,
          message: `parentEpochIds in epoch ${record.epochId} must be strictly sorted and unique.`,
          ok: false,
          reason: 'invalid' as const,
        });
      }
    }
    for (const op of record.ops) {
      if (!isValidMembershipOp(op)) {
        return Object.freeze({
          failedEpochId: record.epochId,
          message: `Invalid membership op in epoch ${record.epochId}.`,
          ok: false,
          reason: 'invalid' as const,
        });
      }
    }
    const intraOpError = validateOpsWithinEpoch(record.ops);

    if (intraOpError !== null) {
      return Object.freeze({
        failedEpochId: record.epochId,
        message: `Epoch ${record.epochId}: ${intraOpError}`,
        ok: false,
        reason: 'invalid' as const,
      });
    }
    if (record.depth === 0) {
      if (record.epochId !== options.trustedGenesisEpochId) {
        return Object.freeze({
          failedEpochId: record.epochId,
          message: `Genesis epoch ${record.epochId} does not match trustedGenesisEpochId ${options.trustedGenesisEpochId}.`,
          ok: false,
          reason: 'invalid' as const,
        });
      }
      if (record.ops.some((op) => op.kind !== 'add')) {
        return Object.freeze({
          failedEpochId: record.epochId,
          message: 'Genesis epoch ops may only contain add entries.',
          ok: false,
          reason: 'invalid' as const,
        });
      }
    }

    const existing = dedupedById.get(record.epochId);

    if (existing) {
      if (canonicalJsonString(existing) !== canonicalJsonString(record)) {
        return Object.freeze({
          failedEpochId: record.epochId,
          message: `Conflicting record contents for epochId ${record.epochId}.`,
          ok: false,
          reason: 'invalid' as const,
        });
      }
      continue;
    }
    dedupedById.set(record.epochId, record);
  }

  const dagResult = await resolveCausalAuthorityDag(
    [...dedupedById.values()],
    options.trustedGenesisEpochId
  );

  if (!dagResult.ok) {
    return Object.freeze({
      ...(dagResult.failedEpochId && isValidKeyEpochId(dagResult.failedEpochId)
        ? { failedEpochId: dagResult.failedEpochId }
        : {}),
      message: dagResult.message,
      ok: false,
      reason: 'invalid' as const,
    });
  }

  const dag = dagResult.state;
  const treesByEpochId = new Map<string, ReconstructedRatchetTree>();
  const subtreeHashCache = new Map<string, string>();
  const orderedRecords: KeyEpochRecord[] = [];
  const publicMembersByEpochId = new Map<
    KeyEpochId,
    readonly E2eeEpochMember[]
  >();

  for (const epochLike of dag.orderedEpochs) {
    const record = mustMapGet(
      dedupedById,
      epochLike.epochId as KeyEpochId,
      'epoch record'
    );
    const expectedMembers = dag.membersByEpochId.get(record.epochId) ?? [];

    if (!expectedMembers.some((m) => m.role === 'admin')) {
      return Object.freeze({
        failedEpochId: record.epochId,
        message: `Epoch ${record.epochId} has no remaining admin member.`,
        ok: false,
        reason: 'invalid' as const,
      });
    }

    const expectedMembersHash = await computeMembersHash(expectedMembers);

    if (expectedMembersHash !== record.membersHash) {
      return Object.freeze({
        failedEpochId: record.epochId,
        message: `Epoch ${record.epochId} membersHash mismatch.`,
        ok: false,
        reason: 'invalid' as const,
      });
    }

    const memberIds = new Set(expectedMembers.map((m) => m.deviceId));

    // Verify revokedDeviceIds matches devices present in at least one parent that are absent in `record` (sorted).
    const removedDevices = new Set<string>();

    for (const pid of record.parentEpochIds) {
      const parentMembers = dag.membersByEpochId.get(pid) ?? [];

      for (const pm of parentMembers) {
        if (!memberIds.has(pm.deviceId)) {
          removedDevices.add(pm.deviceId);
        }
      }
    }
    for (const op of record.ops) {
      if (op.kind === 'revoke' && !memberIds.has(op.deviceId)) {
        removedDevices.add(op.deviceId);
      }
    }
    const expectedRevoked = [...removedDevices].sort();

    if (
      record.revokedDeviceIds.length !== expectedRevoked.length ||
      record.revokedDeviceIds.some((id, idx) => id !== expectedRevoked[idx])
    ) {
      return Object.freeze({
        failedEpochId: record.epochId,
        message: `Epoch ${record.epochId} revokedDeviceIds mismatch.`,
        ok: false,
        reason: 'invalid' as const,
      });
    }

    const { epochId: _id, sig: _sig, ...unsigned } = record;
    const derivedEpochId = await computeEpochId(unsigned);

    if (derivedEpochId !== record.epochId) {
      return Object.freeze({
        failedEpochId: record.epochId,
        message: `Epoch ${record.epochId} content-addressed epochId mismatch.`,
        ok: false,
        reason: 'invalid' as const,
      });
    }

    // Verify signer is an authorized `'admin'` in the causal authority preceding this epoch.
    let authorityMembers: readonly RatchetEpochMember[];
    let revokedOrExcludedSetters: readonly string[];

    if (record.depth === 0) {
      authorityMembers = expectedMembers;
      revokedOrExcludedSetters = computeSetterInvalidationDeviceIds({
        nextMemberIds: memberIds,
        parentEpochCount: 0,
        revokedDeviceIds: expectedRevoked,
      });
    } else if (record.parentEpochIds.length === 1) {
      authorityMembers =
        dag.membersByEpochId.get(record.parentEpochIds[0]) ?? [];
      revokedOrExcludedSetters = computeSetterInvalidationDeviceIds({
        nextMemberIds: memberIds,
        parentEpochCount: 1,
        revokedDeviceIds: expectedRevoked,
      });
    } else {
      const parentSub = new Set<string>();

      for (const pid of record.parentEpochIds) {
        parentSub.add(pid);
        for (const anc of dag.ancestorsByEpochId.get(pid) ?? []) {
          parentSub.add(anc);
        }
      }
      const parentSubRecords = [...parentSub].map((id) =>
        mustMapGet(dedupedById, id as KeyEpochId, 'parent epoch')
      );
      const parentDag = await resolveCausalAuthorityDag(
        parentSubRecords,
        options.trustedGenesisEpochId
      );

      if (!parentDag.ok) {
        return Object.freeze({
          failedEpochId: record.epochId,
          message: parentDag.message,
          ok: false,
          reason: 'invalid' as const,
        });
      }
      authorityMembers = parentDag.state.convergedMembers;
      revokedOrExcludedSetters = computeSetterInvalidationDeviceIds({
        epochsById: dedupedById,
        excludedEpochIds: parentDag.state.excludedEpochIds,
        nextMemberIds: memberIds,
        parentEpochCount: record.parentEpochIds.length,
        revokedAtParentConverged: parentDag.state.revokedAtConverged,
        revokedDeviceIds: expectedRevoked,
      });
    }

    const parentOpError = validateOpsAgainstAuthority(
      record.ops,
      authorityMembers,
      record.depth
    );

    if (parentOpError !== null) {
      return Object.freeze({
        failedEpochId: record.epochId,
        message: `Epoch ${record.epochId}: ${parentOpError}`,
        ok: false,
        reason: 'invalid' as const,
      });
    }

    const signer = authorityMembers.find(
      (m) => m.deviceId === record.signerDeviceId
    );

    if (!signer || signer.role !== 'admin') {
      return Object.freeze({
        failedEpochId: record.epochId,
        message: `Signer "${record.signerDeviceId}" is not an authorized admin for epoch ${record.epochId}.`,
        ok: false,
        reason: 'invalid' as const,
      });
    }

    const validSig = await verifyCachedEpochEd25519(
      record.epochId,
      signer.signingPublicKey,
      record.sig,
      epochSignatureBytes(unsigned, record.epochId)
    );

    if (!validSig) {
      return Object.freeze({
        failedEpochId: record.epochId,
        message: `Invalid Ed25519 signature on epoch ${record.epochId}.`,
        ok: false,
        reason: 'invalid' as const,
      });
    }

    // Verify BeeKEM ratchet-tree update + Merkle `treeHash` + revoked-setter blanking.
    const parentTrees = record.parentEpochIds.map((pid) =>
      mustMapGet(treesByEpochId, pid, 'parent tree')
    );
    const treeCheck = await verifyAndApplyRatchetTreeUpdate({
      epoch: record,
      members: expectedMembers,
      parentTrees,
      revokedOrExcludedDeviceIds: revokedOrExcludedSetters,
      subtreeHashCache,
    });

    if (!treeCheck.ok) {
      return Object.freeze({
        failedEpochId: record.epochId,
        message: treeCheck.message,
        ok: false,
        reason: 'invalid' as const,
      });
    }

    treesByEpochId.set(record.epochId, treeCheck.tree);
    orderedRecords.push(record);
    publicMembersByEpochId.set(
      record.epochId,
      toPublicEpochMembers(expectedMembers)
    );
  }

  const heads = Object.freeze(
    dag.heads.map((h) =>
      mustMapGet(dedupedById, h.epochId as KeyEpochId, 'head epoch')
    )
  );
  const latestEpoch = heads[0];

  if (!latestEpoch) {
    return Object.freeze({
      message: 'Verified key epoch graph has no head epoch.',
      ok: false,
      reason: 'invalid' as const,
    });
  }

  const excludedEpochIds = new Set<KeyEpochId>();

  for (const id of dag.excludedEpochIds) {
    excludedEpochIds.add(id as KeyEpochId);
  }

  const safeWriteHead = dag.safeWriteHead
    ? (dedupedById.get(dag.safeWriteHead.epochId as KeyEpochId) ?? null)
    : null;

  const conflictResolutions: readonly EpochConflictResolution[] = Object.freeze(
    dag.conflictResolutions.map((c) =>
      Object.freeze({
        deviceId: c.deviceId,
        kind: c.kind,
        winningEpochId: c.winningEpochId as KeyEpochId,
      })
    )
  );

  const verifiedGraph: VerifiedKeyEpochGraph = Object.freeze({
    conflictResolutions,
    convergedMembers: toPublicEpochMembers(dag.convergedMembers),
    epochs: Object.freeze(orderedRecords),
    excludedEpochIds,
    hasConcurrentHeads: heads.length > 1,
    heads,
    latestEpoch,
    membersByEpochId: publicMembersByEpochId,
    ok: true,
    safeWriteHead,
  });

  graphInternalsMap.set(verifiedGraph, {
    ancestorsByEpochId: dag.ancestorsByEpochId,
    defeatedRevocations: dag.defeatedRevocations,
    epochsById: dedupedById,
    subtreeHashCache,
    treesByEpochId,
  });

  return verifiedGraph;
};

export const ensureVerifiedGraphForEpochs = async (
  epochs: readonly KeyEpochRecord[],
  expectedSpaceId: string,
  expectedDocId: string
): Promise<VerifiedKeyEpochGraph | null> => {
  const genesis = epochs.find((e) => e.depth === 0);

  if (!genesis) return null;
  const res = await verifyKeyEpochGraph(epochs, {
    docId: expectedDocId,
    spaceId: expectedSpaceId,
    trustedGenesisEpochId: genesis.epochId,
  });

  return res.ok ? res : null;
};
