import { parse } from '@babel/parser';

export type AstNode = {
  [key: string]: unknown;
  end?: number | null;
  loc?: {
    start: {
      column: number;
      line: number;
    };
  } | null;
  start?: number | null;
  type: string;
};

export type ModuleImport = {
  column: number;
  line: number;
  specifier: string;
  typeOnly?: true;
};

export function isAstNode(value: unknown): value is AstNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { type?: unknown }).type === 'string'
  );
}

export function getLocation(node: Pick<AstNode, 'loc'>) {
  return {
    column: (node.loc?.start.column ?? 0) + 1,
    line: node.loc?.start.line ?? 1,
  };
}

export function parseModuleProgram(source: string, filePath: string): AstNode {
  return parse(source, {
    plugins: /\.[cm]?ts$/i.test(filePath)
      ? ['typescript']
      : ['jsx', 'typescript'],
    sourceFilename: filePath,
    sourceType: 'unambiguous',
  }).program as unknown as AstNode;
}

function isFunctionNode(node: AstNode) {
  return (
    node.type === 'ArrowFunctionExpression' ||
    node.type === 'FunctionDeclaration' ||
    node.type === 'FunctionExpression' ||
    node.type === 'ObjectMethod' ||
    node.type === 'ClassMethod' ||
    node.type === 'ClassPrivateMethod'
  );
}

function patternBindsRequire(value: unknown): boolean {
  if (!isAstNode(value)) return false;
  if (value.type === 'Identifier') return value.name === 'require';
  if (value.type === 'RestElement') return patternBindsRequire(value.argument);
  if (value.type === 'AssignmentPattern') {
    return patternBindsRequire(value.left);
  }
  if (value.type === 'ObjectProperty') {
    return patternBindsRequire(value.value);
  }
  if (value.type === 'ArrayPattern') {
    return ((value.elements as unknown[] | undefined) ?? []).some(
      patternBindsRequire
    );
  }
  if (value.type === 'ObjectPattern') {
    return ((value.properties as unknown[] | undefined) ?? []).some(
      patternBindsRequire
    );
  }

  return false;
}

function isCreateRequireCall(value: unknown): boolean {
  if (!isAstNode(value) || value.type !== 'CallExpression') return false;
  const callee = isAstNode(value.callee) ? value.callee : null;

  if (!callee) return false;
  if (callee.type === 'Identifier') return callee.name === 'createRequire';
  if (
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    isAstNode(callee.property) &&
    callee.property.type === 'Identifier'
  ) {
    return callee.property.name === 'createRequire';
  }

  return false;
}

function declarationBindsRequire(node: AstNode): boolean {
  if (node.type === 'ImportDeclaration') {
    return ((node.specifiers as unknown[] | undefined) ?? []).some(
      (specifier) =>
        isAstNode(specifier) ? patternBindsRequire(specifier.local) : false
    );
  }
  if (node.type === 'VariableDeclaration') {
    return ((node.declarations as unknown[] | undefined) ?? []).some(
      (declaration) =>
        isAstNode(declaration) &&
        patternBindsRequire(declaration.id) &&
        !isCreateRequireCall(declaration.init)
    );
  }
  if (
    node.type === 'ClassDeclaration' ||
    node.type === 'FunctionDeclaration' ||
    node.type === 'TSEnumDeclaration'
  ) {
    return patternBindsRequire(node.id);
  }

  return false;
}

function hasFunctionScopedRequire(value: unknown, root: AstNode): boolean {
  if (Array.isArray(value)) {
    return value.some((child) => hasFunctionScopedRequire(child, root));
  }
  if (!isAstNode(value)) return false;
  if (value !== root && isFunctionNode(value)) return false;
  if (
    value.type === 'VariableDeclaration' &&
    value.kind === 'var' &&
    declarationBindsRequire(value)
  ) {
    return true;
  }

  return Object.values(value).some((child) =>
    hasFunctionScopedRequire(child, root)
  );
}

