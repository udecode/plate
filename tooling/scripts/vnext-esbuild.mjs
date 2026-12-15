import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

export const BROWSER_DOM_GLOBALS = new Set([
  'CSS',
  'DOMParser',
  'Element',
  'HTMLDivElement',
  'HTMLElement',
  'MutationObserver',
  'Node',
  'Range',
  'Selection',
  'cancelAnimationFrame',
  'document',
  'getComputedStyle',
  'localStorage',
  'location',
  'navigator',
  'requestAnimationFrame',
  'self',
  'sessionStorage',
  'window',
]);

const ALWAYS_FORBIDDEN_TYPE_DOM_GLOBALS = new Set([
  'DOMParser',
  'HTMLDivElement',
  'HTMLElement',
  'MutationObserver',
]);

export function resolveEsbuildStrict(cwd = process.cwd()) {
  const candidates = [
    resolve(cwd, 'package.json'),
    resolve(cwd, 'packages/platejs/package.json'),
    resolve(cwd, 'packages/plitejs/package.json'),
    resolve(cwd, 'benchmarks/cross-editor/fixture/package.json'),
  ];
  for (const cand of candidates) {
    if (!existsSync(cand)) continue;
    const req = createRequire(cand);
    try {
      return req('esbuild');
    } catch {
      try {
        const vitestReq = createRequire(req.resolve('vitest/package.json'));
        const viteReq = createRequire(vitestReq.resolve('vite/package.json'));
        return req(viteReq.resolve('esbuild'));
      } catch {
        // try next candidate
      }
    }
  }
  return null;
}

export function resolveAstParserStrict(cwd = process.cwd()) {
  const candidates = [
    resolve(cwd, 'package.json'),
    resolve(cwd, 'packages/platejs/package.json'),
  ];
  for (const cand of candidates) {
    if (!existsSync(cand)) continue;
    const req = createRequire(cand);
    try {
      const mod = req('@babel/parser');
      if (typeof mod?.parse === 'function') return mod;
    } catch {
      // try next candidate
    }
  }
  return null;
}

function collectPatternNames(pattern, target) {
  if (!pattern || typeof pattern !== 'object') return;
  switch (pattern.type) {
    case 'Identifier': {
      target.add(pattern.name);
      return;
    }
    case 'AssignmentPattern': {
      collectPatternNames(pattern.left, target);
      return;
    }
    case 'RestElement': {
      collectPatternNames(pattern.argument, target);
      return;
    }
    case 'TSParameterProperty': {
      collectPatternNames(pattern.parameter, target);
      return;
    }
    case 'ArrayPattern': {
      for (const el of pattern.elements ?? []) collectPatternNames(el, target);
      return;
    }
    case 'ObjectPattern': {
      for (const prop of pattern.properties ?? []) {
        if (prop.type === 'RestElement') {
          collectPatternNames(prop.argument, target);
        } else if (prop.type === 'ObjectProperty') {
          collectPatternNames(prop.value, target);
        }
      }
      break;
    }
    default: {
      break;
    }
  }
}

function collectStatementDecls(body, scope) {
  if (!Array.isArray(body)) return;
  for (const rawStmt of body) {
    const stmt =
      rawStmt?.type === 'ExportNamedDeclaration' ||
      rawStmt?.type === 'ExportDefaultDeclaration'
        ? rawStmt.declaration
        : rawStmt;
    if (!stmt) continue;
    if (stmt.type === 'VariableDeclaration') {
      for (const decl of stmt.declarations ?? []) {
        collectPatternNames(decl.id, scope);
      }
    } else if (
      (stmt.type === 'FunctionDeclaration' ||
        stmt.type === 'ClassDeclaration' ||
        stmt.type === 'TSInterfaceDeclaration' ||
        stmt.type === 'TSTypeAliasDeclaration' ||
        stmt.type === 'TSEnumDeclaration') &&
      stmt.id?.type === 'Identifier'
    ) {
      scope.add(stmt.id.name);
    } else if (stmt.type === 'ImportDeclaration') {
      for (const spec of stmt.specifiers ?? []) {
        if (spec.local?.type === 'Identifier') scope.add(spec.local.name);
      }
    }
  }
}

