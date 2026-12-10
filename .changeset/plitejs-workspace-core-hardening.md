---
'plitejs': patch
---

Fix workspace sync, cohort persistence, checkpoint, MultiBuffer, transclusion, search, undo, diagnostics, and filesystem bridge edge cases:

- Roll back `server.updateDoc()` mutations when the updater throws and compensate multi-doc server storage writes when `commitBatch` is unavailable.
- Transmit delete tombstones when CloudSafe `maxSensitivity` is configured and clear transport-blocked latches on delete.
- Resolve cold-delete undo capture in storage + coordinator workspaces, generate per-instance cross-tab commit IDs with initial follower catchup, and preserve multi-doc projected reconnect suppression.
- Preserve handle summaries on transient transport disconnect, roll back failed create/merge projections, invalidate/revoke local skeleton views on edits and branch deletes, and emit `beforeEvict` across all editor teardown paths.
- Persist checkpoints before mutating memory, pin branch-referenced checkpoints during eviction, capture idle documents by default, and recreate deleted documents on restore.
- Clean up failed `createMultiBuffer()` allocations, guard disposed and multi-block transclusion writes, resolve search MultiBuffer hits by stable block ID, fence async undo/redo against intervening edits, fail closed on unlensed diagnostics fallback, and reject filesystem bridge path collisions.
