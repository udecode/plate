---
'platejs': patch
---

Deliver updated elements synchronously from `ElementProvider` to `useElement` consumers without a one-frame stale render, while preserving nested-provider isolation and commit-only store updates for `useElementSelector`.
