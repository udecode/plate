import { invariantStep, runsScript } from './affected.mjs';

export const plateCoreInvariantSteps = [
  {
    name: 'combobox-invariants',
    cores: 1,
    lane: 'packages',
    landInvariant: true,
    light: true,
    invariant:
      'Combobox matcher oracle, typed-text extraction, ReactInputPort settlement, unconditional inputRuleVeto and LockPolicyPort enforcement, multi-view/nested-editor focus isolation, zero-extra-render mount, and idle zero-read ARIA hold across all triggers.',
    fix: "Fix packages/platejs/src/{features/combobox/react/,core/typed-text.internal.ts,dom/mount-port.ts} or apps/www/src/registry/components/editor/inline-combobox.tsx; debug with pnpm check:combobox-invariants --case='<id>' or --seed=<n>",
    affected: runsScript(
      'packages/platejs/scripts/combobox-invariants.ts',
      'packages/platejs/src/features/combobox/react/',
      'packages/platejs/src/lib/typed-text.ts',
      'packages/platejs/src/core/queries/editor.ts',
      'packages/platejs/src/dom/mount-port.ts',
      'packages/platejs/src/dom/input-host.ts',
      'apps/www/src/registry/components/editor/inline-combobox.tsx',
      'apps/www/src/registry/components/editor/inline-combobox-menu.ts',
      'apps/www/src/registry/components/editor/overlay-host.tsx',
      'apps/www/src/registry/hooks/use-floating-rect.ts'
    ),
  },
  {
    name: 'menu-ranking-invariants',
    cores: 1,
    lane: 'www',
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
    lane: 'packages',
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
    lane: 'packages',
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
    lane: 'packages',
    landInvariant: true,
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
    lane: 'packages',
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
    lane: 'packages',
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
    lane: 'packages',
    invariant:
      'Field cycle graphs, Kleene condition folding, name conflict detection, untrusted JSON server boundaries, fillRole admission, and HTML/Markdown codecs stay sound.',
    fix: "Fix packages/platejs/src/features/field/; debug with pnpm check:field-invariants --case='<id>' or --seed=<n>",
    affected: runsScript(
      'packages/platejs/scripts/field-invariants.ts',
      'packages/platejs/src/features/field/',
      'packages/platejs/src/features/field/react/'
    ),
  },
  {
    name: 'persistence-invariants',
    cores: 1,
    lane: 'packages',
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
    lane: 'packages',
    invariant:
      'Board shortcut decoding, single-Window composedPath routing, Shadow DOM/modal clipboard bridge lifecycle and capability gates, immediate key recovery, and held-nudge/mode state machines hold with zero leaks.',
    fix: "Fix packages/platejs/src/board/react/; debug with pnpm check:board-keyboard-invariants --case='<id>' or --seed=<n>",
    affected: runsScript(
      'packages/platejs/scripts/board-keyboard-invariants.ts',
      'packages/platejs/src/board/react/'
    ),
  },
  {
    name: 'native-invariants',
    cores: 1,
    lane: 'packages',
    landInvariant: true,
    light: true,
    invariant:
      'Native DOM layer (packages/platejs/src/dom/**) upholds layered runtime style ownership, single-authority focus/target classification (including closed Shadow DOM and nested controls), explicit ImePhase lease transitions and leaf-delete pin survival, WeakMap-backed virtual-hide suppression with zero DOM expandos, pre-reconcile decorator commit barriers, and static single-authority AST guards.',
    fix: "Fix packages/platejs/src/dom/ or remove banned duplicate focus/style/expando helpers; debug with pnpm check:native-invariants --case='<id>' or --seed=<n>",
    affected: runsScript(
      'packages/platejs/scripts/native-invariants.ts',
      'packages/platejs/src/dom/',
      'packages/platejs/src/react/dom-state.ts',
      'packages/platejs/src/react/events.ts',
      'packages/platejs/src/react/focus.ts',
      'packages/platejs/src/react/plate-view.tsx',
      'packages/platejs/src/react/shortcuts.ts',
      'packages/platejs/src/features/dnd/dnd-pointer.ts',
      'packages/platejs/src/features/dnd/react/node-selection.ts',
      'packages/platejs/src/features/footnote/react/index.ts',
      'packages/platejs/src/pagination/react/'
    ),
  },
  {
    name: 'geometry-invariants',
    cores: 1,
    lane: 'packages',
    landInvariant: true,
    light: true,
    invariant:
      'ViewportRect cutting, clip-chain walking (containing blocks, CSS scale, Shadow DOM flat-tree), single-frame GeometryFrameReadCache batching, cross-realm pooled ResizeObserver/ShadowRoot/selection observers, and single-authority geometry ownership across packages/platejs/src/dom/geometry.ts hold without duplicate walkers or bare global listeners.',
    fix: "Fix packages/platejs/src/dom/geometry.ts or remove duplicated geometry helpers; debug with pnpm check:geometry-invariants --case='<id>' or --seed=<n>",
    affected: runsScript(
      'packages/platejs/scripts/geometry-invariants.ts',
      'packages/platejs/src/dom/clip-rect.ts',
      'packages/platejs/src/dom/geometry.ts',
      'packages/platejs/src/react/plate-view-shared.ts',
      'packages/platejs/src/react/',
      'packages/platejs/src/subpaths/anchors/react/',
      'packages/platejs/src/features/dnd/react/',
      'packages/platejs/src/sync/react/index.ts',
      'packages/platejs/src/ai/react/useEditorAI.ts',
      'packages/platejs/src/pagination/react/',
      'packages/platejs/src/ink/react/inkScrollClip.internal.ts'
    ),
  },
  {
    name: 'link-invariants',
    cores: 1,
    lane: 'packages',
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
    lane: 'packages',
    landInvariant: true,
    invariant:
      'List level validation/scoping, kind-safe listLevels, cached list-family indent lookups, host-owned ListNumberWriter DOM sync, direct-child checkbox alignment, and template mirror parity hold.',
    fix: "Fix list engine or copied UI files and rerun pnpm check:list-invariants --case='<id>'",
    affected: runsScript(
      'packages/platejs/scripts/list-invariants.ts',
      'packages/platejs/src/subpaths/root/plugins.ts',
      'packages/platejs/src/react/index.ts',
      'packages/platejs/src/features/list/',
      'apps/www/src/registry/components/editor/block-list.tsx',
      'apps/www/src/registry/components/editor/block-list-static.tsx',
      'apps/www/src/registry/components/editor/indent-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/list.tsx',
      'apps/www/src/registry/components/editor/list-static.tsx',
      'apps/www/src/registry/components/editor/list-presets.tsx',
      'apps/www/src/registry/components/editor/list-marker-context-menu.tsx',
      'apps/www/src/registry/components/editor/list-toolbar-button.tsx',
      'apps/www/tests/browser/l2-lists-indent-styles.spec.ts',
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
    lane: 'packages',
    landInvariant: true,
    light: true,
    invariant:
      'Plate React providers and PlateView hosts preserve DOM editable identity across readOnly/pane changes, skip context updates for explicit-editor hooks, install default NavigationFeedbackPlugin with opt-out flags, multiplex useEditorKit commits through subscribeReactCommits, preserve stable historySnapshot pending/equality semantics across bare/linear/sync editors, render cleanly on SSR without useLayoutEffect warnings, isolate Shadow DOM / Radix shortcut overlays, and uphold headless EditorRoot named-root identity, bare-host decoration attributes/refresh, chained inject refs with editOnly gating, and portaled widget dragover/drop/dragleave delivery.',
    fix: "Fix Plate React provider/controller/selector or historySnapshot owners under packages/platejs/src/{react,history,core/queries/editor.ts}; debug with pnpm check:plate-react-stores-invariants --case='<id>'",
    affected: runsScript(
      'packages/platejs/scripts/plate-react-stores-invariants.tsx',
      'packages/platejs/src/react/',
      'packages/platejs/src/history/history-plugin.ts',
      'packages/platejs/src/history/effects.ts',
      'packages/platejs/src/history/snapshot.ts',
      'packages/platejs/src/core/queries/editor.ts',
      'tooling/scripts/check-harness.ts',
      'tooling/scripts/finding-baseline.mjs'
    ),
  },
  {
    name: 'editor-fsm-bfs',
    cores: 1,
    lane: 'packages',
    private: false,
    landInvariant: true,
    run: 'pnpm check:editor-fsm-bfs',
    light: true,
    invariant:
      'Speed 0 bounded BFS checks editor focus/overlay/IME/pointer-resize state machine invariants (FSM-NO-MULTI-OVERLAY, FSM-NO-STUCK-COMPOSITION, FSM-ESCAPE-RESTORES-FOCUS, FSM-RESIZE-PRESERVES-SELECTION, FSM-UNDO-NO-OVERLAY-REOPEN) plus live Plate kernel readOnly/viewing/propose/composing trace replay, calibrated 6/6 against injected real-bug mutants.',
    fix: 'Fix the failing state-machine transition or runtime view/authored/scope invariant and rerun pnpm check editor-fsm-bfs',
    affected: runsScript(
      'tooling/e2e/laws/editor-fsm-bfs.ts',
      'tooling/e2e/laws/state-machine-bfs.ts',
      'packages/platejs/src/core/scope.ts',
      'packages/platejs/src/core/view-authored-state.ts',
      'packages/platejs/src/authored/view-state.ts'
    ),
  },
  {
    name: 'pagination-solver-invariants',
    cores: 1,
    lane: 'packages',
    private: false,
    landInvariant: true,
    run: 'pnpm check:pagination-solver-invariants',
    light: true,
    invariant:
      'The headless page solver (packages/platejs/src/pagination/compose.ts) upholds PAG-INV-1..PAG-INV-9: every line, row and note is placed once, in order and inside its page; two lines stay together at a page end and start; table rows and repeated heads; headings stay with the text after them; page breaks, sections and left/right rooms; an edit gives the same pages as a cold run over every document of up to 3 blocks and over 9,000 random edits; the cost of an edit and of a long note is bounded; DOCX keeps page breaks and whole rows; paper sizes, sections and page numbers. Seven calibrations prove that each checker sees a fault.',
    fix: 'Fix the named law in packages/platejs/src/pagination/ and rerun pnpm check pagination-solver-invariants',
    affected: runsScript(
      'packages/platejs/scripts/pagination-solver-invariants.ts',
      'packages/platejs/src/page-chrome/',
      'packages/platejs/src/pagination/'
    ),
  },
  {
    name: 'react-tla',
    cores: 1,
    lane: 'packages',
    private: false,
    landInvariant: true,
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
].map(invariantStep);
