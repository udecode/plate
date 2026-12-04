---
'platejs': patch
---

Add optional `granularity: 'block'` mode to `AuthoredPlugin.api.proposeComparison` to emit one independently decidable change ID per changed top-level block in a single atomic commit while preserving locked blocks.
