import {
  isFunctionValue,
  resolvedVariable,
  stripTsWrappers,
} from '../shared.mjs';

const RELATIONAL_OPS = new Set(['<', '<=', '>', '>=']);

const isPerformanceNowCall = (node) => {
  const expr = stripTsWrappers(node);
  if (expr?.type !== 'CallExpression') return false;
  const callee = stripTsWrappers(expr.callee);
  return (
    callee?.type === 'MemberExpression' &&
    !callee.computed &&
    callee.object.type === 'Identifier' &&
    callee.object.name === 'performance' &&
    callee.property.type === 'Identifier' &&
    callee.property.name === 'now'
  );
};

const containsPerformanceNow = (node) => {
  if (!node || typeof node !== 'object') return false;
  if (isPerformanceNowCall(node)) return true;
  for (const [key, value] of Object.entries(node)) {
    if (key === 'parent' || key === 'loc' || key === 'range') continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (containsPerformanceNow(item)) return true;
      }
    } else if (
      value &&
      typeof value.type === 'string' &&
      containsPerformanceNow(value)
    ) {
      return true;
    }
  }
  return false;
};

const isZeroLiteral = (node) => {
  const expr = stripTsWrappers(node);
  return expr?.type === 'Literal' && expr.value === 0;
};

const isNowExpr = (node, monotonicHelperNames, monotonicValueVars, context) => {
  const expr = stripTsWrappers(node);
  if (!expr) return false;
  if (isPerformanceNowCall(expr)) return true;
  if (
    expr.type === 'CallExpression' &&
    expr.callee.type === 'Identifier' &&
    monotonicHelperNames.has(expr.callee.name)
  ) {
    return true;
  }
  if (expr.type === 'Identifier') {
    const variable = resolvedVariable(context, expr);
    if (variable && monotonicValueVars.has(variable)) return true;
  }
  return false;
};

export const noZeroMonotonicTimestamp = {
  create(context) {
    const monotonicHelperNames = new Set();
    const monotonicValueVars = new Set();
    const zeroInitVars = new Map();
    const reported = new Set();

    const recordHelperIfMonotonic = (name, fnNode) => {
      if (
        name &&
        isFunctionValue(fnNode) &&
        containsPerformanceNow(fnNode.body)
      ) {
        monotonicHelperNames.add(name);
      }
    };

    const inspectSubtraction = (node) => {
      const expr = stripTsWrappers(node);
      if (expr?.type !== 'BinaryExpression' || expr.operator !== '-') return;
      if (
        !isNowExpr(expr.left, monotonicHelperNames, monotonicValueVars, context)
      ) {
        return;
      }
      const right = stripTsWrappers(expr.right);
      if (right?.type !== 'Identifier') return;
      const variable = resolvedVariable(context, right);
      if (!variable || reported.has(variable)) return;
      const declNode = zeroInitVars.get(variable);
      if (!declNode) return;
      reported.add(variable);
      context.report({
        data: { name: right.name },
        messageId: 'zeroMonotonicTimestamp',
        node: declNode,
      });
    };

    const pendingComparisons = [];

    return {
      BinaryExpression(node) {
        if (RELATIONAL_OPS.has(node.operator)) {
          pendingComparisons.push(node);
        }
      },
      FunctionDeclaration(node) {
        if (node.id?.type === 'Identifier') {
          recordHelperIfMonotonic(node.id.name, node);
        }
      },
      VariableDeclarator(node) {
        if (node.id.type !== 'Identifier' || !node.init) return;
        const parentKind = node.parent?.kind;
        if (isFunctionValue(node.init)) {
          recordHelperIfMonotonic(node.id.name, node.init);
          return;
        }
        const variable =
          context.sourceCode.getDeclaredVariables(node)[0] ??
          resolvedVariable(context, node.id);
        if (!variable) return;
        if (parentKind === 'let' && isZeroLiteral(node.init)) {
          zeroInitVars.set(variable, node);
          return;
        }
        if (
          isNowExpr(
            node.init,
            monotonicHelperNames,
            monotonicValueVars,
            context
          )
        ) {
          monotonicValueVars.add(variable);
        }
      },
      'Program:exit'() {
        if (zeroInitVars.size === 0) return;
        for (const comp of pendingComparisons) {
          inspectSubtraction(comp.left);
          inspectSubtraction(comp.right);
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'Disallow initializing monotonic performance.now() timestamp sentinels to 0 before elapsed-window comparisons.',
    },
    messages: {
      zeroMonotonicTimestamp:
        'Monotonic `performance.now()` timestamp sentinel `{{name}}` is initialized to `0`, so elapsed-window comparisons misfire during the first milliseconds after page or iframe load. Initialize `{{name}}` to `null` (or `Number.NEGATIVE_INFINITY`) instead.',
    },
    type: 'problem',
  },
};
