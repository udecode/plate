import { sha256HexSync } from '../../internal/edge-crypto';
import {
  hasDangerousCsvFormulaLead,
  quoteCsvField,
} from '../../internal/edge-csv';
import { compareStrings } from '../values';
import { emitStrictFrontmatter } from './cloud-safe';
import { redactDlpText, scanMigrationDlpMatches } from './dlp';
import { escapeMarkdownTextFromHtml } from './markdown';
import {
  allocateUniqueVaultPath,
  sanitizeMigratedSegment,
  sanitizeMigratedVaultPath,
} from './paths';
import {
  BOM,
  type ResolvedMigrationLimits,
  isDangerousCsvFormulaCell,
  stripLeadingZeroWidthAndControls,
} from './policy';
import type {
  LossFidelityEntry,
  MigratedDocument,
  MigratedRecordCell,
  MigratedRecordColumn,
  MigratedRecordColumnKind,
  MigratedRecordRow,
  MigratedRecordTable,
  MigrationCloudSafePolicy,
  MigrationCsvFormulaPolicy,
  MigrationDlpAction,
  MigrationDlpDetector,
  NormalizedWorkspaceInput,
  QuarantineFinding,
  StrictFrontmatterScalar,
} from './types';

function sanitizeCsvExportCell(raw: string): string {
  if (stripLeadingZeroWidthAndControls(raw).length === 0) return raw;
  return hasDangerousCsvFormulaLead(raw, { skipBidiAndZeroWidth: true })
    ? `'${raw}`
    : raw;
}

/** Evaluates parse csv table in the workspace migrator and CloudSafe import engine. */
export function parseCsvTable(text: string): Readonly<{
  headers: readonly string[];
  rows: ReadonlyArray<Readonly<Record<string, string>>>;
}> {
  const cleaned = (text.startsWith(BOM) ? text.slice(1) : text).replaceAll(
    /\r\n?/g,
    '\n'
  );
  const grid: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      if (row.some((c) => c.trim().length > 0)) {
        grid.push(row);
      }
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  if (row.some((c) => c.trim().length > 0)) {
    grid.push(row);
  }
  if (grid.length === 0) return { headers: [], rows: [] };

  const headers = grid[0].map((h, idx) => h.trim() || `Column ${idx + 1}`);
  const rows: Array<Record<string, string>> = [];
  for (let r = 1; r < grid.length; r += 1) {
    const rec: Record<string, string> = {};
    for (let c = 0; c < headers.length; c += 1) {
      rec[headers[c]] = (grid[r][c] ?? '').trim();
    }
    rows.push(rec);
  }
  return { headers, rows };
}

function inferColumnKind(values: readonly string[]): Readonly<{
  kind: MigratedRecordColumnKind;
  options?: readonly string[];
}> {
  const nonEmpty = values.map((v) => v.trim()).filter((v) => v.length > 0);
  if (nonEmpty.length === 0) return { kind: 'text' };

  if (
    nonEmpty.every((v) => /^(?:true|false|yes|no|checked|unchecked)$/i.test(v))
  ) {
    return { kind: 'boolean' };
  }
  if (nonEmpty.every((v) => /^-?\$?\d[\d,]*(?:\.\d+)?%?$/.test(v))) {
    return { kind: 'number' };
  }
  if (nonEmpty.every((v) => /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2})?/.test(v))) {
    return { kind: 'date' };
  }
  if (nonEmpty.every((v) => /^https?:\/\/\S+$/i.test(v))) {
    return { kind: 'url' };
  }
  if (
    nonEmpty.every((v) =>
      /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(v)
    )
  ) {
    return { kind: 'email' };
  }
  const unique = [...new Set(nonEmpty)].sort(compareStrings);
  if (
    unique.length <= 12 &&
    nonEmpty.length >= 2 &&
    unique.length < nonEmpty.length
  ) {
    return { kind: 'select', options: unique };
  }
  return { kind: 'text' };
}

function coerceRecordCell(
  raw: string,
  kind: MigratedRecordColumnKind
): MigratedRecordCell {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (kind === 'boolean') {
    return /^(?:true|yes|checked)$/i.test(trimmed);
  }
  if (kind === 'number') {
    const num = Number(trimmed.replaceAll(/[$%,]/g, ''));
    return Number.isFinite(num) ? num : trimmed;
  }
  return trimmed;
}

function escapeMdTableCell(raw: string): string {
  return raw.replaceAll('|', '\\|').replaceAll(/\r?\n/g, ' ');
}

