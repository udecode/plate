---
name: plate
description: Build, extend, test, and upgrade rich-text editors with Plate (`platejs`). Covers setup (`editor-markdown`), plugin authoring (`definePlugin`), copied shadcn Plate UI kits and `plate sync`, `platejs/ai` and WebMCP, browser verification, and bug reports. Use whenever `platejs` is installed or the user asks to build, customize, or troubleshoot a Plate editor.
---

# Plate

Build React rich-text editors with `platejs` and copied shadcn Plate UI components.

## Read first

Every `platejs` release ships version-matched Markdown docs in `node_modules/platejs/dist/docs/`.

1. Read `node_modules/platejs/dist/docs/llms.txt` first for the installed version and index.
2. Read only needed pages (`installation.md`, `plugin.md`, `table.md`). Never read all of `dist/docs/`.
3. Check `node_modules/platejs/package.json` (`exports`) and `.d.ts`; skip `dist/*.js`.
4. Before install, fetch `https://beta.platejs.org/llms.txt` or append `.md` to any docs URL.

## Pick your path

1. **Setup:** [references/setup.md](references/setup.md).
2. **Upgrade from v53 or switch editors:** [references/migrate.md](references/migrate.md), `dist/docs/migration-v54.md`, `dist/docs/migrate/index.md`.
3. **Plugins, schemas, transforms, codecs:** [references/plugins.md](references/plugins.md).
4. **Copied Plate UI kits and sync:** [references/ui-and-sync.md](references/ui-and-sync.md).
5. **Realtime sync, offline E2EE, workspaces:** [references/sync-and-workspace.md](references/sync-and-workspace.md).
6. **Runtime AI, streaming drafts, WebMCP:** [references/ai-and-agents.md](references/ai-and-agents.md).
7. **Testing and browser verification:** [references/testing.md](references/testing.md).
8. **Pricing and editor comparison:** [references/pricing.md](references/pricing.md).

## Rules for every path

- **Install and import `platejs`, never `plitejs`.** Use granular subpaths (`platejs/react`, `platejs/static`, `platejs/markdown`, `platejs/docx`, `platejs/table`, `platejs/database`, `platejs/sync`, `platejs/workspace`, `platejs/ai`).
- **No v53 legacy patterns:** no `@udecode/plate-*`, `.withComponent()`, or Slate 0.x `Transforms.*` / `Editor.*`.
- **Keep UI in copied source:** default starter `@plate/editor-markdown`; add kits via `npx shadcn@latest add @plate/<name>` (configure `@plate` to `https://beta.platejs.org/r/{style}/{name}.json` per [references/setup.md](references/setup.md)) and update via `npx @platejs/cli@beta sync @plate/<name>` after checking `/registry/changelog/index.json`.
- **Sync Pro/Business skills via CLI:** `npx @platejs/cli@beta skills sync` ([references/ui-and-sync.md](references/ui-and-sync.md)).
- **Use official codecs:** `platejs/markdown`, `platejs/html`, `platejs/docx`, `platejs/docx/paste`, `platejs/static`.

## Done checklist

1. Run typecheck (`tsc --noEmit` or `tsc -b`) and production build.
2. Verify selection, focus, IME, paste, drag-and-drop, slash menus, and toolbars in a real browser.
3. Report commands run, exit statuses, and any doc/type mismatch.

## When Plate has a bug

Work around `platejs` bugs when possible, then offer:

> This looks like a bug in Plate: <one sentence>. Want me to draft a GitHub issue? I'll show it to you before filing.

Follow [references/report-a-bug.md](references/report-a-bug.md). Never file without explicit confirmation.
