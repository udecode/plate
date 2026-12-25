import {
  getObjectProperty,
  getPropertyName,
  getStaticExpressionPath,
  readMemberCallName,
  unwrapTypedExpression,
  visit,
} from './doc-contracts-syntax.mjs';

export const pluginFactoryNamePattern = /^define(?:BasePlugin|Plugin)$/;

const plitePluginNamePattern = /^define.*Plugin$/;
const migrationDocPattern = /(?:^|\/)migration(?:-v\d+\.mdx|\/)/;
const dontFenceMetaPattern = /\bdont\b/;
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

export const createLegacyV53ElementAuditor = ({ ast, fence, file, report }) => {
  const enabled =
    !file.endsWith('.cn.mdx') &&
    !migrationDocPattern.test(file) &&
    !dontFenceMetaPattern.test(fence.meta ?? '') &&
    !fence.code.includes('migrateV54');
  if (!enabled) return () => {};

  const fenceDefinedPluginTypes = collectFenceDefinedPluginTypes(ast);

  return (node, ancestors) => {
    if (
      node.type !== 'ObjectProperty' ||
      getPropertyName(node.key) !== 'type' ||
      node.value?.type !== 'StringLiteral'
    ) {
      return;
    }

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
  };
};

export const auditPliteSchemaContracts = (node, report) => {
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
};

export const auditPluginSchemaElement = (node, report) => {
  if (node?.type !== 'CallExpression' || node.callee.type !== 'Identifier') {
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
};
