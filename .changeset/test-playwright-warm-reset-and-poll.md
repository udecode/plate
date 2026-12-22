---
'@platejs/test': patch
---

Reuse warm Playwright contexts across viewport changes and Input-only CDP sessions, support in-page example reset and dirty-pointer mouse resets, return fresh fast-poll interval arrays immune to Playwright mutation, cache the Playwright browser-ops evaluator per window with a CSS textbox root locator, and shrink clipboard lock hold time in native copy/cut capture.
