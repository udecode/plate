import type {
  SensitivityLabel,
  SensitivityLattice,
} from '../../core/sensitivity';
import { readExplicitSensitivityLabelFailClosed } from '../../core/sensitivity-document';
import type { EditorJsonValue } from '../../interfaces/json';
import type { DocId, DocSummary } from '../types';
import { WorkspaceQueryError } from './errors';
import {
  canonicalizeJsonText,
  computeDocContentHash,
  computeRecordsFingerprint,
  isPublicQueryRecordSet,
} from './extract';
import { buildScopeTokensForSummary, segmentFtsText } from './fts-text';
import type { LiveCommitPlan, LiveCommitUpsert } from './ivm/host';
import type { NormalizedSchemaConfig } from './schema';
import type { SqliteStatement, SqliteValue } from './types';
import {
  type InternalIngestBatch,
  type InternalIngestDoc,
  readDocBodySensitivity,
  resolveEffectiveSummary,
} from './workspace-delta-staging';

export const MAX_BATCH_PARAMS = 80;

const normalizeRecordValueText = (value: EditorJsonValue | string): string => {
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value) as unknown;

      if (
        typeof parsed !== 'object' ||
        parsed === null ||
        Array.isArray(parsed)
      ) {
        throw new WorkspaceQueryError(
          'invalid-query',
          'Record value must be a JSON object.'
        );
      }

      return canonicalizeJsonText(parsed);
    } catch (error) {
      if (error instanceof WorkspaceQueryError) throw error;
      throw new WorkspaceQueryError(
        'invalid-query',
        'Record value string must be valid JSON.',
        { cause: error }
      );
    }
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new WorkspaceQueryError(
      'invalid-query',
      'Record value must be a JSON object.'
    );
  }

  return canonicalizeJsonText(value);
};

const appendChunkedInserts = (
  stmts: SqliteStatement[],
  tableSql: string,
  columnsSql: string,
  colsPerRow: number,
  rows: ReadonlyArray<readonly SqliteValue[]>,
  conflictSql = ''
): void => {
  if (rows.length === 0) return;
  const maxRowsPerStmt = Math.max(1, Math.floor(MAX_BATCH_PARAMS / colsPerRow));
  const rowPlaceholders = `(${Array.from({ length: colsPerRow }, () => '?').join(', ')})`;

  for (let i = 0; i < rows.length; i += maxRowsPerStmt) {
    const slice = rows.slice(i, i + maxRowsPerStmt);
    const params: SqliteValue[] = [];

    for (const row of slice) {
      params.push(...row);
    }
    const valuesSql = slice.map(() => rowPlaceholders).join(', ');

    stmts.push({
      params,
      sql: `INSERT INTO ${tableSql} (${columnsSql}) VALUES ${valuesSql}${conflictSql}`,
    });
  }
};

const extractRecordSensitivityJson = (
  rawRecordJson: string,
  lattice: SensitivityLattice,
  labelProperty: string
): string | null => {
  try {
    const parsed = JSON.parse(rawRecordJson) as unknown;
    const label = readExplicitSensitivityLabelFailClosed(
      parsed,
      lattice,
      labelProperty
    );

    return label ? canonicalizeJsonText(label) : null;
  } catch {
    return null;
  }
};

type CompiledDocUpsert = Readonly<{
  liveUpsert: LiveCommitUpsert;
  recordSets: readonly string[];
  statements: readonly SqliteStatement[];
}>;

