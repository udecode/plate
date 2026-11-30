---
'platejs': patch
---

- Fix table `Backspace` after a table with a node-selected empty paragraph and route table `NodeSelection` reads directly through `state.selection.value()`
- Fix Shadow DOM and nested-editor pointer and right-click containment in `NodeSelection`
- Remove internal `EditorTargetRuntime` and `TargetFreshnessRequest` re-exports from root barrels
