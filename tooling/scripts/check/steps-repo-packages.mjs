import { TEST_TIMEOUT_MS } from '../../config/test-suites.mjs';
import { hasPrivateHalf } from '../private-files.mjs';
import {
  CODE,
  gauntletReach,
  root,
  runsScript,
  source,
  TEST,
  touches,
} from './affected.mjs';
import { ENSURE_PLATEJS_DIST_INPUTS } from './targets.mjs';

const isAiExampleValueFile = (file) =>
  /^apps\/www\/src\/registry\/examples\/values\/.*-value\.tsx?$/u.test(file) &&
  !/(?:huge|demo-values)/u.test(file);

const codecsSourceAffected = gauntletReach({
  dir: 'tooling/gauntlet/codecs',
  extraPaths: [
    'tooling/gauntlet/codecs/',
    'packages/platejs/package.json',
    '.nvmrc',
  ],
  inlineScripts: ['tooling/gauntlet/codecs/lib/build.mjs'],
  scanTsPathsInInline: true,
});

const wsDbProdMatch = (files) =>
  files.some(
    (file) =>
      !TEST.test(file) &&
      (file.startsWith('packages/platejs/src/workspace/') ||
        file.startsWith('packages/platejs/src/database/'))
  );

const vnextDagAffected = touches(
  'packages/platejs/src/',
  'packages/platejs/package.json',
  'packages/platejs/scripts/build-vnext.mjs',
  'packages/platejs/scripts/build-initializers.mjs',
  'packages/platejs/scripts/subpath-source-map.json',
  'packages/platejs/tsconfig.json',
  'pnpm-lock.yaml',
  'tooling/scripts/check-vnext-dag.mjs',
  'tooling/scripts/vnext-dag/',
  'tooling/scripts/verify-vnext-benchmarks.mjs',
  'tooling/scripts/vnext-wavea-bundles.mjs',
  'tooling/scripts/vnext-esbuild.mjs',
  'tooling/scripts/vnext-esbuild/',
  'tooling/scripts/vnext-ratchet.json'
);

