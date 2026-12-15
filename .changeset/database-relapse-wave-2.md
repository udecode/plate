---
'platejs': patch
---

Harden `platejs/database` runtime, history, and view hooks, and remove internal runtime plumbing exports (`createDatabaseAutoUpdateController`, `appendRows`, `applyRowValues`, `writeTooBig`, `invertSchemaChange`, `labelForSchemaChange`, snapshot view/row mutation helpers, and history key/timeout constants) from the `platejs/database` barrel.

**Migration:** Replace direct `createDatabaseAutoUpdateController` calls with `createDatabaseRuntime({ autofill })`.
