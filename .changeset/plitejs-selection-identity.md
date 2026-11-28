---
'plitejs': patch
---

- Preserve `editor.read.selection()` object identity (deep-frozen `Range`) across repeated reads, unrelated document, metadata, and state-field commits, and named-root views so React selectors comparing unchanged selections hit `Object.is` with zero deep walk.
