---
'plitejs': patch
---

- Guard void-boundary backward delete against read-only elements, write vetoes, isolating/void targets, and schema containment across both commands and `tx.text.deleteBackward()`
- Preserve named-root selection on start-of-block breaks, `NodeSelection` node transforms, and struck-content break/soft-break landing
- Guard `transposeCharacter` against `NodeSelection` and read-only targets
- Fix grid-edge `insertNodes`/`splitNodes` landing, whole-document `[grid, p, grid]` landing, cell-end void range removal, and required-remainder caret placement on top-level whole-block deletion
