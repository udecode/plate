import { type AstNode, collectPatternNames, isAstNode, walkAst } from './ast';

export {
  type SpecifierEntry,
  collectIdentifierRenameEdits,
  dedupeSpecifiers,
  formatExportDeclaration,
  formatImportDeclaration,
  statementDeleteEnd,
} from './import-format';

export type ImportBinding = {
  importKind: 'type' | 'value';
  importedName: string;
  localName: string;
  sourceModule: string;
};

export type BindingMap = Map<string, ImportBinding>;

export const detectQuote = (rawModuleLiteral: string): "'" | '"' =>
  rawModuleLiteral.startsWith('"') ? '"' : "'";

export const getImportedName = (node: AstNode): string =>
  node.type === 'Identifier' ? String(node.name) : String(node.value);

export const collectImports = (
  ast: AstNode,
  matchModule: (specifier: string) => boolean
): BindingMap => {
  const bindings: BindingMap = new Map();
  const program = ast.program as AstNode | undefined;
  const body = (program?.body as AstNode[] | undefined) ?? [];

  for (const stmt of body) {
    if (stmt.type !== 'ImportDeclaration') continue;
    const sourceNode = stmt.source as AstNode | undefined;
    const sourceModule = sourceNode?.value;
    if (typeof sourceModule !== 'string' || !matchModule(sourceModule)) {
      continue;
    }
    const declImportKind = stmt.importKind === 'type' ? 'type' : 'value';
    const specifiers = (stmt.specifiers as AstNode[] | undefined) ?? [];
    for (const spec of specifiers) {
      if (spec.type !== 'ImportSpecifier') continue;
      const imported = spec.imported as AstNode;
      const local = spec.local as AstNode;
      const importedName = getImportedName(imported);
      const localName = String(local.name);
      const specKind =
        declImportKind === 'type' || spec.importKind === 'type'
          ? 'type'
          : 'value';
      bindings.set(localName, {
        importKind: specKind,
        importedName,
        localName,
        sourceModule,
      });
    }
  }

  return bindings;
};

