import { BoardImagePlugin } from '..';
import {
  AuthoredPolicyPort,
  createView,
  type Descendant,
  type Editor,
  type ElementNode,
  hasPlugin,
  isElementNode,
  LockPolicyPort,
  nodeKey,
  type NodeKey,
  nodesGet,
  nodesPath,
  type Path,
  pluginOptions,
  rootsGet,
  valueGet,
} from '../../core';
import { getEditorViewAuthored } from '../../core/scope';
import { BOARD_SHAPES_SLOT } from '../boardGeometry.internal';
import type { BoardIndex } from '../boardIndex.internal';

export const hasNonWritableContributors = (editor: Editor): boolean =>
  editor.getPort(LockPolicyPort) !== undefined;

const isBoardRootNonWritable = (
  editor: Editor,
  root: string,
  boardKey: NodeKey
): boolean => {
  const lock = editor.getPort(LockPolicyPort);

  if (!lock) return false;
  if (lock.isRootLocked(root)) return true;
  const boardPath = nodesPath(editor, boardKey);

  return Boolean(boardPath && lock.isPathLocked(boardPath));
};

const hasNonWritableAt = (
  editor: Editor,
  target: NodeKey | Readonly<{ paths: readonly Path[]; root?: string }>
): boolean => {
  const lock = editor.getPort(LockPolicyPort);

  if (!lock) return false;
  if (typeof target !== 'string' && typeof target !== 'number') {
    return target.paths.some((path) =>
      lock.isPathLocked(path, target.root, { includeDescendants: true })
    );
  }
  const roots = ['main', ...Object.keys(valueGet(editor).roots ?? {})];

  for (const rootName of roots) {
    const hit = nodesGet(editor, target, rootName);

    if (!hit) continue;
    const [node, path] = hit;

    return (
      (isElementNode(node) && (node as { locked?: boolean }).locked === true) ||
      lock.isPathLocked(path, rootName)
    );
  }

  return false;
};

export const readAuthoredView = (
  editor: Editor
):
  | Readonly<{
      intent?: 'edit' | 'propose';
      preview?: 'accepted' | 'proposed';
    }>
  | undefined => {
  const viewAuthored = getEditorViewAuthored(editor);

  if (viewAuthored) return viewAuthored;
  try {
    const view = editor.getPort(AuthoredPolicyPort)?.getView();
    if (view && (view.preview !== undefined || view.intent === 'propose')) {
      return view;
    }
  } catch {
    // ignore
  }

  return undefined;
};

export const resolveBoardElementRoot = (
  editor: Editor,
  element: ElementNode
): string => {
  const fromChildRoots = element.childRoots?.[BOARD_SHAPES_SLOT];

  if (typeof fromChildRoots === 'string' && fromChildRoots.length > 0) {
    return fromChildRoots;
  }

  const fromContentRoots = (
    element as { readonly contentRoots?: Readonly<Record<string, unknown>> }
  ).contentRoots?.[BOARD_SHAPES_SLOT];

  if (typeof fromContentRoots === 'string' && fromContentRoots.length > 0) {
    return fromContentRoots;
  }

  const fromSchema =
    editor.state.schema.getElementContentRoots(element)[BOARD_SHAPES_SLOT];

  if (
    typeof fromSchema === 'string' &&
    fromSchema.length > 0 &&
    fromSchema !== BOARD_SHAPES_SLOT
  ) {
    return fromSchema;
  }

  return '';
};

export const findBoardOwnerKey = (
  editor: Editor,
  root: string,
  shownBoard: NodeKey,
  element: ElementNode
): NodeKey => {
  const ownerBoard = rootsGet(editor).find((entry) => entry.root === root)
    ?.owners[0];

  if (ownerBoard) {
    const foundKey = (
      ownerBoard.root ? createView(editor, { root: ownerBoard.root }) : editor
    ).key(ownerBoard.path);

    if (foundKey) return foundKey;
  }
  if (shownBoard && nodesGet(editor, shownBoard)) {
    return shownBoard;
  }
  const directKey = nodeKey(editor, element);

  if (directKey && nodesGet(editor, directKey)) {
    return directKey;
  }

  const doc = valueGet(editor);
  const findInList = (
    nodes: readonly Descendant[],
    pathPrefix: readonly number[],
    rootName?: string
  ): NodeKey | undefined => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];

      if (!isElementNode(node)) continue;

      const path = [...pathPrefix, i];

      if (
        (root && resolveBoardElementRoot(editor, node) === root) ||
        (element.id && node.id === element.id)
      ) {
        const view = rootName ? createView(editor, { root: rootName }) : editor;

        return view.key(path);
      }

      const nested = findInList(node.children, path, rootName);

      if (nested) return nested;
    }

    return undefined;
  };
  const inMain = findInList(doc.children, []);

  if (inMain) return inMain;
  if (doc.roots) {
    for (const [rName, children] of Object.entries(doc.roots)) {
      if (rName === root) continue;
      const found = findInList(children, [], rName);

      if (found) return found;
    }
  }

  return shownBoard || directKey || '';
};

export const boardAccess = (
  editor: Editor,
  shapes: Editor,
  root: string,
  board: NodeKey,
  readOnly: () => boolean
) => {
  const viewWritable = () => {
    const authored = readAuthoredView(shapes);

    return (
      !readOnly() &&
      !shapes.state.readOnly &&
      !(authored && 'preview' in authored)
    );
  };

  const rootNonWritable = () => isBoardRootNonWritable(editor, root, board);

  const writable = () => viewWritable() && !rootNonWritable();

  const shapeLocked = (key: NodeKey) =>
    hasNonWritableContributors(editor) &&
    (rootNonWritable() || hasNonWritableAt(editor, key));

  const shapeWritable = (key: NodeKey) => viewWritable() && !shapeLocked(key);

  const suggesting = () => {
    const authored = readAuthoredView(shapes);

    return !!authored && 'intent' in authored && authored.intent === 'propose';
  };

  const takesPictureFiles = () => {
    if (!writable() || !hasPlugin(editor, BoardImagePlugin)) {
      return false;
    }
    const opts = pluginOptions<{
      readonly targetPlugins?: ReadonlyArray<string | { readonly key: string }>;
    }>(editor, BoardImagePlugin);
    const targets = opts?.targetPlugins;
    const holds = (key: string) =>
      hasPlugin(editor, key) &&
      (!Array.isArray(targets) ||
        targets.some(
          (target) => (typeof target === 'string' ? target : target.key) === key
        ));
    return holds('upload') && (holds('image') || holds('img'));
  };

  const canRemove = (
    index: BoardIndex,
    rootView: Editor,
    ids: readonly string[]
  ) => {
    if (!writable() || ids.length === 0) return false;
    const removing = index.withFrameMembers(ids);
    const keys = new Set<NodeKey>();
    for (const id of removing) {
      const layout = index.byId(id);

      if (layout) keys.add(layout.key);
      for (const arrowKey of index.arrowsTo(id) ?? []) {
        keys.add(arrowKey);
      }
    }
    if (keys.size === 0) return false;
    if (!hasNonWritableContributors(editor)) return true;

    const paths = [...keys].flatMap((key) => {
      const entry = nodesGet(rootView, key);

      return entry ? [entry[1]] : [];
    });

    return (
      paths.length === keys.size &&
      paths.every(
        (path) =>
          !hasNonWritableAt(editor, {
            paths: [path],
            root,
          })
      )
    );
  };
  return {
    canRemove,
    shapeLocked,
    shapeWritable,
    viewWritable,
    writable,
    suggesting,
    takesPictureFiles,
  };
};
