import {
  ContentSlice,
  type Descendant,
  type Path,
  type Range,
  type Transaction,
  breakInsert,
  childrenGet,
  focusEditor,
  isTextNode,
  nodesInsert,
  nodesMerge,
  nodesMove,
  nodesRemove,
  nodesReplaceChildren,
  nodesSet,
  nodesUnset,
  nodesUnwrap,
  nodesWrap,
  rangeIsCollapsed,
  selectionSet,
  sliceDelete,
  sliceReplace,
  textDeleteBackward,
  textInsert,
  toggleMark,
} from 'platejs';
import type { Editor as ReactViewEditor } from 'platejs/react';

import { type PeerDefinition, paragraph } from './room';

export type SyncEditor = ReactViewEditor;

export type PeerCommandTx = Transaction;

export type PeerCommand = (tx: PeerCommandTx) => void;

type TextEntry = Readonly<{
  path: Path;
  text: string;
}>;

const hasDescendantChildren = (
  node: Descendant
): node is Descendant & { children: readonly Descendant[] } =>
  'children' in node && Array.isArray(node.children);

const findFirstTextEntryInNode = (
  node: Descendant,
  path: Path
): TextEntry | null => {
  if (isTextNode(node)) {
    return { path, text: node.text };
  }
  if (!hasDescendantChildren(node)) {
    return null;
  }

  for (let index = 0; index < node.children.length; index += 1) {
    const child = node.children[index];

    if (!child) continue;

    const entry = findFirstTextEntryInNode(child, [...path, index]);

    if (entry) return entry;
  }

  return null;
};

const findLastTextEntryInNode = (
  node: Descendant,
  path: Path
): TextEntry | null => {
  if (isTextNode(node)) {
    return { path, text: node.text };
  }
  if (!hasDescendantChildren(node)) {
    return null;
  }

  for (let index = node.children.length - 1; index >= 0; index -= 1) {
    const child = node.children[index];

    if (!child) continue;

    const entry = findLastTextEntryInNode(child, [...path, index]);

    if (entry) return entry;
  }

  return null;
};

const getFirstBlockTextEntry = (
  value: readonly Descendant[],
  position: 'first' | 'last'
) => {
  const [block] = value;

  if (!block) return null;

  return position === 'first'
    ? findFirstTextEntryInNode(block, [0])
    : findLastTextEntryInNode(block, [0]);
};

export const runPeerCommand = (editor: SyncEditor, command: PeerCommand) => {
  editor.update({ history: 'new-batch' }, command);
  focusEditor(editor, { retries: 1 });
};

export const selectHello = (editor: SyncEditor) => {
  const entry = getFirstBlockTextEntry(childrenGet(editor), 'first');

  if (!entry) return;

  const length = Math.min(5, entry.text.length);

  editor.update((tx) => {
    selectionSet(tx, {
      anchor: { offset: 0, path: entry.path },
      focus: { offset: length, path: entry.path },
    });
  });
};

export const appendText = (peer: PeerDefinition, tx: PeerCommandTx) => {
  const entry = getFirstBlockTextEntry(childrenGet(tx), 'last');

  if (!entry) return;

  const offset = entry.text.length + peer.appendText.length;

  textInsert(tx, peer.appendText, {
    at: { offset: entry.text.length, path: entry.path },
  });
  selectionSet(tx, {
    anchor: { offset, path: entry.path },
    focus: { offset, path: entry.path },
  });
};

export const insertExclamation = (tx: PeerCommandTx) => {
  const entry = getFirstBlockTextEntry(childrenGet(tx), 'last');

  if (!entry) return;

  const offset = entry.text.length + 1;

  textInsert(tx, '!', {
    at: { offset: entry.text.length, path: entry.path },
  });
  selectionSet(tx, {
    anchor: { offset, path: entry.path },
    focus: { offset, path: entry.path },
  });
};

export const toggleBold = (tx: PeerCommandTx) => {
  const selection = tx.selection();

  if (!selection || rangeIsCollapsed(selection)) {
    const entry = getFirstBlockTextEntry(childrenGet(tx), 'first');

    if (entry) {
      selectionSet(tx, {
        anchor: { offset: 0, path: entry.path },
        focus: { offset: Math.min(5, entry.text.length), path: entry.path },
      });
    }
  }

  toggleMark(tx, 'bold');
};

