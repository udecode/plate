import { createRequire } from 'node:module';

import {
  bindPatternValues,
  classifyPlaywrightCall,
  collectBindingIdentifiers,
  createScope,
  evaluateStaticValue,
  expandLoopEnvs,
  isFunctionLike,
  registerDecl,
  resolveTitleVariants,
  unwrapExpression,
} from './spec-eval.mjs';

const requireFromHere = createRequire(import.meta.url);
let cachedTs = null;

export const getTypeScript = () => {
  if (!cachedTs) {
    const loaded = requireFromHere('@typescript/typescript6');
    cachedTs = loaded?.default ?? loaded;
  }
  return cachedTs;
};

export const collectSpecTests = (ts, sourceFile) => {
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
