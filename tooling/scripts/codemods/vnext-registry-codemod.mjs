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

export const LEGACY_SYMBOL_RENAMES = Object.freeze(
  Object.assign(Object.create(null), {
    ContentRootPortalView: 'PlateView',
    PlateContent: 'PlateView',
    PlateContentProps: 'PlateViewProps',
    PlateElement: 'EditorElement',
    PlateElementProps: 'EditorElementProps',
    PlateLeaf: 'EditorLeaf',
    PlateLeafProps: 'EditorLeafProps',
    usePlateEditor: 'useCreateEditor',
  })
);

export const LEGACY_LOCAL_ALIAS_RENAMES = Object.freeze(
  Object.assign(Object.create(null), {
    ContentRootPortalView: 'PlateViewNode',
    PlateContent: 'PlateViewNode',
    PlateContentProps: 'PlateViewNodeProps',
    PlateElement: 'EditorElementNode',
    PlateElementProps: 'EditorElementNodeProps',
    PlateLeaf: 'EditorLeafNode',
    PlateLeafProps: 'EditorLeafNodeProps',
    usePlateEditor: 'useCreateEditorFn',
  })
);

function lookupSymbolRename(name) {
  return typeof name === 'string' && Object.hasOwn(LEGACY_SYMBOL_RENAMES, name)
    ? LEGACY_SYMBOL_RENAMES[name]
    : null;
}

function lookupLocalAliasRename(name) {
  return typeof name === 'string' &&
    Object.hasOwn(LEGACY_LOCAL_ALIAS_RENAMES, name)
    ? LEGACY_LOCAL_ALIAS_RENAMES[name]
    : null;
}

const STRIPPED_IMPORTS = new Set(['withPlite']);
const TYPE_ONLY_LEGACY_SYMBOLS = new Set([
  'PlateContentProps',
  'PlateElementProps',
  'PlateLeafProps',
]);
const STATEMENT_LIST_PARENTS = new Set([
  'BlockStatement',
  'Program',
  'StaticBlock',
  'SwitchCase',
  'TSModuleBlock',
]);
const BLOCK_TERMINATED_STMTS = new Set([
  'BlockStatement',
  'ClassDeclaration',
  'EmptyStatement',
  'FunctionDeclaration',
  'SwitchStatement',
  'TSModuleDeclaration',
  'TryStatement',
]);
const TRANSPARENT_TS_WRAPPERS = new Set([
  'TSAsExpression',
  'TSNonNullExpression',
  'TSSatisfiesExpression',
  'TSTypeAssertion',
]);

function isBlockTerminatedStatement(stmt) {
  if (!stmt) return false;
  if (BLOCK_TERMINATED_STMTS.has(stmt.type)) return true;
  if (stmt.type === 'IfStatement') {
    return isBlockTerminatedStatement(stmt.alternate ?? stmt.consequent);
  }
  if (
    stmt.type === 'WhileStatement' ||
    stmt.type === 'ForStatement' ||
    stmt.type === 'ForInStatement' ||
    stmt.type === 'ForOfStatement' ||
    stmt.type === 'WithStatement' ||
    stmt.type === 'LabeledStatement'
  ) {
    return isBlockTerminatedStatement(stmt.body);
  }
  return false;
}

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

function extractImportAttributesSuffix(decl, source) {
  if (!decl.source || typeof decl.source.end !== 'number') return '';
  const tail = source
    .slice(decl.source.end, decl.end)
    .replace(/;\s*$/u, '')
    .trim();
  return tail.length > 0 ? ` ${tail}` : '';
}

const VALID_IDENTIFIER_RE =
  /^[$_\p{ID_Start}][$\u200C\u200D\p{ID_Continue}]*$/u;

function formatModuleExportName(name, origNode, source) {
  if (origNode?.type === 'StringLiteral' && origNode.value === name) {
    return source.slice(origNode.start, origNode.end);
  }
  if (!VALID_IDENTIFIER_RE.test(name)) {
    return JSON.stringify(name);
  }
  return name;
}

function formatImportDeclaration(decl, source, nextModuleSpec, keptSpecifiers) {
  const quote = source.slice(decl.source.start, decl.source.end);
  const specText = quoteLike(quote, nextModuleSpec);
  const attrSuffix = extractImportAttributesSuffix(decl, source);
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
      const importedText = s.importedText ?? s.importedName;
      return !s.importedIsString && importedText === s.localName
        ? `${prefix}${importedText}`
        : `${prefix}${importedText} as ${s.localName}`;
    });
    const multiline = rendered.length > 3 || rendered.join(', ').length > 60;
    if (multiline) {
      parts.push(`{\n  ${rendered.join(',\n  ')},\n}`);
    } else {
      parts.push(`{ ${rendered.join(', ')} }`);
    }
  }

  return `import ${typePrefix}${parts.join(', ')} from ${specText}${attrSuffix};`;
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
        stmt.type === 'TSDeclareFunction' ||
        stmt.type === 'ClassDeclaration' ||
        stmt.type === 'TSEnumDeclaration' ||
        stmt.type === 'TSInterfaceDeclaration' ||
        stmt.type === 'TSTypeAliasDeclaration' ||
        stmt.type === 'TSModuleDeclaration') &&
      stmt.id?.type === 'Identifier'
    ) {
      out.add(stmt.id.name);
    }
  }
}

