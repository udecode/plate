import { TEST_TIMEOUT_MS } from '../../config/test-suites.mjs';
import { hasPrivateHalf } from '../private-files.mjs';
import { CODE, root, source, TEST, touches } from './affected.mjs';

export const steps = [
  {
    name: 'source-sprawl',
    land: true,
    quick: true,
    run: 'node tooling/scripts/check-source-sprawl.mjs',
    fix: 'Name files by responsibility, split oversized files, consolidate domain folders, or cut subsystem LOC. Run node tooling/scripts/check-source-sprawl.mjs --lower after cuts or to record new subsystems.',
    invariant:
      'Production platejs source adds no numbered shards, files over 1,200 lines or split domains and stays within inclusive subsystem LOC caps.',
    affected: touches(
      'packages/platejs/src/',
      'tooling/scripts/check-source-sprawl.mjs',
      'tooling/scripts/source-sprawl-baseline.json'
    ),
    key: [],
  },
  {
    name: 'vnext-dag',
    land: true,
    quick: true,
    run: 'node tooling/scripts/check-vnext-dag.mjs',
    fix: 'Fix unidirectional Layer 0-4 DAG or no-edge legacy bridge violations under packages/platejs/src and rerun node tooling/scripts/check-vnext-dag.mjs',
    invariant:
      'platejs vNext enforces a unidirectional Layer 0 to 4 import DAG, sideEffects: false, export source-map parity, DOM/React-free core/static/history closures, single-host guard, and zero import edges between legacy plitejs/platejs and vnext.',
    affected: touches(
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
    ),
    key: [],
  },
  {
    name: 'vnext-dag-budgets',
    run: 'node tooling/scripts/check-vnext-dag.mjs --wave-a',
    fix: 'Fix Wave A gzip bundle or substrate/total src LOC ratchets in tooling/scripts/vnext-ratchet.json and rerun node tooling/scripts/check-vnext-dag.mjs --wave-a',
    invariant:
      'platejs Wave A production browser bundle budgets and substrate/total src LOC ratchets stay within tooling/scripts/vnext-ratchet.json.',
    affected: touches(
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
    ),
    key: [],
  },
  {
    name: 'vnext-behavioral',
    run: 'node tooling/scripts/verify-golden-behavioral.mjs && node tooling/scripts/verify-vnext-types.mjs',
    fix: 'Fix vNext golden behavioral parity, P0 regressions, or nominal PluginHandle TS7056/TS2589 type regressions and rerun node tooling/scripts/verify-golden-behavioral.mjs && node tooling/scripts/verify-vnext-types.mjs',
    invariant:
      'platejs passes deterministic golden behavioral and P0 regressions plus 100/1000-plugin nominal declaration emit without TS7056/TS2589.',
    affected: touches(
      'packages/platejs/src/',
      'packages/platejs/package.json',
      'config/plite-source-aliases.ts',
      'tooling/scripts/golden-behavioral/',
      'tooling/scripts/verify-golden-behavioral.mjs',
      'tooling/scripts/verify-vnext-types.mjs'
    ),
    key: [],
  },
  {
    name: 'codecs-gauntlet',
    cores: 4,
    run: 'node tooling/gauntlet/codecs/run.mjs',
    fix: 'Fix the failing Markdown, HTML, or static codec suite and rerun node tooling/gauntlet/codecs/run.mjs',
    invariant:
      'Plate Markdown, HTML, and static codecs match independent CommonMark, GFM, remark, MDX, parse5, and platform URL parsers across spec, random round-trip, save, stream, live, security policy, and clipboard-trust suites.',
    affected: (files) =>
      touches(
        'tooling/gauntlet/codecs/',
        'packages/platejs/package.json',
        'content/docs/'
      )(files) ||
      files.some(
        (file) =>
          !TEST.test(file) &&
          (file.startsWith('packages/platejs/src/markdown/') ||
            file.startsWith('packages/platejs/src/html/') ||
            file.startsWith('packages/platejs/src/static/') ||
            file.startsWith('packages/platejs/src/interchange/') ||
            file.startsWith('packages/platejs/src/dom/') ||
            file.startsWith('packages/platejs/src/migrations/') ||
            file.startsWith('packages/platejs/src/subpaths/root/') ||
            /^packages\/platejs\/src\/features\/(?:dnd|field|lock|media|reference|table)\//u.test(
              file
            ))
      ),
  },
  {
    name: 'bench-targets',
    land: true,
    private: true,
    run: 'pnpm plite:bench:targets:check',
    fix: 'Fix benchmarks/targets/slate-v2.json schema/targets and rerun pnpm plite:bench:targets:check',
    invariant:
      'Benchmark target definitions in benchmarks/targets/slate-v2.json are valid.',
    affected: touches('benchmarks/targets/slate-v2.json'),
    key: [],
  },
  {
    name: 'public-types',
    land: true,
    cores: 4,
    reads: ['packages/platejs/dist'],
    private: true,
    run: 'pnpm plite:public-types',
    fix: 'Fix packed platejs declaration leaks, TypeScript 5 consumer errors, conditional #imports, package.json dependencies/imports, or release runtime identity assertions and rerun pnpm plite:public-types',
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
    quick: true,
    run: 'node tooling/scripts/check-react-compiler-contract.mjs --check',
    fix: 'Use "use no memo" in static renderers, remove manual React.memo/displayName assignments, move render-time state reads into selectors or handlers, or align React 19 config, then rerun node tooling/scripts/check-react-compiler-contract.mjs --check',
    invariant:
      'Static kit renderers run outside React without injected cache hooks. Copied registry components avoid manual React.memo, displayName assignments, and render-time editor/plugin state reads. Compiler configs and manifests stay aligned on React 19.',
    affected: (files) =>
      touches(
        'apps/www/next.config.ts',
        'apps/plite/next.config.ts',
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
    cores: 8,
    reads: [
      'packages/platejs/dist',
      'packages/cli/dist',
      'packages/playwright/dist',
    ],
    after: ['public-types'],
    run: hasPrivateHalf(root)
      ? `bun tooling/scripts/ensure-platejs-dist.mjs --release-packages && sh -c '(bun tooling/scripts/check-plite-release-artifacts.mjs) & p1=$!; (bun tooling/scripts/measure-browser-handle.mjs --skip-build) & p2=$!; wait "$p1"; s1=$?; wait "$p2"; s2=$?; [ "$s1" -eq 0 ] && [ "$s2" -eq 0 ]'`
      : 'bun tooling/scripts/ensure-platejs-dist.mjs --release-packages && bun tooling/scripts/check-plite-release-artifacts.mjs',
    fix: 'Fix packed tarball exports, dependencies, consumer declarations, or browser handle budget and rerun pnpm plite:release:packages',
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
        'tooling/scripts/check-plite-release-artifacts.mjs',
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
    key: [],
  },
  {
    name: 'browser-test-imports',
    land: true,
    run: 'node tooling/scripts/check-browser-test-imports.mjs',
    fix: 'node tooling/scripts/check-browser-test-imports.mjs --fix',
    invariant:
      'Playwright browser specs and harness helpers stay free of raw platejs runtime imports, env-gated default shard skips, and Playwright Babel/collection load errors.',
    affected: touches(
      'apps/plite/playwright.config.ts',
      'apps/plite/scripts/plite-browser-runner.mjs',
      'apps/plite/src/app/examples/plite/plite-example-registry.ts',
      'apps/plite/src/board-scale/',
      'apps/plite/tests/plite-browser/',
      'apps/plite/tsconfig.json',
      'apps/www/playwright.config.ts',
      'apps/www/src/lib/block-frame-height.ts',
      'apps/www/src/lib/plate-create',
      'apps/www/src/lib/pricing.ts',
      'apps/www/tests/browser/',
      'apps/www/tsconfig.json',
      'packages/platejs/test/docx-zip-test-support.ts',
      'packages/playwright/src/',
      'tooling/e2e/playwright/',
      'tooling/scripts/check-browser-test-imports',
      'tooling/scripts/plite-browser-shards.mjs',
      'tooling/scripts/shared-playwright-browser',
      'tsconfig.json'
    ),
    key: [],
  },
  {
    name: 'browser-test-deps',
    land: true,
    quick: true,
    private: true,
    run: 'node tooling/scripts/check-browser-test-deps.mjs',
    fix: 'Update packages/playwright/vitest.config.ts so optimizeDeps.entries shares test.include and optimizeDeps.include contains only resolvable, reachable runtime dependencies, then rerun node tooling/scripts/check-browser-test-deps.mjs',
    invariant:
      'Vitest browser configs pre-scan all test.include entries via optimizeDeps.entries and keep optimizeDeps.include free of stale or unresolvable entries so Vite never reloads tests mid-run.',
    affected: touches(
      'packages/platejs/package.json',
      'packages/platejs/src/',
      'packages/playwright/package.json',
      'packages/playwright/src/',
      'packages/playwright/test/browser/',
      'packages/playwright/vitest.config.ts',
      'tooling/device/',
      'tooling/scripts/check-browser-test-deps.mjs'
    ),
    key: [],
  },
  {
    name: 'hook-generics',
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