function readStaticString(node) {
  if (!node || typeof node !== 'object') return null;
  if (node.type === 'StringLiteral') return node.value;
  if (
    node.type === 'TemplateLiteral' &&
    node.expressions.length === 0 &&
    node.quasis.length === 1
  ) {
    return node.quasis[0]?.value?.cooked ?? node.quasis[0]?.value?.raw ?? null;
  }
  return null;
}

function isGlobalThisExpr(node) {
  let cur = node;
  while (cur && cur.type === 'ParenthesizedExpression') cur = cur.expression;
  return cur?.type === 'Identifier' && cur.name === 'globalThis';
}

function checkGlobalThisObjectPattern(pattern, hits) {
  if (!pattern || pattern.type !== 'ObjectPattern') return;
  for (const prop of pattern.properties ?? []) {
    if (prop.type !== 'ObjectProperty') continue;
    let keyName = null;
    if (!prop.computed && prop.key?.type === 'Identifier') {
      keyName = prop.key.name;
    } else {
      keyName = readStaticString(prop.key);
    }
    if (keyName && BROWSER_DOM_GLOBALS.has(keyName)) {
      const line = prop.loc?.start?.line ?? 0;
      hits.push(`globalThis.{${keyName}} at line ${line}`);
    }
  }
}

function isTypeNode(node) {
  return (
    typeof node?.type === 'string' &&
    node.type.startsWith('TS') &&
    node.type !== 'TSAsExpression' &&
    node.type !== 'TSSatisfiesExpression' &&
    node.type !== 'TSNonNullExpression' &&
    node.type !== 'TSTypeAssertion' &&
    node.type !== 'TSInstantiationExpression' &&
    node.type !== 'TSParameterProperty' &&
    node.type !== 'TSEnumDeclaration' &&
    node.type !== 'TSEnumMember'
  );
}

/**
 * Scans TypeScript/JavaScript source with @babel/parser's real AST and returns
 * any browser DOM global references (including globalThis access, computed indexing,
 * destructuring, and template expressions).
 */
