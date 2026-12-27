# Plugins, `nodeView`, and React hooks

Docs: `dist/docs/plugin.md`, `plugin-methods.md`, `plugin-components.md`, `api/react-hooks.md`.

## Choose a node view (`platejs/react`)

- For styled blocks, use `nodeView({ type, spec: () => ({ tag, className }) })`. Plate renders the DOM directly.
- For interactive blocks, use `nodeView({ type, component: ChartElement })`. Plate mounts an eager React portal for each mounted block. Use `renderStatic` for static HTML.
- For marks, provide `domLeafSpecFacet` from `platejs`. Return `tags` for wrappers and `className`, `attrs`, or `style` for styling.
- Copied components such as `ParagraphElement` use `.domSpec` during live editing. Keep the JSX and `.domSpec` in sync or remove `.domSpec` to mount the component.


## Zero-bridge plugin authoring (`platejs`)

- **Define:** `definePlugin({ key, options?, requires?, conflicts?, build })` returning `schemaContribution` / `nodeSchema` / `markSchema` / `propertySchema`, `override(Command, ({ tx, input, next }) => ...)` (e.g. `InsertBreak`, `InsertText`, `defineCommand(name, (tx, input) => ...)`), `keymap(key, { action: { keys: 'mod+shift+k', handler: ({ editor }) => ... } })` (fail-closed; `readOnly: true` only on viewer-safe handlers), `htmlRule`/`markdownRule`/`docxRule`, `provide(pluginStoreFacet, ...)`.
- **Configure:** single terminal `.configure({ ... })` (non-chainable; no `.extend()`). Attach React views via `withReactExtensions(MyPlugin, () => [nodeView(...)])` (`platejs/react`). Use `.create(opts)` for per-editor resources (`SyncPlugin.create`).
- **Read & mutate:** `editor.update((tx) => ...)` with verbs/commands (`textInsert`, `toggleMark`, `tx.run(Cmd, input)`). Headless reads: `valueGet`, `childrenGet`, `selectionGet`, `hasPlugin`, `pluginOptions`, `getPluginStore`.

## React subscription discipline (`platejs/react`)

- **`useEditorSelector(fn, { dependsOn })`:** always pass `dependsOn` (`'selection'`, `'document'`, `'marks'`, `'readOnly'`, `'focused'`, `stateField`, `{ nodeKey }`, or non-empty tuple `['selection', 'marks']`; `[]` throws `TypeError`) so typing skips toolbar re-renders.
- **`useElementSelected({ at?, mode })`:** pass `mode` (`'intersects' | 'collapsed' | 'node' | 'object' | 'text'`).
- **Stores & state:** `usePluginStore` (`initialState`, per-editor) vs `useViewStore` (`initialViewState`, per-view); `defineStateField` + `useStateFieldValue` / `tx.getField`; `useElement(MyPlugin)`, `useElementSelector`.

## Subpaths (full list in `package.json` `exports`)

- **React-free (Node/Edge):** `platejs`, `platejs/dom`, `platejs/static`, `platejs/markdown`, `platejs/html/server`, `platejs/docx`, `platejs/migrations`, `platejs/authored`, `platejs/comments`, `platejs/history`, `platejs/diff`, `platejs/lock`.
- **UI/features:** `platejs/react`, `platejs/html`, `platejs/table`, `platejs/media`, `platejs/dnd`, `platejs`, `platejs/code-block/codemirror`, `platejs/database/*`, `platejs/labs/board`, `platejs/labs/deck`, `platejs/pagination`, `platejs/labs/ink`.

## Anti-traps

- No eager React portals on plain blocks, no `.withComponent()` / `.extend()`, no `@platejs/*` / `@udecode/plate-*`.
- No Slate 0.x `Transforms.*` / `Editor.*`; mutate only via `editor.update((tx) => ...)`.
- No normalizer migrations or render-loop mutations; migrate at storage boundaries via `platejs/migrations`.
