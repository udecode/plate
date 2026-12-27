import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { ensureRegistry } from '../../apps/www/scripts/registry-cache.mjs';

const warningListeners = process.listeners('warning');
process.removeAllListeners('warning');
process.on('warning', (warning) => {
  if (warning.code === 'MODULE_TYPELESS_PACKAGE_JSON') return;
  for (const listener of warningListeners) listener(warning);
});
const { proseChunks } = await import('../../apps/www/src/lib/docs-markdown.ts');
const { sourcePathToDocsRoute } =
  await import('../../apps/www/src/lib/docs-routes.ts');

export const PLITE_EXAMPLES_DIR = 'apps/plite/src/app/examples/plite';
export { proseChunks };

function previewNames(text) {
  return proseChunks(text)
    .filter((chunk) => chunk.prose)
    .flatMap((chunk) => [
      ...chunk.text.matchAll(
        /<ComponentPreview\b[^>]*?\bname=["']([^"']+)["']/g
      ),
    ])
    .map((match) => match[1]);
}

export function listDocPages(root) {
  return execFileSync(
    'git',
    [
      'ls-files',
      '--cached',
      '--others',
      '--exclude-standard',
      '--',
      'content/docs',
    ],
    {
      cwd: root,
      encoding: 'utf-8',
      maxBuffer: 256 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'ignore'],
    }
  )
    .split('\n')
    .filter(
      (file) => file.endsWith('.mdx') && existsSync(path.join(root, file))
    )
    .map((file) => ({
      file,
      route: sourcePathToDocsRoute(file.slice('content/docs/'.length)),
    }));
}

export function readRegistryItems(
  root,
  { ensureRegistryIfMissing = true } = {}
) {
  const metadataPath = path.join(
    root,
    'apps/www/src/__registry__/registry-metadata.json'
  );
  if (!existsSync(metadataPath)) {
    if (!ensureRegistryIfMissing) return [];
    ensureRegistry(path.join(root, 'apps/www'), {
      onlyIfMissing: true,
      quiet: true,
    });
  }
  return JSON.parse(readFileSync(metadataPath, 'utf-8')).registries.base.items;
}

export function readSources(root, { ensureRegistryIfMissing = true } = {}) {
  const items = readRegistryItems(root, { ensureRegistryIfMissing });
  const previews = new Map();
  const pages = [];

  for (const { file, route } of listDocPages(root)) {
    pages.push(route);
    for (const name of previewNames(
      readFileSync(path.join(root, file), 'utf-8')
    )) {
      previews.set(name, [...new Set([...(previews.get(name) ?? []), route])]);
    }
  }

  const loadersFile = path.join(
    root,
    PLITE_EXAMPLES_DIR,
    'plite-example-loaders.tsx'
  );
  const loaders = existsSync(loadersFile)
    ? [
        ...readFileSync(loadersFile, 'utf-8').matchAll(
          /['"]?([\w-]+)['"]?:\s*createPliteExampleLoader\(\s*\(\)\s*=>\s*import\(\s*['"]([^'"]+)['"]/g
        ),
      ].map(([, id, specifier]) => ({
        base: specifier.startsWith('@/')
          ? `apps/www/src/${specifier.slice(2)}`
          : path.posix.join(PLITE_EXAMPLES_DIR, specifier),
        route: `/examples/plite/${id}`,
      }))
    : [];

  return { items, loaders, pages, previews };
}
