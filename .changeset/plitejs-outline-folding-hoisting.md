---
'plitejs': patch
---

Add `plitejs/outline` folding and hoisting primitives, folded-interval masking in `HeightMap`, unified `EditorLens` `blocks.hoist`, headless `revealTarget` contributions, `editor.api.dom.reveal`, and automatic unfold in `revealSearchMatch`.

**Migration:** Replace `defineLens({ blocks: { subtree: 'id' } })` with `defineLens({ blocks: { hoist: 'id' } })` (or `{ id, mode: 'container' | 'section' | 'auto', range, protectAnchor }`).
