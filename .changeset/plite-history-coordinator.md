---
'plitejs': minor
'platejs': minor
---

Add `createHistoryCoordinator` (`plitejs/history` / `platejs/history`) for chronological undo/redo across mounted editors and workspace actions with in-memory cross-mount history retention, and add `target?: GlobalHistoryTarget | null` to `useGlobalHistoryShortcuts` so non-editor controllers (`HistoryCoordinator`, `WorkspaceUndoManager`) participate in global shortcut stacking.
