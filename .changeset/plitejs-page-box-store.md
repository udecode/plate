---
'plitejs': patch
---

Add host-keyed `usePageBox` (`PageBox`, `PageBoxMargins`, `PliteUsePageBoxOptions`) to `plitejs/pagination/react` with one shared observer registration per editable host, cached ancestor clip/trap classification (zero `getComputedStyle` on scroll), and O(log N) visible-page binary search; harden `normalizePageMargins` to clamp negative/non-finite inputs and remove scroll-time full-document block scans.
