---
'platejs': patch
---

Auto-flush online `LocalSyncPlugin` commits to storage and E2EE blind relays, skip redundant frame minting on clean flushes, and retain recent flushed ancestors to avoid false conflicts across multi-round offline merges.
