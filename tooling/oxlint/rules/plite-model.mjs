import {
  isFunction,
  laterWrites,
  memberName,
  relativeFilename,
  resolvedVariable,
  writtenValues,
} from './shared.mjs';

const PLITE_SOURCE_PATH = /^\.{1,2}\/(?:.*\/)?plitejs\/src(?:\/|$)/u;

export const noRelativePliteSource = {
  create(context) {
    const check = (source) => {
      if (typeof source?.value !== 'string') return;
      if (!PLITE_SOURCE_PATH.test(source.value)) return;
      context.report({
        data: { path: source.value },
        messageId: 'relative',
        node: source,
      });
    };

    return {
      ExportAllDeclaration: ({ source }) => check(source),
      ExportNamedDeclaration: ({ source }) => check(source),
      ImportDeclaration: ({ source }) => check(source),
      ImportExpression: ({ source }) => check(source),
    };
  },
  meta: {
    docs: {
      description:
        'Plate source and www reach plitejs through its entrypoints, never a relative source path.',
    },
    messages: {
      relative:
        '`{{path}}` reaches plitejs source by a relative path (baselined in this file: {{baselined}}), which skips the plitejs import ban. Import through a Plate facade bridge, or export the symbol from `plitejs/internal`.',
    },
    type: 'problem',
  },
};

// `a?.b`, `a!` and the `a` of `a ?? {}` all read the value `a`.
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

// A content program's fixed slots and child counts decide where children fit;
// `allowsText` alone classifies a node and places nothing.
const PLACEMENT_FIELDS = new Set(['max', 'min', 'prefix']);

const propertyKey = (property) =>
  property.type === 'Property'
    ? (property.key.name ?? property.key.value)
    : undefined;

// The value one const binds to an identifier, with the key it was
// destructured from, if any.
const constBinding = (context, identifier) => {
  const variable = resolvedVariable(context, identifier);
  if (!variable || laterWrites(variable).length > 0) return null;
  const [definition] = variable.defs;
  if (definition?.type !== 'Variable') return null;
  const { id, init } = definition.node;
  if (id.type === 'Identifier') return { init, key: undefined };
  if (id.type !== 'ObjectPattern') return null;
  const property = id.properties.find(
    (candidate) =>
      candidate.type === 'Property' &&
      candidate.value.range[0] === definition.name.range[0]
  );

  return property ? { init, key: propertyKey(property) } : null;
};

const isSchema = (context, node, depth = 0) => {
  const value = readValue(node);
  if (memberName(value) === 'schema') return true;
  if (value?.type === 'CallExpression') {
    return (
      value.callee.type === 'Identifier' &&
      value.callee.name === 'getEditorSchema'
    );
  }
  if (value?.type !== 'Identifier') return false;
  if (value.name === 'schema') return true;
  if (depth > 4) return false;
  const binding = constBinding(context, value);
  if (!binding) return false;

  return (
    binding.key === 'schema' ||
    (binding.key === undefined && isSchema(context, binding.init, depth + 1))
  );
};

