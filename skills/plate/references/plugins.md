# Authoring and customizing Plate plugins

Read `node_modules/platejs/dist/docs/plugin.md`, `plugin-methods.md`, and `plugin-components.md` before writing custom plugins.

## Core conventions

- Define plugins with `definePlugin(name, definition)` from `platejs` (headless/static) or `platejs/react` (when React bindings or live components are needed).
- Pass a component at `component` in `definePlugin` or replace it terminally with `.configure({ component })`. Do not call removed `.withComponent()`.
- Use `.extend()` only to compose onto an imported descriptor or add a later stage; use `.configure()` for terminal app configuration.
- Keep `editor` creation on `createEditor` (`platejs`) or `useCreateEditor` (`platejs/react`), rendered with `EditorRoot`, `EditorProvider`, and `EditorContent`.
- Read local node data in element components with `EditorElementProps<typeof MyPlugin>` and `useElement(MyPlugin)` or `useElementSelector(MyPlugin, selector)`. Do not cast raw nodes or pass manual node generics.

## Common v53 traps to avoid

- **Wrong:** importing `@udecode/plate-*` or `@platejs/*` feature packages. **Right:** import `platejs` and its subpaths (`platejs/table`, `platejs/markdown`, `platejs/ai`, `platejs/react`).
- **Wrong:** reading or mutating nodes with legacy `Transforms.*` or `Editor.*` helpers from Slate 0.x. **Right:** read via `editor.read.*` and mutate via `editor.update((tx) => ...)` or `editor.plugin(MyPlugin)` commands.
- **Wrong:** hand-rolling Markdown, HTML, DOCX, or static SSR converters. **Right:** use `platejs/markdown`, `platejs/html`, `platejs/docx/export`, `platejs/docx/import`, `platejs/docx/paste`, and `platejs/static` (`EditorStatic`, `renderStaticHtml`).
- **Wrong:** mutating editor state directly inside React render or effect hooks on every render. **Right:** keep plugin runtime state in `initialState` and view-local presentation state in `initialViewState`.

## Schema and migrations

If the app persists documents across schema versions, read `node_modules/platejs/dist/docs/schema.md` and use `platejs/migrations` (`defineDocumentMigrations`, `migrateDocument`) at the storage boundary rather than normalizing historical shapes inside editor normalizers.
