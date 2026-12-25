'use client';

import {
  type Descendant,
  isElementNode,
  nodesPath,
  nodesSome,
  SetNodes,
} from 'platejs';
import { type DOMSpec, isHotkey } from 'platejs/dom';
import { useTableRowPageBreak } from 'platejs/pagination/react';
import { type EditorElementProps, useEditor } from 'platejs/react';
import type { KeyboardEvent } from 'react';

import type {
  CustomElementType,
  CustomTextKey,
  ImageElement,
} from '../custom-types.d';
import { toggleMark } from '../mark-utils';
import { PAGE_CODE_FONT, type PaginationBlockFormat } from './controls';

const paginationMarkHotkeys: Array<[string, CustomTextKey]> = [
  ['mod+b', 'bold'],
  ['mod+i', 'italic'],
  ['mod+u', 'underline'],
];

const paginationBlockHotkeys: Array<[string, PaginationBlockFormat]> = [
  ['mod+alt+1', 'heading-one'],
  ['mod+alt+2', 'heading-two'],
  ['mod+alt+3', 'heading-three'],
];

const paginationTextBlockTypes = new Set<PaginationBlockFormat>([
  'heading-one',
  'heading-two',
  'heading-three',
  'paragraph',
]);

const paginationTextBlockTags = {
  'heading-one': 'h1',
  'heading-three': 'h3',
  'heading-two': 'h2',
  paragraph: 'p',
} satisfies Record<PaginationBlockFormat, 'h1' | 'h2' | 'h3' | 'p'>;

const paginationTextBlockStyles = {
  'heading-one': {
    fontSize: 28,
    fontWeight: 700,
    lineHeight: 34,
    marginBottom: 12,
  },
  'heading-three': {
    fontSize: 18,
    fontWeight: 700,
    lineHeight: 26,
    marginBottom: 8,
  },
  'heading-two': {
    fontSize: 22,
    fontWeight: 700,
    lineHeight: 30,
    marginBottom: 10,
  },
  paragraph: {
    fontSize: 16,
    fontWeight: 400,
    lineHeight: 24,
    marginBottom: 12,
  },
} satisfies Record<
  PaginationBlockFormat,
  {
    fontSize: number;
    fontWeight: 400 | 700;
    lineHeight: number;
    marginBottom: number;
  }
>;

const isPaginationBlockFormat = (
  type: CustomElementType
): type is PaginationBlockFormat =>
  paginationTextBlockTypes.has(type as PaginationBlockFormat);

const isPaginationTextBlock = (
  node: Descendant
): node is Descendant & { type: PaginationBlockFormat } =>
  isElementNode(node) &&
  isPaginationBlockFormat(node.type as CustomElementType);

export const paginationLeaf: NonNullable<DOMSpec['leaf']> = (marks) => ({
  style: {
    backgroundColor: marks.code ? 'rgba(15, 23, 42, 0.08)' : undefined,
    fontFamily: marks.code ? PAGE_CODE_FONT : undefined,
    fontStyle: marks.italic ? 'italic' : undefined,
    fontWeight: marks.bold ? 700 : undefined,
    textDecoration: [
      marks.underline ? 'underline' : null,
      marks.strikethrough ? 'line-through' : null,
    ]
      .filter(Boolean)
      .join(' '),
  },
});

export const paginationElement: NonNullable<DOMSpec['element']> = (element) => {
  const elementType = element.type as CustomElementType;
  if (isPaginationBlockFormat(elementType)) {
    const textStyle = paginationTextBlockStyles[elementType];

    return {
      style: {
        fontSize: `${textStyle.fontSize}px`,
        fontWeight: textStyle.fontWeight,
        lineHeight: `${textStyle.lineHeight}px`,
        margin: `0 0 ${textStyle.marginBottom}px`,
      },
      className: 'editor-pagination-block',
      tag: paginationTextBlockTags[elementType],
    };
  }
  if (elementType === 'code-block') {
    return {
      attrs: { 'data-testid': 'pagination-rich-code-block' },
      className: 'editor-pagination-block',
      style: {
        background: 'rgba(15, 23, 42, 0.04)',
        margin: '0 0 12px',
        padding: '8px 12px',
      },
      tag: 'div',
    };
  }

  return {
    className: 'editor-pagination-block',
    style: { margin: '0 0 12px' },
    tag: 'div',
  };
};

