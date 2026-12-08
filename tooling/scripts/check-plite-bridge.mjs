#!/usr/bin/env node
// TypeScript 7 exposes its checker only under `typescript/unstable/*`, so this
// gate uses the stable TypeScript 6 API.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { readPackageEntrypoints } from './export-targets.mjs';

const require = createRequire(import.meta.url);
const ts = require('@typescript/typescript6');

const BRIDGE = 'plitejs/internal';

const rootArgument = process.argv.indexOf('--root');
const repoRoot =
  rootArgument === -1
    ? path.resolve(import.meta.dirname, '../..')
    : path.resolve(process.argv[rootArgument + 1]);

const problems = [];

const readTsconfig = () => {
  const configPath = path.join(repoRoot, 'tsconfig.json');
  const { config, error } = ts.readConfigFile(configPath, (file) =>
    ts.sys.readFile(file)
  );

  if (error) {
    throw new Error(ts.flattenDiagnosticMessageText(error.messageText, '\n'));
  }

  return ts.parseJsonConfigFileContent(config, ts.sys, repoRoot);
};

const listEntrypoints = (paths) => {
  const packagesRoot = path.join(repoRoot, 'packages');

  return readdirSync(packagesRoot).flatMap((directory) => {
    const packageRoot = path.join(packagesRoot, directory);

    if (!existsSync(path.join(packageRoot, 'package.json'))) return [];

    const { problems: manifestProblems, sourceBySpecifier } =
      readPackageEntrypoints(packageRoot);
    problems.push(...manifestProblems);

    return [...sourceBySpecifier].flatMap(([specifier, source]) => {
      const mapped = paths[specifier]?.[0];

      if (!mapped || path.resolve(repoRoot, mapped) !== source) {
        problems.push(
          `${specifier}: tsconfig.json paths maps ${mapped ?? 'nothing'} but the export map publishes ${path.relative(repoRoot, source)}`
        );
        return [];
      }

      return [{ source, specifier }];
    });
  });
};

const hasInternalTag = (node) => {
  if (!node) return false;
  if (ts.getJSDocTags(node).some((tag) => tag.tagName.text === 'internal')) {
    return true;
  }

  const text = node.getSourceFile().getFullText();

  return (ts.getLeadingCommentRanges(text, node.getFullStart()) ?? []).some(
    (range) => /@internal\b/u.test(text.slice(range.pos, range.end))
  );
};

const declarationNode = (declaration) =>
  ts.isVariableDeclaration(declaration)
    ? declaration.parent.parent
    : declaration;

const isTagged = (symbol, aliasChain) =>
  aliasChain.some(
    (alias) =>
      alias.declarations?.some(
        (declaration) =>
          (ts.isExportSpecifier(declaration) &&
            (hasInternalTag(declaration) ||
              hasInternalTag(declaration.parent?.parent))) ||
          (ts.isNamespaceExport(declaration) &&
            hasInternalTag(declaration.parent))
      ) ?? false
  ) ||
  (symbol.declarations ?? []).some(
    (declaration) =>
      hasInternalTag(declaration) ||
      hasInternalTag(declarationNode(declaration))
  );

const bindingKey = (symbol) => {
  const declaration = symbol.declarations?.[0];

  return declaration
    ? `${declaration.getSourceFile().fileName}:${declaration.pos}`
    : null;
};

const where = (symbol) => {
  const declaration = symbol.declarations?.[0];

  if (!declaration) return 'unknown declaration';

  const sourceFile = declaration.getSourceFile();
  const { line } = sourceFile.getLineAndCharacterOfPosition(
    declaration.getStart()
  );

  return `${path.relative(repoRoot, sourceFile.fileName)}:${line + 1}`;
};

