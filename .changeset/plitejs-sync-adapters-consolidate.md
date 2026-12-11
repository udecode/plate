---
'plitejs': patch
---

- Add `waitUntil` to `RoomState`, allow async `SyncRoomHost.fetch` overrides (`Response | Promise<Response>`), and forward `holdTrustRoots` on `BlindRelayRoomHostOptions`.
- Remove unused `createUpgradeResponse` and `createWebSocketPair` options from `BlindRelayRoomHostOptions`.
- Persist `receipt.txId` on `sqliteStorage` and `postgresStorage`, enforce WORM `recorded_at` monotonicity and erasure certificate verification on `appendComplianceEntry`, and fix `memoryStorage` null reservation remapping.
- Fix Durable Object room hibernation leak/displacement handling, outbox alarm quarantine ordering, >100 SQLite topic filters, literal chunk-magic payload corruption in `appendOnlySqliteStorage`, and blind-relay WebSocket routing, subprotocol validation, and per-socket message serialization.
