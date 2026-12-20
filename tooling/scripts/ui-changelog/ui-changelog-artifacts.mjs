import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parse } from '@babel/parser';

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

const OXFMT_CONFIG_PATH = fileURLToPath(
  new URL('../../../oxfmt.config.ts', import.meta.url)
);

const REGISTRY_CHANGELOG_PUBLIC_PATH = '/registry/changelog';
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts']);
const SPEC_OR_TEST_FILE_PATTERN = /[./](?:spec|test)\.[cm]?[tj]sx?$/;
const SKIPPED_AST_KEYS = new Set(['end', 'extra', 'loc', 'start']);

export const AGGREGATE_ARTIFACT_NAMES = new Set([
  'components.json',
  'index.json',
]);

const registryItemFilesCache = new Map();

const getObjectProperty = (node, name) =>
  node.properties.find(
    (property) =>
      property.type === 'ObjectProperty' &&
      !property.computed &&
      ((property.key.type === 'Identifier' && property.key.name === name) ||
        (property.key.type === 'StringLiteral' && property.key.value === name))
  );

const extractRegistryItemFiles = (content) => {
  const cached = registryItemFilesCache.get(content);

  if (cached) return cached;

  const items = new Map();
  const ast = parse(content, {
    plugins: ['typescript', 'jsx'],
    sourceType: 'module',
  });
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'ObjectExpression') {
      const nameProperty = getObjectProperty(node, 'name');
      const filesProperty = getObjectProperty(node, 'files');

      if (
        nameProperty?.value.type === 'StringLiteral' &&
        filesProperty?.value.type === 'ArrayExpression'
      ) {
        const files = filesProperty.value.elements.flatMap((element) => {
          if (element?.type !== 'ObjectExpression') return [];
          const pathProperty = getObjectProperty(element, 'path');
          const targetProperty = getObjectProperty(element, 'target');

          return pathProperty?.value.type === 'StringLiteral'
            ? [
                {
                  path: pathProperty.value.value,
                  target:
                    targetProperty?.value.type === 'StringLiteral'
                      ? targetProperty.value.value
                      : null,
                },
              ]
            : [];
        });

        items.set(nameProperty.value.value, files);
      }
    }
    for (const [key, value] of Object.entries(node)) {
      if (SKIPPED_AST_KEYS.has(key)) continue;
      if (Array.isArray(value)) value.forEach(visit);
      else visit(value);
    }
  };

  visit(ast.program);
  registryItemFilesCache.set(content, items);

  return items;
};

