---
'platejs': patch
---

- Refuse mirrored field fills atomically across default `editor.update` calls when a same-name sibling or its enclosing block holds a pending authored deletion.
