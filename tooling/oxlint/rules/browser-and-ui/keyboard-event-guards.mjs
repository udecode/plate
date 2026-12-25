import { stripTsWrappers, memberName } from '../shared.mjs';

const matchesTargetExpr = (rawExpr, target) => {
  const expr = stripTsWrappers(rawExpr);
  if (!expr) return false;
  if (target.kind === 'member') {
    if (expr.type !== 'MemberExpression') return false;
    if (memberName(expr) !== target.prop) return false;
    const obj = stripTsWrappers(expr.object);
    return (
      target.objectName !== null &&
      obj?.type === 'Identifier' &&
      obj.name === target.objectName
    );
  }
  if (expr.type === 'Identifier' && expr.name === target.name) return true;
  if (
    target.sourceObjectName !== null &&
    expr.type === 'MemberExpression' &&
    memberName(expr) === target.prop
  ) {
    const obj = stripTsWrappers(expr.object);
    return obj?.type === 'Identifier' && obj.name === target.sourceObjectName;
  }
  return false;
};

const isTypeofTarget = (rawExpr, target) => {
  const expr = stripTsWrappers(rawExpr);
  return (
    expr?.type === 'UnaryExpression' &&
    expr.operator === 'typeof' &&
    matchesTargetExpr(expr.argument, target)
  );
};

const isStringLiteral = (rawExpr, value) => {
  const expr = stripTsWrappers(rawExpr);
  return (
    expr?.type === 'Literal' &&
    typeof expr.value === 'string' &&
    (value === undefined || expr.value === value)
  );
};

const isPositiveStringGuard = (rawExpr, target) => {
  const expr = stripTsWrappers(rawExpr);
  if (!expr) return false;
  if (matchesTargetExpr(expr, target)) return true;
  if (expr.type === 'UnaryExpression' && expr.operator === '!') {
    return isNegativeStringGuard(expr.argument, target);
  }
  if (expr.type === 'LogicalExpression' && expr.operator === '&&') {
    return (
      isPositiveStringGuard(expr.left, target) ||
      isPositiveStringGuard(expr.right, target)
    );
  }
  if (expr.type === 'CallExpression') {
    const callee = stripTsWrappers(expr.callee);
    if (
      callee?.type === 'Identifier' &&
      (callee.name === 'Boolean' || callee.name === 'isString') &&
      expr.arguments.length === 1 &&
      matchesTargetExpr(expr.arguments[0], target)
    ) {
      return true;
    }
  }
  if (
    expr.type === 'BinaryExpression' &&
    (expr.operator === '===' || expr.operator === '==')
  ) {
    if (
      (isTypeofTarget(expr.left, target) &&
        isStringLiteral(expr.right, 'string')) ||
      (isTypeofTarget(expr.right, target) &&
        isStringLiteral(expr.left, 'string'))
    ) {
      return true;
    }
    if (
      (matchesTargetExpr(expr.left, target) && isStringLiteral(expr.right)) ||
      (matchesTargetExpr(expr.right, target) && isStringLiteral(expr.left))
    ) {
      return true;
    }
  }
  return false;
};

const isNegativeStringGuard = (rawExpr, target) => {
  const expr = stripTsWrappers(rawExpr);
  if (!expr) return false;
  if (expr.type === 'UnaryExpression' && expr.operator === '!') {
    return isPositiveStringGuard(expr.argument, target);
  }
  if (expr.type === 'LogicalExpression' && expr.operator === '||') {
    return (
      isNegativeStringGuard(expr.left, target) ||
      isNegativeStringGuard(expr.right, target)
    );
  }
  if (expr.type === 'BinaryExpression') {
    if (
      (expr.operator === '!==' || expr.operator === '!=') &&
      ((isTypeofTarget(expr.left, target) &&
        isStringLiteral(expr.right, 'string')) ||
        (isTypeofTarget(expr.right, target) &&
          isStringLiteral(expr.left, 'string')))
    ) {
      return true;
    }
    if (
      (expr.operator === '==' &&
        ((matchesTargetExpr(expr.left, target) &&
          stripTsWrappers(expr.right)?.type === 'Literal' &&
          stripTsWrappers(expr.right)?.value === null) ||
          (matchesTargetExpr(expr.right, target) &&
            stripTsWrappers(expr.left)?.type === 'Literal' &&
            stripTsWrappers(expr.left)?.value === null))) ||
      (expr.operator === '===' &&
        ((matchesTargetExpr(expr.left, target) &&
          stripTsWrappers(expr.right)?.type === 'Identifier' &&
          stripTsWrappers(expr.right)?.name === 'undefined') ||
          (matchesTargetExpr(expr.right, target) &&
            stripTsWrappers(expr.left)?.type === 'Identifier' &&
            stripTsWrappers(expr.left)?.name === 'undefined')))
    ) {
      return true;
    }
  }
  return false;
};

const statementAlwaysTerminates = (stmt) => {
  if (!stmt) return false;
  if (
    stmt.type === 'ReturnStatement' ||
    stmt.type === 'ThrowStatement' ||
    stmt.type === 'ContinueStatement' ||
    stmt.type === 'BreakStatement'
  ) {
    return true;
  }
  if (stmt.type === 'BlockStatement' && stmt.body.length > 0) {
    return statementAlwaysTerminates(stmt.body.at(-1));
  }
  return false;
};

export const isTargetGuarded = (node, target, fn) => {
  if (node.optional) return true;
  let child = node;
  let cur = node.parent;
  while (cur) {
    if (cur.type === 'LogicalExpression' && cur.right === child) {
      if (cur.operator === '&&' && isPositiveStringGuard(cur.left, target)) {
        return true;
      }
      if (cur.operator === '||' && isNegativeStringGuard(cur.left, target)) {
        return true;
      }
    }
    if (cur.type === 'ConditionalExpression') {
      if (cur.consequent === child && isPositiveStringGuard(cur.test, target)) {
        return true;
      }
      if (cur.alternate === child && isNegativeStringGuard(cur.test, target)) {
        return true;
      }
    }
    if (cur.type === 'IfStatement') {
      if (cur.consequent === child && isPositiveStringGuard(cur.test, target)) {
        return true;
      }
      if (cur.alternate === child && isNegativeStringGuard(cur.test, target)) {
        return true;
      }
    }
    if (cur.type === 'BlockStatement' || cur.type === 'SwitchCase') {
      const list = cur.type === 'BlockStatement' ? cur.body : cur.consequent;
      const idx = list.indexOf(child);
      for (let i = idx - 1; i >= 0; i -= 1) {
        const stmt = list[i];
        if (stmt?.type !== 'IfStatement') continue;
        if (
          isNegativeStringGuard(stmt.test, target) &&
          statementAlwaysTerminates(stmt.consequent)
        ) {
          return true;
        }
        if (
          isPositiveStringGuard(stmt.test, target) &&
          statementAlwaysTerminates(stmt.alternate)
        ) {
          return true;
        }
      }
    }
    if (cur === fn) break;
    child = cur;
    cur = cur.parent;
  }
  return false;
};
