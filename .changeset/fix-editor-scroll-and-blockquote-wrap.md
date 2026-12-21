---
'platejs': patch
---

- Cascade `scrollTargetIntoView` across outer scrollable ancestors and `window` instead of stopping at the nearest container
- Reject disallowed child schemas and `nodeWriteVeto`-protected blocks such as boards when wrapping in a blockquote
