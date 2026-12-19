import { MATERIALIZED_PRIVATE_APP_RE } from '../private-files.mjs';
import {
  canRetargetImports,
  CODE,
  packageDiff,
  source,
  TEST,
  touches,
} from './affected.mjs';
import { steps as governanceSteps } from './steps-repo-governance.mjs';
import { steps as packageSteps } from './steps-repo-packages.mjs';
import {
  privateTemplateConsumersAffected,
  templateOwnedAffected,
  templateSchemaCompatAffected,
  templateSharedPathsFor,
} from './targets.mjs';

export const steps = [
  ...packageSteps,
  ...governanceSteps,
  {
    name: 'template-schema-compat',
    holds: ['packages/plitejs/dist', 'packages/platejs/dist'],
    private: true,
    run: 'sh -c "cd private-apps/space && node tooling/sync-plate.mjs --local --packages-only && (if [ -d apps/web ]; then cd apps/web; fi && bun test --conditions=production src/components/editor/document-migrations.test.ts) && cd ../paper && node tooling/sync-plate.mjs --local --no-build --packages-only && bun test --conditions=production src/components/editor/document-migrations.test.ts"',
    fix: 'Bump SPACE_SCHEMA or PAPER_SCHEMA, add a migration step, refresh space.schema.json / paper.schema.json, and rerun pnpm check template-schema-compat',
    invariant:
      'Paper named schemas allow additive evolution while failing CI on unbumped breaking changes; Space enforces browser/room parity and guards live SyncServer rooms against unbumped fingerprint drift.',
    affected: templateSchemaCompatAffected,
    key: [],
    filesOnly: true,
  },
  {
    name: 'private-space',
    holds: ['packages/plitejs/dist', 'packages/platejs/dist'],
    private: true,
    run: 'sh -c "cd private-apps/space && node tooling/sync-plate.mjs --local --packages-only && bun run check && bun run test && bun test tooling/internal"',
    fix: 'Fix private-apps/space type/test errors and rerun pnpm check private-space',
    invariant:
      'private-apps/space builds, typechecks, and passes tests against local Plate packages.',
    affected: templateOwnedAffected('space'),
    key: [],
    filesOnly: true,
  },
  {
    name: 'consumer-bundle-packages',
    land: true,
    private: true,
    run: 'node tooling/scripts/measure-consumer-bundles.mjs --from-source --packages-only --check',
    fix: 'Trim plitejs/platejs consumer bundle growth or unintended lens-runtime leaks, or refresh tooling/scripts/ceo/consumer-bundle-metrics.json with node tooling/scripts/measure-consumer-bundles.mjs --write',
    invariant:
      'Minimal plitejs/platejs source consumer bundles stay within the recorded shrink-only gzip budget and never pull lens runtime modules into non-lens consumers.',
    affected: (files) =>
      files.some(
        (file) =>
          file === 'tooling/scripts/measure-consumer-bundles.mjs' ||
          file === 'tooling/scripts/consumer-bundle-parsers.mjs' ||
          file === 'tooling/scripts/ceo/consumer-bundle-metrics.json' ||
          file === 'packages/plitejs/package.json' ||
          file === 'packages/platejs/package.json' ||
          file === 'packages/platejs/tsconfig.json' ||
          ((file.startsWith('packages/plitejs/src/') ||
            file.startsWith('packages/platejs/src/')) &&
            !TEST.test(file))
      ),
    key: [],
  },
  {
    name: 'consumer-bundle-budget',
    cores: 4,
    holds: [
      'packages/plitejs/dist',
      'packages/platejs/dist',
      'private-apps/space/dist',
      'private-apps/space/apps/web/dist',
      'private-apps/paper/dist',
      'private-apps/agent/.next',
    ],
    private: true,
    run: 'node tooling/scripts/run-consumer-bundle-budget.mjs',
    fix: 'Trim consumer bundle or Space/Paper/Agent initial route preload growth, or refresh tooling/scripts/ceo/consumer-bundle-metrics.json with node tooling/scripts/measure-consumer-bundles.mjs --write',
    invariant:
      'Minimal plitejs/platejs consumer bundles and Space/Paper/Agent initial route preloads stay within the recorded shrink-only gzip and chunk-count baseline.',
    affected: (files) =>
      files.some(
        (file) =>
          file === 'tooling/scripts/run-consumer-bundle-budget.mjs' ||
          file === 'tooling/scripts/measure-consumer-bundles.mjs' ||
          file === 'tooling/scripts/consumer-bundle-parsers.mjs' ||
          file === 'tooling/scripts/ceo/consumer-bundle-metrics.json' ||
          file === 'packages/plitejs/package.json' ||
          file === 'packages/platejs/package.json' ||
          file === 'packages/platejs/tsconfig.json' ||
          file === 'packages/plitejs/tsdown.config.mts' ||
          file === 'packages/platejs/tsdown.config.mts' ||
          file === 'tooling/config/tsdown.config.ts' ||
          file === 'tooling/config/direct-package.config.mts' ||
          ['space', 'paper', 'agent'].some((appName) =>
            templateSharedPathsFor(appName).some((prefix) =>
              file.startsWith(prefix)
            )
          ) ||
          file === 'private-apps/agent/tests/e2e/live-blocks.spec.ts' ||
          ((file.startsWith('packages/plitejs/src/') ||
            file.startsWith('packages/platejs/src/') ||
            file.startsWith('private-apps/space/') ||
            file.startsWith('private-apps/paper/') ||
            file.startsWith('private-apps/agent/')) &&
            !TEST.test(file))
      ),
    // run-consumer-bundle-budget.mjs rebuilds stale packages/{platejs,plitejs}/dist,
    // materializes gitignored private-apps/* copies via sync-plate.mjs from tracked
    // sources, and rebuilds stale Space/Paper/Agent outputs before measuring them.
    ignoredReads: [
      'packages/platejs/dist/',
      'packages/plitejs/dist/',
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
    holds: ['packages/plitejs/dist', 'packages/platejs/dist'],
    private: true,
    run: 'sh -c "cd private-apps/paper && node tooling/sync-plate.mjs --local --packages-only && bun run check && bun run test"',
    fix: 'Fix private-apps/paper type/test errors and rerun pnpm check private-paper',
    invariant:
      'private-apps/paper builds, typechecks, and passes tests against local Plate packages.',
    affected: templateOwnedAffected('paper'),
    key: [],
    filesOnly: true,
  },
  {
    name: 'private-agent',
    holds: ['packages/plitejs/dist', 'packages/platejs/dist'],
    private: true,
    run: 'sh -c "cd private-apps/agent && node tooling/sync-plate.mjs --local --packages-only && bun run check && bun run test"',
    fix: 'Fix private-apps/agent type/test errors and rerun pnpm check private-agent',
    invariant:
      'private-apps/agent builds, typechecks, and passes tests against local Plate packages.',
    affected: templateOwnedAffected('agent'),
    key: [],
    filesOnly: true,
  },
  {
    name: 'private-pro-workbench',
    holds: ['packages/plitejs/dist', 'packages/platejs/dist'],
    private: true,
    run: 'pnpm turbo run build --filter=plitejs --filter=platejs && pnpm --dir private-apps/pro-workbench run check',
    fix: 'Fix private-apps/pro-workbench worker, SQLite/D1, Playwright E2E, or plate-verify errors and rerun pnpm check private-pro-workbench',
    invariant:
      'All 12 non-template @plate-pro/* domain packs pass typecheck, SQLite/D1 Worker integration tests, live Chromium E2E, and plate-verify against the composed 3-pack @plate-business/* security kernel in private-apps/pro-workbench.',
    affected: touches(
      'private-apps/pro-workbench/',
      'api/pro/registry/',
      'business/src/registry/',
      'plate-verify/'
    ),
    key: [],
    filesOnly: true,
  },
  {
    name: 'private-template-consumers',
    cores: 2,
    holds: ['packages/plitejs/dist', 'packages/platejs/dist'],
    private: true,
    run: 'node private-apps/shared/template-sync/check-consumers.mjs space paper agent',
    scopedRun: 'node private-apps/shared/template-sync/check-consumers.mjs',
    readsRun:
      'node private-apps/shared/template-sync/check-consumers.mjs space paper agent --skip-typecheck',
    fix: 'Sync affected private-apps/{space,paper,agent} consumers against changed Plate subpaths or mirrored registry files and rerun pnpm check private-template-consumers',
    invariant:
      'Every private template (Space, Paper, Agent) whose imported Plate/Plite subpaths or mirrored registry files changed typechecks against local Plate packages.',
    affected: privateTemplateConsumersAffected,
    // Template-owned files, sync-plate.mjs/engine.mjs, and Pro/Business/edge-guard
    // sources are checked by private-{space,paper,agent} in --deep.
    readsCoveredBy: ['private-space', 'private-paper', 'private-agent'],
    // sync-plate.mjs builds packages/platejs/dist and materializes
    // gitignored private-apps/* copies from canonical tracked sources before typecheck.
    ignoredReads: ['packages/platejs/dist/', MATERIALIZED_PRIVATE_APP_RE],
    key: [],
    filesOnly: true,
  },
  {
    name: 'private-api-manifests',
    land: true,
    private: true,
    run: 'node tooling/scripts/check-api-manifests.mjs',
    fix: 'Run `cd api && pnpm run build:pro-catalog` and `bun business/scripts/build-artifacts.ts` to refresh the generated manifests',
    invariant:
      'Generated api/src/pro/catalog-manifest.generated.ts and api/src/generated/business-manifest.generated.ts match api/pro/ and business/ sources.',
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
      'tooling/scripts/check-api-manifests.mjs'
    ),
    key: [],
  },
  {
    name: 'private-api',
    cores: 3,
    holds: [
      'packages/plitejs/dist',
      'packages/platejs/dist',
      'packages/cli/dist',
    ],
    private: true,
    run: `sh -c '(pnpm turbo run build --filter=plitejs --filter=platejs --filter=@platejs/cli) & p1=$!; (cd api && pnpm run check:pro-catalog && pnpm run check:business && if [ -x ../node_modules/.bin/tsc ]; then ../node_modules/.bin/tsc --noEmit; else pnpm typecheck; fi) & p2=$!; wait "$p1"; s1=$?; wait "$p2"; s2=$?; [ "$s1" -eq 0 ] && [ "$s2" -eq 0 ] && cd api && pnpm test'`,
    fix: 'Fix api/ or business/ catalog, typecheck, or test failures and rerun pnpm check private-api',
    invariant:
      'api/ and business/ pass Pro catalog, business boundary, typecheck, and unit tests.',
    affected: touches(
      'api/',
      'business/',
      'plate-verify/',
      'private-apps/pro-workbench/README.md',
      'apps/www/src/app/(app)/account/account-catalog.ts',
      'apps/www/src/app/(app)/account/account-catalog-pro.ts',
      'apps/www/src/app/(app)/account/account-catalog-business.ts',
      'apps/www/src/app/(app)/account/account-catalog-cn.ts',
      'apps/www/src/lib/pricing.ts',
      'content/docs/',
      'skills/plate/references/'
    ),
    key: [],
    filesOnly: true,
    standaloneLockfiles: true,
  },
  {
    name: 'private-business-tests',
    cores: 3,
    holds: ['packages/plitejs/dist', 'packages/platejs/dist'],
    private: true,
    run: 'pnpm turbo run build --filter=plitejs --filter=platejs && pnpm --dir business typecheck && pnpm --dir business run check:artifacts && pnpm --dir business test',
    fix: 'Fix business/ typecheck, security tests, or artifacts and rerun pnpm check private-business-tests',
    invariant:
      'All business/ packs and tests typecheck cleanly, pass artifact checks, and pass all security-kernel, compliance-pdf, and security-proof canary specs against built plitejs and platejs dist.',
    affected: (files) =>
      files.some(
        (file) =>
          file.startsWith('business/') ||
          ((file.startsWith('packages/plitejs/src/') ||
            file.startsWith('packages/platejs/src/')) &&
            !TEST.test(file))
      ),
    key: [],
    filesOnly: true,
  },
  {
    name: 'private-plate-verify',
    cores: 6,
    holds: ['packages/plitejs/dist', 'packages/platejs/dist'],
    private: true,
    run: 'pnpm turbo run build --filter=plitejs --filter=platejs && pnpm --dir plate-verify typecheck && pnpm --dir plate-verify build && pnpm --dir plate-verify test',
    fix: 'Fix plate-verify/ typecheck, bundle build, or must-fail canary failures and rerun pnpm check private-plate-verify',
    invariant:
      'plate-verify typechecks, builds dist/plate-verify.mjs, and passes all must-fail mutation-canary and integration tests against built plitejs and platejs dist.',
    affected: (files) =>
      files.some(
        (file) =>
          file.startsWith('plate-verify/') ||
          file.startsWith('business/src/registry/') ||
          file.startsWith('business/test/') ||
          file === 'packages/cli/package.json' ||
          ((file.startsWith('packages/plitejs/src/') ||
            file.startsWith('packages/platejs/src/')) &&
            !TEST.test(file))
      ),
    key: [],
    filesOnly: true,
  },
  {
    name: 'private-imports',
    land: true,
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
    run: 'pnpm --filter www check:create-options',
    fix: 'Drop rejected preset values from apps/www/src/lib/plate-create.ts (or retry on transient network error)',
    invariant:
      'Every /create preset option offered by www is accepted by the shadcn theme service.',
    optIn: '--audit',
    affected: touches(
      'apps/www/package.json',
      'apps/www/scripts/check-create-options.mts',
      'apps/www/src/lib/plate-create-theme.ts',
      'apps/www/src/lib/plate-create.ts',
      'apps/www/src/lib/plate-registry-styles.ts'
    ),
    key: ['date'],
  },
  {
    name: 'toolbar-variants',
    holds: [
      'packages/plitejs/dist',
      'packages/platejs/dist',
      'packages/cli/dist',
    ],
    after: ['public-types'],
    run: 'pnpm --filter www check:toolbar-variants',
    fix: 'Fix toolbar variant type/bundle errors in apps/www/src/registry/ and rerun pnpm --filter www check:toolbar-variants',
    invariant:
      'All copied toolbar component variants typecheck and bundle cleanly for the browser.',
    affected: source,
    key: [],
  },
  {
    name: 'barrels',
    alone: 'rewrites tracked files',
    run: 'pnpm brl',
    unchangedFiles: packageDiff,
    write: 'pnpm brl',
    invariant: 'Package barrel index files match exported source files.',
    affected: source,
    key: [],
  },
];
