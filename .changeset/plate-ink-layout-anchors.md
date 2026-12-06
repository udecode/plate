---
'platejs': patch
---

Add `InkPlugin.api.measureAnchor` and `InkPlugin.api.addAnchoredMark` on top of Plite's `AnchorGeometry` so ink marks and stroke-backed text stay locked to measured block, `[data-ink-box]` void, and text geometry across container widths, font sizes, CSS transform scale, and scroll offsets.
