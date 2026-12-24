import { internalPliteContractTypeSymbols } from '../plite-internal-symbols.mjs';
import {
  collectLocalModuleCallableNames,
  createIssue,
  getObjectProperty,
  getPropertyName,
  getStaticExpressionPath,
  getStaticFunctionResult,
  getTypeArgCount,
  isFullyResolvedStaticDocObject,
  isFunction,
  readCallChainRootName,
  readMemberCallName,
  resolveStaticDocObjectProperties,
  unwrapTypedExpression,
  visit,
} from './doc-contracts-ast.mjs';

const pluginFactoryNamePattern = /^define(?:BasePlugin|Plugin)$/;
const plitePluginNamePattern = /^define.*Plugin$/;
const pluginDescriptorOwnerPathPattern =
  /(?:^|\.)(?:editor|plugin|[A-Za-z_$][\w$]*Plugin)$/;
const prefixedOnListenerPattern = /^on[A-Z]/;
const pliteModulePattern = /^plitejs(?:\/|$)/;
const pliteReactModulePattern = /^(?:platejs|plitejs)\/react$/;
const pliteRootModulePattern = /^(?:platejs|plitejs)$/;
const privatePliteModulePattern = /^(?:platejs|plitejs)\/internal(?:\/|$)/;
const publicCoreModulePattern =
  /^(?:@platejs\/core(?:\/react|\/static)?|platejs(?:\/react|\/static)?)$/;
const headlessPluginModulePattern = /^(?:@platejs\/core|platejs)$/;
const reactPluginModulePattern = /^(?:@platejs\/core\/react|platejs\/react)$/;
const plateModulePattern = /^(?:platejs|@platejs\/)/;

const internalCoreContractTypeSymbols = new Set([
  'InternalDefinitionOf',
  'InternalPluginDefinitionOf',
  'PluginDefinitionCarrier',
  'StaticPluginTypeLambda',
]);
const contextualConfigureKeys = new Set([
  'initialState',
  'on',
  'override',
  'render',
  'shortcuts',
  'slots',
]);
const deletedPluginBuilderMethods = new Set([
  'clone',
  'extendApi',
  'extendCodecs',
  'extendEditorApi',
  'extendExtension',
  'extendHtmlCodec',
  'extendSelectors',
  'extendTx',
  'extendTxGroup',
  'withComponent',
]);
const pluginAuthoringMethods = new Set([
  'configure',
  'configurePlugin',
  'extend',
  'extendPlugin',
  ...deletedPluginBuilderMethods,
]);
const deletedPlatePluginDefinitionKeys = new Set([
  'clipboard',
  'codecs',
  'config',
  'extension',
  'handlers',
  'pluginApi',
  'targetPluginKeys',
  'tx',
  'validateConfiguration',
]);
const deletedPluginContractSymbols = new Set(['InferConfig']);
const factoryOnlyCapabilityKeys = new Set([
  'api',
  'commands',
  'read',
  'readMiddleware',
  'update',
]);
const staleCapabilityFactoryContextBindings = new Set([
  'editorApi',
  'editorReads',
  'editorTransforms',
  'pluginApi',
  'pluginReads',
  'pluginTransforms',
]);
const PLITE_CONFIG_CONTEXT_KEYS = new Set([
  'activate',
  'api',
  'schema',
  'validate',
]);
const CAPABILITY_FACTORY_CONTEXT_KEYS = new Set(['api', 'read', 'update']);
const legacyV53ElementTypes = new Map([
  ['a', '"link"'],
  ['code_block', '"codeBlock"'],
  ['code_line', '"codeBlock" (newline-delimited text)'],
  ['column_group', '"columnGroup"'],
  ['h1', '"heading" with level: 1'],
  ['h2', '"heading" with level: 2'],
  ['h3', '"heading" with level: 3'],
  ['h4', '"heading" with level: 4'],
  ['h5', '"heading" with level: 5'],
  ['h6', '"heading" with level: 6'],
  ['hr', '"horizontalRule"'],
  ['img', '"image"'],
  ['inline_equation', '"inlineEquation"'],
  ['media_embed', '"mediaEmbed"'],
  ['p', '"paragraph"'],
  ['td', '"tableCell"'],
  ['th', '"tableCell" with header: true'],
  ['tr', '"tableRow"'],
]);
const migrationDocPattern = /(?:^|\/)migration(?:-v\d+\.mdx|\/)/;
const dontFenceMetaPattern = /\bdont\b/;

