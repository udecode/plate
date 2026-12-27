# Setting up Plate, hosts, and SSR/Edge

Docs: `dist/docs/installation.md`, `installation/plate-ui.md`, `editor.md`, `static.md`.

## Prerequisites

- React 19.2+, TS `moduleResolution: "bundler"` (or `"node16"`/`"nodenext"`).
- Plate UI: Tailwind v4, `shadcn/ui` (`components.json`), React Compiler in apps owning copied files.

## Plate UI (default starter: `editor-markdown`)

Starters: `editor-markdown` (default, Rich/Split/Source), `editor-ai`, `editor-paged`, `editor-prompt`, `editor-comment`, `editor-basic`.

1. **New project** (`--name <dir> --no-monorepo --yes`; templates: `next`, `vite`, `start`, `react-router`, `astro`; Next.js adds `app/editor/page.tsx`, other templates render `MarkdownEditor` from `@/components/editor/markdown-editor`):

```bash
npx shadcn@latest create https://beta.platejs.org/r/ui-sdk-nova/editor-markdown.json --preset b0 --base ui-sdk --template next
```

Then add `"@plate": "https://beta.platejs.org/r/{style}/{name}.json"` to `components.json` `"registries"` before running `shadcn add @plate/...` or `plate sync`.

2. **Existing project:** install `platejs@beta`, add `"@plate": "https://beta.platejs.org/r/{style}/{name}.json"` to `components.json`, run `npx shadcn@latest add @plate/editor-markdown`.

## Hosts & 4-axis scaling (`npm install platejs@beta`)

| Workload | Host | Notes |
| --- | --- | --- |
| **Non-React / dense grids** | `mountEditor(host, editor, opts)` (`platejs/dom`) | Zero React; call `handle.destroy()` (`dist/docs/api/dom.md`). |
| **100+ cells / feeds** | Bare `<Plate editor={editor}><PlateView /></Plate>` (`platejs/react`) | Context-only fast path; skips `<EditorRoot>`. |
| **Rich or paged doc** | `<EditorRoot editor={editor}><PlateView features={[...]} /></EditorRoot>` (`platejs/react`) | Scoping (`root`, `lens`, `authored`, `readOnly`), `onValueChange`, focus. Opt-in `ViewFeature`s: `virtualized()`, `decorations()`, `nestedRoots()`, `hiddenBoundaries()`, `externalText()`, `nodeViews()`. |

- **500+ block windowing:** on bare `<PlateView>`, pair `features={[hiddenBoundaries()]}` with `virtualized={{ threshold: 500, estimatedBlockSize: 32, overscan: 4 }}` (copied `<Editor>` includes `hiddenBoundaries()`); use `features={[virtualized()]}` for always-on windowing. Composes with 3-tier `nodeView` and `PaginationPlugin` (`dist/docs/virtualized-rendering.md`, `pagination.md`).

## Headless, SSR, and Edge workers (zero React)

React-free subpaths (`platejs`, `platejs/static`, `platejs/html/server`, `platejs/markdown`, `platejs/docx`, `platejs/migrations`):

- **HTML:** `serializeToHtml` / `renderStaticHtml` (`platejs/static`), or `serializeHtml` / `parseHtml` (`platejs/html/server`; install `parse5` and `linkedom` in Node).
- **Markdown:** `serializeMarkdown` / `parseMarkdown` (`platejs/markdown`).
- Never import `platejs/*/react` or CSS-importing static kits (`BaseEditorKit`) in Edge/Node; compose headless plugins from `platejs` / `platejs/*`.

## Wire `AGENTS.md`

```md
This app uses Plate (`platejs`). Read `node_modules/platejs/dist/docs/llms.txt` and task pages before writing editor code.
```

Verify typecheck, build, `# Heading`, `Cmd/Ctrl+B`, Rich/Source toggle, and 0 console errors in a real browser.
