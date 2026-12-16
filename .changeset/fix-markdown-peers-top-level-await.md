---
'platejs': patch
---

Remove top-level `await` from `platejs/markdown` optional peer loading so browser bundles stay synchronous ESM modules on iOS Safari while preserving lazy optional-peer error reporting in Node.js.
