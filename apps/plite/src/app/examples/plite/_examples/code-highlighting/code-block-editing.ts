import {
  type Descendant,
  type Editor,
  type ElementNode,
  InsertText,
  type NodeEntry,
  type Point,
  type Range,
  childrenGet,
  isElementNode,
  isTextNode,
  nodeText,
  nodesBlock,
  nodesGet,
  nodesRemove,
  nodesReplace,
  pointsStart,
  rangesGet,
  selectionGet,
  selectionSet,
  textDelete,
  textInsert,
  textString,
} from 'platejs';
import { isHotkey } from 'platejs/dom';
import type { KeyboardEvent } from 'react';

import type { CustomEditor } from '../custom-types.d';
import { CodeBlockType, CodeIndent, toChildren } from './fixtures';

type CodeIndentAction = 'indent' | 'outdent';

export const convertSelectionToCodeBlock = (editor: Editor) => {
  editor.update((tx) => {
    const selection = tx.selection();

    if (!selection || selection.kind !== 'text') return;

    const [start, end] = getOrderedPoints(selection);
    const startBlock = nodesBlock(tx, { at: start });
    const endBlock = nodesBlock(tx, { at: end });

    if (!startBlock || !endBlock) return;

    const parentPath = startBlock[1].slice(0, -1);
    const endParentPath = endBlock[1].slice(0, -1);
    const startIndex = startBlock[1].at(-1);
    const endIndex = endBlock[1].at(-1);

    if (
      startIndex == null ||
      endIndex == null ||
      !isSamePath(parentPath, endParentPath)
    ) {
      return;
    }

    const blocks: Array<NodeEntry<ElementNode>> = [];

    for (let index = startIndex; index <= endIndex; index++) {
      const entry = nodesGet(tx, [...parentPath, index]);

      if (entry && isElementNode(entry[0])) {
        blocks.push(entry as NodeEntry<ElementNode>);
      }
    }

    const firstBlock = blocks[0];

    if (!firstBlock) return;

    const values = blocks.map(([block]) => nodeText(block));
    const mapPoint = (point: Point) => {
      let offset = 0;

      for (let index = 0; index < blocks.length; index++) {
        const [, blockPath] = blocks[index];

        if (isAncestorPath(blockPath, point.path)) {
          const blockStart = pointsStart(tx, blockPath);
          const range = blockStart && rangesGet(tx, blockStart, point);

          offset += range ? textString(tx, range).length : 0;

          return { offset, path: [...firstBlock[1], 0] };
        }

        offset += values[index].length + 1;
      }

      return point;
    };
    const nextSelection = {
      anchor: mapPoint(selection.anchor),
      focus: mapPoint(selection.focus),
    };

    for (const [, blockPath] of blocks.slice(1).reverse()) {
      nodesRemove(tx, { at: blockPath });
    }

    nodesReplace(
      tx,
      {
        children: toChildren(values.join('\n')),
        language: 'html',
        type: CodeBlockType,
      },
      { at: firstBlock[1] }
    );
    selectionSet(tx, nextSelection);
  });
};

export const insertCodeBlockBreak = (
  editor: CustomEditor,
  event: KeyboardEvent
) => {
  if (!isHotkey('enter', event)) {
    return false;
  }

  const snapshot = {
    children: childrenGet(editor),
    selection: selectionGet(editor),
  };
  const { selection } = snapshot;

  if (!selection || selection.kind !== 'text') return false;

  const [start, end] = getOrderedPoints(selection);
  const codeBlockPath = getCodeBlockPath(snapshot.children, start.path);
  const endCodeBlockPath = getCodeBlockPath(snapshot.children, end.path);

  if (
    !codeBlockPath ||
    !endCodeBlockPath ||
    !isSamePath(codeBlockPath, endCodeBlockPath) ||
    !isSamePath(start.path, end.path)
  ) {
    return false;
  }

  const textNode = getDescendant(snapshot.children, start.path);

  if (!textNode || !isTextNode(textNode)) return false;

  const lineStart =
    textNode.text.lastIndexOf('\n', Math.max(0, start.offset - 1)) + 1;
  const lineBreak = textNode.text.indexOf('\n', start.offset);
  const line = textNode.text.slice(
    lineStart,
    lineBreak === -1 ? textNode.text.length : lineBreak
  );
  const indentDepth = line.search(/\S|$/);
  const suffixIndent =
    textNode.text.slice(end.offset).match(/^[ \t]*/)?.[0].length ?? 0;
  const indent = ' '.repeat(Math.max(0, indentDepth - suffixIndent));

  editor.update((tx) => {
    tx.run(InsertText, { at: selection, text: `\n${indent}` });
  });

  return true;
};

