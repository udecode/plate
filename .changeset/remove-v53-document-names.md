---
'platejs': patch
---

Remove the v53 document names that plugins, codecs and server features read beside the v54 names:

- **Node types:** `p`, `h1` to `h6`, `hr`, `img`, `code_block`, `column_group`, `table_row`, `table_cell`, `tr`, `td`, `th`, `tableHeader`, `tableHeaderCell`, `inline_equation`, `media_embed`, `footnote` and `footnote_definition`. Use `paragraph`, `heading` with `level`, `horizontalRule`, `image`, `codeBlock`, `columnGroup`, `tableRow`, `tableCell`, `inlineEquation`, `mediaEmbed`, `footnoteReference` and `footnoteDefinition`. A header cell is a `tableCell` with `header: true`.
- **Table:** `colSizes`, row `size` and cell `background`. Use `columnWidths`, `height` and `backgroundColor`.
- **List:** `listStyleType`, the types `todo`, `decimal` and `disc`, and the node type `list`. Use `listType` (`bulleted`, `numbered` or `task`) and `listStyle`.
- **Script:** the marks `subscript` and `superscript`. Use `script: 'sub' | 'sup'`. The shortcut names in `ScriptPlugin` are now `sub` and `sup`.
- **Equation and footnote:** `texExpression` and `footnoteId`. Use `latex` and `ref`.
- **Playbook:** clauses made of adjacent blocks with the same `clauseId`. Use a `clause` container.
- **Live blocks:** the upgrade of a spec with `schemaVersion` below 2.

**Migration:** Run `migrateV54` on each stored document that still has one of these document names. It renames all node types and properties above, moves `footnoteId` to `ref`, and turns a `list` block into flat paragraphs. It throws when an old and a new name hold different values, and when a `list` block has text beside its blocks.

`migrateV54` does not change clauses or live blocks. Put the blocks of one clause in a `clause` container. An old live block still renders, in the layout that it was saved with.
