import {
  type AstNode,
  getNodeEnd,
  getNodeStart,
  isAstNode,
  makeDiagnostic,
  unwrapTsExpr,
  walkAst,
} from '../../ast';
import {
  collectIdentifierRenameEdits,
  collectTopLevelBoundNames,
  detectQuote,
  formatImportDeclaration,
  getImportedName,
  type SpecifierEntry,
  statementDeleteEnd,
} from '../../imports';
import {
  applyCodemodEdits,
  buildTodoCommentEdit,
  mergeTodoEdits,
} from '../../splice';
import type { CodemodDiagnostic, CodemodEdit } from '../../types';
import {
  AX_W11_REMOVED_EXPORTS,
  resolveSymbolRename,
  V53_PLATE_ROOT_PROPS,
  V53_REACT_SIGNAL_IMPORTS,
  V53_TO_V54_MANUAL_MODULES,
  V53_TO_V54_MODULE_MAP,
  V54_PLATE_ONLY_PROPS,
  type V53SymbolRenameRule,
} from '../v53-to-v54-classification';
import {
  collectExistingTargetImports,
  flushTargetImports,
  type NewTargetImport,
} from './imports-pass-emit';
import {
  isLegacyScopedSpecifier,
  isLegacyUdecodePlateSpecifier,
  recordLegacyUdecodeTodo,
  rewriteExportAllDeclaration,
  rewriteExportNamedDeclaration,
} from './imports-pass-reexports';

const V54_SHELL_SIGNAL_IMPORTS = new Set([
  'EditorController',
  'EditorControllerProps',
  'EditorProvider',
  'EditorProviderProps',
  'EditorRoot',
  'EditorRootProps',
]);

const EDITABLE_VIEW_IMPORT_NAMES = new Set([
  'EditorContent',
  'EditorView',
  'PlateContent',
  'PlateView',
]);

const HTML_TAG_RE = /^[a-z]/;
const NATIVE_CONTROL_TAG_RE = /^(?:a|button|input|label|select|textarea)$/;

const EDITOR_SURFACE_DESCENDANT_NAMES = new Set([
  'Editor',
  'EditorContainer',
  'EditorContent',
  'PlateContent',
  'PlateView',
]);

const KNOWN_CONTROL_CHILD_RE =
  /(?:Toolbar|Bar|Control|Controls|Menu|Button|Popover|Panel|Sidebar|Header|Footer|Status|Probe|Reader|Counter|Trigger|Toggle|Badge|Icon|Picker|Select|Input|Dialog|Modal|Tooltip)$/;

const hasEditorSurfaceDescendant = (root: AstNode): boolean => {
  let found = false;
  walkAst(root, (desc) => {
    if (found || desc === root) return;
    if (desc.type === 'JSXElement' && isAstNode(desc.openingElement)) {
      const name = jsxElementName(desc.openingElement);
      if (
        name &&
        (EDITOR_SURFACE_DESCENDANT_NAMES.has(name) || name.endsWith('Editor'))
      ) {
        found = true;
      }
    }
  });
  return found;
};

const collectUnboundReferencedIdentifiers = (
  program: AstNode,
  topLevelBound: ReadonlySet<string>
): Set<string> => {
  const unbound = new Set<string>();
  walkAst(program, (node, walk) => {
    if (node.type !== 'Identifier' || typeof node.name !== 'string') return;
    const { name } = node;
    if (topLevelBound.has(name) || walk.isShadowed(name)) return;
    const { parent } = walk;
    if (!parent) return;
    if (
      parent.type === 'ImportSpecifier' ||
      parent.type === 'ImportDefaultSpecifier' ||
      parent.type === 'ImportNamespaceSpecifier' ||
      parent.type === 'ExportSpecifier' ||
      parent.type === 'LabeledStatement' ||
      parent.type === 'BreakStatement' ||
      parent.type === 'ContinueStatement' ||
      parent.type === 'JSXAttribute' ||
      parent.type === 'TSParameterProperty'
    ) {
      return;
    }
    if (
      (parent.type === 'MemberExpression' ||
        parent.type === 'OptionalMemberExpression') &&
      !parent.computed &&
      parent.property === node
    ) {
      return;
    }
    if (
      (parent.type === 'ObjectProperty' ||
        parent.type === 'ObjectMethod' ||
        parent.type === 'ClassProperty' ||
        parent.type === 'PropertyDefinition' ||
        parent.type === 'ClassMethod' ||
        parent.type === 'MethodDefinition' ||
        parent.type === 'TSPropertySignature' ||
        parent.type === 'TSMethodSignature') &&
      !parent.computed &&
      parent.key === node &&
      !(parent.type === 'ObjectProperty' && parent.shorthand)
    ) {
      return;
    }
    if (
      (parent.type === 'VariableDeclarator' ||
        parent.type === 'FunctionDeclaration' ||
        parent.type === 'FunctionExpression' ||
        parent.type === 'ClassDeclaration' ||
        parent.type === 'ClassExpression' ||
        parent.type === 'TSTypeAliasDeclaration' ||
        parent.type === 'TSInterfaceDeclaration' ||
        parent.type === 'TSEnumDeclaration' ||
        parent.type === 'TSEnumMember' ||
        parent.type === 'TSModuleDeclaration' ||
        parent.type === 'TSDeclareFunction' ||
        parent.type === 'TSImportEqualsDeclaration') &&
      parent.id === node
    ) {
      return;
    }
    if (parent.type === 'TSQualifiedName' && parent.right === node) {
      return;
    }
    unbound.add(name);
  });
  return unbound;
};

