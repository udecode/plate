---
'plitejs': patch
---

- Add `{ status: 'skipped' }` support to `EditorEffectHistoryReplayResult` so diverged session history effects drop cleanly and continue undo/redo instead of blocking the history stack
