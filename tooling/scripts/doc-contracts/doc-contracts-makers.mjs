import { existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import {
  collectLocalModuleCallableNames,
  createIssue,
  getObjectProperty,
  getPropertyName,
  getStaticExpressionPath,
  getStaticFunctionResult,
  isFunction,
  parseSourceModule,
  readStaticKey,
  toPosixPath,
  unwrapTypedExpression,
} from './doc-contracts-ast.mjs';

export const makerNamePattern =
  /\b(?:createEditor|useCreateEditor|useEditor)\b/;

const makerOptionKeySources = {
  plate: {
    exportName: 'CreateEditorOptions',
    file: 'packages/platejs/src/subpaths/react/editor.ts',
    label: "Plate's headless createEditor",
  },
  plateReact: {
    exportName: 'CreateEditorOptions',
    file: 'packages/platejs/src/subpaths/react/editor.ts',
    label: "Plate's React createEditor or useCreateEditor",
  },
  plite: {
    exportName: 'CreateEditorOptions',
    file: 'packages/platejs/src/subpaths/react/editor.ts',
    label: "Plate's headless createEditor",
  },
  pliteReact: {
    exportName: 'CreateEditorOptions',
    file: 'packages/platejs/src/subpaths/react/editor.ts',
    label: "Plate's React createEditor or useCreateEditor",
  },
};

const importedMakers = [
  { exportedName: 'createEditor', modulePattern: /^platejs$/, set: 'plate' },
  {
    exportedName: 'createEditor',
    modulePattern: /^platejs\/react$/,
    set: 'plateReact',
  },
  {
    exportedName: 'useCreateEditor',
    modulePattern: /^platejs\/react$/,
    set: 'plateReact',
  },
  { exportedName: 'createEditor', modulePattern: /^plitejs$/, set: 'plite' },
  {
    exportedName: 'createEditor',
    modulePattern: /^plitejs\/react$/,
    set: 'pliteReact',
  },
  {
    exportedName: 'useCreateEditor',
    modulePattern: /^plitejs\/react$/,
    set: 'pliteReact',
  },
];

const importedOptionlessContextHooks = [
  { exportedName: 'useEditor', modulePattern: /^(?:platejs|plitejs)\/react$/ },
  {
    exportedName: 'useOptionalEditor',
    modulePattern: /^(?:platejs|plitejs)\/react$/,
  },
];

const unimportedOptionlessContextHooks = new Set([
  'useEditor',
  'useOptionalEditor',
]);

const widestSetByPageLibrary = {
  plate: { createEditor: 'plateReact', useCreateEditor: 'plateReact' },
  plite: { createEditor: 'pliteReact', useCreateEditor: 'pliteReact' },
};

const plitePagePattern =
  /^(?:content\/docs\/plite\/|packages\/plitejs\/README\.md$)/;
const sourceModuleExtensions = ['.ts', '/index.ts'];
const unknownBinding =
  'the check cannot tell which binding of this maker name the call reads, so its options are unchecked';
const PRIMITIVE_INITIAL_VALUE_TYPES = new Set([
  'BigIntLiteral',
  'BooleanLiteral',
  'DecimalLiteral',
  'NumericLiteral',
  'RegExpLiteral',
  'StringLiteral',
]);

const findTopLevelConstDeclarator = (ast, name, { requireExport }) =>
  ast.program.body
    .flatMap((statement) => {
      if (
        statement.type === 'ExportNamedDeclaration' &&
        statement.declaration?.type === 'VariableDeclaration' &&
        statement.declaration.kind === 'const'
      ) {
        return statement.declaration.declarations;
      }
      if (
        !requireExport &&
        statement.type === 'VariableDeclaration' &&
        statement.kind === 'const'
      ) {
        return statement.declarations;
      }

      return [];
    })
    .find(
      (candidate) =>
        candidate.id?.type === 'Identifier' && candidate.id.name === name
    );

const readOptionKeys = (
  repoRoot,
  filePath,
  exportName,
  { ast, requireExport = true, seen = new Set() } = {}
) => {
  const resolvedPath = resolve(filePath);
  const file = toPosixPath(relative(repoRoot, resolvedPath));
  const fail = (reason) => {
    throw new Error(
      `cannot read editor option keys ${exportName} from ${file}: ${reason}`
    );
  };
  const visitKey = `${resolvedPath}#${exportName}`;

  if (seen.has(visitKey)) fail(`circular spread of ${exportName}`);

  const nextSeen = new Set(seen);

  nextSeen.add(visitKey);

  const moduleAst = ast ?? parseSourceModule(resolvedPath);
  const iface = moduleAst.program.body
    .map((statement) =>
      statement.type === 'ExportNamedDeclaration'
        ? statement.declaration
        : statement
    )
    .find(
      (decl) =>
        decl?.type === 'TSInterfaceDeclaration' && decl.id?.name === exportName
    );
  if (iface) {
    const keys = [];
    for (const member of iface.body.body) {
      if (member.type === 'TSPropertySignature' && !member.computed) {
        const key = getPropertyName(member.key);
        if (key) keys.push(key);
      }
    }
    return [
      ...new Set([
        ...keys,
        'clipboardFormatKey',
        'lifecycleErrorSink',
        'maxLength',
        'schema',
        'unknownRecords',
      ]),
    ];
  }
  const declarator = findTopLevelConstDeclarator(moduleAst, exportName, {
    requireExport,
  });
  const keys = unwrapTypedExpression(declarator?.init);

  if (keys?.type !== 'ObjectExpression') {
    fail(
      requireExport
        ? 'no exported object literal by that name'
        : 'no const object literal by that name'
    );
  }

  return keys.properties.flatMap((property) => {
    if (property.type !== 'SpreadElement') {
      const key = property.computed ? undefined : getPropertyName(property.key);

      return key ?? fail('a key is not a plain name');
    }
    if (property.argument?.type !== 'Identifier') {
      fail('a spread is not a plain identifier');
    }

    const { name } = property.argument;

    if (
      findTopLevelConstDeclarator(moduleAst, name, { requireExport: false })
    ) {
      return readOptionKeys(repoRoot, resolvedPath, name, {
        ast: moduleAst,
        requireExport: false,
        seen: nextSeen,
      });
    }

    const imported = moduleAst.program.body
      .filter((statement) => statement.type === 'ImportDeclaration')
      .flatMap((statement) =>
        statement.specifiers.map((specifier) => ({ specifier, statement }))
      )
      .find(
        ({ specifier }) =>
          specifier.type === 'ImportSpecifier' && specifier.local.name === name
      );

    if (!imported?.statement.source.value.startsWith('.')) {
      fail(
        `its spread of ${name} is neither a same-file const nor a relative import`
      );
    }

    const base = resolve(
      dirname(resolvedPath),
      imported.statement.source.value
    );
    const target = sourceModuleExtensions
      .map((extension) => base + extension)
      .find(existsSync);

    if (!target) fail(`cannot find the module ${name} comes from`);

    return readOptionKeys(
      repoRoot,
      target,
      getPropertyName(imported.specifier.imported),
      { seen: nextSeen }
    );
  });
};

const makerOptionKeysCache = new Map();

const getMakerOptionKeys = (repoRoot) => {
  let cached = makerOptionKeysCache.get(repoRoot);

  if (!cached) {
    cached = Object.fromEntries(
      Object.entries(makerOptionKeySources).map(
        ([set, { exportName, file, label }]) => [
          set,
          {
            keys: new Set(
              readOptionKeys(repoRoot, join(repoRoot, file), exportName)
            ),
            label,
          },
        ]
      )
    );
    makerOptionKeysCache.set(repoRoot, cached);
  }

  return cached;
};

const loadsMakerModule = (node) => {
  const source = node.arguments?.[0];

  return (
    node.type === 'CallExpression' &&
    (node.callee.type === 'Import' ||
      (node.callee.type === 'Identifier' && node.callee.name === 'require')) &&
    source?.type === 'StringLiteral' &&
    importedMakers.some(({ modulePattern }) => modulePattern.test(source.value))
  );
};

// A plain `__proto__: value` entry sets the object's prototype and adds no own key.
const setsPrototype = (property) =>
  property.type === 'ObjectProperty' &&
  !property.computed &&
  !property.shorthand &&
  readStaticKey(property) === '__proto__';

const readMakerOptionProperties = (node, fenceNames, seen = new Set()) => {
  const value = unwrapTypedExpression(node);

  if (value?.type === 'ObjectExpression') {
    if (
      value.properties.some(
        (property) => property.kind === 'get' || property.kind === 'set'
      )
    ) {
      return { complete: false, entries: [] };
    }

    const entries = [];
    let complete = true;

    for (const property of value.properties) {
      if (property.type !== 'SpreadElement') {
        const key = setsPrototype(property)
          ? undefined
          : readStaticKey(property);

        if (key === undefined) complete = false;
        else entries.push({ key, property });
        continue;
      }

      const spread = readMakerOptionProperties(
        property.argument,
        fenceNames,
        seen
      );

      complete &&= spread.complete;
      entries.push(...spread.entries);
    }

    return { complete, entries };
  }
  if (value?.type === 'Identifier' && !seen.has(value.name)) {
    const init = fenceNames.readConstObject(value.name);

    if (init) {
      return readMakerOptionProperties(
        init,
        fenceNames,
        new Set([...seen, value.name])
      );
    }
  }

  return { complete: false, entries: [] };
};

const isPromiseExpression = (node) =>
  (node?.type === 'NewExpression' &&
    node.callee.type === 'Identifier' &&
    node.callee.name === 'Promise') ||
  (node?.type === 'CallExpression' &&
    node.callee.type === 'MemberExpression' &&
    getPropertyName(node.callee.object) === 'Promise');

const readInvalidInitialValueReason = (property) => {
  if (!property) return undefined;
  const value =
    property.type === 'ObjectMethod'
      ? property
      : unwrapTypedExpression(property.value);

  if (isFunction(value)) {
    if (value.async) return 'editor initialValue callbacks must be synchronous';

    return readInvalidInitialValueReason({
      type: 'ObjectProperty',
      value: getStaticFunctionResult(value),
    });
  }
  if (isPromiseExpression(value)) {
    return 'editor initialValue cannot be a Promise; applications own async loading';
  }
  if (value?.type === 'NullLiteral') {
    return 'editor initialValue cannot be null';
  }
  if (value?.type === 'ArrayExpression' && value.elements.length === 0) {
    return 'editor initialValue must contain at least one element';
  }
  if (value && PRIMITIVE_INITIAL_VALUE_TYPES.has(value.type)) {
    return 'editor initialValue must be a document value or synchronous callback';
  }

  return undefined;
};

const readSchemaIdentity = (schemaProperty) => {
  if (!schemaProperty) return undefined;
  if (schemaProperty.shorthand) return { complete: true };

  const { value } = schemaProperty;

  if (value?.type !== 'ObjectExpression') return { complete: true };

  const id = getObjectProperty(value, 'id')?.value;
  const version = getObjectProperty(value, 'version')?.value;

  if (!id && !version) return { complete: true };

  return {
    complete:
      id?.type === 'StringLiteral' &&
      id.value.length > 0 &&
      version?.type === 'NumericLiteral',
    id: id?.type === 'StringLiteral' ? id.value : undefined,
  };
};

export const createMakerResolver = (ast, fenceNames, file) => {
  const unimportedMakers =
    widestSetByPageLibrary[plitePagePattern.test(file) ? 'plite' : 'plate'];
  const withCalls = (entries) =>
    entries.map((entry) => ({
      ...entry,
      calls: collectLocalModuleCallableNames(ast, entry),
    }));
  const makerImports = withCalls(importedMakers);
  const contextHookImports = withCalls(importedOptionlessContextHooks);
  const isRebound = ({ calls }) =>
    [...calls.names].some((name) => fenceNames.bindingCount(name) > 1);
  const resolveUnimported = (name, result) => {
    if (fenceNames.bindingCount(name) === 0 && !fenceNames.hidesBindings) {
      return result;
    }

    return fenceNames.bindsOnceAtTopLevel(name)
      ? undefined
      : { unchecked: unknownBinding };
  };

  return (node) => {
    const maker = makerImports.find(({ calls }) => calls.hasCall(node));

    if (maker) {
      return isRebound(maker) ? { unchecked: unknownBinding } : maker;
    }

    const hook = contextHookImports.find(({ calls }) => calls.hasCall(node));

    if (hook) {
      return isRebound(hook) ? { unchecked: unknownBinding } : { hook };
    }
    if (makerImports.some(({ calls }) => calls.hasUnnamedCall(node))) {
      return {
        unchecked:
          'the fence picks a maker module export by a computed key, so the call is unchecked',
      };
    }
    if (loadsMakerModule(node)) {
      return {
        unchecked:
          'the fence loads a maker module at runtime, so the check does not follow its makers',
      };
    }
    if (
      (node.type !== 'CallExpression' &&
        node.type !== 'OptionalCallExpression') ||
      node.callee.type !== 'Identifier'
    ) {
      return undefined;
    }

    const { name } = node.callee;

    if (unimportedOptionlessContextHooks.has(name)) {
      return resolveUnimported(name, { hook: { exportedName: name } });
    }
    if (Object.hasOwn(unimportedMakers, name)) {
      return resolveUnimported(name, { set: unimportedMakers[name] });
    }

    return undefined;
  };
};

export const auditMakerCall = ({
  fence,
  fenceNames,
  file,
  issues,
  maker,
  node,
  repoRoot,
  uncheckedMakerCalls,
}) => {
  if (!maker) return false;
  if (maker.unchecked) {
    uncheckedMakerCalls.push(
      createIssue(file, fence, node.callee, maker.unchecked)
    );

    return true;
  }
  if (maker.hook) {
    const argument = node.arguments.find(
      ({ type }) => type !== 'SpreadElement'
    );

    if (argument) {
      issues.push(
        createIssue(
          file,
          fence,
          argument,
          'useEditor and useOptionalEditor take no options; build the editor with useCreateEditor'
        )
      );
    } else if (node.arguments.length > 0) {
      uncheckedMakerCalls.push(
        createIssue(
          file,
          fence,
          node.arguments[0],
          'the fence spreads values into this call, so the check cannot tell whether it passes options'
        )
      );
    }

    return true;
  }

  const argument = unwrapTypedExpression(node.arguments[0]);

  if (!argument) return true;
  if (
    argument.type !== 'Identifier' &&
    argument.type !== 'SpreadElement' &&
    argument.type !== 'ObjectExpression'
  ) {
    issues.push(
      createIssue(
        file,
        fence,
        argument,
        `${getStaticExpressionPath(node.callee)} requires object options or a typed options pass-through`
      )
    );

    return true;
  }

  const { keys, label } = getMakerOptionKeys(repoRoot)[maker.set];
  const { complete, entries } =
    argument.type === 'SpreadElement'
      ? { complete: false, entries: [] }
      : readMakerOptionProperties(argument, fenceNames);

  if (!complete) {
    uncheckedMakerCalls.push(
      createIssue(
        file,
        fence,
        argument,
        'the fence does not pin down every key of these options, so they are unchecked'
      )
    );
  }
  for (const { key, property } of entries) {
    // Public examples use initialValue even when a runtime also accepts value.
    if (key === 'value' || !keys.has(key)) {
      issues.push(
        createIssue(file, fence, property, `${label} does not accept ${key}`)
      );
    }
  }
  if (argument.type !== 'ObjectExpression') return true;

  const initialValueProperty = getObjectProperty(argument, 'initialValue');
  const invalidInitialValueReason =
    readInvalidInitialValueReason(initialValueProperty);

  if (invalidInitialValueReason) {
    issues.push(
      createIssue(file, fence, initialValueProperty, invalidInitialValueReason)
    );
  }

  const schemaProperty = getObjectProperty(argument, 'schema');
  const identity = readSchemaIdentity(schemaProperty);

  if (schemaProperty && !identity?.complete) {
    issues.push(
      createIssue(
        file,
        fence,
        schemaProperty,
        'named editor schema lineages require string id and numeric version'
      )
    );
  }

  return false;
};
