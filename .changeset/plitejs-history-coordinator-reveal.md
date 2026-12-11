---
'plitejs': patch
---

- Unify cross-page retained mounts and hidden-root reveal through `HistoryCoordinator` `ensureMounted(key, { direction, entry, root? })` with two-press reveal semantics.
- Route focused secondary-root `<EditorContent root={...} />` editables through their enclosing bound `HistoryCoordinator` while keeping standalone `createEditorView(editor, { root })` views confined.
- Unlock `useEditorHistory` availability when the coordinator can reveal a hidden root, fall through unmatched or non-writable `EditorFrame` shortcuts, and forward `scopeKey` on recorded coordinator actions.
