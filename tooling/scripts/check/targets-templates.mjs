import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { entrypointDags } from '../../entrypoints/entrypoint-dag.mjs';
import { classifyPackageFile } from '../../entrypoints/entrypoint-turbo.mjs';
import { MATERIALIZED_PRIVATE_APP_RE } from '../private-files.mjs';
import { PROSE, root, TEST } from './affected.mjs';

const PRIVATE_TEMPLATE_NAMES = ['space', 'paper', 'agent'];
const BASE_CONSUMER_ENTRYPOINTS = new Set([
  'core',
  'dom',
  'internal',
  'react',
  'react-core',
  'root',
  'static',
]);
const TEMPLATE_SKIP_DIRS = new Set([
  '.expo',
  '.git',
  '.next',
  '.open-next',
  '.wrangler',
  'coverage',
  'dist',
  'node_modules',
  'tmp',
]);
const TEMPLATE_CODE_RE = /\.[cm]?[jt]sx?$/u;
const TEMPLATE_PACKAGE_IMPORT_RE =
  /(?:\bfrom\s+|\bimport\s*\(\s*)['"]((?:platejs|plitejs)(?:\/[^'"]+)?)['"]/gu;

const readPrivateTemplateManifest = (name) => {
  const manifestPath = join(
    root,
    'private-apps',
    name,
    'tooling',
    'sync-manifest.json'
  );
  if (!existsSync(manifestPath)) return null;
  return JSON.parse(readFileSync(manifestPath, 'utf-8'));
};

const manifestExternalSyncPrefixes = (manifest) => {
  if (!manifest) return [];
  const prefixes = [];
  for (const mod of manifest.businessModules ?? []) {
    prefixes.push(`business/src/registry/${mod}/`);
  }
  if (manifest.edgeGuard) {
    prefixes.push('private-apps/shared/edge-guard/');
  }
  for (const slice of manifest.proSlices ?? []) {
    const sliceName = typeof slice === 'string' ? slice : slice.name;
    prefixes.push(`api/pro/registry/${sliceName}/`);
  }
  return [...new Set(prefixes)];
};

const walkTemplateFiles = (dir, out = []) => {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (TEMPLATE_SKIP_DIRS.has(entry.name)) continue;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkTemplateFiles(abs, out);
    } else if (entry.isFile() && TEMPLATE_CODE_RE.test(entry.name)) {
      out.push(abs);
    }
  }
  return out;
};

const expandConsumerSubpaths = (rawSpecifiers) => {
  const plateEps = entrypointDags.platejs.entrypoints;
  const pliteEps = entrypointDags.plitejs.entrypoints;
  const subpaths = new Set();
  const plateQueue = [];
  const pliteQueue = [];

  const enqueuePlate = (ep) => {
    if (!ep || BASE_CONSUMER_ENTRYPOINTS.has(ep)) return;
    const key = `platejs:${ep}`;
    if (subpaths.has(key)) return;
    subpaths.add(key);
    plateQueue.push(ep);
  };
  const enqueuePlite = (ep) => {
    if (!ep || BASE_CONSUMER_ENTRYPOINTS.has(ep)) return;
    const key = `plitejs:${ep}`;
    if (subpaths.has(key)) return;
    subpaths.add(key);
    pliteQueue.push(ep);
  };

  for (const spec of rawSpecifiers) {
    if (spec.startsWith('platejs/')) {
      enqueuePlate(spec.slice('platejs/'.length));
    } else if (spec.startsWith('plitejs/')) {
      enqueuePlite(spec.slice('plitejs/'.length));
    }
  }

  while (plateQueue.length > 0) {
    const ep = plateQueue.pop();
    const meta = plateEps[ep];
    if (!meta) continue;
    for (const dep of meta.dependencies ?? []) enqueuePlate(dep);
    for (const ext of meta.externalDependencies ?? []) {
      if (ext.startsWith('plitejs/')) {
        enqueuePlite(ext.slice('plitejs/'.length));
      }
    }
  }
  while (pliteQueue.length > 0) {
    const ep = pliteQueue.pop();
    const meta = pliteEps[ep];
    if (!meta) continue;
    for (const dep of meta.dependencies ?? []) enqueuePlite(dep);
  }
  return subpaths;
};

const TEMPLATE_REEXPORT_STUB_RE = /^export \* from '((?:\.\.\/)+[^']+)';$/u;

const collectFlatTsFiles = (dir, out) => {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (
      !entry.isFile() ||
      !entry.name.endsWith('.ts') ||
      TEST.test(entry.name)
    ) {
      continue;
    }
    const abs = join(dir, entry.name);
    const stubMatch = TEMPLATE_REEXPORT_STUB_RE.exec(
      readFileSync(abs, 'utf-8').trim()
    );
    if (stubMatch) {
      const targetTs = resolve(dir, `${stubMatch[1]}.ts`);
      if (existsSync(targetTs)) {
        out.push(targetTs);
        continue;
      }
    }
    out.push(abs);
  }
};