const compileSingleDocUpsert = (
  args: Readonly<{
    config: NormalizedSchemaConfig;
    doc: InternalIngestDoc;
    docBodySensitivity: SensitivityLabel | undefined;
    fallbackGrantGen: number;
    hasScopeTokens: boolean;
    isBulkInsert: boolean;
    labelProperty: string;
    lattice: SensitivityLattice;
  }>
): CompiledDocUpsert => {
  const {
    config,
    doc,
    docBodySensitivity,
    fallbackGrantGen,
    hasScopeTokens,
    isBulkInsert,
    labelProperty,
    lattice,
  } = args;
  const p = config.tablePrefix;
  const { summary } = doc;
  const docId = summary.id;
  const { title } = summary;
  const titleFts = config.fts ? segmentFtsText(title, config.tokenizer) : '';
  const collection = summary.collection ?? null;
  const uniqueTags = [...new Set(summary.tags)];
  const uniqueAliases = [...new Set(summary.aliases)];
  const tagsText = config.fts
    ? segmentFtsText(uniqueTags.join(' '), config.tokenizer)
    : uniqueTags.join(' ');
  const aliasesText = config.fts
    ? segmentFtsText(uniqueAliases.join(' '), config.tokenizer)
    : uniqueAliases.join(' ');
  const scopeTokens = hasScopeTokens
    ? buildScopeTokensForSummary(summary, config.ftsFilterFields)
    : '';
  const tagsJson = canonicalizeJsonText(summary.tags);
  const aliasesJson = canonicalizeJsonText(summary.aliases);
  const propertiesJson = canonicalizeJsonText(summary.properties);

  const { effectiveSensitivity, summaryJson } = resolveEffectiveSummary(
    summary,
    docBodySensitivity,
    lattice
  );
  const effectiveSummary = Object.freeze(JSON.parse(summaryJson) as DocSummary);
  const effectiveSensJson =
    effectiveSensitivity !== undefined
      ? canonicalizeJsonText(effectiveSensitivity)
      : null;
  const docBodySensJson =
    docBodySensitivity !== undefined
      ? canonicalizeJsonText(docBodySensitivity)
      : null;

  const grantGen = doc.grantGeneration ?? fallbackGrantGen;
  const stmts: SqliteStatement[] = [];
  const touchedSets = new Set<string>();

  const rawRecordSync =
    doc.recordSync ??
    (doc.records !== undefined
      ? { kind: 'replace' as const, records: doc.records }
      : { kind: 'unchanged' as const });

  let normalizedReplaceRecords:
    | Record<string, Record<string, string>>
    | undefined;
  let normalizedLiveRecordSync: LiveCommitUpsert['recordSync'] = {
    kind: 'unchanged',
  };

  if (rawRecordSync.kind === 'replace') {
    normalizedReplaceRecords = Object.create(null) as Record<
      string,
      Record<string, string>
    >;
    for (const [setName, setEntries] of Object.entries(rawRecordSync.records)) {
      if (!isPublicQueryRecordSet(setName)) continue;
      touchedSets.add(setName);
      const setOut = Object.create(null) as Record<string, string>;

      for (const [recordId, rawVal] of Object.entries(setEntries)) {
        setOut[recordId] = normalizeRecordValueText(rawVal);
      }
      normalizedReplaceRecords[setName] = setOut;
    }
    normalizedLiveRecordSync = {
      kind: 'replace',
      records: normalizedReplaceRecords,
    };
  } else if (rawRecordSync.kind === 'ops') {
    const normalizedOps: Record<
      string,
      Record<string, string | null>
    > = Object.create(null) as Record<string, Record<string, string | null>>;

    for (const [setName, writes] of Object.entries(rawRecordSync.ops)) {
      if (!isPublicQueryRecordSet(setName)) continue;
      touchedSets.add(setName);
      const setOps = Object.create(null) as Record<string, string | null>;

      for (const [recordId, rawVal] of Object.entries(writes)) {
        setOps[recordId] =
          rawVal === null ? null : normalizeRecordValueText(rawVal);
      }
      normalizedOps[setName] = setOps;
    }
    normalizedLiveRecordSync = {
      kind: 'ops',
      ops: normalizedOps,
    };
  }

  const hasFullContent =
    isBulkInsert ||
    (doc.bodyText !== undefined && normalizedReplaceRecords !== undefined);
  const recordsFp =
    normalizedReplaceRecords !== undefined
      ? computeRecordsFingerprint(normalizedReplaceRecords)
      : '';

  const docInsertCols = hasScopeTokens
    ? 'doc_id, title, title_fts, collection, body_text, tags_text, aliases_text, scope_tokens, tags_json, aliases_json, properties_json, summary_json, summary_revision, grant_generation, content_hash, sensitivity_json, doc_sensitivity_json'
    : 'doc_id, title, title_fts, collection, body_text, tags_text, aliases_text, tags_json, aliases_json, properties_json, summary_json, summary_revision, grant_generation, content_hash, sensitivity_json, doc_sensitivity_json';
  const docInsertPlaceholders = hasScopeTokens
    ? '?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?'
    : '?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?';
  const scopeUpdateSql = hasScopeTokens
    ? ', scope_tokens = excluded.scope_tokens'
    : '';

  if (isBulkInsert || doc.bodyText !== undefined) {
    const rawBodyText = doc.bodyText ?? '';
    const bodyText = config.fts
      ? segmentFtsText(rawBodyText, config.tokenizer)
      : rawBodyText;
    const contentHash = hasFullContent
      ? computeDocContentHash(summaryJson, rawBodyText, recordsFp)
      : '';

    stmts.push({
      params: [
        docId,
        title,
        titleFts,
        collection,
        bodyText,
        tagsText,
        aliasesText,
        ...(hasScopeTokens ? [scopeTokens] : []),
        tagsJson,
        aliasesJson,
        propertiesJson,
        summaryJson,
        summary.summaryRevision,
        grantGen,
        contentHash,
        effectiveSensJson,
        docBodySensJson,
      ],
      sql: isBulkInsert
        ? `INSERT INTO "${p}docs" (${docInsertCols}) VALUES (${docInsertPlaceholders})`
        : `INSERT INTO "${p}docs" (${docInsertCols}) VALUES (${docInsertPlaceholders}) ON CONFLICT(doc_id) DO UPDATE SET title = excluded.title, title_fts = excluded.title_fts, collection = excluded.collection, body_text = excluded.body_text, tags_text = excluded.tags_text, aliases_text = excluded.aliases_text${scopeUpdateSql}, tags_json = excluded.tags_json, aliases_json = excluded.aliases_json, properties_json = excluded.properties_json, summary_json = excluded.summary_json, summary_revision = excluded.summary_revision, grant_generation = CASE WHEN excluded.grant_generation > 0 THEN excluded.grant_generation ELSE "${p}docs".grant_generation END, content_hash = excluded.content_hash, sensitivity_json = excluded.sensitivity_json, doc_sensitivity_json = excluded.doc_sensitivity_json`,
    });
  } else {
    stmts.push({
      params: [
        docId,
        title,
        titleFts,
        collection,
        '',
        tagsText,
        aliasesText,
        ...(hasScopeTokens ? [scopeTokens] : []),
        tagsJson,
        aliasesJson,
        propertiesJson,
        summaryJson,
        summary.summaryRevision,
        grantGen,
        '',
        effectiveSensJson,
        docBodySensJson,
      ],
      sql: `INSERT INTO "${p}docs" (${docInsertCols}) VALUES (${docInsertPlaceholders}) ON CONFLICT(doc_id) DO UPDATE SET title = excluded.title, title_fts = excluded.title_fts, collection = excluded.collection, tags_text = excluded.tags_text, aliases_text = excluded.aliases_text${scopeUpdateSql}, tags_json = excluded.tags_json, aliases_json = excluded.aliases_json, properties_json = excluded.properties_json, summary_json = excluded.summary_json, summary_revision = excluded.summary_revision, grant_generation = CASE WHEN excluded.grant_generation > 0 THEN excluded.grant_generation ELSE "${p}docs".grant_generation END, content_hash = '', sensitivity_json = excluded.sensitivity_json, doc_sensitivity_json = excluded.doc_sensitivity_json`,
    });
  }

  if (!isBulkInsert) {
    stmts.push(
      { params: [docId], sql: `DELETE FROM "${p}doc_tags" WHERE doc_id = ?` },
      {
        params: [docId],
        sql: `DELETE FROM "${p}doc_aliases" WHERE doc_id = ?`,
      },
      {
        params: [docId],
        sql: `DELETE FROM "${p}doc_links" WHERE source_id = ?`,
      }
    );
  }

  appendChunkedInserts(
    stmts,
    `"${p}doc_tags"`,
    'doc_id, tag',
    2,
    uniqueTags.map((tag) => [docId, tag])
  );
  appendChunkedInserts(
    stmts,
    `"${p}doc_aliases"`,
    'doc_id, alias',
    2,
    uniqueAliases.map((alias) => [docId, alias])
  );

  const resolvedLinks: Array<readonly SqliteValue[]> = [];
  let ordinal = 0;

  for (const link of summary.links) {
    if (link.resolved) {
      resolvedLinks.push([docId, ordinal, link.kind, link.targetId]);
      ordinal += 1;
    }
  }
  appendChunkedInserts(
    stmts,
    `"${p}doc_links"`,
    'source_id, ordinal, kind, target_id',
    4,
    resolvedLinks
  );

  if (
    normalizedLiveRecordSync.kind === 'replace' &&
    normalizedReplaceRecords !== undefined
  ) {
    if (!isBulkInsert) {
      stmts.push({
        params: [docId],
        sql: `DELETE FROM "${p}records" WHERE doc_id = ?`,
      });
    }
    const rows: Array<readonly SqliteValue[]> = [];

    for (const [setName, setEntries] of Object.entries(
      normalizedReplaceRecords
    )) {
      for (const [recordId, canonicalText] of Object.entries(setEntries)) {
        rows.push([
          docId,
          setName,
          recordId,
          canonicalText,
          extractRecordSensitivityJson(canonicalText, lattice, labelProperty),
        ]);
      }
    }
    appendChunkedInserts(
      stmts,
      `"${p}records"`,
      'doc_id, record_set, record_id, data_json, sensitivity_json',
      5,
      rows
    );
  } else if (normalizedLiveRecordSync.kind === 'ops') {
    const upsertRows: Array<readonly SqliteValue[]> = [];

    for (const [setName, writes] of Object.entries(
      normalizedLiveRecordSync.ops
    )) {
      for (const [recordId, canonicalText] of Object.entries(writes)) {
        if (canonicalText === null) {
          stmts.push({
            params: [docId, setName, recordId],
            sql: `DELETE FROM "${p}records" WHERE doc_id = ? AND record_set = ? AND record_id = ?`,
          });
        } else {
          upsertRows.push([
            docId,
            setName,
            recordId,
            canonicalText,
            extractRecordSensitivityJson(canonicalText, lattice, labelProperty),
          ]);
        }
      }
    }
    appendChunkedInserts(
      stmts,
      `"${p}records"`,
      'doc_id, record_set, record_id, data_json, sensitivity_json',
      5,
      upsertRows,
      ' ON CONFLICT(doc_id, record_set, record_id) DO UPDATE SET data_json = excluded.data_json, sensitivity_json = excluded.sensitivity_json'
    );
  }

  return {
    liveUpsert: Object.freeze({
      docId,
      effectiveSummary,
      recordSync: normalizedLiveRecordSync,
    }),
    recordSets: [...touchedSets],
    statements: stmts,
  };
};

