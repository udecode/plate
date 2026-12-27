import type { BasesQuerySpec, RecordFieldValue } from '../records/bases-types';
import { parseIsoDate } from '../records/dates';
import { parseFormula } from '../records/parser';
import { evaluateBasesQuery } from '../records/query';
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
  scalarToScaled,
  type FormulaAstNode,
  type FormulaLimits,
} from '../records/scalars';
import { BLOCKED_OBJECT_KEYS, columnIndexToExcelLetters } from './columns';
import { nullProto } from './encoding';
import {
  SAFE_EXCEL_FUNCTIONS,
  hasDangerousExcelLead,
  isSafeExcelFormula,
} from './excel-formulas';
import {
  resolveTableIoLimits,
  tableIoFailure,
  type TableIoErrorCode,
  type TableIoLimits,
} from './tables';
import { escapeXml, stripIllegalXmlChars } from './xml';
import { buildTableIoZipArchive, type ZipArchiveEntryInput } from './zip';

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
  | Readonly<{
      code: TableIoErrorCode;
      message: string;
      ok: false;
    }>
  | Readonly<{
      bytes: Uint8Array;
      ok: true;
      partNames: readonly string[];
      sheets: readonly StyledXlsxSheetStats[];
      warnings: readonly string[];
    }>;

// Multi-Sheet Styled `.xlsx` Exporter (ECMA-376, zero-oracle safe)

const SHEET_INVALID_CHARS_RE = /[:\\/?*[\]]/g;

function truncateSurrogateSafe(str: string, maxUnits: number): string {
  if (str.length <= maxUnits) return str;
  let end = maxUnits;
  const last = str.charCodeAt(end - 1);
  if (last >= 0xd8_00 && last <= 0xdb_ff) {
    end -= 1;
  }
  return str.slice(0, end);
}

function sanitizeSheetNames(rawNames: readonly string[]): string[] {
  const usedLower = new Set<string>();
  return rawNames.map((raw, idx) => {
    let base = stripIllegalXmlChars(raw)
      .replaceAll(SHEET_INVALID_CHARS_RE, ' ')
      .replaceAll(/^'+|'+$/g, '')
      .trim();
    if (!base) base = `Sheet${String(idx + 1)}`;
    base = truncateSurrogateSafe(base, 31).trim() || `Sheet${String(idx + 1)}`;

    let candidate = base;
    let suffix = 2;
    while (usedLower.has(candidate.toLowerCase())) {
      const tag = ` (${String(suffix)})`;
      candidate = `${truncateSurrogateSafe(base, 31 - tag.length).trim()}${tag}`;
      suffix += 1;
    }
    usedLower.add(candidate.toLowerCase());
    return candidate;
  });
}

function resolveRelationDisplay(
  targetRowIds: readonly string[],
  targetTableEval: RelationalTableEvaluation | undefined
): string {
  if (!targetTableEval) return targetRowIds.join(', ');
  const primaryCol =
    targetTableEval.primaryColumn ??
    targetTableEval.columns[0]?.id ??
    undefined;
  const rowMap = new Map<string, RelationalEvaluatedRow>();
  for (const r of targetTableEval.rows) rowMap.set(r.id, r);

  return targetRowIds
    .map((id) => {
      const r = rowMap.get(id);
      if (!r || !primaryCol) return id;
      const val = r.values[primaryCol];
      if (val === undefined || val === null || isFormulaError(val)) return id;
      return formatFormulaScalar(val);
    })
    .join(', ');
}

