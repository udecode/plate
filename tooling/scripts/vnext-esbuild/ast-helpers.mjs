export const SKIP_CHILD_KEYS = new Set([
  'comments',
  'end',
  'extra',
  'leadingComments',
  'loc',
  'start',
  'tokens',
  'trailingComments',
]);

export const ASCII_LETTER_UNICODE_ESCAPE_RE =
  /\\u(?:00(?:4[1-9a-fA-F]|5[0-9aA]|6[1-9a-fA-F]|7[0-9aA])|\{(?:4[1-9a-fA-F]|5[0-9aA]|6[1-9a-fA-F]|7[0-9aA])\})/;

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

export function collectPatternNames(pattern, target) {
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

export function collectStatementDecls(body, valueScope, typeScope) {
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

export function readStaticString(node) {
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

export function unwrapExpr(node) {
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

export function isTypeNode(node) {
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
