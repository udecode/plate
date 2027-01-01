# Sync, E2EE, and workspaces

Pick the narrowest layer (`dist/docs/`).

## Decision tree

- **Single-room sync (`sync.md`, `collaboration.md`):** `platejs/sync`, `platejs/sync/react`, `platejs/sync/server` (`SyncPlugin`, `browserStore`, `webSocketTransport`, `loopbackTransport`, `createSyncServer`, `SyncRoomHost`, `SyncReactPlugin`, `syncSetPresence`, `useSyncPeers`, `useSyncStatus`).
- **Offline & E2EE (`local-sync.md`):** `SyncPlugin.configure({ store: browserStore(), ... })` for offline persistence; `platejs/sync/e2ee` (`encryptedTransport`, `generateDeviceIdentity`, `createGenesisKeyEpoch`) + `BlindRelayRoomHost` (`platejs/sync/server`) for end-to-end encrypted rooms (`generateDeviceIdentity` and `createGenesisKeyEpoch` are also re-exported from `platejs/labs/e2ee-vault`).
- **Lens, authored & comments (`authored-changes.md`, `suggestion.md`, `comment.md`, `doc-share.md`):** `platejs/labs/lens` (`defineLens`, `composeLenses`, `createSensitivityLens`, `defineRecordLens`, `lensesOf`), `platejs/authored` (`AuthoredPlugin`, `authoredEditor`, `authoredPropose`, `authoredAccept`, `authoredReject`, `authoredChanges`), `platejs/authored/react` (`AuthoredReactPlugin`, `useAuthoredChanges`, `useAuthoredView`), `platejs/comments` (anchor-first `CommentStore` outside doc: `CommentsPlugin`, `memoryComments`, `remoteComments`, `createEncryptedCommentStore`), `platejs/comments/react` (`CommentsPlugin`, `useCommentThreadIndex`, `useOpenCommentThreadIds`), `platejs/labs/doc-share`.
- **Workspace (`workspace.md`, `reference.md`, `markdown.md`):** `platejs/labs/workspace` (`DocSource`, `DocCatalog`, `readDocGraph`, `createPlateDocProjection`, `createWorkspaceTransclusion`, `openWorkspaceFilesystemBridge`, `createBlobStore`, `verifyCloudSafeFile`) + `platejs/labs/reference` + `platejs/markdown` (`parseMarkdownWithSpans`, `serializeMarkdownPreservingSpans`).

## `platejs/labs/workspace/*`

- `react`: `WorkspaceProvider`, `useDocSource`, `useWorkspaceTransclusion`.
- `server`: `createWorkspaceSyncServer` (`projectSummary` + `lens` run before `ShapeFilter`).
- `query`: `createWorkspaceQueryStore` (SQLite FTS5 BM25, keyset pagination, JSON1 generated columns, grouped record aggregations).
- `document-tabs`, `branch-inbox`, `gitsync`, `migrator` (Notion/Obsidian/Logseq/Evernote/Confluence/DOCX, CloudSafe), `supertags` (`.base`, `/=`).

## Anti-traps

- Pass `authoredEditor(editor)` to `<Plate>` / toolbars when showing suggestions, and pass raw `editor` to saving, sync, and exports.
- Wait for room hydration with `syncWhenSynced(editor)` (`platejs/sync`); check `syncStatus(editor).kept` or `useSyncKept` for refused edits.
- Clean up: `branch.destroy()` in `finally`, `detach()` + `store.close()`, `> 64 KB` binaries in `createBlobStore` (`blob:<sha256>`).
- Provide open editors via `<WorkspaceProvider source={source}>` and read them with `useDocSource()`.
- Use `syncSetPresence` / `useSyncPeers` for presence; `blockPrivateOnTransport: true`, uncloned receipts to `assertCloudSafeReceipt`.
