import { fromBase64Url, toBase64Url, toCryptoBytes } from '../wire/did-key';
import { normalizeVersionVector, type VersionVector } from './coordinates';
import {
  computeSetterInvalidationDeviceIds,
  ensureVerifiedGraphForEpochs,
  validateOpsAgainstAuthority,
  validateOpsWithinEpoch,
  verifyKeyEpochGraph,
} from './crypto-epoch-graph';
import {
  DOMAIN_SUBKEY,
  UTF8_ENCODER,
  type DeviceIdentity,
  type E2eeMemberInput,
  type E2eeMemberRole,
  type EpochConflictResolution,
  type EpochMembershipOp,
  type KeyEpochId,
  type KeyEpochRecord,
  type KeyEpochResult,
  type RatchetTreeUpdate,
  type UnsignedEpochRecord,
  type VerifiedKeyEpochGraph,
  computeEpochId,
  epochKeyRoleCache,
  epochSignatureBytes,
  getIdentityNodeCache,
  getSubtle,
  graphInternalsMap,
  isNonEmptyString,
  isValidRole,
  mustMapGet,
  normalizeMemberInput,
  toPublicEpochMembers,
  wrapUnsupportedCrypto,
} from './crypto-identity';
import { LocalSyncError } from './errors';
import {
  buildRatchetTreeUpdate,
  computeMembersHash,
  type RatchetEpochLike,
  type RatchetEpochMember,
  type RatchetMemberInput,
  resolveCausalAuthorityDag,
  sortMembershipOps,
  unwrapRatchetEpochKey,
} from './ratchet-tree';

/** Creates the signed depth-0 genesis BeeKEM key epoch for a space document. */
export const createGenesisKeyEpoch = async (
  options: Readonly<{
    adminIdentity: DeviceIdentity;
    createdAt?: number;
    docId: string;
    members: readonly E2eeMemberInput[];
    spaceId: string;
  }>
): Promise<KeyEpochResult> => {
  if (!isNonEmptyString(options.spaceId) || !isNonEmptyString(options.docId)) {
    throw new LocalSyncError(
      'invalid-epoch-chain',
      'spaceId and docId must be non-empty strings.'
    );
  }

  const normalizedById = new Map<string, RatchetMemberInput>();

  for (const raw of options.members) {
    const member = normalizeMemberInput(raw);

    if (normalizedById.has(member.deviceId)) {
      throw new LocalSyncError(
        'invalid-epoch-chain',
        `Duplicate deviceId "${member.deviceId}" in genesis members.`
      );
    }
    normalizedById.set(member.deviceId, member);
  }

  const signerMember = normalizedById.get(options.adminIdentity.deviceId);

  if (
    !signerMember ||
    signerMember.role !== 'admin' ||
    signerMember.signingPublicKey !==
      options.adminIdentity.publicIdentity.signingPublicKey
  ) {
    throw new LocalSyncError(
      'unauthorized',
      'Genesis adminIdentity must appear as an admin member with matching signingPublicKey.'
    );
  }

  const sortedInputs = [...normalizedById.values()].sort((a, b) =>
    a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0
  );
  const members: RatchetEpochMember[] = sortedInputs.map((m, idx) => ({
    ...m,
    leafIndex: idx,
  }));
  const ops = sortMembershipOps(
    sortedInputs.map((m) => ({ kind: 'add' as const, member: m }))
  );

  try {
    const [membersHash, built] = await Promise.all([
      computeMembersHash(members),
      buildRatchetTreeUpdate({
        depth: 0,
        docId: options.docId,
        members,
        parentEpochIds: [],
        parentTrees: [],
        revokedOrExcludedDeviceIds: [],
        signerDeviceId: options.adminIdentity.deviceId,
        spaceId: options.spaceId,
      }),
    ]);

    const unsigned: UnsignedEpochRecord = Object.freeze({
      createdAt: options.createdAt ?? Date.now(),
      depth: 0,
      docId: options.docId,
      membersHash,
      ops: Object.freeze(ops),
      parentEpochIds: Object.freeze([]),
      revokedDeviceIds: Object.freeze([]),
      signerDeviceId: options.adminIdentity.deviceId,
      spaceId: options.spaceId,
      tree: built.update as RatchetTreeUpdate,
      version: 2 as const,
    });
    const epochId = await computeEpochId(unsigned);
    const sigRaw = new Uint8Array(
      await getSubtle().sign(
        'Ed25519',
        options.adminIdentity.signingKeyPair.privateKey,
        epochSignatureBytes(unsigned, epochId)
      )
    );
    const epochRecord: KeyEpochRecord = Object.freeze({
      ...unsigned,
      epochId,
      sig: toBase64Url(sigRaw),
    });

    epochKeyRoleCache.set(built.epochKey, {
      deviceId: options.adminIdentity.deviceId,
      epochId,
      role: 'admin',
    });

    return Object.freeze({
      epochKey: built.epochKey,
      epochRecord,
      members: toPublicEpochMembers(members),
    });
  } catch (error) {
    return wrapUnsupportedCrypto(error, 'createGenesisKeyEpoch');
  }
};

