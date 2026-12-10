---
'platejs': patch
---

Mirror the `plitejs/workspace` domain subpath split and runtime detachment across `platejs/workspace/*` and `platejs/sync/server`.

- Add `platejs/workspace/{context,diagnostics,fs,history,local,multibuffer,search,skeleton,transclusion}` identity mirrors and move federated external-mount re-exports to `platejs/sync/server`, keeping `createWorkspace`, `createPlateDocProjection`, `extractPlateDocProjection`, core graph/index/shape/transport primitives, and CloudSafe frontmatter evaluators on `platejs/workspace`.
- Follow the `plitejs/workspace` standalone factory and teardown contract: `createWorkspaceBranch(workspace)`, `openDocumentSkeleton(workspace, idOrUrl, options?)`, `attachWorkspaceCoordinator(workspace, coordinator, options?)`, positional `openWorkspaceFilesystemBridge(workspace, options)`, and `destroy()` on `MultiBuffer`, `WorkspaceTransclusionController`, and `WorkspaceDiagnosticsConnection`.