const unwrapSymbol = (checker, initial) => {
  const aliasChain = [];
  let symbol = initial;

  while (symbol && symbol.flags & ts.SymbolFlags.Alias) {
    aliasChain.push(symbol);
    symbol =
      checker.getImmediateAliasedSymbol(symbol) ??
      checker.getAliasedSymbol(symbol);
  }

  return { aliasChain, symbol };
};

const unwrapExpression = (node) => {
  let current = node;

  while (
    current &&
    (ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isNonNullExpression(current))
  ) {
    current = current.expression;
  }

  return current;
};

const collectIndirectReferences = (checker, symbol) => {
  const references = [];

  for (const declaration of symbol.declarations ?? []) {
    if (ts.isVariableDeclaration(declaration) && declaration.initializer) {
      const expr = unwrapExpression(declaration.initializer);

      if (ts.isIdentifier(expr) || ts.isPropertyAccessExpression(expr)) {
        const target = checker.getSymbolAtLocation(expr);

        if (target) {
          references.push({ kind: 'value alias', target });
        }
      }
    } else if (ts.isTypeAliasDeclaration(declaration)) {
      let typeNode = declaration.type;

      while (ts.isParenthesizedTypeNode(typeNode)) {
        typeNode = typeNode.type;
      }

      if (ts.isTypeReferenceNode(typeNode)) {
        const target = checker.getSymbolAtLocation(typeNode.typeName);

        if (target) {
          references.push({ kind: 'type alias', target });
        }
      }
    } else if (
      ts.isInterfaceDeclaration(declaration) &&
      declaration.members.length === 0
    ) {
      for (const clause of declaration.heritageClauses ?? []) {
        for (const heritage of clause.types) {
          const target = checker.getSymbolAtLocation(heritage.expression);

          if (target) {
            references.push({ kind: 'empty forwarding interface', target });
          }
        }
      }
    }
  }

  return references;
};

const resolveExports = (checker, moduleSymbol, prefix = '', seen = new Set()) =>
  checker.getExportsOfModule(moduleSymbol).flatMap((exported) => {
    const { aliasChain, symbol } = unwrapSymbol(checker, exported);

    const name = `${prefix}${exported.name}`;

    if (!symbol?.declarations?.length) {
      problems.push(`${name}: export resolves to no declaration`);
      return [];
    }

    const binding = { aliasChain, key: bindingKey(symbol), name, symbol };
    const namespace =
      symbol.flags &
      (ts.SymbolFlags.ValueModule | ts.SymbolFlags.NamespaceModule);

    if (namespace && symbol !== moduleSymbol) {
      if (seen.has(symbol)) return [binding];
      seen.add(symbol);
      return [binding, ...resolveExports(checker, symbol, `${name}.`, seen)];
    }

    return [binding];
  });

const { options } = readTsconfig();
const entrypoints = listEntrypoints(options.paths ?? {});
const bridge = entrypoints.find(({ specifier }) => specifier === BRIDGE);

if (!bridge) problems.push(`${BRIDGE}: missing from the package export maps`);

const program = ts.createProgram(
  entrypoints.map(({ source }) => source),
  { ...options, noEmit: true }
);
const checker = program.getTypeChecker();
const moduleOf = (source) => {
  const sourceFile = program.getSourceFile(source);
  const symbol = sourceFile && checker.getSymbolAtLocation(sourceFile);

  if (!symbol) {
    problems.push(`${path.relative(repoRoot, source)}: not a module`);
  }

  return symbol;
};

const bridgeKeys = new Map();
const bridgeNames = new Set();

if (bridge) {
  const bridgeModule = moduleOf(bridge.source);

  for (const { key, name } of bridgeModule
    ? resolveExports(checker, bridgeModule)
    : []) {
    bridgeKeys.set(key, name);
    bridgeNames.add(name);
  }

  if (bridgeKeys.size === 0) {
    problems.push(`${BRIDGE}: resolved to no bindings`);
  }
}

// TypeScript .d.ts emission in platejs references these carrier types structurally
// without an explicit source import (TS2883 if omitted from plitejs/internal).
const DTS_CARRIER_BRIDGES = new Set(['SchemaNodeTypeProvider']);

