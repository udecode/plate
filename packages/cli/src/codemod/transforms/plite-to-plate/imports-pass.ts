import {
  type AstNode,
  getNodeEnd,
  getNodeStart,
  isAstNode,
  isReferenceIdentifier,
  makeDiagnostic,
  walkAst,
} from '../../ast';
import {
  collectDeclaredAndImportedNames,
  collectIdentifierRenameEdits,
  detectQuote,
  formatImportDeclaration,
  getImportedName,
  type SpecifierEntry,
  statementDeleteEnd,
} from '../../imports';
import { applyCodemodEdits } from '../../splice';
import type { CodemodEdit } from '../../types';
import {
  LEGACY_PLITE_SHELL_EXPORTS,
  PLITE_ONLY_DIAGNOSTICS,
  PLITE_TO_PLATE_MODULE_MAP,
  PLITE_TO_PLATE_SYMBOL_RENAMES,
  REMOVED_PLITE_DOM_DIAGNOSTICS,
  REMOVED_PLITE_HISTORY_DIAGNOSTICS,
  REMOVED_PLITE_REACT_DIAGNOSTICS,
  REMOVED_PLITE_VIRTUALIZED_DIAGNOSTICS,
} from '../plite-to-plate-classification';
import {
  collectPliteImports,
  isPliteModule,
  type PassContext,
  type PassResult,
} from './context';

const REMOVED_PLITE_DIAGNOSTICS_BY_MODULE: Readonly<
  Record<string, Readonly<Record<string, string>>>
> = {
  'plitejs/dom': REMOVED_PLITE_DOM_DIAGNOSTICS,
  'plitejs/history': REMOVED_PLITE_HISTORY_DIAGNOSTICS,
  'plitejs/react': REMOVED_PLITE_REACT_DIAGNOSTICS,
  'plitejs/react/virtualized': REMOVED_PLITE_VIRTUALIZED_DIAGNOSTICS,
};

const AST_REWRITTEN_BY_MODULE: Readonly<Record<string, ReadonlySet<string>>> = {
  'plitejs/authored': new Set(['authored', 'authoredRecords']),
  'plitejs/dom': new Set(['DOMEditor', 'dom']),
  'plitejs/history': new Set(['HistoryOptions', 'history']),
};

