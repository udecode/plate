---
"@platejs/slate": minor
"@platejs/core": minor
---

- Fix undo and redo throwing or restoring stale content after changes applied without saving, such as collaborative edits. Ports the history fixes from slate 0.148.0 (ianstormtaylor/slate#6437, #6438, #6439).
  - Normalization that runs after an undo or redo now updates the undo and redo stacks. Before, a redo or a later undo could throw when normalization had removed or moved a node.
  - Undo and redo steps now transform consistently against splits, merges, moves, property changes and node removals.
  - Fewer steps are dropped when merges, removals and moves overlap.
- Add a `keepRemoteContent` option to `withHistory` and `HistoryPlugin` (ianstormtaylor/slate#6440). When it's on, undoing a block you inserted keeps text other users typed inside it. It's off by default.
