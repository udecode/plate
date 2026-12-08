---
'plitejs': patch
---

Add deterministic outbox retry backoff, dead-letter quarantine (`nackOutbox`, `replayDeadLetter`, `discardDeadLetter`, `nextOutboxDeadline`, `computeOutboxBackoffMs`, `outboxIntentStatus`), named-root structural reference identity across commits and V4 transforms, and neutral two-way federated sync mounts (`defineFieldOwnershipLedger`, echo-guard reconciler, `createExternalMountTrigger`, `applyExternalMountInbound`, `deliverExternalMountOutbox`) across `plitejs`, `plitejs/sync/server`, `plitejs/sync/cloudflare`, `plitejs/sync/postgres`, and `plitejs/workspace`.

**Migration:**

- Rename `OutboxIntent.attempts` to `OutboxIntent.attemptCount`.
- Replace `SyncOutboxListOptions.includeAcked` with explicit `statuses?: readonly OutboxIntentStatus[]` (defaulting to live non-acked, non-dead-letter statuses).
- Custom `SyncStorage` implementations must implement `nackOutbox`, `replayDeadLetter`, `discardDeadLetter`, and `nextOutboxDeadline`.
