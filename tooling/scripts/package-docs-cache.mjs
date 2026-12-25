import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import path from 'node:path';

import {
  API_REFERENCE_MANIFEST,
  COMPONENT_PROPS_MANIFEST,
  DOCS_SOURCE,
  REGISTRY_METADATA,
} from './package-docs-render.mjs';

const PACKAGE_DOCS_CACHE_VERSION = 'v1';

const DOCS_RENDERER_FILES = [
  'tooling/scripts/build-package-docs.mjs',
  'tooling/scripts/package-docs-cache.mjs',
  'tooling/scripts/package-docs-render.mjs',
  'tooling/scripts/docs-sources.mjs',
  'apps/www/src/lib/docs-index-annotations.ts',
  'apps/www/src/lib/docs-markdown.ts',
  'apps/www/src/lib/docs-markdown-tokens.ts',
  'apps/www/src/lib/docs-reference-markdown.ts',
  'apps/www/src/lib/docs-reference-types.ts',
  'apps/www/src/previews/manifest.ts',
];

const DOCS_MANIFEST_FILES = [
  API_REFERENCE_MANIFEST,
  COMPONENT_PROPS_MANIFEST,
  'apps/www/src/generated/spec-evidence-manifest.json',
  REGISTRY_METADATA,
  'apps/www/public/r/registry.json',
];

let darwinClonefileLoader = null;

function getDarwinClonefile() {
  if (process.platform !== 'darwin' || !globalThis.Bun) {
    return null;
  }
  if (darwinClonefileLoader === null) {
    try {
      const ffi = process.getBuiltinModule?.('bun:ffi');
      if (ffi?.dlopen) {
        const lib = ffi.dlopen('/usr/lib/libSystem.B.dylib', {
          clonefile: {
            args: ['cstring', 'cstring', 'int'],
            returns: 'int',
          },
        });
        darwinClonefileLoader = lib.symbols.clonefile;
      } else {
        darwinClonefileLoader = false;
      }
    } catch {
      darwinClonefileLoader = false;
    }
  }
  return darwinClonefileLoader || null;
}

export function cloneDirFast(src, dest) {
  if (existsSync(dest)) {
    rmSync(dest, { force: true, recursive: true });
  }
  mkdirSync(path.dirname(dest), { recursive: true });
  const clonefile = getDarwinClonefile();
  if (clonefile) {
    const status = clonefile(
      Buffer.from(`${src}\0`),
      Buffer.from(`${dest}\0`),
      0
    );
    if (status === 0) return;
  }
  if (process.platform === 'darwin') {
    const res = spawnSync('/bin/cp', ['-cR', src, dest], { stdio: 'ignore' });
    if (res.status === 0) return;
    rmSync(dest, { force: true, recursive: true });
  }
  cpSync(src, dest, { recursive: true });
}

function hashFileStat(hash, label, filePath) {
  if (!existsSync(filePath)) {
    hash.update(`${label}\0missing\n`);
    return false;
  }
  const st = statSync(filePath);
  hash.update(`${label}\0${st.size}\0${st.mtimeMs}\n`);
  return true;
}

function collectDocsMetaFiles(root) {
  const results = [];
  const baseDir = path.join(root, DOCS_SOURCE);
  const walk = (dir, prefix = DOCS_SOURCE) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const rel = `${prefix}/${entry.name}`;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile() && entry.name === 'meta.json') {
        results.push(rel);
      }
    }
  };
  if (existsSync(baseDir)) walk(baseDir);
  return results.sort((a, b) => a.localeCompare(b));
}

export function computePackageDocsCacheKey({
  docPages,
  listSkillFiles,
  packageJson,
  root,
  target,
  targetName,
}) {
  const hash = createHash('sha256');
  hash.update(`${PACKAGE_DOCS_CACHE_VERSION}\0${targetName}\n`);
  hash.update(
    `${JSON.stringify({
      exports: packageJson.exports ?? null,
      name: packageJson.name,
      version: packageJson.version,
    })}\n`
  );

  for (const rel of DOCS_MANIFEST_FILES) {
    if (!hashFileStat(hash, rel, path.join(root, rel))) return null;
  }
  for (const rel of DOCS_RENDERER_FILES) {
    hashFileStat(hash, rel, path.join(root, rel));
  }

  const publishedDir = path.join(root, 'apps/www/public/r');
  if (existsSync(publishedDir)) {
    const publishedEntries = readdirSync(publishedDir).sort((a, b) =>
      a.localeCompare(b)
    );
    hash.update(`public-r\0${publishedEntries.join(',')}\n`);
  }

  for (const metaRel of collectDocsMetaFiles(root)) {
    hashFileStat(hash, metaRel, path.join(root, metaRel));
  }

  const sortedPages = [...docPages].sort((a, b) =>
    a.file.localeCompare(b.file)
  );
  for (const { file, route } of sortedPages) {
    hashFileStat(hash, `${file}\0${route}`, path.join(root, file));
  }

  if (target.bundledSkill) {
    for (const rel of listSkillFiles(root)) {
      hashFileStat(
        hash,
        `skill:${rel}`,
        path.join(root, target.bundledSkill.sourceDir, rel)
      );
    }
  }

  return hash.digest('hex').slice(0, 24);
}

export function tryRestorePackageDocsCache(
  cacheEntryDir,
  outDir,
  skillDestDir
) {
  if (
    !cacheEntryDir ||
    !existsSync(path.join(cacheEntryDir, 'docs/llms.txt')) ||
    (skillDestDir && !existsSync(path.join(cacheEntryDir, 'skill/SKILL.md')))
  ) {
    return false;
  }
  cloneDirFast(path.join(cacheEntryDir, 'docs'), outDir);
  if (skillDestDir) {
    cloneDirFast(path.join(cacheEntryDir, 'skill'), skillDestDir);
  }
  return true;
}

export function writePackageDocsCache(cacheEntryDir, outDir, skillDestDir) {
  if (!cacheEntryDir) return;
  const tmpDir = `${cacheEntryDir}.tmp.${process.pid}.${Date.now()}`;
  try {
    mkdirSync(tmpDir, { recursive: true });
    cloneDirFast(outDir, path.join(tmpDir, 'docs'));
    if (skillDestDir) {
      cloneDirFast(skillDestDir, path.join(tmpDir, 'skill'));
    }
    renameSync(tmpDir, cacheEntryDir);
  } catch {
    // Another process may have populated the same content-addressed entry.
  } finally {
    rmSync(tmpDir, { force: true, recursive: true });
  }
}
