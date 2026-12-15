#!/usr/bin/env node
// A draft document value can carry its records only beside its JSON, in core's
// record store, and a spread copies own fields only. So every object spread of
// a document value, and every rest over one, must say what happens to its
// records: a spread is the first argument of `withValueRecords` or
// `showValueRecords`, or becomes `deriveValue`, and a rest names `records`.
// TypeScript 7 exposes its checker only under `typescript/unstable/*`, so this
// gate uses the stable TypeScript 6 API.
import { existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  isMainThread,
  parentPort,
  Worker,
  workerData,
} from 'node:worker_threads';

const require = createRequire(import.meta.url);
const ts = require('@typescript/typescript6');

const ATTACHES = new Set(['showValueRecords', 'withValueRecords']);
const TEST_FILE_RE =
  /(?:^|\/)(?:__tests__|test)\/|\.(?:spec|test)\.[cm]?[jt]sx?$/u;
// packages/platejs/src/vnext stores records directly on DocumentValue JSON
// with no WeakMap side-table, and check-vnext-dag bans plitejs imports.
const CHECKED_CONFIGS = [
  { configPath: 'packages/plitejs/tsconfig.json', prefix: 'src/' },
  {
    configPath: 'packages/platejs/tsconfig.json',
    excludePrefixes: ['src/vnext/'],
    prefix: 'src/',
  },
];

const isExcluded = (relative, excludePrefixes = []) =>
  excludePrefixes.some((excluded) => relative.startsWith(excluded));

// A document value's `children` is its content and its `records` an optional
// field, unlike a transaction, whose `children` reads and `records` writes.
const isDocumentValue = (checker, type) => {
  const constraint = checker.getBaseConstraintOfType(type) ?? type;
  const parts = constraint.isUnion() ? constraint.types : [constraint];

  return parts.some((part) => {
    const apparent = checker.getApparentType(checker.getNonNullableType(part));
    const children = apparent.getProperty('children');
    const records = apparent.getProperty('records');

    return (
      children !== undefined &&
      records !== undefined &&
      (records.flags & ts.SymbolFlags.Optional) !== 0 &&
      checker.getTypeOfSymbol(children).getCallSignatures().length === 0
    );
  });
};

const attachesRecords = (literal) => {
  let node = literal;

  while (
    ts.isParenthesizedExpression(node.parent) ||
    ts.isAsExpression(node.parent) ||
    ts.isSatisfiesExpression(node.parent) ||
    ts.isNonNullExpression(node.parent)
  ) {
    node = node.parent;
  }

  const call = node.parent;

  return (
    ts.isCallExpression(call) &&
    call.arguments[0] === node &&
    ts.isIdentifier(call.expression) &&
    ATTACHES.has(call.expression.text)
  );
};

const namesRecords = (pattern) =>
  pattern.elements.some(
    (element) =>
      !element.dotDotDotToken &&
      (element.propertyName ?? element.name).getText() === 'records'
  );

// Skip object literals (and conditional/logical combinations of them) that
// declare neither `children` nor a nested spread, since their type cannot
// satisfy `isDocumentValue`.
const couldBeDocumentValueExpr = (expr) => {
  let node = expr;

  while (ts.isParenthesizedExpression(node)) node = node.expression;
  if (ts.isObjectLiteralExpression(node)) {
    return node.properties.some((prop) => {
      if (ts.isSpreadAssignment(prop)) return true;
      if (!prop.name || ts.isComputedPropertyName(prop.name)) return true;
      const name =
        ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)
          ? prop.name.text
          : null;

      return name === 'children';
    });
  }
  if (ts.isConditionalExpression(node)) {
    return (
      couldBeDocumentValueExpr(node.whenTrue) ||
      couldBeDocumentValueExpr(node.whenFalse)
    );
  }
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind;

    if (op === ts.SyntaxKind.AmpersandAmpersandToken) {
      return couldBeDocumentValueExpr(node.right);
    }
    if (
      op === ts.SyntaxKind.BarBarToken ||
      op === ts.SyntaxKind.QuestionQuestionToken
    ) {
      return (
        couldBeDocumentValueExpr(node.left) ||
        couldBeDocumentValueExpr(node.right)
      );
    }
  }

  return true;
};

