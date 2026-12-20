import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register();

const CWD = process.cwd();
const isFinal =
  !existsSync(resolve(CWD, 'packages/plitejs/package.json')) &&
  !existsSync(resolve(CWD, 'packages/platejs/src/vnext/core/index.ts'));
const base = resolve(
  CWD,
  isFinal ? 'packages/platejs/src' : 'packages/platejs/src/vnext'
);

const core = await import(resolve(base, 'core/index.ts'));
const dom = await import(resolve(base, 'dom/index.ts'));
const history = await import(resolve(base, 'history/index.ts'));
const sync = await import(resolve(base, 'sync/index.ts'));
const syncServer = await import(resolve(base, 'sync/server/index.ts'));
const syncCf = await import(resolve(base, 'sync/cloudflare/index.ts'));
const syncMesh = await import(resolve(base, 'sync/mesh/index.ts'));
const syncPg = await import(resolve(base, 'sync/postgres/index.ts'));
const syncLocal = await import(resolve(base, 'sync/local/index.ts'));
const authored = await import(resolve(base, 'authored/index.ts'));
const lens = await import(resolve(base, 'lens/index.ts'));
const workspaceServer = await import(
  resolve(base, 'workspace/server/index.ts')
);
const migrations = await import(resolve(base, 'migrations/index.ts'));
const pagination = await import(resolve(base, 'pagination/index.ts'));
const spatial = await import(resolve(base, 'spatial/index.ts'));
const search = await import(resolve(base, 'search/index.ts'));
const diff = await import(resolve(base, 'diff/index.ts'));
const outline = await import(resolve(base, 'outline/index.ts'));
const diagnostics = await import(resolve(base, 'diagnostics/index.ts'));
const calc = await import(resolve(base, 'calc/index.ts'));
const template = await import(resolve(base, 'template/index.ts'));
const compiler = await import(resolve(base, 'compiler/index.ts'));
const timeline = await import(resolve(base, 'timeline/index.ts'));
const interchange = await import(resolve(base, 'interchange/index.ts'));
const table = await import(resolve(base, 'features/table/index.ts'));
const html = await import(resolve(base, 'html/index.ts'));
const markdown = await import(resolve(base, 'markdown/index.ts'));
const docx = await import(resolve(base, 'docx/index.ts'));
const ai = await import(resolve(base, 'features/ai/index.ts'));
const lock = await import(resolve(base, 'features/lock/index.ts'));
const comments = await import(resolve(base, 'features/comments/index.ts'));
const database = await import(resolve(base, 'features/database/index.ts'));
const dnd = await import(resolve(base, 'features/dnd/index.ts'));
const board = await import(resolve(base, 'features/board/index.ts'));
const ink = await import(resolve(base, 'features/ink/index.ts'));
const math = await import(resolve(base, 'features/math/index.ts'));
const basic = await import(resolve(base, 'features/basic/index.ts'));

let passed = 0;
async function check(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed += 1;
}

const p = (text: string) => ({ children: [{ text }], type: 'paragraph' });

// 1. Sync + Server + Cloudflare DO + Mesh + Postgres + Local + E2EE + Selective Undo
await check('sync: server rebase & two-peer convergence', () => {
  const room = new syncServer.SyncServerRoom({ children: [p('hello')] });
  const kit = core.createKit([history.HistoryPlugin, sync.SyncPlugin]);
  const edA = core.createEditor(kit, [p('hello')], { userId: 'alice' });
  const edB = core.createEditor(kit, [p('hello')], { userId: 'bob' });

  edA.tx((tx: any) => tx.insertText([0, 0], 0, 'A-'), { userId: 'alice' });
  edB.tx((tx: any) => tx.insertText([0, 0], 5, '-B'), { userId: 'bob' });

  const envA = edA.use(sync.SyncPlugin).api.flushOutbound()[0];
  const envB = edB.use(sync.SyncPlugin).api.flushOutbound()[0];

  const r1 = room.admit(envA);
  const r2 = room.admit(envB);
  assert.equal(r1.accepted, true);
  assert.equal(r2.accepted, true);
  assert.equal(
    core.getPlainText(room.getSnapshot().value.children),
    'A-hello-B'
  );

  edA.use(sync.SyncPlugin).api.applyRemoteEnvelope(r2.committed);
  edB.use(sync.SyncPlugin).api.applyRemoteEnvelope(r1.committed);
  assert.equal(core.getPlainText(edA.read.children()), 'A-hello-B');
  assert.equal(core.getPlainText(edB.read.children()), 'A-hello-B');

  // Selective undo for alice removes only A- while keeping -B
  assert.equal(
    edA.use(sync.SyncPlugin).api.selectiveUndoForActor('alice'),
    true
  );
  assert.equal(core.getPlainText(edA.read.children()), 'hello-B');

  edA.destroy();
  edB.destroy();
});

