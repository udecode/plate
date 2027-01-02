export {
  BIP39_ENGLISH_WORDLIST_SHA256,
  DEFAULT_PBKDF2_ITERATIONS,
  deriveRecoveryWrappingKeyPair,
  generateRecoveryPhrase,
  MAX_PBKDF2_ITERATIONS,
  MIN_PBKDF2_ITERATIONS,
  normalizeRecoveryPhrase,
  type RecoveryPhrase,
  type RecoveryWrappingKeyPair,
  type ValidateRecoveryPhraseResult,
  validateRecoveryPhrase,
  verifyEmbeddedBip39Wordlist,
} from './recovery';
export { encodeInjectiveFields } from './crypto';
export {
  HARD_MAX_ARCHIVE_BYTES,
  MIN_FORBIDDEN_TOKEN_BYTES,
  VAULT_ARCHIVE_CIPHER,
  VAULT_ARCHIVE_MAGIC,
  type PlateVaultArchive,
  sealVaultArchive,
  type VaultArchiveDocumentEntry,
  type VaultArchiveKeyWrap,
  type VaultArchivePayload,
  type VaultSealRecipients,
  verifyVaultArchiveSignature,
  inspectVaultArchiveOpacity,
  openVaultArchive,
} from './archive';
export {
  MAX_PAIRING_TTL_MS,
  computeDocManifestHash,
  createPairingCommitment,
  createPairingOffer,
  createPairingReveal,
  deriveEphemeralSharedSecret,
  derivePairingMailboxId,
  derivePairingSas,
  type E2eePublicDeviceDescriptor,
  generateEphemeralPairingKeyPair,
  type PairingCommitment,
  type PairingOffer,
  type PairingReveal,
  type PairingSasResult,
  parseAndVerifyPairingOffer,
  SAS_EMOJI_TABLE,
  type SasEmoji,
} from './pairing';
export {
  buildQrSvgPath,
  encodeQrMatrix,
  QrCapacityError,
  type QrMatrix,
  type QrSvgPath,
  renderQrSvg,
} from './qr';
export {
  type CombineEscrowSharesResult,
  combineEscrowShares,
  createEscrowKeyBundle,
  type EscrowKeyBundle,
  type EscrowShare,
  rewrapEscrowShareForRequester,
  splitEscrowSecret,
  unwrapEscrowShare,
  type WrappedEscrowShare,
  wrapEscrowShareForRecipient,
} from './escrow';
export {
  type CausalAuthorityResolution,
  resolveCausalAuthorityDag,
} from '../sync/e2ee/authority-dag';
export {
  deriveX25519KeyPairFromSecret,
  fromBase64Url,
  toBase64Url,
} from '../sync/e2ee/crypto';
export {
  type BlindRelay,
  createBlindRelay,
  loopbackBlindRelayTransport,
} from '../sync/e2ee/blind-relay';
export {
  type BlindRelayOptions,
  memoryRelayStore,
  type RelayStore,
} from '../sync/e2ee/blind-relay-core';
export { decryptEnvelope, encryptEnvelope } from '../sync/e2ee/envelopes';
export {
  createGenesisKeyEpoch,
  rotateKeyEpoch,
  unwrapEpochKey,
  verifyKeyEpochGraph,
} from '../sync/e2ee/epochs';
export { generateDeviceIdentity } from '../sync/e2ee/identity';
export type { E2eeMemberRole } from '../sync/e2ee/ratchet-geometry';
export type {
  BlindRelayEpochResult,
  BlindRelayEvent,
  BlindRelayHandlers,
  BlindRelayLog,
  BlindRelayPublishResult,
  BlindRelayScope,
  BlindRelayTransport,
  DeviceIdentity,
  DevicePublicIdentity,
  E2eeEpochMember,
  E2eeMemberInput,
  EncryptedEnvelope,
  EnvelopeBase,
  EnvelopeKind,
  EpochConflictResolution,
  KeyEpochId,
  KeyEpochRecord,
  KeyEpochResult,
  RatchetTreePathEntry,
  RatchetTreeUpdate,
  RelayPage,
  RelayRecord,
  TreePathCiphertext,
  UnreadableEnvelopeReason,
  VerifiedKeyEpochGraph,
  VerifyKeyEpochGraphResult,
  VersionVector,
} from '../sync/e2ee/types';
export {
  computeMembersHash,
  type EpochMembershipOp,
  isPowerOfTwo,
  nextPowerOfTwo,
  type RatchetConflictResolution,
  type RatchetEpochLike,
  type RatchetEpochMember,
  type RatchetInternalNode,
  type RatchetMemberInput,
  type TreePathCiphertext as RatchetPathCiphertext,
  type RatchetTreePathEntry as RatchetPathEntry,
  type RatchetTreeUpdate as RatchetTreeUpdatePayload,
  type ReconstructedRatchetTree,
  signRatchetEpoch,
  sortMembershipOps,
} from '../sync/e2ee/ratchet-geometry';
export {
  buildRatchetTreeUpdate,
  verifyAndApplyRatchetTreeUpdate,
} from '../sync/e2ee/ratchet-tree';
export { unwrapRatchetEpochKey } from '../sync/e2ee/ratchet-unwrap';
