import { Database } from 'bun:sqlite';

import {
  isValidDocId,
  parseDocId,
} from '../../../packages/platejs/src/vnext/workspace/index';
import {
  createWorkspaceQueryStore,
  type SqliteQueryDriver,
  type SqliteRow,
  type SqliteValue,
} from '../../../packages/platejs/src/vnext/workspace/query/index';
import {
  createWorkspaceSocketCodec,
  createWorkspaceSyncServer,
  memoryWorkspaceStorage,
} from '../../../packages/platejs/src/vnext/workspace/server/index';
import { assert, p, type SuiteCases } from './helpers';

function makeBunSqliteDriver(): {
  readonly db: Database;
  readonly driver: SqliteQueryDriver;
} {
  const db = new Database(':memory:');
  const driver: SqliteQueryDriver = {
    batch: (stmts) => {
      const tx = db.transaction(() => {
        for (const s of stmts) {
          db.query(s.sql).run(...((s.params ?? []) as any[]));
        }
      });
      tx();
    },
    close: () => {
      db.close();
    },
    exec: (sql, params = []) => {
      db.query(sql).run(...(params as any[]));
    },
    query: <TRow extends SqliteRow = SqliteRow>(
      sql: string,
      params: readonly SqliteValue[] = []
    ) => db.query(sql).all(...(params as any[])) as unknown as readonly TRow[],
  };
  return { db, driver };
}

