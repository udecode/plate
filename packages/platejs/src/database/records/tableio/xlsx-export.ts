import { escapeXml, stripIllegalXml } from '../../../internal/edge-xml';
import { isReserved } from '../../../internal/engine-kit';
import { evaluateBasesQuery } from '../../bases';
import type { BasesQuerySpec, RecordFieldValue } from '../records/bases-types';
import { parseIsoDate } from '../records/dates';
import { parseFormula } from '../records/parser';
import { evaluateRelationalWorkspace } from '../records/relational-evaluation';
import {
  isValidRelationalWorkspaceInput,
  type RelationalEvaluatedRow,
  type RelationalEvaluation,
  type RelationalTableEvaluation,
  type RelationalWorkspaceInput,
} from '../records/relations';
import {
  formatFormulaScalar,
  formatScaledDecimal,
  isDecimalValue,
  isFormulaError,
  isOverBudget,
  scalarToScaled,
  type FormulaAstNode,
} from '../records/scalars';
import { buildTableIoZipArchive, type ZipArchiveEntryInput } from './archive';
import { columnIndexToExcelLetters } from './columns';
import {
  SAFE_EXCEL_FUNCTIONS,
  hasDangerousExcelLead,
  isSafeExcelFormula,
} from './excel-formulas';
import {
  checkLimit,
  failureOf,
  refuse,
  resolveTableIoLimits,
  tableIoFailure,
  type TableIoFailure,
  type TableIoLimits,
} from './tables';

/** Allowed styled xlsx column format values ('currency' | 'date' | 'integer' | 'number' | 'percent' | 'text') in the edge-safe engine. */
export type StyledXlsxColumnFormat =
  | 'currency'
  | 'date'
  | 'integer'
  | 'number'
  | 'percent'
  | 'text';

/** Structured payload carrying `autoFilter`, `columnFormats`, `formulaMode`, `freezeHeader`, `includeTotalsRow`, and more for the edge-safe engine. */
export type StyledXlsxExportOptions = Readonly<{
  autoFilter?: boolean;
  columnFormats?: Readonly<
    Record<string, Readonly<Record<string, StyledXlsxColumnFormat>>>
  >;
  formulaMode?: 'compiled-formulas' | 'values-only';
  freezeHeader?: boolean;
  includeTotalsRow?: boolean;
  limits?: TableIoLimits;
  maxExportBytes?: number;
  sanitizeStrings?: boolean;
  sheetFilters?: Readonly<Record<string, BasesQuerySpec>>;
  stringNeutralizationMode?: 'apostrophe' | 'quote-prefix';
  stylePreset?: 'clean' | 'executive';
  summarySheet?: Readonly<{
    notes?: readonly string[];
    title: string;
  }>;
  tableIds?: readonly string[];
  useSharedStrings?: boolean;
}>;

/** Structured payload carrying `columnCount`, `compiledFormulaCount`, `neutralizedCellCount`, `rowCount`, `sheetName`, and more for the edge-safe engine. */
export type StyledXlsxSheetStats = Readonly<{
  columnCount: number;
  compiledFormulaCount: number;
  neutralizedCellCount: number;
  rowCount: number;
  sheetName: string;
  tableId: string;
}>;

/** Discriminated union of 2 styled xlsx export result shapes in the edge-safe engine. */
export type StyledXlsxExportResult =
  | TableIoFailure
  | Readonly<{
      bytes: Uint8Array;
      ok: true;
      partNames: readonly string[];
      sheets: readonly StyledXlsxSheetStats[];
      warnings: readonly string[];
    }>;

// Multi-Sheet Styled `.xlsx` Exporter (ECMA-376, zero-oracle safe)

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const SPREADSHEET = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const OFFICE =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const PACKAGE_TYPE = 'application/vnd.openxmlformats-package';
const SHEET_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml';
const MIN_WIDTH = 12;
const MAX_WIDTH = 48;

