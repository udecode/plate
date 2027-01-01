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
  AX_W11_REMOVED_EXPORTS,
  resolveSymbolRename,
  V53_TO_V54_MANUAL_MODULES,
  V53_TO_V54_MODULE_MAP,
  V54_BETA_EXPORT_NOTES,
  V54_BETA_MODULE_MAP,
  V54_KEPT_SCOPED_PACKAGES,
  V54_PLATEJS_TEST_EXPORTS,
  V54_PLAYWRIGHT_PUBLIC_EXPORTS,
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

/** Points `export * from` and `export * as x from` a moved beta path at its new path. */
const rewriteBetaExportAll = (
  source: string,
  stmt: AstNode,
  filePath: string,
  edits: CodemodEdit[],
  diagnostics: CodemodDiagnostic[],
  todoInsertions: CodemodEdit[]
) => {
  const sourceNode = stmt.source as AstNode;
  const mod = String(sourceNode.value);
  if (!Object.hasOwn(V54_BETA_MODULE_MAP, mod)) return;
  const moved = V54_BETA_MODULE_MAP[mod];
  const quote = detectQuote(
    source.slice(getNodeStart(sourceNode), getNodeEnd(sourceNode))
  );
  edits.push({
    end: getNodeEnd(sourceNode),
    replacement: `${quote}${moved}${quote}`,
    start: getNodeStart(sourceNode),
  });
  const note = V54_BETA_EXPORT_NOTES[mod];
  if (!note) return;
  diagnostics.push(
    makeDiagnostic(
      filePath,
      stmt,
      'manual',
      'v54-moved-exports',
      `"${moved}" does not have every export that "${mod}" had.`,
      note
    )
  );
  const todo = buildTodoCommentEdit(
    source,
    getNodeStart(stmt),
    false,
    'v54-moved-exports',
    note
  );
  if (todo) todoInsertions.push(todo);
};

export const rewriteExportAllDeclaration = (
  source: string,
  stmt: AstNode,
  filePath: string,
  edits: CodemodEdit[],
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
    return;
  }
  if (
    mod.startsWith('@platejs/playwright/') &&
    mod !== '@platejs/playwright/package.json'
  ) {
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
  }
  rewriteBetaExportAll(
    source,
    stmt,
    filePath,
    edits,
    diagnostics,
    todoInsertions
  );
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
  const isPlaywrightPkg =
    mod === '@platejs/playwright' || mod.startsWith('@platejs/playwright/');
  if (isPlaywrightPkg) {
    if (mod === '@platejs/playwright/package.json') return;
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
      for (const spec of (stmt.specifiers as AstNode[]) ?? []) {
        if (spec.type !== 'ExportSpecifier') continue;
        const importedName = getImportedName(spec.local as AstNode);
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
    return;
  }

  const isLegacy = isLegacyScopedSpecifier(mod);
  const isPlateDirect = mod === 'platejs' || mod.startsWith('platejs/');
  if (!isLegacy && !isPlateDirect) return;

  const quote = detectQuote(
    source.slice(getNodeStart(sourceNode), getNodeEnd(sourceNode))
  );
  const specifiers = (stmt.specifiers as AstNode[]) ?? [];
  if (!specifiers.some(({ type }) => type === 'ExportSpecifier')) {
    rewriteBetaExportAll(
      source,
      stmt,
      filePath,
      edits,
      diagnostics,
      todoInsertions
    );
    return;
  }
  const declKind = stmt.exportKind === 'type' ? 'type' : 'value';
  const grouped = new Map<string, SpecifierEntry[]>();
  const kept: SpecifierEntry[] = [];
  let hasUnreportedKept = false;
  let changedAny = false;

  for (const spec of specifiers) {
    if (spec.type !== 'ExportSpecifier') continue;
    const importedName = getImportedName(spec.local as AstNode);
    const exportedName = getImportedName(spec.exported as AstNode);
    const kind: 'type' | 'value' =
      declKind === 'type' || spec.exportKind === 'type' ? 'type' : 'value';

    const renameRule = resolveSymbolRename(mod, importedName);
    if (renameRule) {
      changedAny = true;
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
      const nextExported =
        exportedName === importedName ? renameRule.targetName : exportedName;
      const list = grouped.get(renameRule.targetModule) ?? [];
      list.push({
        importKind: renameRule.isTypeOnly ? 'type' : kind,
        importedName: renameRule.targetName,
        localName: nextExported,
      });
      grouped.set(renameRule.targetModule, list);
      continue;
    }

    const mapped = V53_TO_V54_MODULE_MAP[mod];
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
      (mapped
        ? AX_W11_REMOVED_EXPORTS[`${mapped}#${importedName}`]
        : undefined);
    if (removedReason) {
      diagnostics.push(
        makeDiagnostic(
          filePath,
          spec,
          'manual',
          'v54-removed-export',
          `"${importedName}" was removed from "${mapped ?? mod}" in v54.`,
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
        kept.push({ importKind: kind, importedName, localName: exportedName });
      } else if (mapped) {
        changedAny = true;
        const list = grouped.get(mapped) ?? [];
        list.push({ importKind: kind, importedName, localName: exportedName });
        grouped.set(mapped, list);
      } else {
        kept.push({ importKind: kind, importedName, localName: exportedName });
      }
      continue;
    }

    if (mapped) {
      changedAny = true;
      const list = grouped.get(mapped) ?? [];
      list.push({
        importKind: kind,
        importedName,
        localName: exportedName,
      });
      grouped.set(mapped, list);
      continue;
    }

    if (isPlateDirect) {
      const list = grouped.get(mod) ?? [];
      list.push({ importKind: kind, importedName, localName: exportedName });
      grouped.set(mod, list);
      continue;
    }

    kept.push({ importKind: kind, importedName, localName: exportedName });
    hasUnreportedKept = true;
  }

  if (changedAny && grouped.size > 0) {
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

  const suppressManualPackage =
    Boolean(V53_TO_V54_MODULE_MAP[mod]) && !hasUnreportedKept;
  if (isLegacy && kept.length > 0 && !suppressManualPackage) {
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

export const rewriteExportDeclaration = (
  source: string,
  stmt: AstNode,
  filePath: string,
  edits: CodemodEdit[],
  diagnostics: CodemodDiagnostic[],
  todoInsertions: CodemodEdit[]
): boolean => {
  const isPlateSource =
    isAstNode(stmt.source) &&
    typeof stmt.source.value === 'string' &&
    (isLegacyScopedSpecifier(stmt.source.value) ||
      isLegacyUdecodePlateSpecifier(stmt.source.value) ||
      stmt.source.value === '@platejs/playwright' ||
      stmt.source.value.startsWith('@platejs/playwright/') ||
      stmt.source.value === 'platejs' ||
      stmt.source.value.startsWith('platejs/'));

  if (stmt.type === 'ExportAllDeclaration') {
    rewriteExportAllDeclaration(
      source,
      stmt,
      filePath,
      edits,
      diagnostics,
      todoInsertions
    );
  } else {
    rewriteExportNamedDeclaration(
      source,
      stmt,
      filePath,
      edits,
      diagnostics,
      todoInsertions
    );
  }
  return isPlateSource;
};
