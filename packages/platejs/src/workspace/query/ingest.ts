import type {
  SensitivityLabel,
  SensitivityLattice,
} from '../../lens/sensitivity';
import type { Workspace } from '../client';
import { type DocId, parseDocId } from '../types';
import { segmentCjkForFts, stripSnippetSentinels } from './full-text';
import {
  extractDocumentBodyText,
  parseStoredSensitivity,
  resolveIngestSensitivity,
} from './sql-security';
import type {
  BodyTextExtractor,
  FtsTokenizerSpec,
  SqliteQueryDriver,
  SqliteStatement,
  SqliteValue,
  WorkspaceQueryIngestBatch,
  WorkspaceQueryIngestDoc,
} from './types';

export interface QueryStoreIngestContext {
  readonly bodyTextExtractor?: BodyTextExtractor;
  readonly docsTable: string;
  readonly driver: SqliteQueryDriver;
  readonly ftsEnabled: boolean;
  readonly ftsTable: string;
  readonly labelProperty: string;
  readonly lattice: SensitivityLattice;
  readonly metaTable: string;
  readonly recordsTable: string;
  readonly tokenizer: FtsTokenizerSpec;
}

function assertFiniteIntField(
  raw: number,
  field: 'updatedAt' | 'version'
): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    throw new TypeError(
      `Invalid ${field} "${String(raw)}": expected finite number`
    );
  }
  return Math.floor(raw);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

async function buildUpsertStatements(
  ctx: QueryStoreIngestContext,
  upserts: readonly WorkspaceQueryIngestDoc[],
  statements: SqliteStatement[],
  isRebuild: boolean
): Promise<void> {
  const {
    bodyTextExtractor,
    docsTable,
    driver,
    labelProperty,
    lattice,
    recordsTable,
    tokenizer,
  } = ctx;
  const deleteDocRecords = (docId: DocId) => {
    statements.push({
      params: [docId],
      sql: `DELETE FROM ${recordsTable} WHERE doc_id = ?`,
    });
  };

  // Load existing sensitivity_json for metadata-only upserts so they can never declassify a doc.
  const existingSensByDocId = new Map<
    string,
    { readonly corrupted: boolean; readonly sensitivity?: SensitivityLabel }
  >();
  if (!isRebuild) {
    const metaOnlyIds = upserts
      .filter((item) => item.document === undefined)
      .map((item) => parseDocId(item.id ?? item.docId ?? item.summary?.id))
      .filter((id): id is DocId => Boolean(id));
    if (metaOnlyIds.length > 0) {
      const unique = [...new Set(metaOnlyIds)];
      const rows = await driver.query<{
        readonly doc_id: SqliteValue;
        readonly sensitivity_json: SqliteValue;
      }>(
        `SELECT doc_id, sensitivity_json FROM ${docsTable} WHERE doc_id IN (${unique.map(() => '?').join(', ')})`,
        unique
      );
      for (const row of rows) {
        if (typeof row.doc_id === 'string') {
          existingSensByDocId.set(
            row.doc_id,
            parseStoredSensitivity(row.sensitivity_json, lattice)
          );
        }
      }
    }
  }

  for (const item of upserts) {
    const rawId = item.id ?? item.docId ?? item.summary?.id;
    const docId = parseDocId(rawId);
    if (!docId) {
      throw new TypeError(`Invalid docId "${String(rawId)}" in ingest batch`);
    }
    const props = item.properties ?? item.summary?.properties ?? {};
    const title = stripSnippetSentinels(
      item.title ?? item.summary?.title ?? ''
    );
    const hasTags = item.tags !== undefined || item.summary?.tags !== undefined;
    const hasAliases =
      item.aliases !== undefined || item.summary?.aliases !== undefined;
    const tags = (item.tags ?? item.summary?.tags ?? []).map(
      stripSnippetSentinels
    );
    const aliases = (item.aliases ?? item.summary?.aliases ?? []).map(
      stripSnippetSentinels
    );
    const hasExplicitBody =
      item.bodyText !== undefined ||
      item.summary?.bodyText !== undefined ||
      item.document !== undefined;
    const bodyText = stripSnippetSentinels(
      item.bodyText ??
        item.summary?.bodyText ??
        (item.document
          ? bodyTextExtractor
            ? bodyTextExtractor(item.document, docId)
            : extractDocumentBodyText(item.document)
          : '')
    );
    const updatedAt = assertFiniteIntField(
      item.updatedAt ??
        item.summary?.updatedAt ??
        (typeof props.updatedAt === 'number' ? props.updatedAt : 0),
      'updatedAt'
    );
    const hasVersion =
      item.version !== undefined || item.summary?.version !== undefined;
    const version = assertFiniteIntField(
      item.version ?? item.summary?.version ?? 0,
      'version'
    );

    let sensitivity = resolveIngestSensitivity(
      item,
      props,
      lattice,
      labelProperty
    );
    let keepCorruptedExisting = false;
    if (item.document === undefined && !isRebuild) {
      const existingSens = existingSensByDocId.get(docId);
      if (existingSens?.corrupted) {
        keepCorruptedExisting = true;
      } else if (existingSens?.sensitivity) {
        sensitivity = sensitivity
          ? lattice.join(existingSens.sensitivity, sensitivity)
          : existingSens.sensitivity;
      }
    }
    if (!keepCorruptedExisting) {
      existingSensByDocId.set(docId, { corrupted: false, sensitivity });
    }

    const updateClauses = [
      'title = excluded.title',
      'fts_title = excluded.fts_title',
      ...(hasExplicitBody
        ? ['body_text = excluded.body_text', 'fts_body = excluded.fts_body']
        : []),
      ...(hasTags
        ? [
            'tags_text = excluded.tags_text',
            'fts_tags = excluded.fts_tags',
            'tags_json = excluded.tags_json',
          ]
        : []),
      ...(hasAliases
        ? [
            'aliases_text = excluded.aliases_text',
            'fts_aliases = excluded.fts_aliases',
            'aliases_json = excluded.aliases_json',
          ]
        : []),
      'properties_json = excluded.properties_json',
      'summary_json = excluded.summary_json',
      ...(keepCorruptedExisting
        ? []
        : ['sensitivity_json = excluded.sensitivity_json']),
      'updated_at = excluded.updated_at',
      ...(hasVersion ? ['version = excluded.version'] : []),
    ];

    const summaryJson = JSON.stringify({
      aliases,
      ...(bodyText ? { bodyText } : {}),
      docId,
      id: docId,
      properties: props,
      tags,
      title,
      updatedAt,
      version,
    });
    const tagsText = tags.join(' ');
    const aliasesText = aliases.join(' ');
    const segFts = (v: string) =>
      tokenizer === 'trigram' ? v : segmentCjkForFts(v);
    const sensJson = sensitivity ? JSON.stringify(sensitivity) : null;

    statements.push({
      params: [
        docId,
        title,
        bodyText,
        tagsText,
        aliasesText,
        segFts(title),
        segFts(bodyText),
        segFts(tagsText),
        segFts(aliasesText),
        JSON.stringify(tags),
        JSON.stringify(aliases),
        JSON.stringify(props),
        summaryJson,
        sensJson,
        updatedAt,
        version,
      ],
      sql: `INSERT INTO ${docsTable} (doc_id, title, body_text, tags_text, aliases_text, fts_title, fts_body, fts_tags, fts_aliases, tags_json, aliases_json, properties_json, summary_json, sensitivity_json, updated_at, version)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(doc_id) DO UPDATE SET
  ${updateClauses.join(',\n  ')}`,
    });

    const syncRecordsMap = (
      records: Readonly<Record<string, Readonly<Record<string, unknown>>>>
    ) => {
      if (!isRebuild) deleteDocRecords(docId);
      for (const [recordSet, entries] of Object.entries(records)) {
        if (!isPlainObject(entries)) continue;
        for (const [recordId, data] of Object.entries(entries)) {
          if (!isPlainObject(data)) continue;
          statements.push({
            params: [
              docId,
              recordSet,
              recordId,
              JSON.stringify(data),
              sensJson,
            ],
            sql: `INSERT OR REPLACE INTO ${recordsTable} (doc_id, record_set, record_id, data_json, sensitivity_json)
VALUES (?, ?, ?, ?, ?)`,
          });
        }
      }
    };

    if (item.recordSync && typeof item.recordSync === 'object') {
      if (item.recordSync.kind === 'clear') {
        deleteDocRecords(docId);
      } else if (item.recordSync.kind === 'replace') {
        syncRecordsMap(item.recordSync.records ?? {});
      }
    } else if (item.recordSync === true && item.document?.records) {
      syncRecordsMap(item.document.records);
    }
  }
}

