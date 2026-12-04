import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require('@typescript/typescript6');

const ROOT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..'
);
const SRC_ROOT = path.join(ROOT_DIR, 'packages/plitejs/src');
const MAX_RUNTIME_SCC_SIZE = 135;

const collectRuntimeFiles = (dir, out = []) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      collectRuntimeFiles(full, out);
    } else if (
      /\.(ts|tsx)$/.test(entry.name) &&
      !/\.(spec|test)\./.test(entry.name)
    ) {
      out.push(full);
    }
  }

  return out;
};

const resolveRelativeImport = (fromFile, specifier, fileSet) => {
  if (!specifier.startsWith('.')) return null;

  const base = path.resolve(path.dirname(fromFile), specifier);

  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx'),
  ]) {
    if (fileSet.has(candidate)) return candidate;
  }

  return null;
};

const extractRuntimeSpecifiers = (file, sourceText) => {
  const sourceFile = ts.createSourceFile(
    file,
    sourceText,
    ts.ScriptTarget.Latest,
    false,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  const specifiers = [];

  for (const statement of sourceFile.statements) {
    if (
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      const clause = statement.importClause;

      if (!clause) {
        specifiers.push(statement.moduleSpecifier.text);
        continue;
      }
      if (clause.phaseModifier === ts.SyntaxKind.TypeKeyword) continue;

      const hasDefault = Boolean(clause.name);
      const bindings = clause.namedBindings;
      const hasRuntimeNamed =
        !bindings ||
        ts.isNamespaceImport(bindings) ||
        bindings.elements.some((element) => !element.isTypeOnly);

      if (hasDefault || hasRuntimeNamed) {
        specifiers.push(statement.moduleSpecifier.text);
      }
    } else if (
      ts.isExportDeclaration(statement) &&
      statement.moduleSpecifier &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      if (statement.isTypeOnly) continue;

      const clause = statement.exportClause;
      const hasRuntimeExport =
        !clause ||
        ts.isNamespaceExport(clause) ||
        clause.elements.some((element) => !element.isTypeOnly);

      if (hasRuntimeExport) {
        specifiers.push(statement.moduleSpecifier.text);
      }
    }
  }

  return { sourceFile, specifiers };
};

const hasTopLevelCall = (sourceFile, symbolName) => {
  let found = false;

  const visit = (node) => {
    if (found) return;
    if (
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node)
    ) {
      return;
    }
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === symbolName
    ) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };

  for (const statement of sourceFile.statements) {
    visit(statement);
    if (found) break;
  }

  return found;
};

const computeRuntimeSccs = (files) => {
  const fileSet = new Set(files);
  const adjacency = new Map();
  const parsed = new Map();

  for (const file of files) {
    const source = fs.readFileSync(file, 'utf-8');
    const { sourceFile, specifiers } = extractRuntimeSpecifiers(file, source);
    const edges = new Set();

    parsed.set(file, sourceFile);

    for (const specifier of specifiers) {
      const target = resolveRelativeImport(file, specifier, fileSet);

      if (target && target !== file) {
        edges.add(target);
      }
    }

    adjacency.set(file, [...edges]);
  }

  let nextIndex = 0;
  const index = new Map();
  const lowlink = new Map();
  const onStack = new Set();
  const stack = [];
  const sccs = [];

  const strongConnect = (node) => {
    index.set(node, nextIndex);
    lowlink.set(node, nextIndex);
    nextIndex += 1;
    stack.push(node);
    onStack.add(node);

    for (const neighbor of adjacency.get(node) ?? []) {
      if (!index.has(neighbor)) {
        strongConnect(neighbor);
        lowlink.set(node, Math.min(lowlink.get(node), lowlink.get(neighbor)));
      } else if (onStack.has(neighbor)) {
        lowlink.set(node, Math.min(lowlink.get(node), index.get(neighbor)));
      }
    }

    if (lowlink.get(node) === index.get(node)) {
      const component = [];

      while (stack.length > 0) {
        const member = stack.pop();
        onStack.delete(member);
        component.push(member);
        if (member === node) break;
      }

      if (component.length > 1) sccs.push(component);
    }
  };

  for (const node of adjacency.keys()) {
    if (!index.has(node)) strongConnect(node);
  }

  return { parsed, sccs: sccs.sort((a, b) => b.length - a.length) };
};

const files = collectRuntimeFiles(SRC_ROOT);
const { parsed, sccs } = computeRuntimeSccs(files);
const maxSccSize = sccs[0]?.length ?? 0;
const failures = [];

if (maxSccSize > MAX_RUNTIME_SCC_SIZE) {
  failures.push(
    `Largest plitejs runtime SCC grew to ${maxSccSize} modules (ceiling ${MAX_RUNTIME_SCC_SIZE}).`
  );
}

const hostFiles = [
  {
    file: 'packages/plitejs/src/core/public-state.ts',
    symbol: 'ensureCoreStateHostsRegistered',
  },
  {
    file: 'packages/plitejs/src/editor-runtime-view.ts',
    symbol: 'ensureTransactionViewRuntimeHostRegistered',
  },
];

for (const { file, symbol } of hostFiles) {
  const fullPath = path.join(ROOT_DIR, file);
  const sourceFile = parsed.get(fullPath);

  if (sourceFile && hasTopLevelCall(sourceFile, symbol)) {
    failures.push(
      `${file} executes ${symbol}() at module top level, risking circular TDZ in production bundles.`
    );
  }
}

if (failures.length > 0) {
  for (const failure of failures) {
    console.error(`[check-plite-module-cycles] ${failure}`);
  }
  console.error(
    `[check-plite-module-cycles] Invariant: packages/plitejs/src runtime SCCs stay <= ${MAX_RUNTIME_SCC_SIZE} with zero top-level host registration TDZ risk.`
  );
  console.error(
    '[check-plite-module-cycles] Fix: convert value imports in the cycle to `import type` or extract shared helpers, defer host registration into lazy runtime calls, and rerun node tooling/scripts/check-plite-module-cycles.mjs.'
  );
  process.exit(1);
}

console.log(
  `Plite module cycle guard passed (max runtime SCC: ${maxSccSize}/${MAX_RUNTIME_SCC_SIZE}, top-level host registration: 0).`
);
