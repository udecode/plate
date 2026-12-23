---
'@platejs/test': patch
---

Avoid creating unused Playwright browser contexts for tests that do not request `page` or `context` while preserving failure-state capture across active contexts.