export function formatMarkdownTable(
  headers: readonly string[],
  rows: ReadonlyArray<readonly string[]>
): string {
  return [
    `| ${headers.map(escapeMdTableCell).join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map(
      (row) =>
        `| ${headers.map((_, idx) => escapeMdTableCell(row[idx] ?? '')).join(' | ')} |`
    ),
  ].join('\n');
}

export function materializeMigrationTables(params: {
  cloudSafePolicy?: MigrationCloudSafePolicy;
  csvFormulaPolicy: MigrationCsvFormulaPolicy;
  dlpAction: MigrationDlpAction;
  dlpDetectors: readonly MigrationDlpDetector[];
  input: NormalizedWorkspaceInput;
  ledger: LossFidelityEntry[];
  limits: ResolvedMigrationLimits;
  quarantine: QuarantineFinding[];
  usedPaths: Set<string>;
}): { records: MigratedRecordTable[]; rowNoteDocs: MigratedDocument[] } {
  const {
    cloudSafePolicy,
    csvFormulaPolicy,
    dlpAction,
    dlpDetectors,
    input,
    ledger,
    limits,
    quarantine,
    usedPaths,
  } = params;

  const records: MigratedRecordTable[] = [];
  const rowNoteDocs: MigratedDocument[] = [];

  for (const srcTable of (input.tables ?? []).slice(
    0,
    limits.maxRecordTables
  )) {
    const headerSet = new Set<string>();
    for (const r of srcTable.rows) {
      for (const k of Object.keys(r)) headerSet.add(k);
    }
    const headers = [...headerSet];
    if (headers.length === 0) continue;

    const columns: MigratedRecordColumn[] = headers.map((name, idx) => {
      const values = srcTable.rows.map((r) => r[name] ?? '');
      const inferred = inferColumnKind(values);
      return {
        id: sanitizeMigratedSegment(name, `col_${idx + 1}`)
          .toLowerCase()
          .replaceAll(/[^a-z0-9]+/g, '_'),
        kind: inferred.kind,
        name,
        ...(inferred.options ? { options: inferred.options } : {}),
      };
    });

    const tableSlug = sanitizeMigratedSegment(srcTable.name, 'table')
      .toLowerCase()
      .replaceAll(/\s+/g, '-');
    const baseAlloc = allocateUniqueVaultPath(
      `bases/${tableSlug}.base`,
      usedPaths
    );

    let tablePrivate = false;
    const tablePrivateReasons: string[] = [];
    let csvFormulaHits = 0;
    const migratedRows: MigratedRecordRow[] = [];
    const rowNotePaths: string[] = [];

    for (let rIdx = 0; rIdx < srcTable.rows.length; rIdx += 1) {
      const rawRow = srcTable.rows[rIdx];
      const cells: Record<string, MigratedRecordCell> = {};
      const rowFm: Record<string, StrictFrontmatterScalar> = {
        record_table: tableSlug,
        source: input.source,
      };
      let rowHasDlp = false;

      for (const col of columns) {
        let rawVal = rawRow[col.name] ?? '';
        if (isDangerousCsvFormulaCell(rawVal)) {
          csvFormulaHits += 1;
          if (csvFormulaPolicy === 'neutralize') {
            rawVal = `'${rawVal}`;
          } else if (csvFormulaPolicy === 'block') {
            rawVal = '[BLOCKED:formula]';
          }
        }
        const dlpHits = scanMigrationDlpMatches(rawVal, dlpDetectors);
        if (dlpHits.length > 0) {
          rowHasDlp = true;
          tablePrivate = true;
          if (!tablePrivateReasons.includes('dlp-auto-tag')) {
            tablePrivateReasons.push('dlp-auto-tag');
          }
          quarantine.push({
            action:
              dlpAction === 'redact'
                ? 'redacted'
                : dlpAction === 'block'
                  ? 'blocked'
                  : 'auto-tagged-private',
            category: 'dlp-pii',
            code: 'migration-record-dlp-hit',
            count: dlpHits.length,
            detector: dlpHits[0].detector,
            offsets: dlpHits.slice(0, 8).map((h) => h.start),
            sourcePath: srcTable.sourcePath,
            targetPath: baseAlloc.path,
          });
          if (dlpAction === 'redact') {
            rawVal = redactDlpText(rawVal, dlpHits);
          } else if (dlpAction === 'block') {
            rawVal = '[QUARANTINED:dlp]';
          }
        }
        const coerced = coerceRecordCell(rawVal, col.kind);
        cells[col.id] = coerced;
        rowFm[col.id] = coerced;
      }

      const firstVal = cells[columns[0].id];
      const rowTitle =
        typeof firstVal === 'string' && firstVal.trim().length > 0
          ? firstVal.trim()
          : `${srcTable.name} Row ${rIdx + 1}`;
      rowFm.title = rowTitle;

      const rowNoteAlloc = allocateUniqueVaultPath(
        sanitizeMigratedVaultPath(`docs/${tableSlug}/${rowTitle}.md`, {
          defaultExt: '.md',
        }),
        usedPaths
      );
      rowNotePaths.push(rowNoteAlloc.path);

      const emittedRow = emitStrictFrontmatter(
        rowFm,
        `# ${escapeMarkdownTextFromHtml(rowTitle)}\n`,
        {
          cloudSafePolicy,
          namespaceImportedPolicyKeys: true,
          ...(rowHasDlp || tablePrivate
            ? {
                priorityCloudSafeFields: {
                  cloud_safe: false,
                  cloudsafe_reason: 'dlp-auto-tag',
                  private: true,
                },
              }
            : {}),
        }
      );

      rowNoteDocs.push({
        assets: [],
        body: `# ${escapeMarkdownTextFromHtml(rowTitle)}`,
        cloudSafe: {
          private: rowHasDlp || tablePrivate,
          reasons: rowHasDlp || tablePrivate ? ['dlp-auto-tag'] : [],
        },
        externalAssetUrls: [],
        frontmatter: emittedRow.fields,
        markdown: emittedRow.markdown,
        rewrittenLinks: [],
        sha256: sha256HexSync(emittedRow.markdown),
        sourcePath: `${srcTable.sourcePath}#row-${rIdx + 1}`,
        title: rowTitle,
        vaultPath: rowNoteAlloc.path,
      });

      migratedRows.push({
        cells,
        id: `${tableSlug}-${rIdx + 1}`,
        rowNotePath: rowNoteAlloc.path,
        title: rowTitle,
      });
    }

    if (csvFormulaHits > 0) {
      quarantine.push({
        action:
          csvFormulaPolicy === 'block'
            ? 'blocked'
            : csvFormulaPolicy === 'neutralize'
              ? 'neutralized'
              : 'quarantined',
        category: 'csv-injection',
        code: 'migration-csv-formula-injection',
        count: csvFormulaHits,
        sourcePath: srcTable.sourcePath,
        targetPath: baseAlloc.path,
      });
      ledger.push({
        category: 'formula',
        code: 'migration-csv-formula-injection',
        detail: `${csvFormulaPolicy === 'block' ? 'Blocked' : 'Neutralized'} ${csvFormulaHits} spreadsheet formula/DDE payload(s) in "${srcTable.name}".`,
        severity: 'quarantined',
        sourcePath: srcTable.sourcePath,
        targetPath: baseAlloc.path,
      });
    }

    const markdownTable = formatMarkdownTable(
      columns.map((c) => c.name),
      migratedRows.map((r) => columns.map((c) => String(r.cells[c.id] ?? '')))
    );
    const csvLines = [
      columns
        .map((c) => quoteCsvField(sanitizeCsvExportCell(c.name)))
        .join(','),
      ...migratedRows.map((r) =>
        columns
          .map((c) =>
            quoteCsvField(sanitizeCsvExportCell(String(r.cells[c.id] ?? '')))
          )
          .join(',')
      ),
    ];
    const baseYaml = [
      `name: ${JSON.stringify(srcTable.name)}`,
      `cloud_safe_private: ${tablePrivate ? 'true' : 'false'}`,
      'filters:',
      `  and:`,
      `    - ${JSON.stringify(`record_table == "${tableSlug}"`)}`,
      'views:',
      '  - type: table',
      `    name: ${JSON.stringify(srcTable.name)}`,
      '    order:',
      ...columns.map((c) => `      - ${JSON.stringify(c.id)}`),
      '',
    ].join('\n');

    records.push({
      basePath: baseAlloc.path,
      baseYaml,
      cloudSafe: {
        private: tablePrivate,
        reasons: tablePrivateReasons,
      },
      columns,
      csvExportSafe: `${csvLines.join('\n')}\n`,
      markdownTable,
      name: srcTable.name,
      rowNotePaths,
      rows: migratedRows,
      sha256: sha256HexSync(baseYaml + csvLines.join('\n')),
      sourcePath: srcTable.sourcePath,
    });
  }

  return { records, rowNoteDocs };
}
