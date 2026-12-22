---
'platejs': patch
---

Refresh short-lived sync tokens proactively before `expiresAt` and recover once from expired-grant WebSocket auth closes (`4001`, `4003`, `4401`, `4403`) in `webSocketTransport` without dropping pending edits
