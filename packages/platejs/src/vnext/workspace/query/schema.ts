import {
  cloneValue,
  type DocumentValue,
  getPlainText,
  isSafeObjectKey,
} from '../../core';
import type {
  SensitivityLabel,
  SensitivityLattice,
} from '../../core/sensitivity';
import {
  readDocumentSensitivity,
  readExplicitSensitivityLabelFailClosed,
} from '../../core/sensitivity-document';
import type { DocId, DocSummary } from '../types';
import { buildGeneratedColumnSql, type CompiledColInfo } from './sql-filter';
import type {
  CreateWorkspaceQueryStoreOptions,
  FtsTokenizerSpec,
  SqliteRow,
  SqliteStatement,
  SqliteValue,
  WorkspaceQueryIngestDoc,
} from './types';

/** Extracts plain searchable text from a DocumentValue's children and named roots. */
export function extractDocumentBodyText(doc: DocumentValue): string {
  const chunks: string[] = [];
  if (Array.isArray(doc.children)) {
    const main = getPlainText(doc.children);
    if (main.length > 0) chunks.push(main);
  }
  if (doc.roots && typeof doc.roots === 'object') {
    for (const key of Object.keys(doc.roots)) {
      if (!isSafeObjectKey(key) || !Object.hasOwn(doc.roots, key)) continue;
      const rootNodes = doc.roots[key];
      if (Array.isArray(rootNodes)) {
        const rootText = getPlainText(rootNodes);
        if (rootText.length > 0) chunks.push(rootText);
      }
    }
  }
  return chunks.join(' ').replace(/\s+/g, ' ').trim();
}

export function meetClearance(
  lattice: SensitivityLattice,
  storeClearance: SensitivityLabel | undefined,
  queryClearance: SensitivityLabel | undefined
): SensitivityLabel | undefined {
  if (!storeClearance && !queryClearance) return undefined;
  const safeNorm = (label: SensitivityLabel): SensitivityLabel => {
    try {
      return lattice.normalize(label);
    } catch {
      return lattice.bottom;
    }
  };
  if (!storeClearance) return safeNorm(queryClearance as SensitivityLabel);
  if (!queryClearance) return safeNorm(storeClearance);
  const a = safeNorm(storeClearance);
  const b = safeNorm(queryClearance);
  const minRank = Math.min(lattice.rankOf(a.level), lattice.rankOf(b.level));
  const level = lattice.levels[Math.max(0, minRank)];
  const aComps = new Set(a.compartments);
  const shared = (b.compartments ?? []).filter((c) => aComps.has(c));
  return lattice.normalize(
    shared.length > 0 ? { compartments: shared, level } : { level }
  );
}

export function resolveIngestSensitivity(
  item: WorkspaceQueryIngestDoc,
  props: Readonly<Record<string, unknown>>,
  lattice: SensitivityLattice,
  labelProperty: string
): SensitivityLabel | undefined {
  let acc: SensitivityLabel | undefined;
  const absorb = (label: SensitivityLabel | undefined) => {
    if (!label) return;
    acc = acc ? lattice.join(acc, label) : label;
  };
  if (item.sensitivity !== undefined) {
    absorb(
      readExplicitSensitivityLabelFailClosed(
        { [labelProperty]: item.sensitivity },
        lattice,
        labelProperty
      )
    );
  }
  absorb(readExplicitSensitivityLabelFailClosed(props, lattice, labelProperty));
  if (item.summary?.sensitivity !== undefined) {
    absorb(
      readExplicitSensitivityLabelFailClosed(
        { [labelProperty]: item.summary.sensitivity },
        lattice,
        labelProperty
      )
    );
  }
  if (item.document) {
    const summary = readDocumentSensitivity(item.document, {
      labelProperty,
      lattice,
    });
    if (!lattice.equals(summary.maxLabel, lattice.bottom)) {
      absorb(summary.maxLabel);
    }
  }
  return acc;
}

