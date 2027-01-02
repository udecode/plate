import {
  gauntletReach,
  PRIVATE_FILES_INPUTS,
  TEST,
  touches,
} from './affected.mjs';
import { isContractProofScanFile } from './contract-proof-scan.mjs';
import { createDocsGovernanceSteps } from './steps-repo-governance-docs.mjs';

const NO_PUBLIC_PLITE_ROOTS = [
  '.github/ISSUE_TEMPLATE/',
  'apps/www/src/',
  'packages/cli/src/',
  'packages/platejs/src/',
  'skills/plate/',
];
const isPublicPliteFile = (file) =>
  NO_PUBLIC_PLITE_ROOTS.some((prefix) => file.startsWith(prefix)) &&
  !file.startsWith('apps/www/src/generated/') &&
  !file.startsWith('apps/www/src/registry/changelog/') &&
  !file.endsWith('/CHANGELOG.md') &&
  !file.includes('/__registry__/') &&
  !file.includes('/__tests__/') &&
  !TEST.test(file);

const UI_SLOP_ROOTS = [
  'apps/www/src/',
  'apps/browser-harness/src/',
  'private-apps/space/apps/web/src/',
  'private-apps/paper/src/',
  'private-apps/agent/src/',
];
const UI_SLOP_EXT_RE = /\.(?:[cm]?tsx?|css)$/u;
const UI_SLOP_SKIP_DIR_RE =
  /(?:^|\/)(?:__registry__|\.next|dist|generated|node_modules)\//u;
const isUiSlopSourceFile = (file) =>
  UI_SLOP_ROOTS.some((prefix) => file.startsWith(prefix)) &&
  UI_SLOP_EXT_RE.test(file) &&
  !TEST.test(file) &&
  !UI_SLOP_SKIP_DIR_RE.test(file);

const PROD_GUARD_FULL_TOUCHES = touches(
  '.agents/skills/prod-guard/',
  '.gitignore',
  '.prod-guard.json',
  '.github/actions/',
  '.github/workflows/',
  'README.md',
  'SECURITY.md',
  'api/',
  'apps/browser-harness/next.config',
  'apps/www/next.config',
  'apps/www/public/.well-known/security.txt',
  'apps/www/src/app/robots.ts',
  'apps/www/vercel.json',
  'apps/www/wrangler.',
  'business/',
  'content/docs/license.mdx',
  'packages/platejs/THIRD_PARTY_NOTICES.md',
  'packages/platejs/src/core/define-schema.ts',
  'packages/platejs/src/sync/',
  'plate-verify/',
  'private-apps/',
  'tooling/scripts/ceo/go-live-probes.mjs',
  'tooling/scripts/ceo/go-live-prod-guard.mjs',
  'tooling/scripts/ceo/go-live-sensors.mjs',
  'tooling/scripts/check-prod-guard.mjs',
  'vercel.json',
  'wrangler.'
);
const PROD_GUARD_SCOPED_FULL_PREFIXES = [
  'apps/www/src/app/(app)/account/',
  'apps/www/src/app/(app)/og/',
  'apps/www/src/app/(app)/pricing/',
  'apps/www/src/app/(app)/privacy/',
  'apps/www/src/app/(app)/security/',
  'apps/www/src/app/(app)/terms/',
  'apps/www/src/app/api/',
  'apps/www/src/app/rd/',
];
const PROD_GUARD_SCOPED_FULL_EXACT = new Set([
  'apps/www/src/app/robots.ts',
  'apps/www/src/lib/account-session-store.ts',
  'apps/www/src/lib/account-session-types.ts',
  'apps/www/src/lib/account-session.ts',
  'apps/www/src/lib/pricing.ts',
  'apps/www/src/lib/trust-subprocessors.ts',
  'apps/www/src/proxy.ts',
  'apps/www/src/registry/components/editor/artifact-sheets-plugin.ts',
]);
const PROD_GUARD_SCOPED_CODE_RE = /\.(?:[cm]?[jt]sx?)$/u;
const PROD_GUARD_AI_GUARD_RE =
  /(?:^|\/)(?:ai-models|ai-route-guard|bill-protection)\.ts$/u;