function collectHoistedVarDecls(root, out) {
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (typeof node.type !== 'string') return;
    if (
      node.type === 'FunctionDeclaration' ||
      node.type === 'FunctionExpression' ||
      node.type === 'ArrowFunctionExpression' ||
      node.type === 'ObjectMethod' ||
      node.type === 'ClassMethod' ||
      node.type === 'StaticBlock' ||
      node.type === 'TSModuleBlock'
    ) {
      return;
    }
    if (node.type === 'VariableDeclaration' && node.kind === 'var') {
      for (const decl of node.declarations ?? []) {
        collectPatternNames(decl.id, out);
      }
      return;
    }
    for (const key of Object.keys(node)) {
      if (SKIP_CHILD_KEYS.has(key)) continue;
      walk(node[key]);
    }
  };
  walk(root);
}

function collectAllIdentifiers(root) {
  const names = new Set();
  const walk = (node, parent, key) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, parent, key);
      return;
    }
    if (node.type === 'Identifier' || node.type === 'JSXIdentifier') {
      const isNonBindingKey =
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
        (parent?.type === 'ImportSpecifier' && key === 'imported') ||
        (parent?.type === 'ExportSpecifier' && key === 'exported') ||
        (parent?.type === 'TSQualifiedName' && key === 'right') ||
        (parent?.type === 'JSXAttribute' && key === 'name') ||
        (parent?.type === 'JSXMemberExpression' && key === 'property');
      if (!isNonBindingKey) {
        names.add(node.name);
      }
    }
    for (const childKey of Object.keys(node)) {
      if (SKIP_CHILD_KEYS.has(childKey)) continue;
      walk(node[childKey], node, childKey);
    }
  };
  walk(root, null, null);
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
    ((parent?.type === 'TSFunctionType' ||
      parent?.type === 'TSConstructorType' ||
      parent?.type === 'TSMethodSignature' ||
      parent?.type === 'TSCallSignatureDeclaration' ||
      parent?.type === 'TSConstructSignatureDeclaration') &&
      (key === 'params' || key === 'parameters')) ||
    ((parent?.type === 'VariableDeclarator' ||
      parent?.type === 'FunctionDeclaration' ||
      parent?.type === 'FunctionExpression' ||
      parent?.type === 'TSDeclareFunction' ||
      parent?.type === 'ClassDeclaration' ||
      parent?.type === 'ClassExpression' ||
      parent?.type === 'TSInterfaceDeclaration' ||
      parent?.type === 'TSTypeAliasDeclaration' ||
      parent?.type === 'TSEnumDeclaration' ||
      parent?.type === 'TSEnumMember' ||
      parent?.type === 'TSModuleDeclaration') &&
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

function collectInferTypeNames(node, out = new Set()) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) collectInferTypeNames(item, out);
    return out;
  }
  if (typeof node.type !== 'string') return out;
  if (node.type === 'TSConditionalType') return out;
  if (node.type === 'TSInferType' && node.typeParameter) {
    const tpName = node.typeParameter.name;
    if (typeof tpName === 'string') out.add(tpName);
    else if (tpName?.type === 'Identifier') out.add(tpName.name);
    return out;
  }
  for (const childKey of Object.keys(node)) {
    if (SKIP_CHILD_KEYS.has(childKey)) continue;
    collectInferTypeNames(node[childKey], out);
  }
  return out;
}

function collectScopeBindings(node) {
  const createsScope =
    node.type === 'BlockStatement' ||
    node.type === 'StaticBlock' ||
    node.type === 'TSModuleBlock' ||
    node.type === 'ForStatement' ||
    node.type === 'ForInStatement' ||
    node.type === 'ForOfStatement' ||
    node.type === 'SwitchStatement' ||
    node.type === 'FunctionDeclaration' ||
    node.type === 'FunctionExpression' ||
    node.type === 'ArrowFunctionExpression' ||
    node.type === 'ObjectMethod' ||
    node.type === 'ClassMethod' ||
    node.type === 'TSDeclareFunction' ||
    node.type === 'TSDeclareMethod' ||
    node.type === 'CatchClause' ||
    node.type === 'TSTypeAliasDeclaration' ||
    node.type === 'TSInterfaceDeclaration' ||
    node.type === 'ClassDeclaration' ||
    node.type === 'ClassExpression' ||
    node.type === 'TSFunctionType' ||
    node.type === 'TSConstructorType' ||
    node.type === 'TSMethodSignature' ||
    node.type === 'TSCallSignatureDeclaration' ||
    node.type === 'TSConstructSignatureDeclaration' ||
    node.type === 'TSMappedType';

  if (!createsScope) return null;

  const nextScope = new Set();
  if (node.type === 'BlockStatement') {
    collectBlockDecls(node.body, nextScope);
  }
  if (node.type === 'StaticBlock' || node.type === 'TSModuleBlock') {
    collectBlockDecls(node.body, nextScope);
    collectHoistedVarDecls(node.body, nextScope);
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
    node.type === 'ClassMethod' ||
    node.type === 'TSDeclareFunction' ||
    node.type === 'TSDeclareMethod'
  ) {
    if (node.id?.type === 'Identifier') nextScope.add(node.id.name);
    for (const p of node.params ?? []) collectPatternNames(p, nextScope);
    if (node.body) collectHoistedVarDecls(node.body, nextScope);
  }
  for (const tp of node.typeParameters?.params ?? []) {
    if (typeof tp.name === 'string') nextScope.add(tp.name);
    else if (tp.name?.type === 'Identifier') nextScope.add(tp.name.name);
  }
  if (node.type === 'TSMappedType' && node.typeParameter) {
    const tpName = node.typeParameter.name;
    if (typeof tpName === 'string') nextScope.add(tpName);
    else if (tpName?.type === 'Identifier') nextScope.add(tpName.name);
  }
  if (node.type === 'CatchClause' && node.param) {
    collectPatternNames(node.param, nextScope);
  }
  return nextScope;
}

