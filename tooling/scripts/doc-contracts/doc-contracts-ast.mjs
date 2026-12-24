import { readFileSync } from 'node:fs';
import { sep } from 'node:path';

import { parse } from '@babel/parser';

const codeFenceLanguages = new Set([
  'javascript',
  'js',
  'jsx',
  'ts',
  'tsx',
  'typescript',
]);
const whitespacePattern = /\s+/;
const SKIPPED_AST_KEYS = new Set([
  'comments',
  'end',
  'errors',
  'extra',
  'loc',
  'start',
  'tokens',
]);
const TYPED_WRAPPER_TYPES = new Set([
  'TSAsExpression',
  'TSNonNullExpression',
  'TSSatisfiesExpression',
  'TypeCastExpression',
]);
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

export const compareStrings = (left, right) => {
  if (left < right) return -1;
  if (left > right) return 1;

  return 0;
};

export const toPosixPath = (filePath) => filePath.split(sep).join('/');

const getLineNumber = (source, offset) =>
  source.slice(0, offset).split('\n').length;

export const createIssue = (file, fence, node, reason) => ({
  column: node.loc?.start.column === undefined ? 1 : node.loc.start.column + 1,
  file,
  line: fence.line + (node.loc?.start.line ?? 1) - 1,
  reason,
});

export const parseSourceModule = (filePath) =>
  parse(readFileSync(filePath, 'utf-8'), {
    plugins: ['jsx', 'typescript'],
    sourceType: 'module',
  });

const parseCodeFence = (code, { jsx = true } = {}) =>
  parse(code, {
    allowAwaitOutsideFunction: true,
    allowReturnOutsideFunction: true,
    errorRecovery: false,
    plugins: [
      'decorators-legacy',
      'explicitResourceManagement',
      'importAttributes',
      ...(jsx ? ['jsx'] : []),
      'typescript',
    ],
    sourceType: 'unambiguous',
  });

// TypeScript reads `<Type>value` as an assertion only when JSX is off.
export const parseFence = ({ code, language }) => {
  try {
    return parseCodeFence(code);
  } catch (error) {
    if (language !== 'ts' && language !== 'typescript') throw error;

    return parseCodeFence(code, { jsx: false });
  }
};

export const extractJavaScriptCodeFences = (source) => {
  const fences = [];
  let opening;
  const addFence = (end) => {
    if (!codeFenceLanguages.has(opening.language)) return;
    const { codeStart, language, meta } = opening;
    fences.push({
      code: source.slice(codeStart, end),
      codeStart,
      language,
      line: getLineNumber(source, codeStart),
      meta,
    });
  };

  for (const match of source.matchAll(/[^\r\n]*(?:\r?\n|$)/g)) {
    const line = match[0].replace(/\r?\n$/, '');

    if (opening) {
      const closing = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (
        closing &&
        closing[1].startsWith(opening.marker[0]) &&
        closing[1].length >= opening.marker.length
      ) {
        addFence(match.index);
        opening = undefined;
      }
      continue;
    }

    const start = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!start || (start[1].startsWith('`') && start[2].includes('`'))) {
      continue;
    }
    const info = start[2].trim();
    const [language = '', ...metaTokens] = info.split(whitespacePattern);
    opening = {
      codeStart: match.index + match[0].length,
      language: language.toLowerCase(),
      marker: start[1],
      meta: metaTokens.join(' '),
    };
  }

  if (opening) addFence(source.length);

  return fences;
};

export const unwrapTypedExpression = (node) => {
  let value = node;

  while (value && TYPED_WRAPPER_TYPES.has(value.type)) {
    value = value.expression;
  }

  return value;
};

export const getPropertyName = (node) => {
  if (node?.type === 'Identifier') return node.name;
  if (node?.type === 'StringLiteral') return node.value;

  return undefined;
};

const getMemberPropertyName = (member) =>
  member.computed
    ? member.property?.type === 'StringLiteral'
      ? member.property.value
      : undefined
    : getPropertyName(member.property);

export const readStaticKey = (property) => {
  const { computed, key } = property;

  if (key?.type === 'StringLiteral') return key.value;
  if (key?.type === 'NumericLiteral') return String(key.value);
  if (key?.type === 'Identifier' && !computed) return key.name;

  return undefined;
};

export const getObjectProperty = (node, name) =>
  node?.type === 'ObjectExpression'
    ? node.properties.find(
        (property) =>
          property.type !== 'SpreadElement' &&
          getPropertyName(property.key) === name
      )
    : undefined;

export const getTypeArgCount = (node) =>
  node.typeParameters?.params.length ?? node.typeArguments?.params.length ?? 0;

export const isFunction = (node) =>
  node?.type === 'ArrowFunctionExpression' ||
  node?.type === 'FunctionExpression' ||
  node?.type === 'ObjectMethod';

export const getStaticFunctionResult = (node) => {
  if (!isFunction(node)) return undefined;

  const body = unwrapTypedExpression(node.body);

  if (body?.type !== 'BlockStatement') return body;
  const returns = body.body.filter(
    (statement) => statement.type === 'ReturnStatement'
  );

  return returns.length === 1
    ? unwrapTypedExpression(returns[0].argument)
    : undefined;
};

export const getStaticExpressionPath = (node) => {
  const value = unwrapTypedExpression(node);

  if (value?.type === 'Identifier') return value.name;
  if (
    value?.type !== 'MemberExpression' &&
    value?.type !== 'OptionalMemberExpression'
  ) {
    return undefined;
  }

  const object = getStaticExpressionPath(value.object);
  const property = getMemberPropertyName(value);

  return object && property ? `${object}.${property}` : undefined;
};

