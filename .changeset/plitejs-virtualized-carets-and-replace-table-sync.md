---
'plitejs': patch
---

- Remote caret and selection geometry (`useSyncRemoteCursorGeometry` and other range geometry owners) skip ranges in blocks a virtualized editable has not mounted, instead of resolving them against the DOM on every commit. Typing with many collaborators parked outside the window no longer pays per caret.
- A `tx.value.replace` that puts a block container, such as a table, where the old document had a paragraph now syncs in one commit. The sync server used to refuse it as invalid and roll the writer back.
