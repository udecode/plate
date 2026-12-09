---
'plitejs': patch
'platejs': patch
---

- Collapse cross-editor non-void block drop selection inside the single transfer commit (`onDropResult` now observes the landed caret while `outcome.at` stays the landed `NodeSelection`), consolidate `drag-session` document state into one record, and unify Editable `onDragEnter`/`onDragLeave` under `useRuntimeDragEvents`.
- Fix `checkTransfer` hover parity for schema-`readOnly` and void targets (preserving authored Suggesting-mode struck-content redirects) and include root scroll and border offsets in `Editable` drop-cursor positioning.
- Remove dead/internal and redundant context exports from `platejs/dnd` (`readBlockSnippet`, `countBlocksText`) and `platejs/dnd/react` (`useDndGutterPosition`, `useDndBlockHover`, `writeDndGutterTop`, `DndTableSelectionProvider`, `useDndTableCellSelection`, `attachDragImage`, `readVisibleEditorRect`, `clearExternalDrop`).
