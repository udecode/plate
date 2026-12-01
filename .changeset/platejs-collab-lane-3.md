---
'platejs': patch
---

Re-export `SyncRoomEvent`, `SyncBroadcastMatch`, `SYNC_MAX_EVENT_BYTES`, `SyncPresenceMeta`, and `SYNC_MAX_PRESENCE_META_BYTES` from `platejs/sync` and `platejs/sync/server`. Upgrade `createAIDraftSession` to per-block revision anchoring, atomic single-commit `withdraw + propose` replacement, and direct refusal handling.
