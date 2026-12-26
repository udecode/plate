#!/usr/bin/env node
// TypeScript 7 exposes its parser only under `typescript/unstable/*`, so this
// check uses the stable TypeScript 6 API.
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { PLITE_BROWSER_SHARDS } from './plite-browser-shards.mjs';
import { trackedFiles } from './private-files.mjs';

const require = createRequire(import.meta.url);
const ts = require('@typescript/typescript6');

const FOLDERS = ['apps/plite/tests/plite-browser', 'apps/www/tests/browser'];
const HARNESS_FOLDERS = ['packages/playwright/src', 'tooling/e2e/playwright'];
const PLAYWRIGHT = new Set(['@playwright/test', 'playwright/test']);
const PLATE_RUNTIME_PACKAGES = /^(?:platejs|plitejs)(?:\/|$)/u;
const SPEC_FILE = /\.(?:spec|test)\.[cm]?[jt]sx?$/u;
const PACKAGE = '#plate-e2e';
const MOVED = new Set(['expect', 'test']);
const LOADABLE = [
  'chromium',
  'defineConfig',
  'devices',
  'errors',
  'firefox',
  'mergeExpects',
  'mergeTests',
  'request',
  'selectors',
  'webkit',
];
const DEFAULT = "default from Playwright, which is Playwright's test";
const ANY_RECEIVER_OPENERS = new Set([
  'connectOverCDP',
  'launch',
  'launchPersistentContext',
  'newContext',
]);
const BROWSER_TYPES = new Set(['browserType', 'chromium', 'firefox', 'webkit']);
const MARKER = /^\s*\/\/ browser-test-imports:(.*)$/u;
const REACT_INTERNAL_KEY = /__react(?:Fiber|Props|Container|Events)\$?/u;
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?)$/u;
const OPENS = 'which opens a context or browser the capture does not read';
const FORMATTER_WIDTH = 80;

const isPlaywright = (node) =>
  !!node && ts.isStringLiteralLike(node) && PLAYWRIGHT.has(node.text);
const isTypeImport = (clause) =>
  clause.phaseModifier === ts.SyntaxKind.TypeKeyword;
const unwrap = (node) =>
  ts.isAwaitExpression(node) || ts.isParenthesizedExpression(node)
    ? unwrap(node.expression)
    : node;
const taken = (name) => {
  if (LOADABLE.includes(name)) return null;
  if (name === 'default') return DEFAULT;
  if (MOVED.has(name)) return `${name} from Playwright`;

  return `${name} from Playwright; a spec loads only ${LOADABLE.join(', ')} from it at runtime, and imports a type with import type`;
};
const isImportCall = (node) =>
  node.expression.kind === ts.SyntaxKind.ImportKeyword;
const isLoad = (node) =>
  ts.isCallExpression(node) &&
  isPlaywright(node.arguments[0]) &&
  !(
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === 'resolve'
  );
const isBrowserType = (node) => {
  const inner = unwrap(node);

  return (
    (ts.isIdentifier(inner) && BROWSER_TYPES.has(inner.text)) ||
    (ts.isPropertyAccessExpression(inner) &&
      BROWSER_TYPES.has(inner.name.text)) ||
    (ts.isCallExpression(inner) &&
      ts.isPropertyAccessExpression(inner.expression) &&
      inner.expression.name.text === 'browserType') ||
    (ts.isConditionalExpression(inner) &&
      (isBrowserType(inner.whenTrue) || isBrowserType(inner.whenFalse)))
  );
};
const opener = (node) => {
  if (
    !ts.isCallExpression(node) ||
    !ts.isPropertyAccessExpression(node.expression)
  ) {
    return null;
  }

  const { expression: receiver, name } = node.expression;

  if (ANY_RECEIVER_OPENERS.has(name.text)) return name.text;
  if (name.text === 'connect' && isBrowserType(receiver)) return 'connect';
  if (
    name.text === 'newPage' &&
    ts.isIdentifier(receiver) &&
    receiver.text === 'browser'
  ) {
    return 'browser.newPage';
  }

  return null;
};
const isStatementListItem = (node) =>
  !!node.parent &&
  (ts.isSourceFile(node.parent) ||
    ts.isBlock(node.parent) ||
    ts.isModuleBlock(node.parent) ||
    ts.isCaseClause(node.parent) ||
    ts.isDefaultClause(node.parent));

