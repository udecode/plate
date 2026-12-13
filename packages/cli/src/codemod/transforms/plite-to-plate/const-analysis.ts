import {
  type AstNode,
  collectLocalScopeDeclarations,
  collectPatternNames,
  getPropertyName,
  isAstNode,
  SCOPE_NODE_TYPES,
  unwrapTsExpr,
  type WalkContext,
  walkAst,
} from '../../ast';
import type { ImportBinding } from '../../imports';

const LEGACY_ARRAY_METHODS = new Set([
  'every',
  'filter',
  'find',
  'flatMap',
  'forEach',
  'length',
  'map',
  'reduce',
  'slice',
  'some',
]);

export const isBooleanLiteralAttr = (
  attr: AstNode,
  expected: boolean
): boolean => {
  const value = attr.value as AstNode | null | undefined;
  if (!value) return expected;
  if (value.type !== 'JSXExpressionContainer') return false;
  const expr = unwrapTsExpr(value.expression as AstNode | undefined);
  return expr?.type === 'BooleanLiteral' && expr.value === expected;
};

export const isUndefinedExprAttr = (
  attr: AstNode,
  walk: WalkContext
): boolean => {
  const value = attr.value as AstNode | null | undefined;
  if (!value || value.type !== 'JSXExpressionContainer') return false;
  const expr = unwrapTsExpr(value.expression as AstNode | undefined);
  return (
    (expr?.type === 'Identifier' &&
      expr.name === 'undefined' &&
      !walk.isShadowed('undefined')) ||
    (expr?.type === 'UnaryExpression' && expr.operator === 'void')
  );
};

const findConstInitInStmts = (
  stmts: readonly AstNode[],
  name: string
): { found: boolean; init: AstNode | null } => {
  for (const stmt of stmts) {
    const declStmt =
      stmt.type === 'ExportNamedDeclaration' && isAstNode(stmt.declaration)
        ? stmt.declaration
        : stmt;
    if (declStmt.type !== 'VariableDeclaration') continue;
    const isConst = declStmt.kind === 'const';
    for (const decl of (declStmt.declarations as AstNode[] | undefined) ?? []) {
      const boundNames = new Set<string>();
      collectPatternNames(decl.id as AstNode, boundNames);
      if (!boundNames.has(name)) continue;
      if (
        isConst &&
        isAstNode(decl.id) &&
        decl.id.type === 'Identifier' &&
        isAstNode(decl.init)
      ) {
        const unwrapped = unwrapTsExpr(decl.init);
        if (
          unwrapped?.type === 'ObjectExpression' ||
          unwrapped?.type === 'Identifier'
        ) {
          return { found: true, init: unwrapped };
        }
      }
      return { found: true, init: null };
    }
  }
  return { found: false, init: null };
};

export const resolveConstObjectInScope = (
  name: string,
  ancestors: readonly AstNode[]
): AstNode | null => {
  for (let i = ancestors.length - 1; i >= 0; i -= 1) {
    const scope = ancestors[i];
    if (!scope) continue;
    if (
      scope.type === 'Program' ||
      scope.type === 'BlockStatement' ||
      scope.type === 'SwitchCase'
    ) {
      const stmts =
        scope.type === 'SwitchCase'
          ? ((scope.consequent as AstNode[] | undefined) ?? [])
          : ((scope.body as AstNode[] | undefined) ?? []);
      const lookup = findConstInitInStmts(stmts, name);
      if (lookup.found) return lookup.init;
    } else if (scope.type === 'SwitchStatement') {
      const stmts = ((scope.cases as AstNode[] | undefined) ?? []).flatMap(
        (c) => (c.consequent as AstNode[] | undefined) ?? []
      );
      const lookup = findConstInitInStmts(stmts, name);
      if (lookup.found) return lookup.init;
    } else if (SCOPE_NODE_TYPES.has(scope.type)) {
      const localNames = collectLocalScopeDeclarations(scope);
      if (localNames.has(name)) return null;
    }
  }
  return null;
};

export const findDeferredProp = (
  expr: AstNode | undefined,
  ancestors: readonly AstNode[],
  seen = new Set<string>()
): AstNode | null => {
  const unwrapped = unwrapTsExpr(expr);
  if (!unwrapped) return null;
  if (unwrapped.type === 'ObjectExpression') {
    for (const prop of (unwrapped.properties as AstNode[]) ?? []) {
      if (
        prop.type === 'ObjectProperty' &&
        getPropertyName(prop) === 'deferred'
      ) {
        return prop;
      }
      if (
        prop.type === 'SpreadElement' &&
        findDeferredProp(prop.argument as AstNode | undefined, ancestors, seen)
      ) {
        return prop;
      }
    }
    return null;
  }
  if (
    unwrapped.type === 'Identifier' &&
    typeof unwrapped.name === 'string' &&
    !seen.has(unwrapped.name)
  ) {
    seen.add(unwrapped.name);
    return findDeferredProp(
      resolveConstObjectInScope(unwrapped.name, ancestors) ?? undefined,
      ancestors,
      seen
    );
  }
  return null;
};

