const BUILT_IN_TYPES = new Set([
  'NonNullable',
  'Omit',
  'Partial',
  'Pick',
  'Readonly',
  'Record',
  'Required',
]);

const TRANSPARENT_WRAPPERS = new Set([
  'NonNullable',
  'Partial',
  'Readonly',
  'Required',
]);

const VISITED_DICTIONARY_NODE_TYPES = new Set([
  'TSMappedType',
  'TSTypeLiteral',
  'TSTypeReference',
]);

// Distinct sentinel for the root AST node's lexical scope (vs. an alias body's
// empty binding map) so enclosing generic parameters only shadow at call sites.
const ROOT_BINDINGS = new Map();
const EMPTY_ALIASES = new Set();

const getTypeArgs = (node) =>
  node.typeArguments?.params ?? node.typeParameters?.params ?? [];

const typeRefName = (node) =>
  node.typeName.type === 'Identifier' ? node.typeName.name : null;

const declaredStatement = (statement) =>
  statement.type === 'ExportNamedDeclaration' ||
  statement.type === 'ExportDefaultDeclaration'
    ? (statement.declaration ?? null)
    : statement;

const collectProgramTypes = (program) => {
  const aliases = new Map();
  const interfaces = new Map();
  const shadowedBuiltIns = new Set();

  for (const statement of program.body) {
    const declaration = declaredStatement(statement);
    if (!declaration) continue;

    if (declaration.type === 'ImportDeclaration') {
      for (const specifier of declaration.specifiers) {
        if (BUILT_IN_TYPES.has(specifier.local.name)) {
          shadowedBuiltIns.add(specifier.local.name);
        }
      }
      continue;
    }

    if (declaration.type === 'TSTypeAliasDeclaration') {
      const { name } = declaration.id;
      if (aliases.has(name)) {
        shadowedBuiltIns.add(name);
      } else {
        aliases.set(name, declaration);
      }
      if (BUILT_IN_TYPES.has(name)) shadowedBuiltIns.add(name);
      continue;
    }

    if (declaration.type === 'TSInterfaceDeclaration') {
      const { name } = declaration.id;
      const list = interfaces.get(name) ?? [];
      list.push(declaration);
      interfaces.set(name, list);
      if (BUILT_IN_TYPES.has(name)) shadowedBuiltIns.add(name);
      continue;
    }

    if (
      (declaration.type === 'TSEnumDeclaration' ||
        declaration.type === 'ClassDeclaration' ||
        declaration.type === 'FunctionDeclaration') &&
      declaration.id !== null &&
      BUILT_IN_TYPES.has(declaration.id.name)
    ) {
      shadowedBuiltIns.add(declaration.id.name);
    }
  }

  return { aliases, interfaces, shadowedBuiltIns };
};

const isBuiltIn = (name, env) =>
  BUILT_IN_TYPES.has(name) && !env.shadowedBuiltIns.has(name);

const unwrapTransparent = (type) => {
  let current = type;
  while (
    current.type === 'TSParenthesizedType' ||
    (current.type === 'TSTypeOperator' && current.operator === 'readonly')
  ) {
    current = current.typeAnnotation;
  }
  return current;
};

const isEffectivelyEmptyMember = (member) =>
  member.type === 'TSPropertySignature' &&
  member.optional === true &&
  member.typeAnnotation != null &&
  unwrapTransparent(member.typeAnnotation.typeAnnotation).type ===
    'TSNeverKeyword';

const isEffectivelyEmptyTypeLiteral = (type) =>
  type.members.length === 0 || type.members.every(isEffectivelyEmptyMember);

const isEffectivelyEmptyInterface = (declarations) => {
  if (declarations.length !== 1) return false;
  const [decl] = declarations;
  return (
    decl !== undefined &&
    (decl.extends?.length ?? 0) === 0 &&
    (decl.body.body.length === 0 ||
      decl.body.body.every(isEffectivelyEmptyMember))
  );
};

const collectLexicalTypeParams = (node) => {
  const names = new Set();
  let current = node;
  while (current != null && current.type !== 'Program') {
    const params = current.typeParameters?.params;
    if (params) {
      for (const param of params) {
        if (param.name?.type === 'Identifier') names.add(param.name.name);
      }
    }
    if (current.type === 'TSMappedType') {
      const mappedKey = current.key?.name ?? current.typeParameter?.name?.name;
      if (mappedKey) names.add(mappedKey);
    }
    current = current.parent;
  }
  return names;
};

