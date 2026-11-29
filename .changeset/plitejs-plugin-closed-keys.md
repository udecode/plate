---
'plitejs': patch
---

- Reject unknown fields in `definePlugin` with a `TypeError` naming the unknown key
- Preserve validated compiled schema identity through plugin publication so live compartment swaps match validated schema state
