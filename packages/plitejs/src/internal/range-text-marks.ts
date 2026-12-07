import { withoutUnheldDefaults } from '../core/default-storage';
import { getEditorSchema } from '../core/editor-runtime';
import { getCompiledEditorSchemaFromApi } from '../core/editor-schema';
import { toCompiledNodeContext } from '../core/schema-compiler';
import {
  NodeApi,
  type Path,
  PathApi,
  type Range,
  RangeApi,
  type Text,
} from '../interfaces';
import type { AnyEditor as EditorType } from '../interfaces/editor';

export type TextMarks = Record<string, unknown>;

export const withoutUnheldDefaultsBeside = <P extends TextMarks>(
  editor: EditorType,
  marks: P,
  path: Path,
  root: string
): P =>
  withoutUnheldDefaults(
    getCompiledEditorSchemaFromApi(getEditorSchema(editor)),
    marks,
    () =>
      toCompiledNodeContext(
        { text: '' },
        Array.from(
          NodeApi.ancestors(editor, path, { reverse: true }),
          ([ancestor]) => ancestor
        ).filter(NodeApi.isElement),
        root
      )
  );

const getTextMarks = (node: Text): TextMarks => {
  const { text: _text, ...marks } = node;

  return marks;
};

const getStableMarksKey = (marks: TextMarks) =>
  JSON.stringify(
    Object.keys(marks)
      .sort()
      .map((key) => [key, marks[key]])
  );

const hasAnyTextMark = (node: Text): boolean => {
  for (const key in node) {
    if (key !== 'text' && Object.hasOwn(node, key)) {
      return true;
    }
  }

  return false;
};

export const getConsistentRangeTextMarks = (
  editor: EditorType,
  range: Range
): TextMarks | null => {
  if (RangeApi.isCollapsed(range)) {
    return null;
  }

  const [start, end] = RangeApi.edges(range);
  let first: TextMarks | null = null;
  let firstKey: string | null = null;

  for (const [node, path] of NodeApi.texts(editor, {
    from: start.path,
    to: end.path,
  })) {
    const sliceStart = PathApi.equals(path, start.path) ? start.offset : 0;
    const sliceEnd = PathApi.equals(path, end.path)
      ? end.offset
      : node.text.length;

    if (sliceEnd <= sliceStart) {
      continue;
    }

    if (!hasAnyTextMark(node)) {
      return null;
    }

    const marks = getTextMarks(node);

    if (first === null) {
      first = marks;
      firstKey = getStableMarksKey(marks);
      continue;
    }

    if (getStableMarksKey(marks) !== firstKey) {
      return null;
    }
  }

  return first;
};
