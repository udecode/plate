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
import { detectQuote } from '../../imports';
import {
  applyCodemodEdits,
  buildTodoCommentEdit,
  mergeTodoEdits,
} from '../../splice';
import type { CodemodDiagnostic, CodemodEdit } from '../../types';
import {
  AX_W11_REMOVED_EXPORTS,
  resolveSymbolRename,
  V53_STRUCTURAL_ELEMENT_DIAGNOSTICS,
  V53_TO_V54_ELEMENT_TYPE_RENAMES,
} from '../v53-to-v54-classification';
import type { Pass1Result } from './imports-pass';

const LEGACY_HEADING_RE = /^h([1-6])$/;
const EDITOR_IDENTIFIER_RE = /editor/i;
const STRICT_EDITOR_IDENTIFIER_RE = /editor$/i;
const V53_NON_IMPORT_SIGNAL_RE =
  /(?:\b(?:usePlateEditor|createPlateEditor|createSlateEditor|createPlatePlugin|createSlatePlugin|toPlatePlugin|usePluginOption|usePluginOptions|useEditorPlugin|PlateContent|PlateElement|PlateLeaf|PlateText|PlateStatic|serializePlainText)\b|\.(?:withComponent|overrideEditor)\s*\(|\.tf\b|\??\.(?:getOption|setOption|getOptions)\s*\(|\b[A-Za-z0-9_$]*[Ee]ditor\??\.api\.)/;
const REMOVED_EDITOR_OPTION_METHODS = new Set([
  'getOption',
  'getOptions',
  'setOption',
]);
const REMOVED_EDITOR_HISTORY_METHODS = new Set(['redo', 'undo']);
const REMOVED_PLUGIN_HOOKS = new Set([
  'useEditorPlugin',
  'usePluginOption',
  'usePluginOptions',
]);
const V54_DEFINE_PLUGIN_VALID_KEYS = new Set([
  'build',
  'conflicts',
  'key',
  'options',
  'requires',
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
    const key = `${targetStart}:${code}`;
    if (scheduledTodos.has(key)) return;
    scheduledTodos.add(key);

    diagnostics.push(makeDiagnostic(filePath, node, kind, code, message, hint));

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
      const { parent } = walk;
      if (
        !parent ||
        parent.type === 'ImportSpecifier' ||
        parent.type === 'ExportSpecifier' ||
        parent.type === 'TSTypeQuery' ||
        parent.type === 'TSTypeReference' ||
        (parent.type === 'MemberExpression' &&
          !parent.computed &&
          parent.property === node) ||
        (parent.type === 'ObjectProperty' &&
          !parent.computed &&
          parent.key === node &&
          !parent.shorthand)
      ) {
        return;
      }

      const grand = walk.ancestors.at(-2);
      if (
        parent.type === 'MemberExpression' &&
        parent.object === node &&
        !parent.computed &&
        isAstNode(parent.property) &&
        parent.property.type === 'Identifier' &&
        parent.property.name === 'configure' &&
        grand &&
        grand.type === 'CallExpression' &&
        grand.callee === parent
      ) {
        const callArgs = (grand.arguments as AstNode[]) ?? [];
        const firstArg = callArgs[0];
        if (!firstArg) {
          edits.push({
            end: getNodeEnd(grand),
            replacement: 'configure({ dragDrop: false })',
            start: getNodeStart(parent.property),
          });
        } else if (firstArg.type === 'ObjectExpression') {
          const props = (firstArg.properties as AstNode[]) ?? [];
          const hasDragDrop = props.some(
            (p) =>
              p.type === 'ObjectProperty' && getPropertyName(p) === 'dragDrop'
          );
          if (!hasDragDrop) {
            if (props.length === 0) {
              edits.push({
                end: getNodeEnd(firstArg),
                replacement: '{ dragDrop: false }',
                start: getNodeStart(firstArg),
              });
            } else {
              const firstPropStart = getNodeStart(props[0]);
              edits.push({
                end: firstPropStart,
                replacement: 'dragDrop: false, ',
                start: firstPropStart,
              });
            }
          }
        } else {
          const argText = source.slice(
            getNodeStart(firstArg),
            getNodeEnd(firstArg)
          );
          edits.push({
            end: getNodeEnd(firstArg),
            replacement: `{ dragDrop: false, ...${argText} }`,
            start: getNodeStart(firstArg),
          });
        }
        return;
      }

      if (
        parent.type === 'ObjectProperty' &&
        parent.shorthand &&
        parent.value === node
      ) {
        edits.push({
          end: getNodeEnd(node),
          replacement: `${node.name}: ${node.name}.configure({ dragDrop: false })`,
          start: getNodeStart(node),
        });
      } else {
        edits.push({
          end: getNodeEnd(node),
          replacement: `${node.name}.configure({ dragDrop: false })`,
          start: getNodeStart(node),
        });
      }
      return;
    }

    if (
      (node.type === 'MemberExpression' ||
        node.type === 'OptionalMemberExpression') &&
      !node.computed &&
      isAstNode(node.object) &&
      node.object.type === 'Identifier' &&
      typeof node.object.name === 'string' &&
      pass1.namespaceImports.has(node.object.name) &&
      !walk.isShadowed(node.object.name) &&
      isAstNode(node.property) &&
      node.property.type === 'Identifier' &&
      typeof node.property.name === 'string'
    ) {
      const nsMod = pass1.namespaceImports.get(node.object.name);
      if (!nsMod) return;
      const propName = node.property.name;
      const renamed = resolveSymbolRename(nsMod, propName);
      if (renamed) {
        scheduleTodo(
          node,
          walk.ancestors,
          'manual',
          'v54-namespace-retired-member',
          `Namespace access "${node.object.name}.${propName}" on "${nsMod}" targets a moved/renamed export; import "${renamed.targetName}" from "${renamed.targetModule}" instead.`
        );
      } else {
        const removedReason = AX_W11_REMOVED_EXPORTS[`${nsMod}#${propName}`];
        if (removedReason) {
          scheduleTodo(
            node,
            walk.ancestors,
            'manual',
            'v54-removed-export',
            `Namespace access "${node.object.name}.${propName}" references a removed v54 export.`,
            removedReason
          );
        }
      }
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
        if (args.length === 1 && args[0] && args[0].type !== 'SpreadElement') {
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
            '.withComponent() was removed in v54; use .configure({ component }) instead.'
          );
        }
        return;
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
        const firstArg = unwrapTsExpr(args[0]);
        const pluginShapeHint =
          'In v54, definePlugin requires { key, build: ({ options }) => [...] } (valid keys: key, options, requires, conflicts, build). Move render to nodeView/markView, handlers to domEventFacet/keymap, overrideEditor to override(Command, ...), and plugin state to pluginStoreFacet.';
        if (
          firstArg?.type === 'ArrowFunctionExpression' ||
          firstArg?.type === 'FunctionExpression'
        ) {
          scheduleTodo(
            node,
            walk.ancestors,
            'manual',
            'v53-plugin-builder-shape',
            'Legacy v53 plugin builder function argument is not supported by definePlugin in v54; port to definePlugin({ key, build: () => [...] }) with facets, nodeView, or markView.',
            pluginShapeHint
          );
        } else if (firstArg?.type === 'ObjectExpression') {
          const props = (firstArg.properties as AstNode[]) ?? [];
          const invalidKeys: string[] = [];
          let hasBuild = false;
          let hasSpread = false;
          let hasOptions = false;
          let hasLegacyFunctionOptions = false;
          for (const prop of props) {
            if (prop.type === 'SpreadElement') {
              hasSpread = true;
              continue;
            }
            if (
              prop.type !== 'ObjectProperty' &&
              prop.type !== 'ObjectMethod'
            ) {
              continue;
            }
            const propName = getPropertyName(prop);
            if (!propName) continue;
            if (propName === 'build') {
              hasBuild = true;
            } else if (propName === 'options') {
              hasOptions = true;
              if (
                prop.type === 'ObjectMethod' ||
                (prop.type === 'ObjectProperty' &&
                  isAstNode(prop.value) &&
                  (prop.value.type === 'ArrowFunctionExpression' ||
                    prop.value.type === 'FunctionExpression'))
              ) {
                hasLegacyFunctionOptions = true;
              }
            } else if (!V54_DEFINE_PLUGIN_VALID_KEYS.has(propName)) {
              invalidKeys.push(propName);
            }
          }
          if (
            hasOptions &&
            ((!hasBuild && !hasSpread) || hasLegacyFunctionOptions)
          ) {
            invalidKeys.push('options');
          }
          if (!hasBuild && !hasSpread) {
            invalidKeys.push('missing build');
          }
          if (invalidKeys.length > 0) {
            scheduleTodo(
              node,
              walk.ancestors,
              'manual',
              'v53-plugin-builder-shape',
              `Legacy v53 plugin builder config (${invalidKeys.join(', ')}) is not supported by definePlugin in v54; port to definePlugin({ key, build: () => [...] }) with facets, nodeView, or markView.`,
              pluginShapeHint
            );
          }
        }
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
          `editor.${method}(...) was removed in v54; use standalone AX functions from 'platejs' or its feature subpaths instead.`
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
          'editor.children was removed in v54; use valueGet(editor).children from platejs instead.',
          'Import valueGet from "platejs" and read valueGet(editor).children.'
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
      const props = (node.properties as AstNode[]) ?? [];
      const hasChildren = props.some(
        (p) => p.type === 'ObjectProperty' && getPropertyName(p) === 'children'
      );
      if (!hasChildren) return;

      const typeProp = props.find(
        (p) => p.type === 'ObjectProperty' && getPropertyName(p) === 'type'
      );
      if (!typeProp || !isAstNode(typeProp.value)) return;
      if (typeProp.value.type !== 'StringLiteral') return;

      const rawType = String(typeProp.value.value);
      const quote = detectQuote(
        source.slice(getNodeStart(typeProp.value), getNodeEnd(typeProp.value))
      );

      const directRename = V53_TO_V54_ELEMENT_TYPE_RENAMES[rawType];
      if (directRename) {
        edits.push({
          end: getNodeEnd(typeProp.value),
          replacement: `${quote}${directRename}${quote}`,
          start: getNodeStart(typeProp.value),
        });
        return;
      }

      const headingMatch = LEGACY_HEADING_RE.exec(rawType);
      if (headingMatch) {
        const hasLevel = props.some(
          (p) => p.type === 'ObjectProperty' && getPropertyName(p) === 'level'
        );
        if (!hasLevel) {
          edits.push({
            end: getNodeEnd(typeProp),
            replacement: `${source.slice(getNodeStart(typeProp), getNodeStart(typeProp.value))}${quote}heading${quote}, level: ${headingMatch[1]}`,
            start: getNodeStart(typeProp),
          });
        }
        return;
      }

      if (rawType === 'th') {
        const hasHeader = props.some(
          (p) => p.type === 'ObjectProperty' && getPropertyName(p) === 'header'
        );
        if (!hasHeader) {
          edits.push({
            end: getNodeEnd(typeProp),
            replacement: `${source.slice(getNodeStart(typeProp), getNodeStart(typeProp.value))}${quote}tableCell${quote}, header: true`,
            start: getNodeStart(typeProp),
          });
        }
        return;
      }

      const structuralDiag = V53_STRUCTURAL_ELEMENT_DIAGNOSTICS[rawType];
      if (structuralDiag) {
        scheduleTodo(
          typeProp,
          walk.ancestors,
          'manual',
          `v53-element-${rawType}`,
          structuralDiag
        );
      }
    }
  });

  const combinedEdits = mergeTodoEdits(edits, todoEdits);

  return {
    code: applyCodemodEdits(source, combinedEdits),
    editsCount: combinedEdits.length,
  };
};