/** Indexes of `cellXfs` in `xl/styles.xml`. */
const STYLE = {
  currency: 3,
  date: 7,
  header: 1,
  integer: 5,
  number: 6,
  percent: 4,
  text: 0,
  total: 8,
  zebra: 2,
} as const;
/** The style with `quotePrefix`, which makes a spreadsheet keep a cell as text. */
const QUOTED_STYLES = new Map<number, number>([
  [STYLE.text, 9],
  [STYLE.zebra, 10],
  [STYLE.header, 11],
]);
/** Number format, font, fill, and border of each style, in order. */
const CELL_STYLES = [
  [0, 0, 0, 0],
  [0, 1, 2, 1],
  [0, 0, 3, 0],
  [164, 0, 0, 0],
  [165, 0, 0, 0],
  [166, 0, 0, 0],
  [167, 0, 0, 0],
  [168, 0, 0, 0],
  [167, 2, 4, 2],
  [0, 0, 0, 0],
  [0, 0, 3, 0],
  [0, 1, 2, 1],
] as const;
const NUMBER_FORMATS = [
  '$#,##0.00',
  '0.00%',
  '#,##0',
  '#,##0.00',
  'yyyy-mm-dd',
] as const;

function buildStylesXml(preset: 'clean' | 'executive'): string {
  const [headerFill, headerText, zebraFill] =
    preset === 'executive'
      ? ['FF1E293B', 'FFFFFFFF', 'FFF8FAFC']
      : ['FFF1F5F9', 'FF0F172A', 'FFFAFAFA'];
  const list = (name: string, items: readonly string[]) =>
    `<${name} count="${items.length}">${items.join('')}</${name}>`;
  const font = (color: string, bold = '<b/>') =>
    `<font>${bold}<sz val="11"/><color rgb="${color}"/><name val="Calibri"/></font>`;
  const fill = (color: string) =>
    `<fill><patternFill patternType="solid"><fgColor rgb="${color}"/><bgColor indexed="64"/></patternFill></fill>`;
  const quoted = new Set(QUOTED_STYLES.values());
  const styles = CELL_STYLES.map(
    ([format, fontId, fillId, borderId], index) => {
      const applied = [
        fontId && ' applyFont="1"',
        fillId && ' applyFill="1"',
        borderId && ' applyBorder="1"',
        format && ' applyNumberFormat="1"',
        quoted.has(index) && ' quotePrefix="1"',
      ].filter(Boolean);
      return `<xf numFmtId="${format}" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0"${applied.join('')}/>`;
    }
  );
  return [
    `${XML_HEAD}<styleSheet xmlns="${SPREADSHEET}">`,
    list(
      'numFmts',
      NUMBER_FORMATS.map(
        (code, i) => `<numFmt numFmtId="${164 + i}" formatCode="${code}"/>`
      )
    ),
    list('fonts', [font('FF0F172A', ''), font(headerText), font('FF0F172A')]),
    // Excel takes the first two fills for itself, whatever they are.
    list('fills', [
      '<fill><patternFill patternType="none"/></fill>',
      '<fill><patternFill patternType="gray125"/></fill>',
      ...[headerFill, zebraFill, 'FFF1F5F9'].map(fill),
    ]),
    list('borders', [
      '<border><left/><right/><top/><bottom/><diagonal/></border>',
      '<border><left/><right/><top/><bottom style="thin"><color rgb="FFCBD5E1"/></bottom><diagonal/></border>',
      '<border><left/><right/><top style="thin"><color rgb="FF64748B"/></top><bottom style="double"><color rgb="FF0F172A"/></bottom><diagonal/></border>',
    ]),
    list('cellStyleXfs', [
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>',
    ]),
    list('cellXfs', styles),
    list('cellStyles', ['<cellStyle name="Normal" xfId="0" builtinId="0"/>']),
    '</styleSheet>',
  ].join('');
}

const textXml = (text: string): string =>
  `<t${/^ | $|\n/.test(text) ? ' xml:space="preserve"' : ''}>${escapeXml(text)}</t>`;

