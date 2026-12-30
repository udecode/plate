---
"@platejs/slate": patch
---

- Fix `editor.api.node` and `NodeApi.get` being slow when no node exists at the path. With `@platejs/list`, this made pasting or inserting many blocks at the end of the document quadratic.
