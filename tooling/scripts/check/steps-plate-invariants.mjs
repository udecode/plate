import { invariantStep, runsScript } from './affected.mjs';

export const steps = [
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
    name: 'markdown-round-trip',
    optIn: '--audit',
    cores: 4,
    run: 'pnpm check:markdown-round-trip && bun test ./packages/platejs/scripts/markdown-round-trip-previews.spec.ts',
    light: true,
    invariant:
      'Accepted Markdown round-trips losslessly across line endings/front matter and incremental stream() chunkings match fresh parses.',
    fix: "Fix packages/platejs/src/markdown/; debug with pnpm check:markdown-round-trip --case='<id>' and shrink baseline with --lower",
    affected: runsScript(
      'packages/platejs/scripts/markdown-round-trip.ts',
      'packages/platejs/scripts/markdown-round-trip',
      'packages/plitejs/scripts/check-harness',
      'tooling/scripts/finding-baseline.mjs'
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
      'packages/plitejs/scripts/check-harness',
      'tooling/scripts/finding-baseline.mjs'
    ),
  },
  {
    name: 'comments-invariants',
    cores: 1,
    invariant:
      'Comment views stay confined, anchors survive remote upserts and undo/redo without teleporting, async mutations stay monotonic, and orphans clean up.',
    fix: "Fix packages/platejs/src/features/comments/; debug with pnpm check:comments-invariants --case='<id>'",
    affected: runsScript(
      'packages/platejs/scripts/comments-invariants.ts',
      'packages/platejs/src/features/comments/',
      'packages/platejs/src/internal/comments/comment-anchor.internal.ts',
      'packages/plitejs/scripts/check-harness',
      'tooling/scripts/finding-baseline.mjs'
    ),
  },
  {
    name: 'conversion-invariants',
    cores: 1,
    invariant:
      'HTML, Markdown, DOCX, Static HTML, Plain Text, and Table TSV boundaries validate options upfront, order diagnostics cleanly, isolate views, enforce URL/CSS safety, and round-trip losslessly.',
    fix: "Fix owning codec under packages/platejs/src/{lib/plugins/html,html,markdown,docx,internal/plugin}/; debug with pnpm check:conversion-invariants --case='<id>'",
    affected: runsScript(
      'packages/platejs/scripts/conversion-invariants.ts',
      'packages/platejs/src/internal/plugin/conversionLaws.ts',
      'packages/platejs/src/internal/plugin/pluginFormatOperation.ts',
      'packages/platejs/src/internal/utils/urlPolicy.ts',
      'packages/platejs/src/lib/plugins/html/',
      'packages/platejs/src/html/server/',
      'packages/platejs/src/markdown/lib/',
      'packages/platejs/src/docx/',
      'packages/platejs/src/plain-text.ts',
      'packages/plitejs/scripts/check-harness',
      'tooling/scripts/finding-baseline.mjs'
    ),
  },
  {
    name: 'upload-invariants',
    cores: 1,
    invariant:
      'Upload MIME routing, locked/deleted draft refusal, retry URL reuse, async teardown hygiene, and suggest-grant sync convergence hold.',
    fix: "Fix packages/platejs/src/{features,react/features}/upload/; debug with pnpm check:upload-invariants --case='<id>'",
    affected: runsScript(
      'packages/platejs/scripts/upload-invariants.ts',
      'packages/platejs/src/features/upload/',
      'packages/platejs/src/react/features/upload/',
      'packages/plitejs/src/authored/facts/grant.ts',
      'packages/plitejs/src/authored/facts/writes.ts',
      'packages/plitejs/scripts/check-harness',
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
      'packages/platejs/src/react/features/field/'
    ),
  },
  {
    name: 'find-invariants',
    cores: 1,
    invariant:
      'Incremental Find matches full scans with stable IDs, respects Unicode/regex rules, confines replace() against locks/voids/read-only views, rolls back cleanly, and converges under sync grants.',
    fix: "Fix packages/platejs/src/features/find/; debug with pnpm check:find-invariants --case='<id>'",
    affected: runsScript(
      'packages/platejs/scripts/find-invariants.ts',
      'packages/platejs/src/features/find/',
      'packages/plitejs/src/internal/text-run.ts',
      'packages/plitejs/src/interfaces/node.ts',
      'packages/plitejs/scripts/check-harness',
      'tooling/scripts/finding-baseline.mjs'
    ),
  },
  {
    name: 'persistence-invariants',
    cores: 1,
    invariant:
      'Persisted JSON round-trips meta/roots/records/selections losslessly, migrateDocument is idempotent, corrupt or mixed authored inputs fail closed, and migrateV54 upgrades cleanly.',
    fix: "Fix packages/platejs/src/migrations/ or packages/plitejs/src/core/{persisted-document,value-codec,document-fit}.ts; debug with pnpm check:persistence-invariants --case='<id>'",
    affected: runsScript(
      'packages/platejs/scripts/persistence-invariants.ts',
      'packages/platejs/src/migrations/',
      'packages/plitejs/src/core/persisted-document.ts',
      'packages/plitejs/src/core/value-codec.ts',
      'packages/plitejs/src/core/document-fit.ts',
      'packages/plitejs/src/core/document-shape.ts',
      'packages/plitejs/src/core/json-fingerprint.ts',
      'packages/plitejs/scripts/check-harness',
      'tooling/scripts/finding-baseline.mjs'
    ),
  },
  {
    name: 'agent-invariants',
    cores: 1,
    invariant:
      'EditorAgent enforces canary-free zero-oracle visibility filtering across hidden blocks/roots/comments, commitBranch confinement, fresh sync-turn lenses, schema-runtime strictness, and WebMCP suggest/comment ceilings.',
    fix: "Fix packages/platejs/src/ai/; debug with pnpm check:agent-invariants --case='<id>'",
    affected: runsScript(
      'packages/platejs/scripts/agent-invariants.ts',
      'packages/platejs/src/ai/'
    ),
  },
  {
    name: 'board-keyboard-invariants',
    cores: 1,
    invariant:
      'Board shortcut decoding, single-Window composedPath routing, Shadow DOM/modal clipboard bridge lifecycle and capability gates, immediate key recovery, and held-nudge/mode state machines hold with zero leaks.',
    fix: "Fix packages/platejs/src/react/features/board/board{Window,Clipboard,Keys,View,Pictures}.internal.ts; debug with pnpm check:board-keyboard-invariants --case='<id>' or --seed=<n>",
    affected: runsScript(
      'packages/platejs/scripts/board-keyboard-invariants.ts',
      'packages/platejs/src/react/features/board/boardWindow.internal.ts',
      'packages/platejs/src/react/features/board/boardClipboard.internal.ts',
      'packages/platejs/src/react/features/board/boardKeys.internal.ts',
      'packages/platejs/src/react/features/board/boardPictures.internal.ts',
      'packages/platejs/src/react/features/board/boardResize.internal.ts',
      'packages/platejs/src/react/features/board/boardPicking.internal.ts',
      'packages/platejs/src/react/features/board/boardConnect.internal.ts',
      'packages/platejs/src/react/features/board/boardVoice.internal.ts',
      'packages/platejs/src/react/features/board/boardView.internal.ts'
    ),
  },
  {
    name: 'ink-invariants',
    cores: 1,
    invariant:
      'Ink anchoring stays deterministic and fails closed on edited marks, pure-JS SVG escapes safely, record GC/confinement hold, and sync/undo restore cleanly.',
    fix: 'Fix packages/platejs/src/features/ink/, editorAgent.ts, or record-policy.ts and rerun pnpm check ink-invariants',
    affected: runsScript(
      'packages/platejs/scripts/ink-invariants.ts',
      'packages/platejs/src/features/ink/',
      'packages/platejs/src/react/features/ink/',
      'packages/platejs/src/ai/lib/editorAgent.ts',
      'packages/platejs/src/ai/lib/editorAgentInk.internal.ts',
      'packages/platejs/src/ai/lib/inkRuntime.internal.ts',
      'packages/plitejs/src/core/record-policy.ts'
    ),
  },
  {
    name: 'link-invariants',
    cores: 1,
    invariant:
      'Navigation URL floor, autolink/Markdown input rules, atomic per-block link upsert, ref: codecs, and reference drift/extraction hold safely.',
    fix: "Fix urlPolicy.ts or packages/platejs/src/features/{link,reference}/; debug with pnpm check:link-invariants --case='<id>' or --seed=<n>",
    affected: runsScript(
      'packages/platejs/scripts/link-invariants.ts',
      'packages/platejs/src/internal/utils/urlPolicy.ts',
      'packages/platejs/src/features/link/',
      'packages/platejs/src/features/reference/'
    ),
  },
  {
    name: 'events-handlers-invariants',
    cores: 1,
    invariant:
      'KeyDown cancellation algebra, read-only/preview shortcut guards, OverridePlugin void/lock preservation, AffinityPlugin caret progress, and BlockPlaceholderPlugin scoping hold.',
    fix: "Fix event/override/affinity/placeholder modules in packages/platejs/src/; debug with pnpm check:events-handlers-invariants --case='<id>'",
    affected: runsScript(
      'packages/platejs/scripts/events-handlers-invariants.ts',
      'packages/platejs/src/internal/plugin/OverridePlugin.ts',
      'packages/platejs/src/internal/plugin/compilePlateShortcuts.ts',
      'packages/platejs/src/internal/plugin/domHandlers.ts',
      'packages/platejs/src/lib/plugins/affinity/',
      'packages/platejs/src/react/components/EditorContentView.internal.tsx',
      'packages/platejs/src/react/plugin/DOMHandlers.ts',
      'packages/platejs/src/react/utils/BlockPlaceholderPlugin.tsx',
      'packages/platejs/src/react/utils/dispatchPlateShortcut.internal.ts',
      'packages/platejs/src/react/utils/pipeHandler.internal.ts',
      'packages/plitejs/src/react/editable/keyboard-input-strategy.ts',
      'packages/plitejs/scripts/check-harness',
      'tooling/scripts/finding-baseline.mjs'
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
      'packages/platejs/src/react/components/EditorContentView.internal.tsx',
      'packages/platejs/src/react/components/EditorProvider.tsx',
      'packages/platejs/src/react/components/Plate.tsx',
      'packages/platejs/src/react/components/PlateContainer.tsx',
      'packages/platejs/src/react/components/PlateContent.tsx',
      'packages/platejs/src/react/components/PlateController.tsx',
      'packages/platejs/src/react/components/PlateRoot.internal.tsx',
      'packages/platejs/src/react/internal/plate-context.tsx',
      'packages/platejs/src/react/stores/',
      'packages/plitejs/scripts/check-harness',
      'tooling/scripts/finding-baseline.mjs'
    ),
  },
  {
    name: 'plugin-invariants',
    cores: 1,
    invariant:
      'Plugin builders reject unknown keys and return frozen descriptors, DAG resolution and live compartment swaps stay sound, plugin-injection editOnly/text-matcher/domSpec/host-attr contracts fail closed, and core lifecycle/ID/state-field boundaries fail closed.',
    fix: "Fix plugin/lifecycle/injection modules in packages/{platejs,plitejs}/src/; debug with pnpm check:plugin-invariants --case='<id>'",
    affected: runsScript(
      'packages/platejs/scripts/plugin-invariants.ts',
      'packages/platejs/src/lib/plugin/',
      'packages/platejs/src/react/plugin/',
      'packages/platejs/src/react/editor/',
      'packages/platejs/src/internal/mergePlateRenderedAttributes.ts',
      'packages/platejs/src/internal/plugin/domSpec.internal.ts',
      'packages/platejs/src/internal/plugin/isEditOnlyDisabled.ts',
      'packages/platejs/src/internal/plugin/pluginInjectNodeProps.ts',
      'packages/platejs/src/internal/plugin/resolvePlugin.ts',
      'packages/platejs/src/internal/plugin/resolvePluginGraph.ts',
      'packages/platejs/src/internal/plugin/compilePlateModel.ts',
      'packages/platejs/src/internal/plugin/createPlateModelPublication.ts',
      'packages/platejs/src/internal/plugin/createPlateRuntimePlugins.ts',
      'packages/platejs/src/internal/utils/mergePlugins.ts',
      'packages/platejs/src/lib/editor/withPlite.ts',
      'packages/platejs/src/react/utils/pipeRenderLeaf.internal.tsx',
      'packages/platejs/src/react/utils/pipeRenderText.internal.tsx',
      'packages/platejs/src/react/utils/pluginRenderLeaf.internal.tsx',
      'packages/platejs/src/react/utils/resolveDomSpec.internal.ts',
      'packages/platejs/src/static/pluginRenderMarkStatic.internal.tsx',
      'packages/platejs/src/static/utils/domSpecReact.internal.tsx',
      'packages/plitejs/src/core/plugin-definition.ts',
      'packages/plitejs/src/core/plugin.ts',
      'packages/plitejs/src/core/plugin-registry.ts',
      'packages/plitejs/src/core/commit.ts',
      'packages/plitejs/src/core/element-id.ts',
      'packages/plitejs/src/core/reserved-element-id.ts',
      'packages/plitejs/src/core/state-field.ts',
      'packages/plitejs/src/utils/node-keys.ts',
      'packages/plitejs/scripts/check-harness',
      'tooling/scripts/finding-baseline.mjs'
    ),
  },
  {
    name: 'root-lock-invariants',
    cores: 1,
    invariant:
      'Ancestor readOnly and BaseLockPlugin refuse writes locally and on SyncServer, unsafe root keys fail closed, and projected views isolate lock/unique/wrap caches.',
    fix: "Fix lock/root modules in packages/{platejs,plitejs}/src/; debug with pnpm check:root-lock-invariants --case='<id>'",
    affected: runsScript(
      'packages/platejs/scripts/root-lock-invariants.ts',
      'packages/platejs/src/features/lock/',
      'packages/platejs/src/features/callout/',
      'packages/platejs/src/features/details/',
      'packages/platejs/src/features/footnote/',
      'packages/plitejs/src/core/non-writable.ts',
      'packages/plitejs/src/core/element-owned-root-index.ts',
      'packages/plitejs/src/core/unique-values.ts',
      'packages/plitejs/src/editor/element-read-only.ts',
      'packages/plitejs/src/internal/root-location.ts',
      'packages/plitejs/src/sync/server/server.ts'
    ),
  },
  {
    name: 'styles-invariants',
    cores: 1,
    invariant:
      'Lexer-backed CSS safety, BaseKbdPlugin input-rule veto, BaseFormattingPlugin write confinement, FormatPainterPlugin lifecycle, and DOCX style round-trips hold.',
    fix: "Fix style/CSS/format-painter modules in packages/platejs/src/; debug with pnpm check:styles-invariants --case='<id>' or --seed=<n>",
    affected: runsScript(
      'packages/platejs/scripts/styles-invariants.ts',
      'packages/platejs/src/features/basic-styles/',
      'packages/platejs/src/features/basic-nodes/lib/BaseMarkPlugins.ts',
      'packages/platejs/src/react/features/format-painter/',
      'packages/platejs/src/lib/plugins/html/cssLexer.internal.ts',
      'packages/platejs/src/lib/plugins/html/cssSafety.internal.ts',
      'packages/platejs/src/lib/plugins/html/htmlSafety.ts',
      'packages/platejs/src/lib/plugins/html/htmlRules.internal.ts',
      'packages/platejs/src/lib/plugins/html/htmlSerialize.internal.ts',
      'packages/platejs/src/lib/plugins/html/htmlStyleInline.internal.ts',
      'packages/platejs/src/lib/plugins/html/htmlStyleInlineCore.internal.ts',
      'packages/platejs/src/markdown/lib/internal/markdownAttributes.ts',
      'packages/platejs/src/markdown/lib/internal/markdownMappings.ts',
      'packages/platejs/src/markdown/lib/serializer/convertPhrasingSerialize.ts',
      'packages/platejs/src/migrations/migratePlateV54Urls.internal.ts',
      'packages/platejs/src/internal/plugin/pluginInjectNodeProps.ts'
    ),
  },
  {
    name: 'list-invariants',
    cores: 1,
    invariant:
      'Live, DOM, and detached list markers agree across ancestor edits, compound invalidation stays O(affected), preset/codec/indent-lock laws hold, and registry/template list UI stays aligned without cut exports.',
    fix: "Fix list/indent modules in packages/platejs/src/ or list UI under apps/www and private-apps; debug with pnpm check:list-invariants --case='<id>' or --seed=<n>",
    affected: runsScript(
      'packages/platejs/scripts/list-invariants.ts',
      'packages/platejs/src/features/list/',
      'packages/platejs/src/features/indent/',
      'packages/platejs/src/internal/plugin/indentShift.ts',
      'packages/platejs/src/react/features/list/',
      'packages/platejs/src/docx/export/lib/',
      'packages/platejs/src/docx/internal/readDocxNumbering.ts',
      'apps/www/src/registry/components/editor/block-list.tsx',
      'apps/www/src/registry/components/editor/block-list-static.tsx',
      'apps/www/src/registry/components/editor/list-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/indent-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/block-menu.tsx',
      'apps/www/src/registry/components/editor/procedure-runner.tsx',
      'private-apps/space/src/registry/components/editor/block-list.tsx',
      'private-apps/space/src/registry/components/editor/block-list-static.tsx',
      'private-apps/space/src/registry/components/editor/block-menu.tsx',
      'private-apps/space/apps/web/src/registry/components/editor/block-list.tsx',
      'private-apps/space/apps/web/src/registry/components/editor/block-list-static.tsx',
      'private-apps/space/apps/web/src/registry/components/editor/block-menu.tsx',
      'private-apps/paper/src/registry/components/editor/block-list.tsx',
      'private-apps/paper/src/registry/components/editor/block-list-static.tsx',
      'private-apps/paper/src/registry/components/editor/block-menu.tsx',
      'private-apps/agent/src/registry/components/editor/block-list.tsx'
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
      'packages/platejs/src/internal/plugin/containerBlocks.ts',
      'packages/platejs/src/features/callout/lib/BaseCalloutPlugin.ts',
      'packages/platejs/src/features/details/lib/BaseDetailsPlugin.ts',
      'private-apps/space/src/registry/components/editor/callout.tsx',
      'private-apps/space/src/registry/components/editor/callout-static.tsx',
      'private-apps/space/src/registry/components/editor/details.tsx',
      'private-apps/space/src/registry/components/editor/details-static.tsx',
      'private-apps/space/src/registry/components/editor/dnd.tsx',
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
          file.startsWith('packages/platejs/src/react/features/database/') ||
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
      'private-apps/space/src/styles/globals.css',
      'private-apps/space/src/components/ui/tooltip.tsx',
      'private-apps/space/src/components/navbar/export-dialog.tsx',
      'private-apps/space/src/registry/components/editor/discussion.tsx',
      'private-apps/space/src/registry/components/editor/toolbar.tsx',
      'private-apps/space/src/registry/components/editor/tooltip.tsx',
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
      'Narrow phone viewports (390px/411px) keep Paged sheets fitted without overflow, offline HTML export padding >= 24px, callout install commands clamped, InkDock bounded, demo toolbars wrapping/scrolling, and Paper status-bar page tracking aligned to fitted DOM zoom.',
    fix: "Fix the reported mobile viewport overflow/clipping invariant and rerun pnpm check mobile-layout-invariants (or debug with pnpm check:mobile-layout-invariants --case='<id>')",
    affected: runsScript(
      'apps/www/scripts/mobile-layout-invariants.ts',
      'apps/www/src/components/code-block-command.tsx',
      'apps/www/src/components/demo-hosts/pagination-host.tsx',
      'apps/www/src/components/ui/alert.tsx',
      'apps/www/src/registry/components/editor/document-tabs.tsx',
      'apps/www/src/registry/components/editor/editor-static.tsx',
      'apps/www/src/registry/components/editor/ink-dock.tsx',
      'apps/www/src/registry/components/editor/page-chrome.tsx',
      'apps/www/src/registry/examples/markdown-streaming-demo.tsx',
      'apps/www/src/registry/examples/pagination-demo.tsx',
      'private-apps/paper/src/components/editor/paper-paged-canvas.tsx',
      'private-apps/paper/src/components/editor/paper-pagination-content.tsx',
      'private-apps/paper/src/components/editor/plate-editor-zoom.ts',
      'private-apps/paper/src/components/editor/plate-editor.tsx',
      'private-apps/paper/src/components/status-bar/docs-status-bar.tsx',
      'private-apps/paper/src/components/templates/template-editor.tsx',
      'private-apps/paper/src/registry/components/editor/page-chrome.tsx'
    ),
  },
  {
    name: 'agent-workspace-invariants',
    cores: 1,
    private: false,
    land: false,
    run: 'pnpm check:agent-workspace-invariants',
    invariant:
      'Artifact workspace light chrome entries stay transitively free of platejs/react and platejs/sync/react, ArtifactHydrationState enforces monotonic server-confirmed versions and dirty-doc preservation across fuzz sequences, and createSerializedPersistQueue preserves FIFO ordering across errors.',
    fix: "Fix apps/www/src/registry/components/editor/{agent-artifact-workspace,agent-workspace-*,artifact-*}.ts(x); debug with pnpm check:agent-workspace-invariants --case='<id>'",
    affected: runsScript(
      'apps/www/scripts/agent-workspace-invariants.ts',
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
      'apps/www/src/registry/components/editor/artifact-workspace-store.ts'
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
      'packages/plitejs/src/pagination/introspector.internal.ts'
    ),
  },
].map(invariantStep);