const collectTemplateExternalSourceFiles = (templateDir, manifest) => {
  const out = [];
  for (const mod of manifest.businessModules ?? []) {
    collectFlatTsFiles(join(root, 'business', 'src', 'registry', mod), out);
  }
  if (manifest.edgeGuard) {
    collectFlatTsFiles(join(root, 'private-apps', 'shared', 'edge-guard'), out);
  }
  for (const slice of manifest.proSlices ?? []) {
    const sliceCfg = typeof slice === 'string' ? { name: slice } : slice;
    if (
      sliceCfg.whenExists &&
      !existsSync(join(templateDir, sliceCfg.whenExists))
    ) {
      continue;
    }
    const sliceDir = join(root, 'api', 'pro', 'registry', sliceCfg.name);
    if (!existsSync(sliceDir)) continue;
    const allowFiles = Array.isArray(sliceCfg.files)
      ? new Set(sliceCfg.files)
      : null;
    const itemManifestPath = join(sliceDir, 'item.json');
    if (existsSync(itemManifestPath)) {
      const itemManifest = JSON.parse(readFileSync(itemManifestPath, 'utf-8'));
      for (const fileEntry of itemManifest.files ?? []) {
        const relFile = fileEntry.path;
        if (!relFile || (allowFiles && !allowFiles.has(relFile))) continue;
        if (
          !TEMPLATE_CODE_RE.test(relFile) ||
          TEST.test(relFile) ||
          relFile.includes('/__tests__/')
        ) {
          continue;
        }
        const abs = join(sliceDir, relFile);
        if (existsSync(abs)) out.push(abs);
      }
      continue;
    }
    for (const file of walkTemplateFiles(sliceDir)) {
      if (TEST.test(file) || file.includes('/__tests__/')) continue;
      if (allowFiles && !allowFiles.has(relative(sliceDir, file))) continue;
      out.push(file);
    }
  }
  return out;
};

let templateConsumerIndexCache;
const getTemplateConsumerIndex = () => {
  if (templateConsumerIndexCache) return templateConsumerIndexCache;
  const index = new Map();
  for (const name of PRIVATE_TEMPLATE_NAMES) {
    const manifest = readPrivateTemplateManifest(name);
    if (!manifest) continue;
    const templateDir = join(root, 'private-apps', name);
    const webRoot = manifest.webDir
      ? join(templateDir, manifest.webDir)
      : templateDir;
    const rawSpecifiers = new Set();
    const addSpecifiersFromFile = (file) => {
      const text = readFileSync(file, 'utf-8');
      for (const match of text.matchAll(TEMPLATE_PACKAGE_IMPORT_RE)) {
        rawSpecifiers.add(match[1]);
      }
    };
    for (const srcRel of manifest.sourceRoots ?? ['src']) {
      for (const file of walkTemplateFiles(join(templateDir, srcRel))) {
        if (TEST.test(file) || file.includes('/__tests__/')) continue;
        const rel = relative(root, file).replaceAll('\\', '/');
        if (MATERIALIZED_PRIVATE_APP_RE.test(rel)) continue;
        addSpecifiersFromFile(file);
      }
    }
    for (const file of collectTemplateExternalSourceFiles(
      templateDir,
      manifest
    )) {
      addSpecifiersFromFile(file);
    }
    const mirroredFiles = new Set();
    for (const uiRel of manifest.uiSync?.paths ?? ['src/registry']) {
      for (const file of walkTemplateFiles(join(templateDir, uiRel))) {
        if (TEST.test(file)) continue;
        mirroredFiles.add(relative(webRoot, file).replaceAll('\\', '/'));
      }
    }
    index.set(name, {
      externalPrefixes: manifestExternalSyncPrefixes(manifest),
      manifest,
      mirroredFiles,
      subpaths: expandConsumerSubpaths(rawSpecifiers),
    });
  }
  templateConsumerIndexCache = index;
  return index;
};

const wwwMirroredCandidates = (file) => {
  const baseMatch = /^apps\/www\/src\/registry\/bases\/[^/]+\/(.+)$/u.exec(
    file
  );
  if (baseMatch) {
    const rest = baseMatch[1];
    if (rest.startsWith('components/')) return [`src/registry/${rest}`];
    if (rest.startsWith('ui/')) {
      const uiRest = rest.slice('ui/'.length);
      return [`src/registry/ui/${uiRest}`, `src/components/ui/${uiRest}`];
    }
    return [];
  }
  if (file.startsWith('apps/www/src/components/ui/')) {
    const uiRest = file.slice('apps/www/src/components/ui/'.length);
    return [`src/registry/ui/${uiRest}`, `src/components/ui/${uiRest}`];
  }
  if (file.startsWith('apps/www/src/registry/')) {
    return [`src/registry/${file.slice('apps/www/src/registry/'.length)}`];
  }
  return [];
};

export const templateSharedPathsFor = (name) => {
  const manifest = readPrivateTemplateManifest(name);
  return [
    'private-apps/shared/template-sync/',
    ...manifestExternalSyncPrefixes(manifest),
  ];
};

