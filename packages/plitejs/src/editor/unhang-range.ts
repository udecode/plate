import { NodeApi } from '../interfaces';
import type { EditorStaticApi } from '../interfaces/editor';
import {
  above as editorAbove,
  after as editorAfter,
  before as editorBefore,
  isBlock as editorIsBlock,
  point as editorPoint,
  void as editorVoid,
} from '../interfaces/editor';
import { PathApi } from '../interfaces/path';
import { RangeApi } from '../interfaces/range';
import { nodes } from './nodes';

export const unhangRange: EditorStaticApi['unhangRange'] = (
  editor,
  range,
  options = {}
) => {
  const { character = false, unhang = true, voids = false } = options;
  const inputRange = { anchor: range.anchor, focus: range.focus };

  if (character) {
    let [start, end] = RangeApi.edges(range);

    if (PathApi.equals(start.path, end.path)) {
      return inputRange;
    }

    if (end.offset === 0) {
      const pointAfter = editorAfter(editor, start, { voids });

      if (pointAfter) {
        end = pointAfter;
      }
    } else {
      const pointBefore = editorBefore(editor, end, { voids });

      if (pointBefore) {
        start = pointBefore;
      }
    }

    return { anchor: start, focus: end };
  }

  if (!unhang) {
    return inputRange;
  }

  const [start, initialEnd] = RangeApi.edges(range);
  let end = initialEnd;

  // PERF: exit early if we can guarantee that the range isn't hanging.
  if (
    start.offset !== 0 ||
    end.offset !== 0 ||
    RangeApi.isCollapsed(range) ||
    PathApi.hasPrevious(end.path)
  ) {
    return inputRange;
  }

  const endBlock = editorAbove(editor, {
    at: end,
    match: (n) => NodeApi.isElement(n) && editorIsBlock(editor, n),
    voids,
  });
  const blockPath = endBlock ? endBlock[1] : [];
  const first = editorPoint(editor, start, { edge: 'start' });
  const before = {
    anchor: { offset: first.offset, path: first.path },
    focus: { offset: end.offset, path: end.path },
  };
  let skip = true;

  for (const [node, path] of nodes(editor, {
    at: before,
    match: NodeApi.isText,
    reverse: true,
    voids,
  })) {
    if (skip) {
      skip = false;
      continue;
    }

    if (
      node.text === '' &&
      voids &&
      editorVoid(editor, { at: path, mode: 'highest' })
    ) {
      continue;
    }

    if (node.text !== '' || PathApi.isBefore(path, blockPath)) {
      end = { path, offset: node.text.length };
      break;
    }
  }

  return { anchor: start, focus: end };
};
