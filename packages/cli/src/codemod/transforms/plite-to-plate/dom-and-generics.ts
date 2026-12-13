import {
  type AstNode,
  getNodeEnd,
  getNodeStart,
  isAstNode,
  makeDiagnostic,
  type WalkContext,
  walkAst,
} from '../../ast';
import type { BindingMap } from '../../imports';
import { applyCodemodEdits } from '../../splice';
import type { CodemodEdit } from '../../types';
import {
  SAFE_DOM_EDITOR_CLIPBOARD_METHODS,
  SAFE_DOM_EDITOR_METHODS,
} from '../plite-to-plate-classification';
import {
  collectPliteImports,
  type PassContext,
  type PassResult,
} from './context';

const ATOMIC_RECEIVER_TYPES = new Set([
  'CallExpression',
  'Identifier',
  'MemberExpression',
  'OptionalCallExpression',
  'OptionalMemberExpression',
  'ParenthesizedExpression',
  'ThisExpression',
]);

const formatReceiver = (source: string, node: AstNode): string => {
  const text = source.slice(getNodeStart(node), getNodeEnd(node));
  return ATOMIC_RECEIVER_TYPES.has(node.type) ? text : `(${text})`;
};

type DomEditorCallTarget = {
  isClipboard: boolean;
  propName: string;
  rootName: string;
};

const matchDomEditorCall = (callee: AstNode): DomEditorCallTarget | null => {
  if (callee.type !== 'MemberExpression' || callee.computed) return null;
  const prop = callee.property as AstNode;
  if (prop.type !== 'Identifier' || typeof prop.name !== 'string') return null;

  const obj = callee.object as AstNode;
  if (obj.type === 'Identifier' && typeof obj.name === 'string') {
    return { isClipboard: false, propName: prop.name, rootName: obj.name };
  }

  if (
    obj.type === 'MemberExpression' &&
    !obj.computed &&
    (obj.object as AstNode).type === 'Identifier' &&
    typeof (obj.object as AstNode).name === 'string' &&
    (obj.property as AstNode).type === 'Identifier' &&
    (obj.property as AstNode).name === 'clipboard'
  ) {
    return {
      isClipboard: true,
      propName: prop.name,
      rootName: String((obj.object as AstNode).name),
    };
  }

  return null;
};

const rewriteDomEditorCall = (
  node: AstNode,
  target: DomEditorCallTarget,
  args: readonly AstNode[],
  bindings: BindingMap,
  source: string,
  walk: WalkContext,
  ctx: PassContext,
  edits: CodemodEdit[]
): boolean => {
  const binding = bindings.get(target.rootName);
  if (
    !binding ||
    binding.sourceModule !== 'plitejs/dom' ||
    binding.importedName !== 'DOMEditor'
  ) {
    return false;
  }

  if (walk.isShadowed(target.rootName)) {
    ctx.diagnostics.push(
      makeDiagnostic(
        ctx.filePath,
        node,
        'warning',
        'shadowed-binding',
        `Skipped rewriting shadowed identifier "${target.rootName}".`
      )
    );
    return false;
  }

  const allowlist = target.isClipboard
    ? SAFE_DOM_EDITOR_CLIPBOARD_METHODS
    : SAFE_DOM_EDITOR_METHODS;
  const firstArg = args[0];
  if (
    !allowlist.has(target.propName) ||
    !firstArg ||
    args.some((arg) => arg.type === 'SpreadElement')
  ) {
    ctx.diagnostics.push(
      makeDiagnostic(
        ctx.filePath,
        node,
        'manual',
        'dom-editor-unsupported',
        target.isClipboard
          ? `DOMEditor.clipboard.${target.propName}(...) cannot be rewritten 1:1.`
          : `DOMEditor.${target.propName}(...) cannot be rewritten 1:1 to editor.api.dom.${target.propName}(...).`,
        target.isClipboard
          ? 'Rewrite manually using editor.api.dom.clipboard.'
          : 'Rewrite manually or verify receiver and arguments.'
      )
    );
    return false;
  }

  const receiver = formatReceiver(source, firstArg);
  const rest = args
    .slice(1)
    .map((arg) => source.slice(getNodeStart(arg), getNodeEnd(arg)))
    .join(', ');
  const apiPrefix = target.isClipboard ? 'api.dom.clipboard' : 'api.dom';
  edits.push({
    end: getNodeEnd(node),
    replacement: `${receiver}.${apiPrefix}.${target.propName}(${rest})`,
    start: getNodeStart(node),
  });
  return true;
};

export const runPass1 = (
  source: string,
  ast: AstNode,
  ctx: PassContext
): PassResult => {
  const bindings = collectPliteImports(ast);
  const edits: CodemodEdit[] = [];

  walkAst(ast, (node, walk) => {
    if (node.type === 'CallExpression') {
      const callee = node.callee as AstNode;
      const args = (node.arguments as AstNode[]) ?? [];

      const domTarget = matchDomEditorCall(callee);
      if (
        domTarget &&
        rewriteDomEditorCall(
          node,
          domTarget,
          args,
          bindings,
          source,
          walk,
          ctx,
          edits
        )
      ) {
        return false;
      }

      if (callee.type === 'Identifier' && isAstNode(node.typeParameters)) {
        const calleeName = String(callee.name);
        const binding = bindings.get(calleeName);
        if (binding && !walk.isShadowed(calleeName)) {
          if (
            binding.sourceModule === 'plitejs/react' &&
            binding.importedName === 'useElement'
          ) {
            edits.push({
              end: getNodeEnd(node.typeParameters),
              replacement: '',
              start: getNodeStart(node.typeParameters),
            });
          } else if (
            (binding.sourceModule === 'plitejs' ||
              binding.sourceModule === 'plitejs/react') &&
            (binding.importedName === 'createEditor' ||
              binding.importedName === 'useCreateEditor')
          ) {
            edits.push({
              end: getNodeEnd(node.typeParameters),
              replacement: '',
              start: getNodeStart(node.typeParameters),
            });
            ctx.diagnostics.push(
              makeDiagnostic(
                ctx.filePath,
                node,
                'scaffold',
                'editor-value-generic',
                `Dropped explicit generic on ${binding.importedName}<...>(). Plate derives editor types from plugins.`,
                'Run `npx @platejs/cli generate` to generate exact schema types.'
              )
            );
          }
        }
      }
    }

    if (node.type === 'TSTypeReference') {
      const typeName = node.typeName as AstNode;
      if (typeName.type === 'Identifier') {
        const name = String(typeName.name);
        const binding = bindings.get(name);
        if (
          binding?.sourceModule === 'plitejs/history' &&
          binding.importedName === 'HistoryOptions' &&
          !walk.isShadowed(name)
        ) {
          edits.push({
            end: getNodeEnd(node),
            replacement: 'Partial<HistoryPluginState>',
            start: getNodeStart(node),
          });
          ctx.addedImports.push({
            importKind: 'type',
            importedName: 'HistoryPluginState',
            localName: 'HistoryPluginState',
            targetModule: 'platejs',
          });
        }
      }
    }

    return undefined;
  });

  return {
    code: applyCodemodEdits(source, edits),
    editsCount: edits.length,
  };
};
