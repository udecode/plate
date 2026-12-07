---
'platejs': patch
---

- Re-export chunked document sync and skeleton hydration APIs (`extractDocumentSkeleton`, `workspace.openSkeleton`, `useDocumentSkeleton`, `createWorkspaceSocketCodec`, and `WorkspaceQueryStore` `storeBlocks`) from `platejs/sync*` and `platejs/workspace*`
- Re-export chunked E2EE snapshot helpers (`sealChunkedEncryptedSnapshot`, `openChunkedEncryptedSnapshot`, `createChunkedSnapshotAssembler`, `maxSnapshotPlaintextChunkBytes`) from `platejs/sync/local` and sparse virtualized viewport APIs (`createSparseHeightMapViewport`, `useSparseHeightMapViewport`, `VirtualizedEditorContent` `heightHint`/`onViewportRangeChange`) from `platejs/react/virtualized`
