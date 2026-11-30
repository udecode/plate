---
'platejs': patch
---

- Resolve Shadow DOM targets via `event.composedPath()` in `NodeSelection` keydown and pointer-end listeners so arrow navigation and `lostpointercapture` work inside a `ShadowRoot`.
- Route `NodeSelection` arrow selection updates through `setShownSelectionAsView` so authored preview views lift projected paths to stored targets.
