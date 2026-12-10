import {
  BaseParagraphPlugin,
  type BlockInsertOptions,
  type BlockUpsertOptions,
  ContentSlice,
  DebugPlugin,
  definePlugin,
  type Descendant,
  type DocxTableCell,
  type DocxTableRow,
  type Editor,
  type EditorStateView,
  editorCommands,
  editorReads,
  type Element,
  ElementApi,
  type ElementEntry,
  type ElementOf,
  locateAt,
  type NamedRootKey,
  type Node,
  NodeApi,
  type NodeKey,
  type Path,
  PathApi,
  PLUGINS,
  type Point,
  PointApi,
  property,
  RangeApi,
  schema,
  SelectionApi,
  TextApi,
  type TextTarget,
  transferVeto,
  txLocate,
  txSelection,
} from '../../../core';
import { domCommands } from '../../../dom/plite-dom.internal';
import {
  fitSlicePlacements,
  getActiveCommandEditor,
  getActiveEditorTransaction,
  getCompiledEditorSchema,
  getEditorRuntimeOwner,
  notePasteLoss,
  readAuthoredView,
  readNamedRootChildren,
  resolveLocationRoot,
  splitTopLevelEndMatter,
  withEditorUpdateRootScope,
} from '../../../facade';
import { getOptionalAuthoredRead } from '../../../internal/authored/optionalAuthored.internal';
import { applyBlockInsertion } from '../../../internal/plugin/blockInsertion';
import { partitionEndMatter } from '../../../internal/plugin/endMatterPartition';
import { withPreservedMarkdownProperties } from '../../../internal/plugin/markdownPreservedProperties';
import { getPlateStateViewEditor } from '../../../internal/plugin/stateViewEditor.internal';
import { readVSCodeLanguage } from '../../../internal/utils/vscodeClipboard';
import { isPlainTextPasteTarget } from '../../../lib/plugins/dom/isPlainTextPasteTarget.internal';
import {
  collectLiveTables,
  getNodeAtPath,
  type LiveTableEntry,
  projectTableSelectionSlice,
  restoreLiveNestedTableWidths,
  restoreShownTableColumnWidths,
  toPublicTableSelection,
} from './internal/authoredProjection';
import {
  canMutateTableStructure,
  isAuthoredPreviewView,
  isAuthoredProposeActive,
  planTableColumnMove,
  planTableColumnSort,
  planTableRowMove,
  resolveDirectTableTarget,
  type TableReadState,
  type TableSchemaTypes,
} from './internal/axisMove';
import {
  createDetachedTableContext,
  createTableContext,
  type TableContext,
} from './internal/context';
import { fromDocxCellBorders, toDocxCellBorders } from './internal/docxBorders';
import {
  compileDetachedTableGrid,
  compileTableGrid,
  getTableColumnCount,
  getTableColumnSizes,
  getTableSpanIndex,
  isTableColumnSizes,
  type TableGridAnchor,
} from './internal/grid';
import {
  resolveDomTable,
  resolveMeasuredTableColumnWidths,
} from './internal/measureTableColumnWidths';
import {
  applyTableMutationPlan,
  applyTableOperations,
  planTableMutation,
  type TableIntent,
  type TableMutationTransaction,
  type TableOperation,
} from './internal/mutation';
import {
  getTablePasteElement,
  planPreparedTablePaste,
  prepareTablePaste,
  type TablePasteDiagnostic,
} from './internal/paste';
import {
  createTableCellSelection,
  getTableSelectionNeighbor,
  isRectangularTableSelection,
  readTableSelection,
  selectTableBounds,
  type TableSelectionView,
} from './internal/selection';
import {
  getColSpan,
  getImportedTableCellColSpan,
  getRowSpan,
  getTableCellHtmlMappingProps,
  getTableCellHtmlProps,
  MAX_IMPORTED_TABLE_COLUMNS,
  parseHtmlColSpan,
  parseHtmlRowSpan,
  parseTableCellHtml,
  resetImportedTableCellSpans,
} from './internal/tableCellHtml';
import {
  extractTableTextGrid,
  parseImplicitTabSeparatedTable,
  parseTabSeparated,
  serializeCsv,
  serializeMarkdownTable,
  serializePlainTable,
  serializeTabSeparated,
} from './internal/tabularText';
import {
  computeEqualColumnWidths,
  computeSubdividedColumnWidths,
  createTableResize,
  getColumnWidthsWrite,
  getFallbackColumnWidth,
  getResolvedColumnWidths,
  getShownColumnSizes,
  isPositiveFiniteNumber,
} from './internal/widths';
import type {
  BorderDirection,
  TableAxisDuplicateOptions,
  TableAxisInsertOptions,
  TableAxisMoveOptions,
  TableBorderStates,
  TableBorderStyle,
  TableBorderTarget,
  TableCellBackgroundOptions,
  TableCellBorder,
  TableCellBorders,
  TableCellInfo,
  TableCellReadOptions,
  TableCellVerticalAlign,
  TableCellVerticalAlignOptions,
  TableCreateOptions,
  TableDensity,
  TableDistributeColumnsOptions,
  TableHeaderOptions,
  TableLayout,
  TableNodeTarget,
  TableResizeOptions,
  TableResizeTarget,
  TableSelectOptions,
  TableSerializeOptions,
  TableSetBordersOptions,
  TableSortColumnOptions,
  TableSortColumnTargetOptions,
  TableSplitOptions,
  TableStyleOptions,
  TableTargetOptions,
  TableToggleBordersOptions,
  TableToggleHeaderOptions,
} from './types';

export type TablePluginState = {
  /** Allow merge and split edits that change cell spans. */
  allowCellSpanEditing: boolean;
  /** Width used to resolve missing column sizes. */
  defaultTableWidth: number | null;
  /** Allow a structural table paste to add rows and columns. */
  expandOnPaste: boolean;
  /** Minimum column width. */
  minColumnWidth: number;
};

type CreateCellOptions = {
  children?: TableCellElement['children'];
  header?: boolean;
  row?: TableRowElement;
};

type CreateRowOptions = CreateCellOptions & { columns?: number };
type CreateTableOptions = CreateRowOptions & { rows?: number };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isPositiveSafeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

const TABLE_CELL_BORDER_KEYS = new Set(['color', 'style', 'width']);

const isTableCellBorder = (value: unknown): value is TableCellBorder =>
  isRecord(value) &&
  Object.keys(value).every((key) => TABLE_CELL_BORDER_KEYS.has(key)) &&
  (!('color' in value) || typeof value.color === 'string') &&
  (!('width' in value) ||
    (typeof value.width === 'number' &&
      Number.isFinite(value.width) &&
      value.width >= 0)) &&
  (!('style' in value) || typeof value.style === 'string');

const tableCellBordersProperty = property.json({
  validate: (value): value is TableCellBorders =>
    isRecord(value) &&
    (!('bottom' in value) || isTableCellBorder(value.bottom)) &&
    (!('left' in value) || isTableCellBorder(value.left)) &&
    (!('right' in value) || isTableCellBorder(value.right)) &&
    (!('top' in value) || isTableCellBorder(value.top)),
  validationVersion: 1,
});

const HTML_PX_NUMBER_PATTERN = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:px)?$/i;

const parseHtmlCssNumber = (value: string | null | undefined) => {
  if (!value) return undefined;
  const normalized = value.trim();

  if (!HTML_PX_NUMBER_PATTERN.test(normalized)) return undefined;

  const parsed = Number.parseFloat(normalized);

  return Number.isFinite(parsed) ? parsed : undefined;
};

const parsePositiveHtmlCssNumber = (value: string | null | undefined) => {
  const parsed = parseHtmlCssNumber(value);

  return parsed !== undefined && parsed > 0 ? parsed : undefined;
};

const TABLE_CELL_VERTICAL_ALIGNS = ['top', 'middle', 'bottom'] as const;
const TABLE_BORDER_STYLES = ['grid', 'horizontal', 'none'] as const;
const TABLE_DENSITIES = ['comfortable', 'compact'] as const;
const TABLE_LAYOUTS = ['default', 'wide', 'full'] as const;

const isTableCellVerticalAlign = (
  value: unknown
): value is TableCellVerticalAlign =>
  value === 'top' || value === 'middle' || value === 'bottom';

const isTableBorderStyle = (value: unknown): value is TableBorderStyle =>
  value === 'grid' || value === 'horizontal' || value === 'none';

const isTableDensity = (value: unknown): value is TableDensity =>
  value === 'comfortable' || value === 'compact';

const isTableLayout = (value: unknown): value is TableLayout =>
  value === 'default' || value === 'wide' || value === 'full';

const defaultBorderWidthForStyle = (
  borderStyle: TableBorderStyle | undefined,
  direction: BorderDirection
): number => {
  if (borderStyle === 'none') return 0;
  if (borderStyle === 'horizontal') {
    return direction === 'top' || direction === 'bottom' ? 1 : 0;
  }

  return 1;
};

const MAX_MERGED_EMPTY_CELLS = 100_000;

export const BaseTableCellPlugin = definePlugin(PLUGINS.tableCell, {
  dependencies: [BaseParagraphPlugin],
  schema: ({ plugins }) => ({
    element: {
      content: plugins.blockContent({
        default: BaseParagraphPlugin,
        min: 1,
      }),
      properties: {
        backgroundColor: property.string(),
        borders: tableCellBordersProperty,
        colSpan: property.number({
          validate: isPositiveSafeInteger,
          validationVersion: 1,
        }),
        header: property.boolean({ default: false, omitDefault: true }),
        rowSpan: property.number({
          validate: isPositiveSafeInteger,
          validationVersion: 1,
        }),
        verticalAlign: property.enum(TABLE_CELL_VERTICAL_ALIGNS, {
          default: 'top',
          omitDefault: true,
        }),
      },
      blockContent: false,
      structure: {
        columnSpan: 'colSpan',
        kind: 'grid',
        role: 'cell',
        rowSpan: 'rowSpan',
      },
    },
  }),
  formats: ({ defineFormats }) =>
    defineFormats({
      html: {
        decode: ({ element }) => ({
          ...parseTableCellHtml(element),
          ...(element.tagName === 'TH' ? { header: true } : {}),
        }),
        encode: ({ content, node, preserve }) => {
          // An absent span attribute means a span of 1 in HTML.
          preserve(
            'backgroundColor',
            'borders',
            'colSpan',
            'header',
            'rowSpan',
            'verticalAlign'
          );

          return {
            ...getTableCellHtmlMappingProps(node),
            children: content,
            tag: node.header ? 'th' : 'td',
          };
        },
        match: [{ tag: 'td' }, { tag: 'th' }],
      },
      markdown: {
        encode: ({ encodeLine, node, path, preserve }) => {
          // The table writes a merged cell in its first slot, so an unclaimed
          // span is reported as the only loss.
          if (getColSpan(node) === 1) preserve('colSpan');
          if (getRowSpan(node) === 1) preserve('rowSpan');
          // Markdown makes exactly the first row the header row.
          if ((path.at(-2) === 0) === (node.header === true)) {
            preserve('header');
          }

          return { children: encodeLine(node.children), type: 'tableCell' };
        },
      },
    }),
  render: { attributes: ({ element }) => getTableCellHtmlProps(element) },
  rules: { merge: { removeEmpty: false } },
});

export const BaseTableRowPlugin = definePlugin(PLUGINS.tableRow, {
  dependencies: [BaseTableCellPlugin],
  schema: {
    element: {
      content: schema.content.element(BaseTableCellPlugin, {
        // A row fully covered by row spans has no physical cell children.
        min: 0,
      }),
      properties: {
        height: property.number({
          validate: isPositiveFiniteNumber,
          validationVersion: 1,
        }),
      },
      blockContent: false,
      structure: { kind: 'grid', role: 'row' },
    },
  },
  formats: ({ defineFormats }) =>
    defineFormats({
      html: {
        decode: ({ element }) => {
          const height = parsePositiveHtmlCssNumber(
            element.style.height || element.getAttribute('height')
          );

          return height === undefined ? {} : { height };
        },
        encode: ({ content, node, preserve }) => {
          preserve('height');

          return {
            children: content,
            style: {
              height:
                node.height === undefined ? undefined : `${node.height}px`,
            },
            tag: 'tr',
          };
        },
        match: [{ tag: 'tr' }],
      },
      markdown: {
        encode: ({ encode, node, refuse }) => {
          const children = encode(node.children);

          if (!children.every((child) => child.type === 'tableCell')) {
            throw new Error(
              'Markdown table rows can only contain table cells.'
            );
          }
          // A refused cell would shift the columns after it.
          if (children.length !== node.children.length) {
            return refuse(
              'Markdown table row contains a cell it cannot represent.'
            );
          }

          return { children, type: 'tableRow' };
        },
      },
    }),
}).extend({
  // A grid's width and spans are not schema, so these limits stay here.
  contributions: [
    // Cells never transfer.
    transferVeto.of(({ payload }, view) => {
      const cellType = (view as Editor).plugin(BaseTableCellPlugin).schema.type;

      return (
        payload.kind === 'nodes' &&
        payload.nodes.some((node) => ElementApi.isElementType(node, cellType))
      );
    }),
    // Rows land only beside the rows of their own table in one document.
    transferVeto.of(({ payload, relation, target: [node, path] }, view) => {
      const rowType = (view as Editor).plugin(BaseTableRowPlugin).schema.type;
      const isRow = (n: Node): boolean =>
        ElementApi.isElement(n) && n.type === rowType;

      if (payload.kind !== 'nodes' || !payload.nodes.some(isRow)) {
        return false;
      }
      if (relation !== 'document' || !isRow(node)) return true;

      const tableKey = view.key(PathApi.parent(path));

      return !payload.nodes.every(
        (row, index) => isRow(row) && payload.parentKeys[index] === tableKey
      );
    }),
    // A row edge never splits a row span, and a move never takes a row out
    // of one.
    transferVeto.of(
      ({ edge, from, intent, payload, target: [node, path] }, view) => {
        const rowType = (view as Editor).plugin(BaseTableRowPlugin).schema.type;
        const isRow = (n: Node): boolean =>
          ElementApi.isElement(n) && n.type === rowType;

        if (
          payload.kind !== 'nodes' ||
          !payload.nodes.some(isRow) ||
          !isRow(node)
        ) {
          return false;
        }

        const table = view.read.nodes.get(PathApi.parent(path))?.[0];
        const gap = (path.at(-1) as number) + (edge === 'after' ? 1 : 0);

        if (
          table &&
          getTableSpanIndex(table as TableElement).spannedGaps.has(gap)
        ) {
          return true;
        }
        if (intent !== 'move') return false;

        return payload.nodes.some((row, index) => {
          const parentKey = payload.parentKeys[index];
          const source = parentKey && from.read.nodes.get(parentKey)?.[0];

          if (!source || !ElementApi.isElement(source)) return false;
          const spanIndex = getTableSpanIndex(source);
          const rowIdx = spanIndex.rowIndex.get(row);

          return rowIdx !== undefined && spanIndex.spannedRows.has(rowIdx);
        });
      }
    ),
  ],
});

const initialState: TablePluginState = {
  allowCellSpanEditing: true,
  defaultTableWidth: null,
  expandOnPaste: true,
  minColumnWidth: 48,
};

const MAX_IMPORTED_TABLE_CONSTRAINT_WORK = 10_000;
const TABLE_WIDTH_CONSTRAINT_EPSILON = 0.001;

const CLEAN_TABLE_BY_ROW = new WeakMap<Element, Element>();
const PROVEN_CLEAN_TABLES = new WeakSet<Element>();

const isSpanFreeCleanNode = (node: unknown): boolean => {
  if (!ElementApi.isElement(node)) return true;
  if ('authored' in node) return false;
  const cell = node as TableCellElement;

  if (
    (cell.colSpan !== undefined && cell.colSpan !== 1) ||
    (cell.rowSpan !== undefined && cell.rowSpan !== 1)
  ) {
    return false;
  }

  for (const child of node.children) {
    if (ElementApi.isElement(child) && !isSpanFreeCleanNode(child)) {
      return false;
    }
  }

  return true;
};

const isSpanFreeCleanPlanOperations = (
  operations: readonly TableOperation[]
): boolean => {
  for (const op of operations) {
    if (op.kind === 'insert-node') {
      if (!isSpanFreeCleanNode(op.node)) return false;
    } else if (op.kind === 'set-node') {
      const props = op.properties as Record<string, unknown>;

      if (
        'authored' in props ||
        (props.colSpan !== undefined && props.colSpan !== 1) ||
        (props.rowSpan !== undefined && props.rowSpan !== 1)
      ) {
        return false;
      }
    } else if (op.kind !== 'remove-node') {
      return false;
    }
  }

  return true;
};

const getPreviousCleanTable = (table: Element): Element | undefined => {
  const r0 = table.children[0];
  const r1 = table.children[1];

  return (
    (ElementApi.isElement(r0) ? CLEAN_TABLE_BY_ROW.get(r0) : undefined) ??
    (ElementApi.isElement(r1) ? CLEAN_TABLE_BY_ROW.get(r1) : undefined)
  );
};

const recordCleanRectangularTable = (table: Element) => {
  const r0 = table.children[0];
  const r1 = table.children[1];

  if (!ElementApi.isElement(r0) || !ElementApi.isElement(r1)) return;
  CLEAN_TABLE_BY_ROW.set(r0, table);
  CLEAN_TABLE_BY_ROW.set(r1, table);
};

const matchesCleanRectangularTable = (
  previous: Element,
  current: Element,
  isContent: (node: Node) => boolean
): boolean => {
  if (previous === current) return true;
  if ('authored' in current) return false;

  const prevRows = previous.children;
  const nextRows = current.children;

  if (prevRows.length !== nextRows.length) return false;

  let changedRowIndex = -1;

  for (let r = 0; r < nextRows.length; r += 1) {
    if (prevRows[r] !== nextRows[r]) {
      if (changedRowIndex !== -1) return false;
      changedRowIndex = r;
    }
  }

  if (changedRowIndex === -1) return true;

  const prevRow = prevRows[changedRowIndex];
  const nextRow = nextRows[changedRowIndex];

  if (
    !ElementApi.isElement(prevRow) ||
    !ElementApi.isElement(nextRow) ||
    'authored' in nextRow ||
    !isContent(nextRow) ||
    prevRow.children.length !== nextRow.children.length
  ) {
    return false;
  }

  const prevCells = prevRow.children as readonly TableCellElement[];
  const nextCells = nextRow.children as readonly TableCellElement[];

  for (let c = 0; c < nextCells.length; c += 1) {
    const prevCell = prevCells[c];
    const nextCell = nextCells[c];

    if (prevCell === nextCell) continue;
    if (
      !ElementApi.isElement(nextCell) ||
      'authored' in nextCell ||
      !isContent(nextCell) ||
      nextCell.type !== prevCell.type ||
      (nextCell.colSpan !== undefined && nextCell.colSpan !== 1) ||
      (nextCell.rowSpan !== undefined && nextCell.rowSpan !== 1)
    ) {
      return false;
    }
  }

  return true;
};

const hasAuthoredTableStructure = (table: Element): boolean => {
  if ('authored' in table) return true;

  for (const row of table.children) {
    if (!ElementApi.isElement(row)) continue;
    if ('authored' in row) return true;
    for (const cell of row.children) {
      if (ElementApi.isElement(cell) && 'authored' in cell) return true;
    }
  }

  return false;
};

const isCleanRectangularTable = (
  table: Element,
  isContent: (node: Node) => boolean
): boolean => {
  const rows = table.children;

  if (rows.length === 0) return true;

  let expectedCols = -1;

  for (const row of rows) {
    if (!ElementApi.isElement(row) || !isContent(row)) return false;

    const cells = row.children;

    if (expectedCols === -1) {
      expectedCols = cells.length;
    } else if (cells.length !== expectedCols) {
      return false;
    }

    for (const cell of cells as readonly TableCellElement[]) {
      if (!ElementApi.isElement(cell) || !isContent(cell)) return false;
      if (cell.colSpan !== undefined && cell.colSpan !== 1) return false;
      if (cell.rowSpan !== undefined && cell.rowSpan !== 1) return false;
    }
  }

  return true;
};

