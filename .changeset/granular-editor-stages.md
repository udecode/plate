---
'platejs': patch
---

Editors start with linear undo. Add `HtmlPlugin` for HTML conversion, rich clipboard and custom transfer formats and `HistoryPlugin` for rebasing or replaying effects such as completed uploads.

```ts
import { createEditor, HistoryPlugin, HtmlPlugin } from 'platejs';

const editor = createEditor({ plugins: [HtmlPlugin, HistoryPlugin] });
```

Pass `features` to `EditorContent` or `PlateView` for nested roots, decorations, external text hosts and hidden boundaries. Import the features you use (`nestedRoots`, `decorations`, `externalText`, `hiddenBoundaries`) from `platejs/react`. Rename `renderUnknownElement` to `unknownWidget`. Use `nodeView({ spec, type })` and `markView({ mark, spec })` for pure-DOM elements and marks, or `nodeView({ component, hydrate, type })` / `markView({ component, mark })` for React components (or pass `nodeViews({ components: { card: Card } })` in `features`). The `renderElement`, `renderLeaf`, `renderText` and `renderVoid` callbacks have been removed.

Use `createEditor` from `platejs/react` for scoped views with `lens`, `authored` or `nested`, and for the shared toolbar and trailing block pointer behavior. `EditorRoot` with a headless editor can mount a named root, observe changes and disable editing without locking programmatic writes.

Use `ElementNode` for element and ancestor types, `Descendant` for document nodes and `TextNode` for text. Import DOCX readers and writers from `platejs/docx`, browser paste handling from `platejs/docx/paste`, and sync server adapters from `platejs/sync/server`.
