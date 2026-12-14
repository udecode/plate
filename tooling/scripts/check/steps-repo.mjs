import { TEST_TIMEOUT_MS } from '../../config/test-suites.mjs';
import {
  hasPrivateHalf,
  MATERIALIZED_PRIVATE_APP_RE,
} from '../private-files.mjs';
import {
  canRetargetImports,
  CODE,
  packageDiff,
  root,
  source,
  TEST,
  touches,
} from './affected.mjs';
import {
  privateTemplateConsumersAffected,
  templateOwnedAffected,
  templateSchemaCompatAffected,
  templateSharedPathsFor,
} from './targets.mjs';

export const steps = [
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
        'apps/www/src/app/(app)/examples/plite/',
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
    fix: 'Route native DOM selection writes through writeEditableDOMSelection/clearEditableDOMSelection (plitejs/dom), and reads via readDOMSelectionRange',
    invariant:
      'Package source writes native DOM selection only through editable-scoped gates and reads via readDOMSelectionRange.',
    affected: (files) =>
      files.some(
        (file) =>
          file === 'tooling/scripts/check-selection-writes.mjs' ||
          file.startsWith('tooling/scripts/selection-writes/') ||
          /^packages\/(?!test\/)[^/]+\/package\.json$/u.test(file) ||
          (/^packages\/(?!test\/)[^/]+\/src\/.+\.[cm]?[jt]sx?$/u.test(file) &&
            !/(?:^|\/)(?:__tests__|test)\/|\.(?:spec|test)\./u.test(file))
      ),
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
    fix: 'node tooling/scripts/check-hook-generics.mjs',
    invariant:
      'Exported client hooks and createEditor never require caller-chosen type parameters (infer from arguments/schema instead).',
    affected: source,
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
          ) && !/(?:^|\/)(?:__tests__|test)\/|\.(?:spec|test)\./u.test(file)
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
      'apps/www/src/lib/registry-icon-placeholder.ts',
      'apps/www/src/registry/'
    ),
    key: [],
  },
  {
    name: 'ui-slop',
    land: true,
    run: 'node tooling/scripts/check-ui-slop.mjs',
    fix: "Replace sparkle/wand icons with <PlateAiIcon /> from '@/registry/components/editor/plate-ai-icon', square curved single-side borders (e.g. rounded-r-md rounded-l-none border-l-2), add whitespace-break-spaces break-words on <EditorContent disableDefaultStyles> or direct platejs/static <EditorStatic> mounts, gate leading-separator truncate spans with a container query or shrink-0, and move {props.children} outside flex/grid gap-* or space-* pill/card containers in inline/void EditorElements",
    invariant:
      'Plate and template UI avoid curved single-side border hooks, generic sparkle/wand AI icon slop, <EditorContent disableDefaultStyles> / direct platejs/static <EditorStatic> mounts that drop preserved whitespace, unguarded leading-separator truncate spans that collapse to orphan `·…` stubs, and void EditorElement children placed directly inside flex/grid gap-* or space-* containers.',
    affected: touches(
      'apps/www/src/',
      'apps/plite/src/',
      'private-apps/space/src/',
      'private-apps/space/apps/web/src/',
      'private-apps/paper/src/',
      'private-apps/agent/src/',
      'tooling/scripts/check-ui-slop.mjs',
      'tooling/scripts/check-ui-slop-void-flex.mjs',
      'tooling/scripts/check-ui-slop.test.mjs',
      'tooling/scripts/private-files.mjs'
    ),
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
        'apps/www/src/app/(app)/account/account-catalog.ts',
        'apps/www/src/app/(app)/account/account-catalog-pro.ts',
        'apps/www/src/app/(app)/account/account-catalog-business.ts',
        'apps/www/src/app/(app)/blocks/blocks-catalog.ts',
        'apps/www/src/app/(app)/blocks/block-preview-frame.tsx',
        'apps/www/src/lib/block-frame-height.ts',
        'apps/www/src/registry/registry-blocks.ts',
        'apps/www/src/registry/registry-examples.ts',
        'private-apps/pro-workbench/src/',
        'tooling/scripts/check-demo-craft.mjs',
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
      'apps/www/src/app/(view)/create-preview/',
      'apps/www/src/app/cn/page.tsx',
      'apps/www/src/app/cn/pricing',
      'apps/www/src/app/cn/account',
      'apps/www/src/components/plate-pro-icon.tsx',
      'apps/www/src/lib/docs-markdown.ts',
      'apps/www/src/lib/editor-comparison.ts',
      'apps/www/src/lib/editor-comparison-data.ts',
      'apps/www/src/lib/pricing.ts',
      'apps/www/src/lib/setup-prompts.ts',
      'apps/www/src/registry/examples/',
      'content/docs/',
      'private-apps/agent/',
      'private-apps/paper/',
      'private-apps/space/',
      'skills/plate/',
      'tooling/scripts/check-plate-brand.mjs',
      'tooling/scripts/generate-template-logos.mjs',
      'tooling/scripts/private-files.mjs'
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
    name: 'mathml-tex-symbols',
    land: true,
    private: true,
    run: 'node tooling/scripts/mathml-tex-symbols.mjs --check',
    write: 'node tooling/scripts/mathml-tex-symbols.mjs',
    invariant:
      'Generated mathmlTexSymbols.internal.ts matches KaTeX symbol fixtures.',
    affected: touches(
      'packages/platejs/src/math/lib/mathmlTexSymbols.internal.ts',
      'packages/platejs/src/math/lib/__fixtures__/katex-supported-tex.json',
      'packages/platejs/package.json',
      'oxfmt.config.ts'
    ),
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
        'packages/plitejs/package.json',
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
    fix: 'Fix the reported prod-guard invariant above (or add an expiring allowlist entry in .prod-guard.json) and rerun node tooling/scripts/check-prod-guard.mjs',
    invariant:
      'Deployed apps, Workers, auth/billing/legal configs, packages, migrations, headers, secrets, and GitHub workflows satisfy static prod-guard invariants (<300ms).',
    affected: (files) =>
      touches(
        '.agents/skills/prod-guard/',
        '.gitignore',
        '.prod-guard.json',
        '.github/actions/',
        '.github/workflows/',
        'README.md',
        'SECURITY.md',
        'api/',
        'apps/plite/next.config',
        'apps/plite/src/',
        'apps/www/next.config',
        'apps/www/public/.well-known/security.txt',
        'apps/www/src/app/robots.ts',
        'apps/www/vercel.json',
        'apps/www/wrangler.',
        'business/',
        'content/docs/license.mdx',
        'packages/plitejs/THIRD_PARTY_NOTICES.md',
        'packages/plitejs/src/core/preserve-remote-guard.ts',
        'packages/plitejs/src/sync/cloudflare/blind-relay-storage.ts',
        'packages/plitejs/src/sync/wire/protocol.ts',
        'plate-verify/',
        'private-apps/',
        'tooling/scripts/ceo/go-live-sensors.mjs',
        'tooling/scripts/check-prod-guard.mjs',
        'vercel.json',
        'wrangler.'
      )(files) ||
      files.some(
        (file) =>
          /^packages\/(?:cli|platejs|plitejs|test)\/(?:LICENSE|package\.json)$/u.test(
            file
          ) ||
          (file.startsWith('apps/www/src/') &&
            !file.startsWith('apps/www/src/__tests__/') &&
            !TEST.test(file))
      ),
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
        '.agents/hooks.json',
        '.agents/playbooks/',
        '.agents/pstack.json',
        '.agents/pstack/',
        '.agents/skills/',
        '.changeset/pre.json',
        '.claude/pstack-models.md',
        '.claude/settings.json',
        '.codex/hooks.json',
        'api/wrangler.jsonc',
        'apps/www/scripts/',
        'apps/www/source.config.ts',
        'apps/www/src/app/(app)/account/account-catalog.ts',
        'apps/www/src/app/(app)/account/account-catalog-pro.ts',
        'apps/www/src/app/(app)/account/account-catalog-business.ts',
        'apps/www/src/app/api/',
        'apps/www/src/components/',
        'apps/www/src/lib/pricing.ts',
        'content/docs/',
        'docs/development/agent-skills.md',
        'docs/development/formal-checks.md',
        'docs/development/plate-workflow.md',
        'docs/editor-audits/index.json',
        'docs/editor-behavior/scenarios/',
        'docs/editor-issue-harvester/',
        'docs/editor-test-harvester/',
        'docs/plans/topics/ceo-queue.json',
        'docs/plans/topics/product-radar.map.json',
        'docs/sync/shadcn/deltas.json',
        'docs/sync/shadcn/status.json',
        'skills/plate/',
        'tooling/scripts/ceo/',
        'tooling/scripts/check-agent-contracts',
        'tooling/scripts/check-land-speed.mjs',
        'tooling/scripts/check-prose-budget.mjs',
        'tooling/scripts/land-speed-baseline.json',
        'tooling/scripts/prose-budget-baseline.json',
        'tooling/scripts/fix-red-first.mjs',
        'tooling/scripts/notify.mjs',
        'tooling/scripts/playtest.mjs',
        'tooling/scripts/private-files.mjs',
        'tooling/scripts/radar/radar.mjs',
        'tooling/scripts/registry-copies.mjs',
        'tooling/scripts/release-channel.mjs'
      )(files) ||
      files.some(
        (file) =>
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
    name: 'removed-api-teaching',
    land: true,
    private: true,
    run: 'node tooling/scripts/check-removed-api-teaching.mjs',
    fix: 'Replace or delete references to removed Plate APIs/entrypoints in the flagged source or docs files',
    invariant:
      'No live source, docs, or skills teach removed or renamed Plate APIs or entrypoints.',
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
          file === 'tooling/scripts/private-files.mjs' ||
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
    name: 'private',
    land: true,
    run: 'node tooling/scripts/git-private.mjs check',
    fix: 'Run the git rm --cached or node tooling/scripts/git-private.mjs command printed above',
    invariant:
      'Public and plate-private repositories track disjoint file sets matching .gitprivate.',
  },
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
    run: 'sh -c "cd private-apps/space && node tooling/sync-plate.mjs --local --packages-only && bun run check && bun run test"',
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
    cores: 2,
    holds: [
      'packages/plitejs/dist',
      'packages/platejs/dist',
      'private-apps/space/dist',
      'private-apps/space/apps/web/dist',
      'private-apps/paper/dist',
      'private-apps/agent/.next',
    ],
    private: true,
    run: 'sh -c "(cd private-apps/space && node tooling/sync-plate.mjs --local --packages-only && bun run build) && (cd private-apps/paper && node tooling/sync-plate.mjs --local --no-build --packages-only && bun run build) && (cd private-apps/agent && node tooling/sync-plate.mjs --local --no-build --packages-only && bun run build) && node tooling/scripts/measure-consumer-bundles.mjs --check"',
    fix: 'Trim consumer bundle or Space/Paper/Agent initial route preload growth, or refresh tooling/scripts/ceo/consumer-bundle-metrics.json with node tooling/scripts/measure-consumer-bundles.mjs --write',
    invariant:
      'Minimal plitejs/platejs consumer bundles and Space/Paper/Agent initial route preloads stay within the recorded shrink-only gzip and chunk-count baseline.',
    affected: (files) =>
      files.some(
        (file) =>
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
          ((file.startsWith('packages/plitejs/src/') ||
            file.startsWith('packages/platejs/src/') ||
            file.startsWith('private-apps/space/') ||
            file.startsWith('private-apps/paper/') ||
            file.startsWith('private-apps/agent/')) &&
            !TEST.test(file))
      ),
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
      'All 12 non-template @plate-pro/* domain packs pass typecheck, SQLite/D1 Worker integration tests, live Chromium E2E, and plate-verify against the composed 4-pack @plate-business/* security kernel in private-apps/pro-workbench.',
    affected: touches(
      'private-apps/pro-workbench/',
      'api/pro/registry/',
      'business/src/registry/'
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
    fix: 'Sync affected private-apps/{space,paper,agent} consumers against changed Plate subpaths or mirrored registry files and rerun pnpm check private-template-consumers',
    invariant:
      'Every private template (Space, Paper, Agent) whose imported Plate/Plite subpaths or mirrored registry files changed typechecks against local Plate packages.',
    affected: privateTemplateConsumersAffected,
    // Template-owned files, sync-plate.mjs/engine.mjs, and Pro/Business/edge-guard
    // sources are checked by private-{space,paper,agent} in --deep.
    readsCoveredBy: ['private-space', 'private-paper', 'private-agent'],
    // sync-plate.mjs builds packages/{platejs,plitejs}/dist and materializes
    // gitignored private-apps/* copies from canonical tracked sources before typecheck.
    ignoredReads: [
      'packages/platejs/dist/',
      'packages/plitejs/dist/',
      MATERIALIZED_PRIVATE_APP_RE,
    ],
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
      'plate-verify/src/types.ts',
      'apps/www/src/app/(app)/account/account-catalog.ts',
      'apps/www/src/app/(app)/account/account-catalog-pro.ts',
      'apps/www/src/app/(app)/account/account-catalog-business.ts',
      'apps/www/src/lib/pricing.ts',
      'content/docs/pro/',
      'content/docs/business/',
      'skills/plate/references/pricing.md',
      'skills/plate/references/testing.md'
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
    run: 'pnpm turbo run build --filter=plitejs --filter=platejs && pnpm --dir business run check:artifacts && pnpm --dir business test',
    fix: 'Fix business/ security tests or artifacts and rerun pnpm check private-business-tests',
    invariant:
      'All business/ security kernel, compliance-pdf, and security-proof canary specs pass against built plitejs and platejs dist.',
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
