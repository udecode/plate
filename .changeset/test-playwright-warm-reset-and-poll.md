---
'@platejs/test': patch
---

Reuse warm Playwright contexts across viewport, userAgent, and Input-only CDP sessions; support in-page example reset with dirty-tracked storage and pointer resets; return fresh fast-poll interval arrays immune to Playwright mutation; cache the Playwright browser-ops evaluator per window with 1-IPC selection, click-point, and DOM-shape paths; reuse warm CDP sessions for IME composition; and avoid redundant scenario snapshots, clipboard tracker cleanups, and passing diagnostic reads.
