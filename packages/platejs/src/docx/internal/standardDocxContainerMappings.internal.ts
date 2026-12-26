import { type ElementNode, isElementNode } from '../../core';
import type {
  DocxBlock,
  DocxDecodeContext,
  DocxEncodeContext,
  DocxTableCell,
  DocxTableRow,
} from './docxMappingTypes.internal';
import {
  buildDatabaseExportTable,
  isNonBlankString,
  isPositiveFiniteNumber,
  isPositiveSafeInteger,
  resolveTocExportHeadings,
  type StandardDocxMappingEntry,
} from './standardDocxMappingHelpers.internal';
import { fromDocxCellBorders, toDocxCellBorders } from './tableBorders';

const TABLE_ROW_TYPES = new Set(['table-row', 'tableRow', 'tr']);

const makeTextCell = (text: string, bold = false): DocxTableCell => ({
  children: [
    {
      children: [
        { kind: 'text', ...(bold ? { marks: { bold: true } } : {}), text },
      ],
      kind: 'paragraph',
    },
  ],
});

const decodeTable = (
  { decodeBlocks, node, registry }: DocxDecodeContext<'table'>,
  type: string
) => {
  if (node.rows.length === 0) return undefined;
  const rowType = registry.type('tableRow') ?? 'tableRow';
  const cellType = registry.type('tableCell') ?? 'tableCell';
  const columnWidths =
    node.columnWidthsPx?.length &&
    node.columnWidthsPx.every(isPositiveFiniteNumber)
      ? [...node.columnWidthsPx]
      : undefined;

  return {
    ...(columnWidths ? { columnWidths } : {}),
    ...(isPositiveFiniteNumber(node.marginLeftPx)
      ? { marginLeft: node.marginLeftPx }
      : {}),
    ...(node.rows[0]?.header === true ? { stickyHeader: true } : {}),
    children: node.rows.map((row) => ({
      children: row.cells.map((cell) => {
        const borders = fromDocxCellBorders(cell.borders);
        const verticalAlign =
          cell.verticalAlign === 'center'
            ? ('middle' as const)
            : cell.verticalAlign === 'bottom'
              ? ('bottom' as const)
              : undefined;
        return {
          ...(isNonBlankString(cell.backgroundColor)
            ? { backgroundColor: cell.backgroundColor.trim() }
            : {}),
          ...(borders ? { borders } : {}),
          ...(cell.colSpan && cell.colSpan > 1
            ? { colSpan: cell.colSpan }
            : {}),
          ...(row.header || cell.header ? { header: true } : {}),
          ...(cell.rowSpan && cell.rowSpan > 1
            ? { rowSpan: cell.rowSpan }
            : {}),
          ...(verticalAlign ? { verticalAlign } : {}),
          children: decodeBlocks(cell.children),
          type: cellType,
        };
      }),
      ...(row.cantSplit ? { keepLinesTogether: true } : {}),
      ...(isPositiveFiniteNumber(row.minHeightPx)
        ? { height: row.minHeightPx }
        : {}),
      type: rowType,
    })),
    type,
  };
};

