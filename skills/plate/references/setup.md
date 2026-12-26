# Setting up Plate, hosts, and SSR/Edge

Docs: `dist/docs/installation.md`, `installation/plate-ui.md`, `editor.md`, `static.md`.

## Prerequisites

- React 19.2+, TypeScript `moduleResolution: "bundler"` (or `"node16"`/`"nodenext"`).
- Plate UI: Tailwind CSS v4, `shadcn/ui` (`components.json`), React Compiler in the app owning copied files.

## Plate UI (default starter: `editor-markdown`)

Starters: `editor-markdown` (default, Rich/Split/Source), `editor-ai`, `editor-paged`, `editor-prompt`, `editor-comment`, `editor-basic`.

1. **New project:** (`--name <dir> --no-monorepo --yes` for non-interactive; templates: `next`, `vite`, `start`, `react-router`, `astro`; Next.js route: `app/editor/page.tsx`):

```bash
npx shadcn@latest create https://beta.platejs.org/r/ui-sdk-nova/editor-markdown.json --preset b0 --base ui-sdk --template next
```

2. **Existing project:** install `platejs@beta`, add `"@plate": "https://beta.platejs.org/r/{style}/{name}.json"` under `"registries"` in `components.json`, then run `npx shadcn@latest add @plate/editor-markdown`.

## Choose your host & 4-axis scaling (`npm install platejs@beta`)

Install only the root `platejs` package, then tune all 4 scaling axes:

| Workload | Host | Notes |
| --- | --- | --- |
| **Non-React / dense grids** | `mountEditor(host, editor, opts)` (`platejs/dom`) | Zero React runtime; call `handle.destroy()` (`dist/docs/api/dom.md`). |
| **100+ grid cells / feeds** | Bare `<Plate editor={editor}><PlateView /></Plate>` (`platejs/react`) | Context-only fast path; skips `<EditorRoot>` observer/controller overhead. |
| **Single rich or paged doc** | `<EditorRoot editor={editor}><PlateView features={[...]} /></EditorRoot>` (`platejs/react`) | View scoping (`root`, `lens`, `authored`, `readOnly`), `onValueChange`, focus. Opt-in `ViewFeature`s: `virtualized()`, `decorations()`, `nestedRoots()`, `hiddenBoundaries()`, `externalText()`, `nodeViews()`. |

- **500+ block DOM windowing:** on bare `<PlateView>`, pair `features={[hiddenBoundaries()]}` with `virtualized={{ threshold: 500, estimatedBlockSize: 32, overscan: 4 }}` (copied `<Editor>` already includes `hiddenBoundaries()`); use `features={[virtualized()]}` only for always-on windowing without `threshold`. Composes with 3-tier `nodeView` and `PaginationPlugin` (`dist/docs/virtualized-rendering.md`, `pagination.md`).

## Headless, SSR, and Edge workers (zero React)

React-free subpaths (`platejs`, `platejs/static`, `platejs/html/server`, `platejs/markdown`, `platejs/docx`, `platejs/migrations`) run in Node/Edge workers:

- **HTML:** `serializeToHtml` / `renderStaticHtml` (`platejs/static`), or `serializeHtml` / `parseHtml` (`platejs/html/server`; add `linkedom` for Node HTML parsing).
- **Markdown:** `serializeMarkdown` / `parseMarkdown` (`platejs/markdown`).
- Never import `platejs/*/react` or CSS-importing static kits (`BaseEditorKit`) in Edge/Node; compose headless plugins from `platejs` / `platejs/*`.

## Wire `AGENTS.md`

```md
This app uses Plate (`platejs`). Read `node_modules/platejs/dist/docs/llms.txt` and task pages before writing editor code.
```

Verify typecheck, build, `# Heading`, `Cmd/Ctrl+B`, Rich/Source toggle, and zero console errors in a real browser.
