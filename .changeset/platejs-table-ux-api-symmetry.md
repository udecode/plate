---
'platejs': patch
---

- Add headless table symmetry commands (`read.canMoveRow`, `read.header`, `update.moveRow`, `update.toggleHeader`, `update.clearCells`, `update.duplicateRow`, `update.duplicateColumn`, `update.distributeColumns`), rename `TableMoveColumnOptions` to `TableAxisMoveOptions`, export named table option types, preserve custom border color/style in `toggleBorders`, and inherit per-column header flags on `insertRow`.
- Seed column resize sessions from measured DOM widths on fluid (`defaultTableWidth: null`) tables, copy adjacent widths when inserting columns on resized tables, and complete multi-cell keyboard handling (`Escape`, `Enter`, `ArrowUp`/`ArrowDown`, multi-cell `Tab`, 3-stage `Cmd+A`, and DOM-rect horizontal-X vertical exit).
- Export UI-neutral `useTableControls` from `platejs/table/react` for table edge hit-testing, touch/keyboard resizing, `NodeKey`-anchored column drag, and single-transaction `+` extend bars.