// Each bound parameter keeps the caller's lexical bindings rather than the
// callee's map, so arguments referencing a same-named outer type parameter
// (e.g. `Dict<T | null>` or `Dict<Readonly<T>>`) strictly unwind and terminate.
const bindAlias = (alias, ref, callerBindings) => {
  const params = alias.typeParameters?.params ?? [];
  const args = getTypeArgs(ref);
  const next = new Map();

  for (const [index, param] of params.entries()) {
    const { name } = param.name;
    const arg = args[index];
    if (arg) {
      next.set(name, { bindings: callerBindings, type: arg });
    } else if (param.default) {
      next.set(name, { bindings: new Map(next), type: param.default });
    } else {
      return null;
    }
  }

  return next;
};

const isShadowedAtRoot = (name, bindings, getLexicalParams) =>
  bindings === ROOT_BINDINGS && getLexicalParams().has(name);

const findUnsafeValueKind = (
  type,
  env,
  bindings,
  resolvingAliases,
  getLexicalParams
) => {
  const unwrapped = unwrapTransparent(type);

  if (unwrapped.type === 'TSUnknownKeyword') return 'unknown';
  if (unwrapped.type === 'TSAnyKeyword') return 'any';
  if (unwrapped.type === 'TSObjectKeyword') return 'object';
  if (
    unwrapped.type === 'TSTypeLiteral' &&
    isEffectivelyEmptyTypeLiteral(unwrapped)
  ) {
    return 'empty-object';
  }
  if (unwrapped.type === 'TSUnionType') {
    return unwrapped.types.some(
      (member) =>
        findUnsafeValueKind(
          member,
          env,
          bindings,
          resolvingAliases,
          getLexicalParams
        ) !== null
    )
      ? 'union'
      : null;
  }
  if (unwrapped.type === 'TSIntersectionType') {
    const unsafeMembers = unwrapped.types.map((member) =>
      findUnsafeValueKind(
        member,
        env,
        bindings,
        resolvingAliases,
        getLexicalParams
      )
    );
    if (unsafeMembers.includes('any')) return 'any';
    return unsafeMembers.length > 0 &&
      unsafeMembers.every((member) => member !== null)
      ? unsafeMembers[0]
      : null;
  }
  if (unwrapped.type !== 'TSTypeReference') return null;

  const name = typeRefName(unwrapped);
  if (name === null) return null;

  const bound = bindings.get(name);
  if (bound !== undefined) {
    return findUnsafeValueKind(
      bound.type,
      env,
      bound.bindings,
      resolvingAliases,
      getLexicalParams
    );
  }

  if (TRANSPARENT_WRAPPERS.has(name) && isBuiltIn(name, env)) {
    const wrapped = getTypeArgs(unwrapped)[0];
    return wrapped === undefined
      ? null
      : findUnsafeValueKind(
          wrapped,
          env,
          bindings,
          resolvingAliases,
          getLexicalParams
        );
  }

  if (isShadowedAtRoot(name, bindings, getLexicalParams)) return null;

  const interfaceDecls = env.interfaces.get(name);
  if (interfaceDecls !== undefined) {
    return isEffectivelyEmptyInterface(interfaceDecls) ? 'empty-object' : null;
  }

  const alias = env.aliases.get(name);
  if (alias === undefined || resolvingAliases.has(name)) return null;

  const nextBindings = bindAlias(alias, unwrapped, bindings);
  if (nextBindings === null) return null;
  const nextResolving = new Set(resolvingAliases);
  nextResolving.add(name);
  return findUnsafeValueKind(
    alias.typeAnnotation,
    env,
    nextBindings,
    nextResolving,
    getLexicalParams
  );
};

