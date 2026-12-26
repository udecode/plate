# Sync, offline E2EE, and workspaces

Pick the narrowest layer (`dist/docs/`).

## Decision tree

- **Single-room sync (`sync.md`, `collaboration.md`):** `platejs/sync`, `platejs/sync/react`, `platejs/sync/server` (`SyncPlugin`, `createSyncServer`, `SyncServerOptions.lens`, `setPresencePointer`, `useSyncRemotePointer`, `createMultiTabCoordinator`, `multiplexWebSocketHandler`).
- **Offline & E2EE (`local-sync.md`):** `platejs/sync` (`LocalSyncPlugin`, `indexedDbStorageAdapter`, `opfsStorageAdapter`, `sqliteStorageAdapter`, `createBlindRelay`) + `platejs/e2ee-vault`.
- **Lens & authored (`authored-changes.md`, `suggestion.md`, `comment.md`, `doc-share.md`):** `platejs` (`defineLens`, `projectDocumentChange`, `liftLensChange`), `platejs/authored`, `platejs/authored/react`, `platejs/comments`, `platejs/comments/react`, `platejs/doc-share`.
- **Workspace (`workspace.md`, `reference.md`, `markdown.md`):** `platejs/workspace` (`createWorkspace`, `openWorkspace`, `createWorkspaceBranch`, `openWorkspaceFilesystemBridge`, `createBlobStore`, `verifyCloudSafeFile`) + `platejs/reference` + `platejs/markdown` (`createMarkdownBridgeCodec`).

## `platejs/workspace/*`

- `react`: `WorkspaceProvider`, `useDocHandle`, `useWorkspaceIndex`, `useWorkspaceShape`, `useWorkspaceQuery`.
- `server`: `createWorkspaceSyncServer` (`projectSummary` + `lens` run before `ShapeFilter`).
- `query`: `createWorkspaceQueryStore` (SQLite FTS5 BM25, keyset pagination, hierarchy, rollups, IVM).
- `document-tabs`, `branch-inbox`, `gitsync`, `migrator` (Notion/Obsidian/Logseq/Evernote/Confluence/DOCX + CloudSafe), `supertags` (`.base`, `/=` formulas).

## Anti-traps

- Hydrate before writes, flush before destroy: `localSyncWhenReady(editor)`, `localSyncFlush(editor)` (`platejs/sync`).
- Match comment storage (`'external'` default; set `storage: 'crdt'` on client and server).
- Clean up: `branch.destroy()` in `finally`, `detach()` + `store.close()`, binaries `> 64 KB` in `createBlobStore` (`blob:<sha256>`).
- Prevent LRU eviction (`maxOpenDocs` `64`): `<WorkspaceProvider>` + `useDocHandle`.
- Use `setPresencePointer`/`useSyncRemotePointer*` (not presence `meta`); set `blockPrivateOnTransport: true`, pass uncloned receipts to `assertCloudSafeReceipt`.
