---
'plitejs': patch
---

- Add `plitejs/search` with streaming block search cursors (`compileSearchQuery`, `createSearchCursor`), pure-TS structural AST pattern matching (`matchNodes`), incremental multi-root `createSearchController`, and virtualized highlight/reveal helpers (`createSearchDecorationSource`, `revealSearchMatch`)
- Add lens-confined workspace search and atomic multi-document replace (`createSkeletonSearchCursor`, `searchWorkspace`, `createWorkspaceSearchMultiBuffer`, `replaceInWorkspace`, `SearchRevisionMismatchError`) in `plitejs/workspace`
- Add pluggable `VectorIndexAdapter`, `fuseReciprocalRank`, and `WorkspaceQueryStore.hybridSearchDocs` (with `status().vectorReady`, Worker RPC, and multi-tab coordination) in `plitejs/workspace/query`
