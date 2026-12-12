---
'plitejs': patch
---

- Update `HistoryJSON` serialization format to version 9 using canonical V4 change steps without legacy positional replay fields.
- Fix inline `join_nodes` undo data loss after history restore, shared-state redo register stability, workspace undo immutable record rebasing, and set-valued property preservation across rebases.
