---
'platejs': patch
---

Re-export causal BeeKEM group E2EE (`verifyKeyEpochGraph`, `mergeEpochs`, `laggingWriters`) from `platejs/sync/local` and Cloudflare blind-relay Durable Object hosting (`blindRelayRoom`, `BlindRelayRoomHost`, `appendOnlySqliteStorage`, `BLIND_RELAY_PROTOCOL`) from `platejs/sync/cloudflare`.

**Migration:**

- Replace `verifyKeyEpochChain` with `verifyKeyEpochGraph`, pass `previousEpochs` to `rotateKeyEpoch`, and pass `epochs` or `verifiedGraph` to `unwrapEpochKey` and `decryptEnvelope`.
- Replace `status.epochForked` with `status.needsEpochMerge`, `status.headEpochIds`, and `status.laggingWriterCount`.
- Replace `rejectStaleEpochWrites` with `maxStaleEpochLag` on `createBlindRelay` and update relay subprotocols to `'blind-relay.2'`.