const couldBeDocumentValueTypeNode = (typeNode) => {
  if (!typeNode || !ts.isTypeLiteralNode(typeNode)) return true;
  let hasChildren = false;
  let hasRecords = false;

  for (const member of typeNode.members) {
    if (ts.isIndexSignatureDeclaration(member)) return true;
    if (!member.name || ts.isComputedPropertyName(member.name)) return true;
    const name =
      ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)
        ? member.name.text
        : null;

    if (name === 'children') hasChildren = true;
    if (name === 'records') hasRecords = true;
  }

  return hasChildren && hasRecords;
};

const couldBeDocumentValuePattern = (pattern) => {
  const { parent } = pattern;

  if (ts.isVariableDeclaration(parent) && parent.name === pattern) {
    if (parent.type && !couldBeDocumentValueTypeNode(parent.type)) return false;
    if (parent.initializer && !couldBeDocumentValueExpr(parent.initializer)) {
      return false;
    }
  }
  if (
    ts.isParameter(parent) &&
    parent.name === pattern &&
    parent.type &&
    !couldBeDocumentValueTypeNode(parent.type)
  ) {
    return false;
  }

  return true;
};

const toPosix = (filePath) => filePath.split(path.sep).join('/');

const parseConfig = (configPath) => {
  const resolved = path.resolve(configPath);
  const config = ts.getParsedCommandLineOfConfigFile(
    resolved,
    {},
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} }
  );

  return {
    config,
    root: path.dirname(resolved),
  };
};

const scanProgram = (program, targets, onlyFiles = null) => {
  const checker = program.getTypeChecker();
  const found = [];

  for (const file of program.getSourceFiles()) {
    if (file.isDeclarationFile) continue;
    if (onlyFiles && !onlyFiles.has(path.resolve(file.fileName))) continue;

    let match = null;
    for (const target of targets) {
      const relative = toPosix(path.relative(target.root, file.fileName));
      if (
        relative.startsWith(target.prefix) &&
        !TEST_FILE_RE.test(relative) &&
        !isExcluded(relative, target.excludePrefixes)
      ) {
        match = { relative, target };
        break;
      }
    }
    if (!match) continue;

    const report = (node, kind) => {
      const { line } = file.getLineAndCharacterOfPosition(node.getStart());

      found.push({
        file: match.relative,
        kind,
        line: line + 1,
        root: match.target.label,
      });
    };
    const visit = (node) => {
      if (
        ts.isSpreadAssignment(node) &&
        !attachesRecords(node.parent) &&
        couldBeDocumentValueExpr(node.expression) &&
        isDocumentValue(checker, checker.getTypeAtLocation(node.expression))
      ) {
        report(node, 'spread');
      }
      if (
        ts.isObjectBindingPattern(node) &&
        node.elements.some((element) => element.dotDotDotToken) &&
        !namesRecords(node) &&
        couldBeDocumentValuePattern(node) &&
        isDocumentValue(checker, checker.getTypeAtLocation(node))
      ) {
        report(node, 'rest');
      }
      ts.forEachChild(node, visit);
    };

    visit(file);
  }

  return found;
};

const prepareConfigs = (configs) => {
  const parsed = configs.map(
    ({ configPath, excludePrefixes = [], prefix = 'src/' }) => ({
      ...parseConfig(configPath),
      excludePrefixes,
      label: toPosix(path.dirname(configPath)),
      prefix,
    })
  );
  const files = [
    ...new Set(
      parsed.flatMap(({ config, excludePrefixes, root }) =>
        config.fileNames.filter((fileName) => {
          const relative = toPosix(path.relative(root, fileName));
          return (
            !TEST_FILE_RE.test(relative) &&
            !isExcluded(relative, excludePrefixes)
          );
        })
      )
    ),
  ];
  // Use the last config's options (platejs extends plitejs's paths and types).
  const options = {
    ...parsed.at(-1).config.options,
    skipDefaultLibCheck: true,
    skipLibCheck: true,
  };
  const targets = parsed.map(({ excludePrefixes, label, prefix, root }) => ({
    excludePrefixes,
    label,
    prefix,
    root,
  }));

  return { files, options, targets };
};

