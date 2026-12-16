#!/usr/bin/env node

import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseSourceAst, resolveAstParserStrict } from '../vnext-esbuild.mjs';

const SKIP_DIRS = new Set([
  '.git',
  '.git-private',
  '.next',
  '.turbo',
  'build',
  'coverage',
  'dist',
  'node_modules',
  'out',
]);

const SOURCE_FILE_RE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/u;
const SKIP_CHILD_KEYS = new Set([
  'comments',
  'end',
  'extra',
  'leadingComments',
  'loc',
  'start',
  'tokens',
  'trailingComments',
]);

export const LEGACY_SYMBOL_RENAMES = Object.freeze({
  ContentRootPortalView: 'PlateView',
  PlateContent: 'PlateView',
  PlateContentProps: 'PlateViewProps',
  PlateElement: 'EditorElement',
  PlateElementProps: 'EditorElementProps',
  PlateLeaf: 'EditorLeaf',
  PlateLeafProps: 'EditorLeafProps',
  usePlateEditor: 'useCreateEditor',
});

export const LEGACY_LOCAL_ALIAS_RENAMES = Object.freeze({
  ContentRootPortalView: 'PlateViewNode',
  PlateContent: 'PlateViewNode',
  PlateContentProps: 'PlateViewNodeProps',
  PlateElement: 'EditorElementNode',
  PlateElementProps: 'EditorElementNodeProps',
  PlateLeaf: 'EditorLeafNode',
  PlateLeafProps: 'EditorLeafNodeProps',
  usePlateEditor: 'useCreateEditorFn',
});

const STRIPPED_IMPORTS = new Set(['withPlite']);

export function rewriteModuleSpecifier(spec) {
  if (spec === 'plitejs') return 'platejs';
  if (spec === 'plitejs/internal') return 'platejs/core';
  if (spec.startsWith('plitejs/')) {
    return `platejs/${spec.slice('plitejs/'.length)}`;
  }
  return spec;
}

function isPlateFamilySpecifier(spec) {
  return (
    spec === 'platejs' ||
    spec.startsWith('platejs/') ||
    spec === 'plitejs' ||
    spec.startsWith('plitejs/')
  );
}

function quoteLike(originalRaw, nextValue) {
  const quote = originalRaw.startsWith('"') ? '"' : "'";
  return `${quote}${nextValue}${quote}`;
}

function formatImportDeclaration(decl, source, nextModuleSpec, keptSpecifiers) {
  const quote = source.slice(decl.source.start, decl.source.end);
  const specText = quoteLike(quote, nextModuleSpec);
  const isTypeDecl = decl.importKind === 'type';
  const typePrefix = isTypeDecl ? 'type ' : '';

  const defaultSpec = keptSpecifiers.find(
    (s) => s.kind === 'ImportDefaultSpecifier'
  );
  const nsSpec = keptSpecifiers.find(
    (s) => s.kind === 'ImportNamespaceSpecifier'
  );
  const namedSpecs = keptSpecifiers.filter((s) => s.kind === 'ImportSpecifier');

  const parts = [];
  if (defaultSpec) parts.push(defaultSpec.localName);
  if (nsSpec) parts.push(`* as ${nsSpec.localName}`);
  if (namedSpecs.length > 0) {
    const rendered = namedSpecs.map((s) => {
      const prefix = !isTypeDecl && s.isType ? 'type ' : '';
      return s.importedName === s.localName
        ? `${prefix}${s.importedName}`
        : `${prefix}${s.importedName} as ${s.localName}`;
    });
    const multiline = rendered.length > 3 || rendered.join(', ').length > 60;
    if (multiline) {
      parts.push(`{\n  ${rendered.join(',\n  ')},\n}`);
    } else {
      parts.push(`{ ${rendered.join(', ')} }`);
    }
  }

  return `import ${typePrefix}${parts.join(', ')} from ${specText};`;
}

