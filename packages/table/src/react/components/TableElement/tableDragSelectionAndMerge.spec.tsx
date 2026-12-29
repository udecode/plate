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

const FIREFOX_UA =
  'Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:138.0) Gecko/20100101 Firefox/138.0';
const CHROME_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36';

const originalNavigator = window.navigator;
const originalNavigatorDescriptor = Object.getOwnPropertyDescriptor(
  window,
  'navigator'
);

const setUserAgent = (value: string) => {
  Object.defineProperty(window, 'navigator', {
    configurable: true,
    value: Object.create(originalNavigator, {
      userAgent: { configurable: true, value },
    }),
  });
};

const restoreNavigator = () => {
  if (originalNavigatorDescriptor) {
    Object.defineProperty(window, 'navigator', originalNavigatorDescriptor);
  } else {
    delete (window as any).navigator;
  }
};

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

const renderTableEditor = ({
  wrapNonEditable = false,
}: {
  wrapNonEditable?: boolean;
} = {}) => {
  const editor = createPlateEditor({
    nodeId: true,
    plugins: [
      TablePlugin.withComponent(TestTableElement),
      TableRowPlugin.withComponent(TestTableRowElement),
      TableCellPlugin.withComponent(TestTableCellElement),
    ],
    value: createValue(),
  });
  const content = (
    <Plate editor={editor}>
      <PlateContent />
      <MergeStateProbe />
    </Plate>
  );
  const view = render(
    wrapNonEditable ? <div contentEditable={false}>{content}</div> : content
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
  beforeEach(() => {
    setUserAgent(FIREFOX_UA);
  });

  afterEach(() => {
    restoreNavigator();
  });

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
  ])('selects $name and enables canMerge on Firefox pointer drag', async ({
    expectedIds,
    fromId,
    toId,
  }) => {
    const { container, editor, getByTestId } = renderTableEditor();
    await dragAcrossCells(container, fromId, toId);
    expect(getSelectedCellIds(editor)).toEqual([...expectedIds]);
    expect(getByTestId('can-merge').textContent).toBe('true');
  });

  it('drags across empty cells and merges them into a valid colSpan cell', async () => {
    const { container, editor } = renderTableEditor();
    await dragAcrossCells(container, 'c01', 'c02');
    await act(async () => {
      mergeTableCells(editor);
      await Promise.resolve();
    });
    const mergedCell = (editor.children[0] as any).children[0].children[1];
    expect(mergedCell.colSpan).toBe(2);
    expect(mergedCell.children.length).toBeGreaterThan(0);
  });

  it('replaces multi-range native selection with a single synced range on mouseup', async () => {
    const { container, editor } = renderTableEditor();
    const removeAllRanges = mock();
    const setBaseAndExtent = mock();
    const addRange = mock();
    const fakeRange = {
      endContainer: document.createTextNode(''),
      endOffset: 0,
      startContainer: document.createTextNode(''),
      startOffset: 0,
    };

    const getSelectionSpy = spyOn(window, 'getSelection').mockReturnValue({
      addRange,
      rangeCount: 2,
      removeAllRanges,
      setBaseAndExtent,
    } as any);
    const toDOMRangeSpy = spyOn(editor.api, 'toDOMRange').mockReturnValue(
      fakeRange as any
    );

    try {
      await dragAcrossCells(container, 'c00', 'c01');

      expect(removeAllRanges).toHaveBeenCalledTimes(1);
      expect(setBaseAndExtent).toHaveBeenCalledWith(
        fakeRange.startContainer,
        fakeRange.startOffset,
        fakeRange.endContainer,
        fakeRange.endOffset
      );
    } finally {
      getSelectionSpy.mockRestore();
      toDOMRangeSpy.mockRestore();
    }
  });

  it('does not hijack non-Firefox pointer drags', async () => {
    setUserAgent(CHROME_UA);
    const { container, editor } = renderTableEditor();
    await dragAcrossCells(container, 'c00', 'c01');
    expect(getSelectedCellIds(editor)).toBeNull();
  });

  it('ignores prevented mousedown events and cleans up on dragstart', async () => {
    const { container, editor } = renderTableEditor();
    const c00 = container.querySelector('[data-table-cell-id="c00"]')!;
    const c22 = container.querySelector('[data-table-cell-id="c22"]')!;

    const cancelOnce = (event: Event) => event.preventDefault();
    c00.addEventListener('mousedown', cancelOnce, { once: true });

    await dragAcrossCells(container, 'c00', 'c01');
    expect(getSelectedCellIds(editor)).toBeNull();

    await act(async () => {
      fireEvent.mouseDown(c00, { button: 0, buttons: 1 });
      fireEvent.dragStart(c00);
      fireEvent.mouseMove(c22, { button: 0, buttons: 1 });
      await Promise.resolve();
    });
    expect(getSelectedCellIds(editor)).toBeNull();
  });

  it('works inside a contenteditable="false" ancestor and aborts if anchor row is removed mid-drag', async () => {
    const { container, editor } = renderTableEditor({ wrapNonEditable: true });
    await dragAcrossCells(container, 'c00', 'c01');
    expect(getSelectedCellIds(editor)).toEqual(['c00', 'c01']);

    const c00 = container.querySelector('[data-table-cell-id="c00"]')!;
    const c21 = container.querySelector('[data-table-cell-id="c21"]')!;
    await act(async () => {
      editor.tf.select(editor.api.start([0, 0, 0])!);
      fireEvent.mouseDown(c00, { button: 0, buttons: 1 });
      editor.tf.removeNodes({ at: [0, 0] });
      fireEvent.mouseMove(c21, { button: 0, buttons: 1 });
      fireEvent.mouseUp(c21, { button: 0, buttons: 0 });
      await Promise.resolve();
    });
    expect(getSelectedCellIds(editor)).toBeNull();
  });
});
