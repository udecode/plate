/** Machine-readable error code carried by `LocalSyncError`. */
export type LocalSyncErrorCode =
  | 'crypto-shred-requires-dek'
  | 'crypto-shredded'
  | 'destroyed'
  | 'invalid-epoch-chain'
  | 'invalid-key'
  | 'invalid-payload'
  | 'invalid-peer-id'
  | 'invalid-storage-key'
  | 'legal-hold-active'
  | 'missing-base'
  | 'mixed-bucket-snapshot'
  | 'relay-rejected'
  | 'schema-mismatch'
  | 'shallow-root-mismatch'
  | 'storage-error'
  | 'unauthorized'
  | 'unsupported-crypto'
  | 'worm-violation';

/** Structured error thrown by local-first sync and storage primitives. */
export class LocalSyncError extends Error {
  override readonly name = 'LocalSyncError';
  readonly code: LocalSyncErrorCode;

  constructor(code: LocalSyncErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}
