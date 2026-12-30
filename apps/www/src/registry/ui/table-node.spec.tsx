import * as React from 'react';

import { describe, expect, it } from 'bun:test';
import { createSlateEditor } from 'platejs';
import { createPlateEditor, Plate, PlateContent } from 'platejs/react';
import { PlateStatic } from 'platejs/static';
import { DndProvider } from 'react-dnd';
import { HTML5Backend } from 'react-dnd-html5-backend';
import { renderToStaticMarkup } from 'react-dom/server';

import { BaseTableKit } from '@/registry/components/editor/plugins/table-base-kit';
import { TableKit } from '@/registry/components/editor/plugins/table-kit';

const cell = (text: string, props = {}) => ({
  children: [{ children: [{ text }], type: 'p' }],
  type: 'td',
  ...props,
});

const createValue = (middleRow: any[]) => [
  {
    children: [
      {
        children: [cell('a', { rowSpan: 2 }), cell('b', { rowSpan: 2 })],
        type: 'tr',
      },
      { children: middleRow, type: 'tr' },
      { children: [cell('c'), cell('d')], type: 'tr' },
    ],
    type: 'table',
  },
];

const renderStatic = (middleRow: any[]) =>
  renderToStaticMarkup(
    <PlateStatic
      editor={createSlateEditor({
        plugins: BaseTableKit,
        value: createValue(middleRow),
      })}
    />
  );

const renderLive = (middleRow: any[], readOnly: boolean) =>
  renderToStaticMarkup(
    <DndProvider backend={HTML5Backend}>
      <Plate
        editor={createPlateEditor({
          plugins: TableKit,
          value: createValue(middleRow),
        })}
        readOnly={readOnly}
      >
        <PlateContent />
      </Plate>
    </DndProvider>
  );

const getRows = (html: string) => {
  // An HTML parser moves invalid children out of a table, which would hide the
  // bug. Renaming the table tags keeps every child where it was rendered.
  const container = document.createElement('div');
  container.innerHTML = html.replace(/<(\/?)(table|tbody|tr|td)\b/g, '<$1x-$2');

  return [...container.querySelectorAll('x-tr')].map((row) => ({
    tags: [...row.children].map((child) =>
      child.tagName.toLowerCase().replace('x-', '')
    ),
    text: row.textContent?.replace(/\uFEFF/g, ''),
  }));
};

describe('table rows without cells', () => {
  it('renders a static row covered by row spans as an empty row', () => {
    const rows = getRows(renderStatic([{ text: '' }]));

    expect(rows).toEqual([
      { tags: ['td', 'td'], text: 'ab' },
      { tags: [], text: '' },
      { tags: ['td', 'td'], text: 'cd' },
    ]);
  });

  it('keeps the content of a static row without cells inside a cell', () => {
    const rows = getRows(renderStatic([{ text: 'stray' }]));

    expect(rows[1]).toEqual({ tags: ['td'], text: 'stray' });
  });

  it('renders the text of a covered row inside a cell in the editor', () => {
    const rows = getRows(renderLive([{ text: '' }], true));

    expect(rows.map(({ tags }) => tags)).toEqual([
      ['td', 'td'],
      ['td'],
      ['td', 'td'],
    ]);
  });

  it('keeps the drag handle cell before the covered row cell', () => {
    const rows = getRows(renderLive([{ text: '' }], false));

    expect(rows.map(({ tags }) => tags)).toEqual([
      ['td', 'td', 'td'],
      ['td', 'td'],
      ['td', 'td', 'td'],
    ]);
  });

  it('wraps non-cell siblings beside cells in static rendering', () => {
    const rows = getRows(
      renderStatic([
        cell('x'),
        { children: [{ text: 'stray' }], type: 'p' },
        { text: '' },
      ])
    );

    expect(rows[1]).toEqual({ tags: ['td', 'td'], text: 'xstray' });
  });

  it('wraps non-cell siblings beside cells in the live editor', () => {
    const rows = getRows(
      renderLive(
        [cell('x'), { children: [{ text: 'stray' }], type: 'p' }],
        true
      )
    );

    expect(rows[1]).toEqual({ tags: ['td', 'td'], text: 'xstray' });
  });
});
