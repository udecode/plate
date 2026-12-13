---
'platejs': patch
---

Delegate `platejs/pagination/react` `usePageBox` and `PageOverlay` to `plitejs/pagination/react` without private Plite DOM selectors, and remove the duplicate reversed-argument `resolveBlockSectionIndex` export from `platejs/page-chrome` (import `resolveBlockSectionIndex` from `platejs/pagination`).
