---
'platejs': patch
---

Fix `InkContent` unmount cleanup so `readOnly` transitions keep `contenteditable` in sync instead of overwriting it with stale state.
