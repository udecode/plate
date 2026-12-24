import {
  type AstNode,
  collectPatternNames,
  getNodeEnd,
  getNodeStart,
  isAstNode,
  isReferenceIdentifier,
  walkAst,
} from './ast';
import type { CodemodEdit } from './types';

export type SpecifierEntry = {
  importKind: 'type' | 'value';
  importedName: string;
  localName: string;
};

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

export const dedupeSpecifiers = (
  entries: readonly SpecifierEntry[]
): SpecifierEntry[] => {
  const deduped = new Map<string, SpecifierEntry>();
  for (const entry of entries) {
    const key = `${entry.importedName}\0${entry.localName}`;
    const existing = deduped.get(key);
    // Value import subsumes type-only import of the same binding.
    if (
      !existing ||
      (existing.importKind === 'type' && entry.importKind === 'value')
    ) {
      deduped.set(key, entry);
    }
  }
  return [...deduped.values()].sort(
    (a, b) =>
      a.importedName.localeCompare(b.importedName) ||
      a.localName.localeCompare(b.localName)
  );
};

const formatSpecifierItems = (
  list: readonly SpecifierEntry[],
  useInlineType: boolean
) =>
  list.map((entry) => {
    const prefix = useInlineType && entry.importKind === 'type' ? 'type ' : '';
    return entry.importedName === entry.localName
      ? `${prefix}${entry.importedName}`
      : `${prefix}${entry.importedName} as ${entry.localName}`;
  });

export const formatImportDeclaration = (
  moduleSpecifier: string,
  entries: readonly SpecifierEntry[],
  quote: "'" | '"',
  options?: Readonly<{ defaultLocal?: string; wrapWidth?: number }>
): string => {
  const defaultLocal = options?.defaultLocal;
  const wrapWidth = options?.wrapWidth ?? 80;
  const list = dedupeSpecifiers(entries);

  if (list.length === 0 && defaultLocal) {
    return `import ${defaultLocal} from ${quote}${moduleSpecifier}${quote};`;
  }

  // `import Foo, type { Bar }` is invalid TS; keep inline `type` when a default import is present.
  const allTypes =
    !defaultLocal &&
    list.length > 0 &&
    list.every((e) => e.importKind === 'type');
  const formatted = formatSpecifierItems(list, !allTypes);
  const lead = defaultLocal
    ? `import ${defaultLocal},`
    : allTypes
      ? 'import type'
      : 'import';

  const singleLine = `${lead} { ${formatted.join(', ')} } from ${quote}${moduleSpecifier}${quote};`;
  if (singleLine.length <= wrapWidth) return singleLine;

  return `${lead} {\n  ${formatted.join(',\n  ')},\n} from ${quote}${moduleSpecifier}${quote};`;
};

export const formatExportDeclaration = (
  moduleSpecifier: string,
  entries: readonly SpecifierEntry[],
  quote: "'" | '"',
  wrapWidth = 80
): string => {
  const list = dedupeSpecifiers(entries);
  const allTypes =
    list.length > 0 && list.every((e) => e.importKind === 'type');
  const formatted = formatSpecifierItems(list, !allTypes);
  const lead = allTypes ? 'export type' : 'export';

  const singleLine = `${lead} { ${formatted.join(', ')} } from ${quote}${moduleSpecifier}${quote};`;
  if (singleLine.length <= wrapWidth) return singleLine;

  return `${lead} {\n  ${formatted.join(',\n  ')},\n} from ${quote}${moduleSpecifier}${quote};`;
};

export const statementDeleteEnd = (source: string, nodeEnd: number): number => {
  if (source[nodeEnd] === '\r' && source[nodeEnd + 1] === '\n') {
    return nodeEnd + 2;
  }
  if (source[nodeEnd] === '\n') return nodeEnd + 1;
  return nodeEnd;
};

export const collectIdentifierRenameEdits = (
  root: AstNode,
  renames: ReadonlyMap<string, string>,
  edits: CodemodEdit[],
  options?: Readonly<{ includeExportLocal?: boolean; includeJsx?: boolean }>
): void => {
  if (renames.size === 0) return;

  const includeExportLocal = Boolean(options?.includeExportLocal);
  const includeJsx = Boolean(options?.includeJsx);

  walkAst(root, (node, walk) => {
    const { parent } = walk;

    if (
      node.type === 'Identifier' &&
      typeof node.name === 'string' &&
      isReferenceIdentifier(node, parent, { includeExportLocal }) &&
      !(
        parent?.type === 'ExportSpecifier' &&
        isAstNode(walk.ancestors.at(-2)?.source)
      )
    ) {
      const nextName = renames.get(node.name);
      if (!nextName || walk.isShadowed(node.name)) return;

      if (
        parent?.type === 'ObjectProperty' &&
        parent.shorthand &&
        parent.key === node
      ) {
        edits.push({
          end: getNodeEnd(node),
          replacement: `${node.name}: ${nextName}`,
          start: getNodeStart(node),
        });
        return;
      }
      // Skip the value node of a shorthand object property since key already rewrote it.
      if (
        parent?.type === 'ObjectProperty' &&
        parent.shorthand &&
        parent.value === node
      ) {
        return;
      }

      const isShorthandExport =
        includeExportLocal &&
        parent?.type === 'ExportSpecifier' &&
        parent.local === node &&
        isAstNode(parent.exported) &&
        getNodeStart(parent.exported) === getNodeStart(node) &&
        getNodeEnd(parent.exported) === getNodeEnd(node);

      edits.push({
        end: getNodeEnd(node),
        replacement: isShorthandExport
          ? `${nextName} as ${node.name}`
          : nextName,
        start: getNodeStart(node),
      });
      return;
    }

    if (
      includeJsx &&
      node.type === 'JSXIdentifier' &&
      typeof node.name === 'string'
    ) {
      const nextName = renames.get(node.name);
      if (!nextName || walk.isShadowed(node.name)) return;

      const isTagName =
        (parent?.type === 'JSXOpeningElement' && parent.name === node) ||
        (parent?.type === 'JSXClosingElement' && parent.name === node) ||
        (parent?.type === 'JSXMemberExpression' && parent.object === node);
      if (!isTagName) return;

      edits.push({
        end: getNodeEnd(node),
        replacement: nextName,
        start: getNodeStart(node),
      });
    }
  });
};
