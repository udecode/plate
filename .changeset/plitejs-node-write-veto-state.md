---
'plitejs': patch
---

- Pass live `EditorCoreStateView` as the second argument to `nodeWriteVeto` contributors
- Publish and swallow `EditorRefusalError` cleanly when `dispatchCommand` runs outside an active transaction