/**
 * The table without the rows and cells a pending suggestion deletes, or the
 * table itself when it has none.
 */
const contentTable = (
  table: Element,
  isContent: (node: Node) => boolean
): Element => {
  let changed = false;
  const rows: Descendant[] = [];

  for (const row of table.children) {
    if (!isContent(row)) {
      changed = true;
    } else if (ElementApi.isElement(row)) {
      const cells = row.children.filter(isContent);
      const struck = cells.length < row.children.length;

      changed ||= struck;
      rows.push(struck ? { ...row, children: cells } : row);
    } else {
      rows.push(row);
    }
  }

  return changed ? { ...table, children: rows } : table;
};

const isTableCell = (editor: Editor, node: Node): node is TableCellElement =>
  ElementApi.isElement(node) &&
  node.type === editor.plugin(BaseTableCellPlugin).schema.type;

const isHeaderTableRow = (row: TableRowElement) =>
  row.children.length > 0 &&
  (row.children as readonly TableCellElement[]).every(
    (cell) => ElementApi.isElement(cell) && cell.header === true
  );

const resolveSplitSubdivision = (
  options: TableSplitOptions
): Readonly<{ columns: number; rows: number }> | null => {
  if (options.rows === undefined && options.columns === undefined) return null;

  const rows = options.rows ?? 1;
  const columns = options.columns ?? 1;

  if (
    !Number.isSafeInteger(rows) ||
    rows <= 0 ||
    !Number.isSafeInteger(columns) ||
    columns <= 0
  ) {
    throw new TypeError(
      'Table cell split requires positive safe integer rows and columns.'
    );
  }

  return { columns, rows };
};

const createTableCell = (
  editor: Editor,
  { children, header, row }: CreateCellOptions = {}
): TableCellElement => {
  const isHeader =
    header ??
    (row
      ? (row as Element).children.every(
          (cell) => ElementApi.isElement(cell) && cell.header === true
        )
      : false);

  return {
    children: children ?? [
      {
        children: [{ text: '' }],
        type: editor.plugin(BaseParagraphPlugin).schema.type,
      },
    ],
    ...(isHeader ? { header: true } : {}),
    type: editor.plugin(BaseTableCellPlugin).schema.type,
  };
};

const createTableRow = (
  editor: Editor,
  { columns = 1, ...cellOptions }: CreateRowOptions = {}
): TableRowElement => ({
  children: Array.from({ length: columns }, () =>
    createTableCell(editor, cellOptions)
  ),
  type: editor.plugin(BaseTableRowPlugin).schema.type,
});

const createTable = (
  editor: Editor,
  tableType: string,
  { columns = 2, header, rows = 2, ...cellOptions }: CreateTableOptions = {}
): Element => ({
  children: Array.from({ length: rows }, (_, index) =>
    createTableRow(editor, {
      columns,
      ...cellOptions,
      header: header && index === 0,
    })
  ),
  type: tableType,
});

const hasDefaultCellContent = (editor: Editor, cell: TableCellElement) => {
  if (cell.children.length !== 1) return false;
  const paragraph = cell.children[0];

  if (
    !ElementApi.isElement(paragraph) ||
    paragraph.type !== editor.plugin(BaseParagraphPlugin).schema.type ||
    paragraph.children.length !== 1 ||
    Object.keys(paragraph).some(
      (key) => key !== 'children' && key !== 'id' && key !== 'type'
    )
  ) {
    return false;
  }
  const text = paragraph.children[0];

  return (
    TextApi.isText(text) &&
    text.text === '' &&
    Object.keys(text).every((key) => key === 'text')
  );
};

