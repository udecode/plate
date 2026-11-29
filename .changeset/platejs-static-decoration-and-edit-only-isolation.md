---
'platejs': patch
---

Isolate static rendering from editing-only plugin behavior and fix static equation round-tripping:

- Add `decorate.static?: boolean` (default `true`) on plugin definitions and set `static: false` on `BaseFindPlugin`, `BaseLintPlugin`, `YjsPlugin`, and `SyncReactPlugin` so editing overlays never render in `<EditorStatic>` or `renderStaticHtml`.
- Filter static decoration sources by plugin name when `renderStaticHtml` receives `presentation`.
- Suppress `editOnly` components, `render.attributes`, `inject.nodeProps`, `leafAttributes`, `textAttributes`, and wrapper slots across all static renders, with or without `presentation`.
- Support unbound component-object `afterNodeChildren` slots (such as `React.memo`) in `<EditorStatic>`.
- Preserve `attributes.ref` (composing with `ref` when both exist) and make `path` optional on `EditorElement` from `platejs/static`.
- Keep surrounding spaces when `parseHtml` collapses whitespace around static zero-width `\uFEFF` placeholders inside `data-editor-string` elements.
