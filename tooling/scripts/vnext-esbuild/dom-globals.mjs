import {
  ASCII_LETTER_UNICODE_ESCAPE_RE,
  collectPatternNames,
  collectStatementDecls,
  isTypeNode,
  parseSourceAst,
  readStaticString,
  SKIP_CHILD_KEYS,
  unwrapExpr,
} from './ast-helpers.mjs';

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

export const ALWAYS_FORBIDDEN_TYPE_DOM_GLOBALS = new Set([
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

export const SAFE_GLOBALTHIS_PROPS = new Set([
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

export const DOM_GLOBAL_PRECHECK_RE = new RegExp(
  `\\b(?:${[...BROWSER_DOM_GLOBALS, 'globalThis', 'eval', 'Function'].join('|')})\\b|${ASCII_LETTER_UNICODE_ESCAPE_RE.source}`
);

const KEY_PROPERTY_PARENTS = new Set([
  'ObjectProperty',
  'ObjectMethod',
  'ClassMethod',
  'ClassProperty',
  'TSPropertySignature',
  'TSMethodSignature',
]);

const ID_DECL_PARENTS = new Set([
  'VariableDeclarator',
  'FunctionDeclaration',
  'FunctionExpression',
  'ClassDeclaration',
  'ClassExpression',
  'TSInterfaceDeclaration',
  'TSTypeAliasDeclaration',
  'TSEnumDeclaration',
  'TSEnumMember',
]);

const IMPORT_SPECIFIER_PARENTS = new Set([
  'ImportSpecifier',
  'ImportDefaultSpecifier',
  'ImportNamespaceSpecifier',
]);

const LABEL_PARENTS = new Set([
  'LabeledStatement',
  'BreakStatement',
  'ContinueStatement',
]);

const FUNCTION_SCOPE_TYPES = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
  'ObjectMethod',
  'ClassMethod',
]);

const FOR_SCOPE_TYPES = new Set([
  'ForStatement',
  'ForInStatement',
  'ForOfStatement',
]);

const SCOPE_CREATOR_TYPES = new Set([
  'BlockStatement',
  'CatchClause',
  ...FUNCTION_SCOPE_TYPES,
  ...FOR_SCOPE_TYPES,
]);

/** Returns true if source text might contain browser DOM globals, globalThis, eval, or Function. */
export function mayReferenceBrowserDomGlobals(source) {
  return DOM_GLOBAL_PRECHECK_RE.test(source);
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

  const isBoundIn = (stack, name) => stack.some((scope) => scope.has(name));
  const pushHit = (node, label) => {
    hits.push(`${label} at line ${node.loc?.start?.line ?? 0}`);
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
          pushHit(
            node,
            propName ? `globalThis.${propName}` : 'globalThis[dynamic]'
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
      pushHit(node, `JSX ${node.object.name}`);
    }

    // Check identifier references
    if (node.type === 'Identifier') {
      const { name } = node;
      const parentType = parent?.type;
      const isPropOrDeclName =
        ((parentType === 'MemberExpression' ||
          parentType === 'OptionalMemberExpression') &&
          key === 'property' &&
          !parent.computed) ||
        (KEY_PROPERTY_PARENTS.has(parentType) &&
          key === 'key' &&
          !parent.computed) ||
        (ID_DECL_PARENTS.has(parentType) && key === 'id') ||
        IMPORT_SPECIFIER_PARENTS.has(parentType) ||
        (parentType === 'ExportSpecifier' &&
          (key === 'exported' || exportHasSource)) ||
        parentType === 'TSTypeParameter' ||
        (parentType === 'TSQualifiedName' && key === 'right') ||
        (LABEL_PARENTS.has(parentType) && key === 'label');

      if (!inPattern && !isPropOrDeclName) {
        if (!nextInType) {
          if (
            name === 'globalThis' &&
            !approvedGlobalThisNodes.has(node) &&
            !isBoundIn(valueScopes, 'globalThis')
          ) {
            pushHit(node, 'globalThis (unallowlisted/aliased)');
          } else if (
            (name === 'eval' || name === 'Function') &&
            !isBoundIn(valueScopes, name)
          ) {
            pushHit(node, name);
          } else if (
            BROWSER_DOM_GLOBALS.has(name) &&
            !isBoundIn(valueScopes, name)
          ) {
            pushHit(node, name);
          }
        } else if (
          ALWAYS_FORBIDDEN_TYPE_DOM_GLOBALS.has(name) &&
          !isBoundIn(typeScopes, name)
        ) {
          pushHit(node, name);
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

    const isScopeCreator = SCOPE_CREATOR_TYPES.has(node.type);
    let pushedVal = false;
    let pushedType = false;
    if (isScopeCreator) {
      const nextValScope = new Set();
      const nextTypeScope = new Set();
      if (node.type === 'BlockStatement') {
        collectStatementDecls(node.body, nextValScope, nextTypeScope);
      }
      if (FUNCTION_SCOPE_TYPES.has(node.type)) {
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
        FOR_SCOPE_TYPES.has(node.type) &&
        (node.init?.type === 'VariableDeclaration' ||
          node.left?.type === 'VariableDeclaration')
      ) {
        const declList =
          node.init?.type === 'VariableDeclaration' ? node.init : node.left;
        for (const d of declList.declarations ?? []) {
          collectPatternNames(d.id, nextValScope);
        }
      }
      pushedVal = nextValScope.size > 0;
      pushedType = nextTypeScope.size > 0;
      if (pushedVal) valueScopes.push(nextValScope);
      if (pushedType) typeScopes.push(nextTypeScope);
    }

    for (const childKey in node) {
      if (SKIP_CHILD_KEYS.has(childKey)) continue;
      const val = node[childKey];
      if (!val || typeof val !== 'object') continue;
      let childInPattern = inPattern;
      if (isScopeCreator) {
        childInPattern =
          inPattern ||
          (childKey === 'params' && FUNCTION_SCOPE_TYPES.has(node.type)) ||
          (node.type === 'CatchClause' && childKey === 'param');
      } else if (childKey === 'typeAnnotation') {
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

    if (pushedVal) valueScopes.pop();
    if (pushedType) typeScopes.pop();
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
