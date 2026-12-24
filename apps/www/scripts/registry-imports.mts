import { parse } from '@babel/parser';

const IMPORTABLE_SOURCE_FILE_REGEX = /\.[cm]?[jt]sx?$/;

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

export function getLocation(node: Pick<AstNode, 'loc'>) {
  return {
    column: (node.loc?.start.column ?? 0) + 1,
    line: node.loc?.start.line ?? 1,
  };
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

export function isImportableRegistrySource(filePath: string) {
  return IMPORTABLE_SOURCE_FILE_REGEX.test(filePath);
}

const DEEP_OR_TRICKY_SYNTAX_RE =
  /\brequire\s*\(|\bimport\s*\(|\bdeclare\s+module\b/u;
const IDENT_START_RE = /[A-Za-z_$]/;
const IDENT_PART_RE = /[A-Za-z0-9_$]/;
const REST_IMPORT_STMT_RE = /(?:^|[;\n}]|\*\/)[ \t]*import(?:\s|\/\*|['"{*])/u;
const REST_REEXPORT_START_RE =
  /(?:^|[;\n}]|\*\/)[ \t]*export\b(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*(?:type(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)+)?(?:\*|\{)/u;

function scanLeadingEsmImports(
  source: string,
  runtimeOnly: boolean
): ModuleImport[] | null {
  if (DEEP_OR_TRICKY_SYNTAX_RE.test(source)) return null;

  const len = source.length;
  let i = 0;
  let line = 1;
  let lineStart = 0;

  if (source.startsWith('#!')) {
    while (i < len && source[i] !== '\n') i += 1;
  }

  const skipWsAndComments = (): boolean => {
    while (i < len) {
      const ch = source[i];
      if (ch === '\n') {
        i += 1;
        line += 1;
        lineStart = i;
        continue;
      }
      if (
        ch === ' ' ||
        ch === '\t' ||
        ch === '\r' ||
        ch === '\f' ||
        ch === '\v' ||
        ch === '\uFEFF'
      ) {
        i += 1;
        continue;
      }
      if (ch === '/' && source[i + 1] === '/') {
        i += 2;
        while (i < len && source[i] !== '\n') i += 1;
        continue;
      }
      if (ch === '/' && source[i + 1] === '*') {
        i += 2;
        let closed = false;
        while (i + 1 < len) {
          if (source[i] === '\n') {
            i += 1;
            line += 1;
            lineStart = i;
            continue;
          }
          if (source[i] === '*' && source[i + 1] === '/') {
            i += 2;
            closed = true;
            break;
          }
          i += 1;
        }
        if (!closed) return false;
        continue;
      }
      break;
    }
    return true;
  };

  const readIdent = (): string | null => {
    if (i >= len || !IDENT_START_RE.test(source[i])) return null;
    const start = i;
    i += 1;
    while (i < len && IDENT_PART_RE.test(source[i])) i += 1;
    return source.slice(start, i);
  };

  const peekKeyword = (keyword: string): boolean => {
    if (!source.startsWith(keyword, i)) return false;
    const after = i + keyword.length;
    return after >= len || !IDENT_PART_RE.test(source[after]);
  };

  const readStringLiteral = (): {
    column: number;
    line: number;
    value: string;
  } | null => {
    const quote = source[i];
    if (quote !== "'" && quote !== '"') return null;
    const locLine = line;
    const locColumn = i - lineStart + 1;
    i += 1;
    const start = i;
    while (i < len && source[i] !== quote) {
      const ch = source[i];
      if (ch === '\\' || ch === '\n' || ch === '\r') return null;
      i += 1;
    }
    if (i >= len) return null;
    const value = source.slice(start, i);
    i += 1;
    return { column: locColumn, line: locLine, value };
  };

  const parseNamedSpecifiers = (): {
    allTypeOnly: boolean;
    count: number;
  } | null => {
    if (source[i] !== '{') return null;
    i += 1;
    let count = 0;
    let allTypeOnly = true;

    while (i < len) {
      if (!skipWsAndComments()) return null;
      if (source[i] === '}') {
        i += 1;
        return { allTypeOnly, count };
      }

      const first = readIdent();
      if (!first) return null;
      if (!skipWsAndComments()) return null;

      let itemTypeOnly = false;
      if (first === 'type') {
        if (source[i] === ',' || source[i] === '}') {
          itemTypeOnly = false;
        } else if (peekKeyword('as')) {
          return null;
        } else {
          const typeName = readIdent();
          if (!typeName) return null;
          itemTypeOnly = true;
          if (!skipWsAndComments()) return null;
          if (peekKeyword('as')) {
            i += 2;
            if (!skipWsAndComments()) return null;
            if (!readIdent()) return null;
            if (!skipWsAndComments()) return null;
          }
        }
      } else if (peekKeyword('as')) {
        i += 2;
        if (!skipWsAndComments()) return null;
        if (!readIdent()) return null;
        if (!skipWsAndComments()) return null;
      }

      count += 1;
      if (!itemTypeOnly) allTypeOnly = false;

      if (source[i] === ',') {
        i += 1;
      } else if (source[i] !== '}') {
        return null;
      }
    }

    return null;
  };

  const imports = new Map<string, ModuleImport>();
  const recordImport = (
    specifier: { column: number; line: number; value: string },
    typeOnly: boolean
  ) => {
    if (runtimeOnly && typeOnly) return;
    if (typeOnly && imports.has(specifier.value)) return;
    imports.set(
      specifier.value,
      typeOnly
        ? {
            column: specifier.column,
            line: specifier.line,
            specifier: specifier.value,
            typeOnly: true,
          }
        : {
            column: specifier.column,
            line: specifier.line,
            specifier: specifier.value,
          }
    );
  };

  while (i < len) {
    if (!skipWsAndComments()) return null;
    if (i >= len) break;

    if (source[i] === ';') {
      i += 1;
      continue;
    }

    if (source[i] === "'" || source[i] === '"') {
      const savedI = i;
      const savedLine = line;
      const savedLineStart = lineStart;
      const directive = readStringLiteral();
      if (!directive) return null;
      const afterQuoteI = i;
      const afterQuoteLine = line;
      if (!skipWsAndComments()) return null;
      if (source[i] === ';') {
        i += 1;
        continue;
      }
      if (line > afterQuoteLine || i >= len) {
        continue;
      }
      i = savedI;
      line = savedLine;
      lineStart = savedLineStart;
      void afterQuoteI;
      break;
    }

    if (peekKeyword('import')) {
      i += 6;
      if (!skipWsAndComments()) return null;
      if (source[i] === '(' || source[i] === '.') return null;

      if (source[i] === "'" || source[i] === '"') {
        const spec = readStringLiteral();
        if (!spec) return null;
        if (!skipWsAndComments()) return null;
        if (peekKeyword('with') || peekKeyword('assert')) return null;
        recordImport(spec, false);
        if (source[i] === ';') i += 1;
        continue;
      }

      let stmtTypeOnly = false;
      if (peekKeyword('type')) {
        const savedI = i;
        const savedLine = line;
        const savedLineStart = lineStart;
        i += 4;
        if (!skipWsAndComments()) return null;
        if (source[i] === '=' || peekKeyword('as')) return null;
        if (source[i] === '{' || source[i] === '*') {
          stmtTypeOnly = true;
        } else if (source[i] !== ',' && !peekKeyword('from')) {
          stmtTypeOnly = true;
        } else {
          i = savedI;
          line = savedLine;
          lineStart = savedLineStart;
        }
      }

      let hasDefaultOrNs = false;
      let specifierCount = 0;
      let allNamedTypeOnly = true;

      if (source[i] === '*') {
        i += 1;
        if (!skipWsAndComments()) return null;
        if (!peekKeyword('as')) return null;
        i += 2;
        if (!skipWsAndComments()) return null;
        if (!readIdent()) return null;
        hasDefaultOrNs = true;
      } else if (source[i] === '{') {
        const named = parseNamedSpecifiers();
        if (!named) return null;
        specifierCount = named.count;
        allNamedTypeOnly = named.allTypeOnly;
      } else {
        const defaultName = readIdent();
        if (!defaultName) return null;
        if (!skipWsAndComments()) return null;
        if (source[i] === '=') return null;
        hasDefaultOrNs = true;
        if (source[i] === ',') {
          i += 1;
          if (!skipWsAndComments()) return null;
          if (source[i] === '*') {
            i += 1;
            if (!skipWsAndComments()) return null;
            if (!peekKeyword('as')) return null;
            i += 2;
            if (!skipWsAndComments()) return null;
            if (!readIdent()) return null;
          } else if (source[i] === '{') {
            const named = parseNamedSpecifiers();
            if (!named) return null;
            specifierCount = named.count;
            allNamedTypeOnly = named.allTypeOnly;
          } else {
            return null;
          }
        }
      }

      if (!skipWsAndComments()) return null;
      if (!peekKeyword('from')) return null;
      i += 4;
      if (!skipWsAndComments()) return null;
      const spec = readStringLiteral();
      if (!spec) return null;
      if (!skipWsAndComments()) return null;
      if (peekKeyword('with') || peekKeyword('assert')) return null;

      const typeOnly =
        stmtTypeOnly ||
        (!hasDefaultOrNs && specifierCount > 0 && allNamedTypeOnly);
      recordImport(spec, typeOnly);
      if (source[i] === ';') i += 1;
      continue;
    }

    if (peekKeyword('export')) {
      const savedI = i;
      const savedLine = line;
      const savedLineStart = lineStart;
      i += 6;
      if (!skipWsAndComments()) return null;

      let stmtTypeOnly = false;
      if (peekKeyword('type')) {
        const afterTypeI = i;
        const afterTypeLine = line;
        const afterTypeLineStart = lineStart;
        i += 4;
        if (!skipWsAndComments()) return null;
        if (source[i] === '*' || source[i] === '{') {
          stmtTypeOnly = true;
        } else {
          i = afterTypeI;
          line = afterTypeLine;
          lineStart = afterTypeLineStart;
        }
      }

      if (source[i] === '*') {
        i += 1;
        if (!skipWsAndComments()) return null;
        if (peekKeyword('as')) {
          i += 2;
          if (!skipWsAndComments()) return null;
          if (!readIdent()) return null;
          if (!skipWsAndComments()) return null;
        }
        if (!peekKeyword('from')) return null;
        i += 4;
        if (!skipWsAndComments()) return null;
        const spec = readStringLiteral();
        if (!spec) return null;
        if (!skipWsAndComments()) return null;
        if (peekKeyword('with') || peekKeyword('assert')) return null;
        recordImport(spec, stmtTypeOnly);
        if (source[i] === ';') i += 1;
        continue;
      }

      if (source[i] === '{') {
        const named = parseNamedSpecifiers();
        if (!named) return null;
        if (!skipWsAndComments()) return null;
        if (peekKeyword('from')) {
          i += 4;
          if (!skipWsAndComments()) return null;
          const spec = readStringLiteral();
          if (!spec) return null;
          if (!skipWsAndComments()) return null;
          if (peekKeyword('with') || peekKeyword('assert')) return null;
          const typeOnly =
            stmtTypeOnly || (named.count > 0 && named.allTypeOnly);
          recordImport(spec, typeOnly);
          if (source[i] === ';') i += 1;
          continue;
        }
        i = savedI;
        line = savedLine;
        lineStart = savedLineStart;
        break;
      }

      i = savedI;
      line = savedLine;
      lineStart = savedLineStart;
      break;
    }

    break;
  }

  if (i < len) {
    const rest = source.slice(i);
    if (REST_IMPORT_STMT_RE.test(rest)) return null;
    if (/\bfrom\b/u.test(rest) && REST_REEXPORT_START_RE.test(rest)) {
      return null;
    }
  }

  return [...imports.values()];
}

function parseModuleProgram(source: string, filePath: string): AstNode {
  return parse(source, {
    plugins: /\.[cm]?ts$/i.test(filePath)
      ? ['typescript']
      : ['jsx', 'typescript'],
    sourceFilename: filePath,
    sourceType: 'unambiguous',
  }).program as unknown as AstNode;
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

export function parseModuleImports(
  source: string,
  options: { filePath?: string; runtimeOnly?: boolean } = {}
): ModuleImport[] {
  const fast = scanLeadingEsmImports(source, options.runtimeOnly ?? false);
  if (fast !== null) return fast;
  return parseModuleImportsWithBabel(source, options);
}

const REACT_MODULE_PREFILTER_RE = /\bfrom\s+['"]react['"]/;

export type UnusedReactImport = Readonly<{
  line: number;
  localName: string;
}>;

export function findUnusedReactImports(
  source: string,
  filePath = '<source>'
): readonly UnusedReactImport[] {
  if (!REACT_MODULE_PREFILTER_RE.test(source)) return [];

  const program = parseModuleProgram(source, filePath);
  const candidates = new Map<string, { line: number; localNode: AstNode }>();

  for (const statement of (program.body as unknown[] | undefined) ?? []) {
    if (!isAstNode(statement) || statement.type !== 'ImportDeclaration') {
      continue;
    }
    const mod = isAstNode(statement.source) ? statement.source : null;
    if (!mod || mod.type !== 'StringLiteral' || mod.value !== 'react') {
      continue;
    }
    for (const specifier of (statement.specifiers as unknown[] | undefined) ??
      []) {
      if (!isAstNode(specifier)) continue;
      if (
        specifier.type !== 'ImportNamespaceSpecifier' &&
        specifier.type !== 'ImportDefaultSpecifier'
      ) {
        continue;
      }
      const local = isAstNode(specifier.local) ? specifier.local : null;
      if (!local || local.type !== 'Identifier') continue;
      const localName = String(local.name);
      candidates.set(localName, {
        line: specifier.loc?.start.line ?? statement.loc?.start.line ?? 1,
        localNode: local,
      });
    }
  }

  if (candidates.size === 0) return [];

  const localNodes = new Set([...candidates.values()].map((c) => c.localNode));
  const usedNames = new Set<string>();

  const visit = (
    value: unknown,
    parent: AstNode | null,
    parentKey: string | null
  ) => {
    if (usedNames.size === candidates.size) return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, parent, parentKey);
      return;
    }
    if (!isAstNode(value)) return;
    if (localNodes.has(value)) return;

    if (value.type === 'Identifier' || value.type === 'JSXIdentifier') {
      const name = String(value.name);
      if (candidates.has(name)) {
        const isNonComputedProperty =
          parent !== null &&
          ((parentKey === 'property' &&
            (parent.type === 'MemberExpression' ||
              parent.type === 'OptionalMemberExpression' ||
              parent.type === 'JSXMemberExpression') &&
            parent.computed !== true) ||
            (parentKey === 'key' &&
              (parent.type === 'ObjectProperty' ||
                parent.type === 'ObjectMethod' ||
                parent.type === 'ClassProperty' ||
                parent.type === 'ClassMethod' ||
                parent.type === 'TSPropertySignature' ||
                parent.type === 'TSMethodSignature') &&
              parent.computed !== true) ||
            (parentKey === 'right' && parent.type === 'TSQualifiedName') ||
            (parentKey === 'name' && parent.type === 'JSXAttribute') ||
            (parentKey === 'exported' &&
              (parent.type === 'ExportSpecifier' ||
                parent.type === 'ExportNamespaceSpecifier')));

        if (!isNonComputedProperty) {
          usedNames.add(name);
          return;
        }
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
      visit(child, value, key);
    }
  };

  visit(program, null, null);

  return [...candidates.entries()]
    .filter(([name]) => !usedNames.has(name))
    .map(([localName, info]) => ({ line: info.line, localName }));
}

const NON_COMPONENT_REGISTRY_REEXPORT_PREFILTER_RE =
  /@\/registry\/(?:lib|hooks)\//;
const NON_COMPONENT_REGISTRY_SPECIFIER_RE = /^@\/registry\/(?:lib|hooks)\//;

export type NonComponentRegistryReexport = Readonly<{
  line: number;
  specifier: string;
}>;

export function findNonComponentRegistryReexports(
  source: string,
  filePath = '<source>'
): readonly NonComponentRegistryReexport[] {
  if (
    !NON_COMPONENT_REGISTRY_REEXPORT_PREFILTER_RE.test(source) ||
    !/\bexport\b/.test(source)
  ) {
    return [];
  }

  const program = parseModuleProgram(source, filePath);
  const violations: NonComponentRegistryReexport[] = [];

  for (const statement of (program.body as unknown[] | undefined) ?? []) {
    if (!isAstNode(statement)) continue;
    if (
      statement.type !== 'ExportNamedDeclaration' &&
      statement.type !== 'ExportAllDeclaration'
    ) {
      continue;
    }
    const mod = isAstNode(statement.source) ? statement.source : null;
    if (
      !mod ||
      mod.type !== 'StringLiteral' ||
      typeof mod.value !== 'string' ||
      !NON_COMPONENT_REGISTRY_SPECIFIER_RE.test(mod.value)
    ) {
      continue;
    }
    violations.push({
      line: mod.loc?.start.line ?? statement.loc?.start.line ?? 1,
      specifier: mod.value,
    });
  }

  return violations;
}

const INPUT_JSX_PREFILTER_RE = /<Input\b/;
const INPUT_VALUE_ATTR_PREFILTER_RE = /\b(?:defaultValue|value)\s*=\s*\{/;
const SHADCN_INPUT_IMPORT_RE =
  /^(?:@\/components\/ui\/input|@\/registry\/(?:bases\/[^/]+\/)?ui\/input)$/;
const NUMERIC_BINARY_OPS = new Set(['-', '*', '/', '%', '**']);
const NUMERIC_GLOBAL_CALLS = new Set(['Number', 'parseFloat', 'parseInt']);

function isObviouslyNumericExpression(node: AstNode | null): boolean {
  if (!node) return false;
  if (node.type === 'NumericLiteral') return true;
  if (
    node.type === 'ParenthesizedExpression' ||
    node.type === 'TSAsExpression' ||
    node.type === 'TSSatisfiesExpression' ||
    node.type === 'TSNonNullExpression'
  ) {
    return isObviouslyNumericExpression(
      isAstNode(node.expression) ? node.expression : null
    );
  }
  if (
    node.type === 'UnaryExpression' &&
    (node.operator === '+' || node.operator === '-')
  ) {
    return true;
  }
  if (node.type === 'BinaryExpression') {
    if (
      typeof node.operator === 'string' &&
      NUMERIC_BINARY_OPS.has(node.operator)
    ) {
      return true;
    }
    if (node.operator === '+') {
      const left = isAstNode(node.left) ? node.left : null;
      const right = isAstNode(node.right) ? node.right : null;
      return (
        isObviouslyNumericExpression(left) ||
        isObviouslyNumericExpression(right)
      );
    }
  }
  if (node.type === 'CallExpression' && isAstNode(node.callee)) {
    if (
      node.callee.type === 'Identifier' &&
      typeof node.callee.name === 'string' &&
      NUMERIC_GLOBAL_CALLS.has(node.callee.name)
    ) {
      return true;
    }
    if (
      node.callee.type === 'MemberExpression' &&
      isAstNode(node.callee.object) &&
      node.callee.object.type === 'Identifier' &&
      node.callee.object.name === 'Math'
    ) {
      return true;
    }
  }
  return false;
}

export type NumericInputValueProp = Readonly<{
  line: number;
  propName: 'defaultValue' | 'value';
}>;

export function findNumericInputValueProps(
  source: string,
  filePath = '<source>'
): readonly NumericInputValueProp[] {
  if (
    !INPUT_JSX_PREFILTER_RE.test(source) ||
    !INPUT_VALUE_ATTR_PREFILTER_RE.test(source)
  ) {
    return [];
  }

  const program = parseModuleProgram(source, filePath);
  const inputLocalNames = new Set<string>();

  for (const statement of (program.body as unknown[] | undefined) ?? []) {
    if (!isAstNode(statement) || statement.type !== 'ImportDeclaration') {
      continue;
    }
    const mod = isAstNode(statement.source) ? statement.source : null;
    if (
      !mod ||
      mod.type !== 'StringLiteral' ||
      typeof mod.value !== 'string' ||
      !SHADCN_INPUT_IMPORT_RE.test(mod.value)
    ) {
      continue;
    }
    for (const specifier of (statement.specifiers as unknown[] | undefined) ??
      []) {
      if (!isAstNode(specifier) || specifier.type !== 'ImportSpecifier') {
        continue;
      }
      const imported = isAstNode(specifier.imported)
        ? specifier.imported
        : null;
      const local = isAstNode(specifier.local) ? specifier.local : null;
      if (
        imported?.type === 'Identifier' &&
        imported.name === 'Input' &&
        local?.type === 'Identifier' &&
        typeof local.name === 'string'
      ) {
        inputLocalNames.add(local.name);
      }
    }
  }

  if (inputLocalNames.size === 0) return [];

  const violations: NumericInputValueProp[] = [];
  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (!isAstNode(value)) return;
    if (
      value.type === 'JSXOpeningElement' &&
      isAstNode(value.name) &&
      value.name.type === 'JSXIdentifier' &&
      typeof value.name.name === 'string' &&
      inputLocalNames.has(value.name.name)
    ) {
      for (const attr of (value.attributes as unknown[] | undefined) ?? []) {
        if (!isAstNode(attr) || attr.type !== 'JSXAttribute') continue;
        const attrName = isAstNode(attr.name) ? attr.name : null;
        if (
          !attrName ||
          attrName.type !== 'JSXIdentifier' ||
          (attrName.name !== 'defaultValue' && attrName.name !== 'value')
        ) {
          continue;
        }
        const attrValue = isAstNode(attr.value) ? attr.value : null;
        if (
          attrValue?.type === 'JSXExpressionContainer' &&
          isObviouslyNumericExpression(
            isAstNode(attrValue.expression) ? attrValue.expression : null
          )
        ) {
          violations.push({
            line: attr.loc?.start.line ?? value.loc?.start.line ?? 1,
            propName: attrName.name,
          });
        }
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
      visit(child);
    }
  };

  visit(program);
  return violations;
}
