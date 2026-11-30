---
'plitejs': patch
---

Add one-way server room broadcast events (`server.broadcast`, `sync.subscribeEvent`, `SYNC_MAX_EVENT_BYTES`) and the `'collaboration-snapshot'` canonical update tag on true sync snapshot installs. Add bounded `p:` presence metadata (`sync.setPresenceMeta`, `SyncRemoteCursor.meta`, `SYNC_MAX_PRESENCE_META_BYTES = 256`) with bidirectional `projectRead` masking and view-keyed indexed cursor decorations. Bump `SYNC_RULES` to `10` with compound `withdraw + propose` gap admission across client and server, own-actor delegated withdrawal verdicts, narrowed element format-mark staleness checks, and container-aware take-back checks.
