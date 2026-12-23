---
'platejs': patch
---

Speed up board picture export by encoding PNGs synchronously without Blink idle-task stalls, gating the WebKit font-load wait to WebKit with embedded fonts, and caching static CSS property metadata and sRGB lookups.