const encodeTable = ({ encodeBlocks, node }: DocxEncodeContext) => {
  const encodedRows: Array<{
    cantSplit?: boolean;
    cells: DocxTableCell[];
    minHeightPx?: number;
  }> = [];

  for (const rowChild of node.children) {
    if (!isElementNode(rowChild) || !TABLE_ROW_TYPES.has(rowChild.type)) {
      continue;
    }
    const rowRec = rowChild as Record<string, unknown>;
    const cells: DocxTableCell[] = [];
    for (const cellChild of rowChild.children) {
      if (!isElementNode(cellChild)) continue;
      const cellRec = cellChild as Record<string, unknown>;
      const colSpan =
        isPositiveSafeInteger(cellRec.colSpan) && cellRec.colSpan > 1
          ? cellRec.colSpan
          : 1;
      const rowSpan =
        isPositiveSafeInteger(cellRec.rowSpan) && cellRec.rowSpan > 1
          ? cellRec.rowSpan
          : 1;
      const borders = toDocxCellBorders(cellRec.borders);
      const verticalAlign =
        cellRec.verticalAlign === 'middle'
          ? ('center' as const)
          : cellRec.verticalAlign === 'bottom' ||
              cellRec.verticalAlign === 'top'
            ? cellRec.verticalAlign
            : undefined;
      cells.push({
        ...(isNonBlankString(cellRec.backgroundColor)
          ? { backgroundColor: cellRec.backgroundColor }
          : {}),
        ...(borders ? { borders } : {}),
        children: encodeBlocks(cellChild.children),
        ...(colSpan > 1 ? { colSpan } : {}),
        ...(cellRec.header === true || cellChild.type === 'th'
          ? { header: true }
          : {}),
        ...(rowSpan > 1 ? { rowSpan } : {}),
        ...(verticalAlign ? { verticalAlign } : {}),
      });
    }
    encodedRows.push({
      ...(rowRec.keepLinesTogether === true || rowRec.cantSplit === true
        ? { cantSplit: true }
        : {}),
      cells,
      ...(isPositiveFiniteNumber(rowRec.height)
        ? { minHeightPx: rowRec.height }
        : {}),
    });
  }
  if (encodedRows.length === 0) return null;

  let headerCount = 0;
  if (node.stickyHeader === true) {
    while (
      headerCount < encodedRows.length &&
      encodedRows[headerCount].cells.length > 0 &&
      encodedRows[headerCount].cells.every((cell) => cell.header)
    ) {
      headerCount += 1;
    }
    while (
      headerCount > 0 &&
      encodedRows
        .slice(0, headerCount)
        .some((row, r) =>
          row.cells.some(
            (cell) =>
              r +
                (typeof cell.rowSpan === 'number' && cell.rowSpan > 1
                  ? Math.floor(cell.rowSpan)
                  : 1) >
              headerCount
          )
        )
    ) {
      headerCount -= 1;
    }
  }

  const rawSizes = Array.isArray(node.columnWidths)
    ? (node.columnWidths as unknown[])
    : Array.isArray(node.colSizes)
      ? (node.colSizes as unknown[])
      : undefined;
  return {
    ...(rawSizes &&
    rawSizes.length > 0 &&
    rawSizes.every(isPositiveFiniteNumber)
      ? { columnWidthsPx: rawSizes }
      : {}),
    kind: 'table' as const,
    ...(isPositiveFiniteNumber(node.marginLeft)
      ? { marginLeftPx: node.marginLeft }
      : {}),
    rows: encodedRows.map<DocxTableRow>((row, index) => ({
      ...row,
      ...(index < headerCount ? { header: true } : {}),
    })),
  };
};

