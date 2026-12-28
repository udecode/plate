import React from 'react';

import type {
  TTableCellElement,
  TTableElement,
  TTableRowElement,
} from 'platejs';

import { act, fireEvent, render } from '@testing-library/react';
import {
  type PlateElementProps,
  createPlateEditor,
  Plate,
  PlateContent,
  PlateElement,
} from 'platejs/react';

import { getSelectedCellIds, mergeTableCells } from '../../../lib';
import { useTableMergeState } from '../../hooks';
import { TableProvider } from '../../stores';
import {
  TableCellPlugin,
  TablePlugin,
  TableRowPlugin,
} from '../../TablePlugin';
import { useTableElement } from './useTableElement';
import { useTableSelectionDom } from './useTableSelectionDom';

function TestTableInner({
  children,
  ...props
}: PlateElementProps<TTableElement>) {
  const tableRef = React.useRef<HTMLTableElement>(null);
  const { props: tableProps } = useTableElement();
  useTableSelectionDom(tableRef);
  return (
    <PlateElement {...props}>
      <table ref={tableRef} {...tableProps}>
        <tbody>{children}</tbody>
      </table>
    </PlateElement>
  );
}
const TestTableElement = (props: PlateElementProps<TTableElement>) => (
  <TableProvider>
    <TestTableInner {...props} />
  </TableProvider>
);
const TestTableRowElement = ({
  children,
  ...props
}: PlateElementProps<TTableRowElement>) => (
  <PlateElement {...props} as="tr">
    {children}
  </PlateElement>
);
const TestTableCellElement = ({
  children,
  ...props
}: PlateElementProps<TTableCellElement>) => (
  <PlateElement
    {...props}
    as="td"
    attributes={{ ...props.attributes, 'data-table-cell-id': props.element.id }}
  >
    {children}
  </PlateElement>
);
function MergeStateProbe() {
  const { canMerge } = useTableMergeState();
  return <div data-testid="can-merge">{String(canMerge)}</div>;
}
const cell = (id: string, text: string) => ({
  id,
  type: 'td',
  children: [{ id: `p-${id}`, type: 'p', children: [{ text }] }],
});
const createValue = () => [
  {
    id: 'table-1',
    type: 'table',
    children: [
      {
        id: 'r0',
        type: 'tr',
        children: [cell('c00', '00'), cell('c01', ''), cell('c02', '')],
      },
      {
        id: 'r1',
        type: 'tr',
        children: [cell('c10', '10'), cell('c11', '11'), cell('c12', '12')],
      },
      {
        id: 'r2',
        type: 'tr',
        children: [cell('c20', '20'), cell('c21', '21'), cell('c22', '22')],
      },
    ],
  },
];
const renderTableEditor = () => {
  const editor = createPlateEditor({
    nodeId: true,
    plugins: [
      TablePlugin.withComponent(TestTableElement),
      TableRowPlugin.withComponent(TestTableRowElement),
      TableCellPlugin.withComponent(TestTableCellElement),
    ],
    value: createValue(),
  });
  const view = render(
    <Plate editor={editor}>
      <PlateContent />
      <MergeStateProbe />
    </Plate>
  );
  return { editor, ...view };
};
const dragAcrossCells = async (
  container: HTMLElement,
  fromId: string,
  toId: string
) => {
  const fromCell = container.querySelector(`[data-table-cell-id="${fromId}"]`)!;
  const toCell = container.querySelector(`[data-table-cell-id="${toId}"]`)!;
  await act(async () => {
    fireEvent.mouseDown(fromCell, { button: 0, buttons: 1 });
    fireEvent.mouseMove(toCell, { button: 0, buttons: 1 });
    fireEvent.mouseUp(toCell, { button: 0, buttons: 0 });
    await Promise.resolve();
  });
};
describe('table drag selection and merge on main', () => {
  it.each([
    {
      expectedIds: ['c00', 'c01'],
      fromId: 'c00',
      name: 'partial row including empty cell',
      toId: 'c01',
    },
    {
      expectedIds: ['c00', 'c10'],
      fromId: 'c00',
      name: 'partial column',
      toId: 'c10',
    },
    {
      expectedIds: ['c00', 'c01', 'c10', 'c11'],
      fromId: 'c00',
      name: '2x2 block',
      toId: 'c11',
    },
  ])('selects $name and enables canMerge on pointer drag', async ({
    expectedIds,
    fromId,
    toId,
  }) => {
    const { container, editor, getByTestId } = renderTableEditor();
    await dragAcrossCells(container, fromId, toId);
    expect(getSelectedCellIds(editor)).toEqual([...expectedIds]);
    expect(getByTestId('can-merge').textContent).toBe('true');
  });
  it('merges a partial row of empty cells without producing a childless cell', async () => {
    const { editor } = renderTableEditor();
    await act(async () => {
      editor.tf.select({
        anchor: editor.api.start([0, 0, 1])!,
        focus: editor.api.end([0, 0, 2])!,
      });
      mergeTableCells(editor);
      await Promise.resolve();
    });
    const mergedCell = (editor.children[0] as any).children[0].children[1];
    expect(mergedCell.colSpan).toBe(2);
    expect(mergedCell.children.length).toBeGreaterThan(0);
  });
});
