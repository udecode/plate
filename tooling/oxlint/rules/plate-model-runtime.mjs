import { memberName } from './shared.mjs';

const readValue = (node) => {
  if (
    node?.type === 'ChainExpression' ||
    node?.type === 'TSNonNullExpression'
  ) {
    return readValue(node.expression);
  }
  if (node?.type === 'LogicalExpression' && node.operator !== '&&') {
    return readValue(node.left);
  }
  return node;
};

const DOM_RESOLVERS = new Set(['resolvePoint', 'resolveRange']);

const RANGE_ENDPOINTS = new Set(['anchor', 'focus']);

const EQUALS_HELPERS = new Set(['pointEquals', 'rangeEquals']);

const FUNCTION_SCOPES = new Set([
  'ArrowFunctionExpression',
  'FunctionDeclaration',
  'FunctionExpression',
  'Program',
]);

const enclosingScope = (node) => {
  let scope = node.parent;
  while (scope && !FUNCTION_SCOPES.has(scope.type)) scope = scope.parent;
  return scope;
};

const resolvesFromDOM = (node) => {
  if (
    node?.type === 'ChainExpression' ||
    node?.type === 'TSNonNullExpression' ||
    node?.type === 'TSAsExpression' ||
    node?.type === 'AwaitExpression'
  ) {
    return resolvesFromDOM(node.expression ?? node.argument);
  }
  if (node?.type === 'ConditionalExpression') {
    return resolvesFromDOM(node.consequent) || resolvesFromDOM(node.alternate);
  }
  if (node?.type === 'LogicalExpression') {
    return resolvesFromDOM(node.left) || resolvesFromDOM(node.right);
  }
  return (
    node?.type === 'CallExpression' &&
    DOM_RESOLVERS.has(memberName(node.callee))
  );
};

export const noResolvedPointEquals = {
  create(context) {
    const resolvedNames = new Map();
    const markResolved = (identifier) => {
      const scope = enclosingScope(identifier);
      if (!resolvedNames.has(scope)) resolvedNames.set(scope, new Set());
      resolvedNames.get(scope).add(identifier.name);
    };
    const boundFromDOM = (identifier) => {
      for (let scope = enclosingScope(identifier); scope;) {
        if (resolvedNames.get(scope)?.has(identifier.name)) return true;
        scope = enclosingScope(scope);
      }
      return false;
    };
    const fromDOM = (node) => {
      const value = readValue(node);
      if (resolvesFromDOM(value)) return true;
      if (RANGE_ENDPOINTS.has(memberName(value))) return fromDOM(value.object);
      return value?.type === 'Identifier' && boundFromDOM(value);
    };

    return {
      AssignmentExpression({ left, right }) {
        if (left.type === 'Identifier' && resolvesFromDOM(right)) {
          markResolved(left);
        }
      },
      CallExpression(node) {
        const { callee } = node;
        const helperName =
          callee.type === 'Identifier' ? callee.name : memberName(callee);
        if (!EQUALS_HELPERS.has(helperName)) {
          return;
        }
        const [left, right] = node.arguments;
        if (fromDOM(left) !== fromDOM(right)) {
          context.report({
            data: { helper: helperName },
            messageId: 'implicitRoot',
            node,
          });
        }
      },
      VariableDeclarator({ id, init }) {
        if (id.type === 'Identifier' && resolvesFromDOM(init)) {
          markResolved(id);
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'A point or range resolved from the DOM is compared with a stored one in the view root, not as written.',
    },
    messages: {
      implicitRoot:
        "`{{helper}}` compares a point or range resolved from the DOM with one that was not (baselined in this file: {{baselined}}). A resolved point leaves the view's own root implicit, while a child root's stored selection names it, so the two never match there. Compare points with `samePliteRootPoint(point, other, viewRoot)` from packages/plitejs/src/react/view-boundary-graph.ts, and a range by its anchor and focus.",
    },
    type: 'problem',
  },
};

const STRUCTURAL_MARK_KINDS = new Set(['join', 'split', 'unwrap', 'wrap']);

export const noStructuralMarkCopy = {
  create(context) {
    const typeLiterals = new Set();

    return {
      Literal(node) {
        if (
          typeof node.value === 'string' &&
          STRUCTURAL_MARK_KINDS.has(node.value) &&
          !typeLiterals.has(node)
        ) {
          context.report({
            data: { kind: node.value },
            messageId: 'copy',
            node,
          });
        }
      },
      TemplateLiteral(node) {
        const kind = node.quasis[0].value.cooked;
        if (
          node.expressions.length === 0 &&
          STRUCTURAL_MARK_KINDS.has(kind) &&
          !typeLiterals.has(node)
        ) {
          context.report({ data: { kind }, messageId: 'copy', node });
        }
      },
      TSLiteralType(node) {
        typeLiterals.add(node.literal);
      },
    };
  },
  meta: {
    docs: {
      description:
        'Authored review tree code asks the resolver what a structural mark does instead of re-deriving it.',
    },
    messages: {
      copy: "This reads a pending '{{kind}}' mark (baselined in this file: {{baselined}}), which copies the resolver's structural rules. `resolveAuthoredChildren` and `survivalUnder` in packages/platejs/src/authored/tree/resolve.ts own them. Call or extend that owner instead of re-deriving them here.",
    },
    type: 'problem',
  },
};
