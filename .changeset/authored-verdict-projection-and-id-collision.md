---
'platejs': patch
---

Fix `projectAuthoredDocument` to respect settled verdict outcomes in `records['authored-verdicts']` instead of concatenating deleted and inserted leaves, and prevent `authoredPropose` ID allocation from colliding with previously settled verdict IDs.