export const noSchemaPlacementCopy = {
  create(context) {
    const isSpec = (node, depth = 0) => {
      const value = readValue(node);
      if (
        value?.type === 'CallExpression' &&
        memberName(value.callee) === 'element' &&
        isSchema(context, value.callee.object, depth)
      ) {
        return true;
      }
      if (value?.type !== 'Identifier' || depth > 4) return false;
      const binding = constBinding(context, value);

      return binding?.key === undefined && isSpec(binding?.init, depth + 1);
    };
    const isProgram = (node, depth = 0) => {
      let value = readValue(node);
      // `parent && spec.content` is the content program whenever it is read.
      while (value?.type === 'LogicalExpression' && value.operator === '&&') {
        value = readValue(value.right);
      }
      if (memberName(value) === 'content') return isSpec(value.object, depth);
      if (value?.type !== 'Identifier' || depth > 4) return false;
      const binding = constBinding(context, value);
      if (!binding) return false;

      return binding.key === 'content'
        ? isSpec(binding.init, depth + 1)
        : binding.key === undefined && isProgram(binding.init, depth + 1);
    };
    const report = (node) => context.report({ messageId: 'copy', node });

    return {
      MemberExpression(node) {
        if (PLACEMENT_FIELDS.has(memberName(node)) && isProgram(node.object)) {
          report(node);
        }
      },
      VariableDeclarator({ id, init }) {
        if (id.type !== 'ObjectPattern' || !isProgram(init)) return;
        for (const property of id.properties) {
          if (PLACEMENT_FIELDS.has(propertyKey(property))) report(property);
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'Code outside plitejs asks Plite where children fit instead of re-deriving it from a content program.',
    },
    messages: {
      copy: "This reads a content program's prefix, min or max (baselined in this file: {{baselined}}) to decide where children fit, which copies Plite's placement law. `canPlaceAt` in packages/plitejs/src/core/editor-schema.ts owns it. Land through Plite's slice fitter, which runs it, or add a public placement read there.",
    },
    type: 'problem',
  },
};

export const noListLandingCopy = {
  create(context) {
    return {
      CallExpression(node) {
        const [options] = node.arguments;
        if (
          memberName(node.callee) !== 'property' ||
          options?.type !== 'ObjectExpression' ||
          !isSchema(context, node.callee.object)
        ) {
          return;
        }
        const key = options.properties.find(
          (property) => propertyKey(property) === 'key'
        );
        if (key?.value.type === 'Literal' && key.value.value === 'listType') {
          context.report({ messageId: 'copy', node });
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'Code outside the list feature reads the landed document instead of asking the schema which blocks hold list properties.',
    },
    messages: {
      copy: "This asks the schema whether a block holds `listType` (baselined in this file: {{baselined}}), which copies the list plugin's landing rule. `BaseListPlugin` in packages/platejs/src/features/list/lib/BaseListPlugin.ts owns which blocks a list item keeps as list blocks, in its HTML and Markdown mappings. Read the document it lands, or add a read to that plugin.",
    },
    type: 'problem',
  },
};

const POINT_FIELDS = new Set(['anchor', 'focus']);

const COMPARISONS = new Set(['===', '!==', '==', '!=']);

export const noSelectionRootCopy = {
  create(context) {
    const equalityOperands = new Set();
    const isPoint = (node) => POINT_FIELDS.has(memberName(readValue(node)));
    const reportRoots = (pattern) => {
      for (const property of pattern.properties) {
        if (propertyKey(property) === 'root') {
          context.report({ messageId: 'copy', node: property });
        }
      }
    };

    return {
      BinaryExpression({ left, operator, right }) {
        if (!COMPARISONS.has(operator)) return;
        equalityOperands.add(readValue(left));
        equalityOperands.add(readValue(right));
      },
      MemberExpression(node) {
        if (
          memberName(node) === 'root' &&
          isPoint(node.object) &&
          !equalityOperands.has(node)
        ) {
          context.report({ messageId: 'copy', node });
        }
      },
      VariableDeclarator({ id, init }) {
        if (id.type !== 'ObjectPattern') return;
        if (isPoint(init)) reportRoots(id);
        for (const property of id.properties) {
          if (
            POINT_FIELDS.has(propertyKey(property)) &&
            property.value.type === 'ObjectPattern'
          ) {
            reportRoots(property.value);
          }
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        "Code outside plitejs asks Plite which root a selection edits instead of reading it from the selection's points.",
    },
    messages: {
      copy: "This reads a selection's root from its anchor or focus (baselined in this file: {{baselined}}), which copies Plite's root rule. `selectionRoot` in packages/platejs/src/core/tree-selection.ts owns it: it takes the root either point names and refuses a range whose points name different roots. Call `selectionRoot(range)`.",
    },
    type: 'problem',
  },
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

const PLITE_TOKENS = new Set(['plite', 'plitejs']);

const COMPONENT_NAME = /^[A-Z][A-Za-z0-9]*[a-z][A-Za-z0-9]*$/u;

const COMPONENT_WRAPPERS = new Set(['forwardRef', 'memo']);

const wordTokens = (word) =>
  word
    .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/gu, '$1 $2')
    .replace(/([A-Za-z])([0-9])/gu, '$1 $2')
    .split(' ');

const WORD = /[A-Za-z0-9]+/gu;

const isProseWord = (text, start, end) =>
  !/[-_:/$.@]/u.test(text[start - 1] ?? '') &&
  !/[-_:/$]/u.test(text[end] ?? '') &&
  !(text[end] === '.' && /[A-Za-z0-9]/u.test(text[end + 1] ?? ''));

const isRegistryName = (text, start, end) =>
  text.slice(start - 1, end + 1) === '@plate/';

const textBrand = (text, inPlite) => {
  for (const { 0: word, index: start } of text.matchAll(WORD)) {
    const end = start + word.length;
    const lower = word.toLowerCase();
    if (lower === 'platejs' || isRegistryName(text, start, end)) continue;
    const tokens = wordTokens(word).map((token) => token.toLowerCase());
    if (tokens.some((token) => PLITE_TOKENS.has(token))) return 'Plite';
    if (
      tokens.includes('plate') &&
      (inPlite || word !== 'Plate' || !isProseWord(text, start, end))
    ) {
      return 'Plate';
    }
  }
  return null;
};

const nameBrand = (name, inPlite) => {
  const tokens = (name.match(WORD) ?? [])
    .flatMap(wordTokens)
    .map((token) => token.toLowerCase());
  if (tokens.some((token) => PLITE_TOKENS.has(token))) return 'Plite';
  if (inPlite && tokens.includes('plate')) return 'Plate';
  return null;
};

const MODULE_SOURCE_PARENTS = new Set([
  'ExportAllDeclaration',
  'ExportNamedDeclaration',
  'ImportDeclaration',
  'ImportExpression',
  'TSExternalModuleReference',
  'TSImportType',
  'TSModuleDeclaration',
]);

const isRequire = (callee) =>
  callee.name === 'require' ||
  (memberName(callee) === 'resolve' && callee.object.name === 'require');

const isModuleSpecifier = (literal) => {
  const { parent } = literal;
  return (
    MODULE_SOURCE_PARENTS.has(parent?.type) ||
    (parent?.type === 'CallExpression' &&
      parent.arguments[0] === literal &&
      isRequire(parent.callee))
  );
};

const isProcessEnv = (node) =>
  memberName(node) === 'env' &&
  node.object.type === 'Identifier' &&
  node.object.name === 'process';

const isComponentInit = (init) => {
  if (isFunction(init)) return true;
  if (init?.type !== 'CallExpression') return false;
  const name =
    init.callee.type === 'MemberExpression'
      ? memberName(init.callee)
      : init.callee.name;
  return COMPONENT_WRAPPERS.has(name);
};

export const noBrandedValue = {
  create(context) {
    const inPlite = relativeFilename(context).startsWith('packages/plitejs/');
    const reportText = (node, text) => {
      const brand = textBrand(text, inPlite);
      if (brand) context.report({ data: { brand }, messageId: 'text', node });
    };
    const reportName = (node, name) => {
      const brand = nameBrand(name, inPlite);
      if (brand) context.report({ data: { brand }, messageId: 'name', node });
    };
    const reportPrefixedName = (node) => {
      if (node?.type === 'Identifier' && node.name.startsWith('__')) {
        reportName(node, node.name);
      }
    };

    return {
      ClassBody(node) {
        for (const member of node.body) {
          if (
            (member.type === 'PropertyDefinition' ||
              member.type === 'AccessorProperty') &&
            !member.computed &&
            !member.declare &&
            member.key.type === 'Identifier'
          ) {
            reportName(member.key, member.key.name);
          }
        }
      },
      FunctionDeclaration({ id }) {
        if (!id) return;
        if (COMPONENT_NAME.test(id.name)) reportName(id, id.name);
        else reportPrefixedName(id);
      },
      FunctionExpression({ id }) {
        if (id && COMPONENT_NAME.test(id.name)) reportName(id, id.name);
      },
      JSXAttribute(node) {
        if (
          node.name?.type === 'JSXIdentifier' &&
          /^(?:data|aria)-/iu.test(node.name.name)
        ) {
          reportText(node.name, node.name.name);
        }
      },
      JSXText(node) {
        reportText(node, node.value);
      },
      Literal(node) {
        if (typeof node.value !== 'string' || isModuleSpecifier(node)) return;
        reportText(node, node.value);
      },
      MemberExpression(node) {
        if (node.computed || node.property.type !== 'Identifier') return;
        if (isProcessEnv(node.object)) {
          reportName(node.property, node.property.name);
        } else {
          reportPrefixedName(node.property);
        }
      },
      ObjectExpression(node) {
        for (const property of node.properties) {
          if (
            property.type === 'Property' &&
            !property.computed &&
            property.key.type === 'Identifier'
          ) {
            reportName(property.key, property.key.name);
          }
        }
      },
      TemplateElement(node) {
        reportText(node, node.value.cooked ?? node.value.raw);
      },
      VariableDeclarator({ id, init }) {
        if (id.type !== 'Identifier') return;
        if (COMPONENT_NAME.test(id.name) && isComponentInit(init)) {
          reportName(id, id.name);
        } else {
          reportPrefixedName(id);
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'Values users can observe, such as stored keys, ids, messages and component names, never name Plite, and name Plate only in Plate prose.',
    },
    messages: {
      name: 'This name reaches users and names {{brand}} (baselined in this file: {{baselined}}). Give it a neutral name for its job; package names and Plate prose are the only places the brand appears.',
      text: 'This value reaches users and names {{brand}} (baselined in this file: {{baselined}}). Give it a neutral name for its job; `platejs`, `@plate/<item>` and the word "Plate" in Plate prose are the only places the brand appears.',
    },
    type: 'problem',
  },
};
