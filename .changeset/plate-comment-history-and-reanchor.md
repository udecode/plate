---
'platejs': patch
---

- Fix comment undo/redo so diverged threads skip cleanly instead of blocking `Cmd+Z`, allow anchorless range threads on `api.createThread`, and re-verify comment anchors after whole-document replacements