/** Cuts text without leaving half of a surrogate pair. */
const truncate = (text: string, size: number): string =>
  text.slice(0, size).replace(text.length > size ? /[\uD800-\uDBFF]$/ : '', '');

/** The names that Excel accepts: 31 characters, without some marks, and each one different. */
function sanitizeSheetNames(names: readonly string[]): readonly string[] {
  const used = new Set<string>();
  return names.map((raw, index) => {
    const clean = stripIllegalXml(raw)
      .replaceAll(/[:\\/?*[\]]/g, ' ')
      .replaceAll(/^'+|'+$/g, '')
      .trim();
    const base = truncate(clean, 31).trim() || `Sheet${index + 1}`;
    let name = base;
    for (let suffix = 2; used.has(name.toLowerCase()); suffix += 1) {
      const tag = ` (${suffix})`;
      name = `${truncate(base, 31 - tag.length).trim()}${tag}`;
    }
    used.add(name.toLowerCase());
    return name;
  });
}

const EXCEL_OPERATORS: Readonly<Record<string, string>> = {
  '!=': '<>',
  '==': '=',
};

/** A column formula as Excel has it in one row, or null when a part of it has no safe counterpart there. */
function compileFormula(
  formula: string,
  cellOf: (columnId: string) => string | null,
  sheetNames: ReadonlySet<string>
): string | null {
  const emit = (node: FormulaAstNode): string | null => {
    switch (node.kind) {
      case 'binary': {
        const [left, right] = [emit(node.left), emit(node.right)];
        if (!left || !right) return null;
        if (node.op === '&&') return `AND(${left},${right})`;
        if (node.op === '||') return `OR(${left},${right})`;
        return `(${left}${EXCEL_OPERATORS[node.op] ?? node.op}${right})`;
      }
      case 'boolean': {
        return node.value ? 'TRUE' : 'FALSE';
      }
      case 'call': {
        const name = node.name.toUpperCase().replace(/^AVG$/, 'AVERAGE');
        const args = node.args.map(emit);
        const isSafe = SAFE_EXCEL_FUNCTIONS.has(name) && args.every(Boolean);
        return isSafe ? `${name}(${args.join(',')})` : null;
      }
      case 'decimal': {
        return node.value;
      }
      case 'identifier': {
        return cellOf(node.name);
      }
      case 'member': {
        // `this.<column>` and `this.properties.<column>`
        const { object, property } = node;
        const owner =
          object.kind === 'member' && object.property === 'properties'
            ? object.object
            : object;
        const isThis = owner.kind === 'identifier' && owner.name === 'this';
        return isThis ? cellOf(property) : null;
      }
      case 'null': {
        return '""';
      }
      case 'string': {
        return `"${node.value.replaceAll('"', '""')}"`;
      }
      case 'unary': {
        const operand = emit(node.operand);
        if (!operand) return null;
        return node.op === '!' ? `NOT(${operand})` : `(${node.op}${operand})`;
      }
      default: {
        return null;
      }
    }
  };
  const parsed = parseFormula(formula);
  const compiled = parsed.ok && emit(parsed.ast);
  return compiled && isSafeExcelFormula(compiled, sheetNames) ? compiled : null;
}

/** Excel counts days from 1900-01-01, and has a 1900-02-29. */
function serialOfDate(date: string): number | null {
  const day = parseIsoDate(date);
  if (day === null) return null;
  const serial = day + 25_568;
  return serial >= 60 ? serial + 1 : serial;
}

const significantDigits = (value: string) =>
  value.replaceAll(/[-.]/g, '').replaceAll(/^0+|0+$/g, '').length;

