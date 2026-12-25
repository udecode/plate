import {
  isFullyResolvedStaticDocObject,
  resolveStaticDocObjectProperties,
} from './doc-contracts-ast.mjs';
import { collectLocalModuleCallableNames } from './doc-contracts-callables.mjs';
import {
  auditPluginAuthorProperties,
  auditPluginTypeAndImportContracts,
  getPropOrMethodKey,
} from './doc-contracts-plugin-rules.mjs';
import {
  auditPliteSchemaContracts,
  auditPluginSchemaElement,
  createLegacyV53ElementAuditor,
  pluginFactoryNamePattern,
} from './doc-contracts-plugin-schema.mjs';
import {
  createIssue,
  getObjectProperty,
  getPropertyName,
  getStaticExpressionPath,
  isFunction,
  readCallChainRootName,
  readMemberCallName,
  unwrapTypedExpression,
} from './doc-contracts-syntax.mjs';

const pluginDescriptorOwnerPathPattern =
  /(?:^|\.)(?:editor|plugin|[A-Za-z_$][\w$]*Plugin)$/;
const pliteModulePattern = /^plitejs(?:\/|$)/;
const pliteReactModulePattern = /^(?:platejs|plitejs)\/react$/;
const headlessPluginModulePattern = /^(?:@platejs\/core|platejs)$/;
const reactPluginModulePattern = /^(?:@platejs\/core\/react|platejs\/react)$/;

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

const isForeignStoreSelectorPlugin = (node) =>
  readMemberCallName(node) === 'extendSelectors' &&
  readCallChainRootName(node) === 'createZustandStore';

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
  const authorContext = { getAuthorProperties, report };
  const auditLegacyV53ElementType = createLegacyV53ElementAuditor({
    ast,
    fence,
    file,
    report,
  });

  return {
    auditBeforeMaker(node, ancestors) {
      auditLegacyV53ElementType(node, ancestors);
      auditPluginTypeAndImportContracts(node, ancestors, report);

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
        auditPluginAuthorProperties(
          node.arguments[0],
          { checkFormats: true, flavor: 'Plate' },
          authorContext
        );
      }

      if (memberCallName === 'configure') {
        auditPluginAuthorProperties(
          node.arguments[0],
          { checkFactoryApi: false, flavor: 'Plate', forbidApi: true },
          authorContext
        );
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
          auditPluginAuthorProperties(
            specArg,
            {
              checkFormats: false,
              flavor: isPlitePluginCreator ? 'Plite' : 'Plate',
            },
            authorContext
          );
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

      auditPliteSchemaContracts(node, report);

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
      auditPluginSchemaElement(node, report);
    },
  };
};
