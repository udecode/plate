---
'plitejs': patch
---

Add optional `locality: 'block'` opt-in on `DecorationSource` for virtualized viewport narrowing, defer initial compilation of block-local read-only sources until mount, and allocate the structural decoration engine lazily on first structural output.
