---
'plitejs': patch
---

Harden sync E2EE, mesh auth, compliance erasure, and storage backend parity

- Fail closed on unauthenticated `syncMeshPeer` handshakes and untrusted inbound mesh/federation legal-hold or erasure records unless `trustRoots` or explicit opt-out flags (`allowUnauthenticated`, `allowUntrustedCompliance`, `allowUntrustedErasure`) are configured.
- Block plaintext `LocalOplog.exportEntry()` and mesh `oplog-entry` transfer when E2EE is enabled, validate `ErasureCertificate` target document/room IDs on `LocalOplog.applyErasureCertificate()`, and wire `createLocalOplog({ erasureTrustRoots })`.
- Allow Cloudflare `appendOnlySqliteStorage` to delete 7-segment `blind-relay` DEK slot keys for cryptographic erasure while keeping epochs, envelopes, and WORM compliance records append-only.
- Commit erasure certificates atomically and idempotently in `SyncStorage.reset()`, unify outbox-limit pre-checks, dead-letter replay/discard rules, persisted `recorded_at` high-water evaluation, and hold checks across memory, Cloudflare DO, and PostgreSQL storage, fix atomic `revokedMaskedOpKeys` rollback in `LocalOplog`, and unify monotonic leader-epoch flooring across SharedWorker and tab coordinators.
- Persist WORM `ErasureCertificate` entries safely across `LocalOplog`, `BlindRelay`, and `BlobStore` (confirming remote manifest deletion before writing `'local-and-remote'` attestations, persisting certificates before local deletions with idempotent crash recovery, and isolating per-doc hold scopes); serialize `LocalOplog` compliance writes and `compact()` while enforcing epoch-scoped legal holds on `LocalOplog.applyErasureCertificate()`; reject non-room/document erasure scopes and enforce in-transaction epoch/clock holds on `SyncServer.applyFederatedErasure()`; enforce `WorkspaceQueryStore` default clearance on `getDocumentSkeleton()`, `hydrateBlocks()`, `updateBlockHeightHints()`, and summary-only updates; bound client writer and relay dedup sets; fix idle room slot cleanup; and fence `SyncRoomHost` wake reconciliation inside `blockConcurrencyWhile`.
