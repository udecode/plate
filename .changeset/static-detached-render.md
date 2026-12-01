---
'platejs': patch
---

Add detached `renderStaticHtml(document, { plugins, schema? })` overload to `platejs/static` so server and worker callers can render static HTML without constructing an activated editor.
