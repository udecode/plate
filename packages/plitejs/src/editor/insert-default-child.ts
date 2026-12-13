import { assertFrameSelectionPlaced } from '../core/command-frame';
import {
  withEditorRootChildren,
  withTransactionSpecDraftRead,
} from '../core/draft-selection';
import { getEditorRuntimeOwner, getEditorSchema } from '../core/editor-runtime';
import { parent as editorParent } from '../core/editor-static-api';
import { hasReadOnlyAncestorOrOwner } from '../core/non-writable';
import { getActiveUpdateRoot } from '../core/owner-store';
import { toPublicRoot } from '../core/public-root';
import { continueTransactionSpecOrDiscardPrefix } from '../core/transaction-spec';
import type {
  AnyEditor,
  Editor,
  EditorStateView,
  RootKey,
  TransactionSpec,
} from '../interfaces/editor';
import type { Element } from '../interfaces/element';
import { NodeApi } from '../interfaces/node';
import { type Path, PathApi } from '../interfaces/path';
import { insertNodes } from '../transforms-node/insert-nodes';

export const lastChildChain = (landing: Element) => {
  const chain: Element[] = [];

  for (
    let current: unknown = landing;
    NodeApi.isElement(current);
    current = current.children.at(-1)
  ) {
    chain.push(current);
  }

  return chain;
};

const endsInText = (block: Element) =>
  NodeApi.isText(lastChildChain(block).at(-1)?.children.at(-1));

export const buildDefaultChild = (
  editor: AnyEditor,
  at: Path,
  root: RootKey = getActiveUpdateRoot(editor) ?? 'main'
) => {
  const schema = getEditorSchema(editor);

  if (hasReadOnlyAncestorOrOwner(editor, PathApi.parent(at), root)) {
    return null;
  }

  const [parent] = withEditorRootChildren(editor, root, () =>
    editorParent(editor, at)
  );

  if (NodeApi.isElement(parent) && !schema.element(parent.type)?.content) {
    return null;
  }

  const block = schema.tryCreateDefaultChild({
    at,
    root: toPublicRoot(root),
  });

  if (
    !NodeApi.isElement(block) ||
    !schema.canPlaceAtPath(at, [block], { root }) ||
    !endsInText(block)
  ) {
    return null;
  }

  return block;
};

export const insertDefaultChild = (
  editor: AnyEditor,
  at: Path,
  {
    block = buildDefaultChild(editor, at),
    voids = false,
  }: { block?: Element | null; voids?: boolean } = {}
) => {
  if (!block) return false;

  insertNodes(editor, block, { at, select: true, voids });

  return true;
};

export const startEmptyRoot = (editor: AnyEditor) => {
  assertFrameSelectionPlaced(editor);

  return insertDefaultChild(editor, [0]);
};

export const withLandingBlock = (
  editor: Editor,
  state: EditorStateView,
  land: (state: EditorStateView) => false | TransactionSpec
) => {
  if (state.selection() || state.children().length > 0) return land(state);

  assertFrameSelectionPlaced(editor);
  const owner = getEditorRuntimeOwner(editor);
  const start = state.transaction((tx) => {
    const block = buildDefaultChild(owner, [0]);

    if (block) tx.nodes.insert(block, { at: [0], select: true });
  });

  if (start.changes.empty) return land(state);

  return continueTransactionSpecOrDiscardPrefix(owner, start, () =>
    land(
      withTransactionSpecDraftRead(owner, () => editor.read((draft) => draft))
    )
  );
};
