import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import {
  publicFeatureDependencies,
  publicFeatureReactEntrypoints,
  publicReactOnlyEntrypoints,
} from '../entrypoints/entrypoint-dag.mjs';
import { commonDir } from './check-steps.mjs';
import {
  exportName,
  getBabelParse,
  RESOLVE_EXT_ORDER,
} from './entrypoint-imports-scan.mjs';

const repoRoot = path.resolve(import.meta.dirname, '../..');
const OWNERS_CACHE_VERSION = 1;

const sha1 = (value) => createHash('sha1').update(value).digest('hex');

let selfScriptHash;
const getSelfScriptHash = () => {
  selfScriptHash ??= sha1(fs.readFileSync(fileURLToPath(import.meta.url)));
  return selfScriptHash;
};

const resolveLocalModule = (filename, specifier) => {
  const target = path.resolve(path.dirname(filename), specifier);
  const candidates = [
    target,
    ...RESOLVE_EXT_ORDER.map((ext) => `${target}${ext}`),
    ...RESOLVE_EXT_ORDER.map((ext) => path.join(target, `index${ext}`)),
  ];

  return candidates.find((candidate) =>
    fs.statSync(candidate, { throwIfNoEntry: false })?.isFile()
  );
};

const elementTypeOf = (node) => {
  if (
    node?.type !== 'TSInterfaceDeclaration' ||
    !node.extends?.some(({ expression }) => expression.name === 'ElementNode')
  ) {
    return null;
  }
  return (
    node.body.body.find((member) => member.key?.name === 'type')?.typeAnnotation
      ?.typeAnnotation.literal?.value ?? null
  );
};

const isReactPluginNode = (node) => {
  if (
    node?.init?.type === 'Identifier' &&
    node?.id?.type === 'Identifier' &&
    (node.init.name === `Base${node.id.name}` ||
      node.init.name === node.id.name)
  ) {
    return true;
  }
  let call = node?.init;
  while (
    call?.type === 'CallExpression' &&
    call.callee.type === 'MemberExpression'
  ) {
    call = call.callee.object;
  }
  return (
    call?.type === 'CallExpression' &&
    (call.callee.name === 'withReactExtensions' ||
      call.callee.name === 'definePlugin')
  );
};

const parseFileExportsSummary = (source) => {
  const { program } = getBabelParse()(source, {
    plugins: ['jsx', 'typescript'],
    sourceType: 'module',
  });
  const exportAlls = [];
  const names = [];
  const imports = new Map();

  for (const statement of program.body) {
    if (statement.type !== 'ImportDeclaration') continue;
    for (const specifier of statement.specifiers) {
      if (specifier.type === 'ImportSpecifier') {
        imports.set(specifier.local.name, {
          name: exportName(specifier.imported),
          source: statement.source.value,
        });
      }
    }
  }

  for (const statement of program.body) {
    if (statement.type === 'ExportAllDeclaration') {
      if (statement.source.value.startsWith('.')) {
        exportAlls.push(statement.source.value);
      }
      continue;
    }
    if (statement.type !== 'ExportNamedDeclaration') continue;

    const { declaration } = statement;
    const declarations =
      declaration?.type === 'VariableDeclaration'
        ? declaration.declarations
        : [declaration];
    for (const node of declarations) {
      if (node?.id?.type === 'Identifier') {
        names.push([
          node.id.name,
          {
            elementType: elementTypeOf(node),
            isReactPlugin: isReactPluginNode(node),
          },
        ]);
      }
    }
    for (const specifier of statement.specifiers) {
      const name = exportName(specifier.exported);
      if (!name) continue;
      const local = exportName(specifier.local);
      const binding = statement.source
        ? { name: local, source: statement.source.value }
        : imports.get(local);
      names.push([
        name,
        {
          elementType: null,
          isReactPlugin: false,
          ...(binding ? { name: binding.name, source: binding.source } : {}),
        },
      ]);
    }
  }

  return { exportAlls, names };
};

const loadOwnersCache = (root) => {
  if (process.env.PLATE_FRESH === '1') return null;
  const common = commonDir(root);
  if (!common) return null;
  const filePath = path.join(
    common,
    'plate-imports',
    'entrypoint-owners-v1.json'
  );
  const salt = `${OWNERS_CACHE_VERSION}:${getSelfScriptHash()}`;
  const entries = new Map();
  if (fs.existsSync(filePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      if (
        parsed?.salt === salt &&
        parsed.entries &&
        typeof parsed.entries === 'object'
      ) {
        for (const [k, v] of Object.entries(parsed.entries)) {
          entries.set(k, v);
        }
      }
    } catch {
      // Rebuild corrupt cache cleanly.
    }
  }
  return { dirty: false, entries, filePath, salt };
};