function scopeBindsRequire(node: AstNode): boolean {
  if (node.type === 'Program') {
    const body = (node.body as unknown[] | undefined) ?? [];

    return (
      body.some(
        (statement) =>
          isAstNode(statement) && declarationBindsRequire(statement)
      ) || hasFunctionScopedRequire(node, node)
    );
  }
  if (isFunctionNode(node)) {
    return (
      patternBindsRequire(node.id) ||
      ((node.params as unknown[] | undefined) ?? []).some(
        patternBindsRequire
      ) ||
      hasFunctionScopedRequire(node, node)
    );
  }
  if (node.type === 'BlockStatement') {
    return ((node.body as unknown[] | undefined) ?? []).some((statement) => {
      if (!isAstNode(statement)) return false;
      if (
        statement.type === 'VariableDeclaration' &&
        statement.kind === 'var'
      ) {
        return false;
      }

      return declarationBindsRequire(statement);
    });
  }
  if (node.type === 'CatchClause') {
    return patternBindsRequire(node.param);
  }

  return false;
}

function isScopeNode(node: AstNode) {
  return (
    node.type === 'Program' ||
    node.type === 'BlockStatement' ||
    node.type === 'CatchClause' ||
    isFunctionNode(node)
  );
}

function getLiteralSpecifiers(node: AstNode): string[] | null {
  if (node.type === 'StringLiteral' && typeof node.value === 'string') {
    return [node.value];
  }
  if (node.type === 'TemplateLiteral') {
    const expressions = (node.expressions as unknown[] | undefined) ?? [];
    const quasis = (node.quasis as AstNode[] | undefined) ?? [];

    if (expressions.length > 0 || quasis.length !== 1) return null;

    const value = quasis[0]?.value as
      | { cooked?: string | null; raw?: string }
      | undefined;

    return [value?.cooked ?? value?.raw ?? ''];
  }
  if (node.type === 'ConditionalExpression') {
    const consequent = isAstNode(node.consequent)
      ? getLiteralSpecifiers(node.consequent)
      : null;
    const alternate = isAstNode(node.alternate)
      ? getLiteralSpecifiers(node.alternate)
      : null;

    return consequent && alternate ? [...consequent, ...alternate] : null;
  }
  if (
    node.type === 'ParenthesizedExpression' ||
    node.type === 'TSAsExpression' ||
    node.type === 'TSSatisfiesExpression' ||
    node.type === 'TSTypeAssertion'
  ) {
    return isAstNode(node.expression)
      ? getLiteralSpecifiers(node.expression)
      : null;
  }

  return null;
}

function formatDynamicImportError(
  filePath: string,
  node: AstNode,
  kind: string
) {
  const { column, line } = getLocation(node);

  return `${filePath}:${line}:${column}: ${kind} must use a string literal, a template without substitutions, or finite literal conditional branches.`;
}

function isTypeOnlyModuleDeclaration(node: AstNode) {
  if (node.type === 'ImportDeclaration') {
    if (node.importKind === 'type') return true;
    const specifiers = (node.specifiers as unknown[] | undefined) ?? [];

    return (
      specifiers.length > 0 &&
      specifiers.every(
        (specifier) => isAstNode(specifier) && specifier.importKind === 'type'
      )
    );
  }
  if (node.type === 'ExportNamedDeclaration') {
    if (node.exportKind === 'type') return true;
    const specifiers = (node.specifiers as unknown[] | undefined) ?? [];

    return (
      specifiers.length > 0 &&
      specifiers.every(
        (specifier) => isAstNode(specifier) && specifier.exportKind === 'type'
      )
    );
  }
  if (node.type === 'ExportAllDeclaration') {
    return node.exportKind === 'type';
  }

  return false;
}

