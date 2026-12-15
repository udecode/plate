import { Database } from 'bun:sqlite';

import {
  type DocId,
  isValidDocId,
  parseDocId,
  type WorkspaceWireServerMessage,
} from '../../../packages/platejs/src/vnext/workspace/index';
import {
  compileFts5Query,
  createWorkspaceQueryStore,
  type SqliteQueryDriver,
  type SqliteRow,
  type SqliteValue,
} from '../../../packages/platejs/src/vnext/workspace/query/index';
import {
  createWorkspaceSocketCodec,
  createWorkspaceSyncServer,
  memoryWorkspaceStorage,
  type WorkspaceGrant,
  type WorkspaceServerStorage,
  type WorkspaceServerStorageEntry,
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
        'doc.',
        '../etc/passwd',
        '..',
        '.',
        'a?b=1',
        'a#hash',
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
    'createWorkspaceQueryStore supports Paper contracts (compileFts5Query, status, rebuild, ftsFilterFields, records genCols), escaped LIKE, tags/aliases, record sensitivity, SQL LIMIT, and title snippets',
    async () => {
      assert(
        compileFts5Query('hello world', {
          prefix: true,
          tokenizer: 'unicode61',
        }) === '"hello"* "world"*',
        'compileFts5Query prefix output mismatch'
      );
      assert(
        compileFts5Query('   !!!   ') === null,
        'Punctuation-only query should return null'
      );

      const { db, driver } = makeBunSqliteDriver();
      const store = await createWorkspaceQueryStore({
        driver,
        fts: true,
        ftsFilterFields: ['properties.ownerId', 'properties.isFavorite'],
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

      const initialStatus = await store.status();
      assert(
        initialStatus.needsRebuild && initialStatus.state === 'needs-rebuild',
        `Expected fresh store needsRebuild: ${JSON.stringify(initialStatus)}`
      );

      await store.rebuild([
        {
          aliases: ['q4-plan'],
          document: {
            children: [
              p('Launch zero-bridge architecture across Space and Paper'),
            ],
            records: {
              tasks: { t1: { status: 'open', title: 'Ship M3' } },
            },
          },
          id: 'doc-1',
          properties: {
            isFavorite: true,
            ownerId: 'alice',
            updatedAt: 300,
          },
          sensitivity: 'internal',
          tags: ['launch', 'core'],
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
            updatedAt: 200,
          },
          sensitivity: 'public',
          tags: ['design'],
          title: 'Design Notes',
        },
        {
          document: {
            children: [p('Public body text')],
            records: {
              secrets: {
                s1: { note: 'Board M&A', sensitivity: 'restricted' },
              },
            },
          },
          id: 'doc-3',
          properties: {
            isFavorite: true,
            ownerId: 'alice',
            updatedAt: 400,
          },
          title: 'Secret Record Doc',
        },
      ]);

      const readyStatus = await store.status();
      assert(
        !readyStatus.needsRebuild &&
          readyStatus.state === 'ready' &&
          readyStatus.docCount === 3,
        `Status after rebuild wrong: ${JSON.stringify(readyStatus)}`
      );

      // Verify SQLite generated column index on docs table
      const docPlan = db
        .query(
          "EXPLAIN QUERY PLAN SELECT doc_id FROM wq_docs WHERE gc_owner_id = 'alice'"
        )
        .all()
        .map((r) => JSON.stringify(r))
        .join(' ');
      assert(
        docPlan.includes('wq_idx_owner_id'),
        `Generated column index not used for docs: ${docPlan}`
      );

      // Escaped LIKE wildcard: '_' MUST NOT match 'Quarterly Roadmap'
      const wildcard = await store.queryDocs({
        where: { field: 'title', op: 'contains', value: '_' },
      });
      assert(
        wildcard.rows.length === 0,
        `Unescaped SQL LIKE wildcard matched docs: ${JSON.stringify(wildcard.rows)}`
      );

      // tags & aliases queries work cleanly
      const byTag = await store.queryDocs({
        where: { field: 'tags', op: 'contains', value: 'launch' },
      });
      assert(
        byTag.rows.length === 1 && byTag.rows[0].id === 'doc-1',
        `tags contains query failed: ${JSON.stringify(byTag)}`
      );
      const byAlias = await store.queryDocs({
        where: { field: 'aliases', op: 'contains', value: 'q4-plan' },
      });
      assert(
        byAlias.rows.length === 1 && byAlias.rows[0].id === 'doc-1',
        `aliases contains query failed: ${JSON.stringify(byAlias)}`
      );

      // Document with restricted record MUST NOT leak under public clearance
      const pubDocs = await store.queryDocs({
        clearance: { level: 'public' },
      });
      assert(
        !pubDocs.rows.some((d) => d.id === 'doc-3'),
        `Document with restricted record leaked to public clearance: ${JSON.stringify(pubDocs.rows.map((d) => d.id))}`
      );

      // Title-only FTS5 search MUST produce highlighted title snippet (not unhighlighted body!)
      const titleHits = await store.searchDocs({
        fields: ['title'],
        prefix: true,
        query: 'Roadmap',
        snippet: {
          ellipsis: '…',
          highlightEnd: ']',
          highlightStart: '[',
          maxTokens: 16,
        },
        weights: { aliases: 4, body: 1, tags: 4, title: 10 },
        where: { field: 'properties.ownerId', op: 'eq', value: 'alice' },
      });
      assert(
        titleHits.rows.length === 1 &&
          titleHits.rows[0].id === 'doc-1' &&
          titleHits.rows[0].snippet.includes('[Roadmap]') &&
          titleHits.rows[0].snippetSegments.some((s) => s.highlight),
        `Title-only FTS5 snippet/highlighting wrong: ${JSON.stringify(titleHits.rows[0])}`
      );

      // SQL LIMIT + cursor pagination
      const page1 = await store.queryDocs({
        includeTotal: true,
        limit: 1,
        orderBy: [{ direction: 'asc', field: 'id' }],
      });
      assert(
        page1.rows.length === 1 &&
          page1.rows[0].id === 'doc-1' &&
          page1.nextCursor === '1' &&
          page1.totalCount === 3,
        `Paginated queryDocs failed: ${JSON.stringify(page1)}`
      );

      await store.close();
    },
  ],
  [
    'WorkspaceSyncServer blocks multi-tenant IDOR overwrite, eliminates cross-tenant docId/timing leaks, and enforces functional grant.access fail-closed',
    async () => {
      const server = createWorkspaceSyncServer();
      const aliceGrant: WorkspaceGrant = {
        access: 'edit',
        actor: 'alice',
        scope: { tenant: 't1' },
      };
      const bobGrant: WorkspaceGrant = {
        access: 'edit',
        actor: 'bob',
        scope: { tenant: 't2' },
      };

      // Bob creates a Tenant 2 document
      await server.putDocument(
        {
          docId: 't2-secret-merger',
          document: { children: [p('confidential merger')] },
          properties: { tenant: 't2' },
          title: 'Secret Merger',
        },
        bobGrant
      );

      // IDOR attack: Tenant 1 (alice) attempts to hijack 't2-secret-merger' by submitting properties:{tenant:'t1'}
      let idorBlocked = false;
      try {
        await server.putDocument(
          {
            docId: 't2-secret-merger',
            document: { children: [p('hijacked')] },
            properties: { tenant: 't1' },
            title: 'Hijacked',
          },
          aliceGrant
        );
      } catch {
        idorBlocked = true;
      }
      assert(idorBlocked, 'IDOR takeover succeeded across tenants!');
      const intact = await server.getDocument('t2-secret-merger', bobGrant);
      assert(
        intact?.summary?.title === 'Secret Merger',
        'Tenant 2 doc was mutated by Tenant 1 IDOR attempt'
      );

      // Functional access: () => 'none' MUST fail closed (real api/pro/registry WorkspaceGrant contract)
      const fnDenyGrant: WorkspaceGrant = {
        access: () => 'none',
        actor: 'revoked',
      };
      const fnDenied = await server.syncShape({
        cursor: null,
        grant: fnDenyGrant,
        shape: { kind: 'docs' },
      });
      assert(
        fnDenied.control === 'up-to-date' && fnDenied.docs.length === 0,
        `Functional access: () => 'none' failed open: ${JSON.stringify(fnDenied)}`
      );

      // Cross-tenant docId/timing leak defense: Tenant 1 subscribed & cursor-syncing MUST NOT receive delete op when Tenant 2 creates a private doc
      const aliceInitial = await server.syncShape({
        cursor: null,
        grant: aliceGrant,
        shape: { kind: 'docs' },
      });
      assert(
        aliceInitial.control === 'up-to-date',
        'Alice initial sync failed'
      );

      const aliceLiveMsgs: WorkspaceWireServerMessage[] = [];
      const peer = server.connect(
        { grant: aliceGrant },
        {
          onClose: () => {},
          onMessage: (m) => aliceLiveMsgs.push(m),
        }
      );
      await peer.send({
        cursor: null,
        shape: { kind: 'docs' },
        subscriptionId: 'sub-1',
        type: 'shape-subscribe',
      });
      aliceLiveMsgs.length = 0;

      // Also test unauthenticated pending peer receives ZERO broadcasts
      const unauthMsgs: WorkspaceWireServerMessage[] = [];
      const authServer = createWorkspaceSyncServer({
        authorize: () => null,
      });
      authServer.connect(
        { actor: 'unauth' },
        { onClose: () => {}, onMessage: (m) => unauthMsgs.push(m) }
      );
      await authServer.putDocument({
        docId: 'private-1',
        properties: { tenant: 't2' },
        title: 'Private',
      });
      assert(
        unauthMsgs.length === 0,
        `Unauthenticated peer received broadcast: ${JSON.stringify(unauthMsgs)}`
      );

      // Tenant 2 creates a new private doc
      await server.putDocument(
        {
          docId: 't2-new-acquisition',
          properties: { tenant: 't2' },
          title: 'Acquisition',
        },
        bobGrant
      );

      assert(
        aliceLiveMsgs.length === 0,
        `Cross-tenant docId leaked to live subscriber: ${JSON.stringify(aliceLiveMsgs)}`
      );
      const aliceDelta = await server.syncShape({
        cursor: aliceInitial.cursor,
        grant: aliceGrant,
        shape: { kind: 'docs' },
      });
      assert(
        aliceDelta.control === 'up-to-date' && aliceDelta.ops.length === 0,
        `Cross-tenant docId leaked in incremental cursor delta: ${JSON.stringify(aliceDelta.ops)}`
      );
      peer.close();
      server.destroy();
    },
  ],
  [
    'WorkspaceSyncServer enforces project-before-filter Shape ACLs, api/pro/registry storage/peer contracts (listIds, commitBatch, doc-open, workspace-submit, updateGrant)',
    async () => {
      // Custom storage implementing ONLY api/pro/registry DO contract: get/put(docId,entry)/delete/listIds/commitBatch
      const map = new Map<DocId, WorkspaceServerStorageEntry>();
      const doStyleStorage: WorkspaceServerStorage = {
        commitBatch: (ops) => {
          for (const op of ops) {
            if (op.op === 'delete') map.delete(op.docId);
            else map.set(op.docId, op.entry);
          }
        },
        delete: (id) => {
          map.delete(id);
        },
        get: (id) => map.get(id) ?? null,
        listIds: () => [...map.keys()].sort(),
        put: ((id: DocId, entry: WorkspaceServerStorageEntry) => {
          map.set(id, entry);
        }) as WorkspaceServerStorage['put'],
      };

      const server = createWorkspaceSyncServer({ storage: doStyleStorage });
      await server.putDocument({
        docId: 'doc-pub',
        document: { children: [p('open')] },
        properties: { secretTag: 'nuclear', tenant: 't1' },
        title: 'Public Doc',
      });

      const grant: WorkspaceGrant = {
        access: (_docId, summary) =>
          !summary || summary.properties.tenant === 't1' ? 'edit' : 'none',
        actor: 'alice',
        projectSummary: (s) => {
          const { secretTag: _hidden, ...rest } = s.properties;
          return { ...s, properties: rest };
        },
        projectionKey: 't1-redacted',
      };

      // Project-before-filter oracle defense
      const oracle = await server.syncShape({
        cursor: null,
        grant,
        shape: {
          kind: 'docs',
          where: { field: 'properties.secretTag', op: 'eq', value: 'nuclear' },
        },
      });
      assert(
        oracle.control === 'up-to-date' && oracle.docs.length === 0,
        'Project-before-filter oracle leak detected'
      );

      // Multiplexed doc-open, workspace-submit, and updateGrant
      const msgs: WorkspaceWireServerMessage[] = [];
      let closedReason: string | undefined;
      const peer = server.connect(
        { grant },
        {
          onClose: (r) => {
            closedReason = r;
          },
          onMessage: (m) => msgs.push(m),
        }
      );

      await peer.send({
        docId: 'doc-pub' as DocId,
        requestId: 'r1',
        type: 'doc-open',
      });
      assert(
        msgs.some((m) => m.type === 'doc-snapshot' && m.docId === 'doc-pub'),
        `doc-open failed: ${JSON.stringify(msgs)}`
      );

      await peer.send({
        requestId: 'r2',
        type: 'workspace-submit',
        writes: [
          {
            docId: 'doc-new' as DocId,
            op: 'put',
            properties: { tenant: 't1' },
            title: 'Created Via Wire',
          },
        ],
      });
      assert(
        msgs.some(
          (m) =>
            m.type === 'workspace-receipt' &&
            m.ok &&
            m.receipt.accepted.includes('doc-new' as DocId)
        ),
        `workspace-submit failed: ${JSON.stringify(msgs)}`
      );

      // updateGrant with new grant emits shape-reset + doc-revoked for lost doc access
      await peer.send({
        cursor: null,
        shape: { kind: 'docs' },
        subscriptionId: 's1',
        type: 'shape-subscribe',
      });
      msgs.length = 0;
      server.updateGrant(peer.peerId, {
        access: () => 'none',
        actor: 'alice',
        projectionKey: 'revoked',
      });
      assert(
        msgs.some(
          (m) => m.type === 'shape-reset' && m.reason === 'acl-changed'
        ) &&
          msgs.some((m) => m.type === 'doc-revoked' && m.docId === 'doc-pub'),
        `updateGrant did not emit shape-reset/doc-revoked: ${JSON.stringify(msgs)}`
      );

      server.updateGrant(peer.peerId, null);
      assert(
        closedReason === 'grant-revoked',
        'updateGrant(null) did not close peer'
      );
      server.destroy();
    },
  ],
  [
    'createWorkspaceSocketCodec supports both direct encode/decode and chunked c: frame streaming with memory budgets',
    () => {
      // Direct mode
      const direct = createWorkspaceSocketCodec({ maxBytes: 1024 });
      const msg = {
        cursor: null,
        shape: { kind: 'docs' as const },
        type: 'shape-sync' as const,
      };
      assert(
        direct.decode(direct.encode(msg)).type === 'shape-sync',
        'Direct codec failed'
      );

      let rejectedProto = false;
      try {
        direct.decode('{"type":"ping","__proto__":{"polluted":true}}');
      } catch {
        rejectedProto = true;
      }
      assert(rejectedProto, 'Codec accepted prototype-polluting frame');

      // Chunked streaming mode (api/pro/registry contract)
      const frames: string[] = [];
      const received: unknown[] = [];
      const errors: string[] = [];
      let reservedBytes = 0;
      const budget = {
        release: (b: number) => {
          reservedBytes = Math.max(0, reservedBytes - b);
        },
        reserve: (b: number) => {
          reservedBytes += b;
          return reservedBytes <= 1024 * 1024;
        },
      };

      const sender = createWorkspaceSocketCodec({
        chunkBytes: 128,
        idPrefix: 'wsdo',
        sendFrame: (f) => frames.push(f),
      });
      const receiver = createWorkspaceSocketCodec({
        budget,
        maxSingleFrameBytes: 4096,
        onMessage: (m) => received.push(m),
        onProtocolError: (r) => errors.push(r),
      });

      const bigPayload = {
        payload: 'hello-world-'.repeat(40),
        type: 'workspace-submit',
      };
      sender.sendMessage(bigPayload);
      assert(
        frames.length > 1 && frames.every((f) => f.startsWith('c:wsdo_')),
        `Expected chunked c: frames, got ${frames.length}`
      );
      for (const f of frames) receiver.receiveFrame(f);
      assert(
        received.length === 1 &&
          (received[0] as { payload?: string }).payload ===
            bigPayload.payload &&
          reservedBytes === 0 &&
          errors.length === 0,
        `Chunked reassembly or budget release failed (reserved=${reservedBytes}, errors=${JSON.stringify(errors)})`
      );
      sender.close();
      receiver.close();
      assert(
        memoryWorkspaceStorage().listIds?.().length === 0,
        'memoryWorkspaceStorage.listIds missing'
      );
    },
  ],
  [
    'Third-eye security & SQL regressions: clearance meet, FTS5 NUL/negation/unknown-fields/IDF, SQL NOT/gt/contains/limit0/score/metadata-upsert, and server cursor/restart/oracle/limit0/depth guards',
    async () => {
      // Query store regressions
      const { driver } = makeBunSqliteDriver();
      const store = await createWorkspaceQueryStore({
        clearance: { level: 'public' },
        driver,
        fts: true,
      });
      await store.ingest({
        docs: [
          {
            document: { children: [p('alpha beta world')] },
            id: 'd-pub',
            properties: { count: '999', obj: { k: 'v' }, status: 'open' },
            sensitivity: 'public',
            title: 'Public Alpha',
          },
          {
            document: { children: [p('alpha secret merger')] },
            id: 'd-sec',
            properties: { count: 25, status: 'closed' },
            sensitivity: 'restricted',
            title: 'Restricted Alpha',
          },
          {
            document: { children: [p('gamma delta')] },
            id: 'd-no-status',
            properties: {},
            sensitivity: 'public',
            title: 'Missing Status',
          },
        ],
      });

      // Caller clearance CANNOT escalate above store-level public clearance
      const esc = await store.queryDocs({
        clearance: { level: 'restricted' },
      });
      assert(
        esc.rows.length === 2 && !esc.rows.some((d) => d.id === 'd-sec'),
        `Caller clearance escalated past store clearance: ${JSON.stringify(esc.rows.map((d) => d.id))}`
      );

      // FTS5 NUL byte, pure negation, unknown fields, and BM25 IDF leak resistance
      const nulRes = await store.searchDocs({ query: 'alpha\u0000beta' });
      assert(nulRes.rows.length === 1, 'NUL byte broke searchDocs');
      const negRes = await store.searchDocs({ query: '-secret' });
      assert(
        negRes.rows.length === 0,
        `Pure negation matched rows: ${JSON.stringify(negRes.rows)}`
      );
      const unkField = await store.searchDocs({
        fields: ['nonexistent' as unknown as 'title'],
        query: 'alpha',
      });
      assert(unkField.rows.length === 0, 'Unknown fields widened searchDocs');

      const beforeSearch = await store.searchDocs({ query: 'alpha' });
      const scoreBefore = beforeSearch.rows[0]?.score;
      await store.ingest({
        docs: [
          {
            document: { children: [p('alpha alpha secret extra')] },
            id: 'd-sec-2',
            sensitivity: 'restricted',
            title: 'Restricted 2',
          },
        ],
      });
      const afterSearch = await store.searchDocs({ query: 'alpha' });
      const scoreAfter = afterSearch.rows[0]?.score;
      assert(
        scoreBefore === scoreAfter,
        `Hidden restricted doc shifted public search score via BM25 IDF (${scoreBefore} vs ${scoreAfter})`
      );

      // queryDocs: score orderBy rejected, limit:0 -> 0, contains ignores object, gt rejects string, NOT includes missing
      let scoreErr = false;
      try {
        await store.queryDocs({ orderBy: [{ field: 'score' }] });
      } catch {
        scoreErr = true;
      }
      assert(scoreErr, 'queryDocs accepted orderBy score');
      const lim0Query = await store.queryDocs({ limit: 0 });
      assert(lim0Query.rows.length === 0, 'queryDocs limit:0 returned rows');
      const objContains = await store.queryDocs({
        where: { field: 'properties.obj', op: 'contains', value: 'v' },
      });
      assert(
        objContains.rows.length === 0,
        'contains matched non-array object property'
      );
      const gtStr = await store.queryDocs({
        where: { field: 'properties.count', op: 'gt', value: 10 },
      });
      assert(gtStr.rows.length === 0, 'Numeric gt matched string "999"');
      const notOpen = await store.queryDocs({
        where: {
          filter: { field: 'properties.status', op: 'eq', value: 'open' },
          op: 'not',
        },
      });
      assert(
        notOpen.rows.some((d) => d.id === 'd-no-status'),
        'NOT (eq ...) dropped row with missing property'
      );

      // Metadata-only upsert MUST preserve existing body_text AND never declassify sensitivity
      await store.ingest({
        upserts: [
          {
            id: 'd-pub',
            properties: { flag: true, status: 'done' },
            title: 'Updated',
          },
          {
            id: 'd-sec',
            properties: { status: 'updated' },
            title: 'Declass Attempt',
          },
        ],
      });
      const afterMeta = await store.searchDocs({ query: 'world' });
      assert(
        afterMeta.rows.length === 1 && afterMeta.rows[0].id === 'd-pub',
        'Metadata-only upsert wiped body_text'
      );
      const afterDeclass = await store.queryDocs({});
      assert(
        !afterDeclass.rows.some((d) => d.id === 'd-sec'),
        'Metadata-only upsert declassified restricted doc d-sec!'
      );
      // Boolean true must NOT match integer 1 or numeric gt:0
      const boolAsInt = await store.queryDocs({
        where: { field: 'properties.flag', op: 'eq', value: 1 },
      });
      const boolGtZero = await store.queryDocs({
        where: { field: 'properties.flag', op: 'gt', value: 0 },
      });
      assert(
        boolAsInt.rows.length === 0 && boolGtZero.rows.length === 0,
        'Boolean property collided with numeric 1 / gt:0'
      );
      // status().docCount respects store-level clearance
      const st = await store.status();
      assert(
        st.docCount === 2,
        `status().docCount leaked restricted docs: ${st.docCount}`
      );
      await store.close();

      // WorkspaceSyncServer regressions: forged cursor, restart epoch, limit:0, suggest/readOnly lens, delete oracle, deep __proto__
      const sharedStorage = memoryWorkspaceStorage();
      const s1 = createWorkspaceSyncServer({ storage: sharedStorage });
      const editGrant: WorkspaceGrant = {
        access: 'edit',
        actor: 'alice',
        grantGeneration: 1,
        projectionKey: 'p1',
      };
      await s1.putDocument(
        {
          aliases: ['a1'],
          bodyText: 'keep-body',
          docId: 'd1',
          tags: ['t1'],
          title: 'V1',
        },
        editGrant
      );
      // Partial update preserves tags/aliases/bodyText
      const updated = await s1.putDocument(
        { docId: 'd1', title: 'V2' },
        editGrant
      );
      assert(
        updated.summary?.tags?.[0] === 't1' &&
          updated.summary?.aliases?.[0] === 'a1' &&
          updated.summary?.bodyText === 'keep-body',
        `putDocument wiped omitted fields: ${JSON.stringify(updated.summary)}`
      );

      // shape.limit === 0 returns 0 docs
      const lim0 = await s1.syncShape({
        cursor: null,
        grant: editGrant,
        shape: { kind: 'docs', limit: 0 },
      });
      assert(
        lim0.control === 'up-to-date' && lim0.docs.length === 0,
        'shape.limit === 0 returned docs'
      );

      // Omitting grantGeneration from cursor MUST return acl-changed
      const snap1 = await s1.syncShape({
        cursor: null,
        grant: editGrant,
        shape: { kind: 'docs' },
      });
      assert(snap1.control === 'up-to-date', 'Initial sync failed');
      const forged = await s1.syncShape({
        cursor: { handle: snap1.cursor.handle, offset: snap1.cursor.offset },
        grant: { ...editGrant, grantGeneration: 99 },
        shape: { kind: 'docs' },
      });
      assert(
        forged.control === 'must-refetch' && forged.reason === 'acl-changed',
        `Forged cursor without grantGeneration bypassed acl-changed: ${JSON.stringify(forged)}`
      );

      // Restarting server on same storage MUST force must-refetch on stale cursor
      const s2 = createWorkspaceSyncServer({ storage: sharedStorage });
      const afterRestart = await s2.syncShape({
        cursor: snap1.cursor,
        grant: editGrant,
        shape: { kind: 'docs' },
      });
      assert(
        afterRestart.control === 'must-refetch',
        `Stale cursor after server restart did not force must-refetch: ${JSON.stringify(afterRestart)}`
      );

      // Suggest grant blocked on putDocument; read-only deleteDocument throws uniformly on missing & existing
      let suggestBlocked = false;
      try {
        await s2.putDocument(
          { docId: 'd1', title: 'nope' },
          { access: 'suggest', actor: 'sug' }
        );
      } catch {
        suggestBlocked = true;
      }
      assert(suggestBlocked, 'putDocument allowed access: suggest');

      const roGrant: WorkspaceGrant = { access: 'read', actor: 'viewer' };
      let delMissErr = false;
      let delHitErr = false;
      try {
        await s2.deleteDocument('missing-doc', roGrant);
      } catch {
        delMissErr = true;
      }
      try {
        await s2.deleteDocument('d1', roGrant);
      } catch {
        delHitErr = true;
      }
      assert(
        delMissErr && delHitErr,
        `deleteDocument leaked doc existence to read-only caller (miss=${delMissErr}, hit=${delHitErr})`
      );

      // Deep >32 nesting fails closed in codec
      const codec = createWorkspaceSocketCodec({ maxBytes: 1024 * 64 });
      const deepJson = `{"type":"ping","a":${'{"x":'.repeat(35)}1${'}'.repeat(35)}}`;
      let deepBlocked = false;
      try {
        codec.decode(deepJson);
      } catch {
        deepBlocked = true;
      }
      assert(deepBlocked, 'Codec failed open on depth > 32 object');

      // CJK chunking respects maxSingleFrameBytes in UTF-8 bytes
      const cjkFrames: string[] = [];
      const cjkSender = createWorkspaceSocketCodec({
        chunkBytes: 120,
        idPrefix: 'cjk',
        maxSingleFrameBytes: 120,
        sendFrame: (f) => cjkFrames.push(f),
      });
      cjkSender.sendMessage({
        payload: '漢字テスト🚀'.repeat(40),
        type: 'workspace-submit',
      });
      const enc = new TextEncoder();
      assert(
        cjkFrames.length > 1 &&
          cjkFrames.every((f) => enc.encode(f).byteLength <= 120),
        'CJK chunk exceeded maxSingleFrameBytes in UTF-8 bytes'
      );
    },
  ],
];
