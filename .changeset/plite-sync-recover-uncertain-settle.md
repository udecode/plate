---
'plitejs': patch
---

Fix `SyncServer` reconciling connected peers and clearing stale server presence leases across uncertain storage writes, epoch resets, replica-diverged `hello` or cold grant reloads, and concurrent write conflicts
