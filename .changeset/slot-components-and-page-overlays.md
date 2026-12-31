---
'platejs': patch
---

- Type `slotFacet` as `SlotComponent`, so an object literal in place of a component is a compile error **Migration:** Replace `provide(slotFacet, { component, name, pluginKey })` with `slotView` from `platejs/react`:
  ```tsx
  slotView('afterEditable', MentionCombobox);
  ```
- Render Copilot ghost text in an overlay at the caret, outside the editable and hidden in print
- Render only a page's own footnotes in `PagedFootnotesBand`, keep a selection and its edits in one footnote, and return `Escape` to the citation of that footnote
- Draw table rows directly in the `<tbody>` that a table component puts its `children` in