export const collectDeclaredAndImportedNames = (
  ast: AstNode
): {
  isTargetOccupied: (targetModule: string, targetName: string) => boolean;
} => {
  const nonImportDeclared = new Set<string>();
  const importedSpecs = new Map<
    string,
    Array<{
      importedName: string | null;
      mergeablePlateStmt: boolean;
      sourceModule: string;
    }>
  >();

  const recordImport = (
    localName: string,
    sourceModule: string,
    importedName: string | null,
    mergeablePlateStmt: boolean
  ) => {
    const list = importedSpecs.get(localName) ?? [];
    list.push({ importedName, mergeablePlateStmt, sourceModule });
    importedSpecs.set(localName, list);
  };

  const program = ast.program as AstNode | undefined;
  const body = (program?.body as AstNode[] | undefined) ?? [];
  const plateImportStmtCount = new Map<string, number>();

  for (const stmt of body) {
    if (stmt.type !== 'ImportDeclaration') continue;
    const mod = (stmt.source as AstNode | undefined)?.value;
    if (typeof mod !== 'string') continue;
    const specs = (stmt.specifiers as AstNode[] | undefined) ?? [];
    const mergeablePlateStmt =
      (mod === 'platejs' || mod.startsWith('platejs/')) &&
      specs.length > 0 &&
      specs.every((s) => s.type === 'ImportSpecifier');
    if (mod === 'platejs' || mod.startsWith('platejs/')) {
      plateImportStmtCount.set(mod, (plateImportStmtCount.get(mod) ?? 0) + 1);
    }
    for (const spec of specs) {
      const local = spec.local as AstNode | undefined;
      if (!local || typeof local.name !== 'string') continue;
      if (spec.type === 'ImportSpecifier') {
        const importedName = getImportedName(spec.imported as AstNode);
        recordImport(local.name, mod, importedName, mergeablePlateStmt);
      } else {
        recordImport(local.name, mod, null, false);
      }
    }
  }

  walkAst(ast, (node) => {
    if (node.type === 'VariableDeclarator' && isAstNode(node.id)) {
      collectPatternNames(node.id, nonImportDeclared);
    }
    if (
      (node.type === 'FunctionDeclaration' ||
        node.type === 'FunctionExpression' ||
        node.type === 'ClassDeclaration' ||
        node.type === 'ClassExpression' ||
        node.type === 'TSDeclareFunction' ||
        node.type === 'TSImportEqualsDeclaration' ||
        node.type === 'TSTypeAliasDeclaration' ||
        node.type === 'TSInterfaceDeclaration' ||
        node.type === 'TSEnumDeclaration' ||
        node.type === 'TSModuleDeclaration') &&
      isAstNode(node.id) &&
      typeof node.id.name === 'string'
    ) {
      nonImportDeclared.add(node.id.name);
    }
    if (node.type === 'TSTypeParameter' && typeof node.name === 'string') {
      nonImportDeclared.add(node.name);
    }
    if (
      node.type === 'FunctionDeclaration' ||
      node.type === 'FunctionExpression' ||
      node.type === 'ArrowFunctionExpression' ||
      node.type === 'ObjectMethod' ||
      node.type === 'ClassMethod' ||
      node.type === 'ClassPrivateMethod'
    ) {
      for (const param of (node.params as AstNode[] | undefined) ?? []) {
        collectPatternNames(param, nonImportDeclared);
      }
    }
    if (node.type === 'CatchClause') {
      collectPatternNames(node.param as AstNode | null, nonImportDeclared);
    }
  });

  const isTargetOccupied = (
    targetModule: string,
    targetName: string
  ): boolean => {
    if (nonImportDeclared.has(targetName)) return true;
    const specs = importedSpecs.get(targetName);
    if (!specs || specs.length === 0) return false;
    if ((plateImportStmtCount.get(targetModule) ?? 0) > 1) return true;
    return !specs.every(
      (s) =>
        s.mergeablePlateStmt &&
        s.sourceModule === targetModule &&
        s.importedName === targetName
    );
  };

  return { isTargetOccupied };
};

export const collectTopLevelBoundNames = (
  programBody: readonly AstNode[]
): Set<string> => {
  const bound = new Set<string>();
  for (const stmt of programBody) {
    if (stmt.type === 'VariableDeclaration') {
      for (const decl of (stmt.declarations as AstNode[]) ?? []) {
        collectPatternNames(decl.id as AstNode, bound);
      }
    } else if (
      (stmt.type === 'FunctionDeclaration' ||
        stmt.type === 'ClassDeclaration' ||
        stmt.type === 'TSTypeAliasDeclaration' ||
        stmt.type === 'TSInterfaceDeclaration' ||
        stmt.type === 'TSEnumDeclaration') &&
      isAstNode(stmt.id) &&
      typeof stmt.id.name === 'string'
    ) {
      bound.add(stmt.id.name);
    } else if (
      stmt.type === 'ExportNamedDeclaration' &&
      isAstNode(stmt.declaration)
    ) {
      const inner = stmt.declaration;
      if (inner.type === 'VariableDeclaration') {
        for (const decl of (inner.declarations as AstNode[]) ?? []) {
          collectPatternNames(decl.id as AstNode, bound);
        }
      } else if (isAstNode(inner.id) && typeof inner.id.name === 'string') {
        bound.add(inner.id.name);
      }
    } else if (
      stmt.type === 'ExportDefaultDeclaration' &&
      isAstNode(stmt.declaration) &&
      isAstNode(stmt.declaration.id) &&
      typeof stmt.declaration.id.name === 'string'
    ) {
      bound.add(stmt.declaration.id.name);
    } else if (stmt.type === 'ImportDeclaration') {
      for (const spec of (stmt.specifiers as AstNode[]) ?? []) {
        if (isAstNode(spec.local) && typeof spec.local.name === 'string') {
          bound.add(spec.local.name);
        }
      }
    }
  }
  return bound;
};
