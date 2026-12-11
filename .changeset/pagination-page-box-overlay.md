---
'platejs': patch
---

Add reactive `usePageBox` hook and zoom-invariant `PageOverlay` slot to `platejs/pagination/react` so page-anchored overlays track the active page's rendered content box and automatically portal out of ancestor CSS zoom or fixed-containing-block transforms.
