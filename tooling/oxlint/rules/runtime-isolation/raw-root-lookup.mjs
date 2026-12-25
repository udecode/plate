const ROOT_MAP_IDENTIFIER = /^(?:roots|[a-z][A-Za-z0-9]*Roots)$/u;

const NUMERIC_INDEX_IDENTIFIERS = new Set(['at', 'i', 'idx', 'index']);

const ARITHMETIC_OPERATORS = new Set([
  '+',
  '-',
  '*',
  '/',
  '%',
  '<<',
  '>>',
  '>>>',
]);

const unwrapRootExpr = (node) => {
  let current = node;
  while (
    current &&
    (current.type === 'ChainExpression' ||
      current.type === 'ParenthesizedExpression' ||
      current.type === 'TSAsExpression' ||
      current.type === 'TSNonNullExpression' ||
      current.type === 'TSSatisfiesExpression' ||
      current.type === 'TSTypeAssertion')
  ) {
    current = current.expression;
  }
  return current;
};

const rootExprKey = (sourceCode, node) =>
  sourceCode.getText(unwrapRootExpr(node)).replaceAll(/\s+/gu, '');

const isRootMapExpression = (node) => {
  const target = unwrapRootExpr(node);
  if (!target) return false;
  if (target.type === 'Identifier') {
    return ROOT_MAP_IDENTIFIER.test(target.name);
  }
  return (
    target.type === 'MemberExpression' &&
    !target.computed &&
    target.property.type === 'Identifier' &&
    target.property.name === 'roots'
  );
};

const isNumericRootIndex = (node) => {
  const index = unwrapRootExpr(node);
  if (!index) return false;
  if (index.type === 'Literal' && typeof index.value === 'number') return true;
  if (
    index.type === 'Identifier' &&
    NUMERIC_INDEX_IDENTIFIERS.has(index.name)
  ) {
    return true;
  }
  if (
    index.type === 'BinaryExpression' &&
    ARITHMETIC_OPERATORS.has(index.operator)
  ) {
    return true;
  }
  return (
    index.type === 'MemberExpression' &&
    index.computed &&
    isNumericRootIndex(index.property)
  );
};

const isPureRootWriteTarget = (node) => {
  const top = node.parent?.type === 'ChainExpression' ? node.parent : node;
  const { parent } = top;
  return (
    (parent?.type === 'AssignmentExpression' &&
      parent.operator === '=' &&
      parent.left === top) ||
    (parent?.type === 'UnaryExpression' &&
      parent.operator === 'delete' &&
      parent.argument === top)
  );
};

const isHasOwnCall = (sourceCode, node, objText, propText) => {
  const call = unwrapRootExpr(node);
  if (call?.type !== 'CallExpression' || call.arguments.length < 2) {
    return false;
  }
  const callee = unwrapRootExpr(call.callee);
  const isObjectHasOwn =
    callee?.type === 'MemberExpression' &&
    !callee.computed &&
    callee.object.type === 'Identifier' &&
    callee.object.name === 'Object' &&
    callee.property.type === 'Identifier' &&
    callee.property.name === 'hasOwn';
  if (!isObjectHasOwn) return false;
  return (
    rootExprKey(sourceCode, call.arguments[0]) === objText &&
    rootExprKey(sourceCode, call.arguments[1]) === propText
  );
};

const matchesHasOwnCondition = (
  sourceCode,
  test,
  objText,
  propText,
  negated
) => {
  const expr = unwrapRootExpr(test);
  if (!expr) return false;
  if (negated) {
    if (expr.type === 'UnaryExpression' && expr.operator === '!') {
      return matchesHasOwnCondition(
        sourceCode,
        expr.argument,
        objText,
        propText,
        false
      );
    }
    if (expr.type === 'LogicalExpression' && expr.operator === '||') {
      return (
        matchesHasOwnCondition(
          sourceCode,
          expr.left,
          objText,
          propText,
          true
        ) ||
        matchesHasOwnCondition(sourceCode, expr.right, objText, propText, true)
      );
    }
    return false;
  }
  if (isHasOwnCall(sourceCode, expr, objText, propText)) return true;
  if (expr.type === 'LogicalExpression' && expr.operator === '&&') {
    return (
      matchesHasOwnCondition(sourceCode, expr.left, objText, propText, false) ||
      matchesHasOwnCondition(sourceCode, expr.right, objText, propText, false)
    );
  }
  return false;
};

const statementAlwaysExits = (stmt) => {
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
    return statementAlwaysExits(stmt.body.at(-1));
  }
  return false;
};

