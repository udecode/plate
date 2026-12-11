---
'plitejs': patch
---

- Add `useRangeGeometry` hook to `plitejs/react` for custom reactive range geometry backed by the shared range geometry owner.
- Fix `measureRangeAnchors` and `useRangeAnchorGeometry` so collapsed zero-width carets with non-zero line height report `visible: true` inside bounded viewports.