function compilePlateFormulaToExcelA1(
  formula: string,
  rowIndexOneBased: number,
  colLetterById: ReadonlyMap<string, string>,
  visibleSheetNames: ReadonlySet<string>
): string | null {
  const parsed = parseFormula(formula);
  if (!parsed.ok) return null;

  const emit = (node: FormulaAstNode): string | null => {
    switch (node.kind) {
      case 'decimal': {
        return node.value;
      }
      case 'boolean': {
        return node.value ? 'TRUE' : 'FALSE';
      }
      case 'string': {
        return `"${node.value.replaceAll('"', '""')}"`;
      }
      case 'null': {
        return '""';
      }
      case 'identifier': {
        const letter = colLetterById.get(node.name);
        if (!letter) return null;
        return `${letter}${String(rowIndexOneBased)}`;
      }
      case 'member': {
        // Support `this.properties.<col>` or `this.<col>`
        const parts: string[] = [];
        let cur: FormulaAstNode = node;
        while (cur.kind === 'member') {
          parts.unshift(cur.property);
          cur = cur.object;
        }
        if (cur.kind !== 'identifier') return null;
        parts.unshift(cur.name);
        const colName =
          parts.length === 3 && parts[0] === 'this' && parts[1] === 'properties'
            ? parts[2]
            : parts.length === 2 && parts[0] === 'this'
              ? parts[1]
              : null;
        if (!colName) return null;
        const letter = colLetterById.get(colName);
        if (!letter) return null;
        return `${letter}${String(rowIndexOneBased)}`;
      }
      case 'unary': {
        const inner = emit(node.operand);
        if (!inner) return null;
        if (node.op === '!') return `NOT(${inner})`;
        return `(${node.op}${inner})`;
      }
      case 'binary': {
        const left = emit(node.left);
        const right = emit(node.right);
        if (!left || !right) return null;
        if (node.op === '&&') return `AND(${left},${right})`;
        if (node.op === '||') return `OR(${left},${right})`;
        const opMap: Record<string, string> = {
          '!=': '<>',
          '==': '=',
        };
        const excelOp = opMap[node.op] ?? node.op;
        if (
          !['+', '-', '*', '/', '=', '<>', '<', '<=', '>', '>='].includes(
            excelOp
          )
        ) {
          return null;
        }
        return `(${left}${excelOp}${right})`;
      }
      case 'call': {
        const fn = node.name.toUpperCase();
        const mappedFn = fn === 'AVG' ? 'AVERAGE' : fn;
        if (!SAFE_EXCEL_FUNCTIONS.has(mappedFn)) return null;
        const args: string[] = [];
        for (const arg of node.args) {
          const e = emit(arg);
          if (!e) return null;
          args.push(e);
        }
        return `${mappedFn}(${args.join(',')})`;
      }
      default: {
        return null;
      }
    }
  };

  const compiled = emit(parsed.ast);
  if (!compiled) return null;
  if (!isSafeExcelFormula(compiled, visibleSheetNames)) return null;
  return compiled;
}

