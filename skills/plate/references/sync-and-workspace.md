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

## Markdown vault bridge, wikilinks, and CloudSafe (`platejs/markdown`, `platejs/workspace`, `platejs/reference`)

1. Enable native Obsidian `[[wikilink]]`/`![[embed]]` output with `BaseReferencePlugin.configure({ initialState: { markdownFormat: 'wikilink' } })` from `platejs/reference` (parsing accepts both `ref:` and `[[...]]`/`![[...]]` regardless of `markdownFormat`; unsupported marks or citation metadata fall back to `ref:`).
2. For diff-minimal disk round-trips, use `parseMarkdownWithSpans` and `serializeMarkdownPreservingSpans` (`platejs/markdown`) directly, or wrap plugins with `createMarkdownBridgeCodec({ plugins, defaultReferenceFormat? })` (defaults unconfigured `BaseReferencePlugin` to `'wikilink'` and `lossPolicy` to `'allow'`). Untouched blocks, frontmatter comments, HTML comments, CRLF, and UTF-8 BOM stay verbatim; semantic mismatches on re-parse fall back to fresh serialization.
3. Open a lossless 3-way disk-vs-CRDT vault bridge via `await openWorkspaceFilesystemBridge({ codec, fs, storage, workspace, oplogForDoc?, conflictPolicy?, deletePolicy?, blockPrivateOnTransport? })` (`platejs/workspace`), using `memoryFileSystemAdapter` in tests and `normalizeVaultPath` for POSIX `VaultPath` validation. Cold imports use `workspace.importCold`/`workspace.readDocument` without hydrating `'idle'` editors, and 4-pass `rebindDocumentIds` preserves block and `listId` identity without writing IDs to `.md` files. Defaults: `conflictPolicy: 'conflict-file'`, `conflictWinner: 'crdt'`, `deletePolicy: 'keep-crdt'`, `massAbsenceThreshold: 0.5`, `verifyDigestOnEcho: true`.
4. Single-authority folder locking uses `acquireFolderAuthorityLock(fs, { leaseMs?, stealStale? })` at `CANONICAL_AUTHORITY_LOCK_PATH` (`'.workspace/authority.lock'`) with per-acquisition `leaseToken` fencing, single-flight `renew`, and fail-closed refusal on live leases, corrupt locks, or foreign sync sentinels (Obsidian Relay/Sync, PeerDraft, iCloud bird/conflict files).
5. Enforce fail-closed privacy egress with `parseStrictFrontmatter`, `verifyCloudSafeFile(fs, relPath, { liveDocument?, policy? })`, and `assertCloudSafeReceipt(receipt)` (WeakSet-backed so `{ ...receipt }` clones fail). `DEFAULT_CLOUD_SAFE_POLICY` blocks `private: true`, `local_only: true`, `no_cloud: true`, `cloudSafe: false`, `ai: false`, private `visibility`/`sync` values, and malformed frontmatter; `blockPrivateOnTransport: true` blocks private docs from pushing over `WorkspaceTransport`.
