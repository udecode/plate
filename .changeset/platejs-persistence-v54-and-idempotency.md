---
'platejs': patch
---

- Refuse combining legacy `suggestion_*` marks with native node `.authored` marks or `authored-*` document record sets in `migrateV54` instead of silently overwriting native marks.
- Preserve `fill.*` element IDs when `migrateDocument` validates an already-current envelope with no migration steps or comment anchor/range mappings, restoring strict idempotency for `plate migrate run --check`.
