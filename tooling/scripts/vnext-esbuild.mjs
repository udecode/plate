import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

export const BROWSER_DOM_GLOBALS = new Set([
  'CSS',
  'DOMParser',
  'DocumentFragment',
  'Element',
  'HTMLDivElement',
  'HTMLElement',
  'HTMLInputElement',
  'MutationObserver',
  'Node',
  'Range',
  'ResizeObserver',
  'SVGElement',
  'Selection',
  'ShadowRoot',
  'XMLSerializer',
  'cancelAnimationFrame',
  'document',
  'getComputedStyle',
  'getSelection',
  'localStorage',
  'location',
  'matchMedia',
  'requestAnimationFrame',
  'self',
  'sessionStorage',
  'window',
]);

const ALWAYS_FORBIDDEN_TYPE_DOM_GLOBALS = new Set([
  'DOMParser',
  'DocumentFragment',
  'HTMLDivElement',
  'HTMLElement',
  'HTMLInputElement',
  'MutationObserver',
  'ResizeObserver',
  'SVGElement',
  'ShadowRoot',
  'XMLSerializer',
]);

const SAFE_GLOBALTHIS_PROPS = new Set([
  'AbortController',
  'Buffer',
  'TextDecoder',
  'TextEncoder',
  'URL',
  'atob',
  'btoa',
  'clearTimeout',
  'console',
  'crypto',
  'navigator',
  'performance',
  'queueMicrotask',
  'setTimeout',
  'structuredClone',
]);

export function resolveVnextLayout(cwd = process.cwd()) {
  const hasPlite = existsSync(resolve(cwd, 'packages/plitejs/package.json'));
  const hasVnextDir = existsSync(
    resolve(cwd, 'packages/platejs/src/vnext/core/index.ts')
  );
  const isFinalLayout = !hasPlite && !hasVnextDir;
  const vnextRoot = resolve(
    cwd,
    isFinalLayout ? 'packages/platejs/src' : 'packages/platejs/src/vnext'
  );
  return { hasPlite, hasVnextDir, isFinalLayout, vnextRoot };
}

