# Plugins, `nodeView`, and React hooks

Docs: `dist/docs/plugin.md`, `plugin-methods.md`, `plugin-components.md`, `api/react-hooks.md`.

## Choose a node view (`platejs/react`)

- Styled blocks without React state: `domElementSpecFacet` with `draw({ tag, className, attrs })` from `platejs` (direct DOM).
- Interactive blocks: `nodeView({ type, component: ChartElement })` (`platejs/react`) in `plugins`; `renderStatic` in `.configure(...)` for static HTML.
- Marks: `domLeafSpecFacet` (`platejs`) returning `draw({ tag, className, attrs, style })` (or `null`).
- Render `{children}` once in React node views and wrap the outer element in `<EditorElement {...props}>`.

## Zero-bridge plugin authoring (`platejs`)

- **Define:** `definePlugin({ key, options?, requires?, build })` returning `schemaContribution` / `nodeSchema` / `markSchema` / `propertySchema`, `override(Command, ({ tx, input, next }) => ...)` (`InsertBreak`, `InsertText`, `Delete`, `InsertSlice`, `defineCommand(name, (tx, input) => ...)`), `keymap(key, { action: { keys: 'mod+shift+k', handler: ({ editor }) => ... } })` (fail-closed; `readOnly: true` only on viewer-safe handlers), `htmlRule`/`markdownRule`/`docxRule`, `provide(pluginStoreFacet, ...)`.
- **Configure:** single terminal `.configure({ ... })` (non-chainable; no `.extend()`). Register React views in `plugins` via `nodeView(...)`, `widgetView(...)`, `slotView(...)` (`platejs/react`).
- **Read & mutate:** `editor.update((tx) => ...)` (`insertText`, `setBlock`, `setProps`, `toggleMark`, `tx.run(Cmd, input)`). Headless reads: `valueOf`, `firstBlock`, `lastBlock`, `blockOf`, `blocksIn`, `visitBlocks`, `selectionOf`, `hasPlugin`, `pluginOptions`, `getPluginStore`.

## React subscription discipline (`platejs/react`)

- **`useEditorSelector(fn, { dependsOn })`:** pass `dependsOn` (`'selection'`, `'document'`, `'marks'`, `'configuration'`, `NodeKey`, `CapabilitySlot`, or non-empty array) so typing skips toolbar re-renders.
- **`useSelected()`:** `'node' | 'text' | null`.
- **Stores & state:** `usePluginStore(MyPlugin, 'key')` (`initialState`, per-editor) vs `useViewStore(MyPlugin, 'key')` (`initialViewState`, per-view); `capabilityFacet`; `useElement()` (no arg, `null` after deletion); `useNodeKey()`.

## Subpaths (`package.json` `exports`)

- **React-free (Node/Edge):** `platejs`, `platejs/dom`, `platejs/static`, `platejs/serialize`, `platejs/markdown`, `platejs/html`, `platejs/docx`, `platejs/migrations`, `platejs/authored`, `platejs/comments`, `platejs/history`, `platejs/diff`, `platejs/lock`.
- **UI/features:** `platejs/react`, `platejs/table`, `platejs/media`, `platejs/dnd`, `platejs/code-block/codemirror`, `platejs/database/*`, `platejs/board` (`/react`, `/export`), `platejs/labs/deck`, `platejs/pagination/react`, `platejs/page-chrome`, `platejs/ink` (`/react`, `/export`, `/ai`).

## Anti-traps

- No eager React portals on plain blocks, no `.withComponent()` / `.extend()`, no `@platejs/*` / `@udecode/plate-*`.
- No Slate 0.x `Transforms.*` / `Editor.*`; mutate only via `editor.update((tx) => ...)`.
- No normalizer migrations or render-loop mutations; migrate at storage boundaries via `platejs/migrations`.
