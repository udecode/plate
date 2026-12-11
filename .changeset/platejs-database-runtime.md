---
'platejs': patch
---

- Add `createDatabaseRuntime` to `platejs/database` for transport-agnostic per-database FIFO mutation queuing, optimistic snapshot patching, cell and structural undo/redo replay, abort reconciliation, and queue-head autofill revalidation.
- Enforce single-deadline admission queuing in `createDatabaseHistory().createAction` and add queue-head `revalidate` support to `createDatabaseAutoUpdateController` commits.