export function resolveEsbuildStrict(cwd = process.cwd()) {
  const candidates = [
    resolve(cwd, 'package.json'),
    resolve(cwd, 'packages/platejs/package.json'),
    resolve(cwd, 'packages/cli/package.json'),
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

export function parseSourceAst(
  parser,
  source,
  filePath = 'file.ts',
  options = {}
) {
  const isTsx = filePath.endsWith('.tsx');
  const isTs = isTsx || filePath.endsWith('.ts') || filePath.endsWith('.mts');
  const plugins = [];
  if (isTs) plugins.push('typescript');
  if (isTsx) plugins.push('jsx');
  return parser.parse(source, {
    allowReturnOutsideFunction: true,
    errorRecovery: false,
    plugins,
    sourceType: 'unambiguous',
    ...options,
  });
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

function collectStatementDecls(body, valueScope, typeScope) {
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
        collectPatternNames(decl.id, valueScope);
      }
    } else if (
      (stmt.type === 'FunctionDeclaration' ||
        stmt.type === 'ClassDeclaration' ||
        stmt.type === 'TSEnumDeclaration') &&
      stmt.id?.type === 'Identifier'
    ) {
      valueScope.add(stmt.id.name);
      typeScope.add(stmt.id.name);
    } else if (
      (stmt.type === 'TSInterfaceDeclaration' ||
        stmt.type === 'TSTypeAliasDeclaration') &&
      stmt.id?.type === 'Identifier'
    ) {
      typeScope.add(stmt.id.name);
    } else if (stmt.type === 'ImportDeclaration') {
      const declIsType = stmt.importKind === 'type';
      for (const spec of stmt.specifiers ?? []) {
        if (spec.local?.type !== 'Identifier') continue;
        const specIsType = declIsType || spec.importKind === 'type';
        typeScope.add(spec.local.name);
        if (!specIsType) valueScope.add(spec.local.name);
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

function unwrapExpr(node) {
  let cur = node;
  while (
    cur &&
    (cur.type === 'ParenthesizedExpression' ||
      cur.type === 'TSAsExpression' ||
      cur.type === 'TSTypeAssertion' ||
      cur.type === 'TSNonNullExpression' ||
      cur.type === 'TSSatisfiesExpression')
  ) {
    cur = cur.expression;
  }
  return cur;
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

const ASCII_LETTER_UNICODE_ESCAPE_RE =
  /\\u(?:00(?:4[1-9a-fA-F]|5[0-9aA]|6[1-9a-fA-F]|7[0-9aA])|\{(?:4[1-9a-fA-F]|5[0-9aA]|6[1-9a-fA-F]|7[0-9aA])\})/;
const DYNAMIC_IMPORT_PRECHECK_RE = new RegExp(
  `\\b(?:import|require)\\s*[(/]|\\bmodule\\s+['"]|${ASCII_LETTER_UNICODE_ESCAPE_RE.source}`
);
const DOM_GLOBAL_PRECHECK_RE = new RegExp(
  `\\b(?:${[...BROWSER_DOM_GLOBALS, 'globalThis', 'eval', 'Function'].join('|')})\\b|${ASCII_LETTER_UNICODE_ESCAPE_RE.source}`
);

/** Returns true if source text might contain browser DOM globals, globalThis, eval, or Function. */
export function mayReferenceBrowserDomGlobals(source) {
  return DOM_GLOBAL_PRECHECK_RE.test(source);
}

/** Extracts all static and dynamic import/export module specifiers from a parsed AST. */
export function extractImportsFromParsedAst(ast, source = null) {
  const specs = [];
  if (source !== null && !DYNAMIC_IMPORT_PRECHECK_RE.test(source)) {
    for (const stmt of ast.program.body) {
      if (
        (stmt.type === 'ImportDeclaration' ||
          stmt.type === 'ExportAllDeclaration' ||
          stmt.type === 'ExportNamedDeclaration') &&
        stmt.source?.type === 'StringLiteral'
      ) {
        specs.push(stmt.source.value);
      }
    }
    return specs;
  }
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (
      (node.type === 'ImportDeclaration' ||
        node.type === 'ExportAllDeclaration' ||
        node.type === 'ExportNamedDeclaration') &&
      node.source?.type === 'StringLiteral'
    ) {
      specs.push(node.source.value);
    } else if (
      node.type === 'CallExpression' &&
      (node.callee?.type === 'Import' ||
        (node.callee?.type === 'Identifier' &&
          node.callee.name === 'require')) &&
      node.arguments?.length > 0
    ) {
      const lit = readStaticString(node.arguments[0]);
      if (lit) specs.push(lit);
    } else if (
      node.type === 'TSImportType' &&
      node.argument?.type === 'StringLiteral'
    ) {
      specs.push(node.argument.value);
    }
    for (const key in node) {
      if (SKIP_CHILD_KEYS.has(key)) continue;
      const val = node[key];
      if (val && typeof val === 'object') walk(val);
    }
  };
  walk(ast.program);
  return specs;
}

/** Extracts all static and dynamic import/export module specifiers from source text. */
export function extractImportsFromAst(parser, source, filePath = 'file.ts') {
  return extractImportsFromParsedAst(
    parseSourceAst(parser, source, filePath, { attachComment: false }),
    source
  );
}

/**
 * Scans a parsed @babel/parser AST and returns any browser DOM global
 * references, unsafe globalThis access/aliasing, or dynamic code execution
 * (`eval` / `Function`).
 */
export function findBrowserDomGlobalsInAst(ast) {
  const hits = [];
  const valueScopes = [new Set()];
  const typeScopes = [new Set()];
  collectStatementDecls(ast.program.body, valueScopes[0], typeScopes[0]);

  const isBoundIn = (stack, name) => {
    for (let i = stack.length - 1; i >= 0; i -= 1) {
      if (stack[i].has(name)) return true;
    }
    return false;
  };

  const approvedGlobalThisNodes = new WeakSet();

  const visit = (node, parent, key, inType, inPattern, exportHasSource) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) {
        visit(item, parent, key, inType, inPattern, exportHasSource);
      }
      return;
    }
    if (typeof node.type !== 'string') return;

    const nextInType = inType || isTypeNode(node);
    const nextExportHasSource =
      node.type === 'ExportNamedDeclaration'
        ? node.source !== null && node.source !== undefined
        : exportHasSource;

    // Allowlist ONLY direct `globalThis.<safeProp>` / `globalThis?.<safeProp>` / `globalThis['<safeProp>']`.
    if (
      node.type === 'MemberExpression' ||
      node.type === 'OptionalMemberExpression'
    ) {
      const rawObj = unwrapExpr(node.object);
      if (rawObj?.type === 'Identifier' && rawObj.name === 'globalThis') {
        let propName = null;
        if (!node.computed && node.property?.type === 'Identifier') {
          propName = node.property.name;
        } else if (node.computed) {
          propName = readStaticString(node.property);
        }
        if (!propName || !SAFE_GLOBALTHIS_PROPS.has(propName)) {
          const line = node.loc?.start?.line ?? 0;
          hits.push(
            propName
              ? `globalThis.${propName} at line ${line}`
              : `globalThis[dynamic] at line ${line}`
          );
        }
        approvedGlobalThisNodes.add(rawObj);
      }
    }

    // Check <window.Widget /> JSX member roots
    if (
      node.type === 'JSXMemberExpression' &&
      node.object?.type === 'JSXIdentifier' &&
      BROWSER_DOM_GLOBALS.has(node.object.name) &&
      !isBoundIn(valueScopes, node.object.name)
    ) {
      const line = node.loc?.start?.line ?? 0;
      hits.push(`JSX ${node.object.name} at line ${line}`);
    }

    // Check identifier references
    if (node.type === 'Identifier') {
      const { name } = node;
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
        (parent?.type === 'ExportSpecifier' &&
          (key === 'exported' || exportHasSource)) ||
        parent?.type === 'TSTypeParameter' ||
        (parent?.type === 'TSQualifiedName' && key === 'right') ||
        ((parent?.type === 'LabeledStatement' ||
          parent?.type === 'BreakStatement' ||
          parent?.type === 'ContinueStatement') &&
          key === 'label');

      if (!inPattern && !isPropOrDeclName) {
        if (!nextInType) {
          if (
            name === 'globalThis' &&
            !approvedGlobalThisNodes.has(node) &&
            !isBoundIn(valueScopes, 'globalThis')
          ) {
            const line = node.loc?.start?.line ?? 0;
            hits.push(`globalThis (unallowlisted/aliased) at line ${line}`);
          } else if (
            (name === 'eval' || name === 'Function') &&
            !isBoundIn(valueScopes, name)
          ) {
            const line = node.loc?.start?.line ?? 0;
            hits.push(`${name} at line ${line}`);
          } else if (
            BROWSER_DOM_GLOBALS.has(name) &&
            !isBoundIn(valueScopes, name)
          ) {
            const line = node.loc?.start?.line ?? 0;
            hits.push(`${name} at line ${line}`);
          }
        } else if (
          ALWAYS_FORBIDDEN_TYPE_DOM_GLOBALS.has(name) &&
          !isBoundIn(typeScopes, name)
        ) {
          const line = node.loc?.start?.line ?? 0;
          hits.push(`${name} at line ${line}`);
        }
      }

      if (node.typeAnnotation) {
        visit(
          node.typeAnnotation,
          node,
          'typeAnnotation',
          true,
          false,
          nextExportHasSource
        );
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
      const nextValScope = new Set();
      const nextTypeScope = new Set();
      if (node.type === 'BlockStatement') {
        collectStatementDecls(node.body, nextValScope, nextTypeScope);
      }
      if (
        node.type === 'FunctionDeclaration' ||
        node.type === 'FunctionExpression' ||
        node.type === 'ArrowFunctionExpression' ||
        node.type === 'ObjectMethod' ||
        node.type === 'ClassMethod'
      ) {
        if (node.id?.type === 'Identifier') nextValScope.add(node.id.name);
        for (const p of node.params ?? []) collectPatternNames(p, nextValScope);
        for (const tp of node.typeParameters?.params ?? []) {
          if (typeof tp.name === 'string') nextTypeScope.add(tp.name);
          else if (tp.name?.type === 'Identifier') {
            nextTypeScope.add(tp.name.name);
          }
        }
      }
      if (node.type === 'CatchClause' && node.param) {
        collectPatternNames(node.param, nextValScope);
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
          collectPatternNames(d.id, nextValScope);
        }
      }
      const pushedVal = nextValScope.size > 0;
      const pushedType = nextTypeScope.size > 0;
      if (pushedVal) valueScopes.push(nextValScope);
      if (pushedType) typeScopes.push(nextTypeScope);
      for (const childKey in node) {
        if (SKIP_CHILD_KEYS.has(childKey)) continue;
        const val = node[childKey];
        if (!val || typeof val !== 'object') continue;
        const childInPattern =
          inPattern ||
          (childKey === 'params' &&
            (node.type === 'FunctionDeclaration' ||
              node.type === 'FunctionExpression' ||
              node.type === 'ArrowFunctionExpression' ||
              node.type === 'ObjectMethod' ||
              node.type === 'ClassMethod')) ||
          (node.type === 'CatchClause' && childKey === 'param');
        visit(
          val,
          node,
          childKey,
          nextInType,
          childInPattern,
          nextExportHasSource
        );
      }
      if (pushedVal) valueScopes.pop();
      if (pushedType) typeScopes.pop();
      return;
    }

    for (const childKey in node) {
      if (SKIP_CHILD_KEYS.has(childKey)) continue;
      const val = node[childKey];
      if (!val || typeof val !== 'object') continue;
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
      visit(
        val,
        node,
        childKey,
        nextInType,
        childInPattern,
        nextExportHasSource
      );
    }
  };

  visit(ast.program, null, null, false, false, false);
  return hits;
}

/**
 * Scans TypeScript/JavaScript source with @babel/parser's real AST and returns
 * any browser DOM global references, unsafe globalThis access/aliasing, or
 * dynamic code execution (`eval` / `Function`).
 */
export function findBrowserDomGlobalsInCode(
  parser,
  source,
  filePath = 'file.ts'
) {
  if (!DOM_GLOBAL_PRECHECK_RE.test(source)) return [];
  return findBrowserDomGlobalsInAst(
    parseSourceAst(parser, source, filePath, { attachComment: false })
  );
}