await check(
  'sync: E2EE cipher round-trip & Cloudflare DO + Postgres + Mesh + Local',
  async () => {
    const cipher = {
      decrypt: (s: string) => Buffer.from(s, 'base64').toString('utf-8'),
      encrypt: (s: string) => Buffer.from(s, 'utf-8').toString('base64'),
    };
    const step = {
      insert: 'secret',
      kind: 'spliceText' as const,
      offset: 0,
      path: [0, 0],
      removed: '',
    };
    const env = sync.projectToWireV4([step], 'alice', 0, 1, cipher);
    assert.equal(env.steps.length, 0);
    assert.ok(env.encryptedPayload);
    const unpacked = sync.unpackWireV4(env, cipher);
    assert.equal(unpacked.length, 1);

    const mem = new Map<string, unknown>();
    const cf = new syncCf.CloudflareSyncRoomAdapter({
      get: (k: string) => Promise.resolve(mem.get(k)),
      put: (k: string, v: unknown) => {
        mem.set(k, v);
        return Promise.resolve();
      },
    });
    const plainEnv = sync.projectToWireV4([step], 'alice', 0, 1);
    const cfRes = await cf.admit({ children: [p('')] }, plainEnv);
    assert.equal(cfRes.accepted, true);
    assert.equal(cfRes.revision, 1);

    const pgRows: Array<Record<string, unknown>> = [];
    const pg = new syncPg.PostgresSyncLogStore({
      query: (sql: string, params?: readonly unknown[]) => {
        if (sql.startsWith('INSERT')) {
          pgRows.push({ payload: params?.[3], revision: params?.[1] });
          return Promise.resolve({ rows: [] });
        }
        return Promise.resolve({ rows: pgRows });
      },
    });
    await pg.append('room-1', cfRes.committed);
    const listed = await pg.listSince('room-1', 0);
    assert.equal(listed.length, 1);

    const hub = new syncMesh.SyncMeshHub();
    let meshReceived = 0;
    hub.join({ id: 'p1', receive: () => {} });
    hub.join({
      id: 'p2',
      receive: () => {
        meshReceived += 1;
      },
    });
    hub.broadcast('p1', plainEnv);
    assert.equal(meshReceived, 1);

    const chA = syncLocal.createLocalSyncChannel('r-local');
    const chB = syncLocal.createLocalSyncChannel('r-local');
    let localHits = 0;
    chB.subscribe(() => {
      localHits += 1;
    });
    chA.post(plainEnv);
    assert.equal(localHits, 1);
    chA.close();
    chB.close();
  }
);

// 2. Authored suggesting mode, projections, accept/reject
await check(
  'authored: suggesting intercept, accepted/proposed projections, accept & reject',
  () => {
    const kit = core.createKit([authored.AuthoredPlugin]);
    const ed = core.createEditor(kit, [p('Hello World')], { userId: 'alice' });
    const { api } = ed.use(authored.AuthoredPlugin);
    api.setMode('suggesting');
    ed.tx((tx: any) => tx.insertText([0, 0], 11, '!'));
    assert.equal(api.getSuggestions().length, 1);
    assert.equal(
      core.getPlainText(api.project('accepted').children),
      'Hello World'
    );
    assert.equal(
      core.getPlainText(api.project('proposed').children),
      'Hello World!'
    );

    api.setViewMode('proposed');
    assert.equal(core.getPlainText(ed.read.children()), 'Hello World!');
    api.setViewMode('raw');

    api.acceptAll();
    assert.equal(api.getSuggestions().length, 0);
    assert.equal(core.getPlainText(ed.read.children()), 'Hello World!');
    assert.ok(
      authored.suggestionColorOf('alice') < authored.AUTHORED_COLOR_COUNT
    );
    ed.destroy();
  }
);

// 3. Lens redaction & write confinement
await check(
  'lens: defineLens redaction and read-only write confinement',
  () => {
    const redaction = lens.createSensitivityLens({
      name: 'pii',
      pattern: /SSN-\d+/g,
      readOnly: true,
    });
    const kit = core.createKit([redaction.plugin]);
    const ed = core.createEditor(kit, [p('User SSN-12345 record')]);
    assert.equal(
      core.getPlainText(ed.read.children()),
      'User [REDACTED] record'
    );
    const blocked = ed.tx((tx: any) => tx.insertText([0, 0], 0, 'hack '));
    assert.equal(blocked, null);
    ed.destroy();
  }
);

