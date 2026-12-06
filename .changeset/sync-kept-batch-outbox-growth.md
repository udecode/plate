---
'plitejs': patch
---

- Fix typing slowdown in synced rooms that hold a kept edit: each keystroke no longer rewrites every kept edit to the outbox, and a kept edit no longer stores every later change in the room.
