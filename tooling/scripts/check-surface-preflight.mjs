#!/usr/bin/env node
/**
 * Fast (<3s) SOTA Surface & Core UI Preflight Gate.
 * Checks:
 *   1. Zero cross-domain imports in Core MIT registry host files. Core editor files never
 *      import a Vertical file and stay within 1,200 lines, and the Plate AI drawer never
 *      reaches the deck presenter.
 *   2. Zero stray `radix-ui` / `@radix-ui/*` imports in the `ui-sdk` base, the template
 *      primitives and the template overrides.
 *   3. Editor registry source composes with `render` (no `asChild`) and reaches UI vendors
 *      (`@ui-sdk/*`, `@base-ui/*`, `radix-ui`) only through `registry/bases/*`.
 *   4. Zero `MutationObserver` in the overlay, combobox, find and table modules, and zero
 *      `platejs/authored` in them and the command surfaces.
 *   5. Browser ESM size and dependency budgets for Basic, Markdown and AI.
 *      Count each synchronously imported JS file once, gzipped separately.
 *   6. Template registries: no tracked copies, fresh override base hashes and the override
 *      line cap. A public clone has no templates and skips this.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';

import { parseModuleImports } from '../../apps/www/scripts/registry-imports.mts';
import { countLines, MAX_FILE_LOC } from './check-source-sprawl.mjs';
import {
  extractRegistryItemDependencies,
  extractRegistryItemFiles,
} from './ui-changelog/registry-item-files.mjs';
import { resolveEsbuildStrict } from './vnext-esbuild.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const esbuild = resolveEsbuildStrict(REPO_ROOT);
if (!esbuild) {
  throw new Error('esbuild not found via resolveEsbuildStrict');
}
const subpathSourceMap = JSON.parse(
  readFileSync(
    resolve(REPO_ROOT, 'packages/platejs/scripts/subpath-source-map.json'),
    'utf-8'
  )
);

function createPlatejsSourcePlugin() {
  const plateSrc = resolve(REPO_ROOT, 'packages/platejs/src');
  return {
    name: 'sota-platejs-source',
    setup(build) {
      build.onResolve({ filter: /^platejs(?:\/.*)?$/ }, (args) => {
        const key =
          args.path === 'platejs'
            ? '.'
            : `./${args.path.slice('platejs/'.length)}`;
        const mapped = subpathSourceMap[key];
        if (!mapped) return undefined;
        return { path: resolve(plateSrc, mapped.replace(/^\.\/src\//, '')) };
      });
    },
  };
}

const EDITOR_DIR = 'apps/www/src/registry/components/editor';
const OVERLAY_MODULES = [
  'block-handle-menu.tsx',
  'dnd.tsx',
  'find-commands.ts',
  'find.tsx',
  'floating-popover.tsx',
  'inline-combobox-menu.ts',
  'inline-combobox.tsx',
  'keyboard-bar.tsx',
  'overlay-host.tsx',
  'table-menus.tsx',
  'table.tsx',
  'toolbar-group.tsx',
  'toolbar-overlay.tsx',
];
const COMMAND_MODULES = [
  'block-commands.tsx',
  'block-menu.tsx',
  'floating-toolbar-buttons.tsx',
  'slash-commands.tsx',
  'slash-kit.tsx',
  'slash.tsx',
];

const SOURCE_BANS = [
  ...[
    ...OVERLAY_MODULES,
    'discussion-popover.tsx',
    'discussion-sheet.tsx',
    'floating-discussion-layout.ts',
  ].map((name) => ({
    banned: /\bMutationObserver\b/,
    file: `${EDITOR_DIR}/${name}`,
    label: `${name} must follow editor, scroll and resize events, not a MutationObserver`,
  })),
  ...[...OVERLAY_MODULES, ...COMMAND_MODULES].map((name) => ({
    banned: /['"]platejs\/authored(?:\/react)?['"]/,
    file: `${EDITOR_DIR}/${name}`,
    label: `${name} must read review state from lib/editor-facets.ts, not platejs/authored`,
  })),
  ...['slash-commands.tsx', 'slash-kit.tsx', 'slash.tsx'].map((name) => ({
    banned:
      /from\s+['"](?:platejs\/(?:labs\/board|field|table|ai(?:\/react)?)|\.\/ai-block-plugin)['"]/,
    file: `${EDITOR_DIR}/${name}`,
    label: `${name} must not hard-import board, field, table, or ai`,
  })),
  {
    banned: /from\s+['"]platejs\/authored(?:\/react)?['"]/,
    file: 'apps/www/src/registry/components/editor/editor.tsx',
    label: 'editor.tsx must not import platejs/authored',
  },
  {
    banned: /from\s+['"]platejs\/authored(?:\/react)?['"]/,
    file: 'apps/www/src/registry/lib/edit-guard.ts',
    label: 'edit-guard.ts must not import platejs/authored',
  },
  {
    banned: /from\s+['"]platejs\/authored(?:\/react)?['"]/,
    file: 'apps/www/src/registry/components/editor/code-block-container.tsx',
    label: 'code-block-container.tsx must not import platejs/authored',
  },
  ...['link-commands.ts', 'link.tsx'].map((name) => ({
    banned: /from\s+['"]platejs\/(?:authored|comments)\/react['"]/,
    file: `${EDITOR_DIR}/${name}`,
    label: `${name} must not import platejs/authored/react or platejs/comments/react`,
  })),
  {
    banned: /from\s+['"]platejs\/(?:table|dnd)['"]/,
    file: 'apps/www/src/registry/components/editor/floating-toolbar.tsx',
    label: 'floating-toolbar.tsx must not import platejs/table or platejs/dnd',
  },
];

const REGISTRY_DIR = 'apps/www/src/registry';
const SHARED_REGISTRY_DIRS = [
  'blocks',
  'components',
  'examples',
  'hooks',
  'lib',
];
const AS_CHILD_PROP = /\basChild\b/;
const AS_CHILD_EXCEPTIONS = new Set(['lib/render-element.tsx']);
const UI_VENDOR_IMPORT =
  /(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)['"](?:@ui-sdk\/|@base-ui\/|@radix-ui\/|radix-ui['"/])/;
// Opt-in adapter for the browser's WebMCP API. No kit imports it.
const UI_VENDOR_IMPORT_EXCEPTIONS = new Set([
  'components/editor/chrome-webmcp.ts',
]);

// An editor file is Vertical when only items in these files install it. The rest is Core MIT.
const VERTICAL_REGISTRY_FILES = new Set([
  'registry-verticals-agent.ts',
  'registry-verticals.ts',
]);
// The split when it was made. The report shows how far each side has moved since.
const RECORDED_SPLIT = {
  core: { files: 229, lines: 84_892 },
  vertical: { files: 204, lines: 180_024 },
};
// A host opts in to the presenter through `slots.renderDeckPresenter`.
const DRAWER_FORBIDDEN_TARGETS = [
  'components/editor/deck-presenter.tsx',
  'components/editor/deck-workbench.tsx',
  'components/editor/board.tsx',
];
const PRESENTER_FREE_ENTRIES = [
  'components/editor/workspace-ai-drawer.tsx',
  'components/editor/workspace-ai-reply-markdown.tsx',
];
const REGISTRY_BASES = ['radix', 'base', 'ui-sdk'];
const IMPORT_SCAN_DIRS = [...SHARED_REGISTRY_DIRS, 'bases'];
const isRegistrySourceFile = (relPath) =>
  /\.[mc]?tsx?$/u.test(relPath) &&
  !/(?:^|\/)(?:__tests__|__fixtures__|__snapshots__|test)\//u.test(relPath) &&
  !/\.(?:test|spec)\.[mc]?tsx?$/u.test(relPath) &&
  !/-test-support\.[mc]?tsx?$/u.test(relPath);

const UI_SDK_DIRS = [
  'apps/www/src/registry/bases/ui-sdk',
  'private-apps/agent/src/components/ui',
  'private-apps/agent/src/registry-overrides',
  'private-apps/paper/src/registry-overrides',
  'private-apps/paper/src/registry/ui',
  'private-apps/space/apps/web/src/registry-overrides',
  'private-apps/space/apps/web/src/registry/ui',
];
const TEMPLATE_GATE =
  'private-apps/shared/template-sync/check-registry-reachability.mjs';

const EXTERNAL_BROWSER_PKGS = [
  'react',
  'react-dom',
  'react/jsx-runtime',
  'react/jsx-dev-runtime',
  'next',
  'next/*',
  'server-only',
];

function walkFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (/\.(ts|tsx|mts)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function createWwwAliasPlugin() {
  const wwwSrc = resolve(REPO_ROOT, 'apps/www/src');
  // The site runs the Radix variants, and its tsconfig names each one.
  const { paths } = JSON.parse(
    readFileSync(resolve(REPO_ROOT, 'apps/www/tsconfig.json'), 'utf-8')
  ).compilerOptions;
  const siteRegistryOverrides = new Map(
    Object.keys(paths)
      .filter((alias) => alias.startsWith('@/registry/components/editor/'))
      .map((alias) => [
        alias,
        `registry/bases/radix/${alias.slice(alias.lastIndexOf('/') + 1)}`,
      ])
  );
  const exts = ['.tsx', '.ts', '.jsx', '.js', '/index.tsx', '/index.ts'];
  const tryResolve = (base) => {
    if (existsSync(base) && !base.endsWith('/')) {
      for (const ext of ['', ...exts]) {
        const candidate = base + ext;
        if (existsSync(candidate)) return candidate;
      }
    }
    for (const ext of exts) {
      const candidate = base + ext;
      if (existsSync(candidate)) return candidate;
    }
    return null;
  };
  return {
    name: 'sota-www-alias',
    setup(build) {
      build.onResolve({ filter: /^@\// }, (args) => {
        const override = siteRegistryOverrides.get(args.path);
        const rel = override ?? args.path.slice(2);
        const hit = tryResolve(resolve(wwwSrc, rel));
        if (hit) return { path: hit };
        return undefined;
      });
    },
  };
}

const gzipFile = promisify(gzip);
const INITIAL_BANS = [
  {
    label: 'optional renderer or emoji dictionary',
    pattern:
      /node_modules\/(?:highlight\.js|lowlight|katex|node-emoji|emojilib|react-tweet)\//,
  },
  {
    label: 'media renderer or upload client',
    pattern:
      /node_modules\/files-sdk\/|\/editor\/media-(?:audio|embed|file|image|video)\.tsx$/,
  },
  {
    label: 'AI runtime',
    pattern:
      /node_modules\/(?:ai|@ai-sdk|zod)\/|\/editor\/(?:ai-menu(?:-[^/]+)?|ai-lazy-runtime|use-chat)\.tsx?$/,
  },
];

function initialFiles(outputs, entry) {
  const root = Object.keys(outputs).find(
    (path) => outputs[path].entryPoint === entry
  );
  if (!root) throw new Error(`Missing entry output for ${entry}`);

  const files = new Set([root]);
  for (const path of files) {
    for (const dependency of outputs[path].imports) {
      if (!dependency.external && dependency.kind !== 'dynamic-import') {
        files.add(dependency.path);
      }
    }
  }
  return files;
}

async function measureBundle({
  entry,
  forbidden = [],
  maxGzipKiB,
  targetGzipKiB,
  name,
  splitting = true,
}) {
  const result = await esbuild.build({
    absWorkingDir: REPO_ROOT,
    bundle: true,
    entryPoints: [resolve(REPO_ROOT, entry)],
    external: EXTERNAL_BROWSER_PKGS,
    format: 'esm',
    metafile: true,
    minify: true,
    platform: 'browser',
    plugins: [createPlatejsSourcePlugin(), createWwwAliasPlugin()],
    outdir: 'out',
    splitting,
    target: 'es2022',
    write: false,
  });
  const { outputs } = result.metafile;
  const files = initialFiles(outputs, entry);
  const bytes = new Map(
    result.outputFiles.map((file) => [
      relative(REPO_ROOT, file.path),
      file.contents,
    ])
  );
  const sizes = await Promise.all(
    [...files].map(async (path) => {
      const compressed = await gzipFile(bytes.get(path), { level: 9 });
      return compressed.byteLength;
    })
  );
  const gzipKiB = sizes.reduce((total, size) => total + size, 0) / 1024;
  const retained = new Set();
  for (const path of files) {
    for (const [file, input] of Object.entries(outputs[path].inputs)) {
      if (input.bytesInOutput > 0) retained.add(file);
    }
  }
  const violations = [];

  if (gzipKiB > maxGzipKiB) {
    violations.push(
      `${name}: gzip ${gzipKiB.toFixed(1)} KiB exceeds cap ${maxGzipKiB} KiB`
    );
  }
  function checkImports(rules, inputs) {
    for (const rule of rules) {
      const matched = inputs.filter((file) => rule.pattern.test(file));
      if (matched.length > 0) {
        violations.push(
          `${name}: forbidden ${rule.label} retained (${matched.slice(0, 3).join(', ')})`
        );
      }
    }
  }
  checkImports(forbidden, Object.keys(result.metafile.inputs));
  if (splitting) checkImports(INITIAL_BANS, [...retained]);
  return { gzipKiB, name, targetGzipKiB, violations };
}

function resolveRegistryTarget(contents, fromFile, specifier, base) {
  let basePath = null;
  if (specifier.startsWith('@/registry/')) {
    basePath = specifier.slice('@/registry/'.length);
  } else if (specifier.startsWith('.')) {
    basePath = join(dirname(fromFile), specifier).replaceAll('\\', '/');
  } else {
    return null;
  }

  const stem = basePath.replace(/\.(?:[cm]?js|jsx)$/, '');
  const roots = stem === basePath ? [basePath] : [basePath, stem];
  const exts = ['', '.ts', '.tsx', '/index.ts', '/index.tsx'];
  if (base && basePath.startsWith('components/editor/')) {
    for (const rootPath of roots) {
      const leaf = rootPath.slice('components/editor/'.length);
      for (const ext of exts) {
        const variant = `bases/${base}/${leaf}${ext}`;
        if (contents.has(variant)) return variant;
      }
    }
  }
  for (const rootPath of roots) {
    for (const ext of exts) {
      const candidate = rootPath + ext;
      if (contents.has(candidate)) return candidate;
    }
  }
  return null;
}

function readRegistryImports() {
  const root = resolve(REPO_ROOT, REGISTRY_DIR);
  const contents = new Map(
    IMPORT_SCAN_DIRS.flatMap((dir) => walkFiles(resolve(root, dir)))
      .map((file) => [
        relative(root, file).replaceAll('\\', '/'),
        readFileSync(file, 'utf-8'),
      ])
      .filter(([rel]) => isRegistrySourceFile(rel))
  );
  const parsedSpecifiers = new Map();
  for (const [file, content] of contents) {
    const specs = [];
    for (const entry of parseModuleImports(content, {
      filePath: resolve(root, file),
    })) {
      if (
        entry.specifier.startsWith('@/registry/') ||
        entry.specifier.startsWith('.')
      ) {
        specs.push(entry.specifier);
      }
    }
    parsedSpecifiers.set(file, specs);
  }

  const importsByBase = new Map();
  for (const base of REGISTRY_BASES) {
    const imports = new Map();
    for (const [file, specs] of parsedSpecifiers) {
      const targets = [];
      for (const specifier of specs) {
        const target = resolveRegistryTarget(contents, file, specifier, base);
        if (target) targets.push(target);
      }
      imports.set(file, targets);
    }
    importsByBase.set(base, imports);
  }
  return { contents, importsByBase };
}

/** Returns the shortest path from `entry` to any file in `targets`, or null. */
function findImportPath(imports, entry, targets) {
  const targetSet = targets instanceof Set ? targets : new Set([targets]);
  const paths = new Map([[entry, [entry]]]);
  for (const [file, path] of paths) {
    if (file !== entry && targetSet.has(file)) return path;
    for (const next of imports.get(file) ?? []) {
      if (!paths.has(next)) paths.set(next, [...path, next]);
    }
  }
  return null;
}