const collectFenceDefinedPluginTypes = (ast) => {
  const names = new Set();
  visit(ast, (node) => {
    if (
      node.type === 'CallExpression' &&
      node.callee?.type === 'Identifier' &&
      pluginFactoryNamePattern.test(node.callee.name)
    ) {
      const first = node.arguments[0];
      if (first?.type === 'StringLiteral') {
        names.add(first.value);
      } else if (first?.type === 'ObjectExpression') {
        const keyProp = getObjectProperty(first, 'key')?.value;
        if (keyProp?.type === 'StringLiteral') {
          names.add(keyProp.value);
        }
      }
    }
  });
  return names;
};

const isInsideSchemaOverride = (ancestors) =>
  ancestors.some(
    (ancestor) =>
      ancestor?.type === 'CallExpression' &&
      readMemberCallName(ancestor) === 'override' &&
      getStaticExpressionPath(ancestor.callee?.object) === 'schema'
  );

const getPropOrMethodKey = (property) =>
  property.type === 'ObjectProperty' || property.type === 'ObjectMethod'
    ? getPropertyName(property.key)
    : undefined;

const getCallbackObjectPatternBindings = (property, paramIndex) => {
  const callback =
    property.type === 'ObjectMethod'
      ? property
      : isFunction(unwrapTypedExpression(property.value))
        ? unwrapTypedExpression(property.value)
        : undefined;
  const parameter = callback?.params[paramIndex];

  return parameter?.type === 'ObjectPattern' ? parameter.properties : [];
};

const containsDefinitionOfType = (node) => {
  const value =
    node?.type === 'TSParenthesizedType' ? node.typeAnnotation : node;

  return (
    value?.type === 'TSTypeReference' &&
    value.typeName?.type === 'Identifier' &&
    value.typeName.name === 'DefinitionOf'
  );
};

const isDirectDefinitionOfDescriptor = (node) => {
  const value =
    node?.type === 'TSParenthesizedType' ? node.typeAnnotation : node;
  const parameter = value?.typeParameters?.params?.[0];

  return (
    containsDefinitionOfType(value) &&
    parameter?.type === 'TSTypeQuery' &&
    parameter.exprName?.type === 'Identifier'
  );
};

const isForeignStoreSelectorPlugin = (node) =>
  readMemberCallName(node) === 'extendSelectors' &&
  readCallChainRootName(node) === 'createZustandStore';

const isStaticCapabilityDeclaration = (property) =>
  property?.type === 'ObjectProperty' &&
  property.value?.type === 'ObjectExpression';

const getCapabilityFactoryParameterCount = (property) => {
  if (property?.type === 'ObjectMethod') return property.params.length;
  if (property?.type === 'ObjectProperty' && isFunction(property.value)) {
    return property.value.params.length;
  }

  return undefined;
};

const isDefineFormatsCall = (property) => {
  if (property?.type !== 'ObjectProperty') return false;
  let value = unwrapTypedExpression(property.value);

  if (isFunction(value)) {
    value = unwrapTypedExpression(getStaticFunctionResult(value));
  }

  return (
    value?.type === 'CallExpression' &&
    value.callee.type === 'Identifier' &&
    value.callee.name === 'defineFormats'
  );
};

const isSchemaApiCall = (node, method) =>
  node?.type === 'CallExpression' &&
  node.callee.type === 'MemberExpression' &&
  !node.callee.computed &&
  getPropertyName(node.callee.property) === method &&
  node.callee.object.type === 'MemberExpression' &&
  getPropertyName(node.callee.object.property) === 'schema';

const hasContentOrVoid = (element) =>
  element.properties.some(
    (property) =>
      property.type === 'SpreadElement' ||
      ['content', 'void'].includes(getPropertyName(property.key))
  );

