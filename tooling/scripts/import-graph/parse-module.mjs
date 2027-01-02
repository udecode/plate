import fs from 'node:fs';

import { parse } from '@babel/parser';

import {
  bunUse,
  capabilityModules,
  collectSqliteDatabases,
  hasSqliteFileEffect,
  isMember,
  isRegistry,
  isRequireCall,
  literalSpecifier,
  passesRequire,
  propertyName,
  registryUse,
  typescriptCompilerPattern,
} from './effect-detectors.mjs';

const moduleCache = new Map();

export const parsesAsModule = (filename) =>
  /\.[cm]?[jt]sx?$/u.test(filename) && !filename.endsWith('.d.ts');

export const parseSource = (filename, text) => {
  const specifiers = [];
  const valueSpecifiers = [];
  const effects = new Set();

  if (parsesAsModule(filename)) {
    const sourceFile = parse(text(), {
      plugins: ['jsx', 'typescript'],
      sourceFilename: filename,
      sourceType: 'unambiguous',
    });
    const sqliteDatabases = collectSqliteDatabases(
      sourceFile.program.body,
      effects
    );
    const addLoad = (node, typeOnly = false, skipCapability = false) => {
      const specifier = literalSpecifier(node);

      if (specifier === undefined) {
        effects.add('loads a module by a computed path');

        return;
      }

      specifiers.push(specifier);
      if (typeOnly) return;
      valueSpecifiers.push(specifier);
      if (skipCapability) return;
      if (capabilityModules.has(specifier.replace(/^node:/u, ''))) {
        effects.add(`loads ${specifier}`);
      } else if (typescriptCompilerPattern.test(specifier)) {
        effects.add('runs the TypeScript compiler');
      }
    };
    const ancestors = [];
    const visit = (node) => {
      if (!node || typeof node !== 'object') return;

      if (node.type === 'ImportDeclaration') {
        const isSqliteImport =
          node.importKind !== 'type' &&
          literalSpecifier(node.source) === 'bun:sqlite';

        addLoad(node.source, node.importKind === 'type', isSqliteImport);
      } else if (
        (node.type === 'ExportAllDeclaration' ||
          node.type === 'ExportNamedDeclaration') &&
        node.source
      ) {
        addLoad(node.source, node.exportKind === 'type');
      } else if (node.type === 'TSExternalModuleReference') {
        addLoad(node.expression);
      } else if (node.type === 'TSImportType') {
        addLoad(node.argument, true);
      } else if (node.type === 'ImportExpression') {
        addLoad(node.source);
      } else if (
        node.type === 'CallExpression' &&
        (node.callee.type === 'Import' || isRequireCall(node))
      ) {
        addLoad(node.arguments[0]);
      } else if (node.type === 'Identifier' && node.name === 'Bun') {
        const use = bunUse(node, ancestors);

        if (use) effects.add(use);
      } else if (
        isMember(node) &&
        node.object.type === 'Identifier' &&
        node.object.name === 'process' &&
        ['binding', 'dlopen'].includes(propertyName(node))
      ) {
        effects.add(`uses process.${propertyName(node)}`);
      } else if (
        node.type === 'NewExpression' &&
        node.callee.type === 'Identifier' &&
        node.callee.name === 'Worker'
      ) {
        effects.add('starts a worker');
      } else if (isRegistry(node)) {
        effects.add(registryUse([...ancestors, node]));
      } else if (passesRequire(node, ancestors)) {
        effects.add('uses require other than in a direct call');
      }

      if (
        sqliteDatabases.size > 0 &&
        hasSqliteFileEffect(node, ancestors, sqliteDatabases)
      ) {
        effects.add('loads bun:sqlite');
      }

      ancestors.push(node);
      for (const value of Object.values(node)) {
        if (Array.isArray(value)) {
          for (const child of value) visit(child);
        } else if (value && typeof value === 'object') {
          visit(value);
        }
      }
      ancestors.pop();
    };

    visit(sourceFile);
  }

  return {
    effects: [...effects].sort((a, b) => a.localeCompare(b)),
    specifiers,
    valueSpecifiers,
  };
};

export const parseModule = (filename) => {
  if (!moduleCache.has(filename)) {
    moduleCache.set(
      filename,
      parseSource(filename, () => fs.readFileSync(filename, 'utf-8'))
    );
  }

  return moduleCache.get(filename);
};

export const moduleSpecifiers = (filename) => parseModule(filename).specifiers;

// What a module does that the import graph cannot follow: reading files,
// starting processes, loading modules by computed paths or touching the module
// registry.
export const moduleEffects = (filename) => parseModule(filename).effects;

const commentRanges = new Map();

const babelComments = (filename, text) => {
  try {
    return parse(text, {
      errorRecovery: true,
      plugins: /\.[cm]?tsx?$/u.test(filename)
        ? ['typescript', ...(filename.endsWith('x') ? ['jsx'] : [])]
        : ['jsx'],
      sourceType: 'unambiguous',
    }).comments.map(({ end, start }) => [start, end]);
  } catch {
    return [];
  }
};

const wholeLineShellComments = (text) =>
  [...text.matchAll(/^[\t ]*#.*$/gmu)].map((match) => [
    match.index,
    match.index + match[0].length,
  ]);

const commentsOf = (filename, text) => {
  if (!commentRanges.has(filename)) {
    let ranges = [];

    if (/\.[cm]?[jt]sx?$/u.test(filename)) {
      ranges = babelComments(filename, text);
    } else if (filename.endsWith('.sh')) {
      ranges = wholeLineShellComments(text);
    }
    commentRanges.set(filename, ranges);
  }

  return commentRanges.get(filename);
};

const certainlyCode = (text, index) => {
  const line = text.lastIndexOf('\n', index) + 1;
  if (text.slice(line, index).includes('//')) return false;
  const open = text.lastIndexOf('/*', index);
  if (open === -1) return true;
  const close = text.indexOf('*/', open + 2);
  return close !== -1 && close + 2 <= index;
};

/**
 * Whether `pattern` matches `filename` outside its comments. JavaScript and
 * TypeScript comments come from Babel and shell comments from whole `#`
 * lines; every other file is all code, so a JSON config's mention counts.
 */
export const mentionsOutsideComments = (filename, pattern, accept) => {
  const text = fs.readFileSync(filename, 'utf-8');
  const flags = pattern.flags.includes('g')
    ? pattern.flags
    : `${pattern.flags}g`;
  const matches = Array.from(
    text.matchAll(new RegExp(pattern.source, flags))
  ).filter((match) => !accept || accept(match, text));
  if (matches.length === 0) return false;
  const indexes = matches.map((match) => match.index);
  if (
    /\.[cm]?[jt]sx?$/u.test(filename) &&
    indexes.some((index) => certainlyCode(text, index))
  ) {
    return true;
  }
  const ranges = commentsOf(filename, text);

  return indexes.some(
    (index) => !ranges.some(([start, end]) => index >= start && index < end)
  );
};
