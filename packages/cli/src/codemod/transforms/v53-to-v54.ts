import { extname } from 'node:path';

import { parse, type ParserPlugin } from '@babel/parser';

import { applyCodemodEdits, buildTodoCommentEdit } from '../splice';
import type {
  CodemodDefinition,
  CodemodDiagnostic,
  CodemodEdit,
  CodemodTransformOptions,
  CodemodTransformResult,
} from '../types';
import {
  V53_STRUCTURAL_ELEMENT_DIAGNOSTICS,
  V53_TO_V54_ELEMENT_TYPE_RENAMES,
  V53_TO_V54_MANUAL_MODULES,
  V53_TO_V54_MODULE_MAP,
  V53_TO_V54_SYMBOL_RENAMES,
  V54_KEPT_SCOPED_PACKAGES,
} from './v53-to-v54-classification';

type AstNode = {
  [key: string]: unknown;
  end?: number | null;
  loc?: {
    start: { column: number; line: number };
  } | null;
  start?: number | null;
  type: string;
};

type SpecifierEntry = {
  importKind: 'type' | 'value';
  importedName: string;
  localName: string;
};

type WalkState = {
  ancestors: AstNode[];
  scopes: Array<Set<string>>;
};

const QUICK_V53_CHECK =
  /(?:@platejs\/|['"]platejs(?:\/(?:react|static))?['"]|\b(?:usePlateEditor|createPlateEditor|createSlateEditor|createPlatePlugin|createSlatePlugin|toPlatePlugin|PlateContent|PlateElement|PlateLeaf|PlateText|PlateStatic|SlateElement|SlateLeaf|serializePlainText)\b|\.withComponent\s*\(|\.tf\b)/;

const LEGACY_HEADING_RE = /^h([1-6])$/;

const SCOPE_NODE_TYPES = new Set([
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
  'SwitchCase',
  'SwitchStatement',
]);

const STATEMENT_NODE_TYPES = new Set([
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

const getBabelPluginsForFile = (filePath: string): ParserPlugin[] => {
  const ext = extname(filePath).toLowerCase();

  if (ext === '.ts' || ext === '.mts' || ext === '.cts') {
    return ['typescript', 'decorators-legacy'];
  }
  if (ext === '.tsx') {
    return ['typescript', 'jsx', 'decorators-legacy'];
  }

  return ['jsx', 'decorators-legacy'];
};

const parseSource = (source: string, filePath: string): AstNode =>
  parse(source, {
    plugins: getBabelPluginsForFile(filePath),
    sourceType: 'unambiguous',
  }) as unknown as AstNode;

const isAstNode = (value: unknown): value is AstNode =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { type?: unknown }).type === 'string';

const collectPatternNames = (
  node: AstNode | null | undefined,
  out: Set<string>
) => {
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
        } else {
          collectPatternNames(prop.value as AstNode, out);
        }
      }
      break;
    }
    case 'RestElement': {
      collectPatternNames(node.argument as AstNode, out);
      break;
    }
    default: {
      break;
    }
  }
};

