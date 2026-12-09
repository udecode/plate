---
'plitejs': patch
---

- Add monotonic sensitivity-label lattice (`defineSensitivityLattice`, `DEFAULT_SENSITIVITY_LATTICE`, `joinSensitivity`, `dominatesSensitivity`, `readDocumentSensitivity`), O(V+E) Tarjan SCC taint propagation (`propagateTaint`), sensitivity lenses (`createSensitivityLens` with `blocks.admitWrite`), and transitive sensitivity propagation across `plitejs/calc`, `plitejs/interchange`, `plitejs/workspace` (`CloudSafe`), and `plitejs/workspace/query` (SQL, FTS5, and IVM)
- Add `CapabilityToken` and `SyncGrant.scope` clearance attenuation, Ed25519-signed WORM `LegalHold` vetoes across `LocalOplog`, `SyncServer` (Memory, Cloudflare DO SQLite, PostgreSQL), `BlindRelay`, and `BlobStore`, NIST SP 800-88 Rev. 2 v2 shreddable DEK `cryptoShred` with `ErasureCertificate` and `ShreddedEntryHeader` preservation, and offline-verifiable `EDiscoveryManifest` / `ComplianceLedger` exports
