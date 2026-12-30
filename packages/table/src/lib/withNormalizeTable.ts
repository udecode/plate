import {
  type Descendant,
  type OverrideEditor,
  type TElement,
  type TTableCellElement,
  type TTableElement,
  ElementApi,
  KEYS,
  TextApi,
} from 'platejs';

import type { TableConfig } from './BaseTablePlugin';

import { getRowSpan, getTableColumnCount } from './queries';
import { computeCellIndices, getCellTypes } from './utils/index';

const isRowCoveredBySpan = (
  table: TTableElement,
  rowIndex: number,
  isCell: (child: Descendant) => boolean
) =>
  table.children
    .slice(0, rowIndex)
    .some(
      (row, index) =>
        ElementApi.isElement(row) &&
        row.children.some(
          (cell) =>
            isCell(cell) &&
            index + getRowSpan(cell as TTableCellElement) > rowIndex
        )
    );

/**
 * Normalize table:
 *
 * - Wrap cell children in a paragraph if they are texts.
 * - Remove a row without cells, or wrap its content in a cell, unless a cell
 *   above spans into it.
 */
export const withNormalizeTable: OverrideEditor<TableConfig> = ({
  editor,
  getOption,
  getOptions,
  tf: { normalizeNode },
  type,
}) => ({
  transforms: {
    normalizeNode([n, path]) {
      const { enableUnsetSingleColSize, initialTableWidth } = getOptions();

      if (ElementApi.isElement(n)) {
        if (n.type === type) {
          const node = n as TTableElement;

          if (
            !node.children.some(
              (child) =>
                ElementApi.isElement(child) &&
                child.type === editor.getType(KEYS.tr)
            )
          ) {
            editor.tf.removeNodes({ at: path });

            return;
          }
          if (
            node.colSizes &&
            node.colSizes.length > 0 &&
            enableUnsetSingleColSize &&
            getTableColumnCount(node) < 2
          ) {
            editor.tf.unsetNodes('colSizes', {
              at: path,
            });

            return;
          }

          const tableEntry = editor.api.block({
            above: true,
            at: path,
            match: { type },
          });

          if (tableEntry) {
            editor.tf.unwrapNodes({
              at: path,
            });

            return;
          }
          if (initialTableWidth) {
            const tableNode = node as TTableElement;
            const colCount = (
              tableNode.children[0]?.children as TElement[] | undefined
            )?.length;

            if (colCount) {
              const colSizes: number[] = [];

              if (!tableNode.colSizes) {
                for (let i = 0; i < colCount; i++) {
                  colSizes.push(initialTableWidth / colCount);
                }
              } else if (tableNode.colSizes.some((size) => !size)) {
                tableNode.colSizes.forEach((colSize) => {
                  colSizes.push(colSize || initialTableWidth / colCount);
                });
              }
              if (colSizes.length > 0) {
                editor.tf.setNodes<TTableElement>({ colSizes }, { at: path });

                return;
              }
            }
          }
        }
        if (n.type === editor.getType(KEYS.tr)) {
          const parentEntry = editor.api.parent(path);

          if (parentEntry?.[0].type !== type) {
            editor.tf.unwrapNodes({
              at: path,
            });

            return;
          }

          const cellTypes = getCellTypes(editor);
          const isCell = (child: Descendant) =>
            ElementApi.isElement(child) && cellTypes.includes(child.type);
          const isEmptyChild = (child: Descendant) =>
            TextApi.isText(child)
              ? !child.text.trim()
              : editor.api.isEmpty(child);

          if (!n.children.some(isCell)) {
            const rowIndex = path.at(-1)!;

            // A row covered by row spans keeps the grid in shape and is left
            // alone. Any other row without cells (e.g. a pasted `<tr></tr>`)
            // is not part of the grid, and its child is invalid HTML inside
            // `<tr>`.
            if (
              !isRowCoveredBySpan(
                parentEntry[0] as TTableElement,
                rowIndex,
                isCell
              )
            ) {
              if (n.children.every(isEmptyChild)) {
                editor.tf.removeNodes({ at: path });
              } else {
                // Content is never dropped: it moves into a cell.
                editor.tf.wrapNodes(
                  { children: [], type: editor.getType(KEYS.td) },
                  { at: path, children: true }
                );
              }

              return;
            }
          } else {
            const nonCellIndex = n.children.findIndex(
              (child) => !isCell(child)
            );

            if (nonCellIndex !== -1) {
              const childPath = [...path, nonCellIndex];

              if (isEmptyChild(n.children[nonCellIndex])) {
                editor.tf.removeNodes({ at: childPath });
              } else {
                editor.tf.wrapNodes(
                  { children: [], type: editor.getType(KEYS.td) },
                  { at: childPath }
                );
              }

              return;
            }
          }
        }
        if (getCellTypes(editor).includes(n.type)) {
          const node = n as TTableCellElement;
          const cellIndices = getOption('cellIndices', node.id as string);

          if (node.id && !cellIndices) {
            computeCellIndices(editor, {
              all: true,
              cellNode: node,
            });
          }

          const { children } = node;
          const parentEntry = editor.api.parent(path);

          if (parentEntry?.[0].type !== editor.getType(KEYS.tr)) {
            editor.tf.unwrapNodes({
              at: path,
            });

            return;
          }
          if (TextApi.isText(children[0])) {
            editor.tf.wrapNodes(editor.api.create.block({}, path), {
              at: path,
              children: true,
            });

            return;
          }
        }
      }

      normalizeNode([n, path]);
    },
  },
});