function collectPatternNames(pattern, out) {
  if (!pattern || typeof pattern !== 'object') return;
  switch (pattern.type) {
    case 'Identifier': {
      out.add(pattern.name);
      return;
    }
    case 'AssignmentPattern': {
      collectPatternNames(pattern.left, out);
      return;
    }
    case 'RestElement': {
      collectPatternNames(pattern.argument, out);
      return;
    }
    case 'TSParameterProperty': {
      collectPatternNames(pattern.parameter, out);
      return;
    }
    case 'ArrayPattern': {
      for (const el of pattern.elements ?? []) collectPatternNames(el, out);
      return;
    }
    case 'ObjectPattern': {
      for (const prop of pattern.properties ?? []) {
        if (prop.type === 'RestElement') {
          collectPatternNames(prop.argument, out);
        } else if (prop.type === 'ObjectProperty') {
          collectPatternNames(prop.value, out);
        }
      }
      break;
    }
    default: {
      break;
    }
  }
}

function collectBlockDecls(stmts, out) {
  if (!Array.isArray(stmts)) return;
  for (const raw of stmts) {
    const stmt =
      raw?.type === 'ExportNamedDeclaration' ||
      raw?.type === 'ExportDefaultDeclaration'
        ? raw.declaration
        : raw;
    if (!stmt) continue;
    if (stmt.type === 'VariableDeclaration') {
      for (const decl of stmt.declarations ?? []) {
        collectPatternNames(decl.id, out);
      }
    } else if (
      (stmt.type === 'FunctionDeclaration' ||
        stmt.type === 'ClassDeclaration' ||
        stmt.type === 'TSEnumDeclaration' ||
        stmt.type === 'TSInterfaceDeclaration' ||
        stmt.type === 'TSTypeAliasDeclaration') &&
      stmt.id?.type === 'Identifier'
    ) {
      out.add(stmt.id.name);
    }
  }
}

function collectAllIdentifiers(root) {
  const names = new Set();
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (node.type === 'Identifier' || node.type === 'JSXIdentifier') {
      names.add(node.name);
    }
    for (const key of Object.keys(node)) {
      if (SKIP_CHILD_KEYS.has(key)) continue;
      walk(node[key]);
    }
  };
  walk(root);
  return names;
}

function pickUniqueLocalName(baseName, usedIdentifiers) {
  if (!usedIdentifiers.has(baseName)) {
    usedIdentifiers.add(baseName);
    return baseName;
  }
  let idx = 2;
  while (usedIdentifiers.has(`${baseName}${idx}`)) {
    idx += 1;
  }
  const candidate = `${baseName}${idx}`;
  usedIdentifiers.add(candidate);
  return candidate;
}

function isNonReferenceIdentifier(node, parent, key) {
  return (
    ((parent?.type === 'MemberExpression' ||
      parent?.type === 'OptionalMemberExpression') &&
      key === 'property' &&
      !parent.computed) ||
    (parent?.type === 'ObjectProperty' &&
      key === 'key' &&
      !parent.computed &&
      !parent.shorthand) ||
    ((parent?.type === 'ObjectMethod' ||
      parent?.type === 'ClassMethod' ||
      parent?.type === 'ClassProperty' ||
      parent?.type === 'TSPropertySignature' ||
      parent?.type === 'TSMethodSignature') &&
      key === 'key' &&
      !parent.computed) ||
    ((parent?.type === 'VariableDeclarator' ||
      parent?.type === 'FunctionDeclaration' ||
      parent?.type === 'FunctionExpression' ||
      parent?.type === 'ClassDeclaration' ||
      parent?.type === 'ClassExpression' ||
      parent?.type === 'TSInterfaceDeclaration' ||
      parent?.type === 'TSTypeAliasDeclaration' ||
      parent?.type === 'TSEnumDeclaration' ||
      parent?.type === 'TSEnumMember') &&
      key === 'id') ||
    parent?.type === 'TSTypeParameter' ||
    (parent?.type === 'TSQualifiedName' && key === 'right') ||
    (parent?.type === 'ExportSpecifier' && key === 'exported') ||
    ((parent?.type === 'LabeledStatement' ||
      parent?.type === 'BreakStatement' ||
      parent?.type === 'ContinueStatement') &&
      key === 'label')
  );
}

