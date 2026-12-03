---
'@platejs/slate': patch
---

- Fix `editor.api.isAt` to check all specified flags together (such as `{ block: true, start: true, end: true }`) instead of returning early on the first matching flag.
