---
'platejs': patch
---

Mirror `plitejs` outbox retry backoff, dead-letter quarantine (`OUTBOX_DEFAULT_MAX_ATTEMPTS`, `OUTBOX_MAX_ATTEMPTS`, `computeOutboxBackoffMs`, `outboxIntentStatus`, `nackOutbox`, `replayDeadLetter`, `discardDeadLetter`, `nextOutboxDeadline`), named-root structural identity preservation, and two-way federated sync mount primitives (`defineFieldOwnershipLedger`, `createExternalMountTrigger`, `applyExternalMountInbound`, `deliverExternalMountOutbox`) across `platejs`, `platejs/sync/server`, and `platejs/workspace`.

**Migration:**

- Rename `OutboxIntent.attempts` to `OutboxIntent.attemptCount`.
- Replace `SyncOutboxListOptions.includeAcked` with explicit `statuses?: readonly OutboxIntentStatus[]`.
- Custom `SyncStorage` implementations must implement `nackOutbox`, `replayDeadLetter`, `discardDeadLetter`, and `nextOutboxDeadline`.
