# Plate UI kits and registry sync

Copied shadcn app source. Docs: `dist/docs/installation/plate-ui.md`, `toolbar.md`, `components/toolbar-buttons.md`.

## Installing copied UI

- **MIT (`@plate/*`):** set `"@plate": "https://beta.platejs.org/r/{style}/{name}.json"` in `components.json`; run `npx shadcn@latest add @plate/editor-markdown` or `@plate/basic-nodes @plate/table`.
- **Static SSR:** add `-static` items (`@plate/table-static`, `@plate/media-static`, `@plate/database-static`) for zero-JS RSC.
- **Pro & Business:** set `PLATE_API_KEY` headers; add `@plate-pro/<name>` or `@plate-business/<name>` ([pricing.md](pricing.md)).
- **Discover:** `npx shadcn@latest mcp`; docs at `dist/docs/<plugin>.md` or `https://beta.platejs.org/docs/components/<name>.md`.

## Syncing UI & Pro/Business skills

Check `/registry/changelog/index.json` on `https://beta.platejs.org`, then run 3-way sync (`--diff`, `--check`, `--dry-run`, `--accept`, `--json`, `--token-env`):

```bash
npx @platejs/cli@beta sync @plate/table --check --json
npx @platejs/cli@beta sync @plate/table
npx @platejs/cli@beta skills sync --registry https://api.platejs.org/skills/pro --token-env PLATE_API_KEY
```

Conflicts keep local edits and write patches to `.plate-ui-sync/review/`. Use `/skills/business` for Business skills.

## Anti-traps

- **Copied `domSpec` sync:** passive components (`ParagraphElement.domSpec`, `HeadingElement.domSpec`) bypass React JSX in live editing. Update both `.domSpec` and JSX, or remove `.domSpec` to use React `nodeView`.
- Never `--overwrite` customized files; use `plate sync`. Install kits first (`@plate/dnd`, `@plate/slash`, `@plate/floating-discussion`, `@plate/suggestion-review-bar`, `@plate/ink`, `@plate/deck`, `@plate/non-printing`).
- No `getBoundingClientRect` listeners: use `useRegisterAnchor`, `useAnchorGeometry*`, `useRangeAnchorGeometry*`, `useLineBoxAnchors*` (`platejs/react`).
- Never copy Pro/Business prompts by hand; use `plate skills sync`.