export const preventLeadingCodeBlockBackspace = (
  editor: CustomEditor,
  event: KeyboardEvent
) => {
  if (!isHotkey('backspace', event)) {
    return false;
  }

  const snapshot = {
    children: childrenGet(editor),
    selection: selectionGet(editor),
  };
  const { selection } = snapshot;

  if (
    !selection ||
    selection.kind !== 'text' ||
    !isSamePoint(selection.anchor, selection.focus) ||
    selection.anchor.offset !== 0
  ) {
    return false;
  }

  const codeBlockPath = getCodeBlockPath(
    snapshot.children,
    selection.anchor.path
  );

  if (!codeBlockPath) return false;

  const codeBlock = getDescendant(snapshot.children, codeBlockPath);

  if (
    !codeBlock ||
    !isElementNode(codeBlock) ||
    codeBlock.type !== CodeBlockType
  ) {
    return false;
  }

  event.preventDefault();

  return true;
};

export const updateSelectedCode = (
  editor: CustomEditor,
  action: CodeIndentAction
) => {
  const snapshot = {
    children: childrenGet(editor),
    selection: selectionGet(editor),
  };
  const { selection } = snapshot;

  if (!selection || selection.kind !== 'text') {
    return false;
  }

  const isCollapsed = isSamePoint(selection.anchor, selection.focus);

  if (isCollapsed && action === 'indent') {
    return false;
  }

  const [start, end] = getOrderedPoints(selection);
  const codeBlockPath = getCodeBlockPath(snapshot.children, start.path);
  const endCodeBlockPath = getCodeBlockPath(snapshot.children, end.path);

  if (
    !codeBlockPath ||
    !endCodeBlockPath ||
    !isSamePath(codeBlockPath, endCodeBlockPath) ||
    !isSamePath(start.path, end.path)
  ) {
    return false;
  }

  const textNode = getDescendant(snapshot.children, start.path);

  if (!textNode || !isTextNode(textNode)) return false;

  const lineStarts = getSelectedLineStarts(
    textNode.text,
    start.offset,
    end.offset
  ).reverse();

  editor.update((tx) => {
    for (const lineStart of lineStarts) {
      if (action === 'indent') {
        textInsert(tx, CodeIndent, {
          at: { path: start.path, offset: lineStart },
        });
        continue;
      }

      const outdentWidth = getOutdentWidth(textNode.text, lineStart);

      if (outdentWidth > 0) {
        textDelete(tx, {
          at: {
            anchor: { path: start.path, offset: lineStart },
            focus: {
              path: start.path,
              offset: lineStart + outdentWidth,
            },
          },
        });
      }
    }
  });

  return true;
};

const getCodeBlockPath = (
  children: readonly Descendant[],
  path: readonly number[]
) => {
  const parentPath = path.slice(0, -1);
  const parent = getDescendant(children, parentPath);

  if (parent && isElementNode(parent) && parent.type === CodeBlockType) {
    return parentPath;
  }

  return null;
};

const getSelectedLineStarts = (text: string, start: number, end: number) => {
  const starts = [text.lastIndexOf('\n', Math.max(0, start - 1)) + 1];
  let nextBreak = text.indexOf('\n', starts[0]);

  while (nextBreak !== -1 && nextBreak < end) {
    starts.push(nextBreak + 1);
    nextBreak = text.indexOf('\n', nextBreak + 1);
  }

  return starts;
};

const getOutdentWidth = (text: string, lineStart: number) => {
  if (text.startsWith(CodeIndent, lineStart)) {
    return CodeIndent.length;
  }

  if (text.startsWith('\t', lineStart) || text.startsWith(' ', lineStart)) {
    return 1;
  }

  return 0;
};

const getDescendant = (
  children: readonly Descendant[],
  path: readonly number[]
): Descendant | null => {
  let descendants = children;
  let node: Descendant | null = null;

  for (const index of path) {
    node = descendants[index] ?? null;

    if (!node) {
      return null;
    }

    descendants = isElementNode(node) ? node.children : [];
  }

  return node;
};

const getOrderedPoints = ({ anchor, focus }: Range) =>
  comparePoints(anchor, focus) <= 0 ? [anchor, focus] : [focus, anchor];

const comparePoints = (point: Point, another: Point) => {
  const pathComparison = comparePaths(point.path, another.path);

  return pathComparison === 0 ? point.offset - another.offset : pathComparison;
};

const comparePaths = (path: readonly number[], another: readonly number[]) => {
  const length = Math.min(path.length, another.length);

  for (let index = 0; index < length; index++) {
    const left = path[index];
    const right = another[index];

    if (left !== right) {
      return left < right ? -1 : 1;
    }
  }

  return path.length - another.length;
};

const isSamePoint = (point: Point, another: Point) =>
  point.offset === another.offset && isSamePath(point.path, another.path);

const isSamePath = (path: readonly number[], another: readonly number[]) =>
  path.length === another.length &&
  path.every((segment, index) => segment === another[index]);

const isAncestorPath = (path: readonly number[], another: readonly number[]) =>
  path.length < another.length &&
  path.every((segment, index) => segment === another[index]);
