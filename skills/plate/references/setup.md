# Setting up Plate

Use this guide when installing Plate in a new or existing React app.

## Prerequisites

- React 19.2+ (check `package.json` before installing).
- TypeScript `moduleResolution: "bundler"` (or `"node16"` / `"nodenext"`).
- For Plate UI: Tailwind CSS v4 and `shadcn/ui` (`components.json`).

## Plate UI (default)

1. For an empty folder, scaffold a starter directly:

```bash
npx shadcn@latest create @plate/editor-basic --preset b0 --base ui-sdk --template next
```

For Plate beta (while `@plate` in the default shadcn directory still serves v53), pass the beta registry URL directly:

```bash
npx shadcn@latest create https://beta.platejs.org/r/ui-sdk-nova/editor-basic.json --preset b0 --base ui-sdk --template next
```

Supported templates: `next`, `vite`, `start`, `react-router`.

`shadcn create` writes an empty `"registries": {}` in `components.json`. Before adding more `@plate/*` items (such as `@plate/prompt-editor` or `@plate/live-block`), add the `@plate` entry below to `components.json` so shadcn resolves `{style}` and your release channel.

2. For an existing project, keep the already-installed `platejs` version if present (for a new Plate beta project, install `platejs@beta`). Configure `@plate` in `components.json`:

```json
{
  "registries": {
    "@plate": "https://platejs.org/r/{style}/{name}.json"
  }
}
```

Use `https://beta.platejs.org/r/{style}/{name}.json` when targeting `platejs@beta`. Then install the starter editor:

```bash
npx shadcn@latest add @plate/editor-basic
```

## Headless setup

Install only the package root (never a subpath):

```bash
npm install platejs@beta
```

Read `node_modules/platejs/dist/docs/installation/manual.md` and wire `useCreateEditor`, `EditorRoot`, and `EditorContent` from `platejs/react`.

## Wire `AGENTS.md`

Add this note to the app's `AGENTS.md` so future agent sessions read version-matched docs first:

```md
This app uses Plate (`platejs`), whose API differs from older versions you
may remember. Before you write editor code, read
`node_modules/platejs/dist/docs/llms.txt` and the pages it lists. They match
the installed version.
```

## Verify first run

1. Run the app's typecheck and build.
2. Open the editor route in a real browser and confirm typing `# Heading`, toggling bold (`Cmd/Ctrl+B`), and opening `/` (if slash kit is installed) work with zero console errors.

## Upgrading from Plate v53

When a project still imports legacy v53 scoped packages, read `node_modules/platejs/dist/docs/migration-v54.md` (or `https://beta.platejs.org/docs/migration-v54.md`) and run the automated codemod first:

```bash
npx @platejs/cli@beta codemod v53-to-v54 ./src --dry --print
npx @platejs/cli@beta codemod v53-to-v54 ./src
```

For large multi-editor apps that must upgrade one route at a time, install `"platejs-v54": "npm:platejs@beta"` side by side and pass `--no-package-json` to the codemod.
