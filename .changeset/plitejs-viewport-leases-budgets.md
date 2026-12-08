---
'plitejs': patch
---

Add collaborative viewport, spotlight, and follow presence (`setPresenceViewport`, `setPresenceFollow`, `SyncStatus.peer`, `useSyncRemoteViewport*`, `useSyncRemoteSpotlightIds`, `useSyncRemoteFollowerIds`), TTL-leased soft block/range reservations on `SyncServer.setPresence` with opt-in `respectReservations` and `useSyncRemoteReservation*` hooks, and deterministic per-turn `MutationBudget` guards (`maxBytes`, `maxOps`, `maxTouchedBlocks`) on `SpeculativeLane` and `SyncServer`