/**
 * Rotates a key epoch (or merges concurrent offline DAG heads) in O(log N) WebCrypto X25519 operations.
 * Accepts the verified ancestor epochs (`previousEpochs`) and optionally pins `parentEpochIds`
 * (defaulting to all current DAG heads of `previousEpochs`).
 */
export const rotateKeyEpoch = async (
  options: Readonly<{
    addMembers?: readonly E2eeMemberInput[];
    adminIdentity: DeviceIdentity;
    checkpointEnvelopeId?: string;
    createdAt?: number;
    parentEpochIds?: readonly KeyEpochId[];
    previousEpochs: readonly KeyEpochRecord[];
    revokedCutoff?: VersionVector;
    revokeDeviceIds?: readonly string[];
    rotateLeafKeys?: Readonly<Record<string, string>>;
    trustedGenesisEpochId?: KeyEpochId;
    updateRoles?: Readonly<Record<string, E2eeMemberRole>>;
  }>
): Promise<KeyEpochResult> => {
  if (options.previousEpochs.length === 0) {
    throw new LocalSyncError(
      'invalid-epoch-chain',
      'rotateKeyEpoch requires at least genesis in previousEpochs.'
    );
  }
  const genesis = options.trustedGenesisEpochId
    ? options.previousEpochs.find(
        (e) => e.epochId === options.trustedGenesisEpochId
      )
    : options.previousEpochs.find((e) => e.depth === 0);

  if (!genesis) {
    throw new LocalSyncError(
      'invalid-epoch-chain',
      'previousEpochs must contain the trusted genesis epoch (depth 0).'
    );
  }

  const verifiedPrev = await verifyKeyEpochGraph(options.previousEpochs, {
    docId: genesis.docId,
    spaceId: genesis.spaceId,
    trustedGenesisEpochId: options.trustedGenesisEpochId ?? genesis.epochId,
  });

  if (!verifiedPrev.ok) {
    throw new LocalSyncError('invalid-epoch-chain', verifiedPrev.message);
  }
  const internals = graphInternalsMap.get(verifiedPrev);

  if (!internals) {
    throw new LocalSyncError(
      'invalid-epoch-chain',
      'Missing verified epoch graph internals.'
    );
  }

  // Determine parent epoch IDs (defaults to all current DAG heads).
  const rawParents =
    options.parentEpochIds && options.parentEpochIds.length > 0
      ? [...new Set(options.parentEpochIds)]
      : verifiedPrev.heads.map((h) => h.epochId);
  const sortedParents = rawParents.sort();

  for (const pid of sortedParents) {
    if (!internals.epochsById.has(pid)) {
      throw new LocalSyncError(
        'invalid-epoch-chain',
        `Parent epoch ${pid} is not present in previousEpochs.`
      );
    }
  }

  // Compute authority over the selected parent closure.
  const parentClosure = new Map<KeyEpochId, KeyEpochRecord>();
  const queue: KeyEpochId[] = [...sortedParents];

  while (queue.length > 0) {
    const id = queue.shift();

    if (id === undefined || parentClosure.has(id)) continue;
    const ep = mustMapGet(internals.epochsById, id, 'parent closure epoch');

    parentClosure.set(id, ep);
    for (const pid of ep.parentEpochIds) queue.push(pid);
  }

  const parentDagRes = await resolveCausalAuthorityDag(
    [...parentClosure.values()],
    genesis.epochId
  );

  if (!parentDagRes.ok) {
    throw new LocalSyncError('invalid-epoch-chain', parentDagRes.message);
  }

  const authorityMembers = parentDagRes.state.convergedMembers;
  const signer = authorityMembers.find(
    (m) => m.deviceId === options.adminIdentity.deviceId
  );

  if (
    !signer ||
    signer.role !== 'admin' ||
    signer.signingPublicKey !==
      options.adminIdentity.publicIdentity.signingPublicKey
  ) {
    throw new LocalSyncError(
      'unauthorized',
      `Device "${options.adminIdentity.deviceId}" is not an authorized admin in parent epoch(s).`
    );
  }

  const ops: EpochMembershipOp[] = [];
  const revokeSet = new Set<string>(options.revokeDeviceIds);

  if (revokeSet.has(options.adminIdentity.deviceId)) {
    throw new LocalSyncError(
      'invalid-epoch-chain',
      'Committing admin cannot self-revoke in the same epoch.'
    );
  }
  for (const id of revokeSet) {
    if (!isNonEmptyString(id)) {
      throw new LocalSyncError(
        'invalid-key',
        'Invalid deviceId in revokeDeviceIds.'
      );
    }
    ops.push({ deviceId: id, kind: 'revoke' });
  }

  for (const rawAdd of options.addMembers ?? []) {
    const member = normalizeMemberInput(rawAdd);

    if (revokeSet.has(member.deviceId)) {
      throw new LocalSyncError(
        'invalid-epoch-chain',
        `Device "${member.deviceId}" cannot be both added and revoked in the same epoch.`
      );
    }
    ops.push({ kind: 'add', member });
  }

  for (const [deviceId, role] of Object.entries(options.updateRoles ?? {})) {
    if (!isNonEmptyString(deviceId) || !isValidRole(role)) {
      throw new LocalSyncError('invalid-key', 'Invalid entry in updateRoles.');
    }
    if (revokeSet.has(deviceId)) {
      throw new LocalSyncError(
        'invalid-epoch-chain',
        `Device "${deviceId}" cannot have role updated and be revoked in the same epoch.`
      );
    }
    ops.push({ deviceId, kind: 'set-role', role });
  }

  for (const [deviceId, agreementPublicKey] of Object.entries(
    options.rotateLeafKeys ?? {}
  )) {
    const raw = fromBase64Url(agreementPublicKey);

    if (!isNonEmptyString(deviceId) || !raw || raw.byteLength !== 32) {
      throw new LocalSyncError(
        'invalid-key',
        `Invalid agreementPublicKey in rotateLeafKeys for "${deviceId}".`
      );
    }
    ops.push({ agreementPublicKey, deviceId, kind: 'rotate-leaf-key' });
  }

  const sortedOps = sortMembershipOps(ops);
  const intraOpErr = validateOpsWithinEpoch(sortedOps);

  if (intraOpErr !== null) {
    throw new LocalSyncError('invalid-epoch-chain', intraOpErr);
  }
  const parentOpErr = validateOpsAgainstAuthority(
    sortedOps,
    authorityMembers,
    1
  );

  if (parentOpErr !== null) {
    throw new LocalSyncError('invalid-epoch-chain', parentOpErr);
  }
  const maxParentDepth = Math.max(
    ...sortedParents.map(
      (pid) => mustMapGet(internals.epochsById, pid, 'parent epoch').depth
    )
  );
  const depth = maxParentDepth + 1;

  // Evaluate provisional child epoch in DAG to get deterministic materialized members & conflicts.
  const provisionalId = `provisional-${depth}`;
  const provisional: RatchetEpochLike = {
    depth,
    docId: genesis.docId,
    epochId: provisionalId,
    membersHash: '',
    ops: sortedOps,
    parentEpochIds: sortedParents,
    revokedDeviceIds: [],
    signerDeviceId: options.adminIdentity.deviceId,
    spaceId: genesis.spaceId,
    tree: {
      activeRootIndex: 0,
      capacity: 1,
      path: [],
      senderLeafIndex: 0,
      treeHash: '',
    },
  };
  const nextDagRes = await resolveCausalAuthorityDag(
    [...parentClosure.values(), provisional],
    genesis.epochId
  );

  if (!nextDagRes.ok) {
    throw new LocalSyncError('invalid-epoch-chain', nextDagRes.message);
  }

  const nextMembers = mustMapGet(
    nextDagRes.state.membersByEpochId,
    provisionalId,
    'provisional members'
  );

  if (!nextMembers.some((m) => m.role === 'admin')) {
    throw new LocalSyncError(
      'invalid-epoch-chain',
      'KeyEpochRecord must retain at least one admin member.'
    );
  }
  const nextMemberIds = new Set(nextMembers.map((m) => m.deviceId));
  const removedDevices = new Set<string>();

  for (const pid of sortedParents) {
    for (const pm of verifiedPrev.membersByEpochId.get(pid) ?? []) {
      if (!nextMemberIds.has(pm.deviceId)) {
        removedDevices.add(pm.deviceId);
      }
    }
  }
  for (const id of revokeSet) {
    if (!nextMemberIds.has(id)) removedDevices.add(id);
  }
  const revokedDeviceIds = Object.freeze([...removedDevices].sort());

  const setterInvalidation = computeSetterInvalidationDeviceIds({
    epochsById: parentClosure,
    excludedEpochIds: parentDagRes.state.excludedEpochIds,
    nextMemberIds,
    parentEpochCount: sortedParents.length,
    revokedAtParentConverged: parentDagRes.state.revokedAtConverged,
    revokedDeviceIds,
  });

  const parentTrees = sortedParents.map((pid) =>
    mustMapGet(internals.treesByEpochId, pid, 'parent tree')
  );

  try {
    const [membersHash, built] = await Promise.all([
      computeMembersHash(nextMembers),
      buildRatchetTreeUpdate({
        depth,
        docId: genesis.docId,
        members: nextMembers,
        parentEpochIds: sortedParents,
        parentTrees,
        revokedOrExcludedDeviceIds: setterInvalidation,
        signerDeviceId: options.adminIdentity.deviceId,
        spaceId: genesis.spaceId,
        subtreeHashCache: internals.subtreeHashCache,
      }),
    ]);

    const conflictResolutions: readonly EpochConflictResolution[] | undefined =
      parentDagRes.state.conflictResolutions.length > 0
        ? Object.freeze(
            parentDagRes.state.conflictResolutions.map((c) =>
              Object.freeze({
                deviceId: c.deviceId,
                kind: c.kind,
                winningEpochId: c.winningEpochId as KeyEpochId,
              })
            )
          )
        : undefined;

    const unsigned: UnsignedEpochRecord = Object.freeze({
      ...(options.checkpointEnvelopeId !== undefined
        ? { checkpointEnvelopeId: options.checkpointEnvelopeId }
        : {}),
      ...(conflictResolutions !== undefined ? { conflictResolutions } : {}),
      createdAt: options.createdAt ?? Date.now(),
      depth,
      docId: genesis.docId,
      membersHash,
      ops: Object.freeze(sortedOps),
      parentEpochIds: Object.freeze(sortedParents),
      ...(options.revokedCutoff !== undefined
        ? { revokedCutoff: normalizeVersionVector(options.revokedCutoff) }
        : {}),
      revokedDeviceIds,
      signerDeviceId: options.adminIdentity.deviceId,
      spaceId: genesis.spaceId,
      tree: built.update as RatchetTreeUpdate,
      version: 2 as const,
    });
    const epochId = await computeEpochId(unsigned);
    const sigRaw = new Uint8Array(
      await getSubtle().sign(
        'Ed25519',
        options.adminIdentity.signingKeyPair.privateKey,
        epochSignatureBytes(unsigned, epochId)
      )
    );
    const epochRecord: KeyEpochRecord = Object.freeze({
      ...unsigned,
      epochId,
      sig: toBase64Url(sigRaw),
    });

    const signerAfter = nextMembers.find(
      (m) => m.deviceId === options.adminIdentity.deviceId
    );

    epochKeyRoleCache.set(built.epochKey, {
      deviceId: options.adminIdentity.deviceId,
      epochId,
      role: signerAfter?.role ?? 'admin',
    });

    return Object.freeze({
      epochKey: built.epochKey,
      epochRecord,
      members: toPublicEpochMembers(nextMembers),
    });
  } catch (error) {
    return wrapUnsupportedCrypto(error, 'rotateKeyEpoch');
  }
};