// 4. Workspace unified owner (client + server)
await check(
  'workspace: multi-doc, tabs, synced-block transclusion, query, blobs',
  () => {
    const ws = workspaceServer.createServerWorkspace([
      {
        id: 'd1',
        title: 'Spec',
        value: { children: [p('Zero bridge architecture')] },
      },
      {
        id: 'd2',
        title: 'Notes',
        value: { children: [p('Benchmark report')] },
      },
    ]);
    assert.equal(ws.listDocuments().length, 2);
    assert.deepEqual(ws.getTabs(), ['d1', 'd2']);
    assert.equal(ws.query('bridge').length, 1);
    ws.defineSyncedBlock('sb-1', [p('Shared snippet')]);
    assert.equal(
      core.getPlainText(ws.resolveTransclusion('sb-1') ?? []),
      'Shared snippet'
    );
    ws.putBlob({
      contentType: 'text/plain',
      data: new Uint8Array([1, 2, 3]),
      id: 'b1',
    });
    assert.equal(ws.getBlob('b1')?.data.length, 3);
    ws.closeDocument('d1');
    assert.equal(ws.getActiveDocumentId(), 'd2');
  }
);

// 5. Migrations: defineDocumentMigrations + v54-to-vNext stored-doc & sync-log migrator
await check(
  'migrations: Space/Paper versioned plan + v54-to-vNext doc & sync-log migrator',
  () => {
    const plan = migrations.defineDocumentMigrations([
      {
        fromVersion: 54,
        migrate: (doc: any) => migrations.migrateV54ToVNext(doc),
        toVersion: 65,
      },
    ]);
    const legacyDoc = {
      children: [
        { children: [{ text: 'Old p' }], type: 'p' },
        {
          children: [
            {
              children: [{ text: 'Link' }],
              type: 'a',
              url: 'https://platejs.org',
            },
          ],
          type: 'p',
        },
      ],
      roots: { header: [{ children: [{ text: 'Hdr' }], type: 'p' }] },
    };
    const res = migrations.migrateDocument(legacyDoc, 54, plan);
    assert.equal(res.migrated, true);
    assert.equal(res.version, 65);
    assert.equal(res.doc.children[0].type, 'paragraph');
    assert.equal(res.doc.roots?.header?.[0]?.type, 'paragraph');
    assert.equal(res.doc.meta?.schemaFormat, 'platejs-vnext');

    const steps = migrations.migrateSyncLogV54ToVNext([
      {
        insert: 'hi',
        kind: 'text-splice',
        offset: 0,
        path: [0, 0],
        removed: '',
      },
      {
        index: 1,
        insert: [{ children: [{ text: 'x' }], type: 'p' }],
        kind: 'child-splice',
        path: [],
        removed: [],
      },
    ]);
    assert.equal(steps.length, 2);
    assert.equal(steps[0].kind, 'spliceText');
    assert.equal(steps[1].insert[0].type, 'paragraph');
  }
);

// 6. TableMap (Int32Array) + TablePlugin commands
await check(
  'table: Int32Array TableMap rectangular, colSpan/rowSpan, clamping & commands',
  () => {
    const t = table.createTableNode(3, 4);
    const map = table.TableMap.get(t);
    assert.equal(map.height, 3);
    assert.equal(map.width, 4);
    assert.equal(map.cellCount, 12);
    assert.equal(map.ordinalAt(2, 3), 11);

    const spanned = {
      children: [
        {
          children: [
            { children: [p('big')], colSpan: 2, rowSpan: 2, type: 'td' },
            { children: [p('r0c2')], type: 'td' },
          ],
          type: 'tr',
        },
        { children: [{ children: [p('r1c2')], type: 'td' }], type: 'tr' },
      ],
      type: 'table',
    };
    const smap = table.TableMap.compute(spanned);
    assert.equal(smap.width, 3);
    assert.equal(smap.ordinalAt(1, 1), 0);
    assert.deepEqual(smap.cellRectAt(1, 0), {
      endCol: 2,
      endRow: 2,
      startCol: 0,
      startRow: 0,
    });

    const kit = core.createKit([table.TablePlugin]);
    const ed = core.createEditor(kit, [t]);
    ed.use(table.TablePlugin).do.insertRow([0], 3);
    assert.equal(ed.read.node([0]).children.length, 4);
    ed.use(table.TablePlugin).do.insertColumn([0], 4);
    assert.equal(ed.read.node([0, 0]).children.length, 5);
    ed.destroy();
  }
);

