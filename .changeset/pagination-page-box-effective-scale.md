---
'platejs': patch
---

Expose ResizeObserver-measured `effectiveScale` (`pageRect.width / pageWidthPx`) on `PageBox` from `usePageBox` in `platejs/pagination/react` and track ancestor zoom mutations and surface resizes cleanly.