function extractModuleImportsFromProgram(
  program: AstNode,
  source: string,
  {
    filePath = '<source>',
    runtimeOnly = false,
  }: { filePath?: string; runtimeOnly?: boolean } = {}
): ModuleImport[] {
  const imports = new Map<string, ModuleImport>();
  const mayUseRequire = /\brequire\b/u.test(source);
  const mayHaveNestedImport = mayUseRequire || /\bimport\s*\(/u.test(source);

  const addImports = (node: AstNode, kind: string, typeOnly = false) => {
    if (runtimeOnly && typeOnly) return;
    const specifiers = getLiteralSpecifiers(node);

    if (!specifiers) {
      throw new Error(formatDynamicImportError(filePath, node, kind));
    }

    const location = getLocation(node);
    for (const specifier of specifiers) {
      if (typeOnly && imports.has(specifier)) continue;
      imports.set(
        specifier,
        typeOnly
          ? { ...location, specifier, typeOnly }
          : { ...location, specifier }
      );
    }
  };

  if (!mayHaveNestedImport) {
    for (const statement of program.body as AstNode[]) {
      if (
        (statement.type === 'ImportDeclaration' ||
          statement.type === 'ExportAllDeclaration' ||
          statement.type === 'ExportNamedDeclaration') &&
        isAstNode(statement.source)
      ) {
        addImports(
          statement.source,
          'module specifier',
          isTypeOnlyModuleDeclaration(statement)
        );
      } else if (
        statement.type === 'TSImportEqualsDeclaration' &&
        isAstNode(statement.moduleReference) &&
        statement.moduleReference.type === 'TSExternalModuleReference' &&
        isAstNode(statement.moduleReference.expression)
      ) {
        addImports(
          statement.moduleReference.expression,
          'TypeScript import-equals',
          statement.importKind === 'type'
        );
      }
    }

    return [...imports.values()];
  }

  const visit = (value: unknown, shadowedRequire: boolean) => {
    if (Array.isArray(value)) {
      for (const child of value) visit(child, shadowedRequire);

      return;
    }
    if (!isAstNode(value)) return;

    const nextShadowedRequire =
      !mayUseRequire ||
      shadowedRequire ||
      (isScopeNode(value) && scopeBindsRequire(value));

    if (
      (value.type === 'ImportDeclaration' ||
        value.type === 'ExportAllDeclaration' ||
        value.type === 'ExportNamedDeclaration') &&
      isAstNode(value.source)
    ) {
      addImports(
        value.source,
        'module specifier',
        isTypeOnlyModuleDeclaration(value)
      );
    } else if (
      !runtimeOnly &&
      value.type === 'TSImportType' &&
      isAstNode(value.argument)
    ) {
      addImports(value.argument, 'TypeScript import query', true);
    } else if (
      value.type === 'TSImportEqualsDeclaration' &&
      isAstNode(value.moduleReference) &&
      value.moduleReference.type === 'TSExternalModuleReference' &&
      isAstNode(value.moduleReference.expression)
    ) {
      addImports(
        value.moduleReference.expression,
        'TypeScript import-equals',
        value.importKind === 'type'
      );

      return;
    } else if (
      !runtimeOnly &&
      value.type === 'TSExternalModuleReference' &&
      isAstNode(value.expression)
    ) {
      addImports(value.expression, 'TypeScript import-equals');
    } else if (value.type === 'ImportExpression' && isAstNode(value.source)) {
      addImports(value.source, 'dynamic import');
    } else if (value.type === 'CallExpression') {
      const callee = isAstNode(value.callee) ? value.callee : null;
      const arguments_ = (value.arguments as unknown[] | undefined) ?? [];
      const [argument] = arguments_;

      if (callee?.type === 'Import') {
        if (arguments_.length !== 1 || !isAstNode(argument)) {
          throw new Error(
            formatDynamicImportError(filePath, value, 'dynamic import')
          );
        }
        addImports(argument, 'dynamic import');
      } else if (
        !nextShadowedRequire &&
        callee?.type === 'Identifier' &&
        callee.name === 'require'
      ) {
        if (arguments_.length !== 1 || !isAstNode(argument)) {
          throw new Error(formatDynamicImportError(filePath, value, 'require'));
        }
        addImports(argument, 'require');
      }
    }

    for (const [key, child] of Object.entries(value)) {
      if (
        key === 'loc' ||
        key === 'leadingComments' ||
        key === 'trailingComments'
      ) {
        continue;
      }
      visit(child, nextShadowedRequire);
    }
  };

  visit(program, false);

  return [...imports.values()];
}

export function parseModuleImportsWithBabel(
  source: string,
  {
    filePath = '<source>',
    runtimeOnly = false,
  }: { filePath?: string; runtimeOnly?: boolean } = {}
): ModuleImport[] {
  return extractModuleImportsFromProgram(
    parseModuleProgram(source, filePath),
    source,
    { filePath, runtimeOnly }
  );
}

export function parseModuleImportsPairWithBabel(
  source: string,
  { filePath = '<source>' }: { filePath?: string } = {}
): { all: ModuleImport[]; runtimeOnly: ModuleImport[] } {
  const program = parseModuleProgram(source, filePath);

  return {
    all: extractModuleImportsFromProgram(program, source, {
      filePath,
      runtimeOnly: false,
    }),
    runtimeOnly: extractModuleImportsFromProgram(program, source, {
      filePath,
      runtimeOnly: true,
    }),
  };
}
