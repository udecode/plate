import { isPlainObject } from '../wire/json';
import { isValidPeerId } from './coordinates';
import {
  type EncryptedEnvelope,
  isValidDekId,
  isValidKeyEpochId,
  isValidRetentionBucket,
  type KeyEpochRecord,
} from './crypto';

const ALLOWED_ENVELOPE_KEYS = new Set([
  'algorithm',
  'ciphertext',
  'dekId',
  'docId',
  'epochId',
  'iv',
  'kind',
  'retentionBucket',
  'salt',
  'sig',
  'spaceId',
  'version',
  'writerDeviceId',
]);

const ALLOWED_EPOCH_KEYS = new Set([
  'checkpointEnvelopeId',
  'conflictResolutions',
  'createdAt',
  'depth',
  'docId',
  'epochId',
  'membersHash',
  'ops',
  'parentEpochIds',
  'revokedCutoff',
  'revokedDeviceIds',
  'sig',
  'signerDeviceId',
  'spaceId',
  'tree',
  'version',
]);

const ALLOWED_TREE_KEYS = new Set([
  'activeRootIndex',
  'capacity',
  'path',
  'senderLeafIndex',
  'senderWrap',
  'treeHash',
]);

const ALLOWED_PATH_ENTRY_KEYS = new Set([
  'ciphertexts',
  'derivedFromChild',
  'nodeIndex',
  'publicKey',
  'secretCommit',
]);

const ALLOWED_CIPHERTEXT_KEYS = new Set([
  'ciphertext',
  'ephemeralPublicKey',
  'iv',
  'targetNodeEpochId',
  'targetNodeIndex',
]);

const ALLOWED_MEMBER_INPUT_KEYS = new Set([
  'agreementPublicKey',
  'deviceId',
  'role',
  'signingPublicKey',
]);

const ALLOWED_CONFLICT_RESOLUTION_KEYS = new Set([
  'deviceId',
  'kind',
  'winningEpochId',
]);

const ALLOWED_ADD_OP_KEYS = new Set(['kind', 'member']);
const ALLOWED_REVOKE_OP_KEYS = new Set(['deviceId', 'kind']);
const ALLOWED_SET_ROLE_OP_KEYS = new Set(['deviceId', 'kind', 'role']);
const ALLOWED_ROTATE_LEAF_OP_KEYS = new Set([
  'agreementPublicKey',
  'deviceId',
  'kind',
]);

const VALID_CONFLICT_RESOLUTION_KINDS = new Set([
  'compromised-admin-branch-excluded',
  'leaf-slot-relocated',
  'mutual-admin-tiebreak',
  'revoke-beats-add',
  'role-downgrade-wins',
]);

const VALID_ENVELOPE_KINDS = new Set([
  'blob',
  'inc',
  'shallow',
  'snap',
  'snap-chunk',
  'snap-manifest',
]);

const VALID_MEMBER_ROLES = new Set(['admin', 'edit', 'read']);

const FORBIDDEN_PLAINTEXT_KEYS = new Set([
  'children',
  'content',
  'dek',
  'document',
  'epochKey',
  'plaintext',
  'privateKey',
  'secret',
  'value',
]);

const isNonEmptyStr = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;

const isNonNegInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const validateAllowedKeys = (
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  context: string
): string | null => {
  for (const key of Object.keys(record)) {
    if (FORBIDDEN_PLAINTEXT_KEYS.has(key) || !allowed.has(key)) {
      return `Rejected unsupported ${context} field "${key}".`;
    }
  }

  return null;
};

const validateCiphertextEntry = (raw: unknown): string | null => {
  if (!isPlainObject(raw)) {
    return 'TreePathCiphertext must be a JSON object.';
  }
  const keyErr = validateAllowedKeys(
    raw,
    ALLOWED_CIPHERTEXT_KEYS,
    'TreePathCiphertext'
  );

  if (keyErr) return keyErr;
  if (
    !isNonEmptyStr(raw.ciphertext) ||
    !isNonEmptyStr(raw.ephemeralPublicKey) ||
    !isNonEmptyStr(raw.iv) ||
    !isNonNegInt(raw.targetNodeIndex) ||
    (raw.targetNodeEpochId !== 'leaf' &&
      raw.targetNodeEpochId !== 'self' &&
      !isValidKeyEpochId(raw.targetNodeEpochId))
  ) {
    return 'Malformed TreePathCiphertext entry.';
  }

  return null;
};

