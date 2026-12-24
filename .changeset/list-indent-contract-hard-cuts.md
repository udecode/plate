---
'platejs': patch
---

- Enforce locked-block checks, list-family continuation protection, `indentMax * offset` clamping, `match` predicates, and target schema guards across `BaseIndentPlugin.update` (`setParagraphIndent`, `setTabStops`, `increase`, `decrease`, `set`)
- Fix `BaseListPlugin.read.isActive` to enforce `style` matching and return `false` when selection is unset, return actual change status from `update.clear`, respect existing list kind and assign `listId` in `update.upsert`, and skip locked items without partial-write false returns in `update.restart`
- Restore `ListType`, `ListStyle`, `ListLevel`, `ListStyleScheme`, `ListMarker`, `IndentChangeOptions`, and `ParagraphIndentInput` public exports and remove unused `BaseListPlugin.commands` (`toggleList`, `toggleTodo`) and `BaseIndentPlugin` `indent`/`outdent` aliases