const getStaticPliteElementMap = (node) => {
  if (
    node?.type !== 'CallExpression' ||
    node.callee.type !== 'Identifier' ||
    (node.callee.name !== 'defineEditorSchema' &&
      !plitePluginNamePattern.test(node.callee.name))
  ) {
    return undefined;
  }

  const declaration = node.arguments[1];

  if (declaration?.type !== 'ObjectExpression') return undefined;

  const schema =
    node.callee.name === 'defineEditorSchema'
      ? declaration
      : getObjectProperty(declaration, 'schema')?.value;

  if (schema?.type !== 'ObjectExpression') return undefined;

  const elements = getObjectProperty(schema, 'elements')?.value;

  return elements?.type === 'ObjectExpression' ? elements : undefined;
};

const inspectContextualConfigure = (callback) => {
  const body = unwrapTypedExpression(callback?.body);

  if (body?.type === 'ObjectExpression') {
    return { invalidReturns: [], properties: body.properties };
  }
  if (body?.type !== 'BlockStatement') {
    return { invalidReturns: [body ?? callback], properties: [] };
  }

  const invalidReturns = [];
  const properties = [];
  let returnCount = 0;
  const visitReturns = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node !== body && isFunction(node)) return;
    if (node.type === 'ReturnStatement') {
      const value = unwrapTypedExpression(node.argument);

      returnCount += 1;
      if (value?.type === 'ObjectExpression') {
        properties.push(...value.properties);
      } else {
        invalidReturns.push(value ?? node);
      }

      return;
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        for (const child of value) visitReturns(child);
      } else {
        visitReturns(value);
      }
    }
  };

  visitReturns(body);
  if (returnCount === 0) invalidReturns.push(callback);

  return { invalidReturns, properties };
};

