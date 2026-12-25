import fs from 'node:fs';
import path from 'node:path';

import { extractRegistryItemFiles } from './registry-item-files.mjs';
import {
  DEFAULT_OUT_DIR,
  DEFAULT_REGISTRY_ROOT,
  escapeRegExp,
  formatSourceId,
  inferKind,
  inferMigrationNotes,
  relativePath,
  sanitizeFileSegment,
  unique,
} from './ui-changelog-parser.mjs';

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts']);
const SPEC_OR_TEST_FILE_PATTERN = /[./](?:spec|test)\.[cm]?[tj]sx?$/;
const DEFINITION_NAME_PATTERN = /\bname:\s*['"]([^'"]+)['"]/gu;
const VARIANT_PATH_PATTERN = /(?:^|\/)bases\/[^/]+\/(.+)$/u;

const getProviderVariantSuffix = ({ path: filePath, target }) => {
  if (!target) return null;
  const variantPath = filePath
    .replaceAll('\\', '/')
    .match(/^bases\/[^/]+\/(.+)$/)?.[1];

  return variantPath && target.endsWith(`/${variantPath}`) ? variantPath : null;
};

const readVendoredShadcnFiles = (registryRoot) => {
  const provenancePath = path.join(registryRoot, 'styles/provenance.json');

  if (!fs.existsSync(provenancePath)) return new Set();

  return new Set(
    Object.keys(JSON.parse(fs.readFileSync(provenancePath, 'utf-8')).files).map(
      (filePath) => path.join(registryRoot, filePath)
    )
  );
};

const registryHintIndexCache = new WeakMap();

const getRegistryHintIndex = (
  registryDefinitions,
  registryFiles,
  registryRoot
) => {
  let byFiles = registryHintIndexCache.get(registryDefinitions);
  if (!byFiles) {
    byFiles = new WeakMap();
    registryHintIndexCache.set(registryDefinitions, byFiles);
  }
  let byRoot = byFiles.get(registryFiles);
  if (!byRoot) {
    byRoot = new Map();
    byFiles.set(registryFiles, byRoot);
  }
  const existing = byRoot.get(registryRoot);
  if (existing) return existing;

  const registryFileSet = new Set(registryFiles);
  const filesByStem = new Map();
  const filesByVariantSuffix = new Map();
  for (const filePath of registryFiles) {
    const ext = path.extname(filePath);
    if (SOURCE_EXTENSIONS.has(ext)) {
      const stem = path.basename(filePath, ext);
      let list = filesByStem.get(stem);
      if (!list) {
        list = [];
        filesByStem.set(stem, list);
      }
      list.push(filePath);
    }
    const normalized = filePath.replaceAll('\\', '/');
    const variantMatch = VARIANT_PATH_PATTERN.exec(normalized);
    if (variantMatch) {
      const suffix = variantMatch[1];
      let list = filesByVariantSuffix.get(suffix);
      if (!list) {
        list = [];
        filesByVariantSuffix.set(suffix, list);
      }
      list.push(filePath);
    }
  }

  const explicitByItem = new Map();
  const filelessItems = new Set();
  const definitionFilesByName = new Map();

  for (const { content, path: defPath } of registryDefinitions) {
    const itemFiles = extractRegistryItemFiles(content);
    for (const [name, files] of itemFiles) {
      if (files.length === 0) {
        filelessItems.add(name);
      } else {
        let list = explicitByItem.get(name);
        if (!list) {
          list = [];
          explicitByItem.set(name, list);
        }
        list.push(...files);
      }
    }

    const relDefPath = relativePath(defPath);
    const seenInFile = new Set();
    for (const match of content.matchAll(DEFINITION_NAME_PATTERN)) {
      const name = match[1];
      if (seenInFile.has(name)) continue;
      seenInFile.add(name);
      let list = definitionFilesByName.get(name);
      if (!list) {
        list = [];
        definitionFilesByName.set(name, list);
      }
      list.push(relDefPath);
    }
  }
  for (const list of definitionFilesByName.values()) list.sort();

  const index = {
    definitionFilesByName,
    explicitByItem,
    filelessItems,
    filesByStem,
    filesByVariantSuffix,
    registryFileSet,
  };
  byRoot.set(registryRoot, index);
  return index;
};

