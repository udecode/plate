---
'platejs': patch
---

- Add `platejs/search` mirroring `plitejs/search` (`compileSearchQuery`, `createSearchCursor`, `matchNodes`, `createSearchController`, `createSearchDecorationSource`, `revealSearchMatch`) and delegate `BaseFindPlugin` onto it
- Re-export workspace streaming search, atomic multi-document replace, and hybrid vector RRF APIs from `platejs/workspace` and `platejs/workspace/query`
