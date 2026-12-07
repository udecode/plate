import {
  formatFormulaScalar,
  formatScaledDecimal,
  type FormulaLimits,
  isDecimalValue,
  isFormulaError,
  type RecordFieldValue,
  scalarToScaled,
} from '../records/records-01';
import {
  isValidRelationalWorkspaceInput,
  type RelationalEvaluatedRow,
  type RelationalEvaluation,
  type RelationalWorkspaceInput,
} from '../records/records-09';
import { evaluateRelationalWorkspace } from '../records/records-10';
import { evaluateBasesQuery } from '../records/records-12';
import {
  BLOCKED_OBJECT_KEYS,
  nullProto,
  resolveTableIoLimits,
  type StyledXlsxExportOptions,
  type StyledXlsxExportResult,
  type StyledXlsxSheetStats,
  type ZipArchiveEntryInput,
} from './tableio-01';
import {
  buildTableIoZipArchive,
  escapeXml,
  stripIllegalXmlChars,
} from './tableio-02';
import { hasDangerousExcelLead } from './tableio-03';
import { columnIndexToExcelLetters } from './tableio-04';
import {
  buildStylesXml,
  compilePlateFormulaToExcelA1,
  decimalExceedsExcel15Digits,
  isoDateToExcelSerial,
  resolveRelationDisplay,
  sanitizeSheetNames,
  truncateSurrogateSafe,
} from './tableio-07';

/** Serializes evaluated xlsx workbook from `evaluation`, `workspace`, `options` into an external export artifact in the edge-safe engine. */
export function exportEvaluatedXlsxWorkbook(
  evaluation: RelationalEvaluation,
  workspace: RelationalWorkspaceInput,
  options?: StyledXlsxExportOptions
): StyledXlsxExportResult {
  const limits = resolveTableIoLimits(options?.limits);
  const maxExportBytes = options?.maxExportBytes ?? limits.maxExportBytes;

  if (evaluation.budgetExceeded) {
    return {
      code: 'tableio-budget-exceeded',
      message: 'Relational evaluation exceeded work budget before export.',
      ok: false,
    };
  }

  const orderedTables = workspace.tables.filter((t) =>
    options?.tableIds ? options.tableIds.includes(t.schema.id) : true
  );
  if (orderedTables.length === 0) {
    return {
      code: 'tableio-invalid-workspace',
      message: 'No tables available to export.',
      ok: false,
    };
  }

  const summarySheet = options?.summarySheet;
  const includeSummary = Boolean(summarySheet);
  const totalSheetCount = orderedTables.length + (includeSummary ? 1 : 0);
  if (totalSheetCount > limits.maxSheets) {
    return {
      code: 'tableio-sheet-limit-exceeded',
      message: `Export sheet count (${String(totalSheetCount)}) exceeds maxSheets (${String(limits.maxSheets)}).`,
      ok: false,
    };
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
          return {
            code: 'tableio-cell-limit-exceeded',
            message: `Workbook export exceeds maxCells (${String(limits.maxCells)}).`,
            ok: false,
          };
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
    return {
      code: 'tableio-export-too-large',
      message: `Exported workbook (${String(bytes.byteLength)} bytes) exceeds maxExportBytes (${String(maxExportBytes)}).`,
      ok: false,
    };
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
    return {
      code: 'tableio-invalid-workspace',
      message: 'Workspace failed relational schema validation.',
      ok: false,
    };
  }
  const evaluation = evaluateRelationalWorkspace(workspace, {
    maxRows: limits.maxRows,
    maxTables: limits.maxSheets,
    maxWorkCount: limits.maxWorkCount,
  });
  return exportEvaluatedXlsxWorkbook(evaluation, workspace, options);
}
