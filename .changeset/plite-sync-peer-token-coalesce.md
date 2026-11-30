---
'plitejs': patch
---

- Add `SyncServer.listPeers(room)` and optional/predicate `SyncServer.disconnect(room, match?)` so hosts can enumerate connected peers and refresh or revoke all grants across Cloudflare Durable Object hibernation.
- Support `{ stop: 'auth' | 'room' }` (`SyncTokenResult`) from `webSocketTransport` `token()` callbacks to halt reconnects with terminal `stoppedReason` instead of retrying permanent access loss.
- Coalesce contiguous offline edits into one `SyncKeptItem` card on read-only downgrade, outbox reset, or snapshot catch-up instead of creating one kept item per keystroke.
