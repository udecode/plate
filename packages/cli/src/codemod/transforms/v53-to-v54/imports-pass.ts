import {
  type AstNode,
  getNodeEnd,
  getNodeStart,
  makeDiagnostic,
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
  V53_TO_V54_MANUAL_MODULES,
  V53_TO_V54_MODULE_MAP,
  V54_PLATEJS_TEST_EXPORTS,
  V54_PLAYWRIGHT_PUBLIC_EXPORTS,
  type V53SymbolRenameRule,
} from '../v53-to-v54-classification';
import { rewriteBetaPaths } from './beta-paths';
import {
  collectExistingTargetImports,
  flushTargetImports,
  type NewTargetImport,
} from './imports-pass-emit';
import {
  classifyReactPlateImport,
  collectUnboundReferencedIdentifiers,
} from './imports-pass-plate-mode';
import {
  isLegacyScopedSpecifier,
  isLegacyUdecodePlateSpecifier,
  recordLegacyUdecodeTodo,
  rewriteExportDeclaration,
} from './imports-pass-reexports';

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

  const reactPlateMode = classifyReactPlateImport(program, body);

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
      const isPlaywrightPkg =
        mod === '@platejs/playwright' || mod.startsWith('@platejs/playwright/');

      if (isPlaywrightPkg) {
        hasPlateImport = true;
        if (mod === '@platejs/playwright/package.json') {
          continue;
        }
        if (mod !== '@platejs/playwright') {
          const reason =
            'v54 @platejs/playwright publishes only the root entry "@platejs/playwright" (with `browserHandle` from "platejs/test").';
          diagnostics.push(
            makeDiagnostic(
              filePath,
              stmt,
              'manual',
              'v54-removed-export',
              `"${mod}" subpath was removed in v54.`,
              reason
            )
          );
          const todo = buildTodoCommentEdit(
            source,
            getNodeStart(stmt),
            false,
            'v54-removed-export',
            `${mod}: ${reason}`
          );
          if (todo) todoInsertions.push(todo);
        } else {
          for (const spec of specifiers) {
            if (spec.type === 'ImportNamespaceSpecifier') {
              namespaceImports.set(String((spec.local as AstNode).name), mod);
              continue;
            }
            if (spec.type === 'ImportDefaultSpecifier') {
              const reason =
                'v54 @platejs/playwright has no default export; import createBrowserEditorHarness, test, and expect as named exports from "@platejs/playwright".';
              diagnostics.push(
                makeDiagnostic(
                  filePath,
                  spec,
                  'manual',
                  'v54-removed-export',
                  'Default import from "@platejs/playwright" is not supported in v54.',
                  reason
                )
              );
              const todo = buildTodoCommentEdit(
                source,
                getNodeStart(stmt),
                false,
                'v54-removed-export',
                `default: ${reason}`
              );
              if (todo) todoInsertions.push(todo);
              continue;
            }
            if (spec.type !== 'ImportSpecifier') continue;
            const importedName = getImportedName(spec.imported as AstNode);
            if (!V54_PLAYWRIGHT_PUBLIC_EXPORTS.has(importedName)) {
              const reason =
                'v54 @platejs/playwright replaced v53 plugin helpers with createBrowserEditorHarness, test, and expect from "@platejs/playwright" plus browserHandle from "platejs/test".';
              diagnostics.push(
                makeDiagnostic(
                  filePath,
                  spec,
                  'manual',
                  'v54-removed-export',
                  `"${importedName}" was removed from "@platejs/playwright" in v54.`,
                  reason
                )
              );
              const todo = buildTodoCommentEdit(
                source,
                getNodeStart(stmt),
                false,
                'v54-removed-export',
                `${importedName}: ${reason}`
              );
              if (todo) todoInsertions.push(todo);
            }
          }
        }
        continue;
      }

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
        if (!hasActionableSpecifier && !V53_TO_V54_MODULE_MAP[mod]) continue;
      }

      if ((isLegacy || V53_TO_V54_MODULE_MAP[mod]) && !firstLegacyImportNode) {
        firstLegacyImportNode = stmt;
      }

      const hasNamespace = specifiers.some(
        (s) => s.type === 'ImportNamespaceSpecifier'
      );
      const hasNamed = specifiers.some((s) => s.type === 'ImportSpecifier');
      if (
        hasNamespace ||
        specifiers.length === 0 ||
        (isPlateDirect && !hasNamed)
      ) {
        const mappedModule = V53_TO_V54_MODULE_MAP[mod];
        if (mappedModule) {
          for (const spec of specifiers) {
            if (spec.type === 'ImportNamespaceSpecifier') {
              namespaceImports.set(
                String((spec.local as AstNode).name),
                mod === '@platejs/test-utils' ? mod : mappedModule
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
      let hasUnreportedKept = false;
      let defaultLocal: string | undefined;

      for (const spec of specifiers) {
        if (spec.type === 'ImportDefaultSpecifier') {
          defaultLocal = String((spec.local as AstNode).name);
          hasUnreportedKept = true;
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
        const testUtilsRemovedReason =
          mod === '@platejs/test-utils' &&
          !V54_PLATEJS_TEST_EXPORTS.has(importedName)
            ? importedName === 'createEditor'
              ? 'Use createEditorFromFixture from "platejs/test" or createEditor from "platejs".'
              : importedName === 'getHtmlDocument'
                ? 'Use parseHtml from "platejs/html" or DOMParser in test environments.'
                : `Export "${importedName}" from "@platejs/test-utils" does not exist in "platejs/test"; migrate to platejs/test fixtures or platejs root helpers.`
            : undefined;
        const removedReason =
          testUtilsRemovedReason ??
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
          if (testUtilsRemovedReason) {
            keptSpecifiers.push({
              importKind: specKind,
              importedName,
              localName,
            });
          } else if (mappedModule) {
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
        hasUnreportedKept = true;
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
        if (keptSpecifiers.length < specifiers.length) {
          edits.push({
            end: getNodeEnd(stmt),
            replacement: formatImportDeclaration(mod, keptSpecifiers, quote, {
              defaultLocal,
            }),
            start: getNodeStart(stmt),
          });
        }
        const suppressManualPackage =
          Boolean(V53_TO_V54_MODULE_MAP[mod]) && !hasUnreportedKept;
        if (!suppressManualPackage) {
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
      }
      continue;
    }

    if (
      (stmt.type === 'ExportAllDeclaration' ||
        stmt.type === 'ExportNamedDeclaration') &&
      rewriteExportDeclaration(
        source,
        stmt,
        filePath,
        edits,
        diagnostics,
        todoInsertions
      )
    ) {
      hasPlateImport = true;
    }
  }

  rewriteBetaPaths(
    source,
    program,
    filePath,
    namespaceImports,
    edits,
    diagnostics,
    todoInsertions
  );

  flushTargetImports(
    source,
    body,
    firstLegacyImportNode,
    existingTargetImports,
    newTargetImports,
    edits
  );

  collectIdentifierRenameEdits(program, localRenames, edits, {
    includeExportLocal: true,
    includeJsx: true,
  });

  const comments = Array.isArray(ast.comments)
    ? (ast.comments as AstNode[])
    : [];
  for (const [fromName, toName] of localRenames) {
    if (toName !== 'jsx' || (fromName !== 'jsxt' && fromName !== 'hjsx')) {
      continue;
    }
    const pragmaRe = new RegExp(`(@jsx\\s+)${fromName}\\b`, 'g');
    for (const comment of comments) {
      const commentStart = getNodeStart(comment);
      const commentEnd = getNodeEnd(comment);
      const commentText = source.slice(commentStart, commentEnd);
      for (const match of commentText.matchAll(pragmaRe)) {
        if (match.index === undefined) continue;
        const prefixLen = match[1]?.length ?? 0;
        edits.push({
          end: commentStart + match.index + prefixLen + fromName.length,
          replacement: toName,
          start: commentStart + match.index + prefixLen,
        });
      }
    }
  }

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
