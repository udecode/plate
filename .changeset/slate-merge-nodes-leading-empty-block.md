---
"@platejs/slate": patch
---

- Merge adjacent text nodes with the same marks in `mergeNodes` when the document's first block has no children, so normalization no longer loops after a step empties the leading block.