function canSafelyStripLocal(program, localName) {
  let safe = true;
  const scopes = [new Set()];
  const isShadowed = (name) => {
    for (let i = scopes.length - 1; i >= 1; i -= 1) {
      if (scopes[i].has(name)) return true;
    }
    return false;
  };

  const walk = (node, parent, key) => {
    if (!safe || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, parent, key);
      return;
    }
    if (typeof node.type !== 'string') return;
    if (node.type === 'ImportDeclaration') return;

    if (
      node.type === 'Identifier' &&
      node.name === localName &&
      !isShadowed(localName) &&
      !isNonReferenceIdentifier(node, parent, key)
    ) {
      const isValidSingleArgCall =
        parent?.type === 'CallExpression' &&
        key === 'callee' &&
        Array.isArray(parent.arguments) &&
        parent.arguments.length === 1 &&
        parent.arguments[0]?.type !== 'SpreadElement';
      if (!isValidSingleArgCall) {
        safe = false;
        return;
      }
    }

    const createsScope =
      node.type === 'BlockStatement' ||
      node.type === 'ForStatement' ||
      node.type === 'ForInStatement' ||
      node.type === 'ForOfStatement' ||
      node.type === 'SwitchStatement' ||
      node.type === 'FunctionDeclaration' ||
      node.type === 'FunctionExpression' ||
      node.type === 'ArrowFunctionExpression' ||
      node.type === 'ObjectMethod' ||
      node.type === 'ClassMethod' ||
      node.type === 'CatchClause';

    if (createsScope) {
      const nextScope = new Set();
      if (node.type === 'BlockStatement') {
        collectBlockDecls(node.body, nextScope);
      }
      if (
        node.type === 'ForStatement' &&
        node.init?.type === 'VariableDeclaration'
      ) {
        for (const decl of node.init.declarations ?? []) {
          collectPatternNames(decl.id, nextScope);
        }
      }
      if (
        (node.type === 'ForInStatement' || node.type === 'ForOfStatement') &&
        node.left?.type === 'VariableDeclaration'
      ) {
        for (const decl of node.left.declarations ?? []) {
          collectPatternNames(decl.id, nextScope);
        }
      }
      if (node.type === 'SwitchStatement') {
        for (const sc of node.cases ?? []) {
          collectBlockDecls(sc.consequent, nextScope);
        }
      }
      if (
        node.type === 'FunctionDeclaration' ||
        node.type === 'FunctionExpression' ||
        node.type === 'ArrowFunctionExpression' ||
        node.type === 'ObjectMethod' ||
        node.type === 'ClassMethod'
      ) {
        if (node.id?.type === 'Identifier') nextScope.add(node.id.name);
        for (const p of node.params ?? []) collectPatternNames(p, nextScope);
        for (const tp of node.typeParameters?.params ?? []) {
          if (typeof tp.name === 'string') nextScope.add(tp.name);
          else if (tp.name?.type === 'Identifier') nextScope.add(tp.name.name);
        }
      }
      if (node.type === 'CatchClause' && node.param) {
        collectPatternNames(node.param, nextScope);
      }
      scopes.push(nextScope);
      for (const childKey of Object.keys(node)) {
        if (SKIP_CHILD_KEYS.has(childKey)) continue;
        walk(node[childKey], node, childKey);
      }
      scopes.pop();
      return;
    }

    for (const childKey of Object.keys(node)) {
      if (SKIP_CHILD_KEYS.has(childKey)) continue;
      walk(node[childKey], node, childKey);
    }
  };

  walk(program, null, null);
  return safe;
}

function applyEdits(source, edits) {
  if (edits.length === 0) return source;
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end);
  let prevStart = Infinity;
  let out = source;
  for (const edit of sorted) {
    if (edit.end > prevStart) continue;
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
    prevStart = edit.start;
  }
  return out;
}

