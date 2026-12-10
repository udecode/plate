import { TEST, touches } from './affected.mjs';
import { wwwBuildAffected } from './targets.mjs';

export const steps = [
  {
    name: 'api-reference',
    cores: 2,
    holds: ['packages/plitejs/dist', 'packages/platejs/dist'],
    run: 'pnpm --filter www api-reference:check',
    write: 'pnpm --filter www api-reference',
    invariant:
      'Every new public platejs export carries JSDoc against api-reference-baseline.json and the API reference manifest builds cleanly.',
    affected: (files) =>
      touches(
        'apps/www/api-reference-baseline.json',
        'apps/www/scripts/build-api-reference.mts'
      )(files) ||
      files.some(
        (file) =>
          /^packages\/(?:plitejs|platejs)\/src\//u.test(file) &&
          !TEST.test(file)
      ),
  },
  {
    name: 'component-props',
    land: true,
    holds: ['apps/www/.registry-build'],
    after: ['www'],
    run: 'pnpm --filter www component-props:check',
    write: 'pnpm --filter www component-props',
    invariant:
      'Component-props manifest builds cleanly from registry component TSX signatures.',
    affected: (files) =>
      touches(
        'apps/www/scripts/build-component-props.mts',
        'apps/www/scripts/registry-cache.mjs',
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
    land: true,
    private: true,
    run: 'pnpm --filter www spec-evidence:check',
    write: 'pnpm --filter www spec-evidence',
    invariant: 'Generated spec-evidence manifest matches tagged spec files.',
    affected: (files) =>
      touches(
        'apps/www/scripts/build-spec-evidence.mts',
        'apps/www/src/generated/spec-evidence-manifest.json'
      )(files) ||
      files.some((file) =>
        /^(?:packages\/(?:platejs|plitejs)\/src|apps\/www\/tests)\/.*\.(?:spec|test)\.tsx?$/u.test(
          file
        )
      ),
    key: [],
  },
  {
    name: 'www-docs',
    land: true,
    cores: 2,
    holds: ['apps/www/.source', 'apps/www/.registry-build'],
    run: 'pnpm --filter www typecheck:docs',
    fix: 'Fix docs parity, broken links, or doc color reads and rerun pnpm --filter www typecheck:docs',
    invariant:
      'www docs source parity, links, package specifiers, and doc color reads match tracked sources.',
    affected: (files) =>
      touches(
        'apps/www/docs-redirects.json',
        'apps/www/package.json',
        'apps/www/scripts/check-docs-color-reads.mts',
        'apps/www/scripts/check-docs-source-parity.mts',
        'apps/www/scripts/css-reads.mts',
        'apps/www/scripts/ensure-registry.mjs',
        'apps/www/scripts/registry-cache.mjs',
        'apps/www/scripts/tsconfig.scripts.json',
        'apps/www/source.config.ts',
        'apps/www/src/app/(app)/account/account-catalog.ts',
        'apps/www/src/app/cn/docs/',
        'apps/www/src/lib/',
        'apps/www/src/previews/manifest.ts',
        'apps/www/src/registry/registry',
        'content/',
        'docs/plite/reference/',
        'skills/plate/',
        'tooling/scripts/build-package-docs.mjs',
        'tooling/scripts/docs-sources.mjs',
        'tooling/scripts/finding-baseline.mjs',
        'tooling/scripts/plate-public-exports.mjs',
        'tooling/scripts/private-files.mjs'
      )(files) ||
      files.some(
        (file) =>
          /^packages\/[^/]+\/package\.json$/u.test(file) ||
          (/^packages\/(?:platejs|plitejs)\/src\//u.test(file) &&
            !TEST.test(file))
      ),
    key: [],
    ignoredReads: [
      'apps/www/.source/',
      'apps/www/public/r/',
      'apps/www/src/__registry__/',
    ],
  },
  {
    name: 'www-registry-source',
    land: true,
    cores: 1,
    run: 'pnpm --filter www check:registry-source',
    fix: 'Fix registry source definitions, color tokens, or dependency rules and rerun pnpm --filter www check:registry-source',
    invariant:
      'www registry source definitions, color tokens, and dependency rules are valid directly from tracked sources.',
    affected: (files) =>
      touches(
        'apps/www/components.json',
        'apps/www/package.json',
        'apps/www/registry-shadcn.json',
        'apps/www/scripts/',
        'apps/www/src/app/(app)/account/account-catalog.ts',
        'apps/www/src/app/(app)/examples/plite/plite-example-styles.css',
        'apps/www/src/app/globals.css',
        'apps/www/src/lib/',
        'apps/www/src/registry/',
        'packages/platejs/package.json',
        'packages/plitejs/package.json',
        'tooling/entrypoints/',
        'tooling/scripts/docs-sources.mjs',
        'tooling/scripts/private-files.mjs'
      )(files) ||
      files.some(
        (file) =>
          /^packages\/(?:platejs|plitejs)\/src\//u.test(file) &&
          !TEST.test(file)
      ),
    key: [],
  },
  {
    name: 'www-registry',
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
        'apps/www/scripts/create-preview-trees.mts',
        'apps/www/scripts/css-reads.mts',
        'apps/www/scripts/ensure-registry.mjs',
        'apps/www/scripts/icon-names.mts',
        'apps/www/scripts/icon-placeholders.mts',
        'apps/www/scripts/lucide-icons.mts',
        'apps/www/scripts/registry-build-publication.mts',
        'apps/www/scripts/registry-build-targets.mts',
        'apps/www/scripts/registry-cache.mjs',
        'apps/www/scripts/registry-dependencies.mts',
        'apps/www/scripts/registry-imports.mts',
        'apps/www/scripts/registry-index.mts',
        'apps/www/scripts/registry-installed-targets.mts',
        'apps/www/scripts/registry-package-dependencies.mts',
        'apps/www/scripts/registry-package-version.mts',
        'apps/www/scripts/registry-style-materializer.mts',
        'apps/www/scripts/registry-style-transform.mts',
        'apps/www/scripts/registry-transform-cache.mts',
        'apps/www/scripts/tsconfig.scripts.json',
        'apps/www/scripts/vendored-shadcn.mts',
        'apps/www/src/app/(app)/account/account-catalog.ts',
        'apps/www/src/app/(app)/examples/plite/plite-example-styles.css',
        'apps/www/src/app/globals.css',
        'apps/www/src/lib/docs-markdown.ts',
        'apps/www/src/lib/docs-routes.ts',
        'apps/www/src/lib/editor-comparison.ts',
        'apps/www/src/lib/plate-create-theme.ts',
        'apps/www/src/lib/plate-create.ts',
        'apps/www/src/lib/plate-registry-config.ts',
        'apps/www/src/lib/plate-registry-styles.ts',
        'apps/www/src/lib/registry-icon-placeholder.ts',
        'apps/www/src/lib/registry-metadata.ts',
        'apps/www/src/lib/registry-payload.ts',
        'apps/www/src/lib/registry-response.ts',
        'apps/www/src/lib/template-demos.ts',
        'packages/platejs/package.json',
        'packages/plitejs/package.json',
        'tooling/entrypoints/entrypoint-dag.mjs',
        'tooling/scripts/docs-sources.mjs',
        'tooling/scripts/generate-ui-changelog-entries.mjs',
        'tooling/scripts/private-files.mjs'
      )(files) ||
      files.some(
        (file) =>
          (/^packages\/(?:platejs|plitejs)\/src\//u.test(file) &&
            !TEST.test(file)) ||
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
    cores: 2,
    holds: [
      'packages/plitejs/dist',
      'packages/platejs/dist',
      'packages/cli/dist',
    ],
    run: 'pnpm turbo run build --filter=@platejs/cli && pnpm --filter www editor:check',
    invariant:
      'www generated editor schema and TypeScript contract match EditorKit plugins.',
    affected: (files) =>
      touches(
        'apps/www/package.json',
        'apps/www/tsconfig.json',
        'packages/cli/',
        'packages/platejs/package.json',
        'packages/plitejs/package.json'
      )(files) ||
      files.some(
        (file) =>
          !TEST.test(file) &&
          (/^packages\/(?:platejs|plitejs)\/src\//u.test(file) ||
            file.startsWith('apps/www/src/components/') ||
            file.startsWith('apps/www/src/lib/') ||
            file.startsWith('apps/www/src/registry/components/editor/') ||
            file.startsWith('apps/www/src/registry/hooks/') ||
            file.startsWith('apps/www/src/registry/lib/'))
      ),
    key: [],
    ignoredReads: ['packages/cli/dist/'],
    write:
      'pnpm turbo run build --filter=@platejs/cli && pnpm --filter www editor:generate',
  },
  {
    name: 'www',
    land: true,
    cores: 4,
    holds: ['apps/www/.registry-build', 'apps/www/.source', 'apps/www/.next'],
    run: 'pnpm --filter www typecheck:tsc',
    invariant:
      'www Next route types and public TypeScript targets compile cleanly.',
    affected: (files) =>
      touches(
        '.agents/pstack/proof.mjs',
        'config/main-checkout.d.mts',
        'config/main-checkout.mjs',
        'config/workspace-source-entries.d.mts',
        'config/workspace-source-entries.mjs',
        'content/docs/meta.json',
        'packages/plitejs/scripts/check-harness.ts',
        'packages/plitejs/scripts/oracle-assertions.ts',
        'packages/plitejs/test/support/plugin-dispatch-census.ts',
        'tooling/entrypoints/entrypoint-dag.mjs',
        'tooling/ime/macos-ime.mjs',
        'tooling/ime/native-chrome.mjs',
        'tooling/scripts/docs-sources.mjs',
        'tooling/scripts/finding-baseline.mjs',
        'tooling/scripts/plate-public-exports.mjs',
        'tooling/scripts/private-files.mjs',
        'tooling/scripts/serving-fingerprint.mjs'
      )(files) ||
      files.some((file) => {
        if (/^packages\/(?:platejs|plitejs|test)\/package\.json$/u.test(file)) {
          return true;
        }
        if (
          /^packages\/(?:platejs|plitejs|test)\/src\//u.test(file) &&
          !TEST.test(file)
        ) {
          return true;
        }
        if (!file.startsWith('apps/www/')) return false;
        if (file === 'apps/www/tsconfig.dev.json') return false;
        if (file.startsWith('apps/www/src/registry/changelog/')) return false;
        if (file.startsWith('apps/www/public/')) {
          return false;
        }
        if (
          file.startsWith('apps/www/src/app/dev/') &&
          !file.startsWith('apps/www/src/app/dev/editor-perf/') &&
          file !== 'apps/www/src/app/dev/table-perf/contract.ts' &&
          file !== 'apps/www/src/app/dev/suggestion-performance/contract.ts'
        ) {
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
    name: 'www-dev',
    private: true,
    cores: 2,
    holds: ['apps/www/.next'],
    run: 'pnpm --filter www typecheck:dev',
    fix: 'Fix TypeScript errors in private apps/www/src/app/dev/ proof routes and rerun pnpm --filter www typecheck:dev',
    invariant: 'Private apps/www/src/app/dev proof routes compile cleanly.',
    affected: touches(
      'apps/www/package.json',
      'apps/www/scripts/sync-next-types.mjs',
      'apps/www/src/__tests__/package-integration/kit-lifetime-probe/',
      'apps/www/src/__tests__/package-integration/multi-editor-browser-probe.tsx',
      'apps/www/src/app/dev/',
      'apps/www/src/components/ui/button.tsx',
      'apps/www/src/components/ui/tooltip.tsx',
      'apps/www/tsconfig.dev.json',
      'apps/www/tsconfig.json'
    ),
    key: [],
    ignoredReads: ['apps/www/.next/'],
  },
  {
    name: 'www-build',
    cores: 4,
    holds: [
      'packages/plitejs/dist',
      'packages/platejs/dist',
      'packages/cli/dist',
      'packages/test/dist',
      'apps/www/.registry-build',
      'apps/www/.source',
      'apps/www/.source-async',
      'apps/www/.next',
    ],
    after: ['www', 'public-types'],
    run: 'pnpm build:www:ci && pnpm --filter www check:page-load',
    fix: 'Fix www production build or page-load bundle leak and rerun pnpm check www-build',
    invariant:
      'www builds cleanly for production and keeps create-preview chunks isolated from marketing/docs pages.',
    optIn: '--build',
    affected: wwwBuildAffected,
    key: [],
    filesOnly: true,
  },
  {
    // It reruns the Node scripts of every keyed step concurrently within its
    // core share, and traces www fully only once the www step has built
    // packages/cli/dist.
    name: 'step-reads',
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
    cores: 4,
    alone:
      'runs sequential single-Chromium deterministic work-count benchmarks',
    run: 'node benchmarks/cross-editor/gate.mjs --run',
    fix: 'Fix the regressed Plate/Plite work-count or DOM leak budget in benchmarks/cross-editor/policy.json and rerun pnpm check cross-editor-perf-gate',
    invariant:
      'Plate and Plite hold every deterministic browser work-count and zero-leak DOM budget in benchmarks/cross-editor/policy.json.',
    optIn: '--perf',
  },
];