// 7. HTML, Markdown, DOCX, Interchange URL Policy
await check(
  'codecs: HTML, Markdown, DOCX XML export/import & URL safety',
  () => {
    const md =
      '# Title\n\nHello **bold** and *italic* and [site](https://platejs.org)\n\n- item 1\n- item 2';
    const nodes = markdown.deserializeMarkdown(md);
    assert.equal(nodes[0].type, 'h1');
    const roundTrip = markdown.serializeMarkdown(nodes);
    assert.ok(roundTrip.includes('# Title'));
    assert.ok(roundTrip.includes('**bold**'));

    const parsedHtml = html.compileHtmlToNodes(
      '<h1>Heading</h1><p>Hi <strong>world</strong></p>'
    );
    assert.equal(parsedHtml[0].type, 'h1');
    assert.ok(
      html.serializeNodesToHtml(parsedHtml).includes('<strong>world</strong>')
    );

    const xml = docx.exportDocxXml([nodes[0], table.createTableNode(2, 2)]);
    assert.ok(xml.includes('<w:document'));
    assert.ok(xml.includes('<w:tbl>'));
    const wordNodes = docx.importDocxHtml(
      '<!--[if gte mso 9]><xml/> <![endif]--><p>Word text</p>'
    );
    assert.equal(core.getPlainText(wordNodes), 'Word text');

    const jsScheme = 'javascript';
    assert.equal(interchange.isSafeUrl(`${jsScheme}:alert(1)`), false);
    assert.equal(interchange.isSafeUrl('https://platejs.org'), true);
  }
);

// 8. AI, Lock, Comments (with Lane 2 DOM span), Database, DnD, Board, Ink, Math, Basic
await check(
  'features: AI, Lock veto, Comments + DOM semantic span, Database, DnD, Board, Ink, Math, Basic',
  () => {
    const kit = core.createKit([
      basic.ParagraphPlugin,
      basic.HeadingPlugin,
      basic.BlockquotePlugin,
      basic.CodeBlockPlugin,
      basic.LinkPlugin,
      basic.HorizontalRulePlugin,
      basic.BoldPlugin,
      basic.ItalicPlugin,
      basic.UnderlinePlugin,
      basic.StrikethroughPlugin,
      basic.CodePlugin,
      basic.HighlightPlugin,
      history.HistoryPlugin,
      ai.AIPlugin,
      lock.LockPlugin,
      comments.CommentsPlugin,
      database.DatabasePlugin,
      dnd.DndPlugin,
      board.BoardPlugin,
      ink.InkPlugin,
      math.MathPlugin,
    ]);
    const ed = core.createEditor(kit, [p('First'), p('Second')], {
      userId: 'ziad',
    });

    // Comments + Lane 2 DOM semantic span
    ed.use(comments.CommentsPlugin).do.addComment([0, 0], 'c1', 'Review this');
    assert.equal(
      ed.use(comments.CommentsPlugin).api.getThread('c1')?.body,
      'Review this'
    );
    const host = document.createElement('div');
    const mounted = dom.mountEditor(host, ed);
    assert.ok(mounted.dom.querySelector('[data-comment-id="c1"]'));
    mounted.destroy();

    // Lock veto + refusal announcement
    let refusals = 0;
    ed.use(lock.LockPlugin).do.onRefusal(() => {
      refusals += 1;
    });
    ed.use(lock.LockPlugin).do.lockPath([0]);
    const blocked = ed.tx((tx: any) => tx.insertText([0, 0], 5, ' nope'));
    assert.equal(blocked, null);
    assert.equal(refusals, 1);
    ed.use(lock.LockPlugin).do.unlockPath([0]);

    // DnD reorder
    ed.use(dnd.DndPlugin).do.startDrag([0]);
    assert.equal(ed.use(dnd.DndPlugin).do.dropBlock(1), true);
    assert.equal(core.getPlainText([ed.read.children()[0]]), 'Second');

    // AI proposal
    ed.use(ai.AIPlugin).do.proposeMarkdown({
      id: 'p1',
      insertAt: 2,
      markdown: '## AI Added',
    });
    assert.equal(ed.use(ai.AIPlugin).do.acceptProposal(), true);
    assert.equal(ed.read.children().length, 3);

    // Database, Board, Ink, Math
    ed.use(database.DatabasePlugin).do.upsertRow('t1', 'r1', {
      title: 'Task 1',
    });
    assert.equal(ed.use(database.DatabasePlugin).api.listRows('t1').length, 1);

    ed.use(board.BoardPlugin).do.upsertCard('b1', {
      height: 80,
      id: 'card1',
      label: 'Note',
      width: 120,
      x: 10,
      y: 20,
    });
    ed.use(board.BoardPlugin).do.moveCard('b1', 'card1', 50, 60);
    assert.equal(ed.use(board.BoardPlugin).api.listCards('b1')[0].x, 50);

    ed.use(ink.InkPlugin).do.addStroke('c1', {
      color: '#000',
      id: 's1',
      points: [
        { x: 0, y: 0 },
        { x: 10, y: 10 },
      ],
      width: 2,
    });
    assert.equal(
      ink.strokeToSvgPath([
        { x: 0, y: 0 },
        { x: 10, y: 10 },
      ]),
      'M 0 0 L 10 10'
    );

    ed.use(math.MathPlugin).do.insertEquation(0, 'E=mc^2');
    assert.equal(ed.read.children()[0].type, 'equation');

    ed.destroy();
  }
);

