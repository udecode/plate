---
'platejs': patch
---

Fix `BaseFindPlugin` match visibility checks to resolve top-level block hosts in each match's own root instead of the calling view's root, preventing Find from skipping nested-root and culled or virtualized board matches.
