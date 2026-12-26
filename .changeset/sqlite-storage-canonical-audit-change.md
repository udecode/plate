---
'platejs': patch
---

Normalize `sqliteStorage.entries()` in `platejs/sync/cloudflare` with `canonicalAuditChange` so audit reconciliation and compaction digests match `onAdmit` across Durable Object cold restarts
