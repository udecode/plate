import { getEditorSchema } from '../core/editor-runtime';
import {
  above as editorAbove,
  after as editorAfter,
  before as editorBefore,
  isBlock as editorIsBlock,
  point as editorPoint,
  void as editorVoid,
} from '../core/editor-static-api';
import { NodeApi } from '../interfaces';
import type { EditorStaticApi, NamedRootKey } from '../interfaces/editor';
import { PathApi } from '../interfaces/path';
import type { Point } from '../interfaces/point';
import { RangeApi } from '../interfaces/range';
import { nodes } from './nodes';

const withPointRoot = (point: Point, root: NamedRootKey | undefined): Point =>
  root === undefined || point.root === root ? point : { ...point, root };

export const unhangRange: EditorStaticApi['unhangRange'] = (
  editor,
  range,
  options = {}
) => {
  const { character = false, unhang = true, voids = false } = options;
  const anchorRoot = range.anchor.root;
  const focusRoot = range.focus.root;

  if (anchorRoot !== focusRoot) {
    throw new Error('Cannot target multiple editor roots in one range.');
  }

  const root = anchorRoot;
  const rootedRange = {
    anchor: withPointRoot(range.anchor, root),
    focus: withPointRoot(range.focus, root),
  };
  const inputRange = { anchor: range.anchor, focus: range.focus };
  const backward = RangeApi.isBackward(rootedRange);

  if (character) {
    let [start, end] = RangeApi.edges(rootedRange);

    if (PathApi.equals(start.path, end.path)) {
      return inputRange;
    }

    if (end.offset === 0) {
      const pointAfter = editorAfter(editor, start, { voids });

      if (pointAfter) {
        end = withPointRoot(pointAfter, root);
      }
    } else {
      const pointBefore = editorBefore(editor, end, { voids });

      if (pointBefore) {
        start = withPointRoot(pointBefore, root);
      }
    }

    return backward
      ? { anchor: end, focus: start }
      : { anchor: start, focus: end };
  }

  if (!unhang) {
    return inputRange;
  }

  const [start, initialEnd] = RangeApi.edges(rootedRange);
  let end = initialEnd;

  // PERF: exit early if we can guarantee that the range isn't hanging.
  if (
    start.offset !== 0 ||
    end.offset !== 0 ||
    RangeApi.isCollapsed(rootedRange) ||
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
    anchor: withPointRoot({ offset: first.offset, path: first.path }, root),
    focus: withPointRoot({ offset: end.offset, path: end.path }, root),
  };
  const schema = voids ? null : getEditorSchema(editor);
  let skip = true;

  for (const [node, path] of nodes(editor, {
    at: before,
    match: NodeApi.isText,
    pass: schema
      ? ([candidate]) =>
          NodeApi.isElement(candidate) &&
          schema.isOpaqueUnknownElement(candidate)
      : undefined,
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
      editorVoid(editor, {
        at: root === undefined ? path : { offset: 0, path, root },
        mode: 'highest',
      })
    ) {
      continue;
    }

    if (node.text !== '' || PathApi.isBefore(path, blockPath)) {
      end = withPointRoot({ path, offset: node.text.length }, root);
      break;
    }
  }

  return backward
    ? { anchor: end, focus: start }
    : { anchor: start, focus: end };
};
