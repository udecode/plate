import {
  getStaticFunctionResult,
  isFunction,
  unwrapTypedExpression,
  visit,
} from './doc-contracts-syntax.mjs';

export { collectLocalModuleCallableNames } from './doc-contracts-callables.mjs';
export {
  compareStrings,
  createIssue,
  extractJavaScriptCodeFences,
  getObjectProperty,
  getPropertyName,
  getStaticExpressionPath,
  getStaticFunctionResult,
  getTypeArgCount,
  isFunction,
  parseFence,
  parseSourceModule,
  readCallChainRootName,
  readMemberCallName,
  readStaticKey,
  toPosixPath,
  unwrapTypedExpression,
  visit,
} from './doc-contracts-syntax.mjs';

const functionNodeTypes = new Set([
  'ArrowFunctionExpression',
  'ClassMethod',
  'ClassPrivateMethod',
  'FunctionDeclaration',
  'FunctionExpression',
  'ObjectMethod',
  'TSDeclareFunction',
]);
const namedBindingNodeTypes = new Set([
  'ClassDeclaration',
  'ClassExpression',
  'FunctionDeclaration',
  'FunctionExpression',
  'TSEnumDeclaration',
  'TSImportEqualsDeclaration',
  'TSModuleDeclaration',
]);

export const collectStaticDocValueBindings = (ast) => {
  const candidates = new Map();
  const add = (name, value) => {
    if (!name) return;
    const values = candidates.get(name) ?? [];

    values.push(value);
    candidates.set(name, values);
  };

  visit(ast, (node) => {
    if (node.type === 'VariableDeclarator' && node.id?.type === 'Identifier') {
      add(node.id.name, node.init);
    }
    if (
      node.type === 'AssignmentExpression' &&
      node.operator === '=' &&
      node.left?.type === 'Identifier'
    ) {
      add(node.left.name, node.right);
    }
  });

  return {
    get(name) {
      const values = candidates.get(name);

      return values?.length === 1 ? values[0] : undefined;
    },
  };
};

const walkStaticDocObject = (
  node,
  bindings,
  { unwrapFunctions = false },
  seen = new Set()
) => {
  let value = unwrapTypedExpression(node);

  if (unwrapFunctions && isFunction(value)) {
    value = getStaticFunctionResult(value);
  }
  if (value?.type === 'ObjectExpression') {
    const properties = [];
    let complete = true;

    for (const property of value.properties) {
      if (property.type !== 'SpreadElement') {
        properties.push(property);
        continue;
      }
      const spread = walkStaticDocObject(
        property.argument,
        bindings,
        { unwrapFunctions },
        new Set(seen)
      );

      complete &&= spread.complete;
      for (const item of spread.properties) properties.push(item);
    }

    return { complete, properties };
  }
  if (value?.type !== 'Identifier' || seen.has(value.name)) {
    return { complete: false, properties: [] };
  }

  const resolved = bindings.get(value.name);

  if (!resolved) return { complete: false, properties: [] };

  const nextSeen = new Set(seen);

  nextSeen.add(value.name);

  return walkStaticDocObject(resolved, bindings, { unwrapFunctions }, nextSeen);
};

export const resolveStaticDocObjectProperties = (node, bindings) =>
  walkStaticDocObject(node, bindings, { unwrapFunctions: true }).properties;

export const isFullyResolvedStaticDocObject = (node, bindings) =>
  walkStaticDocObject(node, bindings, { unwrapFunctions: false }).complete;

const collectPatternNames = (pattern, names) => {
  const value =
    pattern?.type === 'TSParameterProperty' ? pattern.parameter : pattern;

  if (value?.type === 'Identifier') names.push(value.name);
  if (value?.type === 'AssignmentPattern') {
    collectPatternNames(value.left, names);
  }
  if (value?.type === 'RestElement') collectPatternNames(value.argument, names);
  if (value?.type === 'ArrayPattern') {
    for (const element of value.elements) collectPatternNames(element, names);
  }
  if (value?.type === 'ObjectPattern') {
    for (const property of value.properties) {
      collectPatternNames(
        property.type === 'RestElement' ? property.argument : property.value,
        names
      );
    }
  }
};

const isTopLevelStatement = (ancestors) => {
  const parent = ancestors.at(-1);
  const container =
    parent?.type === 'ExportNamedDeclaration' ||
    parent?.type === 'ExportDefaultDeclaration'
      ? ancestors.at(-2)
      : parent;

  return container?.type === 'Program';
};

export const collectFenceNames = (ast) => {
  const bindings = new Map();
  const topLevelBindings = new Map();
  const mentions = new Map();
  const topLevelConstObjects = new Map();
  let hidesBindings = false;
  const count = (map, name) => map.set(name, (map.get(name) ?? 0) + 1);
  const bind = (pattern, topLevel = false) => {
    const names = [];

    collectPatternNames(pattern, names);
    for (const name of names) {
      count(bindings, name);
      if (topLevel) count(topLevelBindings, name);
    }
  };

  visit(ast, (node, ancestors) => {
    if (node.type === 'Identifier') {
      count(mentions, node.name);
      if (node.name === 'eval' || node.name === 'Function') {
        hidesBindings = true;
      }
    }
    if (node.type === 'WithStatement') hidesBindings = true;
    if (node.type === 'VariableDeclarator') {
      const topLevel = isTopLevelStatement(ancestors.slice(0, -1));

      bind(node.id, topLevel);
      if (
        node.id?.type === 'Identifier' &&
        ancestors.at(-1)?.kind === 'const' &&
        topLevel &&
        unwrapTypedExpression(node.init)?.type === 'ObjectExpression'
      ) {
        topLevelConstObjects.set(node.id.name, node.init);
      }
    }
    if (functionNodeTypes.has(node.type)) {
      for (const param of node.params) bind(param);
    }
    if (namedBindingNodeTypes.has(node.type)) {
      bind(
        node.id,
        !node.type.endsWith('Expression') && isTopLevelStatement(ancestors)
      );
    }
    if (node.type === 'CatchClause') bind(node.param);
    if (node.type === 'ImportDeclaration') {
      for (const specifier of node.specifiers) bind(specifier.local, true);
    }
  });

  return {
    bindingCount: (name) => bindings.get(name) ?? 0,
    bindsOnceAtTopLevel: (name) =>
      bindings.get(name) === 1 && topLevelBindings.get(name) === 1,
    hidesBindings,
    readConstObject: (name) =>
      !hidesBindings && mentions.get(name) === 2
        ? topLevelConstObjects.get(name)
        : undefined,
  };
};