/** Enables support for tables. */
const BaseTableSchemaPlugin = definePlugin(PLUGINS.table, {
  dependencies: [BaseTableRowPlugin],
  initialState,
  schema: {
    element: {
      content: schema.content.element(BaseTableRowPlugin, { min: 1 }),
      properties: {
        borderStyle: property.enum(TABLE_BORDER_STYLES, {
          default: 'grid',
          omitDefault: true,
        }),
        columnWidths: property.json({
          validate: isTableColumnSizes,
          validationVersion: 1,
        }),
        density: property.enum(TABLE_DENSITIES, {
          default: 'comfortable',
          omitDefault: true,
        }),
        layout: property.enum(TABLE_LAYOUTS, {
          default: 'default',
          omitDefault: true,
        }),
        marginLeft: property.number(),
        stickyColumn: property.boolean({ default: false, omitDefault: true }),
        stickyHeader: property.boolean({ default: false, omitDefault: true }),
        striped: property.boolean({ default: false, omitDefault: true }),
      },
      structure: { columnSizes: 'columnWidths', kind: 'grid', role: 'grid' },
    },
  },
  formats: ({ defineFormats, schema: { type } }) =>
    defineFormats({
      docx: {
        decode: ({ decodeBlocks, node, registry }) => {
          const rowType = registry.type(BaseTableRowPlugin);
          const cellType = registry.type(BaseTableCellPlugin);

          if (!rowType || !cellType || node.rows.length === 0) return undefined;

          const columnWidths =
            node.columnWidthsPx &&
            node.columnWidthsPx.length > 0 &&
            node.columnWidthsPx.every(
              (width) => Number.isFinite(width) && width > 0
            )
              ? [...node.columnWidthsPx]
              : undefined;
          const marginLeft =
            typeof node.marginLeftPx === 'number' &&
            Number.isFinite(node.marginLeftPx) &&
            node.marginLeftPx > 0
              ? node.marginLeftPx
              : undefined;

          const stickyHeader = node.rows[0]?.header === true;

          return {
            ...(columnWidths ? { columnWidths } : {}),
            ...(marginLeft === undefined ? {} : { marginLeft }),
            ...(stickyHeader ? { stickyHeader: true } : {}),
            children: node.rows.map((row) => {
              const height =
                typeof row.minHeightPx === 'number' &&
                Number.isFinite(row.minHeightPx) &&
                row.minHeightPx > 0
                  ? row.minHeightPx
                  : undefined;

              return {
                children: row.cells.map((cell) => {
                  const borders = fromDocxCellBorders(cell.borders);
                  const backgroundColor =
                    typeof cell.backgroundColor === 'string' &&
                    cell.backgroundColor.trim()
                      ? cell.backgroundColor.trim()
                      : undefined;
                  const verticalAlign =
                    cell.verticalAlign === 'center'
                      ? ('middle' as const)
                      : cell.verticalAlign === 'bottom'
                        ? ('bottom' as const)
                        : undefined;

                  return {
                    ...(backgroundColor ? { backgroundColor } : {}),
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
                ...(height === undefined ? {} : { height }),
                type: rowType,
              };
            }),
            type,
          };
        },
        encode: ({ encodeBlocks, node, schema: formatSchema }) => {
          const encodedRows: Array<{
            cells: DocxTableCell[];
            minHeightPx?: number;
          }> = [];

          for (const rowChild of node.children) {
            if (!ElementApi.isElement(rowChild)) continue;
            const rowStructure = formatSchema.element(rowChild.type)?.structure;

            if (rowStructure?.kind !== 'grid' || rowStructure.role !== 'row') {
              continue;
            }

            const cells: DocxTableCell[] = [];

            for (const cellChild of rowChild.children) {
              if (!ElementApi.isElement(cellChild)) continue;
              const cellStructure = formatSchema.element(
                cellChild.type
              )?.structure;

              if (
                cellStructure?.kind !== 'grid' ||
                cellStructure.role !== 'cell'
              ) {
                continue;
              }
              const colSpan =
                typeof cellChild.colSpan === 'number'
                  ? getColSpan({ colSpan: cellChild.colSpan })
                  : 1;
              const rowSpan =
                typeof cellChild.rowSpan === 'number'
                  ? getRowSpan({ rowSpan: cellChild.rowSpan })
                  : 1;
              const borders = toDocxCellBorders(cellChild.borders);

              const docxVerticalAlign =
                cellChild.verticalAlign === 'middle'
                  ? ('center' as const)
                  : cellChild.verticalAlign === 'bottom' ||
                      cellChild.verticalAlign === 'top'
                    ? cellChild.verticalAlign
                    : undefined;

              cells.push({
                ...(typeof cellChild.backgroundColor === 'string' &&
                cellChild.backgroundColor.trim()
                  ? { backgroundColor: cellChild.backgroundColor }
                  : {}),
                ...(borders ? { borders } : {}),
                children: encodeBlocks(cellChild.children),
                ...(colSpan > 1 ? { colSpan } : {}),
                ...(cellChild.header === true ? { header: true } : {}),
                ...(rowSpan > 1 ? { rowSpan } : {}),
                ...(docxVerticalAlign
                  ? { verticalAlign: docxVerticalAlign }
                  : {}),
              });
            }

            const minHeightPx =
              typeof rowChild.height === 'number' &&
              Number.isFinite(rowChild.height) &&
              rowChild.height > 0
                ? rowChild.height
                : undefined;

            encodedRows.push({
              cells,
              ...(minHeightPx === undefined ? {} : { minHeightPx }),
            });
          }

          if (encodedRows.length === 0) return null;

          // Word repeats only contiguous leading w:tblHeader rows, and cannot
          // end a header group mid-vMerge across a rowSpan boundary.
          let leadingRepeatHeaderCount = 0;

          if (node.stickyHeader === true) {
            while (
              leadingRepeatHeaderCount < encodedRows.length &&
              encodedRows[leadingRepeatHeaderCount].cells.length > 0 &&
              encodedRows[leadingRepeatHeaderCount].cells.every(
                (cell) => cell.header
              )
            ) {
              leadingRepeatHeaderCount += 1;
            }

            while (leadingRepeatHeaderCount > 0) {
              let crossesBoundary = false;

              for (
                let rowIndex = 0;
                rowIndex < leadingRepeatHeaderCount;
                rowIndex += 1
              ) {
                for (const cell of encodedRows[rowIndex].cells) {
                  const rowSpan =
                    typeof cell.rowSpan === 'number' && cell.rowSpan > 1
                      ? Math.floor(cell.rowSpan)
                      : 1;

                  if (rowIndex + rowSpan > leadingRepeatHeaderCount) {
                    crossesBoundary = true;
                    break;
                  }
                }
                if (crossesBoundary) break;
              }

              if (!crossesBoundary) break;
              leadingRepeatHeaderCount -= 1;
            }
          }

          const rows: DocxTableRow[] = encodedRows.map((row, rowIndex) => ({
            cells: row.cells,
            ...(rowIndex < leadingRepeatHeaderCount ? { header: true } : {}),
            ...(row.minHeightPx === undefined
              ? {}
              : { minHeightPx: row.minHeightPx }),
          }));

          const sizes = getTableColumnSizes(node);
          const columnWidthsPx =
            sizes &&
            sizes.length > 0 &&
            sizes.every((size) => size !== null && size > 0)
              ? sizes.map((size) => size as number)
              : undefined;
          const marginLeftPx =
            typeof node.marginLeft === 'number' &&
            Number.isFinite(node.marginLeft) &&
            node.marginLeft > 0
              ? node.marginLeft
              : undefined;

          return {
            ...(columnWidthsPx ? { columnWidthsPx } : {}),
            kind: 'table',
            ...(marginLeftPx === undefined ? {} : { marginLeftPx }),
            rows,
          };
        },
        node: 'table',
      },
      plainText: {
        encode: ({ node }) =>
          serializePlainTable(
            node.children.map((row) =>
              ElementApi.isElement(row)
                ? row.children
                    .filter((cell) => ElementApi.isElement(cell))
                    .map((cell) => NodeApi.string(cell))
                : []
            )
          ),
      },
      html: {
        decode: ({ element, preserve }) => {
          resetImportedTableCellSpans(element as HTMLTableElement);

          const colgroupColumns = Array.from(
            element.querySelectorAll(':scope > colgroup > col')
          );
          const colgroupWidths: Array<number | undefined> = [];
          let colgroupWidthInferenceTruncated = false;

          for (const column of colgroupColumns) {
            if (colgroupWidths.length >= MAX_IMPORTED_TABLE_COLUMNS) {
              colgroupWidthInferenceTruncated = true;
              break;
            }

            const importedSpan =
              parseHtmlColSpan(column.getAttribute('span')) ?? 1;
            const span = Math.min(
              importedSpan,
              MAX_IMPORTED_TABLE_COLUMNS - colgroupWidths.length
            );
            const width = parsePositiveHtmlCssNumber(
              (column as HTMLElement).style.width ||
                column.getAttribute('width')
            );

            if (span < importedSpan) colgroupWidthInferenceTruncated = true;
            for (let index = 0; index < span; index++) {
              colgroupWidths.push(width);
            }
          }
          const rows = Array.from(
            element.querySelectorAll(
              ':scope > thead > tr, :scope > tbody > tr, :scope > tfoot > tr, :scope > tr'
            )
          );
          const cellWidths: Array<number | undefined> = [...colgroupWidths];
          const exactCellWidths = colgroupWidths.map(
            (width) => width !== undefined
          );
          const spanWidthConstraints: Array<{
            indices: number[];
            total: number;
          }> = [];
          const occupiedRows: number[] = [];
          let currentRowGroup: HTMLElement | null = null;
          let columnCount = 0;
          let inferenceWork = 0;
          let widthInferenceTruncated = colgroupWidthInferenceTruncated;

          rows.forEach((row, rowIndex) => {
            if (row.parentElement !== currentRowGroup) {
              currentRowGroup = row.parentElement;
              occupiedRows.length = 0;
            } else if (rowIndex > 0) {
              occupiedRows.forEach((remaining, index) => {
                occupiedRows[index] = Math.max(0, remaining - 1);
              });
            }

            let column = 0;

            Array.from(
              row.querySelectorAll(':scope > td, :scope > th')
            ).forEach((cell) => {
              if (widthInferenceTruncated) return;

              const width = parsePositiveHtmlCssNumber(
                (cell as HTMLElement).style.width || cell.getAttribute('width')
              );
              const importedColumnSpan = getImportedTableCellColSpan(
                cell as HTMLElement
              );
              while (column < MAX_IMPORTED_TABLE_COLUMNS) {
                const candidateSpan = Math.min(
                  importedColumnSpan,
                  MAX_IMPORTED_TABLE_COLUMNS - column
                );
                let blocked = false;

                for (let offset = 0; offset < candidateSpan; offset++) {
                  inferenceWork += 1;
                  if (inferenceWork > MAX_IMPORTED_TABLE_CONSTRAINT_WORK) {
                    widthInferenceTruncated = true;
                    return;
                  }
                  if ((occupiedRows[column + offset] ?? 0) > 0) {
                    blocked = true;
                    break;
                  }
                }

                if (!blocked) break;
                column += 1;
              }
              if (column >= MAX_IMPORTED_TABLE_COLUMNS) {
                widthInferenceTruncated = true;
                return;
              }
              const columnSpan = Math.min(
                importedColumnSpan,
                MAX_IMPORTED_TABLE_COLUMNS - column
              );

              if (columnSpan < importedColumnSpan) {
                widthInferenceTruncated = true;
              }
              const rowSpanValue = parseHtmlRowSpan(cell as HTMLElement) ?? 1;
              const spanIndices = Array.from(
                { length: columnSpan },
                (_, offset) => column + offset
              );

              for (const index of spanIndices) {
                if (rowSpanValue > 1) {
                  occupiedRows[index] = Math.max(
                    occupiedRows[index] ?? 0,
                    rowSpanValue
                  );
                }
              }

              if (columnSpan === 1 && width !== undefined) {
                const index = spanIndices[0];

                if (
                  index !== undefined &&
                  colgroupWidths[index] === undefined
                ) {
                  cellWidths[index] = width;
                  exactCellWidths[index] = true;
                }
              } else if (width !== undefined) {
                inferenceWork += spanIndices.length;

                if (inferenceWork > MAX_IMPORTED_TABLE_CONSTRAINT_WORK) {
                  widthInferenceTruncated = true;
                } else {
                  spanWidthConstraints.push({
                    indices: spanIndices,
                    total: width,
                  });
                }
              }

              column += columnSpan;
              columnCount = Math.max(columnCount, column);
            });
          });

          const constraints = widthInferenceTruncated
            ? []
            : [...spanWidthConstraints].sort(
                (left, right) =>
                  (left.indices[0] ?? 0) - (right.indices[0] ?? 0) ||
                  (left.indices.at(-1) ?? 0) - (right.indices.at(-1) ?? 0) ||
                  left.total - right.total
              );
          const maxPasses = Math.min(
            MAX_IMPORTED_TABLE_COLUMNS + 1,
            Math.max(64, columnCount + 1, constraints.length + 1)
          );
          const resolvedCellWidths = [...exactCellWidths];

          for (let pass = 0; pass < columnCount; pass++) {
            let resolved = false;

            for (const constraint of constraints) {
              const unresolvedIndices = constraint.indices.filter(
                (columnIndex) => !resolvedCellWidths[columnIndex]
              );

              if (unresolvedIndices.length !== 1) continue;

              const targetIndex = unresolvedIndices[0];
              const knownWidth = constraint.indices.reduce(
                (total, columnIndex) =>
                  columnIndex === targetIndex
                    ? total
                    : total + (cellWidths[columnIndex] ?? 0),
                0
              );
              const inferredWidth = constraint.total - knownWidth;

              if (inferredWidth <= 0) continue;
              cellWidths[targetIndex] = inferredWidth;
              resolvedCellWidths[targetIndex] = true;
              resolved = true;
            }

            if (!resolved) break;
          }

          const constraintsSatisfied = () =>
            constraints.every((constraint) => {
              const width = constraint.indices.reduce(
                (total, columnIndex) => total + (cellWidths[columnIndex] ?? 0),
                0
              );

              return (
                Math.abs(width - constraint.total) <
                TABLE_WIDTH_CONSTRAINT_EPSILON * constraint.indices.length
              );
            });
          let constraintsConverged =
            constraints.length === 0 || constraintsSatisfied();

          for (
            let pass = 0;
            !constraintsConverged && pass < maxPasses;
            pass++
          ) {
            let largestAdjustment = 0;

            for (const constraint of constraints) {
              const adjustableIndices = constraint.indices.filter(
                (columnIndex) => !exactCellWidths[columnIndex]
              );

              if (adjustableIndices.length === 0) continue;

              const currentWidth = constraint.indices.reduce(
                (total, columnIndex) => total + (cellWidths[columnIndex] ?? 0),
                0
              );
              const adjustment =
                (constraint.total - currentWidth) / adjustableIndices.length;

              largestAdjustment = Math.max(
                largestAdjustment,
                Math.abs(adjustment)
              );
              adjustableIndices.forEach((columnIndex) => {
                cellWidths[columnIndex] =
                  (cellWidths[columnIndex] ?? 0) + adjustment;
              });
            }

            if (largestAdjustment < TABLE_WIDTH_CONSTRAINT_EPSILON) {
              constraintsConverged = constraintsSatisfied();
              break;
            }
          }

          if (!constraintsConverged) widthInferenceTruncated = true;
          if (
            cellWidths.some(
              (width, index) =>
                !exactCellWidths[index] &&
                width !== undefined &&
                (!Number.isFinite(width) || width <= 0)
            )
          ) {
            widthInferenceTruncated = true;
          }

          if (widthInferenceTruncated) {
            cellWidths.forEach((_width, index) => {
              if (!exactCellWidths[index]) cellWidths[index] = undefined;
            });
          }

          cellWidths.length = columnCount;
          const normalizedCellWidths = Array.from(
            { length: columnCount },
            (_, index) => cellWidths[index]
          );
          const widthCount = Math.max(
            colgroupWidths.length,
            normalizedCellWidths.length
          );
          const widths = Array.from(
            { length: widthCount },
            (_, index) => colgroupWidths[index] ?? normalizedCellWidths[index]
          );
          const columnWidths = widths.some((width) => width !== undefined)
            ? widths.map((width) => width ?? null)
            : undefined;
          const marginLeft = parseHtmlCssNumber(element.style.marginLeft);
          const rawBorderStyle = element.getAttribute(
            'data-editor-html-border-style'
          );
          const borderStyle = isTableBorderStyle(rawBorderStyle)
            ? (preserve('data-editor-html-border-style'),
              rawBorderStyle === 'grid' ? undefined : rawBorderStyle)
            : undefined;
          const rawDensity = element.getAttribute('data-editor-html-density');
          const density = isTableDensity(rawDensity)
            ? (preserve('data-editor-html-density'),
              rawDensity === 'comfortable' ? undefined : rawDensity)
            : undefined;
          const rawLayout = element.getAttribute('data-editor-html-layout');
          const layout = isTableLayout(rawLayout)
            ? (preserve('data-editor-html-layout'),
              rawLayout === 'default' ? undefined : rawLayout)
            : undefined;
          const readHtmlBoolean = (attrName: string) => {
            const raw = element.getAttribute(attrName);

            if (raw === 'true') {
              preserve(attrName);

              return true;
            }
            if (raw === 'false') {
              preserve(attrName);
            }

            return undefined;
          };
          const striped = readHtmlBoolean('data-editor-html-striped');
          const stickyHeader = readHtmlBoolean(
            'data-editor-html-sticky-header'
          );
          const stickyColumn = readHtmlBoolean(
            'data-editor-html-sticky-column'
          );

          return {
            ...(borderStyle ? { borderStyle } : {}),
            ...(columnWidths === undefined ? {} : { columnWidths }),
            ...(density ? { density } : {}),
            ...(layout ? { layout } : {}),
            ...(marginLeft === undefined ? {} : { marginLeft }),
            ...(stickyColumn ? { stickyColumn } : {}),
            ...(stickyHeader ? { stickyHeader } : {}),
            ...(striped ? { striped } : {}),
          };
        },
        encode: ({ content, node, preserve }) => {
          // Without a `colgroup`, a table has no column widths.
          preserve(
            'borderStyle',
            'columnWidths',
            'density',
            'layout',
            'marginLeft',
            'stickyColumn',
            'stickyHeader',
            'striped'
          );

          const attributes = {
            ...(node.borderStyle && node.borderStyle !== 'grid'
              ? { 'data-editor-html-border-style': node.borderStyle }
              : {}),
            ...(node.density && node.density !== 'comfortable'
              ? { 'data-editor-html-density': node.density }
              : {}),
            ...(node.layout && node.layout !== 'default'
              ? { 'data-editor-html-layout': node.layout }
              : {}),
            ...(node.stickyColumn
              ? { 'data-editor-html-sticky-column': 'true' }
              : {}),
            ...(node.stickyHeader
              ? { 'data-editor-html-sticky-header': 'true' }
              : {}),
            ...(node.striped ? { 'data-editor-html-striped': 'true' } : {}),
          };

          return {
            ...(Object.keys(attributes).length > 0 ? { attributes } : {}),
            children: [
              ...(node.columnWidths && node.columnWidths.length > 0
                ? [
                    {
                      children: node.columnWidths.map((width) => ({
                        style: {
                          width: width === null ? undefined : `${width}px`,
                        },
                        tag: 'col',
                      })),
                      tag: 'colgroup',
                    },
                  ]
                : []),
              { children: content, tag: 'tbody' },
            ],
            style: {
              marginLeft:
                node.marginLeft === undefined
                  ? undefined
                  : `${node.marginLeft}px`,
            },
            tag: 'table',
          };
        },
        match: [{ tag: 'table' }],
      },
      markdown: {
        decode: ({
          decodeLine,
          marks,
          node,
          registry,
          report,
          schema: formatSchema,
        }) => {
          const cellType = registry.type(BaseTableCellPlugin);
          const paragraphType = registry.type(BaseParagraphPlugin);
          const rowType = registry.type(BaseTableRowPlugin);

          if (!cellType || !paragraphType || !rowType) {
            throw new Error(
              'Table Markdown decoding requires table cells, table rows, and paragraphs.'
            );
          }
          const columnAligns = node.align ?? [];
          let omittedAlign = false;
          const applyColumnAlign = (
            blocks: readonly Descendant[],
            colIndex: number
          ): Descendant[] => {
            const align = columnAligns[colIndex];

            if (align !== 'left' && align !== 'center' && align !== 'right') {
              return [...blocks];
            }

            return blocks.map((block) => {
              if (!ElementApi.isElement(block)) return block;
              const prop = formatSchema.property({
                key: 'textAlign',
                placement: 'element',
                type: block.type,
              });

              if (!prop) {
                omittedAlign = true;
                return block;
              }

              return Reflect.get(block, 'textAlign') === undefined
                ? { ...block, textAlign: align }
                : block;
            });
          };
          // GFM gives a short row empty cells; padding every row to the widest
          // one here is the repair a committed table gets anyway.
          const width = Math.max(
            ...node.children.map((row) => row.children.length)
          );
          const emptyCell = (rowIndex: number, colIndex: number) => ({
            children: applyColumnAlign(
              [{ children: [{ text: '' }], type: paragraphType }],
              colIndex
            ),
            ...(rowIndex === 0 ? { header: true } : {}),
            type: cellType,
          });
          const rows = node.children.map((row, rowIndex) => ({
            children: [
              ...row.children.map((cell, colIndex) => {
                const children = decodeLine(cell.children, marks);

                return children.length > 0
                  ? {
                      children: applyColumnAlign(children, colIndex),
                      ...(rowIndex === 0 ? { header: true } : {}),
                      type: cellType,
                    }
                  : emptyCell(rowIndex, colIndex);
              }),
              ...Array.from(
                { length: width - row.children.length },
                (_, offset) => emptyCell(rowIndex, row.children.length + offset)
              ),
            ],
            type: rowType,
          }));

          if (omittedAlign) {
            report({
              key: 'align',
              message:
                'Markdown table column alignment was omitted because the installed schema does not support textAlign on all column blocks.',
            });
          }

          return { children: rows, type };
        },
        encode: ({ encode, node, refuse }) => {
          const layout = compileDetachedTableGrid(node, MAX_MERGED_EMPTY_CELLS);

          if (layout.kind === 'too-large') {
            return refuse(
              `Markdown table would need more than ${MAX_MERGED_EMPTY_CELLS} empty cells to write its merged cells.`
            );
          }

          const rows = node.children.filter((child): child is Element =>
            ElementApi.isElement(child)
          );
          const colCount =
            layout.kind === 'merged'
              ? layout.grid.width
              : Math.max(0, ...rows.map((row) => row.children.length));
          const columnAlign: Array<'center' | 'left' | 'right' | null> =
            Array.from({ length: colCount }, () => null);
          const preservedAlignBlocks: Element[] = [];

          for (let col = 0; col < colCount; col += 1) {
            let uniform: 'center' | 'left' | 'right' | null | undefined;
            const blocksToPreserve: Element[] = [];
            let eligible = true;

            for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
              const row = rows[rowIndex];
              let candidate: Descendant | undefined;

              if (layout.kind === 'merged') {
                const anchor = layout.grid.slots[rowIndex]?.[col];

                if (!anchor) continue;
                candidate = row.children[anchor.cellIndex];

                if (
                  anchor.row !== rowIndex ||
                  anchor.col !== col ||
                  !ElementApi.isElement(candidate) ||
                  getColSpan(candidate as TableCellElement) > 1
                ) {
                  eligible = false;
                  break;
                }
              } else {
                candidate = row.children[col];

                if (!ElementApi.isElement(candidate)) continue;
              }
              const cell = candidate;

              for (const child of cell.children) {
                if (!ElementApi.isElement(child)) continue;
                const align = Reflect.get(child, 'textAlign');

                if (
                  align !== 'left' &&
                  align !== 'center' &&
                  align !== 'right'
                ) {
                  eligible = false;
                  break;
                }
                if (uniform === undefined) {
                  uniform = align;
                } else if (uniform !== align) {
                  eligible = false;
                  break;
                }
                blocksToPreserve.push(child);
              }
              if (!eligible) break;
            }

            if (eligible && uniform && blocksToPreserve.length > 0) {
              columnAlign[col] = uniform;
              preservedAlignBlocks.push(...blocksToPreserve);
            }
          }

          const children = withPreservedMarkdownProperties(
            preservedAlignBlocks,
            'textAlign',
            () => encode(node.children)
          );

          if (!children.every((child) => child.type === 'tableRow')) {
            throw new Error('Markdown tables can only contain table rows.');
          }
          if (children.length !== node.children.length) {
            return refuse('Markdown table contains a row it cannot represent.');
          }

          return {
            ...(columnAlign.some(Boolean) ? { align: columnAlign } : {}),
            children:
              layout.kind === 'merged'
                ? children.map((row, rowIndex) => ({
                    ...row,
                    children: layout.grid.slots[rowIndex].map((anchor, col) =>
                      anchor?.row === rowIndex && anchor.col === col
                        ? row.children[anchor.cellIndex]
                        : { children: [], type: 'tableCell' as const }
                    ),
                  }))
                : children,
            type: 'table',
          };
        },
        node: 'table',
      },
    }),
});

const getTableSchemaTypes = (
  editor: Editor,
  tableType: string
): TableSchemaTypes => ({
  cellType: editor.plugin(BaseTableCellPlugin).schema.type,
  rowType: editor.plugin(BaseTableRowPlugin).schema.type,
  tableType,
});

const resolveHeaderTarget = (
  state: TableReadState,
  types: TableSchemaTypes,
  options: TableHeaderOptions
): Readonly<{
  entries: Array<ElementEntry<TableCellElement>>;
  table: Element;
  tablePath: Path;
}> | null => {
  const { at, colIndex, rowIndex, scope } = options;

  if (colIndex !== undefined) {
    if (!Number.isSafeInteger(colIndex) || colIndex < 0) {
      throw new TypeError(
        'Table column index must be a non-negative safe integer.'
      );
    }
    if (scope !== 'column') {
      throw new TypeError('Table header colIndex requires scope: "column".');
    }
    const resolved = resolveDirectTableTarget(
      state,
      types,
      SelectionApi.isNode(at) || SelectionApi.isGrid(at) ? undefined : at
    );

    if (!resolved) return null;
    const [table, tablePath] = resolved.tableEntry;
    const context = createDetachedTableContext(table, tablePath);

    if (colIndex >= context.grid.width) return null;
    const anchors = context.grid.anchors.filter(
      (anchor) => anchor.col === colIndex
    );

    if (anchors.length === 0) return null;

    return {
      entries: anchors.map((anchor) => [
        anchor.cell,
        tablePath.concat(anchor.path),
      ]),
      table,
      tablePath,
    };
  }

  if (rowIndex !== undefined) {
    if (!Number.isSafeInteger(rowIndex) || rowIndex < 0) {
      throw new TypeError(
        'Table row index must be a non-negative safe integer.'
      );
    }
    if (scope !== 'row') {
      throw new TypeError('Table header rowIndex requires scope: "row".');
    }
    const resolved = resolveDirectTableTarget(
      state,
      types,
      SelectionApi.isNode(at) || SelectionApi.isGrid(at) ? undefined : at
    );

    if (!resolved) return null;
    const [table, tablePath] = resolved.tableEntry;
    const context = createDetachedTableContext(table, tablePath);

    if (rowIndex >= context.grid.height) return null;
    const anchors = context.grid.anchorsByRow[rowIndex] ?? [];

    if (anchors.length === 0) return null;

    return {
      entries: anchors.map((anchor) => [
        anchor.cell,
        tablePath.concat(anchor.path),
      ]),
      table,
      tablePath,
    };
  }

  if (
    at !== undefined &&
    !SelectionApi.isNode(at) &&
    !SelectionApi.isGrid(at)
  ) {
    const direct = state.nodes.get(at, { match: ElementApi.isElement });

    if (direct?.[0].type === types.tableType) {
      const [table, tablePath] = direct;
      const context = createDetachedTableContext(table, tablePath);
      const anchors =
        scope === 'row'
          ? (context.grid.anchorsByRow[0] ?? [])
          : scope === 'column'
            ? context.grid.anchors.filter((anchor) => anchor.col === 0)
            : context.grid.slots[0]?.[0]
              ? [context.grid.slots[0][0]]
              : [];

      if (anchors.length === 0) return null;

      return {
        entries: anchors.map((anchor) => [
          anchor.cell,
          tablePath.concat(anchor.path),
        ]),
        table,
        tablePath,
      };
    }

    if (direct?.[0].type === types.rowType && scope === 'row') {
      const tableEntry = state.nodes.above({
        at: direct[0],
        match: (node): node is Element =>
          ElementApi.isElement(node) && node.type === types.tableType,
      });

      if (!tableEntry) return null;
      const [table, tablePath] = tableEntry;
      const directRowIndex = direct[1].at(-1);

      if (directRowIndex === undefined) return null;
      const context = createDetachedTableContext(table, tablePath);
      const anchors = context.grid.anchorsByRow[directRowIndex] ?? [];

      if (anchors.length === 0) return null;

      return {
        entries: anchors.map((anchor) => [
          anchor.cell,
          tablePath.concat(anchor.path),
        ]),
        table,
        tablePath,
      };
    }
  }

  const view = readTableSelection(state, {
    at,
    cellTypes: [types.cellType],
    tableType: types.tableType,
  });

  if (!view) return null;

  if (scope === 'cell') {
    return {
      entries: [...view.cellEntries],
      table: view.table,
      tablePath: view.tablePath,
    };
  }

  const anchors =
    scope === 'row'
      ? view.grid.anchors.filter(
          (anchor) =>
            anchor.row >= view.bounds.minRow && anchor.row <= view.bounds.maxRow
        )
      : view.grid.anchors.filter(
          (anchor) =>
            anchor.col >= view.bounds.minCol && anchor.col <= view.bounds.maxCol
        );

  if (anchors.length === 0) return null;

  return {
    entries: anchors.map((anchor) => [
      anchor.cell,
      view.tablePath.concat(anchor.path),
    ]),
    table: view.table,
    tablePath: view.tablePath,
  };
};

const expandSpanningRowBand = (
  anchors: readonly TableGridAnchor[],
  initialStart: number,
  initialEnd: number
): readonly [number, number] => {
  let bandStart = initialStart;
  let bandEnd = initialEnd;
  let expanded = true;

  while (expanded) {
    expanded = false;
    for (const anchor of anchors) {
      const anchorEnd = anchor.row + anchor.rowSpan - 1;

      if (anchorEnd < bandStart || anchor.row > bandEnd) continue;
      if (anchor.row < bandStart) {
        bandStart = anchor.row;
        expanded = true;
      }
      if (anchorEnd > bandEnd) {
        bandEnd = anchorEnd;
        expanded = true;
      }
    }
  }

  return [bandStart, bandEnd];
};

const replaceTableRowBand = (
  tx: TableMutationTransaction,
  tablePath: Path,
  bandStart: number,
  bandEnd: number,
  newRows: readonly TableRowElement[],
  root?: NamedRootKey
) => {
  const withRoot = (path: Path) =>
    root === undefined ? { at: path } : { at: path, root };

  tx.nodes.insert(newRows, withRoot(tablePath.concat(bandEnd + 1)));
  for (let rowIndex = bandEnd; rowIndex >= bandStart; rowIndex--) {
    tx.nodes.remove(withRoot(tablePath.concat(rowIndex)));
  }
};

const buildUnmergeInsertionsByRow = (
  mergedEntries: ReadonlyArray<{ anchor: TableGridAnchor }>
) => {
  const insertionsByRow = new Map<number, TableGridAnchor[]>();

  for (const { anchor } of mergedEntries) {
    for (let { row } = anchor; row < anchor.row + anchor.rowSpan; row++) {
      const rowList = insertionsByRow.get(row) ?? [];

      rowList.push(anchor);
      insertionsByRow.set(row, rowList);
    }
  }

  return insertionsByRow;
};

const clearTableCellEntries = (
  editor: Editor,
  tx: TableMutationTransaction,
  entries: ReadonlyArray<ElementEntry<TableCellElement>>,
  forceAll = false,
  root?: NamedRootKey
) => {
  const paragraphType = editor.plugin(BaseParagraphPlugin).schema.type;
  let changed = false;

  for (const [cell, path] of entries) {
    if (!forceAll && hasDefaultCellContent(editor, cell)) continue;
    tx.nodes.replaceChildren(
      [{ children: [{ text: '' }], type: paragraphType }],
      root === undefined ? { at: path } : { at: path, root }
    );
    changed = true;
  }

  return changed;
};

const hasReadOnlyTableTarget = (
  state: EditorStateView,
  view: NonNullable<ReturnType<typeof readTableSelection>>
): boolean => {
  if (state.view.isReadOnly()) return true;

  const isReadOnlyAt = (path: Path, root: NamedRootKey | undefined) => {
    const entry = state.nodes.get(
      root === undefined ? path : { offset: 0, path, root }
    );

    return (
      !!entry &&
      ElementApi.isElement(entry[0]) &&
      state.schema.isReadOnly(entry[0])
    );
  };

  if (view.root !== undefined) {
    const entries = new Map(state.roots().map((entry) => [entry.root, entry]));
    const visited = new Set<string>();
    const stack: string[] = [view.root];

    while (stack.length > 0) {
      const currentRoot = stack.pop();

      if (!currentRoot || visited.has(currentRoot)) continue;
      visited.add(currentRoot);

      const rootEntry = entries.get(currentRoot);

      if (!rootEntry) continue;

      for (const owner of rootEntry.owners) {
        const ownerRoot = owner.root === 'main' ? undefined : owner.root;

        for (let depth = owner.path.length; depth >= 1; depth--) {
          if (isReadOnlyAt(owner.path.slice(0, depth), ownerRoot)) return true;
        }
        if (ownerRoot !== undefined) stack.push(ownerRoot);
      }
    }
  }

  for (let depth = view.tablePath.length; depth >= 1; depth--) {
    if (isReadOnlyAt(view.tablePath.slice(0, depth), view.root)) return true;
  }

  const checkedRows = new Set<string>();

  for (const [cell, cellPath] of view.cellEntries) {
    if (state.schema.isReadOnly(cell)) return true;
    const rowPath = PathApi.parent(cellPath);
    const rowKey = rowPath.join('.');

    if (!checkedRows.has(rowKey)) {
      checkedRows.add(rowKey);
      if (isReadOnlyAt(rowPath, view.root)) return true;
    }
  }

  return false;
};

const isCollapsedTextTableTarget = (
  state: EditorStateView,
  at?: unknown
): boolean => {
  if (at !== undefined) {
    return (
      PointApi.isPoint(at) || (RangeApi.isRange(at) && RangeApi.isCollapsed(at))
    );
  }

  const selection = state.selection.value();

  return (
    selection !== null &&
    SelectionApi.isText(selection) &&
    RangeApi.isCollapsed(selection)
  );
};

const isEditableTableCellOrRowSelection = (
  state: EditorStateView,
  view: ReturnType<typeof readTableSelection>
): view is NonNullable<ReturnType<typeof readTableSelection>> => {
  if (!view?.selectsCells || view.cellEntries.length === 0) return false;
  if (
    SelectionApi.isNode(view.selection) &&
    !view.selection.paths.every(
      (path) =>
        path.length === view.tablePath.length + 1 ||
        path.length === view.tablePath.length + 2
    )
  ) {
    return false;
  }

  return !hasReadOnlyTableTarget(state, view);
};

const setTableCellNodeSelection = (
  tx: {
    selection: {
      set: (
        selection:
          | ReturnType<typeof SelectionApi.grid>
          | ReturnType<typeof SelectionApi.nodes>
      ) => void;
    };
  },
  view: NonNullable<ReturnType<typeof readTableSelection>>
) => {
  const nextSelection = createTableCellSelection(
    view.context,
    view.tablePath,
    view.anchors,
    view.anchor,
    view.focus,
    view.root
  );

  if (!nextSelection) return;

  tx.selection.set(nextSelection);
};

const clearEditableTableSelection = (
  state: EditorStateView,
  at?: TextTarget
) => {
  const editor = getPlateStateViewEditor(state) as Editor;
  const view = readTableSelection(state, {
    ...(at === undefined ? {} : { at }),
    cellTypes: [editor.plugin(BaseTableCellPlugin).schema.type],
    tableType: editor.plugin(BaseTableSchemaPlugin).schema.type,
  });

  if (!isEditableTableCellOrRowSelection(state, view)) {
    return false;
  }

  return state.transaction((tx) => {
    clearTableCellEntries(editor, tx, view.cellEntries, false, view.root);
    setTableCellNodeSelection(tx, view);
  });
};

export type TableCellElement = ElementOf<typeof BaseTableCellPlugin>;
export type TableRowElement = ElementOf<typeof BaseTableRowPlugin>;
export type TableElement = ElementOf<typeof BaseTableSchemaPlugin>;

const buildTabularTableSlice = (
  editor: Editor,
  tableType: string,
  rows: ReadonlyArray<readonly string[]>,
  height: number,
  width: number
) => {
  const paragraphType = editor.plugin(BaseParagraphPlugin).schema.type;

  return ContentSlice.closed([
    {
      children: rows.slice(0, height).map((row) => ({
        ...createTableRow(editor, { columns: 0 }),
        children: Array.from({ length: width }, (_, column) =>
          createTableCell(editor, {
            children: (row[column] ?? '').split(/\r\n|\r|\n/).map((line) => ({
              children: [{ text: line }],
              type: paragraphType,
            })),
          })
        ),
      })),
      type: tableType,
    },
  ]);
};

const isAuthoredTableProposeOrPreview = () => {
  const activeView = getActiveCommandEditor();
  const authoredView = activeView ? readAuthoredView(activeView) : undefined;

  return Boolean(
    authoredView &&
    ('preview' in authoredView || authoredView.intent === 'propose')
  );
};

const isGridLockedTableElement = (editor: Editor, table: Element) =>
  Boolean(getOptionalAuthoredRead(editor)?.gridLocked(table));

const blocksImplicitTableCellPaste = (editor: Editor, table: Element) =>
  isAuthoredTableProposeOrPreview() || isGridLockedTableElement(editor, table);

export const BaseTablePlugin = BaseTableSchemaPlugin.extend({
  api: ({ editor, store }) => ({
    columnWidths: (table: TableElement) =>
      getResolvedColumnWidths(editor, table, store.get()),
    /**
     * Captures table sizes and returns a pure delta-to-preview calculation.
     * Interior boundaries preserve the adjacent columns' combined width.
     * Commit the result with `update.resize`; previews never change the editor.
     * Throws a `RangeError` for every boundary while the table waits as a
     * pending deletion or holds a pending row, column or format change.
     */
    createResize: (table: TableElement, target: TableResizeTarget) =>
      createTableResize(editor, table, target, store.get()),
  }),
})
  .extend({
    read: ({ editor: viewEditor, schema: { type }, state, store }) => {
      const editor = viewEditor;
      const cellType = () => editor.plugin(BaseTableCellPlugin).schema.type;
      const selectionView = (options: TableTargetOptions = {}) =>
        readTableSelection(state, {
          at: options.at,
          cellTypes: [cellType()],
          tableType: type,
        });
      // A known path needs only table topology. Selection views also resolve
      // node keys, which a document view indexes the whole root to find.
      const cellAt = (path: Path) => {
        const isCell = (node: unknown): node is TableCellElement =>
          ElementApi.isElement(node) && node.type === cellType();
        const node = state.nodes.get(path)?.[0];
        const cell: ElementEntry<TableCellElement> | undefined = isCell(node)
          ? [node, path]
          : state.nodes.above({ at: path, match: isCell });
        const table = cell && state.nodes.above({ at: cell[1], type });

        if (!cell || !table) return null;

        const context = createDetachedTableContext(table[0], table[1]);
        const anchor = context.anchorAtPath(cell[1]);

        return anchor ? cellInfo(context, anchor, state.view.root()) : null;
      };
      const resolvedBorder = (
        border: TableCellBorder | undefined,
        borderStyle: TableBorderStyle | undefined,
        direction: BorderDirection
      ): Required<TableCellBorder> => ({
        color: border?.color ?? 'currentColor',
        style: border?.style ?? 'solid',
        width:
          border?.width ?? defaultBorderWidthForStyle(borderStyle, direction),
      });
      const cellInfo = (
        context: TableContext,
        anchor: TableGridAnchor,
        root: string | undefined
      ): TableCellInfo | null => {
        const entry = context.entryAt(anchor.row, anchor.col);

        if (!entry) return null;
        const [cell] = entry;
        const { defaultTableWidth, minColumnWidth } = store.get();
        const columnWidths = getShownColumnSizes(editor, context.table);
        const fallbackWidth = getFallbackColumnWidth({
          columnCount: context.grid.width,
          defaultTableWidth,
          minColumnWidth,
        });
        let width = 0;

        for (
          let index = anchor.col;
          index < anchor.col + anchor.colSpan;
          index++
        ) {
          width += columnWidths?.[index] ?? fallbackWidth;
        }
        const minHeight = context.table.children
          .slice(anchor.row, anchor.row + anchor.rowSpan)
          .reduce(
            (total, row) =>
              total +
              (ElementApi.isElement(row) &&
              typeof row.height === 'number' &&
              Number.isFinite(row.height)
                ? row.height
                : 0),
            0
          );
        const tableBorderStyle = isTableBorderStyle(context.table.borderStyle)
          ? context.table.borderStyle
          : undefined;
        const firstRow = anchor.row === 0;
        const firstColumn = anchor.col === 0;

        return Object.freeze({
          borders: Object.freeze({
            bottom: resolvedBorder(
              cell.borders?.bottom,
              tableBorderStyle,
              'bottom'
            ),
            ...(firstColumn
              ? {
                  left: resolvedBorder(
                    cell.borders?.left,
                    tableBorderStyle,
                    'left'
                  ),
                }
              : {}),
            right: resolvedBorder(
              cell.borders?.right,
              tableBorderStyle,
              'right'
            ),
            ...(firstRow
              ? {
                  top: resolvedBorder(
                    cell.borders?.top,
                    tableBorderStyle,
                    'top'
                  ),
                }
              : {}),
          }),
          col: anchor.col,
          colSpan: anchor.colSpan,
          entry,
          ...(root === undefined ? {} : { root }),
          row: anchor.row,
          rowSpan: anchor.rowSpan,
          size: Object.freeze({ minHeight, width }),
        });
      };
      const edgeVisible = (
        view: TableSelectionView,
        anchor: TableGridAnchor,
        direction: BorderDirection
      ) => {
        const borderStyle = isTableBorderStyle(view.table.borderStyle)
          ? view.table.borderStyle
          : undefined;

        if (direction === 'top' && anchor.row > 0) {
          const above = getTableSelectionNeighbor(
            view.context,
            anchor,
            'above'
          );
          const entry = above && view.context.entryAt(above.row, above.col);

          return (
            (entry?.[0].borders?.bottom?.width ??
              defaultBorderWidthForStyle(borderStyle, 'bottom')) > 0
          );
        }
        if (direction === 'left' && anchor.col > 0) {
          const left = getTableSelectionNeighbor(view.context, anchor, 'left');
          const entry = left && view.context.entryAt(left.row, left.col);

          return (
            (entry?.[0].borders?.right?.width ??
              defaultBorderWidthForStyle(borderStyle, 'right')) > 0
          );
        }

        return (
          (anchor.cell.borders?.[direction]?.width ??
            defaultBorderWidthForStyle(borderStyle, direction)) > 0
        );
      };
      const mixed = (values: readonly boolean[]) =>
        values.every(Boolean)
          ? true
          : values.every((value) => !value)
            ? false
            : ('mixed' as const);

      return {
        borders: (
          options: TableTargetOptions = {}
        ): TableBorderStates | null => {
          const view = selectionView(options);

          if (!view || view.anchors.length === 0) return null;
          const sides = {
            bottom: view.anchors
              .filter(
                (anchor) =>
                  anchor.row + anchor.rowSpan - 1 === view.bounds.maxRow
              )
              .map((anchor) => edgeVisible(view, anchor, 'bottom')),
            left: view.anchors
              .filter((anchor) => anchor.col === view.bounds.minCol)
              .map((anchor) => edgeVisible(view, anchor, 'left')),
            right: view.anchors
              .filter(
                (anchor) =>
                  anchor.col + anchor.colSpan - 1 === view.bounds.maxCol
              )
              .map((anchor) => edgeVisible(view, anchor, 'right')),
            top: view.anchors
              .filter((anchor) => anchor.row === view.bounds.minRow)
              .map((anchor) => edgeVisible(view, anchor, 'top')),
          };
          const allEdges = view.anchors.flatMap((anchor) =>
            (['bottom', 'left', 'right', 'top'] as const).map((direction) =>
              edgeVisible(view, anchor, direction)
            )
          );
          const outerEdges = [
            ...sides.bottom,
            ...sides.left,
            ...sides.right,
            ...sides.top,
          ];

          return Object.freeze({
            bottom: mixed(sides.bottom),
            left: mixed(sides.left),
            none: mixed(allEdges.map((value) => !value)),
            outer: mixed(outerEdges),
            right: mixed(sides.right),
            top: mixed(sides.top),
          });
        },
        cell: (options: TableCellReadOptions = {}) => {
          if (PathApi.isPath(options.at)) return cellAt(options.at);
          if (
            ElementApi.isElement(options.at) &&
            options.at.type === cellType()
          ) {
            const table = state.nodes.above({ at: options.at, type });

            if (table) {
              const context = createTableContext(state, table[1]);
              const anchor = context?.anchorOf(options.at);

              if (context && anchor) {
                return cellInfo(context, anchor, state.view.root());
              }
            }
          }

          const view = selectionView(options);

          return view?.anchors.length === 1
            ? cellInfo(view.context, view.anchor, view.root)
            : null;
        },
        header: (options: TableHeaderOptions): boolean | 'mixed' | null => {
          const resolved = resolveHeaderTarget(
            state,
            getTableSchemaTypes(editor, type),
            options
          );

          if (!resolved) return null;
          const headers = resolved.entries.map(
            ([cell]) => cell.header === true
          );

          if (headers.every(Boolean)) return true;
          if (headers.every((value) => !value)) return false;

          return 'mixed';
        },
        canMerge: (options: TableTargetOptions = {}) => {
          if (
            !store.get().allowCellSpanEditing ||
            !canMutateTableStructure(viewEditor, state, undefined, {
              allowPropose: true,
            })
          ) {
            return false;
          }
          const view = selectionView(options);

          return (
            !!view &&
            canMutateTableStructure(viewEditor, state, view.table, {
              allowPropose: true,
            }) &&
            view.anchors.length > 1 &&
            toPublicTableSelection(view).rectangular
          );
        },
        canSplit: (options: TableSplitOptions = {}) => {
          const subdivision = resolveSplitSubdivision(options);

          if (
            !store.get().allowCellSpanEditing ||
            !canMutateTableStructure(viewEditor, state, undefined, {
              allowPropose: true,
            })
          ) {
            return false;
          }
          const view = selectionView(options);

          if (
            !view ||
            !canMutateTableStructure(viewEditor, state, view.table, {
              allowPropose: true,
            })
          ) {
            return false;
          }
          if (subdivision !== null) {
            return (
              (subdivision.rows > 1 || subdivision.columns > 1) &&
              view.grid.problems.length === 0 &&
              view.anchors.length === 1 &&
              view.anchor.colSpan === 1 &&
              view.anchor.rowSpan === 1
            );
          }

          return view.anchors.some(
            (anchor) => anchor.colSpan > 1 || anchor.rowSpan > 1
          );
        },
        canMoveColumn: (options: TableAxisMoveOptions) =>
          planTableColumnMove(
            viewEditor,
            getTableSchemaTypes(editor, type),
            state,
            options
          ) !== null,
        canMoveRow: (options: TableAxisMoveOptions) =>
          planTableRowMove(
            viewEditor,
            getTableSchemaTypes(editor, type),
            state,
            options
          ) !== null,
        canSortColumn: (options: TableSortColumnTargetOptions = {}) =>
          planTableColumnSort(
            viewEditor,
            getTableSchemaTypes(editor, type),
            state,
            options
          ) !== null,
        selection: (options: TableTargetOptions = {}) => {
          const view = selectionView(options);

          return view ? toPublicTableSelection(view) : null;
        },
        serialize: ({ at, format }: TableSerializeOptions): string | null => {
          if (format !== 'csv' && format !== 'markdown' && format !== 'tsv') {
            throw new TypeError(
              "Table serialize format must be 'csv', 'markdown', or 'tsv'."
            );
          }

          let targetTable: Element | null = null;
          let targetBounds: TableSelectionView['bounds'] | undefined;

          if (
            at !== undefined &&
            !SelectionApi.isNode(at) &&
            !SelectionApi.isGrid(at)
          ) {
            const direct = state.nodes.get(at, { match: ElementApi.isElement });

            if (direct?.[0].type === type) {
              targetTable = direct[0];
            } else {
              const view = selectionView({ at });

              if (!view) return null;
              if (
                view.anchors.length > 1 &&
                !isRectangularTableSelection(view)
              ) {
                return null;
              }
              targetTable = view.table;
              targetBounds = view.bounds;
            }
          } else {
            const view = selectionView({ at });

            if (!view) return null;
            if (view.anchors.length > 1) {
              if (!isRectangularTableSelection(view)) return null;
              targetTable = view.table;
              targetBounds = view.bounds;
            } else {
              targetTable = view.table;
            }
          }

          const rows = extractTableTextGrid(
            targetTable,
            state.nodes.isContent,
            targetBounds
          );

          if (rows.length === 0) return null;
          if (format === 'csv') return serializeCsv(rows);
          if (format === 'markdown') return serializeMarkdownTable(rows);

          return serializeTabSeparated(rows);
        },
      };
    },
  })
  .extend({
    update: ({ editor: activeEditor, schema: { type }, store, tx }) => {
      const editor = activeEditor;
      const selectionView = (options: TableTargetOptions = {}) =>
        readTableSelection(tx, {
          at: options.at,
          cellTypes: [editor.plugin(BaseTableCellPlugin).schema.type],
          tableType: type,
        });
      const resolveTableEntry = (at?: TableTargetOptions['at']) => {
        if (
          at !== undefined &&
          !SelectionApi.isNode(at) &&
          !SelectionApi.isGrid(at)
        ) {
          const direct = tx.nodes.get(at, { type: BaseTableSchemaPlugin });

          if (direct) return direct;
        }
        const view = selectionView({ at });

        return view ? ([view.table, view.tablePath] as const) : null;
      };
      const applyMutation = (
        tableContext: NonNullable<ReturnType<typeof createTableContext>>,
        intent: TableIntent
      ) => {
        const result = planTableMutation(tableContext, intent);

        if (result.kind !== 'plan') {
          editor
            .plugin(DebugPlugin)
            .api.warn(
              `Table mutation rejected: ${result.kind}.`,
              'TABLE_MUTATION_DIAGNOSTIC',
              result
            );

          return false;
        }
        if (result.operations.length === 0) return false;

        const canStampCleanOutput =
          intent.kind !== 'remove-table' &&
          !isAuthoredProposeActive(activeEditor) &&
          tableContext.grid.problems.length === 0 &&
          !tableContext.grid.hasSpans &&
          (PROVEN_CLEAN_TABLES.has(tableContext.table) ||
            !hasAuthoredTableStructure(tableContext.table)) &&
          isSpanFreeCleanPlanOperations(result.operations);

        applyTableMutationPlan(tx, result, {
          batchCellOps: !isAuthoredProposeActive(activeEditor),
          tablePath: tableContext.tablePath,
        });

        if (canStampCleanOutput) {
          const nextEntry = tx.nodes.get(tableContext.tablePath);
          const nextTable = nextEntry?.[0];

          if (
            nextTable &&
            ElementApi.isElement(nextTable) &&
            nextTable.type === tableContext.table.type &&
            !('authored' in nextTable)
          ) {
            PROVEN_CLEAN_TABLES.add(nextTable);
            recordCleanRectangularTable(nextTable);
          }
        }

        return true;
      };
      const resolvePhysicalEdge = (
        view: TableSelectionView,
        anchor: TableGridAnchor,
        direction: BorderDirection
      ): {
        direction: BorderDirection;
        entry: ElementEntry<TableCellElement>;
      } | null => {
        if (direction === 'top' && anchor.row > 0) {
          const above = getTableSelectionNeighbor(
            view.context,
            anchor,
            'above'
          );
          const entry = above && view.context.entryAt(above.row, above.col);

          return entry ? { direction: 'bottom', entry } : null;
        }
        if (direction === 'left' && anchor.col > 0) {
          const left = getTableSelectionNeighbor(view.context, anchor, 'left');
          const entry = left && view.context.entryAt(left.row, left.col);

          return entry ? { direction: 'right', entry } : null;
        }
        const entry = view.context.entryAt(anchor.row, anchor.col);

        return entry ? { direction, entry } : null;
      };
      const edgeVisible = (
        view: TableSelectionView,
        anchor: TableGridAnchor,
        direction: BorderDirection
      ) => {
        const physical = resolvePhysicalEdge(view, anchor, direction);
        const borders = physical?.entry[0].borders;
        const borderStyle = isTableBorderStyle(view.table.borderStyle)
          ? view.table.borderStyle
          : undefined;
        const resolvedDirection = physical?.direction ?? direction;

        return (
          (borders?.[resolvedDirection]?.width ??
            defaultBorderWidthForStyle(borderStyle, resolvedDirection)) > 0
        );
      };
      const directionsForBorder = (
        view: TableSelectionView,
        anchor: TableGridAnchor,
        border: TableBorderTarget
      ): readonly BorderDirection[] => {
        if (border === 'all') {
          return ['bottom', 'left', 'right', 'top'];
        }
        if (border === 'outer') {
          return [
            ...(anchor.row === view.bounds.minRow ? (['top'] as const) : []),
            ...(anchor.row + anchor.rowSpan - 1 === view.bounds.maxRow
              ? (['bottom'] as const)
              : []),
            ...(anchor.col === view.bounds.minCol ? (['left'] as const) : []),
            ...(anchor.col + anchor.colSpan - 1 === view.bounds.maxCol
              ? (['right'] as const)
              : []),
          ];
        }

        const onBoundary =
          border === 'top'
            ? anchor.row === view.bounds.minRow
            : border === 'bottom'
              ? anchor.row + anchor.rowSpan - 1 === view.bounds.maxRow
              : border === 'left'
                ? anchor.col === view.bounds.minCol
                : anchor.col + anchor.colSpan - 1 === view.bounds.maxCol;

        return onBoundary ? [border] : [];
      };
      const applyBorders = (
        view: TableSelectionView,
        border: TableBorderTarget,
        value: TableCellBorder | null,
        mergeExisting = false
      ) => {
        type MutableBorders = {
          -readonly [TKey in keyof TableCellBorders]?: TableCellBorders[TKey];
        };
        const updates = new Map<
          string,
          { borders: MutableBorders; path: Path }
        >();
        const add = (anchor: TableGridAnchor, direction: BorderDirection) => {
          const physical = resolvePhysicalEdge(view, anchor, direction);

          if (!physical) return;
          const [cell, path] = physical.entry;
          const key = path.join(',');
          const borders: MutableBorders = {
            ...(updates.get(key)?.borders ?? cell.borders),
          };

          if (value === null) {
            delete borders[physical.direction];
          } else if (mergeExisting) {
            borders[physical.direction] = {
              ...borders[physical.direction],
              ...value,
            };
          } else {
            borders[physical.direction] = { ...value };
          }
          updates.set(key, { borders, path });
        };

        for (const anchor of view.anchors) {
          directionsForBorder(view, anchor, border).forEach((direction) =>
            add(anchor, direction)
          );
        }

        let changed = false;

        for (const { borders, path } of updates.values()) {
          const current = tx.nodes.get(path, {
            match: (node) => isTableCell(editor, node),
          })?.[0];

          if (
            current &&
            JSON.stringify(current.borders ?? {}) !== JSON.stringify(borders)
          ) {
            if (Object.keys(borders).length === 0) {
              tx.nodes.unset(['borders'], { at: path });
            } else {
              tx.nodes.set({ borders }, { at: path });
            }
            changed = true;
          }
        }

        return changed;
      };

      const insertTable = (
        { columns = 2, header, rows = 2 }: TableCreateOptions = {},
        placement: BlockInsertOptions = {}
      ): boolean => {
        if (
          !Number.isSafeInteger(columns) ||
          columns <= 0 ||
          !Number.isSafeInteger(rows) ||
          rows <= 0
        ) {
          throw new TypeError(
            'Table insertion requires positive safe integer rows and columns.'
          );
        }
        if (tx.view.isReadOnly()) return false;

        const table = createTable(editor, type, { columns, header, rows });
        const inserted = tx.blocks.insert(table, placement);

        if (!inserted) return false;
        if (placement.select) {
          const point = tx.points.start(inserted[0]);

          if (point) tx.selection.set(point);
        }

        return true;
      };
      const applyTableInsertion = (
        mode: 'insert' | 'upsert',
        input: TableCreateOptions = {},
        options: BlockInsertOptions | BlockUpsertOptions = {}
      ) => {
        let placement = options;

        if (
          options.after === undefined &&
          options.at === undefined &&
          options.before === undefined
        ) {
          const caretTable = tx.nodes.above({ type });

          if (caretTable) {
            placement = { ...options, after: tx.key(caretTable[0]) };
          }
        }

        return applyBlockInsertion({
          editor,
          insert: (insertOptions) => insertTable(input, insertOptions),
          matches: (block) => block.type === type,
          mode,
          options: placement,
          tx,
        });
      };

      return {
        insert: txLocate(
          locateAt(1, 'at', 'after', 'before'),
          (
            input: TableCreateOptions = {},
            placement: BlockInsertOptions = {}
          ): boolean => applyTableInsertion('insert', input, placement)
        ),
        insertColumn: txLocate(
          locateAt(0),
          (options: TableAxisInsertOptions = {}): boolean => {
            if (tx.view.isReadOnly()) return false;
            const view = selectionView(options);

            if (!view || view.anchors.length === 0) return false;
            const anchor = [...view.anchors].sort(
              (left, right) => left.col - right.col || left.row - right.row
            )[options.before ? 0 : view.anchors.length - 1];

            if (!anchor) return false;
            const { defaultTableWidth, minColumnWidth } = store.get();

            return applyMutation(view.context, {
              anchorPath: view.tablePath.concat(anchor.path),
              before: options.before,
              createCell: ({ children, header: cellHeader, sourceRow }) =>
                createTableCell(editor, {
                  children: children ? [...children] : undefined,
                  header: cellHeader,
                  row: sourceRow,
                }),
              header: options.header,
              initialTableWidth: defaultTableWidth ?? undefined,
              kind: 'insert-column',
              minColumnWidth,
              select: options.select,
            });
          }
        ),
        insertRow: txLocate(
          locateAt(0),
          (options: TableAxisInsertOptions = {}): boolean => {
            if (tx.view.isReadOnly()) return false;
            const view = selectionView(options);

            if (!view || view.anchors.length === 0) return false;
            const anchor = [...view.anchors].sort(
              (left, right) => left.row - right.row || left.col - right.col
            )[options.before ? 0 : view.anchors.length - 1];

            if (!anchor) return false;

            return applyMutation(view.context, {
              anchorPath: view.tablePath.concat(anchor.path),
              before: options.before,
              createCell: ({ children, header: cellHeader, sourceRow }) =>
                createTableCell(editor, {
                  children: children ? [...children] : undefined,
                  header: cellHeader,
                  row: sourceRow,
                }),
              header: options.header,
              kind: 'insert-row',
              rowType: editor.plugin(BaseTableRowPlugin).schema.type,
              select: options.select,
            });
          }
        ),
        upsert: txLocate(
          locateAt(1, 'after', 'before'),
          (
            input: TableCreateOptions = {},
            options: BlockUpsertOptions = {}
          ): boolean => applyTableInsertion('upsert', input, options)
        ),
        removeColumn: txLocate(
          locateAt(0),
          (options: TableTargetOptions = {}): boolean => {
            if (tx.view.isReadOnly()) return false;
            const view = selectionView(options);

            if (!view) return false;
            const count = view.bounds.maxCol - view.bounds.minCol + 1;

            if (view.anchors.length > 1) {
              if (
                !view.complete ||
                view.bounds.minRow !== 0 ||
                view.bounds.maxRow !== view.context.grid.height - 1
              ) {
                return false;
              }
              if (count >= view.context.grid.width) {
                return applyMutation(view.context, { kind: 'remove-table' });
              }

              return applyMutation(view.context, {
                columnCount: count,
                kind: 'remove-column',
                selectionRows: [view.bounds.minRow, view.bounds.maxRow],
                startCol: view.bounds.minCol,
              });
            }

            if (view.context.grid.width <= view.anchor.colSpan) {
              return applyMutation(view.context, { kind: 'remove-table' });
            }

            return applyMutation(view.context, {
              anchorPath: view.tablePath.concat(view.anchor.path),
              kind: 'remove-column',
            });
          }
        ),
        removeRow: txLocate(
          locateAt(0),
          (options: TableTargetOptions = {}): boolean => {
            if (tx.view.isReadOnly()) return false;
            const view = selectionView(options);

            if (!view) return false;
            const count = view.bounds.maxRow - view.bounds.minRow + 1;

            if (view.anchors.length > 1) {
              if (
                !view.complete ||
                view.bounds.minCol !== 0 ||
                view.bounds.maxCol !== view.context.grid.width - 1
              ) {
                return false;
              }
              if (count >= view.context.grid.height) {
                return applyMutation(view.context, { kind: 'remove-table' });
              }

              return applyMutation(view.context, {
                kind: 'remove-row',
                rowCount: count,
                selectionCol: view.bounds.minCol,
                startRow: view.bounds.minRow,
              });
            }

            if (view.context.grid.height <= view.anchor.rowSpan) {
              return applyMutation(view.context, { kind: 'remove-table' });
            }

            return applyMutation(view.context, {
              anchorPath: view.tablePath.concat(view.anchor.path),
              kind: 'remove-row',
            });
          }
        ),
        remove: txLocate(
          locateAt(0),
          (options: TableTargetOptions = {}): boolean => {
            if (tx.view.isReadOnly()) return false;
            const entry = resolveTableEntry(options.at);
            const tableContext = entry && createTableContext(tx, entry[1]);

            return tableContext
              ? applyMutation(tableContext, { kind: 'remove-table' })
              : false;
          }
        ),
        merge: txLocate(
          locateAt(0),
          (options: TableTargetOptions = {}): boolean => {
            if (
              tx.view.isReadOnly() ||
              isAuthoredPreviewView(activeEditor) ||
              !store.get().allowCellSpanEditing
            ) {
              return false;
            }
            const view = selectionView(options);

            if (
              !view ||
              view.anchors.length < 2 ||
              !toPublicTableSelection(view).rectangular
            ) {
              return false;
            }

            const [destination, ...sources] = view.anchors;

            if (!destination) return false;
            if (isAuthoredProposeActive(activeEditor)) {
              const [bandStart, bandEnd] = expandSpanningRowBand(
                view.grid.anchors,
                view.bounds.minRow,
                view.bounds.maxRow
              );
              const absorbedKeys = new Set(
                sources.map((anchor) => anchor.path.join(','))
              );
              const nonDefaultSourceChildren = sources.flatMap((anchor) =>
                hasDefaultCellContent(editor, anchor.cell)
                  ? []
                  : anchor.cell.children
              );
              const destChildren =
                nonDefaultSourceChildren.length > 0 &&
                hasDefaultCellContent(editor, destination.cell)
                  ? nonDefaultSourceChildren
                  : [...destination.cell.children, ...nonDefaultSourceChildren];
              const newRows: TableRowElement[] = [];

              for (let rowIndex = bandStart; rowIndex <= bandEnd; rowIndex++) {
                const rowNode = view.table.children[rowIndex] as
                  | TableRowElement
                  | undefined;

                if (!rowNode) return false;
                const nextCells = rowNode.children.flatMap(
                  (cell, cellIndex) => {
                    if (
                      rowIndex === destination.row &&
                      cellIndex === destination.cellIndex
                    ) {
                      return [
                        {
                          ...cell,
                          children: destChildren,
                          colSpan: view.bounds.maxCol - view.bounds.minCol + 1,
                          rowSpan: view.bounds.maxRow - view.bounds.minRow + 1,
                        },
                      ];
                    }
                    if (absorbedKeys.has(`${rowIndex},${cellIndex}`)) {
                      return [];
                    }

                    return [cell];
                  }
                );

                newRows.push({
                  ...rowNode,
                  children: nextCells,
                });
              }

              replaceTableRowBand(
                tx,
                view.tablePath,
                bandStart,
                bandEnd,
                newRows,
                view.root
              );
              const destPath = view.tablePath.concat(
                destination.row,
                destination.cellIndex
              );

              tx.selection.set(
                SelectionApi.grid({
                  anchorCellPath: destPath,
                  focusCellPath: destPath,
                  ...(view.root === undefined ? {} : { root: view.root }),
                })
              );

              return true;
            }
            const destinationKey =
              view.cellKeys[view.anchors.indexOf(destination)];

            if (!destinationKey) return false;
            const destPath = view.tablePath.concat(destination.path);
            const ops: TableOperation[] = [];
            const hasNonDefaultSourceChildren = sources.some(
              (anchor) => !hasDefaultCellContent(editor, anchor.cell)
            );
            let destInsertIndex = destination.cell.children.length;

            if (
              hasNonDefaultSourceChildren &&
              hasDefaultCellContent(editor, destination.cell)
            ) {
              ops.push({ kind: 'remove-node', path: destPath.concat(0) });
              destInsertIndex = 0;
            }
            for (const source of sources) {
              if (hasDefaultCellContent(editor, source.cell)) continue;
              const sourcePath = view.tablePath.concat(source.path);

              for (const _child of source.cell.children) {
                ops.push({
                  kind: 'move-node',
                  path: sourcePath.concat(0),
                  to: destPath.concat(destInsertIndex),
                });
                destInsertIndex += 1;
              }
            }
            for (const source of sources.toReversed()) {
              ops.push({
                kind: 'remove-node',
                path: view.tablePath.concat(source.path),
              });
            }
            ops.push({
              kind: 'set-node',
              path: destPath,
              properties: {
                colSpan: view.bounds.maxCol - view.bounds.minCol + 1,
                rowSpan: view.bounds.maxRow - view.bounds.minRow + 1,
              },
            });
            applyTableOperations(tx, ops, {
              root: view.root,
              tablePath: view.tablePath,
            });
            const nextDestPath = tx.nodes.get(destinationKey)?.[1] ?? destPath;

            tx.selection.set(
              SelectionApi.grid({
                anchorCellPath: nextDestPath,
                focusCellPath: nextDestPath,
                ...(view.root === undefined ? {} : { root: view.root }),
              })
            );

            return true;
          }
        ),
        split: txLocate(
          locateAt(0),
          (options: TableSplitOptions = {}): boolean => {
            const subdivision = resolveSplitSubdivision(options);

            if (
              tx.view.isReadOnly() ||
              isAuthoredPreviewView(activeEditor) ||
              !store.get().allowCellSpanEditing
            ) {
              return false;
            }
            const view = selectionView(options);

            if (!view) return false;
            const proposing = isAuthoredProposeActive(activeEditor);

            if (subdivision !== null) {
              if (
                (subdivision.rows === 1 && subdivision.columns === 1) ||
                view.grid.problems.length > 0 ||
                view.anchors.length !== 1 ||
                view.anchor.colSpan !== 1 ||
                view.anchor.rowSpan !== 1
              ) {
                return false;
              }

              const selected = view.anchor;
              const header = selected.cell.header === true;
              const computeSubdividedWidths = () => {
                if (subdivision.columns <= 1) return null;

                const { defaultTableWidth, minColumnWidth } = store.get();
                const storedWidths = getTableColumnSizes(view.table);
                const measuredWidths = resolveMeasuredTableColumnWidths({
                  columnCount: view.grid.width,
                  defaultTableWidth,
                  domTable: resolveDomTable(
                    activeEditor.api.dom?.resolveDOMNode(view.tableKey) ?? null
                  ),
                  storedWidths,
                });

                return computeSubdividedColumnWidths({
                  colIndex: selected.col,
                  columnCount: view.grid.width,
                  defaultTableWidth,
                  measuredWidths,
                  minColumnWidth,
                  storedWidths,
                  subdivisionColumns: subdivision.columns,
                });
              };
              const nextWidths = computeSubdividedWidths();

              if (proposing) {
                const [bandStart, bandEnd] =
                  subdivision.columns > 1
                    ? [0, view.table.children.length - 1]
                    : expandSpanningRowBand(
                        view.grid.anchors,
                        selected.row,
                        selected.row
                      );
                const newRows: TableRowElement[] = [];

                for (
                  let rowIndex = bandStart;
                  rowIndex <= bandEnd;
                  rowIndex++
                ) {
                  const rowNode = view.table.children[rowIndex] as
                    | TableRowElement
                    | undefined;

                  if (!rowNode) return false;
                  const existingAnchors =
                    view.context.grid.anchorsByRow[rowIndex] ?? [];
                  const nextCells = rowNode.children.map((cell, cellIndex) => {
                    const anchor = existingAnchors.find(
                      (candidate) => candidate.cellIndex === cellIndex
                    );

                    if (!anchor || anchor === selected) return cell;
                    const coversRow =
                      subdivision.rows > 1 &&
                      anchor.row <= selected.row &&
                      selected.row < anchor.row + anchor.rowSpan;
                    const coversCol =
                      subdivision.columns > 1 &&
                      anchor.col <= selected.col &&
                      selected.col < anchor.col + anchor.colSpan;

                    if (!coversRow && !coversCol) return cell;

                    return {
                      ...cell,
                      ...(coversRow
                        ? { rowSpan: anchor.rowSpan + subdivision.rows - 1 }
                        : {}),
                      ...(coversCol
                        ? { colSpan: anchor.colSpan + subdivision.columns - 1 }
                        : {}),
                    };
                  });

                  if (rowIndex === selected.row && subdivision.columns > 1) {
                    nextCells.splice(
                      selected.cellIndex + 1,
                      0,
                      ...Array.from({ length: subdivision.columns - 1 }, () =>
                        createTableCell(editor, { header })
                      )
                    );
                  }

                  newRows.push({
                    ...rowNode,
                    children: nextCells,
                  });

                  if (rowIndex === selected.row && subdivision.rows > 1) {
                    newRows.push(
                      ...Array.from({ length: subdivision.rows - 1 }, () =>
                        createTableRow(editor, {
                          columns: subdivision.columns,
                          header,
                        })
                      )
                    );
                  }
                }

                replaceTableRowBand(
                  tx,
                  view.tablePath,
                  bandStart,
                  bandEnd,
                  newRows,
                  view.root
                );

                if (nextWidths) {
                  tx.nodes.set(
                    { columnWidths: nextWidths },
                    { at: view.tableKey }
                  );
                }

                const selPath = view.tablePath.concat(
                  selected.row,
                  selected.cellIndex
                );

                tx.selection.set(
                  SelectionApi.grid({
                    anchorCellPath: selPath,
                    focusCellPath: selPath,
                    ...(view.root === undefined ? {} : { root: view.root }),
                  })
                );

                return true;
              }

              const selectedKey = view.cellKeys[view.anchors.indexOf(selected)];

              if (!selectedKey) return false;

              const ops: TableOperation[] = [];

              for (const anchor of view.grid.anchors) {
                if (anchor === selected) continue;
                const coversRow =
                  subdivision.rows > 1 &&
                  anchor.row <= selected.row &&
                  selected.row < anchor.row + anchor.rowSpan;
                const coversCol =
                  subdivision.columns > 1 &&
                  anchor.col <= selected.col &&
                  selected.col < anchor.col + anchor.colSpan;

                if (!coversRow && !coversCol) continue;
                ops.push({
                  kind: 'set-node',
                  path: view.tablePath.concat(anchor.path),
                  properties: {
                    ...(coversRow
                      ? { rowSpan: anchor.rowSpan + subdivision.rows - 1 }
                      : {}),
                    ...(coversCol
                      ? { colSpan: anchor.colSpan + subdivision.columns - 1 }
                      : {}),
                  },
                });
              }

              for (let i = 0; i < subdivision.columns - 1; i++) {
                ops.push({
                  kind: 'insert-node',
                  node: createTableCell(editor, { header }),
                  path: view.tablePath.concat(
                    selected.row,
                    selected.cellIndex + 1
                  ),
                });
              }

              for (let i = 0; i < subdivision.rows - 1; i++) {
                ops.push({
                  kind: 'insert-node',
                  node: createTableRow(editor, {
                    columns: subdivision.columns,
                    header,
                  }),
                  path: view.tablePath.concat(selected.row + 1),
                });
              }

              if (nextWidths) {
                ops.push({
                  kind: 'set-node',
                  path: view.tablePath,
                  properties: { columnWidths: nextWidths },
                });
              }

              applyTableOperations(tx, ops, {
                root: view.root,
                tablePath: view.tablePath,
              });

              const nextSelPath =
                tx.nodes.get(selectedKey)?.[1] ??
                view.tablePath.concat(selected.row, selected.cellIndex);

              tx.selection.set(
                SelectionApi.grid({
                  anchorCellPath: nextSelPath,
                  focusCellPath: nextSelPath,
                  ...(view.root === undefined ? {} : { root: view.root }),
                })
              );

              return true;
            }

            const mergedEntries = view.anchors
              .map((anchor, index) => ({
                anchor,
                key: view.cellKeys[index],
              }))
              .filter(
                (entry): entry is { anchor: TableGridAnchor; key: NodeKey } =>
                  Boolean(entry.key) &&
                  (entry.anchor.colSpan > 1 || entry.anchor.rowSpan > 1)
              );

            if (mergedEntries.length === 0) return false;
            const insertionsByRow = buildUnmergeInsertionsByRow(mergedEntries);

            if (proposing) {
              const [bandStart, bandEnd] = expandSpanningRowBand(
                view.grid.anchors,
                Math.min(...mergedEntries.map(({ anchor }) => anchor.row)),
                Math.max(
                  ...mergedEntries.map(
                    ({ anchor }) => anchor.row + anchor.rowSpan - 1
                  )
                )
              );
              const mergedPathKeys = new Set(
                mergedEntries.map(({ anchor }) => anchor.path.join(','))
              );
              const newRows: TableRowElement[] = [];

              for (let rowIndex = bandStart; rowIndex <= bandEnd; rowIndex++) {
                const rowNode = view.table.children[rowIndex] as
                  | TableRowElement
                  | undefined;

                if (!rowNode) return false;
                const rowHeader = isHeaderTableRow(rowNode);
                const existingAnchors =
                  view.context.grid.anchorsByRow[rowIndex] ?? [];
                const nextCells = rowNode.children.map((cell, cellIndex) => {
                  if (!mergedPathKeys.has(`${rowIndex},${cellIndex}`)) {
                    return cell;
                  }
                  const {
                    colSpan: _colSpan,
                    rowSpan: _rowSpan,
                    ...rest
                  } = cell;

                  return rest;
                });
                const rowMergedAnchors = insertionsByRow.get(rowIndex) ?? [];
                const descending = [...rowMergedAnchors].sort(
                  (left, right) => right.col - left.col
                );

                for (const merged of descending) {
                  const insertionIndex =
                    rowIndex === merged.row
                      ? merged.cellIndex + 1
                      : (existingAnchors.find(
                          (anchor) => anchor.col >= merged.col
                        )?.cellIndex ?? nextCells.length);
                  const count =
                    rowIndex === merged.row
                      ? merged.colSpan - 1
                      : merged.colSpan;

                  if (count > 0) {
                    nextCells.splice(
                      insertionIndex,
                      0,
                      ...Array.from({ length: count }, () =>
                        createTableCell(editor, {
                          header: rowHeader,
                          row: rowNode,
                        })
                      )
                    );
                  }
                }

                newRows.push({
                  ...rowNode,
                  children: nextCells,
                });
              }

              replaceTableRowBand(
                tx,
                view.tablePath,
                bandStart,
                bandEnd,
                newRows,
                view.root
              );

              if (view.anchors.length === 1) {
                const first = mergedEntries[0]?.anchor;

                if (first) {
                  const selPath = view.tablePath.concat(
                    first.row,
                    first.cellIndex
                  );

                  tx.selection.set(
                    SelectionApi.grid({
                      anchorCellPath: selPath,
                      focusCellPath: selPath,
                      ...(view.root === undefined ? {} : { root: view.root }),
                    })
                  );
                }
              }

              return true;
            }

            const ops: TableOperation[] = mergedEntries.map(({ anchor }) => ({
              keys: ['colSpan', 'rowSpan'],
              kind: 'unset-node',
              path: view.tablePath.concat(anchor.path),
            }));

            for (const [row, rowMergedAnchors] of insertionsByRow) {
              const rowNode = view.table.children[row] as
                | TableRowElement
                | undefined;

              if (!rowNode) return false;
              const rowHeader = isHeaderTableRow(rowNode);
              const existingAnchors = view.context.grid.anchorsByRow[row] ?? [];
              const descending = [...rowMergedAnchors].sort(
                (left, right) => right.col - left.col
              );

              for (const merged of descending) {
                const insertionIndex =
                  row === merged.row
                    ? merged.cellIndex + 1
                    : (existingAnchors.find(
                        (anchor) => anchor.col >= merged.col
                      )?.cellIndex ?? rowNode.children.length);
                const count =
                  row === merged.row ? merged.colSpan - 1 : merged.colSpan;

                for (let i = 0; i < count; i++) {
                  ops.push({
                    kind: 'insert-node',
                    node: createTableCell(editor, {
                      header: rowHeader,
                      row: rowNode,
                    }),
                    path: view.tablePath.concat(row, insertionIndex),
                  });
                }
              }
            }
            applyTableOperations(tx, ops, {
              root: view.root,
              tablePath: view.tablePath,
            });

            if (view.anchors.length === 1) {
              const firstEntry = mergedEntries[0];

              if (firstEntry) {
                const nextSelPath =
                  tx.nodes.get(firstEntry.key)?.[1] ??
                  view.tablePath.concat(
                    firstEntry.anchor.row,
                    firstEntry.anchor.cellIndex
                  );

                tx.selection.set(
                  SelectionApi.grid({
                    anchorCellPath: nextSelPath,
                    focusCellPath: nextSelPath,
                    ...(view.root === undefined ? {} : { root: view.root }),
                  })
                );
              }
            } else {
              const updatedTableEntry = tx.nodes.get(view.tableKey);
              const updatedGrid =
                updatedTableEntry && ElementApi.isElement(updatedTableEntry[0])
                  ? compileTableGrid(updatedTableEntry[0])
                  : null;
              const startAnchor =
                updatedGrid?.slots[view.bounds.minRow]?.[view.bounds.minCol] ??
                null;
              const endAnchor =
                updatedGrid?.slots[view.bounds.maxRow]?.[view.bounds.maxCol] ??
                null;

              if (updatedTableEntry && startAnchor && endAnchor) {
                tx.selection.set(
                  SelectionApi.grid({
                    anchorCellPath: updatedTableEntry[1].concat(
                      startAnchor.path
                    ),
                    focusCellPath: updatedTableEntry[1].concat(endAnchor.path),
                    ...(view.root === undefined ? {} : { root: view.root }),
                  })
                );
              }
            }

            return true;
          }
        ),
        setCellBackground: txLocate(
          locateAt(0),
          ({ at, color }: TableCellBackgroundOptions): boolean => {
            if (tx.view.isReadOnly()) return false;
            const view = selectionView({ at });

            if (!view) return false;
            let changed = false;

            for (const [cell, path] of view.cellEntries) {
              if ((cell.backgroundColor ?? null) === color) continue;
              if (color === null) {
                tx.nodes.unset(['backgroundColor'], { at: path });
              } else {
                tx.nodes.set({ backgroundColor: color }, { at: path });
              }
              changed = true;
            }

            return changed;
          }
        ),
        setCellVerticalAlign: txLocate(
          locateAt(0),
          ({ at, verticalAlign }: TableCellVerticalAlignOptions): boolean => {
            if (
              verticalAlign !== null &&
              !isTableCellVerticalAlign(verticalAlign)
            ) {
              throw new TypeError(
                "Table cell verticalAlign must be 'top', 'middle', 'bottom', or null."
              );
            }
            if (tx.view.isReadOnly() || isAuthoredPreviewView(activeEditor)) {
              return false;
            }
            const view = selectionView({ at });

            if (!view) return false;
            const authored = getOptionalAuthoredRead(activeEditor);

            if (authored?.gridLocked(view.table)) {
              return false;
            }

            const normalized =
              verticalAlign === null || verticalAlign === 'top'
                ? undefined
                : verticalAlign;
            let changed = false;

            for (const [cell, path] of view.cellEntries) {
              const current =
                cell.verticalAlign === 'middle' ||
                cell.verticalAlign === 'bottom'
                  ? cell.verticalAlign
                  : undefined;

              if (current === normalized) continue;
              if (normalized === undefined) {
                tx.nodes.unset(['verticalAlign'], { at: path });
              } else {
                tx.nodes.set({ verticalAlign: normalized }, { at: path });
              }
              changed = true;
            }

            return changed;
          }
        ),
        setStyle: txLocate(
          locateAt(0),
          (options: TableStyleOptions): boolean => {
            const {
              at,
              borderStyle,
              density,
              layout,
              stickyColumn,
              stickyHeader,
              striped,
            } = options;

            if (
              borderStyle !== undefined &&
              borderStyle !== null &&
              !isTableBorderStyle(borderStyle)
            ) {
              throw new TypeError(
                "Table borderStyle must be 'grid', 'horizontal', 'none', or null."
              );
            }
            if (
              density !== undefined &&
              density !== null &&
              !isTableDensity(density)
            ) {
              throw new TypeError(
                "Table density must be 'comfortable', 'compact', or null."
              );
            }
            if (
              layout !== undefined &&
              layout !== null &&
              !isTableLayout(layout)
            ) {
              throw new TypeError(
                "Table layout must be 'default', 'wide', 'full', or null."
              );
            }
            if (
              stickyColumn !== undefined &&
              typeof stickyColumn !== 'boolean'
            ) {
              throw new TypeError('Table stickyColumn must be a boolean.');
            }
            if (
              stickyHeader !== undefined &&
              typeof stickyHeader !== 'boolean'
            ) {
              throw new TypeError('Table stickyHeader must be a boolean.');
            }
            if (striped !== undefined && typeof striped !== 'boolean') {
              throw new TypeError('Table striped must be a boolean.');
            }
            if (tx.view.isReadOnly() || isAuthoredPreviewView(activeEditor)) {
              return false;
            }
            const resolved = resolveDirectTableTarget(
              tx,
              getTableSchemaTypes(editor, type),
              at
            );

            if (!resolved) return false;
            const [table, tablePath] = resolved.tableEntry;
            const authored = getOptionalAuthoredRead(activeEditor);

            if (authored?.gridLocked(table)) {
              return false;
            }

            const setPatch: Record<string, unknown> = {};
            const unsetKeys: Array<
              | 'borderStyle'
              | 'density'
              | 'layout'
              | 'stickyColumn'
              | 'stickyHeader'
              | 'striped'
            > = [];

            if (borderStyle !== undefined) {
              const next =
                borderStyle === null || borderStyle === 'grid'
                  ? undefined
                  : borderStyle;
              const current =
                table.borderStyle === 'horizontal' ||
                table.borderStyle === 'none'
                  ? table.borderStyle
                  : undefined;

              if (current !== next) {
                if (next === undefined) unsetKeys.push('borderStyle');
                else setPatch.borderStyle = next;
              }
            }
            if (density !== undefined) {
              const next =
                density === null || density === 'comfortable'
                  ? undefined
                  : density;
              const current =
                table.density === 'compact' ? table.density : undefined;

              if (current !== next) {
                if (next === undefined) unsetKeys.push('density');
                else setPatch.density = next;
              }
            }
            if (layout !== undefined) {
              const next =
                layout === null || layout === 'default' ? undefined : layout;
              const current =
                table.layout === 'wide' || table.layout === 'full'
                  ? table.layout
                  : undefined;

              if (current !== next) {
                if (next === undefined) unsetKeys.push('layout');
                else setPatch.layout = next;
              }
            }
            if (striped !== undefined) {
              const current = table.striped === true;

              if (current !== striped) {
                if (striped) setPatch.striped = true;
                else unsetKeys.push('striped');
              }
            }
            if (stickyHeader !== undefined) {
              const current = table.stickyHeader === true;

              if (current !== stickyHeader) {
                if (stickyHeader) setPatch.stickyHeader = true;
                else unsetKeys.push('stickyHeader');
              }
            }
            if (stickyColumn !== undefined) {
              const current = table.stickyColumn === true;

              if (current !== stickyColumn) {
                if (stickyColumn) setPatch.stickyColumn = true;
                else unsetKeys.push('stickyColumn');
              }
            }

            let changed = false;

            if (Object.keys(setPatch).length > 0) {
              tx.nodes.set(setPatch, { at: tablePath });
              changed = true;
            }
            if (unsetKeys.length > 0) {
              tx.nodes.unset(unsetKeys, { at: tablePath });
              changed = true;
            }

            return changed;
          }
        ),
        sortColumn: txLocate(
          locateAt(0),
          (options: TableSortColumnOptions = {}): boolean => {
            const plan = planTableColumnSort(
              activeEditor,
              getTableSchemaTypes(editor, type),
              tx,
              options
            );

            if (!plan || !plan.changed) return false;
            const { desiredKeys, slots, tablePath } = plan;
            const liveTable = tx.nodes.get(tablePath, {
              type: BaseTableSchemaPlugin,
            })?.[0];

            if (!liveTable) return false;
            const liveKeys: Array<string | null> = liveTable.children.map(
              (child) =>
                ElementApi.isElement(child) ? String(tx.key(child)) : null
            );
            for (let index = 0; index < slots.length; index++) {
              const targetSlot = slots[index];
              const desiredKey = desiredKeys[index];

              if (targetSlot === undefined || desiredKey === undefined) {
                continue;
              }
              const currentSlot = liveKeys.indexOf(desiredKey);

              if (currentSlot === -1 || currentSlot === targetSlot) continue;
              tx.nodes.move({
                at: [...tablePath, currentSlot],
                to: [...tablePath, targetSlot],
              });
              const [moved] = liveKeys.splice(currentSlot, 1);

              liveKeys.splice(targetSlot, 0, moved);
              if (currentSlot > targetSlot + 1) {
                tx.nodes.move({
                  at: [...tablePath, targetSlot + 1],
                  to: [...tablePath, currentSlot],
                });
                const [displaced] = liveKeys.splice(targetSlot + 1, 1);

                liveKeys.splice(currentSlot, 0, displaced);
              }
            }

            return true;
          }
        ),
        setBorders: txLocate(
          locateAt(0),
          ({ at, border, value }: TableSetBordersOptions): boolean => {
            if (
              value?.width !== undefined &&
              (!Number.isFinite(value.width) || value.width < 0)
            ) {
              throw new TypeError(
                'Table border width must be a non-negative finite number.'
              );
            }
            if (tx.view.isReadOnly()) return false;
            const view = selectionView({ at });

            return view ? applyBorders(view, border, value) : false;
          }
        ),
        toggleBorders: txLocate(
          locateAt(0),
          ({ at, border }: TableToggleBordersOptions): boolean => {
            if (tx.view.isReadOnly()) return false;
            const view = selectionView({ at });

            if (!view) return false;
            const target = border === 'none' ? 'all' : border;
            const visible = view.anchors.flatMap((anchor) =>
              directionsForBorder(view, anchor, target).map((direction) =>
                edgeVisible(view, anchor, direction)
              )
            );
            const width =
              border === 'none'
                ? visible.every((value) => !value)
                  ? 1
                  : 0
                : visible.every(Boolean)
                  ? 0
                  : 1;

            return applyBorders(view, target, { width }, true);
          }
        ),
        resize: txLocate(
          locateAt(0),
          (options: TableResizeOptions): boolean => {
            if ('rowIndex' in options && options.rowIndex !== undefined) {
              const { at, height, rowIndex } = options;

              if (!Number.isSafeInteger(rowIndex) || rowIndex < 0) {
                throw new TypeError(
                  'Table row index must be a non-negative safe integer.'
                );
              }
              if (!isPositiveFiniteNumber(height)) {
                throw new TypeError(
                  'Table row height must be a positive finite number.'
                );
              }
              if (tx.view.isReadOnly()) return false;
              const entry = resolveTableEntry(at);

              if (!entry) return false;
              const [node, path] = entry;
              const row = node.children[rowIndex];

              if (!ElementApi.isElement(row)) {
                if (rowIndex >= node.children.length) {
                  throw new RangeError(
                    'Table row index exceeds the last table row.'
                  );
                }

                return false;
              }
              if (row.height === height) return false;
              tx.nodes.set({ height }, { at: [...path, rowIndex] });

              return true;
            }

            const { at, columns } = options;

            if (!Array.isArray(columns) || columns.length === 0) {
              throw new TypeError(
                'Horizontal table resize requires at least one column.'
              );
            }
            for (const { colIndex, width } of columns) {
              if (!Number.isSafeInteger(colIndex) || colIndex < 0) {
                throw new TypeError(
                  'Table column index must be a non-negative safe integer.'
                );
              }
              if (!isPositiveFiniteNumber(width)) {
                throw new TypeError(
                  'Table column width must be a positive finite number.'
                );
              }
            }
            if (tx.view.isReadOnly()) return false;
            const entry = resolveTableEntry(at);

            if (!entry) return false;
            const [node, path] = entry;
            const columnCount = getTableColumnCount(node);
            const current = getTableColumnSizes(node);
            const columnWidths = Array.from(
              { length: columnCount },
              (_, index): number | null => current?.[index] ?? null
            );

            for (const { colIndex, width } of columns) {
              if (colIndex >= columnCount) {
                throw new RangeError(
                  'Table column index exceeds the last table column.'
                );
              }
              columnWidths[colIndex] = width;
            }
            const widthsChanged =
              JSON.stringify(current ?? []) !== JSON.stringify(columnWidths);

            if (!widthsChanged) return false;
            tx.nodes.set({ columnWidths }, { at: path });

            return true;
          }
        ),
        select: txSelection((options: TableSelectOptions): boolean => {
          const cellType = activeEditor.plugin(BaseTableCellPlugin).schema.type;
          const rowType = activeEditor.plugin(BaseTableRowPlugin).schema.type;
          const isTablePart = (node: Element) =>
            node.type === cellType ||
            node.type === rowType ||
            node.type === type;
          const resolveEntry = (
            target: TableNodeTarget | undefined
          ): { entry: ElementEntry; root: string } | null => {
            if (target === undefined) {
              const current = tx.selection();

              if (!current) return null;
              const selectedNodes = tx.selection.nodes();
              const firstSelected = selectedNodes[0];

              if (
                firstSelected &&
                ElementApi.isElement(firstSelected[0]) &&
                isTablePart(firstSelected[0])
              ) {
                return {
                  entry: [firstSelected[0], firstSelected[1]],
                  root: resolveLocationRoot(activeEditor, firstSelected[0]),
                };
              }

              const at = firstSelected ? firstSelected[0] : current.anchor;
              const cell = tx.nodes.above({ at, type: BaseTableCellPlugin });

              if (cell) {
                return {
                  entry: cell,
                  root: resolveLocationRoot(activeEditor, cell[0]),
                };
              }
              const row = tx.nodes.above({ at, type: BaseTableRowPlugin });

              if (row) {
                return {
                  entry: row,
                  root: resolveLocationRoot(activeEditor, row[0]),
                };
              }
              const table = tx.nodes.above({
                at,
                type: BaseTableSchemaPlugin,
              });

              return table
                ? {
                    entry: table,
                    root: resolveLocationRoot(activeEditor, table[0]),
                  }
                : null;
            }

            const direct = tx.nodes.get(target, {
              match: ElementApi.isElement,
            });

            if (direct && isTablePart(direct[0])) {
              return {
                entry: direct,
                root: resolveLocationRoot(activeEditor, direct[0]),
              };
            }

            const cell = tx.nodes.above({
              at: target,
              type: BaseTableCellPlugin,
            });

            if (cell) {
              return {
                entry: cell,
                root: resolveLocationRoot(activeEditor, cell[0]),
              };
            }
            const row = tx.nodes.above({
              at: target,
              type: BaseTableRowPlugin,
            });

            if (row) {
              return {
                entry: row,
                root: resolveLocationRoot(activeEditor, row[0]),
              };
            }
            const table = tx.nodes.above({
              at: target,
              type: BaseTableSchemaPlugin,
            });

            return table
              ? {
                  entry: table,
                  root: resolveLocationRoot(activeEditor, table[0]),
                }
              : null;
          };
          const resolveEnclosingTable = (entry: ElementEntry) => {
            if (entry[0].type === type) return entry;

            return (
              tx.nodes.above({
                at: entry[0],
                type: BaseTableSchemaPlugin,
              }) ?? null
            );
          };
          const commitAnchors = (
            tableContext: TableContext,
            tablePath: Path,
            anchors: readonly TableGridAnchor[],
            anchorCell: TableGridAnchor,
            focusCell: TableGridAnchor,
            root?: string
          ) => {
            if (anchors.length === 0) return false;
            const publicRoot = root && root !== 'main' ? root : undefined;
            const nextSelection = createTableCellSelection(
              tableContext,
              tablePath,
              anchors,
              anchorCell,
              focusCell,
              publicRoot
            );

            if (!nextSelection) return false;

            if (publicRoot === undefined && tx.view.root() !== undefined) {
              const owner = getEditorRuntimeOwner(activeEditor);
              const ownerTx = getActiveEditorTransaction(owner) ?? tx;

              withEditorUpdateRootScope(owner, 'main', () => {
                ownerTx.selection.set(nextSelection);
              });
            } else {
              tx.selection.set(nextSelection);
            }

            return true;
          };

          if ('anchor' in options && options.anchor !== undefined) {
            const anchorResolved = resolveEntry(options.anchor);
            const focusResolved = resolveEntry(options.focus);

            if (!anchorResolved || !focusResolved) return false;
            if (anchorResolved.root !== focusResolved.root) return false;
            if (
              anchorResolved.entry[0].type !== cellType ||
              focusResolved.entry[0].type !== cellType
            ) {
              return false;
            }

            const anchorTable = resolveEnclosingTable(anchorResolved.entry);
            const focusTable = resolveEnclosingTable(focusResolved.entry);

            if (
              !anchorTable ||
              !focusTable ||
              !PathApi.equals(anchorTable[1], focusTable[1])
            ) {
              return false;
            }

            const tableContext = createDetachedTableContext(
              anchorTable[0],
              anchorTable[1]
            );
            const anchorCell = tableContext.anchorAtPath(
              anchorResolved.entry[1]
            );
            const focusCell = tableContext.anchorAtPath(focusResolved.entry[1]);

            if (!anchorCell || !focusCell) return false;

            const { anchors } = selectTableBounds(tableContext, {
              maxCol: Math.max(
                anchorCell.col + anchorCell.colSpan - 1,
                focusCell.col + focusCell.colSpan - 1
              ),
              maxRow: Math.max(
                anchorCell.row + anchorCell.rowSpan - 1,
                focusCell.row + focusCell.rowSpan - 1
              ),
              minCol: Math.min(anchorCell.col, focusCell.col),
              minRow: Math.min(anchorCell.row, focusCell.row),
            });

            return commitAnchors(
              tableContext,
              anchorTable[1],
              anchors,
              anchorCell,
              focusCell,
              anchorResolved.root
            );
          }

          if ('colIndex' in options && options.colIndex !== undefined) {
            if (
              !Number.isSafeInteger(options.colIndex) ||
              options.colIndex < 0
            ) {
              throw new TypeError(
                'Table column index must be a non-negative safe integer.'
              );
            }
            const resolved = resolveEntry(options.at);
            const tableEntry =
              resolved && resolveEnclosingTable(resolved.entry);
            const tableContext =
              tableEntry &&
              createDetachedTableContext(tableEntry[0], tableEntry[1]);

            if (
              !tableContext ||
              tableContext.grid.height === 0 ||
              options.colIndex >= tableContext.grid.width
            ) {
              return false;
            }

            const { anchors } = selectTableBounds(tableContext, {
              maxCol: options.colIndex,
              maxRow: tableContext.grid.height - 1,
              minCol: options.colIndex,
              minRow: 0,
            });
            const first = anchors[0];
            const last = anchors.at(-1);

            return first && last
              ? commitAnchors(
                  tableContext,
                  tableEntry[1],
                  anchors,
                  first,
                  last,
                  resolved?.root
                )
              : false;
          }

          if ('rowIndex' in options && options.rowIndex !== undefined) {
            if (
              !Number.isSafeInteger(options.rowIndex) ||
              options.rowIndex < 0
            ) {
              throw new TypeError(
                'Table row index must be a non-negative safe integer.'
              );
            }
            const resolved = resolveEntry(options.at);
            const tableEntry =
              resolved && resolveEnclosingTable(resolved.entry);
            const tableContext =
              tableEntry &&
              createDetachedTableContext(tableEntry[0], tableEntry[1]);

            if (
              !tableContext ||
              tableContext.grid.width === 0 ||
              options.rowIndex >= tableContext.grid.height
            ) {
              return false;
            }

            const { anchors } = selectTableBounds(tableContext, {
              maxCol: tableContext.grid.width - 1,
              maxRow: options.rowIndex,
              minCol: 0,
              minRow: options.rowIndex,
            });
            const first = anchors[0];
            const last = anchors.at(-1);

            return first && last
              ? commitAnchors(
                  tableContext,
                  tableEntry[1],
                  anchors,
                  first,
                  last,
                  resolved?.root
                )
              : false;
          }

          if (
            options.scope !== 'cell' &&
            options.scope !== 'column' &&
            options.scope !== 'row' &&
            options.scope !== 'table'
          ) {
            throw new TypeError(
              'Table select scope must be "cell", "column", "row", or "table".'
            );
          }

          const resolved = resolveEntry(options.at);
          const tableEntry = resolved && resolveEnclosingTable(resolved.entry);
          const tableContext =
            tableEntry &&
            createDetachedTableContext(tableEntry[0], tableEntry[1]);

          if (!tableContext || tableContext.grid.anchors.length === 0) {
            return false;
          }

          if (options.scope === 'table') {
            const first = tableContext.grid.anchors[0];
            const last = tableContext.grid.anchors.at(-1);

            return first && last
              ? commitAnchors(
                  tableContext,
                  tableEntry[1],
                  tableContext.grid.anchors,
                  first,
                  last,
                  resolved?.root
                )
              : false;
          }

          const [targetNode, targetPath] = resolved.entry;

          if (options.scope === 'row' && targetNode.type === rowType) {
            const rowIndex = targetPath.at(-1);

            if (
              rowIndex === undefined ||
              rowIndex < 0 ||
              rowIndex >= tableContext.grid.height
            ) {
              return false;
            }

            const { anchors } = selectTableBounds(tableContext, {
              maxCol: tableContext.grid.width - 1,
              maxRow: rowIndex,
              minCol: 0,
              minRow: rowIndex,
            });
            const first = anchors[0];
            const last = anchors.at(-1);

            return first && last
              ? commitAnchors(
                  tableContext,
                  tableEntry[1],
                  anchors,
                  first,
                  last,
                  resolved.root
                )
              : false;
          }

          const cellAnchor =
            targetNode.type === cellType
              ? tableContext.anchorAtPath(targetPath)
              : undefined;

          if (!cellAnchor) return false;

          if (options.scope === 'cell') {
            return commitAnchors(
              tableContext,
              tableEntry[1],
              [cellAnchor],
              cellAnchor,
              cellAnchor,
              resolved.root
            );
          }

          const initialBounds =
            options.scope === 'row'
              ? {
                  maxCol: tableContext.grid.width - 1,
                  maxRow: cellAnchor.row + cellAnchor.rowSpan - 1,
                  minCol: 0,
                  minRow: cellAnchor.row,
                }
              : {
                  maxCol: cellAnchor.col + cellAnchor.colSpan - 1,
                  maxRow: tableContext.grid.height - 1,
                  minCol: cellAnchor.col,
                  minRow: 0,
                };
          const { anchors } = selectTableBounds(tableContext, initialBounds);
          const first = anchors[0];
          const last = anchors.at(-1);

          return first && last
            ? commitAnchors(
                tableContext,
                tableEntry[1],
                anchors,
                first,
                last,
                resolved.root
              )
            : false;
        }),
        moveColumn: txLocate(
          locateAt(0),
          (options: TableAxisMoveOptions): boolean => {
            const plan = planTableColumnMove(
              activeEditor,
              getTableSchemaTypes(editor, type),
              tx,
              options
            );

            if (!plan) return false;
            for (const { dstIndex, rowPath, srcIndex } of plan.moves) {
              if (srcIndex !== dstIndex) {
                tx.nodes.move({
                  at: [...rowPath, srcIndex],
                  to: [...rowPath, dstIndex],
                });
              }
            }
            if (plan.nextWidths) {
              tx.nodes.set(
                { columnWidths: plan.nextWidths },
                { at: plan.tablePath }
              );
            }

            return true;
          }
        ),
        moveRow: txLocate(
          locateAt(0),
          (options: TableAxisMoveOptions): boolean => {
            const plan = planTableRowMove(
              activeEditor,
              getTableSchemaTypes(editor, type),
              tx,
              options
            );

            if (!plan) return false;
            tx.nodes.move({ at: plan.fromPath, to: plan.toPath });

            return true;
          }
        ),
        toggleHeader: txLocate(
          locateAt(0),
          (options: TableToggleHeaderOptions): boolean => {
            if (tx.view.isReadOnly() || isAuthoredPreviewView(activeEditor)) {
              return false;
            }
            const resolved = resolveHeaderTarget(
              tx,
              getTableSchemaTypes(editor, type),
              options
            );

            if (!resolved) return false;
            const authored = getOptionalAuthoredRead(activeEditor);

            if (authored?.gridLocked(resolved.table)) {
              return false;
            }
            const allHeader = resolved.entries.every(
              ([cell]) => cell.header === true
            );
            const nextHeader = options.header ?? !allHeader;
            let changed = false;

            for (const [cell, path] of resolved.entries) {
              if ((cell.header === true) === nextHeader) continue;
              if (nextHeader) {
                tx.nodes.set({ header: true }, { at: path });
              } else {
                tx.nodes.unset(['header'], { at: path });
              }
              changed = true;
            }

            return changed;
          }
        ),
        clearCells: txLocate(
          locateAt(0),
          (options: TableTargetOptions = {}): boolean => {
            if (tx.view.isReadOnly() || isAuthoredPreviewView(activeEditor)) {
              return false;
            }
            const view = selectionView(options);

            if (!view || view.cellEntries.length === 0) return false;
            const changed = clearTableCellEntries(
              editor,
              tx,
              view.cellEntries,
              false,
              view.root
            );

            if (changed && options.at === undefined && view.selectsCells) {
              setTableCellNodeSelection(tx, view);
            }

            return changed;
          }
        ),
        duplicateRow: txLocate(
          locateAt(0),
          (options: TableAxisDuplicateOptions = {}): boolean => {
            if (tx.view.isReadOnly() || isAuthoredPreviewView(activeEditor)) {
              return false;
            }
            const view = selectionView(options);

            if (!view || view.grid.problems.length > 0) return false;
            const authored = getOptionalAuthoredRead(activeEditor);

            if (authored?.gridLocked(view.table)) {
              return false;
            }

            const { maxRow, minRow } = view.bounds;

            if (
              view.grid.anchors.some(
                (anchor) =>
                  (anchor.row < minRow &&
                    anchor.row + anchor.rowSpan - 1 >= minRow) ||
                  (anchor.row <= maxRow &&
                    anchor.row + anchor.rowSpan - 1 > maxRow)
              )
            ) {
              return false;
            }

            const rowPaths: Path[] = [];

            for (let row = minRow; row <= maxRow; row++) {
              rowPaths.push([...view.tablePath, row]);
            }
            const [firstRowPath, ...restRowPaths] = rowPaths;

            if (!firstRowPath) return false;
            const beforeCount = view.table.children.length;

            tx.blocks.duplicate({
              at: SelectionApi.nodes([firstRowPath, ...restRowPaths], {
                mode: 'block',
                ...(view.root === undefined ? {} : { root: view.root }),
              }),
              select: false,
              type: editor.plugin(BaseTableRowPlugin).schema.type,
            });
            const updatedTable = tx.nodes.get(view.tablePath, {
              type: BaseTableSchemaPlugin,
            })?.[0];

            if (!updatedTable || updatedTable.children.length <= beforeCount) {
              return false;
            }
            if (options.select) {
              const insertedFirstPath = [...view.tablePath, maxRow + 1, 0];
              const start = tx.points.start(insertedFirstPath);

              if (start) tx.selection.set(start);
            }

            return true;
          }
        ),
        duplicateColumn: txLocate(
          locateAt(0),
          (options: TableAxisDuplicateOptions = {}): boolean => {
            if (tx.view.isReadOnly() || isAuthoredPreviewView(activeEditor)) {
              return false;
            }
            const view = selectionView(options);

            if (!view || view.grid.problems.length > 0) return false;
            const authored = getOptionalAuthoredRead(activeEditor);

            if (authored?.gridLocked(view.table)) {
              return false;
            }

            const { maxCol, minCol } = view.bounds;

            if (
              view.grid.anchors.some(
                (anchor) =>
                  (anchor.col < minCol &&
                    anchor.col + anchor.colSpan - 1 >= minCol) ||
                  (anchor.col <= maxCol &&
                    anchor.col + anchor.colSpan - 1 > maxCol)
              )
            ) {
              return false;
            }

            let insertedAny = false;

            for (let row = 0; row < view.grid.height; row++) {
              const rowAnchors = (view.grid.anchorsByRow[row] ?? []).filter(
                (anchor) =>
                  anchor.col >= minCol &&
                  anchor.col + anchor.colSpan - 1 <= maxCol
              );

              if (rowAnchors.length === 0) continue;
              const cellPaths = rowAnchors.map((anchor) =>
                view.tablePath.concat(anchor.path)
              );
              const [firstCellPath, ...restCellPaths] = cellPaths;

              if (!firstCellPath) continue;
              const rowPath = [...view.tablePath, row];
              const beforeRowLength =
                tx.nodes.get(rowPath, { type: BaseTableRowPlugin })?.[0]
                  .children.length ?? 0;

              tx.blocks.duplicate({
                at: SelectionApi.nodes([firstCellPath, ...restCellPaths], {
                  mode: 'block',
                  ...(view.root === undefined ? {} : { root: view.root }),
                }),
                select: false,
                type: editor.plugin(BaseTableCellPlugin).schema.type,
              });
              const afterRowLength =
                tx.nodes.get(rowPath, { type: BaseTableRowPlugin })?.[0]
                  .children.length ?? 0;

              if (afterRowLength > beforeRowLength) insertedAny = true;
            }

            if (!insertedAny) return false;

            const currentWidths = getTableColumnSizes(view.table);

            if (currentWidths) {
              const normalized = Array.from(
                { length: view.grid.width },
                (_, index): number | null => currentWidths[index] ?? null
              );
              const duplicatedSlice = normalized.slice(minCol, maxCol + 1);
              const nextWidths = [
                ...normalized.slice(0, maxCol + 1),
                ...duplicatedSlice,
                ...normalized.slice(maxCol + 1),
              ];

              tx.nodes.set(
                { columnWidths: nextWidths },
                { at: view.tablePath }
              );
            }

            if (options.select) {
              const updatedTable = tx.nodes.get(view.tablePath, {
                type: BaseTableSchemaPlugin,
              })?.[0];

              if (updatedTable) {
                const nextGrid = compileTableGrid(updatedTable);
                const insertedAnchor =
                  nextGrid.slots[view.bounds.minRow]?.[maxCol + 1];

                if (insertedAnchor) {
                  const start = tx.points.start(
                    view.tablePath.concat(insertedAnchor.path)
                  );

                  if (start) tx.selection.set(start);
                }
              }
            }

            return true;
          }
        ),
        distributeColumns: txLocate(
          locateAt(0),
          (options: TableDistributeColumnsOptions = {}): boolean => {
            const { at, width } = options;

            if (
              width !== undefined &&
              width !== null &&
              !isPositiveFiniteNumber(width)
            ) {
              throw new TypeError(
                'Table distribute width must be null, undefined, or a positive finite number.'
              );
            }
            if (tx.view.isReadOnly() || isAuthoredPreviewView(activeEditor)) {
              return false;
            }
            const resolved = resolveDirectTableTarget(
              tx,
              getTableSchemaTypes(editor, type),
              at
            );

            if (!resolved) return false;
            const [table, tablePath] = resolved.tableEntry;
            const authored = getOptionalAuthoredRead(activeEditor);

            if (authored?.gridLocked(table)) {
              return false;
            }
            const columnCount = getTableColumnCount(table);

            if (columnCount === 0) return false;
            const { defaultTableWidth, minColumnWidth } = store.get();
            const targetWidth = width === undefined ? defaultTableWidth : width;

            if (targetWidth === null) {
              const current = getTableColumnSizes(table);

              if (!current || !current.some((size) => size !== null)) {
                return false;
              }
              tx.nodes.unset('columnWidths', { at: tablePath });

              return true;
            }

            const nextWidths = computeEqualColumnWidths(
              columnCount,
              targetWidth,
              minColumnWidth
            );
            const current = getTableColumnSizes(table);

            if (
              current &&
              current.length === nextWidths.length &&
              nextWidths.every((size, index) => current[index] === size)
            ) {
              return false;
            }
            tx.nodes.set({ columnWidths: nextWidths }, { at: tablePath });

            return true;
          }
        ),
      };
    },
  })
  .extend({
    corrections: [
      {
        event: 'content',
        query: { type: PLUGINS.table },
        correct({ editor, entry, tx }) {
          const tableType = editor.plugin(BaseTableSchemaPlugin).schema.type;
          const [node, path] = entry;

          if (!ElementApi.isElement(node)) {
            return;
          }

          if (node.type === tableType) {
            const table = node;

            if (PROVEN_CLEAN_TABLES.has(table)) {
              return;
            }

            const previousClean = getPreviousCleanTable(table);

            if (
              previousClean &&
              matchesCleanRectangularTable(
                previousClean,
                table,
                tx.nodes.isContent
              )
            ) {
              PROVEN_CLEAN_TABLES.add(table);
              recordCleanRectangularTable(table);
              return;
            }

            if (isCleanRectangularTable(table, tx.nodes.isContent)) {
              if (!hasAuthoredTableStructure(table)) {
                PROVEN_CLEAN_TABLES.add(table);
                recordCleanRectangularTable(table);
              }
              return;
            }

            const planRepair = (target: Element) =>
              planTableMutation(createDetachedTableContext(target, path), {
                createCell: ({ children, header, sourceRow }) =>
                  createTableCell(editor, {
                    children: children ? [...children] : undefined,
                    header,
                    row: sourceRow,
                  }),
                kind: 'repair',
              });
            const content = contentTable(table, tx.nodes.isContent);

            if (
              content === table &&
              compileTableGrid(table).problems.length === 0
            ) {
              return;
            }

            // Rows and cells a pending suggestion deletes stay until it is
            // decided, so only a table whose remaining content is broken needs
            // a repair.
            if (content !== table) {
              const proposed = planRepair(content);

              if (
                proposed.kind === 'plan' &&
                proposed.operations.length === 0
              ) {
                return;
              }
            }

            const repair = planRepair(table);

            if (repair.kind !== 'plan') {
              editor
                .plugin(DebugPlugin)
                .api.warn(
                  `Table correction rejected: ${repair.kind}.`,
                  'TABLE_MUTATION_DIAGNOSTIC',
                  repair
                );
              return;
            }

            if (repair.operations.length > 0) {
              applyTableMutationPlan(tx, repair, {
                batchCellOps: !isAuthoredProposeActive(editor),
                tablePath: path,
              });
            }
          }
        },
      },
    ],
  })
  .extend({
    readMiddleware: ({ around }) => [
      around(editorReads.slice.get, ({ input, next, state }) => {
        const editor = getPlateStateViewEditor(state) as Editor;
        const cellType = editor.plugin(BaseTableCellPlugin).schema.type;
        const tableType = editor.plugin(BaseTableSchemaPlugin).schema.type;
        const slice = next();
        const view = readTableSelection(state, {
          at: input.options.at,
          cellTypes: [cellType],
          tableType,
        });
        const hasNodeSelection =
          SelectionApi.isNode(input.options.at) ||
          SelectionApi.isGrid(input.options.at) ||
          (input.options.at === undefined &&
            state.selection.nodes().length > 0);

        return hasNodeSelection && view && view.anchors.length > 1
          ? projectTableSelectionSlice(editor, slice, view)
          : slice;
      }),
      around(editorReads.slice.export, ({ input, next, state }) => {
        const slice = next();

        if (input.source === 'assembled') return slice;

        const editor = getPlateStateViewEditor(state) as Editor;
        const cellType = editor.plugin(BaseTableCellPlugin).schema.type;
        const tableType = editor.plugin(BaseTableSchemaPlugin).schema.type;
        const rowType = editor.plugin(BaseTableRowPlugin).schema.type;
        const isDirectPartSlice =
          slice.content.length > 0 &&
          slice.content.every(
            (node) =>
              ElementApi.isElement(node) &&
              (node.type === rowType || node.type === cellType)
          );

        const exportTarget = input.options.at ?? state.selection.value();
        const isGridOrNodeTarget =
          SelectionApi.isNode(exportTarget) ||
          SelectionApi.isGrid(exportTarget);

        if (isDirectPartSlice && isGridOrNodeTarget) {
          const paragraphType = editor.plugin(BaseParagraphPlugin).schema.type;
          const targetRoot = SelectionApi.root(exportTarget);
          const rootChildren =
            targetRoot === undefined
              ? null
              : readNamedRootChildren(editor.read.value().roots, targetRoot);
          const livePaths = SelectionApi.isNode(exportTarget)
            ? exportTarget.paths
            : (readTableSelection(state, {
                at: exportTarget,
                cellTypes: [cellType],
                tableType,
              })?.cellEntries.map(([, cellPath]) => cellPath) ?? []);
          const filterDeleted = (
            live: Descendant,
            copied: Descendant
          ): Descendant | null => {
            if (!state.nodes.isContent(live)) return null;
            if (!ElementApi.isElement(live) || !ElementApi.isElement(copied)) {
              return copied;
            }
            if (live.children.length !== copied.children.length) {
              return copied;
            }
            const nextChildren: Descendant[] = [];
            let changed = false;

            for (let index = 0; index < live.children.length; index++) {
              const filtered = filterDeleted(
                live.children[index],
                copied.children[index]
              );

              if (filtered === null) {
                changed = true;
                continue;
              }
              if (filtered !== copied.children[index]) changed = true;
              nextChildren.push(filtered);
            }

            if (!changed) return copied;
            if (nextChildren.length === 0) {
              if (copied.type === cellType) {
                return {
                  ...copied,
                  children: [{ children: [{ text: '' }], type: paragraphType }],
                };
              }

              return { ...copied, children: [{ text: '' }] };
            }

            return { ...copied, children: nextChildren };
          };
          const liveNodes = livePaths.map((path) =>
            rootChildren
              ? getNodeAtPath(rootChildren, path)
              : state.nodes.get(path)?.[0]
          );
          let changed = false;
          const cleaned = slice.content.map((copied, index) => {
            const live = liveNodes[index];
            const pruned =
              live && ElementApi.isElement(live)
                ? (filterDeleted(live, copied) ?? copied)
                : copied;
            const restored = restoreLiveNestedTableWidths(
              editor,
              tableType,
              pruned
            );

            if (restored !== copied) changed = true;

            return restored;
          });

          return changed
            ? ContentSlice.withContent(slice, cleaned, { open: 'closed' })
            : slice;
        }

        const view = readTableSelection(state, {
          at: input.options.at,
          cellTypes: [cellType],
          tableType,
        });
        const hasNodeSelection =
          SelectionApi.isNode(input.options.at) ||
          SelectionApi.isGrid(input.options.at) ||
          (input.options.at === undefined &&
            state.selection.nodes().length > 0);

        if (view && view.anchors.length > 1) {
          return projectTableSelectionSlice(editor, slice, view, {
            cellType,
            isContent: (node) => state.nodes.isContent(node),
            paragraphType: editor.plugin(BaseParagraphPlugin).schema.type,
          });
        }

        let baseSlice = slice;
        let unwrapped = false;

        if (view && !hasNodeSelection) {
          const table =
            slice.content.length === 1 &&
            ElementApi.isElement(slice.content[0]) &&
            slice.content[0].type === tableType
              ? slice.content[0]
              : null;
          const row =
            table?.children.length === 1 &&
            ElementApi.isElement(table.children[0])
              ? table.children[0]
              : null;
          const cell =
            row?.children.length === 1 && ElementApi.isElement(row.children[0])
              ? row.children[0]
              : null;

          if (cell) {
            baseSlice = ContentSlice.withContent(slice, cell.children, {
              open: 'closed',
            });
            unwrapped = true;
          }
        }

        const target = input.options.at ?? state.selection.value();
        const range = target && RangeApi.isRange(target) ? target : null;
        const liveTables: LiveTableEntry[] = [];

        if (target && SelectionApi.isGrid(target)) {
          const targetRoot = SelectionApi.root(target);
          const rootChildren =
            targetRoot === undefined
              ? null
              : readNamedRootChildren(editor.read.value().roots, targetRoot);
          const resolvedGrid = state.selection.grid(target);
          const paths = resolvedGrid
            ? resolvedGrid.cellPaths
            : [target.anchorCellPath, target.focusCellPath];

          for (const path of paths) {
            const node = rootChildren
              ? getNodeAtPath(rootChildren, path)
              : state.nodes.get(path)?.[0];

            if (node) {
              collectLiveTables(node, path, tableType, liveTables);
            }
          }
        } else if (target && SelectionApi.isNode(target)) {
          const targetRoot = SelectionApi.root(target);
          const rootChildren =
            targetRoot === undefined
              ? null
              : readNamedRootChildren(editor.read.value().roots, targetRoot);

          for (const path of target.paths) {
            const node = rootChildren
              ? getNodeAtPath(rootChildren, path)
              : state.nodes.get(path)?.[0];

            if (node) {
              collectLiveTables(node, path, tableType, liveTables);
            }
          }
        } else if (target && SelectionApi.isMultiRange(target)) {
          for (const member of target.ranges) {
            const [start, end] = RangeApi.edges(member);

            for (const [node, path] of state.nodes.entries({
              at: member,
              type: tableType,
            })) {
              if (
                PathApi.isAncestor(path, start.path) &&
                PathApi.isAncestor(path, end.path)
              ) {
                continue;
              }
              liveTables.push({ node, path });
            }
          }
        } else if (range) {
          const [start, end] = RangeApi.edges(range);

          for (const [node, path] of state.nodes.entries({
            at: range,
            type: tableType,
          })) {
            if (
              PathApi.isAncestor(path, start.path) &&
              PathApi.isAncestor(path, end.path)
            ) {
              continue;
            }
            liveTables.push({ node, path });
          }
        }

        if (
          !liveTables.some(({ node }) => getColumnWidthsWrite(editor, node))
        ) {
          return baseSlice;
        }

        const restored = restoreShownTableColumnWidths(
          editor,
          tableType,
          baseSlice.content,
          liveTables,
          range
        );

        return restored === baseSlice.content
          ? baseSlice
          : ContentSlice.withContent(baseSlice, restored, {
              open: unwrapped ? 'closed' : 'preserve',
            });
      }),
    ],
  })
  .extend({
    dataTransferFormats: [
      {
        accept: ({ data, snapshot, state }) => {
          if (
            snapshot.getData('text/html') ||
            snapshot.getData('text/markdown') ||
            snapshot.files.length > 0 ||
            !data.includes('\t') ||
            readVSCodeLanguage(snapshot) === 'markdown' ||
            isPlainTextPasteTarget(state)
          ) {
            return false;
          }

          const editor = getPlateStateViewEditor(state) as Editor;
          const view = readTableSelection(state, {
            cellTypes: [editor.plugin(BaseTableCellPlugin).schema.type],
            tableType: editor.plugin(BaseTableSchemaPlugin).schema.type,
          });

          if (view && view.anchors.length > 1) {
            return isRectangularTableSelection(view);
          }
          if (view && blocksImplicitTableCellPaste(editor, view.table)) {
            return false;
          }

          return parseImplicitTabSeparatedTable(data) !== null;
        },
        decode: ({ data, report, state }) => {
          const editor = getPlateStateViewEditor(state) as Editor;
          const tableType = editor.plugin(BaseTableSchemaPlugin).schema.type;
          const view = readTableSelection(state, {
            cellTypes: [editor.plugin(BaseTableCellPlugin).schema.type],
            tableType,
          });

          if (view && view.anchors.length > 1) {
            if (!isRectangularTableSelection(view)) return null;

            const rows = parseTabSeparated(data);
            const height = Math.min(
              rows.length,
              view.bounds.maxRow - view.bounds.minRow + 1
            );
            const width = Math.min(
              rows.reduce((widest, row) => Math.max(widest, row.length), 0),
              view.bounds.maxCol - view.bounds.minCol + 1
            );
            let dropped = 0;

            for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
              const row = rows[rowIndex];
              const startCol = rowIndex < height ? width : 0;

              for (let col = startCol; col < row.length; col += 1) {
                if (row[col]) dropped += 1;
              }
            }

            if (dropped > 0) {
              report({
                impact: 'lossy',
                message: `Left out ${dropped} pasted ${dropped === 1 ? 'field' : 'fields'} that do not fit the selected cells.`,
              });
            }

            return buildTabularTableSlice(
              editor,
              tableType,
              rows,
              height,
              width
            );
          }
          if (view && blocksImplicitTableCellPaste(editor, view.table)) {
            return null;
          }

          const rows = parseImplicitTabSeparatedTable(data);

          if (!rows) return null;

          return buildTabularTableSlice(
            editor,
            tableType,
            rows,
            rows.length,
            rows[0].length
          );
        },
        mimeType: 'text/plain',
        priority: 30,
      },
    ],
    commands: ({ around, handle }) => [
      around(domCommands.insertData, ({ input, next, state }) => {
        if (isPlainTextPasteTarget(state)) return next();

        const editor = getPlateStateViewEditor(state) as Editor;
        const tableType = editor.plugin(BaseTableSchemaPlugin).schema.type;
        const exact = editor.api.dom.clipboard.readSlice(input);
        const view = readTableSelection(state, {
          cellTypes: [editor.plugin(BaseTableCellPlugin).schema.type],
          tableType,
        });
        const hasStructuralTarget = (view?.anchors.length ?? 0) > 1;

        if (hasStructuralTarget && exact.kind === 'invalid') {
          editor
            .plugin(DebugPlugin)
            .api.warn(
              'Table paste rejected: invalid-source.',
              'TABLE_MUTATION_DIAGNOSTIC',
              { kind: 'invalid-source', reason: 'malformed-exact' }
            );

          return state.transaction(() => {});
        }
        if (exact.kind === 'slice') {
          const table = getTablePasteElement(exact.slice, {
            tableType,
          });

          if (table) {
            const grid = compileTableGrid(table);

            if (
              grid.height === 0 ||
              grid.width === 0 ||
              grid.anchors.length === 0
            ) {
              editor
                .plugin(DebugPlugin)
                .api.warn(
                  'Table paste rejected: invalid-source.',
                  'TABLE_MUTATION_DIAGNOSTIC',
                  { kind: 'invalid-source', reason: 'empty' }
                );

              return state.transaction(() => {});
            }
          }
        }

        return next();
      }),
      handle(editorCommands.delete, ({ state }) => {
        const selectionValue = state.selection.value();

        if (
          !selectionValue ||
          (state.selection.nodeMode() === null &&
            !SelectionApi.isGrid(selectionValue))
        ) {
          return false;
        }

        return clearEditableTableSelection(state);
      }),
      handle(editorCommands.deleteSlice, ({ input, state }) => {
        if (isCollapsedTextTableTarget(state, input.at)) {
          return false;
        }

        return clearEditableTableSelection(state, input.at);
      }),
      around(editorCommands.replaceSlice, ({ input, state, next }) => {
        if (isPlainTextPasteTarget(state, input.options?.at)) return next();

        const editor = getPlateStateViewEditor(state) as Editor;
        const tablePlugin = editor.plugin(BaseTableSchemaPlugin);
        const tableType = tablePlugin.schema.type;
        const { slice } = input;
        const rejectTablePaste = (diagnostic: TablePasteDiagnostic): false => {
          editor
            .plugin(DebugPlugin)
            .api.warn(
              `Table paste rejected: ${diagnostic.kind}.`,
              'TABLE_MUTATION_DIAGNOSTIC',
              diagnostic
            );

          return false;
        };

        const view = readTableSelection(state, {
          at: input.options?.at,
          cellTypes: [editor.plugin(BaseTableCellPlugin).schema.type],
          tableType,
        });

        if (!view) return next();

        const fillBounds =
          view.anchors.length > 1 && isRectangularTableSelection(view)
            ? view.bounds
            : undefined;
        const { endMatter, flow } = splitTopLevelEndMatter(
          slice,
          getCompiledEditorSchema(editor)
        );
        const isVoid = (node: Element) => state.schema.isVoid(node);
        const prepared = prepareTablePaste(flow, {
          createCell: ({ children, header, sourceRow }) =>
            createTableCell(editor, {
              children: children ? [...children] : undefined,
              header,
              row: sourceRow,
            }),
          createRow: () => createTableRow(editor, { columns: 0 }),
          isVoid,
          ...(fillBounds
            ? {
                maxHeight: fillBounds.maxRow - fillBounds.minRow + 1,
                maxWidth: fillBounds.maxCol - fillBounds.minCol + 1,
              }
            : {}),
          tableType,
        });

        if (prepared === null) {
          if (!view.selectsCells) return next();
          let fitted = false;
          const transaction = state.transaction(() => {
            fitted = fitSlicePlacements(editor, slice, {
              copies: 'each',
              placements: view.cellEntries.map(([, path]) => ({
                at: path,
                content: slice.content,
              })),
            });
          });

          return fitted
            ? transaction
            : rejectTablePaste({
                kind: 'invalid-source',
                reason: 'content-rejected',
              });
        }
        if ('kind' in prepared) return rejectTablePaste(prepared);
        if (view.anchors.length > 1 && !isRectangularTableSelection(view)) {
          return rejectTablePaste({
            kind: 'invalid-target',
            reason: 'shape-mismatch',
          });
        }

        const { root } = view;
        const { defaultTableWidth, expandOnPaste, minColumnWidth } =
          tablePlugin.store.get();
        const plan = planPreparedTablePaste(view.context, prepared, {
          createCell: ({ children, header, sourceRow }) =>
            createTableCell(editor, {
              children: children ? [...children] : undefined,
              header,
              row: sourceRow,
            }),
          createRow: () => createTableRow(editor, { columns: 0 }),
          disableExpand: !expandOnPaste,
          ...(fillBounds ? { fillBounds } : {}),
          isVoid,
          ...(defaultTableWidth === null
            ? {}
            : { initialTableWidth: defaultTableWidth }),
          minColumnWidth,
          ...(root === undefined ? {} : { root }),
          startCol: fillBounds?.minCol ?? view.anchor.col,
          startRow: fillBounds?.minRow ?? view.anchor.row,
        });

        if (plan.kind !== 'plan') return rejectTablePaste(plan);
        if (
          plan.operations.length > 0 &&
          !isAuthoredTableProposeOrPreview() &&
          isGridLockedTableElement(editor, view.table)
        ) {
          return rejectTablePaste({
            kind: 'invalid-target',
            reason: 'grid-locked',
          });
        }

        const partitionedEndMatter =
          endMatter.length > 0
            ? partitionEndMatter(
                editor,
                endMatter,
                plan.placementGroups.map((group) =>
                  group.placements.flatMap((placement) => placement.content)
                )
              )
            : [];

        let fitted = true;
        const transaction = state.transaction((tx) => {
          applyTableMutationPlan(
            tx,
            {
              kind: 'plan',
              operations: plan.operations,
            },
            {
              batchCellOps: !isAuthoredProposeActive(editor),
              ...(root === undefined ? {} : { root }),
              tablePath: view.tablePath,
            }
          );

          for (
            let groupIndex = 0;
            groupIndex < plan.placementGroups.length;
            groupIndex++
          ) {
            const group = plan.placementGroups[groupIndex];
            const groupEndMatter = partitionedEndMatter[groupIndex] ?? [];
            if (
              !fitSlicePlacements(editor, group.source, {
                copies: 'tile',
                ...(groupEndMatter.length > 0
                  ? { endMatter: groupEndMatter }
                  : {}),
                placements: group.placements,
              })
            ) {
              fitted = false;
              return;
            }
          }
          if (!fitted) return;

          const selectedPaths = [
            ...new Map(
              plan.placementGroups.flatMap((group) =>
                group.placements.map(({ at }) => [at.join(','), at] as const)
              )
            ).values(),
          ];

          if (selectedPaths.length > 1) {
            const firstPath = selectedPaths[0];
            const anchorPath =
              selectedPaths.find(
                (path) =>
                  PathApi.equals(path, plan.anchorCell) ||
                  PathApi.isAncestor(path, plan.anchorCell)
              ) ?? selectedPaths[0];
            const focusPath =
              selectedPaths.find(
                (path) =>
                  PathApi.equals(path, plan.focusCell) ||
                  PathApi.isAncestor(path, plan.focusCell)
              ) ?? selectedPaths.at(-1);

            if (firstPath && anchorPath && focusPath) {
              const tablePath = anchorPath.slice(0, -2);
              const sameGrid =
                tablePath.length > 0 &&
                PathApi.equals(tablePath, focusPath.slice(0, -2)) &&
                selectedPaths.every(
                  (path) =>
                    path.length === tablePath.length + 2 &&
                    PathApi.equals(path.slice(0, -2), tablePath)
                );
              const tableNode = sameGrid
                ? tx.nodes.get(
                    root === undefined
                      ? tablePath
                      : { offset: 0, path: tablePath, root },
                    { match: ElementApi.isElement }
                  )?.[0]
                : null;
              let pastedSelection:
                | ReturnType<typeof SelectionApi.grid>
                | ReturnType<typeof SelectionApi.nodes>
                | null = null;

              if (sameGrid && tableNode) {
                const pastedContext = createDetachedTableContext(
                  tableNode,
                  tablePath
                );
                const pastedAnchors = selectedPaths
                  .map((path) => pastedContext.anchorAtPath(path))
                  .filter((anchor): anchor is TableGridAnchor => !!anchor);
                const pastedAnchor = pastedContext.anchorAtPath(anchorPath);
                const pastedFocus = pastedContext.anchorAtPath(focusPath);

                if (pastedAnchor && pastedFocus) {
                  pastedSelection = createTableCellSelection(
                    pastedContext,
                    tablePath,
                    pastedAnchors,
                    pastedAnchor,
                    pastedFocus,
                    root
                  );
                }
              }

              if (pastedSelection) {
                tx.selection.set(pastedSelection);
              } else {
                tx.selection.setNodes([firstPath, ...selectedPaths.slice(1)], {
                  anchor: anchorPath,
                  focus: focusPath,
                  ...(root === undefined ? {} : { root }),
                });
              }
            }
          } else {
            const end = tx.points.end(plan.focusCell);

            if (end) tx.selection.set(end);
          }
        });

        if (fitted && plan.cropped) {
          notePasteLoss(editor, true);
        }

        return fitted
          ? transaction
          : rejectTablePaste({
              kind: 'invalid-source',
              reason: 'content-rejected',
            });
      }),
      around(editorCommands.insertText, ({ input, state, next }) => {
        const explicitAt = input.options?.at;

        if (isCollapsedTextTableTarget(state, explicitAt)) return next();

        const editor = getPlateStateViewEditor(state) as Editor;
        const view = readTableSelection(state, {
          at: explicitAt,
          cellTypes: [editor.plugin(BaseTableCellPlugin).schema.type],
          tableType: editor.plugin(BaseTableSchemaPlugin).schema.type,
        });

        if (!isEditableTableCellOrRowSelection(state, view)) return next();

        const focusPath = view.tablePath.concat(view.focus.path);
        const focusIndex = view.anchors.indexOf(view.focus);
        const focusKey =
          focusIndex !== -1 ? view.cellKeys[focusIndex] : undefined;
        const currentSelection = state.selection();
        const preservesSelection =
          explicitAt !== undefined &&
          (currentSelection === null ||
            (SelectionApi.root(currentSelection) ?? state.view.root()) !==
              (view.root ?? state.view.root()));
        let focus: Point | undefined;
        const transaction = state.transaction((tx) => {
          clearTableCellEntries(editor, tx, view.cellEntries, false, view.root);
          const rawFocus = tx.points.start(focusKey ?? focusPath);

          focus =
            rawFocus && view.root !== undefined && rawFocus.root === undefined
              ? { ...rawFocus, root: view.root }
              : rawFocus;

          if (focus && !preservesSelection) {
            tx.selection.set({ anchor: focus, focus });
          }
        });

        if (!focus) return transaction;

        const { at: _at, ...restOptions } = input.options ?? {};
        const nextOptions = preservesSelection
          ? { ...restOptions, at: focus }
          : Object.keys(restOptions).length > 0
            ? restOptions
            : undefined;
        const { options: _options, ...restInput } = input;

        return next.after(
          transaction,
          nextOptions ? { ...restInput, options: nextOptions } : restInput
        );
      }),
    ],
  });