const validateRatchetTreeUpdate = (raw: unknown): string | null => {
  if (!isPlainObject(raw)) {
    return 'KeyEpochRecord.tree must be a JSON object.';
  }
  const treeErr = validateAllowedKeys(
    raw,
    ALLOWED_TREE_KEYS,
    'RatchetTreeUpdate'
  );

  if (treeErr) return treeErr;
  if (
    !isNonNegInt(raw.activeRootIndex) ||
    !isNonNegInt(raw.capacity) ||
    raw.capacity < 1 ||
    !isNonNegInt(raw.senderLeafIndex) ||
    !isNonEmptyStr(raw.treeHash) ||
    !Array.isArray(raw.path)
  ) {
    return 'Malformed RatchetTreeUpdate payload.';
  }
  if (raw.senderWrap !== undefined) {
    const wrapErr = validateCiphertextEntry(raw.senderWrap);

    if (wrapErr) return wrapErr;
  }
  for (const entry of raw.path) {
    if (!isPlainObject(entry)) {
      return 'RatchetTreePathEntry must be a JSON object.';
    }
    const entryErr = validateAllowedKeys(
      entry,
      ALLOWED_PATH_ENTRY_KEYS,
      'RatchetTreePathEntry'
    );

    if (entryErr) return entryErr;
    if (
      !isNonNegInt(entry.nodeIndex) ||
      !isNonEmptyStr(entry.publicKey) ||
      !isNonEmptyStr(entry.secretCommit) ||
      !Array.isArray(entry.ciphertexts) ||
      (entry.derivedFromChild !== undefined &&
        !isNonNegInt(entry.derivedFromChild))
    ) {
      return 'Malformed RatchetTreePathEntry payload.';
    }
    for (const ct of entry.ciphertexts) {
      const ctErr = validateCiphertextEntry(ct);

      if (ctErr) return ctErr;
    }
  }

  return null;
};

const validateEpochOp = (raw: unknown): string | null => {
  if (!isPlainObject(raw) || typeof raw.kind !== 'string') {
    return 'EpochMembershipOp must be a JSON object with kind.';
  }

  switch (raw.kind) {
    case 'add': {
      const err = validateAllowedKeys(
        raw,
        ALLOWED_ADD_OP_KEYS,
        'EpochMembershipOp'
      );

      if (err) return err;
      if (!isPlainObject(raw.member)) {
        return 'Add EpochMembershipOp requires member object.';
      }
      const memberErr = validateAllowedKeys(
        raw.member,
        ALLOWED_MEMBER_INPUT_KEYS,
        'E2eeMemberInput'
      );

      if (memberErr) return memberErr;
      if (
        !isNonEmptyStr(raw.member.deviceId) ||
        !isNonEmptyStr(raw.member.signingPublicKey) ||
        !isNonEmptyStr(raw.member.agreementPublicKey) ||
        typeof raw.member.role !== 'string' ||
        !VALID_MEMBER_ROLES.has(raw.member.role)
      ) {
        return 'Malformed E2eeMemberInput in add op.';
      }

      return null;
    }
    case 'revoke': {
      const err = validateAllowedKeys(
        raw,
        ALLOWED_REVOKE_OP_KEYS,
        'EpochMembershipOp'
      );

      if (err) return err;

      return isNonEmptyStr(raw.deviceId) ? null : 'Malformed revoke op.';
    }
    case 'set-role': {
      const err = validateAllowedKeys(
        raw,
        ALLOWED_SET_ROLE_OP_KEYS,
        'EpochMembershipOp'
      );

      if (err) return err;

      return isNonEmptyStr(raw.deviceId) &&
        typeof raw.role === 'string' &&
        VALID_MEMBER_ROLES.has(raw.role)
        ? null
        : 'Malformed set-role op.';
    }
    case 'rotate-leaf-key': {
      const err = validateAllowedKeys(
        raw,
        ALLOWED_ROTATE_LEAF_OP_KEYS,
        'EpochMembershipOp'
      );

      if (err) return err;

      return isNonEmptyStr(raw.deviceId) &&
        isNonEmptyStr(raw.agreementPublicKey)
        ? null
        : 'Malformed rotate-leaf-key op.';
    }
    default: {
      return `Unsupported EpochMembershipOp kind "${raw.kind}".`;
    }
  }
};

