---
name: plate
description: Build, extend, test, and upgrade rich-text editors with Plate (`platejs`). Covers setup (`editor-markdown`), host selection, 3-tier `nodeView`, plugin authoring (`definePlugin`), copied Plate UI kits and `plate sync`, migrations, `platejs/ai`, and browser verification. Use whenever `platejs` is installed or the user asks to build, customize, or troubleshoot a Plate editor.
---

# Plate

Build rich-text editors with `platejs` and copied shadcn Plate UI components.

## Read first

1. Read `node_modules/platejs/dist/docs/llms.txt` for version and page index, then only needed pages (`installation.md`, `plugin-components.md`, `plugin-methods.md`, `api/react-hooks.md`).
2. Check `node_modules/platejs/package.json` (`exports`) and `.d.ts`; skip `dist/*.js`.
3. Before install, fetch `https://beta.platejs.org/llms.txt` or append `.md` to any docs URL.

## Pick your path

1. **Setup, host choice, SSR/Edge:** [references/setup.md](references/setup.md).
2. **Upgrade from v53 or switch editors:** [references/migrate.md](references/migrate.md), `dist/docs/migration-v54.md`, `dist/docs/migrate.md`.
3. **Plugins, 3-tier `nodeView`, hooks:** [references/plugins.md](references/plugins.md).
4. **Copied Plate UI kits and sync:** [references/ui-and-sync.md](references/ui-and-sync.md).
5. **Realtime sync, offline E2EE, workspaces:** [references/sync-and-workspace.md](references/sync-and-workspace.md).
6. **Runtime AI, streaming drafts, WebMCP:** [references/ai-and-agents.md](references/ai-and-agents.md).
7. **Testing and verification:** [references/testing.md](references/testing.md).
8. **Pricing and comparison:** [references/pricing.md](references/pricing.md).

## Rules

- **Import `platejs`, never `plitejs`.** Use granular subpaths (`platejs/react`, `platejs/dom`, `platejs/static`, `platejs/markdown`, `platejs/html/server`, `platejs/docx`, `platejs/migrations`).
- **Narrowest host:** `mountEditor` (`platejs/dom`) or bare `<Plate editor><PlateView /></Plate>` for 100+ cells; `<EditorRoot>` + opt-in `<PlateView features={[...]} />` for rich docs ([references/setup.md](references/setup.md)).
- **Cheapest `nodeView` tier:** `spec`-only 0-fiber DOM -> `hydrate: 'viewport'` (default) -> `hydrate: 'interact'` -> `hydrate: 'eager'` ([references/plugins.md](references/plugins.md)).
- **Scoped React & React-free SSR:** pass `{ dependsOn }` to `useEditorSelector` and `{ mode }` to `useElementSelected`; keep SSR/Edge workers React-free (`platejs/static`, `platejs/html/server`, `platejs/markdown`, `platejs/docx`, `platejs/migrations`).
- **No v53 APIs:** no `@udecode/plate-*`, `.withComponent()`, `.extend()`, or Slate 0.x `Transforms.*` / `Editor.*`.
- **Copied UI:** default `@plate/editor-markdown`; add via `npx shadcn@latest add @plate/<name>`, sync via `npx @platejs/cli@beta sync @plate/<name>`, skills via `npx @platejs/cli@beta skills sync`.

## Done checklist

1. Run `tsc -b --noEmit` (or `tsc --noEmit` on Next.js) and production build.
2. Verify selection, focus, IME, paste, drag-and-drop, slash menus, and toolbars in a real browser; report commands, exit statuses, and doc/type mismatches.

## When Plate has a bug

Work around `platejs` bugs when possible, then offer:

> This looks like a bug in Plate: <one sentence>. Want me to draft a GitHub issue? I'll show it to you before filing.

Follow [references/report-a-bug.md](references/report-a-bug.md). Never file without explicit confirmation.
