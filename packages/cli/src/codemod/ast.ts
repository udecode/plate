import { extname } from 'node:path';

import { parse, type ParserPlugin } from '@babel/parser';

import type { CodemodDiagnostic } from './types';

export type AstNode = {
  [key: string]: unknown;
  end?: number | null;
  loc?: {
    start: { column: number; line: number };
  } | null;
  start?: number | null;
  type: string;
};

export type WalkContext = {
  ancestors: AstNode[];
  isShadowed: (name: string) => boolean;
  parent: AstNode | null;
  parentKey: string | null;
  scopes: Array<Set<string>>;
};

export const SCOPE_NODE_TYPES = new Set([
  'ArrowFunctionExpression',
  'BlockStatement',
  'CatchClause',
  'ClassMethod',
  'ClassPrivateMethod',
  'ForInStatement',
  'ForOfStatement',
  'ForStatement',
  'FunctionDeclaration',
  'FunctionExpression',
  'ObjectMethod',
  'SwitchStatement',
]);

export const STATEMENT_NODE_TYPES = new Set([
  'ClassDeclaration',
  'DoWhileStatement',
  'ExportDefaultDeclaration',
  'ExportNamedDeclaration',
  'ExpressionStatement',
  'ForInStatement',
  'ForOfStatement',
  'ForStatement',
  'FunctionDeclaration',
  'IfStatement',
  'ImportDeclaration',
  'ReturnStatement',
  'SwitchStatement',
  'ThrowStatement',
  'TryStatement',
  'TSInterfaceDeclaration',
  'TSTypeAliasDeclaration',
  'VariableDeclaration',
  'WhileStatement',
]);

const SKIP_WALK_KEYS = new Set([
  'comments',
  'end',
  'extra',
  'innerComments',
  'leadingComments',
  'loc',
  'start',
  'tokens',
  'trailingComments',
]);

export const getBabelPluginsForFile = (filePath: string): ParserPlugin[] => {
  const ext = extname(filePath).toLowerCase();

  if (ext === '.ts' || ext === '.mts' || ext === '.cts') {
    return ['typescript', 'decorators-legacy'];
  }
  if (ext === '.tsx') {
    return ['typescript', 'jsx', 'decorators-legacy'];
  }

  return ['jsx', 'decorators-legacy'];
};

export const parseSource = (source: string, filePath: string): AstNode =>
  parse(source, {
    plugins: getBabelPluginsForFile(filePath),
    sourceType: 'unambiguous',
  }) as unknown as AstNode;