const normalizeRegistryDep = (dep) =>
  dep
    .replace(/^@plate\//, '')
    .replace(/^https?:\/\/[^/]+\/r\/(?:[^/]+\/)?/, '')
    .replace(/\.json$/, '');

function checkRegistrySplit() {
  const errors = [];
  const { contents, importsByBase } = readRegistryImports();
  const installed = { core: new Set(), vertical: new Set() };
  const itemSide = { core: new Set(), vertical: new Set() };
  const itemDeps = new Map();
  for (const name of readdirSync(resolve(REPO_ROOT, REGISTRY_DIR))) {
    if (!/^registry-[^.]+\.ts$/.test(name)) continue;

    const side = VERTICAL_REGISTRY_FILES.has(name) ? 'vertical' : 'core';
    const source = readFileSync(
      resolve(REPO_ROOT, REGISTRY_DIR, name),
      'utf-8'
    );
    const items = extractRegistryItemFiles(source);
    for (const { path } of [...items.values()].flat()) {
      installed[side].add(path);
    }
    for (const [itemName, deps] of extractRegistryItemDependencies(source)) {
      itemSide[side].add(itemName);
      itemDeps.set(itemName, [
        ...(itemDeps.get(itemName) ?? []),
        ...deps.map(normalizeRegistryDep),
      ]);
    }
  }
  const verticalFiles = installed.vertical.difference(installed.core);
  const verticalItems = itemSide.vertical.difference(itemSide.core);
  for (const coreItem of itemSide.core) {
    const path = findImportPath(itemDeps, coreItem, verticalItems);
    if (path) {
      errors.push(
        `Core item ${coreItem} reaches Vertical item ${path.at(-1)} via registryDependencies (${path.join(' > ')})`
      );
    }
  }
  const split = {
    core: { files: 0, lines: 0 },
    vertical: { files: 0, lines: 0 },
  };

  for (const [file, content] of contents) {
    if (!file.startsWith('components/editor/')) continue;

    const lines = countLines(content);
    const side = verticalFiles.has(file) ? split.vertical : split.core;
    side.files += 1;
    side.lines += lines;
    if (side === split.vertical) continue;

    if (lines > MAX_FILE_LOC) {
      errors.push(
        `Core file ${REGISTRY_DIR}/${file} has ${lines} lines, over the ${MAX_FILE_LOC} cap`
      );
    }
    for (const [base, imports] of importsByBase) {
      const path = findImportPath(imports, file, verticalFiles);
      if (path) {
        errors.push(
          `Core file ${REGISTRY_DIR}/${file} reaches Vertical file ${path.at(-1)} on ${base} (${path.join(' > ')})`
        );
        break;
      }
    }
  }

  for (const target of DRAWER_FORBIDDEN_TARGETS) {
    if (!contents.has(target)) {
      errors.push(`Update DRAWER_FORBIDDEN_TARGETS: ${target} moved`);
    }
  }
  for (const entry of PRESENTER_FREE_ENTRIES) {
    if (!contents.has(entry)) {
      errors.push(`Update PRESENTER_FREE_ENTRIES: ${entry} moved`);
      continue;
    }
    for (const target of DRAWER_FORBIDDEN_TARGETS) {
      if (!contents.has(target)) continue;
      for (const [base, imports] of importsByBase) {
        const path = findImportPath(imports, entry, target);
        if (path) {
          errors.push(
            `${entry} must not reach ${target} on ${base} (${path.join(' > ')})`
          );
          break;
        }
      }
    }
  }

  return { errors, split };
}

const startedAt = performance.now();
const failures = [];

for (const check of SOURCE_BANS) {
  const content = readFileSync(resolve(REPO_ROOT, check.file), 'utf-8');
  if (check.banned.test(content)) {
    failures.push(`${check.label} (${check.file})`);
  }
}

for (const relDir of UI_SDK_DIRS) {
  for (const file of walkFiles(resolve(REPO_ROOT, relDir))) {
    const content = readFileSync(file, 'utf-8');
    if (/from\s+['"](?:radix-ui|@radix-ui\/[^'"]+)['"]/.test(content)) {
      failures.push(
        `Stray radix-ui import in ui-sdk source: ${file.slice(REPO_ROOT.length + 1)}`
      );
    }
  }
}

const registrySplit = checkRegistrySplit();
failures.push(...registrySplit.errors);
console.log(
  `${registrySplit.errors.length === 0 ? 'PASS' : 'FAIL'}  registry split: ${[
    ['Core MIT', 'core'],
    ['Vertical', 'vertical'],
  ]
    .map(([label, side]) => {
      const { files, lines } = registrySplit.split[side];
      const recorded = RECORDED_SPLIT[side];
      return `${label} ${files} files, ${lines} LOC (recorded ${recorded.files}, ${recorded.lines})`;
    })
    .join('; ')}`
);

if (existsSync(resolve(REPO_ROOT, TEMPLATE_GATE))) {
  const { checkOverrides, listTrackedGeneratedFiles, MAX_OVERRIDE_LINES } =
    await import(pathToFileURL(resolve(REPO_ROOT, TEMPLATE_GATE)).href);
  try {
    const overrides = checkOverrides();
    const tracked = listTrackedGeneratedFiles();
    failures.push(
      ...overrides.errors,
      ...tracked.map(
        (file) => `Generated file tracked in .git-private: ${file}`
      )
    );
    const isOk = overrides.errors.length + tracked.length === 0;
    console.log(
      `${isOk ? 'PASS' : 'FAIL'}  template registries: ${tracked.length} tracked copies, ${overrides.lines}/${MAX_OVERRIDE_LINES} override lines`
    );
  } catch (error) {
    failures.push(error.message);
    console.log('FAIL  template registries: sync settings');
  }
}

for (const dir of SHARED_REGISTRY_DIRS) {
  for (const file of walkFiles(resolve(REPO_ROOT, REGISTRY_DIR, dir))) {
    if (/\.(?:spec|test)\.[mc]?tsx?$/.test(file)) continue;

    const rel = relative(resolve(REPO_ROOT, REGISTRY_DIR), file);
    const content = readFileSync(file, 'utf-8');

    if (AS_CHILD_PROP.test(content) && !AS_CHILD_EXCEPTIONS.has(rel)) {
      failures.push(
        `${REGISTRY_DIR}/${rel} uses asChild. Pass the element as render={...}`
      );
    }
    if (
      UI_VENDOR_IMPORT.test(content) &&
      !UI_VENDOR_IMPORT_EXCEPTIONS.has(rel)
    ) {
      failures.push(
        `${REGISTRY_DIR}/${rel} imports a UI vendor. Import the part from @/registry/components/editor/*, which has a file per base`
      );
    }
    if (dir === 'lib' && /\bMutationObserver\b/.test(content)) {
      failures.push(
        `${REGISTRY_DIR}/${rel} must not use MutationObserver in a shared registry lib helper`
      );
    }
  }
}

const basicEntry =
  'apps/www/src/registry/blocks/editor-basic/components/editor/rich-text-editor.tsx';
const markdownEntry =
  'apps/www/src/registry/blocks/editor-markdown/components/editor/markdown-editor.tsx';
const aiEntry =
  'apps/www/src/registry/blocks/editor-ai/components/editor/rich-text-editor.tsx';
// Enforce the measured regression ceilings and show the remaining gap to each size target.
const bundleResults = await Promise.all([
  measureBundle({
    entry: basicEntry,
    splitting: false,
    forbidden: [
      {
        label: 'platejs/authored',
        pattern: /packages\/platejs\/src\/authored\//,
      },
      {
        label: 'platejs/comments',
        pattern: /packages\/platejs\/src\/features\/comments\//,
      },
      {
        label: 'platejs/table',
        pattern: /packages\/platejs\/src\/features\/table\//,
      },
      {
        label: 'platejs/dnd',
        pattern:
          /packages\/platejs\/src\/features\/dnd\/(?!react\/node-selection\.ts)/,
      },
      {
        label: 'platejs/html plugin',
        pattern: /packages\/platejs\/src\/html\/(?!engine\/)/,
      },
      {
        label: '@ui-sdk or @base-ui',
        pattern: /node_modules\/(?:@ui-sdk|@base-ui)\//,
      },
    ],
    maxGzipKiB: 214,
    targetGzipKiB: 160,
    name: 'editor-basic full',
  }),
  measureBundle({
    entry: basicEntry,
    maxGzipKiB: 214,
    targetGzipKiB: 160,
    name: 'editor-basic initial',
  }),
  measureBundle({
    entry: markdownEntry,
    splitting: false,
    forbidden: [
      {
        label: 'platejs/authored',
        pattern: /packages\/platejs\/src\/authored\//,
      },
      {
        label: 'platejs/comments',
        pattern: /packages\/platejs\/src\/features\/comments\//,
      },
      {
        label: 'platejs/board',
        pattern: /packages\/platejs\/src\/board\//,
      },
      {
        label: 'platejs/field',
        pattern: /packages\/platejs\/src\/features\/field\//,
      },
      { label: 'platejs/ai', pattern: /packages\/platejs\/src\/ai\// },
      {
        label: '@ui-sdk or @base-ui',
        pattern: /node_modules\/(?:@ui-sdk|@base-ui)\//,
      },
    ],
    maxGzipKiB: 538,
    targetGzipKiB: 380,
    name: 'editor-markdown full',
  }),
  measureBundle({
    entry: markdownEntry,
    maxGzipKiB: 388,
    targetGzipKiB: 240,
    name: 'editor-markdown initial',
  }),
  measureBundle({
    entry: aiEntry,
    maxGzipKiB: 848,
    targetGzipKiB: 340,
    name: 'editor-ai initial',
  }),
]);

for (const b of bundleResults) {
  failures.push(...b.violations);
  const gap = b.targetGzipKiB ? b.gzipKiB - b.targetGzipKiB : 0;
  const target =
    gap > 0 ? ` (${gap.toFixed(2)} over ${b.targetGzipKiB} KiB target)` : '';
  console.log(
    `${b.violations.length === 0 ? 'PASS' : 'FAIL'}  ${b.name.padEnd(24)} ${b.gzipKiB.toFixed(2).padStart(7)} KiB gzip${target}`
  );
}

const elapsedMs = Math.round(performance.now() - startedAt);
if (failures.length > 0) {
  for (const msg of failures) console.error(`  FAIL: ${msg}`);
  console.error(
    `\n[surface-preflight] FAILED (${failures.length} violation(s), ${elapsedMs}ms)`
  );
  process.exitCode = 1;
} else {
  console.log(
    `\n[surface-preflight] PASSED (regression checks, ${elapsedMs}ms)`
  );
}
