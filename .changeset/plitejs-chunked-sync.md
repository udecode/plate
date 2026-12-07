---
'plitejs': patch
---

- Add streaming chunked framing and document skeleton/block hydration (`extractDocumentSkeleton`, `workspace.openSkeleton`, `useDocumentSkeleton`, `createWorkspaceSocketCodec`, and opt-in `WorkspaceQueryStore` `storeBlocks`) lifting the 4 MiB sync, storage, and E2EE relay ceiling
- Add crash-safe chunked offline `storage-outbox` persistence, bounded `BlindRelay.listEnvelopes({ maxResponseBytes })` pagination, client-side chunked E2EE snapshot envelopes (`sealChunkedEncryptedSnapshot`, `openChunkedEncryptedSnapshot`, `createChunkedSnapshotAssembler`, `maxSnapshotPlaintextChunkBytes`), and sparse virtualized viewport primitives (`createSparseHeightMapViewport`, `useSparseHeightMapViewport`, and `VirtualizedEditorContent` `heightHint`/`onViewportRangeChange`)
