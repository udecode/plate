---
'platejs': patch
---

- Enforce `decide: false` and `access: 'none'` grants in `syncDecide` and prevent `suggest` actions from overwriting document prose via `previewDocuments` when step replay is unavailable.
- Refresh stampless external-store snapshots on subscribe attachment, subscribe `usePageBox({ pageIndex: 'active' })` to selection changes, ignore unrelated sibling scroll events in `usePageBox`, preserve existing `EditorRoot` presentation bindings across sibling roots, and guard `useWorkspaceQuery` against stale async responses and circular or `BigInt` query specs.
