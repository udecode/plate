import { laterWrites, memberName, resolvedVariable } from './shared.mjs';

export { noBrandedValue } from './plite-brand.mjs';
export {
  noResolvedPointEquals,
  noStructuralMarkCopy,
  pliteExampleHistory,
} from './plite-model-runtime.mjs';

const PLITE_SOURCE_PATH = /^\.{1,2}\/(?:.*\/)?plitejs\/src(?:\/|$)/u;

export const noRelativePliteSource = {
  create(context) {
    const check = (source) => {
      if (typeof source?.value !== 'string') return;
      if (!PLITE_SOURCE_PATH.test(source.value)) return;
      context.report({
        data: { path: source.value },
        messageId: 'relative',
        node: source,
      });
    };

    return {
      ExportAllDeclaration: ({ source }) => check(source),
      ExportNamedDeclaration: ({ source }) => check(source),
      ImportDeclaration: ({ source }) => check(source),
      ImportExpression: ({ source }) => check(source),
    };
  },
  meta: {
    docs: {
      description:
        'Plate source and www reach plitejs through its entrypoints, never a relative source path.',
    },
    messages: {
      relative:
        '`{{path}}` reaches plitejs source by a relative path (baselined in this file: {{baselined}}), which skips the plitejs import ban. Import through a Plate facade bridge, or export the symbol from `plitejs/internal`.',
    },
    type: 'problem',
  },
};

// `a?.b`, `a!` and the `a` of `a ?? {}` all read the value `a`.
const readValue = (node) => {
  if (
    node?.type === 'ChainExpression' ||
    node?.type === 'TSNonNullExpression'
  ) {
    return readValue(node.expression);
  }
  if (node?.type === 'LogicalExpression' && node.operator !== '&&') {
    return readValue(node.left);
  }
  return node;
};

// A content program's fixed slots and child counts decide where children fit;
// `allowsText` alone classifies a node and places nothing.
const PLACEMENT_FIELDS = new Set(['max', 'min', 'prefix']);

const propertyKey = (property) =>
  property.type === 'Property'
    ? (property.key.name ?? property.key.value)
    : undefined;

// The value one const binds to an identifier, with the key it was
// destructured from, if any.
const constBinding = (context, identifier) => {
  const variable = resolvedVariable(context, identifier);
  if (!variable || laterWrites(variable).length > 0) return null;
  const [definition] = variable.defs;
  if (definition?.type !== 'Variable') return null;
  const { id, init } = definition.node;
  if (id.type === 'Identifier') return { init, key: undefined };
  if (id.type !== 'ObjectPattern') return null;
  const property = id.properties.find(
    (candidate) =>
      candidate.type === 'Property' &&
      candidate.value.range[0] === definition.name.range[0]
  );

  return property ? { init, key: propertyKey(property) } : null;
};

const isSchema = (context, node, depth = 0) => {
  const value = readValue(node);
  if (memberName(value) === 'schema') return true;
  if (value?.type === 'CallExpression') {
    return (
      value.callee.type === 'Identifier' &&
      value.callee.name === 'getEditorSchema'
    );
  }
  if (value?.type !== 'Identifier') return false;
  if (value.name === 'schema') return true;
  if (depth > 4) return false;
  const binding = constBinding(context, value);
  if (!binding) return false;

  return (
    binding.key === 'schema' ||
    (binding.key === undefined && isSchema(context, binding.init, depth + 1))
  );
};