function walkWithScopes(program, onNode) {
  const scopes = [new Set()];
  const ancestors = [];
  let stopped = false;
  const isShadowed = (name) => {
    for (let i = scopes.length - 1; i >= 1; i -= 1) {
      if (scopes[i].has(name)) return true;
    }
    return false;
  };
  const ctx = {
    ancestors,
    isShadowed,
    stop: () => {
      stopped = true;
    },
  };

  const walk = (node, parent, key) => {
    if (stopped || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, parent, key);
      return;
    }
    if (typeof node.type !== 'string' || node.type === 'ImportDeclaration') {
      return;
    }
    onNode(node, parent, key, ctx);
    if (stopped || node.type === 'JSXIdentifier') return;

    if (node.type === 'TSConditionalType') {
      ancestors.push({ key, node });
      walk(node.checkType, node, 'checkType');
      walk(node.extendsType, node, 'extendsType');
      const inferNames = collectInferTypeNames(node.extendsType);
      if (inferNames.size > 0) {
        scopes.push(inferNames);
        walk(node.trueType, node, 'trueType');
        scopes.pop();
      } else {
        walk(node.trueType, node, 'trueType');
      }
      walk(node.falseType, node, 'falseType');
      ancestors.pop();
      return;
    }

    const nextScope = collectScopeBindings(node);
    ancestors.push({ key, node });
    if (nextScope) {
      scopes.push(nextScope);
      for (const childKey of Object.keys(node)) {
        if (SKIP_CHILD_KEYS.has(childKey)) continue;
        walk(node[childKey], node, childKey);
      }
      scopes.pop();
    } else {
      for (const childKey of Object.keys(node)) {
        if (SKIP_CHILD_KEYS.has(childKey)) continue;
        walk(node[childKey], node, childKey);
      }
    }
    ancestors.pop();
  };

  walk(program, null, null);
}

function isJsxTagReference(node, parent, key) {
  return (
    node.type === 'JSXIdentifier' &&
    (((parent?.type === 'JSXOpeningElement' ||
      parent?.type === 'JSXClosingElement') &&
      key === 'name') ||
      (parent?.type === 'JSXMemberExpression' && key === 'object'))
  );
}

function collectIdentifierUsageKinds(program) {
  const usage = new Map();
  const mark = (name, kind) => {
    let entry = usage.get(name);
    if (!entry) {
      entry = { usedAsType: false, usedAsValue: false };
      usage.set(name, entry);
    }
    if (kind === 'type') entry.usedAsType = true;
    else entry.usedAsValue = true;
  };

  walkWithScopes(program, (node, parent, key, { ancestors, isShadowed }) => {
    if (isJsxTagReference(node, parent, key)) {
      if (!isShadowed(node.name)) mark(node.name, 'value');
      return;
    }
    if (node.type !== 'Identifier') return;
    if (
      !isShadowed(node.name) &&
      !isNonReferenceIdentifier(node, parent, key)
    ) {
      if (parent?.type === 'ExportSpecifier' && key === 'local') {
        const exportDecl = ancestors.length >= 2 ? ancestors.at(-2).node : null;
        const isTypeExport =
          parent.exportKind === 'type' || exportDecl?.exportKind === 'type';
        mark(node.name, isTypeExport ? 'type' : 'value');
      } else if (parent?.type === 'TSTypeQuery' && key === 'exprName') {
        mark(node.name, 'value');
      } else if (
        (parent?.type === 'TSTypeReference' && key === 'typeName') ||
        ((parent?.type === 'TSInterfaceHeritage' ||
          parent?.type === 'TSExpressionWithTypeArguments') &&
          key === 'expression')
      ) {
        mark(node.name, 'type');
      } else if (parent?.type === 'TSQualifiedName' && key === 'left') {
        let ancIdx = ancestors.length - 1;
        while (
          ancIdx >= 0 &&
          ancestors[ancIdx].node.type === 'TSQualifiedName'
        ) {
          ancIdx -= 1;
        }
        const owner = ancIdx >= 0 ? ancestors[ancIdx].node : null;
        mark(node.name, owner?.type === 'TSTypeQuery' ? 'value' : 'type');
      } else {
        mark(node.name, 'value');
      }
    }
  });
  return usage;
}

