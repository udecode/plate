import { use, useCallback } from 'react';

import {
  type EditorCommit,
  type Node,
  type Path,
  type NodeKey,
  type Text,
  TextApi,
} from '../..';
import { keyMovedAt } from '../../core/commit';
import { ElementContext, ElementNodeKeyContext } from '../context';
import { getNodeKey as editorGetNodeKey } from '../editable/runtime-editor-api';
import { readNodeByKey } from '../editable/runtime-live-state';
import type { ReactRuntimeEditor } from '../plugin/react-editor';
import { useEditorContext } from './use-editor-context';
import { useInternalEditorSelector } from './use-editor-selector';
import { didSyncTextPathToDOM } from './use-plite-node-ref';

/** Runtime/node payload passed to node selectors. */
type EditorNodeSelectorContext = {
  editor: ReactRuntimeEditor;
  node: Node | null;
  path: Path | null;
  nodeKey: NodeKey | null;
};

/** Node selector payload narrowed with the text node when available. */
export type EditorTextSelectorContext = EditorNodeSelectorContext & {
  text: Text | null;
};

/** Update-scoping options for selectors tied to a rendered node key. */
export type EditorRuntimeSelectorOptions = {
  includeRootOrderChanges?: boolean;
  nodeKey?: NodeKey | null;
};

type PliteRuntimeSelectorUpdatePolicy =
  | 'model-truth'
  | 'skip-synced-text-render';

type InternalEditorRuntimeSelectorOptions = EditorRuntimeSelectorOptions & {
  observeEmptyTextParentStructure?: boolean;
  updatePolicy?: PliteRuntimeSelectorUpdatePolicy;
};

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

const shouldUpdateRuntimeNode = (
  editor: ReactRuntimeEditor,
  nodeKey: NodeKey | null,
  change?: EditorCommit,
  updatePolicy: PliteRuntimeSelectorUpdatePolicy = 'model-truth',
  includeRootOrderChanges = false,
  observeEmptyTextParentStructure = false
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

  if (includeRootOrderChanges && change.changed.hasAny('root-order')) {
    return true;
  }

  const root = editor.read.view.root();

  if (
    change.changed.hasNodeKey(nodeKey, 'node', root) ||
    keyMovedAt(change.changed, nodeKey, root)
  ) {
    return true;
  }

  return (
    observeEmptyTextParentStructure &&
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
    change.changed.hasAny('properties')
  ) {
    return false;
  }

  if (!nodeKey) {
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

function useRuntimeNodeSelector<T>(
  selector: (context: EditorNodeSelectorContext) => T,
  equalityFn: ((a: T, b: T) => boolean) | undefined,
  {
    includeRootOrderChanges = false,
    nodeKey: nodeKeyProp,
    observeEmptyTextParentStructure = false,
    updatePolicy = 'model-truth',
  }: InternalEditorRuntimeSelectorOptions = {}
): T {
  const editor = useEditorContext();
  const contextNodeKey =
    nodeKeyProp == null
      ? (use(ElementNodeKeyContext) ?? use(ElementContext)?.nodeKey ?? null)
      : null;
  const nodeKey = nodeKeyProp ?? contextNodeKey;
  const nodeSelector = useCallback(
    (innerEditor: ReactRuntimeEditor) => {
      const { node, path } = readNodeByKey(innerEditor, nodeKey);

      return selector({
        editor: innerEditor,
        node,
        path,
        nodeKey,
      });
    },
    [nodeKey, selector]
  );
  const shouldUpdate = useCallback(
    (change?: EditorCommit) =>
      shouldUpdateRuntimeNode(
        editor,
        nodeKey,
        change,
        updatePolicy,
        includeRootOrderChanges,
        observeEmptyTextParentStructure
      ),
    [
      editor,
      includeRootOrderChanges,
      nodeKey,
      observeEmptyTextParentStructure,
      updatePolicy,
    ]
  );

  return useInternalEditorSelector(nodeSelector, {
    equalityFn,
    includeRootOrderChanges,
    profileId: nodeKey ? 'runtime-node' : 'runtime-node-missing-id',
    runtimeEventSource:
      updatePolicy === 'skip-synced-text-render' ? 'render' : 'node',
    nodeKey,
    shouldUpdate,
  });
}

/**
 * Subscribe to the Plite node rendered by the current runtime.
 *
 * Use this from element, leaf, or custom shell renderers that need node, path,
 * runtime, or root metadata without forcing unrelated runtimes to re-render.
 */
export function useNodeSelector<T>(
  selector: (context: EditorNodeSelectorContext) => T,
  equalityFn?: (a: T, b: T) => boolean,
  options: EditorRuntimeSelectorOptions = {}
): T {
  const { includeRootOrderChanges, nodeKey } = options;

  return useRuntimeNodeSelector(selector, equalityFn, {
    includeRootOrderChanges,
    nodeKey,
  });
}

export const shouldUpdateMountedNodeRender = (
  editor: ReactRuntimeEditor,
  nodeKey: NodeKey | null,
  change?: EditorCommit
) =>
  shouldUpdateRuntimeNode(
    editor,
    nodeKey,
    change,
    'skip-synced-text-render',
    false,
    true
  );

function useMountedNodeRenderSelector<T>(
  selector: (context: EditorNodeSelectorContext) => T,
  equalityFn: (a: T, b: T) => boolean = Object.is,
  options: EditorRuntimeSelectorOptions = {}
): T {
  const { includeRootOrderChanges, nodeKey } = options;

  return useRuntimeNodeSelector(selector, equalityFn, {
    includeRootOrderChanges,
    nodeKey,
    observeEmptyTextParentStructure: true,
    updatePolicy: 'skip-synced-text-render',
  });
}

/**
 * Subscribe to the text node rendered by the current runtime.
 *
 * The selector receives `text` when the runtime owns a Plite text node, or
 * `null` for element runtimes.
 */
export function useTextSelector<T>(
  selector: (context: EditorTextSelectorContext) => T,
  equalityFn?: (a: T, b: T) => boolean,
  options: EditorRuntimeSelectorOptions = {}
): T {
  const textSelector = useCallback(
    (context: EditorNodeSelectorContext) =>
      selector({
        ...context,
        text:
          context.node && TextApi.isText(context.node) ? context.node : null,
      }),
    [selector]
  );

  return useNodeSelector(textSelector, equalityFn, options);
}

export function useMountedTextRenderSelector<T>(
  selector: (context: EditorTextSelectorContext) => T,
  equalityFn?: (a: T, b: T) => boolean,
  options: EditorRuntimeSelectorOptions = {}
): T {
  const textSelector = useCallback(
    (context: EditorNodeSelectorContext) =>
      selector({
        ...context,
        text:
          context.node && TextApi.isText(context.node) ? context.node : null,
      }),
    [selector]
  );

  return useMountedNodeRenderSelector(textSelector, equalityFn, options);
}
