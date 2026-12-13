import { withEditorUpdateRootScope } from '../core/draft-selection';
import { getEditorSchema } from '../core/editor-runtime';
import {
  above as editorAbove,
  getSelection as editorGetSelection,
  hasPath as editorHasPath,
  levels as editorLevels,
  parent as editorParent,
} from '../core/editor-static-api';
import { getEditorUpdateRoot } from '../core/owner-store';
import type { AnyEditor, EditorBreakExitOptions } from '../interfaces/editor';
import type { Element } from '../interfaces/element';
import { NodeApi, type NodeEntry } from '../interfaces/node';
import { type Path, PathApi } from '../interfaces/path';
import { RangeApi } from '../interfaces/range';
import { SelectionApi } from '../interfaces/selection';
import {
  buildDefaultChild,
  insertDefaultChild,
  lastChildChain,
} from './insert-default-child';
import { node as editorNode } from './node';

export const exitBreak = (
  editor: AnyEditor,
  { before = false, match }: EditorBreakExitOptions = {}
) => {
  const selection = editorGetSelection(editor);

  if (!selection) {
    return false;
  }

  const root = SelectionApi.root(selection) ?? getEditorUpdateRoot(editor);

  return withEditorUpdateRootScope(editor, root, () => {
    const schema = getEditorSchema(editor);
    let block: NodeEntry<Element> | undefined;
    let isNodeSelection = false;

    if (SelectionApi.isNode(selection)) {
      if (selection.paths.length !== 1) return false;

      const [selectedPath] = selection.paths;

      if (
        !selectedPath ||
        selectedPath.length === 0 ||
        !editorHasPath(editor, selectedPath)
      ) {
        return false;
      }

      const [selectedNode] = editorNode(editor, selectedPath);

      if (!NodeApi.isElement(selectedNode) || !schema.isBlock(selectedNode)) {
        return false;
      }

      block = [selectedNode, selectedPath];
      isNodeSelection = true;
    } else if (RangeApi.isRange(selection) && RangeApi.isCollapsed(selection)) {
      block = editorAbove(editor, {
        at: selection.anchor,
        match: (node): node is Element =>
          NodeApi.isElement(node) && schema.isBlock(node),
        voids: true,
      });
    } else {
      return false;
    }

    if (!block) return false;

    const [node, blockPath] = block;
    const landingAt = (path: Path) => (before ? path : PathApi.next(path));
    const ownsExit = (element: Element) =>
      schema.getElementBehavior(element).ownsExit;

    if (ownsExit(node) && (!match || match(node, blockPath))) {
      const at = landingAt(blockPath);
      const landing = buildDefaultChild(editor, at);

      if (landing && !lastChildChain(landing).some(ownsExit)) {
        return insertDefaultChild(editor, at, { block: landing });
      }
    }

    const landsInOwnType = (landing: Element, ancestor: Element) =>
      lastChildChain(landing).some(({ type }) => type === ancestor.type);
    const admitsTextBlock = (path: Path) => {
      const [parent] = editorParent(editor, path);

      if (!NodeApi.isElement(parent)) return false;

      const program = schema.getElementContent(parent.type);

      if (!program) return true;

      return [...(program.remainder ?? program).allowedElementTypes].some(
        (type) => schema.isElementTypeInGroup(type, 'textBlock')
      );
    };

    const levelsStart =
      isNodeSelection &&
      !ownsExit(node) &&
      !schema.isElementTypeInGroup(node.type, 'textBlock')
        ? blockPath
        : PathApi.parent(blockPath);

    for (const [ancestor, path] of editorLevels(editor, {
      at: levelsStart,
      reverse: true,
      voids: true,
    })) {
      if (!NodeApi.isElement(ancestor) || path.length === 0) continue;
      if (match && !match(ancestor, path)) continue;
      if (path.length === 1) return insertDefaultChild(editor, landingAt(path));
      if (!admitsTextBlock(path)) continue;

      const at = landingAt(path);
      const landing = buildDefaultChild(editor, at);

      if (landing && landsInOwnType(landing, ancestor)) continue;

      return insertDefaultChild(editor, at, { block: landing });
    }

    return insertDefaultChild(editor, landingAt(blockPath));
  });
};
