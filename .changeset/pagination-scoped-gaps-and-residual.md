---
'platejs': patch
---

- Replace full-document pagination break stylesheet rebuilds with a single CSS custom property rule and bound residual break verification to the visible page window on long documents
- Converge windowed lazy line probing across cascading page breaks on scrolled or resized long documents
