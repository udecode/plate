import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { canServeRoutesFromBrowserProd } from '../../../apps/www/scripts/www-browser-prod/routes.mjs';

const DEFAULT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..'
);

const SUITE_ROUTE_LITERAL_RE =
  /['"`](\/(?:blocks|docs|view|dev|account|create-preview|create|pricing|cn)(?:\/[a-zA-Z0-9._/?=&%#-]+)?)['"`]/gu;
const SUITE_IMPORT_RE = /from\s+['"](\.\/suites\/[a-zA-Z0-9/_-]+)['"]/gu;
const BROAD_REVIEW_SCOPES = new Set([
  'documents',
  'editing',
  'plate-api',
  'plite-substrate',
  'proof',
  'react',
  'runtime',
  'schema',
  'state',
  'transactions',
  'ui',
]);
const SUITE_SHARD_BY_NAME = {
  'l2-clipboard-paste.spec.ts': 'clipboard',
  'l2-dark-mobile-layout-physics.spec.ts': 'tokens',
  'l2-ime-mobile-390.spec.ts': 'mobile',
  'l2-lists-indent-styles.spec.ts': 'list',
  'l2-toolbar-overlays-focus.spec.ts': 'focus',
};
const SUITE_EXTRA_TRIGGERS = {
  'l2-ai-copilot-agent.spec.ts': [
    'apps/www/src/registry/components/editor/agent-artifact-workspace.tsx',
    'apps/www/src/registry/components/editor/artifact-design.tsx',
    'apps/www/src/registry/components/editor/artifact-doc-pane.tsx',
    'apps/www/src/registry/components/editor/artifact-sandbox.tsx',
    'apps/www/src/registry/components/editor/artifact-ux.tsx',
    'apps/www/src/registry/examples/mcp-app-artifact-demo.tsx',
    'apps/www/src/registry/examples/values/chat-doc-artifact-presets.ts',
    'packages/platejs/src/mcp-apps/',
  ],
  'l2-clipboard-paste.spec.ts': [
    'apps/www/src/app/dev/clipboard-upload-proof/',
    'apps/www/src/registry/components/editor/link.tsx',
    'apps/www/src/registry/components/editor/link-commands.ts',
    'apps/www/src/registry/components/editor/link-toolbar-button.tsx',
    'apps/www/src/registry/components/editor/non-printing.tsx',
    'apps/www/src/registry/components/editor/upload.tsx',
    'apps/www/src/registry/components/editor/upload/',
    'apps/www/src/registry/examples/link-demo.tsx',
    'apps/www/src/registry/examples/non-printing-demo.tsx',
    'packages/platejs/src/dom/',
    'packages/platejs/src/features/basic/',
    'packages/platejs/src/features/non-printing/',
    'packages/platejs/src/features/upload/',
    'packages/platejs/src/html/',
    'packages/platejs/src/interchange/',
    'packages/platejs/src/features/non-printing/react/',
  ],
  'l2-comment-discussion.spec.ts': [
    'apps/www/src/registry/components/editor/comment.tsx',
    'apps/www/src/registry/components/editor/comment-composer.tsx',
    'apps/www/src/registry/components/editor/discussion.tsx',
    'apps/www/src/registry/components/editor/discussion-popover.tsx',
    'apps/www/src/registry/components/editor/floating-discussion.tsx',
  ],
  'l2-details-voids-media-docx.spec.ts': [
    'apps/www/src/registry/components/editor/date.tsx',
    'apps/www/src/registry/components/editor/dnd.tsx',
    'apps/www/src/registry/components/editor/equation-toolbar-button.tsx',
    'apps/www/src/registry/components/editor/field.tsx',
    'apps/www/src/registry/components/editor/footnote.tsx',
    'apps/www/src/registry/components/editor/math-shell.tsx',
    'apps/www/src/registry/components/editor/math.tsx',
    'apps/www/src/registry/components/editor/mention.tsx',
    'apps/www/src/registry/components/editor/mention-sources.tsx',
    'packages/platejs/src/features/dnd/',
    'packages/platejs/src/features/footnote/',
    'packages/platejs/src/features/footnote/react/',
  ],
  'l2-dnd-blocks-columns.spec.ts': [
    'apps/www/src/registry/components/editor/block-commands.tsx',
    'apps/www/src/registry/components/editor/block-menu.tsx',
    'apps/www/src/registry/components/editor/editor.tsx',
    'apps/www/src/registry/examples/editor-full-width.tsx',
  ],
  'l2-ssr-routes-home-create.spec.ts': [
    'apps/www/src/app/(app)/',
    'apps/www/src/app/(blocks)/blocks/document-migration/',
    'apps/www/src/app/cn/',
    'apps/www/src/app/globals.css',
    'apps/www/src/components/app-shell.tsx',
    'apps/www/src/components/mobile-nav.tsx',
    'apps/www/src/components/playground-demo.tsx',
    'apps/www/src/components/site-header.tsx',
    'apps/www/src/registry/blocks/editor-ai/components/editor/rich-text-editor.tsx',
    'apps/www/src/registry/components/editor/basic-blocks.tsx',
    'apps/www/src/registry/components/editor/basic-marks.tsx',
    'apps/www/src/registry/components/editor/comment.tsx',
    'apps/www/src/registry/components/editor/discussion.tsx',
    'apps/www/src/registry/components/editor/editor.tsx',
    'apps/www/src/registry/components/editor/floating-discussion.tsx',
    'apps/www/src/registry/components/editor/floating-discussion-layout.ts',
    'apps/www/src/registry/components/editor/lint.tsx',
    'packages/platejs/src/core/looks.ts',
    'packages/platejs/src/migrations/',
  ],
  'l2-toolbar-overlays-focus.spec.ts': [
    'apps/www/src/registry/components/editor/comment.tsx',
    'apps/www/src/registry/components/editor/discussion.tsx',
    'apps/www/src/registry/components/editor/fixed-toolbar.tsx',
    'apps/www/src/registry/components/editor/fixed-toolbar-buttons.tsx',
    'apps/www/src/registry/components/editor/menu-close-focus.tsx',
    'apps/www/src/registry/components/editor/overlay-host.tsx',
    'apps/www/src/registry/components/editor/tabbable.tsx',
    'apps/www/src/registry/components/editor/upload.tsx',
    'apps/www/src/registry/examples/discussion-demo.tsx',
    'apps/www/src/registry/examples/tabbable-demo.tsx',
    'apps/www/src/registry/examples/upload-demo.tsx',
    'apps/www/src/registry/examples/version-history-demo.tsx',
    'packages/platejs/src/react/tabbable/',
  ],
  'l2-ink-board.spec.ts': [
    'apps/www/src/app/dev/ink-qa/',
    'apps/www/src/components/command-menu.tsx',
    'apps/www/src/components/component-preview.tsx',
    'apps/www/src/components/context/theme-provider.tsx',
    'apps/www/src/lib/is-editable-target.ts',
    'apps/www/src/registry/components/editor/ink.tsx',
    'apps/www/src/registry/components/editor/ink-dock.tsx',
    'apps/www/src/registry/components/editor/ink-switch-toolbar-button.tsx',
    'apps/www/src/registry/examples/ink-demo.tsx',
    'content/docs/(plugins)/(elements)/ink.mdx',
    'packages/platejs/src/ink/',
  ],
  'l2-lists-indent-styles.spec.ts': [
    'apps/www/src/registry/components/editor/block-list.tsx',
    'apps/www/src/registry/components/editor/clear-formatting-toolbar-button.tsx',
    'apps/www/src/registry/components/editor/fixed-toolbar.tsx',
    'apps/www/src/registry/components/editor/fixed-toolbar-buttons.tsx',
    'apps/www/src/registry/components/editor/font.tsx',
    'apps/www/src/registry/components/editor/font-color-toolbar-button.tsx',
    'apps/www/src/registry/components/editor/font-family-toolbar-button.tsx',
    'apps/www/src/registry/components/editor/font-size-toolbar-button.tsx',
    'apps/www/src/registry/components/editor/format-painter.tsx',
    'apps/www/src/registry/components/editor/format-painter-toolbar-button.tsx',
    'apps/www/src/registry/components/editor/indent.tsx',
    'apps/www/src/registry/components/editor/indent-toolbar-button.tsx',
    'apps/www/src/registry/components/editor/line-height.tsx',
    'apps/www/src/registry/components/editor/line-height-toolbar-button.tsx',
    'apps/www/src/registry/components/editor/link.tsx',
    'apps/www/src/registry/components/editor/link-commands.ts',
    'apps/www/src/registry/components/editor/link-toolbar-button.tsx',
    'apps/www/src/registry/components/editor/list.tsx',
    'apps/www/src/registry/components/editor/list-shell.tsx',
    'apps/www/src/registry/components/editor/list-presets.tsx',
    'apps/www/src/registry/components/editor/list-marker-context-menu.tsx',
    'apps/www/src/registry/components/editor/list-toolbar-button.tsx',
    'apps/www/src/registry/examples/indent-demo.tsx',
    'apps/www/src/registry/examples/line-height-demo.tsx',
    'packages/platejs/src/features/basic/',
    'packages/platejs/src/features/basic-styles/',
    'packages/platejs/src/features/list/',
  ],
  'l2-ime-mobile-390.spec.ts': [
    'apps/www/src/app/dev/node-selection-container/',
    'apps/www/src/components/block-display.tsx',
    'apps/www/src/components/code-block-command.tsx',
    'apps/www/src/components/demo-hosts/pagination-host.tsx',
    'apps/www/src/components/ui/alert.tsx',
    'apps/www/src/registry/blocks/html-export/page.tsx',
    'apps/www/src/registry/components/editor/document-tabs.tsx',
    'apps/www/src/registry/components/editor/editor-shell.tsx',
    'apps/www/src/registry/components/editor/floating-toolbar-buttons.tsx',
    'apps/www/src/registry/components/editor/floating-toolbar.tsx',
    'apps/www/src/registry/components/editor/font-color-toolbar-button.tsx',
    'apps/www/src/registry/components/editor/ink-dock.tsx',
    'apps/www/src/registry/components/editor/keyboard-bar.tsx',
    'apps/www/src/registry/components/editor/page-chrome.tsx',
    'apps/www/src/registry/components/editor/toolbar-overlay.tsx',
    'apps/www/src/registry/components/editor/turn-into-toolbar-button.tsx',
    'apps/www/src/registry/examples/markdown-streaming-demo.tsx',
    'apps/www/src/registry/examples/pagination-demo.tsx',
    'patches/@ui-sdk__core@0.1.0-beta.24.patch',
  ],
  'l2-table.spec.ts': [
    'apps/www/src/registry/components/editor/table.tsx',
    'apps/www/src/registry/components/editor/table-menus.tsx',
    'apps/www/src/registry/components/editor/table-toolbar-button.tsx',
    'packages/platejs/src/features/table/',
  ],
  'l2-dark-mobile-layout-physics.spec.ts': [
    'apps/www/src/app/globals.css',
    'apps/www/src/registry/registry-styles.ts',
    'apps/www/src/registry/components/editor/',
  ],
};

const browserSuiteMapCache = new Map();

function extractSuiteRoutes(browserDir, specName) {
  const routes = new Set();
  const scanFile = (absPath) => {
    if (!existsSync(absPath)) return;
    const src = readFileSync(absPath, 'utf-8');
    for (const match of src.matchAll(SUITE_ROUTE_LITERAL_RE)) {
      const route = match[1].split('?')[0].split('#')[0];
      if (!route.startsWith('/api/') && !route.startsWith('/r/')) {
        routes.add(route);
      }
    }
    if (/openHomePlayground\s*\(/u.test(src)) routes.add('/');
    if (/openDoc\s*\(/u.test(src)) routes.add('/dev/ink-qa');
    if (/getPlateCreatePreviewPath\s*\(/u.test(src)) {
      routes.add('/create-preview');
    }
    for (const match of src.matchAll(SUITE_IMPORT_RE)) {
      scanFile(path.join(browserDir, `${match[1].slice(2)}.ts`));
    }
  };
  scanFile(path.join(browserDir, specName));
  return [...routes].sort((a, b) => a.localeCompare(b));
}

function readScenarioCatalogSpecs(root) {
  const folder = path.join(root, 'docs/editor-behavior/scenarios');
  if (!existsSync(folder)) return [];
  const parseList = (raw) => {
    const match = raw?.match(/^\[(.*)\]$/u);
    if (!match) return [];
    return match[1]
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
  };
  return readdirSync(folder)
    .filter((name) => name.endsWith('.md'))
    .sort()
    .map((name) => {
      const text = readFileSync(path.join(folder, name), 'utf-8');
      const fm = text.match(/^---\n([\s\S]*?)\n---\n/u);
      if (!fm) return null;
      const fields = {};
      for (const line of fm[1].split('\n')) {
        const field = line.match(/^([\w-]+):\s*(.*)$/u);
        if (field) fields[field[1]] = field[2].trim();
      }
      return {
        paths: parseList(fields.paths),
        wwwSpecs: parseList(fields['www-specs']),
      };
    })
    .filter(Boolean);
}

function loadReviewScopeIndex(root) {
  const scopesDir = path.join(root, 'docs/research/review-scopes');
  if (!existsSync(scopesDir)) return [];
  return readdirSync(scopesDir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => {
      try {
        const parsed = JSON.parse(
          readFileSync(path.join(scopesDir, name), 'utf-8')
        );
        return {
          id: name.replace(/\.json$/u, ''),
          members: Array.isArray(parsed.members) ? parsed.members : [],
          owners: Array.isArray(parsed.owners) ? parsed.owners : [],
        };
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function deriveRouteSourceFiles(root, routes, editorComponents) {
  const derived = new Set();
  for (const route of routes) {
    if (route === '/') {
      derived.add('apps/www/src/app/(app)/page.tsx');
      continue;
    }
    if (route === '/pricing') {
      derived.add('apps/www/src/app/(app)/pricing');
      continue;
    }
    if (route === '/account') {
      derived.add('apps/www/src/app/(app)/account');
      continue;
    }
    if (route === '/create') {
      derived.add('apps/www/src/app/(app)/create');
      continue;
    }
    if (route.startsWith('/dev/')) {
      const devDir = `apps/www/src/app${route}/`;
      if (existsSync(path.join(root, devDir))) derived.add(devDir);
      continue;
    }
    const slugMatch = route.match(/^\/(?:blocks|docs)\/([a-z0-9-]+)$/u);
    if (!slugMatch) continue;
    const slug = slugMatch[1];
    if (slug === 'playground') continue;

    const exampleFile = `apps/www/src/registry/examples/${slug}.tsx`;
    if (existsSync(path.join(root, exampleFile))) derived.add(exampleFile);
    const blockDir = `apps/www/src/registry/blocks/${slug}/`;
    if (existsSync(path.join(root, blockDir))) derived.add(blockDir);

    const stem = slug.replace(/-demo$/u, '');
    if (!stem || stem.length < 3 || stem === 'editor') continue;
    for (const candidate of [
      `packages/platejs/src/features/${stem}/`,
      `packages/platejs/src/subpaths/${stem}/`,
      `packages/platejs/src/${stem}/`,
    ]) {
      if (existsSync(path.join(root, candidate))) derived.add(candidate);
    }
    for (const fileName of editorComponents) {
      if (/\.(?:spec|test)\./u.test(fileName)) continue;
      if (
        fileName === `${stem}.tsx` ||
        fileName === stem ||
        fileName.startsWith(`${stem}-`)
      ) {
        const entry = `apps/www/src/registry/components/editor/${fileName}`;
        derived.add(
          existsSync(path.join(root, entry)) && !fileName.includes('.')
            ? `${entry}/`
            : entry
        );
      }
    }
  }
  return derived;
}

export function buildBrowserSuiteMap(root = DEFAULT_ROOT) {
  const cached = browserSuiteMapCache.get(root);
  if (cached) return cached;

  const browserDir = path.join(root, 'apps/www/tests/browser');
  if (!existsSync(browserDir)) return [];

  const specNames = readdirSync(browserDir)
    .filter((name) => name.endsWith('.spec.ts'))
    .sort((a, b) => a.localeCompare(b));
  const catalogs = readScenarioCatalogSpecs(root);
  const scopes = loadReviewScopeIndex(root);
  const editorCompDir = path.join(
    root,
    'apps/www/src/registry/components/editor'
  );
  const editorComponents = existsSync(editorCompDir)
    ? readdirSync(editorCompDir)
    : [];

  const suites = specNames.map((specName) => {
    const spec = `tests/browser/${specName}`;
    const suiteSlug = specName.replace(/\.spec\.ts$/u, '');
    const suiteDirRel = `apps/www/tests/browser/suites/${suiteSlug}/`;
    const routes = extractSuiteRoutes(browserDir, specName);
    const serverMode =
      routes.length === 0 || canServeRoutesFromBrowserProd(routes)
        ? 'prod'
        : 'dev';
    const shard =
      serverMode === 'dev'
        ? 'dev'
        : (SUITE_SHARD_BY_NAME[specName] ?? 'editor');

    const files = new Set([`apps/www/${spec}`]);
    if (existsSync(path.join(root, suiteDirRel))) files.add(suiteDirRel);

    for (const catalog of catalogs) {
      if (catalog.wwwSpecs.includes(spec)) {
        for (const p of catalog.paths) files.add(p);
      }
    }

    for (const p of deriveRouteSourceFiles(root, routes, editorComponents)) {
      files.add(p);
    }

    const ownsSuite = (entry) =>
      entry === `apps/www/${spec}` || entry.startsWith(suiteDirRel);
    for (const sc of scopes) {
      if (BROAD_REVIEW_SCOPES.has(sc.id)) continue;
      if (!sc.owners.some(ownsSuite) && !sc.members.some(ownsSuite)) {
        continue;
      }
      for (const owner of sc.owners) {
        if (
          (owner.startsWith('packages/') ||
            owner.startsWith('apps/www/src/')) &&
          !owner.includes('.spec.') &&
          !owner.includes('.test.')
        ) {
          files.add(owner);
        }
      }
    }

    for (const extra of SUITE_EXTRA_TRIGGERS[specName] ?? []) {
      files.add(extra);
    }

    return {
      files: [...files].sort((a, b) => a.localeCompare(b)),
      routes,
      serverMode,
      shard,
      spec,
    };
  });

  browserSuiteMapCache.set(root, suites);
  return suites;
}

function matchesTriggerPath(changedFile, trigger) {
  if (trigger.endsWith('/')) {
    return changedFile.startsWith(trigger);
  }
  return changedFile === trigger || changedFile.startsWith(`${trigger}/`);
}

export function selectAffectedBrowserSuites(
  root = DEFAULT_ROOT,
  files = [],
  { shard = 'all' } = {}
) {
  const relFiles = files
    .map((file) =>
      path.isAbsolute(file) ? path.relative(root, file) : String(file)
    )
    .map((file) => file.replaceAll('\\', '/').replace(/^\.\//u, ''))
    .filter(Boolean);
  if (relFiles.length === 0) return [];

  const suites = buildBrowserSuiteMap(root);
  const hit = [];
  for (const suite of suites) {
    if (shard !== 'all' && suite.shard !== shard) continue;
    if (
      relFiles.some((file) =>
        suite.files.some((trigger) => matchesTriggerPath(file, trigger))
      )
    ) {
      hit.push(suite.spec);
    }
  }
  return [...new Set(hit)].sort((a, b) => a.localeCompare(b));
}

export function validateBrowserSuiteTriggers(root = DEFAULT_ROOT) {
  const browserDir = path.join(root, 'apps/www/tests/browser');
  if (!existsSync(browserDir)) return [];

  const errors = [];
  for (const [specName, triggers] of Object.entries(SUITE_EXTRA_TRIGGERS)) {
    if (!existsSync(path.join(browserDir, specName))) {
      errors.push(
        `browser-suite-map: SUITE_EXTRA_TRIGGERS references missing suite "apps/www/tests/browser/${specName}"`
      );
    }
    for (const trigger of triggers) {
      const target = trigger.replace(/\/$/u, '');
      if (!existsSync(path.join(root, target))) {
        errors.push(
          `browser-suite-map: ${specName} trigger path does not exist: "${trigger}"`
        );
      }
    }
  }
  return errors;
}
