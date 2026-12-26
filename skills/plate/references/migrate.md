# Upgrading to v54 and switching editors

Docs: `dist/docs/migration-v54.md` (v53) and `dist/docs/migrate/index.md` (external editors).

## 1. Run the v53 to v54 codemod

```bash
npx @platejs/cli@beta codemod v53-to-v54 ./src --dry --json
npx @platejs/cli@beta codemod v53-to-v54 ./src --no-install --json
```

Use `--no-install` if `postinstall` needs env vars, install `platejs@beta` if residual `@platejs/*` imports kept v53, and grep non-Plate files for `type: 'p'`. For gradual upgrades, alias `"platejs-v54": "npm:platejs@beta"` and pass `--no-package-json`.

## 2. Replace-and-reapply copied Plate UI

1. Isolate Plate UI (`components/ui/*-node.tsx`, `components/editor/plugins/*-kit.tsx`) and snapshot overrides in git; keep plain shadcn primitives (`button`, `dialog`, `dropdown-menu`, `popover`, `tooltip`, `separator`, `tabs`).
2. Reinstall flat v54 `components/editor/*` kits:

```bash
npx shadcn@latest add @plate/editor-markdown --overwrite
```

3. Diff modified shadcn primitives (`button`, `select`, `switch`, `sheet`) to keep shadcn v4 props (`size="sm"`, `showCloseButton`); wrap the layout in `TooltipProvider` (`@/components/ui/tooltip`) for SSR; check `@/hooks/*` and `@/lib/*` aliases on `new-york` kits; update AI SDK v5 routes if `@plate/ai` bumps `ai` to v7 / `@ai-sdk/react` to v4.
4. Re-apply overrides, delete v53 orphans, and use `npx @platejs/cli@beta sync @plate/<name>` afterward.

## 3. Migrate stored v53 documents

- **Documents:** `defineDocumentMigrations({ plugins, schema: { id, version: 54, unknown: 'reject' }, steps: { 54: migrateV54 } })` + `migrateDocument` (`platejs/migrations`) or `npx @platejs/cli@beta migrate run`. Use `unknown: 'reject'` (default `'preserve'`) to fail closed on unmigrated shapes. Import headless `platejs/*` plugins (not `*-static.tsx` with `katex.min.css`) in Node (`tsx`).
- **Legacy comments:** run `extractLegacyCommentRanges` (`platejs/migrations`), pass ranges into `migrateDocument`, and persist `migrated.anchors`.
- **Legacy suggestions:** include `AuthoredPlugin` (`platejs/authored`) in target plugins.
- **Legacy Yjs (`@slate-yjs/core`):** decode snapshots to Slate JSON, run `migrateV54`, then seed `platejs/sync`.

## 4. Switch from another editor

Import external JSON synchronously from `platejs/migrations` (`lossPolicy: 'reject' | 'allow'`):

- `importTiptap`, `importProseMirror`, `importLexical`, `importBlockNote`, `importQuillDelta`, `importEditorJs`, `importSlate`, and `detectDocumentFormat` (`null` for Tiptap, ProseMirror, Slate).
- `<textarea>` / Markdown / HTML: `parseMarkdown` (`platejs/markdown`) or `htmlDeserialize` (`platejs/html`; `parseHtml` from `platejs/html/server` in Node).
