---
'plitejs': patch
---

- Fix named-root scoping across mark, break, exit-break, and slice-delete commands
- Fix `MultiRangeSelection` handling for `deleteSlice`, `insertText`, `insertBreak`, `insertSoftBreak`, `toggleMark`, and `transposeCharacter`
- Refuse range deletions inside read-only grid cells and explicit `Path` text inserts targeting read-only blocks
- Land `NodeSelection` instead of an inner text caret when deleting a void-default container's last child, and recover a sibling caret when emptying a `min: 0` container
- Preserve `split: 'preserve'` text properties when splitting at offset 0
