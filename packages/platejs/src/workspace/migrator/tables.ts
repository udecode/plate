import { sha256HexSync } from '../../internal/edge-crypto';
import {
  hasDangerousCsvFormulaLead,
  quoteCsvField,
  readCsvRecords,
} from '../../internal/edge-csv';
import { compareStrings } from '../../internal/engine-kit';
import { writeNote } from './cloud-safe';
import {
  DLP_OUTCOME,
  DLP_REASON,
  scanMigrationDlpMatches,
  toDlpFinding,
} from './dlp';
import { escapeMarkdownTextFromHtml } from './markdown';
import {
  allocateUniqueVaultPath,
  sanitizeMigratedSegment,
  sanitizeMigratedVaultPath,
} from './paths';
import {
  isDangerousCsvFormulaCell,
  normalizeText,
  stripLeadingZeroWidthAndControls,
} from './policy';
import type {
  MigratedDocument,
  MigratedRecordCell,
  MigratedRecordColumn,
  MigratedRecordColumnKind,
  MigratedRecordRow,
  MigratedRecordTable,
  MigrationCsvFormulaPolicy,
  MigrationRun,
  NormalizedSourceTable,
  QuarantineFinding,
  StrictFrontmatterScalar,
} from './types';

/** The size of the file is checked before this. */
const NO_LIMITS = {
  maxCellChars: Number.POSITIVE_INFINITY,
  maxCells: Number.POSITIVE_INFINITY,
  maxColumns: Number.POSITIVE_INFINITY,
  maxRows: Number.POSITIVE_INFINITY,
};

/** Reads a CSV file by its header. Rows without any text are left out. */
export function parseCsvTable(text: string): Readonly<{
  headers: readonly string[];
  rows: ReadonlyArray<Readonly<Record<string, string>>>;
}> {
  const source = normalizeText(text);
  const read = (csv: string) =>
    [...readCsvRecords(csv, ',', NO_LIMITS)]
      .map((record) => record.map((cell) => cell.trim()))
      .filter((record) => record.some(Boolean));
  let records: string[][];
  try {
    records = read(source);
  } catch {
    // The last quote has no partner. The rest of the file is then one cell, and every row before it is kept.
    records = read(`${source}"`);
  }
  const [first = [], ...rest] = records;
  const headers = first.map((name, index) => name || `Column ${index + 1}`);
  const rows = rest.map((record) =>
    Object.fromEntries(
      headers.map((name, index) => [name, record[index] ?? ''])
    )
  );
  return { headers, rows };
}

/** The first kind that fits every filled cell of a column. */
const COLUMN_KINDS: ReadonlyArray<readonly [MigratedRecordColumnKind, RegExp]> =
  [
    ['boolean', /^(?:true|false|yes|no|checked|unchecked)$/i],
    ['number', /^-?\$?\d[\d,]*(?:\.\d+)?%?$/],
    ['date', /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2})?/],
    ['url', /^https?:\/\/\S+$/i],
    ['email', /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/],
  ];
const MOST_OPTIONS = 12;

function inferColumnKind(
  values: readonly string[]
): Pick<MigratedRecordColumn, 'kind' | 'options'> {
  const filled = values.map((value) => value.trim()).filter(Boolean);
  if (filled.length === 0) return { kind: 'text' };
  const found = COLUMN_KINDS.find(([, pattern]) =>
    filled.every((value) => pattern.test(value))
  );
  if (found) return { kind: found[0] };
  const options = [...new Set(filled)].sort(compareStrings);
  const isSelect =
    options.length <= MOST_OPTIONS && options.length < filled.length;
  return isSelect ? { kind: 'select', options } : { kind: 'text' };
}

function coerceCell(
  raw: string,
  kind: MigratedRecordColumnKind
): MigratedRecordCell {
  const text = raw.trim();
  if (!text) return null;
  if (kind === 'boolean') return /^(?:true|yes|checked)$/i.test(text);
  if (kind !== 'number') return text;
  const number = Number(text.replaceAll(/[$%,]/g, ''));
  return Number.isFinite(number) ? number : text;
}

export function formatMarkdownTable(
  headers: readonly string[],
  rows: ReadonlyArray<readonly string[]>
): string {
  const toLine = (cells: readonly string[]) => `| ${cells.join(' | ')} |`;
  const toCell = (text = '') =>
    text.replaceAll('|', '\\|').replaceAll(/\r?\n/g, ' ');
  return [
    toLine(headers.map(toCell)),
    toLine(headers.map(() => '---')),
    ...rows.map((row) => toLine(headers.map((_, index) => toCell(row[index])))),
  ].join('\n');
}

function toCsvLine(cells: readonly string[]): string {
  const safe = cells.map((cell) => {
    const isFormula =
      stripLeadingZeroWidthAndControls(cell) &&
      hasDangerousCsvFormulaLead(cell, { skipBidiAndZeroWidth: true });
    return quoteCsvField(isFormula ? `'${cell}` : cell);
  });
  return safe.join(',');
}

const FORMULA_OUTCOME: Readonly<
  Record<MigrationCsvFormulaPolicy, QuarantineFinding['action']>
> = { block: 'blocked', flag: 'quarantined', neutralize: 'neutralized' };