function isTargetShadowedAtReferences(
  program,
  sourceLocalName,
  targetLocalName
) {
  const targetRoot = targetLocalName.split('.')[0];
  let shadowedAtRef = false;
  walkWithScopes(program, (node, parent, key, { isShadowed, stop }) => {
    const isRef =
      isJsxTagReference(node, parent, key) ||
      (node.type === 'Identifier' &&
        !isNonReferenceIdentifier(node, parent, key));
    if (
      isRef &&
      node.name === sourceLocalName &&
      !isShadowed(sourceLocalName) &&
      isShadowed(targetRoot)
    ) {
      shadowedAtRef = true;
      stop();
    }
  });
  return shadowedAtRef;
}

function canSafelyStripLocal(program, localName) {
  let safe = true;
  walkWithScopes(program, (node, parent, key, { isShadowed, stop }) => {
    if (
      isJsxTagReference(node, parent, key) &&
      node.name === localName &&
      !isShadowed(localName)
    ) {
      safe = false;
      stop();
      return;
    }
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
        stop();
      }
    }
  });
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
  const usageKinds = collectIdentifierUsageKinds(ast.program);
  const edits = [];
  const localRenames = new Map();
  const strippedLocals = new Set();
  const namespaceImports = new Set();
  const removedStmts = new Set();

  // Track renamed imported names already bound in this module so e.g.
  // PlateContent + ContentRootPortalView share one PlateView binding.
  const moduleRenamedTargets = new Map();

  // Pre-collect local names referenced in local `export { X }` statements so
  // colliding namespace rewrites can emit a valid identifier binding if re-exported.
  const locallyExportedNames = new Set();
  for (const stmt of ast.program.body) {
    if (stmt.type === 'ExportNamedDeclaration' && !stmt.source) {
      for (const spec of stmt.specifiers ?? []) {
        if (
          spec.type === 'ExportSpecifier' &&
          spec.local?.type === 'Identifier'
        ) {
          locallyExportedNames.add(spec.local.name);
        }
      }
    }
  }

  // Pre-register non-renamed Plate imports so importing both `PlateView` and
  // `PlateContent` from the same module reuses `PlateView` without a fake collision.
  for (const stmt of ast.program.body) {
    if (stmt.type !== 'ImportDeclaration' || !stmt.source) continue;
    const rawSpec = stmt.source.value;
    if (!isPlateFamilySpecifier(rawSpec)) continue;
    const nextSpec = rewriteModuleSpecifier(rawSpec);
    for (const spec of stmt.specifiers ?? []) {
      if (spec.type !== 'ImportSpecifier') continue;
      const importedName =
        spec.imported.type === 'Identifier'
          ? spec.imported.name
          : spec.imported.value;
      if (STRIPPED_IMPORTS.has(importedName)) continue;
      if (lookupSymbolRename(importedName)) continue;
      const localName = spec.local.name;
      const isType = stmt.importKind === 'type' || spec.importKind === 'type';
      const targetKey = `${nextSpec}::${importedName}`;
      const prev = moduleRenamedTargets.get(targetKey);
      if (!prev || (prev.isType && !isType)) {
        moduleRenamedTargets.set(targetKey, {
          isType,
          localName,
          specRef: null,
          stmt,
        });
      }
    }
  }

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
    const deferredAliases = [];
    const seenNamed = new Map();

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
        const importedIsString = spec.imported.type === 'StringLiteral';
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

        const renamed = lookupSymbolRename(importedName);
        let nextImported = importedName;
        let nextImportedText = formatModuleExportName(
          importedName,
          spec.imported,
          source
        );
        let nextImportedIsString = importedIsString;
        let nextLocal = localName;

        if (renamed) {
          nextImported = renamed;
          nextImportedText = formatModuleExportName(renamed, null, source);
          nextImportedIsString = false;
          importChanged = true;
          if (importedName === localName) {
            const usage = usageKinds.get(localName);
            const effectiveIsType =
              isType ||
              TYPE_ONLY_LEGACY_SYMBOLS.has(importedName) ||
              Boolean(usage?.usedAsType && !usage?.usedAsValue);
            const targetKey = `${nextSpec}::${renamed}`;
            const existingTarget = moduleRenamedTargets.get(targetKey);
            let mergedIntoExisting = false;
            let forceFreshAlias = false;
            if (existingTarget) {
              const targetShadowed = isTargetShadowedAtReferences(
                ast.program,
                localName,
                existingTarget.localName
              );
              if (targetShadowed) {
                forceFreshAlias = true;
              } else if (!existingTarget.isType || effectiveIsType) {
                if (
                  locallyExportedNames.has(localName) &&
                  existingTarget.localName.includes('.')
                ) {
                  const alias = pickUniqueLocalName(renamed, usedIdentifiers);
                  if (effectiveIsType) {
                    deferredAliases.push(
                      `type ${alias} = ${existingTarget.localName};`
                    );
                  } else {
                    deferredAliases.push(
                      `const ${alias} = ${existingTarget.localName};`
                    );
                    if (usage?.usedAsType) {
                      deferredAliases.push(
                        `type ${alias} = ${existingTarget.localName};`
                      );
                    }
                  }
                  localRenames.set(localName, alias);
                } else {
                  localRenames.set(localName, existingTarget.localName);
                }
                mergedIntoExisting = true;
              } else if (
                existingTarget.stmt === stmt &&
                stmt.importKind !== 'type' &&
                existingTarget.specRef
              ) {
                existingTarget.specRef.isType = false;
                existingTarget.isType = false;
                localRenames.set(localName, existingTarget.localName);
                mergedIntoExisting = true;
              }
            }
            if (mergedIntoExisting) {
              continue;
            }
            if (forceFreshAlias) {
              nextLocal = pickUniqueLocalName(renamed, usedIdentifiers);
              localRenames.set(localName, nextLocal);
            } else if (usedIdentifiers.has(renamed)) {
              const collisionSpec = {
                effectiveIsType,
                importedName: nextImported,
                isType,
                origLocalName: localName,
                usedAsType: Boolean(usage?.usedAsType),
              };
              collidingSpecs.push(collisionSpec);
              continue;
            } else {
              usedIdentifiers.add(renamed);
              nextLocal = renamed;
              localRenames.set(localName, nextLocal);
            }
          } else {
            const aliasTarget = lookupLocalAliasRename(localName);
            if (aliasTarget) {
              nextLocal = pickUniqueLocalName(aliasTarget, usedIdentifiers);
              localRenames.set(localName, nextLocal);
            }
          }
        } else if (importedName !== localName) {
          const aliasTarget = lookupLocalAliasRename(localName);
          if (aliasTarget) {
            nextLocal = pickUniqueLocalName(aliasTarget, usedIdentifiers);
            importChanged = true;
            localRenames.set(localName, nextLocal);
          }
        }

        const dedupeKey = `${nextImported}::${nextLocal}`;
        const existingSpec = seenNamed.get(dedupeKey);
        if (existingSpec) {
          if (existingSpec.isType && !isType && stmt.importKind !== 'type') {
            existingSpec.isType = false;
          }
          importChanged = true;
          continue;
        }
        const specObj = {
          importedIsString: nextImportedIsString,
          importedName: nextImported,
          importedText: nextImportedText,
          isType,
          kind: 'ImportSpecifier',
          localName: nextLocal,
        };
        seenNamed.set(dedupeKey, specObj);
        kept.push(specObj);
        const targetKey = `${nextSpec}::${nextImported}`;
        const prev = moduleRenamedTargets.get(targetKey);
        if (
          !prev ||
          (prev.stmt === stmt && prev.specRef === null) ||
          (prev.isType && !isType)
        ) {
          moduleRenamedTargets.set(targetKey, {
            isType,
            localName: nextLocal,
            specRef: specObj,
            stmt,
          });
        }
      }
    }

    if (!importChanged) continue;

    if (
      kept.length === 0 &&
      collidingSpecs.length === 0 &&
      deferredAliases.length === 0
    ) {
      let { end } = stmt;
      if (source[end] === '\r' && source[end + 1] === '\n') end += 2;
      else if (source[end] === '\n') end += 1;
      removedStmts.add(stmt);
      edits.push({ end, start: stmt.start, text: '' });
    } else {
      const quote = source.slice(stmt.source.start, stmt.source.end);
      const specText = quoteLike(quote, nextSpec);
      const attrSuffix = extractImportAttributesSuffix(stmt, source);
      const chunks = [];
      if (kept.length > 0) {
        chunks.push(formatImportDeclaration(stmt, source, nextSpec, kept));
      }
      if (collidingSpecs.length > 0) {
        const allTypeOnly =
          stmt.importKind === 'type' ||
          collidingSpecs.every((s) => s.effectiveIsType);
        const nsBase = allTypeOnly ? 'PlateTypes' : 'PlateModule';
        const nsName = pickUniqueLocalName(nsBase, usedIdentifiers);
        const importPrefix = allTypeOnly ? 'import type' : 'import';
        chunks.push(
          `${importPrefix} * as ${nsName} from ${specText}${attrSuffix};`
        );
        for (const s of collidingSpecs) {
          const qualified = `${nsName}.${s.importedName}`;
          let resolvedTarget = qualified;
          if (locallyExportedNames.has(s.origLocalName)) {
            const alias = pickUniqueLocalName(s.importedName, usedIdentifiers);
            if (s.effectiveIsType) {
              chunks.push(`type ${alias} = ${qualified};`);
            } else {
              chunks.push(`const ${alias} = ${qualified};`);
              if (s.usedAsType) {
                chunks.push(`type ${alias} = ${qualified};`);
              }
            }
            resolvedTarget = alias;
          }
          localRenames.set(s.origLocalName, resolvedTarget);
          const targetKey = `${nextSpec}::${s.importedName}`;
          const prev = moduleRenamedTargets.get(targetKey);
          if (!prev || (prev.isType && !s.effectiveIsType)) {
            moduleRenamedTargets.set(targetKey, {
              isType: allTypeOnly || s.effectiveIsType,
              localName: qualified,
              specRef: null,
              stmt,
            });
          }
        }
      }
      if (deferredAliases.length > 0) {
        chunks.push(...deferredAliases);
      }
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
  const ancestors = [];
  const isShadowed = (name) => {
    for (let i = scopes.length - 1; i >= 1; i -= 1) {
      if (scopes[i].has(name)) return true;
    }
    return false;
  };

  const isLeftmostInParent = (child, p, k) => {
    if (!p) return false;
    if (
      (p.type === 'MemberExpression' ||
        p.type === 'OptionalMemberExpression') &&
      k === 'object'
    ) {
      return true;
    }
    if (
      (p.type === 'CallExpression' || p.type === 'OptionalCallExpression') &&
      k === 'callee'
    ) {
      return true;
    }
    if (p.type === 'TaggedTemplateExpression' && k === 'tag') return true;
    if (
      (p.type === 'BinaryExpression' ||
        p.type === 'LogicalExpression' ||
        p.type === 'AssignmentExpression') &&
      k === 'left'
    ) {
      return true;
    }
    if (p.type === 'ConditionalExpression' && k === 'test') return true;
    if (p.type === 'UpdateExpression' && k === 'argument' && !p.prefix) {
      return true;
    }
    if (
      p.type === 'SequenceExpression' &&
      k === 'expressions' &&
      p.expressions?.[0] === child
    ) {
      return true;
    }
    if (
      (p.type === 'TSAsExpression' ||
        p.type === 'TSSatisfiesExpression' ||
        p.type === 'TSNonNullExpression' ||
        p.type === 'TSInstantiationExpression' ||
        p.type === 'TSTypeAssertion') &&
      k === 'expression'
    ) {
      return true;
    }
    return false;
  };

  const isUnparenthesizedOptionalChain = (expr) => {
    let cur = expr;
    let isRoot = true;
    while (cur && (isRoot || !cur.extra?.parenthesized)) {
      isRoot = false;
      if (
        cur.type === 'OptionalMemberExpression' ||
        cur.type === 'OptionalCallExpression'
      ) {
        return true;
      }
      if (cur.type === 'MemberExpression') {
        cur = cur.object;
      } else if (cur.type === 'CallExpression') {
        cur = cur.callee;
      } else if (TRANSPARENT_TS_WRAPPERS.has(cur.type)) {
        cur = cur.expression;
      } else {
        break;
      }
    }
    return false;
  };

  const containsUnparenthesizedCallOrOptional = (expr) => {
    let cur = expr;
    let isRoot = true;
    while (cur && (isRoot || !cur.extra?.parenthesized)) {
      isRoot = false;
      if (
        cur.type === 'CallExpression' ||
        cur.type === 'OptionalCallExpression' ||
        cur.type === 'OptionalMemberExpression'
      ) {
        return true;
      }
      if (cur.type === 'MemberExpression') {
        cur = cur.object;
      } else if (TRANSPARENT_TS_WRAPPERS.has(cur.type)) {
        cur = cur.expression;
      } else {
        break;
      }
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
        let anyRenamed = false;
        const specsOut = [];
        const seenExported = new Map();
        const isTypeDecl = node.exportKind === 'type';
        for (const spec of node.specifiers ?? []) {
          if (spec.type !== 'ExportSpecifier') continue;
          const origLocal =
            spec.local?.type === 'Identifier'
              ? spec.local.name
              : spec.local?.value;
          const origExported =
            spec.exported?.type === 'Identifier'
              ? spec.exported.name
              : spec.exported?.value;
          const isShorthand =
            spec.local.start === spec.exported.start &&
            spec.local.end === spec.exported.end;
          const renamed = lookupSymbolRename(origLocal);
          if (renamed) anyRenamed = true;
          const nextLocal = renamed ?? origLocal;
          const nextExported = renamed && isShorthand ? renamed : origExported;
          const localText = renamed
            ? formatModuleExportName(nextLocal, null, source)
            : formatModuleExportName(nextLocal, spec.local, source);
          const exportedIsString =
            !(renamed && isShorthand) &&
            spec.exported?.type === 'StringLiteral';
          const exportedText =
            renamed && isShorthand
              ? formatModuleExportName(nextExported, null, source)
              : formatModuleExportName(nextExported, spec.exported, source);
          const localIsString =
            !renamed && spec.local?.type === 'StringLiteral';
          const isType = isTypeDecl || spec.exportKind === 'type';
          const existing = seenExported.get(nextExported);
          if (existing) {
            if (existing.isType && !isType && !isTypeDecl) {
              existing.isType = false;
            }
            anyRenamed = true;
            continue;
          }
          const entry = {
            exportedIsString,
            exportedName: nextExported,
            exportedText,
            isType,
            localIsString,
            localName: nextLocal,
            localText,
          };
          seenExported.set(nextExported, entry);
          specsOut.push(entry);
        }
        if (anyRenamed) {
          const rendered = specsOut.map((s) => {
            const prefix = !isTypeDecl && s.isType ? 'type ' : '';
            return !s.localIsString &&
              !s.exportedIsString &&
              s.localText === s.exportedText
              ? `${prefix}${s.localText}`
              : `${prefix}${s.localText} as ${s.exportedText}`;
          });
          const typePrefix = isTypeDecl ? 'type ' : '';
          const quote = source.slice(node.source.start, node.source.end);
          const specText = quoteLike(quote, nextSpec);
          const attrSuffix = extractImportAttributesSuffix(node, source);
          // Replace the full export declaration (superseding any source-only edit pushed above).
          if (nextSpec !== rawSpec) edits.pop();
          edits.push({
            end: node.end,
            start: node.start,
            text: `export ${typePrefix}{ ${rendered.join(', ')} } from ${specText}${attrSuffix};`,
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
      const renamedQualifier =
        isPlateFamilySpecifier(rawSpec) && node.qualifier?.type === 'Identifier'
          ? lookupSymbolRename(node.qualifier.name)
          : null;
      if (renamedQualifier) {
        edits.push({
          end: node.qualifier.end,
          start: node.qualifier.start,
          text: renamedQualifier,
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
      node.property?.type === 'Identifier'
    ) {
      const renamedProp = lookupSymbolRename(node.property.name);
      if (renamedProp) {
        edits.push({
          end: node.property.end,
          start: node.property.start,
          text: renamedProp,
        });
      }
    }

    if (
      node.type === 'JSXMemberExpression' &&
      node.object?.type === 'JSXIdentifier' &&
      namespaceImports.has(node.object.name) &&
      !isShadowed(node.object.name) &&
      node.property?.type === 'JSXIdentifier'
    ) {
      const renamedProp = lookupSymbolRename(node.property.name);
      if (renamedProp) {
        edits.push({
          end: node.property.end,
          start: node.property.start,
          text: renamedProp,
        });
      }
    }

    if (
      node.type === 'TSQualifiedName' &&
      node.left?.type === 'Identifier' &&
      namespaceImports.has(node.left.name) &&
      !isShadowed(node.left.name) &&
      node.right?.type === 'Identifier'
    ) {
      const renamedRight = lookupSymbolRename(node.right.name);
      if (renamedRight) {
        edits.push({
          end: node.right.end,
          start: node.right.start,
          text: renamedRight,
        });
      }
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
        let inner = node.arguments[0];
        while (
          inner.type === 'CallExpression' &&
          inner.callee?.type === 'Identifier' &&
          strippedLocals.has(inner.callee.name) &&
          !isShadowed(inner.callee.name) &&
          inner.arguments?.length === 1 &&
          inner.arguments[0]?.type !== 'SpreadElement'
        ) {
          inner = inner.arguments[0];
        }
        const ATOMIC_INNER = new Set([
          'ArrayExpression',
          'BooleanLiteral',
          'CallExpression',
          'Identifier',
          'MemberExpression',
          'NullLiteral',
          'ObjectExpression',
          'OptionalCallExpression',
          'OptionalMemberExpression',
          'ParenthesizedExpression',
          'StringLiteral',
          'TemplateLiteral',
          'ThisExpression',
        ]);
        const NEEDS_PARENS_PARENT = new Set([
          'AssignmentExpression',
          'AwaitExpression',
          'BinaryExpression',
          'CallExpression',
          'ConditionalExpression',
          'LogicalExpression',
          'MemberExpression',
          'NewExpression',
          'OptionalCallExpression',
          'OptionalMemberExpression',
          'TSAsExpression',
          'TSInstantiationExpression',
          'TSNonNullExpression',
          'TSSatisfiesExpression',
          'TaggedTemplateExpression',
          'UnaryExpression',
          'UpdateExpression',
        ]);

        // Walk up the ancestor chain while `cur` stays at the leftmost position
        // without intervening source parentheses.
        let topNode = node;
        let topParent = parent;
        let topKey = key;
        let topParentAncIdx = ancestors.length - 1;
        let inNewCallee = false;
        for (let idx = ancestors.length - 1; idx >= 0; idx -= 1) {
          const anc = ancestors[idx];
          if (topNode.extra?.parenthesized) break;
          if (anc.node.type === 'NewExpression' && topKey === 'callee') {
            inNewCallee = true;
            break;
          }
          if (
            !isLeftmostInParent(topNode, anc.node, topKey) &&
            anc.node.type !== 'ExpressionStatement' &&
            anc.node.type !== 'ArrowFunctionExpression' &&
            anc.node.type !== 'ExportDefaultDeclaration'
          ) {
            break;
          }
          topParent = anc.node;
          topParentAncIdx = idx;
          if (
            anc.node.type === 'ExpressionStatement' ||
            anc.node.type === 'ArrowFunctionExpression' ||
            anc.node.type === 'ExportDefaultDeclaration'
          ) {
            break;
          }
          topNode = anc.node;
          topKey = anc.key;
        }

        const isLeftmostOfStmt =
          !topNode.extra?.parenthesized &&
          topParent?.type === 'ExpressionStatement' &&
          topKey === 'expression';
        const isLeftmostOfArrowBody =
          !topNode.extra?.parenthesized &&
          topParent?.type === 'ArrowFunctionExpression' &&
          topKey === 'body';
        const isLeftmostOfExportDefault =
          !topNode.extra?.parenthesized &&
          topParent?.type === 'ExportDefaultDeclaration' &&
          topKey === 'declaration';

        const innerIsSequence = inner.type === 'SequenceExpression';
        const needsArrowObjParens =
          isLeftmostOfArrowBody && inner.type === 'ObjectExpression';
        const needsStmtStartParens =
          isLeftmostOfStmt &&
          (inner.type === 'ObjectExpression' ||
            inner.type === 'FunctionExpression' ||
            inner.type === 'ClassExpression' ||
            (inner.type === 'Identifier' &&
              inner.name === 'let' &&
              parent?.type === 'MemberExpression' &&
              parent.computed));
        const needsExportDefaultParens =
          isLeftmostOfExportDefault &&
          (inner.type === 'FunctionExpression' ||
            inner.type === 'ClassExpression');
        const needsForOfAsyncParens =
          parent?.type === 'ForOfStatement' &&
          key === 'left' &&
          !node.extra?.parenthesized &&
          inner.type === 'Identifier' &&
          inner.name === 'async';
        const needsNewCalleeParens =
          inNewCallee && containsUnparenthesizedCallOrOptional(inner);

        // Walk past transparent TS expression wrappers to find the true runtime consumer
        // of an unparenthesized optional chain (e.g. `withPlite(a?.b)!.c`, `withPlite(a?.b)!`tag``).
        let optCur = node;
        let optParent = parent;
        let optKey = key;
        let optAncIdx = ancestors.length - 1;
        while (
          optParent &&
          !optCur.extra?.parenthesized &&
          TRANSPARENT_TS_WRAPPERS.has(optParent.type) &&
          optKey === 'expression'
        ) {
          optCur = optParent;
          optKey = ancestors[optAncIdx]?.key;
          optAncIdx -= 1;
          optParent = optAncIdx >= 0 ? ancestors[optAncIdx].node : null;
        }
        const needsOptionalChainParens =
          isUnparenthesizedOptionalChain(inner) &&
          !optCur.extra?.parenthesized &&
          ((optParent?.type === 'TaggedTemplateExpression' &&
            optKey === 'tag') ||
            (optParent?.type === 'MemberExpression' && optKey === 'object') ||
            (optParent?.type === 'CallExpression' && optKey === 'callee') ||
            (optParent?.type === 'NewExpression' && optKey === 'callee') ||
            (optParent?.type === 'TSInstantiationExpression' &&
              optKey === 'expression') ||
            inNewCallee);
        const needsAsiReturnParens =
          (parent?.type === 'ReturnStatement' ||
            parent?.type === 'ThrowStatement' ||
            parent?.type === 'YieldExpression') &&
          /[\r\n]/u.test(source.slice(node.start, inner.start));
        const wrapParens =
          innerIsSequence ||
          needsArrowObjParens ||
          needsStmtStartParens ||
          needsExportDefaultParens ||
          needsForOfAsyncParens ||
          needsNewCalleeParens ||
          needsOptionalChainParens ||
          needsAsiReturnParens ||
          (parent &&
            NEEDS_PARENS_PARENT.has(parent.type) &&
            !ATOMIC_INNER.has(inner.type));

        let leadingPrefix = '';
        if (isLeftmostOfStmt && !node.extra?.parenthesized) {
          const firstResultChar = wrapParens
            ? '('
            : (source.slice(inner.start, inner.end).trimStart()[0] ?? '');
          if (
            firstResultChar === '(' ||
            firstResultChar === '[' ||
            firstResultChar === '`' ||
            firstResultChar === '/' ||
            firstResultChar === '+' ||
            firstResultChar === '-' ||
            firstResultChar === '<'
          ) {
            const stmtListParent =
              topParentAncIdx > 0 ? ancestors[topParentAncIdx - 1].node : null;
            if (
              stmtListParent &&
              STATEMENT_LIST_PARENTS.has(stmtListParent.type)
            ) {
              const stmtList =
                stmtListParent.type === 'SwitchCase'
                  ? stmtListParent.consequent
                  : stmtListParent.body;
              const stmtIdx = Array.isArray(stmtList)
                ? stmtList.indexOf(topParent)
                : -1;
              let prevStmt = null;
              for (let sIdx = stmtIdx - 1; sIdx >= 0; sIdx -= 1) {
                const cand = stmtList[sIdx];
                if (!removedStmts.has(cand)) {
                  prevStmt = cand;
                  break;
                }
              }
              if (
                prevStmt &&
                source[prevStmt.end - 1] !== ';' &&
                !isBlockTerminatedStatement(prevStmt)
              ) {
                leadingPrefix = ';';
              }
            }
          }
        }

        edits.push({
          end: inner.start,
          start: node.start,
          text: `${leadingPrefix}${wrapParens ? '(' : ''}`,
        });
        edits.push({
          end: node.end,
          start: inner.end,
          text: wrapParens ? ')' : '',
        });
        if (wrapParens || node.extra?.parenthesized) {
          const barrier = {
            extra: { parenthesized: true },
            type: 'ParenthesizedExpression',
          };
          ancestors.push({ key, node: barrier });
          visit(inner, barrier, 'expression');
          ancestors.pop();
        } else {
          visit(inner, parent, key);
        }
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

    if (node.type === 'TSConditionalType') {
      ancestors.push({ key, node });
      visit(node.checkType, node, 'checkType');
      visit(node.extendsType, node, 'extendsType');
      const inferNames = collectInferTypeNames(node.extendsType);
      if (inferNames.size > 0) {
        scopes.push(inferNames);
        visit(node.trueType, node, 'trueType');
        scopes.pop();
      } else {
        visit(node.trueType, node, 'trueType');
      }
      visit(node.falseType, node, 'falseType');
      ancestors.pop();
      return;
    }

    const nextScope = collectScopeBindings(node);
    ancestors.push({ key, node });
    if (nextScope) {
      scopes.push(nextScope);
      for (const childKey of Object.keys(node)) {
        if (SKIP_CHILD_KEYS.has(childKey)) continue;
        visit(node[childKey], node, childKey);
      }
      scopes.pop();
      ancestors.pop();
      return;
    }

    for (const childKey of Object.keys(node)) {
      if (SKIP_CHILD_KEYS.has(childKey)) continue;
      visit(node[childKey], node, childKey);
    }
    ancestors.pop();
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