export const runPass3 = (
  source: string,
  ast: AstNode,
  ctx: PassContext
): PassResult => {
  const bindings = collectPliteImports(ast);
  let pass3Scope: ReturnType<typeof collectDeclaredAndImportedNames> | null =
    null;

  const remainingRefCount = new Map<string, number>();
  walkAst(ast, (node, walk) => {
    if (
      isReferenceIdentifier(node, walk.parent, { includeExportLocal: true }) &&
      !(
        walk.parent?.type === 'ObjectProperty' &&
        walk.parent.shorthand &&
        walk.parent.value === node
      ) &&
      !(
        walk.parent?.type === 'ExportSpecifier' &&
        isAstNode(walk.ancestors.at(-2)?.source)
      ) &&
      bindings.has(String(node.name)) &&
      !walk.isShadowed(String(node.name))
    ) {
      const name = String(node.name);
      remainingRefCount.set(name, (remainingRefCount.get(name) ?? 0) + 1);
    }
    if (
      node.type === 'JSXIdentifier' &&
      walk.parent &&
      (walk.parent.type === 'JSXOpeningElement' ||
        walk.parent.type === 'JSXClosingElement') &&
      bindings.has(String(node.name)) &&
      !walk.isShadowed(String(node.name))
    ) {
      const name = String(node.name);
      remainingRefCount.set(name, (remainingRefCount.get(name) ?? 0) + 1);
    }
  });

  const identifierRenames = new Map<string, string>();
  const program = ast.program as AstNode;
  const body = (program.body as AstNode[]) ?? [];

  const existingPlateImports = new Map<
    string,
    {
      node: AstNode;
      quote: "'" | '"';
      specifiers: SpecifierEntry[];
    }
  >();

  for (const stmt of body) {
    if (stmt.type !== 'ImportDeclaration') continue;
    const sourceNode = stmt.source as AstNode;
    const mod = sourceNode.value;
    if (typeof mod !== 'string') continue;
    if (mod !== 'platejs' && !mod.startsWith('platejs/')) continue;
    const rawSpecs = (stmt.specifiers as AstNode[]) ?? [];
    if (
      rawSpecs.length === 0 ||
      rawSpecs.some((s) => s.type !== 'ImportSpecifier')
    ) {
      continue;
    }
    if (existingPlateImports.has(mod)) continue;
    const declKind = stmt.importKind === 'type' ? 'type' : 'value';
    const quote = detectQuote(
      source.slice(getNodeStart(sourceNode), getNodeEnd(sourceNode))
    );
    const specifiers: SpecifierEntry[] = rawSpecs.map((spec) => ({
      importKind:
        declKind === 'type' || spec.importKind === 'type' ? 'type' : 'value',
      importedName: getImportedName(spec.imported as AstNode),
      localName: String((spec.local as AstNode).name),
    }));
    existingPlateImports.set(mod, { node: stmt, quote, specifiers });
  }

  const edits: CodemodEdit[] = [];
  const mergedAdditions = new Map<string, SpecifierEntry[]>();
  const queueAddition = (targetModule: string, spec: SpecifierEntry) => {
    const list = mergedAdditions.get(targetModule) ?? [];
    list.push(spec);
    mergedAdditions.set(targetModule, list);
  };

  for (const req of ctx.addedImports) {
    queueAddition(req.targetModule, {
      importKind: req.importKind,
      importedName: req.importedName,
      localName: req.localName,
    });
  }

  let firstPliteImportNode: AstNode | null = null;
  let defaultQuote: "'" | '"' = "'";

  for (const stmt of body) {
    if (
      (stmt.type === 'ExportAllDeclaration' ||
        stmt.type === 'ExportNamedDeclaration') &&
      isAstNode(stmt.source) &&
      typeof stmt.source.value === 'string' &&
      isPliteModule(stmt.source.value)
    ) {
      ctx.diagnostics.push(
        makeDiagnostic(
          ctx.filePath,
          stmt,
          'manual',
          'plite-reexport',
          `Re-export from "${stmt.source.value}" cannot be rewritten safely; update barrel re-exports manually.`
        )
      );
      continue;
    }

    if (stmt.type !== 'ImportDeclaration') continue;
    const sourceNode = stmt.source as AstNode;
    const mod = sourceNode.value;
    if (typeof mod !== 'string' || !isPliteModule(mod)) continue;

    if (!firstPliteImportNode) firstPliteImportNode = stmt;
    const quote = detectQuote(
      source.slice(getNodeStart(sourceNode), getNodeEnd(sourceNode))
    );
    defaultQuote = quote;

    const rawSpecs = (stmt.specifiers as AstNode[]) ?? [];
    if (rawSpecs.length === 0) {
      ctx.diagnostics.push(
        makeDiagnostic(
          ctx.filePath,
          stmt,
          'manual',
          'side-effect-import',
          `Side-effect import "${mod}" requires manual review.`
        )
      );
      continue;
    }

    if (rawSpecs.some((s) => s.type !== 'ImportSpecifier')) {
      ctx.diagnostics.push(
        makeDiagnostic(
          ctx.filePath,
          stmt,
          'manual',
          'namespace-or-default-import',
          `Namespace or default import from "${mod}" cannot be rewritten safely; convert to named imports manually.`
        )
      );
      continue;
    }

    const declKind = stmt.importKind === 'type' ? 'type' : 'value';
    const keptPliteSpecs: SpecifierEntry[] = [];
    const targetGroups = new Map<string, SpecifierEntry[]>();
    const addLocalGroup = (targetMod: string, spec: SpecifierEntry) => {
      if (existingPlateImports.has(targetMod)) {
        queueAddition(targetMod, spec);
        return;
      }
      const list = targetGroups.get(targetMod) ?? [];
      list.push(spec);
      targetGroups.set(targetMod, list);
    };

    for (const spec of rawSpecs) {
      const importedName = getImportedName(spec.imported as AstNode);
      const localName = String((spec.local as AstNode).name);
      const importKind: 'type' | 'value' =
        declKind === 'type' || spec.importKind === 'type' ? 'type' : 'value';
      const key = `${mod}#${importedName}`;
      const refs = remainingRefCount.get(localName) ?? 0;

      if (
        mod === 'plitejs/react' &&
        LEGACY_PLITE_SHELL_EXPORTS.has(importedName)
      ) {
        ctx.diagnostics.push(
          makeDiagnostic(
            ctx.filePath,
            spec,
            'manual',
            'legacy-plite-shell',
            `${importedName} was removed from plitejs/react and collides with Plate's ${importedName}; replace with native elements spreading attributes or migrate to Plate plugins.`
          )
        );
        keptPliteSpecs.push({ importKind, importedName, localName });
        continue;
      }

      if (AST_REWRITTEN_BY_MODULE[mod]?.has(importedName)) {
        if (refs === 0) continue;
        ctx.diagnostics.push(
          makeDiagnostic(
            ctx.filePath,
            spec,
            'manual',
            'unrewritten-plite-symbol',
            `Kept "${importedName}" from "${mod}" because ${refs} reference(s) could not be rewritten automatically.`
          )
        );
        keptPliteSpecs.push({ importKind, importedName, localName });
        continue;
      }

      const pliteOnlyMessage = PLITE_ONLY_DIAGNOSTICS[key];
      if (pliteOnlyMessage) {
        ctx.diagnostics.push(
          makeDiagnostic(
            ctx.filePath,
            spec,
            'manual',
            'plite-only-export',
            pliteOnlyMessage
          )
        );
        keptPliteSpecs.push({ importKind, importedName, localName });
        continue;
      }

      const rename = PLITE_TO_PLATE_SYMBOL_RENAMES[key];
      if (rename) {
        if (
          mod === 'plitejs/react' &&
          (importedName === 'useEditorContext' ||
            importedName === 'useOptionalEditorContext')
        ) {
          ctx.diagnostics.push(
            makeDiagnostic(
              ctx.filePath,
              spec,
              'warning',
              'use-editor-context-multi-root',
              `${importedName} returned the nearest mounted view editor; in multi-root Plate trees ${rename.targetName} follows the active caret root, so use useRootEditor(root) if you need one fixed root.`
            )
          );
        }
        const isUnaliased = localName === importedName;
        let collides = false;
        if (isUnaliased && rename.targetName !== localName) {
          pass3Scope ??= collectDeclaredAndImportedNames(ast);
          collides = pass3Scope.isTargetOccupied(
            rename.targetModule,
            rename.targetName
          );
        }
        const nextLocalName =
          isUnaliased && !collides ? rename.targetName : localName;
        if (collides) {
          ctx.diagnostics.push(
            makeDiagnostic(
              ctx.filePath,
              spec,
              'warning',
              'rename-target-collision',
              `"${rename.targetName}" is already declared or imported in this file; kept local alias "${localName}" via "${rename.targetName} as ${localName}".`
            )
          );
        } else if (isUnaliased && nextLocalName !== localName) {
          identifierRenames.set(localName, nextLocalName);
        }
        ctx.migratedPliteLocalNames.add(nextLocalName);
        addLocalGroup(rename.targetModule, {
          importKind: rename.isTypeOnly ? 'type' : importKind,
          importedName: rename.targetName,
          localName: nextLocalName,
        });
        continue;
      }

      if (mod === 'plitejs/annotations') {
        ctx.diagnostics.push(
          makeDiagnostic(
            ctx.filePath,
            spec,
            'manual',
            'plite-only-export',
            `Kept "${importedName}" from the removed annotations subpath for manual migration: annotations was removed; build anchored overlays directly on editor.anchor, commit.changed.anchors(), and DecorationSource.`
          )
        );
        keptPliteSpecs.push({ importKind, importedName, localName });
        continue;
      }

      const removedTable = REMOVED_PLITE_DIAGNOSTICS_BY_MODULE[mod];
      if (removedTable && Object.hasOwn(removedTable, importedName)) {
        const message = removedTable[importedName];
        if (message) {
          ctx.diagnostics.push(
            makeDiagnostic(
              ctx.filePath,
              spec,
              'manual',
              mod === 'plitejs/dom' && importedName === 'isEditor'
                ? 'dom-is-editor-collision'
                : 'removed-plite-export',
              message
            )
          );
        }
        keptPliteSpecs.push({ importKind, importedName, localName });
        continue;
      }

      const targetModule = PLITE_TO_PLATE_MODULE_MAP[mod];
      if (!targetModule) {
        ctx.diagnostics.push(
          makeDiagnostic(
            ctx.filePath,
            spec,
            'manual',
            'unknown-plite-subpath',
            `Subpath "${mod}" has no automatic Plate mapping; migrate manually.`
          )
        );
        keptPliteSpecs.push({ importKind, importedName, localName });
        continue;
      }

      ctx.migratedPliteLocalNames.add(localName);
      addLocalGroup(targetModule, { importKind, importedName, localName });
    }

    for (const [targetMod, specs] of targetGroups) {
      const queued = mergedAdditions.get(targetMod);
      if (queued) {
        specs.push(...queued);
        mergedAdditions.delete(targetMod);
      }
    }

    const lines: string[] = [];
    for (const [targetMod, specs] of [...targetGroups.entries()].sort(
      ([a], [b]) => a.localeCompare(b)
    )) {
      lines.push(formatImportDeclaration(targetMod, specs, quote));
    }
    if (keptPliteSpecs.length > 0) {
      lines.push(formatImportDeclaration(mod, keptPliteSpecs, quote));
    }

    const nodeEnd = getNodeEnd(stmt);
    const replaceEnd =
      lines.length === 0 ? statementDeleteEnd(source, nodeEnd) : nodeEnd;
    edits.push({
      end: replaceEnd,
      replacement: lines.join('\n'),
      start: getNodeStart(stmt),
    });
  }

  const unmergedNewImports: string[] = [];
  for (const [targetMod, specs] of [...mergedAdditions.entries()].sort(
    ([a], [b]) => a.localeCompare(b)
  )) {
    const existing = existingPlateImports.get(targetMod);
    if (existing) {
      const combined = [...existing.specifiers, ...specs];
      edits.push({
        end: getNodeEnd(existing.node),
        replacement: formatImportDeclaration(
          targetMod,
          combined,
          existing.quote
        ),
        start: getNodeStart(existing.node),
      });
    } else {
      unmergedNewImports.push(
        formatImportDeclaration(targetMod, specs, defaultQuote)
      );
    }
  }

  if (unmergedNewImports.length > 0) {
    const prefix = `${unmergedNewImports.join('\n')}\n`;
    if (firstPliteImportNode) {
      const targetStart = getNodeStart(firstPliteImportNode);
      const idx = edits.findIndex((e) => e.start === targetStart);
      const existingEdit = idx === -1 ? undefined : edits[idx];
      if (existingEdit) {
        edits[idx] = {
          ...existingEdit,
          replacement: existingEdit.replacement
            ? `${prefix}${existingEdit.replacement}`
            : prefix,
        };
      } else {
        edits.push({
          end: targetStart,
          replacement: prefix,
          start: targetStart,
        });
      }
    } else {
      edits.push({ end: 0, replacement: prefix, start: 0 });
    }
  }

  collectIdentifierRenameEdits(ast, identifierRenames, edits, {
    includeExportLocal: true,
  });

  walkAst(ast, (node) => {
    if (node.type === 'CallExpression') {
      const callee = node.callee as AstNode;
      const args = (node.arguments as AstNode[]) ?? [];
      if (
        (callee.type === 'Import' ||
          (callee.type === 'Identifier' && callee.name === 'require')) &&
        args[0]?.type === 'StringLiteral' &&
        typeof args[0].value === 'string' &&
        isPliteModule(args[0].value)
      ) {
        ctx.diagnostics.push(
          makeDiagnostic(
            ctx.filePath,
            node,
            'manual',
            'dynamic-plite-import',
            `Dynamic import/require of "${args[0].value}" requires manual migration.`
          )
        );
      }
    }
  });

  return {
    code: applyCodemodEdits(source, edits),
    editsCount: edits.length,
  };
};
