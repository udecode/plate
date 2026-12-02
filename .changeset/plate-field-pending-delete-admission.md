---
'platejs': patch
'plitejs': patch
---

- Refuse mirrored field fills atomically across default, mixed, post-patch, same-transaction, and exclusive child-root `editor.update` commits when a field or same-name sibling holds a pending authored deletion, while keeping `collaboration`-tagged peer commits and standalone or batch authored review decisions unblocked.
