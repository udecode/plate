import { invariantStep, runsScript } from './affected.mjs';

export const steps = [
  {
    name: 'menu-ranking-invariants',
    cores: 1,
    invariant:
      'rankOptions and searchEmojis uphold prefix monotonicity, strict band order, stable tie-breaking, NFC/NFD equivalence, and emoji accent/shortcode parity.',
    fix: "Fix rank-options.ts or emoji-data.ts; debug with pnpm check:menu-ranking-invariants --case='<id>' or --seed=<n>",
    affected: runsScript(
      'apps/www/scripts/menu-ranking-invariants.ts',
      'apps/www/src/registry/components/editor/rank-options.ts',
      'apps/www/src/registry/lib/emoji-data.ts'
    ),
  },
  {
    name: 'docx-import-report',
    cores: 4,
    private: false,
    light: true,
    invariant:
      'Strict DOCX import keeps every visible Word text and painted header/footer without refusing the plain-text control file.',
    fix: 'Fix packages/platejs/src/docx/import/ and rerun pnpm check docx-import-report',
    affected: runsScript(
      'packages/platejs/scripts/docx-import-report.ts',
      'packages/platejs/scripts/docx-import-report'
    ),
  },
  {
    name: 'docx-round-trip',
    cores: 4,
    private: false,
    light: true,
    invariant:
      'Supported Plate documents export/re-import through DOCX losslessly and idempotently without DOM globals, preserving comments, review projections, and honest loss diagnostics.',
    fix: 'Fix packages/platejs/src/docx/ or plugin formats.docx; debug with pnpm check:docx-round-trip --part=<part> --seed=<n>',
    affected: runsScript(
      'packages/platejs/scripts/docx-round-trip.ts',
      'packages/platejs/scripts/docx-round-trip'
    ),
  },
  {
    name: 'conversion-invariants',
    cores: 1,
    land: true,
    light: true,
    invariant:
      'HTML, Markdown, DOCX, and Plain Text share one interchange/conversion-laws.ts owner with upfront TypeError validation parity, verdict-aware authored projection enforcement, lossless-vs-lossy safety and seeded HTML round-trips, and workspace-migrator review oracle parity.',
    fix: "Fix packages/platejs/src/{interchange/conversion-laws.ts,authored/projection-document.ts,html/,markdown/,docx/,features/basic/plain-text.ts,workspace/migrator/} or apps/www/src/registry/components/editor/{import-toolbar-button,workspace-migrator*}.ts(x); debug with pnpm check:conversion-invariants --case='<id>' or --seed=<n>",
    affected: runsScript(
      'packages/platejs/scripts/conversion-invariants.ts',
      'packages/platejs/src/interchange/conversion-laws.ts',
      'packages/platejs/src/authored/projection-document.ts',
      'packages/platejs/src/html/',
      'packages/platejs/src/markdown/',
      'packages/platejs/src/docx/',
      'packages/platejs/src/features/basic/plain-text.ts',
      'packages/platejs/src/workspace/migrator/',
      'apps/www/src/registry/components/editor/import-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/workspace-migrator.tsx',
      'apps/www/src/registry/components/editor/workspace-migrator-review.ts',
      'apps/www/src/registry/components/editor/workspace-migrator-document.tsx',
      'apps/www/src/registry/examples/values/workspace-migrator-presets.ts'
    ),
  },
  {
    name: 'table-grid',
    cores: 4,
    invariant:
      'Every table grid command keeps exact slot coverage and routes cell content per the Table editing spec.',
    fix: "Fix packages/platejs/src/features/table/; debug with pnpm check:table-grid --case='<id>' and shrink baseline with --lower",
    affected: runsScript(
      'packages/platejs/scripts/table-grid-commands.ts',
      'packages/platejs/scripts/table-grid-commands',
      'tooling/scripts/check-harness.ts',
      'tooling/scripts/finding-baseline.mjs'
    ),
  },
  {
    name: 'upload-invariants',
    cores: 1,
    invariant:
      'Upload MIME routing, locked/deleted draft refusal, retry URL reuse, async teardown hygiene, and suggest-grant sync convergence hold.',
    fix: "Fix packages/platejs/src/features/upload/; debug with pnpm check:upload-invariants --case='<id>'",
    affected: runsScript(
      'packages/platejs/scripts/upload-invariants.ts',
      'packages/platejs/src/features/upload/',
      'tooling/scripts/check-harness.ts',
      'tooling/scripts/finding-baseline.mjs'
    ),
  },
  {
    name: 'field-invariants',
    cores: 1,
    invariant:
      'Field cycle graphs, Kleene condition folding, name conflict detection, untrusted JSON server boundaries, fillRole admission, and HTML/Markdown codecs stay sound.',
    fix: "Fix packages/platejs/src/features/field/; debug with pnpm check:field-invariants --case='<id>' or --seed=<n>",
    affected: runsScript(
      'packages/platejs/scripts/field-invariants.ts',
      'packages/platejs/src/features/field/',
      'packages/platejs/src/subpaths/field/react/'
    ),
  },
  {
    name: 'persistence-invariants',
    cores: 1,
    invariant:
      'Persisted JSON round-trips meta/roots/records/selections losslessly, migrateDocument is idempotent, corrupt or mixed authored inputs fail closed, and migrateV54 upgrades cleanly.',
    fix: "Fix packages/platejs/src/migrations/ or packages/platejs/src/core/; debug with pnpm check:persistence-invariants --case='<id>'",
    affected: runsScript(
      'packages/platejs/scripts/persistence-invariants.ts',
      'packages/platejs/src/migrations/',
      'packages/platejs/src/core/',
      'tooling/scripts/check-harness.ts',
      'tooling/scripts/finding-baseline.mjs'
    ),
  },
  {
    name: 'board-keyboard-invariants',
    cores: 1,
    invariant:
      'Board shortcut decoding, single-Window composedPath routing, Shadow DOM/modal clipboard bridge lifecycle and capability gates, immediate key recovery, and held-nudge/mode state machines hold with zero leaks.',
    fix: "Fix packages/platejs/src/subpaths/board/react/; debug with pnpm check:board-keyboard-invariants --case='<id>' or --seed=<n>",
    affected: runsScript(
      'packages/platejs/scripts/board-keyboard-invariants.ts',
      'packages/platejs/src/subpaths/board/react/'
    ),
  },
  {
    name: 'geometry-invariants',
    cores: 1,
    land: true,
    light: true,
    invariant:
      'ViewportRect cutting, clip-chain walking (containing blocks, CSS scale, Shadow DOM flat-tree), single-frame GeometryFrameReadCache batching, cross-realm pooled ResizeObserver/ShadowRoot/selection observers, and single-authority geometry ownership across packages/platejs/src/dom/geometry.ts hold without duplicate walkers or bare global listeners.',
    fix: "Fix packages/platejs/src/dom/geometry.ts or remove duplicated geometry helpers; debug with pnpm check:geometry-invariants --case='<id>' or --seed=<n>",
    affected: runsScript(
      'packages/platejs/scripts/geometry-invariants.ts',
      'packages/platejs/src/dom/clip-rect.ts',
      'packages/platejs/src/dom/geometry.ts',
      'packages/platejs/src/react/plate-view-overlay-primitives.tsx',
      'packages/platejs/src/react/plate-view-shared.ts',
      'packages/platejs/src/subpaths/overlays/react/view-overlays.tsx',
      'packages/platejs/src/subpaths/react/',
      'packages/platejs/src/subpaths/anchors/react/',
      'packages/platejs/src/subpaths/dnd/react/',
      'packages/platejs/src/subpaths/sync/react/index.ts',
      'packages/platejs/src/subpaths/ai/react/useEditorAgent.ts',
      'packages/platejs/src/subpaths/pagination/react/',
      'packages/platejs/src/subpaths/ink/react/inkScrollClip.internal.ts'
    ),
  },
  {
    name: 'link-invariants',
    cores: 1,
    invariant:
      'Navigation URL floor, autolink/Markdown input rules, atomic per-block link upsert, ref: codecs, and reference drift/extraction hold safely.',
    fix: "Fix packages/platejs/src/interchange/ or packages/platejs/src/features/{basic,reference}/; debug with pnpm check:link-invariants --case='<id>' or --seed=<n>",
    affected: runsScript(
      'packages/platejs/scripts/link-invariants.ts',
      'packages/platejs/src/interchange/',
      'packages/platejs/src/features/basic/',
      'packages/platejs/src/features/reference/'
    ),
  },
  {
    name: 'list-invariants',
    cores: 1,
    land: true,
    invariant:
      'List level validation/scoping, kind-safe listLevels, cached list-family indent lookups, host-owned ListNumberWriter DOM sync, direct-child checkbox alignment, and template mirror parity hold.',
    fix: "Fix list engine or copied UI files and rerun pnpm check:list-invariants --case='<id>'",
    affected: runsScript(
      'packages/platejs/scripts/list-invariants.ts',
      'packages/platejs/src/subpaths/root/plugins.ts',
      'packages/platejs/src/subpaths/react/index.ts',
      'packages/platejs/src/subpaths/list/react/',
      'packages/platejs/src/features/list/',
      'apps/www/src/registry/components/editor/block-list.tsx',
      'apps/www/src/registry/components/editor/block-list-static.tsx',
      'apps/www/src/registry/components/editor/indent-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/list.tsx',
      'apps/www/src/registry/components/editor/list-static.tsx',
      'apps/www/src/registry/components/editor/list-presets.tsx',
      'apps/www/src/registry/components/editor/list-marker-context-menu.tsx',
      'apps/www/src/registry/components/editor/list-toolbar-button.tsx',
      'apps/www/tests/browser/list-keys.spec.ts',
      'docs/research/review-scopes/list.json',
      'tooling/scripts/check/steps-core.mjs',
      'private-apps/space/apps/web/src/registry/components/editor/block-list.tsx',
      'private-apps/space/apps/web/src/registry/components/editor/block-list-static.tsx',
      'private-apps/space/apps/web/src/registry/components/editor/list-static.tsx',
      'private-apps/space/apps/web/src/registry/components/editor/list-presets.tsx',
      'private-apps/space/apps/web/src/registry/components/editor/list-marker-context-menu.tsx',
      'private-apps/paper/src/registry/components/editor/block-list.tsx',
      'private-apps/paper/src/registry/components/editor/block-list-static.tsx',
      'private-apps/paper/src/registry/components/editor/indent-toolbar-button.tsx',
      'private-apps/paper/src/registry/components/editor/list-static.tsx',
      'private-apps/paper/src/registry/components/editor/list-presets.tsx',
      'private-apps/paper/src/registry/components/editor/list-marker-context-menu.tsx',
      'private-apps/paper/src/registry/components/editor/list-toolbar-button.tsx',
      'private-apps/agent/src/registry/components/editor/block-list.tsx',
      'private-apps/agent/src/registry/components/editor/block-list-static.tsx',
      'private-apps/agent/src/registry/components/editor/list-static.tsx',
      'private-apps/agent/src/registry/components/editor/list-presets.tsx',
      'private-apps/agent/src/registry/components/editor/list-marker-context-menu.tsx'
    ),
  },
  {
    name: 'plate-react-stores-invariants',
    cores: 1,
    invariant:
      'Plate React providers preserve DOM editable identity across readOnly/pane changes, skip context updates for explicit-editor hooks, render cleanly on SSR without useLayoutEffect warnings, and isolate Shadow DOM / Radix shortcut overlays.',
    fix: "Fix Plate React provider/controller/selector store owners under packages/platejs/src/react/; debug with pnpm check:plate-react-stores-invariants --case='<id>'",
    affected: runsScript(
      'packages/platejs/scripts/plate-react-stores-invariants.tsx',
      'packages/platejs/src/react/',
      'packages/platejs/src/subpaths/react/',
      'tooling/scripts/check-harness.ts',
      'tooling/scripts/finding-baseline.mjs'
    ),
  },
  {
    name: 'styles-toolbar-invariants',
    cores: 1,
    invariant:
      'Copied styles toolbar buttons uphold combobox/listbox ARIA, grid boundary keys, caller onClick/defaultPrevented forwarding, sticky format painter, and single ms-auto grouping.',
    fix: "Fix copied toolbar components under apps/www/src/registry/components/editor/; debug with pnpm check:styles-toolbar-invariants --case='<id>'",
    affected: runsScript(
      'apps/www/scripts/styles-toolbar-invariants.tsx',
      'apps/www/scripts/styles-toolbar-invariants-dom.ts',
      'apps/www/src/registry/components/editor/font-size-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/font-color-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/mark-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/clear-formatting-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/format-painter-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/more-toolbar-button.tsx'
    ),
  },
  {
    name: 'ui-focus-invariants',
    cores: 1,
    invariant:
      'Editor-coupled UI controls (version-history Restore/Restore selected, discussion CommentComposer submit/cancel, UploadElement cancel/embed, Plite linting Apply first fix, and toolbar buttons) never orphan focus onto document.body, detached nodes, or disabled buttons.',
    fix: "Restore focus to the owning editor, active composer, or restored slot control; debug with pnpm check:ui-focus-invariants --case='<id>'",
    affected: runsScript(
      'apps/www/scripts/ui-focus-invariants.tsx',
      'apps/www/scripts/styles-toolbar-invariants-dom.ts',
      'apps/plite/src/app/examples/plite/_examples/linting.tsx',
      'apps/www/src/registry/components/editor/align-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/clear-formatting-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/comment.tsx',
      'apps/www/src/registry/components/editor/discussion.tsx',
      'apps/www/src/registry/components/editor/font-color-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/mark-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/upload.tsx',
      'apps/www/src/registry/examples/version-history-demo.tsx'
    ),
  },
  {
    name: 'callout-ui-invariants',
    cores: 1,
    invariant:
      'Callout and Details registry UI uphold live/static first-line alignment and template parity across Space and Paper, BaseCalloutPlugin highest-mode and cross-container wrap targets, non-hardcoded DnD callout type checks, DetailsToolbarButton selector/disabled/focus invariants, and non-orphaning callout action focus return.',
    fix: "Fix the reported callout/details UI, container wrap, DnD type check, or Space/Paper parity issue and rerun pnpm check callout-ui-invariants (or debug with pnpm check:callout-ui-invariants --case='<id>')",
    affected: runsScript(
      'apps/www/scripts/callout-ui-invariants.tsx',
      'apps/www/scripts/styles-toolbar-invariants-dom.ts',
      'apps/www/src/registry/components/editor/callout.tsx',
      'apps/www/src/registry/components/editor/callout-static.tsx',
      'apps/www/src/registry/components/editor/details.tsx',
      'apps/www/src/registry/components/editor/details-static.tsx',
      'apps/www/src/registry/components/editor/details-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/dnd.tsx',
      'packages/platejs/src/features/callout/lib/BaseCalloutPlugin.ts',
      'packages/platejs/src/features/details/index.ts',
      'private-apps/space/apps/web/src/registry/components/editor/callout.tsx',
      'private-apps/space/apps/web/src/registry/components/editor/callout-static.tsx',
      'private-apps/space/apps/web/src/registry/components/editor/details.tsx',
      'private-apps/space/apps/web/src/registry/components/editor/details-static.tsx',
      'private-apps/space/apps/web/src/registry/components/editor/dnd.tsx',
      'private-apps/paper/src/registry/components/editor/callout.tsx',
      'private-apps/paper/src/registry/components/editor/callout-static.tsx',
      'private-apps/paper/src/registry/components/editor/details.tsx',
      'private-apps/paper/src/registry/components/editor/details-static.tsx',
      'private-apps/paper/src/registry/components/editor/dnd.tsx',
      'private-apps/agent/src/registry/components/editor/dnd.tsx'
    ),
  },
  {
    name: 'database-ui-invariants',
    cores: 1,
    private: false,
    land: false,
    run: 'pnpm check:database-ui-invariants',
    light: true,
    invariant:
      'Database UI keeps table scrollers and non-title cells isolated, avoids w-max and opacity-50 footer dimming, scopes horizontal table pinning off mobile (plate-private#509), keeps FloatingPopover inputs Escape-safe and touch-visible, clamps CellOverlay to visualViewport, preserves Gallery/List full-card hit targets, enforces an acyclic database-* import DAG with single arrow-focus and scroll-fade owners, bans export * in platejs/database/lib/index.ts, maps mixed Checkbox state on Base UI without childless SelectValue, bounds Timeline date spans, guards Board link/editing drags, and keeps split modules present across Space and Agent.',
    fix: 'Fix the reported database UI structural invariant or sync Space/Agent and rerun pnpm check:database-ui-invariants',
    affected: (files) =>
      files.some(
        (file) =>
          file === 'apps/www/scripts/check-database-ui-invariants.mts' ||
          file === 'apps/www/scripts/check-database-ui-invariants.test.mts' ||
          file === 'apps/www/src/registry/bases/base/ui/checkbox.tsx' ||
          file === 'apps/www/src/registry/registry-features.ts' ||
          file.startsWith('packages/platejs/src/features/database/') ||
          file.startsWith('packages/platejs/src/subpaths/database/react/') ||
          /^(?:apps\/www|private-apps\/(?:space(?:\/apps\/web)?|agent))\/src\/registry\/components\/editor\/database(?:-[^/]+)?\.tsx?$/.test(
            file
          )
      ),
  },
  {
    name: 'ui-overlay-invariants',
    cores: 1,
    private: false,
    land: true,
    run: 'pnpm check:ui-overlay-invariants',
    light: true,
    invariant:
      'Copied range-anchored overlays portal with fixed positioning, floating toolbars subscribe to useFloatingToolbarYielded, base adapters resolve ownerDocument.body without bare () => document.body, HTML export callers use EditorStatic variant="export", tw-animate-css app stylesheets hold --animate-out with forwards fill-mode, tooltip adapters suppress closed exit fades, and suggestion review callers route decisions, withdrawals, refusals, and review-bar sync/layout controls through one suggestion-review owner.',
    fix: 'Fix the reported copied UI overlay, base adapter, stylesheet, HTML export caller, or suggestion review invariant and rerun pnpm check:ui-overlay-invariants',
    affected: runsScript(
      'apps/www/scripts/check-ui-overlay-invariants.mts',
      'apps/www/src/app/globals.css',
      'apps/www/src/components/ui/menubar.tsx',
      'apps/www/src/registry/hooks/use-floating-rect.ts',
      'apps/www/src/registry/lib/suggestion-review.ts',
      'apps/www/src/registry/components/editor/discussion-suggestion-card.tsx',
      'apps/www/src/registry/components/editor/floating-toolbar.tsx',
      'apps/www/src/registry/components/editor/floating-popover.tsx',
      'apps/www/src/registry/components/editor/link.tsx',
      'apps/www/src/registry/components/editor/media-toolbar.tsx',
      'apps/www/src/registry/components/editor/mode-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/suggestion.tsx',
      'apps/www/src/registry/components/editor/suggestion-review-bar.tsx',
      'apps/www/src/registry/components/editor/table.tsx',
      'apps/www/src/registry/components/editor/toolbar-overlay.tsx',
      'apps/www/src/registry/components/editor/menu-close-focus.tsx',
      'apps/www/src/registry/components/editor/discussion.tsx',
      'apps/www/src/registry/components/editor/editor-static.tsx',
      'apps/www/src/registry/components/editor/export-toolbar-button.tsx',
      'apps/www/src/registry/blocks/html-export/page.tsx',
      'apps/www/src/registry/bases/base/tooltip.tsx',
      'apps/www/src/registry/bases/radix/tooltip.tsx',
      'apps/www/src/registry/bases/ui-sdk/dropdown-menu.tsx',
      'apps/www/src/registry/bases/ui-sdk/context-menu.tsx',
      'apps/www/src/registry/bases/ui-sdk/toolbar.tsx',
      'apps/www/src/registry/bases/ui-sdk/tooltip.tsx',
      'private-apps/agent/src/app/globals.css',
      'private-apps/agent/src/registry/lib/suggestion-review.ts',
      'private-apps/agent/src/registry/components/editor/discussion-suggestion-card.tsx',
      'private-apps/agent/src/registry/components/editor/suggestion.tsx',
      'private-apps/agent/src/registry/components/editor/suggestion-review-bar.tsx',
      'private-apps/agent/src/registry/components/editor/toolbar.tsx',
      'private-apps/agent/src/registry/components/editor/tooltip.tsx',
      'private-apps/space/apps/web/src/styles/globals.css',
      'private-apps/space/apps/web/src/components/ui/tooltip.tsx',
      'private-apps/space/apps/web/src/components/navbar/export-dialog.tsx',
      'private-apps/space/apps/web/src/registry/lib/suggestion-review.ts',
      'private-apps/space/apps/web/src/registry/components/editor/discussion.tsx',
      'private-apps/space/apps/web/src/registry/components/editor/discussion-suggestion-card.tsx',
      'private-apps/space/apps/web/src/registry/components/editor/suggestion.tsx',
      'private-apps/space/apps/web/src/registry/components/editor/suggestion-review-bar.tsx',
      'private-apps/space/apps/web/src/registry/components/editor/toolbar.tsx',
      'private-apps/space/apps/web/src/registry/components/editor/tooltip.tsx',
      'private-apps/paper/src/styles/globals.css',
      'private-apps/paper/src/components/ui/tooltip.tsx',
      'private-apps/paper/src/components/navbar/export-dialog.tsx',
      'private-apps/paper/src/registry/lib/suggestion-review.ts',
      'private-apps/paper/src/registry/components/editor/discussion.tsx',
      'private-apps/paper/src/registry/components/editor/discussion-suggestion-card.tsx',
      'private-apps/paper/src/registry/components/editor/mode-toolbar-button.tsx',
      'private-apps/paper/src/registry/components/editor/suggestion.tsx',
      'private-apps/paper/src/registry/components/editor/suggestion-review-bar.tsx',
      'private-apps/paper/src/registry/components/editor/toolbar.tsx',
      'private-apps/paper/src/registry/components/editor/tooltip.tsx'
    ),
  },
  {
    name: 'mobile-layout-invariants',
    cores: 1,
    private: false,
    land: true,
    run: 'pnpm check:mobile-layout-invariants',
    invariant:
      'Narrow phone viewports (360px/390px/411px) keep Paged sheets fitted without overflow, offline HTML export padding >= 24px, callout install commands clamped, InkDock bounded, demo toolbars wrapping/scrolling, Paper status-bar zoom aligned, @ui-sdk/core visualViewport coordinate-normalized, keyboard toolbars touch-isolated with single-line mobile menus, and Space row drawers non-editing on open.',
    fix: "Fix the reported mobile viewport overflow/clipping invariant and rerun pnpm check mobile-layout-invariants (or debug with pnpm check:mobile-layout-invariants --case='<id>')",
    affected: runsScript(
      'apps/www/scripts/mobile-layout-invariants.ts',
      'apps/www/scripts/mobile-layout-invariants/',
      'apps/www/src/components/code-block-command.tsx',
      'apps/www/src/components/demo-hosts/pagination-host.tsx',
      'apps/www/src/components/ui/alert.tsx',
      'apps/www/src/registry/components/editor/document-tabs.tsx',
      'apps/www/src/registry/components/editor/editor-static.tsx',
      'apps/www/src/registry/components/editor/floating-toolbar-buttons.tsx',
      'apps/www/src/registry/components/editor/floating-toolbar.tsx',
      'apps/www/src/registry/components/editor/font-color-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/ink-dock.tsx',
      'apps/www/src/registry/components/editor/page-chrome.tsx',
      'apps/www/src/registry/components/editor/turn-into-toolbar-button.tsx',
      'apps/www/src/registry/examples/markdown-streaming-demo.tsx',
      'apps/www/src/registry/examples/pagination-demo.tsx',
      'patches/@ui-sdk__core@0.1.0-beta.24.patch',
      'private-apps/agent/src/registry/components/editor/floating-toolbar-buttons.tsx',
      'private-apps/agent/src/registry/components/editor/floating-toolbar.tsx',
      'private-apps/agent/src/registry/components/editor/font-color-toolbar-button.tsx',
      'private-apps/agent/src/registry/components/editor/turn-into-toolbar-button.tsx',
      'private-apps/paper/src/components/editor/paper-paged-canvas.tsx',
      'private-apps/paper/src/components/editor/paper-pagination-content.tsx',
      'private-apps/paper/src/components/editor/plate-editor-zoom.ts',
      'private-apps/paper/src/components/editor/plate-editor.tsx',
      'private-apps/paper/src/components/status-bar/docs-status-bar.tsx',
      'private-apps/paper/src/registry/components/editor/floating-toolbar-buttons.tsx',
      'private-apps/paper/src/registry/components/editor/floating-toolbar.tsx',
      'private-apps/paper/src/registry/components/editor/font-color-toolbar-button.tsx',
      'private-apps/paper/src/registry/components/editor/page-chrome.tsx',
      'private-apps/paper/src/registry/components/editor/turn-into-toolbar-button.tsx',
      'private-apps/space/apps/web/src/components/row-peek/row-peek.tsx',
      'private-apps/space/apps/web/src/registry/components/editor/floating-toolbar-buttons.tsx',
      'private-apps/space/apps/web/src/registry/components/editor/floating-toolbar.tsx',
      'private-apps/space/apps/web/src/registry/components/editor/font-color-toolbar-button.tsx',
      'private-apps/space/apps/web/src/registry/components/editor/turn-into-toolbar-button.tsx'
    ),
  },
  {
    name: 'agent-workspace-invariants',
    cores: 1,
    reads: ['packages/platejs/dist'],
    holds: ['private-apps/agent'],
    private: false,
    land: false,
    light: true,
    run: 'pnpm check:agent-workspace-invariants',
    invariant:
      'Artifact workspace light chrome stays free of platejs/react, ArtifactHydrationState enforces monotonic server versions and dirty-doc preservation, createSerializedPersistQueue preserves FIFO ordering, and private-apps/agent enforces atomic sign-out reset, single session/guest-store boundaries, zero CustomEvent buses, 40px coarse touch tokens without alpha dilution or focus-ring kills, fail-closed /rooms/* WS auth, and single kernel.authorizeWorkspaceTurn() per structured MCP write.',
    fix: "Fix apps/www/src/registry/components/editor/{agent-artifact-workspace,agent-workspace-*,artifact-*}.ts(x) or private-apps/agent/src/{components,lib,server/sync}/**; debug with pnpm check:agent-workspace-invariants --case='<id>'",
    affected: runsScript(
      'apps/www/scripts/agent-workspace-invariants.ts',
      'apps/www/scripts/agent-workspace-invariants/',
      'apps/www/src/registry/components/editor/agent-artifact-workspace.tsx',
      'apps/www/src/registry/components/editor/agent-workspace-chat-pane.tsx',
      'apps/www/src/registry/components/editor/agent-workspace-shell.tsx',
      'apps/www/src/registry/components/editor/artifact-chrome-menus.tsx',
      'apps/www/src/registry/components/editor/artifact-chrome-tokens.ts',
      'apps/www/src/registry/components/editor/artifact-design.tsx',
      'apps/www/src/registry/components/editor/artifact-doc-pane.tsx',
      'apps/www/src/registry/components/editor/artifact-hydration.ts',
      'apps/www/src/registry/components/editor/artifact-modality-shell.tsx',
      'apps/www/src/registry/components/editor/artifact-sandbox.tsx',
      'apps/www/src/registry/components/editor/artifact-sheets.tsx',
      'apps/www/src/registry/components/editor/artifact-slides.tsx',
      'apps/www/src/registry/components/editor/artifact-status-pill.tsx',
      'apps/www/src/registry/components/editor/artifact-storage-cache.ts',
      'apps/www/src/registry/components/editor/artifact-ux.tsx',
      'apps/www/src/registry/components/editor/artifact-whiteboard.tsx',
      'apps/www/src/registry/components/editor/artifact-workspace-store.ts',
      'private-apps/agent/oxlint.config.ts',
      'private-apps/agent/tooling/oxlint-ui-guardrails.mjs',
      'private-apps/agent/src/'
    ),
  },
  {
    name: 'space-shell-invariants',
    cores: 1,
    holds: ['private-apps/space'],
    land: false,
    light: true,
    run: 'pnpm check:space-shell-invariants',
    invariant:
      'Space app shell keeps space.schema.json / SPACE_SCHEMA / SPACE_SCHEMA_FINGERPRINT synchronized, keeps the 7 deleted components/ui primitives absent, enforces combined (pointer: coarse), (max-width: 767.98px) 40px/44px touch tokens and unlayered iOS 16px anti-zoom, bans bespoke pointer-coarse sizing, semantic text alpha dilution, focus-ring kills, wireframe ring-input borders, <kbd> font-mono badges, raw <select> controls, and out-of-boundary guest-store imports, requires per-route titles on user routes, keeps Home grids on @container queries, and preserves editor-layout.ts as the sole editor column gutter owner.',
    fix: "Fix the reported Space shell invariant in private-apps/space/apps/web/src/ and rerun pnpm check space-shell-invariants (or debug with pnpm check:space-shell-invariants --case='<id>')",
    affected: runsScript(
      'apps/www/scripts/space-shell-invariants.ts',
      'private-apps/space/oxlint.config.ts',
      'private-apps/space/tooling/oxlint-ui-guardrails.mjs',
      'private-apps/space/apps/web/src/'
    ),
  },
  {
    name: 'editor-fsm-bfs',
    cores: 1,
    private: false,
    land: true,
    run: 'pnpm check:editor-fsm-bfs',
    light: true,
    invariant:
      'Speed 0 bounded BFS checks editor focus/overlay/IME/pointer-resize state machine invariants (FSM-NO-MULTI-OVERLAY, FSM-NO-STUCK-COMPOSITION, FSM-ESCAPE-RESTORES-FOCUS, FSM-RESIZE-PRESERVES-SELECTION, FSM-UNDO-NO-OVERLAY-REOPEN) plus live Plate kernel readOnly/viewing/propose/composing trace replay, calibrated 6/6 against injected real-bug mutants.',
    fix: 'Fix the failing state-machine transition or runtime view/authored/scope invariant and rerun pnpm check editor-fsm-bfs',
    affected: runsScript(
      'packages/platejs/scripts/editor-fsm-bfs.ts',
      'packages/test/src/laws/state-machine-bfs.ts',
      'packages/platejs/src/core/scope.ts',
      'packages/platejs/src/core/view-authored-state.ts',
      'packages/platejs/src/authored/view-state.ts'
    ),
  },
  {
    name: 'react-tla',
    cores: 1,
    private: false,
    land: true,
    run: 'node tooling/formal/run-react-tla.mjs',
    light: true,
    invariant:
      'Plate native React layer (packages/platejs/src/react/**) upholds F-01..F-07 across both workspace React 19.2.8 and isolated @0no-co/react-tla React 19.3.1: Activity hide->reveal reviveEditorView and StrictMode 0-leak cleanup, live readOnly/viewing useSyncExternalStore subscriptions, StrictMode SSR hydration and DOM adoption parity, flush-pushed ReactMarkPortals with 0 MutationObservers and SSR getServerSnapshot safety, inline usePluginState selector Object.is stability, onSyncHoles notification with 5 pin classes and park/hydrate hysteresis, and useLiveNodePath SSR getServerSnapshot parity, backed by everystate TLA+ replayStoreTrace.',
    fix: 'Fix the failing invariant under packages/platejs/src/react/ or packages/platejs/src/core/scope.ts; debug with node tooling/formal/run-react-tla.mjs (--calibrate / --upstream / --react 19.2.8|19.3.1)',
    affected: runsScript(
      'tooling/formal/plate-react-trace-suite.tsx',
      'tooling/formal/',
      'tooling/scripts/check-steps.mjs',
      'packages/platejs/src/react/'
    ),
  },
  {
    name: 'pricing-launch-invariants',
    cores: 1,
    land: true,
    light: true,
    run: 'bun --cwd apps/www scripts/pricing-launch-invariants.ts',
    invariant:
      'Account seat, profile action, and primary CTA resolvers uphold exhaustive single-owner mutual-exclusion invariants across all plan/GitHub/invite/checkout states, BusinessInvoicePoSection stays purely controlled on runtime PLATE_API_URL with exact api/ validation and attribution parity, pricing terms strip keeps /pricing.md and beta links popover-only, CN catalog titles/descriptions stay 100% localized, and PRICING_CHECKOUT_FLAGS match api/wrangler.jsonc CHECKOUT_DISABLED.',
    fix: "Fix the reported pricing/account state-owner, CN parity, or api/ contract drift and rerun pnpm check pricing-launch-invariants (or debug with bun --cwd apps/www scripts/pricing-launch-invariants.ts --case='<id>')",
    affected: runsScript(
      'apps/www/scripts/pricing-launch-invariants.ts',
      'apps/www/src/app/(app)/account/',
      'apps/www/src/app/(app)/pricing/',
      'apps/www/src/app/(app)/pricing.md/',
      'apps/www/src/app/cn/account/',
      'apps/www/src/app/cn/pricing/',
      'apps/www/src/lib/pricing.ts',
      'apps/www/src/lib/account-session',
      'api/src/domain/billing.ts',
      'api/src/domain/invoice-request.ts',
      'api/wrangler.jsonc'
    ),
  },
  {
    name: 'prompt-input-invariants',
    cores: 1,
    land: true,
    light: true,
    run: 'bun --preload ./config/plite-source-aliases.ts apps/www/scripts/prompt-input-invariants.ts',
    invariant:
      'Prompt input keeps single owners for wire/turn-metadata codecs (platejs/ai/prompt), PromptQueueRail (prompt-queue.tsx), usePromptComposer (use-prompt-composer.ts), and paste folding (classifyPromptPaste), forbids DOM aria-controls/menuitem/rawPaste/beforeinput scraping and chat-scroll leaks in prompt-editor, enforces <=500 LOC per prod file and template mirror parity across private-apps/{agent,paper,space}, and verifies headless PromptEditorPlugin + reducePromptQueue invariants calibrated 6/6 against mutants.',
    fix: "Fix the reported prompt-input architecture, LOC, mirror-parity, or runtime invariant and rerun pnpm check prompt-input-invariants (or debug with pnpm check:prompt-input-invariants --case='<id>')",
    affected: runsScript(
      'apps/www/scripts/prompt-input-invariants.ts',
      'packages/platejs/src/features/prompt-editor/',
      'packages/platejs/src/ai/prompt/',
      'apps/www/src/registry/components/editor/prompt-',
      'apps/www/src/registry/components/editor/use-prompt-',
      'apps/www/src/registry/components/editor/chat-scroll-pin.ts',
      'apps/www/src/registry/components/editor/agent-starter.tsx',
      'apps/www/src/registry/blocks/editor-prompt/',
      'apps/www/src/registry/registry-editor.ts',
      'private-apps/agent/src/registry/components/editor/',
      'private-apps/paper/src/registry/components/editor/',
      'private-apps/space/apps/web/src/registry/components/editor/'
    ),
  },
  {
    name: 'book-studio-invariants',
    cores: 1,
    private: false,
    land: false,
    invariant:
      'Live Book Studio consumes LayoutIntrospector as its single page-to-block authority, bounds page cloning and pointer hit-testing to O(blocks-on-page) without MutationObserver or full-book DOM scans, and enforces mutually exclusive turn/cover stage transitions with confined closed-cover shadows.',
    fix: 'Fix the reported Book Studio stage, slice, work-count, or single-authority invariant and rerun pnpm check book-studio-invariants',
    affected: runsScript(
      'apps/www/scripts/book-studio-invariants.ts',
      'apps/www/src/registry/components/editor/book-studio.tsx',
      'apps/www/src/registry/components/editor/book-studio-model.ts',
      'apps/www/src/registry/components/editor/book-studio-mirror.tsx',
      'apps/www/src/registry/components/editor/book-studio.spec.ts',
      'apps/www/src/registry/examples/book-demo.tsx',
      'packages/platejs/src/pagination/'
    ),
  },
].map(invariantStep);
