---
'plitejs': patch
---

Route all deep cloning through Hermes-safe `cloneValue`, harden fallback parity for built-in types and `ArrayBufferView` offsets, fix `SelectionApi.text` mark isolation and `SelectionApi.equals` built-in/cycle comparisons, prevent cyclic stack overflow during duplicate-node admission, and freeze fitted ranges on the canonical reuse fast path.
