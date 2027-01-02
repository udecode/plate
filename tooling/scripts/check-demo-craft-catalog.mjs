import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  BLOCKS_CATALOG_FILE,
  collectEnDocFiles,
  EXAMPLES_DIR,
  parseAppPreviewManifestNames,
  parseRegisteredNamesByExampleStem,
  parseRegistryArrayNames,
  readBlocksCatalogEntries,
  readBlocksCatalogSources,
  readOptional,
  readProSliceDemoSlugs,
  REGISTRY_EXAMPLES_FILE,
  REPO_ROOT,
} from './check-demo-craft-catalog-parsers.mjs';
import { hasPrivateHalf } from './private-files.mjs';

export {
  BLOCKS_CATALOG_FILE,
  EXAMPLES_DIR,
  readBlocksCatalogSources,
  REGISTRY_EXAMPLES_FILE,
  REPO_ROOT,
};

const CONTENT_DOCS_DIR = 'content/docs';
const PREVIEWS_MANIFEST_FILE = 'apps/www/src/previews/manifest.ts';
const REGISTRY_BLOCKS_FILE = 'apps/www/src/registry/registry-blocks.ts';

export const scanBlockInstallability = (root = REPO_ROOT) => {
  const findings = [];

  const registrySource = readOptional(root, REGISTRY_EXAMPLES_FILE);
  const publishedNames = new Set([
    ...parseRegistryArrayNames(
      registrySource,
      /export\s+const\s+examples\b[^=]*=(?=\s*\[)/u,
      { skipUnpublished: true }
    ),
    ...parseRegistryArrayNames(
      readOptional(root, REGISTRY_BLOCKS_FILE),
      /export\s+const\s+registryBlocks\b[^=]*=(?=\s*\[)/u
    ),
  ]);
  const unpublishedExampleNames = parseRegistryArrayNames(
    registrySource,
    /export\s+const\s+demoExamples\b[^=]*=(?=\s*\(?\s*\[)/u
  );
  const manifestSource = readOptional(root, PREVIEWS_MANIFEST_FILE);
  const manifestNames = manifestSource
    ? parseAppPreviewManifestNames(manifestSource)
    : new Set();

  const seen = new Set();
  for (const { file, isConceptDemo, line, slug } of readBlocksCatalogEntries(
    root
  )) {
    if (seen.has(slug)) continue;
    seen.add(slug);
    const invalid = isConceptDemo
      ? !manifestNames.has(slug) && !unpublishedExampleNames.has(slug)
      : manifestNames.has(slug) || !publishedNames.has(slug);
    if (invalid) {
      findings.push({
        file,
        identity: `block-not-installable:${slug}`,
        line,
        rule: 'demo-blocks-not-installable',
      });
    }
  }

  return findings;
};

export const scanSliceDuplicates = (root = REPO_ROOT) => {
  const findings = [];

  for (const { file, source } of readBlocksCatalogSources(root)) {
    const lines = source.split(/\r?\n/u);
    for (let index = 0; index < lines.length; index += 1) {
      const trimmed = lines[index].trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;
      if (/\bSLICE_COMPANION_SLUGS\b/u.test(lines[index])) {
        findings.push({
          file,
          identity: 'forbidden:SLICE_COMPANION_SLUGS',
          line: index + 1,
          rule: 'demo-slice-duplicate',
        });
      }
    }
  }

  const proSlicesBySlug = readProSliceDemoSlugs(root);

  const entriesBySlice = new Map();
  for (const entry of readBlocksCatalogEntries(root)) {
    const sliceNames = entry.sliceName
      ? [entry.sliceName]
      : entry.fromSliceCopy
        ? (proSlicesBySlug.get(entry.slug) ?? [])
        : [];

    for (const sliceName of sliceNames) {
      const list = entriesBySlice.get(sliceName) ?? [];
      list.push(entry);
      entriesBySlice.set(sliceName, list);
    }
  }

  for (const [sliceName, list] of entriesBySlice.entries()) {
    if (list.length > 1) {
      findings.push({
        file: list[1].file,
        identity: `duplicate-slice:${sliceName}`,
        line: list[1].line,
        rule: 'demo-slice-duplicate',
      });
    }
  }

  return findings;
};

export const scanOrphanDemos = (root = REPO_ROOT) => {
  const findings = [];
  const examplesDir = path.join(root, EXAMPLES_DIR);
  if (!existsSync(examplesDir)) return findings;

  const demoFiles = readdirSync(examplesDir)
    .filter((name) => name.endsWith('-demo.tsx'))
    .sort((a, b) => a.localeCompare(b));
  if (demoFiles.length === 0) return findings;

  const referencedNames = new Set();

  const proSlicesBySlug = readProSliceDemoSlugs(root);
  const manifestSource = readOptional(root, PREVIEWS_MANIFEST_FILE);
  const manifestNames = manifestSource
    ? parseAppPreviewManifestNames(manifestSource)
    : new Set();

  for (const entry of readBlocksCatalogEntries(root)) {
    if (entry.fromSliceCopy) {
      if (manifestNames.has(entry.slug)) continue;
      const sliceNames = proSlicesBySlug.get(entry.slug) ?? [];
      if (sliceNames.length === 0) continue;
      if (entry.sliceName && !sliceNames.includes(entry.sliceName)) continue;
    }
    referencedNames.add(entry.slug);
  }

  for (const docFile of collectEnDocFiles(path.join(root, CONTENT_DOCS_DIR))) {
    const docSource = readFileSync(docFile, 'utf-8');
    for (const match of docSource.matchAll(
      /(?:\bname=["']|\/blocks\/|\/demos\/)([a-z0-9-]+)/gu
    )) {
      referencedNames.add(match[1]);
    }
  }

  // Keep intentional Pro-workbench and browser-tested demo routes live.
  const proWorkbenchSrcDir = path.join(root, 'private-apps/pro-workbench/src');
  if (existsSync(proWorkbenchSrcDir)) {
    for (const entry of readdirSync(proWorkbenchSrcDir, {
      withFileTypes: true,
    })) {
      if (!entry.isFile() || !entry.name.endsWith('.ts')) continue;
      const proWorkbenchSource = readFileSync(
        path.join(proWorkbenchSrcDir, entry.name),
        'utf-8'
      );
      for (const match of proWorkbenchSource.matchAll(
        /['"]([a-z0-9-]+-demo)\.tsx['"]/gu
      )) {
        referencedNames.add(match[1]);
      }
    }
  }
  const browserTestsDirs = [
    path.join(root, 'apps/www/tests/browser'),
    path.join(root, 'api/pro/registry/playwright-suite'),
  ];
  const walkSpecs = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walkSpecs(full);
      } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
        const specSource = readFileSync(full, 'utf-8');
        for (const match of specSource.matchAll(
          /\/blocks\/([a-z0-9-]+-demo)\b/gu
        )) {
          referencedNames.add(match[1]);
        }
      }
    }
  };
  for (const dir of browserTestsDirs) {
    if (existsSync(dir)) walkSpecs(dir);
  }

  const registrySource = readOptional(root, REGISTRY_EXAMPLES_FILE);
  const registeredByStem = registrySource
    ? parseRegisteredNamesByExampleStem(registrySource)
    : new Map();

  // Private pro-workbench and browser test suites own several demo references;
  // skip orphan checks on public-only checkouts where .git-private is absent.
  if (!hasPrivateHalf(root)) return findings;

  for (const fileName of demoFiles) {
    const stem = fileName.slice(0, -'.tsx'.length);
    const candidates = [stem, ...(registeredByStem.get(stem) ?? [])];
    if (!candidates.some((name) => referencedNames.has(name))) {
      findings.push({
        file: `${EXAMPLES_DIR}/${fileName}`,
        identity: `orphan-demo:${stem}`,
        line: 1,
        rule: 'demo-orphan',
      });
    }
  }

  return findings;
};