export function findBrowserDomGlobalsInCode(
  parser,
  source,
  filePath = 'file.ts'
) {
  const isTsx = filePath.endsWith('.tsx');
  const isTs = isTsx || filePath.endsWith('.ts') || filePath.endsWith('.mts');
  const plugins = [];
  if (isTs) plugins.push('typescript');
  if (isTsx) plugins.push('jsx');

  const ast = parser.parse(source, {
    allowReturnOutsideFunction: true,
    errorRecovery: false,
    plugins,
    sourceType: 'unambiguous',
  });

  const hits = [];
  const scopes = [new Set()];
  collectStatementDecls(ast.program.body, scopes[0]);

  const isBound = (name) => {
    for (let i = scopes.length - 1; i >= 0; i -= 1) {
      if (scopes[i].has(name)) return true;
    }
    return false;
  };

  const skipChildKeys = new Set([
    'comments',
    'end',
    'extra',
    'leadingComments',
    'loc',
    'start',
    'tokens',
    'trailingComments',
  ]);

  const visit = (node, parent, key, inType, inPattern) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, parent, key, inType, inPattern);
      return;
    }
    if (typeof node.type !== 'string') return;

    const nextInType = inType || isTypeNode(node);

    // Check globalThis.window / globalThis?.document / globalThis["document"]
    if (
      (node.type === 'MemberExpression' ||
        node.type === 'OptionalMemberExpression') &&
      isGlobalThisExpr(node.object)
    ) {
      let propName = null;
      if (!node.computed && node.property?.type === 'Identifier') {
        propName = node.property.name;
      } else if (node.computed) {
        propName = readStaticString(node.property);
      }
      if (propName && BROWSER_DOM_GLOBALS.has(propName)) {
        const line = node.loc?.start?.line ?? 0;
        hits.push(
          node.computed
            ? `globalThis["${propName}"] at line ${line}`
            : `globalThis.${propName} at line ${line}`
        );
      }
    }

    // Check const { document: d } = globalThis
    if (node.type === 'VariableDeclarator' && isGlobalThisExpr(node.init)) {
      checkGlobalThisObjectPattern(node.id, hits);
    }

    // Check ({ window } = globalThis)
    if (
      node.type === 'AssignmentExpression' &&
      node.operator === '=' &&
      isGlobalThisExpr(node.right)
    ) {
      checkGlobalThisObjectPattern(node.left, hits);
    }

    // Check identifier references
    if (node.type === 'Identifier') {
      const { name } = node;
      if (BROWSER_DOM_GLOBALS.has(name) && !inPattern && !isBound(name)) {
        const isPropOrDeclName =
          ((parent?.type === 'MemberExpression' ||
            parent?.type === 'OptionalMemberExpression') &&
            key === 'property' &&
            !parent.computed) ||
          (parent?.type === 'ObjectProperty' &&
            key === 'key' &&
            !parent.computed) ||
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
          parent?.type === 'ImportSpecifier' ||
          parent?.type === 'ImportDefaultSpecifier' ||
          parent?.type === 'ImportNamespaceSpecifier' ||
          (parent?.type === 'ExportSpecifier' && key === 'exported') ||
          parent?.type === 'TSTypeParameter' ||
          (parent?.type === 'TSQualifiedName' && key === 'right') ||
          ((parent?.type === 'LabeledStatement' ||
            parent?.type === 'BreakStatement' ||
            parent?.type === 'ContinueStatement') &&
            key === 'label');

        if (
          !isPropOrDeclName &&
          (!nextInType || ALWAYS_FORBIDDEN_TYPE_DOM_GLOBALS.has(name))
        ) {
          const line = node.loc?.start?.line ?? 0;
          hits.push(`${name} at line ${line}`);
        }
      }
      if (node.typeAnnotation) {
        visit(node.typeAnnotation, node, 'typeAnnotation', true, false);
      }
      return;
    }

    const createsScope =
      node.type === 'BlockStatement' ||
      node.type === 'FunctionDeclaration' ||
      node.type === 'FunctionExpression' ||
      node.type === 'ArrowFunctionExpression' ||
      node.type === 'ObjectMethod' ||
      node.type === 'ClassMethod' ||
      node.type === 'CatchClause' ||
      node.type === 'ForStatement' ||
      node.type === 'ForInStatement' ||
      node.type === 'ForOfStatement';

    if (createsScope) {
      const nextScope = new Set();
      if (node.type === 'BlockStatement') {
        collectStatementDecls(node.body, nextScope);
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
      if (
        (node.type === 'ForStatement' ||
          node.type === 'ForInStatement' ||
          node.type === 'ForOfStatement') &&
        (node.init?.type === 'VariableDeclaration' ||
          node.left?.type === 'VariableDeclaration')
      ) {
        const declList =
          node.init?.type === 'VariableDeclaration' ? node.init : node.left;
        for (const d of declList.declarations ?? []) {
          collectPatternNames(d.id, nextScope);
        }
      }
      scopes.push(nextScope);
      for (const childKey of Object.keys(node)) {
        if (skipChildKeys.has(childKey)) continue;
        const childInPattern =
          inPattern ||
          (childKey === 'params' &&
            (node.type === 'FunctionDeclaration' ||
              node.type === 'FunctionExpression' ||
              node.type === 'ArrowFunctionExpression' ||
              node.type === 'ObjectMethod' ||
              node.type === 'ClassMethod')) ||
          (node.type === 'CatchClause' && childKey === 'param');
        visit(node[childKey], node, childKey, nextInType, childInPattern);
      }
      scopes.pop();
      return;
    }

    for (const childKey of Object.keys(node)) {
      if (skipChildKeys.has(childKey)) continue;
      let childInPattern = inPattern;
      if (childKey === 'typeAnnotation') {
        childInPattern = false;
      } else if (node.type === 'VariableDeclarator' && childKey === 'id') {
        childInPattern = true;
      } else if (node.type === 'AssignmentPattern' && childKey === 'right') {
        childInPattern = false;
      } else if (
        node.type === 'ObjectProperty' &&
        node.computed &&
        childKey === 'key'
      ) {
        childInPattern = false;
      } else if (
        node.type === 'AssignmentExpression' &&
        childKey === 'left' &&
        (node.left?.type === 'ObjectPattern' ||
          node.left?.type === 'ArrayPattern')
      ) {
        childInPattern = true;
      }
      visit(node[childKey], node, childKey, nextInType, childInPattern);
    }
  };

  visit(ast.program, null, null, false, false);
  return hits;
}