const findProblems = (fileName, text) => {
  const file = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true
  );
  const lineOf = (position) =>
    file.getLineAndCharacterOfPosition(position).line;
  const found = [];
  const openers = [];
  const statements = new Map();
  const at = (node, problem, move = null) =>
    found.push({ move, position: node.getStart(), problem });

  const visit = (node) => {
    if (isStatementListItem(node) && !statements.has(lineOf(node.getStart()))) {
      statements.set(lineOf(node.getStart()), node);
    }
    if (ts.isImportDeclaration(node) && isPlaywright(node.moduleSpecifier)) {
      const clause = node.importClause;

      if (clause && !isTypeImport(clause)) {
        if (clause.name) {
          at(node, "a default import, which is Playwright's test");
        }
        if (
          clause.namedBindings &&
          ts.isNamespaceImport(clause.namedBindings)
        ) {
          at(
            node,
            'a namespace import of Playwright; import the names you use'
          );
        }
        if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
          for (const element of clause.namedBindings.elements) {
            const name = (element.propertyName ?? element.name).text;

            if (!element.isTypeOnly && taken(name)) {
              at(
                element,
                taken(name),
                MOVED.has(name) ? { declaration: node, element } : null
              );
            }
          }
        }
      }
    }
    if (
      ts.isExportDeclaration(node) &&
      isPlaywright(node.moduleSpecifier) &&
      !node.isTypeOnly
    ) {
      if (!node.exportClause || ts.isNamespaceExport(node.exportClause)) {
        at(node, 'a re-export of every Playwright export');
      } else {
        for (const element of node.exportClause.elements) {
          const name = (element.propertyName ?? element.name).text;

          if (!element.isTypeOnly && taken(name)) {
            at(element, `a re-export of ${name} from Playwright`);
          }
        }
      }
    }
    if (
      ts.isImportEqualsDeclaration(node) &&
      !node.isTypeOnly &&
      ts.isExternalModuleReference(node.moduleReference) &&
      isPlaywright(node.moduleReference.expression)
    ) {
      at(node, 'a namespace import of Playwright; import the names you use');
    }
    if (isLoad(node)) {
      let value = node;
      let awaited = false;

      while (
        ts.isParenthesizedExpression(value.parent) ||
        ts.isAwaitExpression(value.parent)
      ) {
        awaited ||= ts.isAwaitExpression(value.parent);
        value = value.parent;
      }

      const user = value.parent;

      if (isImportCall(node) && !awaited) {
        at(
          node,
          'an import of Playwright that is not awaited; await it and destructure the names you use'
        );
      } else if (
        ts.isVariableDeclaration(user) &&
        user.initializer === value &&
        ts.isObjectBindingPattern(user.name)
      ) {
        for (const element of user.name.elements) {
          const key = element.propertyName ?? element.name;

          if (element.dotDotDotToken) {
            at(
              element,
              'a rest binding of Playwright; destructure the names you use'
            );
          } else if (!ts.isIdentifier(key) && !ts.isStringLiteral(key)) {
            at(element, 'a computed name read from Playwright');
          } else if (taken(key.text)) {
            at(element, taken(key.text));
          }
        }
      } else if (
        ts.isPropertyAccessExpression(user) &&
        user.expression === value
      ) {
        if (taken(user.name.text)) at(user, taken(user.name.text));
      } else if (
        ts.isElementAccessExpression(user) &&
        user.expression === value
      ) {
        at(user, 'a computed name read from Playwright');
      } else {
        at(
          node,
          'a namespace load of Playwright; destructure the names you use'
        );
      }
    }

    const opened = opener(node);

    if (opened) {
      openers.push({
        excused: false,
        position: node.expression.name.getStart(),
        problem: `${opened}, ${OPENS}`,
      });
    }

    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      const match = REACT_INTERNAL_KEY.exec(node.text);
      if (match) {
        at(
          node,
          `a React internal probe (${match[0]}); use BROWSER_HANDLE_KEY from ${PACKAGE} instead`
        );
      }
    } else if (ts.isIdentifier(node)) {
      const match = REACT_INTERNAL_KEY.exec(node.text);
      if (match) {
        at(
          node,
          `a React internal probe (${match[0]}); use BROWSER_HANDLE_KEY from ${PACKAGE} instead`
        );
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(file);

  text.split('\n').forEach((line, index) => {
    const match = MARKER.exec(line);

    if (!match) return;

    const reason = match[1].trim();
    const statement = statements.get(index + 1);
    const markerAt = file.getPositionOfLineAndCharacter(index, 0);
    const refuse = (problem) => found.push({ position: markerAt, problem });

    if (statement && ts.isImportDeclaration(statement)) {
      refuse('a marker above an import; a marker never excuses an import');

      return;
    }
    if (!reason) {
      refuse('a marker with no reason after its colon');

      return;
    }

    const covered = statement
      ? openers.filter(
          ({ position }) =>
            position >= statement.getStart() && position < statement.getEnd()
        )
      : [];

    if (covered.length === 0) {
      refuse('a marker with nothing under it to excuse; delete it');
    }
    for (const covers of covered) covers.excused = true;
  });

  const problems = [...found, ...openers.filter(({ excused }) => !excused)].map(
    ({ move = null, position, problem }) => {
      const { character, line } = file.getLineAndCharacterOfPosition(position);

      return { column: character + 1, line: line + 1, move, position, problem };
    }
  );

  return { file, problems: problems.sort((a, b) => a.position - b.position) };
};

const sortNames = (names) =>
  [...new Set(names)].sort((a, b) =>
    a.localeCompare(b, 'en', { sensitivity: 'base' })
  );

const printImport = ({ head, names, specifier }) => {
  const line = `import ${head}{ ${names.join(', ')} } from ${specifier};`;

  return line.length <= FORMATTER_WIDTH
    ? line
    : `import ${head}{\n${names
        .map((name) => `  ${name},\n`)
        .join('')}} from ${specifier};`;
};

const moveImports = (file, problems) => {
  const moves = problems.map((problem) => problem.move).filter(Boolean);

  if (moves.length === 0) return null;

  const edits = [];
  const declarations = new Map();

  for (const { declaration, element } of moves) {
    declarations.set(declaration, [
      ...(declarations.get(declaration) ?? []),
      element,
    ]);
  }
  for (const [declaration, elements] of declarations) {
    const { name, namedBindings } = declaration.importClause;
    const kept = namedBindings.elements.filter(
      (element) => !elements.includes(element)
    );
    const allTypes = !name && kept.every((element) => element.isTypeOnly);
    const removed = kept.length === 0 && !name;
    const end = declaration.getEnd();

    edits.push({
      end: removed && file.text[end] === '\n' ? end + 1 : end,
      start: declaration.getStart(),
      text: removed
        ? ''
        : printImport({
            head: name ? `${name.text}, ` : allTypes ? 'type ' : '',
            names: sortNames(
              kept.map((element) =>
                allTypes
                  ? element.getText().replace(/^type\s+/u, '')
                  : element.getText()
              )
            ),
            specifier: declaration.moduleSpecifier.getText(),
          }),
    });
  }

  const names = moves.map(({ element }) => element.getText());
  const target = file.statements.find(
    (statement) =>
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteralLike(statement.moduleSpecifier) &&
      statement.moduleSpecifier.text === PACKAGE &&
      statement.importClause &&
      !isTypeImport(statement.importClause) &&
      statement.importClause.namedBindings &&
      ts.isNamedImports(statement.importClause.namedBindings)
  );

  if (target) {
    const { name, namedBindings } = target.importClause;

    edits.push({
      end: target.getEnd(),
      start: target.getStart(),
      text: printImport({
        head: name ? `${name.text}, ` : '',
        names: sortNames([
          ...namedBindings.elements.map((element) => element.getText()),
          ...names,
        ]),
        specifier: target.moduleSpecifier.getText(),
      }),
    });
  } else {
    const first = declarations.keys().next().value;
    const quote = first.moduleSpecifier.getText()[0];

    edits.push({
      end: first.getStart(),
      start: first.getStart(),
      text: `${printImport({
        head: '',
        names: sortNames(names),
        specifier: `${quote}${PACKAGE}${quote}`,
      })}\n`,
    });
  }

  return edits
    .sort((a, b) => b.start - a.start || b.end - a.end)
    .reduce(
      (next, edit) =>
        next.slice(0, edit.start) + edit.text + next.slice(edit.end),
      file.text
    );
};

const isPlateRuntimePackage = (node) =>
  !!node &&
  ts.isStringLiteralLike(node) &&
  PLATE_RUNTIME_PACKAGES.test(node.text);

const plateRuntimeProblem = (specifier) =>
  `a runtime import of ${specifier}; use import type / export type or define wire constants locally so Playwright's Babel loader never compiles raw platejs source`;

const findRuntimePlateImports = (fileName, text) => {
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

const findShardEnvSkips = (fileName, text, shardName) => {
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

export const checkRuntimePlateImports = ({ files, root }) => {
  const problems = [];

  for (const relative of files) {
    const absolute = path.join(root, relative);
    const hits = findRuntimePlateImports(
      absolute,
      readFileSync(absolute, 'utf-8')
    );

    for (const { column, line, problem } of hits) {
      problems.push(`${relative}:${line}:${column}: ${problem}`);
    }
  }

  return { problems };
};

export const checkShardEnvSkips = ({ root, shards = PLITE_BROWSER_SHARDS }) => {
  const problems = [];

  for (const shard of shards) {
    for (const spec of shard.specs) {
      const relative = path.posix.join('apps/plite', spec);
      const absolute = path.join(root, relative);
      if (!existsSync(absolute)) continue;
      const hits = findShardEnvSkips(
        absolute,
        readFileSync(absolute, 'utf-8'),
        shard.name
      );
      for (const { column, line, problem } of hits) {
        problems.push(`${relative}:${line}:${column}: ${problem}`);
      }
    }
  }

  return { problems };
};

const countSuiteTests = (suite) =>
  (suite.specs ?? []).reduce(
    (sum, spec) => sum + (spec.tests?.length ?? 0),
    0
  ) +
  (suite.suites ?? []).reduce((sum, child) => sum + countSuiteTests(child), 0);

const formatPlaywrightError = (error) => {
  const location = error?.location?.file
    ? `${error.location.file}:${error.location.line ?? 1}:${error.location.column ?? 1}: `
    : '';
  const message = String(error?.message ?? error ?? 'Unknown Playwright error')
    .split('\n')
    .slice(0, 6)
    .join('\n');

  return `${location}${message}`.trim();
};

export const collectPlaywrightApp = ({
  appDir,
  project = 'chromium',
  root,
  selectors = [],
}) =>
  new Promise((resolve) => {
    const cwd = path.join(root, appDir);
    const cli = require.resolve('@playwright/test/cli', {
      paths: [cwd, root],
    });
    const env = {
      ...process.env,
      PLAYWRIGHT_BASE_URL: 'http://127.0.0.1:1',
      PLITE_BROWSER_SKIP_GLOBAL_SETUP: '1',
    };
    delete env.PLAYWRIGHT_WORKERS;

    execFile(
      process.execPath,
      [
        cli,
        'test',
        '--list',
        `--project=${project}`,
        '--reporter=json',
        ...selectors,
      ],
      {
        cwd,
        encoding: 'utf-8',
        env,
        maxBuffer: 64 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        let parsed = null;
        try {
          parsed = stdout.trim() ? JSON.parse(stdout) : null;
        } catch {
          parsed = null;
        }

        const problems = [];
        const suiteCounts = new Map();
        for (const suite of parsed?.suites ?? []) {
          if (suite.file) {
            suiteCounts.set(
              suite.file,
              (suiteCounts.get(suite.file) ?? 0) + countSuiteTests(suite)
            );
          }
        }

        for (const pwError of parsed?.errors ?? []) {
          problems.push(`${appDir}: ${formatPlaywrightError(pwError)}`);
        }

        if (error && problems.length === 0) {
          const detail = (stderr || stdout || error.message || '').trim();
          problems.push(
            `${appDir}: playwright --list failed (exit ${error.code ?? 1}): ${detail
              .split('\n')
              .slice(0, 8)
              .join('\n')}`
          );
        }

        resolve({
          problems,
          suiteCounts,
          totalTests: [...suiteCounts.values()].reduce((a, b) => a + b, 0),
        });
      }
    );
  });

export const checkPlaywrightCollection = async ({
  root,
  shards = PLITE_BROWSER_SHARDS,
}) => {
  const apps = [
    {
      appDir: 'apps/plite',
      expectedFiles: () =>
        shards.flatMap((shard) =>
          shard.specs.map((spec) =>
            spec.replace(/^tests\/plite-browser\//u, '')
          )
        ),
    },
    {
      appDir: 'apps/www',
      expectedFiles: () => {
        const dir = path.join(root, 'apps/www/tests/browser');
        if (!existsSync(dir)) return [];
        return readdirSync(dir).filter((name) => SPEC_FILE.test(name));
      },
    },
  ].filter(({ appDir }) =>
    existsSync(path.join(root, appDir, 'playwright.config.ts'))
  );

  const results = await Promise.all(
    apps.map(async ({ appDir, expectedFiles }) => {
      const result = await collectPlaywrightApp({ appDir, root });
      const problems = [...result.problems];

      if (problems.length === 0) {
        for (const expected of expectedFiles()) {
          if ((result.suiteCounts.get(expected) ?? 0) === 0) {
            problems.push(
              `${appDir}: Playwright listed 0 tests for ${expected}; check its imports, testMatch, and shard registration`
            );
          }
        }
      }

      return {
        appDir,
        files: result.suiteCounts.size,
        problems,
        totalTests: result.totalTests,
      };
    })
  );

  return {
    problems: results.flatMap((result) => result.problems),
    results,
  };
};

export const checkBrowserTestImports = ({ files, fix = false, root }) => {
  const problems = [];
  let moved = 0;

  for (const relative of files) {
    const absolute = path.join(root, relative);
    let scan = findProblems(absolute, readFileSync(absolute, 'utf-8'));

    if (fix) {
      const next = moveImports(scan.file, scan.problems);

      if (next !== null) {
        writeFileSync(absolute, next);
        scan = findProblems(absolute, next);
        moved += 1;
      }
    }
    for (const { column, line, problem } of scan.problems) {
      problems.push(`${relative}:${line}:${column}: ${problem}`);
    }
  }

  return { moved, problems };
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const fix = process.argv.includes('--fix');
  const root = path.resolve(import.meta.dirname, '../..');
  const files = trackedFiles(root, {
    pathspecs: FOLDERS,
    untracked: true,
  }).filter((file) => SOURCE_FILE.test(file));
  const harnessFiles = trackedFiles(root, {
    pathspecs: HARNESS_FOLDERS,
    untracked: true,
  }).filter((file) => SOURCE_FILE.test(file) && !SPEC_FILE.test(file));
  const specFiles = files.filter((file) => SPEC_FILE.test(file));

  const { moved, problems: importProblems } = checkBrowserTestImports({
    files,
    fix,
    root,
  });
  const { problems: plateRuntimeProblems } = checkRuntimePlateImports({
    files: [...harnessFiles, ...specFiles],
    root,
  });
  const { problems: shardSkipProblems } = checkShardEnvSkips({ root });
  const staticProblems = [
    ...importProblems,
    ...plateRuntimeProblems,
    ...shardSkipProblems,
  ];

  if (moved > 0) {
    console.info(
      `check-browser-test-imports: moved the imports in ${moved} file(s).`
    );
  }
  if (staticProblems.length > 0) {
    console.error(staticProblems.join('\n'));
    console.error(
      `check-browser-test-imports: ${
        staticProblems.length
      } finding(s). Browser specs take test and expect from ${PACKAGE}, whose test saves editor-state.json when a test fails, and use the test's own context, which that file reads. Harness helpers and browser specs must not import platejs at runtime (use import type / export type instead), and default Plite shards must not gate on process.env. A measurement that needs its own context or browser, request.newContext() included, puts "// browser-test-imports: <reason>" on the line above the statement that opens it.${
        fix
          ? ''
          : ' node tooling/scripts/check-browser-test-imports.mjs --fix moves the named imports.'
      }`
    );
    process.exit(1);
  }

  const { problems: collectionProblems, results } =
    await checkPlaywrightCollection({ root });

  if (collectionProblems.length > 0) {
    console.error(collectionProblems.join('\n'));
    console.error(
      `check-browser-test-imports: ${collectionProblems.length} Playwright collection error(s). Fix the broken spec/helper import or Babel syntax error so Playwright can collect every browser test before landing.`
    );
    process.exit(1);
  }

  const collectedSummary = results
    .map(
      ({ appDir, files: suiteFiles, totalTests }) =>
        `${appDir} (${totalTests} tests in ${suiteFiles} files)`
    )
    .join(', ');

  console.info(
    `check-browser-test-imports: ${files.length} browser test files and ${harnessFiles.length} harness helpers clean; Playwright collected ${collectedSummary}.`
  );
}
