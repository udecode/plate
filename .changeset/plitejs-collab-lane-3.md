---
'plitejs': patch
---

Add one-way server room broadcast events (`server.broadcast`, `sync.subscribeEvent`, `SYNC_MAX_EVENT_BYTES`) and the `'collaboration-snapshot'` canonical update tag on true sync snapshot installs. Add bounded `p:` presence metadata (`sync.setPresenceMeta`, `SyncRemoteCursor.meta`, `SYNC_MAX_PRESENCE_META_BYTES = 256`) with bidirectional `projectRead` masking and view-keyed indexed cursor decorations. Bump `SYNC_RULES` to `11` with compound `withdraw + propose` gap admission across client and server, own-actor delegated withdrawal verdicts, narrowed element format-mark staleness checks, container-aware take-back checks, and `suggest`-grant admission for property mutations on an author's own innermost pending insertions (including upload completion).
