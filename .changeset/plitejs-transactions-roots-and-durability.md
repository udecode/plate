---
'plitejs': patch
---

Make `tx.roots()` callable inside transactions, spec builders, and `editor.can` dry runs to read draft roots without mutating committed root caches. Isolate throwing post-commit admission, guard publication, and queued notification callbacks so committed listeners and `afterCommit` still run, enforce allowlisted `editor.update` bounds for `changes`, `plugins`, `records`, and `roots`, and strip nested `txOnly` controls recursively in spec builders and dry runs.