const inspectControlExpression = (
  expr: AstNode,
  insideHtml: boolean
): { ok: boolean; sawControl: boolean } => {
  const unwrapped = unwrapTsExpr(expr);
  if (!unwrapped) return { ok: false, sawControl: false };
  if (
    unwrapped.type === 'JSXEmptyExpression' ||
    unwrapped.type === 'NullLiteral' ||
    (unwrapped.type === 'BooleanLiteral' && unwrapped.value === false) ||
    (unwrapped.type === 'Identifier' && unwrapped.name === 'undefined')
  ) {
    return { ok: true, sawControl: false };
  }
  if (unwrapped.type === 'JSXElement' || unwrapped.type === 'JSXFragment') {
    return inspectControlChildren([unwrapped], insideHtml);
  }
  if (
    unwrapped.type === 'LogicalExpression' &&
    unwrapped.operator === '&&' &&
    isAstNode(unwrapped.right)
  ) {
    return inspectControlExpression(unwrapped.right, insideHtml);
  }
  if (
    unwrapped.type === 'ConditionalExpression' &&
    isAstNode(unwrapped.consequent) &&
    isAstNode(unwrapped.alternate)
  ) {
    const left = inspectControlExpression(unwrapped.consequent, insideHtml);
    if (!left.ok) return { ok: false, sawControl: false };
    const right = inspectControlExpression(unwrapped.alternate, insideHtml);
    if (!right.ok) return { ok: false, sawControl: false };
    return { ok: true, sawControl: left.sawControl || right.sawControl };
  }
  return { ok: false, sawControl: false };
};

const inspectControlChildren = (
  children: readonly AstNode[],
  insideHtml = false
): { ok: boolean; sawControl: boolean } => {
  let sawControl = false;
  for (const ch of children) {
    if (ch.type === 'JSXText' && typeof ch.value === 'string') {
      if (ch.value.trim() === '' || insideHtml) {
        continue;
      }
      return { ok: false, sawControl: false };
    }
    if (ch.type === 'JSXExpressionContainer' && isAstNode(ch.expression)) {
      const sub = inspectControlExpression(ch.expression, insideHtml);
      if (!sub.ok) return { ok: false, sawControl: false };
      if (sub.sawControl) sawControl = true;
      continue;
    }
    if (ch.type === 'JSXFragment') {
      const sub = inspectControlChildren(
        (ch.children as AstNode[]) ?? [],
        insideHtml
      );
      if (!sub.ok) return { ok: false, sawControl: false };
      if (sub.sawControl) sawControl = true;
      continue;
    }
    if (ch.type === 'JSXElement' && isAstNode(ch.openingElement)) {
      const chName = jsxElementName(ch.openingElement);
      if (!chName) return { ok: false, sawControl: false };
      if (NATIVE_CONTROL_TAG_RE.test(chName)) {
        if (hasEditorSurfaceDescendant(ch)) {
          return { ok: false, sawControl: false };
        }
        sawControl = true;
        continue;
      }
      if (HTML_TAG_RE.test(chName)) {
        const sub = inspectControlChildren(
          (ch.children as AstNode[]) ?? [],
          true
        );
        if (!sub.ok) return { ok: false, sawControl: false };
        if (sub.sawControl) sawControl = true;
        continue;
      }
      if (chName.endsWith('Provider')) {
        const sub = inspectControlChildren(
          (ch.children as AstNode[]) ?? [],
          insideHtml
        );
        if (!sub.ok) return { ok: false, sawControl: false };
        if (sub.sawControl) sawControl = true;
        continue;
      }
      if (KNOWN_CONTROL_CHILD_RE.test(chName)) {
        if (hasEditorSurfaceDescendant(ch)) {
          return { ok: false, sawControl: false };
        }
        sawControl = true;
        continue;
      }
    }
    return { ok: false, sawControl: false };
  }
  return { ok: true, sawControl };
};

