/** @jsx jsxt */

import { jsxt } from '@platejs/test-utils';
import { type Value, createSlateEditor, createSlatePlugin } from 'platejs';

import { getTestTablePlugins } from './__tests__/getTestTablePlugins';

jsxt;

describe('withNormalizeTable', () => {
  describe('invalid table children', () => {
    it.each([
      { disableMerge: true },
      { disableMerge: false },
    ])('removes tables without row children (disableMerge: $disableMerge)', ({
      disableMerge,
    }) => {
      const editor = createSlateEditor({
        nodeId: true,
        plugins: getTestTablePlugins({ disableMerge }),
        value: (
          <fragment>
            <htable>
              <hp>bad</hp>
            </htable>
          </fragment>
        ) as any as Value,
      });

      editor.tf.normalize({ force: true });

      expect(editor.children).toEqual([]);
    });
  });

  describe('row without cells', () => {
    const normalize = (value: any, disableMerge = false) => {
      const editor = createSlateEditor({
        nodeId: true,
        plugins: getTestTablePlugins({ disableMerge }),
        value: value as Value,
      });

      editor.tf.normalize({ force: true });

      return editor;
    };

    const getRows = (editor: { children: Value }) =>
      (editor.children[0] as any).children.map((row: any) =>
        row.children.map((child: any) => child.type ?? child.text)
      );

    it.each([
      { disableMerge: true },
      { disableMerge: false },
    ])('removes an empty row (disableMerge: $disableMerge)', ({
      disableMerge,
    }) => {
      const input = (
        <fragment>
          <htable>
            <htr>
              <htd>
                <hp>a</hp>
              </htd>
            </htr>
            <htr>
              <htext />
            </htr>
            <htr>
              <hth>
                <hp>b</hp>
              </hth>
            </htr>
          </htable>
        </fragment>
      ) as any as Value;

      const output = (
        <fragment>
          <htable>
            <htr>
              <htd>
                <hp>a</hp>
              </htd>
            </htr>
            <htr>
              <hth>
                <hp>b</hp>
              </hth>
            </htr>
          </htable>
        </fragment>
      ) as any as Value;

      const editor = createSlateEditor({
        nodeId: true,
        plugins: getTestTablePlugins({ disableMerge }),
        value: input,
      });

      editor.tf.normalize({ force: true });

      expect(editor.children).toMatchObject(output);
      expect((editor.children[0] as any).children).toHaveLength(2);
    });

    it.each([
      { disableMerge: true },
      { disableMerge: false },
    ])('removes a table left without rows (disableMerge: $disableMerge)', ({
      disableMerge,
    }) => {
      const editor = createSlateEditor({
        nodeId: true,
        plugins: getTestTablePlugins({ disableMerge }),
        value: (
          <fragment>
            <htable>
              <htr>
                <htext />
              </htr>
            </htable>
          </fragment>
        ) as any as Value,
      });

      editor.tf.normalize({ force: true });

      expect(editor.children).toEqual([]);
    });

    it.each([
      { disableMerge: true },
      { disableMerge: false },
    ])('keeps a row covered by row spans (disableMerge: $disableMerge)', ({
      disableMerge,
    }) => {
      const input = (
        <fragment>
          <htable>
            <htr>
              <htd rowSpan={2}>
                <hp>a</hp>
              </htd>
              <htd attributes={{ rowspan: '3' }}>
                <hp>b</hp>
              </htd>
            </htr>
            <htr>
              <htext />
            </htr>
            <htr>
              <htext />
            </htr>
            <htr>
              <htext />
            </htr>
            <htr>
              <htd>
                <hp>c</hp>
              </htd>
              <htd>
                <hp>d</hp>
              </htd>
            </htr>
          </htable>
        </fragment>
      ) as any as Value;

      const editor = createSlateEditor({
        nodeId: true,
        plugins: getTestTablePlugins({ disableMerge }),
        value: input,
      });

      editor.tf.normalize({ force: true });

      expect(
        (editor.children[0] as any).children.map((row: any) =>
          row.children.map((child: any) => child.type)
        )
      ).toEqual([['td', 'td'], [undefined], [undefined], ['td', 'td']]);
    });

    it('keeps the row left without cells by a merge', () => {
      const input = (
        <editor>
          <htable>
            <htr>
              <htd>
                <hp>
                  <anchor />a
                </hp>
              </htd>
              <htd>
                <hp>b</hp>
              </htd>
            </htr>
            <htr>
              <htd>
                <hp>c</hp>
              </htd>
              <htd>
                <hp>
                  d<focus />
                </hp>
              </htd>
            </htr>
            <htr>
              <htd>
                <hp>e</hp>
              </htd>
              <htd>
                <hp>f</hp>
              </htd>
            </htr>
          </htable>
        </editor>
      ) as any;

      const editor = createSlateEditor({
        nodeId: true,
        plugins: getTestTablePlugins({ disableMerge: false }),
        selection: input.selection,
        value: input.children,
      });

      editor.tf.table.merge();
      editor.tf.normalize({ force: true });

      expect(
        (editor.children[0] as any).children.map((row: any) =>
          row.children.map((child: any) => child.type)
        )
      ).toEqual([['td'], [undefined], ['td', 'td']]);
    });

    it.each([
      { disableMerge: true },
      { disableMerge: false },
    ])('wraps the content of a row into a cell (disableMerge: $disableMerge)', ({
      disableMerge,
    }) => {
      const editor = normalize(
        <fragment>
          <htable>
            <htr>
              <htd>
                <hp>a</hp>
              </htd>
            </htr>
            <htr>
              <hp>block</hp>
            </htr>
            <htr>
              <htext>text</htext>
            </htr>
          </htable>
        </fragment>,
        disableMerge
      );

      expect(editor.children).toMatchObject(
        (
          <fragment>
            <htable>
              <htr>
                <htd>
                  <hp>a</hp>
                </htd>
              </htr>
              <htr>
                <htd>
                  <hp>block</hp>
                </htd>
              </htr>
              <htr>
                <htd>
                  <hp>text</hp>
                </htd>
              </htr>
            </htable>
          </fragment>
        ) as any as Value
      );
    });

    it('leaves the content of a row covered by a row span unchanged', () => {
      const input = (
        <fragment>
          <htable>
            <htr>
              <htd rowSpan={2}>
                <hp>A</hp>
              </htd>
              <htd rowSpan={2}>
                <hp>B</hp>
              </htd>
            </htr>
            <htr>
              <hp>stray</hp>
            </htr>
            <htr>
              <htd>
                <hp>E</hp>
              </htd>
              <htd>
                <hp>F</hp>
              </htd>
            </htr>
          </htable>
        </fragment>
      ) as any as Value;

      const editor = normalize(input);

      expect(editor.children).toMatchObject(input);
      expect(getRows(editor)).toEqual([['td', 'td'], ['p'], ['td', 'td']]);
    });

    it('keeps text typed into a row covered by a row span in that row', () => {
      const input = (
        <editor>
          <htable>
            <htr>
              <htd rowSpan={2}>
                <hp>A</hp>
              </htd>
              <htd rowSpan={2}>
                <hp>B</hp>
              </htd>
            </htr>
            <htr>
              <htext>
                <cursor />
              </htext>
            </htr>
            <htr>
              <htd>
                <hp>E</hp>
              </htd>
              <htd>
                <hp>F</hp>
              </htd>
            </htr>
          </htable>
        </editor>
      ) as any;

      const editor = createSlateEditor({
        nodeId: true,
        plugins: getTestTablePlugins({ disableMerge: false }),
        selection: input.selection,
        value: input.children,
      });

      editor.tf.insertText('z');

      expect(getRows(editor)).toEqual([['td', 'td'], ['z'], ['td', 'td']]);
    });

    it.each([
      { child: { text: ' ' }, title: 'whitespace' },
      { child: { text: '\n' }, title: 'a line break' },
      { child: { bold: true, text: '' }, title: 'a mark but no text' },
      {
        child: { children: [{ text: '' }], type: 'p' },
        title: 'an empty paragraph',
      },
    ])('removes a row holding only $title', ({ child }) => {
      const editor = normalize([
        {
          children: [
            {
              children: [{ children: [{ text: 'a' }], type: 'td' }],
              type: 'tr',
            },
            { children: [child], type: 'tr' },
          ],
          type: 'table',
        },
      ]);

      expect(getRows(editor)).toEqual([['td']]);
    });

    it('wraps a void element of a row into a cell', () => {
      const editor = createSlateEditor({
        nodeId: true,
        plugins: [
          ...getTestTablePlugins(),
          createSlatePlugin({
            key: 'void',
            node: { isElement: true, isVoid: true },
          }),
        ],
        value: [
          {
            children: [
              {
                children: [{ children: [{ text: 'a' }], type: 'td' }],
                type: 'tr',
              },
              {
                children: [{ children: [{ text: '' }], type: 'void' }],
                type: 'tr',
              },
            ],
            type: 'table',
          },
        ] as Value,
      });

      editor.tf.normalize({ force: true });

      expect(editor.children).toMatchObject([
        {
          children: [
            { children: [{ type: 'td' }], type: 'tr' },
            {
              children: [{ children: [{ type: 'void' }], type: 'td' }],
              type: 'tr',
            },
          ],
          type: 'table',
        },
      ]);
    });

    it('keeps the rows covered by a header cell and removes the next one', () => {
      const editor = normalize(
        <fragment>
          <htable>
            <htr>
              <hth rowSpan={3}>
                <hp>a</hp>
              </hth>
            </htr>
            <htr>
              <htext />
            </htr>
            <htr>
              <htext />
            </htr>
            <htr>
              <htext />
            </htr>
          </htable>
        </fragment>
      );

      expect(getRows(editor)).toEqual([['th'], [''], ['']]);
    });

    it('keeps the rows covered by a row span larger than the table', () => {
      const editor = normalize(
        <fragment>
          <htable>
            <htr>
              <htd rowSpan={5}>
                <hp>a</hp>
              </htd>
            </htr>
            <htr>
              <htext />
            </htr>
            <htr>
              <htext />
            </htr>
          </htable>
        </fragment>
      );

      expect(getRows(editor)).toEqual([['td'], [''], ['']]);
    });

    it('removes an empty first and last row', () => {
      const editor = normalize(
        <fragment>
          <htable>
            <htr>
              <htext />
            </htr>
            <htr>
              <htd>
                <hp>a</hp>
              </htd>
              <htd>
                <hp>b</hp>
              </htd>
            </htr>
            <htr>
              <htd>
                <hp>c</hp>
              </htd>
              <htd>
                <hp>d</hp>
              </htd>
            </htr>
            <htr>
              <htext />
            </htr>
          </htable>
        </fragment>
      );

      expect(getRows(editor)).toEqual([
        ['td', 'td'],
        ['td', 'td'],
      ]);
    });

    it('removes an empty pasted row', () => {
      const editor = createSlateEditor({
        nodeId: true,
        plugins: getTestTablePlugins(),
        selection: {
          anchor: { offset: 0, path: [0, 0] },
          focus: { offset: 0, path: [0, 0] },
        },
        value: (
          <fragment>
            <hp>
              <htext />
            </hp>
          </fragment>
        ) as any as Value,
      });

      editor.tf.insertFragment(
        editor.api.html.deserialize({
          element:
            '<table><tbody><tr><td>a</td></tr><tr></tr><tr><td>b</td></tr></tbody></table>',
        })
      );

      const table = editor.children.find(
        (node) => node.type === 'table'
      ) as any;

      expect(
        table.children.map((row: any) =>
          row.children.map((child: any) => child.type)
        )
      ).toEqual([['td'], ['td']]);
    });

    it('handles a non-element sibling before an empty row without throwing', () => {
      const editor = createSlateEditor({
        nodeId: true,
        plugins: getTestTablePlugins(),
        value: [
          {
            children: [
              {
                children: [{ children: [{ text: 'a' }], type: 'td' }],
                type: 'tr',
              },
            ],
            type: 'table',
          },
        ] as Value,
      });

      editor.children = [
        {
          children: [
            { text: '' },
            { children: [{ text: '' }], type: 'tr' },
            {
              children: [{ children: [{ text: 'a' }], type: 'td' }],
              type: 'tr',
            },
          ],
          type: 'table',
        },
      ] as any as Value;

      expect(() => editor.tf.normalize({ force: true })).not.toThrow();
      expect(editor.children).toEqual([]);
    });

    it('wraps non-cell siblings in a row that also has cells and removes empty ones', () => {
      const editor = normalize(
        <fragment>
          <htable>
            <htr>
              <htd>
                <hp>a</hp>
              </htd>
              <hp>stray</hp>
              <hp>
                <htext />
              </hp>
            </htr>
          </htable>
        </fragment>
      );

      expect(editor.children).toMatchObject(
        (
          <fragment>
            <htable>
              <htr>
                <htd>
                  <hp>a</hp>
                </htd>
                <htd>
                  <hp>stray</hp>
                </htd>
              </htr>
            </htable>
          </fragment>
        ) as any as Value
      );
    });

    it('wraps stray content from a pasted row with cells into a cell', () => {
      const editor = createSlateEditor({
        nodeId: true,
        plugins: getTestTablePlugins(),
        selection: {
          anchor: { offset: 0, path: [0, 0] },
          focus: { offset: 0, path: [0, 0] },
        },
        value: (
          <fragment>
            <hp>
              <htext />
            </hp>
          </fragment>
        ) as any as Value,
      });

      editor.tf.insertFragment(
        editor.api.html.deserialize({
          element:
            '<table><tbody><tr><td>a</td><td>b</td></tr><tr><td>c</td>stray</tr></tbody></table>',
        })
      );

      const table = editor.children.find(
        (node) => node.type === 'table'
      ) as any;

      expect(
        table.children.map((row: any) =>
          row.children.map((child: any) => child.type)
        )
      ).toEqual([
        ['td', 'td'],
        ['td', 'td'],
      ]);
    });
  });

  // https://github.com/udecode/editor-protocol/issues/65
  describe('cell child is a text', () => {
    it.each([
      { disableMerge: true },
      { disableMerge: false },
    ])('wraps the children into a p (disableMerge: $disableMerge)', ({
      disableMerge,
    }) => {
      const input = (
        <fragment>
          <htable>
            <htr>
              <htd>
                <htext>a</htext>
                <htext bold>b</htext>
                <htext italic>c</htext>
              </htd>
            </htr>
          </htable>
        </fragment>
      ) as any as Value;

      const output = (
        <fragment>
          <htable>
            <htr>
              <htd>
                <hp>
                  <htext>a</htext>
                  <htext bold>b</htext>
                  <htext italic>c</htext>
                </hp>
              </htd>
            </htr>
          </htable>
        </fragment>
      ) as any as Value;

      const editor = createSlateEditor({
        nodeId: true,
        plugins: getTestTablePlugins({ disableMerge }),
        value: input,
      });

      editor.tf.normalize({
        force: true,
      });
      expect(editor.children).toMatchObject(output);
    });
  });

  describe('initialTableWidth is defined and colSizes is not defined', () => {
    it.each([
      { disableMerge: true },
      { disableMerge: false },
    ])('sets colSizes (disableMerge: $disableMerge)', ({ disableMerge }) => {
      const input = (
        <fragment>
          <htable>
            <htr>
              <htd>
                <hp>
                  <htext />
                </hp>
              </htd>
              <htd>
                <hp>11</hp>
              </htd>
              <htd>
                <hp>12</hp>
              </htd>
            </htr>
            <htr>
              <htd>
                <hp>
                  <cursor />
                </hp>
              </htd>
              <htd>
                <hp>21</hp>
              </htd>
              <htd>
                <hp>22</hp>
              </htd>
            </htr>
          </htable>
        </fragment>
      ) as any as Value;

      const output = (
        <fragment>
          <htable colSizes={[30, 30, 30]}>
            <htr>
              <htd>
                <hp>
                  <htext />
                </hp>
              </htd>
              <htd>
                <hp>11</hp>
              </htd>
              <htd>
                <hp>12</hp>
              </htd>
            </htr>
            <htr>
              <htd>
                <hp>
                  <cursor />
                </hp>
              </htd>
              <htd>
                <hp>21</hp>
              </htd>
              <htd>
                <hp>22</hp>
              </htd>
            </htr>
          </htable>
        </fragment>
      ) as any as Value;

      const editor = createSlateEditor({
        nodeId: true,
        plugins: getTestTablePlugins({
          disableMerge,
          initialTableWidth: 90,
        }),
        value: input,
      });

      editor.tf.normalize({
        force: true,
      });
      expect(editor.children).toMatchObject(output);
    });
  });

  describe('initialTableWidth is defined and colSizes is partially defined', () => {
    it.each([
      { disableMerge: true },
      { disableMerge: false },
    ])('sets colSizes (disableMerge: $disableMerge)', ({ disableMerge }) => {
      const input = (
        <fragment>
          <htable colSizes={[0, 40, 0]}>
            <htr>
              <htd>
                <hp>
                  <htext />
                </hp>
              </htd>
              <htd>
                <hp>11</hp>
              </htd>
              <htd>
                <hp>12</hp>
              </htd>
            </htr>
            <htr>
              <htd>
                <hp>
                  <cursor />
                </hp>
              </htd>
              <htd>
                <hp>21</hp>
              </htd>
              <htd>
                <hp>22</hp>
              </htd>
            </htr>
          </htable>
        </fragment>
      ) as any as Value;

      const output = (
        <fragment>
          <htable colSizes={[30, 40, 30]}>
            <htr>
              <htd>
                <hp>
                  <htext />
                </hp>
              </htd>
              <htd>
                <hp>11</hp>
              </htd>
              <htd>
                <hp>12</hp>
              </htd>
            </htr>
            <htr>
              <htd>
                <hp>
                  <cursor />
                </hp>
              </htd>
              <htd>
                <hp>21</hp>
              </htd>
              <htd>
                <hp>22</hp>
              </htd>
            </htr>
          </htable>
        </fragment>
      ) as any as Value;

      const editor = createSlateEditor({
        nodeId: true,
        plugins: getTestTablePlugins({
          disableMerge,
          initialTableWidth: 90,
        }),
        value: input,
      });

      editor.tf.normalize({
        force: true,
      });
      expect(editor.children).toMatchObject(output);
    });
  });

  describe('initialTableWidth is defined and colSizes is fully defined', () => {
    it.each([
      { disableMerge: true },
      { disableMerge: false },
    ])('keeps existing colSizes when every column width is already defined (disableMerge: $disableMerge)', ({
      disableMerge,
    }) => {
      const input = (
        <fragment>
          <htable colSizes={[40, 40, 40]}>
            <htr>
              <htd>
                <hp>
                  <htext />
                </hp>
              </htd>
              <htd>
                <hp>11</hp>
              </htd>
              <htd>
                <hp>12</hp>
              </htd>
            </htr>
            <htr>
              <htd>
                <hp>
                  <cursor />
                </hp>
              </htd>
              <htd>
                <hp>21</hp>
              </htd>
              <htd>
                <hp>22</hp>
              </htd>
            </htr>
          </htable>
        </fragment>
      ) as any as Value;

      const output = (
        <fragment>
          <htable colSizes={[40, 40, 40]}>
            <htr>
              <htd>
                <hp>
                  <htext />
                </hp>
              </htd>
              <htd>
                <hp>11</hp>
              </htd>
              <htd>
                <hp>12</hp>
              </htd>
            </htr>
            <htr>
              <htd>
                <hp>
                  <cursor />
                </hp>
              </htd>
              <htd>
                <hp>21</hp>
              </htd>
              <htd>
                <hp>22</hp>
              </htd>
            </htr>
          </htable>
        </fragment>
      ) as any as Value;

      const editor = createSlateEditor({
        nodeId: true,
        plugins: getTestTablePlugins({
          disableMerge,
          initialTableWidth: 90,
        }),
        value: input,
      });

      editor.tf.normalize({
        force: true,
      });
      expect(editor.children).toMatchObject(output);
    });
  });

  describe('enableUnsetSingleColSize', () => {
    it.each([
      { disableMerge: true },
      { disableMerge: false },
    ])('unsets colSizes for single-column tables (disableMerge: $disableMerge)', ({
      disableMerge,
    }) => {
      const editor = createSlateEditor({
        nodeId: true,
        plugins: getTestTablePlugins({
          disableMerge,
          enableUnsetSingleColSize: true,
        }),
        value: (
          <fragment>
            <htable colSizes={[120]}>
              <htr>
                <htd>
                  <hp>cell</hp>
                </htd>
              </htr>
            </htable>
          </fragment>
        ) as any as Value,
      });

      editor.tf.normalize({ force: true });

      expect(editor.children).toMatchObject(
        (
          <fragment>
            <htable>
              <htr>
                <htd>
                  <hp>cell</hp>
                </htd>
              </htr>
            </htable>
          </fragment>
        ) as any as Value
      );
    });
  });

  // https://github.com/udecode/editor-protocol/issues/76
  describe('table in a table', () => {
    it.each([
      { disableMerge: true },
      { disableMerge: false },
    ])('unwraps nested table, tr, and td nodes (disableMerge: $disableMerge)', ({
      disableMerge,
    }) => {
      const input = (
        <fragment>
          <htable>
            <htr>
              <htd>
                <hp>a</hp>
                <htable>
                  <htr>
                    <htd>
                      <hp>b</hp>
                    </htd>
                    <htd>
                      <hp>c</hp>
                    </htd>
                  </htr>
                </htable>
              </htd>
            </htr>
          </htable>
        </fragment>
      ) as any as Value;

      const output = (
        <fragment>
          <htable>
            <htr>
              <htd>
                <hp>a</hp>
                <hp>b</hp>
                <hp>c</hp>
              </htd>
            </htr>
          </htable>
        </fragment>
      ) as any as Value;

      const editor = createSlateEditor({
        nodeId: true,
        plugins: getTestTablePlugins({ disableMerge }),
        value: input,
      });

      editor.tf.normalize({
        force: true,
      });
      expect(editor.children).toMatchObject(output);
    });
  });
});
