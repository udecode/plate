---
'plitejs': patch
---

- Memoize named content-root reads during plain-text serialization and skip fallback root traversal when an encoder returns output, preventing exponential work and duplicate diagnostics on nested named roots.
