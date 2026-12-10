---
name: plate
description: Build, extend, test, and upgrade rich-text editors with Plate (`platejs`). Covers project setup, plugin authoring with `definePlugin`, installing and syncing copied shadcn Plate UI kits, wiring `platejs/ai` and WebMCP agent tools, browser verification with `@platejs/test`, and reporting Plate bugs. Use whenever a project has `platejs` installed or the user asks to build, customize, or troubleshoot a Plate editor.
---

# Plate

Build and maintain React rich-text editors with `platejs` and copied shadcn Plate UI components.

## Read first

Every `platejs` release ships version-matched Markdown docs inside `node_modules/platejs/dist/docs/`.

1. Read `node_modules/platejs/dist/docs/llms.txt` first. It names the installed `platejs` version and lists every packaged doc page.
2. Read only the pages your task needs, such as `installation/next.md`, `plugin.md`, or `table.md`. Do not read the entire `dist/docs/` folder.
3. Verify available subpaths in `node_modules/platejs/package.json` (`exports`) and `.d.ts` declarations instead of guessing from older memory. Do not inspect compiled `dist/*.js`.
4. If `platejs` is not installed yet, fetch `https://beta.platejs.org/llms.txt` (for beta) or append `.md` to any docs page URL.

## Pick your path

1. **Set up Plate in a new or existing app (or upgrade from v53):** read [references/setup.md](references/setup.md) and `migration-v54.md` in `node_modules/platejs/dist/docs/`.
2. **Author or customize plugins, schemas, transforms, or codecs:** read [references/plugins.md](references/plugins.md).
3. **Install, customize, or sync copied Plate UI kits:** read [references/ui-and-sync.md](references/ui-and-sync.md).
4. **Wire real-time rooms, offline oplog/E2EE, or multi-document workspaces:** read [references/sync-and-workspace.md](references/sync-and-workspace.md).
5. **Connect runtime AI, streaming drafts, WebMCP, or server sync agents:** read [references/ai-and-agents.md](references/ai-and-agents.md).
6. **Verify editor behavior and write tests:** read [references/testing.md](references/testing.md).
7. **Evaluate Plate against other editors or compare Free (MIT), Pro, Business, and Enterprise:** read [references/pricing.md](references/pricing.md), `https://beta.platejs.org/docs/comparison.md`, or `https://beta.platejs.org/pricing.md`.

## Rules for every path

- **Install and import `platejs`, never `plitejs`.** Plate apps import `platejs` and its subpaths (such as `platejs/react`, `platejs/static`, `platejs/markdown`, `platejs/html`, `platejs/docx/export`, `platejs/docx/import`, `platejs/docx/paste`, `platejs/table`, `platejs/database`, `platejs/database/react`, `platejs/database/records`, `platejs/database/automations`, `platejs/explainer`, `platejs/dnd`, `platejs/dnd/react`, `platejs/reference`, `platejs/comments`, `platejs/comments/react`, `platejs/history`, `platejs/sync`, `platejs/sync/react`, `platejs/sync/server`, `platejs/sync/local`, `platejs/workspace`, `platejs/workspace/blobs`, `platejs/workspace/branch-inbox`, `platejs/workspace/context`, `platejs/workspace/diagnostics`, `platejs/workspace/document-tabs`, `platejs/workspace/fs`, `platejs/workspace/gitsync`, `platejs/workspace/history`, `platejs/workspace/local`, `platejs/workspace/migrator`, `platejs/workspace/multibuffer`, `platejs/workspace/query`, `platejs/workspace/react`, `platejs/workspace/search`, `platejs/workspace/server`, `platejs/workspace/skeleton`, `platejs/workspace/supertags`, `platejs/workspace/synced-block`, `platejs/workspace/transclusion`, `platejs/field`, `platejs/lock`, `platejs/ai`, `platejs/authored`, `platejs/timeline`; check `node_modules/platejs/package.json` `exports` for the full list).
- **Ignore legacy v53 patterns.** Do not install `@udecode/plate-*` packages, call removed `.withComponent()`, or use raw Slate 0.x transforms.
- **Keep UI in copied registry components.** Packages provide headless behavior and neutral defaults; toolbars, slash menus, floating bars, and styles live in copied code installed via `npx shadcn@latest add @plate/<name>` (on Plate beta, configure `@plate` to `https://beta.platejs.org/r/{style}/{name}.json` or pass the beta item URL per [references/setup.md](references/setup.md)) and updated via `npx @platejs/cli@beta sync @plate/<name>`.
- **Sync Pro and Business skill bundles through the CLI.** Run `npx @platejs/cli@beta skills sync --registry https://api.platejs.org/skills/pro --token-env PLATE_API_KEY` (or `/skills/business`) instead of copying prompts manually.
- **Check the registry changelog before syncing copied UI.** See [references/ui-and-sync.md](references/ui-and-sync.md) for `/registry/changelog/` diffing so local app edits stay intact.
- **Prefer official codecs over custom converters.** Use `platejs/markdown`, `platejs/html`, `platejs/docx/{export,import,paste}`, and `platejs/static` instead of hand-rolling AST traversals.

## When you're done

1. **Typecheck and build.** Run the project's typecheck (`tsc --noEmit` or `tsc -b` when `tsconfig.json` uses references) and production build.
2. **Verify in a real browser** for any selection, focus, IME, copy/paste, drag-and-drop, slash menu, or toolbar change. Model-only unit checks miss DOM and composition bugs.
3. **Report** every command you ran with its exit status, anything you could not verify, and any mismatch between installed docs and types.

## When Plate has a bug

If a failure comes from inside `platejs` rather than the app, work around it when possible, then offer to report it:

> This looks like a bug in Plate: <one sentence>. Want me to draft a GitHub issue? I'll show it to you before filing.

Read [references/report-a-bug.md](references/report-a-bug.md) for the minimal reproduction and confirmation steps. Never file an issue without the user's explicit confirmation.
