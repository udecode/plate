import { MATERIALIZED_PRIVATE_APP_RE } from '../private-files.mjs';
import {
  canRetargetImports,
  CODE,
  packageDiff,
  PRIVATE_FILES_INPUTS,
  source,
  TEST,
  touches,
} from './affected.mjs';
import { steps as governanceSteps } from './steps-repo-governance.mjs';
import { steps as packageSteps } from './steps-repo-packages.mjs';
import {
  ENSURE_PLATEJS_DIST_INPUTS,
  privateTemplateConsumersAffected,
  privateTemplatePlatejsImportsAffected,
  templateOwnedAffected,
  templateSchemaCompatAffected,
  templateSharedPathsFor,
} from './targets.mjs';

const PLATEJS_BUILD_INPUTS = [
  'packages/platejs/package.json',
  'packages/platejs/scripts/build-initializers.mjs',
  'packages/platejs/scripts/build-vnext.mjs',
  'packages/platejs/scripts/platform-source-map.json',
  'packages/platejs/scripts/subpath-source-map.json',
];

export const steps = [
  ...packageSteps,
  ...governanceSteps,
  {
    name: 'template-schema-compat',
    lane: 'non-gating',
    cores: 2,
    reads: ['packages/platejs/dist', 'packages/cli/dist'],
    holds: ['private-apps/space', 'private-apps/paper'],
    private: true,
    run: 'node private-apps/shared/template-sync/check-schema-compat.mjs',
    fix: 'Bump SPACE_SCHEMA or PAPER_SCHEMA, add a migration step, refresh space.schema.json / paper.schema.json, and rerun pnpm check template-schema-compat',
    invariant:
      'Paper named schemas allow additive evolution while failing CI on unbumped breaking changes; Space enforces browser/room parity and guards live SyncServer rooms against unbumped fingerprint drift.',
    affected: templateSchemaCompatAffected,
    // sync-plate.mjs materializes Pro/Business/edge-guard sources covered by private-{space,paper}.
    readsCoveredBy: ['private-space', 'private-paper'],
    ignoredReads: [
      'packages/platejs/dist/',
      'packages/cli/dist/',
      MATERIALIZED_PRIVATE_APP_RE,
    ],
    key: [],
    filesOnly: true,
  },
  {
    name: 'private-space',
    lane: 'pro',
    cores: 6,
    reads: ['packages/platejs/dist', 'packages/cli/dist'],
    holds: ['private-apps/space'],
    private: true,
    run: 'node private-apps/shared/template-sync/check-template.mjs space',
    fix: 'Fix private-apps/space type/test errors and rerun pnpm check private-space',
    invariant:
      'private-apps/space builds, typechecks, and passes tests against local Plate packages.',
    affected: templateOwnedAffected('space'),
    readsCoveredBy: ['private-template-consumers'],
    // sync-plate.mjs overlays built packages/platejs/dist and materialized copies; desktop tests build preload.cjs.
    ignoredReads: [
      'packages/platejs/dist/',
      'packages/cli/dist/',
      'private-apps/space/apps/desktop/dist/',
      MATERIALIZED_PRIVATE_APP_RE,
    ],
    key: [],
    filesOnly: true,
  },
  {
    name: 'consumer-bundle-packages',
    land: true,
    lane: 'packages',
    private: true,
    run: 'node tooling/scripts/measure-consumer-bundles.mjs --from-source --packages-only --leaks-only',
    fix: 'Remove unintended lens-runtime or server parser (parse5/entities) leaks from minimal platejs browser consumer bundles',
    invariant:
      'Minimal platejs source consumer bundles never pull lens runtime or server-only parser modules into non-lens browser consumers.',
    affected: (files) =>
      files.some(
        (file) =>
          file === 'tooling/scripts/measure-consumer-bundles.mjs' ||
          file === 'tooling/scripts/consumer-bundle-parsers.mjs' ||
          file.startsWith('tooling/scripts/consumer-bundle/') ||
          file === 'tooling/scripts/ceo/consumer-bundle-metrics.json' ||
          file === 'packages/platejs/package.json' ||
          file === 'packages/platejs/scripts/subpath-source-map.json' ||
          file === 'packages/platejs/tsconfig.json' ||
          (file.startsWith('packages/platejs/src/') && !TEST.test(file))
      ),
    key: [],
  },
  {
    name: 'consumer-bundle-startup',
    land: true,
    lane: 'non-gating',
    preflight: true,
    private: true,
    run: 'node tooling/scripts/check-consumer-bundle-startup.mjs',
    fix: 'Extract startup helpers into zero-dep leaf modules or move heavy imports behind dynamic import(), or refresh startup baselines with node tooling/scripts/check-consumer-bundle-startup.mjs --write',
    invariant:
      'Space, Paper, and Agent initial route client startup graphs stay free of lazy-only editor/share modules and heavy platejs runtime closures in multi-chunk builds.',
    affected: (files) =>
      files.some(
        (file) =>
          file === 'tooling/scripts/check-consumer-bundle-startup.mjs' ||
          file === 'tooling/scripts/consumer-bundle-parsers.mjs' ||
          file.startsWith('tooling/scripts/consumer-bundle/') ||
          file === 'tooling/scripts/ceo/consumer-bundle-metrics.json' ||
          file === 'packages/platejs/package.json' ||
          file === 'packages/platejs/scripts/subpath-source-map.json' ||
          file === 'packages/platejs/tsconfig.json' ||
          ['space', 'paper', 'agent'].some((appName) =>
            templateSharedPathsFor(appName).some((prefix) =>
              file.startsWith(prefix)
            )
          ) ||
          ((file.startsWith('packages/platejs/src/') ||
            file.startsWith('private-apps/space/apps/web/src/') ||
            file.startsWith('private-apps/paper/src/') ||
            file.startsWith('private-apps/agent/src/')) &&
            !TEST.test(file))
      ),
    // sync-plate.mjs materializes gitignored private-apps/* copies from tracked sources covered by templateSharedPathsFor.
    ignoredReads: [MATERIALIZED_PRIVATE_APP_RE],
    key: [],
    filesOnly: true,
  },
  {
    name: 'consumer-bundle-budget',
    lane: 'non-gating',
    cores: 4,
    reads: ['packages/platejs/dist'],
    holds: [
      'private-apps/space',
      'private-apps/paper',
      'private-apps/agent',
      'private-apps/space/dist',
      'private-apps/space/apps/web/dist',
      'private-apps/paper/dist',
      'private-apps/agent/.next',
    ],
    private: true,
    run: 'node tooling/scripts/run-consumer-bundle-budget.mjs',
    fix: 'Trim consumer bundle or Space/Paper/Agent initial route preload growth, or refresh tooling/scripts/ceo/consumer-bundle-metrics.json with node tooling/scripts/measure-consumer-bundles.mjs --write',
    invariant:
      'Minimal platejs consumer bundles and Space/Paper/Agent initial route preloads stay within the recorded shrink-only gzip and chunk-count baseline.',
    affected: (files) =>
      files.some(
        (file) =>
          file === 'tooling/scripts/ensure-platejs-dist.mjs' ||
          file === 'tooling/scripts/run-consumer-bundle-budget.mjs' ||
          file === 'tooling/scripts/measure-consumer-bundles.mjs' ||
          file === 'tooling/scripts/consumer-bundle-parsers.mjs' ||
          file.startsWith('tooling/scripts/consumer-bundle/') ||
          file === 'tooling/scripts/ceo/consumer-bundle-metrics.json' ||
          PLATEJS_BUILD_INPUTS.includes(file) ||
          file === 'packages/platejs/tsconfig.json' ||
          ['space', 'paper', 'agent'].some((appName) =>
            templateSharedPathsFor(appName).some((prefix) =>
              file.startsWith(prefix)
            )
          ) ||
          ((file.startsWith('packages/platejs/src/') ||
            file.startsWith('private-apps/space/') ||
            file.startsWith('private-apps/paper/') ||
            file.startsWith('private-apps/agent/')) &&
            !TEST.test(file))
      ),
    // run-consumer-bundle-budget.mjs rebuilds stale packages/platejs/dist,
    // materializes gitignored private-apps/* copies via sync-plate.mjs from tracked
    // sources, and rebuilds stale Space/Paper/Agent outputs before measuring them.
    ignoredReads: [
      'packages/platejs/dist/',
      'private-apps/space/apps/web/dist/',
      'private-apps/paper/dist/',
      'private-apps/agent/.next/',
      MATERIALIZED_PRIVATE_APP_RE,
    ],
    key: [],
    filesOnly: true,
  },
  {
    name: 'private-paper',
    lane: 'pro',
    cores: 4,
    reads: ['packages/platejs/dist', 'packages/cli/dist'],
    holds: ['private-apps/paper'],
    private: true,
    run: 'node private-apps/shared/template-sync/check-template.mjs paper',
    fix: 'Fix private-apps/paper type/test errors and rerun pnpm check private-paper',
    invariant:
      'private-apps/paper builds, typechecks, and passes tests against local Plate packages.',
    affected: templateOwnedAffected('paper'),
    readsCoveredBy: ['private-template-consumers'],
    // sync-plate.mjs overlays built packages/platejs/dist and materialized copies from tracked sources.
    ignoredReads: [
      'packages/platejs/dist/',
      'packages/cli/dist/',
      MATERIALIZED_PRIVATE_APP_RE,
    ],
    key: [],
    filesOnly: true,
  },
  {
    name: 'private-agent',
    lane: 'pro',
    cores: 4,
    reads: ['packages/platejs/dist', 'packages/cli/dist'],
    holds: ['private-apps/agent'],
    private: true,
    run: 'node private-apps/shared/template-sync/check-template.mjs agent',
    fix: 'Fix private-apps/agent type/test errors and rerun pnpm check private-agent',
    invariant:
      'private-apps/agent builds, typechecks, and passes tests against local Plate packages.',
    affected: templateOwnedAffected('agent'),
    readsCoveredBy: ['private-template-consumers'],
    // sync-plate.mjs overlays built packages/platejs/dist, @platejs/cli dist, and materialized copies from tracked sources.
    ignoredReads: [
      'packages/platejs/dist/',
      'packages/cli/dist/',
      MATERIALIZED_PRIVATE_APP_RE,
    ],
    key: [],
    filesOnly: true,
  },
  {
    name: 'private-pro-workbench',
    lane: 'pro',
    cores: 4,
    reads: ['packages/platejs/dist'],
    after: ['public-types'],
    private: true,
    run: 'node tooling/scripts/ensure-platejs-dist.mjs && node private-apps/pro-workbench/scripts/run-check.mjs',
    fix: 'Fix private-apps/pro-workbench worker, SQLite/D1, Playwright E2E, or plate-verify errors and rerun pnpm check private-pro-workbench',
    invariant:
      'All 12 non-template @plate-pro/* domain packs pass typecheck, SQLite/D1 Worker integration tests, live Chromium E2E, and plate-verify against the composed 3-pack @plate-business/* security kernel in private-apps/pro-workbench.',
    affected: touches(
      'private-apps/pro-workbench/',
      'api/pro/registry/',
      'api/scripts/resolve-native-tsc.mjs',
      'business/src/registry/',
      'plate-verify/',
      ...PLATEJS_BUILD_INPUTS
    ),
    // pnpm --filter platejs build rebuilds packages/platejs/dist from tracked sources before checking.
    ignoredReads: ['packages/platejs/dist/'],
    key: [],
    filesOnly: true,
  },
  {
    name: 'private-template-registry-reachability',
    land: true,
    lane: 'pro',
    quick: true,
    private: true,
    run: 'node private-apps/shared/template-sync/check-registry-reachability.mjs',
    fix: 'Follow the Fix line under each problem (regenerate the registry copies, port the upstream change into a stale override, rebuild the export stylesheet, untrack generated files, or fix buyer export leaks/manifests/drizzle journals), remove bare/escaping imports from private-apps/shared/template-sync/, then rerun pnpm check private-template-registry-reachability',
    invariant:
      'The generated src/registry copies in private-apps/{space,paper,agent} match apps/www/src/registry and are all imported, every registry import resolves, src/registry-overrides stays under 5,000 lines with a current baseHash and a reason per shadowed file, public/css/tailwind.css defines every registry style class, buyer sync-engine exports import cleanly in isolation with zero external npm dependencies, buyer exports pass assertCleanBuyerExport with zero internal leaks or stale drizzle journals, and .git-private tracks zero generated files under private-apps/.',
    affected: touches(
      '.gitignore',
      '.gitprivate',
      'api/pro/registry/',
      'apps/www/src/registry/bases/ui-sdk/',
      'apps/www/src/registry/components/editor/',
      'apps/www/src/registry/examples/',
      'apps/www/src/registry/hooks/',
      'apps/www/src/registry/lib/',
      'business/src/registry/',
      'private-apps/',
      'tooling/scripts/local-ci-store.mjs',
      ...PRIVATE_FILES_INPUTS,
      'tooling/scripts/publish-templates.materialize.mjs',
      'tooling/scripts/publish-templates.mjs',
      'tooling/scripts/publish-templates.runner.mjs',
      'tooling/scripts/publish-templates.validate.mjs',
      'tooling/scripts/template-deploy.do-guard.mjs',
      'tooling/scripts/template-deploy.do-lexer.mjs',
      'tooling/scripts/template-deploy.guards.mjs'
    ),
    // pnpm check generates the copies from apps/www/src/registry before any step runs.
    ignoredReads: [MATERIALIZED_PRIVATE_APP_RE],
    key: [],
  },
  {
    name: 'private-template-platejs-imports',
    land: true,
    lane: 'pro',
    quick: true,
    private: true,
    run: 'node private-apps/shared/template-sync/check-platejs-imports.mjs',
    fix: 'Update the broken platejs import in private-apps/{space,paper,agent} or restore the removed export in packages/platejs/src, then rerun pnpm check private-template-platejs-imports',
    invariant:
      'Every static platejs and platejs/* import across private-apps/{space,paper,agent} (source, tests, and tooling) resolves to a real subpath and exported symbol in packages/platejs.',
    affected: privateTemplatePlatejsImportsAffected,
    key: [],
  },
  {
    name: 'private-template-consumers',
    lane: 'pro',
    cores: 2,
    reads: ['packages/platejs/dist', 'packages/cli/dist'],
    holds: ['private-apps/space', 'private-apps/paper', 'private-apps/agent'],
    private: true,
    run: 'node private-apps/shared/template-sync/check-consumers.mjs space paper agent',
    scopedRun: 'node private-apps/shared/template-sync/check-consumers.mjs',
    readsRun:
      'node private-apps/shared/template-sync/check-consumers.mjs space paper agent --skip-typecheck',
    fix: 'Fix the type errors in the changed Plate subpaths, apps/www/src/registry files or private-apps/{space,paper,agent} source and rerun pnpm check private-template-consumers',
    invariant:
      'Every private template (Space, Paper, Agent) whose imported Plate/Plite subpaths or generated registry files changed typechecks against local Plate packages.',
    affected: privateTemplateConsumersAffected,
    // Template-owned files, sync-plate.mjs/engine.mjs, and Pro/Business/edge-guard
    // sources are checked by private-{space,paper,agent} in --deep.
    readsCoveredBy: ['private-space', 'private-paper', 'private-agent'],
    // sync-plate.mjs builds packages/platejs/dist and materializes
    // gitignored private-apps/* copies from canonical tracked sources before typecheck.
    ignoredReads: [
      'packages/platejs/dist/',
      'packages/cli/dist/',
      MATERIALIZED_PRIVATE_APP_RE,
    ],
    key: [],
    filesOnly: true,
  },
  {
    name: 'private-api-manifests',
    land: true,
    lane: 'pro',
    private: true,
    run: 'node tooling/scripts/check-api-manifests.mjs',
    fix: 'Run `cd api && pnpm run build:pro-catalog` / `bun business/scripts/build-artifacts.ts` for stale manifests, or bump `plate-verify/package.json` when plate-verify bundle sources changed',
    invariant:
      'Generated api/src/pro/catalog-manifest.generated.ts and api/src/generated/business-manifest.generated.ts match api/pro/ and business/ sources, and plate-verify/package.json is bumped whenever plate-verify bundle inputs change.',
    affected: touches(
      'api/pnpm-workspace.yaml',
      'api/pro/registry/',
      'api/pro/skills/',
      'api/scripts/build-pro-catalog.ts',
      'api/src/generated/business-manifest.generated.ts',
      'api/src/pro/catalog-manifest.generated.ts',
      'business/pnpm-workspace.yaml',
      'business/scripts/build-artifacts.ts',
      'business/skills/',
      'business/src/registry/',
      'packages/platejs/package.json',
      'packages/platejs/src/test/arbitrary-schema.ts',
      'packages/platejs/src/test/arbitrary-text.ts',
      'packages/platejs/src/test/arbitrary.ts',
      'tooling/e2e/laws/',
      'tooling/verify-core/',
      'plate-verify/package.json',
      'plate-verify/scripts/build.mjs',
      'plate-verify/src/',
      'tooling/scripts/check-api-manifests.mjs'
    ),
    key: [],
  },
  {
    name: 'private-api',
    lane: 'pro',
    cores: 6,
    reads: ['packages/platejs/dist', 'packages/cli/dist'],
    private: true,
    run: 'node api/scripts/run-private-api-check.mjs',
    fix: 'Fix api/ or business/ catalog, Pro registry buyer typecheck, typecheck, or test failures and rerun pnpm check private-api',
    invariant:
      'api/ and business/ pass Pro catalog, 100% Pro registry buyer type coverage, business boundary, typecheck, and unit tests.',
    affected: touches(
      'api/',
      'business/',
      'plate-verify/',
      'packages/cli/package.json',
      'packages/platejs/package.json',
      'private-apps/agent/components.json',
      'private-apps/agent/package.json',
      'private-apps/agent/wrangler.jsonc',
      'private-apps/paper/components.json',
      'private-apps/paper/package.json',
      'private-apps/pro-workbench/README.md',
      'private-apps/space/apps/web/components.json',
      'private-apps/space/apps/web/package.json',
      'private-apps/space/package.json',
      'apps/www/src/app/(app)/account/account-catalog.ts',
      'apps/www/src/app/(app)/account/account-catalog-pro',
      'apps/www/src/app/(app)/account/account-catalog-business.ts',
      'apps/www/src/app/(app)/account/account-catalog-cn.ts',
      'apps/www/src/app/(app)/pricing/business-invoice-po-section.tsx',
      'apps/www/src/app/(app)/pricing/business-invoice-po-validation.ts',
      'apps/www/src/lib/pricing.ts',
      'content/docs/',
      'skills/plate/references/',
      ...ENSURE_PLATEJS_DIST_INPUTS
    ),
    key: [],
    ignoredReads: ['packages/platejs/dist/', 'packages/cli/dist/'],
    standaloneLockfiles: true,
  },
  {
    name: 'private-business-tests',
    lane: 'pro',
    cores: 6,
    reads: ['packages/platejs/dist'],
    private: true,
    run: 'node business/scripts/run-private-business-check.mjs',
    fix: 'Fix business/ typecheck, security tests, or artifacts and rerun pnpm check private-business-tests',
    invariant:
      'All business/ packs and tests typecheck cleanly, pass artifact checks, and pass all security-kernel, compliance-pdf, and security-proof canary specs against built plitejs and platejs dist.',
    affected: (files) =>
      files.some(
        (file) =>
          file.startsWith('business/') ||
          file === 'api/scripts/resolve-native-tsc.mjs' ||
          ENSURE_PLATEJS_DIST_INPUTS.some((prefix) =>
            prefix.endsWith('/') ? file.startsWith(prefix) : file === prefix
          ) ||
          PLATEJS_BUILD_INPUTS.includes(file) ||
          (file.startsWith('packages/platejs/src/') && !TEST.test(file))
      ),
    // ensure-platejs-dist.mjs rebuilds packages/platejs/dist from tracked sources when stale.
    ignoredReads: ['packages/platejs/dist/'],
    key: [],
    filesOnly: true,
  },
  {
    name: 'private-plate-verify',
    lane: 'pro',
    cores: 8,
    reads: ['packages/platejs/dist'],
    private: true,
    run: 'node tooling/scripts/ensure-platejs-dist.mjs && node plate-verify/scripts/run-check.mjs',
    fix: 'Fix plate-verify/ typecheck, bundle build, or must-fail canary failures and rerun pnpm check private-plate-verify',
    invariant:
      'plate-verify typechecks, builds dist/plate-verify.mjs, and passes all must-fail mutation-canary and integration tests against built plitejs and platejs dist.',
    affected: (files) =>
      files.some(
        (file) =>
          file === 'tooling/scripts/ensure-platejs-dist.mjs' ||
          file === 'tooling/config/bun-test-shard-preload.mjs' ||
          file === 'api/scripts/resolve-native-tsc.mjs' ||
          file.startsWith('plate-verify/') ||
          file.startsWith('business/src/registry/') ||
          file.startsWith('business/test/') ||
          file === 'packages/cli/package.json' ||
          file === 'packages/platejs/src/test/arbitrary.ts' ||
          file === 'packages/platejs/src/test/arbitrary-schema.ts' ||
          file === 'packages/platejs/src/test/arbitrary-text.ts' ||
          file.startsWith('tooling/e2e/laws/') ||
          file.startsWith('tooling/verify-core/') ||
          PLATEJS_BUILD_INPUTS.includes(file) ||
          (file.startsWith('packages/platejs/src/') && !TEST.test(file))
      ),
    // ensure-platejs-dist.mjs rebuilds packages/platejs/dist and run-check.mjs rebuilds plate-verify/dist from tracked sources when missing or stale.
    ignoredReads: ['packages/platejs/dist/', 'plate-verify/dist/'],
    key: [],
    filesOnly: true,
  },
  {
    name: 'private-imports',
    land: true,
    lane: 'non-gating',
    run: 'node tooling/scripts/git-private.mjs imports',
    fix: 'Remove imports from private files or unit test runners in public source, or move the importing file to .gitprivate',
    invariant:
      'Public tracked files never import plate-private files or unit test runners.',
    affected: (files, retargeted) =>
      canRetargetImports(files, retargeted) ||
      files.filter((file) => CODE.test(file)),
    key: [],
    // Resolving an import probes these generated files and folders, and git
    // ignores them, so no file in them can be private.
    ignoredReads: [
      'apps/www/.source/',
      'apps/www/public/r/',
      'apps/www/src/__registry__/',
      'apps/www/src/generated/api-reference-manifest.json',
      'apps/www/src/generated/component-props-manifest.json',
    ],
  },
  {
    name: 'manifests',
    land: true,
    lane: 'packages',
    quick: true,
    run: 'pnpm test:manifests',
    fix: 'Fix workspace:* dependency ownership in packages/*/package.json, package names in .changeset/*.md, or run pnpm install --no-frozen-lockfile to sync pnpm-lock.yaml',
    invariant:
      'Workspace package manifests declare valid internal dependencies, match pnpm-lock.yaml, and every changeset targets an existing workspace package.',
    affected: (files) =>
      files.some(
        (file) =>
          file.startsWith('.changeset/') ||
          file.startsWith('packages/') ||
          file.startsWith('tooling/entrypoints/') ||
          file === 'tooling/scripts/check-changeset-contracts.mjs' ||
          file === 'tooling/scripts/check-pnpm-lockfile-importers.mjs' ||
          file === 'tooling/scripts/check-workspace-package-manifests.mjs' ||
          file === 'pnpm-lock.yaml' ||
          file === 'pnpm-workspace.yaml' ||
          file === 'package.json' ||
          /^apps\/[^/]+\/package\.json$/u.test(file)
      ),
    key: [],
  },
  {
    // Live-checkout GA cutover readiness assertions are quarantined out of
    // test-slow-tooling-core so pre-GA repo drift never poisons tooling runs.
    name: 'ga-preflight',
    lane: 'non-gating',
    private: true,
    optIn: '--audit',
    run: 'node --test tooling/scripts/ga-cutover.live.mjs',
    fix: 'Update tooling/scripts/ga-cutover.mjs rules or fix the flagged pre-GA checkout surface, then rerun pnpm check ga-preflight',
    invariant:
      'Live checkout passes GA cutover preflight, dry-run Step 1/Step 4 transforms, Gate 8 trade-dress clearance, active-channel starter checks, and Gate 9 bill protection.',
    affected: touches(
      'tooling/scripts/ga-cutover.mjs',
      'tooling/scripts/ga-cutover/',
      'tooling/scripts/ga-cutover.live.mjs',
      'tooling/scripts/ga-cutover.test.mjs'
    ),
    key: [],
  },
  {
    // It asks shadcn's live theme service about every value /create offers,
    // and that service can retire a value with no change here, so its pass
    // lasts one day.
    name: 'create-options',
    lane: 'non-gating',
    run: 'pnpm --filter www check:create-options',
    fix: 'Drop rejected preset values from apps/www/src/lib/plate-create-config.ts (or retry on transient network error)',
    invariant:
      'Every /create preset option offered by www is accepted by the shadcn theme service.',
    optIn: '--audit',
    affected: touches(
      'apps/www/package.json',
      'apps/www/scripts/check-create-options.mts',
      'apps/www/src/lib/plate-create-',
      'apps/www/src/lib/plate-create.ts',
      'apps/www/src/lib/plate-registry-styles.ts'
    ),
    key: ['date'],
  },
  {
    name: 'toolbar-variants',
    lane: 'www',
    reads: ['packages/platejs/dist', 'packages/cli/dist'],
    run: 'pnpm --filter www check:toolbar-variants',
    fix: 'Fix toolbar variant type/bundle errors in apps/www/src/registry/ and rerun pnpm --filter www check:toolbar-variants',
    invariant:
      'All copied toolbar component variants typecheck and bundle cleanly for the browser.',
    affected: source,
    key: [],
  },
  {
    name: 'barrels',
    lane: 'packages',
    alone: 'rewrites tracked files',
    run: 'pnpm brl',
    unchangedFiles: packageDiff,
    write: 'pnpm brl',
    invariant: 'Package barrel index files match exported source files.',
    affected: source,
    key: [],
  },
];