/** The rows of a table that pass a view, in its order. */
function filterRows(
  rows: readonly RelationalEvaluatedRow[],
  view: BasesQuerySpec
): readonly RelationalEvaluatedRow[] {
  const records = rows.map(({ id, values }) => {
    const properties: Record<string, RecordFieldValue> = Object.create(null);
    for (const [key, value] of Object.entries(values)) {
      if (isReserved(key)) continue;
      const isList =
        value !== null && typeof value === 'object' && !isDecimalValue(value);
      if (isFormulaError(value)) properties[key] = null;
      else properties[key] = isList ? value.map(formatFormulaScalar) : value;
    }
    return { file: { folder: '', name: id, path: id }, id, properties };
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  const { rows: visible } = evaluateBasesQuery(view, records);
  return visible.flatMap(({ id }) => byId.get(id) ?? []);
}

/** The XML of a worksheet. Excel refuses these parts in another order. */
const worksheetXml = (
  sheet: Readonly<{
    filterRef?: string;
    isFirst?: boolean;
    isFrozen: boolean;
    rows: readonly string[];
    widths: readonly number[];
  }>
): string => {
  const columns = sheet.widths.map(
    (width, i) =>
      `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`
  );
  const view = `<sheetView${sheet.isFirst ? ' tabSelected="1"' : ''} workbookViewId="0"`;
  const rows = sheet.rows.map((cells, i) => `<row r="${i + 1}">${cells}</row>`);
  return [
    `${XML_HEAD}<worksheet xmlns="${SPREADSHEET}"><sheetViews>${view}`,
    sheet.isFrozen
      ? '><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView>'
      : '/>',
    '</sheetViews>',
    columns.length ? `<cols>${columns.join('')}</cols>` : '',
    `<sheetData>${rows.join('')}</sheetData>`,
    sheet.filterRef ? `<autoFilter ref="${sheet.filterRef}"/>` : '',
    '</worksheet>',
  ].join('');
};

/** Puts the worksheets and what belongs to them in an archive. */
function packWorkbook(
  sheets: ReadonlyArray<Readonly<{ name: string; xml: string }>>,
  styles: string,
  sharedStrings: readonly string[] | null
): readonly ZipArchiveEntryInput[] {
  const parts = [
    ...sheets.map(({ xml }, i) => ({
      data: xml,
      name: `worksheets/sheet${i + 1}.xml`,
      type: 'worksheet',
    })),
    { data: styles, name: 'styles.xml', type: 'styles' },
  ];
  if (sharedStrings) {
    const count = sharedStrings.length;
    parts.push({
      data: `${XML_HEAD}<sst xmlns="${SPREADSHEET}" count="${count}" uniqueCount="${count}">${sharedStrings
        .map((text) => `<si>${textXml(text)}</si>`)
        .join('')}</sst>`,
      name: 'sharedStrings.xml',
      type: 'sharedStrings',
    });
  }
  const override = (name: string, type: string) =>
    `<Override PartName="/xl/${name}" ContentType="${SHEET_TYPE}.${type}+xml"/>`;
  const relationship = (id: number, type: string, target: string) =>
    `<Relationship Id="rId${id}" Type="${OFFICE}/${type}" Target="${target}"/>`;
  const relationships = (items: readonly string[]) =>
    `${XML_HEAD}<Relationships xmlns="${PACKAGE}/relationships">${items.join('')}</Relationships>`;
  const [worksheets, others] = [
    parts.slice(0, sheets.length),
    parts.slice(sheets.length),
  ];
  return [
    {
      data: [
        `${XML_HEAD}<Types xmlns="${PACKAGE}/content-types">`,
        `<Default Extension="rels" ContentType="${PACKAGE_TYPE}.relationships+xml"/>`,
        '<Default Extension="xml" ContentType="application/xml"/>',
        override('workbook.xml', 'sheet.main'),
        ...[...others, ...worksheets].map((each) =>
          override(each.name, each.type)
        ),
        '</Types>',
      ].join(''),
      name: '[Content_Types].xml',
    },
    {
      data: relationships([
        relationship(1, 'officeDocument', 'xl/workbook.xml'),
      ]),
      name: '_rels/.rels',
    },
    {
      data: `${XML_HEAD}<workbook xmlns="${SPREADSHEET}" xmlns:r="${OFFICE}"><sheets>${sheets
        .map(
          ({ name }, i) =>
            `<sheet name="${escapeXml(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`
        )
        .join('')}</sheets></workbook>`,
      name: 'xl/workbook.xml',
    },
    {
      data: relationships(
        parts.map(({ name, type }, i) => relationship(i + 1, type, name))
      ),
      name: 'xl/_rels/workbook.xml.rels',
    },
    ...[...others, ...worksheets].map(({ data, name }) => ({
      data,
      name: `xl/${name}`,
    })),
  ];
}

/** Serializes evaluated xlsx workbook from `evaluation`, `workspace`, `options` into an external export artifact in the edge-safe engine. */
export function exportEvaluatedXlsxWorkbook(
  evaluation: RelationalEvaluation,
  workspace: RelationalWorkspaceInput,
  options: StyledXlsxExportOptions = {}
): StyledXlsxExportResult {
  const limits = resolveTableIoLimits(options.limits);
  const maxExportBytes = options.maxExportBytes ?? limits.maxExportBytes;
  const { summarySheet, tableIds, useSharedStrings = true } = options;
  const hasFormulas = options.formulaMode === 'compiled-formulas';
  // The cells too, because a caller may bring an evaluation without the flag.
  const hasSpentCell = Object.values(evaluation.tables).some(({ rows }) =>
    rows.some(({ values }) => Object.values(values).some(isOverBudget))
  );
  if (evaluation.budgetExceeded || hasSpentCell) {
    return tableIoFailure(
      'tableio-budget-exceeded',
      'Relational evaluation exceeded work budget before export.'
    );
  }
  const sources = workspace.tables.filter(
    ({ schema }) => tableIds?.includes(schema.id) ?? true
  );
  if (!sources.length) {
    return tableIoFailure(
      'tableio-invalid-workspace',
      'No tables available to export.'
    );
  }
  const names = sources.map(({ schema }) => schema.name || schema.id);
  if (summarySheet) names.push(summarySheet.title || 'Summary');
  if (names.length > limits.maxSheets) {
    return tableIoFailure(
      'tableio-sheet-limit-exceeded',
      `Export sheet count (${names.length}) exceeds maxSheets (${limits.maxSheets}).`
    );
  }
  const sheetNames = sanitizeSheetNames(names);
  const visibleNames = new Set(sheetNames);
  const sharedStrings = new Map<string, number>();
  const warnings: string[] = [];
  let [cellCount, neutralizedCellCount] = [0, 0];

  const textCell = (ref: string, value: string, style: number): string => {
    let text = truncate(stripIllegalXml(value), limits.maxCellChars);
    let styleIndex = style;
    if ((options.sanitizeStrings ?? true) && hasDangerousExcelLead(text)) {
      neutralizedCellCount += 1;
      if (options.stringNeutralizationMode === 'apostrophe') text = `'${text}`;
      else styleIndex = QUOTED_STYLES.get(style) ?? 9;
    }
    if (!useSharedStrings) {
      return `<c r="${ref}" t="inlineStr" s="${styleIndex}"><is>${textXml(text)}</is></c>`;
    }
    const index = sharedStrings.get(text) ?? sharedStrings.size;
    sharedStrings.set(text, index);
    return `<c r="${ref}" t="s" s="${styleIndex}"><v>${index}</v></c>`;
  };
  const valueCell = (
    ref: string,
    value: number | string,
    style: number,
    formula?: string | null
  ) =>
    `<c r="${ref}" s="${style}">${formula ? `<f>${escapeXml(formula)}</f>` : ''}<v>${value}</v></c>`;

  const nameTables = new Map<string, ReadonlyMap<string, string>>();
  /** What the rows of a table are called where another table links to them. */
  const rowNamesOf = (tableId: string): ReadonlyMap<string, string> => {
    const known = nameTables.get(tableId);
    if (known) return known;
    const table = evaluation.tables[tableId];
    const columnId = table?.primaryColumn ?? table?.columns[0]?.id;
    const rowNames = new Map<string, string>();
    for (const { id, values } of columnId ? table.rows : []) {
      const value = values[columnId] ?? null;
      const hasName = value !== null && !isFormulaError(value);
      if (hasName) rowNames.set(id, formatFormulaScalar(value));
    }
    nameTables.set(tableId, rowNames);
    return rowNames;
  };

  const exportTable = (
    table: RelationalTableEvaluation,
    sheetName: string,
    isFirst: boolean
  ) => {
    neutralizedCellCount = 0;
    let compiledFormulaCount = 0;
    const view = options.sheetFilters?.[table.id];
    const visibleRows = view ? filterRows(table.rows, view) : table.rows;
    const columns = table.columns.map((column, index) => ({
      column,
      format: options.columnFormats?.[table.id]?.[column.id],
      letter: columnIndexToExcelLetters(index),
      total: null as bigint | null,
      width: Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, column.name.length + 4)),
    }));
    const letters = new Map(columns.map((c) => [c.column.id, c.letter]));
    const compile = (formula: string, row: number) => {
      const compiled = compileFormula(
        formula,
        (id) => (letters.has(id) ? `${letters.get(id)}${row}` : null),
        visibleNames
      );
      if (compiled) compiledFormulaCount += 1;
      return compiled;
    };
    const writeCell = (
      target: (typeof columns)[number],
      row: RelationalEvaluatedRow,
      rowNumber: number,
      style: number
    ): string => {
      const { column, format, letter } = target;
      const ref = `${letter}${rowNumber}`;
      const value = row.values[column.id] ?? null;
      const widen = (width: number) => {
        target.width = Math.min(MAX_WIDTH, Math.max(target.width, width));
      };
      const wideText = (text: string) => {
        widen(text.length + 3);
        return textCell(ref, text, style);
      };
      if (column.kind === 'relation') {
        const rowNames = rowNamesOf(column.targetTable);
        const links = row.links[column.id] ?? [];
        return wideText(links.map((id) => rowNames.get(id) ?? id).join(', '));
      }
      if (value === null) return '';
      // As text, because Excel does not know all of these errors.
      if (isFormulaError(value)) return textCell(ref, value.error, style);
      if (typeof value === 'boolean') {
        return `<c r="${ref}" t="b" s="${style}"><v>${value ? 1 : 0}</v></c>`;
      }
      if (column.kind === 'date' || format === 'date') {
        const serial = serialOfDate(formatFormulaScalar(value));
        if (serial !== null) {
          widen(14);
          return valueCell(ref, serial, STYLE.date);
        }
      }
      const scaled = isDecimalValue(value) ? scalarToScaled(value) : null;
      const text = formatFormulaScalar(value);
      if (scaled === null) return wideText(text);
      target.total = (target.total ?? 0n) + scaled;
      widen(text.length + 4);
      if (significantDigits(text) > 15) {
        warnings.push(
          `Cell ${sheetName}!${ref} exceeded Excel 15-digit numeric precision and was exported as text.`
        );
        return textCell(ref, text, style);
      }
      const isInteger = format === 'integer' || !text.includes('.');
      const numberStyle =
        format === 'currency' || format === 'percent'
          ? STYLE[format]
          : STYLE[isInteger ? 'integer' : 'number'];
      const formula =
        hasFormulas && column.kind === 'formula'
          ? compile(column.formula, rowNumber)
          : null;
      return valueCell(ref, text, numberStyle, formula);
    };

    const rows = [
      columns
        .map((c) => textCell(`${c.letter}1`, c.column.name, STYLE.header))
        .join(''),
    ];
    for (const [index, row] of visibleRows.entries()) {
      cellCount += columns.length;
      checkLimit('cell', cellCount, limits, 'Workbook export');
      const style = index % 2 ? STYLE.zebra : STYLE.text;
      const cells = columns.map((c) => writeCell(c, row, index + 2, style));
      rows.push(cells.join(''));
    }
    const lastRow = rows.length;
    const hasTotals = columns.some(({ total }) => total !== null);
    if ((options.includeTotalsRow ?? true) && hasTotals) {
      const cells = columns.map(({ letter, total }, index) => {
        const ref = `${letter}${lastRow + 1}`;
        if (total === null) {
          return index ? '' : textCell(ref, 'Total', STYLE.total);
        }
        if (hasFormulas) compiledFormulaCount += 1;
        const formula = hasFormulas && `SUM(${letter}2:${letter}${lastRow})`;
        return valueCell(
          ref,
          formatScaledDecimal(total),
          STYLE.total,
          formula || null
        );
      });
      rows.push(cells.join(''));
    }
    const hasFilter = (options.autoFilter ?? true) && columns.length > 0;
    return {
      name: sheetName,
      stats: {
        columnCount: columns.length,
        compiledFormulaCount,
        neutralizedCellCount,
        rowCount: visibleRows.length,
        sheetName,
        tableId: table.id,
      },
      xml: worksheetXml({
        filterRef: hasFilter
          ? `A1:${columns.at(-1)?.letter}${lastRow}`
          : undefined,
        isFirst,
        isFrozen: options.freezeHeader ?? true,
        rows,
        widths: columns.map(({ width }) => width),
      }),
    };
  };

  try {
    const sheets = sources.flatMap(({ schema }, index) => {
      const table = evaluation.tables[schema.id];
      return table ? exportTable(table, sheetNames[index], !index) : [];
    });
    if (summarySheet) {
      // From the numbers of the sheets, so it has nothing that they leave out.
      const name = sheetNames[sources.length];
      const header = ['Sheet', 'Rows', 'Columns'].map((text, i) =>
        textCell(`${'ABC'[i]}1`, text, STYLE.header)
      );
      const counts = sheets.map(({ stats }, i) =>
        [
          textCell(`A${i + 2}`, stats.sheetName, STYLE.text),
          valueCell(`B${i + 2}`, stats.rowCount, STYLE.integer),
          valueCell(`C${i + 2}`, stats.columnCount, STYLE.integer),
        ].join('')
      );
      const notes = (summarySheet.notes ?? []).map((note, i) =>
        textCell(`A${i + sheets.length + 2}`, note, STYLE.text)
      );
      sheets.push({
        name,
        stats: {
          columnCount: 3,
          compiledFormulaCount: 0,
          neutralizedCellCount: 0,
          rowCount: sheets.length,
          sheetName: name,
          tableId: '__summary__',
        },
        xml: worksheetXml({
          isFrozen: true,
          rows: [header.join(''), ...counts, ...notes],
          widths: [32, 14, 14],
        }),
      });
    }
    const parts = packWorkbook(
      sheets,
      buildStylesXml(options.stylePreset ?? 'executive'),
      useSharedStrings ? [...sharedStrings.keys()] : null
    );
    const bytes = buildTableIoZipArchive(parts);
    if (bytes.byteLength > maxExportBytes) {
      throw refuse(
        'export-too-large',
        `Exported workbook (${bytes.byteLength} bytes) exceeds maxExportBytes (${maxExportBytes}).`
      );
    }
    return {
      bytes,
      ok: true,
      partNames: parts.map(({ name }) => name),
      sheets: sheets.map(({ stats }) => stats),
      warnings,
    };
  } catch (error) {
    return failureOf(error);
  }
}

/** Serializes styled xlsx workbook from `workspace`, `options` into an external export artifact in the edge-safe engine. */
export function exportStyledXlsxWorkbook(
  workspace: RelationalWorkspaceInput,
  options?: StyledXlsxExportOptions
): StyledXlsxExportResult {
  if (!isValidRelationalWorkspaceInput(workspace)) {
    return tableIoFailure(
      'tableio-invalid-workspace',
      'Workspace failed relational schema validation.'
    );
  }
  const limits = resolveTableIoLimits(options?.limits);
  const evaluation = evaluateRelationalWorkspace(workspace, {
    maxRows: limits.maxRows,
    maxTables: limits.maxSheets,
    maxWorkCount: limits.maxWorkCount,
  });
  return exportEvaluatedXlsxWorkbook(evaluation, workspace, options);
}