/** Makes a table file and one note for each row. From the first secret on, everything of the table is private. */
function materializeTable(
  { name, rows: sourceRows, sourcePath }: NormalizedSourceTable,
  run: MigrationRun
): Readonly<{ notes: MigratedDocument[]; table: MigratedRecordTable }> | null {
  const { csvFormulaPolicy, dlpAction, ledger, quarantine, usedPaths } = run;
  const headers = [...new Set(sourceRows.flatMap((row) => Object.keys(row)))];
  if (headers.length === 0) return null;
  const usedIds = new Set<string>();
  const columns = headers.map((header, index): MigratedRecordColumn => {
    const id = sanitizeMigratedSegment(header, `col_${index + 1}`)
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/g, '_');
    return {
      // Names without a Latin letter all turn into `_`.
      id: allocateUniqueVaultPath(id, usedIds).path,
      name: header,
      ...inferColumnKind(
        sourceRows.map((row) => run.redact(row[header] ?? ''))
      ),
    };
  });
  const slug = sanitizeMigratedSegment(name, 'table')
    .toLowerCase()
    .replaceAll(/\s+/g, '-');
  const { path: basePath } = allocateUniqueVaultPath(
    `bases/${slug}.base`,
    usedPaths
  );

  let reasons: readonly string[] = [];
  let formulas = 0;
  const protect = (raw: string): string => {
    let text = raw;
    if (isDangerousCsvFormulaCell(raw)) {
      formulas += 1;
      if (csvFormulaPolicy === 'neutralize') text = `'${raw}`;
      if (csvFormulaPolicy === 'block') text = '[BLOCKED:formula]';
    }
    const matches = scanMigrationDlpMatches(text, run.dlpDetectors);
    if (matches.length === 0) return text;
    reasons = [DLP_REASON];
    quarantine.push(
      toDlpFinding(matches, {
        action: DLP_OUTCOME[dlpAction],
        code: 'migration-record-dlp-hit',
        sourcePath,
        targetPath: basePath,
      })
    );
    if (dlpAction === 'block') return '[QUARANTINED:dlp]';
    return run.redact(text);
  };

  const notes: MigratedDocument[] = [];
  const rows = sourceRows.map((row, index): MigratedRecordRow => {
    const cells = Object.fromEntries(
      columns.map((column) => [
        column.id,
        coerceCell(protect(row[column.name] ?? ''), column.kind),
      ])
    );
    const first = cells[columns[0].id];
    const title =
      (typeof first === 'string' && first.trim()) || `${name} Row ${index + 1}`;
    const { path } = allocateUniqueVaultPath(
      sanitizeMigratedVaultPath(`docs/${slug}/${title}.md`, {
        defaultExt: '.md',
      }),
      usedPaths
    );
    const imported: Record<string, StrictFrontmatterScalar> = {
      record_table: slug,
      source: run.input.source,
      ...cells,
      title,
    };
    const body = `# ${escapeMarkdownTextFromHtml(title)}`;
    notes.push({
      ...writeNote(imported, `${body}\n`, run.cloudSafePolicy, reasons[0]),
      assets: [],
      body,
      cloudSafe: { private: reasons.length > 0, reasons },
      externalAssetUrls: [],
      rewrittenLinks: [],
      sourcePath: `${sourcePath}#row-${index + 1}`,
      title,
      vaultPath: path,
    });
    return { cells, id: `${slug}-${index + 1}`, rowNotePath: path, title };
  });

  if (formulas > 0) {
    const code = 'migration-csv-formula-injection';
    const verb = csvFormulaPolicy === 'block' ? 'Blocked' : 'Neutralized';
    quarantine.push({
      action: FORMULA_OUTCOME[csvFormulaPolicy],
      category: 'csv-injection',
      code,
      count: formulas,
      sourcePath,
      targetPath: basePath,
    });
    ledger.push({
      category: 'formula',
      code,
      detail: `${verb} ${formulas} spreadsheet formula/DDE payload(s) in "${name}".`,
      severity: 'quarantined',
      sourcePath,
      targetPath: basePath,
    });
  }

  const grid = rows.map(({ cells }) =>
    columns.map(({ id }) => String(cells[id] ?? ''))
  );
  const csv = [headers, ...grid].map(toCsvLine).join('\n');
  const isPrivate = reasons.length > 0;
  const baseYaml = `name: ${JSON.stringify(name)}
cloud_safe_private: ${isPrivate}
filters:
  and:
    - ${JSON.stringify(`record_table == "${slug}"`)}
views:
  - type: table
    name: ${JSON.stringify(name)}
    order:
${columns.map(({ id }) => `      - ${JSON.stringify(id)}\n`).join('')}`;
  const table: MigratedRecordTable = {
    basePath,
    baseYaml,
    cloudSafe: { private: isPrivate, reasons },
    columns,
    csvExportSafe: `${csv}\n`,
    markdownTable: formatMarkdownTable(headers, grid),
    name,
    rowNotePaths: rows.map((row) => row.rowNotePath),
    rows,
    sha256: sha256HexSync(baseYaml + csv),
    sourcePath,
  };
  return { notes, table };
}

export function materializeMigrationTables(run: MigrationRun): Readonly<{
  records: MigratedRecordTable[];
  rowNotes: MigratedDocument[];
}> {
  const made = (run.input.tables ?? [])
    .slice(0, run.limits.maxRecordTables)
    .flatMap((source) => materializeTable(source, run) ?? []);
  return {
    records: made.map(({ table }) => table),
    rowNotes: made.flatMap(({ notes }) => notes),
  };
}