// Style indices in xl/styles.xml:
// 0: default text
// 1: bold header fill (executive slate / clean subtle)
// 2: zebra row text
// 3: currency ($#,##0.00)
// 4: percent (0.00%)
// 5: integer (#,##0)
// 6: decimal (#,##0.00)
// 7: ISO date (yyyy-mm-dd)
// 8: totals footer (bold + top thin / bottom double border)
// 9: quotePrefix="1" default text (neutralized string cell!)
// 10: quotePrefix="1" zebra text (neutralized string cell on zebra row!)
function buildStylesXml(stylePreset: 'clean' | 'executive'): string {
  const headerBg = stylePreset === 'executive' ? 'FF1E293B' : 'FFF1F5F9';
  const headerFg = stylePreset === 'executive' ? 'FFFFFFFF' : 'FF0F172A';
  const zebraBg = stylePreset === 'executive' ? 'FFF8FAFC' : 'FFFAFAFA';
  const totalsBg = 'FFF1F5F9';

  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<numFmts count="5">' +
    '<numFmt numFmtId="164" formatCode="$#,##0.00"/>' +
    '<numFmt numFmtId="165" formatCode="0.00%"/>' +
    '<numFmt numFmtId="166" formatCode="#,##0"/>' +
    '<numFmt numFmtId="167" formatCode="#,##0.00"/>' +
    '<numFmt numFmtId="168" formatCode="yyyy-mm-dd"/>' +
    '</numFmts>' +
    '<fonts count="3">' +
    '<font><sz val="11"/><color rgb="FF0F172A"/><name val="Calibri"/></font>' +
    `<font><b/><sz val="11"/><color rgb="${headerFg}"/><name val="Calibri"/></font>` +
    '<font><b/><sz val="11"/><color rgb="FF0F172A"/><name val="Calibri"/></font>' +
    '</fonts>' +
    // Mandatory fillId="0" none and fillId="1" gray125 before custom fills!
    '<fills count="5">' +
    '<fill><patternFill patternType="none"/></fill>' +
    '<fill><patternFill patternType="gray125"/></fill>' +
    `<fill><patternFill patternType="solid"><fgColor rgb="${headerBg}"/><bgColor indexed="64"/></patternFill></fill>` +
    `<fill><patternFill patternType="solid"><fgColor rgb="${zebraBg}"/><bgColor indexed="64"/></patternFill></fill>` +
    `<fill><patternFill patternType="solid"><fgColor rgb="${totalsBg}"/><bgColor indexed="64"/></patternFill></fill>` +
    '</fills>' +
    '<borders count="3">' +
    '<border><left/><right/><top/><bottom/><diagonal/></border>' +
    '<border><left/><right/><top/><bottom style="thin"><color rgb="FFCBD5E1"/></bottom><diagonal/></border>' +
    '<border><left/><right/><top style="thin"><color rgb="FF64748B"/></top><bottom style="double"><color rgb="FF0F172A"/></bottom><diagonal/></border>' +
    '</borders>' +
    '<cellStyleXfs count="1">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>' +
    '</cellStyleXfs>' +
    '<cellXfs count="12">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>' +
    '<xf numFmtId="0" fontId="0" fillId="3" borderId="0" xfId="0" applyFill="1"/>' +
    '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    '<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    '<xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    '<xf numFmtId="167" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    '<xf numFmtId="168" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    '<xf numFmtId="167" fontId="2" fillId="4" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyNumberFormat="1"/>' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" quotePrefix="1"/>' +
    '<xf numFmtId="0" fontId="0" fillId="3" borderId="0" xfId="0" applyFill="1" quotePrefix="1"/>' +
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" quotePrefix="1"/>' +
    '</cellXfs>' +
    '<cellStyles count="1">' +
    '<cellStyle name="Normal" xfId="0" builtinId="0"/>' +
    '</cellStyles>' +
    '</styleSheet>'
  );
}

function isoDateToExcelSerial(isoDate: string): number | null {
  const dayNum = parseIsoDate(isoDate);
  if (dayNum === null) return null;
  // Unix day -25567 is 1900-01-01 -> serial 1; add +1 for Lotus 1900 leap bug when >= 1900-03-01
  const raw = dayNum + 25_568;
  return raw >= 60 ? raw + 1 : raw;
}

function decimalExceedsExcel15Digits(value: string): boolean {
  const significant = value
    .replace(/^-/, '')
    .replace('.', '')
    .replace(/^0+/, '')
    .replace(/0+$/, '');
  return significant.length > 15;
}

