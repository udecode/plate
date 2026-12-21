#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { parse } from '@babel/parser';

import {
  publicFeatureDependencies,
  publicFeatureReactEntrypoints,
  publicReactOnlyEntrypoints,
} from '../entrypoints/entrypoint-dag.mjs';

const repoRoot = path.resolve(import.meta.dirname, '../..');
const sourceExtensions = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
]);
const documentationExtensions = new Set(['.md', '.mdx']);
const jsCodeFenceLanguages = new Set([
  'cjs',
  'cts',
  'javascript',
  'js',
  'jsx',
  'mjs',
  'mts',
  'ts',
  'tsx',
  'typescript',
]);

const maskNonJsMarkdownFences = (source) => {
  const lines = source.split('\n');
  let activeFence = null;

  return lines
    .map((line) => {
      if (activeFence) {
        const closeMatch = /^ {0,3}(`{3,}|~{3,})[ \t]*$/u.exec(line);
        if (
          closeMatch &&
          closeMatch[1].startsWith(activeFence.char) &&
          closeMatch[1].length >= activeFence.len
        ) {
          activeFence = null;
          return line;
        }

        return activeFence.keep ? line : ' '.repeat(line.length);
      }

      const openMatch = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/u.exec(line);
      if (
        openMatch &&
        (!openMatch[1].startsWith('`') || !openMatch[2].includes('`'))
      ) {
        const lang = openMatch[2].trim().split(/\s+/u)[0]?.toLowerCase() ?? '';
        activeFence = {
          char: openMatch[1][0],
          keep: jsCodeFenceLanguages.has(lang),
          len: openMatch[1].length,
        };
      }

      return line;
    })
    .join('\n');
};

const resolveLocalModule = (filename, specifier) => {
  const target = path.resolve(path.dirname(filename), specifier);
  const candidates = [
    target,
    ...[...sourceExtensions].map((extension) => `${target}${extension}`),
    ...[...sourceExtensions].map((extension) =>
      path.join(target, `index${extension}`)
    ),
  ];

  return candidates.find(
    (candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile()
  );
};

const elementType = (node) => {
  if (
    node?.type !== 'TSInterfaceDeclaration' ||
    !node.extends?.some(({ expression }) => expression.name === 'ElementNode')
  ) {
    return undefined;
  }
  return node.body.body.find((member) => member.key?.name === 'type')
    ?.typeAnnotation?.typeAnnotation.literal?.value;
};

const isReactPlugin = (node) => {
  let call = node?.init;
  while (
    call?.type === 'CallExpression' &&
    call.callee.type === 'MemberExpression'
  ) {
    call = call.callee.object;
  }
  return (
    call?.type === 'CallExpression' &&
    (call.callee.name === 'toReactPlugin' ||
      call.callee.name === 'wrapReactHandle')
  );
};

const exportName = (node) =>
  node?.type === 'Identifier' || node?.type === 'StringLiteral'
    ? (node.name ?? node.value)
    : undefined;

const createExportCollector = () => {
  const exportCache = new Map();
  const collectExports = (filename, stack = new Set()) => {
    if (exportCache.has(filename)) return exportCache.get(filename);
    if (stack.has(filename)) return new Map();

    const nextStack = new Set(stack).add(filename);
    const source = fs.readFileSync(filename, 'utf-8');
    const { program } = parse(source, {
      plugins: ['jsx', 'typescript'],
      sourceType: 'module',
    });
    const names = new Map();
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
        if (!statement.source.value.startsWith('.')) continue;

        const target = resolveLocalModule(filename, statement.source.value);
        if (!target) {
          throw new Error(
            `Cannot resolve ${statement.source.value} from ${filename}`
          );
        }
        for (const [name, binding] of collectExports(target, nextStack)) {
          names.set(name, binding);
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
        if (node?.id?.type === 'Identifier') names.set(node.id.name, { node });
      }
      for (const specifier of statement.specifiers) {
        const name = exportName(specifier.exported);
        if (!name) continue;
        const local = exportName(specifier.local);
        const binding = statement.source
          ? { name: local, source: statement.source.value }
          : imports.get(local);
        names.set(name, { ...binding, filename });
      }
    }

    exportCache.set(filename, names);
    return names;
  };

  const sharesOwner = (binding, symbol, headlessFile) => {
    if (isReactPlugin(binding.node)) return true;
    const type = elementType(binding.node);
    if (type) {
      return (
        type === elementType(collectExports(headlessFile).get(symbol)?.node)
      );
    }
    if (binding?.name !== symbol || !binding.source.startsWith('.')) {
      return false;
    }
    const target = resolveLocalModule(binding.filename, binding.source);
    return (
      target === headlessFile ||
      (target && isReactPlugin(collectExports(target).get(symbol)?.node))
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
  const { collectExports, sharesOwner } = createExportCollector();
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

  return { headlessOwners, reactOwners };
};

const renderImport = (node, specifiers, moduleSpecifier, source) => {
  const typePrefix = node.importKind === 'type' ? ' type' : '';
  const defaultSpecifier = specifiers.find(
    ({ type }) => type === 'ImportDefaultSpecifier'
  );
  const namespaceSpecifier = specifiers.find(
    ({ type }) => type === 'ImportNamespaceSpecifier'
  );
  const namedSpecifiers = specifiers.filter(
    ({ type }) => type === 'ImportSpecifier'
  );
  const parts = [];

  if (defaultSpecifier) {
    parts.push(source.slice(defaultSpecifier.start, defaultSpecifier.end));
  }
  if (namespaceSpecifier) {
    parts.push(source.slice(namespaceSpecifier.start, namespaceSpecifier.end));
  }
  if (namedSpecifiers.length > 0) {
    parts.push(
      `{ ${namedSpecifiers.map((item) => source.slice(item.start, item.end)).join(', ')} }`
    );
  }

  return `import${typePrefix} ${parts.join(', ')} from '${moduleSpecifier}';`;
};

const renderExport = (node, specifiers, moduleSpecifier, source) => {
  const typePrefix = node.exportKind === 'type' ? ' type' : '';
  return `export${typePrefix} { ${specifiers
    .map((item) => source.slice(item.start, item.end))
    .join(', ')} } from '${moduleSpecifier}';`;
};

const rewriteModuleDeclaration = (
  node,
  source,
  { headlessOwners, reactOwners }
) => {
  const moduleSpecifier = node.source?.value;
  if (!['platejs', 'platejs/react'].includes(moduleSpecifier)) return null;

  const owners = moduleSpecifier === 'platejs' ? headlessOwners : reactOwners;
  const namedType =
    node.type === 'ImportDeclaration' ? 'ImportSpecifier' : 'ExportSpecifier';
  const movable = node.specifiers.filter(({ type }) => type === namedType);
  const groups = new Map();
  const remaining = node.specifiers.filter(({ type }) => type !== namedType);

  for (const specifier of movable) {
    const imported = exportName(
      node.type === 'ImportDeclaration' ? specifier.imported : specifier.local
    );
    const owner = owners.get(imported);

    if (!owner) {
      remaining.push(specifier);
      continue;
    }
    const group = groups.get(owner) ?? [];
    group.push(specifier);
    groups.set(owner, group);
  }

  if (groups.size === 0) return null;

  const render =
    node.type === 'ImportDeclaration' ? renderImport : renderExport;
  const statements = [];
  if (remaining.length > 0) {
    statements.push(render(node, remaining, moduleSpecifier, source));
  }
  for (const [owner, specifiers] of [...groups].sort(([left], [right]) =>
    left.localeCompare(right)
  )) {
    statements.push(render(node, specifiers, owner, source));
  }

  return statements.join('\n');
};

const run = async () => {
  const write = process.argv.includes('--write');
  const ownersOnly = process.argv.includes('--owners-only');
  const rootArg = process.argv.find((arg) => arg.startsWith('--root='));
  const targetRoot = rootArg
    ? path.resolve(rootArg.slice('--root='.length))
    : repoRoot;

  if (ownersOnly && write) {
    console.error('Cannot combine --owners-only with --write.');
    process.exit(1);
  }

  const ownerMaps = checkPlatejsEntrypointOwners(targetRoot);
  if (ownersOnly) {
    console.log(
      `Plate entrypoint symbol ownership is unique (${ownerMaps.headlessOwners.size} headless, ${ownerMaps.reactOwners.size} react symbols).`
    );
    return;
  }

  const { trackedFiles } = await import('./private-files.mjs');
  // List via git so ignored build artifacts such as apps/www/next-env.d.ts are
  // never read (ripgrep's multi-root parallel walk misses anchored .gitignore
  // entries), matching the exact tracked set step-reads covers.
  const files = trackedFiles(targetRoot, {
    pathspecs: ['apps', 'content', 'packages', 'tooling'],
    untracked: true,
  });

  const changed = [];
  for (const relativeFilename of files) {
    if (relativeFilename.startsWith('apps/www/public/r/')) continue;

    const filename = path.join(targetRoot, relativeFilename);
    const extension = path.extname(filename);
    if (
      !sourceExtensions.has(extension) &&
      !documentationExtensions.has(extension)
    ) {
      continue;
    }
    if (!fs.statSync(filename, { throwIfNoEntry: false })?.isFile()) continue;

    const source = fs.readFileSync(filename, 'utf-8');
    if (
      !source.includes("from 'platejs") &&
      !source.includes('from "platejs')
    ) {
      continue;
    }
    if (documentationExtensions.has(extension)) {
      const scanSource = maskNonJsMarkdownFences(source);
      const importPattern =
        /(?:import|export)\s+(?:type\s+)?(?:[$\w]+\s*,\s*)?\{[^}]*\}\s+from\s+(['"])platejs(?:\/react)?\1\s*;?/gu;
      const replacements = [...scanSource.matchAll(importPattern)]
        .map((match) => {
          let statement;
          try {
            statement = parse(match[0], {
              plugins: ['jsx', 'typescript'],
              sourceType: 'module',
            }).program.body[0];
          } catch (error) {
            throw new Error(
              `Cannot parse import in ${relativeFilename}: ${error.message}`,
              { cause: error }
            );
          }
          const replacement = rewriteModuleDeclaration(
            statement,
            match[0],
            ownerMaps
          );

          return replacement === null
            ? null
            : {
                end: match.index + match[0].length,
                replacement,
                start: match.index,
              };
        })
        .filter(Boolean)
        .sort((left, right) => right.start - left.start);
      if (replacements.length === 0) continue;

      let next = source;
      for (const { end, replacement, start } of replacements) {
        next = `${next.slice(0, start)}${replacement}${next.slice(end)}`;
      }
      changed.push(relativeFilename);
      if (write) fs.writeFileSync(filename, next);
      continue;
    }

    let program;
    try {
      ({ program } = parse(source, {
        errorRecovery: false,
        plugins: ['jsx', 'typescript'],
        sourceType: 'unambiguous',
      }));
    } catch (error) {
      throw new Error(`Cannot parse ${relativeFilename}: ${error.message}`, {
        cause: error,
      });
    }

    const replacements = program.body
      .filter(
        (node) =>
          node.type === 'ImportDeclaration' ||
          (node.type === 'ExportNamedDeclaration' && node.source)
      )
      .map((node) => ({
        node,
        replacement: rewriteModuleDeclaration(node, source, ownerMaps),
      }))
      .filter(({ replacement }) => replacement !== null)
      .sort((left, right) => right.node.start - left.node.start);
    if (replacements.length === 0) continue;

    let next = source;
    for (const { node, replacement } of replacements) {
      next = `${next.slice(0, node.start)}${replacement}${next.slice(node.end)}`;
    }
    changed.push(relativeFilename);
    if (write) fs.writeFileSync(filename, next);
  }

  if (!write && changed.length > 0) {
    console.error(changed.join('\n'));
    console.error(
      `${changed.length} files import moved Plate symbols from a root entrypoint.`
    );
    process.exit(1);
  }

  console.log(
    write
      ? `Migrated ${changed.length} files to canonical Plate feature entrypoints.`
      : 'Plate root imports use canonical entrypoint owners.'
  );
};

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  await run();
}
