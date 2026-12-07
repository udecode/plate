---
'plitejs': patch
---

- Add streaming chunked framing and document skeleton/block hydration (`extractDocumentSkeleton`, `workspace.openSkeleton`, `useDocumentSkeleton`, `createWorkspaceSocketCodec`, and opt-in `WorkspaceQueryStore` `storeBlocks`) lifting the 4 MiB sync, storage, and E2EE relay ceiling
