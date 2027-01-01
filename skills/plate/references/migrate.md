# Upgrading to v54 and switching editors

Docs: `dist/docs/migration-v54.md` (v53), `dist/docs/migrate.md` (external).

## 1. Codemod (`v53-to-v54`)

```bash
npx @platejs/cli@beta codemod v53-to-v54 ./src --dry --json
npx @platejs/cli@beta codemod v53-to-v54 ./src --no-install --json
```

Install `platejs@beta` if residual `@platejs/*` kept v53; grep non-Plate files for `type: 'p'`. Gradual: alias `"platejs-v54": "npm:platejs@beta"` + `--no-package-json`.

## 2. Silent traps and removed packages

- Pass `{ dependsOn }` to `useEditorSelector` (or omit the second argument).
- Subscribe to document edits with `editor.subscribe((receipt) => ...)` and read JSON on demand via `valueOf(editor)`; pass `DocumentJSON | readonly NodeJSON[]` to `useCreateEditor({ initialValue })`.
- Read blocks with `firstBlock`, `lastBlock`, `blocksIn`, `blockOf`, `visitBlocks(editor, span(...), fn)`, `nodeOf`, `byId`, `findAbove`, and `copySlice(reader, span)`.
- Drop `EditorElement` `asChild` (`as="..."`); rename `[data-slate-*]` to `[data-editor-*]`.
- Delete `@platejs/juice` (in `platejs/html` / `WordPastePlugin` from `platejs/docx/paste`), drop `@udecode/cn`, flatten `@platejs/list-classic` to `ListPlugin` + `IndentPlugin`.

## 3. Copied Plate UI

1. Snapshot overrides; keep plain shadcn primitives (`button`, `dialog`, `dropdown-menu`, `popover`, `tooltip`, `separator`, `tabs`).
2. Reinstall: `npx shadcn@latest add @plate/editor-markdown --overwrite`.
3. Keep shadcn v4 props (`size="sm"`, `showCloseButton`), wrap layout in `TooltipProvider`, update AI SDK v5 routes (`ai` v7 / `@ai-sdk/react` v4).
4. Re-apply overrides, delete v53 orphans, then `plate sync @plate/<name>`.

## 4. Stored v53 documents

- `defineDocumentMigrations({ plugins, schema: { id, version: 54, unknown: 'reject' }, steps: { 54: migrateV54 } })` + `migrateDocument` or `plate migrate run`; pass `output.document` to `initialValue`. Use headless `platejs/*` in Node; add `image`/`video`/`audio`/`mediaEmbed`/`file` to `TextAlignPlugin` `targetPlugins` if aligned; pre-pass `ul`/`li` and inline text `style`.
- Comments: `extractLegacyCommentRanges` -> `migrateDocument` -> `migrated.anchors`. Suggestions: `AuthoredPlugin`. Yjs: decode `@slate-yjs/core` first, seed `platejs/sync`.

## 5. External editors

Sync `platejs/migrations` (`lossPolicy: 'reject' | 'allow'`): `importTiptap`, `importProseMirror`, `importLexical`, `importBlockNote`, `importQuillDelta`, `importEditorJs`, `importSlate`, `detectDocumentFormat` (`null` for Tiptap/ProseMirror/Slate) -> `migrateDocument` (`unknown: 'reject'`). Markdown/HTML: `parseMarkdown` (`platejs/markdown`), `parseHtml` (`platejs/html`).
