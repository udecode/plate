---
'platejs': patch
---

- Clear stored records in `createWorkspaceQueryStore` when `ingest` receives a full document snapshot with `recordSync: true` and no `records`, while keeping metadata-only updates without `document` unchanged