export async function ingestBatch(
  ctx: QueryStoreIngestContext,
  batch: WorkspaceQueryIngestBatch
): Promise<{
  readonly changedDocIds: readonly DocId[];
  readonly ran: boolean;
}> {
  const statements: SqliteStatement[] = [];
  const touched: DocId[] = [];
  for (const rawId of [...(batch.removes ?? []), ...(batch.deletes ?? [])]) {
    const docId = parseDocId(rawId);
    if (!docId) continue;
    touched.push(docId);
    statements.push(
      { params: [docId], sql: `DELETE FROM ${ctx.docsTable} WHERE doc_id = ?` },
      {
        params: [docId],
        sql: `DELETE FROM ${ctx.recordsTable} WHERE doc_id = ?`,
      }
    );
  }
  await buildUpsertStatements(
    ctx,
    [...(batch.docs ?? []), ...(batch.upserts ?? [])],
    statements,
    false
  );
  if (statements.length === 0) return { changedDocIds: touched, ran: false };
  await ctx.driver.batch(statements);
  return { changedDocIds: touched, ran: true };
}

export async function rebuildStore<TEditor>(
  ctx: QueryStoreIngestContext,
  initialize: () => Promise<unknown>,
  source: Workspace<TEditor> | readonly WorkspaceQueryIngestDoc[]
): Promise<void> {
  await initialize();
  const docs: WorkspaceQueryIngestDoc[] = [];
  if (Array.isArray(source)) {
    docs.push(...source);
  } else {
    const workspace = source as Workspace<TEditor>;
    for (const summary of workspace.list()) {
      const document = await workspace.readDocument(summary.id);
      docs.push({
        summary,
        ...(document ? { document, recordSync: true } : {}),
      });
    }
  }
  const statements: SqliteStatement[] = [
    { sql: `DELETE FROM ${ctx.docsTable}` },
    { sql: `DELETE FROM ${ctx.recordsTable}` },
    ...(ctx.ftsEnabled ? [{ sql: `DELETE FROM ${ctx.ftsTable}` }] : []),
  ];
  await buildUpsertStatements(ctx, docs, statements, true);
  statements.push({
    params: ['0'],
    sql: `INSERT OR REPLACE INTO ${ctx.metaTable} (key, value) VALUES ('needs_rebuild', ?)`,
  });
  await ctx.driver.batch(statements);
}
