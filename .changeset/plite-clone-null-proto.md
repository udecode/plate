---
'plitejs': patch
---

Bail out of the fast plain-object clone path for null-prototype objects so native structuredClone prototype semantics match the Hermes fallback.