export const templateOwnedAffected = (name) => (files) => {
  const prefixes = [
    `private-apps/${name}/`,
    'plate-verify/',
    ...templateSharedPathsFor(name),
  ];
  return files.some((file) =>
    prefixes.some((prefix) => file.startsWith(prefix))
  );
};

export const privateTemplateConsumersAffected = (files) => {
  const index = getTemplateConsumerIndex();
  if (index.size === 0) return [];
  const matched = new Set();
  for (const file of files) {
    if (PROSE.test(file) || TEST.test(file) || file.includes('/__tests__/')) {
      continue;
    }
    if (
      file === 'private-apps/shared/template-sync/check-consumers.mjs' ||
      file === 'private-apps/shared/template-sync/manifests.mjs' ||
      file === 'packages/platejs/package.json' ||
      file === 'packages/plitejs/package.json'
    ) {
      for (const name of index.keys()) matched.add(name);
      continue;
    }
    const manifestMatch =
      /^private-apps\/([^/]+)\/tooling\/sync-manifest\.json$/u.exec(file);
    if (manifestMatch && index.has(manifestMatch[1])) {
      matched.add(manifestMatch[1]);
      continue;
    }
    if (file.startsWith('packages/platejs/src/')) {
      const ep = classifyPackageFile('platejs', join(root, file));
      if (ep && !BASE_CONSUMER_ENTRYPOINTS.has(ep)) {
        const key = `platejs:${ep}`;
        for (const [name, entry] of index) {
          if (entry.subpaths.has(key)) matched.add(name);
        }
      }
      continue;
    }
    if (file.startsWith('packages/plitejs/src/')) {
      const ep = classifyPackageFile('plitejs', join(root, file));
      if (ep && !BASE_CONSUMER_ENTRYPOINTS.has(ep)) {
        const key = `plitejs:${ep}`;
        for (const [name, entry] of index) {
          if (entry.subpaths.has(key)) matched.add(name);
        }
      }
      continue;
    }
    const candidates = wwwMirroredCandidates(file);
    if (candidates.length > 0) {
      for (const [name, entry] of index) {
        if (candidates.some((cand) => entry.mirroredFiles.has(cand))) {
          matched.add(name);
        }
      }
    }
  }
  return PRIVATE_TEMPLATE_NAMES.filter((name) => matched.has(name));
};

const TEMPLATE_SCHEMA_COMPAT_PLITE_CORE_RE =
  /^packages\/plitejs\/src\/core\/(?:schema-compiler\/|schema-|editor-schema|persisted-|document-admission|document-shape|element-id|stored-element-id|reserved-element-id|json-fingerprint|canonical-digest|record-schema|record-policy|plugin|initial-value|root-ownership|value-codec)/u;
const TEMPLATE_SCHEMA_COMPAT_PLATE_PREFIXES = [
  'packages/platejs/src/compiler/',
  'packages/platejs/src/migrations/',
  'packages/platejs/src/internal/plugin/',
  'packages/platejs/src/lib/plugin/',
  'packages/platejs/src/lib/editor/',
  'packages/platejs/src/pagination/',
  'packages/platejs/src/react/editor/',
  'packages/platejs/src/react/plugin/',
];
const TEMPLATE_SCHEMA_COMPAT_PLATE_EXACT = new Set([
  'packages/platejs/package.json',
  'packages/platejs/src/core.tsx',
  'packages/platejs/src/facade.ts',
  'packages/platejs/src/features/board/lib/boardShape.internal.ts',
  'packages/platejs/src/index.tsx',
  'packages/platejs/src/react/core.tsx',
  'packages/platejs/src/react/index.tsx',
  'packages/platejs/src/root.tsx',
  'packages/plitejs/package.json',
]);
const TEMPLATE_SCHEMA_COMPAT_PLATE_FILE_RE =
  /^packages\/platejs\/src\/.*(?:Plugins?\.tsx?$|(?:schema|migration|element|contract)[^/]*\.tsx?$)/iu;

export const templateSchemaCompatAffected = (files) =>
  files.some((file) => {
    if (PROSE.test(file)) return false;
    if (
      file.startsWith('private-apps/space/') ||
      file.startsWith('private-apps/paper/')
    ) {
      return !TEST.test(file) || /(?:migration|schema)/iu.test(file);
    }
    if (TEST.test(file) || file.includes('/__tests__/')) return false;
    if (TEMPLATE_SCHEMA_COMPAT_PLATE_EXACT.has(file)) return true;
    if (TEMPLATE_SCHEMA_COMPAT_PLITE_CORE_RE.test(file)) return true;
    if (
      TEMPLATE_SCHEMA_COMPAT_PLATE_PREFIXES.some((prefix) =>
        file.startsWith(prefix)
      )
    ) {
      return true;
    }
    return TEMPLATE_SCHEMA_COMPAT_PLATE_FILE_RE.test(file);
  });
