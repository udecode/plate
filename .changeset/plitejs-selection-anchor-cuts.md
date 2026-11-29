---
'plitejs': patch
---

- Remove the duplicate `SelectionValue` alias (use `EditorSelection`), the one-method `SpanApi` and `SpanInterface` exports (use `LocationApi.isSpan`), and `EditorSelectionTargetOptions`; tighten `LocationApi.isSpan` to reject non-2-length path arrays.
- Promote persistent `editor.anchor` handles created during a committing `editor.update` into live commit tracking so they map across subsequent commits, while keeping `tx.anchor` and internal transform anchors transaction-scoped.
- Split document-view snapshot anchors and shared endpoint mapping into dedicated core modules without altering live or history anchor behavior.
- Preserve named-root metadata when resolving DOM target ranges in `plitejs/react` and recognize expanded target-range boundary spellings (between blocks, next-block offset 0, and adjacent text leaves) without suppressing collapsed cross-block or cross-leaf caret moves.
