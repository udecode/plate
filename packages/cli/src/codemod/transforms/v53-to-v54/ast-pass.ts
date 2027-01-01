import {
  type AstNode,
  findEnclosingStatementOrJsx,
  getNodeEnd,
  getNodeStart,
  getPropertyName,
  isAstNode,
  makeDiagnostic,
  unwrapTsExpr,
  walkAst,
} from '../../ast';
import {
  applyCodemodEdits,
  buildTodoCommentEdit,
  mergeTodoEdits,
} from '../../splice';
import type { CodemodDiagnostic, CodemodEdit } from '../../types';
import {
  AX_W11_REMOVED_EXPORTS,
  resolveSymbolRename,
  V54_PLATEJS_TEST_EXPORTS,
  V54_PLAYWRIGHT_PUBLIC_EXPORTS,
} from '../v53-to-v54-classification';
import {
  checkLegacyPluginBuilderShape,
  rewriteBaseUploadIdentifier,
  rewriteLegacyElementObject,
} from './ast-pass-rewrites';
import type { Pass1Result } from './imports-pass';

const EDITOR_IDENTIFIER_RE = /editor/i;
const STRICT_EDITOR_IDENTIFIER_RE = /editor$/i;
const V53_NON_IMPORT_SIGNAL_RE =
  /(?:\b(?:usePlateEditor|createPlateEditor|createSlateEditor|createPlatePlugin|createSlatePlugin|toPlatePlugin|usePluginOption|usePluginOptions|useEditorPlugin|PlateContent|PlateElement|PlateLeaf|PlateText|PlateStatic|serializePlainText)\b|\.(?:withComponent|overrideEditor)\s*\(|\.tf\b|\??\.(?:getOption|setOption|getOptions)\s*\(|\b[A-Za-z0-9_$]*[Ee]ditor\??\.api\.)/;
const REMOVED_EDITOR_OPTION_METHODS = new Set([
  'getOption',
  'getOptions',
  'setOption',
  'setOptions',
]);
const PLATE_PLUGIN_NAME_RE = /(?:Plugin|Kit)$|^Base[A-Z]/;
const PLATE_PLUGIN_CREATOR_RE =
  /^(?:create(?:T)?(?:Plate|Slate)Plugin|to(?:T)?(?:Plate|React)Plugin|definePlugin|withReactExtensions)$/;

const isPlatePluginReceiver = (node: unknown): boolean => {
  if (!isAstNode(node)) return false;
  const unwrapped = unwrapTsExpr(node);
  if (!unwrapped) return false;
  if (unwrapped.type === 'Identifier' && typeof unwrapped.name === 'string') {
    return PLATE_PLUGIN_NAME_RE.test(unwrapped.name);
  }
  if (
    (unwrapped.type === 'CallExpression' ||
      unwrapped.type === 'OptionalCallExpression') &&
    isAstNode(unwrapped.callee)
  ) {
    if (
      unwrapped.callee.type === 'Identifier' &&
      typeof unwrapped.callee.name === 'string'
    ) {
      return PLATE_PLUGIN_CREATOR_RE.test(unwrapped.callee.name);
    }
    if (
      unwrapped.callee.type === 'MemberExpression' ||
      unwrapped.callee.type === 'OptionalMemberExpression'
    ) {
      return isPlatePluginReceiver(unwrapped.callee.object);
    }
  }
  return false;
};

const isAlreadyConfiguredCall = (node: unknown): boolean => {
  if (!isAstNode(node)) return false;
  const unwrapped = unwrapTsExpr(node);
  if (
    !unwrapped ||
    (unwrapped.type !== 'CallExpression' &&
      unwrapped.type !== 'OptionalCallExpression')
  ) {
    return false;
  }
  const callee = unwrapped.callee as AstNode | undefined;
  return Boolean(
    callee &&
    (callee.type === 'MemberExpression' ||
      callee.type === 'OptionalMemberExpression') &&
    !callee.computed &&
    isAstNode(callee.property) &&
    callee.property.type === 'Identifier' &&
    callee.property.name === 'configure'
  );
};

const isParentConfigureCall = (ancestors: readonly AstNode[]): boolean => {
  const member = ancestors.at(-1);
  if (
    !member ||
    (member.type !== 'MemberExpression' &&
      member.type !== 'OptionalMemberExpression') ||
    member.computed ||
    !isAstNode(member.property) ||
    member.property.type !== 'Identifier' ||
    member.property.name !== 'configure'
  ) {
    return false;
  }
  const outer = ancestors.at(-2);
  return Boolean(
    outer &&
    (outer.type === 'CallExpression' ||
      outer.type === 'OptionalCallExpression') &&
    outer.callee === member
  );
};

const staticStringProp = (node: unknown): string | null => {
  if (!isAstNode(node)) return null;
  if (node.type === 'StringLiteral') return String(node.value);
  if (
    node.type === 'TemplateLiteral' &&
    Array.isArray(node.expressions) &&
    node.expressions.length === 0 &&
    Array.isArray(node.quasis) &&
    node.quasis.length === 1 &&
    isAstNode(node.quasis[0]) &&
    node.quasis[0].value &&
    typeof node.quasis[0].value === 'object'
  ) {
    const val = node.quasis[0].value as { cooked?: unknown; raw?: unknown };
    return typeof val.cooked === 'string'
      ? val.cooked
      : typeof val.raw === 'string'
        ? val.raw
        : '';
  }
  return null;
};

/** Reads `Ns.name` and `Ns['name']` in an expression, in a type (`Ns.Name`) and in JSX (`<Ns.Name>`). */
const namespaceMember = (
  node: AstNode
): { name: string; namespace: string } | null => {
  if (
    (node.type === 'MemberExpression' ||
      node.type === 'OptionalMemberExpression') &&
    node.computed
  ) {
    const prop = staticStringProp(node.property);
    return isAstNode(node.object) &&
      node.object.type === 'Identifier' &&
      typeof node.object.name === 'string' &&
      prop !== null
      ? { name: prop, namespace: node.object.name }
      : null;
  }
  const [object, property] =
    node.type === 'TSQualifiedName'
      ? [node.left, node.right]
      : node.type === 'JSXMemberExpression' ||
          ((node.type === 'MemberExpression' ||
            node.type === 'OptionalMemberExpression') &&
            !node.computed)
        ? [node.object, node.property]
        : [];
  return isAstNode(object) &&
    (object.type === 'Identifier' || object.type === 'JSXIdentifier') &&
    typeof object.name === 'string' &&
    isAstNode(property) &&
    typeof property.name === 'string'
    ? { name: property.name, namespace: object.name }
    : null;
};

const REMOVED_EDITOR_HISTORY_METHODS = new Set(['redo', 'undo']);
const REMOVED_PLUGIN_HOOKS = new Set([
  'useEditorPlugin',
  'usePluginOption',
  'usePluginOptions',
]);

const matchesEditorReceiver = (node: unknown, pattern: RegExp): boolean => {
  if (!isAstNode(node)) return false;
  const unwrapped = unwrapTsExpr(node);
  if (!unwrapped) return false;
  if (unwrapped.type === 'Identifier' && typeof unwrapped.name === 'string') {
    return pattern.test(unwrapped.name);
  }
  if (
    (unwrapped.type === 'MemberExpression' ||
      unwrapped.type === 'OptionalMemberExpression') &&
    !unwrapped.computed &&
    isAstNode(unwrapped.property) &&
    unwrapped.property.type === 'Identifier' &&
    typeof unwrapped.property.name === 'string'
  ) {
    return pattern.test(unwrapped.property.name);
  }
  return false;
};

const isEditorReceiver = (node: unknown): boolean =>
  matchesEditorReceiver(node, EDITOR_IDENTIFIER_RE);

const isStrictEditorReceiver = (node: unknown): boolean =>
  matchesEditorReceiver(node, STRICT_EDITOR_IDENTIFIER_RE);

export const runPass2 = (
  source: string,
  ast: AstNode,
  filePath: string,
  pass1: Pick<
    Pass1Result,
    | 'baseUploadLocalNames'
    | 'hasPlateImport'
    | 'namespaceImports'
    | 'plateEditorCreators'
    | 'platePluginBuilders'
    | 'plateRootComponents'
  >,
  diagnostics: CodemodDiagnostic[]
): { code: string; editsCount: number } => {
  const program = ast.program as AstNode;
  const allowEditorMemberDiagnostics = pass1.hasPlateImport;
  const allowElementTypeRewrites =
    pass1.hasPlateImport || V53_NON_IMPORT_SIGNAL_RE.test(source);
  const edits: CodemodEdit[] = [];
  const todoEdits: CodemodEdit[] = [];
  const scheduledTodos = new Set<string>();
  const scheduledDiagnostics = new Set<string>();

  const scheduleTodo = (
    node: AstNode,
    ancestors: readonly AstNode[],
    kind: 'manual' | 'warning',
    code: string,
    message: string,
    hint?: string
  ) => {
    const { inJsxChildren, target } = findEnclosingStatementOrJsx(
      ancestors,
      node
    );
    const targetStart = getNodeStart(target);
    const diagKey = `${getNodeStart(node)}:${code}`;
    if (!scheduledDiagnostics.has(diagKey)) {
      scheduledDiagnostics.add(diagKey);
      diagnostics.push(
        makeDiagnostic(filePath, node, kind, code, message, hint)
      );
    }

    const key = `${targetStart}:${code}`;
    if (scheduledTodos.has(key)) return;
    scheduledTodos.add(key);

    if (kind === 'manual') {
      const todo = buildTodoCommentEdit(
        source,
        targetStart,
        inJsxChildren,
        code,
        message
      );
      if (todo) todoEdits.push(todo);
    }
  };

  walkAst(program, (node, walk) => {
    if (
      node.type === 'Identifier' &&
      typeof node.name === 'string' &&
      pass1.baseUploadLocalNames.has(node.name) &&
      !walk.isShadowed(node.name)
    ) {
      rewriteBaseUploadIdentifier(
        source,
        node,
        walk.parent,
        walk.ancestors,
        edits
      );
      return;
    }

    const diagnoseNamespaceMember = (
      targetNode: AstNode,
      namespace: string,
      propName: string,
      nsMod: string
    ) => {
      const renamed = resolveSymbolRename(nsMod, propName);
      if (renamed) {
        scheduleTodo(
          targetNode,
          walk.ancestors,
          'manual',
          'v54-namespace-retired-member',
          `Namespace access "${namespace}.${propName}" on "${nsMod}" targets a moved/renamed export; import "${renamed.targetName}" from "${renamed.targetModule}" instead.`
        );
      } else if (
        nsMod === '@platejs/playwright' &&
        !V54_PLAYWRIGHT_PUBLIC_EXPORTS.has(propName)
      ) {
        scheduleTodo(
          targetNode,
          walk.ancestors,
          'manual',
          'v54-removed-export',
          `Namespace access "${namespace}.${propName}" references a removed v53 "@platejs/playwright" export.`,
          'v54 @platejs/playwright replaced v53 plugin helpers with createBrowserEditorHarness, test, and expect from "@platejs/playwright" plus browserHandle from "platejs/test".'
        );
      } else if (
        nsMod === '@platejs/test-utils' &&
        !V54_PLATEJS_TEST_EXPORTS.has(propName)
      ) {
        scheduleTodo(
          targetNode,
          walk.ancestors,
          'manual',
          'v54-removed-export',
          `Namespace access "${namespace}.${propName}" references an export removed from "platejs/test".`,
          propName === 'createEditor'
            ? 'Use createEditorFromFixture from "platejs/test" or createEditor from "platejs".'
            : propName === 'getHtmlDocument'
              ? 'Use parseHtml from "platejs/html" or DOMParser in test environments.'
              : `Export "${propName}" from "@platejs/test-utils" does not exist in "platejs/test".`
        );
      } else {
        const removedReason = AX_W11_REMOVED_EXPORTS[`${nsMod}#${propName}`];
        if (removedReason) {
          scheduleTodo(
            targetNode,
            walk.ancestors,
            'manual',
            'v54-removed-export',
            `Namespace access "${namespace}.${propName}" references a removed v54 export.`,
            removedReason
          );
        }
      }
    };

    if (
      (node.type === 'VariableDeclarator' &&
        isAstNode(node.id) &&
        node.id.type === 'ObjectPattern' &&
        isAstNode(node.init)) ||
      (node.type === 'AssignmentExpression' &&
        isAstNode(node.left) &&
        node.left.type === 'ObjectPattern' &&
        isAstNode(node.right))
    ) {
      const pattern = (
        node.type === 'VariableDeclarator' ? node.id : node.left
      ) as AstNode;
      const rhs = unwrapTsExpr(
        (node.type === 'VariableDeclarator' ? node.init : node.right) as AstNode
      );
      if (
        rhs &&
        rhs.type === 'Identifier' &&
        typeof rhs.name === 'string' &&
        !walk.isShadowed(rhs.name)
      ) {
        const nsMod = pass1.namespaceImports.get(rhs.name);
        if (nsMod) {
          for (const property of (pattern.properties as AstNode[]) ?? []) {
            if (property.type !== 'ObjectProperty') continue;
            const propName =
              getPropertyName(property) ?? staticStringProp(property.key);
            if (propName) {
              diagnoseNamespaceMember(property, rhs.name, propName, nsMod);
            }
          }
        }
      }
    }

    const member =
      walk.parent?.type === 'JSXClosingElement' ? null : namespaceMember(node);
    const nsMod =
      member && !walk.isShadowed(member.namespace)
        ? pass1.namespaceImports.get(member.namespace)
        : undefined;
    if (member && nsMod) {
      diagnoseNamespaceMember(node, member.namespace, member.name, nsMod);
    }

    if (
      node.type === 'CallExpression' ||
      node.type === 'OptionalCallExpression'
    ) {
      const callee = node.callee as AstNode;
      const args = (node.arguments as AstNode[]) ?? [];

      if (
        callee.type === 'MemberExpression' &&
        !callee.computed &&
        isAstNode(callee.property) &&
        callee.property.type === 'Identifier' &&
        callee.property.name === 'withComponent'
      ) {
        if (!isPlatePluginReceiver(callee.object)) {
          return;
        }
        if (
          args.length === 1 &&
          args[0] &&
          args[0].type !== 'SpreadElement' &&
          !isAlreadyConfiguredCall(callee.object) &&
          !isParentConfigureCall(walk.ancestors)
        ) {
          const argText = source.slice(
            getNodeStart(args[0]),
            getNodeEnd(args[0])
          );
          edits.push({
            end: getNodeEnd(node),
            replacement: `configure({ component: ${argText} })`,
            start: getNodeStart(callee.property),
          });
        } else {
          scheduleTodo(
            node,
            walk.ancestors,
            'manual',
            'v53-with-component',
            '.withComponent() was removed in v54; merge into one terminal .configure({ component }) call or use nodeView() from platejs/react.'
          );
        }
        return;
      }

      if (
        pass1.hasPlateImport &&
        callee.type === 'Identifier' &&
        callee.name === 'useEditor' &&
        !walk.isShadowed('useEditor') &&
        isAstNode(node.typeParameters)
      ) {
        edits.push({
          end: getNodeEnd(node.typeParameters),
          replacement: '',
          start: getNodeStart(node.typeParameters),
        });
      }

      if (
        pass1.hasPlateImport &&
        callee.type === 'Identifier' &&
        callee.name === 'useEditorSelector' &&
        !walk.isShadowed('useEditorSelector') &&
        args.length >= 2 &&
        args[1]?.type === 'ArrayExpression' &&
        Array.isArray(args[1].elements) &&
        args[1].elements.length === 0
      ) {
        scheduleTodo(
          node,
          walk.ancestors,
          'manual',
          'use-editor-selector-empty-deps',
          'useEditorSelector(fn, []) throws TypeError in v54; pass { dependsOn: [...] } or omit the second argument.',
          'Replace [] with { dependsOn: ["selection", "marks"] } (or another non-empty dependency list) or drop the 2nd argument.'
        );
      }

      if (
        (callee.type === 'MemberExpression' ||
          callee.type === 'OptionalMemberExpression') &&
        !callee.computed &&
        isAstNode(callee.property) &&
        callee.property.type === 'Identifier' &&
        callee.property.name === 'overrideEditor'
      ) {
        scheduleTodo(
          node,
          walk.ancestors,
          'manual',
          'v53-override-editor',
          '.overrideEditor(...) was removed in v54; use override(Command, ({ input, next, tx }) => ...) inside definePlugin({ key, build: () => [...] }) instead.',
          'Import definePlugin and override from "platejs" and register command overrides in build().'
        );
        return;
      }

      if (
        callee.type === 'Identifier' &&
        typeof callee.name === 'string' &&
        pass1.platePluginBuilders.has(callee.name) &&
        !walk.isShadowed(callee.name)
      ) {
        checkLegacyPluginBuilderShape(node, args, walk.ancestors, scheduleTodo);
      }

      if (
        callee.type === 'Identifier' &&
        typeof callee.name === 'string' &&
        pass1.plateEditorCreators.has(callee.name) &&
        !walk.isShadowed(callee.name)
      ) {
        const firstArg = unwrapTsExpr(args[0]);
        if (firstArg?.type === 'ObjectExpression') {
          const props = (firstArg.properties as AstNode[]) ?? [];
          const hasInitialValue = props.some(
            (p) =>
              p.type === 'ObjectProperty' &&
              getPropertyName(p) === 'initialValue'
          );
          const valueProp = props.find(
            (p) => p.type === 'ObjectProperty' && getPropertyName(p) === 'value'
          );
          if (valueProp && !hasInitialValue) {
            const keyNode = valueProp.key as AstNode;
            if (valueProp.shorthand) {
              edits.push({
                end: getNodeEnd(valueProp),
                replacement: 'initialValue: value',
                start: getNodeStart(valueProp),
              });
            } else {
              edits.push({
                end: getNodeEnd(keyNode),
                replacement: 'initialValue',
                start: getNodeStart(keyNode),
              });
            }
          }
        }
      }

      if (
        callee.type === 'MemberExpression' &&
        !callee.computed &&
        isAstNode(callee.property) &&
        callee.property.type === 'Identifier' &&
        (callee.property.name === 'getApi' ||
          callee.property.name === 'getTransforms')
      ) {
        const method = String(callee.property.name);
        scheduleTodo(
          node,
          walk.ancestors,
          'manual',
          'editor-get-api-removed',
          `editor.${method}(...) was removed in v54; use standalone functions from 'platejs' or its feature subpaths instead.`
        );
      }

      if (
        allowEditorMemberDiagnostics &&
        (callee.type === 'MemberExpression' ||
          callee.type === 'OptionalMemberExpression') &&
        !callee.computed &&
        isAstNode(callee.property) &&
        callee.property.type === 'Identifier' &&
        callee.property.name === 'getType' &&
        isEditorReceiver(callee.object)
      ) {
        scheduleTodo(
          node,
          walk.ancestors,
          'manual',
          'editor-get-type-removed',
          'editor.getType(...) was removed in v54; use pluginElementType(editor, Plugin) from platejs instead.',
          'Import pluginElementType from "platejs".'
        );
      }

      if (
        allowEditorMemberDiagnostics &&
        (callee.type === 'MemberExpression' ||
          callee.type === 'OptionalMemberExpression') &&
        !callee.computed &&
        isAstNode(callee.property) &&
        callee.property.type === 'Identifier' &&
        typeof callee.property.name === 'string' &&
        REMOVED_EDITOR_HISTORY_METHODS.has(callee.property.name) &&
        isStrictEditorReceiver(callee.object)
      ) {
        const method = callee.property.name;
        scheduleTodo(
          node,
          walk.ancestors,
          'manual',
          'editor-history-removed',
          `editor.${method}() was removed in v54; use ${method}(editor) from platejs or useEditorHistory() from platejs/react instead.`,
          'Import undo / redo from "platejs" (or useEditorHistory from "platejs/react").'
        );
      }

      if (
        (callee.type === 'MemberExpression' ||
          callee.type === 'OptionalMemberExpression') &&
        !callee.computed &&
        isAstNode(callee.property) &&
        callee.property.type === 'Identifier' &&
        typeof callee.property.name === 'string' &&
        REMOVED_EDITOR_OPTION_METHODS.has(callee.property.name) &&
        isEditorReceiver(callee.object)
      ) {
        const method = callee.property.name;
        scheduleTodo(
          node,
          walk.ancestors,
          'manual',
          'editor-options-removed',
          `editor.${method}(...) was removed in v54; use standalone feature hooks, selectors, or extension state instead.`
        );
      }

      if (
        callee.type === 'Identifier' &&
        typeof callee.name === 'string' &&
        REMOVED_PLUGIN_HOOKS.has(callee.name) &&
        !walk.isShadowed(callee.name)
      ) {
        const hookName = callee.name;
        scheduleTodo(
          node,
          walk.ancestors,
          'manual',
          'plugin-hooks-removed',
          `${hookName}(...) was removed in v54; use useEditor(), useEditorSelector(), or standalone feature hooks instead.`
        );
      }

      if (
        callee.type === 'Identifier' &&
        callee.name === 'serializePlainText' &&
        !walk.isShadowed('serializePlainText')
      ) {
        diagnostics.push(
          makeDiagnostic(
            filePath,
            node,
            'warning',
            'v53-serialize-plain-text',
            'v54 serializePlainText returns { data, diagnostics } and expects (editor) or (document, { plugins }).',
            'Use serializePlainText(editor).data for a live editor, or serializePlainText(document, { plugins }).data when detached.'
          )
        );
      }
      return;
    }

    if (
      allowEditorMemberDiagnostics &&
      (node.type === 'MemberExpression' ||
        node.type === 'OptionalMemberExpression') &&
      !node.computed &&
      isAstNode(node.property) &&
      node.property.type === 'Identifier' &&
      (node.property.name === 'children' ||
        node.property.name === 'selection') &&
      isStrictEditorReceiver(node.object)
    ) {
      if (node.property.name === 'children') {
        scheduleTodo(
          node,
          walk.ancestors,
          'manual',
          'editor-children-removed',
          'editor.children was removed in v54; use valueOf(editor).children from platejs instead.',
          'Import valueOf from "platejs" and read valueOf(editor).children.'
        );
      } else {
        scheduleTodo(
          node,
          walk.ancestors,
          'manual',
          'editor-selection-removed',
          'editor.selection was removed in v54; use selectionGet(editor) from platejs instead.',
          'Import selectionGet from "platejs" and read selectionGet(editor).'
        );
      }
      return;
    }

    if (
      (node.type === 'MemberExpression' ||
        node.type === 'OptionalMemberExpression') &&
      !node.computed &&
      isAstNode(node.property) &&
      node.property.type === 'Identifier' &&
      node.property.name === 'api' &&
      isEditorReceiver(node.object) &&
      (walk.parent?.type === 'MemberExpression' ||
        walk.parent?.type === 'OptionalMemberExpression') &&
      walk.parent.object === node
    ) {
      scheduleTodo(
        node,
        walk.ancestors,
        'manual',
        'editor-api-removed',
        'editor.api.* was removed in v54; use standalone queries, tree helpers, or feature helpers from platejs instead.'
      );
      return;
    }

    if (
      node.type === 'MemberExpression' &&
      !node.computed &&
      isAstNode(node.property) &&
      node.property.type === 'Identifier' &&
      node.property.name === 'tf'
    ) {
      scheduleTodo(
        node,
        walk.ancestors,
        'manual',
        'editor-tf-removed',
        'editor.tf was removed in v54; use editor.update((tx) => ...) with standalone verbs, commands, or feature helpers.'
      );
      return;
    }

    if (
      node.type === 'JSXOpeningElement' &&
      isAstNode(node.name) &&
      node.name.type === 'JSXIdentifier' &&
      typeof node.name.name === 'string' &&
      pass1.plateRootComponents.has(node.name.name) &&
      !walk.isShadowed(node.name.name)
    ) {
      const attrs = (node.attributes as AstNode[]) ?? [];
      const onChangeAttr = attrs.find(
        (a) =>
          a.type === 'JSXAttribute' &&
          isAstNode(a.name) &&
          a.name.type === 'JSXIdentifier' &&
          a.name.name === 'onChange'
      );
      if (onChangeAttr) {
        scheduleTodo(
          onChangeAttr,
          walk.ancestors,
          'manual',
          'plate-on-change',
          '<EditorRoot onChange> was replaced by onValueChange, onSelectionChange, and onCommit in v54.'
        );
      }
      return;
    }

    if (allowElementTypeRewrites && node.type === 'ObjectExpression') {
      rewriteLegacyElementObject(
        source,
        node,
        walk.ancestors,
        edits,
        scheduleTodo
      );
    }
  });

  const combinedEdits = mergeTodoEdits(edits, todoEdits);

  return {
    code: applyCodemodEdits(source, combinedEdits),
    editsCount: combinedEdits.length,
  };
};
