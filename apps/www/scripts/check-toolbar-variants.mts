import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { PLATE_REGISTRY_BASES } from '@/lib/plate-registry-styles';

import { getShadcnCopyPath, SHADCN_UI_COPIES } from './vendored-shadcn.mts';

const appRoot = process.cwd();
const repoRoot = path.resolve(appRoot, '../..');
const cacheRoot = path.join(
  repoRoot,
  'node_modules/.cache/plate-toolbar-variants'
);
const variants = PLATE_REGISTRY_BASES;
const SHARED_SOURCES = [
  'components/editor/keyboard-bar.tsx',
  'components/editor/overlay-host.tsx',
  'components/editor/toolbar-group.tsx',
  'components/editor/toolbar-overlay.tsx',
  'lib/render-element.tsx',
  'lib/resize-observer.ts',
];

for (const variant of variants) {
  const fixtureRoot = path.join(cacheRoot, variant);
  const sourceRoot = path.join(fixtureRoot, 'src');

  rmSync(fixtureRoot, { force: true, recursive: true });
  mkdirSync(path.join(sourceRoot, 'components/editor'), { recursive: true });
  mkdirSync(path.join(sourceRoot, 'registry/components/editor'), {
    recursive: true,
  });
  mkdirSync(path.join(sourceRoot, `registry/bases/${variant}/ui`), {
    recursive: true,
  });
  mkdirSync(path.join(sourceRoot, 'lib'), { recursive: true });

  const toolbarSource = path.join(
    appRoot,
    `src/registry/bases/${variant}/toolbar.tsx`
  );
  const tooltipSource = path.join(
    appRoot,
    `src/registry/bases/${variant}/tooltip.tsx`
  );

  copyFileSync(
    toolbarSource,
    path.join(sourceRoot, 'components/editor/toolbar.tsx')
  );
  copyFileSync(
    tooltipSource,
    path.join(sourceRoot, 'components/editor/tooltip.tsx')
  );
  const variantSources = `${readFileSync(toolbarSource, 'utf-8')}\n${readFileSync(tooltipSource, 'utf-8')}`;

  const copiedLibs = new Set<string>();
  const libQueue = Array.from(
    variantSources.matchAll(/['"]@\/registry\/lib\/([^'"]+)['"]/g),
    ([, name]) => name
  );
  while (libQueue.length > 0) {
    const name = libQueue.shift();
    if (!name || copiedLibs.has(name)) continue;
    copiedLibs.add(name);

    const sourcePath = ['.tsx', '.ts', '']
      .map((ext) => path.join(appRoot, `src/registry/lib/${name}${ext}`))
      .find(
        (candidate) => existsSync(candidate) && statSync(candidate).isFile()
      );
    if (!sourcePath) {
      throw new Error(
        `Missing registry lib module imported by ${variant} toolbar/tooltip: @/registry/lib/${name}`
      );
    }

    const targetPath = path.join(
      sourceRoot,
      path.relative(path.join(appRoot, 'src'), sourcePath)
    );
    mkdirSync(path.dirname(targetPath), { recursive: true });
    copyFileSync(sourcePath, targetPath);

    for (const [, nested] of readFileSync(sourcePath, 'utf-8').matchAll(
      /['"]@\/registry\/lib\/([^'"]+)['"]/g
    )) {
      if (!copiedLibs.has(nested)) libQueue.push(nested);
    }
  }

  // Some copies import the /create page's icon placeholder, which this
  // fixture's paths do not map, so copy only the ones the toolbar or tooltip imports.
  for (const name of SHADCN_UI_COPIES.filter((copy) =>
    variantSources.includes(`'@/registry/bases/${variant}/ui/${copy}'`)
  )) {
    copyFileSync(
      path.join(appRoot, 'src/registry', getShadcnCopyPath(variant, name)),
      path.join(sourceRoot, 'registry', getShadcnCopyPath(variant, name))
    );
  }
  mkdirSync(path.join(sourceRoot, 'registry/lib'), { recursive: true });
  for (const name of SHARED_SOURCES) {
    copyFileSync(
      path.join(appRoot, 'src/registry', name),
      path.join(sourceRoot, 'registry', name)
    );
  }
  copyFileSync(
    path.join(appRoot, 'src/lib/utils.ts'),
    path.join(sourceRoot, 'lib/utils.ts')
  );
  symlinkSync(
    path.join(appRoot, 'node_modules'),
    path.join(fixtureRoot, 'node_modules'),
    'dir'
  );

  writeFileSync(
    path.join(fixtureRoot, 'tsconfig.json'),
    JSON.stringify(
      {
        compilerOptions: {
          esModuleInterop: true,
          jsx: 'react-jsx',
          lib: ['ES2024', 'DOM', 'DOM.Iterable'],
          module: 'ESNext',
          moduleResolution: 'Bundler',
          noEmit: true,
          paths: {
            '@/*': ['./src/*'],
            [`@/registry/bases/${variant}/lib/utils`]: ['./src/lib/utils'],
          },
          skipLibCheck: true,
          strict: true,
          target: 'ES2024',
        },
        include: ['src/**/*.ts', 'src/**/*.tsx'],
      },
      null,
      2
    )
  );
  writeFileSync(
    path.join(sourceRoot, 'entry.tsx'),
    `import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { Toolbar, ToolbarButton } from './components/editor/toolbar';

function App() {
  return (
    <Toolbar aria-label="Formatting">
      <ToolbarButton aria-label="Bold" pressed>Bold</ToolbarButton>
      <ToolbarButton tooltip="Italic">Italic</ToolbarButton>
      <ToolbarButton aria-label="Underline">Underline</ToolbarButton>
    </Toolbar>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
`
  );
  writeFileSync(
    path.join(fixtureRoot, 'index.html'),
    '<!doctype html><html><body><div id="root"></div><script type="module" src="./dist/entry.js"></script></body></html>'
  );

  try {
    execFileSync(
      'pnpm',
      ['exec', 'tsc', '-p', path.join(fixtureRoot, 'tsconfig.json')],
      { cwd: repoRoot, stdio: 'inherit' }
    );
    execFileSync(
      'bun',
      ['build', 'src/entry.tsx', '--outdir', 'dist', '--target', 'browser'],
      { cwd: fixtureRoot, stdio: 'inherit' }
    );
  } catch {
    console.error(
      'Toolbar variants check failed: every copied toolbar variant must typecheck and bundle cleanly for the browser.'
    );
    console.error(
      'Fix: resolve the TypeScript or bundler error printed above in apps/www/src/registry/ and rerun pnpm --filter www check:toolbar-variants.'
    );
    process.exit(1);
  }
}

console.info('Toolbar variants passed typecheck and browser bundling.');