const getProviderVariantPattern = ({ path: filePath, target }) => {
  if (!target) return null;
  const variantPath = filePath
    .replaceAll('\\', '/')
    .match(/^bases\/[^/]+\/(.+)$/)?.[1];

  return variantPath && target.endsWith(`/${variantPath}`)
    ? new RegExp(`(?:^|/)bases/[^/]+/${escapeRegExp(variantPath)}$`)
    : null;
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

export function inferRegistryHints(
  itemName,
  {
    registryDefinitions = [],
    registryFiles = [],
    registryRoot = DEFAULT_REGISTRY_ROOT,
    vendoredShadcnFiles = readVendoredShadcnFiles(registryRoot),
  } = {}
) {
  const escapedName = escapeRegExp(itemName);
  const exactFilePattern = new RegExp(
    `(?:^|/)${escapedName}\\.(?:ts|tsx|mts)$`
  );
  const namePattern = new RegExp(`name:\\s*['"]${escapedName}['"]`);
  const explicitItemFiles = [];
  let fileless = false;

  for (const { content } of registryDefinitions) {
    const itemFiles = extractRegistryItemFiles(content);

    if (!itemFiles.has(itemName)) continue;
    const files = itemFiles.get(itemName) ?? [];

    if (files.length === 0) fileless = true;
    else explicitItemFiles.push(...files);
  }

  const registryFileSet = new Set(registryFiles);
  const explicitFiles = explicitItemFiles
    .map(({ path: filePath }) => path.join(registryRoot, filePath))
    .filter((filePath) => registryFileSet.has(filePath));
  const providerVariantPatterns = explicitItemFiles
    .map(getProviderVariantPattern)
    .filter(Boolean);
  const providerVariantFiles =
    providerVariantPatterns.length > 0
      ? registryFiles.filter((filePath) =>
          providerVariantPatterns.some((pattern) =>
            pattern.test(filePath.replaceAll('\\', '/'))
          )
        )
      : [];
  const files = unique([
    ...registryFiles.filter((filePath) => exactFilePattern.test(filePath)),
    ...explicitFiles,
    ...providerVariantFiles,
  ])
    .filter((filePath) => SOURCE_EXTENSIONS.has(path.extname(filePath)))
    .filter((filePath) => !SPEC_OR_TEST_FILE_PATTERN.test(filePath))
    .filter((filePath) => !vendoredShadcnFiles.has(filePath))
    .map((filePath) => relativePath(filePath))
    .sort();
  const definitionFiles = registryDefinitions
    .filter(({ content }) => namePattern.test(content))
    .map(({ path: filePath }) => relativePath(filePath))
    .sort();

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

const getJsonFileNames = (outDir) =>
  fs.existsSync(outDir)
    ? fs
        .readdirSync(outDir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
        .map((entry) => entry.name)
        .sort()
    : [];

const buildRegistryChangelogIndexes = (outputs) => {
  const sortedOutputs = [...outputs].sort((a, b) =>
    b.entry.change.date.localeCompare(a.entry.change.date)
  );
  const index = {
    schemaVersion: 1,
    events: sortedOutputs.map(({ entry }) => ({
      id: entry.id,
      href: `${REGISTRY_CHANGELOG_PUBLIC_PATH}/${entry.id}.json`,
      status: entry.status,
      kind: entry.kind,
      summary: entry.summary,
      change: entry.change,
      release: entry.release,
      targets: entry.targets.map((target) => target.name),
      entries: entry.entries.length,
      diagnostics: entry.diagnostics.map(({ code, severity }) => ({
        code,
        severity,
      })),
    })),
  };
  const components = {
    schemaVersion: 1,
    components: {},
  };

  for (const { entry } of sortedOutputs) {
    for (const target of entry.targets) {
      components.components[target.name] ??= [];
      components.components[target.name].push(entry.id);
    }
  }

  return { components, index };
};

export function writeRegistryChangelogAggregates(outputs, outDir) {
  const { components, index } = buildRegistryChangelogIndexes(outputs);
  const aggregateOutputs = [
    { entry: index, targetPath: path.join(outDir, 'index.json') },
    { entry: components, targetPath: path.join(outDir, 'components.json') },
  ];
  const writtenPaths = [];

  fs.mkdirSync(outDir, { recursive: true });
  for (const output of aggregateOutputs) {
    const serialized = `${JSON.stringify(output.entry, null, 2)}\n`;
    const existing = fs.existsSync(output.targetPath)
      ? fs.readFileSync(output.targetPath, 'utf-8')
      : null;

    if (existing !== serialized) {
      fs.writeFileSync(output.targetPath, serialized);
      writtenPaths.push(output.targetPath);
    }
  }

  return writtenPaths;
}

export function materializeRegistryChangelogAggregatesFromDir(
  outDir = DEFAULT_OUT_DIR
) {
  const outputs = getJsonFileNames(outDir)
    .filter((name) => !AGGREGATE_ARTIFACT_NAMES.has(name))
    .map((name) => {
      const targetPath = path.join(outDir, name);

      return {
        entry: JSON.parse(fs.readFileSync(targetPath, 'utf-8')),
        targetPath,
      };
    });

  return {
    eventCount: outputs.length,
    writtenPaths: writeRegistryChangelogAggregates(outputs, outDir),
  };
}

const pruneStaleRegistryChangelogEvents = (
  outputs,
  outDir,
  { ignoreNames = new Set() } = {}
) => {
  if (!outDir || !fs.existsSync(outDir)) return [];

  const expectedPaths = new Set(
    outputs.map((output) => path.resolve(output.targetPath))
  );
  const removedPaths = [];

  for (const entry of fs.readdirSync(outDir, { withFileTypes: true })) {
    if (
      !entry.isFile() ||
      !entry.name.endsWith('.json') ||
      ignoreNames.has(entry.name)
    ) {
      continue;
    }
    const filePath = path.resolve(outDir, entry.name);

    if (expectedPaths.has(filePath)) continue;
    fs.unlinkSync(filePath);
    removedPaths.push(filePath);
  }

  return removedPaths;
};

export function writeRegistryChangelogEvents(
  outputs,
  { format = false, ignoreNames = new Set(), pruneOutDir = null } = {}
) {
  const removedPaths = pruneStaleRegistryChangelogEvents(outputs, pruneOutDir, {
    ignoreNames,
  });

  for (const output of outputs) {
    fs.mkdirSync(path.dirname(output.targetPath), { recursive: true });
    fs.writeFileSync(
      output.targetPath,
      `${JSON.stringify(output.entry, null, 2)}\n`
    );
  }

  if (format && outputs.length > 0) {
    execFileSync(
      'pnpm',
      [
        'exec',
        'bun',
        'fmt',
        '--no-script',
        '-c',
        OXFMT_CONFIG_PATH,
        '--write',
        ...outputs.map((output) => output.targetPath),
      ],
      { stdio: 'ignore' }
    );
  }

  return { removedPaths };
}

export function checkRegistryChangelogArtifacts(
  outputs,
  outDir,
  { format = true, ignoreNames = new Set() } = {}
) {
  const tempOutDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'registry-changelog-check-')
  );

  try {
    const expectedOutputs = outputs.map((output) => ({
      ...output,
      targetPath: path.join(tempOutDir, path.basename(output.targetPath)),
    }));
    const failures = [];

    writeRegistryChangelogEvents(expectedOutputs, {
      format,
      pruneOutDir: tempOutDir,
    });

    const expectedNames = getJsonFileNames(tempOutDir).filter(
      (name) => !ignoreNames.has(name)
    );
    const expectedNameSet = new Set(expectedNames);
    const actualNames = getJsonFileNames(outDir).filter(
      (name) => !ignoreNames.has(name)
    );

    for (const name of expectedNames) {
      const actualPath = path.join(outDir, name);
      const expectedPath = path.join(tempOutDir, name);

      if (!fs.existsSync(actualPath)) {
        failures.push(`Missing ${relativePath(actualPath)}`);
        continue;
      }
      if (
        fs.readFileSync(actualPath, 'utf-8') !==
        fs.readFileSync(expectedPath, 'utf-8')
      ) {
        failures.push(`Out of date ${relativePath(actualPath)}`);
      }
    }

    for (const name of actualNames) {
      if (!expectedNameSet.has(name)) {
        failures.push(`Stale ${relativePath(path.join(outDir, name))}`);
      }
    }

    return failures;
  } finally {
    fs.rmSync(tempOutDir, { force: true, recursive: true });
  }
}
