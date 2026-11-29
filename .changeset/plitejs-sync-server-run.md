---
'plitejs': patch
---

Add `server.run` to `createSyncServer` for serialized server-side read and write turns with per-actor element ID minting, incremental rollback, and `writePolicy: 'propose-only'` confinement on suggest-only non-deciding grants.
