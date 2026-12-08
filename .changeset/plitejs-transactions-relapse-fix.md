---
'plitejs': patch
---

- Speed up multi-step updates (`tx.blocks.set`, `tx.blocks.toggle`, `tx.nodes.replace`, `tx.nodes.wrap`, and `tx.nodes.unwrap`) by composing pending changes lazily via balanced reduction instead of eagerly on every step
- Isolate throwing `subscribeNodeChange`, `subscribeTextChange`, and read-only view subscribers through `lifecycleErrorSink` so remaining listeners still run
- Seal `editor.can` dry runs against `tx.plugins.reconfigure`, `DocumentView` writes, and live un-staged speculative lane mutations, and keep `tx.value` read-only inside plugin corrections
- Preserve outer command-frame state on nested checks and normalize all four selection kinds in named-root `tx.value.replace`
