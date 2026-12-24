import {
  type AstNode,
  getNodeEnd,
  getNodeStart,
  isAstNode,
  makeDiagnostic,
} from '../../ast';
import {
  collectIdentifierRenameEdits,
  collectTopLevelBoundNames,
  detectQuote,
  formatExportDeclaration,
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
  V54_KEPT_SCOPED_PACKAGES,
} from '../v53-to-v54-classification';

export type Pass1Result = Readonly<{
  code: string;
  editsCount: number;
  plateEditorCreators: ReadonlySet<string>;
  plateRootComponents: ReadonlySet<string>;
}>;

const LEGACY_UDECODE_MIGRATION_HINT =
  'Pre-v49 `@udecode/plate*` packages are not auto-rewritten by `v53-to-v54`. Migrate `@udecode/plate*` packages to `platejs` v54 (see https://beta.platejs.org/docs/migration-v54).';

const isLegacyUdecodePlateSpecifier = (specifier: string): boolean =>
  specifier === '@udecode/plate' ||
  specifier.startsWith('@udecode/plate/') ||
  specifier.startsWith('@udecode/plate-');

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
  const existingTargetImports = new Map<
    string,
    {
      addedEntries: SpecifierEntry[];
      defaultLocal?: string;
      nodes: AstNode[];
      quote: "'" | '"';
      stmtEntries: Map<AstNode, SpecifierEntry[]>;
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

  for (const stmt of body) {
    if (stmt.type !== 'ImportDeclaration') continue;
    const sourceNode = stmt.source as AstNode;
    const mod = String(sourceNode.value);
    const quote = detectQuote(
      source.slice(getNodeStart(sourceNode), getNodeEnd(sourceNode))
    );
    const specifiers = (stmt.specifiers as AstNode[]) ?? [];
    const declKind = stmt.importKind === 'type' ? 'type' : 'value';
    const hasDefault = specifiers.some(
      (s) => s.type === 'ImportDefaultSpecifier'
    );
    if (
      specifiers.length === 0 ||
      specifiers.some((s) => s.type === 'ImportNamespaceSpecifier') ||
      (declKind === 'type' && hasDefault)
    ) {
      continue;
    }

    if (
      mod === 'platejs' ||
      mod.startsWith('platejs/') ||
      mod === '@platejs/test/playwright'
    ) {
      let defaultLocal: string | undefined;
      const entries: SpecifierEntry[] = [];

      for (const spec of specifiers) {
        if (spec.type === 'ImportDefaultSpecifier') {
          defaultLocal = String((spec.local as AstNode).name);
        } else if (spec.type === 'ImportSpecifier') {
          const importedName = getImportedName(spec.imported as AstNode);
          const localName = String((spec.local as AstNode).name);
          const specKind =
            declKind === 'type' || spec.importKind === 'type'
              ? 'type'
              : 'value';
          entries.push({ importKind: specKind, importedName, localName });
        }
      }

      const existing = existingTargetImports.get(mod);
      if (existing) {
        if (defaultLocal && existing.defaultLocal) continue;
        if (defaultLocal) existing.defaultLocal = defaultLocal;
        existing.nodes.push(stmt);
        existing.stmtEntries.set(stmt, entries);
      } else {
        existingTargetImports.set(mod, {
          addedEntries: [],
          defaultLocal,
          nodes: [stmt],
          quote,
          stmtEntries: new Map([[stmt, entries]]),
          touched: false,
        });
      }
    }
  }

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
        diagnostics.push(
          makeDiagnostic(
            filePath,
            stmt,
            'manual',
            'v53-legacy-udecode-package',
            `Legacy "@udecode/plate*" import "${mod}" requires manual migration to platejs v54.`,
            LEGACY_UDECODE_MIGRATION_HINT
          )
        );
        const todo = buildTodoCommentEdit(
          source,
          getNodeStart(stmt),
          false,
          'v53-legacy-udecode-package',
          `${mod}: ${LEGACY_UDECODE_MIGRATION_HINT}`
        );
        if (todo) todoInsertions.push(todo);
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

    if (stmt.type === 'ExportAllDeclaration' && isAstNode(stmt.source)) {
      const mod = String(stmt.source.value);
      if (isLegacyUdecodePlateSpecifier(mod)) {
        diagnostics.push(
          makeDiagnostic(
            filePath,
            stmt,
            'manual',
            'v53-legacy-udecode-package',
            `Legacy "@udecode/plate*" re-export from "${mod}" requires manual migration to platejs v54.`,
            LEGACY_UDECODE_MIGRATION_HINT
          )
        );
        const todo = buildTodoCommentEdit(
          source,
          getNodeStart(stmt),
          false,
          'v53-legacy-udecode-package',
          `${mod}: ${LEGACY_UDECODE_MIGRATION_HINT}`
        );
        if (todo) todoInsertions.push(todo);
      }
      continue;
    }

    if (stmt.type === 'ExportNamedDeclaration' && isAstNode(stmt.source)) {
      const sourceNode = stmt.source;
      const mod = String(sourceNode.value);
      if (isLegacyUdecodePlateSpecifier(mod)) {
        diagnostics.push(
          makeDiagnostic(
            filePath,
            stmt,
            'manual',
            'v53-legacy-udecode-package',
            `Legacy "@udecode/plate*" re-export from "${mod}" requires manual migration to platejs v54.`,
            LEGACY_UDECODE_MIGRATION_HINT
          )
        );
        const todo = buildTodoCommentEdit(
          source,
          getNodeStart(stmt),
          false,
          'v53-legacy-udecode-package',
          `${mod}: ${LEGACY_UDECODE_MIGRATION_HINT}`
        );
        if (todo) todoInsertions.push(todo);
        continue;
      }
      if (!isLegacyScopedSpecifier(mod)) continue;

      const quote = detectQuote(
        source.slice(getNodeStart(sourceNode), getNodeEnd(sourceNode))
      );
      const specifiers = (stmt.specifiers as AstNode[]) ?? [];
      const declKind = stmt.exportKind === 'type' ? 'type' : 'value';
      const grouped = new Map<string, SpecifierEntry[]>();
      const kept: SpecifierEntry[] = [];

      for (const spec of specifiers) {
        if (spec.type !== 'ExportSpecifier') continue;
        const importedName = getImportedName(spec.local as AstNode);
        const exportedName = getImportedName(spec.exported as AstNode);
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
            formatExportDeclaration(targetMod, list, quote)
          );
        if (kept.length > 0) {
          rendered.push(formatExportDeclaration(mod, kept, quote));
        }
        edits.push({
          end: getNodeEnd(stmt),
          replacement: rendered.join('\n'),
          start: getNodeStart(stmt),
        });
      }

      if (kept.length > 0) {
        const manualReason =
          V53_TO_V54_MANUAL_MODULES[mod] ??
          `Legacy package "${mod}" has no direct v54 subpath.`;
        diagnostics.push(
          makeDiagnostic(
            filePath,
            stmt,
            'manual',
            'v53-manual-package',
            `Manual migration required for re-export from "${mod}".`,
            manualReason
          )
        );
      }
    }
  }

  for (const [mod, existing] of existingTargetImports) {
    if (!existing.touched) continue;
    const allEntries: SpecifierEntry[] = [];
    for (const node of existing.nodes) {
      allEntries.push(...(existing.stmtEntries.get(node) ?? []));
    }
    allEntries.push(...existing.addedEntries);

    const primaryNode = existing.nodes[0];
    if (!primaryNode) continue;

    if (allEntries.length === 0 && !existing.defaultLocal) {
      for (const node of existing.nodes) {
        edits.push({
          end: statementDeleteEnd(source, getNodeEnd(node)),
          replacement: '',
          start: getNodeStart(node),
        });
      }
    } else {
      edits.push({
        end: getNodeEnd(primaryNode),
        replacement: formatImportDeclaration(mod, allEntries, existing.quote, {
          defaultLocal: existing.defaultLocal,
        }),
        start: getNodeStart(primaryNode),
      });
      for (const extraNode of existing.nodes.slice(1)) {
        edits.push({
          end: statementDeleteEnd(source, getNodeEnd(extraNode)),
          replacement: '',
          start: getNodeStart(extraNode),
        });
      }
    }
  }

  if (newTargetImports.size > 0) {
    const newLines = [...newTargetImports.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([mod, bucket]) =>
        formatImportDeclaration(mod, bucket.entries, bucket.quote)
      )
      .join('\n');

    const firstImport = firstLegacyImportNode
      ? firstLegacyImportNode
      : body.find((s) => s.type === 'ImportDeclaration');
    const anchorOffset = firstImport ? getNodeStart(firstImport) : 0;

    const existingAtAnchorIndex = edits.findIndex(
      (e) => e.start === anchorOffset && e.replacement === ''
    );
    const existingAtAnchor =
      existingAtAnchorIndex === -1 ? undefined : edits[existingAtAnchorIndex];
    if (existingAtAnchor) {
      edits[existingAtAnchorIndex] = {
        end: existingAtAnchor.end,
        replacement: `${newLines}\n`,
        start: existingAtAnchor.start,
      };
    } else {
      edits.push({
        end: anchorOffset,
        replacement: `${newLines}\n`,
        start: anchorOffset,
      });
    }
  }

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
