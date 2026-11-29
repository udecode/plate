---
'platejs': patch
---

- Remove `ExitBreakPlugin` and `PLUGINS.exitBreak`; bind read-only-safe `tx.break.exit` directly in `ExitBreakKit`.
- Consult `shouldMergeNodesRemovePrevNode` for empty-block Backspace merges, guard unselectable block voids with `state.nodes.isSelectable` and facing-edge structural sibling lookups, and fix cross-block `break.splitReset` while preserving required title joins in one Backspace.
