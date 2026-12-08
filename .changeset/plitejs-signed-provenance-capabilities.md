---
'plitejs': patch
---

- Add WebCrypto `did:key` Ed25519 commit signatures, C2PA-shaped `CommitProvenance` assertions, and verifiable `OplogAuditChain` exports to `plitejs/sync/local`.
- Add attenuated offline-verifiable `CapabilityToken` chains (`pcap1.`), audience-signed `CapabilityInvocation` proofs (`pcapi1.`), convergent `CapabilityRevocation` records, declarative `SyncGrant.scope` lens compilation, `createCapabilityAuthorizer`, `SyncServerOptions.isGrantRevoked`, and `createSyncAuditChain` (`HashChainDigest`) across `plitejs/sync/local` and `plitejs/sync/server`.
- Fix `SyncClient` snapshot installation for lens-projected mutable record sets that omit internal `record-meta` entries.
