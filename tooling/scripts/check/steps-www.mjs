import { PRIVATE_FILES_INPUTS, TEST, touches } from './affected.mjs';
import { ENSURE_PLATEJS_DIST_INPUTS, wwwBuildAffected } from './targets.mjs';

export const steps = [
  {
    name: 'api-reference',
    lane: 'www',
    cores: 2,
    reads: ['packages/platejs/dist'],
    run: './node_modules/.bin/bun apps/www/scripts/build-api-reference.mts --check',
    write: './node_modules/.bin/bun apps/www/scripts/build-api-reference.mts',
    invariant:
      'Every new public platejs export carries JSDoc against api-reference-baseline.json and the API reference manifest builds cleanly.',
    affected: (files) =>
      touches(
        'apps/www/api-reference-baseline.json',
        'apps/www/scripts/build-api-reference.mts',
        'apps/www/scripts/build-api-reference/',
        'tooling/scripts/ensure-platejs-dist.mjs'
      )(files) ||
      files.some(
        (file) => file.startsWith('packages/platejs/src/') && !TEST.test(file)
      ),
  },
  {
    name: 'component-props',
    land: false,
    lane: 'www',
    holds: ['apps/www/.registry-build'],
    after: ['www'],
    run: 'pnpm --filter www component-props:check',
    write: 'pnpm --filter www component-props',
    invariant:
      'Component-props manifest builds cleanly from registry component TSX signatures.',
    affected: (files) =>
      touches(
        'apps/www/scripts/build-component-props.mts',
        'apps/www/scripts/build-component-props/',
        'apps/www/scripts/registry-cache.mjs',
        'apps/www/scripts/registry-cache/',
        'apps/www/src/registry/registry'
      )(files) ||
      files.some(
        (file) =>
          file.startsWith('apps/www/src/registry/') && file.endsWith('.tsx')
      ),
    ignoredReads: [
      'apps/www/src/__registry__/registry-metadata.json',
      'apps/www/src/generated/component-props-manifest.json',
    ],
    key: [],
  },
  {
    name: 'spec-evidence',
    lane: 'www',
    private: true,
    run: 'pnpm --filter www spec-evidence:check',
    write: 'pnpm --filter www spec-evidence',
    invariant: 'Generated spec-evidence manifest matches tagged spec files.',
    affected: (files) =>
      touches(
        'apps/www/scripts/build-spec-evidence.mts',
        'apps/www/src/generated/spec-evidence-manifest.json',
        'apps/www/tests/browser/suites/',
        'docs/editor-behavior/scenarios/'
      )(files) ||
      files.some((file) =>
        /^(?:packages\/platejs\/src|apps\/www\/tests)\/.*\.(?:spec|test)\.tsx?$/u.test(
          file
        )
      ),
    key: [],
  },
  {
    name: 'www-docs',
    land: false,
    lane: 'www',
    cores: 2,
    holds: ['apps/www/.source'],
    run: './node_modules/.bin/bun --cwd apps/www scripts/check-docs-source-parity.mts --ensure-source --with-color-reads',
    readsRun:
      'pnpm --filter www exec tsx --tsconfig ./scripts/tsconfig.scripts.json scripts/check-docs-source-parity.mts --ensure-source --with-color-reads',
    fix: 'Fix docs parity, broken links, or doc color reads and rerun pnpm --filter www typecheck:docs',
    invariant:
      'www docs source parity, links, package specifiers, and doc color reads match tracked sources.',
    affected: (files) =>
      touches(
        '.github/workflows/deploy.yml',
        '.github/workflows/preview.yml',
        'apps/www/docs-redirects.json',
        'apps/www/package.json',
        'apps/www/scripts/build-api-reference.mts',
        'apps/www/scripts/build-api-reference/',
        'apps/www/scripts/build-component-props.mts',
        'apps/www/scripts/build-component-props/',
        'apps/www/scripts/check-docs-color-reads.mts',
        'apps/www/scripts/check-docs-source-parity.mts',
        'apps/www/scripts/docs-source-parity/',
        'apps/www/scripts/css-reads.mts',
        'apps/www/scripts/prepare-www-build.mjs',
        'apps/www/scripts/registry-cache.mjs',
        'apps/www/scripts/registry-cache/',
        'apps/www/scripts/tsconfig.scripts.json',
        'apps/www/source.config.ts',
        'apps/www/tsconfig.json',
        'apps/www/src/app/(app)/account/account-catalog.ts',
        'apps/www/src/app/(app)/account/account-catalog-pro',
        'apps/www/src/app/(app)/account/account-catalog-business.ts',
        'apps/www/src/app/cn/docs/',
        'apps/www/src/generated/release-index.json',
        'apps/www/src/lib/',
        'apps/www/src/previews/manifest.ts',
        'apps/www/src/registry/registry',
        'content/',
        'docs/plite/references/',
        'packages/cli/src/codemod/',
        'packages/platejs/scripts/subpath-source-map.json',
        'skills/plate/',
        'tooling/scripts/build-package-docs.mjs',
        'tooling/scripts/package-docs-cache.mjs',
        'tooling/scripts/package-docs-render.mjs',
        'tooling/scripts/docs-sources.mjs',
        'tooling/scripts/finding-baseline.mjs',
        'tooling/scripts/plate-public-exports.mjs',
        'tooling/scripts/plate-public-exports/',
        ...PRIVATE_FILES_INPUTS,
        ...ENSURE_PLATEJS_DIST_INPUTS
      )(files) ||
      files.some(
        (file) =>
          /^packages\/[^/]+\/package\.json$/u.test(file) ||
          (file.startsWith('packages/platejs/src/') && !TEST.test(file))
      ),
    key: [],
    ignoredReads: ['apps/www/.source/'],
  },
  {
    name: 'www-registry-source',
    land: true,
    lane: 'www',
    cores: 1,
    run: './node_modules/.bin/bun --cwd apps/www scripts/check-registry-source.mts --skip-docs',
    readsRun:
      'pnpm --filter www exec tsx --tsconfig ./scripts/tsconfig.scripts.json scripts/check-registry-source.mts --skip-docs',
    fix: 'Fix registry source definitions, color tokens, or dependency rules and rerun pnpm --filter www check:registry-source',
    invariant:
      'www registry source definitions, color tokens, and dependency rules are valid directly from tracked sources.',
    affected: (files) =>
      touches(
        'apps/www/components.json',
        'apps/www/package.json',
        'apps/www/registry-shadcn.json',
        'apps/www/scripts/',
        'apps/www/tsconfig.json',
        'apps/www/src/app/(app)/account/account-catalog.ts',
        'apps/www/src/app/(app)/account/account-catalog-pro',
        'apps/www/src/app/(app)/account/account-catalog-business.ts',
        'apps/www/src/app/globals.css',
        'apps/www/src/generated/release-index.json',
        'apps/www/src/lib/',
        'apps/www/src/registry/',
        'packages/platejs/package.json',
        'tooling/entrypoints/',
        'tooling/scripts/docs-sources.mjs',
        ...PRIVATE_FILES_INPUTS
      )(files) ||
      files.some(
        (file) => file.startsWith('packages/platejs/src/') && !TEST.test(file)
      ),
    key: [],
  },
  {
    name: 'www-registry',
    lane: 'www',
    cores: 2,
    holds: ['apps/www/.registry-build'],
    run: 'pnpm --filter www typecheck:registry',
    invariant:
      'www registry metadata, public payloads, changelog aggregates, and source color/dependency rules are fresh and valid.',
    affected: (files) =>
      touches(
        'apps/www/components.json',
        'apps/www/package.json',
        'apps/www/registry-shadcn.json',
        'apps/www/scripts/build-registry.mts',
        'apps/www/scripts/check-registry-source.mts',
        'apps/www/scripts/registry-source/',
        'apps/www/scripts/create-preview-trees.mts',
        'apps/www/scripts/css-reads.mts',
        'apps/www/scripts/ensure-registry.mjs',
        'apps/www/scripts/icon-names.mts',
        'apps/www/scripts/icon-placeholders.mts',
        'apps/www/scripts/lucide-icons.mts',
        'apps/www/scripts/registry-build-publication.mts',
        'apps/www/scripts/registry-build-targets.mts',
        'apps/www/scripts/registry-cache.mjs',
        'apps/www/scripts/registry-cache/',
        'apps/www/scripts/compile-base-ui.mts',
        'apps/www/scripts/compile-base-ui-style.mts',
        'apps/www/scripts/registry-dependencies.mts',
        'apps/www/scripts/registry-imports.mts',
        'apps/www/scripts/registry-imports/',
        'apps/www/scripts/registry-index.mts',
        'apps/www/scripts/registry-installed-targets.mts',
        'apps/www/scripts/registry-package-dependencies.mts',
        'apps/www/scripts/registry-package-dependencies/',
        'apps/www/scripts/registry-package-version.mts',
        'apps/www/scripts/registry-style-materializer.mts',
        'apps/www/scripts/registry-style-transform.mts',
        'apps/www/scripts/registry-transform-cache.mts',
        'apps/www/scripts/tsconfig.scripts.json',
        'apps/www/scripts/vendored-shadcn.mts',
        'apps/www/tsconfig.json',
        'apps/www/src/app/(app)/account/account-catalog.ts',
        'apps/www/src/app/(app)/account/account-catalog-pro',
        'apps/www/src/app/(app)/account/account-catalog-business.ts',
        'apps/www/src/app/globals.css',
        'apps/www/src/generated/release-index.json',
        'apps/www/public/bench/',
        'apps/www/src/lib/bench/',
        'apps/www/src/lib/docs-markdown.ts',
        'apps/www/src/lib/docs-markdown-tokens.ts',
        'apps/www/src/lib/docs-routes.ts',
        'apps/www/src/lib/plate-create-',
        'apps/www/src/lib/plate-create.ts',
        'apps/www/src/lib/plate-registry-config.ts',
        'apps/www/src/lib/plate-registry-styles.ts',
        'apps/www/src/lib/pricing.ts',
        'apps/www/src/lib/registry-icon-placeholder.ts',
        'apps/www/src/lib/registry-metadata.ts',
        'apps/www/src/lib/registry-payload.ts',
        'apps/www/src/lib/registry-response.ts',
        'apps/www/src/lib/setup-prompts.ts',
        'apps/www/src/lib/template-demos.ts',
        'packages/platejs/package.json',
        'tooling/entrypoints/dag/',
        'tooling/entrypoints/entrypoint-dag.mjs',
        'tooling/scripts/docs-sources.mjs',
        'tooling/scripts/generate-ui-changelog-entries.mjs',
        'tooling/scripts/ui-changelog/',
        ...PRIVATE_FILES_INPUTS
      )(files) ||
      files.some(
        (file) =>
          (file.startsWith('packages/platejs/src/') && !TEST.test(file)) ||
          (file.startsWith('apps/www/src/registry/') &&
            !TEST.test(file) &&
            !/\/__(?:fixtures|snapshots|tests)__\//u.test(file))
      ),
    key: [],
    // Its own commands materialize these generated outputs from tracked sources
    // (or the source-hashed shared cache) before reading them, so they never
    // make a pass stale.
    ignoredReads: [
      'apps/www/public/r/',
      'apps/www/src/__registry__/',
      'apps/www/src/registry/changelog/components.json',
      'apps/www/src/registry/changelog/index.json',
    ],
    write: 'pnpm --filter www build:registry',
  },
  {
    name: 'www-editor-schema',
    land: true,
    lane: 'www',
    cores: 2,
    run: './node_modules/.bin/bun --cwd apps/www ../../packages/cli/src/bin.ts generate --check src/registry/components/editor/plugins.ts',
    readsRun:
      'pnpm --filter www exec tsx ../../packages/cli/src/bin.ts generate --check src/registry/components/editor/plugins.ts',
    invariant:
      'www generated editor schema and TypeScript contract match EditorKit plugins.',
    affected: (files) =>
      touches(
        'apps/www/package.json',
        'apps/www/tsconfig.json',
        'packages/cli/',
        'packages/platejs/package.json'
      )(files) ||
      files.some(
        (file) =>
          !TEST.test(file) &&
          (file.startsWith('packages/platejs/src/') ||
            file.startsWith('apps/www/src/components/') ||
            file.startsWith('apps/www/src/lib/') ||
            file.startsWith('apps/www/src/registry/bases/') ||
            file.startsWith('apps/www/src/registry/components/editor/') ||
            file.startsWith('apps/www/src/registry/hooks/') ||
            file.startsWith('apps/www/src/registry/lib/'))
      ),
    key: [],
    write: 'pnpm --filter www editor:generate',
  },
  {
    name: 'www',
    land: true,
    lane: 'www',
    cores: 4,
    holds: ['apps/www/.registry-build', 'apps/www/.source', 'apps/www/.next'],
    run: 'node apps/www/scripts/run-typecheck-tsc.mjs',
    invariant: 'www Next route types and TypeScript targets compile cleanly.',
    affected: (files) =>
      touches(
        '.agents/pstack/proof.mjs',
        'config/main-checkout.d.mts',
        'config/main-checkout.mjs',
        'config/workspace-source-entries.d.mts',
        'config/workspace-source-entries.mjs',
        'content/docs/meta.json',
        'tooling/scripts/check-harness.ts',
        'tooling/scripts/oracle-assertions.ts',
        'tooling/entrypoints/dag/',
        'tooling/entrypoints/entrypoint-dag.mjs',
        'tooling/ime/macos-ime.mjs',
        'tooling/ime/native-chrome.mjs',
        'tooling/scripts/docs-sources.mjs',
        'tooling/scripts/finding-baseline.mjs',
        'tooling/scripts/plate-public-exports.mjs',
        'tooling/scripts/plate-public-exports/',
        ...PRIVATE_FILES_INPUTS,
        'tooling/scripts/serving-fingerprint.mjs',
        'tooling/scripts/shared-playwright-browser.d.mts',
        'tooling/scripts/shared-playwright-browser.mjs',
        'tooling/scripts/shared-playwright-browser/'
      )(files) ||
      files.some((file) => {
        if (/^packages\/(?:platejs|test)\/package\.json$/u.test(file)) {
          return true;
        }
        if (
          /^packages\/(?:platejs|test)\/src\//u.test(file) &&
          !TEST.test(file)
        ) {
          return true;
        }
        if (!file.startsWith('apps/www/')) return false;
        if (file.startsWith('apps/www/src/registry/changelog/')) return false;
        if (file.startsWith('apps/www/public/')) {
          return false;
        }
        return true;
      }),
    key: [],
    ignoredReads: [
      'apps/www/.next/',
      'apps/www/.source/',
      'apps/www/public/r/',
      'apps/www/src/__registry__/',
    ],
    write:
      'pnpm turbo run build --filter=@platejs/cli && pnpm --filter www editor:generate && pnpm --filter www api-reference && pnpm --filter www build:registry',
  },
  {
    name: 'www-build',
    lane: 'www',
    cores: 4,
    reads: ['packages/platejs/dist', 'packages/cli/dist'],
    holds: [
      'apps/www/.registry-build',
      'apps/www/.source-async',
      'apps/www/.next',
    ],
    after: ['www'],
    run: 'node tooling/scripts/ensure-platejs-dist.mjs --cli && PLATE_WWW_ASYNC_DOCS=1 PLATE_BUILD_BASIC=0 PLATE_WWW_ANALYZE=1 pnpm --filter www build && pnpm --filter www check:page-load',
    fix: 'Fix www production build or page-load bundle leak and rerun pnpm check www-build',
    invariant:
      'www builds cleanly for production and keeps create-preview chunks isolated from marketing/docs pages.',
    optIn: '--build',
    affected: wwwBuildAffected,
    key: [],
    filesOnly: true,
    ignoredReads: ['packages/platejs/dist/', 'packages/cli/dist/'],
  },
  {
    name: 'step-reads-fast',
    land: true,
    lane: 'non-gating',
    quick: true,
    run: 'node tooling/scripts/check-step-reads.mjs --fast',
    fix: 'Update the failing step affected rule, ignoredReads, or filesOnly in tooling/scripts/check/steps-*.mjs (or narrow the script import) and rerun pnpm check step-reads-fast',
    invariant:
      'Every keyed check step affected rule covers all static script imports, and affected fast land steps pass live step-reads tracing before landing.',
    affected: (files, retargeted = []) =>
      touches(
        'tooling/scripts/',
        'tooling/entrypoints/',
        'apps/www/scripts/',
        'apps/www/src/lib/docs-markdown.ts',
        'apps/www/src/lib/docs-routes.ts',
        'apps/www/src/lib/releases.ts',
        'apps/browser-harness/scripts/',
        'api/scripts/',
        'business/scripts/',
        'private-apps/shared/',
        'plate-verify/scripts/'
      )(files) ||
      files.some((file) =>
        /^(?:packages|private-apps)\/[^/]+\/scripts\//u.test(file)
      ) ||
      retargeted.some(
        (file) =>
          file.startsWith('docs/editor-behavior/scenarios/') ||
          file.startsWith('docs/research/review-scopes/') ||
          file.startsWith('skills/plate/') ||
          /^packages\/[^/]+\/(?:LICENSE|package\.json)$/u.test(file) ||
          /^private-apps\/[^/]+\/(?:apps\/web\/)?tests\//u.test(file)
      ),
  },
  {
    // It reruns the Node scripts of every keyed step concurrently within its
    // core share, and traces www fully only once the www step has built
    // packages/cli/dist.
    name: 'step-reads',
    lane: 'non-gating',
    cores: 8,
    alone: 'reruns the keyed steps',
    run: 'node tooling/scripts/check-step-reads.mjs',
    fix: 'Update the failing step affected rule, ignoredReads, or filesOnly in tooling/scripts/check.mjs',
    invariant:
      'Every keyed check step affected rule covers all tracked files it reads and declares any ignored reads.',
    optIn: '--reads',
  },
  {
    name: 'cross-editor-perf-gate',
    lane: 'non-gating',
    cores: 4,
    alone:
      'runs sequential single-Chromium deterministic work-count benchmarks',
    run: 'node benchmarks/cross-editor/gate.mjs --run',
    fix: 'Fix the regressed Plate work-count or DOM leak budget in benchmarks/cross-editor/policy.json and rerun pnpm check cross-editor-perf-gate',
    invariant:
      'Plate holds every deterministic browser work-count and zero-leak DOM budget in benchmarks/cross-editor/policy.json.',
    optIn: '--perf',
  },
  {
    name: 'www-browser-fuzzer',
    lane: 'non-gating',
    cores: 2,
    private: true,
    run: 'node tooling/scripts/ceo/verify-fuzzer-recall.mjs --sweep --cases 1 --steps 6 --seed 1337',
    fix: 'Fix the L1 browser-editor fuzzer finding on apps/www and rerun pnpm check www-browser-fuzzer',
    invariant:
      'Core apps/www editor surfaces pass the deterministic L1 browser-editor state-machine fuzzer with zero invariant violations.',
    optIn: '--fuzz',
    affected: (files) =>
      touches(
        'plate-verify/src/suites/browser-editor/',
        'plate-verify/src/suites/browser-ime/surface.ts',
        'tooling/scripts/ceo/verify-fuzzer-canaries.ts',
        'tooling/scripts/ceo/verify-fuzzer-fixtures.ts',
        'tooling/scripts/ceo/verify-fuzzer-recall-args.mjs',
        'tooling/scripts/ceo/verify-fuzzer-recall-corpus.mjs',
        'tooling/scripts/ceo/verify-fuzzer-recall.mjs',
        'tooling/scripts/ceo/verify-fuzzer-runner.ts'
      )(files) ||
      files.some(
        (file) =>
          !TEST.test(file) &&
          (file.startsWith('packages/platejs/src/') ||
            file.startsWith('apps/www/src/registry/components/editor/') ||
            file.startsWith('apps/www/src/registry/bases/'))
      ),
  },
];
