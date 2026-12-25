# Authoring and customizing Plate plugins

Read `node_modules/platejs/dist/docs/plugin.md`, `plugin-methods.md`, and `plugin-components.md` first.

## Core plugin model

1. **Define:** `definePlugin({ key, options?, requires?, conflicts?, build })` from `platejs` returning facets and command overrides (`nodeSchema`, `markSchema`, `propertySchema`, `schemaContribution`, `keymap`, `override`, `provide`).
2. **Configure:** `.configure({ component, ... })` sets plugin options or presentation overrides (no `.extend()`).
3. **React views & factories:** `nodeView(...)`, `markView(...)`, `withReactExtensions(BasePlugin, () => [...])` (`platejs/react`); frozen factories (`SyncPlugin.create(opts)`) for per-editor resources.
4. **Read & mutate:** `createEditor({ plugins })` (`platejs`) or `useCreateEditor` + `EditorRoot` + `EditorContent` (`platejs/react`). Read via standalone queries (`valueGet`, `childrenGet`, `selectionGet`, `hasPlugin`, `pluginOptions`, `getPluginStore`), `usePluginStore`, `useElement(MyPlugin)`, or `useElementSelector` (`EditorElementProps<typeof MyPlugin>`). Mutate via `editor.update((tx) => ...)` and standalone verbs/commands (`textInsert`, `toggleMark`, `tx.run(Command, input)`).
5. **Shortcuts:** fail-closed by default; `readOnly: true` only on viewer-safe shortcut handlers in `keymap(key, { ... })`.

## Granular subpath router

Verify exports in `node_modules/platejs/package.json` (`exports`) and `.d.ts`. Docs: `node_modules/platejs/dist/docs/`.

| Domain | Subpaths | Docs |
| --- | --- | --- |
| Core, DOM, React, SSR | `platejs`, `platejs/core`, `platejs/dom`, `platejs/react`, `platejs/static` | `editor.md`, `document-model.md`, `static.md` |
| Codecs | `platejs/markdown`, `platejs/html`, `platejs/html/server`, `platejs/docx`, `platejs/docx/paste` | `markdown.md`, `html.md`, `docx.md`, `serializing.md` |
| Tables, media, layout | `platejs/table`, `platejs/media`, `platejs/upload`, `platejs/dnd`, `platejs/column`, `platejs/callout`, `platejs/code-block/codemirror`, `platejs/math`, `platejs/toc` | `table.md`, `media.md`, `upload.md`, `dnd.md`, `code-block.md`, `toc.md` |
| Data, boards, decks, calc | `platejs/database`, `platejs/database/react`, `platejs/database/records`, `platejs/database/automations`, `platejs/board`, `platejs/deck`, `platejs/calc`, `platejs/field` | `board.md`, `deck.md`, `field.md` |
| Pagination, ink, format | `platejs/pagination`, `platejs/ink`, `platejs/non-printing/react`, `platejs/format-blocks`, `platejs/footnote` | `pagination.md`, `ink.md`, `non-printing.md`, `format-blocks.md`, `line-height.md`, `indent.md` |
| History, review, schema | `platejs/history`, `platejs/authored`, `platejs/comments`, `platejs/diff`, `platejs/find`, `platejs/lock`, `platejs/migrations` | `history.md`, `authored-changes.md`, `suggestion.md`, `comment.md`, `diff.md`, `lock.md`, `schema.md` |

## Anti-traps

- **No legacy packages or `plitejs`:** never install `@udecode/plate-*`, retired `@platejs/*` feature packages, or `plitejs`.
- **No `.withComponent()`:** pass `component` via `.configure({ component })` or `provide(componentFacet, ...)` inside `build`, never directly on `definePlugin`.
- **No Slate 0.x transforms:** use standalone read functions (`valueGet`, `selectionGet`) and `editor.update((tx) => ...)`, never `Transforms.*` or `Editor.*`.
- **No custom codecs:** use `platejs/markdown`, `platejs/html`, `platejs/docx`, `platejs/static`.
- **No normalizer migrations:** migrate at storage boundaries via `platejs/migrations`.
- **No render-loop mutations:** store plugin state in `initialState`, view state in `initialViewState`.
