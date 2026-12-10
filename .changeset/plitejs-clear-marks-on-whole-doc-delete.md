---
'plitejs': patch
---

Clear lingering inline marks (excluding `authored`) and pending marks when deleting the entire document content without replacement text so typing `/` or new text on an emptied document starts cleanly.
