import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const OXFMT_CONFIG_PATH = path.join(REPO_ROOT, 'oxfmt.config.ts');

const REGISTRY_CHANGELOG_PUBLIC_PATH = '/registry/changelog';
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts']);
const SPEC_OR_TEST_FILE_PATTERN = /[./](?:spec|test)\.[cm]?[tj]sx?$/;
const SKIPPED_AST_KEYS = new Set(['end', 'extra', 'loc', 'start']);
const DEFINITION_NAME_PATTERN = /\bname:\s*['"]([^'"]+)['"]/gu;
const VARIANT_PATH_PATTERN = /(?:^|\/)bases\/[^/]+\/(.+)$/u;

const require = createRequire(import.meta.url);
let babelParse;
const getBabelParse = () => {
  if (!babelParse) {
    ({ parse: babelParse } = require('@babel/parser'));
  }
  return babelParse;
};

export const resolveBunBin = () => {
  const nativeBun = path.join(REPO_ROOT, 'node_modules/bun/bin/bun.exe');
  if (fs.existsSync(nativeBun)) return nativeBun;
  const localBun = path.join(REPO_ROOT, 'node_modules/.bin/bun');
  return fs.existsSync(localBun) ? localBun : 'bun';
};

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

const extractRegistryItemFilesBabel = (content) => {
  const items = new Map();
  const ast = getBabelParse()(content, {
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
  return items;
};

const isIdentChar = (code) =>
  (code >= 65 && code <= 90) ||
  (code >= 97 && code <= 122) ||
  (code >= 48 && code <= 57) ||
  code === 95 ||
  code === 36;

const skipWhitespaceAndComments = (text, index) => {
  const len = text.length;
  let i = index;
  while (i < len) {
    const ch = text.charCodeAt(i);
    if (ch === 32 || ch === 9 || ch === 10 || ch === 13) {
      i += 1;
      continue;
    }
    if (ch === 47 && text.charCodeAt(i + 1) === 47) {
      i += 2;
      while (i < len && text.charCodeAt(i) !== 10) i += 1;
      continue;
    }
    if (ch === 47 && text.charCodeAt(i + 1) === 42) {
      const end = text.indexOf('*/', i + 2);
      if (end === -1) return len;
      i = end + 2;
      continue;
    }
    break;
  }
  return i;
};

const readStringLiteral = (text, start) => {
  const quote = text.charCodeAt(start);
  if (quote !== 34 && quote !== 39) return null;
  let value = '';
  let i = start + 1;
  const len = text.length;
  while (i < len) {
    const ch = text.charCodeAt(i);
    if (ch === quote) return { end: i + 1, value };
    if (ch === 92) {
      const next = text[i + 1];
      if (next === undefined) return null;
      if (next === 'n') value += '\n';
      else if (next === 'r') value += '\r';
      else if (next === 't') value += '\t';
      else if (next === '\\' || next === "'" || next === '"') value += next;
      else return null;
      i += 2;
      continue;
    }
    value += text[i];
    i += 1;
  }
  return null;
};

const skipNoSubTemplate = (text, start) => {
  let i = start + 1;
  const len = text.length;
  while (i < len) {
    const ch = text.charCodeAt(i);
    if (ch === 96) return i + 1;
    if (ch === 92) {
      i += 2;
      continue;
    }
    if (ch === 36 && text.charCodeAt(i + 1) === 123) return -1;
    i += 1;
  }
  return -1;
};

const findMatchingBracket = (text, openIndex, openChar, closeChar) => {
  let depth = 0;
  let i = openIndex;
  const len = text.length;
  while (i < len) {
    const ch = text.charCodeAt(i);
    if (ch === 47 && text.charCodeAt(i + 1) === 47) {
      i += 2;
      while (i < len && text.charCodeAt(i) !== 10) i += 1;
      continue;
    }
    if (ch === 47 && text.charCodeAt(i + 1) === 42) {
      const end = text.indexOf('*/', i + 2);
      if (end === -1) return -1;
      i = end + 2;
      continue;
    }
    if (ch === 34 || ch === 39) {
      const str = readStringLiteral(text, i);
      if (!str) return -1;
      i = str.end;
      continue;
    }
    if (ch === 96) {
      const next = skipNoSubTemplate(text, i);
      if (next === -1) return -1;
      i = next;
      continue;
    }
    if (ch === openChar) depth += 1;
    else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  return -1;
};

const parseTopLevelObjectProperties = (text, openBrace, closeBrace) => {
  const props = new Map();
  let i = skipWhitespaceAndComments(text, openBrace + 1);
  while (i < closeBrace) {
    const ch = text.charCodeAt(i);
    if (ch === 44) {
      i = skipWhitespaceAndComments(text, i + 1);
      continue;
    }
    if (ch === 46 && text.startsWith('...', i)) {
      // Spread property: skip to next top-level comma or end.
      i = skipToNextCommaOrEnd(text, i + 3, closeBrace);
      if (i === -1) return null;
      continue;
    }
    let key;
    if (ch === 34 || ch === 39) {
      const str = readStringLiteral(text, i);
      if (!str) return null;
      key = str.value;
      i = str.end;
    } else if (isIdentChar(ch)) {
      const start = i;
      while (i < closeBrace && isIdentChar(text.charCodeAt(i))) i += 1;
      key = text.slice(start, i);
    } else {
      return null;
    }
    i = skipWhitespaceAndComments(text, i);
    if (text.charCodeAt(i) !== 58) {
      // Shorthand property or method: skip to next comma.
      i = skipToNextCommaOrEnd(text, i, closeBrace);
      if (i === -1) return null;
      continue;
    }
    const valueStart = skipWhitespaceAndComments(text, i + 1);
    const valueEnd = skipToNextCommaOrEnd(text, valueStart, closeBrace);
    if (valueEnd === -1) return null;
    if (!props.has(key)) {
      props.set(key, { end: valueEnd, start: valueStart });
    }
    i =
      valueEnd < closeBrace && text.charCodeAt(valueEnd) === 44
        ? skipWhitespaceAndComments(text, valueEnd + 1)
        : valueEnd;
  }
  return props;
};

const skipToNextCommaOrEnd = (text, start, limit) => {
  let i = start;
  let braceDepth = 0;
  let bracketDepth = 0;
  let parenDepth = 0;
  while (i < limit) {
    const ch = text.charCodeAt(i);
    if (ch === 47 && text.charCodeAt(i + 1) === 47) {
      i += 2;
      while (i < limit && text.charCodeAt(i) !== 10) i += 1;
      continue;
    }
    if (ch === 47 && text.charCodeAt(i + 1) === 42) {
      const end = text.indexOf('*/', i + 2);
      if (end === -1 || end >= limit) return -1;
      i = end + 2;
      continue;
    }
    if (ch === 34 || ch === 39) {
      const str = readStringLiteral(text, i);
      if (!str || str.end > limit) return -1;
      i = str.end;
      continue;
    }
    if (ch === 96) {
      const next = skipNoSubTemplate(text, i);
      if (next === -1 || next > limit) return -1;
      i = next;
      continue;
    }
    if (ch === 123) braceDepth += 1;
    else if (ch === 125) braceDepth -= 1;
    else if (ch === 91) bracketDepth += 1;
    else if (ch === 93) bracketDepth -= 1;
    else if (ch === 40) parenDepth += 1;
    else if (ch === 41) parenDepth -= 1;
    else if (
      ch === 44 &&
      braceDepth === 0 &&
      bracketDepth === 0 &&
      parenDepth === 0
    ) {
      return i;
    }
    if (braceDepth < 0 || bracketDepth < 0 || parenDepth < 0) return -1;
    i += 1;
  }
  return braceDepth === 0 && bracketDepth === 0 && parenDepth === 0
    ? limit
    : -1;
};

const parseFilesArray = (text, openBracket, closeBracket) => {
  const files = [];
  let i = skipWhitespaceAndComments(text, openBracket + 1);
  while (i < closeBracket) {
    const ch = text.charCodeAt(i);
    if (ch === 44) {
      i = skipWhitespaceAndComments(text, i + 1);
      continue;
    }
    if (ch === 123) {
      const closeObj = findMatchingBracket(text, i, 123, 125);
      if (closeObj === -1 || closeObj >= closeBracket) return null;
      const objProps = parseTopLevelObjectProperties(text, i, closeObj);
      if (!objProps) return null;
      const pathRange = objProps.get('path');
      if (pathRange) {
        const pathStr = readStringLiteral(text, pathRange.start);
        if (!pathStr) return null;
        let targetVal = null;
        const targetRange = objProps.get('target');
        if (targetRange) {
          const targetStr = readStringLiteral(text, targetRange.start);
          if (targetStr) targetVal = targetStr.value;
        }
        files.push({ path: pathStr.value, target: targetVal });
      }
      i = skipWhitespaceAndComments(text, closeObj + 1);
      continue;
    }
    return null;
  }
  return files;
};

export const extractRegistryItemFilesFast = (content) => {
  if (!content.includes('files')) return new Map();
  const items = new Map();
  let i = 0;
  const len = content.length;

  while (i < len) {
    const ch = content.charCodeAt(i);
    if (ch === 47 && content.charCodeAt(i + 1) === 47) {
      i += 2;
      while (i < len && content.charCodeAt(i) !== 10) i += 1;
      continue;
    }
    if (ch === 47 && content.charCodeAt(i + 1) === 42) {
      const end = content.indexOf('*/', i + 2);
      if (end === -1) return null;
      i = end + 2;
      continue;
    }
    if (ch === 34 || ch === 39) {
      const str = readStringLiteral(content, i);
      if (!str) return null;
      i = str.end;
      continue;
    }
    if (ch === 96) {
      const next = skipNoSubTemplate(content, i);
      if (next === -1) return null;
      i = next;
      continue;
    }
    if (ch === 123) {
      const closeBrace = findMatchingBracket(content, i, 123, 125);
      if (closeBrace === -1) return null;
      const filesIdx = content.indexOf('files', i);
      const nameIdx = content.indexOf('name', i);
      if (
        filesIdx !== -1 &&
        filesIdx < closeBrace &&
        nameIdx !== -1 &&
        nameIdx < closeBrace
      ) {
        const props = parseTopLevelObjectProperties(content, i, closeBrace);
        if (!props) return null;
        const nameRange = props.get('name');
        const filesRange = props.get('files');
        if (nameRange && filesRange) {
          const nameStr = readStringLiteral(content, nameRange.start);
          if (nameStr && content.charCodeAt(filesRange.start) === 91) {
            const closeArr = findMatchingBracket(
              content,
              filesRange.start,
              91,
              93
            );
            if (closeArr === -1 || closeArr > filesRange.end) return null;
            const parsedFiles = parseFilesArray(
              content,
              filesRange.start,
              closeArr
            );
            if (!parsedFiles) return null;
            items.set(nameStr.value, parsedFiles);
            i = closeBrace + 1;
            continue;
          }
        }
      }
    }
    i += 1;
  }

  return items;
};

export const extractRegistryItemFiles = (content) => {
  const cached = registryItemFilesCache.get(content);
  if (cached) return cached;

  const items =
    extractRegistryItemFilesFast(content) ??
    extractRegistryItemFilesBabel(content);
  registryItemFilesCache.set(content, items);
  return items;
};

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
      resolveBunBin(),
      [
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
  const expectedByName = new Map();
  for (const output of outputs) {
    const name = path.basename(output.targetPath);
    if (!ignoreNames.has(name)) expectedByName.set(name, output);
  }
  const expectedNames = [...expectedByName.keys()].sort((a, b) =>
    a.localeCompare(b)
  );
  const actualNames = getJsonFileNames(outDir).filter(
    (name) => !ignoreNames.has(name)
  );

  const failures = [];
  const formatCandidates = [];

  for (const name of expectedNames) {
    const output = expectedByName.get(name);
    const actualPath = path.join(outDir, name);

    if (!fs.existsSync(actualPath)) {
      failures.push(`Missing ${relativePath(actualPath)}`);
      continue;
    }

    const actualRaw = fs.readFileSync(actualPath, 'utf-8');
    if (!format) {
      const expectedRaw = `${JSON.stringify(output.entry, null, 2)}\n`;
      if (actualRaw !== expectedRaw) {
        failures.push(`Out of date ${relativePath(actualPath)}`);
      }
      continue;
    }

    let structurallyEqual = false;
    try {
      structurallyEqual =
        JSON.stringify(JSON.parse(actualRaw)) === JSON.stringify(output.entry);
    } catch {
      structurallyEqual = false;
    }

    if (!structurallyEqual) {
      failures.push(`Out of date ${relativePath(actualPath)}`);
      continue;
    }

    formatCandidates.push({ actualPath, actualRaw, name, output });
  }

  if (format && formatCandidates.length > 0) {
    const fmtCheck = spawnSync(
      resolveBunBin(),
      [
        'fmt',
        '--no-script',
        '-c',
        OXFMT_CONFIG_PATH,
        '--check',
        ...formatCandidates.map((item) => item.actualPath),
      ],
      { stdio: 'ignore' }
    );

    if (fmtCheck.status !== 0) {
      // Formatting drift found: format only structurally matching candidates in
      // a temp directory so exact `Out of date <path>` diagnostics stay identical.
      const tempOutDir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'registry-changelog-check-')
      );
      try {
        const tempOutputs = formatCandidates.map((item) => ({
          entry: item.output.entry,
          targetPath: path.join(tempOutDir, item.name),
        }));
        writeRegistryChangelogEvents(tempOutputs, {
          format: true,
          pruneOutDir: tempOutDir,
        });
        for (const item of formatCandidates) {
          const expectedFormatted = fs.readFileSync(
            path.join(tempOutDir, item.name),
            'utf-8'
          );
          if (item.actualRaw !== expectedFormatted) {
            failures.push(`Out of date ${relativePath(item.actualPath)}`);
          }
        }
      } finally {
        fs.rmSync(tempOutDir, { force: true, recursive: true });
      }
    }
  }

  for (const name of actualNames) {
    if (!expectedByName.has(name)) {
      failures.push(`Stale ${relativePath(path.join(outDir, name))}`);
    }
  }

  return failures;
}
