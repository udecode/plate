---
'platejs': patch
---

Forward server close codes and reasons in `SyncRoomHost`, defer idle `webSocketTransport` reconnects and token refreshes in hidden tabs, and apply bounded exponential backoff on rate-limit and service-unavailable retries
