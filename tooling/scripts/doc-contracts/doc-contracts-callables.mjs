import {
  getMemberPropertyName,
  getPropertyName,
  readStaticKey,
  unwrapTypedExpression,
  visit,
} from './doc-contracts-syntax.mjs';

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
