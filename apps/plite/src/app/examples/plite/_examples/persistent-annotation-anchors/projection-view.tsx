import {
  ContentSlice,
  Delete,
  InsertText,
  type Anchor,
  type createEditor,
  type Point,
  type Range,
  childrenGet,
  selectionSet,
  sliceReplace,
} from 'platejs';
import { useEditorSelector } from 'platejs/react';

import { Button } from '@/components/ui/button';

import { Instruction } from '../components';
import {
  type BlockRowDescriptor,
  type ResolvedAnchorEntry,
  getBlockRowByText,
  getBlockRows,
  getLeafPathByText,
  getOutline,
  getPointBeforeText,
  getRangeInsideText,
  toBlockOffset,
} from './model';

const ProjectionRow = ({
  entry,
  row,
  slot,
}: {
  entry: ResolvedAnchorEntry | null;
  row: BlockRowDescriptor;
  slot: 'left' | 'right';
}) => {
  const projectionText =
    entry?.range &&
    entry.range.anchor.path[0] === row.path[0] &&
    entry.range.focus.path[0] === row.path[0]
      ? `${entry.id}:${toBlockOffset(
          row,
          entry.range.anchor
        )}-${toBlockOffset(row, entry.range.focus)}:${entry.data.kind}:${
          entry.data.tone ?? 'none'
        }`
      : 'none';

  return (
    <div className="editor-persistent-annotation-anchors-row">
      <span
        className="editor-persistent-annotation-anchors-code"
        id={`${slot}-text`}
      >
        {row.text}
      </span>
      <span
        className="editor-persistent-annotation-anchors-code"
        id={`${slot}-projection`}
      >
        {projectionText}
      </span>
    </div>
  );
};

const Outline = () => {
  const outline = useEditorSelector((editor) =>
    getOutline(childrenGet(editor))
  );

  return (
    <div className="editor-persistent-annotation-anchors-row">
      <strong>Document outline</strong>
      <span
        className="editor-persistent-annotation-anchors-code"
        id="document-outline"
      >
        {outline}
      </span>
    </div>
  );
};

const formatPointInRows = (rows: BlockRowDescriptor[], point: Point) => {
  const row = rows.find((innerRow) => innerRow.path[0] === point.path[0]);

  if (!row) {
    return `${point.path.join('.')}:${point.offset}`;
  }

  return `${row.path.join('.')}:${toBlockOffset(row, point)}`;
};

const formatAnnotationRange = (
  range: Range | null,
  rows: BlockRowDescriptor[]
) =>
  range
    ? `${formatPointInRows(rows, range.anchor)}|${formatPointInRows(
        rows,
        range.focus
      )}`
    : 'none';

const AnnotationSidebar = ({
  entry,
}: {
  entry: ResolvedAnchorEntry | null;
}) => {
  const rows = useEditorSelector((editor) => getBlockRows(childrenGet(editor)));

  return (
    <div className="editor-persistent-annotation-anchors-row">
      <strong>Annotation sidebar</strong>
      <span
        className="editor-persistent-annotation-anchors-code"
        id="annotation-sidebar"
      >
        {entry
          ? `${entry.id}:${entry.data.label}:${formatAnnotationRange(
              entry.range,
              rows
            )}`
          : 'none'}
      </span>
    </div>
  );
};

export const AnchoredProjectionContent = ({
  annotation,
  editor,
  entry,
  onAddAnnotation,
  onClearAnnotation,
}: {
  annotation: Anchor<Range> | null;
  editor: ReturnType<typeof createEditor>;
  entry: ResolvedAnchorEntry | null;
  onAddAnnotation: (annotation: Anchor<Range>) => void;
  onClearAnnotation: () => void;
}) => {
  const alphaRow = useEditorSelector(
    (innerEditor) =>
      getBlockRowByText(childrenGet(innerEditor), (text) =>
        text.includes('alpha')
      ) ?? null,
    {
      equalityFn: (left, right) =>
        left != null &&
        right != null &&
        left.text === right.text &&
        left.path.join('.') === right.path.join('.'),
    }
  );
  const betaRow = useEditorSelector(
    (innerEditor2) =>
      getBlockRowByText(childrenGet(innerEditor2), (text) => text === 'beta') ??
      null,
    {
      equalityFn: (left, right) =>
        left != null &&
        right != null &&
        left.text === right.text &&
        left.path.join('.') === right.path.join('.'),
    }
  );

  return (
    <div
      className="editor-persistent-annotation-anchors-panel"
      id="editor-root"
    >
      <Instruction>
        Persistent anchors keep the annotation slice attached to the same
        logical text even when the document shape changes.
      </Instruction>

      <div className="editor-persistent-annotation-anchors-controls">
        <Button
          disabled={!!annotation || !alphaRow}
          id="add-anchor"
          onClick={() => {
            const range = getRangeInsideText(editor, 'alpha', 1, 4);

            onAddAnnotation(
              editor.anchor(range, { association: 'inward', deletion: 'drop' })
            );
          }}
          type="button"
          variant="outline"
        >
          Add anchor
        </Button>
        <Button
          disabled={!alphaRow}
          id="insert-fragment"
          onClick={() => {
            const path = getLeafPathByText(editor, (text) =>
              text.includes('alpha')
            );
            const at = { path, offset: 0 };

            editor.update((tx) => {
              selectionSet(tx, {
                anchor: at,
                focus: at,
              });
              sliceReplace(
                tx,
                ContentSlice.closed([
                  {
                    type: 'paragraph',
                    children: [{ text: 'intro-a' }],
                  },
                  {
                    type: 'paragraph',
                    children: [{ text: 'intro-b' }],
                  },
                ])
              );
            });
          }}
          type="button"
          variant="outline"
        >
          Insert fragment before anchor
        </Button>
        <Button
          disabled={!alphaRow}
          id="insert-prefix"
          onClick={() => {
            const at = getPointBeforeText(editor, 'alpha');

            editor.update((tx) => {
              tx.run(InsertText, { at, text: '>' });
            });
          }}
          type="button"
          variant="outline"
        >
          Insert prefix
        </Button>
        <Button
          disabled={!entry?.range}
          id="delete-anchor-text"
          onClick={() => {
            const range = annotation?.resolve(editor);

            if (!range) {
              return;
            }

            editor.update((tx) => {
              tx.run(Delete, { at: range });
            });
          }}
          type="button"
          variant="outline"
        >
          Delete anchor text
        </Button>
        <Button
          disabled={!annotation}
          id="clear-anchor"
          onClick={onClearAnnotation}
          type="button"
          variant="outline"
        >
          Clear anchor
        </Button>
      </div>

      <Outline />
      {alphaRow ? (
        <ProjectionRow entry={entry} row={alphaRow} slot="left" />
      ) : null}
      {betaRow ? (
        <ProjectionRow entry={entry} row={betaRow} slot="right" />
      ) : null}
      <AnnotationSidebar entry={entry} />
    </div>
  );
};