export function rowToDocSummary(
  row: SqliteRow,
  lattice: SensitivityLattice
): {
  readonly sensitivity: SensitivityLabel | undefined;
  readonly summary: DocSummary;
} {
  const id = String(row.doc_id ?? '') as DocId;
  let properties: Record<string, unknown> = {};
  if (typeof row.properties_json === 'string') {
    try {
      const parsed = JSON.parse(row.properties_json);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        properties = parsed as Record<string, unknown>;
      }
    } catch {
      properties = {};
    }
  }
  let tags: readonly string[] | undefined;
  if (typeof row.tags_json === 'string') {
    try {
      const parsed = JSON.parse(row.tags_json);
      if (Array.isArray(parsed) && parsed.length > 0) {
        tags = parsed.filter((v): v is string => typeof v === 'string');
      }
    } catch {
      tags = undefined;
    }
  }
  let aliases: readonly string[] | undefined;
  if (typeof row.aliases_json === 'string') {
    try {
      const parsed = JSON.parse(row.aliases_json);
      if (Array.isArray(parsed) && parsed.length > 0) {
        aliases = parsed.filter((v): v is string => typeof v === 'string');
      }
    } catch {
      aliases = undefined;
    }
  }
  let sensitivity: SensitivityLabel | undefined;
  if (
    typeof row.sensitivity_json === 'string' &&
    row.sensitivity_json.length > 0
  ) {
    try {
      sensitivity = lattice.normalize(JSON.parse(row.sensitivity_json));
    } catch {
      sensitivity = lattice.top;
    }
  }
  const summary: DocSummary = {
    ...(aliases ? { aliases } : {}),
    ...(typeof row.body_text === 'string' && row.body_text.length > 0
      ? { bodyText: row.body_text }
      : {}),
    docId: id,
    id,
    properties: cloneValue(properties),
    ...(sensitivity ? { sensitivity } : {}),
    ...(tags ? { tags } : {}),
    title: typeof row.title === 'string' ? row.title : '',
    updatedAt: typeof row.updated_at === 'number' ? row.updated_at : 0,
    version: typeof row.version === 'number' ? row.version : 0,
  };
  return { sensitivity, summary };
}

