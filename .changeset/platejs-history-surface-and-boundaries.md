---
'platejs': patch
---

- Re-export the trimmed `platejs/history` surface (`Batch`, `History`, `HistoryJSON`, `HistoryStateApi`, `HistoryTxApi`) with `tx.history.isolate()`, `history: 'isolate'`, and `History.fromJSON(editor, json, { value })`
- Keep consecutive field fills after a role switch grouped in one undo step, isolate find/replace, lint fixes, input-rule follow-ups, and upload insertions as standalone undo steps, and report caught error causes on comment replay failures