export const noSchemaPlacementCopy = {
  create(context) {
    const isSpec = (node, depth = 0) => {
      const value = readValue(node);
      if (
        value?.type === 'CallExpression' &&
        memberName(value.callee) === 'element' &&
        isSchema(context, value.callee.object, depth)
      ) {
        return true;
      }
      if (value?.type !== 'Identifier' || depth > 4) return false;
      const binding = constBinding(context, value);

      return binding?.key === undefined && isSpec(binding?.init, depth + 1);
    };
    const isProgram = (node, depth = 0) => {
      let value = readValue(node);
      // `parent && spec.content` is the content program whenever it is read.
      while (value?.type === 'LogicalExpression' && value.operator === '&&') {
        value = readValue(value.right);
      }
      if (memberName(value) === 'content') return isSpec(value.object, depth);
      if (value?.type !== 'Identifier' || depth > 4) return false;
      const binding = constBinding(context, value);
      if (!binding) return false;

      return binding.key === 'content'
        ? isSpec(binding.init, depth + 1)
        : binding.key === undefined && isProgram(binding.init, depth + 1);
    };
    const report = (node) => context.report({ messageId: 'copy', node });

    return {
      MemberExpression(node) {
        if (PLACEMENT_FIELDS.has(memberName(node)) && isProgram(node.object)) {
          report(node);
        }
      },
      VariableDeclarator({ id, init }) {
        if (id.type !== 'ObjectPattern' || !isProgram(init)) return;
        for (const property of id.properties) {
          if (PLACEMENT_FIELDS.has(propertyKey(property))) report(property);
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'Code outside plitejs asks Plite where children fit instead of re-deriving it from a content program.',
    },
    messages: {
      copy: "This reads a content program's prefix, min or max (baselined in this file: {{baselined}}) to decide where children fit, which copies Plite's placement law. `canPlaceAt` in packages/plitejs/src/core/editor-schema.ts owns it. Land through Plite's slice fitter, which runs it, or add a public placement read there.",
    },
    type: 'problem',
  },
};

export const noListLandingCopy = {
  create(context) {
    return {
      CallExpression(node) {
        const [options] = node.arguments;
        if (
          memberName(node.callee) !== 'property' ||
          options?.type !== 'ObjectExpression' ||
          !isSchema(context, node.callee.object)
        ) {
          return;
        }
        const key = options.properties.find(
          (property) => propertyKey(property) === 'key'
        );
        if (key?.value.type === 'Literal' && key.value.value === 'listType') {
          context.report({ messageId: 'copy', node });
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'Code outside the list feature reads the landed document instead of asking the schema which blocks hold list properties.',
    },
    messages: {
      copy: "This asks the schema whether a block holds `listType` (baselined in this file: {{baselined}}), which copies the list plugin's landing rule. `BaseListPlugin` in packages/platejs/src/features/list/lib/BaseListPlugin.ts owns which blocks a list item keeps as list blocks, in its HTML and Markdown mappings. Read the document it lands, or add a read to that plugin.",
    },
    type: 'problem',
  },
};

const POINT_FIELDS = new Set(['anchor', 'focus']);

const COMPARISONS = new Set(['===', '!==', '==', '!=']);

export const noSelectionRootCopy = {
  create(context) {
    const equalityOperands = new Set();
    const isPoint = (node) => POINT_FIELDS.has(memberName(readValue(node)));
    const reportRoots = (pattern) => {
      for (const property of pattern.properties) {
        if (propertyKey(property) === 'root') {
          context.report({ messageId: 'copy', node: property });
        }
      }
    };

    return {
      BinaryExpression({ left, operator, right }) {
        if (!COMPARISONS.has(operator)) return;
        equalityOperands.add(readValue(left));
        equalityOperands.add(readValue(right));
      },
      MemberExpression(node) {
        if (
          memberName(node) === 'root' &&
          isPoint(node.object) &&
          !equalityOperands.has(node)
        ) {
          context.report({ messageId: 'copy', node });
        }
      },
      VariableDeclarator({ id, init }) {
        if (id.type !== 'ObjectPattern') return;
        if (isPoint(init)) reportRoots(id);
        for (const property of id.properties) {
          if (
            POINT_FIELDS.has(propertyKey(property)) &&
            property.value.type === 'ObjectPattern'
          ) {
            reportRoots(property.value);
          }
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        "Code outside plitejs asks Plite which root a selection edits instead of reading it from the selection's points.",
    },
    messages: {
      copy: "This reads a selection's root from its anchor or focus (baselined in this file: {{baselined}}), which copies Plite's root rule. `selectionRoot` in packages/platejs/src/core/tree-selection.ts owns it: it takes the root either point names and refuses a range whose points name different roots. Call `selectionRoot(range)`.",
    },
    type: 'problem',
  },
};
