---
'platejs': patch
---

Freeze editable DOM editability, native text selection, and iOS callouts during active Ink Draw without toggling logical `readOnly`, seal strokes on `lostpointercapture` while holding the live preview until the committed mark paints, keep `Cmd+Z`, `Escape`, and lasso `Backspace`/`Delete` working from the ink layer without focusing the editable on pen or touch, and ignore stylus `pointerType === 'pen'` in `NodeSelection` marquee drags.