/** Strictly validates an untrusted `EncryptedEnvelope` JSON payload for zero-knowledge blind relays. */
export const validateBlindRelayEnvelopeInput = (
  raw: unknown,
  expectedSpaceId: string,
  expectedDocId: string
):
  | Readonly<{ envelope: EncryptedEnvelope; ok: true }>
  | Readonly<{
      message: string;
      ok: false;
      reason: 'unauthorized' | 'unsupported-version';
    }> => {
  if (!isPlainObject(raw)) {
    return {
      message: 'Encrypted envelope must be a JSON object.',
      ok: false,
      reason: 'unsupported-version',
    };
  }

  for (const key of Object.keys(raw)) {
    if (FORBIDDEN_PLAINTEXT_KEYS.has(key) || !ALLOWED_ENVELOPE_KEYS.has(key)) {
      return {
        message: `Rejected non-encrypted or unsupported envelope field "${key}".`,
        ok: false,
        reason: 'unsupported-version',
      };
    }
  }

  const isV1 =
    raw.version === 1 &&
    raw.dekId === undefined &&
    raw.retentionBucket === undefined;
  const isV2 =
    raw.version === 2 &&
    isValidDekId(raw.dekId) &&
    isValidRetentionBucket(raw.retentionBucket);

  if (
    (!isV1 && !isV2) ||
    raw.algorithm !== 'aes-256-gcm+hkdf+ed25519' ||
    typeof raw.spaceId !== 'string' ||
    typeof raw.docId !== 'string' ||
    !isValidKeyEpochId(raw.epochId) ||
    !isNonEmptyStr(raw.writerDeviceId) ||
    typeof raw.kind !== 'string' ||
    !VALID_ENVELOPE_KINDS.has(raw.kind) ||
    !isNonEmptyStr(raw.salt) ||
    !isNonEmptyStr(raw.iv) ||
    !isNonEmptyStr(raw.ciphertext) ||
    !isNonEmptyStr(raw.sig)
  ) {
    return {
      message:
        'Payload is not a valid v1/v2 aes-256-gcm+hkdf+ed25519 envelope.',
      ok: false,
      reason: 'unsupported-version',
    };
  }

  if (raw.spaceId !== expectedSpaceId || raw.docId !== expectedDocId) {
    return {
      message:
        'Envelope (spaceId, docId) does not match this blind relay room.',
      ok: false,
      reason: 'unauthorized',
    };
  }

  const kind = raw.kind as EncryptedEnvelope['kind'];
  const envelope: EncryptedEnvelope = isV2
    ? Object.freeze({
        algorithm: raw.algorithm,
        ciphertext: raw.ciphertext,
        dekId: raw.dekId as string,
        docId: raw.docId,
        epochId: raw.epochId,
        iv: raw.iv,
        kind,
        retentionBucket: raw.retentionBucket as string,
        salt: raw.salt,
        sig: raw.sig,
        spaceId: raw.spaceId,
        version: 2 as const,
        writerDeviceId: raw.writerDeviceId,
      })
    : Object.freeze({
        algorithm: raw.algorithm,
        ciphertext: raw.ciphertext,
        docId: raw.docId,
        epochId: raw.epochId,
        iv: raw.iv,
        kind,
        salt: raw.salt,
        sig: raw.sig,
        spaceId: raw.spaceId,
        version: 1 as const,
        writerDeviceId: raw.writerDeviceId,
      });

  return { envelope, ok: true };
};

