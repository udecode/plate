---
'platejs': patch
---

Flush pending `useWorkspaceLocalSave` saves on `pagehide` and `visibilitychange` with an optional `onBeforeUnload` hook, and add `mutateWithStatus` to `createLocalWorkspaceStore` to report persistence outcomes.
