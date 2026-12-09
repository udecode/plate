---
'plitejs': patch
---

Harden sync E2EE, mesh auth, compliance erasure, and storage backend parity

- Fail closed on unauthenticated `syncMeshPeer` handshakes and untrusted inbound mesh/federation legal-hold or erasure records unless `trustRoots` or explicit opt-out flags (`allowUnauthenticated`, `allowUntrustedCompliance`, `allowUntrustedErasure`) are configured.
- Block plaintext `LocalOplog.exportEntry()` and mesh `oplog-entry` transfer when E2EE is enabled, validate `ErasureCertificate` target document/room IDs on `LocalOplog.applyErasureCertificate()`, and wire `createLocalOplog({ erasureTrustRoots })`.
- Allow Cloudflare `appendOnlySqliteStorage` to delete 7-segment `blind-relay` DEK slot keys for cryptographic erasure while keeping epochs, envelopes, and WORM compliance records append-only.
- Commit erasure certificates atomically and idempotently in `SyncStorage.reset()`, unify outbox-limit pre-checks and hold evaluation across memory, Cloudflare DO, and PostgreSQL storage, fix atomic `revokedMaskedOpKeys` rollback in `LocalOplog`, and unify monotonic leader-epoch flooring across SharedWorker and tab coordinators.