export async function initializeQuerySchema(params: {
  readonly docsTable: string;
  readonly driver: CreateWorkspaceQueryStoreOptions['driver'];
  readonly ftsEnabled: boolean;
  readonly ftsFilterFields: readonly string[];
  readonly ftsTable: string;
  readonly generatedColumns: CreateWorkspaceQueryStoreOptions['generatedColumns'];
  readonly labelProperty: string;
  readonly lattice: SensitivityLattice;
  readonly metaTable: string;
  readonly options: CreateWorkspaceQueryStoreOptions;
  readonly prefix: string;
  readonly recordsTable: string;
  readonly tokenizer: FtsTokenizerSpec;
}): Promise<{
  readonly genColByPath: Map<string, CompiledColInfo>;
  readonly needsRebuild: boolean;
  readonly schemaFingerprint: string;
}> {
  const {
    docsTable,
    driver,
    ftsEnabled,
    ftsFilterFields,
    ftsTable,
    generatedColumns,
    labelProperty,
    lattice,
    metaTable,
    options,
    prefix,
    recordsTable,
    tokenizer,
  } = params;

  const compiledGenCols = (generatedColumns ?? [])
    .filter((c) => c.table === 'docs')
    .map((spec) => ({ ...buildGeneratedColumnSql(spec), spec }));
  const compiledRecordGenCols = (generatedColumns ?? [])
    .filter((c) => c.table === 'records')
    .map((spec) => ({ ...buildGeneratedColumnSql(spec), spec }));

  const genColByPath = new Map<string, CompiledColInfo>();
  for (const gc of compiledGenCols) {
    genColByPath.set(gc.spec.path, {
      colName: gc.colName,
      type: gc.spec.type,
    });
  }

  const schemaFingerprint = JSON.stringify({
    bodyTextExtractorVersion: options.bodyTextExtractorVersion ?? 'v1',
    fts: ftsEnabled,
    ftsFilterFields,
    generatedColumns: [...compiledGenCols, ...compiledRecordGenCols].map(
      (c) => ({
        name: c.spec.name,
        path: c.spec.path,
        storage: c.spec.storage ?? 'virtual',
        table: c.spec.table,
        type: c.spec.type,
      })
    ),
    labelProperty,
    latticeFingerprint: lattice.fingerprint,
    tokenizer,
  });

  await driver.exec(
    `CREATE TABLE IF NOT EXISTS ${metaTable} (key TEXT PRIMARY KEY, value TEXT NOT NULL)`
  );

  const existingMetaRows = await driver.query<{
    readonly key: SqliteValue;
    readonly value: SqliteValue;
  }>(
    `SELECT key, value FROM ${metaTable} WHERE key IN ('schema_fingerprint', 'needs_rebuild')`
  );
  let existingFp: SqliteValue | undefined;
  let existingNeedsRebuild: SqliteValue | undefined;
  for (const row of existingMetaRows) {
    if (row.key === 'schema_fingerprint') existingFp = row.value;
    if (row.key === 'needs_rebuild') existingNeedsRebuild = row.value;
  }
  const needsRebuild =
    existingFp !== schemaFingerprint || existingNeedsRebuild === '1';

  const ddlBatch: SqliteStatement[] = [];
  if (typeof existingFp === 'string' && existingFp !== schemaFingerprint) {
    ddlBatch.push(
      { sql: `DROP TRIGGER IF EXISTS ${prefix}docs_ai` },
      { sql: `DROP TRIGGER IF EXISTS ${prefix}docs_ad` },
      { sql: `DROP TRIGGER IF EXISTS ${prefix}docs_au` },
      { sql: `DROP TABLE IF EXISTS ${ftsTable}` },
      { sql: `DROP TABLE IF EXISTS ${docsTable}` },
      { sql: `DROP TABLE IF EXISTS ${recordsTable}` }
    );
  }

  const genColDdl =
    compiledGenCols.length > 0
      ? `,\n  ${compiledGenCols.map((c) => c.ddl).join(',\n  ')}`
      : '';
  ddlBatch.push({
    sql: `CREATE TABLE IF NOT EXISTS ${docsTable} (
  doc_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body_text TEXT NOT NULL,
  tags_text TEXT NOT NULL,
  aliases_text TEXT NOT NULL,
  scope_tokens TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL,
  aliases_json TEXT NOT NULL,
  properties_json TEXT NOT NULL,
  sensitivity_json TEXT,
  updated_at INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 0${genColDdl}
)`,
  });

  for (const gc of compiledGenCols) {
    ddlBatch.push({
      sql: `CREATE INDEX IF NOT EXISTS ${prefix}idx_${gc.spec.name} ON ${docsTable} (${gc.colName})`,
    });
  }

  const recGenColDdl =
    compiledRecordGenCols.length > 0
      ? `,\n  ${compiledRecordGenCols.map((c) => c.ddl).join(',\n  ')}`
      : '';
  ddlBatch.push({
    sql: `CREATE TABLE IF NOT EXISTS ${recordsTable} (
  doc_id TEXT NOT NULL,
  collection TEXT NOT NULL,
  record_id TEXT NOT NULL,
  data_json TEXT NOT NULL${recGenColDdl},
  PRIMARY KEY (doc_id, collection, record_id)
)`,
  });

  for (const gc of compiledRecordGenCols) {
    ddlBatch.push({
      sql: `CREATE INDEX IF NOT EXISTS ${prefix}rec_idx_${gc.spec.name} ON ${recordsTable} (${gc.colName})`,
    });
  }

  if (ftsEnabled) {
    ddlBatch.push(
      {
        sql: `CREATE VIRTUAL TABLE IF NOT EXISTS ${ftsTable} USING fts5(title, body_text, tags_text, aliases_text, scope_tokens, content='${docsTable}', content_rowid='rowid', tokenize='${tokenizer}')`,
      },
      {
        sql: `CREATE TRIGGER IF NOT EXISTS ${prefix}docs_ai AFTER INSERT ON ${docsTable} BEGIN
  INSERT INTO ${ftsTable}(rowid, title, body_text, tags_text, aliases_text, scope_tokens)
  VALUES (new.rowid, new.title, new.body_text, new.tags_text, new.aliases_text, new.scope_tokens);
END`,
      },
      {
        sql: `CREATE TRIGGER IF NOT EXISTS ${prefix}docs_ad AFTER DELETE ON ${docsTable} BEGIN
  INSERT INTO ${ftsTable}(${ftsTable}, rowid, title, body_text, tags_text, aliases_text, scope_tokens)
  VALUES ('delete', old.rowid, old.title, old.body_text, old.tags_text, old.aliases_text, old.scope_tokens);
END`,
      },
      {
        sql: `CREATE TRIGGER IF NOT EXISTS ${prefix}docs_au AFTER UPDATE ON ${docsTable} BEGIN
  INSERT INTO ${ftsTable}(${ftsTable}, rowid, title, body_text, tags_text, aliases_text, scope_tokens)
  VALUES ('delete', old.rowid, old.title, old.body_text, old.tags_text, old.aliases_text, old.scope_tokens);
  INSERT INTO ${ftsTable}(rowid, title, body_text, tags_text, aliases_text, scope_tokens)
  VALUES (new.rowid, new.title, new.body_text, new.tags_text, new.aliases_text, new.scope_tokens);
END`,
      }
    );
  }

  ddlBatch.push({
    params: [schemaFingerprint],
    sql: `INSERT OR REPLACE INTO ${metaTable} (key, value) VALUES ('schema_fingerprint', ?)`,
  });
  if (needsRebuild) {
    ddlBatch.push({
      params: ['1'],
      sql: `INSERT OR REPLACE INTO ${metaTable} (key, value) VALUES ('needs_rebuild', ?)`,
    });
  }
  await driver.batch(ddlBatch);

  return { genColByPath, needsRebuild, schemaFingerprint };
}