function findDeadBridgeBindings(rootDir, names) {
  const remaining = new Set(
    [...names].filter((name) => !DTS_CARRIER_BRIDGES.has(name))
  );
  const scanDirs = [
    'packages/platejs',
    'packages/plitejs/test',
    'packages/plitejs/type-tests',
    'packages/plitejs/scripts',
    'packages/test',
    'apps/plite',
    'benchmarks',
  ];
  const skip = new Set([
    'dist',
    'node_modules',
    '.next',
    'out',
    '__registry__',
    '.turbo',
    '.tmp',
    'tmp',
    'test-results',
    'playwright-report',
  ]);
  const stack = scanDirs
    .map((rel) => path.join(rootDir, rel))
    .filter((dir) => existsSync(dir));
  while (stack.length > 0 && remaining.size > 0) {
    const dir = stack.pop();
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (skip.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (/\.[cm]?[jt]sx?$/u.test(entry.name)) {
        const text = readFileSync(full, 'utf-8');
        for (const name of [...remaining]) {
          if (
            text.includes(name) &&
            new RegExp(`\\b${name}\\b`, 'u').test(text)
          ) {
            remaining.delete(name);
          }
        }
      }
    }
  }
  return [...remaining].sort((a, b) => a.localeCompare(b));
}

if (bridgeNames.size > 0) {
  for (const deadName of findDeadBridgeBindings(repoRoot, bridgeNames)) {
    problems.push(
      `${BRIDGE} exports ${deadName}, which has zero first-party callers (VISION.md: an export leaves plitejs/internal once no first-party code imports it)`
    );
  }
}

let checkedExports = 0;

for (const { source, specifier } of entrypoints) {
  if (specifier === BRIDGE) continue;

  const moduleSymbol = moduleOf(source);

  if (!moduleSymbol) continue;

  for (const { aliasChain, key, name, symbol } of resolveExports(
    checker,
    moduleSymbol
  )) {
    checkedExports += 1;

    if (bridgeKeys.has(key)) {
      problems.push(
        `${specifier} exports ${name}, which is ${BRIDGE}'s ${bridgeKeys.get(key)} (${where(symbol)})`
      );
    } else if (isTagged(symbol, aliasChain)) {
      problems.push(
        `${specifier} exports ${name}, tagged @internal at ${where(symbol)}`
      );
    } else {
      for (const { kind, target } of collectIndirectReferences(
        checker,
        symbol
      )) {
        const resolved = unwrapSymbol(checker, target);
        const targetSymbol = resolved.symbol;

        if (!targetSymbol?.declarations?.length) continue;

        const targetKey = bindingKey(targetSymbol);

        if (bridgeKeys.has(targetKey)) {
          problems.push(
            `${specifier} exports ${name} via ${kind}, referencing ${BRIDGE}'s ${bridgeKeys.get(targetKey)} (${where(symbol)})`
          );
        } else if (isTagged(targetSymbol, resolved.aliasChain)) {
          problems.push(
            `${specifier} exports ${name} via ${kind}, referencing @internal ${targetSymbol.name} (${where(symbol)})`
          );
        }
      }
    }
  }
}

if (problems.length > 0) {
  console.error(problems.join('\n'));
  console.error(`check-plite-bridge: ${problems.length} finding(s)`);
  console.error(
    'Invariant: public plitejs entrypoints never re-export @internal symbols or plitejs/internal bridge bindings.'
  );
  console.error(
    'Fix: remove the public re-export or type alias (keep internal helpers under plitejs/internal), then rerun node tooling/scripts/check-plite-bridge.mjs.'
  );
  process.exit(1);
}

console.log(
  `check-plite-bridge: ${entrypoints.length - 1} public entrypoints, ${checkedExports} exports, ${bridgeKeys.size} bridge bindings, no leak`
);