/** Each non-test spread or rest under `prefix` that drops a document value's records. */
export const findValueSpreads = (
  configPath,
  prefix = 'src/',
  excludePrefixes = []
) => {
  const { config, root } = parseConfig(configPath);
  const files = config.fileNames.filter((fileName) => {
    const relative = toPosix(path.relative(root, fileName));
    return (
      !TEST_FILE_RE.test(relative) && !isExcluded(relative, excludePrefixes)
    );
  });
  const program = ts.createProgram(files, {
    ...config.options,
    skipDefaultLibCheck: true,
    skipLibCheck: true,
  });

  return scanProgram(program, [
    {
      excludePrefixes,
      label: toPosix(path.dirname(configPath)),
      prefix,
      root,
    },
  ]).map(({ file, kind, line }) => ({ file, kind, line }));
};

/** Scan multiple workspace tsconfigs in one shared TypeScript program. */
export const findValueSpreadsInConfigs = (configs, onlyFiles = null) => {
  const { files, options, targets } = prepareConfigs(configs);
  const program = ts.createProgram(files, options);
  const filter = onlyFiles
    ? new Set([...onlyFiles].map((file) => path.resolve(file)))
    : null;

  return scanProgram(program, targets, filter);
};

const scanConfigsParallel = async (configs, onlyFiles = null) => {
  const { files, options, targets } = prepareConfigs(configs);

  if (onlyFiles) {
    const existing = [...onlyFiles]
      .map((file) => path.resolve(file))
      .filter((file) => existsSync(file));

    if (existing.length === 0) return [];

    const program = ts.createProgram(files, options);

    return scanProgram(program, targets, new Set(existing));
  }

  const workerCount = Math.min(4, Math.max(1, availableParallelism()));

  if (workerCount === 1 || files.length < 100) {
    const program = ts.createProgram(files, options);

    return scanProgram(program, targets);
  }

  const weighted = files
    .map((file) => ({ file, size: statSync(file).size }))
    .sort((a, b) => b.size - a.size);
  const buckets = Array.from({ length: workerCount }, () => ({
    files: [],
    size: 0,
  }));

  for (const item of weighted) {
    buckets.sort((a, b) => a.size - b.size);
    buckets[0].files.push(path.resolve(item.file));
    buckets[0].size += item.size;
  }

  const workerUrl = new URL(import.meta.url);
  const results = await Promise.all(
    buckets.map(
      (bucket) =>
        new Promise((resolve, reject) => {
          const worker = new Worker(workerUrl, {
            workerData: {
              files,
              onlyFiles: bucket.files,
              options,
              targets,
            },
          });

          worker.on('message', resolve);
          worker.on('error', reject);
        })
    )
  );

  return results
    .flat()
    .sort(
      (a, b) =>
        a.root.localeCompare(b.root) ||
        a.file.localeCompare(b.file) ||
        a.line - b.line
    );
};

if (!isMainThread && workerData) {
  const { files, onlyFiles, options, targets } = workerData;
  const program = ts.createProgram(files, options);

  parentPort.postMessage(scanProgram(program, targets, new Set(onlyFiles)), []);
} else if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const cliFiles = process.argv.slice(2);
  const found = await scanConfigsParallel(
    CHECKED_CONFIGS,
    cliFiles.length > 0 ? cliFiles : null
  );

  for (const { file, kind, line, root } of found) {
    console.error(
      `${root}/${file}:${line}: this ${kind} drops the records a document value carries beside its JSON. Use deriveValue, deriveDocumentValue, name records in the rest, or pass the object to withValueRecords or showValueRecords.`
    );
  }
  if (found.length > 0) process.exit(1);
  console.info(
    'check-value-records: no document value spread drops its records.'
  );
}
