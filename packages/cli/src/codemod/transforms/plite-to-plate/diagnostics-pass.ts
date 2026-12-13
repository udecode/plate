import {
  type AstNode,
  collectLocalScopeDeclarations,
  findEnclosingStatementOrJsx,
  getNodeStart,
  getPropertyName,
  isAstNode,
  makeDiagnostic,
  SCOPE_NODE_TYPES,
  type WalkContext,
  walkAst,
} from '../../ast';
import { collectImports } from '../../imports';
import {
  applyCodemodEdits,
  buildTodoCommentEdit,
  mergeTodoEdits,
} from '../../splice';
import type { CodemodDiagnostic, CodemodEdit } from '../../types';
import {
  collectEditorViewScopes,
  findDeferredProp,
  hasLegacyArrayUsage,
  isBooleanLiteralAttr,
  isCreateEditorViewCall,
  isTrackedEditorViewIdent,
  isUndefinedExprAttr,
} from './const-analysis';
import {
  CONTENT_COMPONENT_MODULES,
  CONTENT_COMPONENT_NAMES,
  isPliteModule,
  isPliteOrPlateModule,
  type PassContext,
  type PassResult,
} from './context';

const RENDER_PROP_DIAGNOSTIC_NAMES = new Set([
  'renderElement',
  'renderLeaf',
  'renderPlaceholder',
  'renderText',
  'renderVoid',
]);

const CONTEXT_GENERIC_TYPES = new Set([
  'CommitContext',
  'SelectionChangeContext',
  'ValueChangeContext',
]);

