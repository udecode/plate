# Authoring and customizing Plate plugins

Read `node_modules/platejs/dist/docs/plugin.md`, `plugin-methods.md`, and `plugin-components.md` before writing custom plugins.

## Core conventions

- Define plugins with `definePlugin(name, definition)` from `platejs` (headless/static) or `platejs/react` (when React bindings or live components are needed).
- Pass a component at `component` in `definePlugin` or replace it terminally with `.configure({ component })`. Do not call removed `.withComponent()`.
- Use `.extend()` only to compose onto an imported descriptor or add a later stage; use `.configure()` for terminal app configuration.
- Keep `editor` creation on `createEditor` (`platejs`) or `useCreateEditor` (`platejs/react`), rendered with `EditorRoot`, `EditorProvider`, and `EditorContent`.
- Read local node data in element components with `EditorElementProps<typeof MyPlugin>` and `useElement(MyPlugin)` or `useElementSelector(MyPlugin, selector)`. Do not cast raw nodes or pass manual node generics.

## Common v53 traps to avoid

- **Wrong:** importing `@udecode/plate-*` or `@platejs/*` feature packages. **Right:** import `platejs` and its subpaths (`platejs/table`, `platejs/markdown`, `platejs/ai`, `platejs/react`).
- **Wrong:** reading or mutating nodes with legacy `Transforms.*` or `Editor.*` helpers from Slate 0.x. **Right:** read via `editor.read.*` and mutate via `editor.update((tx) => ...)` or `editor.plugin(MyPlugin)` commands.
- **Wrong:** hand-rolling Markdown, HTML, DOCX, or static SSR converters. **Right:** use `platejs/markdown`, `platejs/html`, `platejs/docx/export`, `platejs/docx/import`, `platejs/docx/paste`, and `platejs/static` (`EditorStatic`, `renderStaticHtml`).
- **Wrong:** mutating editor state directly inside React render or effect hooks on every render. **Right:** keep plugin runtime state in `initialState` and view-local presentation state in `initialViewState`.

## Schema and migrations

If the app persists documents across schema versions, read `node_modules/platejs/dist/docs/schema.md` and use `platejs/migrations` (`defineDocumentMigrations`, `migrateDocument`) at the storage boundary rather than normalizing historical shapes inside editor normalizers.

## Timelines and layout-stable anchors (`platejs/timeline`, `platejs/react`)

Read `node_modules/platejs/dist/docs/timeline.md` before building animated editor overlays, guided tours, or node-pinned chrome.

- **Headless keyframe timelines (`platejs/timeline`):** create scrubbable clocks with `createTimeline` (`fps` defaults to `60`, pass `editor` for automatic disposal), compute frame math and easing with `frameToTimeMs`, `timeMsToFrame`, `evaluateEasing`, and `evaluateTimelineTrack`, and store declarative keyframes in typed editor records with `defineTimelineKeyframeRecordSet` (defaults to `scope: 'session'`; pass `scope: 'document'` to persist or sync) plus `bindTimelineRecordTrack` (reads and subscribes through the supplied editor view without writing document history).
- **React 60-fps timeline hooks (`platejs/react`):** own a clock safely across StrictMode remounts with `useTimeline`, update overlay DOM directly at 60 fps with zero React re-renders via `useTimelineFrame`, and subscribe to discrete playback or track state with `useTimelineSelector` and `useTimelineTrack`.
- **Layout-stable node and toolbar anchors (`platejs/react`):** register toolbar buttons or chrome slots with `useRegisterAnchor` or `registerNamedAnchor` (inspect or subscribe via `getNamedAnchorElement`, `subscribeNamedAnchors`), track any `NodeAnchorTarget` (`node-key`, `node-id`, `node-path`, `anchor`, `element`, `named`) with `useAnchorGeometry` (reactive) or `useAnchorGeometryFrame` (imperative, zero re-renders), and use `createAnchorGeometryOwner`, `measureElementAnchorGeometry`, `resolveAnchorElement`, and `resolveAnchorPoint` outside hooks. Read `layoutRect` for CSSOM padding-box coordinates unaffected by CSS transforms, and `relativeRect` for scale-normalized coordinates across scroll and zoom.

