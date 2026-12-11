import { type EditorCommit, type NodeKey, TextApi } from '../..';
import { keyMovedAt } from '../../core/commit';
import { getNodeKey as editorGetNodeKey } from '../editable/runtime-editor-api';
import { readNodeByKey } from '../editable/runtime-live-state';
import type { ReactRuntimeEditor } from '../plugin/react-editor';
import { didSyncTextPathToDOM } from './use-plite-node-ref';

type PliteRuntimeSelectorUpdatePolicy =
  | 'model-truth'
  | 'skip-synced-text-render';

const shouldUpdateEmptyTextForParentStructure = (
  editor: ReactRuntimeEditor,
  nodeKey: NodeKey,
  change: EditorCommit
) => {
  if (!change.changed.hasAny('structure')) {
    return false;
  }

  const { node, path } = readNodeByKey(editor, nodeKey);

  if (!path || !TextApi.isText(node) || node.text !== '') {
    return false;
  }

  const parentNodeKey = editorGetNodeKey(editor, path.slice(0, -1));

  return Boolean(
    parentNodeKey &&
    change.changed.hasNodeKey(parentNodeKey, 'node', editor.read.view.root())
  );
};

export const shouldUpdateRuntimeNode = (
  editor: ReactRuntimeEditor,
  nodeKey: NodeKey | null,
  change?: EditorCommit,
  updatePolicy: PliteRuntimeSelectorUpdatePolicy = 'model-truth'
) => {
  if (
    updatePolicy === 'skip-synced-text-render' &&
    shouldSkipSyncedTextRender(editor, nodeKey, change)
  ) {
    return false;
  }

  if (!nodeKey || !change) {
    return true;
  }

  const root = editor.read.view.root();

  return (
    change.changed.hasNodeKey(nodeKey, 'node', root) ||
    keyMovedAt(change.changed, nodeKey, root) ||
    shouldUpdateEmptyTextForParentStructure(editor, nodeKey, change)
  );
};

const isAncestorOrSelfPath = (
  ancestor: readonly number[],
  path: readonly number[]
) =>
  ancestor.length <= path.length &&
  ancestor.every((part, index) => part === path[index]);

const shouldSkipSyncedTextRender = (
  editor: ReactRuntimeEditor,
  nodeKey: NodeKey | null,
  change?: EditorCommit
) => {
  if (
    !change?.changed.hasAny('text') ||
    change.tags.includes('historic') ||
    change.changed.hasAny('structure') ||
    change.changed.hasAny('properties') ||
    !nodeKey
  ) {
    return false;
  }

  const { path } = readNodeByKey(editor, nodeKey);

  if (!path) {
    return false;
  }

  const relevantTextPaths = change.changed
    .nodeKeys('text', editor.read.view.root())
    .flatMap((textNodeKey) => {
      const textPath = readNodeByKey(editor, textNodeKey).path;

      return textPath && isAncestorOrSelfPath(path, textPath) ? [textPath] : [];
    });

  return (
    relevantTextPaths.length > 0 &&
    relevantTextPaths.every((textPath) =>
      didSyncTextPathToDOM(editor, textPath)
    )
  );
};

export const shouldUpdateMountedNodeRender = (
  editor: ReactRuntimeEditor,
  nodeKey: NodeKey | null,
  change?: EditorCommit
) =>
  shouldUpdateRuntimeNode(editor, nodeKey, change, 'skip-synced-text-render');