export const isCreateEditorViewCall = (
  expr: AstNode | null | undefined,
  walk: WalkContext,
  resolveBinding: (name: string, ctx: WalkContext) => ImportBinding | undefined
): boolean => {
  if (!expr || expr.type !== 'CallExpression') return false;
  const callee = expr.callee as AstNode;
  if (callee.type === 'Identifier') {
    const calleeName = String(callee.name);
    const binding = resolveBinding(calleeName, walk);
    if (binding?.importedName === 'createEditorView') return true;
    if (calleeName === 'useMemo') {
      const firstArg = (expr.arguments as AstNode[] | undefined)?.[0];
      if (
        firstArg &&
        (firstArg.type === 'ArrowFunctionExpression' ||
          firstArg.type === 'FunctionExpression')
      ) {
        const body = firstArg.body as AstNode;
        if (body.type === 'CallExpression') {
          return isCreateEditorViewCall(body, walk, resolveBinding);
        }
        if (body.type === 'BlockStatement') {
          const stmts = (body.body as AstNode[]) ?? [];
          const ret = stmts.find((s) => s.type === 'ReturnStatement');
          return isCreateEditorViewCall(
            ret?.argument as AstNode | null | undefined,
            walk,
            resolveBinding
          );
        }
      }
    }
  }
  return false;
};

const findDeclaringScope = (
  ast: AstNode,
  ancestors: readonly AstNode[]
): AstNode => {
  for (let i = ancestors.length - 1; i >= 0; i -= 1) {
    const ancestor = ancestors[i];
    if (ancestor && SCOPE_NODE_TYPES.has(ancestor.type)) return ancestor;
  }
  return ast;
};

export const collectEditorViewScopes = (
  ast: AstNode,
  resolveBinding: (name: string, ctx: WalkContext) => ImportBinding | undefined
): Map<AstNode, Set<string>> => {
  const scopes = new Map<AstNode, Set<string>>();
  walkAst(ast, (node, walk) => {
    if (
      node.type === 'VariableDeclarator' &&
      isAstNode(node.id) &&
      node.id.type === 'Identifier' &&
      isCreateEditorViewCall(
        node.init as AstNode | null | undefined,
        walk,
        resolveBinding
      )
    ) {
      const scope = findDeclaringScope(ast, walk.ancestors);
      let names = scopes.get(scope);
      if (!names) {
        names = new Set<string>();
        scopes.set(scope, names);
      }
      names.add(String(node.id.name));
    }
  });
  return scopes;
};

export const isTrackedEditorViewIdent = (
  ast: AstNode,
  editorViewScopes: ReadonlyMap<AstNode, Set<string>>,
  name: string,
  walk: WalkContext
): boolean => {
  for (let i = walk.ancestors.length - 1; i >= 0; i -= 1) {
    const scope = walk.ancestors[i];
    if (!scope || !SCOPE_NODE_TYPES.has(scope.type)) continue;
    if (editorViewScopes.get(scope)?.has(name)) return true;
    if (collectLocalScopeDeclarations(scope).has(name)) return false;
  }
  return editorViewScopes.get(ast)?.has(name) ?? false;
};

export const hasLegacyArrayUsage = (
  fnBody: AstNode,
  valueBindingName: string
): boolean => {
  let foundArrayUsage = false;
  walkAst(fnBody, (inner) => {
    if (foundArrayUsage) return false;
    if (
      inner.type === 'MemberExpression' &&
      (inner.object as AstNode).type === 'Identifier' &&
      (inner.object as AstNode).name === valueBindingName
    ) {
      const prop = inner.property as AstNode;
      if (
        (!inner.computed &&
          prop.type === 'Identifier' &&
          LEGACY_ARRAY_METHODS.has(String(prop.name))) ||
        (inner.computed && prop.type === 'NumericLiteral')
      ) {
        foundArrayUsage = true;
      }
    }
    const firstCallArg = (inner.arguments as AstNode[] | undefined)?.[0];
    if (
      inner.type === 'CallExpression' &&
      (inner.callee as AstNode).type === 'MemberExpression' &&
      ((inner.callee as AstNode).object as AstNode).name === 'Array' &&
      ((inner.callee as AstNode).property as AstNode).name === 'isArray' &&
      firstCallArg?.type === 'Identifier' &&
      firstCallArg.name === valueBindingName
    ) {
      foundArrayUsage = true;
    }
    return undefined;
  });
  return foundArrayUsage;
};
