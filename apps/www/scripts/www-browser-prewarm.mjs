import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import { resolveSharedBrowserShardCount } from '../../../tooling/scripts/shared-playwright-browser.mjs';

export const DEFAULT_PREWARM_ROUTE = '/blocks/editor-basic';

const SPEC_ROUTE_PATTERN =
  /['"`](\/(?:(?:blocks|docs|cn\/docs|create-preview|create)(?:\/[a-zA-Z0-9_-]+)*|(?:view|dev)(?:\/[a-zA-Z0-9_-]+)+))(?=['"`?#]|\$\{)/gu;
const ROOT_APP_ROUTE_PATTERN = /['"`](\/)(?=\?app=)/gu;

const DEDICATED_BLOCK_ROUTES = new Set([
  '/blocks/playground',
  '/blocks/discussion-proof',
  '/blocks/document-migration',
  '/blocks/live-block-static',
]);

const STATIC_PARAMS_FAMILIES = new Set([
  '/blocks',
  '/docs',
  '/cn/docs',
  '/view',
  '/docs/releases',
]);

const WAVE_DISABLE_FLAGS = new Set([
  '-g',
  '--grep',
  '--grep-invert',
  '--list',
  '--no-waves',
  '--shard',
  '--reporter',
  '--max-failures',
  '--output',
  '--last-failed',
  '--repeat-each',
  '--ui',
  '--debug',
  '--headed',
  '--update-snapshots',
]);

const WARMUP_FAMILIES = [
  {
    canonical: '/blocks/editor-basic',
    family: '/blocks',
    pattern: /['"`]\/blocks\/[a-zA-Z0-9/_-]+/u,
  },
  {
    canonical: '/docs/diff',
    family: '/docs',
    pattern: /['"`]\/docs(?:\/[a-zA-Z0-9/_-]+)?['"`?#]/u,
  },
  {
    canonical: '/cn/docs/components/block-menu',
    family: '/cn/docs',
    pattern: /['"`]\/cn\/docs(?:\/[a-zA-Z0-9/_-]+)?['"`?#]/u,
  },
  {
    canonical: '/view/editor-ai',
    family: '/view',
    pattern: /['"`]\/view\/[a-zA-Z0-9/_-]+/u,
  },
  {
    canonical: '/create',
    family: '/create',
    pattern: /['"`]\/create(?:\/[a-zA-Z0-9/_-]+)?['"`?#]/u,
  },
];

const VALUE_FLAGS = new Set([
  '-c',
  '--config',
  '-g',
  '--grep',
  '--grep-invert',
  '-j',
  '--workers',
  '--project',
  '--reporter',
  '--output',
  '--timeout',
  '--global-timeout',
  '--max-failures',
  '--retries',
  '--repeat-each',
  '--shard',
  '--tsconfig',
  '--trace',
  '--ui-host',
  '--ui-port',
]);

const TEST_MODIFIERS = new Set(['only', 'skip', 'fixme', 'fail', 'slow']);
const DESCRIBE_MODIFIERS = new Set([
  'only',
  'skip',
  'fixme',
  'serial',
  'parallel',
]);
const HOOK_NAMES = new Set([
  'beforeEach',
  'beforeAll',
  'afterEach',
  'afterAll',
]);
const MAX_TITLE_COMBINATIONS = 128;

const requireFromHere = createRequire(import.meta.url);
let cachedTs = null;

const getTypeScript = () => {
  if (!cachedTs) {
    const loaded = requireFromHere('@typescript/typescript6');
    cachedTs = loaded?.default ?? loaded;
  }
  return cachedTs;
};

export const routeFamily = (route) => {
  // Dedicated routes compile independently from /docs/[[...slug]].
  if (
    route === '/docs/examples/html-export' ||
    route === '/cn/docs/examples/html-export'
  ) {
    return route;
  }
  if (route.startsWith('/docs/releases/')) return '/docs/releases';
  if (route.startsWith('/docs')) return '/docs';
  if (route.startsWith('/cn/docs')) return '/cn/docs';
  if (route.startsWith('/blocks')) return '/blocks';
  if (route.startsWith('/view')) return '/view';
  if (route.startsWith('/create')) return '/create';
  if (route.startsWith('/dev/')) return route;
  return route;
};

export const staticParamsFamily = (route) => {
  if (DEDICATED_BLOCK_ROUTES.has(route)) return null;
  const family = routeFamily(route);
  return STATIC_PARAMS_FAMILIES.has(family) ? family : null;
};

export const pruneRedundantPrewarmRoutes = (routes) => {
  const ordered = orderPrewarmRoutes(routes);

  // Prefer the lightweight /docs index page as the /docs family leader only when
  // 2+ non-index MDX pages follow it so those MDX pages can compile in parallel.
  const docsRoutes = ordered.filter(
    (route) => staticParamsFamily(route) === '/docs'
  );
  const docsIndex = ordered.indexOf('/docs');
  if (docsRoutes.length >= 3 && docsIndex > 0) {
    const firstDocsIndex = ordered.findIndex(
      (route) => staticParamsFamily(route) === '/docs'
    );
    if (firstDocsIndex !== -1 && firstDocsIndex < docsIndex) {
      [ordered[firstDocsIndex], ordered[docsIndex]] = [
        ordered[docsIndex],
        ordered[firstDocsIndex],
      ];
    }
  }

  return ordered;
};

export const orderPrewarmRoutes = (routes) => {
  const firstByFamily = new Map();
  const followups = [];

  for (const route of routes) {
    const family = routeFamily(route);
    if (firstByFamily.has(family)) {
      followups.push(route);
    } else {
      firstByFamily.set(family, route);
    }
  }

  return [...firstByFamily.values(), ...followups];
};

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

const isBrowserTestTarget = (candidate) =>
  /\.(?:spec|test)\.[cm]?[jt]sx?$/u.test(candidate) ||
  /(?:^|\/)tests\/browser\/suites\/.+\.[cm]?[jt]sx?$/u.test(candidate);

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

    const resolvedFile = [
      path.resolve(appRoot, candidate),
      path.resolve(appRoot, 'tests/browser', candidate),
      path.resolve(process.cwd(), candidate),
    ].find((resolved) => existsSync(resolved) && statSync(resolved).isFile());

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

const unwrapExpression = (ts, expr) => {
  let current = expr;
  while (
    current &&
    (ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isNonNullExpression(current))
  ) {
    current = current.expression;
  }
  return current;
};

const isFunctionLike = (ts, node) => {
  const expr = unwrapExpression(ts, node);
  return Boolean(
    expr && (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr))
  );
};

const getCalleeChain = (ts, expr) => {
  const chain = [];
  let current = unwrapExpression(ts, expr);

  while (current && ts.isPropertyAccessExpression(current)) {
    chain.unshift(current.name.text);
    current = unwrapExpression(ts, current.expression);
  }

  if (current && ts.isIdentifier(current)) {
    chain.unshift(current.text);
    return chain;
  }

  return null;
};

const classifyPlaywrightCall = (ts, call) => {
  if (call.arguments.length === 0) return null;
  const lastArg = call.arguments.at(-1);
  if (!isFunctionLike(ts, lastArg)) return null;

  const chain = getCalleeChain(ts, call.expression);
  if (!chain || chain.length === 0) return null;

  if (
    (chain.length === 1 && HOOK_NAMES.has(chain[0])) ||
    (chain.length === 2 && chain[0] === 'test' && HOOK_NAMES.has(chain[1]))
  ) {
    return { callback: unwrapExpression(ts, lastArg), kind: 'hook' };
  }

  if (
    (chain.length === 1 && chain[0] === 'describe') ||
    (chain.length === 2 &&
      ((chain[0] === 'test' && chain[1] === 'describe') ||
        (chain[0] === 'describe' && DESCRIBE_MODIFIERS.has(chain[1])))) ||
    (chain.length === 3 &&
      chain[0] === 'test' &&
      chain[1] === 'describe' &&
      DESCRIBE_MODIFIERS.has(chain[2]))
  ) {
    return {
      callback: unwrapExpression(ts, lastArg),
      kind: 'describe',
      titleArg: call.arguments.length >= 2 ? call.arguments[0] : null,
    };
  }

  if (
    call.arguments.length >= 2 &&
    ((chain.length === 1 && (chain[0] === 'test' || chain[0] === 'it')) ||
      (chain.length === 2 &&
        (chain[0] === 'test' || chain[0] === 'it') &&
        TEST_MODIFIERS.has(chain[1])))
  ) {
    return {
      callback: unwrapExpression(ts, lastArg),
      kind: 'test',
      titleArg: call.arguments[0],
    };
  }

  return null;
};

const evaluateStaticValue = (ts, rawExpr, env) => {
  const expr = unwrapExpression(ts, rawExpr);
  if (!expr) return { ok: false };

  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return { ok: true, value: expr.text };
  }

  if (ts.isNumericLiteral(expr)) {
    return { ok: true, value: Number(expr.text) };
  }

  if (expr.kind === ts.SyntaxKind.TrueKeyword) return { ok: true, value: true };
  if (expr.kind === ts.SyntaxKind.FalseKeyword) {
    return { ok: true, value: false };
  }

  if (ts.isIdentifier(expr)) {
    if (env.has(expr.text)) {
      return { ok: true, value: env.get(expr.text) };
    }
    return { ok: false };
  }

  if (ts.isTemplateExpression(expr)) {
    let result = expr.head.text;
    for (const span of expr.templateSpans) {
      const part = evaluateStaticValue(ts, span.expression, env);
      if (!part.ok || part.value === null || typeof part.value === 'object') {
        return { ok: false };
      }
      result += String(part.value) + span.literal.text;
    }
    return { ok: true, value: result };
  }

  if (
    ts.isBinaryExpression(expr) &&
    expr.operatorToken.kind === ts.SyntaxKind.PlusToken
  ) {
    const left = evaluateStaticValue(ts, expr.left, env);
    const right = evaluateStaticValue(ts, expr.right, env);
    if (
      left.ok &&
      right.ok &&
      typeof left.value !== 'object' &&
      typeof right.value !== 'object'
    ) {
      return { ok: true, value: String(left.value) + String(right.value) };
    }
    return { ok: false };
  }

  if (ts.isArrayLiteralExpression(expr)) {
    const items = [];
    for (const element of expr.elements) {
      const item = evaluateStaticValue(ts, element, env);
      if (!item.ok) return { ok: false };
      items.push(item.value);
    }
    return { ok: true, value: items };
  }

  if (ts.isObjectLiteralExpression(expr)) {
    const record = {};
    for (const prop of expr.properties) {
      if (!ts.isPropertyAssignment(prop)) return { ok: false };
      const key =
        ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)
          ? prop.name.text
          : null;
      if (!key) return { ok: false };
      const val = evaluateStaticValue(ts, prop.initializer, env);
      if (!val.ok) return { ok: false };
      record[key] = val.value;
    }
    return { ok: true, value: record };
  }

  if (ts.isPropertyAccessExpression(expr)) {
    const target = evaluateStaticValue(ts, expr.expression, env);
    if (
      target.ok &&
      target.value !== null &&
      typeof target.value === 'object' &&
      Object.hasOwn(target.value, expr.name.text)
    ) {
      return { ok: true, value: target.value[expr.name.text] };
    }
    return { ok: false };
  }

  if (
    ts.isCallExpression(expr) &&
    expr.arguments.length === 0 &&
    ts.isPropertyAccessExpression(expr.expression)
  ) {
    const method = expr.expression.name.text;
    if (method === 'toLowerCase' || method === 'toUpperCase') {
      const target = evaluateStaticValue(ts, expr.expression.expression, env);
      if (target.ok && typeof target.value === 'string') {
        return {
          ok: true,
          value:
            method === 'toLowerCase'
              ? target.value.toLowerCase()
              : target.value.toUpperCase(),
        };
      }
    }
  }

  return { ok: false };
};

const bindPatternValues = (ts, bindingName, value, targetEnv) => {
  if (ts.isIdentifier(bindingName)) {
    targetEnv.set(bindingName.text, value);
    return true;
  }

  if (ts.isArrayBindingPattern(bindingName)) {
    if (!Array.isArray(value)) return false;
    for (let i = 0; i < bindingName.elements.length; i += 1) {
      const element = bindingName.elements[i];
      if (!ts.isBindingElement(element) || element.dotDotDotToken) return false;
      if (!bindPatternValues(ts, element.name, value[i], targetEnv)) {
        return false;
      }
    }
    return true;
  }

  if (ts.isObjectBindingPattern(bindingName)) {
    if (value === null || typeof value !== 'object') return false;
    for (const element of bindingName.elements) {
      if (element.dotDotDotToken) return false;
      const key = element.propertyName
        ? ts.isIdentifier(element.propertyName) ||
          ts.isStringLiteral(element.propertyName)
          ? element.propertyName.text
          : null
        : ts.isIdentifier(element.name)
          ? element.name.text
          : null;
      if (!key || !Object.hasOwn(value, key)) return false;
      if (!bindPatternValues(ts, element.name, value[key], targetEnv)) {
        return false;
      }
    }
    return true;
  }

  return false;
};

const collectBindingIdentifiers = (ts, bindingName, out) => {
  if (ts.isIdentifier(bindingName)) {
    out.push(bindingName.text);
    return;
  }
  if (
    ts.isArrayBindingPattern(bindingName) ||
    ts.isObjectBindingPattern(bindingName)
  ) {
    for (const element of bindingName.elements) {
      if (ts.isBindingElement(element)) {
        collectBindingIdentifiers(ts, element.name, out);
      }
    }
  }
};

const createScope = (parent) => ({
  constValues: new Map(parent ? parent.constValues : []),
  decls: new Map(),
  hooks: parent ? [...parent.hooks] : [],
  parent,
});

const registerDecl = (scope, name, node) => {
  const existing = scope.decls.get(name);
  if (existing) existing.push({ node, scope });
  else scope.decls.set(name, [{ node, scope }]);
};

const lookupDecl = (scope, name) => {
  let current = scope;
  while (current) {
    const found = current.decls.get(name);
    if (found) return found;
    current = current.parent;
  }
  return null;
};

const expandLoopEnvs = (ts, bindingName, iterableExpr, currentEnvs) => {
  if (!currentEnvs) return null;

  const nextEnvs = [];
  for (const env of currentEnvs) {
    const evaluated = evaluateStaticValue(ts, iterableExpr, env);
    if (!evaluated.ok || !Array.isArray(evaluated.value)) {
      return null;
    }
    for (const item of evaluated.value) {
      const childEnv = new Map(env);
      if (!bindPatternValues(ts, bindingName, item, childEnv)) {
        return null;
      }
      nextEnvs.push(childEnv);
      if (nextEnvs.length > MAX_TITLE_COMBINATIONS) {
        return null;
      }
    }
  }
  return nextEnvs;
};

const resolveTitleVariants = (ts, titleParts, loopEnvs) => {
  if (!loopEnvs) return null;

  const titles = [];
  for (const env of loopEnvs) {
    const segments = [];
    for (const part of titleParts) {
      if (!part) continue;
      const evaluated = evaluateStaticValue(ts, part, env);
      if (!evaluated.ok || typeof evaluated.value !== 'string') {
        return null;
      }
      if (evaluated.value.length > 0) {
        segments.push(evaluated.value);
      }
    }
    titles.push(segments.join(' '));
  }

  return titles;
};

const collectSpecTests = (ts, sourceFile) => {
  const tests = [];

  const lineOf = (pos) =>
    sourceFile.getLineAndCharacterOfPosition(pos).line + 1;

  const callLines = (call) => ({
    callLine: lineOf(call.expression.getEnd()),
    startLine: lineOf(call.getStart(sourceFile)),
  });

  const populateScopeDeclarations = (statements, scope) => {
    for (const stmt of statements) {
      if (ts.isFunctionDeclaration(stmt) && stmt.name) {
        registerDecl(scope, stmt.name.text, stmt);
        continue;
      }

      if (ts.isVariableStatement(stmt)) {
        const isConst = Boolean(
          stmt.declarationList.flags & ts.NodeFlags.Const
        );
        for (const decl of stmt.declarationList.declarations) {
          const names = [];
          collectBindingIdentifiers(ts, decl.name, names);
          for (const name of names) {
            registerDecl(scope, name, decl);
          }
          if (isConst && decl.initializer) {
            const evaluated = evaluateStaticValue(
              ts,
              decl.initializer,
              scope.constValues
            );
            if (evaluated.ok) {
              bindPatternValues(
                ts,
                decl.name,
                evaluated.value,
                scope.constValues
              );
            }
          }
        }
        continue;
      }

      if (
        ts.isExpressionStatement(stmt) &&
        ts.isCallExpression(stmt.expression)
      ) {
        const info = classifyPlaywrightCall(ts, stmt.expression);
        if (info?.kind === 'hook') {
          scope.hooks.push({ node: stmt.expression, scope });
        }
      }
    }
  };

  const visitStatementList = (
    statements,
    scope,
    describeLines,
    titleParts,
    loopExprs,
    loopEnvs
  ) => {
    populateScopeDeclarations(statements, scope);

    const scopedEnvs = loopEnvs
      ? loopEnvs.map((env) => {
          const merged = new Map(scope.constValues);
          for (const [k, v] of env) merged.set(k, v);
          return merged;
        })
      : null;

    for (const stmt of statements) {
      visitStatement(
        stmt,
        scope,
        describeLines,
        titleParts,
        loopExprs,
        scopedEnvs
      );
    }
  };

  const visitCallbackBody = (
    body,
    scope,
    describeLines,
    titleParts,
    loopExprs,
    loopEnvs
  ) => {
    const childScope = createScope(scope);
    if (ts.isBlock(body)) {
      visitStatementList(
        body.statements,
        childScope,
        describeLines,
        titleParts,
        loopExprs,
        loopEnvs
      );
      return;
    }
    const bodyExpr = unwrapExpression(ts, body);
    if (bodyExpr && ts.isCallExpression(bodyExpr)) {
      visitCallExpression(
        bodyExpr,
        childScope,
        describeLines,
        titleParts,
        loopExprs,
        loopEnvs
      );
    }
  };

  const visitCallExpression = (
    expr,
    scope,
    describeLines,
    titleParts,
    loopExprs,
    loopEnvs
  ) => {
    if (
      ts.isPropertyAccessExpression(expr.expression) &&
      expr.expression.name.text === 'forEach' &&
      expr.arguments.length >= 1 &&
      isFunctionLike(ts, expr.arguments[0])
    ) {
      const cb = unwrapExpression(ts, expr.arguments[0]);
      const iterableExpr = expr.expression.expression;
      const firstParam = cb.parameters[0];
      const nextEnvs = firstParam
        ? expandLoopEnvs(ts, firstParam.name, iterableExpr, loopEnvs)
        : null;
      visitCallbackBody(
        cb.body,
        scope,
        describeLines,
        titleParts,
        [...loopExprs, { node: iterableExpr, scope }],
        nextEnvs
      );
      return;
    }

    const info = classifyPlaywrightCall(ts, expr);
    if (!info) return;

    if (info.kind === 'describe') {
      visitCallbackBody(
        info.callback.body,
        scope,
        [...describeLines, callLines(expr)],
        info.titleArg ? [...titleParts, info.titleArg] : titleParts,
        loopExprs,
        loopEnvs
      );
      return;
    }

    if (info.kind === 'test') {
      const nextTitleParts = info.titleArg
        ? [...titleParts, info.titleArg]
        : titleParts;
      tests.push({
        describeLines,
        hooks: [...scope.hooks],
        lines: callLines(expr),
        loopExprs,
        node: expr,
        scope,
        titles: resolveTitleVariants(ts, nextTitleParts, loopEnvs),
      });
    }
  };

  const visitStatement = (
    stmt,
    scope,
    describeLines,
    titleParts,
    loopExprs,
    loopEnvs
  ) => {
    if (
      ts.isFunctionDeclaration(stmt) &&
      stmt.name?.text === 'register' &&
      stmt.body
    ) {
      visitStatement(
        stmt.body,
        scope,
        describeLines,
        titleParts,
        loopExprs,
        loopEnvs
      );
      return;
    }

    if (ts.isBlock(stmt)) {
      const childScope = createScope(scope);
      visitStatementList(
        stmt.statements,
        childScope,
        describeLines,
        titleParts,
        loopExprs,
        loopEnvs
      );
      return;
    }

    if (ts.isForOfStatement(stmt)) {
      let nextEnvs = null;
      if (
        ts.isVariableDeclarationList(stmt.initializer) &&
        stmt.initializer.declarations.length === 1
      ) {
        nextEnvs = expandLoopEnvs(
          ts,
          stmt.initializer.declarations[0].name,
          stmt.expression,
          loopEnvs
        );
      }
      visitStatement(
        stmt.statement,
        scope,
        describeLines,
        titleParts,
        [...loopExprs, { node: stmt.expression, scope }],
        nextEnvs
      );
      return;
    }

    if (ts.isForInStatement(stmt)) {
      visitStatement(
        stmt.statement,
        scope,
        describeLines,
        titleParts,
        [...loopExprs, { node: stmt.expression, scope }],
        null
      );
      return;
    }

    if (ts.isForStatement(stmt)) {
      const extraExprs = [];
      if (stmt.initializer) extraExprs.push({ node: stmt.initializer, scope });
      if (stmt.condition) extraExprs.push({ node: stmt.condition, scope });
      visitStatement(
        stmt.statement,
        scope,
        describeLines,
        titleParts,
        [...loopExprs, ...extraExprs],
        null
      );
      return;
    }

    if (ts.isIfStatement(stmt)) {
      visitStatement(
        stmt.thenStatement,
        scope,
        describeLines,
        titleParts,
        loopExprs,
        loopEnvs
      );
      if (stmt.elseStatement) {
        visitStatement(
          stmt.elseStatement,
          scope,
          describeLines,
          titleParts,
          loopExprs,
          loopEnvs
        );
      }
      return;
    }

    if (!ts.isExpressionStatement(stmt)) return;

    const expr = unwrapExpression(ts, stmt.expression);
    if (!expr || !ts.isCallExpression(expr)) return;

    visitCallExpression(
      expr,
      scope,
      describeLines,
      titleParts,
      loopExprs,
      loopEnvs
    );
  };

  const rootScope = createScope(null);
  visitStatementList(sourceFile.statements, rootScope, [], [], [], [new Map()]);
  return tests;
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

const extractRoutesFromSlices = (slices, routes, families) => {
  for (const slice of slices) {
    for (const match of slice.matchAll(SPEC_ROUTE_PATTERN)) {
      routes.add(match[1]);
      families.add(routeFamily(match[1]));
    }
    for (const match of slice.matchAll(ROOT_APP_ROUTE_PATTERN)) {
      routes.add(match[1]);
      families.add(routeFamily(match[1]));
    }
    if (/getPlateCreatePreviewPath\s*\(/u.test(slice)) {
      routes.add('/create-preview');
      families.add(routeFamily('/create-preview'));
    }
  }
  for (const slice of slices) {
    for (const family of WARMUP_FAMILIES) {
      if (family.pattern.test(slice) && !families.has(family.family)) {
        routes.add(family.canonical);
        families.add(family.family);
      }
    }
  }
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

const LOCAL_IMPORT_PATTERN =
  /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"](\.[^'"]+)['"]/gu;

const resolveLocalImportFile = (fromFile, specifier) => {
  const base = path.resolve(path.dirname(fromFile), specifier);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.mts`,
    `${base}.js`,
    `${base}.mjs`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx'),
  ];
  return candidates.find(
    (candidate) => existsSync(candidate) && statSync(candidate).isFile()
  );
};

const collectSpecWithLocalHelperSources = (entryFile) => {
  const visited = new Set();
  const sources = [];
  const queue = [entryFile];

  while (queue.length > 0) {
    const file = queue.pop();
    if (visited.has(file)) continue;
    visited.add(file);
    const source = readFileSync(file, 'utf-8');
    sources.push(source);
    for (const match of source.matchAll(LOCAL_IMPORT_PATTERN)) {
      const resolved = resolveLocalImportFile(file, match[1]);
      if (resolved) queue.push(realpathSync(resolved));
    }
  }

  return sources;
};

const pickStageLeader = (family, routes) => {
  if (family === '/docs' && routes.length >= 3 && routes.includes('/docs')) {
    return '/docs';
  }
  if (
    family === '/cn/docs' &&
    routes.length >= 3 &&
    routes.includes('/cn/docs')
  ) {
    return '/cn/docs';
  }
  return routes[0];
};

export const resolveWavePlan = (appRoot, args) => {
  const sharedArgs = [];
  const specEntries = [];
  let afterDoubleDash = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (typeof arg !== 'string') continue;

    if (!afterDoubleDash && arg === '--') {
      afterDoubleDash = true;
      continue;
    }

    if (!afterDoubleDash && arg.startsWith('-')) {
      const flagName = arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg;
      if (WAVE_DISABLE_FLAGS.has(flagName)) return null;
      sharedArgs.push(arg);
      if (!arg.includes('=') && VALUE_FLAGS.has(arg) && i + 1 < args.length) {
        sharedArgs.push(args[i + 1]);
        i += 1;
      }
      continue;
    }

    if (/:\d+(?::\d+)?$/u.test(arg)) return null;
    if (!isBrowserTestTarget(arg)) return null;

    const resolvedFile = [
      path.resolve(appRoot, arg),
      path.resolve(appRoot, 'tests/browser', arg),
      path.resolve(process.cwd(), arg),
    ].find((resolved) => existsSync(resolved) && statSync(resolved).isFile());
    if (!resolvedFile) return null;

    const filePath = realpathSync(resolvedFile);
    const routes = new Set();
    const families = new Set();
    extractRoutesFromSlices(
      collectSpecWithLocalHelperSources(filePath),
      routes,
      families
    );

    const staticFamilies = new Set();
    for (const route of routes) {
      const spFamily = staticParamsFamily(route);
      if (spFamily) staticFamilies.add(spFamily);
    }

    specEntries.push({
      arg,
      routes: [...routes],
      staticFamilies,
    });
  }

  if (specEntries.length < 2) return null;

  const stageFamilies = [];
  for (const entry of specEntries) {
    for (const route of entry.routes) {
      const family = staticParamsFamily(route);
      if (family && !stageFamilies.includes(family)) {
        stageFamilies.push(family);
      }
    }
  }
  if (stageFamilies.length === 0) return null;

  // Partition specs into waves by the highest prewarm stage index they depend on.
  // Stage 0 warms the shared module graph and all Wave 0 routes first so no
  // Playwright worker hits a cold Turbopack compile; Wave 1+ routes warm in
  // background while Wave 0 runs.
  const waveBuckets = new Map();
  const routesByWave = new Map();
  for (const entry of specEntries) {
    let requiredStage = 0;
    for (const family of entry.staticFamilies) {
      const idx = stageFamilies.indexOf(family);
      if (idx > requiredStage) requiredStage = idx;
    }
    const list = waveBuckets.get(requiredStage) ?? [];
    list.push(entry.arg);
    waveBuckets.set(requiredStage, list);

    const waveRoutes = routesByWave.get(requiredStage) ?? [];
    for (const route of entry.routes) {
      if (!waveRoutes.includes(route)) {
        waveRoutes.push(route);
      }
    }
    routesByWave.set(requiredStage, waveRoutes);
  }

  const stages = stageFamilies.map((family, index) => {
    const waveRoutes = routesByWave.get(index) ?? [];
    const familyRoutes = waveRoutes.filter(
      (route) => staticParamsFamily(route) === family
    );
    const fallbackRoutes =
      familyRoutes.length > 0
        ? familyRoutes
        : specEntries.flatMap((entry) =>
            entry.routes.filter((route) => staticParamsFamily(route) === family)
          );
    const leader = pickStageLeader(family, fallbackRoutes);
    const followups = waveRoutes.filter((route) => route !== leader);
    return { family, followups, leader };
  });
  if (stages.some((stage) => !stage.leader)) return null;

  const waves = [...waveBuckets.entries()]
    .sort(([a], [b]) => a - b)
    .map(([requiredStage, specs]) => ({
      requiredStage,
      specs,
    }));

  if (waves.length < 2) return null;

  return { sharedArgs, stages, waves };
};

export const shouldUseSharedServerWavePlan = (
  wavePlan,
  alreadyWarmed = new Set()
) => {
  if (!wavePlan || wavePlan.stages.length < 2 || wavePlan.waves.length < 2) {
    return false;
  }
  const warmedFamilies = new Set();
  for (const route of alreadyWarmed) {
    const family = staticParamsFamily(route);
    if (family) warmedFamilies.add(family);
  }
  return wavePlan.stages
    .slice(1)
    .some((stage) => !warmedFamilies.has(stage.family));
};

export const buildSharedBrowserPrewarmSpecs = (
  projects,
  {
    env = process.env,
    platform = process.platform,
    tmpdirPath = os.tmpdir(),
  } = {}
) => {
  const specs = [];
  const tourLiveDisabled =
    Number(env.TOUR_STUDIO_CDP_PORT ?? 0) > 0 ||
    Number(env.TOUR_STUDIO_SLOW_MO ?? 0) > 0;

  if (projects.includes('chromium') && !tourLiveDisabled) {
    const chromiumExecutablePath = env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
    const chromiumArgs = [
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      ...(platform === 'darwin' ? ['--disable-best-effort-tasks'] : []),
    ];
    const shardCount = resolveSharedBrowserShardCount('chromium', {
      env,
      platform,
    });
    const scopes =
      shardCount > 1
        ? Array.from({ length: shardCount }, (_, index) => `www-s${index}`)
        : ['www'];
    for (const scope of scopes) {
      specs.push({
        browserName: 'chromium',
        launchOptions: {
          ...(chromiumExecutablePath
            ? { executablePath: chromiumExecutablePath }
            : {}),
          args: chromiumArgs,
          ignoreDefaultArgs: ['--hide-scrollbars'],
        },
        options: { scope },
      });
    }
  }

  if (projects.includes('firefox')) {
    const shardCount = resolveSharedBrowserShardCount('firefox', {
      env,
      platform,
    });
    const scopes =
      shardCount > 1
        ? Array.from({ length: shardCount }, (_, index) => `www-s${index}`)
        : ['www'];
    for (const scope of scopes) {
      specs.push({
        browserName: 'firefox',
        launchOptions: {
          env: {
            ...env,
            MOZ_APP_DATA: path.join(tmpdirPath, 'playwright-firefox-app-data'),
          },
        },
        options: { scope },
      });
    }
  }

  return specs;
};
