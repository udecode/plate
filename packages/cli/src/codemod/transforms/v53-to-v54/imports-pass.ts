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
  V53_TO_V54_MANUAL_MODULES,
  V53_TO_V54_MODULE_MAP,
  V53_TO_V54_SYMBOL_RENAMES,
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

export type Pass1Result = Readonly<{
  code: string;
  editsCount: number;
  plateEditorCreators: ReadonlySet<string>;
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
  const edits: CodemodEdit[] = [];
  const localRenames = new Map<string, string>();
  const existingTargetImports = collectExistingTargetImports(body, source);
  const newTargetImports = new Map<string, NewTargetImport>();
  const todoInsertions: CodemodEdit[] = [];
  const plateEditorCreators = new Set<string>();
  const plateRootComponents = new Set<string>();
  let firstLegacyImportNode: AstNode | null = null;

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
      const isPlateDirect =
        mod === 'platejs' ||
        mod === 'platejs/react' ||
        mod === 'platejs/static';

      if (!isLegacy && !isPlateDirect) continue;

      if (isPlateDirect) {
        let hasRenamedSpecifier = false;
        for (const spec of specifiers) {
          if (spec.type !== 'ImportSpecifier') continue;
          const importedName = getImportedName(spec.imported as AstNode);
          if (
            Object.hasOwn(V53_TO_V54_SYMBOL_RENAMES, `${mod}#${importedName}`)
          ) {
            hasRenamedSpecifier = true;
          } else {
            trackPlateBindings(
              mod,
              importedName,
              String((spec.local as AstNode).name)
            );
          }
        }
        if (!hasRenamedSpecifier) continue;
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

        const renameRule = V53_TO_V54_SYMBOL_RENAMES[`${mod}#${importedName}`];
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
    code: applyCodemodEdits(source, allEdits),
    editsCount: allEdits.length,
    plateEditorCreators,
    plateRootComponents,
  };
};
