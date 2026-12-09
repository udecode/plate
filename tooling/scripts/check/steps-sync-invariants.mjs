import { invariantStep, runsScript } from './affected.mjs';

export const steps = [
  {
    name: 'workspace-transclusion-invariants',
    cores: 2,
    invariant:
      'Transclusion ID grammar, document/slice root codecs, diamond-DAG cycle and depth oracle parity, unified flatten node budgets, origin-fenced automatic delta propagation with peer undo isolation, source-bound ID non-collision, LRU rehydration canonical reconciliation, write-authority guards, recursive detachAll, and fail-closed cycle refusal hold.',
    fix: 'Fix packages/plitejs/src/workspace/{transclusion,workspace,projection}.ts; debug with pnpm check:workspace-transclusion-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/workspace-transclusion-invariants.ts',
      'packages/plitejs/src/workspace/transclusion.ts',
      'packages/plitejs/src/workspace/workspace.ts',
      'packages/plitejs/src/workspace/projection.ts',
      'packages/plitejs/src/workspace/react/index.ts'
    ),
  },
  {
    name: 'scoped-lens-sync-invariants',
    cores: 2,
    invariant:
      'Sub-block text.mask coordinate bijection and complement provenance, ID-anchored projectDocumentChange exact replay with zero hidden bytes, two-world wire non-interference, propose/rebase confinement, txId echo convergence, projectionToken fencing, and bidirectional presence masking hold.',
    fix: 'Fix packages/plitejs/src/core/lens-{text-mask,change-project,change-lift,runtime}.ts or packages/plitejs/src/sync/{server,client,wire}/ and rerun pnpm check scoped-lens-sync-invariants',
    affected: runsScript(
      'packages/plitejs/scripts/scoped-lens-sync-invariants.ts',
      'packages/plitejs/src/core/lens-text-mask.ts',
      'packages/plitejs/src/core/lens-change-project.ts',
      'packages/plitejs/src/core/lens-change-lift.ts',
      'packages/plitejs/src/core/lens-runtime.ts',
      'packages/plitejs/src/sync/server/',
      'packages/plitejs/src/sync/client/writer.ts',
      'packages/plitejs/src/sync/client/writer-helpers.ts',
      'packages/plitejs/src/sync/wire/protocol.ts',
      'packages/plitejs/src/sync/cloudflare/connections.ts'
    ),
  },
  {
    name: 'schema-lenses-invariants',
    cores: 1,
    invariant:
      'Composable reversible SchemaLens combinators, cycle-free SchemaLensGraph routing, V4 Cambria square, #1 RecordCrdtState parity, O(1) SyncServer schema boundaries with #13 grant lens security order and #15 cursor fencing, #7 LocalOplog causal replay, and O(touched) delta step scaling hold.',
    fix: 'Fix packages/plitejs/src/core/schema-lens.ts, packages/plitejs/src/sync/{server,local,cloudflare,postgres}/, or packages/platejs/src/migrations/documentMigrations.ts and rerun pnpm check schema-lenses-invariants',
    affected: runsScript(
      'packages/plitejs/scripts/schema-lenses-invariants.ts',
      'packages/plitejs/src/core/schema-lens.ts',
      'packages/plitejs/src/core/schema-wire-fingerprint.ts',
      'packages/plitejs/src/interfaces/schema-lens.ts',
      'packages/plitejs/src/sync/server/',
      'packages/plitejs/src/sync/cloudflare/storage.ts',
      'packages/plitejs/src/sync/postgres/storage.ts',
      'packages/plitejs/src/sync/local/',
      'packages/platejs/src/migrations/documentMigrations.ts'
    ),
  },
  {
    name: 'context-invariants',
    cores: 2,
    invariant:
      '#2-cached cAST structural chunking (completeness, non-overlap, O(1) untouched-block reuse on live & lens views, maxDepth guard, native #22 anchors, Anthropic contentBlockLocation), Personalized PageRank differential oracle + monotonic 2-phase TokenEstimator packing under maxTokens, unified applyStructuralPatch & applyWorkspacePatch (#4 lens dryRun admission, zero existence oracle, #37 tightest & aggregate budgets, masked-edit non-staleness, zero cold handle wakes), and #14 causal-frontier named checkpoints (compact Frontiers, digest verification, strict causal-descendant selective-revert preserving concurrent peer edits, zero double-commit) hold.',
    fix: 'Fix packages/plitejs/src/context/, packages/plitejs/src/workspace/{context,checkpoints}.ts, or packages/plitejs/src/core/text-quote-anchor.ts; debug with pnpm check:context-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/context-invariants.ts',
      'packages/plitejs/src/context/',
      'packages/platejs/src/context/',
      'packages/plitejs/src/workspace/context.ts',
      'packages/plitejs/src/workspace/context-pack.ts',
      'packages/plitejs/src/workspace/checkpoints.ts',
      'packages/plitejs/src/workspace/checkpoints-branches.ts',
      'packages/plitejs/src/workspace/checkpoints-compare.ts',
      'packages/plitejs/src/workspace/checkpoints-document.ts',
      'packages/plitejs/src/workspace/checkpoints-shared.ts',
      'packages/plitejs/src/workspace/checkpoints-types.ts',
      'packages/plitejs/src/workspace/workspace-host.ts',
      'packages/plitejs/src/core/text-quote-anchor.ts'
    ),
  },
  {
    name: 'spatial-invariants',
    cores: 2,
    invariant:
      'Persistent pure-TS R-tree differential oracle parity and snapshot immutability, #2 defineSpatialIndex O(delta) work counts with early cutoff and #4 lens confinement, typed CRDT defineBindingSet/createBindingPlugin O(degree) batch-delete vs isolate hooks, dangling-edge exclusion, and atomic cycle rollback, zoom-aware 2-band snapping and outline projection, orthogonal visibility-grid A* router clearance, #2 defineConnectorRouteIndex corridor cutoff and 500-obstacle deterministic query/expansion work-count gate, and rootless #23 RecordSelection + #19 presence lens/byte-cap confinement hold.',
    fix: 'Fix packages/plitejs/src/spatial/, packages/plitejs/src/core/{index-definition,index-engine,selection-*,lens-*,transaction-runner}.ts, or packages/plitejs/src/sync/{wire/presence,client/*,server/server}.ts; debug with pnpm check:spatial-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/spatial-invariants.ts',
      'packages/plitejs/src/spatial/',
      'packages/platejs/src/spatial/',
      'packages/plitejs/src/interfaces/selection.ts',
      'packages/plitejs/src/core/selection-protocol.ts',
      'packages/plitejs/src/core/selection-bookmark.ts',
      'packages/plitejs/src/core/selection-bookmark-map.ts',
      'packages/plitejs/src/core/index-definition.ts',
      'packages/plitejs/src/core/index-engine.ts',
      'packages/plitejs/src/sync/wire/presence.ts',
      'packages/plitejs/src/sync/server/',
      'packages/plitejs/src/sync/client/client.ts',
      'packages/plitejs/src/sync/client/presence.ts',
      'packages/plitejs/src/sync/client/peer-domain-store.ts'
    ),
  },
  {
    name: 'spatial-pointer-agent-scale-invariants',
    cores: 2,
    invariant:
      'Spatial pointer wire normalization, O(1) per-peer subscription isolation with zero selection decodes on pointer-only moves, #13 lens / projectRead / DO hibernation / #18 schema pointer confinement, #15 durable lease pointer hydration, and 256-explicit + delimiter-terminated prefix delegated actor scale with revocation-safe outbox handling hold.',
    fix: 'Fix packages/plitejs/src/sync/{wire/presence.ts,wire/delegated.ts,wire/transport.ts,server/grant.ts,server/server.ts,cloudflare/room.ts,client/presence.ts,client/client.ts,client/writer.ts,plugin.ts,react/hooks.ts} and rerun pnpm check spatial-pointer-agent-scale-invariants',
    affected: runsScript(
      'packages/plitejs/scripts/spatial-pointer-agent-scale-invariants.ts',
      'packages/plitejs/src/core/authored-runtime.ts',
      'packages/plitejs/src/sync/wire/presence.ts',
      'packages/plitejs/src/sync/wire/delegated.ts',
      'packages/plitejs/src/sync/wire/transport.ts',
      'packages/plitejs/src/sync/server/',
      'packages/plitejs/src/sync/cloudflare/room.ts',
      'packages/plitejs/src/sync/client/presence.ts',
      'packages/plitejs/src/sync/client/peer-domain-store.ts',
      'packages/plitejs/src/sync/client/client.ts',
      'packages/plitejs/src/sync/client/writer.ts',
      'packages/plitejs/src/sync/client/writer-helpers.ts',
      'packages/plitejs/src/sync/plugin.ts',
      'packages/plitejs/src/sync/react/hooks.ts',
      'packages/platejs/src/sync/'
    ),
  },
  {
    name: 'viewport-lease-budget-invariants',
    cores: 2,
    invariant:
      'Collaborative viewport/follow/spotlight wire validation, welcome.peer self-follow checks, O(1) presence channel isolation, #13/#18/downgrade/hibernation confinement and bounded presence_state batching, cross-backend SyncActorLease soft block/range reservations with zero-disclosure conflict intersections and opt-in respectReservations, and deterministic #10/#15 mutation-budget guards hold.',
    fix: 'Fix packages/plitejs/src/{core/mutation-budget.ts,core/speculative.ts,sync/wire/presence.ts,sync/client/presence.ts,sync/client/client.ts,sync/plugin.ts,sync/react/hooks.ts,sync/server/storage.ts,sync/server/memory-storage.ts,sync/cloudflare/storage.ts,sync/postgres/storage.ts,sync/server/server.ts} and rerun pnpm check viewport-lease-budget-invariants',
    affected: runsScript(
      'packages/plitejs/scripts/viewport-lease-budget-invariants.ts',
      'packages/plitejs/src/core/mutation-budget.ts',
      'packages/plitejs/src/core/speculative.ts',
      'packages/plitejs/src/interfaces/speculative.ts',
      'packages/plitejs/src/sync/wire/presence.ts',
      'packages/plitejs/src/sync/wire/protocol.ts',
      'packages/plitejs/src/sync/wire/transport.ts',
      'packages/plitejs/src/sync/client/presence.ts',
      'packages/plitejs/src/sync/client/peer-domain-store.ts',
      'packages/plitejs/src/sync/client/client.ts',
      'packages/plitejs/src/sync/client/writer.ts',
      'packages/plitejs/src/sync/client/writer-helpers.ts',
      'packages/plitejs/src/sync/plugin.ts',
      'packages/plitejs/src/sync/react/hooks.ts',
      'packages/plitejs/src/sync/server/',
      'packages/plitejs/src/sync/cloudflare/storage.ts',
      'packages/plitejs/src/sync/postgres/storage.ts',
      'packages/platejs/src/ai/lib/editorAgentSync.internal.ts'
    ),
  },
  {
    name: 'outbox-actor-leases-invariants',
    cores: 2,
    invariant:
      'Pure synchronous defineTrigger origin/hopDepth fencing, atomic outbox commit/dedup/cap-rollback/claim-ack token fencing and reset survival, durable projection cursor delta/compaction/reset/CAS parity, durable actor lease monotonic generation fencing under overlapping async races, and #13 lens non-interference hold.',
    fix: 'Fix packages/plitejs/src/core/trigger.ts or packages/plitejs/src/sync/{server,cloudflare,postgres}/ and rerun pnpm check outbox-actor-leases-invariants',
    affected: runsScript(
      'packages/plitejs/scripts/outbox-actor-leases-invariants.ts',
      'packages/plitejs/src/core/trigger.ts',
      'packages/plitejs/src/sync/server/',
      'packages/plitejs/src/sync/cloudflare/storage.ts',
      'packages/plitejs/src/sync/cloudflare/room.ts',
      'packages/plitejs/src/sync/postgres/storage.ts'
    ),
  },
  {
    name: 'federated-mounts-invariants',
    cores: 2,
    invariant:
      'Outbox retry backoff, non-burning rate-limit nacks, poison-pill DLQ quarantine, generation-fenced DLQ replay/discard, separate live vs DLQ caps, legacy SQLite schema migration, named-root structural reference identity across local/sync/v4 COW transforms, and fail-closed two-way ExternalMountContract echo guards with atomic server inbound/outbox delivery hold.',
    fix: 'Fix packages/plitejs/src/sync/{wire/external-mount,server/*,cloudflare/*,postgres/*}.ts or packages/plitejs/src/core/{owner-store,state-view,transaction-runner,anchor-state,trigger,change/*}.ts and rerun pnpm check federated-mounts-invariants',
    affected: runsScript(
      'packages/plitejs/scripts/federated-mounts-invariants.ts',
      'packages/plitejs/src/sync/wire/external-mount.ts',
      'packages/plitejs/src/sync/wire/external-mount-ledger.ts',
      'packages/plitejs/src/sync/server/',
      'packages/plitejs/src/sync/cloudflare/storage.ts',
      'packages/plitejs/src/sync/cloudflare/room.ts',
      'packages/plitejs/src/sync/postgres/storage.ts',
      'packages/plitejs/src/core/trigger.ts',
      'packages/plitejs/src/core/owner-store.ts',
      'packages/plitejs/src/core/state-view.ts',
      'packages/plitejs/src/core/transaction-runner.ts',
      'packages/plitejs/src/core/anchor-state.ts',
      'packages/plitejs/src/core/change/document-change.ts',
      'packages/plitejs/src/core/change/v4/apply.ts',
      'packages/plitejs/src/core/change/v4/lower.ts',
      'packages/plitejs/src/core/change/v4/rebase.ts'
    ),
  },
  {
    name: 'blob-store-invariants',
    cores: 2,
    invariant:
      '64-bit streaming SHA-256 differential equivalence, chunked half-open range reads and write-stream poisoning, object-owned concurrent abort/GC isolation, authorization-domain E2EE signed blob slots with role rejection and O(1) rewrap / streaming reencrypt, fail-closed workspace GC and ref-driven egress gating, filesystem storage adapter, and sniffed non-script MIME URL cache hold.',
    fix: 'Fix packages/plitejs/src/workspace/blobs/, packages/plitejs/src/core/sha256.ts, or packages/plitejs/src/sync/local/crypto.ts; debug with pnpm check:blob-store-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/blob-store-invariants.ts',
      'packages/plitejs/src/workspace/blobs/',
      'packages/plitejs/src/core/sha256.ts',
      'packages/plitejs/src/sync/wire/compliance-ledger.ts',
      'packages/plitejs/src/sync/local/crypto.ts',
      'packages/plitejs/src/sync/local/crypto-deks.ts',
      'packages/plitejs/src/sync/local/crypto-epochs.ts',
      'packages/plitejs/src/sync/local/crypto-epoch-graph.ts',
      'packages/plitejs/src/sync/local/crypto-envelopes.ts',
      'packages/plitejs/src/sync/local/crypto-identity.ts'
    ),
  },
  {
    name: 'timeline-anchor-invariants',
    cores: 2,
    invariant:
      'Deterministic 60-fps timeline frame round-trip across standard frame rates, cubic-bezier Newton+bisection solver with overshoot preservation, O(log K) track differential equivalence with total same-timestamp ordering, serialized re-entrant seeks, half-open loop wrap, zero editor commits on seeks, view-confined #1 session/document record bindings, and release/destroy lifecycle teardown hold.',
    fix: 'Fix packages/plitejs/src/timeline/ or packages/plitejs/src/core/plugin-lifecycle.ts; debug with pnpm check:timeline-anchor-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/timeline-anchor-invariants.ts',
      'packages/plitejs/src/timeline/',
      'packages/plitejs/src/react/anchor-geometry.ts',
      'packages/plitejs/src/react/hooks/use-timeline.ts',
      'packages/plitejs/src/react/hooks/use-anchor-geometry.ts'
    ),
  },
  {
    name: 'geometry-invariants',
    cores: 2,
    land: true,
    run: 'pnpm check:geometry-invariants',
    invariant:
      'cutRect matches an independent edge-rule oracle across zero-width carets, edge-touching spans, and degenerate clips; bindGeometryDOMObservers uses ownerDocument.defaultView observers and nested ShadowRoot scroll listeners with leak-free teardown; enqueueGeometryBatchTask runs all anchor reads before writes with O(1) per-frame GeometryFrameReadCache reuse; dom-geometry line-edge placement prioritizes visual-row graphemes on mixed-height rows; and geometry owners keep a single rect/clip/observer/batch owner.',
    fix: 'Fix packages/plitejs/src/react/{geometry-frame.internal,anchor-geometry,range-anchor-geometry,line-box-anchors,range-geometry}.ts or packages/plitejs/src/dom/plugin/dom-geometry.ts; debug with pnpm check:geometry-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/geometry-invariants.ts',
      'packages/plitejs/src/dom/plugin/dom-geometry.ts',
      'packages/plitejs/src/dom/plugin/dom-drag-scroll.ts',
      'packages/plitejs/src/dom/utils/container-frame.ts',
      'packages/plitejs/src/react/geometry-frame.internal.ts',
      'packages/plitejs/src/react/range-geometry.ts',
      'packages/plitejs/src/react/anchor-geometry.ts',
      'packages/plitejs/src/react/range-anchor-geometry.ts',
      'packages/plitejs/src/react/line-box-anchors.ts'
    ),
  },
  {
    name: 'resilient-range-anchors-invariants',
    cores: 2,
    invariant:
      'Headless W3C TextQuoteAnchor capture/relocation matches an independent O(N*M) exact+Levenshtein oracle across short (Myers <=32) and long (Ukkonen >32) quotes, surrogate pairs, inline/block voids, fill.N hint guards, ambiguous ties, and named-root/EditorLens confinement; editor.read.authored.viewBlocks preserves block/range/lens/member-vs-group parity and ownerless hidden []; requestMeasure survives mount/unmount/remount and arms 1 task for read-only callers.',
    fix: 'Fix packages/plitejs/src/core/text-quote-anchor.ts, packages/plitejs/src/authored/authored.ts, or packages/plitejs/src/react/{request-measure,geometry-frame.internal,range-anchor-geometry,line-box-anchors}.ts; debug with pnpm check:resilient-range-anchors-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/resilient-range-anchors-invariants.ts',
      'packages/plitejs/src/core/text-quote-anchor.ts',
      'packages/plitejs/src/authored/authored.ts',
      'packages/plitejs/src/authored/ledger/book.ts',
      'packages/plitejs/src/dom/utils/container-frame.ts',
      'packages/plitejs/src/react/request-measure.ts',
      'packages/plitejs/src/react/geometry-frame.internal.ts',
      'packages/plitejs/src/react/range-anchor-geometry.ts',
      'packages/plitejs/src/react/line-box-anchors.ts',
      'packages/plitejs/src/react/hooks/use-range-anchor-geometry.ts',
      'packages/plitejs/src/react/hooks/use-line-box-anchors.ts'
    ),
  },
  {
    name: 'grid-window-columns-invariants',
    cores: 2,
    invariant:
      'Pure-TS 2D GridWindowMap differential linear-oracle parity, unconditional segment pixel conservation across pinned/retained/paged row breaks, bounded <=400-cell 50k x 50 staircase-span scale, O(1) span-free grid selection windowing, minimax-optimal balancePageColumns parity against exhaustive DP, CSS 2.1 margin-collapse inverse, and multi-column full vs incremental slicer parity hold.',
    fix: 'Fix packages/plitejs/src/core/{grid-window-map,grid-selection}.ts, packages/plitejs/src/react/virtualized/use-grid-window.ts, or packages/plitejs/src/pagination/{index,columns.internal,page-slicer.internal,react}.ts*; debug with pnpm check:grid-window-columns-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/grid-window-columns-invariants.ts',
      'packages/plitejs/src/layout/grid-window-map.ts',
      'packages/plitejs/src/core/grid-selection.ts',
      'packages/plitejs/src/layout/height-map/',
      'packages/plitejs/src/react/selection-decorations.ts',
      'packages/plitejs/src/react/viewport-bridge.ts',
      'packages/plitejs/src/react/virtualized.tsx',
      'packages/plitejs/src/react/virtualized/use-grid-window.ts',
      'packages/plitejs/src/pagination/index.ts',
      'packages/plitejs/src/pagination/columns.internal.ts',
      'packages/plitejs/src/pagination/page-slicer.internal.ts',
      'packages/plitejs/src/pagination/react.tsx'
    ),
  },
  {
    name: 'virtualized-a11y-chrome-invariants',
    cores: 2,
    invariant:
      'W3C ARIA 1.3 1-based virtualized grid counts/indices/span-origin resolution (up to 50k x 50), strict feed/list block-flow role gating (zero prohibited attrs on textbox/generic), 1D/2D trailing-edge viewport-jump coalescing and anti-spam laws, and #2 definePageSettingsIndex differential parity + zero-scan work-count gate on 10,000-block typing and post-break edits hold.',
    fix: 'Fix packages/plitejs/src/react/editable/aria-roles.ts, packages/plitejs/src/react/components/{editable,editable-text-blocks,editable-virtualized-block-flow,editor-announcement-live-region}.tsx, packages/plitejs/src/react/virtualized/{viewport-a11y.internal,grid-window-helpers.internal,use-grid-window}.ts, or packages/plitejs/src/pagination/{index,react}.ts*; debug with pnpm check:virtualized-a11y-chrome-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/virtualized-a11y-chrome-invariants.ts',
      'packages/plitejs/src/react/editable/aria-roles.ts',
      'packages/plitejs/src/react/components/editable.tsx',
      'packages/plitejs/src/react/components/editable-block-flow.tsx',
      'packages/plitejs/src/react/components/editable-block-flow-viewport.ts',
      'packages/plitejs/src/react/components/editable-text-blocks.tsx',
      'packages/plitejs/src/react/components/editor-announcement-live-region.tsx',
      'packages/plitejs/src/react/editable/height-map-viewport-helpers.ts',
      'packages/plitejs/src/react/editable/use-editor-virtualization.ts',
      'packages/plitejs/src/react/editable/use-height-map-viewport.ts',
      'packages/plitejs/src/react/editable/viewport-a11y.internal.ts',
      'packages/plitejs/src/react/viewport-plan.ts',
      'packages/plitejs/src/react/virtualized.tsx',
      'packages/plitejs/src/react/virtualized/grid-window-helpers.internal.ts',
      'packages/plitejs/src/react/virtualized/use-grid-window.ts',
      'packages/plitejs/src/pagination/index.ts',
      'packages/plitejs/src/pagination/react.tsx',
      'packages/platejs/src/page-chrome/page-chrome-02.ts'
    ),
  },
  {
    name: 'interchange-invariants',
    cores: 2,
    invariant:
      'Pure-TS InterchangeTree allowlist sanitizer idempotence and round-trip mXSS safety against parse5 oracle, URL/CSS safety floor, open ContentSlice and #18 SchemaLens wrapNode bijection, headless #22 TextQuoteAnchor capture/relocation, fail-closed #24 authored review admission, transactional Consumable rollback, and post-bag re-sanitized unknown-attribute preservation hold.',
    fix: 'Fix packages/plitejs/src/interchange/, packages/plitejs/src/core/{text-quote-anchor,schema-lens}.ts; debug with pnpm check:interchange-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/interchange-invariants.ts',
      'packages/plitejs/src/interchange/',
      'packages/plitejs/src/core/text-quote-anchor.ts',
      'packages/plitejs/src/core/schema-lens.ts',
      'packages/platejs/src/interchange/',
      'packages/platejs/src/internal/utils/urlPolicy.ts',
      'packages/platejs/src/lib/plugins/html/cssSafety.internal.ts',
      'packages/platejs/src/lib/plugins/html/cssLexer.internal.ts'
    ),
  },
  {
    name: 'flow-pagination-invariants',
    cores: 2,
    invariant:
      'Coupled per-page footnote/float insertion budgets, greatest-legal-prefix Relayout and MigrateOrigin/footnoteSpill monotonic termination, interactive widows/orphans line fragmentation, DistributionSnapshot sticky-chain rollback with page-top loop-breaker and O(N) non-rearming chains, multi-column and table per-page footnote budgets, bounded MAX_ITERS=5 fixed-point LayoutIntrospector TOC/PAGEREF/STYLEREF convergence, >=99% 200-page randomized float+footnote convergence, and O(1) 1,000-page unchanged-keystroke work-count parity hold.',
    fix: 'Fix packages/plitejs/src/pagination/{flow-insertions.internal,introspector.internal,line-breaks.internal,page-slicer.internal,index,react}.ts*; debug with pnpm check:flow-pagination-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/flow-pagination-invariants.ts',
      'packages/plitejs/src/pagination/flow-insertions.internal.ts',
      'packages/plitejs/src/pagination/introspector.internal.ts',
      'packages/plitejs/src/pagination/line-breaks.internal.ts',
      'packages/plitejs/src/pagination/page-slicer.internal.ts',
      'packages/plitejs/src/pagination/index.ts',
      'packages/plitejs/src/pagination/react.tsx'
    ),
  },
  {
    name: 'heightmap-pagination-invariants',
    cores: 2,
    invariant:
      'Persistent B-tree HeightMap balance and differential linear-oracle parity across splices/measurements/pushes/oracle updates, single-frame requestMeasure read-before-write batching with unrelated timer isolation and deferred re-entrancy, intrinsic PaginationFrameCache exact-width/LRU/margin-collapse laws, incremental page-slicer splittable/constant-shift/multi-section oddPage parity, and strict ascending in-flow paged viewport partitions hold.',
    fix: 'Fix packages/plitejs/src/layout/height-map/, packages/plitejs/src/react/{request-measure,viewport-plan,viewport-bridge,virtualized}.ts*, or packages/plitejs/src/pagination/; debug with pnpm check:heightmap-pagination-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/heightmap-pagination-invariants.ts',
      'packages/plitejs/src/layout/height-map/',
      'packages/plitejs/src/react/request-measure.ts',
      'packages/plitejs/src/react/viewport-plan.ts',
      'packages/plitejs/src/react/viewport-bridge.ts',
      'packages/plitejs/src/react/viewport-boundary.tsx',
      'packages/plitejs/src/react/editable/height-map-viewport-helpers.ts',
      'packages/plitejs/src/react/editable/use-editor-virtualization.ts',
      'packages/plitejs/src/react/editable/use-height-map-viewport.ts',
      'packages/plitejs/src/react/virtualized.tsx',
      'packages/plitejs/src/pagination/index.ts',
      'packages/plitejs/src/pagination/frame-cache.internal.ts',
      'packages/plitejs/src/pagination/page-slicer.internal.ts',
      'packages/plitejs/src/pagination/react.tsx'
    ),
  },
  {
    name: 'workspace-query-invariants',
    cores: 2,
    invariant:
      'Differential ShapeFilter-to-SQLite equivalence, strict external-content FTS5 (rank=1) integrity and hostile query compilation, EXPLAIN QUERY PLAN generated-column index usage without temp sorts, and 10k-note / 100k-record scale targets hold.',
    fix: 'Fix packages/plitejs/src/workspace/query/ or packages/plitejs/src/workspace/{shape-filter,workspace}.ts; debug with pnpm check:workspace-query-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/workspace-query-invariants.ts',
      'packages/plitejs/src/workspace/query/',
      'packages/plitejs/src/workspace/shape-filter.ts',
      'packages/plitejs/src/workspace/workspace.ts'
    ),
  },
  {
    name: 'workspace-ivm-invariants',
    cores: 2,
    invariant:
      'Pure-TS Z-set IVM (filter, project, inner/left/leftMulti hashJoin, overflow-safe Shewchuk aggregate, O(log N) sortTopK) matches an independent batch oracle across random mutations, native FTS5 fields/orderBy/offset and recursive CTE queryHierarchy hold with/without generated columns, exec-only failures and revocations fail closed, and 100k-record delta updates execute in O(log N) comparisons with early cutoff.',
    fix: 'Fix packages/plitejs/src/workspace/query/ (or ivm/*) and rerun pnpm check:workspace-ivm-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/workspace-ivm-invariants.ts',
      'packages/plitejs/src/workspace/query/',
      'packages/plitejs/src/workspace/react/query.ts'
    ),
  },
  {
    name: 'outline-folding-hoisting-invariants',
    cores: 2,
    invariant:
      'Bit-packed Uint32Array FoldingRegions sanitize empty/duplicate/crossing sibling ranges with parent pointers and O(log R) queries at 50k blocks; HeightMap folded-interval masking matches a naive reference oracle across Sparse and B-tree backends in flow and paged modes with signed-gap blockAtY correctness, rangeSpan additivity, visible-unit overscan, and zero mask rebuilds on visible measurements; EditorLens unified blocks.hoist enforces composed outer write guards, section writable spans, protectAnchor, and #13 change lifting with HoistController breadcrumb invalidation; FoldController maps durable IDs and migrates NodeKeys without mutating CRDT state; and headless revealTarget, root-isolated DOMCoverage.revealRange, and #33 revealSearchMatch unfold collapsed content before mount and scroll.',
    fix: 'Fix packages/plitejs/src/outline/*, packages/plitejs/src/layout/height-map/, packages/plitejs/src/core/lens*.ts, packages/plitejs/src/dom/plugin/dom-coverage.ts, or packages/plitejs/src/search/decorations.ts and rerun pnpm check:outline-folding-hoisting-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/outline-folding-hoisting-invariants.ts',
      'packages/plitejs/src/outline/',
      'packages/plitejs/src/layout/height-map/',
      'packages/plitejs/src/core/lens.ts',
      'packages/plitejs/src/core/lens-runtime.ts',
      'packages/plitejs/src/core/lens-change-lift.ts',
      'packages/plitejs/src/core/reveal-target.ts',
      'packages/plitejs/src/dom/plugin/dom-coverage.ts',
      'packages/plitejs/src/dom/plugin/dom-editor.ts',
      'packages/plitejs/src/search/decorations.ts'
    ),
  },
  {
    name: 'template-invariants',
    cores: 2,
    invariant:
      'Reactive template projection (live controller, pure #4/#13 lens, and frozen snapshot) agrees on conditional chains with zero CRDT mutations on mode/data toggles; length-prefixed deriveTemplateNodeId is injective and deterministic across mail-merge packets; #29 CalcGraph evaluates O(dirty-subgraph) nodes and captures cycle/budget diagnostics; keyed controller.remerge preserves CRDT IDs/NodeKeys and user-edited rows while refusing duplicate keys and propose-only views with zero partial record writes; #4/#13 lens strips hidden nested branches, records, and synced roots; copy-on-override clause transclusion isolates linked sync from deal overrides with bijective 3-way rebase, CAS stale detection, and atomic undo; and #34 HTML + OOXML w:sdt codecs round-trip losslessly.',
    fix: 'Fix packages/plitejs/src/template/* or BlockReplaceDecoration policy in packages/plitejs/src/react/* and rerun pnpm check:template-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/template-invariants.ts',
      'packages/plitejs/src/template/',
      'packages/platejs/src/template/'
    ),
  },
  {
    name: 'relational-pivot-invariants',
    cores: 2,
    invariant:
      'CRDT-safe relational constraints (unique, foreignKey with cascade/restrict/set-null, check) enforce atomically on local commits with O(degree) reverse indexes, converge bit-identically under concurrent LocalOplog merges with #31 record diagnostics and non-bricking delta admission, preserve partial-lens non-interference, and multi-key ROLLUP/CUBE/2D pivot, Kanban groupedTopK, dynamic AVL interval-overlap, and iterative Tarjan CPM schedule IVM match independent batch oracles with sub-linear work counts and SQLite overflow parity.',
    fix: 'Fix packages/plitejs/src/core/record-constraints.ts, packages/plitejs/src/diagnostics/record-constraints.ts, packages/plitejs/src/calc/schedule.ts, or packages/plitejs/src/workspace/query/ivm/* and rerun pnpm check:relational-pivot-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/relational-pivot-invariants.ts',
      'packages/plitejs/src/core/record-constraints.ts',
      'packages/plitejs/src/core/record-schema.ts',
      'packages/plitejs/src/diagnostics/record-constraints.ts',
      'packages/plitejs/src/calc/schedule.ts',
      'packages/plitejs/src/workspace/query/'
    ),
  },
  {
    name: 'search-invariants',
    cores: 2,
    invariant:
      'Streaming createSearchCursor matches an independent flat text-run oracle across randomized Unicode/void/regex/concurrent runs; #27 createSkeletonSearchCursor obeys bounded-batch work counts with zero full-doc hydration and fails closed on drift; matchNodes isolates branch captures and blocks prototype traversal; searchWorkspace and replaceInWorkspace enforce #4/#13 EditorLens confinement on open and cold docs, coalesce disjoint MultiBuffer excerpts, roll back atomically on partial refusal, and undo in one #14 step; #5/#17 virtualized search decorations narrow to mounted blocks with lazy scroll refresh; and #9/#20 hybridSearchDocs preserves byte-identical two-world ACL non-interference, invalidation purging, and Worker RPC Float32Array round-trips.',
    fix: 'Fix packages/plitejs/src/search/, packages/plitejs/src/workspace/search.ts, or packages/plitejs/src/workspace/query/{hybrid,store,worker}.ts; debug with pnpm check:search-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/search-invariants.ts',
      'packages/plitejs/src/search/',
      'packages/platejs/src/search/',
      'packages/platejs/src/features/find/',
      'packages/plitejs/src/workspace/search.ts',
      'packages/plitejs/src/workspace/search-types.ts',
      'packages/plitejs/src/workspace/search-replace.ts',
      'packages/plitejs/src/workspace/query/'
    ),
  },
  {
    name: 'worker-transport-invariants',
    cores: 2,
    invariant:
      'RemoteEditorHost and RemoteEditorClient preserve exact canonicalDocumentDigest convergence across multi-client concurrent edits, PN-Counter/OR-Set/history:retain reject rollbacks, single-publication ack-before-followup-delta ordering, zero mirror rollback on uncontested 16ms typing, rebased-write #26 IME ComposingGate quarantine and overflow watermarked resync, #31 diagnostic decoration streaming with optimistic range mapping, #23 4-arm selection mirroring, causal call() watermarks, read-only RPC guards, untrusted wire isolation, >=3x main-thread work cut, and >=10x mobile bridge wire-byte cut.',
    fix: 'Fix packages/plitejs/src/worker/; debug with pnpm check:worker-transport-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/worker-transport-invariants.ts',
      'packages/plitejs/src/worker/',
      'packages/platejs/src/worker/'
    ),
  },
  {
    name: 'calc-invariants',
    cores: 2,
    invariant:
      'PN-Counter and O(writers) OR-Set semilattice laws, V4 record counter TP1 (including record-meta) and drop-wins policy, 3-replica LocalOplog observed-remove and counter convergence, scoped lens ACLs, and CalcGraph range-node compression (>=100x edit work and edge reduction on 50k cells / 100 ranges vs full recompute and uncompressed control, O(N) prefix chaining, 50k iterative chain, IEEE-754 non-drift, dynamic cycle recovery, and cross-doc workspace propagation) hold.',
    fix: 'Fix packages/plitejs/src/calc/, packages/plitejs/src/core/{crdt-aggregates,record-crdt,change/v4/record-delta,change/v4/record-steps}.ts, or packages/plitejs/src/sync/local/{oplog,oplog-format}.ts; debug with pnpm check:calc-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/calc-invariants.ts',
      'packages/plitejs/src/calc/',
      'packages/plitejs/src/core/crdt-aggregates.ts',
      'packages/plitejs/src/core/record-crdt.ts',
      'packages/plitejs/src/core/change/v4/record-delta.ts',
      'packages/plitejs/src/core/change/v4/record-steps.ts',
      'packages/plitejs/src/sync/local/',
      'packages/platejs/src/calc/'
    ),
  },
  {
    name: 'diagnostics-invariants',
    cores: 2,
    invariant:
      'Multi-owner (owner, docId) DiagnosticStore equivalence against an independent reference Map, opaque ID uniqueness and producer lease fencing, 10k-block O(dirty) incremental locality (<=2 analyzer calls per single-block edit), async staleness/destroy fencing, relocated #22 TextQuoteAnchor write refusal (relocated-unverified), proposing-mode pending-deletion framing, custom-action rollback on false, overlap-free atomic batch undo, and atomic multi-doc WorkspaceBranch intent: propose merges with MultiBuffer decorations and ACL purge hold.',
    fix: 'Fix packages/plitejs/src/diagnostics/, packages/plitejs/src/workspace/{diagnostics,diagnostics-host,workspace,multibuffer}.ts, packages/plitejs/src/workspace/react/diagnostics.ts, or packages/platejs/src/features/lint/lib/BaseLintPlugin.ts; debug with pnpm check:diagnostics-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/diagnostics-invariants.ts',
      'packages/plitejs/src/diagnostics/',
      'packages/plitejs/src/workspace/diagnostics.ts',
      'packages/plitejs/src/workspace/diagnostics-actions.ts',
      'packages/plitejs/src/workspace/diagnostics-multibuffer.ts',
      'packages/plitejs/src/workspace/workspace-host.ts',
      'packages/plitejs/src/workspace/react/diagnostics.ts',
      'packages/plitejs/src/workspace/workspace.ts',
      'packages/plitejs/src/workspace/workspace-branch.ts',
      'packages/plitejs/src/workspace/workspace-branch-merge.ts',
      'packages/plitejs/src/workspace/multibuffer.ts',
      'packages/plitejs/src/workspace/multibuffer-edits.ts',
      'packages/plitejs/src/workspace/multibuffer-helpers.ts',
      'packages/plitejs/src/workspace/multibuffer-v4-edits.ts',
      'packages/platejs/src/diagnostics/',
      'packages/platejs/src/features/lint/lib/BaseLintPlugin.ts'
    ),
  },
  {
    name: 'multi-tab-sync-invariants',
    cores: 2,
    invariant:
      'MultiTabCoordinator enforces <=1 active exclusive leader with drain-before-release, strict monotonic epoch fencing with epoch-nack recovery, single physical WebSocket multiplexing across SyncServer and WorkspaceSyncServer preserving per-tab grants/#13 lenses/presence, opt-in SQLite/OPFS StorageAdapter exclusivity without double-writing localSync imports, leader-ordered offline Workspace V4 rebase convergence, failover-surviving #20 WorkspaceQueryStore IVM watches, and SharedWorker host parity with broadcast-locks fallback.',
    fix: 'Fix packages/plitejs/src/sync/wire/multi-tab*.ts, packages/plitejs/src/sync/{client/coordinated-transport,server/multiplex,local/coordinated-storage}.ts, or packages/plitejs/src/workspace/{coordinated-transport,coordinated-cohort,server/multiplex,query/coordinated-store}.ts and rerun pnpm check:multi-tab-sync-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/multi-tab-sync-invariants.ts',
      'packages/plitejs/src/sync/wire/locks.ts',
      'packages/plitejs/src/sync/wire/multi-tab-types.ts',
      'packages/plitejs/src/sync/wire/multi-tab-coordinator.ts',
      'packages/plitejs/src/sync/wire/multi-tab-leader-engine.ts',
      'packages/plitejs/src/sync/wire/multi-tab-mux.ts',
      'packages/plitejs/src/sync/wire/server-multiplex.ts',
      'packages/plitejs/src/sync/client/coordinated-transport.ts',
      'packages/plitejs/src/sync/server/multiplex.ts',
      'packages/plitejs/src/sync/local/coordinated-storage.ts',
      'packages/plitejs/src/workspace/server/multiplex.ts',
      'packages/plitejs/src/workspace/coordinated-transport.ts',
      'packages/plitejs/src/workspace/coordinated-cohort.ts',
      'packages/plitejs/src/workspace/query/coordinated-store.ts'
    ),
  },
  {
    name: 'chunked-sync-hydration-invariants',
    cores: 2,
    invariant:
      'Bidirectional zero-escaping c: chunk framing lifts the 4 MiB wire/storage limit with surrogate-safe SHA-256 verification, bounded aggregate memory and per-socket credit pools, non-starving snapshot ordering barriers, hibernation wake teardown, project-before-slice skeleton and block hydration via workspace.openSkeleton and WorkspaceQueryStore opt-in storeBlocks with O(1) 1-block updates and layout-keyed height hints, verify-before-write >4 MiB BlindRelay chunking, and >=90% wire byte savings at scale.',
    fix: 'Fix packages/plitejs/src/sync/wire/{chunking,skeleton,protocol,transport}.ts, packages/plitejs/src/sync/{server/server,client/writer,cloudflare/*,local/relay}.ts, or packages/plitejs/src/workspace/{skeleton-view,workspace,types,server/*,query/*,react/index}.ts and rerun pnpm check:chunked-sync-hydration-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/chunked-sync-hydration-invariants.ts',
      'packages/plitejs/src/sync/wire/chunking.ts',
      'packages/plitejs/src/sync/wire/skeleton.ts',
      'packages/plitejs/src/sync/wire/protocol.ts',
      'packages/plitejs/src/sync/wire/transport.ts',
      'packages/plitejs/src/sync/server/',
      'packages/plitejs/src/sync/client/writer.ts',
      'packages/plitejs/src/sync/client/writer-helpers.ts',
      'packages/plitejs/src/sync/cloudflare/storage.ts',
      'packages/plitejs/src/sync/cloudflare/room.ts',
      'packages/plitejs/src/sync/cloudflare/connections.ts',
      'packages/plitejs/src/sync/cloudflare/blind-relay.ts',
      'packages/plitejs/src/sync/local/relay.ts',
      'packages/plitejs/src/workspace/skeleton-view.ts',
      'packages/plitejs/src/workspace/workspace.ts',
      'packages/plitejs/src/workspace/types.ts',
      'packages/plitejs/src/workspace/socket-codec.ts',
      'packages/plitejs/src/workspace/server/',
      'packages/plitejs/src/workspace/coordinated-transport.ts',
      'packages/plitejs/src/workspace/query/',
      'packages/plitejs/src/workspace/react/index.ts'
    ),
  },
  {
    name: 'taint-legal-hold-crypto-shred-invariants',
    cores: 2,
    invariant:
      'Monotonic sensitivity-label join-semilattice and O(V+E) Tarjan SCC propagateTaint differential parity, #4/#13 sensitivity lens confinement with blocks.admitWrite no-declassify, #30 CapabilityToken clearance meet-semilattice attenuation and SyncServer final egress authority, transitive sensitivity propagation across #29 Calc (with value-cutoff invalidation), #20 Workspace Query SQL/FTS5/IVM, #34 Interchange, and #8 CloudSafe, non-shortenable Ed25519 WORM LegalHold vetoes across LocalOplog, SyncServer (Memory/Cloudflare/Postgres), BlindRelay, and BlobStore, NIST SP 800-88 Rev. 2 v2 write-once DEK cryptoShred with ShreddedEntryHeader preservation and anti-resurrection, offline EDiscoveryManifest/ComplianceLedger spoliation and omission verification, and deterministic v2 DEK budget (<25% storage, constant O(1) header delta, and zero extra WebCrypto ops across 1..64 blocks) hold.',
    fix: 'Fix packages/plitejs/src/{core/sensitivity*,calc/*,interchange/*,workspace/*,sync/wire/*,sync/local/*,sync/server/*,sync/cloudflare/*,sync/postgres/*} and rerun pnpm check taint-legal-hold-crypto-shred-invariants',
    affected: runsScript(
      'packages/plitejs/scripts/taint-legal-hold-crypto-shred-invariants.ts',
      'packages/plitejs/src/core/sensitivity.ts',
      'packages/plitejs/src/core/sensitivity-lens.ts',
      'packages/plitejs/src/core/lens.ts',
      'packages/plitejs/src/core/lens-runtime.ts',
      'packages/plitejs/src/calc/',
      'packages/plitejs/src/interchange/',
      'packages/plitejs/src/workspace/frontmatter-cloud-safe.ts',
      'packages/plitejs/src/workspace/workspace.ts',
      'packages/plitejs/src/workspace/query/',
      'packages/plitejs/src/workspace/blobs/',
      'packages/plitejs/src/sync/wire/capability.ts',
      'packages/plitejs/src/sync/wire/capability-scope.ts',
      'packages/plitejs/src/sync/wire/capability-lens.ts',
      'packages/plitejs/src/sync/wire/compliance-ledger.ts',
      'packages/plitejs/src/sync/wire/legal-hold.ts',
      'packages/plitejs/src/sync/wire/legal-hold-eval.ts',
      'packages/plitejs/src/sync/wire/crypto-shred.ts',
      'packages/plitejs/src/sync/wire/ediscovery.ts',
      'packages/plitejs/src/sync/local/',
      'packages/plitejs/src/sync/server/',
      'packages/plitejs/src/sync/cloudflare/',
      'packages/plitejs/src/sync/postgres/'
    ),
  },
  {
    name: 'mesh-sync-invariants',
    cores: 1,
    invariant:
      'Negentropy V1 additive mod 2^256 RBSR (frameSizeLimit-safe for BLE/WebRTC/LAN), Willow LengthyAuthorisedEntry metadata-before-payload gating (#30 capabilities/revocations, #41 erasure/WORM holds, #25 E2EE, #11 resumable blobs), and multi-region SyncServer peering preserve convergence, #15 outbox idempotency, and #30 revocation cutoffs.',
    fix: 'Fix packages/plitejs/src/sync/mesh/, packages/plitejs/src/sync/local/oplog.ts, or packages/plitejs/src/sync/server/{server,capability-auth}.ts and rerun pnpm check:mesh-sync-invariants',
    affected: runsScript(
      'packages/plitejs/scripts/mesh-sync-invariants.ts',
      'packages/plitejs/scripts/oracle-assertions.ts',
      'packages/plitejs/src/sync/mesh/',
      'packages/plitejs/src/sync/local/',
      'packages/plitejs/src/sync/server/',
      'packages/plitejs/src/sync/wire/capability-invocation.ts',
      'packages/plitejs/src/core/change/document-change.ts',
      'packages/platejs/src/sync/mesh/'
    ),
  },
  {
    name: 'provenance-capabilities-invariants',
    cores: 2,
    invariant:
      'Pure-TS WebCrypto did:key Ed25519 commit signatures, C2PA-shaped provenance assertions, Merkle-DAG depHashes + shallowRootHashes + baseAttestation, monotonic CapabilityToken attenuation chains + convergent G-Set revocations + causal revokedCutoff, audience-signed CapabilityInvocation proof-of-possession, SyncGrant.scope -> #4/#13 EditorLens enforcement (including authored internal records, projectRead preservation, custom projectionKey isolation, and live isGrantRevoked teardown), and verifiable HashChainDigest audit exports hold without escalation or forgery.',
    fix: 'Fix packages/plitejs/src/sync/wire/{did-key,provenance,capability,capability-lens,hash-chain}.ts, packages/plitejs/src/sync/local/{audit,oplog-format,oplog,plugin}.ts, or packages/plitejs/src/sync/server/{capability-auth,grant,server}.ts and rerun pnpm check:provenance-capabilities-invariants',
    affected: runsScript(
      'packages/plitejs/scripts/provenance-capabilities-invariants.ts',
      'packages/plitejs/src/sync/wire/did-key.ts',
      'packages/plitejs/src/sync/wire/provenance.ts',
      'packages/plitejs/src/sync/wire/capability.ts',
      'packages/plitejs/src/sync/wire/capability-lens.ts',
      'packages/plitejs/src/sync/wire/hash-chain.ts',
      'packages/plitejs/src/sync/wire/protocol.ts',
      'packages/plitejs/src/sync/local/',
      'packages/plitejs/src/sync/server/',
      'packages/plitejs/src/core/authored-runtime.ts',
      'packages/plitejs/src/core/lens-runtime.ts'
    ),
  },
  {
    name: 'markdown-bridge-invariants',
    cores: 2,
    invariant:
      'Native [[wikilink]]/![[embed]] round-trips and CommonMark non-interference, span-preserving Markdown untouched-byte invariants, 3-way disk-vs-CRDT convergence with non-Markdown root/frontmatter survival, single-authority folder locks, and unforgeable fail-closed CloudSafeReceipt checks hold.',
    fix: 'Fix packages/plitejs/src/workspace/{fs-adapter,authority-lock,frontmatter-cloud-safe,rebind-ids,fs-bridge}.ts or packages/platejs/src/{markdown,features/reference,workspace}/ and rerun pnpm check markdown-bridge-invariants',
    affected: runsScript(
      'packages/platejs/scripts/markdown-bridge-invariants.ts',
      'packages/plitejs/src/workspace/fs-adapter.ts',
      'packages/plitejs/src/workspace/authority-lock.ts',
      'packages/plitejs/src/workspace/frontmatter-cloud-safe.ts',
      'packages/plitejs/src/workspace/rebind-ids.ts',
      'packages/plitejs/src/workspace/fs-bridge.ts',
      'packages/plitejs/src/workspace/fs-bridge-helpers.ts',
      'packages/plitejs/src/workspace/fs-bridge-reconcile.ts',
      'packages/plitejs/src/workspace/fs-bridge-reconcile-disk.ts',
      'packages/plitejs/src/workspace/fs-bridge-reconcile-import.ts',
      'packages/platejs/src/markdown/lib/internal/markdownWikilinks.ts',
      'packages/platejs/src/markdown/lib/internal/markdownSpans.ts',
      'packages/platejs/src/features/reference/lib/BaseReferencePlugin.ts',
      'packages/platejs/src/workspace/index.ts'
    ),
  },
  {
    name: 'sync-simulation',
    cores: 4,
    invariant:
      'Multi-tab sync converges across crashes, lost receipts, checkpoints, projected views, leases, grants, CAS heads, and authored proposals while hitting all witness floors.',
    fix: 'Fix packages/plitejs/src/sync/; debug with pnpm check:sync-simulation --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/sync-simulation.ts',
      'packages/plitejs/scripts/check-harness.ts',
      'packages/plitejs/test/support/sync-world.ts'
    ),
  },
  {
    name: 'authored-recording',
    cores: 8,
    optIn: '--audit',
    invariant:
      'Commands recorded in Suggesting/Editing accept to plain-editor output, reject to before, undo/redo cleanly, and keep the review ledger equal to the kernel.',
    fix: "Fix authored recording in packages/plitejs/src/authored/; debug with pnpm check:authored-recording --case='<id>' and shrink baseline with --lower",
    affected: runsScript(
      'packages/plitejs/scripts/authored-recording-order.ts',
      'packages/plitejs/scripts/authored-recording-order',
      'packages/plitejs/scripts/authored-documents',
      'packages/plitejs/scripts/check-harness',
      'packages/plitejs/scripts/letter-commands',
      'packages/plitejs/test/support/',
      'tooling/scripts/finding-baseline.mjs'
    ),
  },
  {
    name: 'undo-redo-history',
    cores: 4,
    optIn: '--audit',
    invariant:
      'Undo/redo restores exact document and caret across grouping modes, remote edits, and JSON history restore.',
    fix: "Fix packages/plitejs/src/history/; debug with pnpm check:undo-redo-history --case='<id>' and shrink baseline with --lower",
    affected: runsScript(
      'packages/plitejs/scripts/undo-redo-history.ts',
      'packages/plitejs/scripts/undo-redo-history',
      'packages/plitejs/scripts/authored-documents',
      'packages/plitejs/scripts/check-harness',
      'packages/plitejs/scripts/letter-commands',
      'packages/plitejs/test/support/',
      'tooling/scripts/finding-baseline.mjs'
    ),
  },
  {
    name: 'delete-paste-ranges',
    cores: 4,
    optIn: '--audit',
    invariant:
      'Exhaustive delete, paste, cut, typing, Return, and bold ranges keep outside text, read-only guards, required titles, canonical schema, and single-step undo.',
    fix: "Fix packages/plitejs range/delete/paste modules; debug with pnpm check:delete-paste-ranges --case='<id>' and shrink baseline with --lower",
    affected: runsScript(
      'packages/plitejs/scripts/delete-paste-ranges.ts',
      'packages/plitejs/scripts/delete-paste-ranges',
      'packages/plitejs/scripts/authored-documents',
      'packages/plitejs/scripts/check-harness',
      'packages/plitejs/test/support/',
      'tooling/scripts/finding-baseline.mjs'
    ),
  },
].map(invariantStep);
