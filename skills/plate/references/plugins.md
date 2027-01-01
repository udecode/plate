# Plugins, `nodeView`, and React hooks

Docs: `dist/docs/plugin.md`, `plugin-methods.md`, `plugin-components.md`, `api/react-hooks.md`.

## Choose a node view (`platejs/react`)

- For styled blocks without React state, provide `domElementSpecFacet` with `draw({ tag, className, attrs })` from `platejs`. Plate renders the DOM directly.
- For interactive blocks, register `nodeView({ type, component: ChartElement })` from `platejs/react` in `plugins`. Use `renderStatic` in plugin `.configure(...)` for static HTML.
- For marks, provide `domLeafSpecFacet` from `platejs` returning `draw({ tag, className, attrs, style })` (or `null`).
- Always render `{children}` once inside a React node view component and wrap the outer element in `<EditorElement {...props}>`.


## Zero-bridge plugin authoring (`platejs`)

- **Define:** `definePlugin({ key, options?, requires?, build })` returning `schemaContribution` / `nodeSchema` / `markSchema` / `propertySchema`, `override(Command, ({ tx, input, next }) => ...)` (e.g. `InsertBreak`, `InsertText`, `Delete`, `InsertSlice`, `defineCommand(name, (tx, input) => ...)`), `keymap(key, { action: { keys: 'mod+shift+k', handler: ({ editor }) => ... } })` (fail-closed; `readOnly: true` only on viewer-safe handlers), `htmlRule`/`markdownRule`/`docxRule`, `provide(pluginStoreFacet, ...)`.
- **Configure:** single terminal `.configure({ ... })` (non-chainable; no `.extend()`). Register React views directly in `plugins` via `nodeView(...)`, `widgetView(...)`, and `slotView(...)` (`platejs/react`).
- **Read & mutate:** `editor.update((tx) => ...)` with verbs/commands (`insertText`, `setBlock`, `setProps`, `toggleMark`, `tx.run(Cmd, input)`). Headless reads: `valueOf`, `firstBlock`, `lastBlock`, `blockOf`, `blocksIn`, `visitBlocks`, `selectionOf`, `hasPlugin`, `pluginOptions`, `getPluginStore`.

## React subscription discipline (`platejs/react`)

- **`useEditorSelector(fn, { dependsOn })`:** pass `dependsOn` (`'selection'`, `'document'`, `'marks'`, `'configuration'`, a `NodeKey`, a `CapabilitySlot`, or a non-empty array) so typing skips toolbar re-renders.
- **`useSelected()`:** returns `'node' | 'text' | null` for the current element's selection state.
- **Stores & state:** `usePluginStore(MyPlugin, 'key')` (`initialState`, per-editor) vs `useViewStore(MyPlugin, 'key')` (`initialViewState`, per-view); `capabilityFacet` for document-derived state; `useElement()` (takes no argument, returns `null` after deletion); `useNodeKey()`.

## Subpaths (full list in `package.json` `exports`)

- **React-free (Node/Edge):** `platejs`, `platejs/dom`, `platejs/static`, `platejs/serialize`, `platejs/markdown`, `platejs/html`, `platejs/docx`, `platejs/migrations`, `platejs/authored`, `platejs/comments`, `platejs/history`, `platejs/diff`, `platejs/lock`.
- **UI/features:** `platejs/react`, `platejs/table`, `platejs/media`, `platejs/dnd`, `platejs/code-block/codemirror`, `platejs/database/*`, `platejs/board` (`/react`, `/export`), `platejs/labs/deck`, `platejs/pagination/react`, `platejs/page-chrome`, `platejs/ink` (`/react`, `/export`, `/ai`).

## Anti-traps

- No eager React portals on plain blocks, no `.withComponent()` / `.extend()`, no `@platejs/*` / `@udecode/plate-*`.
- No Slate 0.x `Transforms.*` / `Editor.*`; mutate only via `editor.update((tx) => ...)`.
- No normalizer migrations or render-loop mutations; migrate at storage boundaries via `platejs/migrations`.
