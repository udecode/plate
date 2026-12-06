---
'platejs': patch
---

Dispatch persisted named envelopes in `migrateDocument` by lineage `id` and `version`, running the ordered step chain for older versions without fingerprint matching and admitting lossless same-version additive schema changes while failing closed with a schema mismatch error on lossy repairs, set canonicalization takeovers, unique-value rewrites, lost authored members, dropped records, or validation errors. Remove `sourceFingerprints` from `defineDocumentMigrations`.

**Migration:** Delete `sourceFingerprints` from every `defineDocumentMigrations({ ... })` call and remove any `import { fingerprint } from './migrations/.../from'` imports used only for it.
