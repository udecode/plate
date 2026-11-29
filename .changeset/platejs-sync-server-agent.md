---
'platejs': patch
---

Add `createSyncServerAgent` to `platejs/ai` and re-export `SyncServerRunResult` from `platejs/sync/server` for server-side document agents running directly over authoritative sync rooms under suggest-only grants (caching only successful write receipts under `idempotencyKey`), and scope proposed-block reads to dirty clusters for O(page) large-document reads.