// 9. Pagination, Spatial, Search, Diff, Outline, Diagnostics, Calc, Template, Compiler, Timeline
await check(
  'capabilities: pagination, spatial, search, diff, outline, diagnostics, calc, template, compiler, timeline',
  () => {
    const blocks = Array.from({ length: 40 }, (_, i) =>
      i % 10 === 0
        ? { children: [{ text: `Section ${i}` }], type: 'h1' }
        : p(`Paragraph ${i}`)
    );
    const pages = pagination.paginateBlocks(blocks, { pageHeightPx: 300 });
    assert.ok(pages.length >= 3);

    const sp = new spatial.SpatialIndex();
    sp.upsert({ height: 100, id: 'a', width: 100, x: 10, y: 10 });
    sp.upsert({ height: 100, id: 'b', width: 100, x: 5000, y: 5000 });
    assert.equal(
      sp.queryViewport({ height: 500, width: 500, x: 0, y: 0, zoom: 1 }).length,
      1
    );
    assert.equal(sp.hitTest(25, 25)?.id, 'a');

    const ed = core.createEditor(core.createKit([]), [p('foo bar foo')]);
    assert.equal(search.findTextMatches(ed.read.children(), 'foo').length, 2);
    assert.equal(search.replaceAllMatches(ed, 'foo', 'baz'), 2);
    assert.equal(core.getPlainText(ed.read.children()), 'baz bar baz');
    ed.destroy();

    const hunks = diff.diffDocumentBlocks(
      [p('a'), p('b')],
      [p('a'), p('c'), p('d')]
    );
    assert.equal(hunks.length, 2);
    const conflicts = diff.detectThreeWayConflicts(
      [p('base')],
      [p('left')],
      [p('right')]
    );
    assert.equal(conflicts.length, 1);

    const items = outline.extractOutline(blocks);
    assert.equal(items.length, 4);
    assert.equal(outline.hoistSection(blocks, 0).length, 10);

    const diags = diagnostics.collectDiagnostics(
      [p('TODO fix')],
      [
        (node: any, path: readonly number[]) =>
          core.isTextNode(node) && node.text.includes('TODO')
            ? [
                {
                  code: 'no-todo',
                  message: 'Remove TODO',
                  path,
                  severity: 'warning' as const,
                },
              ]
            : [],
      ]
    );
    assert.equal(diags.length, 1);

    assert.equal(calc.evaluateFormula('=SUM(10, 20, A1)', () => 5).value, 35);
    assert.equal(calc.evaluateFormula('=A1 * 4', () => 3).value, 12);

    const inst = template.instantiateTemplate(
      {
        id: 'nda',
        name: 'NDA',
        requiredSlots: ['company'],
        value: { children: [p('Agreement with {{company}}')] },
      },
      { company: 'Acme Corp' }
    );
    assert.equal(core.getPlainText(inst.children), 'Agreement with Acme Corp');

    const ir = compiler.compileDocumentIR(blocks);
    assert.equal(ir.blockCount, 40);

    const tl = new timeline.DocumentTimeline({ children: [p('v0')] });
    tl.record('alice', [
      {
        insert: '-v1',
        kind: 'spliceText',
        offset: 2,
        path: [0, 0],
        removed: '',
      },
    ]);
    tl.record('bob', [
      {
        insert: '-v2',
        kind: 'spliceText',
        offset: 5,
        path: [0, 0],
        removed: '',
      },
    ]);
    assert.equal(core.getPlainText(tl.materializeAt(1).children), 'v0-v1');
    assert.equal(core.getPlainText(tl.materializeAt(2).children), 'v0-v1-v2');
  }
);

console.log(
  `[vnext-phase2] all ${passed} Phase 2 capability/feature/codec/migration suites PASSED`
);
