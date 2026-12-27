import { formatIsoDate } from '../records/dates';
import { columnIndexToExcelLetters } from './columns';
import { deduplicateHeaders } from './csv';
import { nullProto } from './encoding';
import { isSafeExcelFormula } from './excel-formulas';
import {
  inferTableColumns,
  normalizeExcelFloatString,
  parseStrictIsoDateString,
} from './inference';
import {
  resolveTableIoLimits,
  tableIoFailure,
  type TableIoDetectedFormula,
  type TableIoErrorCode,
  type TableIoLimits,
  type TableIoParseResult,
  type TableIoParsedTable,
} from './tables';
import { scanSafeXml } from './xml';
import { readSafeZipArchive, type SafeZipEntry } from './zip';

/** Structured payload carrying `limits`, `sheetIndex`, `sheetName` for the edge-safe engine. */
export type ParseXlsxOptions = Readonly<{
  limits?: TableIoLimits;
  sheetIndex?: number;
  sheetName?: string;
}>;

// OOXML `.xlsx` Parser (ECMA-376, safe ZIP + callback XML scanner)

const EXTERNAL_URI_SCHEME_RE = /^(?:[a-z][a-z0-9+.-]*:|\\\\)/i;

function resolveArchiveRelativePath(
  baseDir: string,
  target: string
): string | null {
  if (!target || target.includes('\\') || target.includes('\0')) return null;
  if (EXTERNAL_URI_SCHEME_RE.test(target)) return null;
  const cleaned = target.startsWith('/')
    ? target.slice(1)
    : baseDir
      ? `${baseDir}/${target}`
      : target;
  const parts: string[] = [];
  for (const seg of cleaned.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (parts.length === 0) return null;
      parts.pop();
    } else {
      parts.push(seg);
    }
  }
  return parts.join('/');
}

function parseExcelColumnLetters(letters: string): number {
  let col = 0;
  for (let i = 0; i < letters.length; i++) {
    const code = letters.charCodeAt(i) - 64;
    if (code < 1 || code > 26) return -1;
    col = col * 26 + code;
  }
  return col - 1;
}

function parseExcelCellRef(ref: string): { col: number; row: number } | null {
  const m = /^([A-Za-z]{1,3})(\d+)$/.exec(ref.trim());
  if (!m) return null;
  const col = parseExcelColumnLetters(m[1].toUpperCase());
  const row = Number.parseInt(m[2], 10) - 1;
  if (col < 0 || col > 16_383 || row < 0) return null;
  return { col, row };
}

function excelSerialToIsoDate(
  serial: number,
  date1904: boolean
): string | null {
  if (!Number.isFinite(serial)) return null;
  const wholeDays = Math.floor(serial);
  if (date1904) {
    // 1904-01-01 is Unix day -24107
    const unixDay = wholeDays - 24_107;
    return formatIsoDate(unixDay);
  }
  // Excel 1900 epoch with Lotus 1-2-3 leap-year bug (serial 60 = bogus 1900-02-29)
  if (wholeDays < 1) return null;
  const adjusted = wholeDays > 60 ? wholeDays - 1 : wholeDays;
  // Serial 1 = 1900-01-01 = Unix day -25567
  const unixDay = adjusted - 25_568;
  return formatIsoDate(unixDay);
}

function isBuiltInDateNumFmt(numFmtId: number): boolean {
  return (
    (numFmtId >= 14 && numFmtId <= 22) || (numFmtId >= 45 && numFmtId <= 47)
  );
}

function isCustomDateFormatCode(formatCode: string): boolean {
  const stripped = formatCode
    .replaceAll(/"[^"]*"/g, '')
    .replaceAll(/\[[^\]]*\]/g, '')
    .replaceAll(/\\./g, '');
  return /[dmy]/i.test(stripped) && !/^[#0.,?%+\-E\s]+$/i.test(stripped);
}

