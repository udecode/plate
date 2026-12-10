---
'plitejs': minor
'platejs': minor
---

Add `createHistoryCoordinator` (`plitejs/history` / `platejs/history`) for chronological undo/redo across mounted editors and workspace actions with action coalescing (`mergeKey`/`mergeWindowMs`), scoped action interleaving (`scopeKey`), held key-repeat pauses at workspace action boundaries, and in-memory cross-mount history retention; add `target?: GlobalHistoryTarget | null` and `beforeinput` (`historyUndo`/`historyRedo`, widening `GlobalHistoryShortcutContext.event` to `InputEvent | KeyboardEvent`) to `useGlobalHistoryShortcuts`; and make `useEditorHistory` delegate unfiltered primary-editor controls to an attached coordinator.
