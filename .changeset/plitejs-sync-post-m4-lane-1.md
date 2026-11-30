---
'plitejs': patch
---

- Add `access: 'read'`, optional `expiresAt`, `server.updateGrant`, `server.disconnect`, and `onError` to `plitejs/sync/server`
- Move auth tokens out of `Sec-WebSocket-Protocol` into protocol v2 `hello` and `reauth` frames (`SYNC_PROTOCOL = 2`)
- Add discriminated `SyncStatus` (`opening | connecting | connected | offline | stopped`), core write admission, `restart()`, `whenSynced()`, `resetOutbox()`, and lossless `SyncKeptItem.text` / `exportChange()` to `plitejs/sync`
- Add row-per-batch IndexedDB outbox (`editor-sync-outbox-v2`), cold-boot `(room, actor)` LRU snapshot cache (`clearSyncCache`), drain-time plain text coalescing, and browser lifecycle / 50 ms presence throttling
- Persist Cloudflare Durable Object connection state in SQLite (`sync_connections`) with `< 128 B` attachments, subclass-safe `alarm()`, `ping`/`pong` auto-response, and typed `SyncRoomHost<TServer>.server`
