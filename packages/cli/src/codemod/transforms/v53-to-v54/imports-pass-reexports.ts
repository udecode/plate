import {
  type AstNode,
  getNodeEnd,
  getNodeStart,
  isAstNode,
  makeDiagnostic,
} from '../../ast';
import {
  detectQuote,
  formatExportDeclaration,
  getImportedName,
  type SpecifierEntry,
} from '../../imports';
import { buildTodoCommentEdit } from '../../splice';
import type { CodemodDiagnostic, CodemodEdit } from '../../types';
import {
  V53_TO_V54_MANUAL_MODULES,
  V53_TO_V54_MODULE_MAP,
  V53_TO_V54_SYMBOL_RENAMES,
  V54_KEPT_SCOPED_PACKAGES,
} from '../v53-to-v54-classification';

export const LEGACY_UDECODE_MIGRATION_HINT =
  'Pre-v49 `@udecode/plate*` packages are not auto-rewritten by `v53-to-v54`. Migrate `@udecode/plate*` packages to `platejs` v54 (see https://beta.platejs.org/docs/migration-v54).';

export const isLegacyUdecodePlateSpecifier = (specifier: string): boolean =>
  specifier === '@udecode/plate' ||
  specifier.startsWith('@udecode/plate/') ||
  specifier.startsWith('@udecode/plate-');

const getScopedPackageName = (specifier: string): string | null => {
  if (!specifier.startsWith('@platejs/')) return null;
  const parts = specifier.split('/');
  if (parts.length < 2 || !parts[1]) return null;

  return `${parts[0]}/${parts[1]}`;
};

export const isLegacyScopedSpecifier = (specifier: string): boolean => {
  const pkg = getScopedPackageName(specifier);
  return pkg !== null && !V54_KEPT_SCOPED_PACKAGES.has(pkg);
};

export const recordLegacyUdecodeTodo = (
  source: string,
  stmt: AstNode,
  filePath: string,
  mod: string,
  message: string,
  diagnostics: CodemodDiagnostic[],
  todoInsertions: CodemodEdit[]
) => {
  diagnostics.push(
    makeDiagnostic(
      filePath,
      stmt,
      'manual',
      'v53-legacy-udecode-package',
      message,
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
};

export const rewriteExportAllDeclaration = (
  source: string,
  stmt: AstNode,
  filePath: string,
  diagnostics: CodemodDiagnostic[],
  todoInsertions: CodemodEdit[]
) => {
  if (!isAstNode(stmt.source)) return;
  const mod = String(stmt.source.value);
  if (isLegacyUdecodePlateSpecifier(mod)) {
    recordLegacyUdecodeTodo(
      source,
      stmt,
      filePath,
      mod,
      `Legacy "@udecode/plate*" re-export from "${mod}" requires manual migration to platejs v54.`,
      diagnostics,
      todoInsertions
    );
  }
};

export const rewriteExportNamedDeclaration = (
  source: string,
  stmt: AstNode,
  filePath: string,
  edits: CodemodEdit[],
  diagnostics: CodemodDiagnostic[],
  todoInsertions: CodemodEdit[]
) => {
  if (!isAstNode(stmt.source)) return;
  const sourceNode = stmt.source;
  const mod = String(sourceNode.value);
  if (isLegacyUdecodePlateSpecifier(mod)) {
    recordLegacyUdecodeTodo(
      source,
      stmt,
      filePath,
      mod,
      `Legacy "@udecode/plate*" re-export from "${mod}" requires manual migration to platejs v54.`,
      diagnostics,
      todoInsertions
    );
    return;
  }
  if (!isLegacyScopedSpecifier(mod)) return;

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
};
