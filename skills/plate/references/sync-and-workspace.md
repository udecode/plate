# Sync, E2EE, and workspaces

Pick the narrowest layer (`dist/docs/`).

## Decision tree

- **Single-room sync (`sync.md`, `collaboration.md`):** `platejs/sync`, `platejs/sync/react`, `platejs/sync/server` (`SyncPlugin`, `createSyncServer`, `SyncServerOptions.lens`, `setPresencePointer`, `useSyncRemotePointer`, `createMultiTabCoordinator`, `multiplexWebSocketHandler`).
- **Offline & E2EE (`local-sync.md`):** `platejs/sync` (`LocalSyncPlugin`, `indexedDbStorageAdapter`, `opfsStorageAdapter`, `sqliteStorageAdapter`, `createBlindRelay`) + `platejs/labs/e2ee-vault`.
- **Lens & authored (`authored-changes.md`, `suggestion.md`, `comment.md`, `doc-share.md`):** `platejs/labs/lens` (`defineLens`, `projectDocumentChange`, `liftLensChange`), `platejs/authored`, `platejs/authored/react`, `platejs/comments`, `platejs/comments/react`, `platejs/labs/doc-share`.
- **Workspace (`workspace.md`, `reference.md`, `markdown.md`):** `platejs/labs/workspace` (`createWorkspace`, `openWorkspace`, `createWorkspaceBranch`, `openWorkspaceFilesystemBridge`, `createBlobStore`, `verifyCloudSafeFile`) + `platejs/labs/reference` + `platejs/markdown` (`parseMarkdownWithSpans`, `serializeMarkdownPreservingSpans`).

## `platejs/labs/workspace/*`

- `react`: `WorkspaceProvider`, `useDocHandle`, `useWorkspaceIndex`, `useWorkspaceShape`, `useWorkspaceQuery`.
- `server`: `createWorkspaceSyncServer` (`projectSummary` + `lens` run before `ShapeFilter`).
- `query`: `createWorkspaceQueryStore` (SQLite FTS5 BM25, keyset pagination, hierarchy, rollups, IVM).
- `document-tabs`, `branch-inbox`, `gitsync`, `migrator` (Notion/Obsidian/Logseq/Evernote/Confluence/DOCX, CloudSafe), `supertags` (`.base`, `/=`).

## Anti-traps

- Hydrate first, flush on destroy: `localSyncWhenReady(editor)`, `localSyncFlush(editor)` (`platejs/sync`).
- Match comment storage (`'external'` default; `storage: 'crdt'` client + server).
- Clean up: `branch.destroy()` in `finally`, `detach()` + `store.close()`, `> 64 KB` binaries in `createBlobStore` (`blob:<sha256>`).
- Prevent LRU eviction (`maxOpenDocs` `64`): `<WorkspaceProvider>` + `useDocHandle`.
- Use `setPresencePointer`/`useSyncRemotePointer*` (not `meta`); `blockPrivateOnTransport: true`, uncloned receipts to `assertCloudSafeReceipt`.
