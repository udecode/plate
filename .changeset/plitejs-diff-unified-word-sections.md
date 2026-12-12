---
'plitejs': patch
---

Use word-level semantic diffing when building text sections in `compare()` so `comparison.change` matches `comparison.changes[].effects` across Unified and Split views without merging nearby edits or splitting modified tokens mid-word.