export const readMemberCallName = (node) =>
  node?.type === 'CallExpression' &&
  node.callee.type === 'MemberExpression' &&
  !node.callee.computed
    ? getPropertyName(node.callee.property)
    : undefined;

export const readCallChainRootName = (node) => {
  let current = unwrapTypedExpression(node);

  while (current?.type === 'CallExpression') {
    if (current.callee.type === 'Identifier') return current.callee.name;
    if (current.callee.type !== 'MemberExpression' || current.callee.computed) {
      return undefined;
    }

    current = unwrapTypedExpression(current.callee.object);
  }

  return undefined;
};

export const visit = (node, callback, ancestors = []) => {
  if (!node || typeof node !== 'object') return;

  callback(node, ancestors);
  ancestors.push(node);

  for (const key in node) {
    if (SKIPPED_AST_KEYS.has(key)) continue;
    const value = node[key];

    if (Array.isArray(value)) {
      for (const child of value) {
        if (child && typeof child === 'object' && child.type) {
          visit(child, callback, ancestors);
        }
      }
    } else if (value && typeof value === 'object' && value.type) {
      visit(value, callback, ancestors);
    }
  }

  ancestors.pop();
};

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

const EMPTY_CALLABLE_NAMES = Object.freeze({
  hasCall: () => false,
  hasUnnamedCall: () => false,
  names: new Set(),
});

export const collectLocalModuleCallableNames = (
  ast,
  {
    allowOptionalCall = true,
    exportedName,
    modulePattern,
    trackAssignments = false,
  }
) => {
  const hasMatchingImport = ast.program.body.some(
    (statement) =>
      statement.type === 'ImportDeclaration' &&
      modulePattern.test(statement.source.value)
  );
  if (!hasMatchingImport) return EMPTY_CALLABLE_NAMES;

  const callables = new Set();
  const namespaces = new Set();
  const valueCandidates = [];
  const destructuredCandidates = [];
  const unnamedCandidates = [];
  const isNamespace = (value) => {
    const current = unwrapTypedExpression(value);

    return current?.type === 'Identifier' && namespaces.has(current.name);
  };
  const isCallable = (value) => {
    const current = unwrapTypedExpression(value);

    return (
      (current?.type === 'Identifier' && callables.has(current.name)) ||
      ((current?.type === 'MemberExpression' ||
        current?.type === 'OptionalMemberExpression') &&
        getMemberPropertyName(current) === exportedName &&
        isNamespace(current.object))
    );
  };
  const addPattern = (pattern, source) => {
    if (pattern?.type === 'Identifier') {
      valueCandidates.push({ name: pattern.name, value: source });

      return;
    }
    if (pattern?.type !== 'ObjectPattern') return;

    for (const property of pattern.properties) {
      if (property.type !== 'ObjectProperty') continue;
      const key = readStaticKey(property);

      if (key !== undefined && key !== exportedName) continue;
      const value = unwrapTypedExpression(property.value);
      const identifier =
        value?.type === 'Identifier'
          ? value
          : value?.type === 'AssignmentPattern' &&
              value.left?.type === 'Identifier'
            ? value.left
            : undefined;

      if (identifier) {
        (key === undefined ? unnamedCandidates : destructuredCandidates).push({
          name: identifier.name,
          source,
        });
      }
    }
  };

  visit(ast, (node) => {
    if (
      node.type === 'ImportDeclaration' &&
      modulePattern.test(node.source.value)
    ) {
      for (const specifier of node.specifiers) {
        if (specifier.type === 'ImportNamespaceSpecifier') {
          namespaces.add(specifier.local.name);
        }
        if (
          specifier.type === 'ImportSpecifier' &&
          getPropertyName(specifier.imported) === exportedName
        ) {
          callables.add(specifier.local.name);
        }
      }

      return;
    }
    if (node.type === 'VariableDeclarator') {
      addPattern(node.id, node.init);

      return;
    }
    if (
      trackAssignments &&
      node.type === 'AssignmentExpression' &&
      node.operator === '='
    ) {
      addPattern(node.left, node.right);
    }
  });

  let changed = true;

  while (changed) {
    changed = false;
    for (const candidate of valueCandidates) {
      if (!callables.has(candidate.name) && isCallable(candidate.value)) {
        callables.add(candidate.name);
        changed = true;
      }
      if (!namespaces.has(candidate.name) && isNamespace(candidate.value)) {
        namespaces.add(candidate.name);
        changed = true;
      }
    }
    for (const candidate of destructuredCandidates) {
      if (!callables.has(candidate.name) && isNamespace(candidate.source)) {
        callables.add(candidate.name);
        changed = true;
      }
    }
  }

  const unnamed = new Set(
    unnamedCandidates
      .filter((candidate) => isNamespace(candidate.source))
      .map((candidate) => candidate.name)
  );
  const isUnnamed = (value) => {
    const current = unwrapTypedExpression(value);

    return (
      (current?.type === 'Identifier' && unnamed.has(current.name)) ||
      ((current?.type === 'MemberExpression' ||
        current?.type === 'OptionalMemberExpression') &&
        getMemberPropertyName(current) === undefined &&
        isNamespace(current.object))
    );
  };
  const isCall = (node) =>
    node?.type === 'CallExpression' ||
    (allowOptionalCall && node?.type === 'OptionalCallExpression');

  return {
    hasCall: (node) => isCall(node) && isCallable(node.callee),
    hasUnnamedCall: (node) => isCall(node) && isUnnamed(node.callee),
    names: new Set([...callables, ...namespaces]),
  };
};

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
