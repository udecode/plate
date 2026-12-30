import * as React from 'react';

import { BaseTablePlugin } from '@platejs/table';
import { describe, expect, it, spyOn } from 'bun:test';
import { createSlateEditor } from 'platejs';
import { PlateStatic } from 'platejs/static';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  TableCellElementStatic,
  TableElementStatic,
  TableRowElementStatic,
} from './table-node-static';

describe('TableCellElementStatic', () => {
  it('renders the cells of a table without looking any of them up in the document', () => {
    const editor = createSlateEditor({
      components: {
        table: TableElementStatic,
        td: TableCellElementStatic,
        tr: TableRowElementStatic,
      },
      nodeId: true,
      plugins: [BaseTablePlugin],
      value: [
        { children: [{ text: 'before' }], type: 'p' },
        {
          children: Array.from({ length: 4 }, (_, row) => ({
            children: Array.from({ length: 3 }, (_, col) => ({
              children: [{ children: [{ text: `${row}-${col}` }], type: 'p' }],
              type: 'td',
            })),
            size: 40,
            type: 'tr',
          })),
          colSizes: [100, 150, 200],
          type: 'table',
        },
      ] as any,
    });
    const findPathSpy = spyOn(editor.api, 'findPath');

    const html = renderToStaticMarkup(<PlateStatic editor={editor} />);

    expect(findPathSpy).not.toHaveBeenCalled();
    expect(html.match(/<td/g)).toHaveLength(12);
    expect(html.match(/min-width:150px/g)).toHaveLength(4);
    expect(html.match(/min-height:40px/g)).toHaveLength(12);
  });
});
