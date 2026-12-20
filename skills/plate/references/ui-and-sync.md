# Plate UI kits and registry sync

Plate UI kits live as copied app source via shadcn CLI. Docs: `node_modules/platejs/dist/docs/installation/plate-ui.md`, `toolbar.md`, `components/toolbar-buttons.md`.

## Installing copied UI

| Registry | Command & setup |
| --- | --- |
| **MIT (`@plate/*`)** | Set `"@plate": "https://beta.platejs.org/r/{style}/{name}.json"` in `components.json`; run `npx shadcn@latest add @plate/editor-markdown` or `@plate/basic-nodes @plate/table`. |
| **Static SSR** | Add `-static` items (`@plate/table-static`, `@plate/media-static`, `@plate/database-static`) for zero-JS RSC output. |
| **Pro & Business** | Set `PLATE_API_KEY` headers and add `@plate-pro/<name>` or `@plate-business/<name>` ([pricing.md](pricing.md)). |

- **Discover via `shadcn mcp`:** use `npx shadcn@latest mcp` to search items, inspect source, and check deps before installing.
- **Component docs:** read `dist/docs/<plugin>.md` or fetch `https://beta.platejs.org/docs/components/<name>.md`.

## Syncing copied UI (`plate sync`)

1. Fetch `/registry/changelog/index.json` or `/registry/changelog/components.json` from `https://beta.platejs.org` and inspect `/registry/changelog/<event>` first.
2. Run 3-way sync (`--diff`, `--check`, `--dry-run`, `--accept`, `--json`, `--token-env`):

```bash
npx @platejs/cli@beta sync @plate/table --check --json
npx @platejs/cli@beta sync @plate/table
```

Untouched files update cleanly; disjoint local/upstream edits auto-merge; conflicts keep local edits and write upstream patches to `.plate-ui-sync/review/`.

## Syncing Pro and Business skills

```bash
npx @platejs/cli@beta skills sync --registry https://api.platejs.org/skills/pro --token-env PLATE_API_KEY
```

Use `/skills/business` for Business. Flags: `--skills`, `--check`, `--dry-run`, `--json`.

## Anti-traps

- **Never run `--overwrite` blindly** over customized components; use `plate sync` and inspect `.plate-ui-sync/review/`.
- **Install existing kits first:** `@plate/dnd`, `@plate/slash`, `@plate/floating-discussion`, `@plate/suggestion-review-bar`, `@plate/ink`, `@plate/deck`, `@plate/non-printing`.
- **No manual `getBoundingClientRect` listeners:** use `useRegisterAnchor`, `useAnchorGeometry*`, `useRangeAnchorGeometry*`, and `useLineBoxAnchors*` (`platejs/react`).
- **Never copy Pro/Business prompts by hand;** use `plate skills sync`.
