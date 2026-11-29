---
'platejs': patch
---

Fix `EditorRoot` commit observers for named roots, frozen document views, and lazy callbacks

- Deliver root-scoped `onSelectionChange` on named-root `EditorRoot` views
- Skip live owner commit callbacks on frozen document views and avoid replaying prior commits when attaching callbacks after mount
