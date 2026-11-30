---
'plitejs': patch
---

Fix `editor.api.dom.scrollIntoView` to reveal targets in outer scrollable ancestors and the window when a registered scroll container sits outside the viewport, while keeping smooth-scroll displacement clamped to each container's bounds.
