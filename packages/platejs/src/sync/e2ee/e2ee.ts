import { generateKeyPairRaw } from './crypto';
import {
  decryptEnvelope,
  encryptEnvelope,
  isValidRelayBaseVersionAnchor,
  verifyEnvelopeAuthAndAccess,
} from './envelopes';
import {
  createGenesisKeyEpochCore,
  isObj,
  rotateKeyEpochCore,
  unwrapEpochKey,
  verifyKeyEpochGraph,
} from './epochs';
import type { E2eeMemberRole } from './ratchet-geometry';
import type {
  DeviceIdentity,
  E2eeEpochMember,
  E2eeMemberInput,
  KeyEpochId,
  KeyEpochRecord,
  KeyEpochResult,
  VersionVector,
} from './types';

export {
  decryptEnvelope,
  encryptEnvelope,
  isValidRelayBaseVersionAnchor,
  verifyEnvelopeAuthAndAccess,
};
export { unwrapEpochKey, verifyKeyEpochGraph };
export type {
  BlindRelay,
  BlindRelayEnvelopePage,
  BlindRelayEpochResult,
  BlindRelayEvent,
  BlindRelayOptions,
  BlindRelayPublishResult,
  BlindRelayTransport,
  DeviceIdentity,
  DevicePublicIdentity,
  E2eeEpochMember,
  E2eeMemberInput,
  EncryptedEnvelope,
  EncryptedEnvelopeV1,
  EncryptedEnvelopeV2,
  EnvelopeAuditMetadata,
  EnvelopeKind,
  EnvelopeLagStatus,
  EpochConflictResolution,
  KeyEpochId,
  KeyEpochRecord,
  KeyEpochResult,
  LaggingWriterSummary,
  RatchetTreePathEntry,
  RatchetTreeUpdate,
  RelayBaseVersionAnchor,
  StorageAdapter,
  StorageChunk,
  StorageKey,
  TreePathCiphertext,
  UnreadableEnvelope,
  UnreadableEnvelopeReason,
  VerifiedKeyEpochGraph,
  VerifyKeyEpochGraphResult,
  VersionVector,
} from './types';

/** Generates a new device identity with Ed25519 signing and X25519 agreement keys. */
export async function generateDeviceIdentity(
  options?: string | Readonly<{ deviceId?: string; extractable?: boolean }>
): Promise<DeviceIdentity> {
  const deviceId =
    typeof options === 'string'
      ? options
      : (options?.deviceId ?? `dev-${Math.random().toString(36).slice(2, 10)}`);
  const ext = isObj(options) ? Boolean(options.extractable) : false;
  const [
    [signingKeyPair, signingPublicKey],
    [agreementKeyPair, agreementPublicKey],
  ] = await Promise.all([
    generateKeyPairRaw('Ed25519', ext),
    generateKeyPairRaw('X25519', ext),
  ]);
  return {
    agreementKeyPair,
    deviceId,
    publicIdentity: {
      agreementPublicKey,
      algorithm: 'ed25519-x25519',
      deviceId,
      signingPublicKey,
    },
    signingKeyPair,
  };
}

/** Creates and signs the genesis v2 E2EE key epoch for a document. */
export function createGenesisKeyEpoch(
  options: Readonly<{
    adminIdentity: DeviceIdentity;
    createdAt?: number;
    docId: string;
    members: readonly E2eeMemberInput[];
    spaceId: string;
  }>
): Promise<KeyEpochResult> {
  return createGenesisKeyEpochCore(options);
}

/** Rotates membership or keys to produce a signed successor key epoch. */
export function rotateKeyEpoch(
  options: Readonly<{
    addMembers?: readonly E2eeMemberInput[];
    adminIdentity: DeviceIdentity;
    checkpointEnvelopeId?: string;
    createdAt?: number;
    currentMembers?: readonly E2eeEpochMember[];
    parentEpochIds?: readonly KeyEpochId[];
    previousEpoch?: KeyEpochRecord;
    previousEpochs?: readonly KeyEpochRecord[];
    revokeDeviceIds?: readonly string[];
    revokedCutoff?: VersionVector;
    rotateLeafKeys?: Readonly<Record<string, string>>;
    trustedGenesisEpochId?: KeyEpochId;
    updateRoles?: Readonly<Record<string, E2eeMemberRole>>;
  }>
): Promise<KeyEpochResult> {
  return rotateKeyEpochCore(options);
}
