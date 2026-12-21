---
'platejs': patch
---

Fix initial WebSocket sync hydration to send snapshots before `connected` on seeded rooms, rewrite non-delegated actor IDs when rooms grant delegated actors, and return refused receipts if `SyncRoomHost` admit throws.