export type CompiledIngestBatch = Readonly<{
  changedDocIds: readonly DocId[];
  changedRecordSets: readonly string[];
  liveCommitPlan: LiveCommitPlan;
  statements: readonly SqliteStatement[];
}>;

/**
 * Pure ingest batch compiler. Resolves tri-state document body sensitivity with in-batch overlay
 * so repeated docIds, summary-only updates, and invalidations preserve labels without stale reads.
 */
export const compileIngestBatch = (
  args: Readonly<{
    batch: InternalIngestBatch;
    config: NormalizedSchemaConfig;
    existingDocSensitivities: ReadonlyMap<DocId, SensitivityLabel | undefined>;
    existingGrantGens: ReadonlyMap<DocId, number>;
    hasScopeTokens: boolean;
    labelProperty: string;
    lattice: SensitivityLattice;
  }>
): CompiledIngestBatch => {
  const {
    batch,
    config,
    existingDocSensitivities,
    existingGrantGens,
    hasScopeTokens,
    labelProperty,
    lattice,
  } = args;
  const p = config.tablePrefix;
  const clearAll = batch.clear === true;
  const upserts = batch.upserts ?? [];
  const removes = batch.removes ?? [];
  const invalidations = batch.invalidateContent ?? [];
  const batchGrantGen = batch.grantGeneration ?? 0;

  const stmts: SqliteStatement[] = [];
  const changedDocIds = new Set<DocId>();
  const changedRecordSets = new Set<string>();

  const runningDocSens = new Map<DocId, SensitivityLabel | undefined>(
    clearAll ? [] : existingDocSensitivities
  );
  const runningGrantGen = new Map<DocId, number>(
    clearAll ? [] : existingGrantGens
  );

  if (clearAll) {
    stmts.push(
      { sql: `DELETE FROM "${p}doc_tags"` },
      { sql: `DELETE FROM "${p}doc_aliases"` },
      { sql: `DELETE FROM "${p}doc_links"` },
      { sql: `DELETE FROM "${p}records"` },
      { sql: `DELETE FROM "${p}docs"` }
    );
  }

  for (const docId of removes) {
    runningDocSens.delete(docId);
    runningGrantGen.delete(docId);
    changedDocIds.add(docId);
    stmts.push(
      { params: [docId], sql: `DELETE FROM "${p}doc_tags" WHERE doc_id = ?` },
      {
        params: [docId],
        sql: `DELETE FROM "${p}doc_aliases" WHERE doc_id = ?`,
      },
      {
        params: [docId],
        sql: `DELETE FROM "${p}doc_links" WHERE source_id = ?`,
      },
      { params: [docId], sql: `DELETE FROM "${p}records" WHERE doc_id = ?` },
      { params: [docId], sql: `DELETE FROM "${p}docs" WHERE doc_id = ?` }
    );
  }

  const effectiveInvalidations: Array<{
    docSensOverride?: Readonly<{ label: SensitivityLabel | undefined }>;
    summary: DocSummary;
  }> = invalidations.map((summary) => ({ summary }));
  const effectiveUpserts: InternalIngestDoc[] = [];

  for (const doc of upserts) {
    const effectiveGrant = doc.grantGeneration ?? batchGrantGen;
    const prevGrant = runningGrantGen.get(doc.summary.id) ?? 0;

    if (
      !clearAll &&
      effectiveGrant > 0 &&
      prevGrant !== effectiveGrant &&
      doc.bodyText === undefined &&
      doc.records === undefined &&
      (doc.recordSync === undefined || doc.recordSync.kind === 'unchanged')
    ) {
      let docSensOverride:
        | Readonly<{ label: SensitivityLabel | undefined }>
        | undefined;

      if (doc.docSensitivityKnown === true) {
        docSensOverride = { label: doc.docSensitivity };
      } else if (doc.document !== undefined) {
        docSensOverride = {
          label: readDocBodySensitivity(doc.document, lattice, labelProperty),
        };
      }

      effectiveInvalidations.push({
        ...(docSensOverride !== undefined ? { docSensOverride } : {}),
        summary: doc.summary,
      });
      runningGrantGen.set(doc.summary.id, effectiveGrant);
    } else {
      effectiveUpserts.push(doc);
      if (effectiveGrant > 0) {
        runningGrantGen.set(doc.summary.id, effectiveGrant);
      }
    }
  }

  const liveInvalidations: DocSummary[] = [];

  for (const entry of effectiveInvalidations) {
    const { summary } = entry;

    changedDocIds.add(summary.id);
    let resolvedDocSens: SensitivityLabel | undefined;

    if (entry.docSensOverride !== undefined) {
      resolvedDocSens = entry.docSensOverride.label;
      if (resolvedDocSens !== undefined) {
        runningDocSens.set(summary.id, resolvedDocSens);
      } else {
        runningDocSens.delete(summary.id);
      }
    } else {
      resolvedDocSens = runningDocSens.get(summary.id);
    }

    const built = compileSingleDocUpsert({
      config,
      doc: {
        bodyText: '',
        grantGeneration: batchGrantGen,
        recordSync: { kind: 'replace', records: {} },
        summary,
      },
      docBodySensitivity: resolvedDocSens,
      fallbackGrantGen: batchGrantGen,
      hasScopeTokens,
      isBulkInsert: false,
      labelProperty,
      lattice,
    });

    stmts.push(...built.statements);
    liveInvalidations.push(built.liveUpsert.effectiveSummary);
  }

  const liveUpserts: LiveCommitUpsert[] = [];

  for (const doc of effectiveUpserts) {
    const docId = doc.summary.id;

    changedDocIds.add(docId);

    let nextDocBodySens: SensitivityLabel | undefined;

    if (doc.docSensitivityKnown === true) {
      nextDocBodySens = doc.docSensitivity;
    } else if (doc.document !== undefined) {
      nextDocBodySens = readDocBodySensitivity(
        doc.document,
        lattice,
        labelProperty
      );
    } else {
      nextDocBodySens = runningDocSens.get(docId);
    }
    runningDocSens.set(docId, nextDocBodySens);

    const built = compileSingleDocUpsert({
      config,
      doc,
      docBodySensitivity: nextDocBodySens,
      fallbackGrantGen: batchGrantGen,
      hasScopeTokens,
      isBulkInsert: false,
      labelProperty,
      lattice,
    });

    stmts.push(...built.statements);
    for (const setName of built.recordSets) {
      changedRecordSets.add(setName);
    }
    liveUpserts.push(built.liveUpsert);
  }

  return {
    changedDocIds: [...changedDocIds],
    changedRecordSets: [...changedRecordSets],
    liveCommitPlan: Object.freeze({
      clearAll,
      effectiveInvalidations: Object.freeze(liveInvalidations),
      effectiveUpserts: Object.freeze(liveUpserts),
      removes: Object.freeze([...removes]),
    }),
    statements: stmts,
  };
};

