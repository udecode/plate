# Sync, offline storage, E2EE, and multi-document workspaces

Pick the narrowest sync layer the app needs:

- **Single-room real-time sync:** `platejs/sync`, `platejs/sync/react`, `platejs/sync/server`, `platejs/sync/postgres`, `platejs/sync/cloudflare` (`SyncPlugin`, `createSyncServer`, `postgresStorage`, `syncRoom`). See `sync.md` in `node_modules/platejs/dist/docs/`.
- **Offline persistence, cold merge, and E2EE:** `platejs/sync/local` (`LocalSyncPlugin`, `createLocalOplog`, storage adapters, WebCrypto E2EE, `createBlindRelay`). See `local-sync.md`.
- **Multi-document graph, indexes, transactions, and Shape partial sync:** `platejs/workspace`, `platejs/workspace/react`, `platejs/workspace/server`. See `workspace.md`.

## Offline storage and E2EE (`platejs/sync/local`)

1. Pick a lock-free `StorageAdapter`: `indexedDbStorageAdapter()` (browser, no WebLocks), `opfsStorageAdapter()` (browser, no `COOP`/`COEP`), `sqliteStorageAdapter(driver)` (Node/Bun/React Native/DO SQLite), or `memoryStorageAdapter()` (tests).
2. Mount `LocalSyncPlugin.create({ docId, storage, e2ee?, mergeStrategy?, compactAfterOps? })` on `createEditor(...)`.
3. Wait for `await editor.api.localSync.whenReady()` before programmatic writes (the editor stays read-only while `status().phase === 'hydrating'`), and call `await editor.api.localSync.flush()` before `editor.destroy()`.
4. Exchange payloads with `editor.api.localSync.export({ mode, from? | spans? | frontiers? })` (`'update'`, `'updates-in-range'`, `'snapshot'`, `'shallow-snapshot'`) and `importBatch(payloads, { strategy: 'auto' | 'keep-conflicts' })`.
5. For zero-knowledge E2EE, generate a device identity (`generateDeviceIdentity()`), mint a genesis epoch (`createGenesisKeyEpoch`), rotate keys with `rotateKeyEpoch` + `editor.api.localSync.rotateEpoch(record)`, and pass `{ identity, initialEpochs, relay, spaceId, trustedGenesisEpochId }` in `e2ee`.

## Multi-document workspaces (`platejs/workspace`)

1. Create a workspace with `createWorkspace({ createEditor, projection: createPlateDocProjection(), transport? })` or hydrate from storage with `openWorkspace({ createEditor, projection: createPlateDocProjection(), storage })`.
2. Address documents with `parseDocId` and `formatDocUrl` / `parseDocUrl` (`doc://<id>[?root=<root>][#<blockId>]`).
3. Read live links and backlinks via `workspace.graph.backlinks(id)`, `outgoing(id)`, `unresolved()`, `reachable()`, and `hasCycle(id)`.
4. Define incremental cross-document views with `defineWorkspaceIndex` (singleton, keyed DAG, or `from: 'docs'` bucket indexes) and read them with `workspace.readIndex(...)` or `useWorkspaceIndex`.
5. Stage atomic multi-document edits inside `workspace.transaction((branch) => ...)`.
6. Stream filtered subsets from `createWorkspaceSyncServer` (`platejs/workspace/server`) using `workspace.subscribeShape({ where })` or `useWorkspaceShape` (`platejs/workspace/react`). Server `projectSummary` and `lens` always run before evaluating `ShapeFilter`.
7. In React, wrap the tree in `<WorkspaceProvider workspace={workspace}>` and bind editors via `useDocHandle(workspace, docId)` so handles retain against LRU eviction (`maxOpenDocs` default `64`) and release on unmount.