export const replaceDocument = (peer: PeerDefinition, tx: PeerCommandTx) => {
  const selection = {
    anchor: { offset: peer.replacementText.length, path: [0, 0] },
    focus: { offset: peer.replacementText.length, path: [0, 0] },
  } satisfies Range;

  nodesReplaceChildren(tx, [paragraph(peer.replacementText)], { at: [] });
  selectionSet(tx, selection);
};

export const splitFirstText = (tx: PeerCommandTx) => {
  const [block] = childrenGet(tx);

  if (!block) return;

  const entry = findFirstTextEntryInNode(block, [0]);

  if (!entry || entry.text.length < 2) return;

  const offset = Math.max(1, Math.floor(entry.text.length / 2));

  selectionSet(tx, {
    anchor: { offset, path: entry.path },
    focus: { offset, path: entry.path },
  });
  breakInsert(tx);
};

export const wrapFirstBlock = (tx: PeerCommandTx) => {
  selectionSet(tx, null);
  nodesWrap(tx, { children: [], type: 'block-quote' }, { at: [0] });
  selectionSet(tx, null);
};

export const removeSecondBlock = (tx: PeerCommandTx) => {
  if (childrenGet(tx).length < 2) return;

  nodesRemove(tx, { at: [1] });
};

export const mergeSecondBlock = (tx: PeerCommandTx) => {
  if (childrenGet(tx).length < 2) return;

  nodesMerge(tx, { at: [1] });
};

export const moveFirstBlockDown = (tx: PeerCommandTx) => {
  const count = childrenGet(tx).length;

  for (let index = count; index < 2; index += 1) {
    nodesInsert(tx, paragraph(`block ${index + 1}`), { at: [index] });
  }

  nodesMove(tx, { at: [0], to: [1] });
};

export const setFirstBlockRole = (tx: PeerCommandTx) => {
  nodesSet(tx, { role: 'title' }, { at: [0] });
};

export const unsetFirstBlockRole = (tx: PeerCommandTx) => {
  const [firstBlock] = childrenGet(tx);

  if (!firstBlock || !('role' in firstBlock)) return;

  nodesUnset(tx, 'role', { at: [0] });
};

const firstBlockIsQuote = (tx: PeerCommandTx) => {
  const [firstBlock] = childrenGet(tx);

  return (
    firstBlock !== undefined &&
    'type' in firstBlock &&
    firstBlock.type === 'block-quote'
  );
};

export const unwrapFirstBlock = (tx: PeerCommandTx) => {
  if (!firstBlockIsQuote(tx)) return;

  nodesUnwrap(tx, { at: [0] });
};

export const liftFirstWrappedBlock = (tx: PeerCommandTx) => {
  const [firstBlock] = childrenGet(tx);

  if (
    !firstBlock ||
    !('type' in firstBlock) ||
    firstBlock.type !== 'block-quote'
  ) {
    return;
  }

  if (hasDescendantChildren(firstBlock) && firstBlock.children.length > 1) {
    nodesMove(tx, { at: [0, 0], to: [0] });
    return;
  }

  nodesUnwrap(tx, { at: [0] });
};

export const insertFragmentText = (peer: PeerDefinition, tx: PeerCommandTx) => {
  const entry = getFirstBlockTextEntry(childrenGet(tx), 'last');

  if (!entry) return;

  selectionSet(tx, {
    anchor: { offset: entry.text.length, path: entry.path },
    focus: { offset: entry.text.length, path: entry.path },
  });
  sliceReplace(tx, ContentSlice.closed([{ text: `${peer.name} fragment` }]));
};

export const moveFirstBlockAfterSecond = (tx: PeerCommandTx) => {
  if (childrenGet(tx).length < 2) return;

  nodesMove(tx, { at: [0], to: [1] });
};

export const deleteFirstFragment = (tx: PeerCommandTx) => {
  const entry = getFirstBlockTextEntry(childrenGet(tx), 'first');

  if (!entry) return;

  const length = Math.min(5, entry.text.length);

  if (length === 0) return;

  selectionSet(tx, {
    anchor: { offset: 0, path: entry.path },
    focus: { offset: length, path: entry.path },
  });
  sliceDelete(tx);
};

export const deleteBackwardFromFirstBlockEnd = (tx: PeerCommandTx) => {
  const entry = getFirstBlockTextEntry(childrenGet(tx), 'last');

  if (!entry || entry.text.length === 0) return;

  selectionSet(tx, {
    anchor: { offset: entry.text.length, path: entry.path },
    focus: { offset: entry.text.length, path: entry.path },
  });
  textDeleteBackward(tx, { unit: 'character' });
};