/** Unwraps an epoch's non-extractable HKDF key for `identity` via cache or BeeKEM tree traversal. */
export const unwrapEpochKey = async (
  epochRecord: KeyEpochRecord,
  identity: DeviceIdentity,
  options: Readonly<{
    epochs?: readonly KeyEpochRecord[];
    verifiedGraph?: VerifiedKeyEpochGraph;
  }> = {}
): Promise<
  | Readonly<{ epochKey: CryptoKey; ok: true; role: E2eeMemberRole }>
  | Readonly<{ ok: false; reason: 'invalid-ciphertext' | 'key-unavailable' }>
> => {
  let graph = options.verifiedGraph ?? null;

  if (!graph) {
    const sourceEpochs = options.epochs ?? [epochRecord];

    graph = await ensureVerifiedGraphForEpochs(
      sourceEpochs,
      epochRecord.spaceId,
      epochRecord.docId
    );
  }
  if (!graph) {
    return Object.freeze({ ok: false, reason: 'key-unavailable' });
  }

  const internals = graphInternalsMap.get(graph);

  if (!internals) {
    return Object.freeze({ ok: false, reason: 'key-unavailable' });
  }

  const verifiedTargetEpoch = internals.epochsById.get(epochRecord.epochId);

  if (!verifiedTargetEpoch) {
    return Object.freeze({ ok: false, reason: 'key-unavailable' });
  }

  const result = await unwrapRatchetEpochKey({
    deviceAgreementPrivateKey: identity.agreementKeyPair.privateKey,
    deviceAgreementPublicKey: identity.publicIdentity.agreementPublicKey,
    deviceId: identity.deviceId,
    epochsById: internals.epochsById,
    nodeKeyCache: getIdentityNodeCache(identity),
    targetEpoch: verifiedTargetEpoch,
    treesByEpochId: internals.treesByEpochId,
  });

  if (!result.ok) {
    return Object.freeze(result);
  }

  epochKeyRoleCache.set(result.epochKey, {
    deviceId: identity.deviceId,
    epochId: epochRecord.epochId,
    role: result.role,
  });

  return Object.freeze({
    epochKey: result.epochKey,
    ok: true,
    role: result.role,
  });
};

