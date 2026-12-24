import {
  type AstNode,
  findEnclosingStatementOrJsx,
  getNodeEnd,
  getNodeStart,
  getPropertyName,
  isAstNode,
  makeDiagnostic,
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
  V53_STRUCTURAL_ELEMENT_DIAGNOSTICS,
  V53_TO_V54_ELEMENT_TYPE_RENAMES,
} from '../v53-to-v54-classification';
import type { Pass1Result } from './imports-pass';

const LEGACY_HEADING_RE = /^h([1-6])$/;

export const runPass2 = (
  source: string,
  ast: AstNode,
  filePath: string,
  pass1: Pick<Pass1Result, 'plateEditorCreators' | 'plateRootComponents'>,
  diagnostics: CodemodDiagnostic[]
): { code: string; editsCount: number } => {
  const program = ast.program as AstNode;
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
    if (node.type === 'CallExpression') {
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
        callee.type === 'Identifier' &&
        typeof callee.name === 'string' &&
        pass1.plateEditorCreators.has(callee.name) &&
        !walk.isShadowed(callee.name)
      ) {
        const firstArg = args[0];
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

    if (node.type === 'ObjectExpression') {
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
