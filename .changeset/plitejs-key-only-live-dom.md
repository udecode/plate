---
'plitejs': patch
---

Remove `data-editor-path` from live rendered DOM nodes and `RenderElementProps['attributes']` / `RenderTextProps['attributes']`; live DOM bindings now identify mounted nodes by `data-editor-node-key` alone.

**Migration:** Resolve live node paths from `data-editor-node-key` via `editor.read((state) => state.nodes.get(nodeKey)?.[1])` or look up mounted nodes by key via `editor.key(path)`. `<EditorStatic>` continues to emit `data-editor-path`.
