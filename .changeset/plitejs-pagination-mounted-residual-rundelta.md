---
'plitejs': patch
---

Fix mounted pagination residual correction to accumulate running deltas across page breaks instead of overshooting downstream breaks and oscillating on long documents.