export const createPluginAuditor = ({
  ast,
  fence,
  file,
  issues,
  staticValueBindings,
}) => {
  const report = (node, reason) =>
    issues.push(createIssue(file, fence, node, reason));
  const localPlitePluginCreatorNames = collectLocalModuleCallableNames(ast, {
    allowOptionalCall: false,
    exportedName: 'definePlugin',
    modulePattern: pliteModulePattern,
    trackAssignments: true,
  });
  const localHeadlessPluginCreatorNames = collectLocalModuleCallableNames(ast, {
    exportedName: 'definePlugin',
    modulePattern: headlessPluginModulePattern,
  });
  const localReactPluginCreatorNames = collectLocalModuleCallableNames(ast, {
    exportedName: 'definePlugin',
    modulePattern: reactPluginModulePattern,
  });
  const localReactFactoryNames = collectLocalModuleCallableNames(ast, {
    exportedName: 'react',
    modulePattern: pliteReactModulePattern,
  });
  const getAuthorProperties = (value) =>
    resolveStaticDocObjectProperties(value, staticValueBindings);
  const checkLegacyV53ElementTypes =
    !file.endsWith('.cn.mdx') &&
    !migrationDocPattern.test(file) &&
    !dontFenceMetaPattern.test(fence.meta ?? '') &&
    !fence.code.includes('migrateV54');
  const fenceDefinedPluginTypes = checkLegacyV53ElementTypes
    ? collectFenceDefinedPluginTypes(ast)
    : undefined;

  const auditAuthorProperties = (
    value,
    {
      checkFactoryApi = true,
      checkFormats = false,
      checkPliteConfig = false,
      deletedKeys,
      flavor,
      forbidApi = false,
      forbidHeadlessComponent = false,
      forbidKey = false,
    }
  ) => {
    for (const property of getAuthorProperties(value)) {
      const key = getPropOrMethodKey(property);

      if (property.type === 'ObjectProperty' && key === 'on') {
        for (const handler of getAuthorProperties(property.value)) {
          const handlerName = getPropOrMethodKey(handler);

          if (prefixedOnListenerPattern.test(handlerName ?? '')) {
            report(
              handler,
              `plugin on listeners are prefixless; use ${handlerName[2].toLowerCase()}${handlerName.slice(3)}`
            );
          }
        }
      }

      if (checkPliteConfig && key && PLITE_CONFIG_CONTEXT_KEYS.has(key)) {
        for (const binding of getCallbackObjectPatternBindings(
          property,
          key === 'activate' ? 1 : 0
        )) {
          if (
            binding.type === 'ObjectProperty' &&
            getPropertyName(binding.key) === 'config'
          ) {
            report(
              binding,
              'final Plite schema/API/activation/validation contexts have no config'
            );
          }
        }
      }

      if (key && CAPABILITY_FACTORY_CONTEXT_KEYS.has(key)) {
        for (const binding of getCallbackObjectPatternBindings(property, 0)) {
          const bindingName =
            binding.type === 'ObjectProperty'
              ? getPropertyName(binding.key)
              : undefined;

          if (
            bindingName &&
            staleCapabilityFactoryContextBindings.has(bindingName)
          ) {
            report(
              binding,
              `stale ${key} factory context binding ${bindingName}`
            );
          }
        }
      }

      if (forbidKey && key === 'key') {
        report(property, 'Plate plugin identity uses name instead of key');
      }
      if (key && deletedKeys.has(key)) {
        report(property, `deleted ${flavor} plugin definition field ${key}`);
      }
      if (forbidApi && key === 'api') {
        report(
          property,
          'plugin api is an author factory and cannot be configured'
        );
      }
      if (
        checkFactoryApi &&
        key &&
        factoryOnlyCapabilityKeys.has(key) &&
        isStaticCapabilityDeclaration(property)
      ) {
        report(property, `plugin ${key} must be declared as a factory`);
      }
      if (
        checkFactoryApi &&
        key === 'api' &&
        (getCapabilityFactoryParameterCount(property) ?? 0) > 1
      ) {
        report(property, 'plugin api factory receives one context object');
      }
      if (forbidHeadlessComponent && key === 'component') {
        report(
          property,
          'root-level component is available only in definePlugin'
        );
      }
      if (checkFormats && key === 'formats' && !isDefineFormatsCall(property)) {
        report(
          property,
          'plugin format declarations must use the context-bound defineFormats(...) helper'
        );
      }
    }
  };

  const auditImportDeclaration = (node) => {
    const source = node.source.value;

    if (privatePliteModulePattern.test(source)) {
      report(node, `${source} is not a public package entrypoint`);
    }
    const checkSpecifiers = (symbolSet, messageFor) => {
      for (const specifier of node.specifiers) {
        const importedName =
          specifier.type === 'ImportSpecifier'
            ? getPropertyName(specifier.imported)
            : undefined;

        if (symbolSet.has(importedName)) {
          report(specifier, messageFor(importedName));
        }
      }
    };

    if (pliteRootModulePattern.test(source)) {
      checkSpecifiers(
        internalPliteContractTypeSymbols,
        (name) =>
          `${name} is internal dependency typing and cannot be imported from the public editor root`
      );
    }
    if (publicCoreModulePattern.test(source)) {
      checkSpecifiers(
        internalCoreContractTypeSymbols,
        (name) =>
          `${name} is internal Core author-to-canonical typing and cannot be imported from a public entrypoint`
      );
    }
  };

  return {
    auditBeforeMaker(node, ancestors) {
      if (
        checkLegacyV53ElementTypes &&
        node.type === 'ObjectProperty' &&
        getPropertyName(node.key) === 'type' &&
        node.value?.type === 'StringLiteral'
      ) {
        const replacement = legacyV53ElementTypes.get(node.value.value);

        if (
          replacement &&
          !fenceDefinedPluginTypes.has(node.value.value) &&
          !isInsideSchemaOverride(ancestors)
        ) {
          report(
            node.value,
            `legacy v53 element type "${node.value.value}"; use ${replacement} in v54`
          );
        }
      }

      if (
        node.type === 'TSTypeAliasDeclaration' &&
        containsDefinitionOfType(node.typeAnnotation) &&
        (!node.id.name.endsWith('Definition') ||
          (isDirectDefinitionOfDescriptor(node.typeAnnotation) &&
            node.id.name.endsWith('PluginDefinition')))
      ) {
        report(
          node.id,
          'aliases derived with DefinitionOf use FooDefinition, never FooPluginDefinition'
        );
      }

      if (
        node.type === 'TSTypeReference' &&
        node.typeName?.type === 'Identifier'
      ) {
        if (node.typeName.name === 'Plugin' && getTypeArgCount(node) > 1) {
          report(
            node,
            'Plugin exposes one public Definition generic; transitive dependency requirements stay private'
          );
        }
        if (
          node.typeName.name === 'PluginDependencyReference' &&
          getTypeArgCount(node) > 0
        ) {
          report(
            node,
            'PluginDependencyReference is a shallow non-generic root identity; capability/provider contracts stay internal'
          );
        }
      }

      if (node.type === 'ImportDeclaration') {
        auditImportDeclaration(node);
      }

      if (localReactFactoryNames.hasCall(node)) {
        const options = node.arguments.length === 1 ? node.arguments[0] : null;
        const properties = options ? getAuthorProperties(options) : [];
        const propertyNames = properties.map(getPropOrMethodKey);

        if (
          properties.length !== 1 ||
          propertyNames[0] !== 'dom' ||
          node.arguments.length !== 1 ||
          !isFullyResolvedStaticDocObject(options, staticValueBindings)
        ) {
          report(
            node,
            'react requires exactly one { dom } object containing the exact DOM descriptor'
          );
        }
      }

      if (
        node.type === 'Identifier' &&
        deletedPluginContractSymbols.has(node.name) &&
        ((ancestors.at(-1)?.type === 'TSTypeReference' &&
          ancestors.at(-1).typeName === node) ||
          (ancestors.at(-1)?.type === 'ImportSpecifier' &&
            plateModulePattern.test(ancestors.at(-2)?.source?.value ?? '') &&
            (ancestors.at(-1).imported === node ||
              ancestors.at(-1).local === node)))
      ) {
        report(
          node,
          `deleted Plate plugin contract symbol ${node.name}; use DefinitionOf`
        );
      }

      const memberCallName = readMemberCallName(node);
      const memberCallOwner =
        node?.callee?.type === 'MemberExpression'
          ? unwrapTypedExpression(node.callee.object)
          : undefined;
      const memberCallOwnerPath = getStaticExpressionPath(memberCallOwner);
      const callsLikelyPluginBuilder =
        pluginDescriptorOwnerPathPattern.test(memberCallOwnerPath ?? '') ||
        pluginFactoryNamePattern.test(
          readCallChainRootName(memberCallOwner) ?? ''
        );

      if (
        memberCallName === 'assign' &&
        memberCallOwnerPath === 'Object' &&
        getStaticExpressionPath(node.arguments[0]) === 'editor.api'
      ) {
        report(
          node,
          'plugin APIs project through editor.api.<name>, not Object.assign(editor.api, extensionApi)'
        );
      }

      if (
        memberCallName &&
        deletedPluginBuilderMethods.has(memberCallName) &&
        callsLikelyPluginBuilder &&
        !isForeignStoreSelectorPlugin(node)
      ) {
        report(
          node,
          memberCallName === 'withComponent'
            ? 'deleted plugin builder .withComponent(); use root-level component'
            : `deleted plugin builder .${memberCallName}(); use constructor fields or .extend() when context is required`
        );
      }

      if (memberCallName === 'getApi' && memberCallOwnerPath === 'editor') {
        report(
          node,
          'plugin APIs use standalone AX function exports from platejs or its feature subpaths'
        );
      }

      if (memberCallName === 'extend') {
        auditAuthorProperties(node.arguments[0], {
          checkFormats: true,
          deletedKeys: deletedPlatePluginDefinitionKeys,
          flavor: 'Plate',
        });
      }

      if (memberCallName === 'configure') {
        auditAuthorProperties(node.arguments[0], {
          checkFactoryApi: false,
          deletedKeys: deletedPlatePluginDefinitionKeys,
          flavor: 'Plate',
          forbidApi: true,
        });
      }

      const isPlitePluginCreator = localPlitePluginCreatorNames.hasCall(node);
      const isHeadlessPluginCreator =
        localHeadlessPluginCreatorNames.hasCall(node);
      const isReactPluginCreator =
        localReactPluginCreatorNames.hasCall(node) ||
        (node.type === 'CallExpression' &&
          node.callee.type === 'Identifier' &&
          node.callee.name === 'definePlugin' &&
          !isPlitePluginCreator &&
          !isHeadlessPluginCreator);

      if (
        isPlitePluginCreator ||
        isHeadlessPluginCreator ||
        isReactPluginCreator
      ) {
        if (node.arguments.length !== 1) {
          report(
            node,
            `${node.callee.name} requires a single { key, build } options object`
          );
        }
        const specArg = node.arguments[0];
        if (specArg?.type === 'ObjectExpression') {
          if (!getObjectProperty(specArg, 'key')) {
            report(specArg, 'definePlugin requires a non-empty key property');
          }
          if (!getObjectProperty(specArg, 'build')) {
            report(
              specArg,
              'definePlugin requires a build() function returning facets/overrides'
            );
          }
          auditAuthorProperties(specArg, {
            checkFormats: false,
            deletedKeys: deletedPlatePluginDefinitionKeys,
            flavor: isPlitePluginCreator ? 'Plite' : 'Plate',
          });
        }
      }

      if (
        node.type === 'ObjectProperty' &&
        getPropertyName(node.key) === 'render' &&
        node.value?.type === 'ObjectExpression'
      ) {
        const nodeComponent = getObjectProperty(node.value, 'node');

        if (nodeComponent) {
          report(
            nodeComponent,
            'plugin node components must use root-level component instead of render.node authoring'
          );
        }
      }

      if (
        memberCallName &&
        pluginAuthoringMethods.has(memberCallName) &&
        readMemberCallName(memberCallOwner) === 'configure'
      ) {
        report(node, 'configure must be the final plugin authoring call');
      }

      const pliteElements = getStaticPliteElementMap(node);

      for (const elementProperty of pliteElements?.properties ?? []) {
        if (
          elementProperty.type === 'SpreadElement' ||
          elementProperty.value?.type !== 'ObjectExpression' ||
          hasContentOrVoid(elementProperty.value)
        ) {
          continue;
        }
        report(
          elementProperty,
          'non-void element schema requires explicit content'
        );
      }

      if (isSchemaApiCall(node, 'property')) {
        const query = unwrapTypedExpression(node.arguments[0]);
        const key = getObjectProperty(query, 'key')?.value;
        const placement = getObjectProperty(query, 'placement')?.value;
        const type = getObjectProperty(query, 'type')?.value;

        if (
          key?.type === 'StringLiteral' &&
          placement?.type === 'StringLiteral' &&
          type?.type === 'StringLiteral'
        ) {
          report(
            query,
            'known schema property context uses a typed handle instead of raw literals'
          );
        }
      }

      if (memberCallName === 'configure' && isFunction(node.arguments[0])) {
        const inspection = inspectContextualConfigure(node.arguments[0]);

        for (const invalidReturn of inspection.invalidReturns) {
          report(
            invalidReturn,
            'contextual plugin configure callbacks must return an explicit object'
          );
        }
        for (const property of inspection.properties) {
          const key =
            property.type === 'SpreadElement'
              ? undefined
              : getPropertyName(property.key);

          if (!key || !contextualConfigureKeys.has(key)) {
            report(
              property,
              'contextual plugin configure only accepts explicit initialState, on, override, render, shortcuts, and slots overrides'
            );
          }
        }
      }
    },

    auditPluginSchemaElement(node) {
      if (
        node?.type !== 'CallExpression' ||
        node.callee.type !== 'Identifier'
      ) {
        return;
      }

      let schemaValue;
      if (node.callee.name === 'schemaContribution') {
        schemaValue = node.arguments[0];
      } else if (pluginFactoryNamePattern.test(node.callee.name)) {
        const declaration = node.arguments[1];
        if (declaration?.type !== 'ObjectExpression') return;
        schemaValue = getObjectProperty(declaration, 'schema')?.value;
      } else {
        return;
      }

      if (schemaValue?.type !== 'ObjectExpression') return;

      const elementProperty = getObjectProperty(schemaValue, 'element');
      const element = elementProperty?.value;

      if (element?.type === 'ObjectExpression' && !hasContentOrVoid(element)) {
        report(
          elementProperty,
          'non-void element schema requires explicit content'
        );
      }
    },
  };
};
