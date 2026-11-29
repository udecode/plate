---
'platejs': patch
---

Remove `useContentRoot`, `ContentRootController`, and `UseContentRootOptions` from `platejs/react`

**Migration:** Use `slots.contentRoot`, `useChildRoot`, and `useRootChrome` for element-owned child roots.
