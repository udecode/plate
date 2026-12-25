import { collectLocalModuleCallableNames } from './doc-contracts-callables.mjs';
import {
  getMakerOptionKeys,
  readInvalidInitialValueReason,
  readMakerOptionProperties,
  readSchemaIdentity,
} from './doc-contracts-maker-options.mjs';
import {
  createIssue,
  getObjectProperty,
  getStaticExpressionPath,
  unwrapTypedExpression,
} from './doc-contracts-syntax.mjs';

export const makerNamePattern =
  /\b(?:createEditor|useCreateEditor|useEditor)\b/;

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
const unknownBinding =
  'the check cannot tell which binding of this maker name the call reads, so its options are unchecked';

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
