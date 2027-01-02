---
'platejs': patch
---

Fix features that missed v54 names or properties in a document:

- Render a table cell with `header: true` as a header cell, and text with `script` as `<sub>` or `<sup>`, in email and RSS from `platejs/labs/emailpress`
- Read a list item as a list item, and skip a `horizontalRule`, in speech from `platejs/labs/doc-audio`
- Scan the `latex` of an equation in `platejs/labs/guardrails`
- Read `<sub>` and `<sup>` as `script` when HTML is parsed without a DOM
- Migrate v53 lists with `migrateV54` when its plugins include `ListPlugin`, and drop an old property that holds the same value as its v54 name
- Number lists in email, RSS and plain text from `platejs/labs/emailpress` by `listId`, `listStart` and `listRestart`, as the editor does
- Keep the table, list, spacing and code properties of a block in `sanitizeBuildingBlockNodes` from `platejs/labs/format-blocks`, and use `textAlign` for its style blueprints
- Report table content that DOCX export leaves out as `unsupported-content`
- Leave footnote definitions without a `ref` out of `createPageFootnotesLens`
