export type AstNode = {
  [key: string]: unknown;
  end?: number | null;
  loc?: {
    start: { column: number; line: number };
  } | null;
  start?: number | null;
  type: string;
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

export const isAstNode = (value: unknown): value is AstNode =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { type?: unknown }).type === 'string';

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
