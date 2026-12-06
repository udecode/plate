---
'plitejs': patch
---

Upgrade `plitejs/sync/local` to BeeKEM causal `O(log N)` group E2EE (`KeyEpochRecord` v2) and add `blindRelayRoom`, `BlindRelayRoomHost`, and `appendOnlySqliteStorage` to `plitejs/sync/cloudflare` (`BLIND_RELAY_PROTOCOL = 'blind-relay.2'`).

**Migration:**

- Replace `verifyKeyEpochChain(epochs, opts)` with `verifyKeyEpochGraph(epochs, { docId, spaceId, trustedGenesisEpochId })`.
- Pass `previousEpochs` (array of prior epochs) to `rotateKeyEpoch` instead of `previousEpoch`, and pass `{ epochs }` or `{ verifiedGraph }` to `unwrapEpochKey` and `decryptEnvelope`.
- Replace `status.epochForked` with `status.needsEpochMerge`, `status.headEpochIds`, and `status.laggingWriterCount`; call `mergeEpochs()` to converge concurrent offline admin heads.
- Replace `rejectStaleEpochWrites` on `createBlindRelay` with `maxStaleEpochLag` (default `0`) and `maxConcurrentHeads` (default `16`), and upgrade relay WebSocket clients to subprotocol `'blind-relay.2'`.
