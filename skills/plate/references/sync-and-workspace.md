# Sync, offline E2EE, and workspaces

Pick the narrowest layer needed. Docs: `node_modules/platejs/dist/docs/`.

## Decision tree

| Need | Subpaths & key APIs | Docs |
| --- | --- | --- |
| **Single-room sync** | `platejs/sync`, `platejs/sync/react`, `platejs/sync/server` (`SyncPlugin`, `createSyncServer`, `SyncServerOptions.lens`, `setPresencePointer`, `useSyncRemotePointer`, `createMultiTabCoordinator`, `multiplexWebSocketHandler`) | `sync.md`, `collaboration.md` |
| **Offline & E2EE** | `platejs/sync` (`LocalSyncPlugin`, `indexedDbStorageAdapter`, `opfsStorageAdapter`, `sqliteStorageAdapter`, `createBlindRelay`) + `platejs/e2ee-vault` | `local-sync.md` |
| **Lens & authored** | `platejs` (`defineLens`, `projectDocumentChange`, `liftLensChange`), `platejs/authored`, `platejs/authored/react`, `platejs/comments`, `platejs/comments/react`, `platejs/doc-share` | `authored-changes.md`, `suggestion.md`, `comment.md`, `doc-share.md` |
| **Multi-doc workspace** | `platejs/workspace` (`createWorkspace`, `openWorkspace`, `createWorkspaceBranch`, `openWorkspaceFilesystemBridge`, `createBlobStore`, `verifyCloudSafeFile`) + `platejs/reference` + `platejs/markdown` (`createMarkdownBridgeCodec`) | `workspace.md`, `reference.md`, `markdown.md` |

## Granular `platejs/workspace/*` subpaths

- `platejs/workspace/react`: `WorkspaceProvider`, `useDocHandle`, `useWorkspaceIndex`, `useWorkspaceShape`, `useWorkspaceQuery`.
- `platejs/workspace/server`: `createWorkspaceSyncServer` (`projectSummary` and `lens` run before `ShapeFilter`).
- `platejs/workspace/query`: `createWorkspaceQueryStore` (SQLite FTS5 BM25, keyset pagination, hierarchy, rollups, IVM).
- `platejs/workspace/document-tabs`: multi-tab projection, splitting, reparenting, cross-tab links.
- `platejs/workspace/branch-inbox`: folder-tree branch diffs, write-set fences, selective merge.
- `platejs/workspace/gitsync`: edge-safe Git/MDX patch, diff, conflict and secret scans.
- `platejs/workspace/migrator`: Notion/Obsidian/Logseq/Evernote/Confluence/DOCX import + CloudSafe quarantine.
- `platejs/workspace/supertags`: inherited fields, `.base` views, `/=` formulas.

## Anti-traps

- **Hydrate before writes, flush before destroy:** `await localSyncWhenReady(editor)` and `await localSyncFlush(editor)` from `platejs/sync`.
- **Match comment storage mode:** default is `'external'`; set `storage: 'crdt'` on both client `CommentsPlugin` and server `BaseCommentsPlugin`.
- **Clean up resources:** `branch.destroy()` in `finally`, `detach()` + `await store.close()` on query stores, and binaries `> 64 KB` in `createBlobStore` (`blob:<sha256>`).
- **Prevent LRU eviction:** wrap in `<WorkspaceProvider>` and bind via `useDocHandle` (`maxOpenDocs` default `64`).
- **Use native pointers:** `setPresencePointer` / `useSyncRemotePointer*`, not presence `meta`.
- **Fail closed on CloudSafe:** set `blockPrivateOnTransport: true`; pass uncloned receipts to `assertCloudSafeReceipt`.
