---
'platejs': patch
---

- Publish comment anchor, orphan, and CRDT thread updates once per editor commit instead of firing intermediate notifications before reconciliation completes.
- Preserve CRDT comment anchor convergence across unresolved hydration, anchor detachment, and failed live re-anchors.
