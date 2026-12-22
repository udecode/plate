---
'@platejs/test': patch
---

Reuse the warm Playwright CDP session for `context.newCDPSession(page)`, verify `RegExp` text and selector readiness inline during `openExample` remounts, skip redundant intermediate scenario snapshots and passing trace writes, and fix native paste tracker cleanup and lock poll interval reuse.
