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

export const unwrapExpression = (ts, expr) => {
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

export const isFunctionLike = (ts, node) => {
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

export const classifyPlaywrightCall = (ts, call) => {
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

export const evaluateStaticValue = (ts, rawExpr, env) => {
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

export const bindPatternValues = (ts, bindingName, value, targetEnv) => {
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

export const collectBindingIdentifiers = (ts, bindingName, out) => {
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

export const createScope = (parent) => ({
  constValues: new Map(parent ? parent.constValues : []),
  decls: new Map(),
  hooks: parent ? [...parent.hooks] : [],
  parent,
});

export const registerDecl = (scope, name, node) => {
  const existing = scope.decls.get(name);
  if (existing) existing.push({ node, scope });
  else scope.decls.set(name, [{ node, scope }]);
};

export const lookupDecl = (scope, name) => {
  let current = scope;
  while (current) {
    const found = current.decls.get(name);
    if (found) return found;
    current = current.parent;
  }
  return null;
};

export const expandLoopEnvs = (ts, bindingName, iterableExpr, currentEnvs) => {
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

export const resolveTitleVariants = (ts, titleParts, loopEnvs) => {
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