/** Parses and validates xlsx source from `bytes`, `options` for the edge-safe engine. */
export async function parseXlsxSource(
  bytes: Uint8Array,
  options?: ParseXlsxOptions
): Promise<TableIoParseResult> {
  const limits = resolveTableIoLimits(options?.limits);
  const zip = await readSafeZipArchive(bytes, limits);
  if (!zip.ok) return zip;

  const entryMap = new Map<string, SafeZipEntry>();
  for (const entry of zip.entries) {
    const lower = entry.name.toLowerCase();
    if (
      lower.includes('vbaproject.bin') ||
      lower.startsWith('xl/macrosheets/') ||
      lower.startsWith('xl/dialogsheets/')
    ) {
      return tableIoFailure(
        'tableio-macro-blocked',
        `Macro-enabled workbook part rejected: ${entry.name.slice(0, 64)}.`
      );
    }
    if (lower.startsWith('xl/externallinks/')) {
      return tableIoFailure(
        'tableio-external-relationship',
        'External workbook links are forbidden.'
      );
    }
    entryMap.set(lower, entry);
  }

  const readEntryUtf8 = (
    path: string
  ):
    | { ok: false; code: TableIoErrorCode; message: string }
    | { ok: true; text: string } => {
    const e = entryMap.get(path.toLowerCase());
    if (!e) {
      return tableIoFailure(
        'tableio-invalid-xlsx',
        `Missing required workbook part: ${path}.`
      );
    }
    try {
      return {
        ok: true,
        text: new TextDecoder('utf-8', { fatal: true }).decode(e.data),
      };
    } catch {
      return tableIoFailure(
        'tableio-invalid-xlsx',
        `Invalid UTF-8 in workbook part: ${path}.`
      );
    }
  };

  // Validate ALL .rels files in the archive for TargetMode="External" or external URIs.
  const parseRelsFile = (
    relsPath: string,
    baseDir: string
  ):
    | Readonly<{ code: TableIoErrorCode; message: string; ok: false }>
    | Readonly<{ byId: Map<string, string>; ok: true }> => {
    const content = readEntryUtf8(relsPath);
    if (!content.ok) return content;
    const byId = new Map<string, string>();
    let relError: { code: TableIoErrorCode; message: string } | null = null;
    const scan = scanSafeXml(
      content.text,
      {
        onOpenTag(localName, attrs) {
          if (relError || localName !== 'Relationship') return;
          const targetMode = (attrs.TargetMode ?? '').trim().toLowerCase();
          const target = (attrs.Target ?? '').trim();
          const id = (attrs.Id ?? '').trim();
          if (
            targetMode === 'external' ||
            EXTERNAL_URI_SCHEME_RE.test(target)
          ) {
            relError = {
              code: 'tableio-external-relationship',
              message: `External relationship rejected in ${relsPath}.`,
            };
            return;
          }
          const resolved = resolveArchiveRelativePath(baseDir, target);
          if (!resolved) {
            relError = {
              code: 'tableio-path-traversal',
              message: `Unsafe relationship target in ${relsPath}.`,
            };
            return;
          }
          if (id) byId.set(id, resolved);
        },
      },
      limits
    );
    if (!scan.ok) return scan;
    if (relError) {
      return {
        ...(relError as { code: TableIoErrorCode; message: string }),
        ok: false,
      };
    }
    return { byId, ok: true };
  };

  // Scan every .rels part in the archive.
  for (const entry of zip.entries) {
    if (entry.name.toLowerCase().endsWith('.rels')) {
      const parent = entry.name.replace(/\/?_rels\/[^/]+$/i, '');
      const check = parseRelsFile(entry.name, parent);
      if (!check.ok) return check;
    }
  }

  const rootRels = parseRelsFile('_rels/.rels', '');
  if (!rootRels.ok) return rootRels;
  const workbookPath =
    [...rootRels.byId.values()].find((p) =>
      p.toLowerCase().endsWith('workbook.xml')
    ) ?? 'xl/workbook.xml';
  const workbookDir = workbookPath.includes('/')
    ? workbookPath.slice(0, workbookPath.lastIndexOf('/'))
    : '';
  const workbookFileName = workbookPath.includes('/')
    ? workbookPath.slice(workbookPath.lastIndexOf('/') + 1)
    : workbookPath;
  const workbookRelsPath = workbookDir
    ? `${workbookDir}/_rels/${workbookFileName}.rels`
    : `_rels/${workbookFileName}.rels`;

  const wbRels = parseRelsFile(workbookRelsPath, workbookDir);
  if (!wbRels.ok) return wbRels;

  const wbXml = readEntryUtf8(workbookPath);
  if (!wbXml.ok) return wbXml;

  let date1904 = false;
  const sheetsMeta: Array<{ name: string; rId: string; state: string }> = [];
  const wbScan = scanSafeXml(
    wbXml.text,
    {
      onOpenTag(localName, attrs) {
        if (localName === 'workbookPr') {
          if (attrs.date1904 === '1' || attrs.date1904 === 'true') {
            date1904 = true;
          }
        } else if (localName === 'sheet') {
          const name = attrs.name ?? `Sheet${String(sheetsMeta.length + 1)}`;
          const rId = attrs['r:id'] ?? attrs.id ?? '';
          const state = attrs.state ?? 'visible';
          sheetsMeta.push({ name, rId, state });
        }
      },
    },
    limits
  );
  if (!wbScan.ok) return wbScan;
  if (sheetsMeta.length === 0) {
    return tableIoFailure(
      'tableio-invalid-xlsx',
      'Workbook contains no worksheets.'
    );
  }
  if (sheetsMeta.length > limits.maxSheets) {
    return tableIoFailure(
      'tableio-sheet-limit-exceeded',
      `Workbook sheet count (${String(sheetsMeta.length)}) exceeds maxSheets (${String(limits.maxSheets)}).`
    );
  }

  // Optional sharedStrings.xml (ignore <rPh> phonetic runs).
  const sharedStrings: string[] = [];
  const ssPath = [...wbRels.byId.values()].find((p) =>
    p.toLowerCase().endsWith('sharedstrings.xml')
  );
  if (ssPath && entryMap.has(ssPath.toLowerCase())) {
    const ssXml = readEntryUtf8(ssPath);
    if (!ssXml.ok) return ssXml;
    let inSi = false;
    let inT = false;
    let rPhDepth = 0;
    let buf = '';
    const ssScan = scanSafeXml(
      ssXml.text,
      {
        onCloseTag(localName) {
          if (localName === 'rPh' && rPhDepth > 0) {
            rPhDepth -= 1;
          } else if (localName === 't') {
            inT = false;
          } else if (localName === 'si' && inSi) {
            inSi = false;
            sharedStrings.push(buf);
            buf = '';
          }
        },
        onOpenTag(localName) {
          if (localName === 'si') {
            inSi = true;
            buf = '';
          } else if (localName === 'rPh') {
            rPhDepth += 1;
          } else if (localName === 't' && inSi && rPhDepth === 0) {
            inT = true;
          }
        },
        onText(text) {
          if (inSi && inT && rPhDepth === 0) {
            buf += text;
          }
        },
      },
      limits
    );
    if (!ssScan.ok) return ssScan;
  }

  // Optional styles.xml (for date number format detection).
  const dateStyleIndices = new Set<number>();
  const stylesPath = [...wbRels.byId.values()].find((p) =>
    p.toLowerCase().endsWith('styles.xml')
  );
  if (stylesPath && entryMap.has(stylesPath.toLowerCase())) {
    const stXml = readEntryUtf8(stylesPath);
    if (!stXml.ok) return stXml;
    const customDateFmtIds = new Set<number>();
    let inCellXfs = false;
    let xfIndex = 0;
    const stScan = scanSafeXml(
      stXml.text,
      {
        onCloseTag(localName) {
          if (localName === 'cellXfs') inCellXfs = false;
        },
        onOpenTag(localName, attrs) {
          if (localName === 'numFmt') {
            const id = Number.parseInt(attrs.numFmtId ?? '', 10);
            const code = attrs.formatCode ?? '';
            if (Number.isFinite(id) && isCustomDateFormatCode(code)) {
              customDateFmtIds.add(id);
            }
          } else if (localName === 'cellXfs') {
            inCellXfs = true;
            xfIndex = 0;
          } else if (localName === 'xf' && inCellXfs) {
            const numFmtId = Number.parseInt(attrs.numFmtId ?? '0', 10);
            if (
              isBuiltInDateNumFmt(numFmtId) ||
              customDateFmtIds.has(numFmtId)
            ) {
              dateStyleIndices.add(xfIndex);
            }
            xfIndex += 1;
          }
        },
      },
      limits
    );
    if (!stScan.ok) return stScan;
  }

  const targetSheets = sheetsMeta.filter((s, idx) => {
    if (options?.sheetName !== undefined) return s.name === options.sheetName;
    if (options?.sheetIndex !== undefined) return idx === options.sheetIndex;
    return true;
  });

  if (targetSheets.length === 0) {
    return tableIoFailure(
      'tableio-invalid-xlsx',
      'Requested worksheet was not found in workbook.'
    );
  }

  const parsedTables: TableIoParsedTable[] = [];
  const allWarnings: string[] = [];

  for (const sheet of targetSheets) {
    const sheetPath = wbRels.byId.get(sheet.rId);
    if (!sheetPath) {
      return tableIoFailure(
        'tableio-invalid-xlsx',
        `Worksheet relationship "${sheet.rId}" missing for sheet "${sheet.name}".`
      );
    }
    const sheetXml = readEntryUtf8(sheetPath);
    if (!sheetXml.ok) return sheetXml;

    const rowGrid = new Map<number, Map<number, string>>();
    const detectedFormulas: TableIoDetectedFormula[] = [];
    const sheetWarnings: string[] = [];

    let currentRowIdx = -1;
    let nextColIdx = 0;
    let inCell = false;
    let cellType = '';
    let cellStyleIdx = -1;
    let cellRefStr = '';
    let cellColIdx = 0;
    let cellRowIdx = 0;
    let inV = false;
    let inIs = false;
    let inT = false;
    let inF = false;
    let vBuf = '';
    let isBuf = '';
    let fBuf = '';
    let cellCount = 0;
    let maxColSeen = -1;
    let limitError: { code: TableIoErrorCode; message: string } | null = null;

    const sheetScan = scanSafeXml(
      sheetXml.text,
      {
        onCloseTag(localName) {
          if (limitError) return;
          if (localName === 'v') {
            inV = false;
          } else if (localName === 't') {
            inT = false;
          } else if (localName === 'is') {
            inIs = false;
          } else if (localName === 'f') {
            inF = false;
          } else if (localName === 'c' && inCell) {
            inCell = false;
            if (fBuf.trim()) {
              const trimmedF = fBuf.trim();
              detectedFormulas.push({
                cellRef:
                  cellRefStr ||
                  `${columnIndexToExcelLetters(cellColIdx)}${String(cellRowIdx + 1)}`,
                dangerous: !isSafeExcelFormula(trimmedF),
                formula: trimmedF,
                sheetName: sheet.name,
              });
            }

            let valStr = '';
            if (cellType === 's') {
              const ssIdx = Number.parseInt(vBuf.trim(), 10);
              valStr =
                Number.isFinite(ssIdx) &&
                ssIdx >= 0 &&
                ssIdx < sharedStrings.length
                  ? sharedStrings[ssIdx]
                  : '';
            } else if (cellType === 'inlineStr') {
              valStr = isBuf;
            } else if (cellType === 'b') {
              valStr = vBuf.trim() === '1' ? 'true' : 'false';
            } else if (cellType === 'd') {
              valStr = parseStrictIsoDateString(vBuf) ?? vBuf.trim();
            } else if (cellType === 'str' || cellType === 'e') {
              valStr = vBuf;
            } else if (vBuf.trim() !== '') {
              // Numeric or date serial cell.
              const numVal = Number(vBuf.trim());
              if (
                cellStyleIdx >= 0 &&
                dateStyleIndices.has(cellStyleIdx) &&
                Number.isFinite(numVal)
              ) {
                valStr =
                  excelSerialToIsoDate(numVal, date1904) ??
                  normalizeExcelFloatString(vBuf);
              } else {
                valStr = normalizeExcelFloatString(vBuf);
              }
            }

            if (valStr.length > limits.maxCellChars) {
              limitError = {
                code: 'tableio-cell-limit-exceeded',
                message: `Cell value exceeds maxCellChars (${String(limits.maxCellChars)}).`,
              };
              return;
            }

            let rowMap = rowGrid.get(cellRowIdx);
            if (!rowMap) {
              if (rowGrid.size >= limits.maxRows + 1) {
                limitError = {
                  code: 'tableio-row-limit-exceeded',
                  message: `Worksheet "${sheet.name}" exceeds maxRows (${String(limits.maxRows)}).`,
                };
                return;
              }
              rowMap = new Map<number, string>();
              rowGrid.set(cellRowIdx, rowMap);
            }
            rowMap.set(cellColIdx, valStr);
            if (cellColIdx > maxColSeen) maxColSeen = cellColIdx;
          }
        },
        onOpenTag(localName, attrs) {
          if (limitError) return;
          if (localName === 'row') {
            const explicitRow = attrs.r ? Number.parseInt(attrs.r, 10) - 1 : -1;
            currentRowIdx =
              Number.isFinite(explicitRow) && explicitRow >= 0
                ? explicitRow
                : currentRowIdx + 1;
            nextColIdx = 0;
            if (rowGrid.size > limits.maxRows + 1) {
              limitError = {
                code: 'tableio-row-limit-exceeded',
                message: `Worksheet "${sheet.name}" exceeds maxRows (${String(limits.maxRows)}).`,
              };
            }
          } else if (localName === 'c') {
            cellCount += 1;
            if (cellCount > limits.maxCells) {
              limitError = {
                code: 'tableio-cell-limit-exceeded',
                message: `Worksheet "${sheet.name}" exceeds maxCells (${String(limits.maxCells)}).`,
              };
              return;
            }
            inCell = true;
            cellType = attrs.t ?? '';
            cellStyleIdx = attrs.s ? Number.parseInt(attrs.s, 10) : -1;
            cellRefStr = attrs.r ?? '';
            const parsedRef = cellRefStr ? parseExcelCellRef(cellRefStr) : null;
            if (parsedRef) {
              cellRowIdx = parsedRef.row;
              cellColIdx = parsedRef.col;
              nextColIdx = parsedRef.col + 1;
            } else {
              cellRowIdx = Math.max(0, currentRowIdx);
              cellColIdx = nextColIdx;
              nextColIdx += 1;
            }
            if (cellColIdx >= limits.maxColumns) {
              limitError = {
                code: 'tableio-column-limit-exceeded',
                message: `Worksheet "${sheet.name}" exceeds maxColumns (${String(limits.maxColumns)}).`,
              };
              return;
            }
            vBuf = '';
            isBuf = '';
            fBuf = '';
            inV = false;
            inIs = false;
            inT = false;
            inF = false;
          } else if (localName === 'v' && inCell) {
            inV = true;
          } else if (localName === 'is' && inCell) {
            inIs = true;
          } else if (localName === 't' && inCell && inIs) {
            inT = true;
          } else if (localName === 'f' && inCell) {
            inF = true;
          }
        },
        onText(text) {
          if (limitError || !inCell) return;
          if (inV) vBuf += text;
          else if (inIs && inT) isBuf += text;
          else if (inF) fBuf += text;
        },
      },
      limits
    );
    if (!sheetScan.ok) return sheetScan;
    if (limitError) {
      return {
        ...(limitError as { code: TableIoErrorCode; message: string }),
        ok: false,
      };
    }

    const sortedRowIndices = [...rowGrid.keys()].sort((a, b) => a - b);
    if (sortedRowIndices.length === 0 || maxColSeen < 0) {
      sheetWarnings.push(`Worksheet "${sheet.name}" is empty.`);
      allWarnings.push(...sheetWarnings);
      parsedTables.push({
        detectedFormulas,
        format: 'xlsx',
        headers: [],
        inferredColumns: [],
        name: sheet.name,
        rows: [],
        warnings: sheetWarnings,
      });
      continue;
    }

    const colCount = maxColSeen + 1;
    const headerRowMap = rowGrid.get(sortedRowIndices[0]);
    const rawHeaders: string[] = [];
    for (let c = 0; c < colCount; c++) {
      rawHeaders.push(headerRowMap?.get(c) ?? '');
    }
    const headers = deduplicateHeaders(rawHeaders);

    const rows: Array<Record<string, string>> = [];
    const rowMissingHeaders: Array<Set<string>> = [];

    for (let ri = 1; ri < sortedRowIndices.length; ri++) {
      const rMap = rowGrid.get(sortedRowIndices[ri]);
      if (!rMap) continue;
      const rowObj = nullProto<string>();
      const missing = new Set<string>();
      let hasNonEmpty = false;
      for (let c = 0; c < headers.length; c++) {
        const h = headers[c];
        const val = rMap.get(c);
        if (val === undefined) {
          missing.add(h);
          rowObj[h] = '';
        } else {
          rowObj[h] = val;
          if (val.trim() !== '') hasNonEmpty = true;
        }
      }
      if (!hasNonEmpty) continue;
      rows.push(rowObj);
      rowMissingHeaders.push(missing);
    }

    if (detectedFormulas.length > 0) {
      sheetWarnings.push(
        `Worksheet "${sheet.name}" contains ${String(detectedFormulas.length)} formula cell(s); cached values were imported without executing formulas.`
      );
    }

    const inferredColumns = inferTableColumns(headers, rows);
    allWarnings.push(...sheetWarnings);
    parsedTables.push({
      detectedFormulas,
      format: 'xlsx',
      headers,
      inferredColumns,
      name: sheet.name,
      rowMissingHeaders,
      rows,
      warnings: sheetWarnings,
    });
  }

  return { ok: true, tables: parsedTables, warnings: allWarnings };
}
