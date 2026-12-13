import {
  type AstNode,
  getNodeEnd,
  getNodeStart,
  isAstNode,
  makeDiagnostic,
  type WalkContext,
  walkAst,
} from '../../ast';
import {
  type BindingMap,
  collectDeclaredAndImportedNames,
} from '../../imports';
import { applyCodemodEdits } from '../../splice';
import type { CodemodEdit } from '../../types';
import { PLITE_TO_PLATE_SYMBOL_RENAMES } from '../plite-to-plate-classification';
import {
  CONTENT_COMPONENT_MODULES,
  CONTENT_COMPONENT_NAMES,
  collectPliteImports,
  type PassContext,
  type PassResult,
} from './context';
import { rewriteEditorConstructorCall } from './editor-options';

const JSX_COMPONENT_RENAMES: Readonly<Record<string, string>> = {
  Editable: 'EditorContent',
};

const OBSERVER_PROP_NAMES = new Set([
  'onCommit',
  'onSelectionChange',
  'onValueChange',
]);

const liftEditorRootProp = (
  node: AstNode,
  opening: AstNode,
  bindings: BindingMap,
  source: string,
  walk: WalkContext,
  ctx: PassContext,
  edits: CodemodEdit[]
) => {
  const attrs = (opening.attributes as AstNode[]) ?? [];
  const rootAttr = attrs.find(
    (attr) =>
      attr.type === 'JSXAttribute' &&
      (attr.name as AstNode).type === 'JSXIdentifier' &&
      (attr.name as AstNode).name === 'root'
  );
  if (!rootAttr) return;

  const hasSpread = attrs.some((a) => a.type === 'JSXSpreadAttribute');
  const hasObservers = attrs.some(
    (a) =>
      a.type === 'JSXAttribute' &&
      (a.name as AstNode).type === 'JSXIdentifier' &&
      OBSERVER_PROP_NAMES.has(String((a.name as AstNode).name))
  );
  const rawChildren = (node.children as AstNode[]) ?? [];
  const meaningfulChildren = rawChildren.filter(
    (child) =>
      !(
        child.type === 'JSXText' &&
        typeof child.value === 'string' &&
        child.value.trim() === ''
      )
  );
  const soleCandidate = meaningfulChildren[0];
  const soleChild =
    meaningfulChildren.length === 1 && soleCandidate?.type === 'JSXElement'
      ? soleCandidate
      : null;
  const childOpening = soleChild ? (soleChild.openingElement as AstNode) : null;
  const childNameNode = childOpening ? (childOpening.name as AstNode) : null;
  const childBinding =
    childNameNode?.type === 'JSXIdentifier' &&
    !walk.isShadowed(String(childNameNode.name))
      ? bindings.get(String(childNameNode.name))
      : undefined;
  const isEditableChild =
    !!childBinding &&
    CONTENT_COMPONENT_MODULES.has(childBinding.sourceModule) &&
    CONTENT_COMPONENT_NAMES.has(childBinding.importedName);
  const childAttrs = (childOpening?.attributes as AstNode[] | undefined) ?? [];
  const childHasRoot = childAttrs.some(
    (a) =>
      a.type === 'JSXAttribute' &&
      (a.name as AstNode).type === 'JSXIdentifier' &&
      (a.name as AstNode).name === 'root'
  );
  const childHasSpread = childAttrs.some(
    (a) => a.type === 'JSXSpreadAttribute'
  );

  if (
    !hasSpread &&
    !hasObservers &&
    soleChild &&
    childOpening &&
    childNameNode &&
    isEditableChild &&
    !childHasRoot &&
    !childHasSpread
  ) {
    const rootAttrText = source.slice(
      getNodeStart(rootAttr),
      getNodeEnd(rootAttr)
    );
    let removeStart = getNodeStart(rootAttr);
    while (
      removeStart > getNodeStart(opening) &&
      source[removeStart - 1] === ' '
    ) {
      removeStart -= 1;
    }
    edits.push({
      end: getNodeEnd(rootAttr),
      replacement: '',
      start: removeStart,
    });
    const insertAt = isAstNode(childOpening.typeParameters)
      ? getNodeEnd(childOpening.typeParameters)
      : getNodeEnd(childNameNode);
    edits.push({
      end: insertAt,
      replacement: ` ${rootAttrText}`,
      start: insertAt,
    });
  } else {
    ctx.diagnostics.push(
      makeDiagnostic(
        ctx.filePath,
        rootAttr,
        'manual',
        'editor-root-prop',
        'Plate EditorRoot does not accept a root prop; move root onto EditorContent and verify hooks/callbacks.'
      )
    );
  }
};

export const runPass2 = (
  source: string,
  ast: AstNode,
  ctx: PassContext
): PassResult => {
  const bindings = collectPliteImports(ast);
  const edits: CodemodEdit[] = [];
  let pass2Scope: ReturnType<typeof collectDeclaredAndImportedNames> | null =
    null;

  walkAst(ast, (node, walk) => {
    if (node.type === 'CallExpression') {
      const callee = node.callee as AstNode;
      if (callee.type === 'Identifier') {
        const calleeName = String(callee.name);
        const binding = bindings.get(calleeName);
        if (
          binding &&
          !walk.isShadowed(calleeName) &&
          (binding.sourceModule === 'plitejs' ||
            binding.sourceModule === 'plitejs/react') &&
          (binding.importedName === 'createEditor' ||
            binding.importedName === 'useCreateEditor')
        ) {
          rewriteEditorConstructorCall(
            node,
            binding,
            bindings,
            source,
            walk,
            ctx,
            edits
          );
        }
      }
      return;
    }

    if (node.type === 'JSXElement') {
      const opening = node.openingElement as AstNode;
      const openingName = opening.name as AstNode;
      if (openingName.type !== 'JSXIdentifier') return;

      const tagName = String(openingName.name);
      const binding = bindings.get(tagName);
      if (!binding || walk.isShadowed(tagName)) return;

      if (
        binding.sourceModule === 'plitejs/react' &&
        binding.importedName === 'EditorRoot'
      ) {
        liftEditorRootProp(node, opening, bindings, source, walk, ctx, edits);
      }

      const candidateName = JSX_COMPONENT_RENAMES[binding.importedName];
      const renameRule =
        candidateName && binding.localName === binding.importedName
          ? PLITE_TO_PLATE_SYMBOL_RENAMES[
              `${binding.sourceModule}#${binding.importedName}`
            ]
          : undefined;
      if (renameRule && candidateName) {
        pass2Scope ??= collectDeclaredAndImportedNames(ast);
        if (
          !pass2Scope.isTargetOccupied(
            renameRule.targetModule,
            renameRule.targetName
          )
        ) {
          edits.push({
            end: getNodeEnd(openingName),
            replacement: candidateName,
            start: getNodeStart(openingName),
          });
          const closing = node.closingElement as AstNode | null | undefined;
          if (closing && (closing.name as AstNode).type === 'JSXIdentifier') {
            const closingName = closing.name as AstNode;
            edits.push({
              end: getNodeEnd(closingName),
              replacement: candidateName,
              start: getNodeStart(closingName),
            });
          }
        }
      }
    }
  });

  return {
    code: applyCodemodEdits(source, edits),
    editsCount: edits.length,
  };
};
