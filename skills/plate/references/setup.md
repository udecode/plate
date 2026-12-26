# Setting up Plate

Read `node_modules/platejs/dist/docs/installation.md` and `installation/plate-ui.md` for full guides.

## Prerequisites

- React 19.2+ and TypeScript `moduleResolution: "bundler"` (or `"node16"` / `"nodenext"`).
- Plate UI: Tailwind CSS v4, `shadcn/ui` (`components.json`), and React Compiler enabled in the app that owns copied components (see `installation.md`).

## Plate UI (default starter: `editor-markdown`)

Default MIT starter: `editor-markdown` (CommonMark/GFM with Rich, Split, and Source views). Other free starters: `editor-ai`, `editor-paged`, `editor-prompt`, `editor-comment`, `editor-basic`.

1. **New project (empty folder):** pass the beta item URL while the default shadcn directory serves v53 (on GA, use `@plate/editor-markdown`). Pass `--name <dir> --no-monorepo --yes` for non-interactive scaffolding:

```bash
npx shadcn@latest create https://beta.platejs.org/r/ui-sdk-nova/editor-markdown.json --preset b0 --base ui-sdk --template next
```

Templates: `next`, `vite`, `start`, `react-router`, `astro`. In Next.js, the starter route lives at `app/editor/page.tsx` (`/editor`). `shadcn create` writes `"registries": {}` in `components.json`; add `@plate` below before installing more kits.

2. **Existing project:** keep installed `platejs` (or install `platejs@beta`), configure `@plate` in `components.json`, then run:

```json
{ "registries": { "@plate": "https://beta.platejs.org/r/{style}/{name}.json" } }
```

```bash
npx shadcn@latest add @plate/editor-markdown
```

## Headless setup

Install only the package root (never a subpath):

```bash
npm install platejs@beta
```

Wire `useCreateEditor`, `EditorRoot`, and `PlateView` from `platejs/react`.

## Wire `AGENTS.md`

```md
This app uses Plate (`platejs`), whose API differs from older versions.
Read `node_modules/platejs/dist/docs/llms.txt` and the task pages it lists
before writing editor code.
```

## Verify first run

Run typecheck and production build, then open the route in a real browser and test `# Heading`, `Cmd/Ctrl+B`, Rich/Source toggle, and zero console errors.

## Upgrading from v53

Read `node_modules/platejs/dist/docs/migration-v54.md` (or `https://beta.platejs.org/docs/migration-v54.md`) and run:

```bash
npx @platejs/cli@beta codemod v53-to-v54 ./src --dry --print
npx @platejs/cli@beta codemod v53-to-v54 ./src
```

For incremental route upgrades, install `"platejs-v54": "npm:platejs@beta"` side by side and pass `--no-package-json`.