const isProdGuardScopedAppFile = (file) =>
  (file.startsWith('apps/www/src/') ||
    file.startsWith('apps/browser-harness/src/')) &&
  !PROD_GUARD_SCOPED_FULL_EXACT.has(file) &&
  !PROD_GUARD_SCOPED_FULL_PREFIXES.some((prefix) => file.startsWith(prefix)) &&
  !/(?:^|\/)(?:__registry__|__tests__)\//u.test(file) &&
  !PROD_GUARD_AI_GUARD_RE.test(file) &&
  !TEST.test(file) &&
  !/\.d\.[cm]?ts$/u.test(file) &&
  PROD_GUARD_SCOPED_CODE_RE.test(file);

export const steps = [
  {
    name: 'registry-icons',
    land: false,
    lane: 'www',
    run: 'node apps/www/scripts/check-registry-icons.mts',
    fix: 'Render every Lucide icon as a direct JSX element present in all icon libraries (or map it in apps/www/scripts/icon-names.mts)',
    invariant:
      'Every registry Lucide icon is a JSX element mapped across all supported icon libraries.',
    affected: touches(
      'apps/www/scripts/check-registry-icons.mts',
      'apps/www/scripts/icon-names.mts',
      'apps/www/scripts/lucide-icons.mts',
      'apps/www/scripts/registry-imports.mts',
      'apps/www/scripts/registry-imports/',
      'apps/www/src/lib/registry-icon-placeholder.ts',
      'apps/www/src/registry/'
    ),
    key: [],
  },
  {
    name: 'ui-slop',
    land: false,
    lane: 'www',
    run: 'node tooling/scripts/check-ui-slop.mjs',
    fix: "Replace sparkle/wand icons with <PlateAiIcon /> from '@/registry/components/editor/plate-ai-icon', square curved single-side borders (e.g. rounded-r-md rounded-l-none border-l-2), add whitespace-break-spaces break-words on <EditorContent disableDefaultStyles> or direct platejs/static <EditorStatic> mounts, gate leading-separator truncate spans with a container query or shrink-0, move {props.children} outside flex/grid gap-* or space-* pill/card containers in inline/void EditorElements, and replace transition-all/ease-in/scale-0/isAnimating/onAnimationEnd in editor registry components with explicit GPU transitions",
    invariant:
      'Plate and template UI avoid curved single-side border hooks, generic sparkle/wand AI icon slop, <EditorContent disableDefaultStyles> / direct platejs/static <EditorStatic> mounts that drop preserved whitespace, unguarded leading-separator truncate spans that collapse to orphan `·…` stubs, void EditorElement children placed directly inside flex/grid gap-* or space-* containers, and banned motion slop (transition-all, ease-in, scale-0, isAnimating, onAnimationEnd) in editor registry components.',
    affected: (files) =>
      touches(
        'tooling/scripts/check-ui-slop.mjs',
        'tooling/scripts/check-ui-slop-classes.mjs',
        'tooling/scripts/check-ui-slop-jsx.mjs',
        'tooling/scripts/check-ui-slop-void-flex.mjs',
        'tooling/scripts/check-ui-slop.test.mjs',
        ...PRIVATE_FILES_INPUTS
      )(files) || files.filter(isUiSlopSourceFile),
    key: [],
  },
  {
    name: 'demo-craft',
    land: false,
    lane: 'www',
    run: 'node tooling/scripts/check-demo-craft.mjs --check',
    fix: 'node tooling/scripts/check-demo-craft.mjs',
    invariant:
      'Registry and preview demos tell a product story without QA-harness controls, synthetic copy, visible JSON dumps, >300-line bloat, ignored iframeHeight metadata, or hardcoded heights exceeding their /blocks frame.',
    affected: (files) =>
      touches(
        'apps/www/src/components/',
        'apps/www/src/registry/examples/',
        'apps/www/src/previews/',
        'apps/www/src/app/(app)/account/account-catalog',
        'apps/www/src/app/(app)/blocks/blocks-catalog',
        'apps/www/src/app/(app)/blocks/block-preview-frame.tsx',
        'apps/www/src/lib/block-frame-height.ts',
        'apps/www/src/registry/registry-blocks.ts',
        'apps/www/src/registry/registry-examples.ts',
        'private-apps/pro-workbench/src/',
        'tooling/scripts/check-demo-craft.mjs',
        'tooling/scripts/check-demo-craft-catalog.mjs',
        'tooling/scripts/check-demo-craft-catalog-parsers.mjs',
        'tooling/scripts/check-demo-craft-contracts.mjs',
        'tooling/scripts/check-demo-craft-baseline.json',
        'tooling/scripts/finding-baseline.mjs'
      )(files) ||
      files.some(
        (file) =>
          (file.startsWith('content/docs/') &&
            file.endsWith('.mdx') &&
            !file.endsWith('.cn.mdx')) ||
          ((file.startsWith('apps/www/tests/browser/') ||
            file.startsWith('api/pro/registry/playwright-suite/')) &&
            (file.endsWith('.ts') || file.endsWith('.tsx')))
      ),
    key: [],
  },
  {
    name: 'plate-brand',
    land: false,
    lane: 'www',
    run: 'node tooling/scripts/check-plate-brand.mjs',
    fix: 'Remove leaked Plite/v2 codenames, internal blueprints, jargon, or writing-check slop from the flagged public Plate surface',
    invariant:
      'Public Plate surfaces keep clean Plate/Space/Paper branding, no internal blueprints or jargon, concise commercial bullets, and writing-check compliance.',
    affected: touches(
      'apps/www/src/app/(app)/page.tsx',
      'apps/www/src/app/(app)/_components/',
      'apps/www/src/app/(app)/pricing',
      'apps/www/src/app/(app)/compare',
      'apps/www/src/app/(app)/account',
      'apps/www/src/app/(app)/blocks/',
      'apps/www/src/app/(app)/terms/',
      'apps/www/src/app/(app)/privacy/',
      'apps/www/src/app/(app)/security/',
      'apps/www/src/app/(view)/create-preview/',
      'apps/www/src/app/cn/page.tsx',
      'apps/www/src/app/cn/pricing',
      'apps/www/src/app/cn/account',
      'apps/www/src/components/bench/comparison.tsx',
      'apps/www/src/components/plate-pro-icon.tsx',
      'apps/www/src/lib/bench/peers.ts',
      'apps/www/src/lib/docs-markdown.ts',
      'apps/www/src/lib/docs-markdown-tokens.ts',
      'apps/www/src/lib/editor-comparison/',
      'apps/www/src/lib/pricing.ts',
      'apps/www/src/lib/setup-prompts.ts',
      'apps/www/src/registry/examples/',
      'content/docs/',
      'private-apps/agent/',
      'private-apps/paper/',
      'private-apps/space/',
      'skills/plate/',
      'tooling/scripts/check-plate-brand.mjs',
      'tooling/scripts/check-template-logos.mjs',
      'tooling/scripts/generate-template-logos.mjs',
      ...PRIVATE_FILES_INPUTS
    ),
    key: [],
  },
  {
    name: 'no-public-plite',
    land: true,
    lane: 'shared',
    quick: true,
    run: 'node tooling/scripts/check-no-public-plite.mjs',
    fix: 'Remove user-facing plite/Plite/plitejs identifiers, routes, and strings from the flagged public files and rerun pnpm check no-public-plite',
    invariant:
      'Public GitHub issue templates, published package sources, www app sources, and public Plate skill docs contain no word-boundary plite/Plite/plitejs leaks.',
    affected: (files) =>
      touches('tooling/scripts/check-no-public-plite.mjs')(files) ||
      files.some(isPublicPliteFile),
    key: [],
  },
  {
    name: 'lanes',
    land: false,
    lane: 'non-gating',
    quick: true,
    private: true,
    run: 'node tooling/scripts/check-lanes.mjs --verify-map',
    fix: 'Resolve overlapping lane globs in tooling/scripts/check-lanes.mjs and rerun pnpm check lanes',
    invariant:
      'All 9 parallel Wave 1 lane write-sets in tooling/scripts/check-lanes.mjs are pairwise disjoint across tracked repository files.',
    affected: (files, retargeted = []) =>
      touches(
        'tooling/scripts/check-lanes.mjs',
        'tooling/scripts/check-lanes/'
      )(files) ||
      touches(
        'apps/browser-harness/',
        'apps/www/src/registry/',
        'content/docs/guides/',
        'packages/platejs/'
      )(retargeted),
    key: [],
  },
  {
    name: 'registry-changelog',
    land: false,
    lane: 'www',
    run: 'node tooling/scripts/generate-ui-changelog-entries.mjs --check',
    write: 'node tooling/scripts/generate-ui-changelog-entries.mjs --write',
    invariant:
      'Generated registry changelog artifacts match .changeset/ and apps/www/src/registry/.',
    affected: touches(
      '.changeset/',
      'apps/www/src/generated/release-index.json',
      'apps/www/src/registry/',
      'oxfmt.config.ts',
      'tooling/scripts/generate-ui-changelog-entries.mjs',
      'tooling/scripts/ui-changelog/'
    ),
    ignoredReads: [
      'apps/www/src/registry/changelog/components.json',
      'apps/www/src/registry/changelog/index.json',
    ],
    key: [],
  },
  {
    name: 'skill-mirrors',
    land: false,
    lane: 'non-gating',
    private: true,
    run: 'node tooling/scripts/sync-resources.mjs --check',
    fix: 'pnpm run prepare',
    invariant:
      'Symlinked .claude/skills/ stay synced with .agents/skills/ and have valid relative links.',
    affected: touches(
      '.agents/skills/',
      '.claude/skills/',
      'skills-lock.json',
      'tooling/scripts/sync-resources.mjs'
    ),
    key: [],
  },
  {
    name: 'surface-budget',
    land: false,
    lane: 'packages',
    private: true,
    run: 'node tooling/scripts/ceo/check-surface-budget.mjs --land',
    fix: 'Remove new plitejs/internal bridges, move new *-engine.ts registry engines to platejs/plitejs, remove unsafe runtime internals probes, or add a hack disposition tag to newly done plite-substrate.md rows (run node tooling/scripts/ceo/check-surface-budget.mjs --lower after shrinking debt)',
    invariant:
      'plitejs/internal bridges, *-engine.ts registry engines, unsafe internals probes, and undisposed done substrate hacks only shrink.',
    affected: (files) =>
      touches(
        'apps/www/scripts/www-browser-prod/routes.mjs',
        'business/src/',
        'packages/platejs/package.json',
        'apps/www/src/registry/',
        'private-apps/',
        'docs/plans/topics/plite-substrate.md',
        'tooling/scripts/'
      )(files) || files.some((file) => /^packages\/[^/]+\/src\//u.test(file)),
    key: [],
  },
  {
    name: 'ops-contracts',
    land: true,
    lane: 'non-gating',
    quick: true,
    private: true,
    run: 'node tooling/scripts/check-ops-contracts.mjs',
    fix: 'Remove retired workspace package references from ops/release/sync/deploy scripts, ensure all required binaries resolve under buildLaunchdPath(), or add unpinned template packages to PINNABLE_PLATE_PACKAGES / pinPackages, then rerun pnpm check ops-contracts',
    invariant:
      'Release, beta-confirm, template-sync, and deploy runtime scripts never reference retired workspace packages, all Local CI launchd binaries resolve under buildLaunchdPath(), and pinPackages covers every published workspace package in private-apps/{space,paper,agent}.',
    affected: (files) =>
      touches(
        'tooling/scripts/auto-release-pr',
        'tooling/scripts/check-ops-contracts.mjs',
        'tooling/scripts/local-ci',
        'tooling/scripts/beta-release',
        'tooling/scripts/finalize-beta',
        'tooling/scripts/guard-beta',
        'tooling/scripts/prepare-release-changesets',
        'tooling/scripts/release-branch-sync',
        'tooling/scripts/release-channel',
        'tooling/scripts/release-packages',
        'tooling/scripts/template-release-sync',
        'tooling/scripts/template-deploy',
        'tooling/scripts/publish-templates',
        'tooling/scripts/deploy-watch.mjs',
        'private-apps/shared/template-sync/',
        '.changeset/config.json'
      )(files) ||
      files.some(
        (file) =>
          /^packages\/[^/]+\/package\.json$/u.test(file) ||
          /^private-apps\/(?:agent|paper|space)\/(?:(?:apps|packages)\/[^/]+\/)?package\.json$/u.test(
            file
          )
      ),
  },
  {
    name: 'prod-guard',
    land: true,
    lane: 'shared',
    private: true,
    run: 'node tooling/scripts/check-prod-guard.mjs',
    scopedRun: 'node tooling/scripts/check-prod-guard.mjs --files',
    fix: 'Fix the reported prod-guard invariant above (or add an expiring allowlist entry in .prod-guard.json) and rerun node tooling/scripts/check-prod-guard.mjs',
    invariant:
      'Deployed apps, Workers, auth/billing/legal configs, packages, migrations, headers, secrets, and GitHub workflows satisfy static prod-guard invariants (<300ms).',
    affected: (files) =>
      PROD_GUARD_FULL_TOUCHES(files) ||
      files.some(
        (file) =>
          /^packages\/(?:cli|platejs|playwright)\/(?:LICENSE|package\.json)$/u.test(
            file
          ) ||
          ((file.startsWith('apps/www/src/') ||
            file.startsWith('apps/browser-harness/src/')) &&
            !file.startsWith('apps/www/src/__tests__/') &&
            !TEST.test(file) &&
            !isProdGuardScopedAppFile(file))
      ) ||
      files.filter(isProdGuardScopedAppFile),
    key: [],
  },
  {
    name: 'surface-preflight',
    land: true,
    lane: 'www',
    preflight: true,
    quick: true,
    run: 'node tooling/scripts/check-surface-preflight.mjs',
    fix: 'Fix the reported Core MIT/Vertical registry split, source ban, or editor-{basic,markdown,ai} bundle cap regression and rerun node tooling/scripts/check-surface-preflight.mjs',
    invariant:
      'Core MIT editor registry files stay decoupled from Verticals and <=1,200 LOC, avoid banned UI/authored/MutationObserver imports, keep editor-{basic,markdown,ai} within gzip budgets, and keep template registry overrides clean.',
    affected: gauntletReach({
      entries: [
        'apps/www/src/registry/blocks/editor-basic/components/editor/rich-text-editor.tsx',
        'apps/www/src/registry/blocks/editor-markdown/components/editor/markdown-editor.tsx',
        'apps/www/src/registry/blocks/editor-ai/components/editor/rich-text-editor.tsx',
      ],
      extraPaths: [
        'apps/www/package.json',
        'apps/www/scripts/registry-imports.mts',
        'apps/www/scripts/registry-imports/',
        'apps/www/src/registry/',
        'apps/www/tsconfig.json',
        'packages/platejs/package.json',
        'private-apps/',
        'tooling/scripts/check-source-sprawl.mjs',
        'tooling/scripts/check-surface-preflight.mjs',
        'tooling/scripts/local-ci-store.mjs',
        'tooling/scripts/publish-templates.materialize.mjs',
        'tooling/scripts/publish-templates.mjs',
        'tooling/scripts/publish-templates.runner.mjs',
        'tooling/scripts/publish-templates.validate.mjs',
        'tooling/scripts/template-deploy.do-guard.mjs',
        'tooling/scripts/template-deploy.do-lexer.mjs',
        'tooling/scripts/template-deploy.guards.mjs',
        'tooling/scripts/ui-changelog/registry-item-files.mjs',
        'tooling/scripts/vnext-esbuild.mjs',
        'tooling/scripts/vnext-esbuild/',
        ...PRIVATE_FILES_INPUTS,
      ],
      productRoots: ['packages/platejs/src/', 'apps/www/src/'],
      wwwRadixOverride: true,
    }),
    key: [],
  },
  {
    name: 'agent-contracts',
    land: true,
    lane: 'non-gating',
    preflight: true,
    quick: true,
    private: true,
    run: 'node tooling/scripts/check-agent-contracts.mjs',
    fix: 'Fix the reported agent contract violation above (run pnpm run prepare to sync .claude/skills symlinks) and rerun node tooling/scripts/check-agent-contracts.mjs',
    invariant:
      'Agent rule/playbook/skill size budgets, models sheet, hooks, skill index, formal-checks sections, CEO queue, parity backlog, and buyer release-channel contracts pass.',
    affected: (files) =>
      touches(
        'AGENTS.md',
        'CODING_STANDARDS.md',
        'README.md',
        'VISION.md',
        '.agents/hooks.json',
        '.agents/playbooks/',
        '.agents/pstack.json',
        '.agents/pstack/',
        '.agents/skills/',
        '.changeset/pre.json',
        '.claude/launch.json',
        '.claude/pstack-models.md',
        '.claude/settings.json',
        '.codex/hooks.json',
        'api/wrangler.jsonc',
        'apps/browser-harness/package.json',
        'apps/www/package.json',
        'apps/www/scripts/',
        'apps/www/source.config.ts',
        'apps/www/src/app/(app)/account/account-catalog.ts',
        'apps/www/src/app/(app)/account/account-catalog-pro',
        'apps/www/src/app/(app)/account/account-catalog-business.ts',
        'apps/www/src/app/api/',
        'apps/www/src/components/',
        'apps/www/src/lib/pricing.ts',
        'apps/www/src/registry/bases/ui-sdk/',
        'apps/www/src/registry/components/editor/',
        'apps/www/src/registry/examples/',
        'apps/www/src/registry/hooks/',
        'apps/www/src/registry/lib/',
        'apps/www/tests/browser/',
        'content/docs/',
        'docs/development/agent-skills.md',
        'docs/development/enforcement.md',
        'docs/development/formal-checks.md',
        'docs/development/plate-workflow.md',
        'docs/editor-audits/index.json',
        'docs/editor-behavior/markdown-editing-spec.md',
        'docs/editor-behavior/scenarios/',
        'docs/editor-issue-harvester/',
        'docs/editor-test-harvester/',
        'docs/plans/topics/ceo-queue.json',
        'docs/plans/topics/product-radar.map.json',
        'docs/research/review-scopes/',
        'docs/sync/shadcn/deltas.json',
        'docs/sync/shadcn/status.json',
        'docs/vision/',
        'packages/cli/README.md',
        'packages/cli/package.json',
        'packages/platejs/README.md',
        'skills/plate/',
        'tooling/scripts/ceo/',
        'tooling/scripts/check/steps',
        'tooling/scripts/check-agent-contracts',
        'tooling/scripts/check-land-speed.mjs',
        'tooling/scripts/check-land-speed.parser.mjs',
        'tooling/scripts/check-prose-budget.mjs',
        'tooling/scripts/land-speed-baseline.json',
        'tooling/scripts/prose-budget-baseline.json',
        'tooling/scripts/fix-red-first.mjs',
        'tooling/scripts/notify.mjs',
        'tooling/scripts/notify.check.mjs',
        'tooling/scripts/notify.check.paths.mjs',
        'tooling/scripts/notify.check.plans.mjs',
        'tooling/scripts/notify.check.shots.mjs',
        'tooling/scripts/notify.check.ui.mjs',
        'tooling/scripts/notify.context.mjs',
        'tooling/scripts/notify.discord.mjs',
        'tooling/scripts/notify.git.mjs',
        'tooling/scripts/notify.lint.mjs',
        'tooling/scripts/notify.send.mjs',
        'tooling/scripts/notify.team.mjs',
        'tooling/scripts/playtest.mjs',
        'tooling/scripts/playtest.catalog.mjs',
        'tooling/scripts/playtest.coverage.mjs',
        'tooling/scripts/playtest.parse.mjs',
        'tooling/scripts/playtest.specs-runner.mjs',
        ...PRIVATE_FILES_INPUTS,
        'tooling/scripts/radar/radar.mjs',
        'tooling/scripts/registry-copies.mjs',
        'tooling/scripts/release-channel.mjs',
        'tooling/scripts/scenario-coverage-allowlist.json'
      )(files) ||
      files.some(
        (file) =>
          isContractProofScanFile(file) ||
          /^docs\/plans\/topics\/[^/]+-parity\.md$/u.test(file) ||
          /^private-apps\/(?:agent|paper|space)\/tooling\/sync-manifest\.json$/u.test(
            file
          ) ||
          /^private-apps\/(?:agent|paper|space)\/(?:apps\/web\/)?package\.json$/u.test(
            file
          ) ||
          /^private-apps\/(?:agent|paper|space)\/(?:apps\/web\/)?src\/.*\.(?:css|tsx?)$/u.test(
            file
          )
      ),
    key: [],
  },
  {
    name: 'fix-red-first',
    lane: 'non-gating',
    private: true,
    run: 'node tooling/scripts/fix-red-first.mjs land',
    fix: 'Strengthen the touched fast spec so it fails on base before the fix, or document why in a substantive "Red-First: <reason>" commit trailer',
    invariant:
      'Fix commits touching production source and fast specs prove the spec fails on base before the fix (auto-skipping spec deletions and clean-room modules absent on base).',
    affected: (files) =>
      touches(
        'tooling/scripts/fix-red-first.mjs',
        ...PRIVATE_FILES_INPUTS
      )(files) ||
      files.some((file) =>
        /^(?:packages\/(?:platejs|plitejs|test)\/(?:src|test)|apps\/(?:www|plite)\/src)\//u.test(
          file
        )
      ),
  },
  ...createDocsGovernanceSteps({ isContractProofScanFile }),
];
