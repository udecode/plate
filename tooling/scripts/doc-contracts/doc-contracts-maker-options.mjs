import { existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import {
  getObjectProperty,
  getPropertyName,
  getStaticFunctionResult,
  isFunction,
  parseSourceModule,
  readStaticKey,
  toPosixPath,
  unwrapTypedExpression,
} from './doc-contracts-syntax.mjs';

const makerOptionKeySources = {
  plate: {
    exportName: 'CreateEditorOptions',
    file: 'packages/platejs/src/subpaths/editor/react/index.ts',
    label: "Plate's headless createEditor",
  },
  plateReact: {
    exportName: 'CreateEditorOptions',
    file: 'packages/platejs/src/subpaths/editor/react/index.ts',
    label: "Plate's React createEditor or useCreateEditor",
  },
  plite: {
    exportName: 'CreateEditorOptions',
    file: 'packages/platejs/src/subpaths/editor/react/index.ts',
    label: "Plate's headless createEditor",
  },
  pliteReact: {
    exportName: 'CreateEditorOptions',
    file: 'packages/platejs/src/subpaths/editor/react/index.ts',
    label: "Plate's React createEditor or useCreateEditor",
  },
};

const sourceModuleExtensions = ['.ts', '/index.ts'];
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

export const getMakerOptionKeys = (repoRoot) => {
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

// A plain `__proto__: value` entry sets the object's prototype and adds no own key.
const setsPrototype = (property) =>
  property.type === 'ObjectProperty' &&
  !property.computed &&
  !property.shorthand &&
  readStaticKey(property) === '__proto__';

export const readMakerOptionProperties = (
  node,
  fenceNames,
  seen = new Set()
) => {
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

export const readInvalidInitialValueReason = (property) => {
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

export const readSchemaIdentity = (schemaProperty) => {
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
