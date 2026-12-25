import { memberName, writtenValues } from './shared.mjs';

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
      copy: "This reads a pending '{{kind}}' mark (baselined in this file: {{baselined}}), which copies the resolver's structural rules. `resolveAuthoredChildren` and `survivalUnder` in packages/plitejs/src/authored/tree/resolve.ts own them. Call or extend that owner instead of re-deriving them here.",
    },
    type: 'problem',
  },
};

const PLITE_REACT_EDITOR_FACTORIES = new Set([
  'createReactEditor',
  'useCreateEditor',
]);

const HISTORY_NAMES = new Set(['history']);

const withoutTypeAssertion = (node) =>
  node?.type === 'TSAsExpression' || node?.type === 'TSSatisfiesExpression'
    ? withoutTypeAssertion(node.expression)
    : node;

const isReadOnlyAttribute = (attribute) =>
  attribute.type === 'JSXAttribute' &&
  attribute.name.name === 'readOnly' &&
  (!attribute.value ||
    (attribute.value.type === 'JSXExpressionContainer' &&
      attribute.value.expression.type === 'Literal' &&
      attribute.value.expression.value === true));

export const pliteExampleHistory = {
  create(context) {
    const factories = new Set();
    const reactNamespaces = new Set();
    const paginationNamespaces = new Set();
    const virtualizedNamespaces = new Set();
    const historyNamespaces = new Set();
    const editables = new Set();
    const created = [];
    let historyName;
    let editable = false;
    let readOnlyOnly = false;

    const isNamespaceMember = (callee, namespaces, names) =>
      callee.type === 'MemberExpression' &&
      !callee.computed &&
      callee.object.type === 'Identifier' &&
      namespaces.has(callee.object.name) &&
      names.has(callee.property.name);
    const isHistoryCall = (node) =>
      node?.type === 'CallExpression' &&
      ((node.callee.type === 'Identifier' &&
        node.callee.name === historyName) ||
        isNamespaceMember(node.callee, historyNamespaces, HISTORY_NAMES));
    const isHistory = (node) => {
      if (node?.type !== 'Identifier') return isHistoryCall(node);
      const values = writtenValues(context, node);

      return values.length === 1 && isHistoryCall(values[0]);
    };
    const installsHistory = (options) => {
      const object = withoutTypeAssertion(options);
      if (object?.type !== 'ObjectExpression') return false;
      const plugins = object.properties.find(
        (property) =>
          property.type === 'Property' &&
          !property.computed &&
          property.key.name === 'plugins'
      );
      const list = withoutTypeAssertion(plugins?.value);

      return list?.type === 'ArrayExpression' && list.elements.some(isHistory);
    };

    return {
      CallExpression(node) {
        const { callee } = node;
        if (
          node.arguments.length > 0 &&
          ((callee.type === 'Identifier' && factories.has(callee.name)) ||
            isNamespaceMember(
              callee,
              reactNamespaces,
              PLITE_REACT_EDITOR_FACTORIES
            ))
        ) {
          created.push(node);
        }
      },
      ImportDeclaration(node) {
        for (const specifier of node.specifiers) {
          if (specifier.type === 'ImportNamespaceSpecifier') {
            if (node.source.value === 'plitejs/react') {
              reactNamespaces.add(specifier.local.name);
            }
            if (node.source.value === 'plitejs/pagination/react') {
              paginationNamespaces.add(specifier.local.name);
            }
            if (node.source.value === 'plitejs/react/virtualized') {
              virtualizedNamespaces.add(specifier.local.name);
            }
            if (node.source.value === 'plitejs/history') {
              historyNamespaces.add(specifier.local.name);
            }
          }
          if (specifier.type !== 'ImportSpecifier') continue;
          const imported = specifier.imported.name;
          if (
            node.source.value === 'plitejs/history' &&
            imported === 'history'
          ) {
            historyName = specifier.local.name;
          }
          if (node.source.value !== 'plitejs/react') continue;
          if (PLITE_REACT_EDITOR_FACTORIES.has(imported)) {
            factories.add(specifier.local.name);
          }
          if (imported === 'EditorContent') editables.add(specifier.local.name);
        }
      },
      JSXOpeningElement(node) {
        const isEditableElement =
          (node.name.type === 'JSXIdentifier' &&
            editables.has(node.name.name)) ||
          (node.name.type === 'JSXMemberExpression' &&
            node.name.object.type === 'JSXIdentifier' &&
            node.name.property.type === 'JSXIdentifier' &&
            reactNamespaces.has(node.name.object.name) &&
            node.name.property.name === 'EditorContent');
        if (!isEditableElement) {
          return;
        }
        if (node.attributes.some(isReadOnlyAttribute)) readOnlyOnly = true;
        else editable = true;
      },
      'Program:exit'() {
        if (readOnlyOnly && !editable) return;
        for (const node of created) {
          if (!installsHistory(node.arguments[0])) {
            context.report({ messageId: 'missing', node });
          }
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'A Plite example installs history on each editor someone can edit.',
    },
    messages: {
      missing:
        'This example editor installs no history, so Cmd+Z does nothing. List `history()` from `plitejs/history`, or a const set to it, in the `plugins` array written here.',
    },
    type: 'problem',
  },
};
