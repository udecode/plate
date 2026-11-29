---
'plitejs': patch
---

- Add `history: 'isolate'`, `tx.history.isolate()`, and canonical tag `'history-isolate'` for standalone undo steps that block both automatic and explicit merges, and keep `history: 'new-batch'` / `tx.history.newBatch()` open for compatible follow-up edits within `newBatchDelay`
- Add `History.fromJSON(editor, json, { value })` to validate saved history against a replacement document for atomic `tx.value.replace` + `tx.history.restore`, and report an explicit mismatch error when restored history does not match the committed document
- Remove internal `unsettle`, `rest`, and `carried` fields from public `Batch`, cut `CarriedRun`, `HistoryBatchJSON`, `HistoryControlTx`, and `SerializedEditorSelection` re-exports from `plitejs/history`, and narrow `HistoryJSON.undos`/`redos` to `readonly unknown[]`
- Clear history on plugin-removal migrations even when schema identity does not change, isolate different property keys on single-node merges, and avoid cloning retained batches when trimming at `maxDepth`
