---
'platejs': patch
---

- Move `ink-stroke-text` document records, `read.strokeText`/`read.strokeTexts`, and `bindStrokeText`/`setStrokeTextMode`/`unbindStrokeText` onto `BaseInkPlugin` (`platejs/ink`) so headless and synced editors accept stroke-text documents without React
- Remove 19 internal `InkStrokeText` runtime exports from `platejs/ink/react` (keep `InkPlugin`, `InkContent`, `encodeInkStrokePayload`, and stroke-text types); call stroke-text playback and binding operations through `editor.plugin(InkPlugin)` or `editor.plugin(BaseInkPlugin)` instead
- Fix multi-view `InkPlugin` anchor host fallback across secondary unmounts and read-only previews, uniform coordinate projection in `renderInkPassageSvg`, and stroke-text widget rendering and click placement on inline-void, link, multi-leaf, and wrapped blocks
