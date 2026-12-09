---
'platejs': patch
---

- Fix board clipboard shortcuts inside Shadow DOM and modal dialogs, skip arming the transient clipboard bridge on read-only or locked operations, and recover board keyboard input immediately when no clipboard event follows
- Fix board Escape handling inside modal dialogs, multi-board clipboard fallback, and cross-realm iframe camera and toolbar guards
