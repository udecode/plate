---
'platejs': patch
---

- Isolate `BaseFindPlugin` in-transaction updates so rolled-back composed transactions never leak draft matches, skip advances, or clear live highlights
- Advance `BaseFindPlugin` `update.replace()` past locked, void, and struck-suggestion active matches without mutating the document or pushing undo steps
- Paint `BaseFindPlugin` highlights in `AuthoredPlugin` preview views and invalidate cached searches after schema swaps
