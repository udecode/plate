---
'plitejs': patch
---

Speed up typing in a synced room with many collaborators:

- Map each remote caret through a confirmed change once, instead of again on every local keystroke, so leased carets in a large document no longer re-index it per key.
- Skip resolving the top undo step when a keystroke cannot merge with it, so the first keystroke after a click no longer replays an old undo step through every remote change since.
- Resolve a collapsed remote caret's DOM position once per measure.