## Inline tabs and toggle headings

- **In-page tabbed blocks (`@plate/inline-tabs`, `@plate/inline-tabs-static`):** mount `InlineTabsKit` (`InlineTabGroupPlugin`, `InlineTabItemPlugin`, `InlineTabGroupElement`, `InlineTabItemElement`) for in-page tabs whose active tab lives in each view's store (`BaseInlineTabGroupPlugin.api.getActiveTab` / `setActiveTab` / `reveal`), keeping shared documents and undo history clean. Groups cap at `12` tabs, removing the last tab unwraps the group preserving content, nested tab groups flatten automatically, `FindKit` and `SuggestionReviewBar` call `BaseInlineTabGroupPlugin.api.reveal` to jump into hidden tabs, and `InlineTabsStaticKit` renders stacked zero-JS tabs with symmetric HTML/Markdown codecs.
- **Toggle Heading 1-4 and slash commands (`@plate/slash`):** `SlashKit` registers `Toggle heading 1`..`4` insert and `Turn into` commands (plus `Heading 4`, `/Inline tabs`, and `/AI block`) whenever the owning plugins and heading levels are installed (demonstrated at `/blocks/inline-tabs-ai-block-demo`).

## Document sharing, page chrome, and format blocks

- **Document sharing, comment tasks, named versions, and two-doc compare (`@plate/doc-share`, demo `/blocks/doc-share-demo`):** install `@plate/doc-share` for `DocumentShareDialog`, `CommentTasksPanel`, `NamedVersionHistoryPanel`, and `TwoDocCompareDialog` (`@/components/editor/doc-share-dialog`). Pair with `@plate-pro/doc-share` for Cloudflare D1/Durable Object ACL Workers.
- **Paginated page chrome, section breaks, captions, and cross-references (`@plate/page-chrome`, `@plate/page-chrome-static`, demo `/blocks/page-chrome-demo`):** mount `PageChromeKit` (`@/components/editor/page-chrome`) alongside `PaginationPlugin` (`platejs/pagination/react`) for per-section page geometry, paragraph-flow attributes (`pageBreakBefore`, `keepWithNext`, `keepLinesTogether`), named `CT_Bookmark` anchors, `REF`/`PAGEREF` cross-references, and `TOC \c` caption tables, and render static/RSC views with `PageChromeStatic` (`@/components/editor/page-chrome-static`).
- **Inline dropdown status pills, Building Blocks, and Format & Style Transfer (`@plate/dropdown-chip`, `@plate/dropdown-chip-static`, `@plate/format-blocks`, `@plate/format-blocks-static`, demo `/blocks/format-blocks-demo`, docs `/docs/format-blocks`):** mount `DropdownChipKit` (`BaseDropdownChipPlugin`, `DropdownChipPlugin`, `DropdownChipPresetContext`, `DropdownChipElement`, `insertDropdownChip`, `setDropdownChipValue`) for preset-bound (`{ presetId, selectedValue }`) or ad-hoc (`{ label?, options, selectedValue }`) status pills without colliding with `BaseLockPlugin`'s `locked` field; export always writes portable options and decode strips untrusted `presetId`. Wire `createDropdownMentionSource()` and `createBuildingBlockMentionSource()` into `MentionCombobox` `sources`, render `<BuildingBlocksPicker>` and `<FormatAiComposer>` (`dockMode: 'bottom-bar' | 'side-panel'`) backed by zero-import `@plate/format-blocks-engine` (`proposeStyleBlueprintPlan`, `applyStyleBlueprint`, `scanTransferOutputForExemplarBleed`), and render RSC summaries with `DropdownChipStaticKit` and `<FormatBlocksSummaryStatic>`. Pair with `@plate-pro/format-blocks` for D1/Worker org blocks and server-side blueprint extraction, plus `@plate-business/security-kernel` (`policy.formatTransfer`) and `plate verify --suite format-transfer`.