/**
 * Derives a domain-separated non-extractable AES-256-GCM subkey from an HKDF `epochKey`.
 * Reused by Wave 2 `#11` (`content-addressed-blob-store`) for encrypted blob chunks.
 */
export const deriveEpochSubkey = async (
  epochKey: CryptoKey,
  options: Readonly<{ context: string; salt: Uint8Array }>
): Promise<CryptoKey> => {
  if (!isNonEmptyString(options.context)) {
    throw new LocalSyncError(
      'invalid-key',
      'context must be a non-empty string.'
    );
  }
  if (options.salt.byteLength < 16) {
    throw new LocalSyncError(
      'invalid-key',
      'HKDF salt must be at least 16 bytes.'
    );
  }

  return getSubtle().deriveKey(
    {
      hash: 'SHA-256',
      info: toCryptoBytes(
        UTF8_ENCODER.encode(`${DOMAIN_SUBKEY}${options.context}`)
      ),
      name: 'HKDF',
      salt: toCryptoBytes(options.salt),
    },
    epochKey,
    { length: 256, name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt']
  );
};

/**
 * Derives domain-separated HKDF-SHA-256 pseudorandom bits from an HKDF `epochKey`.
 * Reused by Wave 2 `#11` (`content-addressed-blob-store`) for keyed remote slot IDs.
 */
export const deriveEpochBits = async (
  epochKey: CryptoKey,
  options: Readonly<{
    bits?: number;
    info: Uint8Array;
    salt: Uint8Array;
  }>
): Promise<Uint8Array> => {
  const bits = options.bits ?? 256;

  if (!Number.isInteger(bits) || bits <= 0 || bits % 8 !== 0) {
    throw new LocalSyncError(
      'invalid-key',
      'bits must be a positive multiple of 8.'
    );
  }
  if (options.salt.byteLength < 16) {
    throw new LocalSyncError(
      'invalid-key',
      'HKDF salt must be at least 16 bytes.'
    );
  }
  const domainPrefix = UTF8_ENCODER.encode(DOMAIN_SUBKEY);
  const fullInfo = new Uint8Array(
    domainPrefix.byteLength + options.info.byteLength
  );

  fullInfo.set(domainPrefix, 0);
  fullInfo.set(options.info, domainPrefix.byteLength);

  const raw = await getSubtle().deriveBits(
    {
      hash: 'SHA-256',
      info: toCryptoBytes(fullInfo),
      name: 'HKDF',
      salt: toCryptoBytes(options.salt),
    },
    epochKey,
    bits
  );

  return new Uint8Array(raw);
};