const jsxElementName = (node: AstNode): string | null => {
  if (node.type !== 'JSXOpeningElement' || !isAstNode(node.name)) return null;
  if (
    node.name.type === 'JSXIdentifier' &&
    typeof node.name.name === 'string'
  ) {
    return node.name.name;
  }
  return null;
};

const classifyReactPlateImport = (
  program: AstNode,
  body: readonly AstNode[],
  plateLocalNames: ReadonlySet<string>
): 'ambiguous' | 'v53' | 'v54' => {
  let hasV53Import = false;
  let hasV54Import = false;
  const editableViewLocalNames = new Set<string>([
    'EditorContent',
    'PlateContent',
    'PlateView',
  ]);

  for (const stmt of body) {
    if (stmt.type !== 'ImportDeclaration') continue;
    const mod = String((stmt.source as AstNode).value);
    if (isLegacyScopedSpecifier(mod)) {
      hasV53Import = true;
      for (const spec of (stmt.specifiers as AstNode[]) ?? []) {
        if (spec.type !== 'ImportSpecifier') continue;
        const name = getImportedName(spec.imported as AstNode);
        if (EDITABLE_VIEW_IMPORT_NAMES.has(name)) {
          editableViewLocalNames.add(String((spec.local as AstNode).name));
        }
      }
      continue;
    }
    if (mod !== 'platejs' && mod !== 'platejs/react') continue;
    for (const spec of (stmt.specifiers as AstNode[]) ?? []) {
      if (spec.type !== 'ImportSpecifier') continue;
      const name = getImportedName(spec.imported as AstNode);
      if (V53_REACT_SIGNAL_IMPORTS.has(name)) hasV53Import = true;
      if (mod === 'platejs/react') {
        if (V54_SHELL_SIGNAL_IMPORTS.has(name)) hasV54Import = true;
        if (EDITABLE_VIEW_IMPORT_NAMES.has(name)) {
          editableViewLocalNames.add(String((spec.local as AstNode).name));
        }
      }
    }
  }

  let sawJsx = false;
  let jsxHasV53Prop = false;
  let jsxAllV54 = true;
  let hasExplicitV54Prop = false;
  let wrapsEditable = false;
  let allChildrenAreControls = true;

  if (plateLocalNames.size > 0) {
    walkAst(program, (node, walk) => {
      if (node.type !== 'JSXElement' || !isAstNode(node.openingElement)) {
        return;
      }
      const open = node.openingElement;
      const tagName = jsxElementName(open);
      if (
        !tagName ||
        !plateLocalNames.has(tagName) ||
        walk.isShadowed(tagName)
      ) {
        return;
      }
      sawJsx = true;
      const attrs = (open.attributes as AstNode[]) ?? [];
      let hasEditorAttr = false;
      let hasSpread = false;
      for (const attr of attrs) {
        if (attr.type === 'JSXSpreadAttribute') {
          hasSpread = true;
          jsxAllV54 = false;
          continue;
        }
        if (
          attr.type !== 'JSXAttribute' ||
          !isAstNode(attr.name) ||
          attr.name.type !== 'JSXIdentifier' ||
          typeof attr.name.name !== 'string'
        ) {
          continue;
        }
        const propName = attr.name.name;
        if (propName === 'editor') hasEditorAttr = true;
        if (propName === 'editableRef') hasExplicitV54Prop = true;
        if (V53_PLATE_ROOT_PROPS.has(propName)) {
          jsxHasV53Prop = true;
          jsxAllV54 = false;
        } else if (!V54_PLATE_ONLY_PROPS.has(propName)) {
          jsxAllV54 = false;
        }
      }
      if (!hasEditorAttr && !hasSpread) {
        // Controller mode (<Plate>{children}</Plate>) is v53/EditorRoot, never v54 <Plate>.
        jsxHasV53Prop = true;
        jsxAllV54 = false;
      }

      walkAst(node, (desc) => {
        if (desc === node) return;
        if (desc.type === 'JSXElement' && isAstNode(desc.openingElement)) {
          const descName = jsxElementName(desc.openingElement);
          if (descName && editableViewLocalNames.has(descName)) {
            wrapsEditable = true;
          }
        }
      });
      const childCheck = inspectControlChildren(
        (node.children as AstNode[]) ?? []
      );
      if (!childCheck.ok || !childCheck.sawControl) {
        allChildrenAreControls = false;
      }
    });
  }

  if (hasV53Import || jsxHasV53Prop) return 'v53';
  if (wrapsEditable && !hasV54Import) return 'v53';
  if (hasV54Import || hasExplicitV54Prop) return 'v54';
  if (sawJsx && jsxAllV54 && allChildrenAreControls) return 'v54';
  return 'ambiguous';
};

