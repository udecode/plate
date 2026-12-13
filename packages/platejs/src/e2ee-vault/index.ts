export {
  BIP39_ENGLISH_WORDLIST_SHA256,
  DEFAULT_PBKDF2_ITERATIONS,
  deriveRecoveryWrappingKeyPair,
  encodeInjectiveFields,
  generateRecoveryPhrase,
  HARD_MAX_ARCHIVE_BYTES,
  MAX_PAIRING_TTL_MS,
  MAX_PBKDF2_ITERATIONS,
  MIN_FORBIDDEN_TOKEN_BYTES,
  MIN_PBKDF2_ITERATIONS,
  normalizeRecoveryPhrase,
  type RecoveryPhrase,
  type RecoveryWrappingKeyPair,
  type ValidateRecoveryPhraseResult,
  validateRecoveryPhrase,
  VAULT_ARCHIVE_CIPHER,
  VAULT_ARCHIVE_MAGIC,
  verifyEmbeddedBip39Wordlist,
} from './e2ee-vault-01';

export {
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
} from './e2ee-vault-02';

export {
  buildQrSvgPath,
  encodeQrMatrix,
  QrCapacityError,
  type QrMatrix,
  type QrSvgPath,
  renderQrSvg,
} from './e2ee-vault-03';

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
} from './e2ee-vault-04';

export {
  type PlateVaultArchive,
  sealVaultArchive,
  type VaultArchiveDocumentEntry,
  type VaultArchiveKeyWrap,
  type VaultArchivePayload,
  type VaultSealRecipients,
  verifyVaultArchiveSignature,
} from './e2ee-vault-05';

export { inspectVaultArchiveOpacity, openVaultArchive } from './e2ee-vault-06';
