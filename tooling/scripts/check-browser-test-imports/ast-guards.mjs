// Runtime platejs import and default-shard process.env skip AST guards.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('@typescript/typescript6');

const PLATE_RUNTIME_PACKAGES = /^(?:platejs|plitejs)(?:\/|$)/u;

const isTypeImport = (clause) =>
  clause.phaseModifier === ts.SyntaxKind.TypeKeyword;
const isImportCall = (node) =>
  node.expression.kind === ts.SyntaxKind.ImportKeyword;
const isPlateRuntimePackage = (node) =>
  !!node &&
  ts.isStringLiteralLike(node) &&
  PLATE_RUNTIME_PACKAGES.test(node.text);

const plateRuntimeProblem = (specifier) =>
  `a runtime import of ${specifier}; use import type / export type or define wire constants locally so Playwright's Babel loader never compiles raw platejs source`;

export const findRuntimePlateImports = (fileName, text) => {
  const file = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true
  );
  const found = [];
  const at = (node, specifier) => {
    const { character, line } = file.getLineAndCharacterOfPosition(
      node.getStart()
    );
    found.push({
      column: character + 1,
      line: line + 1,
      position: node.getStart(),
      problem: plateRuntimeProblem(specifier),
    });
  };

  const visit = (node) => {
    if (
      ts.isImportDeclaration(node) &&
      isPlateRuntimePackage(node.moduleSpecifier)
    ) {
      const clause = node.importClause;
      const specifier = node.moduleSpecifier.text;

      if (!clause) {
        at(node, specifier);
      } else if (!isTypeImport(clause)) {
        const hasRuntimeBinding =
          Boolean(clause.name) ||
          (clause.namedBindings &&
            (ts.isNamespaceImport(clause.namedBindings) ||
              clause.namedBindings.elements.some(
                (element) => !element.isTypeOnly
              )));

        if (hasRuntimeBinding) at(node, specifier);
      }
    } else if (
      ts.isExportDeclaration(node) &&
      !node.isTypeOnly &&
      isPlateRuntimePackage(node.moduleSpecifier)
    ) {
      const specifier = node.moduleSpecifier.text;
      const hasRuntimeExport =
        !node.exportClause ||
        ts.isNamespaceExport(node.exportClause) ||
        node.exportClause.elements.some((element) => !element.isTypeOnly);

      if (hasRuntimeExport) at(node, specifier);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      !node.isTypeOnly &&
      ts.isExternalModuleReference(node.moduleReference) &&
      isPlateRuntimePackage(node.moduleReference.expression)
    ) {
      at(node, node.moduleReference.expression.text);
    } else if (
      ts.isCallExpression(node) &&
      isPlateRuntimePackage(node.arguments[0]) &&
      (isImportCall(node) ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === 'require'))
    ) {
      at(node, node.arguments[0].text);
    }

    ts.forEachChild(node, visit);
  };

  visit(file);

  return found.sort((a, b) => a.position - b.position);
};

const containsProcessEnv = (node, envBindings) => {
  let matched = false;
  const walk = (current) => {
    if (matched || !current) return;
    if (
      ts.isPropertyAccessExpression(current) &&
      ts.isIdentifier(current.expression) &&
      current.expression.text === 'process' &&
      current.name.text === 'env'
    ) {
      matched = true;
      return;
    }
    if (ts.isIdentifier(current) && envBindings.has(current.text)) {
      matched = true;
      return;
    }
    ts.forEachChild(current, walk);
  };
  walk(node);
  return matched;
};

export const findShardEnvSkips = (fileName, text, shardName) => {
  const file = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true
  );
  const envBindings = new Set();
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (
        ts.isIdentifier(declaration.name) &&
        declaration.initializer &&
        containsProcessEnv(declaration.initializer, envBindings)
      ) {
        envBindings.add(declaration.name.text);
      }
    }
  }

  const found = [];
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === 'test' &&
      node.expression.name.text === 'skip' &&
      node.arguments.length > 0 &&
      containsProcessEnv(node.arguments[0], envBindings)
    ) {
      const { character, line } = file.getLineAndCharacterOfPosition(
        node.getStart()
      );
      found.push({
        column: character + 1,
        line: line + 1,
        position: node.getStart(),
        problem: `an env-gated test.skip() in default Plite browser shard ${shardName}; move it to PLITE_BROWSER_OPT_IN_SPECS in tooling/scripts/plite-browser-shards.mjs so default shards never execute 0 tests`,
      });
    }
    ts.forEachChild(node, visit);
  };

  visit(file);

  return found.sort((a, b) => a.position - b.position);
};

const LAYER2_FILE_RE = /^apps\/www\/tests\/browser\/l2-.*\.(?:ts|tsx)$/u;
const LAYER2_OLD_CORE_RE =
  /\b(?:BROWSER_HANDLE(?:_KEY)?|__EDITOR_BROWSER_HANDLE__|__plate[A-Za-z0-9_$]*|readFrame|createBrowserEditorHarness|takeSelectionSnapshot|takeDOMSelectionSnapshot|waitForSelectionSync)\b|data-(?:slate|plate)(?:-[a-z0-9-]+)?/gu;

export const isLayer2BlackBoxFile = (relativePath) =>
  LAYER2_FILE_RE.test(relativePath.replaceAll('\\', '/'));

export const findLayer2OldCoreCoupling = (fileName, text) => {
  const found = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const lineText = lines[i] ?? '';
    LAYER2_OLD_CORE_RE.lastIndex = 0;
    for (const match of lineText.matchAll(LAYER2_OLD_CORE_RE)) {
      found.push({
        column: (match.index ?? 0) + 1,
        line: i + 1,
        problem: `old-core coupling "${match[0]}" in engine-agnostic Layer 2 black-box test (${fileName}); use user-observable DOM, ARIA, selection, clipboard, focus, or geometry assertions`,
      });
    }
  }
  return found;
};
