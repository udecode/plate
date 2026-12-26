import { PRIVATE_FILES_INPUTS, TEST, touches } from './affected.mjs';
import { ENSURE_PLATEJS_DIST_INPUTS } from './targets.mjs';

const UI_SLOP_ROOTS = [
  'apps/www/src/',
  'apps/plite/src/',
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

const CONTRACT_PROOF_SCAN_ROOTS = [
  'packages/platejs/src/',
  'apps/www/tests/',
  'apps/www/src/registry/',
  'apps/plite/tests/',
  'private-apps/space/apps/web/tests/',
  'private-apps/space/apps/web/src/',
  'private-apps/paper/tests/',
  'private-apps/paper/src/',
  'private-apps/agent/tests/',
  'private-apps/agent/src/',
];
const CONTRACT_PROOF_FILE_RE =
  /\.(?:spec|test|device|native)\.(?:ts|tsx|mts|js|mjs)$/u;
const isContractProofScanFile = (file) =>
  CONTRACT_PROOF_SCAN_ROOTS.some((prefix) => file.startsWith(prefix)) &&
  (CONTRACT_PROOF_FILE_RE.test(file) ||
    (file.startsWith('apps/www/tests/browser/suites/') &&
      (file.endsWith('.ts') || file.endsWith('.tsx'))));

const PROD_GUARD_FULL_TOUCHES = touches(
  '.agents/skills/prod-guard/',
  '.gitignore',
  '.prod-guard.json',
  '.github/actions/',
  '.github/workflows/',
  'README.md',
  'SECURITY.md',
  'api/',
  'apps/plite/next.config',
  'apps/www/next.config',
  'apps/www/public/.well-known/security.txt',
  'apps/www/src/app/robots.ts',
  'apps/www/vercel.json',
  'apps/www/wrangler.',
  'business/',
  'content/docs/license.mdx',
  'packages/platejs/THIRD_PARTY_NOTICES.md',
  'packages/platejs/src/sync/',
  'plate-verify/',
  'private-apps/',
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
  (file.startsWith('apps/www/src/') || file.startsWith('apps/plite/src/')) &&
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
    land: true,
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
    land: true,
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
    land: true,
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
    land: true,
    run: 'node tooling/scripts/check-plate-brand.mjs',
    fix: 'Remove leaked Plite/v2 codenames, internal blueprints, jargon, or writing-check slop from the flagged public Plate surface',
    invariant:
      'Public Plate surfaces keep clean Plate/Space/Paper branding, no internal blueprints or jargon, concise commercial bullets, and writing-check compliance.',
    affected: touches(
      'apps/www/src/app/(app)/page.tsx',
      'apps/www/src/app/(app)/_components/',
      'apps/www/src/app/(app)/pricing',
      'apps/www/src/app/(app)/account',
      'apps/www/src/app/(app)/blocks/',
      'apps/www/src/app/(app)/terms/',
      'apps/www/src/app/(app)/privacy/',
      'apps/www/src/app/(app)/security/',
      'apps/www/src/app/(view)/create-preview/',
      'apps/www/src/app/cn/page.tsx',
      'apps/www/src/app/cn/pricing',
      'apps/www/src/app/cn/account',
      'apps/www/src/components/plate-pro-icon.tsx',
      'apps/www/src/lib/docs-markdown.ts',
      'apps/www/src/lib/docs-markdown-tokens.ts',
      'apps/www/src/lib/editor-comparison.ts',
      'apps/www/src/lib/editor-comparison-data.ts',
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
    name: 'registry-changelog',
    land: true,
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
    land: true,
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
    land: true,
    private: true,
    run: 'node tooling/scripts/ceo/check-surface-budget.mjs --land',
    fix: 'Remove new plitejs/internal bridges, move new *-engine.ts registry engines to platejs/plitejs, remove unsafe runtime internals probes, or add a hack disposition tag to newly done plite-substrate.md rows (run node tooling/scripts/ceo/check-surface-budget.mjs --lower after shrinking debt)',
    invariant:
      'plitejs/internal bridges, *-engine.ts registry engines, unsafe internals probes, and undisposed done substrate hacks only shrink.',
    affected: (files) =>
      touches(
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
    name: 'prod-guard',
    land: true,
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
          /^packages\/(?:cli|platejs|test)\/(?:LICENSE|package\.json)$/u.test(
            file
          ) ||
          ((file.startsWith('apps/www/src/') ||
            file.startsWith('apps/plite/src/')) &&
            !file.startsWith('apps/www/src/__tests__/') &&
            !TEST.test(file) &&
            !isProdGuardScopedAppFile(file))
      ) ||
      files.filter(isProdGuardScopedAppFile),
    key: [],
  },
  {
    name: 'agent-contracts',
    land: true,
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
        'apps/plite/package.json',
        'apps/www/package.json',
        'apps/www/scripts/',
        'apps/www/source.config.ts',
        'apps/www/src/app/(app)/account/account-catalog.ts',
        'apps/www/src/app/(app)/account/account-catalog-pro',
        'apps/www/src/app/(app)/account/account-catalog-business.ts',
        'apps/www/src/app/api/',
        'apps/www/src/components/',
        'apps/www/src/lib/pricing.ts',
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
    name: 'doc-code-typecheck',
    run: 'node tooling/scripts/check-doc-code-typecheck.mjs',
    fix: 'Fix the flagged doc/skill code fence errors (or shrink tooling/config/doc-code-typecheck-baseline.json with node tooling/scripts/check-doc-code-typecheck.mjs --lower)',
    invariant:
      'English content/docs/**/*.mdx and skills/plate/**/*.md TypeScript/JavaScript code fences parse and typecheck cleanly against live workspace source without growing the shrink-only baseline or pseudo/legacy caps.',
    affected: touches(
      'api/pro/registry/',
      'apps/www/src/components/',
      'apps/www/src/lib/',
      'apps/www/src/registry/',
      'apps/www/tsconfig.json',
      'business/src/registry/',
      'content/docs/',
      'packages/platejs/src/',
      'packages/test/src/',
      'skills/plate/',
      'tooling/config/doc-code-ambient.d.ts',
      'tooling/config/doc-code-external-modules.d.ts',
      'tooling/config/doc-code-typecheck-baseline.json',
      'tooling/config/tsconfig.type-tests.json',
      'tooling/scripts/check-doc-code-typecheck.mjs',
      'tooling/scripts/check-doc-code-typecheck.test.mjs',
      'tooling/scripts/doc-code-typecheck-paths.mjs',
      'tooling/scripts/doc-fence-meta.mjs',
      'tooling/scripts/finding-baseline.mjs'
    ),
    ignoredReads: ['.tmp/doc-code-typecheck/'],
    key: [],
  },
  {
    name: 'retired-api-teaching',
    land: true,
    run: 'node tooling/scripts/check-retired-api-teaching.mjs',
    fix: 'Replace retired Plate APIs in the flagged doc/skill code fences or inline backticks (or shrink tooling/config/retired-api-teaching-baseline.json with node tooling/scripts/check-retired-api-teaching.mjs --lower)',
    invariant:
      'English content/docs/**/*.{md,mdx} and skills/plate/**/*.md teach no retired receiver bags (editor.api/tf/read/update.<member>, tx.nodes/marks/selection, getApi/getTransforms) or retired symbols across code fences, pseudo fences, and inline backticks.',
    affected: touches(
      'README.md',
      'apps/www/src/lib/llm-llms-index.ts',
      'apps/www/src/lib/setup-prompts.ts',
      'content/docs/',
      'packages/platejs/README.md',
      'skills/plate/',
      'tooling/config/retired-api-teaching-baseline.json',
      'tooling/scripts/check-retired-api-teaching.mjs',
      'tooling/scripts/check-retired-api-teaching.test.mjs',
      'tooling/scripts/retired-api-teaching/',
      'tooling/scripts/doc-fence-meta.mjs',
      'tooling/scripts/finding-baseline.mjs'
    ),
    key: [],
  },
  {
    name: 'removed-api-teaching',
    land: true,
    private: true,
    run: 'node tooling/scripts/check-removed-api-teaching.mjs',
    fix: 'Replace or delete references to removed Plate APIs/entrypoints in the flagged source or docs files',
    invariant:
      'No live source, docs, or skills teach removed or renamed Plate APIs or entrypoints.',
    affected: touches(
      'packages/',
      'tooling/scripts/check-removed-api-teaching.mjs',
      'tooling/scripts/plate-public-exports.mjs',
      'tooling/scripts/plate-public-exports/',
      ...PRIVATE_FILES_INPUTS,
      'tooling/scripts/teaching-sweep.mjs'
    ),
    key: [],
  },
  {
    name: 'third-party-notices',
    land: true,
    quick: true,
    run: 'node tooling/scripts/third-party-notices.mjs',
    fix: 'Update THIRD_PARTY_NOTICES.md or package.json license metadata for the flagged package',
    invariant:
      'Packages with third-party notices declare required license and notice metadata.',
    affected: (files) =>
      files.some(
        (file) =>
          file === 'tooling/scripts/third-party-notices.mjs' ||
          PRIVATE_FILES_INPUTS.includes(file) ||
          /^packages\/[^/]+\/(?:src\/|package\.json$|THIRD_PARTY_NOTICES\.md$)/u.test(
            file
          )
      ),
    key: [],
  },
  {
    name: 'triage',
    land: true,
    private: true,
    run: 'node tooling/scripts/triage.mjs check',
    fix: 'Fix the triage config in .agents/pstack.json and rerun node tooling/scripts/triage.mjs check',
    invariant: 'Triage policy configuration in .agents/pstack.json is valid.',
    affected: touches('.agents/pstack.json'),
    key: [],
  },
  {
    name: 'verification-index',
    land: true,
    quick: true,
    private: true,
    run: 'node tooling/scripts/ceo/verification-index.mjs --check',
    fix: 'Fix broken scenario catalog paths/specs or Tour world definitions and rerun node tooling/scripts/ceo/verification-index.mjs --check',
    invariant:
      'Behavior scenario catalogs, Tour worlds (without W5 manual demo bloat), and L3 route inventories form one valid generated verification index.',
    affected: (files) =>
      touches(
        'apps/plite/src/app/examples/plite/plite-example-loaders.tsx',
        'apps/www/scripts/registry-cache.mjs',
        'apps/www/scripts/registry-cache/',
        'apps/www/scripts/www-browser-prod.mjs',
        'apps/www/scripts/www-browser-prod/',
        'apps/www/src/app/(app)/account/',
        'apps/www/src/generated/release-index.json',
        'apps/www/src/lib/',
        'apps/www/src/registry/registry-examples.ts',
        'apps/www/tests/browser/',
        'content/docs/',
        'docs/editor-behavior/markdown-editing-spec.md',
        'docs/editor-behavior/scenarios/',
        'docs/plans/topics/',
        'docs/research/review-scopes/',
        'docs/team/tour-map.json',
        'tooling/scripts/ceo/tour-map-demos.mjs',
        'tooling/scripts/ceo/tour-map-worlds.mjs',
        'tooling/scripts/ceo/tour-map.mjs',
        'tooling/scripts/ceo/verification-index.mjs',
        'tooling/scripts/ceo/verification-index.test.mjs',
        'tooling/scripts/page-health.mjs',
        'tooling/scripts/playtest.mjs',
        'tooling/scripts/playtest.catalog.mjs',
        'tooling/scripts/playtest.specs-runner.mjs',
        'tooling/scripts/scenario-coverage-allowlist.json',
        ...ENSURE_PLATEJS_DIST_INPUTS
      )(files) || files.some(isContractProofScanFile),
    ignoredReads: ['apps/www/src/__registry__'],
    key: [],
  },
  {
    name: 'private',
    land: true,
    run: 'node tooling/scripts/git-private.mjs check',
    fix: 'Run the git rm --cached or node tooling/scripts/git-private.mjs command printed above',
    invariant:
      'Public and plate-private repositories track disjoint file sets matching .gitprivate.',
    affected: (files, retargeted) =>
      retargeted.length > 0 ||
      touches(
        '.gitprivate',
        'tooling/scripts/git-private-checks.mjs',
        'tooling/scripts/git-private.mjs',
        ...PRIVATE_FILES_INPUTS
      )(files),
    key: [],
  },
];
