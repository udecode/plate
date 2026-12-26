# Upgrading to v54 and switching editors

Docs: `dist/docs/migration-v54.md` (v53) and `dist/docs/migrate.md` (external editors).

## 1. Run the v53 to v54 codemod

```bash
npx @platejs/cli@beta codemod v53-to-v54 ./src --dry --json
npx @platejs/cli@beta codemod v53-to-v54 ./src --no-install --json
```

Use `--no-install` if `postinstall` needs env vars, install `platejs@beta` if residual `@platejs/*` kept v53, and grep non-Plate files for `type: 'p'`. For gradual upgrades, alias `"platejs-v54": "npm:platejs@beta"` and pass `--no-package-json`.

## 2. Replace-and-reapply copied Plate UI

1. Snapshot overrides in git; keep plain shadcn primitives (`button`, `dialog`, `dropdown-menu`, `popover`, `tooltip`, `separator`, `tabs`).
2. Reinstall flat v54 `components/editor/*` kits: `npx shadcn@latest add @plate/editor-markdown --overwrite`.
3. Keep shadcn v4 props (`size="sm"`, `showCloseButton`), wrap layout in `TooltipProvider` (`@/components/ui/tooltip`) for SSR, and update AI SDK v5 routes if `@plate/ai` bumps `ai` to v7 / `@ai-sdk/react` to v4.
4. Re-apply overrides, delete v53 orphans, then use `npx @platejs/cli@beta sync @plate/<name>`.

## 3. Migrate stored v53 documents

- **Documents:** `defineDocumentMigrations({ plugins, schema: { id, version: 54, unknown: 'reject' }, steps: { 54: migrateV54 } })` + `migrateDocument` (`platejs/migrations`) or `npx @platejs/cli@beta migrate run`; pass `output.document` to `useCreateEditor({ initialValue })`. Use headless `platejs/*` plugins in Node (`tsx`); for aligned media pass `TextAlignPlugin.configure({ targetPlugins: ['paragraph', 'heading', 'image', 'video', 'media_embed', 'file'] })`.
- **Comments:** `extractLegacyCommentRanges` (`platejs/migrations`) -> pass ranges to `migrateDocument` -> persist `migrated.anchors`.
- **Suggestions:** include `AuthoredPlugin` (`platejs/authored`).
- **Yjs (`@slate-yjs/core`):** decode snapshots to Slate JSON, run `migrateV54`, seed `platejs/sync`.

## 4. Switch from another editor

Sync JSON importers in `platejs/migrations` (`lossPolicy: 'reject' | 'allow'`, returns `{ ok: true, document, diagnostics } | { ok: false, diagnostics }`):

- `importTiptap`, `importProseMirror`, `importLexical`, `importBlockNote`, `importQuillDelta`, `importEditorJs`, `importSlate`, and `detectDocumentFormat` (`null` for Tiptap/ProseMirror/Slate). Pipe imported docs through `defineDocumentMigrations` (`unknown: 'reject'`) + `migrateDocument` for a versioned schema envelope.
- Markdown / HTML: `parseMarkdown` (`platejs/markdown`) or `htmlDeserialize` (`platejs/html`; `parseHtml` in `platejs/html/server`).
