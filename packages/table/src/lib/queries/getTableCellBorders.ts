import type {
  Path,
  SlateEditor,
  TTableCellBorder,
  TTableCellElement,
  TTableElement,
  TTableRowElement,
} from 'platejs';

import { KEYS } from 'platejs';

import type { BorderDirection } from '../types';

import { type CellIndices, getCellIndices } from '../utils/getCellIndices';

export type BorderStylesDefault = {
  bottom: TTableCellBorder;
  right: TTableCellBorder;
  left?: TTableCellBorder;
  top?: TTableCellBorder;
};

export const getTableCellBorders = (
  editor: SlateEditor,
  {
    cellIndices,
    defaultBorder = {
      size: 1,
    },
    element,
    path,
  }: {
    element: TTableCellElement;
    cellIndices?: CellIndices;
    defaultBorder?: TTableCellBorder;
    /**
     * Path of `element`; it must be the path of this cell. Skips the lookup of
     * `element` in the document.
     */
    path?: Path;
  }
): BorderStylesDefault => {
  const cellPath = path ?? editor.api.findPath(element)!;
  const [rowNode, rowPath] =
    editor.api.parent<TTableRowElement>(cellPath) ?? [];
  if (!rowNode || !rowPath) {
    return {
      bottom: defaultBorder,
      right: defaultBorder,
    };
  }
  const [tableNode] = editor.api.parent<TTableElement>(rowPath) ?? [];
  const tableType = editor.getType(KEYS.table);

  if (!tableNode || tableNode.type !== tableType) {
    return {
      bottom: defaultBorder,
      right: defaultBorder,
    };
  }

  const { col } = cellIndices ?? getCellIndices(editor, element);
  const isFirstCell = col === 0;
  const isFirstRow = tableNode.children?.[0] === rowNode;

  const getBorder = (dir: BorderDirection) => {
    const border = element.borders?.[dir];

    return {
      color: border?.color ?? defaultBorder.color,
      size: border?.size ?? defaultBorder.size,
      style: border?.style ?? defaultBorder.style,
    };
  };

  return {
    bottom: getBorder('bottom'),
    left: isFirstCell ? getBorder('left') : undefined,
    right: getBorder('right'),
    top: isFirstRow ? getBorder('top') : undefined,
  };
};
