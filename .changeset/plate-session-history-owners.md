---
'platejs': patch
---

Record comment `resolve` and `reopen` in session undo (with per-call `history` option), remove `BaseDatabasePlugin` `replayWrite` store/API, and return native `skipped` results from `createDatabaseHistory`

**Migration:** Register database history replay directly with `editor.api.history.register(databaseWriteEffect, { replay: history.replayWrite })` instead of setting `replayWrite` on `BaseDatabasePlugin` state.
