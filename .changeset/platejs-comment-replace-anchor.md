---
'platejs': patch
'plitejs': patch
---

- Fix a comment thread stretching over replacement content when its text is replaced as part of a larger edit, such as `tx.value.replace` or a remote peer's replace. The thread now re-attaches to its quoted text when the new content still has it, and otherwise reads `status: 'unavailable'` until its text comes back, so typing in the new content no longer rewrites and syncs its comment record on every keystroke.