const saveOwnersCache = (cache) => {
  if (!cache?.dirty) return;
  const maxEntries = 2048;
  while (cache.entries.size > maxEntries) {
    cache.entries.delete(cache.entries.keys().next().value);
  }
  const tmpPath = `${cache.filePath}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(cache.filePath), { recursive: true });
    fs.writeFileSync(
      tmpPath,
      JSON.stringify({
        entries: Object.fromEntries(cache.entries),
        salt: cache.salt,
      })
    );
    fs.renameSync(tmpPath, cache.filePath);
  } catch {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // Best-effort cache persistence.
    }
  }
};

const createExportCollector = (diskCache) => {
  const exportCache = new Map();
  const collectExports = (filename, stack = new Set()) => {
    if (exportCache.has(filename)) return exportCache.get(filename);
    if (stack.has(filename)) return new Map();

    const nextStack = new Set(stack).add(filename);
    const source = fs.readFileSync(filename, 'utf-8');
    let summary;
    if (diskCache) {
      const hash = sha1(source);
      summary = diskCache.entries.get(hash);
      if (!summary) {
        summary = parseFileExportsSummary(source);
        diskCache.entries.set(hash, summary);
        diskCache.dirty = true;
      }
    } else {
      summary = parseFileExportsSummary(source);
    }

    const names = new Map();
    for (const specifier of summary.exportAlls) {
      const target = resolveLocalModule(filename, specifier);
      if (!target) {
        throw new Error(`Cannot resolve ${specifier} from ${filename}`);
      }
      for (const [name, binding] of collectExports(target, nextStack)) {
        names.set(name, binding);
      }
    }
    for (const [name, meta] of summary.names) {
      names.set(name, { ...meta, filename });
    }

    exportCache.set(filename, names);
    return names;
  };

  const sharesOwner = (binding, symbol, headlessFile) => {
    if (binding.isReactPlugin) return true;
    const basePlugin = symbol.match(/^(.+Plugin)(?:Options|State)$/)?.[1];
    if (
      basePlugin &&
      collectExports(binding.filename).get(basePlugin)?.isReactPlugin
    ) {
      return true;
    }
    if (binding.elementType) {
      return (
        binding.elementType ===
        collectExports(headlessFile).get(symbol)?.elementType
      );
    }
    if (binding?.name !== symbol || !binding.source?.startsWith('.')) {
      return false;
    }
    const target = resolveLocalModule(binding.filename, binding.source);
    return (
      target === headlessFile ||
      Boolean(target && collectExports(target).get(symbol)?.isReactPlugin)
    );
  };

  return { collectExports, sharesOwner };
};

const addOwner = (owners, symbol, specifier) => {
  const previous = owners.get(symbol);
  if (previous && previous !== specifier) {
    throw new Error(
      `Public symbol ${symbol} is owned by both ${previous} and ${specifier}`
    );
  }
  owners.set(symbol, specifier);
};

export const checkPlatejsEntrypointOwners = (root = repoRoot) => {
  const diskCache = loadOwnersCache(root);
  const { collectExports, sharesOwner } = createExportCollector(diskCache);
  const subpathMap = JSON.parse(
    fs.readFileSync(
      path.join(root, 'packages/platejs/scripts/subpath-source-map.json'),
      'utf-8'
    )
  );
  const resolveSubpath = (exportKey) => {
    const rel = subpathMap[exportKey];
    return rel ? path.join(root, 'packages/platejs/src', rel) : null;
  };

  const headlessOwners = new Map();
  for (const name of Object.keys(publicFeatureDependencies)) {
    const file = resolveSubpath(`./${name}`);
    if (!file) continue;
    for (const symbol of collectExports(file).keys()) {
      addOwner(headlessOwners, symbol, `platejs/${name}`);
    }
  }

  const reactOwners = new Map(headlessOwners);
  for (const name of [
    ...publicFeatureReactEntrypoints,
    ...publicReactOnlyEntrypoints,
  ]) {
    const file = resolveSubpath(`./${name}/react`);
    if (!file) continue;
    for (const [symbol, binding] of collectExports(file)) {
      if (
        headlessOwners.get(symbol) === `platejs/${name}` &&
        sharesOwner(binding, symbol, resolveSubpath(`./${name}`))
      ) {
        continue;
      }
      addOwner(reactOwners, symbol, `platejs/${name}/react`);
    }
  }

  const assertRootDoesNotOwnFeatureSymbols = ({
    filename,
    owners,
    specifier,
  }) => {
    const rootExports = collectExports(filename);
    const duplicates = [...owners]
      .filter(([symbol]) => rootExports.has(symbol))
      .map(([symbol, owner]) => `${symbol} (${owner})`)
      .sort((left, right) => left.localeCompare(right));

    if (duplicates.length > 0) {
      throw new Error(
        `${specifier} duplicates feature-owned exports:\n${duplicates.join('\n')}`
      );
    }
  };

  assertRootDoesNotOwnFeatureSymbols({
    filename: resolveSubpath('.'),
    owners: headlessOwners,
    specifier: 'platejs',
  });
  assertRootDoesNotOwnFeatureSymbols({
    filename: resolveSubpath('./react'),
    owners: reactOwners,
    specifier: 'platejs/react',
  });

  saveOwnersCache(diskCache);
  return { headlessOwners, reactOwners };
};
