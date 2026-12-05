---
'plitejs': patch
---

- Export `canonicalJsonString` and `canonicalDocumentDigest` from `plitejs`
- Add `author` and `origin` attribution on `EditorUpdatePolicy` and `EditorCommit`
- Add causal replay (`checkout`, `diff`, `blame`, `revert`, filtered `entries`), PLOP v2 attribution hashing, descendant ID remint propagation, and shallow record CRDT convergence to `LocalOplog`
- Add origin/author-scoped `undo`, `redo`, `revert`, `entries`, `trackedOrigins`/`ignoredOrigins`, parent-liveness `"block" | "skip"` refusals, and overlapping peer delete deduplication to `HistoryPlugin`
- Add `createWorkspaceUndoManager` and cohort attribution (`author`, `origin`, `txid`) with atomic live-merge rollback and incarnation fencing to `plitejs/workspace`
- Fix cross-root `NodeKey` uniqueness on shared-object restores and align ordered join/removal review-tree prefix completion with editing
