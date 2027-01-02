import { isFunction } from './shared.mjs';

const INFERRING_METHODS = new Set(['read', 'transaction', 'update']);

const INFERRING_HOOKS = new Set([
  'useEditorSelector',
  'useElementSelector',
  'usePluginOption',
]);

const STRUCTURAL_WRAPPERS = new Set([
  'Omit',
  'Partial',
  'Pick',
  'Readonly',
  'Required',
]);

const annotatedParams = (fn) =>
  fn.params.filter(
    (param) =>
      param.typeAnnotation ||
      (param.type === 'AssignmentPattern' && param.left.typeAnnotation) ||
      (param.type === 'RestElement' && param.typeAnnotation)
  );

// A `@ts-expect-error` on the line above proves an annotation is rejected,
// which AGENTS.md keeps as an intentional type assertion.
const isTypeRejectionAssertion = (context, node) => {
  const { text } = context.sourceCode;
  const lineStart = text.lastIndexOf('\n', node.range[0] - 1);
  const previousLineStart = text.lastIndexOf('\n', lineStart - 1);
  return text
    .slice(previousLineStart + 1, node.range[0])
    .includes('@ts-expect-error');
};

export const noAnnotatedInferredCallback = {
  create(context) {
    return {
      CallExpression(node) {
        const { callee } = node;
        const name =
          callee.type === 'MemberExpression' &&
          !callee.computed &&
          INFERRING_METHODS.has(callee.property.name)
            ? `.${callee.property.name}`
            : callee.type === 'Identifier' && INFERRING_HOOKS.has(callee.name)
              ? callee.name
              : null;
        if (!name) return;

        for (const argument of node.arguments) {
          if (
            !isFunction(argument) ||
            isTypeRejectionAssertion(context, argument)
          ) {
            continue;
          }
          for (const param of annotatedParams(argument)) {
            context.report({
              data: { name },
              messageId: 'annotated',
              node: param,
            });
          }
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'Callbacks passed to editor reads, updates and selector hooks infer their parameters.',
    },
    messages: {
      annotated:
        '{{name}} infers this parameter. Remove the annotation; when inference fails, fix the editor or plugin generic at its owner instead of annotating the caller.',
    },
    type: 'problem',
  },
};

export const noAsNever = {
  create(context) {
    return {
      TSAsExpression(node) {
        if (node.typeAnnotation.type !== 'TSNeverKeyword') return;
        context.report({ messageId: 'asNever', node });
      },
    };
  },
  meta: {
    docs: {
      description: 'Source widens a callee instead of casting to never.',
    },
    messages: {
      asNever:
        '`as never` silences a callee that rejects this value (baselined in this file: {{baselined}}). Widen the callee parameter, such as a runtime lookup taking the carrier `getEditorRuntimeOwner` takes, instead of casting.',
    },
    type: 'problem',
  },
};

const isStructuralEditorShape = (annotation) => {
  if (!annotation) return false;
  if (annotation.type === 'TSTypeLiteral') return true;
  if (
    annotation.type === 'TSTypeReference' &&
    annotation.typeName.type === 'Identifier' &&
    STRUCTURAL_WRAPPERS.has(annotation.typeName.name)
  ) {
    return true;
  }
  if (annotation.type === 'TSIntersectionType') {
    return annotation.types.some(isStructuralEditorShape);
  }
  return false;
};

const EDITOR_HANDLE_TYPES = new Set([
  'BaseEditor',
  'Editor',
  'EditorCoreStateView',
  'EditorStateView',
  'EditorUpdateTransaction',
  'PlateEditor',
  'ReactEditor',
]);

const editorHandleName = (annotation) => {
  if (!annotation) return null;
  if (
    annotation.type === 'TSTypeReference' &&
    annotation.typeName.type === 'Identifier' &&
    EDITOR_HANDLE_TYPES.has(annotation.typeName.name)
  ) {
    return annotation.typeName.name;
  }
  if (annotation.type === 'TSIndexedAccessType') {
    return editorHandleName(annotation.objectType);
  }
  return null;
};

export const noEditorPick = {
  create(context) {
    return {
      TSTypeReference(node) {
        if (
          node.typeName.type !== 'Identifier' ||
          node.typeName.name !== 'Pick'
        ) {
          return;
        }
        const firstArg =
          node.typeArguments?.params?.[0] ?? node.typeParameters?.params?.[0];
        const target = editorHandleName(firstArg);
        if (!target) return;
        context.report({
          data: { target },
          messageId: 'editorPick',
          node,
        });
      },
    };
  },
  meta: {
    docs: {
      description:
        'Source accepts Editor, EditorStateView, or EditorUpdateTransaction directly instead of Pick<Editor*, ...> structural slices.',
    },
    messages: {
      editorPick:
        '`Pick<{{target}}, ...>` creates a one-off structural editor slice (baselined in this file: {{baselined}}). Accept `{{target}}`, read `editor.plugin(Plugin)`, or pass the domain value.',
    },
    type: 'problem',
  },
};

export const noOneOffEditorType = {
  create(context) {
    const check = (id, shape) => {
      if (!id.name.endsWith('Editor') || !shape) return;
      if (
        id.name === 'Editor' &&
        (context.filename.endsWith('/vnext/core/editor.ts') ||
          context.filename.endsWith('/core/editor.ts'))
      ) {
        return;
      }
      context.report({
        data: { name: id.name },
        messageId: 'oneOff',
        node: id,
      });
    };

    return {
      TSInterfaceDeclaration(node) {
        check(node.id, (node.extends ?? []).length === 0);
      },
      TSTypeAliasDeclaration(node) {
        check(node.id, isStructuralEditorShape(node.typeAnnotation));
      },
    };
  },
  meta: {
    docs: {
      description:
        'Source uses Editor or a plugin-scoped editor instead of a one-off structural editor type.',
    },
    messages: {
      oneOff:
        '`{{name}}` is a one-off structural editor type (baselined in this file: {{baselined}}). Accept `Editor`, read `editor.plugin(Plugin)`, or pass the domain value.',
    },
    type: 'problem',
  },
};

export const noSecondName = {
  create(context) {
    const report = (node, name) =>
      context.report({ data: { name }, messageId: 'alias', node });

    return {
      ExportNamedDeclaration(node) {
        const { declaration } = node;

        if (
          declaration?.type === 'TSTypeAliasDeclaration' &&
          declaration.typeAnnotation.type === 'TSTypeReference' &&
          declaration.typeAnnotation.typeName.type === 'Identifier' &&
          !declaration.typeAnnotation.typeArguments &&
          !declaration.typeParameters &&
          declaration.typeAnnotation.typeName.name !== declaration.id.name
        ) {
          report(declaration.id, declaration.typeAnnotation.typeName.name);
        }

        if (declaration?.type === 'VariableDeclaration') {
          for (const declarator of declaration.declarations) {
            if (declarator.init?.type === 'Identifier') {
              report(declarator.id, declarator.init.name);
            }
          }
        }
      },
      Program() {
        if (!context.sourceCode.text.includes('@deprecated')) return;
        for (const comment of context.sourceCode.getAllComments()) {
          if (
            comment.type === 'Block' &&
            /@deprecated\b/u.test(comment.value)
          ) {
            report(comment, 'a deprecated export');
          }
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'A rename moves the owner and its callers instead of keeping a second name.',
    },
    messages: {
      alias:
        'Second name for {{name}} (baselined in this file: {{baselined}}). Rename at the owner and migrate callers instead of keeping an alias, shim or @deprecated export.',
    },
    type: 'problem',
  },
};

const BUILDER_CALLEES = new Set([
  'createEditor',
  'createPlatePlugin',
  'createPliteEditor',
  'createSlatePlugin',
  'createTSlatePlugin',
  'definePlugin',
]);

const BUILDER_CHAIN_METHODS = new Set([
  'configure',
  'extend',
  'extendApi',
  'extendEditorApi',
  'extendEditorTransforms',
  'extendTransforms',
  'overrideEditor',
  'withComponent',
]);

const isPluginOrEditorBuilderCall = (expr) => {
  let current = expr;
  while (current?.type === 'CallExpression') {
    const { callee } = current;
    if (callee.type === 'Identifier' && BUILDER_CALLEES.has(callee.name)) {
      return true;
    }
    if (
      callee.type === 'MemberExpression' &&
      !callee.computed &&
      callee.property.type === 'Identifier' &&
      BUILDER_CHAIN_METHODS.has(callee.property.name)
    ) {
      if (
        callee.object.type === 'Identifier' &&
        callee.object.name.endsWith('Plugin')
      ) {
        return true;
      }
      current = callee.object;
      continue;
    }
    break;
  }
  return false;
};

export const noBuilderSatisfies = {
  create(context) {
    return {
      TSSatisfiesExpression(node) {
        if (!isPluginOrEditorBuilderCall(node.expression)) return;
        context.report({ messageId: 'builderSatisfies', node });
      },
    };
  },
  meta: {
    docs: {
      description:
        'Disallow `satisfies` on Plate/Plite plugin or editor builder calls; fix the owning generic or API type instead.',
    },
    messages: {
      builderSatisfies:
        'Do not attach `satisfies` to a Plate/Plite plugin or editor builder call. Fix the owning generic or API type instead of widening or checking the builder result externally.',
    },
    type: 'problem',
  },
};

export const noParametersTypeof = {
  create(context) {
    return {
      TSTypeReference(node) {
        if (
          node.typeName?.type !== 'Identifier' ||
          node.typeName.name !== 'Parameters'
        ) {
          return;
        }
        const params =
          node.typeArguments?.params ?? node.typeParameters?.params;
        if (params?.[0]?.type !== 'TSTypeQuery') return;
        context.report({ messageId: 'parametersTypeof', node });
      },
    };
  },
  meta: {
    docs: {
      description:
        'Disallow local `Parameters<typeof fn>` plumbing in package source; import or define the owning parameter type directly.',
    },
    messages: {
      parametersTypeof:
        'Avoid local `Parameters<typeof fn>` plumbing in package source. Import or export the owning parameter type directly instead.',
    },
    type: 'problem',
  },
};

const collectBindingIdentifiers = (pattern, identifiers = []) => {
  if (!pattern) return identifiers;
  switch (pattern.type) {
    case 'Identifier': {
      identifiers.push(pattern);
      break;
    }
    case 'ObjectPattern': {
      for (const property of pattern.properties) {
        collectBindingIdentifiers(
          property.type === 'RestElement' ? property.argument : property.value,
          identifiers
        );
      }
      break;
    }
    case 'ArrayPattern': {
      for (const element of pattern.elements) {
        collectBindingIdentifiers(element, identifiers);
      }
      break;
    }
    case 'AssignmentPattern': {
      collectBindingIdentifiers(pattern.left, identifiers);
      break;
    }
    case 'RestElement': {
      collectBindingIdentifiers(pattern.argument, identifiers);
      break;
    }
    default: {
      break;
    }
  }
  return identifiers;
};

export const noPackageKitExport = {
  create(context) {
    const report = (node, name) =>
      context.report({ data: { name }, messageId: 'kitExport', node });

    return {
      ExportNamedDeclaration(node) {
        if (node.exportKind === 'type') return;

        if (node.declaration?.type === 'VariableDeclaration') {
          for (const declarator of node.declaration.declarations) {
            for (const id of collectBindingIdentifiers(declarator.id)) {
              if (id.name.endsWith('Kit')) {
                report(id, id.name);
              }
            }
          }
        }

        for (const specifier of node.specifiers ?? []) {
          if (specifier.exportKind === 'type') continue;
          const name = specifier.exported?.name ?? specifier.exported?.value;
          if (typeof name === 'string' && name.endsWith('Kit')) {
            report(specifier, name);
          }
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'Packages export individual plugins; app or registry source owns *Kit arrays.',
    },
    messages: {
      kitExport:
        'Package source must not export a *Kit value ({{name}}). Export individual plugins instead (or rename internal helpers); app or registry source owns *Kit arrays.',
    },
    type: 'problem',
  },
};
