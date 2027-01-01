---
'platejs': patch
---

Require a `Span` in `visitBlocks`, instead of a root name or `undefined`

**Migration:** Pass the range that changed. To visit a whole root, say so:

```ts
visitBlocks(editor, span(0, editor.doc.size(root), root), fn);
```
