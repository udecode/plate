---
'plitejs': patch
---

Add optional `granularity: 'block'` mode to `editor.api.authored.proposeComparison` to emit one independently decidable change ID per changed top-level block in a single atomic commit while preserving admission-protected blocks.
