---
'plitejs': patch
---

Escalate colliding created element IDs across all v4 element-creating step pairs (`insert_node`, `split_node`, `wrap_inline`) during `rebaseV4Changes`, and read `state.records` dynamically in `docViewFromMutableState` so multi-step register rebases see prior register updates.
