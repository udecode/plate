---
'platejs': patch
---

Fix ink clipboard and stroke-text validation: preserve `brush.style` and partial inline `voids` across copy/paste, ignore malformed `application/x-editor-ink` clipboard payloads without throwing, and reject invalid brush styles, non-positive sizes or opacities, and inverted timings in `decodeInkStrokePayload`.