export const handlePaginationKeyDown = (
  editor: ReturnType<typeof useEditor>,
  event: KeyboardEvent<HTMLDivElement>
) => {
  for (const [hotkey, format] of paginationBlockHotkeys) {
    if (!isHotkey(hotkey, event)) continue;
    event.preventDefault();
    const active = nodesSome(editor, {
      match: (node) => isPaginationTextBlock(node) && node.type === format,
    });
    editor.update((tx) => {
      tx.run(SetNodes, {
        options: { match: isPaginationTextBlock },
        props: { type: active ? 'paragraph' : format },
      });
    });
    return true;
  }
  for (const [hotkey, mark] of paginationMarkHotkeys) {
    if (!isHotkey(hotkey, event)) continue;
    event.preventDefault();
    toggleMark(editor, mark);
    return true;
  }

  return undefined;
};

const PaginationTableRow = ({
  attributes,
  children,
  element,
  rowHeight,
}: {
  rowHeight: number;
} & EditorElementProps) => {
  const editor = useEditor();
  const path = nodesPath(editor, element);
  const pageBreakHeight = useTableRowPageBreak(element);

  return (
    <>
      {pageBreakHeight > 0 && (
        <tr
          aria-hidden="true"
          contentEditable={false}
          data-editor-page-gap-row="true"
          data-editor-root-chrome-ignore="true"
        >
          <td
            aria-hidden="true"
            colSpan={3}
            style={{ border: 0, height: pageBreakHeight, padding: 0 }}
          />
        </tr>
      )}
      <tr
        {...attributes}
        className="editor-pagination-block"
        data-editor-page-break-start={pageBreakHeight > 0 ? 'true' : undefined}
        data-pagination-row-index={path ? String(path.at(-1)) : undefined}
        data-testid="pagination-rich-table-row"
        style={{ height: rowHeight }}
      >
        {children}
      </tr>
    </>
  );
};

export const createPaginationComponents = (
  mediaHeight: number,
  tableRowHeight: number
) => ({
  'table-row': (props: EditorElementProps) => (
    <PaginationTableRow {...props} rowHeight={tableRowHeight} />
  ),
  'table-cell': ({ attributes, children }: EditorElementProps) => (
    <td
      {...attributes}
      data-testid="pagination-rich-table-cell"
      style={{
        border: '1px solid #cbd5e1',
        fontSize: 13,
        lineHeight: '18px',
        padding: '5px 8px',
        verticalAlign: 'middle',
      }}
    >
      {children}
    </td>
  ),
  table: ({ attributes, children }: EditorElementProps) => (
    <table
      {...attributes}
      className="editor-pagination-block"
      data-testid="pagination-rich-table"
      style={{
        borderCollapse: 'collapse',
        marginBottom: 16,
        tableLayout: 'fixed',
        width: '100%',
      }}
    >
      <tbody>{children}</tbody>
    </table>
  ),
  image: ({
    attributes,
    children,
    element,
  }: EditorElementProps<ImageElement>) => (
    <div
      {...attributes}
      className="editor-pagination-block"
      data-testid="pagination-rich-image"
      style={{
        height: mediaHeight,
        marginBottom: 16,
        overflow: 'hidden',
      }}
    >
      {/* oxlint-disable-next-line nextjs/no-img-element -- The document node owns exact pagination dimensions. */}
      <img
        alt=""
        src={element.url}
        style={{
          display: 'block',
          height: '100%',
          objectFit: 'cover',
          width: '100%',
        }}
      />
      {children}
    </div>
  ),
  'thematic-break': ({ attributes, children }: EditorElementProps) => (
    <div
      {...attributes}
      className="editor-pagination-block"
      data-testid="pagination-rich-thematic-break"
      style={{ marginBottom: 16 }}
    >
      <hr
        style={{
          border: 0,
          borderTop: '2px solid #cbd5e1',
          margin: '11px 0 0',
        }}
      />
      {children}
    </div>
  ),
  'block-quote': ({ attributes, children }: EditorElementProps) => (
    <div
      {...attributes}
      className="editor-pagination-block"
      style={{
        background: 'rgba(37, 99, 235, 0.04)',
        borderLeft: '3px solid rgba(37, 99, 235, 0.35)',
        margin: '0 0 12px',
        paddingLeft: 12,
      }}
    >
      <div style={{ position: 'relative' }}>{children}</div>
    </div>
  ),
});
