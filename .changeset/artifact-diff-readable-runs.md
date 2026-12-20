---
'platejs': patch
---

Coalesce whitespace bridges and collapse low-overlap full rewrites in `diffWords` and `writeProposal` so tracked AI rewrites read as whole deleted and inserted runs instead of word-by-word interleaving.
