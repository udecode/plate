import { TEST_TIMEOUT_MS } from '../../config/test-suites.mjs';
import { hasPrivateHalf } from '../private-files.mjs';
import { CODE, root, source, TEST, touches } from './affected.mjs';

export const steps = [
  {
    name: 'vnext-dag',
    land: true,
    quick: true,
    run: 'node tooling/scripts/check-vnext-dag.mjs',
    fix: 'Fix unidirectional Layer 0-4 DAG or no-edge legacy bridge violations under packages/platejs/src/vnext and rerun node tooling/scripts/check-vnext-dag.mjs',
    invariant:
      'platejs vNext enforces a unidirectional Layer 0 to 4 import DAG, sideEffects: false, DOM/React-free core/static/history closures, and zero import edges between legacy plitejs/platejs and vnext.',
    affected: touches(
      'packages/platejs/src/',
      'packages/plitejs/src/',
      'packages/platejs/package.json',
      'tooling/scripts/check-vnext-dag.mjs'
    ),
    key: [],
  },
  {
    name: 'vnext-behavioral',
    run: 'node tooling/scripts/verify-golden-behavioral.mjs && node tooling/scripts/verify-vnext-types.mjs',
    fix: 'Fix vNext golden behavioral parity, P0 regressions, or nominal PluginHandle TS7056/TS2589 type regressions and rerun node tooling/scripts/verify-golden-behavioral.mjs && node tooling/scripts/verify-vnext-types.mjs',
    invariant:
      'platejs vNext passes deterministic golden behavioral parity (vnext vs legacy + P0 regressions) and 100/1000-plugin nominal declaration emit without TS7056/TS2589.',
    affected: touches(
      'packages/platejs/src/vnext/',
      'packages/plitejs/src/',
      'packages/platejs/package.json',
      'config/plite-source-aliases.ts',
      'tooling/scripts/golden-behavioral/',
      'tooling/scripts/verify-golden-behavioral.mjs',
      'tooling/scripts/verify-vnext-types.mjs'
    ),
    key: [],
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
    cores: 2,
    holds: [
      'packages/plitejs/dist',
      'packages/platejs/dist',
      'packages/cli/dist',
      'packages/test/dist',
    ],
    private: true,
    run: 'pnpm plite:public-types',
    fix: 'Fix public declaration leaks or TypeScript 5 consumer errors and rerun pnpm plite:public-types',
    invariant:
      'Built plitejs/platejs declarations emit cleanly without private paths and compile under TypeScript 5.',
    affected: source,
    key: [],
    filesOnly: true,
  },
  {
    name: 'cli-test',
    cores: 3,
    holds: [
      'packages/plitejs/dist',
      'packages/platejs/dist',
      'packages/cli/dist',
      'apps/www/.registry-build',
    ],
    after: ['public-types'],
    private: true,
    // The CLI tests pack @platejs/cli and compile/run editors against built plitejs/platejs dist.
    run: `pnpm turbo run build --filter=@platejs/cli && pnpm --filter @platejs/cli run test --timeout=${TEST_TIMEOUT_MS}`,
    fix: 'Fix @platejs/cli or package dist regressions and rerun pnpm check cli-test',
    invariant:
      'Packed @platejs/cli compiles and runs editors against built plitejs and platejs dist.',
    affected: touches(
      'packages/cli/',
      'packages/platejs/',
      'packages/plitejs/'
    ),
    key: [],
  },
  {
    name: 'react-compiler-contract',
    land: true,
    quick: true,
    run: 'node tooling/scripts/check-react-compiler-contract.mjs --check',
    fix: 'Remove manual React.memo/displayName assignments, move render-time editor/plugin state reads into selector hooks or handlers, or align React 19 compiler/manifest config, then rerun node tooling/scripts/check-react-compiler-contract.mjs --check',
    invariant:
      'Copied registry components avoid manual React.memo, displayName assignments, and render-time editor/plugin state reads, and workspace React Compiler configs and manifests stay aligned on React 19.',
    affected: (files) =>
      touches(
        'apps/www/next.config.ts',
        'apps/plite/next.config.ts',
        'oxlint.config.ts',
        'pnpm-lock.yaml',
        'tooling/config/tsdown.config.ts',
        'tooling/scripts/check-react-compiler-contract'
      )(files) ||
      files.some(
        (file) =>
          (file.startsWith('apps/www/src/registry/') &&
            /\.tsx?$/u.test(file)) ||
          (/(?:^|\/)package\.json$/u.test(file) &&
            !file.startsWith('apps/www/public/') &&
            !file.startsWith('docs/transplant/'))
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
      touches('content/docs/', 'tooling/scripts/doc-contracts/')(files) ||
      files.some((file) => /^packages\/[^/]+\/README\.md$/u.test(file)),
    key: [],
  },
  {
    name: 'paired-entrypoints',
    private: true,
    run: 'node tooling/scripts/check-plite-docs.mjs --paired-only',
    fix: 'Classify dropped plitejs/platejs exports in packages/cli/src/codemod/transforms/plite-to-plate-classification.ts or update PLATE_FACADE_DIFFS/PLATE_DOM_EXPORTS in tooling/scripts/plate-facade-diffs.mjs, then rerun node tooling/scripts/check-plite-docs.mjs --paired-only',
    invariant:
      'Every dropped or rebound paired plitejs/platejs export is classified in PLITE_TO_PLATE_CLASSIFICATION and PLATE_FACADE_DIFFS/PLATE_DOM_EXPORTS.',
    affected: touches(
      'packages/plitejs/src/',
      'packages/plitejs/package.json',
      'packages/platejs/src/',
      'packages/platejs/package.json',
      'packages/cli/src/codemod/transforms/plite-to-plate-classification.ts',
      'tooling/scripts/check-plite-docs.mjs',
      'tooling/scripts/export-targets.mjs',
      'tooling/scripts/plate-facade-diffs.mjs'
    ),
    key: [],
  },
  {
    name: 'plite-docs',
    private: true,
    run: 'node tooling/scripts/check-plite-docs.mjs',
    fix: 'Update Plite/Plate docs, plite-rebound-contracts.tsx, or PLATE_FACADE_DIFFS/PLATE_DOM_EXPORTS in tooling/scripts/plate-facade-diffs.mjs',
    invariant:
      'Paired plitejs/platejs entrypoints match rebound contracts, docs guides, and lowerCamelCase plugin/schema naming.',
    affected: (files) =>
      source(files) ||
      touches(
        '.agents/rules/',
        '.agents/skills/',
        '.changeset/',
        'AGENTS.md',
        'apps/www/public/',
        'apps/plite/src/app/examples/plite/',
        'content/docs/',
        'docs/plite/',
        'packages/platejs/type-tests/plite-rebound-contracts.tsx',
        'packages/plitejs/README.md',
        'tooling/scripts/plate-facade-diffs.mjs'
      )(files),
    key: [],
  },
  {
    name: 'release-artifacts',
    cores: 4,
    holds: [
      'packages/plitejs/dist',
      'packages/platejs/dist',
      'packages/cli/dist',
      'packages/test/dist',
    ],
    after: ['public-types'],
    run: hasPrivateHalf(root)
      ? 'pnpm plite:release:packages && node tooling/scripts/measure-browser-handle.mjs --skip-build'
      : 'pnpm plite:release:packages',
    fix: 'Fix packed tarball exports, dependencies, consumer declarations, or browser handle budget and rerun pnpm plite:release:packages',
    invariant:
      'Packed workspace tarballs match declared exports, exact runtime/type dependencies, CJS/ESM peer closures, and browser handle size budgets.',
    affected: (files) =>
      touches(
        'apps/www/scripts/build-api-reference.mts',
        'apps/www/scripts/build-component-props.mts',
        'apps/www/src/generated/spec-evidence-manifest.json',
        'apps/www/src/lib/docs-markdown.ts',
        'apps/www/src/lib/docs-reference-markdown.ts',
        'apps/www/src/previews/manifest.ts',
        'content/docs/',
        'skills/plate/',
        'tooling/config/tsdown.config.ts',
        'tooling/entrypoints/',
        'tooling/scripts/build-package-docs.mjs',
        'tooling/scripts/check-plite-release-artifacts.mjs',
        'tooling/scripts/release-artifacts/',
        'tooling/scripts/docs-sources.mjs',
        'tooling/scripts/measure-browser-handle.mjs',
        'tooling/scripts/plate-facade-diffs.mjs'
      )(files) ||
      files.some(
        (file) =>
          /^packages\/[^/]+\/(?:package\.json$|README\.md$|THIRD_PARTY_NOTICES\.md$|tsdown\.config\.|src\/)/u.test(
            file
          ) && !TEST.test(file)
      ),
  },
  {
    name: 'plite-bridge',
    run: 'node tooling/scripts/check-plite-bridge.mjs',
    fix: 'Remove @internal or plitejs/internal bridge re-exports from public entrypoints (keep internal helpers under plitejs/internal)',
    invariant:
      'Public plitejs entrypoints never expose @internal symbols or plitejs/internal bridge bindings.',
    affected: source,
    key: [],
  },
  {
    name: 'knip',
    land: true,
    run: 'node tooling/scripts/check-knip.mjs',
    fix: 'Delete unused files, exports, types, or dependencies (or run node tooling/scripts/check-knip.mjs --lower after cleaning existing baseline entries)',
    invariant:
      'Published plitejs and platejs source never grows unused files, exports, types, or dependencies beyond knip-baseline.json.',
    affected: touches(
      'packages/plitejs/src/',
      'packages/platejs/src/',
      'packages/plitejs/package.json',
      'packages/platejs/package.json',
      'tooling/config/knip.config.mjs',
      'tooling/scripts/check-knip.mjs',
      'tooling/scripts/knip-baseline.json'
    ),
    key: [],
  },
  {
    name: 'plite-module-cycles',
    land: true,
    run: 'node tooling/scripts/check-plite-module-cycles.mjs',
    fix: 'Break runtime import cycles (use import type or extract shared helpers) and defer host registration out of module top level',
    invariant:
      'packages/plitejs/src runtime SCCs stay within cap with zero top-level host registration TDZ risk.',
    affected: touches(
      'packages/plitejs/src/',
      'tooling/scripts/check-plite-module-cycles.mjs'
    ),
    key: [],
  },
  {
    name: 'selection-writes',
    run: 'node tooling/scripts/check-selection-writes.mjs',
    scopedRun: 'node tooling/scripts/check-selection-writes.mjs --files',
    fix: 'Route native DOM selection writes through writeEditableDOMSelection/clearEditableDOMSelection (plitejs/dom), and reads via readDOMSelectionRange',
    invariant:
      'Package source writes native DOM selection only through editable-scoped gates and reads via readDOMSelectionRange.',
    affected: (files) => {
      if (
        files.some(
          (file) =>
            file === 'tooling/scripts/check-selection-writes.mjs' ||
            file.startsWith('tooling/scripts/selection-writes/') ||
            /^packages\/(?!test\/)[^/]+\/package\.json$/u.test(file)
        )
      ) {
        return true;
      }
      const matched = files.filter(
        (file) =>
          /^packages\/(?!test\/)[^/]+\/src\/.+\.[cm]?[jt]sx?$/u.test(file) &&
          !/(?:^|\/)(?:__tests__|test)\/|\.(?:spec|test)\./u.test(file)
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
      'Playwright browser specs import only allowed browser-safe modules and helpers.',
    affected: touches(
      'apps/plite/tests/plite-browser/',
      'apps/www/tests/browser/',
      'tooling/scripts/check-browser-test-imports'
    ),
    key: [],
  },
  {
    name: 'position-inference',
    land: true,
    run: 'node tooling/scripts/check-position-inference.mjs',
    fix: 'Reduce net lines in counted position-inference files or register new core/change/history files in tooling/scripts/position-inference.json',
    invariant:
      'Position-inference files in packages/plitejs/src/{core/change,history} never grow in net code lines.',
    affected: touches(
      'packages/plitejs/src/core/change/',
      'packages/plitejs/src/history/',
      'tooling/scripts/check-position-inference',
      'tooling/scripts/position-inference.json'
    ),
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
            file === 'tooling/scripts/check-hook-generics-baseline.json' ||
            file === 'tooling/scripts/finding-baseline.mjs' ||
            file === 'packages/platejs/scripts/build-vnext.mjs' ||
            file === 'tooling/scripts/vnext-esbuild.mjs' ||
            file.startsWith('tooling/entrypoints/') ||
            /^packages\/(?:plitejs|platejs)\/(?:package|tsconfig)\.json$/u.test(
              file
            )
        )
      ) {
        return true;
      }
      const matched = files.filter(
        (file) =>
          /^packages\/(?:plitejs|platejs)\/src\/.+\.[cm]?tsx?$/u.test(file) &&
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
        'packages/plitejs/package.json',
        'packages/plitejs/tsconfig.json',
        'tooling/config/global.d.ts',
        'tooling/config/tsconfig.base.json',
        'tooling/scripts/check-value-records.mjs'
      )(files) ||
      files.filter(
        (file) =>
          /^packages\/(?:plitejs|platejs)\/src\/.+\.[cm]?[jt]sx?$/u.test(
            file
          ) &&
          !file.startsWith('packages/platejs/src/vnext/') &&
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
        'tooling/scripts/check-api-reference-docs.mjs',
        'tooling/scripts/finding-baseline.mjs',
        'tooling/scripts/plate-public-exports.mjs'
      )(files) ||
      files.some(
        (file) =>
          /^packages\/[^/]+\/package\.json$/u.test(file) ||
          (/^packages\/(?:plitejs|platejs)\/src\//u.test(file) &&
            !TEST.test(file))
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
      'tooling/entrypoints/',
      'tooling/scripts/migrate-platejs-entrypoint-imports.mjs'
    ),
    key: [],
  },
  {
    name: 'entrypoint-graph',
    private: true,
    run: 'pnpm entrypoint:turbo:check',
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