export const workspaceSqliteShapesTests: SuiteCases = [
  [
    'parseDocId and isValidDocId validate safe IDs and reject empty, control, padded, and prototype keys',
    () => {
      assert(
        isValidDocId('doc-1_alpha') &&
          parseDocId('doc-1_alpha') === 'doc-1_alpha',
        'Valid DocId rejected'
      );
      for (const bad of [
        '',
        ' ',
        ' doc ',
        'a\u0000b',
        '__proto__',
        'constructor',
        'prototype',
        'x'.repeat(129),
      ]) {
        assert(
          !isValidDocId(bad) && parseDocId(bad) === null,
          `Invalid DocId accepted: ${JSON.stringify(bad)}`
        );
      }
    },
  ],
  [
    'createWorkspaceQueryStore builds real SQLite generated columns, B-tree indexes, FTS5 search, and sensitivity clearance',
    async () => {
      const { db, driver } = makeBunSqliteDriver();
      const store = await createWorkspaceQueryStore({
        driver,
        fts: true,
        generatedColumns: [
          {
            name: 'owner_id',
            path: 'properties.ownerId',
            table: 'docs',
            type: 'text',
          },
          {
            name: 'is_favorite',
            path: 'properties.isFavorite',
            table: 'docs',
            type: 'boolean',
          },
          {
            name: 'updated_at',
            path: 'properties.updatedAt',
            table: 'docs',
            type: 'number',
          },
        ],
        tablePrefix: 'wq_',
      });

      await store.ingest({
        docs: [
          {
            document: {
              children: [
                p('Launch zero-bridge architecture across Space and Paper'),
              ],
            },
            id: 'doc-1',
            properties: {
              isFavorite: true,
              ownerId: 'alice',
              tags: ['launch', 'core'],
              updatedAt: 300,
            },
            sensitivity: 'internal',
            title: 'Quarterly Roadmap',
          },
          {
            document: {
              children: [p('Typography and spacing architecture polish')],
            },
            id: 'doc-2',
            properties: {
              isFavorite: false,
              ownerId: 'bob',
              tags: ['design'],
              updatedAt: 200,
            },
            sensitivity: 'public',
            title: 'Design Notes',
          },
          {
            document: { children: [p('Secret M&A architecture memo')] },
            id: 'doc-3',
            properties: {
              isFavorite: true,
              ownerId: 'alice',
              updatedAt: 400,
            },
            sensitivity: 'restricted',
            title: 'Board Memo',
          },
        ],
      });

      // Verify SQLite actually uses the generated column index
      const plan = db
        .query(
          "EXPLAIN QUERY PLAN SELECT doc_id FROM wq_docs WHERE gc_owner_id = 'alice'"
        )
        .all()
        .map((r) => JSON.stringify(r))
        .join(' ');
      assert(
        plan.includes('wq_idx_owner_id'),
        `Generated column index not used in SQLite query plan: ${plan}`
      );

      // FTS5 search with sensitivity clearance filters out restricted doc-3
      const publicHits = await store.searchDocs({
        clearance: { level: 'internal' },
        query: 'architecture',
      });
      assert(
        publicHits.rows.length === 2 &&
          !publicHits.rows.some((h) => h.id === 'doc-3') &&
          publicHits.rows[0].snippetSegments.length > 0,
        `FTS5 searchDocs clearance/ranking failed: ${JSON.stringify(publicHits)}`
      );

      // Title-only FTS5 field filter
      const titleOnly = await store.searchDocs({
        fields: ['title'],
        query: 'Roadmap',
      });
      assert(
        titleOnly.rows.length === 1 && titleOnly.rows[0].id === 'doc-1',
        `Title-only FTS5 search failed: ${JSON.stringify(titleOnly)}`
      );

      // Compound queryDocs over generated columns + pagination
      const aliceFavs = await store.queryDocs({
        clearance: { level: 'internal' },
        includeTotal: true,
        orderBy: [{ direction: 'desc', field: 'properties.updatedAt' }],
        where: {
          filters: [
            { field: 'properties.ownerId', op: 'eq', value: 'alice' },
            { field: 'properties.isFavorite', op: 'eq', value: true },
          ],
          op: 'and',
        },
      });
      assert(
        aliceFavs.rows.length === 1 &&
          aliceFavs.rows[0].id === 'doc-1' &&
          aliceFavs.totalCount === 1,
        `Compound generated-column query failed: ${JSON.stringify(aliceFavs)}`
      );

      // Update & delete keep FTS5 triggers consistent
      await store.ingest({
        removes: ['doc-2'],
        upserts: [
          {
            document: { children: [p('Rewritten quantum engine spec')] },
            id: 'doc-1',
            properties: { isFavorite: false, ownerId: 'alice', updatedAt: 500 },
            title: 'Quantum Spec',
          },
        ],
      });
      const oldTerm = await store.searchDocs({
        clearance: { level: 'internal' },
        query: 'architecture',
      });
      assert(
        oldTerm.rows.length === 0,
        `Stale FTS5 row survived update/delete: ${JSON.stringify(oldTerm)}`
      );
      const newTerm = await store.searchDocs({ query: 'quantum' });
      assert(
        newTerm.rows.length === 1 && newTerm.rows[0].id === 'doc-1',
        `Updated FTS5 row missing: ${JSON.stringify(newTerm)}`
      );

      await store.close();
    },
  ],
  [
    'WorkspaceSyncServer enforces project-before-filter Shape ACLs so redacted fields cannot be probed',
    async () => {
      const storage = memoryWorkspaceStorage();
      const server = createWorkspaceSyncServer({ storage });

      await server.putDocument({
        docId: 'doc-pub',
        document: { children: [p('open')] },
        properties: { secretTag: 'nuclear', tenant: 't1' },
        title: 'Public Doc',
      });
      await server.putDocument({
        docId: 'doc-other',
        document: { children: [p('other tenant')] },
        properties: { secretTag: 'nuclear', tenant: 't2' },
        title: 'Other Tenant Doc',
      });

      const grant = {
        access: 'read' as const,
        actor: 'alice',
        allowDoc: (s: { properties: Readonly<Record<string, unknown>> }) =>
          s.properties.tenant === 't1',
        projectSummary: (s: any) => {
          const { secretTag: _hidden, ...rest } = s.properties;
          return { ...s, properties: rest };
        },
        projectionKey: 't1-redacted',
      };

      // Attempting to filter on the redacted field MUST return 0 docs (project BEFORE filter)
      const oracleAttempt = await server.syncShape({
        cursor: null,
        grant,
        shape: {
          kind: 'docs',
          where: { field: 'properties.secretTag', op: 'eq', value: 'nuclear' },
        },
      });
      assert(
        oracleAttempt.control === 'up-to-date' &&
          oracleAttempt.docs.length === 0,
        `Project-before-filter oracle leak detected: ${JSON.stringify(oracleAttempt)}`
      );

      // Normal tenant query sees doc-pub without secretTag, and never doc-other
      const visible = await server.syncShape({
        cursor: null,
        grant,
        shape: { kind: 'docs' },
      });
      assert(
        visible.control === 'up-to-date' &&
          visible.docs.length === 1 &&
          visible.docs[0].id === 'doc-pub' &&
          !('secretTag' in visible.docs[0].properties),
        `Shape ACL / redaction failed: ${JSON.stringify(visible)}`
      );
    },
  ],
  [
    'WorkspaceSyncServer resumable cursors emit incremental deltas and must-refetch on ACL/shape/compaction changes',
    async () => {
      const server = createWorkspaceSyncServer({ maxLogEntries: 16 });
      const grant = {
        access: 'edit' as const,
        actor: 'alice',
        allowDoc: (s: { properties: Readonly<Record<string, unknown>> }) =>
          s.properties.tenant === 't1',
        grantGeneration: 1,
        projectionKey: 't1-v1',
      };

      await server.putDocument(
        { docId: 'd1', properties: { tenant: 't1' }, title: 'One' },
        grant
      );
      const snap = await server.syncShape({
        cursor: null,
        grant,
        shape: { kind: 'docs' },
      });
      assert(
        snap.control === 'up-to-date' && snap.docs.length === 1,
        'Initial snapshot failed'
      );

      // Incremental upsert delta
      await server.putDocument(
        { docId: 'd2', properties: { tenant: 't1' }, title: 'Two' },
        grant
      );
      const delta = await server.syncShape({
        cursor: snap.cursor,
        grant,
        shape: { kind: 'docs' },
      });
      assert(
        delta.control === 'up-to-date' &&
          delta.ops.length === 1 &&
          delta.ops[0].op === 'upsert' &&
          delta.ops[0].docId === 'd2',
        `Incremental delta failed: ${JSON.stringify(delta)}`
      );

      // ACL change triggers must-refetch (acl-changed)
      const aclReset = await server.syncShape({
        cursor: delta.cursor,
        grant: { ...grant, grantGeneration: 2 },
        shape: { kind: 'docs' },
      });
      assert(
        aclReset.control === 'must-refetch' &&
          aclReset.reason === 'acl-changed',
        `Expected acl-changed reset: ${JSON.stringify(aclReset)}`
      );

      // Shape change triggers must-refetch (shape-changed)
      const shapeReset = await server.syncShape({
        cursor: delta.cursor,
        grant,
        shape: {
          kind: 'docs',
          where: { field: 'title', op: 'eq', value: 'One' },
        },
      });
      assert(
        shapeReset.control === 'must-refetch' &&
          shapeReset.reason === 'shape-changed',
        `Expected shape-changed reset: ${JSON.stringify(shapeReset)}`
      );

      // Compaction past cursor triggers must-refetch (compacted)
      for (let i = 0; i < 20; i += 1) {
        await server.putDocument(
          { docId: `bulk-${i}`, properties: { tenant: 't1' }, title: `B${i}` },
          grant
        );
      }
      const compactedReset = await server.syncShape({
        cursor: snap.cursor,
        grant,
        shape: { kind: 'docs' },
      });
      assert(
        compactedReset.control === 'must-refetch' &&
          compactedReset.reason === 'compacted',
        `Expected compacted reset: ${JSON.stringify(compactedReset)}`
      );
    },
  ],
  [
    'createWorkspaceSocketCodec roundtrips valid frames and rejects malformed or prototype-polluting payloads',
    () => {
      const codec = createWorkspaceSocketCodec({ maxBytes: 1024 });
      const msg = {
        cursor: null,
        shape: { kind: 'docs' as const },
        type: 'shape-sync' as const,
      };
      const encoded = codec.encode(msg);
      const decoded = codec.decode(encoded);
      assert(decoded.type === 'shape-sync', 'Codec roundtrip failed');

      let rejectedUnknown = false;
      try {
        codec.decode('{"type":"evil-cmd"}');
      } catch {
        rejectedUnknown = true;
      }
      assert(rejectedUnknown, 'Codec accepted unknown wire message type');

      let rejectedProto = false;
      try {
        codec.decode('{"type":"ping","__proto__":{"polluted":true}}');
      } catch {
        rejectedProto = true;
      }
      assert(rejectedProto, 'Codec accepted prototype-polluting frame');

      let rejectedOversize = false;
      try {
        codec.decode(
          JSON.stringify({
            payload: 'x'.repeat(2000),
            type: 'workspace-submit',
          })
        );
      } catch {
        rejectedOversize = true;
      }
      assert(rejectedOversize, 'Codec accepted oversized frame');
    },
  ],
];
