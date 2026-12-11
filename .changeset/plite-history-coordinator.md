---
'plitejs': patch
---

Add `createHistoryCoordinator` (`plitejs/history`) for chronological undo/redo across mounted editors and workspace actions with action coalescing (`mergeKey`/`mergeWindowMs`), scoped action interleaving (`scopeKey`), targeted non-cascading `undoAction(id)`, held key-repeat pauses at workspace action and retained-page boundaries, optional `ensureMounted` cross-page handoff (`'revealed'` status), and in-memory cross-mount history retention that rebases across remote edits; add `target?: GlobalHistoryTarget | null` and `beforeinput` (`historyUndo`/`historyRedo`, widening `GlobalHistoryShortcutContext.event` to `InputEvent | KeyboardEvent`) to `useGlobalHistoryShortcuts`; and make `useEditorHistory` delegate unfiltered primary-editor controls (including retained cross-page availability) to an attached coordinator.
