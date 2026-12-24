import {
  definePlugin,
  provide,
  schema,
  isElementNode,
  focusEditor,
  nodesFind,
  nodesGet,
  pointsStart,
  selectionSet,
  schemaContribution,
  slotFacet,
} from 'platejs';
import { PointerPlugin } from 'platejs/dnd';
import { history } from 'platejs/history';
import {
  EditorContent,
  EditorRoot,
  useCreateEditor,
  useEditor,
} from 'platejs/react';
import { tableInputSlots } from 'platejs/table/react';

import { failInvariant } from '@/lib/failInvariant';

import type { CustomValue } from './custom-types.d';
import { paragraphDOM } from './rich-text-dom';

const initialValue: CustomValue = [
  {
    type: 'paragraph',
    children: [
      {
        text: 'Since the editor is based on a recursive tree model, similar to an HTML document, you can create complex nested structures, like tables:',
      },
    ],
  },
  {
    type: 'table',
    children: [
      {
        type: 'table-row',
        children: [
          {
            type: 'table-cell',
            children: [{ text: '' }],
          },
          {
            type: 'table-cell',
            children: [{ text: 'Human', bold: true }],
          },
          {
            type: 'table-cell',
            children: [{ text: 'Dog', bold: true }],
          },
          {
            type: 'table-cell',
            children: [{ text: 'Cat', bold: true }],
          },
        ],
      },
      {
        type: 'table-row',
        children: [
          {
            type: 'table-cell',
            children: [{ text: '# of Feet', bold: true }],
          },
          {
            type: 'table-cell',
            children: [{ text: '2' }],
          },
          {
            type: 'table-cell',
            children: [{ text: '4' }],
          },
          {
            type: 'table-cell',
            children: [{ text: '4' }],
          },
        ],
      },
      {
        type: 'table-row',
        children: [
          {
            type: 'table-cell',
            children: [{ text: '# of Lives', bold: true }],
          },
          {
            type: 'table-cell',
            children: [{ text: '1' }],
          },
          {
            type: 'table-cell',
            children: [{ text: '1' }],
          },
          {
            type: 'table-cell',
            children: [{ text: '9' }],
          },
        ],
      },
    ],
  },
  {
    type: 'paragraph',
    children: [
      {
        text: 'This table is a basic rendering example with conservative cell-boundary editing. Backspace, Delete, Enter, and arrow movement stay inside valid table or text positions; richer table features such as headers, row and column controls, formulas, and multi-cell selection belong in table plugins.',
      },
    ],
  },
];

const TablesEditor = () => {
  const editor = useEditor();
  const moveSelectionToAdjacentCell = (reverse: boolean) => {
    let moved = false;

    editor.update((tx) => {
      const cell = nodesFind(tx, {
        match: (n) => isElementNode(n) && n.type === 'table-cell',
      });

      if (!cell) {
        return;
      }

      const [, cellPath] = cell;
      const cellIndex =
        cellPath.at(-1) ?? failInvariant('Expected value to be defined');
      const rowIndex =
        cellPath.at(-2) ?? failInvariant('Expected value to be defined');
      const rowPath = cellPath.slice(0, -1);
      const tablePath = cellPath.slice(0, -2);
      let targetPath: number[] | null = null;

      if (reverse) {
        const previousCellPath = [...rowPath, cellIndex - 1];

        if (cellIndex > 0 && nodesGet(tx, previousCellPath)) {
          targetPath = previousCellPath;
        } else if (rowIndex > 0) {
          const previousRowPath = [...tablePath, rowIndex - 1];

          const previousRow = nodesGet(tx, previousRowPath)?.[0];

          if (previousRow && isElementNode(previousRow)) {
            targetPath = [...previousRowPath, previousRow.children.length - 1];
          }
        }
      } else {
        const nextCellPath = [...rowPath, cellIndex + 1];

        if (nodesGet(tx, nextCellPath)) {
          targetPath = nextCellPath;
        } else {
          const nextRowPath = [...tablePath, rowIndex + 1];

          if (nodesGet(tx, nextRowPath)) {
            targetPath = [...nextRowPath, 0];
          }
        }
      }

      if (targetPath) {
        const point = pointsStart(tx, targetPath);

        if (point) {
          selectionSet(tx, point);
          moved = true;
        }
      }
    });

    if (moved) {
      focusEditor(editor);
    }

    return moved;
  };

  return (
    <EditorContent
      onKeyDown={(event) => {
        if (event.key !== 'Tab') {
          return;
        }

        if (moveSelectionToAdjacentCell(event.shiftKey)) {
          event.preventDefault();
        }
      }}
      domSpec={TABLES_DOM_SPEC}
    />
  );
};

const TABLES_DOM_SPEC = {
  element: (node: Parameters<typeof paragraphDOM.element>[0]) =>
    node.type === 'table'
      ? { tag: 'table', className: 'editor-tables-table' }
      : paragraphDOM.element(node),
};

const TablesExample = () => {
  const editor = useCreateEditor({
    plugins: [history(), PointerPlugin, table()],
    initialValue,
  });

  return (
    <EditorRoot editor={editor}>
      <TablesEditor />
    </EditorRoot>
  );
};

const table = () =>
  definePlugin({
    key: 'table',
    build: () => [
      ...Object.entries(tableInputSlots()).map(([name, component]) =>
        provide(slotFacet, { component, name, pluginKey: 'table' })
      ),
      schemaContribution(
        {
          elements: {
            table: {
              content: schema.content.type('table-row', { min: 1 }),
              structure: { kind: 'grid', role: 'grid' },
            },
            'table-row': {
              content: schema.content.type('table-cell', { min: 1 }),
              structure: { kind: 'grid', role: 'row' },
            },
            'table-cell': {
              content: schema.content.text(),
              structure: { kind: 'grid', role: 'cell' },
            },
          },
        },
        'table'
      ),
    ],
  });

export default TablesExample;