const isGuardedByHasOwn = (sourceCode, node, objText, propText) => {
  let current = node;
  let { parent } = current;
  while (parent) {
    if (parent.type === 'ConditionalExpression') {
      if (
        parent.consequent === current &&
        matchesHasOwnCondition(
          sourceCode,
          parent.test,
          objText,
          propText,
          false
        )
      ) {
        return true;
      }
      if (
        parent.alternate === current &&
        matchesHasOwnCondition(sourceCode, parent.test, objText, propText, true)
      ) {
        return true;
      }
    } else if (parent.type === 'LogicalExpression') {
      if (
        parent.operator === '&&' &&
        parent.right === current &&
        matchesHasOwnCondition(
          sourceCode,
          parent.left,
          objText,
          propText,
          false
        )
      ) {
        return true;
      }
      if (
        parent.operator === '||' &&
        parent.right === current &&
        matchesHasOwnCondition(sourceCode, parent.left, objText, propText, true)
      ) {
        return true;
      }
    } else if (parent.type === 'IfStatement') {
      if (
        parent.consequent === current &&
        matchesHasOwnCondition(
          sourceCode,
          parent.test,
          objText,
          propText,
          false
        )
      ) {
        return true;
      }
      if (
        parent.alternate === current &&
        matchesHasOwnCondition(sourceCode, parent.test, objText, propText, true)
      ) {
        return true;
      }
    } else if (parent.type === 'BlockStatement' || parent.type === 'Program') {
      const idx = parent.body.indexOf(current);
      for (let i = idx - 1; i >= 0; i -= 1) {
        const prev = parent.body[i];
        if (
          prev.type === 'IfStatement' &&
          !prev.alternate &&
          statementAlwaysExits(prev.consequent) &&
          matchesHasOwnCondition(sourceCode, prev.test, objText, propText, true)
        ) {
          return true;
        }
      }
    } else if (
      parent.type === 'FunctionDeclaration' ||
      parent.type === 'FunctionExpression' ||
      parent.type === 'ArrowFunctionExpression'
    ) {
      break;
    }
    current = parent;
    ({ parent } = current);
  }
  return false;
};

export const noRawRootLookup = {
  create(context) {
    const { sourceCode } = context;
    const lazyScopes = [new Set()];
    const enterScope = () => lazyScopes.push(new Set());
    const exitScope = () => lazyScopes.pop();

    return {
      ArrowFunctionExpression: enterScope,
      'ArrowFunctionExpression:exit': exitScope,
      BinaryExpression(node) {
        if (node.operator !== 'in') return;
        const obj = unwrapRootExpr(node.right);
        if (!isRootMapExpression(obj)) return;
        context.report({ messageId: 'rawLookup', node });
      },
      CallExpression(node) {
        const callee = unwrapRootExpr(node.callee);
        if (
          callee?.type === 'Identifier' &&
          callee.name === 'lazyRootOf' &&
          node.arguments.length >= 2
        ) {
          const scope = lazyScopes.at(-1);
          scope?.add(
            `${rootExprKey(sourceCode, node.arguments[0])}\0${rootExprKey(sourceCode, node.arguments[1])}`
          );
        }
      },
      FunctionDeclaration: enterScope,
      'FunctionDeclaration:exit': exitScope,
      FunctionExpression: enterScope,
      'FunctionExpression:exit': exitScope,
      MemberExpression(node) {
        if (!node.computed) return;
        if (isPureRootWriteTarget(node)) return;
        if (isNumericRootIndex(node.property)) return;
        const obj = unwrapRootExpr(node.object);
        const objText = rootExprKey(sourceCode, obj);
        const propText = rootExprKey(sourceCode, node.property);
        const isLazyRoot = lazyScopes.some((scope) =>
          scope.has(`${objText}\0${propText}`)
        );
        if (!isRootMapExpression(obj) && !isLazyRoot) return;
        if (isGuardedByHasOwn(sourceCode, node, objText, propText)) return;
        context.report({ messageId: 'rawLookup', node });
      },
    };
  },
  meta: {
    docs: {
      description:
        'Named document root maps keep plain-object prototypes, so reads must use readNamedRootChildren, readDocumentRootChildren, or an Object.hasOwn guard.',
    },
    messages: {
      rawLookup:
        'Raw root-map lookup reads Object.prototype for keys such as "toString" or "constructor". Use readNamedRootChildren / readDocumentRootChildren or guard the lookup with Object.hasOwn.',
    },
    type: 'problem',
  },
};
