import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { ensureRegistry } from '../../apps/www/scripts/registry-cache.mjs';
import { listDocPages, readRegistryItems } from './docs-sources.mjs';
import {
  computePackageDocsCacheKey,
  tryRestorePackageDocsCache,
  writePackageDocsCache,
} from './package-docs-cache.mjs';
import {
  classifyPackedSection,
  docsIndexHeading,
  inSeparateDocsSite,
  registryTagAsText,
  renderDocsIndex,
  routeToOutputPath,
  toMarkdown,
} from './package-docs-render.mjs';

export { docsIndexHeading, registryTagAsText, renderDocsIndex };

export const DOCS_DIR = 'dist/docs';
export const PLATE_SKILL_DIR = 'dist/skills/plate';
export const PLATE_SKILL_PATH = `${PLATE_SKILL_DIR}/SKILL.md`;
const PLATE_SKILL_SOURCE_DIR = 'skills/plate';

const ROOT = path.resolve(import.meta.dirname, '../..');

export function listPlateSkillFiles(root = ROOT) {
  const baseDir = path.join(root, PLATE_SKILL_SOURCE_DIR);
  const results = [];

  const walk = (dir, prefix = '') => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile()) {
        results.push(rel);
      }
    }
  };

  if (existsSync(baseDir)) {
    walk(baseDir);
  }

  return results.sort((a, b) => a.localeCompare(b));
}

const PACKAGE_TARGETS = {
  platejs: {
    baseRoute: '/docs',
    bundledSkill: {
      sourceDir: PLATE_SKILL_SOURCE_DIR,
      targetDir: PLATE_SKILL_DIR,
    },
    directory: 'packages/platejs',
    includeFile: (file, root) =>
      !file.endsWith('.cn.mdx') && !inSeparateDocsSite(file, root),
  },
};

export function writePackageDocs(
  targetName = 'platejs',
  { cacheRoot, packageDir: explicitPackageDir, root = ROOT } = {}
) {
  const target = PACKAGE_TARGETS[targetName];
  if (!target) {
    throw new Error(
      `Unknown package docs target "${targetName}". Expected one of: ${Object.keys(PACKAGE_TARGETS).join(', ')}`
    );
  }

  const packageDir =
    explicitPackageDir ??
    process.env.PLATE_PACKAGE_DOCS_TARGET_DIR ??
    path.join(root, target.directory);
  const packageJson = JSON.parse(
    readFileSync(path.join(packageDir, 'package.json'), 'utf-8')
  );
  const outDir = path.join(packageDir, DOCS_DIR);
  const skillDestDir = target.bundledSkill
    ? path.join(packageDir, target.bundledSkill.targetDir)
    : null;
  const selectedDocPages = listDocPages(root).filter(({ file }) =>
    target.includeFile(file, root)
  );

  const resolvedCacheRoot =
    cacheRoot !== undefined
      ? cacheRoot
      : root === ROOT &&
          process.env.PLATE_FORCE_PACKAGE_DOCS !== '1' &&
          process.env.PLATE_DISABLE_PACKAGE_DOCS_CACHE !== '1'
        ? path.join(root, 'node_modules/.cache/plate-release-docs')
        : null;
  const cacheKey = resolvedCacheRoot
    ? computePackageDocsCacheKey({
        docPages: selectedDocPages,
        listSkillFiles: listPlateSkillFiles,
        packageJson,
        root,
        target,
        targetName,
      })
    : null;
  const cacheEntryDir =
    resolvedCacheRoot && cacheKey
      ? path.join(resolvedCacheRoot, cacheKey)
      : null;

  if (tryRestorePackageDocsCache(cacheEntryDir, outDir, skillDestDir)) {
    return;
  }

  let registryContext = null;
  const getRegistryContext = () => {
    if (registryContext) return registryContext;

    if (process.env.PLATE_REGISTRY_READY !== '1') {
      ensureRegistry(path.join(root, 'apps/www'), { quiet: true });
    }
    const registryItems = readRegistryItems(root);
    const registryFiles = new Map(
      registryItems.map((item) => [
        item.name,
        item.files.map((file) => file.path),
      ])
    );
    registryContext = { registryFiles, registryItems };

    return registryContext;
  };
  const pages = selectedDocPages
    .map(({ file, route }) => ({
      out: routeToOutputPath(route, target.baseRoute),
      section: classifyPackedSection(file),
      ...toMarkdown(getRegistryContext, file, root),
    }))
    .sort((a, b) => (a.out < b.out ? -1 : 1));

  rmSync(outDir, { force: true, recursive: true });
  mkdirSync(outDir, { recursive: true });

  for (const { markdown, out } of pages) {
    mkdirSync(path.dirname(path.join(outDir, out)), { recursive: true });
    writeFileSync(path.join(outDir, out), markdown);
  }

  const registryNames = registryContext
    ? new Set(
        registryContext.registryItems
          .filter((item) => item.meta?.registry !== false)
          .map((item) => item.name)
      )
    : undefined;

  writeFileSync(
    path.join(outDir, 'llms.txt'),
    renderDocsIndex(packageJson, pages, { registryNames })
  );

  if (skillDestDir) {
    rmSync(skillDestDir, { force: true, recursive: true });
    mkdirSync(path.dirname(skillDestDir), { recursive: true });
    cpSync(path.join(root, target.bundledSkill.sourceDir), skillDestDir, {
      recursive: true,
    });
  }

  writePackageDocsCache(cacheEntryDir, outDir, skillDestDir);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  if (process.env.PLATE_SKIP_PACKAGE_DOCS === '1') {
    process.exit(0);
  }
  writePackageDocs(process.argv[2] ?? 'platejs');
}
