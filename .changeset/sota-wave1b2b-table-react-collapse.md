---
'platejs': patch
---

- Replace the table hooks of `platejs/table/react` with `useTableSurface()`, which takes no arguments and gives the handles, insert buttons, resizing and menus of one table at a time. Remove `useTableControls`, `useTableResize`, `useTableActiveOverlay`, `useTableSplitCell`, `useTableToolbarDismissal`, `useHasTables`, `schedulePassiveTableSync`, the `useSurface*` hooks and their types **Migration:** Reinstall `@plate/table` and `@plate/table-toolbar-button`. In controls of your own, spread the props for each axis and place them with the styles:
  ```tsx
  const { controls, resize } = useTableSurface();

  return <div {...controls.column.resize} style={resize.column ?? undefined} />;
  ```
- Pass the table and the number of selected cells to `useTableFloatingToolbar(table, cellCount)`, which also dismisses the toolbar
- Resize columns without a render or an edit until the pointer lets go, as one undo step
- Fix the drag of rows and columns in a table with merged cells, which did nothing or moved another column. Rows and columns that a merged cell holds together now move as one
- Fix the copy of some cells of a table, which put the whole table on the clipboard
- Move the header rows into the `<thead>` when you turn on "Repeat header on pages" in an open document
- Fix cut and paste in a read-only `PlateView`, which changed the selected cells of an editable view of the same document
- Fix the first resize of a table with only some column widths, which replaced the widths it had
- Fix the line of a column resize in a table with `layout: 'wide'`, which was away from the pointer
- Hide the handles and insert buttons of rows and columns that `LockPlugin` keeps from that edit, and all controls in a preview of suggested changes
