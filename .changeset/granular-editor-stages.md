---
'platejs': patch
---

Editors start with linear undo. Add `HtmlPlugin` for HTML conversion, rich clipboard and custom transfer formats and `HistoryPlugin` for rebasing or replaying effects such as completed uploads.

```ts
import { createEditor, HistoryPlugin, HtmlPlugin } from 'platejs';

const editor = createEditor({ plugins: [HtmlPlugin, HistoryPlugin] });
```

Pass `stages` to `EditorContent` or `PlateView` for nested roots, overlays, external text hosts and hidden boundaries. Import the stages you use from `platejs/react`. Rename `renderUnknownElement` to `unknownWidget`. Move custom rendering callbacks into `registryWidgetAdapter({ renderElement, renderLeaf, renderText })`.

Use `ElementNode` for element and ancestor types, `Descendant` for document nodes and `TextNode` for text. Import DOCX readers and writers from `platejs/docx`, browser paste handling from `platejs/docx/paste`, and sync server adapters from `platejs/sync/server`.
