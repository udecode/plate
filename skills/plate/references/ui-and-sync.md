# Installing and syncing copied Plate UI kits

Plate UI components and feature kits live in your app's source tree, installed through the shadcn CLI.

## Installing kits and components

1. Prefer installing an existing kit over rewriting editor chrome from scratch:

```bash
npx shadcn@latest add @plate/basic-nodes @plate/table
```

2. When the shadcn MCP server (`npx shadcn@latest mcp`) is configured in the workspace, use its registry tools to search items, inspect source, and check dependencies before adding files.
3. For component Markdown docs on the web, fetch `https://platejs.org/docs/components/<name>.md` (or `https://beta.platejs.org/docs/components/<name>.md` for beta).
4. For copied toolbar callouts, overlays, or node-pinned UI chrome, register buttons with `useRegisterAnchor` and measure live targets with `useAnchorGeometry` or `useAnchorGeometryFrame` (`platejs/react`) instead of manual `getBoundingClientRect` listeners (see `references/plugins.md` and `node_modules/platejs/dist/docs/timeline.md`).
5. For reactive BYOK AI Autofill columns and multi-source Linked Views (`table`, `board`, `feed`, `map`, 12-column `dashboard`, Conditional color, and monotonic Auto-IDs; live demo at `/blocks/ai-autofill-views-demo`), install `@plate/records-autofill-views` (or `@plate/records-autofill-views-static` for zero-JS SSR). Wrap the editor in `<DataSourcesProvider sources={sources} onSourcesChange={setSources}>`, include `...LinkedViewKit` in `useCreateEditor({ plugins })`, sync `editor.plugin(LinkedViewPlugin).store.set({ sources })`, and insert blocks with `createLinkedViewNode(spec)` (full export list in `references/sync-and-workspace.md`).
6. For inline status pills, reusable Building Blocks, and Format & Style Transfer (`Match doc format` and `Match writing style`; live demo at `/blocks/format-blocks-demo`, docs at `/docs/format-blocks`), install `@plate/dropdown-chip` and `@plate/format-blocks` (plus `@plate/dropdown-chip-static` and `@plate/format-blocks-static` for zero-JS SSR). Include `...DropdownChipKit` inside `<DropdownChipPresetContext.Provider>`, pass `createDropdownMentionSource()` and `createBuildingBlockMentionSource()` to `MentionCombobox` `sources`, and render `<BuildingBlocksPicker>` with `<FormatAiComposer dockMode="bottom-bar" | "side-panel" />` so transfer results land as reviewable `AuthoredPlugin` suggestions. Pair with `@plate-pro/format-blocks` for Cloudflare D1/Worker org blocks, locked presets, and server-side blueprint extraction.
7. For block drag and drop, install `@plate/dnd` and mount `DndKit` (built on `platejs/dnd` and `platejs/dnd/react`; docs at `/docs/dnd`).
8. For link preview cards and page breadcrumbs, install `@plate/web-bookmark` (`WebBookmarkKit`, metadata through `WebBookmarkProvider`) and `@plate/breadcrumb-block` (`BreadcrumbBlockKit`, trail through `BreadcrumbBlockProvider`), plus their `-static` items for server rendering.
9. For `@` menu date reminders and `New page` sub-pages, install `@plate/mention` and `@plate/date-reminder`, then wrap the editor in `MentionSubPageProvider` with an `onCreateSubPage` handler.
10. For document read-aloud, Audio Overviews, and voice typing, install `@plate/doc-audio` and mount `DocAudioKit` and `AudioButtonKit` (live demo at `/blocks/doc-audio-demo`).
11. For agent projects, persistent memory, and thread branches, install `@plate/agent-memory` (live demo at `/blocks/agent-projects-memory-demo`, docs at `/docs/agent-memory`).
12. For agent skills, scheduled tasks, and tool approvals, install `@plate/agent-automations` (live demo at `/blocks/agent-skills-tasks-demo`, docs at `/docs/agent-automations`).
13. For inline and full-page structured databases with table and board views, filtering, sorting, column calculations, keyboard grid navigation, clipboard paste, and pluggable persistence or AI autofill, install `@plate/database` (`DatabaseKit`, `DatabaseElement`, `DatabaseTable`, `DatabaseBoard`, `DatabaseRowProperties`) and `@plate/database-static` (`BaseDatabaseKit`, `createDatabaseElementStatic`) backed by `platejs/database` and `platejs/database/react` (`DatabasePlugin`, `createMemoryDatabaseStore`, `createMemoryDatabaseHook`, `useDatabaseView`). Pair with `@plate-pro/database-block` for formulas, timeline/calendar/gallery/pivot/chart views, portals, CSV/XLSX import/export, and Cloudflare D1/Worker persistence.
14. For live bidirectional slide presentations and multi-document slide decks, install `@plate/deck` (`DeckPresenter`, `DeckSlideCanvas`, `DeckLiveSlide`, `createDeckSlideLens`, `createDeckSlideView`, `useDeckSlideLens`, `createDeckSlideExcerpt`, `createDeckMultiBuffer`, `printDeck`; docs at `/docs/deck`, demo at `/blocks/deck-demo`).
15. For spatial pointer overlays and live cursor chat over synced rooms, install `@plate/cursor-chat` (backed by `setPresencePointer`, `useSyncRemotePointerIds`, and `useSyncRemotePointer` from `platejs/sync` and `platejs/sync/react`; see `references/sync-and-workspace.md`).
16. For keyboard suggestion triage with per-author selective undo and decision-rewind bulk toast Undo, install `@plate/suggestion-review-bar` (`SuggestionReviewBar`; docs at `/docs/suggestion`).
17. For document pen markup and layout-relative programmatic ink anchors (`InkPlugin.api.measureAnchor` and `InkPlugin.api.addAnchoredMark` over blocks, `[data-ink-box]` voids, character ranges, or text substrings), install `@plate/ink` (`InkKit`, `InkContent`, `InkDock`, `DrawToolbarButton`, `InkSwitchToolbarButton`; docs at `/docs/ink`). For slash commands with built-in no-upload `/image` URL and local raster fallback (`<= 4 MB`, non-SVG `data:image/*` when `BaseUploadPlugin` has no `upload` handler), install `@plate/slash` (`SlashKit`, `SlashPlugin`, `SlashCombobox`; docs at `/docs/slash-command`).

## Syncing copied files without losing local edits

Always check the registry changelog before modifying or upgrading copied Plate UI files:

1. Fetch `/registry/changelog/index.json` (ordered release events) or `/registry/changelog/components.json` (events indexed by registry item) from the site matching the app's release (`https://beta.platejs.org` for `platejs@beta`, `https://platejs.org` for stable).
2. Inspect each relevant `/registry/changelog/<event>` JSON payload for affected files, upstream diffs, release dependencies, and notes.
3. Merge only the relevant upstream hunks into the app's copied files while preserving intentional local styling, layout, and product customizations.
4. For repeatable three-way UI updates that preserve local restyles automatically, run `npx @platejs/cli@beta sync @plate/<item>` (with `--diff`, `--check`, `--dry-run`, `--accept`, or `--token-env`). Untouched files update cleanly; locally customized files stay untouched and write upstream-only patches under `.plate-ui-sync/review/`.
5. For Pro or Business skill bundles, pass the required `--registry` URL and token env var: `npx @platejs/cli@beta skills sync --registry https://api.platejs.org/skills/pro --token-env PLATE_API_KEY` (or `/skills/business`; supports `--skills`, `--check`, and `--dry-run`).
6. Never blindly run `--overwrite` over customized editor components without reviewing the diff first.
