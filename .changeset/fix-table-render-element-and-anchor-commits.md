---
'platejs': patch
---

- Fix table row reconciliation and text-host stamping for custom `renderElement` tables
- Honor `renderElement.domSpec` for native block rendering alongside React `renderElement` fallbacks
- Fix `commit.changed.anchors()` reporting moved anchors on commits wrapped by `platejs/react`