const collectDeclaredInScope = (node: AstNode): Set<string> => {
  const names = new Set<string>();

  if (
    node.type === 'ArrowFunctionExpression' ||
    node.type === 'FunctionDeclaration' ||
    node.type === 'FunctionExpression' ||
    node.type === 'ClassMethod' ||
    node.type === 'ClassPrivateMethod' ||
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
  }

  if (node.type === 'CatchClause' && isAstNode(node.param)) {
    collectPatternNames(node.param, names);
  }

  const body =
    node.type === 'BlockStatement'
      ? (node.body as AstNode[] | undefined)
      : node.type === 'SwitchCase'
        ? (node.consequent as AstNode[] | undefined)
        : undefined;

  for (const stmt of body ?? []) {
    if (stmt.type === 'VariableDeclaration') {
      const decls = stmt.declarations as AstNode[] | undefined;
      for (const decl of decls ?? []) {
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

  if (
    (node.type === 'ForStatement' ||
      node.type === 'ForInStatement' ||
      node.type === 'ForOfStatement') &&
    isAstNode(node.init ?? node.left)
  ) {
    const init = (node.init ?? node.left) as AstNode;
    if (init.type === 'VariableDeclaration') {
      const decls = init.declarations as AstNode[] | undefined;
      for (const decl of decls ?? []) {
        collectPatternNames(decl.id as AstNode, names);
      }
    }
  }

  return names;
};

const walkAst = (
  root: AstNode,
  visitor: (node: AstNode, walk: WalkState) => void
) => {
  const walk: WalkState = {
    ancestors: [],
    scopes: [],
  };

  const visit = (node: AstNode) => {
    const pushesScope = SCOPE_NODE_TYPES.has(node.type);
    if (pushesScope) {
      walk.scopes.push(collectDeclaredInScope(node));
    }

    visitor(node, walk);

    walk.ancestors.push(node);
    for (const [key, value] of Object.entries(node)) {
      if (
        key === 'loc' ||
        key === 'start' ||
        key === 'end' ||
        key === 'leadingComments' ||
        key === 'trailingComments' ||
        key === 'innerComments'
      ) {
        continue;
      }
      if (Array.isArray(value)) {
        for (const item of value) {
          if (isAstNode(item)) visit(item);
        }
      } else if (isAstNode(value)) {
        visit(value);
      }
    }
    walk.ancestors.pop();

    if (pushesScope) {
      walk.scopes.pop();
    }
  };

  visit(root);
};

const isShadowed = (name: string, walk: WalkState): boolean => {
  for (let i = walk.scopes.length - 1; i >= 0; i -= 1) {
    if (walk.scopes[i]?.has(name)) return true;
  }

  return false;
};

const locOf = (node: AstNode) => ({
  column: (node.loc?.start.column ?? 0) + 1,
  line: node.loc?.start.line ?? 1,
});

const getPropertyName = (prop: AstNode): string | null => {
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

const isReferenceIdentifier = (node: AstNode, parent: AstNode | undefined) => {
  if (!parent) return true;

  switch (parent.type) {
    case 'ImportSpecifier':
    case 'ImportDefaultSpecifier':
    case 'ImportNamespaceSpecifier':
    case 'ExportSpecifier':
    case 'LabeledStatement':
    case 'BreakStatement':
    case 'ContinueStatement':
    case 'MetaProperty': {
      return false;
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

const findEnclosingStatement = (
  ancestors: readonly AstNode[],
  node: AstNode
): { inJsxChildren: boolean; target: AstNode } => {
  for (let i = ancestors.length - 1; i >= 0; i -= 1) {
    const ancestor = ancestors[i];
    if (!ancestor) continue;

    if (ancestor.type === 'JSXElement' || ancestor.type === 'JSXFragment') {
      const parent = ancestors[i - 1];
      if (parent?.type === 'JSXElement' || parent?.type === 'JSXFragment') {
        return { inJsxChildren: true, target: ancestor };
      }
    }
    if (STATEMENT_NODE_TYPES.has(ancestor.type)) {
      return { inJsxChildren: false, target: ancestor };
    }
  }

  return { inJsxChildren: false, target: node };
};

const getScopedPackageName = (specifier: string): string | null => {
  if (!specifier.startsWith('@platejs/')) return null;
  const parts = specifier.split('/');
  if (parts.length < 2 || !parts[1]) return null;

  return `${parts[0]}/${parts[1]}`;
};

const isLegacyScopedSpecifier = (specifier: string): boolean => {
  const pkg = getScopedPackageName(specifier);
  return pkg !== null && !V54_KEPT_SCOPED_PACKAGES.has(pkg);
};

const detectQuote = (rawModuleLiteral: string): "'" | '"' =>
  rawModuleLiteral.startsWith('"') ? '"' : "'";

const formatSpecifiers = (entries: readonly SpecifierEntry[]): string => {
  const deduped = new Map<string, SpecifierEntry>();
  for (const entry of entries) {
    const key = `${entry.importedName}\0${entry.localName}`;
    const existing = deduped.get(key);
    if (!existing) {
      deduped.set(key, entry);
    } else if (existing.importKind === 'type' && entry.importKind === 'value') {
      // Value import subsumes type-only import of the same binding.
      deduped.set(key, entry);
    }
  }

  const sorted = [...deduped.values()].sort((a, b) =>
    a.importedName.localeCompare(b.importedName)
  );
  const allTypes =
    sorted.length > 0 && sorted.every((e) => e.importKind === 'type');

  const formatted = sorted.map((entry) => {
    const prefix = !allTypes && entry.importKind === 'type' ? 'type ' : '';
    if (entry.importedName === entry.localName) {
      return `${prefix}${entry.importedName}`;
    }

    return `${prefix}${entry.importedName} as ${entry.localName}`;
  });

  const singleLine = `{ ${formatted.join(', ')} }`;
  if (singleLine.length <= 72) {
    return `${allTypes ? 'type ' : ''}${singleLine}`;
  }

  return `${allTypes ? 'type ' : ''}{\n  ${formatted.join(',\n  ')},\n}`;
};

const renderImportStatement = (
  moduleName: string,
  entries: readonly SpecifierEntry[],
  quote: "'" | '"',
  defaultLocal?: string
): string => {
  const deduped = new Map<string, SpecifierEntry>();
  for (const entry of entries) {
    const key = `${entry.importedName}\0${entry.localName}`;
    const existing = deduped.get(key);
    if (
      !existing ||
      (existing.importKind === 'type' && entry.importKind === 'value')
    ) {
      deduped.set(key, entry);
    }
  }

  const list = [...deduped.values()];
  if (list.length === 0 && defaultLocal) {
    return `import ${defaultLocal} from ${quote}${moduleName}${quote};`;
  }

  const allTypes =
    !defaultLocal &&
    list.length > 0 &&
    list.every((e) => e.importKind === 'type');
  const namedBody = formatSpecifiers(
    allTypes
      ? list.map((entry) => ({ ...entry, importKind: 'value' as const }))
      : list
  );

  if (defaultLocal) {
    return `import ${defaultLocal}, ${namedBody} from ${quote}${moduleName}${quote};`;
  }

  return `import ${allTypes ? 'type ' : ''}${namedBody} from ${quote}${moduleName}${quote};`;
};

const renderExportStatement = (
  moduleName: string,
  entries: readonly SpecifierEntry[],
  quote: "'" | '"'
): string => {
  const allTypes =
    entries.length > 0 && entries.every((e) => e.importKind === 'type');
  const namedBody = formatSpecifiers(
    allTypes
      ? entries.map((entry) => ({ ...entry, importKind: 'value' as const }))
      : entries
  );

  return `export ${allTypes ? 'type ' : ''}${namedBody} from ${quote}${moduleName}${quote};`;
};

const collectTopLevelBoundNames = (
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

type Pass1Result = Readonly<{
  code: string;
  editsCount: number;
  plateEditorCreators: ReadonlySet<string>;
  plateRootComponents: ReadonlySet<string>;
}>;

const runPass1 = (
  source: string,
  filePath: string,
  diagnostics: CodemodDiagnostic[]
): Pass1Result => {
  const ast = parseSource(source, filePath);
  const program = ast.program as AstNode;
  const body = (program.body as AstNode[]) ?? [];

  const allTopLevelNames = collectTopLevelBoundNames(body);
  const edits: CodemodEdit[] = [];
  const localRenames = new Map<string, string>();
  const existingTargetImports = new Map<
    string,
    {
      defaultLocal?: string;
      entries: SpecifierEntry[];
      node: AstNode;
      quote: "'" | '"';
      touched: boolean;
    }
  >();
  const newTargetImports = new Map<
    string,
    { entries: SpecifierEntry[]; quote: "'" | '"' }
  >();
  const todoInsertions: CodemodEdit[] = [];

  const plateEditorCreators = new Set<string>();
  const plateRootComponents = new Set<string>();

  let firstLegacyImportNode: AstNode | null = null;
  let detectedQuote: "'" | '"' = "'";

  for (const stmt of body) {
    if (stmt.type !== 'ImportDeclaration') continue;
    const sourceNode = stmt.source as AstNode;
    const mod = String(sourceNode.value);
    const quote = detectQuote(
      source.slice(Number(sourceNode.start), Number(sourceNode.end))
    );
    const specifiers = (stmt.specifiers as AstNode[]) ?? [];
    const hasNamespace = specifiers.some(
      (s) => s.type === 'ImportNamespaceSpecifier'
    );
    if (hasNamespace) continue;

    if (
      (mod === 'platejs' ||
        mod.startsWith('platejs/') ||
        mod === '@platejs/test/playwright') &&
      !existingTargetImports.has(mod)
    ) {
      let defaultLocal: string | undefined;
      const entries: SpecifierEntry[] = [];
      const declKind = stmt.importKind === 'type' ? 'type' : 'value';

      for (const spec of specifiers) {
        if (spec.type === 'ImportDefaultSpecifier') {
          defaultLocal = String((spec.local as AstNode).name);
        } else if (spec.type === 'ImportSpecifier') {
          const imported = spec.imported as AstNode;
          const importedName =
            imported.type === 'Identifier'
              ? String(imported.name)
              : String(imported.value);
          const localName = String((spec.local as AstNode).name);
          const specKind =
            declKind === 'type' || spec.importKind === 'type'
              ? 'type'
              : 'value';
          entries.push({ importKind: specKind, importedName, localName });
        }
      }

      existingTargetImports.set(mod, {
        defaultLocal,
        entries,
        node: stmt,
        quote,
        touched: false,
      });
    }
  }

  const addImportedEntry = (
    targetModule: string,
    entry: SpecifierEntry,
    quote: "'" | '"'
  ) => {
    const existing = existingTargetImports.get(targetModule);
    if (existing) {
      existing.entries.push(entry);
      existing.touched = true;
      return;
    }
    const bucket = newTargetImports.get(targetModule);
    if (bucket) {
      bucket.entries.push(entry);
    } else {
      newTargetImports.set(targetModule, { entries: [entry], quote });
    }
  };

  const trackPlateBindings = (
    targetModule: string,
    targetName: string,
    localName: string
  ) => {
    if (
      (targetModule === 'platejs' || targetModule === 'platejs/react') &&
      (targetName === 'useCreateEditor' || targetName === 'createEditor')
    ) {
      plateEditorCreators.add(localName);
    }
    if (targetModule === 'platejs/react' && targetName === 'EditorRoot') {
      plateRootComponents.add(localName);
    }
  };

  for (const stmt of body) {
    if (stmt.type === 'ImportDeclaration') {
      const sourceNode = stmt.source as AstNode;
      const mod = String(sourceNode.value);
      const quote = detectQuote(
        source.slice(Number(sourceNode.start), Number(sourceNode.end))
      );
      const specifiers = (stmt.specifiers as AstNode[]) ?? [];
      const declKind = stmt.importKind === 'type' ? 'type' : 'value';

      const isLegacy = isLegacyScopedSpecifier(mod);
      const isPlateDirect =
        mod === 'platejs' ||
        mod === 'platejs/react' ||
        mod === 'platejs/static';

      if (!isLegacy && !isPlateDirect) continue;

      if (isPlateDirect) {
        let hasRenamedSpecifier = false;
        for (const spec of specifiers) {
          if (spec.type !== 'ImportSpecifier') continue;
          const imported = spec.imported as AstNode;
          const importedName =
            imported.type === 'Identifier'
              ? String(imported.name)
              : String(imported.value);
          if (
            Object.hasOwn(V53_TO_V54_SYMBOL_RENAMES, `${mod}#${importedName}`)
          ) {
            hasRenamedSpecifier = true;
          } else {
            const localName = String((spec.local as AstNode).name);
            trackPlateBindings(mod, importedName, localName);
          }
        }
        if (!hasRenamedSpecifier) continue;
      }

      if (isLegacy && !firstLegacyImportNode) {
        firstLegacyImportNode = stmt;
        detectedQuote = quote;
      }

      const hasNamespace = specifiers.some(
        (s) => s.type === 'ImportNamespaceSpecifier'
      );
      if (hasNamespace || specifiers.length === 0) {
        const mappedModule = V53_TO_V54_MODULE_MAP[mod];
        if (mappedModule) {
          edits.push({
            end: Number(sourceNode.end),
            replacement: `${quote}${mappedModule}${quote}`,
            start: Number(sourceNode.start),
          });
        } else {
          const manualReason =
            V53_TO_V54_MANUAL_MODULES[mod] ??
            `Legacy package "${mod}" has no direct v54 subpath; replace with the equivalent platejs subpath or copied @plate/* UI kit.`;
          const loc = locOf(stmt);
          diagnostics.push({
            code: 'v53-manual-package',
            column: loc.column,
            file: filePath,
            hint: manualReason,
            kind: 'manual',
            line: loc.line,
            message: `Manual migration required for "${mod}".`,
          });
          const todo = buildTodoCommentEdit(
            source,
            Number(stmt.start),
            false,
            'v53-manual-package',
            `${mod}: ${manualReason}`
          );
          if (todo) todoInsertions.push(todo);
        }
        continue;
      }

      const keptSpecifiers: SpecifierEntry[] = [];
      let defaultLocal: string | undefined;

      for (const spec of specifiers) {
        if (spec.type === 'ImportDefaultSpecifier') {
          defaultLocal = String((spec.local as AstNode).name);
          continue;
        }
        if (spec.type !== 'ImportSpecifier') continue;

        const imported = spec.imported as AstNode;
        const importedName =
          imported.type === 'Identifier'
            ? String(imported.name)
            : String(imported.value);
        const localName = String((spec.local as AstNode).name);
        const specKind: 'type' | 'value' =
          declKind === 'type' || spec.importKind === 'type' ? 'type' : 'value';

        const renameRule = V53_TO_V54_SYMBOL_RENAMES[`${mod}#${importedName}`];
        if (renameRule) {
          if (renameRule.diagnostic) {
            const loc = locOf(spec);
            diagnostics.push({
              code: renameRule.diagnostic.code,
              column: loc.column,
              file: filePath,
              hint: renameRule.diagnostic.hint,
              kind: renameRule.diagnostic.kind,
              line: loc.line,
              message: renameRule.diagnostic.message,
            });
          }

          const isAliased = localName !== importedName;
          const canRenameLocal =
            !isAliased &&
            renameRule.targetName !== importedName &&
            (!allTopLevelNames.has(renameRule.targetName) ||
              localRenames.get(importedName) === renameRule.targetName);

          const nextLocal = canRenameLocal ? renameRule.targetName : localName;
          if (canRenameLocal) {
            localRenames.set(localName, renameRule.targetName);
            allTopLevelNames.add(renameRule.targetName);
          }

          const nextKind: 'type' | 'value' =
            specKind === 'type' || renameRule.isTypeOnly ? 'type' : 'value';

          addImportedEntry(
            renameRule.targetModule,
            {
              importKind: nextKind,
              importedName: renameRule.targetName,
              localName: nextLocal,
            },
            quote
          );
          trackPlateBindings(
            renameRule.targetModule,
            renameRule.targetName,
            nextLocal
          );
          continue;
        }

        const mappedModule = V53_TO_V54_MODULE_MAP[mod];
        if (mappedModule) {
          addImportedEntry(
            mappedModule,
            { importKind: specKind, importedName, localName },
            quote
          );
          trackPlateBindings(mappedModule, importedName, localName);
          continue;
        }

        keptSpecifiers.push({ importKind: specKind, importedName, localName });
      }

      if (isPlateDirect) {
        const existing = existingTargetImports.get(mod);
        if (existing) {
          const addedByRules = existing.entries.filter(
            (e) =>
              !specifiers.some(
                (s) =>
                  s.type === 'ImportSpecifier' &&
                  String(
                    (s.imported as AstNode).type === 'Identifier'
                      ? (s.imported as AstNode).name
                      : (s.imported as AstNode).value
                  ) === e.importedName &&
                  String((s.local as AstNode).name) === e.localName
              )
          );
          existing.entries = [...keptSpecifiers, ...addedByRules];
          existing.touched = true;
        }
        continue;
      }

      if (keptSpecifiers.length === 0 && !defaultLocal) {
        let end = Number(stmt.end);
        if (source[end] === '\r' && source[end + 1] === '\n') end += 2;
        else if (source[end] === '\n') end += 1;
        edits.push({ end, replacement: '', start: Number(stmt.start) });
      } else {
        const manualReason =
          V53_TO_V54_MANUAL_MODULES[mod] ??
          `Legacy package "${mod}" has no direct v54 subpath; replace with the equivalent platejs subpath or copied @plate/* UI kit.`;
        const loc = locOf(stmt);
        diagnostics.push({
          code: 'v53-manual-package',
          column: loc.column,
          file: filePath,
          hint: manualReason,
          kind: 'manual',
          line: loc.line,
          message: `Manual migration required for "${mod}".`,
        });
        if (keptSpecifiers.length < specifiers.length) {
          edits.push({
            end: Number(stmt.end),
            replacement: renderImportStatement(
              mod,
              keptSpecifiers,
              quote,
              defaultLocal
            ),
            start: Number(stmt.start),
          });
        }
        const todo = buildTodoCommentEdit(
          source,
          Number(stmt.start),
          false,
          'v53-manual-package',
          `${mod}: ${manualReason}`
        );
        if (todo) todoInsertions.push(todo);
      }
      continue;
    }

    if (stmt.type === 'ExportNamedDeclaration' && isAstNode(stmt.source)) {
      const sourceNode = stmt.source;
      const mod = String(sourceNode.value);
      if (!isLegacyScopedSpecifier(mod)) continue;

      const quote = detectQuote(
        source.slice(Number(sourceNode.start), Number(sourceNode.end))
      );
      const specifiers = (stmt.specifiers as AstNode[]) ?? [];
      const declKind = stmt.exportKind === 'type' ? 'type' : 'value';
      const grouped = new Map<string, SpecifierEntry[]>();
      const kept: SpecifierEntry[] = [];

      for (const spec of specifiers) {
        if (spec.type !== 'ExportSpecifier') continue;
        const local = spec.local as AstNode;
        const exported = spec.exported as AstNode;
        const importedName =
          local.type === 'Identifier'
            ? String(local.name)
            : String(local.value);
        const exportedName =
          exported.type === 'Identifier'
            ? String(exported.name)
            : String(exported.value);
        const kind: 'type' | 'value' =
          declKind === 'type' || spec.exportKind === 'type' ? 'type' : 'value';

        const renameRule = V53_TO_V54_SYMBOL_RENAMES[`${mod}#${importedName}`];
        if (renameRule) {
          const list = grouped.get(renameRule.targetModule) ?? [];
          list.push({
            importKind: renameRule.isTypeOnly ? 'type' : kind,
            importedName: renameRule.targetName,
            localName: exportedName,
          });
          grouped.set(renameRule.targetModule, list);
          continue;
        }

        const mapped = V53_TO_V54_MODULE_MAP[mod];
        if (mapped) {
          const list = grouped.get(mapped) ?? [];
          list.push({
            importKind: kind,
            importedName,
            localName: exportedName,
          });
          grouped.set(mapped, list);
          continue;
        }

        kept.push({ importKind: kind, importedName, localName: exportedName });
      }

      if (grouped.size > 0) {
        const rendered = [...grouped.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([targetMod, list]) =>
            renderExportStatement(targetMod, list, quote)
          );
        if (kept.length > 0) {
          rendered.push(renderExportStatement(mod, kept, quote));
        }
        edits.push({
          end: Number(stmt.end),
          replacement: rendered.join('\n'),
          start: Number(stmt.start),
        });
      }

      if (kept.length > 0) {
        const manualReason =
          V53_TO_V54_MANUAL_MODULES[mod] ??
          `Legacy package "${mod}" has no direct v54 subpath.`;
        const loc = locOf(stmt);
        diagnostics.push({
          code: 'v53-manual-package',
          column: loc.column,
          file: filePath,
          hint: manualReason,
          kind: 'manual',
          line: loc.line,
          message: `Manual migration required for re-export from "${mod}".`,
        });
      }
    }
  }

  for (const [mod, existing] of existingTargetImports) {
    if (!existing.touched) continue;
    if (existing.entries.length === 0 && !existing.defaultLocal) {
      let end = Number(existing.node.end);
      if (source[end] === '\r' && source[end + 1] === '\n') end += 2;
      else if (source[end] === '\n') end += 1;
      edits.push({
        end,
        replacement: '',
        start: Number(existing.node.start),
      });
    } else {
      edits.push({
        end: Number(existing.node.end),
        replacement: renderImportStatement(
          mod,
          existing.entries,
          existing.quote,
          existing.defaultLocal
        ),
        start: Number(existing.node.start),
      });
    }
  }

  if (newTargetImports.size > 0) {
    const newLines = [...newTargetImports.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([mod, bucket]) =>
        renderImportStatement(
          mod,
          bucket.entries,
          bucket.quote ?? detectedQuote
        )
      )
      .join('\n');

    const anchorOffset = firstLegacyImportNode
      ? Number(firstLegacyImportNode.start)
      : (() => {
          const firstImport = body.find((s) => s.type === 'ImportDeclaration');
          return firstImport ? Number(firstImport.start) : 0;
        })();

    const existingAtAnchorIndex = edits.findIndex(
      (e) => e.start === anchorOffset && e.replacement === ''
    );
    if (existingAtAnchorIndex !== -1) {
      const existingAtAnchor = edits[existingAtAnchorIndex];
      if (existingAtAnchor) {
        edits[existingAtAnchorIndex] = {
          end: existingAtAnchor.end,
          replacement: `${newLines}\n`,
          start: existingAtAnchor.start,
        };
      }
    } else {
      edits.push({
        end: anchorOffset,
        replacement: `${newLines}\n`,
        start: anchorOffset,
      });
    }
  }

  if (localRenames.size > 0) {
    walkAst(program, (node, walk) => {
      const parent = walk.ancestors.at(-1);

      if (node.type === 'Identifier' && typeof node.name === 'string') {
        const nextName = localRenames.get(node.name);
        if (!nextName) return;
        if (isShadowed(node.name, walk)) return;
        if (!isReferenceIdentifier(node, parent)) return;

        if (
          parent?.type === 'ObjectProperty' &&
          parent.shorthand &&
          parent.key === node
        ) {
          edits.push({
            end: Number(node.end),
            replacement: `${node.name}: ${nextName}`,
            start: Number(node.start),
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

        edits.push({
          end: Number(node.end),
          replacement: nextName,
          start: Number(node.start),
        });
        return;
      }

      if (node.type === 'JSXIdentifier' && typeof node.name === 'string') {
        const nextName = localRenames.get(node.name);
        if (!nextName) return;
        if (isShadowed(node.name, walk)) return;

        const isTagName =
          (parent?.type === 'JSXOpeningElement' && parent.name === node) ||
          (parent?.type === 'JSXClosingElement' && parent.name === node) ||
          (parent?.type === 'JSXMemberExpression' && parent.object === node);
        if (!isTagName) return;

        edits.push({
          end: Number(node.end),
          replacement: nextName,
          start: Number(node.start),
        });
      }
    });
  }

  const allEdits = [...edits];
  for (const todo of todoInsertions) {
    const overlaps = allEdits.some(
      (e) =>
        (todo.start >= e.start && todo.start < e.end) ||
        (e.start === todo.start && e.end === todo.end)
    );
    if (!overlaps) {
      allEdits.push(todo);
    }
  }

  return {
    code: applyCodemodEdits(source, allEdits),
    editsCount: allEdits.length,
    plateEditorCreators,
    plateRootComponents,
  };
};

const runPass2 = (
  source: string,
  filePath: string,
  pass1: Pick<Pass1Result, 'plateEditorCreators' | 'plateRootComponents'>,
  diagnostics: CodemodDiagnostic[]
): { code: string; editsCount: number } => {
  const ast = parseSource(source, filePath);
  const program = ast.program as AstNode;
  const edits: CodemodEdit[] = [];
  const todoEdits: CodemodEdit[] = [];
  const scheduledTodos = new Set<string>();

  const scheduleTodo = (
    node: AstNode,
    ancestors: readonly AstNode[],
    kind: 'manual' | 'warning',
    code: string,
    message: string,
    hint?: string
  ) => {
    const loc = locOf(node);
    const { inJsxChildren, target } = findEnclosingStatement(ancestors, node);
    const key = `${Number(target.start)}:${code}`;
    if (scheduledTodos.has(key)) return;
    scheduledTodos.add(key);

    diagnostics.push({
      code,
      column: loc.column,
      file: filePath,
      hint,
      kind,
      line: loc.line,
      message,
    });

    if (kind === 'manual') {
      const todo = buildTodoCommentEdit(
        source,
        Number(target.start),
        inJsxChildren,
        code,
        message
      );
      if (todo) todoEdits.push(todo);
    }
  };

  walkAst(program, (node, walk) => {
    if (node.type === 'CallExpression') {
      const callee = node.callee as AstNode;
      const args = (node.arguments as AstNode[]) ?? [];

      if (
        callee.type === 'MemberExpression' &&
        !callee.computed &&
        isAstNode(callee.property) &&
        callee.property.type === 'Identifier' &&
        callee.property.name === 'withComponent'
      ) {
        if (args.length === 1 && args[0] && args[0].type !== 'SpreadElement') {
          const argText = source.slice(
            Number(args[0].start),
            Number(args[0].end)
          );
          edits.push({
            end: Number(node.end),
            replacement: `configure({ component: ${argText} })`,
            start: Number(callee.property.start),
          });
        } else {
          scheduleTodo(
            node,
            walk.ancestors,
            'manual',
            'v53-with-component',
            '.withComponent() was removed in v54; use .configure({ component }) instead.'
          );
        }
        return;
      }

      if (
        callee.type === 'Identifier' &&
        typeof callee.name === 'string' &&
        pass1.plateEditorCreators.has(callee.name) &&
        !isShadowed(callee.name, walk)
      ) {
        const firstArg = args[0];
        if (firstArg?.type === 'ObjectExpression') {
          const props = (firstArg.properties as AstNode[]) ?? [];
          const hasInitialValue = props.some(
            (p) =>
              p.type === 'ObjectProperty' &&
              getPropertyName(p) === 'initialValue'
          );
          const valueProp = props.find(
            (p) => p.type === 'ObjectProperty' && getPropertyName(p) === 'value'
          );
          if (valueProp && !hasInitialValue) {
            const keyNode = valueProp.key as AstNode;
            if (valueProp.shorthand) {
              edits.push({
                end: Number(valueProp.end),
                replacement: 'initialValue: value',
                start: Number(valueProp.start),
              });
            } else {
              edits.push({
                end: Number(keyNode.end),
                replacement: 'initialValue',
                start: Number(keyNode.start),
              });
            }
          }
        }
      }

      if (
        callee.type === 'MemberExpression' &&
        !callee.computed &&
        isAstNode(callee.property) &&
        callee.property.type === 'Identifier' &&
        (callee.property.name === 'getApi' ||
          callee.property.name === 'getTransforms')
      ) {
        const method = String(callee.property.name);
        scheduleTodo(
          node,
          walk.ancestors,
          'manual',
          'editor-get-api-removed',
          `editor.${method}(...) was removed in v54; use editor.plugin(Plugin).api or editor.plugin(Plugin).update instead.`
        );
      }

      if (
        callee.type === 'Identifier' &&
        callee.name === 'serializePlainText' &&
        !isShadowed('serializePlainText', walk)
      ) {
        const loc = locOf(node);
        diagnostics.push({
          code: 'v53-serialize-plain-text',
          column: loc.column,
          file: filePath,
          hint: 'Use serializePlainText(editor).data for a live editor, or serializePlainText(document, { plugins }).data when detached.',
          kind: 'warning',
          line: loc.line,
          message:
            'v54 serializePlainText returns { data, diagnostics } and expects (editor) or (document, { plugins }).',
        });
      }
      return;
    }

    if (
      node.type === 'MemberExpression' &&
      !node.computed &&
      isAstNode(node.property) &&
      node.property.type === 'Identifier' &&
      node.property.name === 'tf'
    ) {
      scheduleTodo(
        node,
        walk.ancestors,
        'manual',
        'editor-tf-removed',
        'editor.tf was removed in v54; use editor.update.*, editor.update((tx) => ...), or editor.plugin(Plugin).update.*.'
      );
      return;
    }

    if (
      node.type === 'JSXOpeningElement' &&
      isAstNode(node.name) &&
      node.name.type === 'JSXIdentifier' &&
      typeof node.name.name === 'string' &&
      pass1.plateRootComponents.has(node.name.name) &&
      !isShadowed(node.name.name, walk)
    ) {
      const attrs = (node.attributes as AstNode[]) ?? [];
      const onChangeAttr = attrs.find(
        (a) =>
          a.type === 'JSXAttribute' &&
          isAstNode(a.name) &&
          a.name.type === 'JSXIdentifier' &&
          a.name.name === 'onChange'
      );
      if (onChangeAttr) {
        scheduleTodo(
          onChangeAttr,
          walk.ancestors,
          'manual',
          'plate-on-change',
          '<EditorRoot onChange> was replaced by onValueChange, onSelectionChange, and onCommit in v54.'
        );
      }
      return;
    }

    if (node.type === 'ObjectExpression') {
      const props = (node.properties as AstNode[]) ?? [];
      const hasChildren = props.some(
        (p) => p.type === 'ObjectProperty' && getPropertyName(p) === 'children'
      );
      if (!hasChildren) return;

      const typeProp = props.find(
        (p) => p.type === 'ObjectProperty' && getPropertyName(p) === 'type'
      );
      if (!typeProp || !isAstNode(typeProp.value)) return;
      if (typeProp.value.type !== 'StringLiteral') return;

      const rawType = String(typeProp.value.value);
      const quote = detectQuote(
        source.slice(Number(typeProp.value.start), Number(typeProp.value.end))
      );

      const directRename = V53_TO_V54_ELEMENT_TYPE_RENAMES[rawType];
      if (directRename) {
        edits.push({
          end: Number(typeProp.value.end),
          replacement: `${quote}${directRename}${quote}`,
          start: Number(typeProp.value.start),
        });
        return;
      }

      const headingMatch = LEGACY_HEADING_RE.exec(rawType);
      if (headingMatch) {
        const hasLevel = props.some(
          (p) => p.type === 'ObjectProperty' && getPropertyName(p) === 'level'
        );
        if (!hasLevel) {
          edits.push({
            end: Number(typeProp.end),
            replacement: `${source.slice(Number(typeProp.start), Number(typeProp.value.start))}${quote}heading${quote}, level: ${headingMatch[1]}`,
            start: Number(typeProp.start),
          });
        }
        return;
      }

      if (rawType === 'th') {
        const hasHeader = props.some(
          (p) => p.type === 'ObjectProperty' && getPropertyName(p) === 'header'
        );
        if (!hasHeader) {
          edits.push({
            end: Number(typeProp.end),
            replacement: `${source.slice(Number(typeProp.start), Number(typeProp.value.start))}${quote}tableCell${quote}, header: true`,
            start: Number(typeProp.start),
          });
        }
        return;
      }

      const structuralDiag = V53_STRUCTURAL_ELEMENT_DIAGNOSTICS[rawType];
      if (structuralDiag) {
        scheduleTodo(
          typeProp,
          walk.ancestors,
          'manual',
          `v53-element-${rawType}`,
          structuralDiag
        );
      }
    }
  });

  const mergedTodosByOffset = new Map<number, string>();
  for (const edit of todoEdits) {
    const existing = mergedTodosByOffset.get(edit.start);
    mergedTodosByOffset.set(
      edit.start,
      existing ? `${existing}${edit.replacement}` : edit.replacement
    );
  }
  const combinedEdits: CodemodEdit[] = [...edits];
  for (const [offset, replacement] of mergedTodosByOffset) {
    const overlaps = combinedEdits.some(
      (e) => offset > e.start && offset < e.end
    );
    if (!overlaps) {
      combinedEdits.push({ end: offset, replacement, start: offset });
    }
  }

  return {
    code: applyCodemodEdits(source, combinedEdits),
    editsCount: combinedEdits.length,
  };
};

export const transformV53ToV54 = ({
  filePath,
  source,
}: CodemodTransformOptions): CodemodTransformResult => {
  if (!QUICK_V53_CHECK.test(source)) {
    return {
      changed: false,
      code: source,
      diagnostics: [],
      editsApplied: 0,
      skipped: true,
    };
  }

  const diagnostics: CodemodDiagnostic[] = [];
  const p1 = runPass1(source, filePath, diagnostics);
  const p2 = runPass2(p1.code, filePath, p1, diagnostics);
  const changed = p2.code !== source;

  if (changed) {
    try {
      parseSource(p2.code, filePath);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Codemod produced invalid syntax for ${filePath}; refusing to write (${reason}).`,
        { cause: error }
      );
    }
  }

  return {
    changed,
    code: p2.code,
    diagnostics,
    editsApplied: p1.editsCount + p2.editsCount,
  };
};

export const v53ToV54Codemod: CodemodDefinition = {
  description:
    'Migrate a Plate v53 (@platejs/*) codebase to v54 (platejs/* imports, EditorRoot/EditorContent, useCreateEditor, .configure({ component }), literal element types, and structured TODOs).',
  id: 'v53-to-v54',
  packageJsonPolicy: 'v53-to-v54',
  transform: transformV53ToV54,
  updatesPackageJson: true,
};
