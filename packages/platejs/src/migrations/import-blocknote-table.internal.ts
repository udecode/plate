import type { Descendant } from '../core/types';
import {
  IMPORT_META,
  acceptsIndent,
  createImportedElement,
  dropProp,
  incrementNodeCount,
  isElementNode,
  isRecord,
  isTextNode,
  readColumnWidths,
  readSpanOrStart,
  recordDiagnostic,
  warnUnknownKeys,
  withDepth,
} from './import-core.internal';
import {
  applyCustomNodeMapper,
  dispatchTypedNode,
} from './import-custom-mappers.internal';
import type { ImportState, UnknownRecord } from './import-types.internal';

export type BlockNoteConvertInline = (
  raw: unknown,
  path: string,
  sourceType?: string
) => Descendant[];

export const applyBlockTextColor = (
  nodes: readonly Descendant[],
  color: unknown,
  path: string,
  sourceType: string
): Descendant[] => {
  if (!color || color === 'default') return [...nodes];
  if (nodes.length === 0) {
    return [
      {
        [IMPORT_META]: [path, sourceType],
        color,
        text: '',
      } as unknown as Descendant,
    ];
  }
  return nodes.map((node) => {
    if (isTextNode(node)) {
      return node.color === undefined ? { ...node, color } : node;
    }
    if (isElementNode(node)) {
      return {
        ...node,
        children: applyBlockTextColor(node.children, color, path, sourceType),
      };
    }
    return node;
  });
};

export const readBlockColor = (props: UnknownRecord, key: string): unknown => {
  const value = props[key];
  return value == null || value === '' || value === 'default'
    ? undefined
    : value;
};

export const readBlockTextAlign = (props: UnknownRecord): unknown => {
  const value = props.textAlignment;
  return value == null || value === '' || value === 'left' ? undefined : value;
};

const readNonNegativeInt = (
  state: ImportState,
  value: unknown,
  path: string,
  sourceType: string
): number => {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return value;
  }
  if (value != null) dropProp(state, path, sourceType);
  return 0;
};

export const hasNonEmptyContent = (content: unknown): boolean =>
  (typeof content === 'string' && content.length > 0) ||
  (Array.isArray(content) && content.length > 0) ||
  isRecord(content);

export const warnDroppedIndent = (
  state: ImportState,
  indentDepth: number,
  blockPath: string,
  sourceType: string,
  plateType: string
): void => {
  if (indentDepth > 0 && !acceptsIndent(state, plateType)) {
    recordDiagnostic(
      state,
      'dropped-property',
      blockPath,
      sourceType,
      'lossy',
      'indent'
    );
  }
};

export const checkBlockNoteProps = (
  state: ImportState,
  props: UnknownRecord,
  blockPath: string,
  sourceType: string,
  allowedKeys: string,
  opts?: Readonly<{
    dropBg?: boolean;
    dropTextAlign?: boolean;
    dropTextColor?: boolean;
    indentDepth?: number;
    plateType?: string;
  }>
): void => {
  warnUnknownKeys(state, props, `${blockPath}.props`, sourceType, allowedKeys);
  if (opts?.dropBg && readBlockColor(props, 'backgroundColor') !== undefined) {
    dropProp(state, `${blockPath}.props.backgroundColor`, sourceType);
  }
  if (opts?.dropTextColor && readBlockColor(props, 'textColor') !== undefined) {
    dropProp(state, `${blockPath}.props.textColor`, sourceType);
  }
  if (opts?.dropTextAlign && readBlockTextAlign(props) !== undefined) {
    dropProp(state, `${blockPath}.props.textAlignment`, sourceType);
  }
  if (opts?.indentDepth && opts.plateType) {
    warnDroppedIndent(
      state,
      opts.indentDepth,
      blockPath,
      sourceType,
      opts.plateType
    );
  }
};

