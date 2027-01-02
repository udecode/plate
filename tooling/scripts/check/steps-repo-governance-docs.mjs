import { PRIVATE_FILES_INPUTS, touches } from './affected.mjs';

export const createDocsGovernanceSteps = ({ isContractProofScanFile }) => [
  {
    name: 'doc-code-typecheck',
    lane: 'www',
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
      'packages/cli/src/compiler/',
      'packages/platejs/src/',
      'skills/plate/',
      'tooling/config/doc-code-ambient.d.ts',
      'tooling/config/doc-code-external-modules.d.ts',
      'tooling/config/doc-code-typecheck-baseline.json',
      'tooling/config/tsconfig.type-tests.json',
      'tooling/scripts/check-doc-code-typecheck.mjs',
      'tooling/scripts/check-doc-code-typecheck.test.mjs',
      'tooling/scripts/doc-code-typecheck-cache.mjs',
      'tooling/scripts/doc-code-typecheck-compile.mjs',
      'tooling/scripts/doc-code-typecheck-delta.mjs',
      'tooling/scripts/doc-code-typecheck-fences.mjs',
      'tooling/scripts/doc-code-typecheck-paths.mjs',
      'tooling/scripts/doc-code-typecheck-prelude.mjs',
      'tooling/scripts/doc-fence-meta.mjs',
      'tooling/scripts/finding-baseline.mjs'
    ),
    ignoredReads: ['.tmp/doc-code-typecheck/'],
    key: [],
  },
  {
    name: 'retired-api-teaching',
    land: false,
    lane: 'www',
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
    land: false,
    lane: 'non-gating',
    partOf: 'removed-api-teaching-members',
    private: true,
    run: 'node tooling/scripts/check-removed-api-teaching.mjs --no-members',
    fix: 'Replace or delete references to removed Plate APIs/entrypoints in the flagged source or docs files',
    invariant:
      'No live packages, docs, or skills teach removed or renamed Plate API exports or entrypoints.',
    affected: touches(
      'AGENTS.md',
      'CODING_STANDARDS.md',
      'README.md',
      'VISION.md',
      'apps/',
      'content/docs/',
      'docs/development/',
      'packages/',
      'skills/',
      'tooling/scripts/check-removed-api-teaching.mjs',
      'tooling/scripts/check-removed-api-teaching.markdown.mjs',
      'tooling/scripts/check-removed-api-teaching.scanner.mjs',
      'tooling/scripts/plate-public-exports.mjs',
      'tooling/scripts/plate-public-exports/',
      ...PRIVATE_FILES_INPUTS,
      'tooling/scripts/teaching-sweep.mjs'
    ),
    key: ['refs'],
  },
  {
    name: 'removed-api-teaching-members',
    land: true,
    lane: 'non-gating',
    quick: true,
    private: true,
    run: 'node tooling/scripts/check-removed-api-teaching.mjs',
    fix: 'Replace or delete references to removed Plate API exports, entrypoints, or compound type members in the flagged docs/skills/source files',
    invariant:
      'No live packages, docs, or skills (including .cn.mdx) teach removed Plate API exports, entrypoints, or compound type members.',
    affected: touches(
      'AGENTS.md',
      'CODING_STANDARDS.md',
      'README.md',
      'VISION.md',
      'apps/',
      'content/docs/',
      'docs/development/',
      'packages/',
      'skills/',
      'tooling/scripts/check-removed-api-teaching.mjs',
      'tooling/scripts/check-removed-api-teaching.markdown.mjs',
      'tooling/scripts/check-removed-api-teaching.scanner.mjs',
      'tooling/scripts/plate-public-exports.mjs',
      'tooling/scripts/plate-public-exports/',
      ...PRIVATE_FILES_INPUTS,
      'tooling/scripts/teaching-sweep.mjs'
    ),
    key: ['refs'],
  },
  {
    name: 'third-party-notices',
    land: false,
    lane: 'packages',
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
    land: false,
    lane: 'non-gating',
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
    lane: 'non-gating',
    preflight: true,
    quick: true,
    holds: ['apps/www/.registry-build'],
    private: true,
    run: 'node tooling/scripts/ceo/verification-index.mjs --check',
    fix: 'Fix broken scenario catalog paths/specs or Tour world definitions and rerun node tooling/scripts/ceo/verification-index.mjs --check',
    invariant:
      'Behavior scenario catalogs, Tour worlds (without W5 manual demo bloat), and L3 route inventories form one valid generated verification index.',
    affected: (files) =>
      touches(
        'apps/www/scripts/registry-cache.mjs',
        'apps/www/scripts/registry-cache/',
        'apps/www/scripts/www-browser-prod/routes.mjs',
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
        'tooling/scripts/ceo/verification-index.mjs',
        'tooling/scripts/ceo/verification-index.test.mjs',
        'tooling/scripts/page-health.mjs',
        'tooling/scripts/playtest.mjs',
        'tooling/scripts/playtest.catalog.mjs',
        'tooling/scripts/playtest.coverage.mjs',
        'tooling/scripts/playtest.parse.mjs',
        'tooling/scripts/playtest.specs-runner.mjs',
        'tooling/scripts/scenario-coverage-allowlist.json'
      )(files) || files.some(isContractProofScanFile),
    ignoredReads: ['apps/www/src/__registry__'],
    key: [],
  },
  {
    name: 'private',
    land: true,
    lane: 'non-gating',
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
