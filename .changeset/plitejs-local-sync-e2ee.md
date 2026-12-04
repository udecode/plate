---
'plitejs': patch
---

- Add `plitejs/sync/local` with lock-free `StorageAdapter` drivers (`memoryStorageAdapter`, `indexedDbStorageAdapter`, `opfsStorageAdapter`, `sqliteStorageAdapter`), causal `LocalOplog` with 4-mode export (`update`, `updates-in-range`, `snapshot`, `shallow-snapshot`), cold three-way merge, pure-TS WebCrypto E2EE (`generateDeviceIdentity`, `createGenesisKeyEpoch`, `rotateKeyEpoch`, `verifyKeyEpochChain`, `encryptEnvelope`, `decryptEnvelope`, `deriveEpochSubkey`), `createBlindRelay`, and the `localSync()` plugin.
- Add optional durable `storage` and `locks` (`createWebLocks`) options to `sync()` and three-way cold-merge recovery for expired offline edits on `plitejs/sync`.
- Add `openWorkspace({ storage })` and `workspace.flush()` to `plitejs/workspace` for durable multi-document cohort persistence.
