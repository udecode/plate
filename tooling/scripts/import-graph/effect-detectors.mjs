export const capabilityModules = new Set([
  'bun',
  'bun:ffi',
  'bun:sqlite',
  'child_process',
  'cluster',
  'fs',
  'fs/promises',
  'module',
  'worker_threads',
]);
export const typescriptCompilerPattern = /^(?:typescript|@typescript\/[^/]+)$/u;
// Bun members that neither read files, start processes nor load modules.
const plainBunMembers = new Set([
  'env',
  'gc',
  'main',
  'nanoseconds',
  'sleep',
  'sleepSync',
  'version',
]);
const plainSqliteExports = new Set(['SQLiteError', 'Statement', 'constants']);
const sqliteFileSqlPattern =
  /\b(?:attach\s+(?:database\b|['"`])|vacuum\s+into\b)/iu;

export const evictsModules = 'evicts modules from the module registry';
export const passesRegistry =
  'passes the module registry around, so the check cannot see what it changes';

// A runtime query never changes which file loads, so a template whose
// expressions all follow its `?` names one file.
export const literalSpecifier = (node) => {
  if (node?.type === 'StringLiteral') return node.value;
  if (node?.type !== 'TemplateLiteral') return undefined;

  const head = node.quasis[0].value.cooked;

  if (node.expressions.length === 0) return head;
  if (head.includes('?')) return head.slice(0, head.indexOf('?'));

  return undefined;
};

export const isMember = (node) =>
  node?.type === 'MemberExpression' ||
  node?.type === 'OptionalMemberExpression';

export const propertyName = (member) =>
  member.computed ? undefined : member.property.name;

// `import.meta.require` and Node's `module.require`.
const isRequireMember = (node) =>
  isMember(node) &&
  propertyName(node) === 'require' &&
  (node.object.type === 'MetaProperty' ||
    (node.object.type === 'Identifier' && node.object.name === 'module'));

export const isRequireCall = (node) =>
  node.type === 'CallExpression' &&
  ((node.callee.type === 'Identifier' && node.callee.name === 'require') ||
    isRequireMember(node.callee) ||
    (node.callee.type === 'CallExpression' &&
      node.callee.callee.type === 'Identifier' &&
      node.callee.callee.name === 'createRequire'));

// A name inside a type, or a property key, refers to no value.
const namesNoValue = (node, parent) =>
  (parent?.type?.startsWith('TS') && !parent.type.endsWith('Expression')) ||
  (parent?.key === node && !parent.computed && !parent.shorthand);

// A loader that is not called where it is named, such as `names.map(require)`,
// loads modules the import walk cannot follow.
export const passesRequire = (node, ancestors) => {
  const parent = ancestors.at(-1);

  if (isRequireMember(node)) {
    return !(parent?.type === 'CallExpression' && parent.callee === node);
  }
  if (node.type !== 'Identifier' || node.name !== 'require') return false;
  if (parent?.type === 'CallExpression' && parent.callee === node) {
    return false;
  }
  if (isMember(parent)) {
    return (
      parent.object === node &&
      !['cache', 'main', 'resolve'].includes(propertyName(parent))
    );
  }

  return !(
    (parent?.type === 'UnaryExpression' && parent.operator === 'typeof') ||
    (parent?.type === 'VariableDeclarator' && parent.id === node) ||
    namesNoValue(node, parent)
  );
};

export const isRegistry = (node) =>
  isMember(node) &&
  ((propertyName(node) === 'cache' &&
    ((node.object.type === 'Identifier' && node.object.name === 'require') ||
      (node.object.type === 'CallExpression' &&
        node.object.callee.type === 'Identifier' &&
        node.object.callee.name === 'createRequire'))) ||
    propertyName(node) === '_cache' ||
    (propertyName(node) === 'registry' &&
      node.object.type === 'Identifier' &&
      node.object.name === 'Loader'));

const isObjectKeysCall = (node) =>
  node?.type === 'CallExpression' &&
  isMember(node.callee) &&
  node.callee.object.type === 'Identifier' &&
  node.callee.object.name === 'Object' &&
  ['entries', 'keys', 'values'].includes(propertyName(node.callee));

// `lineage` runs from the program down to the registry access.
export const registryUse = (lineage) => {
  const registry = lineage.at(-1);
  let index = lineage.length - 1;

  while (
    isMember(lineage[index - 1]) &&
    lineage[index - 1].object === lineage[index]
  ) {
    index -= 1;
  }

  const top = lineage[index];
  const parent = lineage[index - 1];

  if (
    (parent?.type === 'UnaryExpression' && parent.operator === 'delete') ||
    (parent?.type === 'AssignmentExpression' && parent.left === top) ||
    (parent?.type === 'CallExpression' &&
      parent.callee === top &&
      ['clear', 'delete', 'set'].includes(propertyName(top)))
  ) {
    return evictsModules;
  }
  // Only a member read or a key listing can use the registry itself;
  // anything else hands it to code the scan cannot follow.
  if (top === registry && !isObjectKeysCall(parent)) return passesRegistry;

  return 'reads the module registry';
};

// A reference to the Bun global, or a property named Bun such as
// `globalThis.Bun`, that is not a plain member read.
export const bunUse = (node, ancestors) => {
  const parent = ancestors.at(-1);

  if (namesNoValue(node, parent)) return undefined;

  const isProperty = isMember(parent) && parent.property === node;

  if (isProperty && parent.computed) return undefined;

  const reference = isProperty ? parent : node;
  const user = isProperty ? ancestors.at(-2) : parent;

  if (user?.type === 'UnaryExpression' && user.operator === 'typeof') {
    return undefined;
  }
  if (isMember(user) && user.object === reference) {
    const member = propertyName(user);

    return plainBunMembers.has(member)
      ? undefined
      : `uses Bun.${member ?? '[…]'}`;
  }

  return 'uses the Bun global';
};

const isInMemorySqliteFilename = (node) =>
  (node?.type === 'StringLiteral' && node.value === ':memory:') ||
  (node?.type === 'TemplateLiteral' &&
    node.expressions.length === 0 &&
    node.quasis[0].value.cooked === ':memory:');

const isInMemorySqliteArgs = (args) =>
  args.length === 0 || isInMemorySqliteFilename(args[0]);

const importedName = (specifier) =>
  specifier.imported.type === 'Identifier'
    ? specifier.imported.name
    : specifier.imported.value;

const isInMemorySqliteUse = (node, ancestors) => {
  const parent = ancestors.at(-1);
  const grandparent = ancestors.at(-2);

  if (
    parent?.type === 'ImportSpecifier' ||
    parent?.type === 'ImportDefaultSpecifier' ||
    namesNoValue(node, parent) ||
    (isMember(parent) && !parent.computed && parent.property === node) ||
    (parent?.type === 'ExportSpecifier' &&
      (parent.exportKind === 'type' || grandparent?.exportKind === 'type')) ||
    (parent?.type === 'UnaryExpression' && parent.operator === 'typeof') ||
    (parent?.type === 'BinaryExpression' &&
      parent.operator === 'instanceof' &&
      parent.right === node)
  ) {
    return true;
  }

  if (parent?.type === 'NewExpression' && parent.callee === node) {
    return isInMemorySqliteArgs(parent.arguments);
  }

  if (
    isMember(parent) &&
    parent.object === node &&
    grandparent?.type === 'CallExpression' &&
    grandparent.callee === parent
  ) {
    const member = propertyName(parent);

    if (member === 'open') return isInMemorySqliteArgs(grandparent.arguments);
    if (member === 'deserialize') return true;
  }

  return false;
};

export const collectSqliteDatabases = (statements, effects) => {
  const sqliteDatabases = new Set();
  for (const statement of statements) {
    if (
      statement.type !== 'ImportDeclaration' ||
      statement.importKind === 'type' ||
      literalSpecifier(statement.source) !== 'bun:sqlite'
    ) {
      continue;
    }

    if (statement.specifiers.length === 0) {
      effects.add('loads bun:sqlite');
      continue;
    }

    for (const specifier of statement.specifiers) {
      if (specifier.importKind === 'type') continue;
      if (specifier.type === 'ImportDefaultSpecifier') {
        sqliteDatabases.add(specifier.local.name);
      } else if (specifier.type === 'ImportSpecifier') {
        const name = importedName(specifier);

        if (name === 'Database') {
          sqliteDatabases.add(specifier.local.name);
        } else if (!plainSqliteExports.has(name)) {
          effects.add('loads bun:sqlite');
        }
      } else {
        effects.add('loads bun:sqlite');
      }
    }
  }
  return sqliteDatabases;
};

export const hasSqliteFileEffect = (node, ancestors, sqliteDatabases) =>
  (node.type === 'Identifier' &&
    sqliteDatabases.has(node.name) &&
    !isInMemorySqliteUse(node, ancestors)) ||
  (isMember(node) &&
    (propertyName(node) === 'loadExtension' ||
      (node.computed &&
        node.property?.type === 'StringLiteral' &&
        node.property.value === 'loadExtension'))) ||
  (node.type === 'StringLiteral' && sqliteFileSqlPattern.test(node.value)) ||
  (node.type === 'TemplateElement' &&
    sqliteFileSqlPattern.test(node.value.cooked ?? node.value.raw));