export function transformSource(
  source,
  filePath = 'file.tsx',
  parserArg = undefined
) {
  const parser = parserArg ?? resolveAstParserStrict(process.cwd());
  if (!parser) {
    throw new Error(
      'Unable to resolve @babel/parser for vnext-registry-codemod'
    );
  }

  const parseFilePath = filePath.endsWith('.cts')
    ? `${filePath.slice(0, -4)}.ts`
    : filePath.endsWith('.jsx')
      ? `${filePath.slice(0, -4)}.tsx`
      : filePath;
  const ast = parseSourceAst(parser, source, parseFilePath);
  const usedIdentifiers = collectAllIdentifiers(ast.program);
  const edits = [];
  const localRenames = new Map();
  const strippedLocals = new Set();
  const namespaceImports = new Set();

  // Track renamed imported names already bound in this module so e.g.
  // PlateContent + ContentRootPortalView share one PlateView binding.
  const moduleRenamedTargets = new Map();

  // Pass 1: inspect top-level import declarations and collect module/symbol rewrites
  for (const stmt of ast.program.body) {
    if (stmt.type !== 'ImportDeclaration' || !stmt.source) continue;
    const rawSpec = stmt.source.value;
    if (!isPlateFamilySpecifier(rawSpec)) continue;

    const nextSpec = rewriteModuleSpecifier(rawSpec);
    let importChanged = nextSpec !== rawSpec;

    if ((stmt.specifiers ?? []).length === 0) {
      if (importChanged) {
        edits.push({
          end: stmt.source.end,
          start: stmt.source.start,
          text: quoteLike(
            source.slice(stmt.source.start, stmt.source.end),
            nextSpec
          ),
        });
      }
      continue;
    }

    const kept = [];
    const collidingSpecs = [];
    const seenNamed = new Set();

    for (const spec of stmt.specifiers) {
      if (spec.type === 'ImportDefaultSpecifier') {
        kept.push({
          kind: 'ImportDefaultSpecifier',
          localName: spec.local.name,
        });
        continue;
      }
      if (spec.type === 'ImportNamespaceSpecifier') {
        namespaceImports.add(spec.local.name);
        kept.push({
          kind: 'ImportNamespaceSpecifier',
          localName: spec.local.name,
        });
        continue;
      }
      if (spec.type === 'ImportSpecifier') {
        const importedName =
          spec.imported.type === 'Identifier'
            ? spec.imported.name
            : spec.imported.value;
        const localName = spec.local.name;
        const isType = stmt.importKind === 'type' || spec.importKind === 'type';

        if (
          STRIPPED_IMPORTS.has(importedName) &&
          canSafelyStripLocal(ast.program, localName)
        ) {
          strippedLocals.add(localName);
          importChanged = true;
          continue;
        }

        const renamed = LEGACY_SYMBOL_RENAMES[importedName];
        let nextImported = importedName;
        let nextLocal = localName;

        if (renamed) {
          nextImported = renamed;
          importChanged = true;
          if (importedName === localName) {
            const targetKey = `${nextSpec}::${isType ? 'type' : 'value'}::${renamed}`;
            if (moduleRenamedTargets.has(targetKey)) {
              nextLocal = moduleRenamedTargets.get(targetKey);
              localRenames.set(localName, nextLocal);
              continue;
            }
            if (usedIdentifiers.has(renamed)) {
              nextLocal = pickUniqueLocalName(renamed, usedIdentifiers);
              moduleRenamedTargets.set(targetKey, nextLocal);
              localRenames.set(localName, nextLocal);
              collidingSpecs.push({
                importedName: nextImported,
                isType,
                localName: nextLocal,
              });
              continue;
            }
            usedIdentifiers.add(renamed);
            nextLocal = renamed;
            moduleRenamedTargets.set(targetKey, nextLocal);
            localRenames.set(localName, nextLocal);
          } else if (LEGACY_LOCAL_ALIAS_RENAMES[localName]) {
            nextLocal = pickUniqueLocalName(
              LEGACY_LOCAL_ALIAS_RENAMES[localName],
              usedIdentifiers
            );
            localRenames.set(localName, nextLocal);
          }
        } else if (
          importedName !== localName &&
          LEGACY_LOCAL_ALIAS_RENAMES[localName]
        ) {
          nextLocal = pickUniqueLocalName(
            LEGACY_LOCAL_ALIAS_RENAMES[localName],
            usedIdentifiers
          );
          importChanged = true;
          localRenames.set(localName, nextLocal);
        }

        const dedupeKey = `${nextImported}::${nextLocal}`;
        if (seenNamed.has(dedupeKey)) {
          importChanged = true;
          continue;
        }
        seenNamed.add(dedupeKey);
        kept.push({
          importedName: nextImported,
          isType,
          kind: 'ImportSpecifier',
          localName: nextLocal,
        });
      }
    }

    if (!importChanged) continue;

    const quote = source.slice(stmt.source.start, stmt.source.end);
    const specText = quoteLike(quote, nextSpec);
    const chunks = [];
    if (kept.length > 0) {
      chunks.push(formatImportDeclaration(stmt, source, nextSpec, kept));
    }
    if (collidingSpecs.length > 0) {
      const valueCollisions = collidingSpecs.filter((s) => !s.isType);
      const typeCollisions = collidingSpecs.filter((s) => s.isType);
      if (valueCollisions.length > 0) {
        const nsName = pickUniqueLocalName('PlateModule', usedIdentifiers);
        chunks.push(`import * as ${nsName} from ${specText};`);
        for (const s of valueCollisions) {
          chunks.push(`const ${s.localName} = ${nsName}.${s.importedName};`);
        }
      }
      if (typeCollisions.length > 0) {
        const nsName = pickUniqueLocalName('PlateTypes', usedIdentifiers);
        chunks.push(`import type * as ${nsName} from ${specText};`);
        for (const s of typeCollisions) {
          chunks.push(`type ${s.localName} = ${nsName}.${s.importedName};`);
        }
      }
    }

    if (chunks.length === 0) {
      let { end } = stmt;
      if (source[end] === '\r' && source[end + 1] === '\n') end += 2;
      else if (source[end] === '\n') end += 1;
      edits.push({ end, start: stmt.start, text: '' });
    } else {
      edits.push({
        end: stmt.end,
        start: stmt.start,
        text: chunks.join('\n'),
      });
    }
  }

  // Pass 2: walk AST for re-exports, dynamic imports, require(), vi.mock(),
  // TSImportType, namespace member rewrites, safe withPlite unwrapping, and
  // non-shadowed local identifier / JSX renames.
  const scopes = [new Set()];
  const isShadowed = (name) => {
    for (let i = scopes.length - 1; i >= 1; i -= 1) {
      if (scopes[i].has(name)) return true;
    }
    return false;
  };

  const visit = (node, parent, key) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, parent, key);
      return;
    }
    if (typeof node.type !== 'string') return;
    if (node.type === 'ImportDeclaration') return;

    if (
      (node.type === 'ExportNamedDeclaration' ||
        node.type === 'ExportAllDeclaration') &&
      node.source?.type === 'StringLiteral'
    ) {
      const rawSpec = node.source.value;
      const nextSpec = rewriteModuleSpecifier(rawSpec);
      if (nextSpec !== rawSpec) {
        edits.push({
          end: node.source.end,
          start: node.source.start,
          text: quoteLike(
            source.slice(node.source.start, node.source.end),
            nextSpec
          ),
        });
      }
      if (
        node.type === 'ExportNamedDeclaration' &&
        isPlateFamilySpecifier(rawSpec)
      ) {
        for (const spec of node.specifiers ?? []) {
          if (spec.type !== 'ExportSpecifier') continue;
          const origName =
            spec.local?.type === 'Identifier'
              ? spec.local.name
              : spec.local?.value;
          const renamed = origName ? LEGACY_SYMBOL_RENAMES[origName] : null;
          if (!renamed) continue;
          const isShorthand =
            spec.local.start === spec.exported.start &&
            spec.local.end === spec.exported.end;
          edits.push({
            end: isShorthand ? spec.end : spec.local.end,
            start: isShorthand ? spec.start : spec.local.start,
            text: renamed,
          });
        }
        return;
      }
    }

    if (
      node.type === 'TSImportType' &&
      node.argument?.type === 'StringLiteral'
    ) {
      const rawSpec = node.argument.value;
      const nextSpec = rewriteModuleSpecifier(rawSpec);
      if (nextSpec !== rawSpec) {
        edits.push({
          end: node.argument.end,
          start: node.argument.start,
          text: quoteLike(
            source.slice(node.argument.start, node.argument.end),
            nextSpec
          ),
        });
      }
      if (
        isPlateFamilySpecifier(rawSpec) &&
        node.qualifier?.type === 'Identifier' &&
        LEGACY_SYMBOL_RENAMES[node.qualifier.name]
      ) {
        edits.push({
          end: node.qualifier.end,
          start: node.qualifier.start,
          text: LEGACY_SYMBOL_RENAMES[node.qualifier.name],
        });
      }
    }

    if (
      (node.type === 'MemberExpression' ||
        node.type === 'OptionalMemberExpression') &&
      !node.computed &&
      node.object?.type === 'Identifier' &&
      namespaceImports.has(node.object.name) &&
      !isShadowed(node.object.name) &&
      node.property?.type === 'Identifier' &&
      LEGACY_SYMBOL_RENAMES[node.property.name]
    ) {
      edits.push({
        end: node.property.end,
        start: node.property.start,
        text: LEGACY_SYMBOL_RENAMES[node.property.name],
      });
    }

    if (
      node.type === 'JSXMemberExpression' &&
      node.object?.type === 'JSXIdentifier' &&
      namespaceImports.has(node.object.name) &&
      !isShadowed(node.object.name) &&
      node.property?.type === 'JSXIdentifier' &&
      LEGACY_SYMBOL_RENAMES[node.property.name]
    ) {
      edits.push({
        end: node.property.end,
        start: node.property.start,
        text: LEGACY_SYMBOL_RENAMES[node.property.name],
      });
    }

    if (
      node.type === 'TSQualifiedName' &&
      node.left?.type === 'Identifier' &&
      namespaceImports.has(node.left.name) &&
      !isShadowed(node.left.name) &&
      node.right?.type === 'Identifier' &&
      LEGACY_SYMBOL_RENAMES[node.right.name]
    ) {
      edits.push({
        end: node.right.end,
        start: node.right.start,
        text: LEGACY_SYMBOL_RENAMES[node.right.name],
      });
    }

    if (node.type === 'CallExpression') {
      const isModuleSpecifierCall =
        node.callee?.type === 'Import' ||
        (node.callee?.type === 'Identifier' &&
          node.callee.name === 'require') ||
        (node.callee?.type === 'MemberExpression' &&
          !node.callee.computed &&
          node.callee.object?.type === 'Identifier' &&
          node.callee.property?.type === 'Identifier' &&
          ((node.callee.object.name === 'require' &&
            node.callee.property.name === 'resolve') ||
            ((node.callee.object.name === 'vi' ||
              node.callee.object.name === 'jest') &&
              (node.callee.property.name === 'mock' ||
                node.callee.property.name === 'doMock' ||
                node.callee.property.name === 'unmock' ||
                node.callee.property.name === 'importActual')) ||
            (node.callee.object.name === 'mock' &&
              node.callee.property.name === 'module')));

      if (
        isModuleSpecifierCall &&
        node.arguments?.[0]?.type === 'StringLiteral'
      ) {
        const arg = node.arguments[0];
        const nextSpec = rewriteModuleSpecifier(arg.value);
        if (nextSpec !== arg.value) {
          edits.push({
            end: arg.end,
            start: arg.start,
            text: quoteLike(source.slice(arg.start, arg.end), nextSpec),
          });
        }
      }

      if (
        node.callee?.type === 'Identifier' &&
        strippedLocals.has(node.callee.name) &&
        !isShadowed(node.callee.name) &&
        node.arguments?.length === 1 &&
        node.arguments[0]?.type !== 'SpreadElement'
      ) {
        const inner = node.arguments[0];
        const ATOMIC_INNER = new Set([
          'ArrayExpression',
          'BooleanLiteral',
          'CallExpression',
          'Identifier',
          'MemberExpression',
          'NullLiteral',
          'NumericLiteral',
          'ObjectExpression',
          'OptionalCallExpression',
          'OptionalMemberExpression',
          'ParenthesizedExpression',
          'StringLiteral',
          'TemplateLiteral',
          'ThisExpression',
        ]);
        const NEEDS_PARENS_PARENT = new Set([
          'AwaitExpression',
          'BinaryExpression',
          'CallExpression',
          'LogicalExpression',
          'MemberExpression',
          'NewExpression',
          'OptionalCallExpression',
          'OptionalMemberExpression',
          'TaggedTemplateExpression',
          'UnaryExpression',
          'UpdateExpression',
        ]);
        const wrapParens =
          parent &&
          NEEDS_PARENS_PARENT.has(parent.type) &&
          !ATOMIC_INNER.has(inner.type);
        edits.push({
          end: inner.start,
          start: node.start,
          text: wrapParens ? '(' : '',
        });
        edits.push({
          end: node.end,
          start: inner.end,
          text: wrapParens ? ')' : '',
        });
        visit(inner, node, 'arguments');
        return;
      }
    }

    if (node.type === 'JSXIdentifier') {
      const isTagName =
        ((parent?.type === 'JSXOpeningElement' ||
          parent?.type === 'JSXClosingElement') &&
          key === 'name') ||
        (parent?.type === 'JSXMemberExpression' && key === 'object');
      if (isTagName && localRenames.has(node.name) && !isShadowed(node.name)) {
        edits.push({
          end: node.end,
          start: node.start,
          text: localRenames.get(node.name),
        });
      }
      return;
    }

    if (node.type === 'Identifier') {
      if (
        localRenames.has(node.name) &&
        !isShadowed(node.name) &&
        !isNonReferenceIdentifier(node, parent, key)
      ) {
        const nextName = localRenames.get(node.name);
        if (
          parent?.type === 'ExportSpecifier' &&
          key === 'local' &&
          parent.local.start === parent.exported.start &&
          parent.local.end === parent.exported.end
        ) {
          edits.push({
            end: node.end,
            start: node.start,
            text: `${nextName} as ${node.name}`,
          });
          return;
        }
        if (
          parent?.type === 'ObjectProperty' &&
          parent.shorthand &&
          key === 'key'
        ) {
          edits.push({
            end: node.end,
            start: node.start,
            text: `${node.name}: ${nextName}`,
          });
          return;
        }
        if (
          parent?.type === 'ObjectProperty' &&
          parent.shorthand &&
          key === 'value'
        ) {
          return;
        }
        edits.push({
          end: node.end,
          start: node.start,
          text: nextName,
        });
      }
      if (node.typeAnnotation) {
        visit(node.typeAnnotation, node, 'typeAnnotation');
      }
      return;
    }

    const createsScope =
      node.type === 'BlockStatement' ||
      node.type === 'ForStatement' ||
      node.type === 'ForInStatement' ||
      node.type === 'ForOfStatement' ||
      node.type === 'SwitchStatement' ||
      node.type === 'FunctionDeclaration' ||
      node.type === 'FunctionExpression' ||
      node.type === 'ArrowFunctionExpression' ||
      node.type === 'ObjectMethod' ||
      node.type === 'ClassMethod' ||
      node.type === 'CatchClause';

    if (createsScope) {
      const nextScope = new Set();
      if (node.type === 'BlockStatement') {
        collectBlockDecls(node.body, nextScope);
      }
      if (
        node.type === 'ForStatement' &&
        node.init?.type === 'VariableDeclaration'
      ) {
        for (const decl of node.init.declarations ?? []) {
          collectPatternNames(decl.id, nextScope);
        }
      }
      if (
        (node.type === 'ForInStatement' || node.type === 'ForOfStatement') &&
        node.left?.type === 'VariableDeclaration'
      ) {
        for (const decl of node.left.declarations ?? []) {
          collectPatternNames(decl.id, nextScope);
        }
      }
      if (node.type === 'SwitchStatement') {
        for (const sc of node.cases ?? []) {
          collectBlockDecls(sc.consequent, nextScope);
        }
      }
      if (
        node.type === 'FunctionDeclaration' ||
        node.type === 'FunctionExpression' ||
        node.type === 'ArrowFunctionExpression' ||
        node.type === 'ObjectMethod' ||
        node.type === 'ClassMethod'
      ) {
        if (node.id?.type === 'Identifier') nextScope.add(node.id.name);
        for (const p of node.params ?? []) collectPatternNames(p, nextScope);
        for (const tp of node.typeParameters?.params ?? []) {
          if (typeof tp.name === 'string') nextScope.add(tp.name);
          else if (tp.name?.type === 'Identifier') nextScope.add(tp.name.name);
        }
      }
      if (node.type === 'CatchClause' && node.param) {
        collectPatternNames(node.param, nextScope);
      }
      scopes.push(nextScope);
      for (const childKey of Object.keys(node)) {
        if (SKIP_CHILD_KEYS.has(childKey)) continue;
        visit(node[childKey], node, childKey);
      }
      scopes.pop();
      return;
    }

    for (const childKey of Object.keys(node)) {
      if (SKIP_CHILD_KEYS.has(childKey)) continue;
      visit(node[childKey], node, childKey);
    }
  };

  visit(ast.program, null, null);
  return applyEdits(source, edits);
}

