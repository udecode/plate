---
'plitejs': patch
---

- Preserve named roots across `state.points.*`, `state.ranges.*`, and character-step reads, and reject mismatched roots in `range()`
- Land a collapsed caret in the default block after deleting all blocks in a `min: 1` or `prefix` root via `NodeSelection`
- Deep-freeze `SelectionApi.text` insertion marks and `Anchor.resolve()` values, and accept omitted options in `tx.anchor` and `editor.anchor`
- Read Shadow DOM selection endpoints consistently across selection import/export and restore partial expanded delete fallback in `beforeinput`
