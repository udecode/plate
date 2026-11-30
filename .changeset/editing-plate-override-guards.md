---
'platejs': patch
---

- Prevent `OverridePlugin` from deleting empty read-only blocks beside selectable block voids on Backspace/Delete
- Fall through instead of swallowing Enter/Backspace when a `rules` `lift` action produces no change
