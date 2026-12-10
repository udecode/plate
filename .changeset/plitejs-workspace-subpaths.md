---
'plitejs': patch
---

Split `plitejs/workspace` into domain subpaths, detach standalone workspace runtimes, and unify teardown and filesystem-bridge signatures.

- Move optional workspace domains into `plitejs/workspace/{context,diagnostics,fs,history,local,multibuffer,search,skeleton,transclusion}` and move federated external-mount helpers to `plitejs/sync/server`, keeping `createWorkspace`, graph/index/shape/transport primitives, and the always-on CloudSafe live-document frontmatter parser/evaluator on `plitejs/workspace` (cutting root exports from 354 to 64).
- Replace `workspace.branch()`, `workspace.openSkeleton()`, and `workspace.transaction()` with standalone `createWorkspaceBranch(workspace)` (`plitejs/workspace/history`) and `openDocumentSkeleton(workspace, idOrUrl, options?)` (`plitejs/workspace/skeleton`), and remove `WorkspaceErrorCode` `'transaction-aborted'`.
- Move `openWorkspace` and `coordinatedWorkspaceTransport` to `plitejs/workspace/local`, remove `coordinator` from `CreateWorkspaceOptions`, and add `attachWorkspaceCoordinator(workspace, coordinator, options?)` for pristine in-memory workspaces.
- Change `openWorkspaceFilesystemBridge(workspace, options)` to take `workspace` positionally (removing `workspace` and `TEditor` from `WorkspaceFilesystemBridgeOptions`), and rename `dispose()` to `destroy()` on `MultiBuffer`, `WorkspaceTransclusionController`, and `WorkspaceDiagnosticsConnection`.
- Privatize 11 internal transclusion constants/helpers (`DEFAULT_MAX_TRANSCLUSION_*`, `DEFAULT_TRANSCLUSION_PARAGRAPH_TYPE`, `DEFAULT_TRANSCLUSION_ROOT_SLOT`, `HARD_MAX_TRANSCLUSION_DEPTH`, `WORKSPACE_TRANSCLUSION_ORIGIN`, `extractTransclusionEdges`, `extractTransclusionSubgraph`, `isTransclusionRootKey`, `isValidTransclusionId`).

```diff
- import { createWorkspace, openWorkspace, openWorkspaceFilesystemBridge, createMultiBuffer } from 'plitejs/workspace';
- const branch = ws.branch();
- const skel = await ws.openSkeleton(docId);
- const bridge = await openWorkspaceFilesystemBridge({ workspace: ws, fs, storage, codec });
- mb.dispose();
+ import { createWorkspace } from 'plitejs/workspace';
+ import { openWorkspace } from 'plitejs/workspace/local';
+ import { createWorkspaceBranch } from 'plitejs/workspace/history';
+ import { openDocumentSkeleton } from 'plitejs/workspace/skeleton';
+ import { openWorkspaceFilesystemBridge } from 'plitejs/workspace/fs';
+ import { createMultiBuffer } from 'plitejs/workspace/multibuffer';
+ const branch = createWorkspaceBranch(ws);
+ const skel = await openDocumentSkeleton(ws, docId);
+ const bridge = await openWorkspaceFilesystemBridge(ws, { fs, storage, codec });
+ mb.destroy();
```
