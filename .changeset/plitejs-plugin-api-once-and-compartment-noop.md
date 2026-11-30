---
'plitejs': patch
---

- Evaluate `plugin.api(...)` once per publication on the main editor instead of twice, keeping the same API object identity across activation callbacks and post-commit reads while preserving per-view evaluation on `createEditorView`
- Treat inline array literals with equal ordered plugin sequences in `definePluginCompartment().of([...])` and `tx.plugins.reconfigure` as no-op swaps instead of re-publishing the configuration
