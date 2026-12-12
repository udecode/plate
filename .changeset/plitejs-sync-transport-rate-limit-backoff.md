---
'plitejs': patch
---

Support structured rate-limit retry hints (`{ retryAfterMs }` and HTTP `Retry-After`), `{ token, expiresAt }` reuse, and in-flight token coalescing in `webSocketTransport` (`SyncTokenResult`) so transient HTTP `429`/`503` token responses back off cleanly without reconnect storms.