/** Strictly validates an untrusted v2 `KeyEpochRecord` JSON payload for zero-knowledge blind relays. */
export const validateBlindRelayEpochInput = (
  raw: unknown,
  expectedSpaceId: string,
  expectedDocId: string
):
  | Readonly<{ ok: true; record: KeyEpochRecord }>
  | Readonly<{
      message: string;
      ok: false;
      reason: 'invalid-epoch-chain' | 'unauthorized';
    }> => {
  const fail = (message: string) => ({
    message,
    ok: false as const,
    reason: 'invalid-epoch-chain' as const,
  });

  if (!isPlainObject(raw)) return fail('KeyEpochRecord must be a JSON object.');

  const topErr = validateAllowedKeys(raw, ALLOWED_EPOCH_KEYS, 'KeyEpochRecord');

  if (topErr) return fail(topErr);

  if (
    raw.version !== 2 ||
    typeof raw.spaceId !== 'string' ||
    typeof raw.docId !== 'string' ||
    !isValidKeyEpochId(raw.epochId) ||
    !isNonNegInt(raw.depth) ||
    typeof raw.createdAt !== 'number' ||
    !Number.isFinite(raw.createdAt) ||
    !isNonEmptyStr(raw.membersHash) ||
    !isNonEmptyStr(raw.signerDeviceId) ||
    !isNonEmptyStr(raw.sig) ||
    !Array.isArray(raw.parentEpochIds) ||
    !raw.parentEpochIds.every((id) => isValidKeyEpochId(id)) ||
    !Array.isArray(raw.ops) ||
    !Array.isArray(raw.revokedDeviceIds) ||
    !raw.revokedDeviceIds.every((id) => isNonEmptyStr(id))
  ) {
    return fail('Malformed v2 KeyEpochRecord payload.');
  }

  if (
    raw.checkpointEnvelopeId !== undefined &&
    !isNonEmptyStr(raw.checkpointEnvelopeId)
  ) {
    return fail('Malformed checkpointEnvelopeId on KeyEpochRecord.');
  }

  if (raw.revokedCutoff !== undefined) {
    if (!isPlainObject(raw.revokedCutoff)) {
      return fail('KeyEpochRecord.revokedCutoff must be a plain object.');
    }
    for (const [peer, counter] of Object.entries(raw.revokedCutoff)) {
      if (!isValidPeerId(peer) || !isNonNegInt(counter)) {
        return fail(`Malformed revokedCutoff entry for peer "${peer}".`);
      }
    }
  }

  if (raw.conflictResolutions !== undefined) {
    if (!Array.isArray(raw.conflictResolutions)) {
      return fail('KeyEpochRecord.conflictResolutions must be an array.');
    }
    for (const item of raw.conflictResolutions) {
      if (!isPlainObject(item)) {
        return fail('EpochConflictResolution must be a JSON object.');
      }
      const itemErr = validateAllowedKeys(
        item,
        ALLOWED_CONFLICT_RESOLUTION_KEYS,
        'EpochConflictResolution'
      );

      if (itemErr) return fail(itemErr);
      if (
        !isNonEmptyStr(item.deviceId) ||
        typeof item.kind !== 'string' ||
        !VALID_CONFLICT_RESOLUTION_KINDS.has(item.kind) ||
        !isValidKeyEpochId(item.winningEpochId)
      ) {
        return fail('Malformed EpochConflictResolution entry.');
      }
    }
  }

  for (const op of raw.ops) {
    const opErr = validateEpochOp(op);

    if (opErr) return fail(opErr);
  }

  const treeErr = validateRatchetTreeUpdate(raw.tree);

  if (treeErr) return fail(treeErr);

  if (raw.spaceId !== expectedSpaceId || raw.docId !== expectedDocId) {
    return {
      message:
        'KeyEpochRecord (spaceId, docId) does not match this blind relay room.',
      ok: false,
      reason: 'unauthorized',
    };
  }

  return { ok: true, record: raw as unknown as KeyEpochRecord };
};
