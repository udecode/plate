import { sha256HexSync } from '../../internal/edge-crypto';
import type {
  LossFidelityEntry,
  MigratedDocument,
  MigratedRecordCell,
  MigratedRecordColumn,
  MigratedRecordRow,
  MigratedRecordTable,
  MigrationCloudSafePolicy,
  MigrationCsvFormulaPolicy,
  MigrationDlpAction,
  MigrationDlpDetector,
  NormalizedWorkspaceInput,
  QuarantineFinding,
  ResolvedMigrationLimits,
  StrictFrontmatterScalar,
} from './migrator-01';
import {
  allocateUniqueVaultPath,
  emitStrictFrontmatter,
  sanitizeMigratedSegment,
  sanitizeMigratedVaultPath,
} from './migrator-03';
import { escapeMarkdownTextFromHtml } from './migrator-05';
import {
  coerceRecordCell,
  escapeCsvField,
  escapeMdTableCell,
  inferColumnKind,
  isDangerousCsvFormulaCell,
  redactDlpText,
  scanMigrationDlpMatches,
} from './migrator-06';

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

    const mdTableLines = [
      `| ${columns.map((c) => escapeMdTableCell(c.name)).join(' | ')} |`,
      `| ${columns.map(() => '---').join(' | ')} |`,
      ...migratedRows.map(
        (r) =>
          `| ${columns
            .map((c) => escapeMdTableCell(String(r.cells[c.id] ?? '')))
            .join(' | ')} |`
      ),
    ];
    const csvLines = [
      columns.map((c) => escapeCsvField(c.name)).join(','),
      ...migratedRows.map((r) =>
        columns
          .map((c) => escapeCsvField(String(r.cells[c.id] ?? '')))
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
      markdownTable: mdTableLines.join('\n'),
      name: srcTable.name,
      rowNotePaths,
      rows: migratedRows,
      sha256: sha256HexSync(baseYaml + csvLines.join('\n')),
      sourcePath: srcTable.sourcePath,
    });
  }

  return { records, rowNoteDocs };
}
