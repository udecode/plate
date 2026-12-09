---
'platejs': patch
---

- Move `ink-stroke-text` document records, `read.strokeText`/`read.strokeTexts`, `bindStrokeText`/`setStrokeTextMode`/`unbindStrokeText`, `encodeInkStrokePayload`, and stroke-text data types (`InkPlaybackStroke`, `InkStrokePlaybackPayload`, `InkStrokeTextBinding`, `InkStrokeTextBindingInput`, `InkStrokeTextMode`) onto `platejs/ink` (`BaseInkPlugin`) so headless and synced editors accept stroke-text documents without React
- Remove 20 non-React `InkStrokeText` runtime exports from `platejs/ink/react` (keep `InkPlugin`, `InkContent`, and React anchor/playback types); call stroke-text playback and binding operations through `editor.plugin(InkPlugin)` or `editor.plugin(BaseInkPlugin)`, and import `encodeInkStrokePayload` and stroke-text data types from `platejs/ink`
- Fix multi-view `InkPlugin` anchor host fallback across secondary unmounts and read-only previews, uniform coordinate projection in `renderInkPassageSvg`, and stroke-text widget rendering and click placement on inline-void, link, multi-leaf, and wrapped blocks
