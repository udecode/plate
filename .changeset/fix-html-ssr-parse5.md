---
'platejs': patch
---

Isolate optional peer `parse5` strictly inside `platejs/html/server` so Next.js and SSR builds importing `platejs/html` succeed without installing `parse5`, and mint deterministic Markdown list IDs without `crypto.getRandomValues()` during SSR prerendering.