/** Pure bulk-insert compiler for `rebuild()`. */
export const compileBulkRebuildDocs = (
  args: Readonly<{
    config: NormalizedSchemaConfig;
    docs: readonly InternalIngestDoc[];
    hasScopeTokens: boolean;
    labelProperty: string;
    lattice: SensitivityLattice;
  }>
): Readonly<{
  changedDocIds: readonly DocId[];
  changedRecordSets: readonly string[];
  statements: readonly SqliteStatement[];
}> => {
  const { config, docs, hasScopeTokens, labelProperty, lattice } = args;
  const stmts: SqliteStatement[] = [];
  const changedDocIds: DocId[] = [];
  const changedRecordSets = new Set<string>();

  for (const doc of docs) {
    changedDocIds.push(doc.summary.id);
    const docBodySensitivity =
      doc.docSensitivityKnown === true
        ? doc.docSensitivity
        : doc.document !== undefined
          ? readDocBodySensitivity(doc.document, lattice, labelProperty)
          : undefined;

    const built = compileSingleDocUpsert({
      config,
      doc,
      docBodySensitivity,
      fallbackGrantGen: 0,
      hasScopeTokens,
      isBulkInsert: true,
      labelProperty,
      lattice,
    });

    stmts.push(...built.statements);
    for (const setName of built.recordSets) {
      changedRecordSets.add(setName);
    }
  }

  return {
    changedDocIds: Object.freeze(changedDocIds),
    changedRecordSets: Object.freeze([...changedRecordSets]),
    statements: stmts,
  };
};