/** Serializes evaluated xlsx workbook from `evaluation`, `workspace`, `options` into an external export artifact in the edge-safe engine. */
export function exportEvaluatedXlsxWorkbook(
  evaluation: RelationalEvaluation,
  workspace: RelationalWorkspaceInput,
  options?: StyledXlsxExportOptions
): StyledXlsxExportResult {
  const limits = resolveTableIoLimits(options?.limits);
  const maxExportBytes = options?.maxExportBytes ?? limits.maxExportBytes;

  if (evaluation.budgetExceeded) {
    return tableIoFailure(
      'tableio-budget-exceeded',
      'Relational evaluation exceeded work budget before export.'
    );
  }

  const orderedTables = workspace.tables.filter((t) =>
    options?.tableIds ? options.tableIds.includes(t.schema.id) : true
  );
  if (orderedTables.length === 0) {
    return tableIoFailure(
      'tableio-invalid-workspace',
      'No tables available to export.'
    );
  }

  const summarySheet = options?.summarySheet;
  const includeSummary = Boolean(summarySheet);
  const totalSheetCount = orderedTables.length + (includeSummary ? 1 : 0);
  if (totalSheetCount > limits.maxSheets) {
    return tableIoFailure(
      'tableio-sheet-limit-exceeded',
      `Export sheet count (${String(totalSheetCount)}) exceeds maxSheets (${String(limits.maxSheets)}).`
    );
  }

  const stylePreset = options?.stylePreset ?? 'executive';
  const freezeHeader = options?.freezeHeader ?? true;
  const autoFilter = options?.autoFilter ?? true;
  const includeTotalsRow = options?.includeTotalsRow ?? true;
  const sanitizeStrings = options?.sanitizeStrings ?? true;
  const neutralizationMode =
    options?.stringNeutralizationMode ?? 'quote-prefix';
  const formulaMode = options?.formulaMode ?? 'values-only';
  const useSharedStrings = options?.useSharedStrings ?? true;

  const rawSheetNames = orderedTables.map((t) => t.schema.name || t.schema.id);
  if (summarySheet) {
    rawSheetNames.push(summarySheet.title || 'Summary');
  }
  const safeSheetNames = sanitizeSheetNames(rawSheetNames);
  const visibleSheetNameSet = new Set(safeSheetNames);

  const sharedStringsList: string[] = [];
  const sharedStringsIndex = new Map<string, number>();

  const internSharedString = (text: string): number => {
    const existing = sharedStringsIndex.get(text);
    if (existing !== undefined) return existing;
    const idx = sharedStringsList.length;
    sharedStringsList.push(text);
    sharedStringsIndex.set(text, idx);
    return idx;
  };

  const emitStringCellXml = (
    ref: string,
    rawText: string,
    baseStyleIdx: number,
    isZebra: boolean
  ): { neutralized: boolean; xml: string } => {
    const clamped = truncateSurrogateSafe(
      stripIllegalXmlChars(rawText),
      limits.maxCellChars
    );
    const dangerous = sanitizeStrings && hasDangerousExcelLead(clamped);
    let finalText = clamped;
    let styleIdx = baseStyleIdx;

    if (dangerous) {
      if (neutralizationMode === 'apostrophe') {
        finalText = `'${clamped}`;
      } else {
        styleIdx = baseStyleIdx === 1 ? 11 : isZebra ? 10 : 9;
      }
    }

    if (useSharedStrings) {
      const ssIdx = internSharedString(finalText);
      return {
        neutralized: dangerous,
        xml: `<c r="${ref}" t="s" s="${String(styleIdx)}"><v>${String(ssIdx)}</v></c>`,
      };
    }
    const preserve =
      finalText.startsWith(' ') ||
      finalText.endsWith(' ') ||
      finalText.includes('\n')
        ? ' xml:space="preserve"'
        : '';
    return {
      neutralized: dangerous,
      xml: `<c r="${ref}" t="inlineStr" s="${String(styleIdx)}"><is><t${preserve}>${escapeXml(finalText)}</t></is></c>`,
    };
  };

  const warnings: string[] = [];
  const sheetStats: StyledXlsxSheetStats[] = [];
  const worksheetXmls: string[] = [];
  let totalCellsEmitted = 0;

  for (let ti = 0; ti < orderedTables.length; ti++) {
    const tableInput = orderedTables[ti];
    const tableEval = evaluation.tables[tableInput.schema.id];
    const sheetName = safeSheetNames[ti];
    if (!tableEval) continue;

    let visibleRows = tableEval.rows;
    const filterSpec = options?.sheetFilters?.[tableInput.schema.id];
    if (filterSpec) {
      const records = visibleRows.map((r) => {
        const props = nullProto<RecordFieldValue>();
        for (const [k, v] of Object.entries(r.values)) {
          if (BLOCKED_OBJECT_KEYS.has(k)) continue;
          if (v === null || v === undefined || isFormulaError(v)) {
            props[k] = null;
          } else if (
            typeof v === 'string' ||
            typeof v === 'boolean' ||
            isDecimalValue(v)
          ) {
            props[k] = v;
          } else {
            props[k] = v.map((item) => formatFormulaScalar(item));
          }
        }
        return {
          file: { folder: '', name: r.id, path: r.id },
          id: r.id,
          properties: props,
        };
      });
      const qRes = evaluateBasesQuery(filterSpec, records, {
        limits: { maxWorkCount: limits.maxWorkCount } as FormulaLimits,
      });
      const allowedIds = new Set(qRes.rows.map((r) => r.id));
      const rowById = new Map(visibleRows.map((r) => [r.id, r]));
      visibleRows = qRes.rows
        .map((r) => rowById.get(r.id))
        .filter((r): r is RelationalEvaluatedRow =>
          Boolean(r && allowedIds.has(r.id))
        );
    }

    const { columns } = tableEval;
    const colCount = columns.length;
    const colWidths = new Array<number>(colCount).fill(12);
    const colLetterById = new Map<string, string>();
    for (let c = 0; c < colCount; c++) {
      colLetterById.set(columns[c].id, columnIndexToExcelLetters(c));
      colWidths[c] = Math.min(48, Math.max(12, columns[c].name.length + 4));
    }

    const tableColFormats = options?.columnFormats?.[tableInput.schema.id];
    const rowsXml: string[] = [];
    let neutralizedCellCount = 0;
    let compiledFormulaCount = 0;

    // Header row (r="1")
    const headerCellsXml: string[] = [];
    for (let c = 0; c < colCount; c++) {
      const ref = `${columnIndexToExcelLetters(c)}1`;
      const cell = emitStringCellXml(ref, columns[c].name, 1, false);
      if (cell.neutralized) neutralizedCellCount += 1;
      headerCellsXml.push(cell.xml);
    }
    rowsXml.push(`<row r="1">${headerCellsXml.join('')}</row>`);

    const numericColSums = new Map<number, bigint>();
    const numericColHasValue = new Set<number>();

    for (let r = 0; r < visibleRows.length; r++) {
      const evalRow = visibleRows[r];
      const excelRowNum = r + 2;
      const isZebra = r % 2 === 1;
      const cellsXml: string[] = [];

      for (let c = 0; c < colCount; c++) {
        totalCellsEmitted += 1;
        if (totalCellsEmitted > limits.maxCells) {
          return tableIoFailure(
            'tableio-cell-limit-exceeded',
            `Workbook export exceeds maxCells (${String(limits.maxCells)}).`
          );
        }

        const col = columns[c];
        const colLetter = columnIndexToExcelLetters(c);
        const ref = `${colLetter}${String(excelRowNum)}`;
        const fmt = tableColFormats?.[col.id];
        const val = evalRow.values[col.id];

        if (col.kind === 'relation') {
          const linkedIds = evalRow.links[col.id] ?? [];
          const display = resolveRelationDisplay(
            linkedIds,
            evaluation.tables[col.targetTable]
          );
          colWidths[c] = Math.min(
            48,
            Math.max(colWidths[c], display.length + 3)
          );
          const cell = emitStringCellXml(
            ref,
            display,
            isZebra ? 2 : 0,
            isZebra
          );
          if (cell.neutralized) neutralizedCellCount += 1;
          cellsXml.push(cell.xml);
          continue;
        }

        if (val === undefined || val === null) {
          continue;
        }

        if (isFormulaError(val)) {
          // Never emit non-Excel errors (#CYCLE!, #BUDGET!) as t="e"
          const cell = emitStringCellXml(
            ref,
            val.error,
            isZebra ? 2 : 0,
            isZebra
          );
          if (cell.neutralized) neutralizedCellCount += 1;
          cellsXml.push(cell.xml);
          continue;
        }

        if (typeof val === 'boolean') {
          cellsXml.push(
            `<c r="${ref}" t="b" s="${isZebra ? '2' : '0'}"><v>${val ? '1' : '0'}</v></c>`
          );
          continue;
        }

        if (col.kind === 'date' || fmt === 'date') {
          const strVal = formatFormulaScalar(val);
          const serial = isoDateToExcelSerial(strVal);
          if (serial !== null) {
            colWidths[c] = Math.max(colWidths[c], 14);
            cellsXml.push(`<c r="${ref}" s="7"><v>${String(serial)}</v></c>`);
            continue;
          }
        }

        const scaled = scalarToScaled(val);
        if (
          scaled !== null &&
          (isDecimalValue(val) || typeof val === 'number')
        ) {
          const decStr = isDecimalValue(val)
            ? val.value
            : formatScaledDecimal(scaled);

          numericColSums.set(c, (numericColSums.get(c) ?? 0n) + scaled);
          numericColHasValue.add(c);
          colWidths[c] = Math.min(
            48,
            Math.max(colWidths[c], decStr.length + 4)
          );

          if (decimalExceedsExcel15Digits(decStr)) {
            warnings.push(
              `Cell ${sheetName}!${ref} exceeded Excel 15-digit numeric precision and was exported as text.`
            );
            const cell = emitStringCellXml(
              ref,
              decStr,
              isZebra ? 2 : 0,
              isZebra
            );
            if (cell.neutralized) neutralizedCellCount += 1;
            cellsXml.push(cell.xml);
            continue;
          }

          let styleIdx = 6;
          if (fmt === 'currency') styleIdx = 3;
          else if (fmt === 'percent') styleIdx = 4;
          else if (fmt === 'integer' || !decStr.includes('.')) styleIdx = 5;

          let compiledFormula: string | null = null;
          if (formulaMode === 'compiled-formulas' && col.kind === 'formula') {
            compiledFormula = compilePlateFormulaToExcelA1(
              col.formula,
              excelRowNum,
              colLetterById,
              visibleSheetNameSet
            );
          }

          if (compiledFormula) {
            compiledFormulaCount += 1;
            cellsXml.push(
              `<c r="${ref}" s="${String(styleIdx)}"><f>${escapeXml(compiledFormula)}</f><v>${decStr}</v></c>`
            );
          } else {
            cellsXml.push(
              `<c r="${ref}" s="${String(styleIdx)}"><v>${decStr}</v></c>`
            );
          }
          continue;
        }

        const textVal = formatFormulaScalar(val);
        colWidths[c] = Math.min(48, Math.max(colWidths[c], textVal.length + 3));
        const cell = emitStringCellXml(ref, textVal, isZebra ? 2 : 0, isZebra);
        if (cell.neutralized) neutralizedCellCount += 1;
        cellsXml.push(cell.xml);
      }

      rowsXml.push(
        `<row r="${String(excelRowNum)}">${cellsXml.join('')}</row>`
      );
    }

    // Optional totals row for numeric columns.
    const lastDataRowNum = visibleRows.length + 1;
    if (
      includeTotalsRow &&
      visibleRows.length > 0 &&
      numericColHasValue.size > 0 &&
      colCount > 0
    ) {
      const totalRowNum = lastDataRowNum + 1;
      const totalCells: string[] = [];
      for (let c = 0; c < colCount; c++) {
        const letter = columnIndexToExcelLetters(c);
        const ref = `${letter}${String(totalRowNum)}`;
        if (c === 0 && !numericColHasValue.has(0)) {
          const cell = emitStringCellXml(ref, 'Total', 8, false);
          totalCells.push(cell.xml);
        } else if (numericColHasValue.has(c)) {
          const sumVal = formatScaledDecimal(numericColSums.get(c) ?? 0n);
          if (formulaMode === 'compiled-formulas') {
            const sumFormula = `SUM(${letter}2:${letter}${String(lastDataRowNum)})`;
            compiledFormulaCount += 1;
            totalCells.push(
              `<c r="${ref}" s="8"><f>${sumFormula}</f><v>${sumVal}</v></c>`
            );
          } else {
            totalCells.push(`<c r="${ref}" s="8"><v>${sumVal}</v></c>`);
          }
        }
      }
      rowsXml.push(
        `<row r="${String(totalRowNum)}">${totalCells.join('')}</row>`
      );
    }

    // Strict ECMA-376 worksheet element order: sheetViews -> cols -> sheetData -> autoFilter
    const sheetViewsXml = freezeHeader
      ? `<sheetViews><sheetView${ti === 0 ? ' tabSelected="1"' : ''} workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
      : `<sheetViews><sheetView${ti === 0 ? ' tabSelected="1"' : ''} workbookViewId="0"/></sheetViews>`;

    const colsXml =
      colCount > 0
        ? `<cols>${colWidths
            .map(
              (w, idx) =>
                `<col min="${String(idx + 1)}" max="${String(idx + 1)}" width="${String(w)}" customWidth="1"/>`
            )
            .join('')}</cols>`
        : '';

    const autoFilterXml =
      autoFilter && colCount > 0
        ? `<autoFilter ref="A1:${columnIndexToExcelLetters(colCount - 1)}${String(lastDataRowNum)}"/>`
        : '';

    worksheetXmls.push(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${
          sheetViewsXml
        }${colsXml}<sheetData>${rowsXml.join('')}</sheetData>${
          autoFilterXml
        }</worksheet>`
    );

    sheetStats.push({
      columnCount: colCount,
      compiledFormulaCount,
      neutralizedCellCount,
      rowCount: visibleRows.length,
      sheetName,
      tableId: tableInput.schema.id,
    });
  }

  // Optional executive summary sheet derived strictly from post-redaction sheetStats.
  if (includeSummary) {
    const summaryName = safeSheetNames.at(-1) ?? 'Summary';
    const summaryRows: string[] = [];
    const header0 = emitStringCellXml('A1', 'Sheet', 1, false).xml;
    const header1 = emitStringCellXml('B1', 'Rows', 1, false).xml;
    const header2 = emitStringCellXml('C1', 'Columns', 1, false).xml;
    summaryRows.push(`<row r="1">${header0}${header1}${header2}</row>`);

    let rNum = 2;
    for (const st of sheetStats) {
      const cA = emitStringCellXml(
        `A${String(rNum)}`,
        st.sheetName,
        0,
        false
      ).xml;
      const cB = `<c r="B${String(rNum)}" s="5"><v>${String(st.rowCount)}</v></c>`;
      const cC = `<c r="C${String(rNum)}" s="5"><v>${String(st.columnCount)}</v></c>`;
      summaryRows.push(`<row r="${String(rNum)}">${cA}${cB}${cC}</row>`);
      rNum += 1;
    }

    const notes = options?.summarySheet?.notes ?? [];
    for (const note of notes) {
      const cA = emitStringCellXml(`A${String(rNum)}`, note, 0, false).xml;
      summaryRows.push(`<row r="${String(rNum)}">${cA}</row>`);
      rNum += 1;
    }

    worksheetXmls.push(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
        '<cols><col min="1" max="1" width="32" customWidth="1"/><col min="2" max="2" width="14" customWidth="1"/><col min="3" max="3" width="14" customWidth="1"/></cols>' +
        `<sheetData>${summaryRows.join('')}</sheetData>` +
        '</worksheet>'
    );

    sheetStats.push({
      columnCount: 3,
      compiledFormulaCount: 0,
      neutralizedCellCount: 0,
      rowCount: sheetStats.length,
      sheetName: summaryName,
      tableId: '__summary__',
    });
  }

  const sheetCount = worksheetXmls.length;
  const contentTypesOverrides: string[] = [
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
  ];
  if (useSharedStrings) {
    contentTypesOverrides.push(
      '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>'
    );
  }
  const workbookSheetsXml: string[] = [];
  const wbRelsXml: string[] = [];

  for (let i = 0; i < sheetCount; i++) {
    const num = i + 1;
    const sheetName = safeSheetNames[i];
    contentTypesOverrides.push(
      `<Override PartName="/xl/worksheets/sheet${String(num)}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    );
    workbookSheetsXml.push(
      `<sheet name="${escapeXml(sheetName)}" sheetId="${String(num)}" r:id="rId${String(num)}"/>`
    );
    wbRelsXml.push(
      `<Relationship Id="rId${String(num)}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${String(num)}.xml"/>`
    );
  }

  const stylesRelId = sheetCount + 1;
  wbRelsXml.push(
    `<Relationship Id="rId${String(stylesRelId)}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
  );
  if (useSharedStrings) {
    wbRelsXml.push(
      `<Relationship Id="rId${String(stylesRelId + 1)}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>`
    );
  }

  const zipEntries: ZipArchiveEntryInput[] = [
    {
      data:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Default Extension="xml" ContentType="application/xml"/>${contentTypesOverrides.join(
          ''
        )}</Types>`,
      name: '[Content_Types].xml',
    },
    {
      data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        '</Relationships>',
      name: '_rels/.rels',
    },
    {
      data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        `<sheets>${workbookSheetsXml.join('')}</sheets>` +
        '</workbook>',
      name: 'xl/workbook.xml',
    },
    {
      data:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${wbRelsXml.join(
          ''
        )}</Relationships>`,
      name: 'xl/_rels/workbook.xml.rels',
    },
    {
      data: buildStylesXml(stylePreset),
      name: 'xl/styles.xml',
    },
  ];

  if (useSharedStrings) {
    const siXml = sharedStringsList
      .map((str) => {
        const preserve =
          str.startsWith(' ') || str.endsWith(' ') || str.includes('\n')
            ? ' xml:space="preserve"'
            : '';
        return `<si><t${preserve}>${escapeXml(str)}</t></si>`;
      })
      .join('');
    zipEntries.push({
      data:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${String(sharedStringsList.length)}" uniqueCount="${String(sharedStringsList.length)}">${
          siXml
        }</sst>`,
      name: 'xl/sharedStrings.xml',
    });
  }

  for (let i = 0; i < worksheetXmls.length; i++) {
    zipEntries.push({
      data: worksheetXmls[i],
      name: `xl/worksheets/sheet${String(i + 1)}.xml`,
    });
  }

  const bytes = buildTableIoZipArchive(zipEntries);
  if (bytes.byteLength > maxExportBytes) {
    return tableIoFailure(
      'tableio-export-too-large',
      `Exported workbook (${String(bytes.byteLength)} bytes) exceeds maxExportBytes (${String(maxExportBytes)}).`
    );
  }

  return {
    bytes,
    ok: true,
    partNames: zipEntries.map((e) => e.name),
    sheets: sheetStats,
    warnings,
  };
}

/** Serializes styled xlsx workbook from `workspace`, `options` into an external export artifact in the edge-safe engine. */
export function exportStyledXlsxWorkbook(
  workspace: RelationalWorkspaceInput,
  options?: StyledXlsxExportOptions
): StyledXlsxExportResult {
  const limits = resolveTableIoLimits(options?.limits);
  if (!isValidRelationalWorkspaceInput(workspace)) {
    return tableIoFailure(
      'tableio-invalid-workspace',
      'Workspace failed relational schema validation.'
    );
  }
  const evaluation = evaluateRelationalWorkspace(workspace, {
    maxRows: limits.maxRows,
    maxTables: limits.maxSheets,
    maxWorkCount: limits.maxWorkCount,
  });
  return exportEvaluatedXlsxWorkbook(evaluation, workspace, options);
}
