---
'plitejs': patch
---

Add pure synchronous `defineTrigger` and `commitOrigin`, transactional `SyncStorage` outbox (`claimOutbox`, `ackOutbox`, `listOutbox`, `listOutboxRooms`), incremental projection cursors (`getProjectionCursor`, `readProjectionDelta`, `commitProjectionCursor`), durable TTL-leased actor presence (`setPresence`, `listActorLeases`), and fenced idempotent server turns (`ifHead.revision`, `lease`, `idempotencyKey`, `cause`).

**Migration:**

- `server.setPresence(...)` returns `Promise<SyncActorLeaseResult>` (`{ ok: true, lease } | { ok: false, reason, actualGeneration }`); check `result.ok` and read `result.lease.generation` for lease-fenced turns.
- `server.run(...)` narrows durable retries via `result.duplicate === true` (without `result.value`).
- Custom `SyncStorage` implementations must implement the outbox, projection cursor, actor lease, and `turnReceipt` methods and return `{ ok: true, floor, revision, outbox }` or a discriminated refusal from `settle`.