export const assertValidSyntax = (source: string, filePath: string): void => {
  try {
    parseSource(source, filePath);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Codemod produced invalid syntax for ${filePath}; refusing to write (${reason}).`,
      { cause: error }
    );
  }
};

export const isAstNode = (value: unknown): value is AstNode =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { type?: unknown }).type === 'string';

export const getNodeStart = (node: AstNode): number =>
  typeof node.start === 'number' ? node.start : 0;

export const getNodeEnd = (node: AstNode): number =>
  typeof node.end === 'number' ? node.end : 0;

export const collectPatternNames = (
  node: AstNode | null | undefined,
  out: Set<string>
): void => {
  if (!node) return;

  switch (node.type) {
    case 'ArrayPattern': {
      const elements = node.elements as Array<AstNode | null> | undefined;
      for (const el of elements ?? []) collectPatternNames(el, out);
      break;
    }
    case 'AssignmentPattern': {
      collectPatternNames(node.left as AstNode, out);
      break;
    }
    case 'Identifier': {
      if (typeof node.name === 'string') out.add(node.name);
      break;
    }
    case 'ObjectPattern': {
      const properties = node.properties as AstNode[] | undefined;
      for (const prop of properties ?? []) {
        if (prop.type === 'RestElement') {
          collectPatternNames(prop.argument as AstNode, out);
        } else if (prop.type === 'ObjectProperty') {
          collectPatternNames(prop.value as AstNode, out);
        }
      }
      break;
    }
    case 'RestElement': {
      collectPatternNames(node.argument as AstNode, out);
      break;
    }
    case 'TSParameterProperty': {
      collectPatternNames(node.parameter as AstNode, out);
      break;
    }
    default: {
      break;
    }
  }
};

const collectStatementDeclNames = (
  stmts: readonly AstNode[],
  names: Set<string>
) => {
  for (const stmt of stmts) {
    if (stmt.type === 'VariableDeclaration') {
      const declarations = stmt.declarations as AstNode[] | undefined;
      for (const decl of declarations ?? []) {
        collectPatternNames(decl.id as AstNode, names);
      }
    } else if (
      (stmt.type === 'FunctionDeclaration' ||
        stmt.type === 'ClassDeclaration' ||
        stmt.type === 'TSTypeAliasDeclaration' ||
        stmt.type === 'TSInterfaceDeclaration') &&
      isAstNode(stmt.id) &&
      typeof stmt.id.name === 'string'
    ) {
      names.add(stmt.id.name);
    }
  }
};

export const collectLocalScopeDeclarations = (node: AstNode): Set<string> => {
  const names = new Set<string>();

  if (
    node.type === 'ArrowFunctionExpression' ||
    node.type === 'ClassMethod' ||
    node.type === 'ClassPrivateMethod' ||
    node.type === 'FunctionDeclaration' ||
    node.type === 'FunctionExpression' ||
    node.type === 'ObjectMethod'
  ) {
    if (
      (node.type === 'FunctionDeclaration' ||
        node.type === 'FunctionExpression') &&
      isAstNode(node.id) &&
      typeof node.id.name === 'string'
    ) {
      names.add(node.id.name);
    }
    const params = node.params as AstNode[] | undefined;
    for (const param of params ?? []) collectPatternNames(param, names);
  } else if (node.type === 'CatchClause') {
    collectPatternNames(node.param as AstNode | null, names);
  } else if (node.type === 'BlockStatement') {
    collectStatementDeclNames(
      (node.body as AstNode[] | undefined) ?? [],
      names
    );
  } else if (node.type === 'SwitchCase') {
    collectStatementDeclNames(
      (node.consequent as AstNode[] | undefined) ?? [],
      names
    );
  } else if (node.type === 'SwitchStatement') {
    for (const switchCase of (node.cases as AstNode[] | undefined) ?? []) {
      collectStatementDeclNames(
        (switchCase.consequent as AstNode[] | undefined) ?? [],
        names
      );
    }
  } else if (
    node.type === 'ForStatement' ||
    node.type === 'ForInStatement' ||
    node.type === 'ForOfStatement'
  ) {
    const init = (node.init ?? node.left) as AstNode | null | undefined;
    if (init?.type === 'VariableDeclaration') {
      const declarations = init.declarations as AstNode[] | undefined;
      for (const decl of declarations ?? []) {
        collectPatternNames(decl.id as AstNode, names);
      }
    }
  }

  return names;
};

export const walkAst = (
  root: AstNode,
  visit: (node: AstNode, ctx: WalkContext) => boolean | void
): void => {
  const scopes: Array<Set<string>> = [];
  const ancestors: AstNode[] = [];

  const isShadowed = (name: string) => {
    for (let i = scopes.length - 1; i >= 0; i -= 1) {
      if (scopes[i]?.has(name)) return true;
    }
    return false;
  };

  const recurse = (
    node: AstNode,
    parent: AstNode | null,
    parentKey: string | null
  ) => {
    const pushesScope = SCOPE_NODE_TYPES.has(node.type);
    if (pushesScope) scopes.push(collectLocalScopeDeclarations(node));

    const shouldContinue = visit(node, {
      ancestors,
      isShadowed,
      parent,
      parentKey,
      scopes,
    });

    if (shouldContinue !== false) {
      ancestors.push(node);
      for (const [key, value] of Object.entries(node)) {
        if (SKIP_WALK_KEYS.has(key)) continue;
        if (Array.isArray(value)) {
          for (const item of value) {
            if (isAstNode(item)) recurse(item, node, key);
          }
        } else if (isAstNode(value)) {
          recurse(value, node, key);
        }
      }
      ancestors.pop();
    }

    if (pushesScope) scopes.pop();
  };

  recurse(root, null, null);
};

export const getPropertyName = (prop: AstNode): string | null => {
  if (prop.computed) return null;
  const key = prop.key as AstNode | undefined;
  if (!key) return null;
  if (key.type === 'Identifier' && typeof key.name === 'string') {
    return key.name;
  }
  if (key.type === 'StringLiteral' && typeof key.value === 'string') {
    return key.value;
  }

  return null;
};

export const isReferenceIdentifier = (
  node: AstNode,
  parent: AstNode | null | undefined,
  options?: Readonly<{ includeExportLocal?: boolean }>
): boolean => {
  if (node.type !== 'Identifier' || !parent) return false;

  switch (parent.type) {
    case 'ImportSpecifier':
    case 'ImportDefaultSpecifier':
    case 'ImportNamespaceSpecifier':
    case 'LabeledStatement':
    case 'BreakStatement':
    case 'ContinueStatement':
    case 'MetaProperty': {
      return false;
    }
    case 'ExportSpecifier': {
      return Boolean(options?.includeExportLocal) && parent.local === node;
    }
    case 'MemberExpression':
    case 'OptionalMemberExpression': {
      return parent.object === node || Boolean(parent.computed);
    }
    case 'ObjectProperty': {
      if (parent.key === node) {
        return Boolean(parent.shorthand) || Boolean(parent.computed);
      }
      return true;
    }
    case 'ObjectMethod':
    case 'ClassMethod':
    case 'ClassProperty':
    case 'TSPropertySignature':
    case 'TSMethodSignature': {
      return parent.key !== node || Boolean(parent.computed);
    }
    case 'FunctionDeclaration':
    case 'FunctionExpression':
    case 'ClassDeclaration':
    case 'ClassExpression':
    case 'TSTypeAliasDeclaration':
    case 'TSInterfaceDeclaration':
    case 'TSEnumDeclaration':
    case 'TSTypeParameter':
    case 'VariableDeclarator': {
      return parent.id !== node;
    }
    case 'TSQualifiedName': {
      return parent.left === node;
    }
    case 'JSXAttribute': {
      return parent.name !== node;
    }
    default: {
      return true;
    }
  }
};

export const findEnclosingStatementOrJsx = (
  ancestors: readonly AstNode[],
  fallback: AstNode
): { inJsxChildren: boolean; target: AstNode } => {
  for (let i = ancestors.length - 1; i >= 0; i -= 1) {
    const ancestor = ancestors[i];
    if (!ancestor) continue;

    if (
      (ancestor.type === 'JSXElement' || ancestor.type === 'JSXFragment') &&
      i > 0
    ) {
      const parentOfJsx = ancestors[i - 1];
      if (
        parentOfJsx?.type === 'JSXElement' ||
        parentOfJsx?.type === 'JSXFragment'
      ) {
        return { inJsxChildren: true, target: ancestor };
      }
    }
    if (STATEMENT_NODE_TYPES.has(ancestor.type)) {
      return { inJsxChildren: false, target: ancestor };
    }
  }

  return { inJsxChildren: false, target: fallback };
};

export const unwrapTsExpr = (
  expr: AstNode | undefined
): AstNode | undefined => {
  let current = expr;
  while (
    current &&
    (current.type === 'TSAsExpression' ||
      current.type === 'TSSatisfiesExpression' ||
      current.type === 'ParenthesizedExpression')
  ) {
    current = current.expression as AstNode | undefined;
  }
  return current;
};

export const locOf = (node: AstNode): { column: number; line: number } => ({
  column: (node.loc?.start.column ?? 0) + 1,
  line: node.loc?.start.line ?? 1,
});

export const makeDiagnostic = (
  file: string,
  node: AstNode,
  kind: CodemodDiagnostic['kind'],
  code: string,
  message: string,
  hint?: string
): CodemodDiagnostic => {
  const loc = locOf(node);
  return {
    code,
    column: loc.column,
    file,
    ...(hint ? { hint } : {}),
    kind,
    line: loc.line,
    message,
  };
};
