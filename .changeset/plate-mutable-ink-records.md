---
'platejs': patch
---

- Re-export `defineRecordSet`, fractional-index helpers, and record CRDT primitives from `platejs`.
- Declare `BaseInkPlugin` `ink-digitized` as a typed `mutable: true` record set and update digitized metadata atomically without dropping and recreating records.