const convertBlockNoteTableCell = (
  state: ImportState,
  rawCell: unknown,
  cellPath: string,
  isHeader: boolean,
  convertInlineContent: BlockNoteConvertInline
): Descendant[] => {
  incrementNodeCount(state, cellPath, 'tableCell');
  if (isRecord(rawCell)) {
    const cellType =
      typeof rawCell.type === 'string' ? rawCell.type : 'tableCell';
    const customCell = applyCustomNodeMapper(
      state,
      cellType,
      rawCell,
      cellPath,
      (nodes) =>
        withDepth(state, cellPath, cellType, () =>
          convertInlineContent(nodes, `${cellPath}.content`, cellType)
        )
    );
    if (customCell) return customCell;
    warnUnknownKeys(state, rawCell, cellPath, cellType, 'content props type');
  }
  const cellProps =
    isRecord(rawCell) && isRecord(rawCell.props) ? rawCell.props : {};
  if (isRecord(rawCell) && rawCell.props != null && !isRecord(rawCell.props)) {
    dropProp(state, `${cellPath}.props`, 'tableCell');
  }
  if (isRecord(rawCell) && isRecord(rawCell.props)) {
    warnUnknownKeys(
      state,
      cellProps,
      `${cellPath}.props`,
      'tableCell',
      'backgroundColor colspan rowspan textAlignment textColor'
    );
  }
  const cellInline = Array.isArray(rawCell)
    ? convertInlineContent(rawCell, cellPath, 'tableCell')
    : isRecord(rawCell)
      ? convertInlineContent(
          rawCell.content,
          `${cellPath}.content`,
          'tableCell'
        )
      : (recordDiagnostic(state, 'unsupported-node', cellPath, 'tableCell'),
        [{ text: '' }]);
  return [
    createImportedElement(
      'tableCell',
      cellPath,
      'tableCell',
      {
        backgroundColor: readBlockColor(cellProps, 'backgroundColor'),
        colSpan: readSpanOrStart(
          state,
          cellProps.colspan,
          `${cellPath}.props.colspan`,
          'tableCell'
        ),
        header: isHeader ? true : undefined,
        rowSpan: readSpanOrStart(
          state,
          cellProps.rowspan,
          `${cellPath}.props.rowspan`,
          'tableCell'
        ),
      },
      [
        createImportedElement(
          'paragraph',
          cellPath,
          'tableCell',
          { textAlign: readBlockTextAlign(cellProps) },
          applyBlockTextColor(
            cellInline,
            readBlockColor(cellProps, 'textColor'),
            `${cellPath}.props`,
            'tableCell'
          ),
          { textAlign: 'props.textAlignment' }
        ),
      ],
      { backgroundColor: 'props.backgroundColor' }
    ),
  ];
};

export const convertBlockNoteTable = (
  state: ImportState,
  rawBlock: UnknownRecord,
  props: UnknownRecord,
  blockPath: string,
  sourceType: string,
  indentDepth: number,
  convertInlineContent: BlockNoteConvertInline
): Descendant => {
  checkBlockNoteProps(
    state,
    props,
    blockPath,
    sourceType,
    'backgroundColor textColor',
    {
      dropBg: true,
      dropTextColor: true,
      indentDepth,
      plateType: 'table',
    }
  );
  const { id } = rawBlock;
  return withDepth(state, blockPath, sourceType, () => {
    const { content } = rawBlock;
    if (!isRecord(content) || !Array.isArray(content.rows)) {
      recordDiagnostic(
        state,
        'unsupported-node',
        `${blockPath}.content`,
        sourceType
      );
      return createImportedElement(sourceType, blockPath, sourceType, { id }, [
        createImportedElement('tableRow', blockPath, 'tableRow', undefined, [
          createImportedElement('tableCell', blockPath, 'tableCell'),
        ]),
      ]);
    }
    warnUnknownKeys(
      state,
      content,
      `${blockPath}.content`,
      sourceType,
      'columnWidths headerCols headerRows rows type'
    );
    const headerRows = readNonNegativeInt(
      state,
      content.headerRows,
      `${blockPath}.content.headerRows`,
      sourceType
    );
    const headerCols = readNonNegativeInt(
      state,
      content.headerCols,
      `${blockPath}.content.headerCols`,
      sourceType
    );

    return createImportedElement(
      sourceType,
      blockPath,
      sourceType,
      {
        columnWidths: readColumnWidths(
          state,
          content.columnWidths,
          `${blockPath}.content.columnWidths`,
          sourceType
        ),
        id,
      },
      content.rows.flatMap((rawRowInput, rowIndex) => {
        const rowPath = `${blockPath}.content.rows[${rowIndex}]`;
        if (!isRecord(rawRowInput) || !Array.isArray(rawRowInput.cells)) {
          recordDiagnostic(state, 'unsupported-node', rowPath, 'tableRow');
          return [];
        }
        return dispatchTypedNode(
          state,
          rawRowInput,
          rowPath,
          (nodes) =>
            withDepth(state, rowPath, 'tableRow', () =>
              convertInlineContent(nodes, `${rowPath}.cells`, 'tableRow')
            ),
          (rawRow) => {
            warnUnknownKeys(state, rawRow, rowPath, 'tableRow', 'cells');
            return [
              createImportedElement(
                'tableRow',
                rowPath,
                'tableRow',
                undefined,
                (rawRow.cells as unknown[]).flatMap((cell, cellIndex) =>
                  convertBlockNoteTableCell(
                    state,
                    cell,
                    `${rowPath}.cells[${cellIndex}]`,
                    rowIndex < headerRows || cellIndex < headerCols,
                    convertInlineContent
                  )
                )
              ),
            ];
          },
          { defaultType: 'tableRow', unknownType: 'tableRow' }
        );
      })
    );
  });
};
