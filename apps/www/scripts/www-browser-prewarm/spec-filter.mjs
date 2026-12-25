import { readFileSync, realpathSync } from 'node:fs';

import {
  collectSpecWithLocalHelperSources,
  DEFAULT_PREWARM_ROUTE,
  extractRoutesFromSlices,
  isBrowserTestTarget,
  orderPrewarmRoutes,
  resolveTargetFile,
} from './routes.mjs';
import { collectSpecTests, getTypeScript } from './spec-ast.mjs';
import { lookupDecl } from './spec-eval.mjs';
import { VALUE_FLAGS } from './wave-plan.mjs';

const forceRegExp = (pattern) => {
  try {
    const match = /^\/(.*)\/([gi]*)$/u.exec(pattern);
    if (match) {
      return new RegExp(match[1], match[2]);
    }
    return new RegExp(pattern, 'gi');
  } catch {
    return null;
  }
};

const matchesRegex = (regex, value) => {
  regex.lastIndex = 0;
  return regex.test(value);
};

const parseCliArgs = (appRoot, args) => {
  const targetsByFile = new Map();
  let grepPattern = null;
  let grepInvertPattern = null;
  let afterDoubleDash = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (typeof arg !== 'string') continue;

    if (!afterDoubleDash && arg === '--') {
      afterDoubleDash = true;
      continue;
    }

    if (!afterDoubleDash && arg.startsWith('-')) {
      if (arg === '-g' || arg === '--grep') {
        grepPattern = args[i + 1] ?? null;
        i += 1;
        continue;
      }
      if (arg.startsWith('--grep=')) {
        grepPattern = arg.slice('--grep='.length);
        continue;
      }
      if (arg.startsWith('-g=')) {
        grepPattern = arg.slice('-g='.length);
        continue;
      }
      if (arg === '--grep-invert') {
        grepInvertPattern = args[i + 1] ?? null;
        i += 1;
        continue;
      }
      if (arg.startsWith('--grep-invert=')) {
        grepInvertPattern = arg.slice('--grep-invert='.length);
        continue;
      }
      if (VALUE_FLAGS.has(arg)) {
        i += 1;
      }
      continue;
    }

    const locationMatch = /^(.*?):(\d+)(?::(\d+))?$/u.exec(arg);
    const candidate = locationMatch ? locationMatch[1] : arg;
    const line = locationMatch ? Number.parseInt(locationMatch[2], 10) : null;

    if (!isBrowserTestTarget(candidate)) continue;

    const resolvedFile = resolveTargetFile(appRoot, candidate);
    if (!resolvedFile) continue;

    const filePath = realpathSync(resolvedFile);
    let target = targetsByFile.get(filePath);
    if (!target) {
      target = { allLines: false, filePath, lines: new Set() };
      targetsByFile.set(filePath, target);
    }

    if (line === null) {
      target.allLines = true;
    } else {
      target.lines.add(line);
    }
  }

  return {
    grep: grepPattern ? forceRegExp(grepPattern) : null,
    grepInvert: grepInvertPattern ? forceRegExp(grepInvertPattern) : null,
    targets: [...targetsByFile.values()],
  };
};

const matchesLineRange = (span, targetLines) => {
  for (const line of targetLines) {
    if (line >= span.startLine && line <= span.callLine) {
      return true;
    }
  }
  return false;
};

const matchesTestFilter = (entry, target, grep, grepInvert) => {
  if (!target.allLines) {
    const lineHit =
      matchesLineRange(entry.lines, target.lines) ||
      entry.describeLines.some((span) => matchesLineRange(span, target.lines));
    if (!lineHit) return false;
  }

  if (grep || grepInvert) {
    if (entry.titles === null) {
      return true;
    }
    return entry.titles.some(
      (title) =>
        (!grep || matchesRegex(grep, title)) &&
        (!grepInvert || !matchesRegex(grepInvert, title))
    );
  }

  return true;
};

const collectReachableSlices = (ts, sourceFile, source, matchedTests) => {
  const visitedNodes = new Set();
  const worklist = [];
  const enqueue = (node, scope) => {
    if (!node || visitedNodes.has(node)) return;
    visitedNodes.add(node);
    worklist.push({ node, scope });
  };

  for (const entry of matchedTests) {
    enqueue(entry.node, entry.scope);
    for (const hook of entry.hooks) {
      enqueue(hook.node, hook.scope);
    }
    for (const loopExpr of entry.loopExprs) {
      enqueue(loopExpr.node, loopExpr.scope);
    }
  }

  const slices = [];
  const visitIdentifiers = (node, scope) => {
    if (ts.isIdentifier(node)) {
      const { parent } = node;
      const isPropertyName =
        parent &&
        ((ts.isPropertyAccessExpression(parent) && parent.name === node) ||
          (ts.isPropertyAssignment(parent) && parent.name === node) ||
          (ts.isMethodDeclaration(parent) && parent.name === node));
      if (!isPropertyName) {
        const decls = lookupDecl(scope, node.text);
        if (decls) {
          for (const decl of decls) {
            enqueue(decl.node, decl.scope);
          }
        }
      }
    }
    ts.forEachChild(node, (child) => visitIdentifiers(child, scope));
  };

  for (const { node, scope } of worklist) {
    slices.push(source.slice(node.getStart(sourceFile), node.getEnd()));
    visitIdentifiers(node, scope);
  }

  return slices;
};

export const resolvePrewarmRoutes = (
  appRoot,
  args,
  { fallbackWhenEmpty = false } = {}
) => {
  const { grep, grepInvert, targets } = parseCliArgs(appRoot, args);

  if (targets.length === 0) {
    return fallbackWhenEmpty ? [DEFAULT_PREWARM_ROUTE] : [];
  }

  const routes = new Set();
  const families = new Set();
  let matchedAnyTests = false;

  for (const target of targets) {
    const source = readFileSync(target.filePath, 'utf-8');
    const isFiltered = !target.allLines || Boolean(grep) || Boolean(grepInvert);

    if (!isFiltered) {
      matchedAnyTests = true;
      extractRoutesFromSlices(
        collectSpecWithLocalHelperSources(target.filePath),
        routes,
        families
      );
      continue;
    }

    const ts = getTypeScript();
    const sourceFile = ts.createSourceFile(
      target.filePath,
      source,
      ts.ScriptTarget.Latest,
      true
    );
    const allTests = collectSpecTests(ts, sourceFile);
    const matchedTests = allTests.filter((entry) =>
      matchesTestFilter(entry, target, grep, grepInvert)
    );

    if (matchedTests.length === 0) continue;

    matchedAnyTests = true;
    const beforeCount = routes.size;
    const slices = collectReachableSlices(ts, sourceFile, source, matchedTests);
    extractRoutesFromSlices(slices, routes, families);
    if (routes.size === beforeCount) {
      extractRoutesFromSlices(
        collectSpecWithLocalHelperSources(target.filePath),
        routes,
        families
      );
    }
  }

  if (routes.size === 0 && matchedAnyTests) {
    routes.add(DEFAULT_PREWARM_ROUTE);
  }

  return orderPrewarmRoutes([...routes]);
};
