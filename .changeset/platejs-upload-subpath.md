---
'platejs': patch
---

Export `UploadPlugin` and upload helpers from `platejs/upload` instead of root `platejs`, and resolve Bun runtime imports on `#dnd-platform` and `#html-platform` to server platform modules.
