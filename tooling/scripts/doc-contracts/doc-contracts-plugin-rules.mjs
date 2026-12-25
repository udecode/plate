import { internalPliteContractTypeSymbols } from '../plite-internal-symbols.mjs';
import {
  getPropertyName,
  getStaticFunctionResult,
  getTypeArgCount,
  isFunction,
  unwrapTypedExpression,
} from './doc-contracts-syntax.mjs';

const prefixedOnListenerPattern = /^on[A-Z]/;
const pliteRootModulePattern = /^(?:platejs|plitejs)$/;
const privatePliteModulePattern = /^(?:platejs|plitejs)\/internal(?:\/|$)/;
const publicCoreModulePattern =
  /^(?:@platejs\/core(?:\/react|\/static)?|platejs(?:\/react|\/static)?)$/;
const plateModulePattern = /^(?:platejs|@platejs\/)/;

const internalCoreContractTypeSymbols = new Set([
  'InternalDefinitionOf',
  'InternalPluginDefinitionOf',
  'PluginDefinitionCarrier',
  'StaticPluginTypeLambda',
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

export const getPropOrMethodKey = (property) =>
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

export const auditPluginAuthorProperties = (
  value,
  {
    checkFactoryApi = true,
    checkFormats = false,
    checkPliteConfig = false,
    flavor,
    forbidApi = false,
    forbidHeadlessComponent = false,
    forbidKey = false,
  },
  { getAuthorProperties, report }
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
    if (key && deletedPlatePluginDefinitionKeys.has(key)) {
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

const auditImportDeclaration = (node, report) => {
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

export const auditPluginTypeAndImportContracts = (node, ancestors, report) => {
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

  if (node.type === 'TSTypeReference' && node.typeName?.type === 'Identifier') {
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
    auditImportDeclaration(node, report);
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
};