export const runPass4 = (
  source: string,
  ast: AstNode,
  ctx: PassContext
): PassResult => {
  const bindings = collectImports(ast, isPliteOrPlateModule);
  const todoEdits: CodemodEdit[] = [];
  const emittedTodoKeys = new Set<string>();

  const resolveBinding = (name: string, walk: WalkContext) => {
    if (walk.isShadowed(name)) return undefined;
    const binding = bindings.get(name);
    if (!binding) return undefined;
    if (
      !isPliteModule(binding.sourceModule) &&
      !ctx.migratedPliteLocalNames.has(name)
    ) {
      return undefined;
    }
    return binding;
  };

  const isContentTag = (tagName: string, walk: WalkContext): boolean => {
    const binding = resolveBinding(tagName, walk);
    return (
      !!binding &&
      CONTENT_COMPONENT_MODULES.has(binding.sourceModule) &&
      CONTENT_COMPONENT_NAMES.has(binding.importedName)
    );
  };

  const isMigratedEditorRootTag = (
    tagName: string,
    walk: WalkContext
  ): boolean => {
    const binding = resolveBinding(tagName, walk);
    return (
      !!binding &&
      (binding.sourceModule === 'platejs/react' ||
        binding.sourceModule === 'plitejs/react') &&
      binding.importedName === 'EditorRoot'
    );
  };

  const isEditorRootTag = (
    tagName: string,
    ancestorsAtRoot: readonly AstNode[]
  ): boolean => {
    const binding = bindings.get(tagName);
    if (
      !binding ||
      (binding.sourceModule !== 'platejs/react' &&
        binding.sourceModule !== 'plitejs/react') ||
      binding.importedName !== 'EditorRoot'
    ) {
      return false;
    }
    for (const scope of ancestorsAtRoot) {
      if (
        SCOPE_NODE_TYPES.has(scope.type) &&
        collectLocalScopeDeclarations(scope).has(tagName)
      ) {
        return false;
      }
    }
    return true;
  };

  const scheduleTodo = (
    node: AstNode,
    ancestors: readonly AstNode[],
    kind: CodemodDiagnostic['kind'],
    code: string,
    message: string,
    hint?: string
  ) => {
    ctx.diagnostics.push(
      makeDiagnostic(ctx.filePath, node, kind, code, message, hint)
    );
    const { inJsxChildren, target } = findEnclosingStatementOrJsx(
      ancestors,
      node
    );
    const targetStart = getNodeStart(target);
    const dedupKey = `${targetStart}:${code}`;
    if (emittedTodoKeys.has(dedupKey)) return;
    emittedTodoKeys.add(dedupKey);

    const edit = buildTodoCommentEdit(
      source,
      targetStart,
      inJsxChildren,
      code,
      hint ? `${message} ${hint}` : message
    );
    if (edit) todoEdits.push(edit);
  };

  const hasCreateEditorViewImport = [...bindings.values()].some(
    (b) =>
      b.importedName === 'createEditorView' &&
      (isPliteModule(b.sourceModule) ||
        ctx.migratedPliteLocalNames.has(b.localName))
  );
  const editorViewScopes = hasCreateEditorViewImport
    ? collectEditorViewScopes(ast, resolveBinding)
    : null;

  walkAst(ast, (node, walk) => {
    if (
      node.type === 'JSXOpeningElement' &&
      (node.name as AstNode).type === 'JSXIdentifier'
    ) {
      const tagName = String((node.name as AstNode).name);
      if (isContentTag(tagName, walk)) {
        const attrs = (node.attributes as AstNode[]) ?? [];
        const spreadAttr = attrs.find((a) => a.type === 'JSXSpreadAttribute');
        if (spreadAttr) {
          ctx.diagnostics.push(
            makeDiagnostic(
              ctx.filePath,
              spreadAttr,
              'warning',
              'editor-content-spread-props',
              `Spread props on <${tagName}> may include Plite render props (renderElement/renderLeaf/renderText/renderVoid/renderPlaceholder) or readOnly={false} overrides; verify manually.`
            )
          );
        }

        const contentReadOnlyAttr = attrs.find(
          (a) =>
            a.type === 'JSXAttribute' &&
            (a.name as AstNode).type === 'JSXIdentifier' &&
            (a.name as AstNode).name === 'readOnly'
        );
        if (
          contentReadOnlyAttr &&
          !isBooleanLiteralAttr(contentReadOnlyAttr, true) &&
          !isUndefinedExprAttr(contentReadOnlyAttr, walk)
        ) {
          const hasReadOnlyRootAncestor = walk.ancestors.some(
            (ancestor, index) => {
              if (ancestor.type !== 'JSXElement') return false;
              const ancestorOpening = ancestor.openingElement as AstNode;
              const ancestorName = ancestorOpening.name as AstNode;
              if (ancestorName.type !== 'JSXIdentifier') return false;
              if (
                !isEditorRootTag(
                  String(ancestorName.name),
                  walk.ancestors.slice(0, index)
                )
              ) {
                return false;
              }
              const ancestorAttrs =
                (ancestorOpening.attributes as AstNode[]) ?? [];
              let rootMayBeReadOnly = false;
              for (const attr of ancestorAttrs) {
                if (attr.type === 'JSXSpreadAttribute') {
                  rootMayBeReadOnly = true;
                } else if (
                  attr.type === 'JSXAttribute' &&
                  (attr.name as AstNode).type === 'JSXIdentifier' &&
                  (attr.name as AstNode).name === 'readOnly'
                ) {
                  rootMayBeReadOnly =
                    !isBooleanLiteralAttr(attr, false) &&
                    !isUndefinedExprAttr(attr, walk);
                }
              }
              return rootMayBeReadOnly;
            }
          );
          if (hasReadOnlyRootAncestor) {
            scheduleTodo(
              contentReadOnlyAttr,
              walk.ancestors,
              'manual',
              'editor-content-readonly-override',
              'Plate lets <EditorContent readOnly={false}> override <EditorRoot readOnly>, whereas Plite kept root read-only locked; verify readOnly precedence.'
            );
          }
        }
      }
    }

    if (node.type === 'JSXAttribute') {
      const attrName = (node.name as AstNode).name;
      if (typeof attrName !== 'string') return;
      const opening = walk.ancestors.at(-1);
      const tagName =
        opening?.type === 'JSXOpeningElement' &&
        (opening.name as AstNode).type === 'JSXIdentifier'
          ? String((opening.name as AstNode).name)
          : '';

      if (
        RENDER_PROP_DIAGNOSTIC_NAMES.has(attrName) &&
        tagName &&
        isContentTag(tagName, walk)
      ) {
        scheduleTodo(
          node,
          walk.ancestors,
          'scaffold',
          `render-prop-${attrName}`,
          `Migrate ${attrName} on <${tagName}> to Plate plugin renderers (definePlugin render.node / render.leaf / EditorElement / EditorLeaf).`
        );
      }

      if (attrName === 'domSpec' && tagName && isContentTag(tagName, walk)) {
        scheduleTodo(
          node,
          walk.ancestors,
          'scaffold',
          'render-prop-domSpec',
          `Migrate domSpec on <${tagName}> to Plate plugin render.domSpec, Component.domSpec, or wrapNodeChildren.domSpec.`
        );
      }

      if (
        attrName === 'decorations' &&
        tagName &&
        isMigratedEditorRootTag(tagName, walk)
      ) {
        scheduleTodo(
          node,
          walk.ancestors,
          'scaffold',
          'editor-root-decorations',
          'Plate EditorRoot does not accept decorations; move decoration sources to plugin decorate().'
        );
      }

      if (
        attrName === 'onValueChange' &&
        tagName &&
        isMigratedEditorRootTag(tagName, walk)
      ) {
        const valueExpr = (node.value as AstNode | null)?.expression as
          | AstNode
          | undefined;
        if (
          valueExpr &&
          (valueExpr.type === 'ArrowFunctionExpression' ||
            valueExpr.type === 'FunctionExpression')
        ) {
          const params = (valueExpr.params as AstNode[]) ?? [];
          let valueBindingName: string | null = null;
          if (params[0]?.type === 'ObjectPattern') {
            for (const prop of (params[0].properties as AstNode[]) ?? []) {
              if (
                prop.type === 'ObjectProperty' &&
                getPropertyName(prop) === 'value' &&
                (prop.value as AstNode).type === 'Identifier'
              ) {
                valueBindingName = String((prop.value as AstNode).name);
              }
            }
          }
          if (
            valueBindingName &&
            hasLegacyArrayUsage(valueExpr.body as AstNode, valueBindingName)
          ) {
            scheduleTodo(
              node,
              walk.ancestors,
              'manual',
              'legacy-array-on-value-change',
              'onValueChange now emits EditorDocumentValue ({ children, roots?, meta?, records? }), not a block array; read value.children instead.'
            );
          }
        }
      }
    }

    if (node.type === 'CallExpression') {
      const callee = node.callee as AstNode;
      const args = (node.arguments as AstNode[]) ?? [];

      if (callee.type === 'Identifier') {
        const calleeName = String(callee.name);
        if (calleeName === 'defineEditorSchema') {
          const schemaObj = args.find((arg) => arg.type === 'ObjectExpression');
          if (schemaObj) {
            const props = (schemaObj.properties as AstNode[]) ?? [];
            const hasSchemaEntries = props.some((p) => {
              if (p.type !== 'ObjectProperty') return false;
              const name = getPropertyName(p);
              return (
                name === 'elements' ||
                name === 'properties' ||
                name === 'records'
              );
            });
            if (hasSchemaEntries) {
              scheduleTodo(
                node,
                walk.ancestors,
                'scaffold',
                'schema-to-plugins',
                'Migrate defineEditorSchema elements/properties/records into definePlugin(..., { node, schema }) definitions and run `npx @platejs/cli generate`.'
              );
            }
          }
        }

        const calleeBinding = resolveBinding(calleeName, walk);
        if (
          calleeBinding &&
          (calleeBinding.importedName === 'useEditorSelector' ||
            calleeBinding.importedName === 'useStateFieldValue' ||
            calleeBinding.importedName === 'useNodeSelector')
        ) {
          for (const optArg of [args[1], args[2]]) {
            const deferredProp = findDeferredProp(optArg, walk.ancestors);
            if (deferredProp) {
              const message =
                calleeBinding.importedName === 'useNodeSelector'
                  ? 'Plite useNodeSelector no longer accepts `deferred` (and Plate drops useNodeSelector in favor of useElementSelector); remove `deferred` and wrap the result with React useDeferredValue if needed.'
                  : `Plate ${calleeBinding.importedName} does not accept \`deferred\`; wrap the selector output with React useDeferredValue instead.`;
              scheduleTodo(
                optArg ?? deferredProp,
                walk.ancestors,
                'manual',
                'selector-deferred-option',
                message
              );
              break;
            }
          }
        }

        if (
          calleeName === 'definePluginCompartment' ||
          calleeName === 'definePluginSlot'
        ) {
          scheduleTodo(
            node,
            walk.ancestors,
            'manual',
            'dynamic-plugin-compartment',
            'Verify definePluginCompartment usage against Plate plugin configuration/extensions.'
          );
        }
      }

      if (
        callee.type === 'MemberExpression' &&
        !callee.computed &&
        (callee.property as AstNode).type === 'Identifier'
      ) {
        const methodName = String((callee.property as AstNode).name);
        if (
          editorViewScopes &&
          (methodName === 'focus' || methodName === 'blur')
        ) {
          const obj = callee.object as AstNode;
          const isTrackedView =
            (obj.type === 'Identifier' &&
              isTrackedEditorViewIdent(
                ast,
                editorViewScopes,
                String(obj.name),
                walk
              )) ||
            isCreateEditorViewCall(obj, walk, resolveBinding);
          if (isTrackedView) {
            scheduleTodo(
              node,
              walk.ancestors,
              'manual',
              'removed-editor-view-focus',
              `EditorView.${methodName}() was removed; use view.api.dom.${methodName}() for DOM focus or setEditorFocused(view, ${methodName === 'focus' ? 'true' : 'false'}) from platejs/testing in headless tests.`
            );
          }
        }

        if (methodName === 'install' || methodName === 'reconfigure') {
          scheduleTodo(
            node,
            walk.ancestors,
            'warning',
            'dynamic-plugin-lifecycle',
            `Verify runtime .${methodName}() calls when migrating to Plate plugins.`
          );
        }
      }
    }

    if (node.type === 'TSTypeReference') {
      const typeName = node.typeName as AstNode;
      if (
        typeName.type === 'Identifier' &&
        CONTEXT_GENERIC_TYPES.has(String(typeName.name)) &&
        isAstNode(node.typeParameters)
      ) {
        const params = (node.typeParameters.params as AstNode[]) ?? [];
        const firstParam = params[0];
        const looksLikeValueType =
          params.length > 1 ||
          firstParam?.type === 'TSArrayType' ||
          (firstParam?.type === 'TSTypeReference' &&
            (firstParam.typeName as AstNode).type === 'Identifier' &&
            /Value$/i.test(String((firstParam.typeName as AstNode).name)));

        if (looksLikeValueType) {
          const contextTypeName = String(typeName.name);
          scheduleTodo(
            node,
            walk.ancestors,
            'manual',
            'context-generic-editor-type',
            `${contextTypeName}<E> expects an editor type (such as ${contextTypeName}<typeof editor>), not a value array type.`
          );
        }
      }
    }
  });

  const mergedEdits = mergeTodoEdits([], todoEdits);
  return {
    code: applyCodemodEdits(source, mergedEdits),
    editsCount: mergedEdits.length,
  };
};