export function inferRegistryHints(
  itemName,
  {
    registryDefinitions = [],
    registryFiles = [],
    registryRoot = DEFAULT_REGISTRY_ROOT,
    vendoredShadcnFiles = readVendoredShadcnFiles(registryRoot),
  } = {}
) {
  const index = getRegistryHintIndex(
    registryDefinitions,
    registryFiles,
    registryRoot
  );
  const explicitItemFiles = index.explicitByItem.get(itemName) ?? [];
  const fileless = index.filelessItems.has(itemName);
  const explicitFiles = [];
  const providerVariantFiles = [];

  for (const itemFile of explicitItemFiles) {
    const joined = path.join(registryRoot, itemFile.path);
    if (index.registryFileSet.has(joined)) explicitFiles.push(joined);
    const suffix = getProviderVariantSuffix(itemFile);
    if (suffix) {
      const matched = index.filesByVariantSuffix.get(suffix);
      if (matched) providerVariantFiles.push(...matched);
    }
  }

  const exactFiles = index.filesByStem.get(itemName) ?? [];
  const files = unique([
    ...exactFiles,
    ...explicitFiles,
    ...providerVariantFiles,
  ])
    .filter((filePath) => SOURCE_EXTENSIONS.has(path.extname(filePath)))
    .filter((filePath) => !SPEC_OR_TEST_FILE_PATTERN.test(filePath))
    .filter((filePath) => !vendoredShadcnFiles.has(filePath))
    .map((filePath) => relativePath(filePath))
    .sort();

  let definitionFiles = index.definitionFilesByName.get(itemName);
  if (!definitionFiles) {
    // Fallback for non-identifier item names containing quotes or regex chars.
    const namePattern = new RegExp(
      `name:\\s*['"]${escapeRegExp(itemName)}['"]`
    );
    definitionFiles = registryDefinitions
      .filter(({ content }) => namePattern.test(content))
      .map(({ path: filePath }) => relativePath(filePath))
      .sort();
  }

  return { definitionFiles, fileless, files };
}

const buildRegistryChangelogTargets = (
  rows,
  {
    getVendoredShadcnFiles,
    registryDefinitions = [],
    registryFiles = [],
    registryRoot = DEFAULT_REGISTRY_ROOT,
  } = {}
) =>
  unique(rows.flatMap((row) => row.items)).map((name) => {
    const registryHints = inferRegistryHints(name, {
      registryDefinitions,
      registryFiles,
      registryRoot,
      vendoredShadcnFiles: getVendoredShadcnFiles
        ? getVendoredShadcnFiles()
        : undefined,
    });
    const diagnostics =
      registryHints.files.length === 0 && !registryHints.fileless
        ? [
            {
              severity: 'warning',
              code: 'registry-file-missing',
              message: `No exact registry source file found for ${name}.`,
            },
          ]
        : [];

    return {
      name,
      files: registryHints.files,
      definitionFiles: registryHints.definitionFiles,
      diagnostics,
    };
  });

const buildRegistryChangelogEntry = (row) => ({
  id: row.sourceId ?? formatSourceId(row),
  kind: row.kind ?? inferKind(row),
  summary: row.summary,
  details: row.details,
  migrationNotes: row.migrationNotes ?? inferMigrationNotes(row),
  targets: row.items,
  source: {
    line: row.line,
    row: row.row,
    legacyRelease: {
      date: row.release.date,
      entry: row.release.entry,
      section: row.release.section,
    },
  },
});

export function buildRegistryChangelogEntryFileEvents(
  sources,
  {
    outDir = DEFAULT_OUT_DIR,
    registryDefinitions = [],
    registryFiles = [],
    registryRoot = DEFAULT_REGISTRY_ROOT,
  } = {}
) {
  let vendoredShadcnFiles;
  const getVendoredShadcnFiles = () =>
    (vendoredShadcnFiles ??= readVendoredShadcnFiles(registryRoot));

  return sources.map((source) => {
    const entries = source.rows.map(buildRegistryChangelogEntry);
    const kinds = unique(entries.map((entry) => entry.kind));
    const event = {
      schemaVersion: 1,
      id: source.id,
      status: source.status,
      source: {
        kind: 'entry-mdx',
        path: source.sourcePath,
      },
      change: source.change,
      release: source.release,
      kind: source.kind ?? (kinds.length === 1 ? kinds[0] : 'mixed'),
      summary:
        source.summary ??
        source.change.pullRequest?.title ??
        entries[0]?.summary ??
        source.id,
      targets: buildRegistryChangelogTargets(source.rows, {
        getVendoredShadcnFiles,
        registryDefinitions,
        registryFiles,
        registryRoot,
      }),
      entries,
      diagnostics: source.diagnostics,
    };

    return {
      entry: event,
      targetPath: path.join(outDir, `${sanitizeFileSegment(event.id)}.json`),
    };
  });
}