export const steps = [
  {
    name: 'source-sprawl',
    land: true,
    lane: 'packages',
    preflight: true,
    quick: true,
    run: 'node tooling/scripts/check-source-sprawl.mjs',
    fix: 'Name files by responsibility, split oversized files, consolidate domain folders, or cut subsystem/registry monolith LOC. Run node tooling/scripts/check-source-sprawl.mjs --lower after cuts.',
    invariant:
      'Production platejs source adds no numbered shards, files over 1,200 lines, or split domains, stays within layer LOC and totalSrcLoc caps, and apps/www/src/registry adds no new >1,200-LOC files or monolith growth.',
    affected: touches(
      'apps/www/src/registry/',
      'packages/platejs/src/',
      'tooling/scripts/check-source-sprawl.mjs',
      'tooling/scripts/source-sprawl-baseline.json'
    ),
    key: [],
  },
  {
    name: 'vnext-dag',
    land: true,
    lane: 'packages',
    partOf: 'vnext-dag-budgets',
    preflight: true,
    quick: true,
    run: 'node tooling/scripts/check-vnext-dag.mjs',
    fix: 'Fix unidirectional Layer 0-4 DAG or no-edge legacy bridge violations under packages/platejs/src and rerun node tooling/scripts/check-vnext-dag.mjs',
    invariant:
      'platejs vNext enforces a unidirectional Layer 0 to 4 import DAG, sideEffects: false, export source-map parity, DOM/React-free core/static/history closures, single-host guard, and zero import edges between legacy plitejs/platejs and vnext.',
    affected: vnextDagAffected,
    key: [],
  },
  {
    name: 'vnext-dag-budgets',
    land: true,
    lane: 'packages',
    preflight: true,
    quick: true,
    run: 'node tooling/scripts/check-vnext-dag.mjs --wave-a',
    fix: 'Trim the offending packages/platejs/src bundle closure or LOC growth to stay within tooling/scripts/vnext-ratchet.json (or fix Wave A entry/DAG errors) and rerun node tooling/scripts/check-vnext-dag.mjs --wave-a',
    invariant:
      'platejs vNext enforces Layer 0 to 4 DAG, DOM/React-free closures, Wave A production browser bundle budgets, and substrate/total src LOC ratchets within tooling/scripts/vnext-ratchet.json.',
    affected: vnextDagAffected,
    key: [],
  },
  {
    name: 'vnext-behavioral',
    land: true,
    lane: 'packages',
    preflight: true,
    quick: true,
    run: 'node tooling/scripts/verify-golden-behavioral.mjs && node tooling/scripts/verify-vnext-types.mjs',
    fix: 'Fix vNext golden behavioral parity, P0 regressions, or nominal PluginHandle TS7056/TS2589 type regressions and rerun node tooling/scripts/verify-golden-behavioral.mjs && node tooling/scripts/verify-vnext-types.mjs',
    invariant:
      'platejs passes deterministic golden behavioral and P0 regressions plus 100/1000-plugin nominal declaration emit without TS7056/TS2589.',
    affected: (files) =>
      touches(
        'packages/platejs/package.json',
        'packages/platejs/scripts/subpath-source-map.json',
        'config/plate-source-aliases.ts',
        'config/workspace-source-entries.mjs',
        'tooling/scripts/golden-behavioral/',
        'tooling/scripts/verify-golden-behavioral.mjs',
        'tooling/scripts/verify-vnext-types.mjs'
      )(files) ||
      files.some(
        (file) => file.startsWith('packages/platejs/src/') && !TEST.test(file)
      ),
    key: [],
  },
  {
    name: 'kernel-contract',
    land: true,
    lane: 'packages',
    preflight: true,
    private: true,
    run: 'node tooling/gauntlet/kernel/contract/check.mjs',
    fix: 'Fix kernel file layout, layer imports, exported symbols, or TypeScript 5/7 declaration errors and rerun node tooling/gauntlet/kernel/contract/check.mjs',
    invariant:
      'packages/platejs/src/kernel obeys layer import boundaries, <=1,200 LOC, zero any, exact model/view/log exports, and clean TypeScript 5 & 7 declarations.',
    affected: touches(
      'packages/platejs/src/kernel/',
      'tooling/gauntlet/kernel/contract/',
      'tooling/gauntlet/kernel/harness/bundle.mjs',
      'tooling/scripts/vnext-esbuild.mjs',
      'tooling/scripts/vnext-esbuild/'
    ),
    key: [],
  },
  {
    name: 'kernel-bundles',
    land: true,
    lane: 'packages',
    preflight: true,
    private: true,
    quick: true,
    run: 'node tooling/gauntlet/kernel/bundles.mjs',
    fix: 'Trim kernel bundle growth or remove unintended cross-layer imports under packages/platejs/src/kernel and rerun node tooling/gauntlet/kernel/bundles.mjs',
    invariant:
      'Kernel local, undo, view, model, and log browser bundles stay within gzip budgets and never retain forbidden layers.',
    affected: gauntletReach({
      entries: ['tooling/gauntlet/kernel/bundles.mjs'],
      extraPaths: [
        'packages/platejs/package.json',
        'tooling/gauntlet/kernel/bundles.mjs',
        'tooling/scripts/vnext-esbuild.mjs',
        'tooling/scripts/vnext-esbuild/',
        'tooling/scripts/vnext-ratchet.json',
        'tooling/scripts/vnext-wavea-bundles.mjs',
      ],
      inlineScripts: ['tooling/gauntlet/kernel/bundles.mjs'],
    }),
    key: [],
  },
  {
    name: 'perf-work-counts',
    land: true,
    lane: 'packages',
    preflight: true,
    private: true,
    quick: true,
    run: 'bun test packages/platejs/src/core/__tests__/perf-work-counts.spec.ts',
    fix: 'Eliminate O(n) document scans or uncached plugin rebuilds in packages/platejs/src and rerun bun test packages/platejs/src/core/__tests__/perf-work-counts.spec.ts',
    invariant:
      'Core editor typing, splitting, erasing, undo/redo, table edits, multi-editor plugin sharing, and value export hold deterministic O(1) work-count budgets.',
    affected: runsScript(
      'packages/platejs/src/core/__tests__/perf-work-counts.spec.ts',
      'packages/platejs/src/core/',
      'packages/platejs/src/kernel/'
    ),
    key: [],
  },
  {
    name: 'kernel-gauntlet-quick',
    land: false,
    lane: 'packages',
    cores: 4,
    private: true,
    run: 'node tooling/gauntlet/kernel/run.mjs quick --no-nested',
    fix: 'Fix the failing kernel behavioral, checkpoint, work-count, or settlement regression and rerun node tooling/gauntlet/kernel/run.mjs quick --no-nested',
    invariant:
      'Kernel behavioral laws, checkpoints, work counts, and seeded settlement sessions pass.',
    affected: gauntletReach({
      dir: 'tooling/gauntlet/kernel',
      extraPaths: [
        'packages/platejs/package.json',
        'packages/platejs/src/kernel/',
        'tooling/gauntlet/kernel/',
        'tooling/scripts/vnext-esbuild.mjs',
        'tooling/scripts/vnext-esbuild/',
        'tooling/scripts/vnext-ratchet.json',
        'tooling/scripts/vnext-wavea-bundles.mjs',
      ],
    }),
    key: [],
  },
  {
    name: 'gauntlet-fault-anchors',
    land: true,
    lane: 'packages',
    preflight: true,
    private: true,
    quick: true,
    run: 'node tooling/gauntlet/check-fault-anchors.mjs',
    fix: 'Update the drifted planted fault `from` anchor in tooling/gauntlet/ and rerun node tooling/gauntlet/check-fault-anchors.mjs',
    invariant:
      'Every planted fault anchor across kernel-browser, kernel-mutants, decorations, and workspace-database matches its target product source exactly once.',
    affected: gauntletReach({
      extraPaths: [
        'tooling/gauntlet/check-fault-anchors.mjs',
        'tooling/gauntlet/decorations/faults.mjs',
        'tooling/gauntlet/kernel/browser/',
        'tooling/gauntlet/kernel/harness/bundle.mjs',
        'tooling/gauntlet/kernel/mutants.mjs',
        'tooling/gauntlet/workspace-database/mutants.mjs',
        'tooling/scripts/local-ci-locks.mjs',
        'tooling/scripts/shared-playwright-browser.mjs',
        'tooling/scripts/shared-playwright-browser/',
        'tooling/scripts/vnext-esbuild.mjs',
        'tooling/scripts/vnext-esbuild/',
      ],
      faultFiles: [
        'tooling/gauntlet/decorations/faults.mjs',
        'tooling/gauntlet/kernel/browser/run.mjs',
        'tooling/gauntlet/kernel/mutants.mjs',
        'tooling/gauntlet/workspace-database/mutants.mjs',
      ],
      faultTargetsOnly: true,
    }),
    key: [],
  },
  {
    name: 'codecs-gauntlet-quick',
    land: true,
    lane: 'packages',
    light: true,
    private: true,
    quick: true,
    cores: 4,
    run: 'node tooling/gauntlet/codecs/run.mjs --quick',
    fix: 'Fix the failing Markdown, HTML, or clipboard-trust codec regression and rerun node tooling/gauntlet/codecs/run.mjs --quick',
    invariant:
      'Deterministic pre-land codec canary: Plate Markdown, HTML, MDX, live, stream, save, and clipboard-trust codecs match independent CommonMark, GFM, remark, MDX, parse5, and security oracles.',
    affected: codecsSourceAffected,
    key: [],
  },
  {
    name: 'codecs-gauntlet',
    lane: 'packages',
    private: true,
    cores: 4,
    run: 'node tooling/gauntlet/codecs/run.mjs',
    fix: 'Fix the failing Markdown, HTML, or static codec suite and rerun node tooling/gauntlet/codecs/run.mjs',
    invariant:
      'Plate Markdown, HTML, and static codecs match independent CommonMark, GFM, remark, MDX, parse5, and platform URL parsers across spec, random round-trip, save, stream, live, security policy, and clipboard-trust suites.',
    affected: (files, retargeted, versions) =>
      touches('content/docs/')(files) ||
      codecsSourceAffected(files, retargeted, versions),
    ignoredReads: ['docs/plans/artifacts/codec-gauntlet/'],
    key: [],
  },
  {
    name: 'ai-bundles',
    land: true,
    lane: 'packages',
    preflight: true,
    private: true,
    quick: true,
    run: 'node tooling/gauntlet/ai/bundles.mjs --strict',
    fix: 'Trim AI bundle growth or forbidden module leaks under packages/platejs/src and rerun node tooling/gauntlet/ai/bundles.mjs --strict',
    invariant:
      'Plate editor AI, Copilot, lens, and authored browser bundles stay within strict zero-bridge gzip caps and retain no forbidden modules.',
    affected: gauntletReach({
      entries: ['tooling/gauntlet/ai/bundles.mjs'],
      extraPaths: [
        'packages/platejs/package.json',
        'tooling/gauntlet/ai/bundles.mjs',
        'tooling/scripts/vnext-esbuild.mjs',
        'tooling/scripts/vnext-esbuild/',
      ],
      inlineScripts: ['tooling/gauntlet/ai/bundles.mjs'],
    }),
    key: [],
  },
  {
    name: 'ai-gauntlet-quick',
    land: true,
    lane: 'packages',
    light: true,
    private: true,
    quick: true,
    cores: 4,
    run: 'node tooling/gauntlet/ai/run.mjs --quick',
    fix: 'Fix the failing AI, Copilot, lens, authored review, or zero-replay overlay regression and rerun node tooling/gauntlet/ai/run.mjs --quick',
    invariant:
      'Deterministic pre-land AI gauntlet canary: Plate editor AI, Copilot caret, inline atom preservation, lens confinement, authored review, synced room, and zero-replay overlay invariants pass in <5s.',
    affected: gauntletReach({
      dir: 'tooling/gauntlet/ai',
      extraPaths: ['packages/platejs/package.json', 'tooling/gauntlet/ai/'],
      productRoots: ['packages/platejs/src/'],
    }),
    key: [],
  },
  {
    name: 'ai-gauntlet',
    lane: 'packages',
    alone: 'runs timing-sensitive AI scale and room gauntlet checks',
    cores: 4,
    private: true,
    run: 'node tooling/gauntlet/ai/run.mjs',
    fix: 'Fix the failing AI gauntlet suite and rerun node tooling/gauntlet/ai/run.mjs',
    invariant:
      'Plate editor AI, lens, authored review, and safety modules pass the full adversarial AI gauntlet.',
    affected: gauntletReach({
      dir: 'tooling/gauntlet/ai',
      extraDirs: [
        {
          dir: 'apps/www/src/registry/examples/values',
          filter: isAiExampleValueFile,
        },
      ],
      extraMatch: (files) => files.some(isAiExampleValueFile),
      extraPaths: [
        'content/docs/',
        'packages/platejs/package.json',
        'tooling/gauntlet/ai/',
      ],
      productRoots: ['packages/platejs/src/', 'apps/www/src/registry/'],
    }),
    key: [],
  },
  {
    name: 'decorations-bundles',
    land: true,
    lane: 'packages',
    preflight: true,
    private: true,
    quick: true,
    run: 'node tooling/gauntlet/decorations/run.mjs bundles --laws-only --no-nested',
    fix: 'Keep bare editors under publicDom gzip cap without pulling core/lanes or core/looks before a decoration plugin brings them, then rerun node tooling/gauntlet/decorations/run.mjs bundles --laws-only --no-nested',
    invariant:
      'Bare editors stay within publicDom gzip cap and pull zero decoration lane engine modules until a plugin brings them.',
    affected: gauntletReach({
      entries: [
        'tooling/gauntlet/decorations/run.mjs',
        'tooling/gauntlet/decorations/harness.mjs',
        'tooling/gauntlet/decorations/laws/bundles.mjs',
      ],
      extraPaths: [
        'packages/platejs/package.json',
        'tooling/gauntlet/decorations/',
        'tooling/scripts/vnext-esbuild.mjs',
        'tooling/scripts/vnext-esbuild/',
        'tooling/scripts/vnext-ratchet.json',
      ],
      inlineScripts: ['tooling/gauntlet/decorations/laws/bundles.mjs'],
    }),
    key: [],
  },
  {
    name: 'decorations-gauntlet',
    lane: 'packages',
    cores: 8,
    reads: ['packages/platejs/dist'],
    private: true,
    run: 'node tooling/gauntlet/decorations/run.mjs --laws-only --no-nested',
    fix: 'Fix the failing decoration law and rerun node tooling/gauntlet/decorations/run.mjs --laws-only --no-nested [law]',
    invariant:
      'Bare editors and paged apps stay within their bundle caps without pulling the lane engine before a plugin brings it. Live Comments, Find, Lint and Diagnostics paint without splitting DOM text, dense canvas respects backgrounds, transforms, zoom and IME, RangeLayer tracks two-peer edits, static output stays faithful, and accessibility navigation, live announcements and opt-in Review Accessibility Mode hold across Chromium, Firefox and WebKit.',
    affected: gauntletReach({
      dir: 'tooling/gauntlet/decorations',
      extraPaths: [
        'apps/www/src/registry/components/editor/',
        'packages/platejs/package.json',
        'packages/platejs/src/authored/draw.ts',
        'packages/platejs/src/markdown/live/decorations.ts',
        'packages/platejs/src/pagination/react/looks.ts',
        'packages/platejs/src/sync/react/plugin.tsx',
        'private-apps/space/apps/web/tests/e2e/comment-history.spec.ts',
        'tooling/gauntlet/decorations/',
        'tooling/gauntlet/kernel/bundles.mjs',
        'tooling/gauntlet/pagination/bundles.mjs',
        'tooling/scripts/shared-playwright-browser.mjs',
        'tooling/scripts/shared-playwright-browser/',
        'tooling/scripts/vnext-esbuild.mjs',
        'tooling/scripts/vnext-esbuild/',
        'tooling/scripts/vnext-ratchet.json',
        ...ENSURE_PLATEJS_DIST_INPUTS,
      ],
      faultFiles: ['tooling/gauntlet/decorations/faults.mjs'],
      inlineScripts: ['tooling/gauntlet/decorations/laws/bundles.mjs'],
    }),
    key: [],
  },
  {
    name: 'decorations-faults',
    lane: 'packages',
    cores: 8,
    private: true,
    run: 'node tooling/gauntlet/decorations/run.mjs --faults-only --no-nested',
    fix: 'Repair the failing planted decoration fault or its law in tooling/gauntlet/decorations/ and rerun node tooling/gauntlet/decorations/run.mjs --faults-only --no-nested',
    invariant:
      'Every planted fault in the decorations gauntlet fails its paired law.',
    affected: touches(
      'tooling/gauntlet/decorations/',
      'tooling/gauntlet/kernel/harness/bundle.mjs',
      'tooling/scripts/decorations-owners.mjs',
      'tooling/scripts/shared-playwright-browser.mjs',
      'tooling/scripts/shared-playwright-browser/',
      'tooling/scripts/vnext-esbuild.mjs',
      'tooling/scripts/vnext-esbuild/'
    ),
    // Product sources mutated by faults and vnext-ratchet.json are gated by decorations-gauntlet;
    // fault anchors are gated pre-land by gauntlet-fault-anchors.
    readsCoveredBy: ['decorations-gauntlet'],
    key: [],
  },
  {
    name: 'pagination-bundles',
    land: true,
    lane: 'packages',
    preflight: true,
    private: true,
    quick: true,
    run: 'node tooling/gauntlet/pagination/bundles.mjs --sources-only',
    fix: 'Trim paged app bundle growth or remove pagination/page-chrome leaks from non-paged apps, then rerun node tooling/gauntlet/pagination/bundles.mjs --sources-only',
    invariant:
      'Paged apps stay within the source bundle cap and non-paged apps pull 0 B of pagination/ or page-chrome/.',
    affected: gauntletReach({
      entries: ['tooling/gauntlet/pagination/bundles.mjs'],
      extraPaths: [
        'packages/platejs/package.json',
        'tooling/gauntlet/pagination/bundles.mjs',
        'tooling/scripts/vnext-esbuild.mjs',
        'tooling/scripts/vnext-esbuild/',
      ],
      inlineScripts: ['tooling/gauntlet/pagination/bundles.mjs'],
    }),
    key: [],
  },
  {
    name: 'pagination-gauntlet',
    lane: 'packages',
    cores: 8,
    reads: ['packages/platejs/dist'],
    private: true,
    run: 'node tooling/gauntlet/pagination/bundles.mjs --built-only && node tooling/gauntlet/pagination/run.mjs',
    fix: 'Fix the failing built page bundle budget or law and rerun node tooling/gauntlet/pagination/bundles.mjs --built-only && node tooling/gauntlet/pagination/run.mjs [law]',
    invariant:
      'Built packages keep paged apps within bundle budget and non-paged apps free of pagination/ and page-chrome/. Page cuts, editing, selection, notes, tables, spreads, virtual rows, print and work counts hold in Chromium, WebKit and Firefox.',
    affected: gauntletReach({
      dir: 'tooling/gauntlet/pagination',
      entries: ['packages/platejs/scripts/pagination-solver-invariants.ts'],
      extraPaths: [
        'apps/www/public/books/pride-and-prejudice.json',
        'apps/www/public/fonts/Inter-Bold.ttf',
        'packages/platejs/package.json',
        'packages/platejs/scripts/pagination-solver-invariants.ts',
        'tooling/gauntlet/pagination/',
        'tooling/scripts/shared-playwright-browser.mjs',
        'tooling/scripts/shared-playwright-browser/',
        'tooling/scripts/vnext-esbuild.mjs',
        'tooling/scripts/vnext-esbuild/',
        ...ENSURE_PLATEJS_DIST_INPUTS,
      ],
      inlineScripts: ['tooling/gauntlet/pagination/bundles.mjs'],
    }),
    ignoredReads: ['packages/platejs/dist/'],
    key: [],
  },
  {
    name: 'ws-db-bundles',
    land: true,
    lane: 'packages',
    preflight: true,
    private: true,
    quick: true,
    run: 'node tooling/gauntlet/workspace-database/bundles.mjs --strict',
    fix: 'Trim Workspace/Database bundle growth, remove forbidden edge imports or eval/new Function, or split >1,200-LOC files, then rerun node tooling/gauntlet/workspace-database/bundles.mjs --strict',
    invariant:
      'Every Workspace and Database entry stays within strict bundle caps, respects edge boundaries, and keeps production files <=1,200 LOC without eval/new Function.',
    affected: gauntletReach({
      entries: ['tooling/gauntlet/workspace-database/bundles.mjs'],
      extraMatch: wsDbProdMatch,
      extraPaths: [
        'packages/platejs/package.json',
        'tooling/gauntlet/workspace-database/bundles.mjs',
        'tooling/scripts/vnext-esbuild.mjs',
        'tooling/scripts/vnext-esbuild/',
      ],
      inlineScripts: ['tooling/gauntlet/workspace-database/bundles.mjs'],
    }),
    key: [],
  },
  {
    name: 'ws-db-gauntlet',
    lane: 'packages',
    cores: 4,
    reads: ['packages/platejs/dist'],
    private: true,
    run: 'node tooling/gauntlet/workspace-database/contract/check.mjs && node tooling/gauntlet/workspace-database/run.mjs --laws-only',
    fix: 'Fix the failing Workspace or Database public type or law and rerun node tooling/gauntlet/workspace-database/contract/check.mjs && node tooling/gauntlet/workspace-database/run.mjs --laws-only [script[:law,law]]. Add --write to the contract check after an intended change of the public names.',
    invariant:
      'Workspace and Database entries export their listed names and compile for strict TypeScript 5 and 7 apps. Views match a brute-force oracle with bounded work, moves undo next to peers, front matter and formulas stay exact, and sync, ZIP, query and redaction refuse what they must.',
    affected: gauntletReach({
      dir: 'tooling/gauntlet/workspace-database',
      extraMatch: wsDbProdMatch,
      extraPaths: [
        'packages/platejs/package.json',
        'tooling/gauntlet/workspace-database/',
        'tooling/scripts/vnext-esbuild.mjs',
        'tooling/scripts/vnext-esbuild/',
        ...ENSURE_PLATEJS_DIST_INPUTS,
      ],
      inlineScripts: ['tooling/gauntlet/workspace-database/bundles.mjs'],
    }),
    ignoredReads: ['packages/platejs/dist/'],
    key: [],
  },
  {
    name: 'ws-db-faults',
    lane: 'packages',
    cores: 4,
    private: true,
    run: 'node tooling/gauntlet/workspace-database/run.mjs --faults-only',
    fix: 'Repair the failing planted Workspace/Database mutant or its law in tooling/gauntlet/workspace-database/ and rerun node tooling/gauntlet/workspace-database/run.mjs --faults-only',
    invariant:
      'Every planted fault in the Workspace/Database gauntlet makes its paired law fail.',
    affected: touches('tooling/gauntlet/workspace-database/'),
    key: [],
  },
  {
    name: 'bench-targets',
    land: false,
    lane: 'non-gating',
    private: true,
    run: 'pnpm bench:targets:check',
    fix: 'Fix benchmarks/targets/slate-v2.json schema/targets and rerun pnpm bench:targets:check',
    invariant:
      'Benchmark target definitions in benchmarks/targets/slate-v2.json are valid.',
    affected: touches('benchmarks/targets/slate-v2.json'),
    key: [],
  },
  {
    name: 'public-types',
    land: true,
    lane: 'packages',
    cores: 4,
    reads: ['packages/platejs/dist'],
    private: true,
    run: 'pnpm check:public-types',
    fix: 'Fix packed platejs declaration leaks, TypeScript 5 consumer errors, conditional #imports, package.json dependencies/imports, or release runtime identity assertions and rerun pnpm check:public-types',
    invariant:
      'Built and packed platejs declarations emit cleanly without private or unexported symbols, compile under TypeScript 5, pass the release runtime identity contract, match package.json dependencies/#imports, bundle with zero optional peers, and resolve all conditional #imports.',
    affected: (files) =>
      files.some(
        (file) =>
          (file.startsWith('packages/platejs/src/') && !TEST.test(file)) ||
          file === 'packages/platejs/package.json' ||
          file === 'packages/platejs/tsconfig.json' ||
          file === 'packages/platejs/LICENSE' ||
          file === 'packages/platejs/README.md' ||
          file === 'packages/platejs/THIRD_PARTY_NOTICES.md' ||
          file === 'packages/platejs/scripts/build-vnext.mjs' ||
          file === 'packages/platejs/scripts/build-initializers.mjs' ||
          file === 'packages/platejs/scripts/subpath-source-map.json' ||
          file === 'packages/platejs/scripts/platform-source-map.json' ||
          file.startsWith('tooling/entrypoints/') ||
          file === 'tooling/scripts/ensure-platejs-dist.mjs' ||
          file === 'tooling/scripts/check-declaration-consumer.mjs' ||
          file === 'tooling/scripts/check-declaration-consumer.helpers.mjs' ||
          file === 'tooling/scripts/consumer-bundle-parsers.mjs' ||
          file.startsWith('tooling/scripts/consumer-bundle/') ||
          file === 'tooling/scripts/release-artifacts/consumer-sources.mjs' ||
          file === 'tooling/scripts/release-artifacts/edge-safe-audit.mjs' ||
          file === 'tooling/scripts/release-artifacts/package-audit-core.mjs' ||
          file === 'tooling/scripts/release-artifacts/readme-audit.mjs' ||
          file ===
            'tooling/scripts/release-artifacts/readme-docs-audit-exports.mjs' ||
          file ===
            'tooling/scripts/release-artifacts/readme-docs-audit-references.mjs' ||
          file === 'tooling/scripts/release-artifacts/release-utils.mjs' ||
          file === 'tooling/scripts/release-artifacts/release-utils-fs.mjs' ||
          file ===
            'tooling/scripts/release-artifacts/release-utils-process.mjs' ||
          file === 'tooling/scripts/release-artifacts/specifiers.mjs' ||
          file === 'tooling/scripts/vnext-esbuild.mjs' ||
          file.startsWith('tooling/scripts/vnext-esbuild/') ||
          file === 'tooling/scripts/vnext-ratchet.json'
      ),
    ignoredReads: ['packages/platejs/dist/'],
    key: [],
    filesOnly: true,
  },
  {
    name: 'cli-test',
    lane: 'packages',
    cores: 4,
    reads: ['packages/platejs/dist', 'packages/cli/dist'],
    holds: ['apps/www/.registry-build'],
    private: true,
    // The CLI tests pack @platejs/cli and compile/run editors against built platejs dist.
    run: `node tooling/scripts/run-cli-test.mjs --timeout=${TEST_TIMEOUT_MS}`,
    fix: 'Fix @platejs/cli or package dist regressions and rerun pnpm check cli-test',
    invariant:
      'Packed @platejs/cli compiles and runs editors against built platejs dist.',
    affected: touches(
      'packages/cli/',
      'packages/platejs/',
      'tooling/scripts/ensure-platejs-dist.mjs',
      'tooling/scripts/isolated-tmpdir.mjs',
      'tooling/scripts/run-cli-test.mjs'
    ),
    // CLI acceptance tests invoke ensure-registry.mjs, whose tracked inputs are owned by www-registry.
    readsCoveredBy: ['www-registry'],
    // Built dist outputs are rebuilt from tracked sources by ensure-platejs-dist.mjs / run-cli-test.mjs.
    ignoredReads: ['packages/platejs/dist/', 'packages/cli/dist/'],
    key: [],
  },
  {
    name: 'react-compiler-contract',
    land: true,
    lane: 'www',
    quick: true,
    run: 'node tooling/scripts/check-react-compiler-contract.mjs --check',
    fix: 'Use "use no memo" in static renderers, remove manual React.memo/displayName assignments, move render-time state reads into selectors or handlers, or align React 19 config, then rerun node tooling/scripts/check-react-compiler-contract.mjs --check',
    invariant:
      'Static kit renderers run outside React without injected cache hooks. Copied registry components avoid manual React.memo, displayName assignments, and render-time editor/plugin state reads. Compiler configs and manifests stay aligned on React 19.',
    affected: (files) =>
      touches(
        'apps/www/next.config.ts',
        'apps/browser-harness/next.config.ts',
        'oxlint.config.ts',
        'pnpm-lock.yaml',
        'tooling/scripts/check-react-compiler-contract',
        'tooling/scripts/react-compiler-contract-'
      )(files) ||
      files.some(
        (file) =>
          /(?:^|\/)package\.json$/u.test(file) &&
          !file.startsWith('apps/www/public/') &&
          !file.startsWith('docs/transplant/')
      ) ||
      files.filter(
        (file) =>
          file.startsWith('apps/www/src/registry/') && /\.tsx?$/u.test(file)
      ),
    key: [],
  },
  {
    name: 'core-audits',
    lane: 'packages',
    private: true,
    run: 'pnpm check:core',
    fix: 'Fix the failing sub-audit printed above and rerun pnpm check:core',
    invariant:
      'Core package kit exports, contract test reachability, and Plate docs code contracts pass.',
    affected: (files) =>
      source(files) ||
      touches(
        'content/docs/',
        'skills/plate/',
        'tooling/scripts/doc-contracts/'
      )(files) ||
      files.some((file) => /^packages\/[^/]+\/README\.md$/u.test(file)),
    key: [],
  },
  {
    name: 'release-artifacts',
    lane: 'packages',
    cores: 8,
    reads: ['packages/platejs/dist', 'packages/cli/dist'],
    after: ['public-types'],
    run: hasPrivateHalf(root)
      ? `bun tooling/scripts/ensure-platejs-dist.mjs --release-packages && sh -c '(bun tooling/scripts/check-release-artifacts.mjs) & p1=$!; (bun tooling/scripts/measure-browser-handle.mjs --skip-build) & p2=$!; wait "$p1"; s1=$?; wait "$p2"; s2=$?; [ "$s1" -eq 0 ] && [ "$s2" -eq 0 ]'`
      : 'bun tooling/scripts/ensure-platejs-dist.mjs --release-packages && bun tooling/scripts/check-release-artifacts.mjs',
    fix: 'Fix packed tarball exports, dependencies, consumer declarations, or browser handle budget and rerun pnpm release:check:packages',
    invariant:
      'Packed workspace tarballs match declared exports, exact runtime/type dependencies, CJS/ESM peer closures, and browser handle size budgets.',
    affected: (files) =>
      touches(
        'apps/www/scripts/build-api-reference.mts',
        'apps/www/scripts/build-api-reference/',
        'apps/www/scripts/build-component-props.mts',
        'apps/www/scripts/build-component-props/',
        'apps/www/src/generated/spec-evidence-manifest.json',
        'apps/www/src/lib/docs-index-annotations.ts',
        'apps/www/src/lib/docs-markdown.ts',
        'apps/www/src/lib/docs-markdown-tokens.ts',
        'apps/www/src/lib/docs-reference-markdown.ts',
        'apps/www/src/lib/docs-reference-types.ts',
        'apps/www/src/previews/manifest.ts',
        'content/docs/',
        'skills/plate/',
        'tooling/entrypoints/',
        'tooling/scripts/build-bun-package.mjs',
        'tooling/scripts/build-package-docs.mjs',
        'tooling/scripts/package-docs-cache.mjs',
        'tooling/scripts/package-docs-render.mjs',
        'tooling/scripts/check-release-artifacts.mjs',
        'tooling/scripts/ensure-platejs-dist.mjs',
        'tooling/scripts/release-artifacts/',
        'tooling/scripts/docs-sources.mjs',
        'tooling/scripts/measure-browser-handle.mjs',
        'tooling/scripts/plate-facade-diffs.mjs',
        'tooling/scripts/vnext-esbuild.mjs',
        'tooling/scripts/vnext-esbuild/',
        'tooling/scripts/vnext-ratchet.json'
      )(files) ||
      files.some(
        (file) =>
          /^packages\/[^/]+\/(?:package\.json$|README\.md$|THIRD_PARTY_NOTICES\.md$|build\.mjs$|scripts\/|src\/)/u.test(
            file
          ) && !TEST.test(file)
      ),
  },
  {
    name: 'knip',
    land: true,
    lane: 'packages',
    preflight: true,
    run: 'node tooling/scripts/check-knip.mjs',
    fix: 'Delete unused files, exports, types, or dependencies (or run node tooling/scripts/check-knip.mjs --lower after cleaning existing baseline entries)',
    invariant:
      'Published platejs source never grows unused files, exports, types, or dependencies beyond knip-baseline.json.',
    affected: touches(
      'packages/platejs/package.json',
      'packages/platejs/scripts/build-vnext.mjs',
      'packages/platejs/scripts/platform-source-map.json',
      'packages/platejs/scripts/subpath-source-map.json',
      'packages/platejs/src/',
      'packages/platejs/tsconfig.json',
      'tooling/config/knip.config.mjs',
      'tooling/config/knip-platejs.config.mjs',
      'tooling/scripts/check-knip.mjs',
      'tooling/scripts/check-knip-cache.mjs',
      'tooling/scripts/knip-baseline.json'
    ),
    key: [],
  },
  {
    name: 'selection-writes',
    lane: 'packages',
    run: 'node tooling/scripts/check-selection-writes.mjs',
    scopedRun: 'node tooling/scripts/check-selection-writes.mjs --files',
    fix: 'Route native DOM selection writes through writeEditableDOMSelection/clearEditableDOMSelection (platejs/dom), and reads via readDOMSelectionRange',
    invariant:
      'Package source writes native DOM selection only through editable-scoped gates and reads via readDOMSelectionRange.',
    affected: (files) => {
      if (
        files.some(
          (file) =>
            file === 'tooling/scripts/check-selection-writes.mjs' ||
            file.startsWith('tooling/scripts/selection-writes/') ||
            /^packages\/(?!playwright\/)[^/]+\/package\.json$/u.test(file)
        )
      ) {
        return true;
      }
      const matched = files.filter(
        (file) =>
          /^packages\/(?!playwright\/)[^/]+\/src\/.+\.[cm]?[jt]sx?$/u.test(
            file
          ) && !/(?:^|\/)(?:__tests__|test)\/|\.(?:spec|test)\./u.test(file)
      );
      return matched.length > 0 ? matched : [];
    },
    // TypeScript module resolution probes built dist declarations for tracked packages/platejs/src inputs.
    ignoredReads: ['packages/platejs/dist/'],
    key: [],
  },
  {
    name: 'browser-test-imports',
    land: true,
    lane: 'non-gating',
    run: 'node tooling/scripts/check-browser-test-imports.mjs',
    scopedRun: 'node tooling/scripts/check-browser-test-imports.mjs --files',
    fix: 'node tooling/scripts/check-browser-test-imports.mjs --fix',
    invariant:
      'Playwright browser specs stay free of raw platejs runtime imports and Playwright Babel/collection load errors.',
    affected: (files) => {
      if (
        touches(
          'apps/browser-harness/playwright.config.ts',
          'apps/browser-harness/scripts/browser-runner.mjs',
          'apps/browser-harness/tsconfig.json',
          'apps/www/playwright.config.ts',
          'apps/www/src/lib/block-frame-height.ts',
          'apps/www/src/lib/plate-create',
          'apps/www/src/lib/pricing.ts',
          'apps/www/tsconfig.json',
          'packages/platejs/test/docx-zip-test-support.ts',
          'tooling/scripts/check-browser-test-imports',
          'tooling/scripts/shared-playwright-browser',
          'tsconfig.json'
        )(files)
      ) {
        return true;
      }
      const browserFiles = files.filter(
        (file) =>
          file.startsWith('apps/www/tests/browser/') ||
          file.startsWith('apps/browser-harness/tests/sync-m3/')
      );
      if (browserFiles.length === 0) return [];
      const allDirectSpecs = browserFiles.every((file) =>
        /^(?:apps\/www\/tests\/browser|apps\/browser-harness\/tests\/sync-m3)\/[^/]+\.(?:spec|test)\.[cm]?[jt]sx?$/u.test(
          file
        )
      );
      return allDirectSpecs ? browserFiles : true;
    },
    key: [],
  },
  {
    name: 'hook-generics',
    lane: 'packages',
    run: 'node tooling/scripts/check-hook-generics.mjs --check',
    scopedRun: 'node tooling/scripts/check-hook-generics.mjs --check --files',
    fix: 'node tooling/scripts/check-hook-generics.mjs',
    invariant:
      'Exported client hooks and createEditor never require caller-chosen type parameters (infer from arguments/schema instead).',
    affected: (files) => {
      if (
        files.some(
          (file) =>
            file === 'tooling/scripts/check-hook-generics.mjs' ||
            file.startsWith('tooling/scripts/hook-generics/') ||
            file === 'tooling/scripts/check-hook-generics-baseline.json' ||
            file === 'tooling/scripts/finding-baseline.mjs' ||
            file === 'packages/platejs/scripts/build-initializers.mjs' ||
            file === 'packages/platejs/scripts/build-vnext.mjs' ||
            file === 'packages/platejs/scripts/platform-source-map.json' ||
            file === 'packages/platejs/scripts/subpath-source-map.json' ||
            file === 'tooling/scripts/vnext-esbuild.mjs' ||
            file.startsWith('tooling/scripts/vnext-esbuild/') ||
            file.startsWith('tooling/entrypoints/') ||
            /^packages\/platejs\/(?:package|tsconfig)\.json$/u.test(file)
        )
      ) {
        return true;
      }
      const matched = files.filter(
        (file) =>
          /^packages\/platejs\/src\/.+\.[cm]?tsx?$/u.test(file) &&
          !TEST.test(file)
      );
      return matched.length > 0 ? matched : [];
    },
    key: [],
  },
  {
    name: 'value-records',
    lane: 'packages',
    cores: 2,
    run: 'node tooling/scripts/check-value-records.mjs',
    fix: 'Preserve document records via deriveValue, deriveDocumentValue, withValueRecords, showValueRecords, or explicit records forwarding',
    invariant:
      'Value transforms never silently drop attached document records.',
    affected: (files) =>
      touches(
        'packages/platejs/package.json',
        'packages/platejs/tsconfig.json',
        'tooling/config/global.d.ts',
        'tooling/config/tsconfig.base.json',
        'tooling/scripts/check-value-records.mjs'
      )(files) ||
      files.filter(
        (file) =>
          /^packages\/platejs\/src\/.+\.[cm]?[jt]sx?$/u.test(file) &&
          !/(?:^|\/)(?:__tests__|test)\/|\.(?:spec|test)\./u.test(file)
      ),
    key: [],
  },
  {
    name: 'api-reference-docs',
    land: true,
    lane: 'packages',
    run: 'node tooling/scripts/check-api-reference-docs.mjs',
    fix: 'Add a JSDoc comment explaining what each newly exported public platejs symbol is for (or run node tooling/scripts/check-api-reference-docs.mjs --lower after documenting or removing baselined exports)',
    invariant:
      'Every new public platejs export carries a JSDoc summary against apps/www/api-reference-baseline.json from source without running turbo build.',
    affected: (files) =>
      touches(
        'apps/www/api-reference-baseline.json',
        'packages/platejs/scripts/subpath-source-map.json',
        'tooling/scripts/check-api-reference-docs.mjs',
        'tooling/scripts/finding-baseline.mjs',
        'tooling/scripts/plate-public-exports.mjs',
        'tooling/scripts/plate-public-exports/'
      )(files) ||
      files.some(
        (file) =>
          /^packages\/[^/]+\/package\.json$/u.test(file) ||
          (file.startsWith('packages/platejs/src/') && !TEST.test(file))
      ),
    key: [],
  },
  {
    name: 'entrypoint-owners',
    land: true,
    lane: 'packages',
    run: 'node tooling/scripts/migrate-platejs-entrypoint-imports.mjs --owners-only',
    fix: 'Remove duplicate public symbol exports so each platejs/* entrypoint (and platejs / platejs/react roots) has a unique owner, then rerun node tooling/scripts/migrate-platejs-entrypoint-imports.mjs --owners-only',
    invariant:
      'Every public platejs/* feature entrypoint symbol has a single unique owner and is not duplicated on platejs or platejs/react roots.',
    affected: touches(
      'packages/platejs/src/',
      'packages/platejs/package.json',
      'packages/platejs/scripts/subpath-source-map.json',
      'tooling/entrypoints/',
      'tooling/scripts/entrypoint-imports-scan.mjs',
      'tooling/scripts/entrypoint-owners.mjs',
      'tooling/scripts/migrate-platejs-entrypoint-imports.mjs'
    ),
    key: [],
  },
  {
    name: 'entrypoint-graph',
    land: true,
    lane: 'packages',
    preflight: true,
    quick: true,
    private: true,
    run: 'node tooling/scripts/generate-entrypoint-turbo.mjs check --with-imports',
    write: 'pnpm entrypoint:turbo:generate',
    invariant:
      'Package entrypoint DAG, turbo partitions, and moved-symbol imports match tooling/entrypoints/entrypoint-dag.mjs.',
    // migrate-platejs-entrypoint-imports.mjs scans every code file under
    // tooling/, product or not, and the Markdown and MDX under the folders it
    // lists, for root imports of moved symbols.
    affected: (files) =>
      source(files) ||
      files.some(
        (file) =>
          (file.startsWith('tooling/') && CODE.test(file)) ||
          (/^(?:apps|content|packages|tooling)\/.*\.mdx?$/u.test(file) &&
            !file.startsWith('apps/www/public/r/'))
      ),
    key: [],
  },
];