export const getStandardContainerDocxMappings = (
  pluginName: string,
  elementType: string | null
): readonly StandardDocxMappingEntry[] | undefined => {
  const type = elementType ?? pluginName;
  switch (pluginName) {
    case 'table': {
      return [
        {
          decode: (ctx: DocxDecodeContext<'table'>) => decodeTable(ctx, type),
          encode: encodeTable,
          node: 'table',
        },
      ];
    }
    case 'toc': {
      return [
        {
          decode: ({ node }: DocxDecodeContext<'toc'>) =>
            node.captionCategory
              ? undefined
              : { children: [{ text: '' }], type },
          encode: (ctx: DocxEncodeContext): DocxBlock => {
            const headings = resolveTocExportHeadings(ctx);
            return {
              children:
                headings.length === 0
                  ? [
                      {
                        children: [
                          {
                            kind: 'text',
                            placeholder: 'toc',
                            text: 'Create a heading to display the table of contents.',
                          },
                        ],
                        kind: 'paragraph',
                      },
                    ]
                  : headings.map((heading) => ({
                      children: [
                        {
                          children: [{ kind: 'text', text: heading.title }],
                          kind: 'link',
                          url: `#${heading.key}`,
                        },
                      ],
                      indentPx: (heading.level - 1) * 24,
                      kind: 'paragraph',
                    })),
              kind: 'toc',
            };
          },
          node: 'toc',
        },
      ];
    }
    case 'callout': {
      return [
        {
          encode: ({ encodeBlocks, node, report }: DocxEncodeContext) => {
            const encodedChildren = encodeBlocks();
            const actions = Array.isArray(node.actions)
              ? (node.actions as Array<{ label?: string }>)
              : undefined;
            if (actions && actions.length > 0) {
              report({
                action: 'replaced',
                code: 'lossy-content',
                feature: 'callout.actions',
                impact: 'lossy',
                message:
                  'Word export renders workflow callout actions as plain labels and drops interactive handlers.',
              });
            }
            return {
              ...(typeof node.backgroundColor === 'string' &&
              node.backgroundColor
                ? { backgroundColor: node.backgroundColor }
                : {}),
              ...(typeof node.icon === 'string' && node.icon
                ? { icon: node.icon }
                : {}),
              ...(typeof node.variant === 'string' && node.variant
                ? { variant: node.variant }
                : {}),
              children:
                actions && actions.length > 0
                  ? [
                      ...encodedChildren,
                      {
                        children: [
                          {
                            kind: 'text',
                            text: `Actions: ${actions.map((a) => `[${a.label ?? ''}]`).join(' ')}`,
                          },
                        ],
                        kind: 'paragraph',
                      },
                    ]
                  : encodedChildren,
              kind: 'callout',
            };
          },
        },
      ];
    }
    case 'columnGroup': {
      return [
        {
          encode: ({ encodeBlocks, node }: DocxEncodeContext) => {
            const columns = node.children.filter((c): c is ElementNode =>
              isElementNode(c)
            );
            if (columns.length === 0) return null;
            const weights = columns.map((c) => {
              const w = (c as Record<string, unknown>).width;
              return isPositiveFiniteNumber(w) ? w : 1;
            });
            const totalWeight = weights.reduce((sum, w) => sum + w, 0);
            return {
              borders: 'none',
              columnWidthsPx: weights.map((w) =>
                totalWeight > 0 ? (w / totalWeight) * 624 : 624 / columns.length
              ),
              kind: 'table',
              rows: [
                {
                  cells: columns.map((column, index) => ({
                    children: encodeBlocks(column.children),
                    widthPct:
                      totalWeight > 0
                        ? (weights[index] / totalWeight) * 100
                        : 100 / columns.length,
                  })),
                },
              ],
            };
          },
        },
      ];
    }
    case 'database': {
      return [
        {
          encode: ({ node, pluginState }: DocxEncodeContext) => {
            const snapshots = pluginState.exportSnapshots as
              | Record<string, unknown>
              | undefined;
            const dbId =
              typeof node.databaseId === 'string' ? node.databaseId : '';
            const snapshot = dbId ? snapshots?.[dbId] : undefined;
            if (!snapshot) {
              const baseUrl =
                typeof pluginState.exportBaseUrl === 'string'
                  ? pluginState.exportBaseUrl
                  : '';
              return {
                children: [
                  {
                    children: [{ kind: 'text', text: 'Database' }],
                    kind: 'link',
                    url: `${baseUrl}/${encodeURIComponent(dbId)}`,
                  },
                ],
                kind: 'paragraph',
              };
            }
            const table = buildDatabaseExportTable(snapshot);
            const rows: DocxTableRow[] = [
              {
                cells: table.columns.map((column) =>
                  makeTextCell(column, true)
                ),
                header: true,
              },
              ...table.rows.map((cells) => ({
                cells: cells.map((cell) => makeTextCell(cell)),
              })),
            ];
            return [{ kind: 'table' as const, rows }];
          },
        },
      ];
    }
    default: {
      return undefined;
    }
  }
};
