---
'platejs': patch
---

Guard `TablePlugin`, board, IME, and DOM keyboard handlers when `event.key` or `event.code` is missing (such as iPadOS Safari Apple Pencil Scribble events).