const extractDictionaryValues = (
  type,
  env,
  bindings,
  resolvingAliases,
  getLexicalParams
) => {
  const unwrapped = unwrapTransparent(type);

  if (unwrapped.type === 'TSTypeLiteral') {
    const values = [];
    for (const member of unwrapped.members) {
      if (member.type === 'TSIndexSignature' && member.typeAnnotation != null) {
        values.push({ bindings, type: member.typeAnnotation.typeAnnotation });
      }
    }
    return values;
  }
  if (unwrapped.type === 'TSMappedType') {
    return unwrapped.typeAnnotation == null
      ? []
      : [{ bindings, type: unwrapped.typeAnnotation }];
  }
  if (unwrapped.type !== 'TSTypeReference') return [];

  const name = typeRefName(unwrapped);
  if (name === null) return [];

  const bound = bindings.get(name);
  if (bound !== undefined) {
    return extractDictionaryValues(
      bound.type,
      env,
      bound.bindings,
      resolvingAliases,
      getLexicalParams
    );
  }

  if (TRANSPARENT_WRAPPERS.has(name) && isBuiltIn(name, env)) {
    const wrapped = getTypeArgs(unwrapped)[0];
    return wrapped === undefined
      ? []
      : extractDictionaryValues(
          wrapped,
          env,
          bindings,
          resolvingAliases,
          getLexicalParams
        );
  }
  if (name === 'Record' && isBuiltIn(name, env)) {
    const value = getTypeArgs(unwrapped)[1];
    return value === undefined ? [] : [{ bindings, type: value }];
  }
  if ((name === 'Pick' || name === 'Omit') && isBuiltIn(name, env)) {
    const source = getTypeArgs(unwrapped)[0];
    return source === undefined
      ? []
      : extractDictionaryValues(
          source,
          env,
          bindings,
          resolvingAliases,
          getLexicalParams
        );
  }

  if (isShadowedAtRoot(name, bindings, getLexicalParams)) return [];

  const alias = env.aliases.get(name);
  if (alias === undefined || resolvingAliases.has(name)) return [];

  const nextBindings = bindAlias(alias, unwrapped, bindings);
  if (nextBindings === null) return [];
  const nextResolving = new Set(resolvingAliases);
  nextResolving.add(name);
  return extractDictionaryValues(
    alias.typeAnnotation,
    env,
    nextBindings,
    nextResolving,
    getLexicalParams
  );
};

const makeLazyLexicalParams = (node) => {
  let cached = null;
  return () => {
    if (cached === null) cached = collectLexicalTypeParams(node);
    return cached;
  };
};

const classifyUnsafeDictionary = (node, env) => {
  const getLexicalParams = makeLazyLexicalParams(node);
  for (const entry of extractDictionaryValues(
    node,
    env,
    ROOT_BINDINGS,
    EMPTY_ALIASES,
    getLexicalParams
  )) {
    const unsafeValue = findUnsafeValueKind(
      entry.type,
      env,
      entry.bindings,
      EMPTY_ALIASES,
      getLexicalParams
    );
    if (unsafeValue !== null) return unsafeValue;
  }
  return null;
};

const isInsideTypeAliasDeclaration = (node) => {
  let current = node.parent;
  while (current != null && current.type !== 'Program') {
    if (current.type === 'TSTypeAliasDeclaration') return true;
    current = current.parent;
  }
  return false;
};

const isPlainAliasConsumerUse = (node, env) => {
  if (node.type !== 'TSTypeReference' || getTypeArgs(node).length > 0) {
    return false;
  }
  const name = typeRefName(node);
  return (
    name !== null &&
    env.aliases.has(name) &&
    !isInsideTypeAliasDeclaration(node)
  );
};

const shouldReportDictionary = (node, env) => {
  if (isPlainAliasConsumerUse(node, env)) return null;
  const unsafeValue = classifyUnsafeDictionary(node, env);
  if (unsafeValue === null) return null;

  let current = node.parent;
  while (current != null && current.type !== 'Program') {
    if (
      VISITED_DICTIONARY_NODE_TYPES.has(current.type) &&
      classifyUnsafeDictionary(current, env) !== null
    ) {
      return null;
    }
    current = current.parent;
  }

  return unsafeValue;
};

const createVisitors = (context) => {
  let env = null;
  const report = (node, value) => {
    context.report({
      data: { value },
      messageId: 'unsafeDictionary',
      node,
    });
  };
  const visitDictionary = (node) => {
    if (env === null) return;
    const unsafeValue = shouldReportDictionary(node, env);
    if (unsafeValue !== null) report(node, unsafeValue);
  };

  return {
    Program(node) {
      env = collectProgramTypes(node);
    },
    TSIndexSignature(node) {
      if (
        env === null ||
        node.typeAnnotation == null ||
        node.parent.type === 'TSTypeLiteral'
      ) {
        return;
      }
      const unsafeValue = findUnsafeValueKind(
        node.typeAnnotation.typeAnnotation,
        env,
        ROOT_BINDINGS,
        EMPTY_ALIASES,
        makeLazyLexicalParams(node)
      );
      if (unsafeValue !== null) report(node, unsafeValue);
    },
    TSMappedType: visitDictionary,
    TSTypeLiteral: visitDictionary,
    TSTypeReference: visitDictionary,
  };
};

export const noUnsafeDictionaryTypeRule = {
  create: createVisitors,
  createOnce: createVisitors,
  meta: {
    docs: {
      description:
        'Disallow object-dictionary contracts whose direct value type is unknown, any, object, {}, or a union/alias containing one of those escape hatches.',
    },
    messages: {
      unsafeDictionary:
        "This dictionary's {{value}} value type gives callers no concrete value contract. Use an owner/schema-derived value type; parse external payloads before insertion.",
    },
    type: 'problem',
  },
};
