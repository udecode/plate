# Plugins, 3-tier `nodeView`, and React hooks

Docs: `dist/docs/plugin.md`, `plugin-methods.md`, `plugin-components.md`, `api/react-hooks.md`.

## 3-tier `nodeView` flowchart (`platejs/react`)

Pick the lightest tier per block instead of mounting eager React portals on every node:

1. **Tier 1 (`spec`-only, 0 fibers):** `nodeView({ type, spec: (node, path) => ({ tag, className, attrs, style }) })` or `markView({ mark, spec })`. Pure DOM; default for plain/styled blocks (`paragraph`, `heading`, `blockquote`).
2. **Tier 2a (`hydrate: 'viewport'`, default with `component`):** `nodeView({ type, component, spec, viewport: { parkOffscreen: true, rootMargin: '200px 0px' }, isDirty })` (or `renderStatic`). Renders static DOM until entering viewport (`IntersectionObserver`); `parkOffscreen: true` unmounts off-screen idle portals unless focused, selected, composing, or `isDirty(node, nodeKey)` is true.
3. **Tier 2b (`hydrate: 'interact'`):** `nodeView({ type, component, spec, hydrate: 'interact' })` (or `renderStatic`). Hydrates React only on click, focus, or selection; best for heavy below-the-fold widgets (charts, embeds, diagrams).
4. **Tier 3 (`hydrate: 'eager'`):** `nodeView({ type, component, hydrate: 'eager' })` (or `.configure({ component })` when no static `.domSpec` exists). Immediate React portal per node; reserve for always-interactive chrome or low-count widgets (`EditorElement`, `EditorLeaf`, `EditorElementProps<typeof MyPlugin>`).

- **Fail-closed SSR:** in dev, `nodeView({ type, component })` without `spec`, `renderStatic`, or `hydrate: 'eager'` throws so SSR never drops markup.
- **Copied `domSpec` footgun:** copied Plate UI components (`ParagraphElement.domSpec`, `HeadingElement.domSpec`) bypass React JSX in live editing. Update both `.domSpec` and JSX, or remove `.domSpec` to use React `nodeView`.

## Zero-bridge plugin authoring (`platejs`)

- **Define:** `definePlugin({ key, options?, requires?, conflicts?, build })` returning `schemaContribution` / `nodeSchema` / `markSchema` / `propertySchema`, `override(Command, ({ tx, input, next }) => ...)` (e.g. `InsertBreak`, `InsertText`, `defineCommand(name, (tx, input) => ...)`), `keymap(key, { action: { keys: 'mod+shift+k', handler: ({ editor }) => ... } })` (fail-closed; `readOnly: true` only on viewer-safe handlers), `htmlRule`/`markdownRule`/`docxRule`, `provide(pluginStoreFacet, ...)`.
- **Configure:** single terminal `.configure({ ... })` (non-chainable; no `.extend()`). Attach React views via `withReactExtensions(MyPlugin, () => [nodeView(...), markView(...)])` (`platejs/react`). Use `.create(opts)` for per-editor resources (`SyncPlugin.create`).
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