export type Pass1Result = Readonly<{
  baseUploadLocalNames: ReadonlySet<string>;
  code: string;
  editsCount: number;
  hasPlateImport: boolean;
  namespaceImports: ReadonlyMap<string, string>;
  plateEditorCreators: ReadonlySet<string>;
  platePluginBuilders: ReadonlySet<string>;
  plateRootComponents: ReadonlySet<string>;
}>;

export const runPass1 = (
  source: string,
  ast: AstNode,
  filePath: string,
  diagnostics: CodemodDiagnostic[]
): Pass1Result => {
  const program = ast.program as AstNode;
  const body = (program.body as AstNode[]) ?? [];

  const allTopLevelNames = collectTopLevelBoundNames(body);
  const unboundReferencedNames = collectUnboundReferencedIdentifiers(
    program,
    allTopLevelNames
  );
  const edits: CodemodEdit[] = [];
  const localRenames = new Map<string, string>();
  const existingTargetImports = collectExistingTargetImports(body, source);
  const newTargetImports = new Map<string, NewTargetImport>();
  const todoInsertions: CodemodEdit[] = [];
  const plateEditorCreators = new Set<string>();
  const platePluginBuilders = new Set<string>();
  const plateRootComponents = new Set<string>();
  const baseUploadLocalNames = new Set<string>();
  const namespaceImports = new Map<string, string>();
  let hasPlateImport = false;
  let firstLegacyImportNode: AstNode | null = null;

  const reactPlateLocalNames = new Set<string>();
  for (const stmt of body) {
    if (stmt.type !== 'ImportDeclaration') continue;
    if (String((stmt.source as AstNode).value) !== 'platejs/react') continue;
    for (const spec of (stmt.specifiers as AstNode[]) ?? []) {
      if (spec.type !== 'ImportSpecifier') continue;
      if (getImportedName(spec.imported as AstNode) === 'Plate') {
        reactPlateLocalNames.add(String((spec.local as AstNode).name));
      }
    }
  }
  const reactPlateMode = classifyReactPlateImport(
    program,
    body,
    reactPlateLocalNames
  );

  const resolvePlateAwareRename = (
    mod: string,
    importedName: string
  ): V53SymbolRenameRule | undefined => {
    if (
      mod === 'platejs/react' &&
      (importedName === 'Plate' || importedName === 'PlateProps')
    ) {
      if (reactPlateMode === 'v53') {
        return importedName === 'Plate'
          ? { targetModule: 'platejs/react', targetName: 'EditorRoot' }
          : {
              isTypeOnly: true,
              targetModule: 'platejs/react',
              targetName: 'EditorRootProps',
            };
      }
      return undefined;
    }
    return resolveSymbolRename(mod, importedName);
  };

  const addImportedEntry = (
    targetModule: string,
    entry: SpecifierEntry,
    quote: "'" | '"'
  ) => {
    const existing = existingTargetImports.get(targetModule);
    if (existing) {
      existing.addedEntries.push(entry);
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
    if (
      (targetModule === 'platejs' || targetModule === 'platejs/react') &&
      targetName === 'definePlugin'
    ) {
      platePluginBuilders.add(localName);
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
        source.slice(getNodeStart(sourceNode), getNodeEnd(sourceNode))
      );
      const specifiers = (stmt.specifiers as AstNode[]) ?? [];
      const declKind = stmt.importKind === 'type' ? 'type' : 'value';

      if (isLegacyUdecodePlateSpecifier(mod)) {
        hasPlateImport = true;
        recordLegacyUdecodeTodo(
          source,
          stmt,
          filePath,
          mod,
          `Legacy "@udecode/plate*" import "${mod}" requires manual migration to platejs v54.`,
          diagnostics,
          todoInsertions
        );
        continue;
      }

      const isLegacy = isLegacyScopedSpecifier(mod);
      const isPlateDirect = mod === 'platejs' || mod.startsWith('platejs/');

      if (!isLegacy && !isPlateDirect) continue;
      hasPlateImport = true;

      if (isPlateDirect) {
        for (const spec of specifiers) {
          if (spec.type === 'ImportNamespaceSpecifier') {
            namespaceImports.set(String((spec.local as AstNode).name), mod);
          }
        }
        let hasActionableSpecifier = false;
        for (const spec of specifiers) {
          if (spec.type !== 'ImportSpecifier') continue;
          const importedName = getImportedName(spec.imported as AstNode);
          const localName = String((spec.local as AstNode).name);
          if (resolvePlateAwareRename(mod, importedName)) {
            hasActionableSpecifier = true;
          } else if (
            Object.hasOwn(AX_W11_REMOVED_EXPORTS, `${mod}#${importedName}`)
          ) {
            hasActionableSpecifier = true;
          } else {
            if (
              mod === 'platejs/react' &&
              (importedName === 'Plate' || importedName === 'PlateProps') &&
              reactPlateMode === 'ambiguous'
            ) {
              diagnostics.push(
                makeDiagnostic(
                  filePath,
                  spec,
                  'warning',
                  'v54-ambiguous-plate-import',
                  `Ambiguous "${importedName}" import from "platejs/react"; left unchanged.`,
                  'In v54, use <EditorRoot> (EditorRootProps) for the full editor shell (readOnly, onValueChange, controller mode) and <Plate editor={editor}> (PlateProps) only for the lightweight context-only provider.'
                )
              );
            }
            trackPlateBindings(mod, importedName, localName);
          }
        }
        if (!hasActionableSpecifier) continue;
      }

      if (isLegacy && !firstLegacyImportNode) {
        firstLegacyImportNode = stmt;
      }

      const hasNamespace = specifiers.some(
        (s) => s.type === 'ImportNamespaceSpecifier'
      );
      if (hasNamespace || specifiers.length === 0) {
        const mappedModule = V53_TO_V54_MODULE_MAP[mod];
        if (mappedModule) {
          for (const spec of specifiers) {
            if (spec.type === 'ImportNamespaceSpecifier') {
              namespaceImports.set(
                String((spec.local as AstNode).name),
                mappedModule
              );
            }
          }
          edits.push({
            end: getNodeEnd(sourceNode),
            replacement: `${quote}${mappedModule}${quote}`,
            start: getNodeStart(sourceNode),
          });
        } else {
          const manualReason =
            V53_TO_V54_MANUAL_MODULES[mod] ??
            `Legacy package "${mod}" has no direct v54 subpath; replace with the equivalent platejs subpath or copied @plate/* UI kit.`;
          diagnostics.push(
            makeDiagnostic(
              filePath,
              stmt,
              'manual',
              'v53-manual-package',
              `Manual migration required for "${mod}".`,
              manualReason
            )
          );
          const todo = buildTodoCommentEdit(
            source,
            getNodeStart(stmt),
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

        const importedName = getImportedName(spec.imported as AstNode);
        const localName = String((spec.local as AstNode).name);
        const specKind: 'type' | 'value' =
          declKind === 'type' || spec.importKind === 'type' ? 'type' : 'value';

        const renameRule = resolvePlateAwareRename(mod, importedName);
        if (renameRule) {
          if (renameRule.diagnostic) {
            diagnostics.push(
              makeDiagnostic(
                filePath,
                spec,
                renameRule.diagnostic.kind,
                renameRule.diagnostic.code,
                renameRule.diagnostic.message,
                renameRule.diagnostic.hint
              )
            );
          }

          const isAliased = localName !== importedName;
          const canRenameLocal =
            !isAliased &&
            renameRule.targetName !== importedName &&
            !unboundReferencedNames.has(renameRule.targetName) &&
            (!allTopLevelNames.has(renameRule.targetName) ||
              localRenames.get(importedName) === renameRule.targetName);

          const nextLocal = canRenameLocal ? renameRule.targetName : localName;
          if (canRenameLocal) {
            localRenames.set(localName, renameRule.targetName);
            allTopLevelNames.add(renameRule.targetName);
          }
          if (
            importedName === 'BaseUploadPlugin' &&
            renameRule.targetName === 'UploadPlugin' &&
            specKind !== 'type'
          ) {
            baseUploadLocalNames.add(nextLocal);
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
        const removedReason =
          AX_W11_REMOVED_EXPORTS[`${mod}#${importedName}`] ??
          (mappedModule
            ? AX_W11_REMOVED_EXPORTS[`${mappedModule}#${importedName}`]
            : undefined);
        if (removedReason) {
          diagnostics.push(
            makeDiagnostic(
              filePath,
              spec,
              'manual',
              'v54-removed-export',
              `"${importedName}" was removed from "${mappedModule ?? mod}" in v54.`,
              removedReason
            )
          );
          const todo = buildTodoCommentEdit(
            source,
            getNodeStart(stmt),
            false,
            'v54-removed-export',
            `${importedName}: ${removedReason}`
          );
          if (todo) todoInsertions.push(todo);
          if (mappedModule) {
            addImportedEntry(
              mappedModule,
              {
                importKind: specKind,
                importedName,
                localName,
              },
              quote
            );
          } else {
            keptSpecifiers.push({
              importKind: specKind,
              importedName,
              localName,
            });
          }
          continue;
        }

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
        if (existing?.stmtEntries.has(stmt)) {
          existing.stmtEntries.set(stmt, keptSpecifiers);
          existing.touched = true;
        }
        continue;
      }

      if (keptSpecifiers.length === 0 && !defaultLocal) {
        edits.push({
          end: statementDeleteEnd(source, getNodeEnd(stmt)),
          replacement: '',
          start: getNodeStart(stmt),
        });
      } else {
        const manualReason =
          V53_TO_V54_MANUAL_MODULES[mod] ??
          `Legacy package "${mod}" has no direct v54 subpath; replace with the equivalent platejs subpath or copied @plate/* UI kit.`;
        diagnostics.push(
          makeDiagnostic(
            filePath,
            stmt,
            'manual',
            'v53-manual-package',
            `Manual migration required for "${mod}".`,
            manualReason
          )
        );
        if (keptSpecifiers.length < specifiers.length) {
          edits.push({
            end: getNodeEnd(stmt),
            replacement: formatImportDeclaration(mod, keptSpecifiers, quote, {
              defaultLocal,
            }),
            start: getNodeStart(stmt),
          });
        }
        const todo = buildTodoCommentEdit(
          source,
          getNodeStart(stmt),
          false,
          'v53-manual-package',
          `${mod}: ${manualReason}`
        );
        if (todo) todoInsertions.push(todo);
      }
      continue;
    }

    if (stmt.type === 'ExportAllDeclaration') {
      if (isAstNode(stmt.source) && typeof stmt.source.value === 'string') {
        const exportMod = stmt.source.value;
        if (
          isLegacyScopedSpecifier(exportMod) ||
          isLegacyUdecodePlateSpecifier(exportMod) ||
          exportMod === 'platejs' ||
          exportMod.startsWith('platejs/')
        ) {
          hasPlateImport = true;
        }
      }
      rewriteExportAllDeclaration(
        source,
        stmt,
        filePath,
        diagnostics,
        todoInsertions
      );
      continue;
    }

    if (stmt.type === 'ExportNamedDeclaration') {
      if (isAstNode(stmt.source) && typeof stmt.source.value === 'string') {
        const exportMod = stmt.source.value;
        if (
          isLegacyScopedSpecifier(exportMod) ||
          isLegacyUdecodePlateSpecifier(exportMod) ||
          exportMod === 'platejs' ||
          exportMod.startsWith('platejs/')
        ) {
          hasPlateImport = true;
        }
      }
      rewriteExportNamedDeclaration(
        source,
        stmt,
        filePath,
        edits,
        diagnostics,
        todoInsertions
      );
    }
  }

  flushTargetImports(
    source,
    body,
    firstLegacyImportNode,
    existingTargetImports,
    newTargetImports,
    edits
  );

  collectIdentifierRenameEdits(program, localRenames, edits, {
    includeJsx: true,
  });

  const allEdits = mergeTodoEdits(edits, todoInsertions);

  return {
    baseUploadLocalNames,
    code: applyCodemodEdits(source, allEdits),
    editsCount: allEdits.length,
    hasPlateImport,
    namespaceImports,
    plateEditorCreators,
    platePluginBuilders,
    plateRootComponents,
  };
};