function collectTargetFiles(targetPath, out = []) {
  const st = statSync(targetPath);
  if (st.isFile()) {
    if (SOURCE_FILE_RE.test(targetPath)) out.push(targetPath);
    return out;
  }
  for (const entry of readdirSync(targetPath)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(targetPath, entry);
    let childStat;
    try {
      childStat = statSync(full);
    } catch {
      continue;
    }
    if (childStat.isDirectory()) collectTargetFiles(full, out);
    else if (SOURCE_FILE_RE.test(entry)) out.push(full);
  }
  return out;
}

export function runCodemod(targetDir, { check = false } = {}) {
  const absTarget = resolve(targetDir);
  const parser = resolveAstParserStrict(process.cwd());
  if (!parser) {
    throw new Error(
      'Unable to resolve @babel/parser for vnext-registry-codemod'
    );
  }
  const files = collectTargetFiles(absTarget).sort((a, b) =>
    a.localeCompare(b)
  );
  const changedFiles = [];

  for (const file of files) {
    const original = readFileSync(file, 'utf-8');
    const transformed = transformSource(original, file, parser);
    if (transformed !== original) {
      changedFiles.push(file);
      if (!check) {
        writeFileSync(file, transformed, 'utf-8');
      }
    }
  }

  return {
    changedFiles,
    check,
    scannedFiles: files.length,
    targetDir: absTarget,
  };
}

const isCli =
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isCli) {
  const args = process.argv.slice(2);
  let check = false;
  let targetDir = null;
  for (const arg of args) {
    if (arg === '--check' || arg === '--dry-run') check = true;
    else if (!targetDir) targetDir = arg;
  }
  if (!targetDir) {
    console.error(
      'Usage: node tooling/scripts/codemods/vnext-registry-codemod.mjs [--check] <targetDir>'
    );
    process.exit(2);
  }
  const result = runCodemod(targetDir, { check });
  if (check) {
    if (result.changedFiles.length > 0) {
      console.error(
        `[vnext-registry-codemod] ${result.changedFiles.length}/${result.scannedFiles} files need migration:`
      );
      for (const f of result.changedFiles.slice(0, 20)) {
        console.error(`  - ${f}`);
      }
      process.exit(1);
    }
    console.log(
      `[vnext-registry-codemod] OK (${result.scannedFiles} files checked, 0 diffs)`
    );
    process.exit(0);
  }
  console.log(
    `[vnext-registry-codemod] Updated ${result.changedFiles.length}/${result.scannedFiles} files in ${result.targetDir}`
  );
  process.exit(0);
}
