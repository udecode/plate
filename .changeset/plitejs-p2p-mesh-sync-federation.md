---
'plitejs': patch
---

Add `plitejs/sync/mesh` for pure-TS Negentropy V1 RBSR, Willow metadata-before-payload P2P sync over `MeshTransport` (WebRTC, LAN, BLE), and multi-region `SyncServer` room federation (`createRoomFederationPeer`, `SyncServer.applyFederated`, `SyncServer.applyFederatedErasure`). Fix live cutoff-revocation checks in `verifyCapabilityInvocation` and `CapabilityAuthorizer.isGrantRevoked`, and fix record deletion diffing back to recordless snapshots in `documentChangeBetween`.
