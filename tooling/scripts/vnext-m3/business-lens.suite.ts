import {
  createEditor,
  createKit,
  createPortToken,
  definePlugin,
  type Descendant,
  type DocumentValue,
  setWorkCounterHook,
} from '../../../packages/platejs/src/vnext/core/index';
import { ParagraphPlugin } from '../../../packages/platejs/src/vnext/features/basic/index';
import {
  composeLenses,
  createSensitivityLens,
  defineLens,
  defineRecordLens,
  defineSensitivityLattice,
  type EditorLens,
  propagateTaint,
} from '../../../packages/platejs/src/vnext/lens/index';
import {
  type SyncAdmitContext,
  type SyncAdmitDecision,
  type SyncGrant,
  type SyncLensContext,
  SyncServerRoom,
} from '../../../packages/platejs/src/vnext/sync/server/index';
import { assert, p, type SuiteCases, textOf } from './helpers';

export const businessLensTests: SuiteCases = [
  [
    'defineRecordLens filters records, projects allowed fields, and enforces readOnly',
    () => {
      const recLens = defineRecordLens('comments', {
        fields: ['body', 'visibility'],
        readOnly: true,
        where: (rec) =>
          (rec as { visibility?: string } | null)?.visibility !== 'internal',
      });
      const lens: EditorLens = defineLens({
        name: 'record-policy',
        records: {
          defaultAccess: 'deny',
          sets: [recLens],
        },
      });
      const ed = createEditor(createKit([ParagraphPlugin, lens.plugin]), {
        children: [p('hello')],
        records: {
          audit: { a1: { secret: true } },
          comments: {
            c1: { body: 'public', ip: '10.0.0.1', visibility: 'public' },
            c2: { body: 'hidden', ip: '10.0.0.2', visibility: 'internal' },
          },
        },
      });

      const view = ed.read.value();
      assert(
        view.records?.audit === undefined,
        'defaultAccess: deny leaked unlisted record collection'
      );
      const c1 = view.records?.comments?.c1 as
        | Record<string, unknown>
        | undefined;
      assert(
        c1?.body === 'public' && !('ip' in (c1 ?? {})),
        `Field projection failed: ${JSON.stringify(c1)}`
      );
      assert(
        view.records?.comments?.c2 === undefined,
        'Record where predicate leaked internal comment'
      );

      const writeDenied = ed.tx((tx) =>
        tx.setRecord('comments', 'c3', { body: 'forged', visibility: 'public' })
      );
      assert(writeDenied === null, 'Read-only record lens allowed recordOp');
    },
  ],
  [
    'Business structured EditorLens enforces blocks.writable/canInsert/canRemove, stateFields, and overlapping split-leaf text.mask',
    () => {
      const denyAll: EditorLens = defineLens({
        blocks: { readOnly: true, select: () => [] },
        name: 'scoped-lens-denied',
        readOnly: true,
        records: { defaultAccess: 'deny' },
        roots: { allow: () => false, allowCreate: false, allowDelete: false },
        stateFields: 'deny',
      });
      const base: DocumentValue = {
        children: [
          {
            children: [
              { text: 'SEC' },
              { bold: true, text: 'RET12' },
              { text: '34 ok' },
            ],
            type: 'paragraph',
          },
          p('restricted block', { classification: 'restricted' }),
        ],
        meta: { secretMeta: 'hidden' },
        records: {
          notes: { n1: { text: 'private' } },
        },
        roots: {
          footer: [p('footer secret')],
          publicRoot: [p('visible root')],
        },
      };

      const deniedProj = denyAll.projectValue(base);
      assert(deniedProj.children.length === 0, 'denyAll leaked main blocks');
      assert(
        Object.keys(deniedProj.roots ?? {}).length === 0,
        'denyAll leaked named roots'
      );
      assert(
        Object.keys(deniedProj.records ?? {}).length === 0,
        'denyAll leaked records'
      );
      assert(
        Object.keys(deniedProj.meta ?? {}).length === 0,
        'stateFields: deny leaked document meta'
      );

      // Overlapping/contained masks [0,10] and [2,5] on 'SECRET1234' MUST NOT leak 'T1234'
      const overlapMaskLens: EditorLens = defineLens({
        name: 'overlap-mask',
        text: {
          mask: () => [
            { end: 10, replacement: '[X]', start: 0 },
            { end: 5, replacement: '[Y]', start: 2 },
          ],
        },
      });
      const overlapProj = overlapMaskLens.projectValue({
        children: [p('SECRET1234'), base.children[0]],
      });
      assert(
        textOf(overlapProj) === '[X]\n[X] ok',
        `Overlapping/contained text.mask leaked raw suffix: "${textOf(overlapProj)}"`
      );

      // Scoped writer lens invokes writable/canInsert/canRemove and enforces stateFields: 'deny'
      let writableCalls = 0;
      let canInsertCalls = 0;
      let canRemoveCalls = 0;
      const scopedWriter: EditorLens = defineLens({
        blocks: {
          canInsert: (node) => {
            canInsertCalls += 1;
            return (node as { forbidden?: boolean }).forbidden !== true;
          },
          canRemove: (block) => {
            canRemoveCalls += 1;
            return (block as { pinned?: boolean }).pinned !== true;
          },
          select: (blocks: readonly Descendant[]) =>
            blocks.map((_, idx) => idx),
          writable: (block) => {
            writableCalls += 1;
            return (block as { locked?: boolean }).locked !== true;
          },
        },
        name: 'scoped-writer',
        stateFields: 'deny',
      });

      const ed = createEditor(
        createKit([ParagraphPlugin, scopedWriter.plugin]),
        {
          children: [
            p('editable'),
            p('locked', { locked: true, pinned: true }),
          ],
        }
      );

      const okEdit = ed.tx((tx) => tx.insertText([0, 0], 8, '!'));
      assert(
        okEdit !== null && writableCalls === 1,
        `Scoped writer blocked writable block (calls=${writableCalls})`
      );
      const blockedLocked = ed.tx((tx) => tx.insertText([1, 0], 6, '!'));
      assert(
        blockedLocked === null && writableCalls === 2,
        'Scoped writer allowed editing locked block'
      );
      const blockedInsert = ed.tx((tx) =>
        tx.insertNodes([], 0, [p('bad', { forbidden: true })])
      );
      assert(
        blockedInsert === null && canInsertCalls === 1,
        'canInsert guard was not enforced'
      );
      const blockedRemove = ed.tx((tx) => tx.removeNodes([], 1, 1));
      assert(
        blockedRemove === null && canRemoveCalls === 1,
        'canRemove guard was not enforced'
      );
      const blockedMeta = ed.tx((tx) => tx.setMeta({ leaked: true }));
      assert(blockedMeta === null, 'stateFields: deny allowed setMeta write');
    },
  ],
  [
    'composeLenses preserves named root context in blocks.select and preserves inner write confinement',
    () => {
      const rootAware = defineLens({
        blocks: {
          select: (blocks, ctx) =>
            ctx.root === 'footer' ? [] : blocks.map((_, idx) => idx),
        },
        name: 'hide-footer-blocks',
      });
      const noop = defineLens({ name: 'noop' });
      const composed = composeLenses('root-aware-composed', [rootAware, noop]);

      const proj = composed.projectValue({
        children: [p('main visible')],
        roots: {
          footer: [p('footer hidden')],
          header: [p('header visible')],
        },
      });
      assert(
        proj.children.length === 1 &&
          proj.roots?.header?.length === 1 &&
          proj.roots?.footer?.length === 0,
        `composeLenses dropped root context for blocks.select: ${JSON.stringify(proj.roots)}`
      );

      // Composing a block-filtering lens with a noop lens MUST keep inner write confinement
      const filterOnly = defineLens({
        blocks: (b) => (b as { hidden?: boolean }).hidden !== true,
        name: 'filter-only',
      });
      const composedFilter = composeLenses('filter-plus-noop', [
        filterOnly,
        noop,
      ]);
      const ed = createEditor(
        createKit([ParagraphPlugin, composedFilter.plugin]),
        { children: [p('visible'), p('hidden', { hidden: true })] }
      );
      assert(
        ed.tx((tx) => tx.insertText([0, 0], 0, 'X')) === null,
        'composeLenses bypassed inner block-filter write confinement'
      );
    },
  ],
  [
    'composeLenses combines block, record, root, and split-leaf sensitivity redaction without leaks',
    () => {
      const sens = createSensitivityLens({
        name: 'secret-mask',
        pattern: /SECRET-\d{4}/,
        readOnly: true,
        replacement: '[MASKED]',
      });
      const filterLens = defineLens({
        blocks: (b) =>
          (b as { classification?: string }).classification !== 'top-secret',
        name: 'classified-filter',
        records: (col, _id, val) =>
          col !== 'comments' ||
          (val as { visibility?: string })?.visibility !== 'internal',
      });
      const combined = composeLenses('combined', [filterLens, sens]);
      const ed = createEditor(createKit([ParagraphPlugin, combined.plugin]), {
        children: [
          {
            children: [
              { text: 'a=' },
              { italic: true, text: 'SEC' },
              { bold: true, text: 'RET-88' },
              { text: '99 end' },
            ],
            type: 'paragraph',
          },
          p('classified', { classification: 'top-secret' }),
        ],
        meta: { summary: 'ref SECRET-1111' },
        records: {
          comments: {
            c1: { body: 'ok SECRET-2222', visibility: 'public' },
            c2: { body: 'hidden', visibility: 'internal' },
          },
        },
      });

      const view = ed.read.value();
      assert(
        view.children.length === 1,
        'Composed lens leaked classified block'
      );
      assert(
        textOf(view) === 'a=[MASKED] end',
        `3-leaf split secret escaped redaction: "${textOf(view)}"`
      );
      assert(
        (view.meta as { summary?: string })?.summary === 'ref [MASKED]',
        'Meta redaction failed'
      );
      assert(
        (view.records?.comments?.c1 as { body?: string })?.body ===
          'ok [MASKED]' && view.records?.comments?.c2 === undefined,
        `Composed record filter+redaction failed: ${JSON.stringify(view.records)}`
      );
      assert(
        ed.tx((tx) => tx.insertText([0, 0], 0, 'X')) === null,
        'Composed readOnly lens permitted local mutation'
      );
    },
  ],
  [
    'SyncServerRoom enforces declarative server lens write confinement, blocks actor spoofing & read-only dedup oracle, and supplies SyncAdmitContext',
    () => {
      const calls: SyncAdmitContext[] = [];
      const declarativeWriterLens = defineLens({
        name: 'declarative-writer',
        records: {
          defaultAccess: 'deny',
          sets: [defineRecordLens('comments', { readOnly: true })],
        },
        roots: {
          allow: (r) => r === 'main',
          allowCreate: false,
          allowDelete: false,
        },
      });

      const room = new SyncServerRoom(
        {
          children: [p('public'), p('secret', { restricted: true })],
        },
        {
          admit: (ctx): SyncAdmitDecision => {
            calls.push(ctx);
            assert(
              typeof ctx.principal === 'string' &&
                typeof ctx.room === 'string' &&
                ctx.after !== undefined,
              'SyncAdmitContext missing required principal/room/after'
            );
            if (ctx.grant?.access === 'read') {
              return { allow: false, code: 'E_RO', reason: 'read-only-grant' };
            }
            if (
              ctx.steps.some(
                (s) => s.kind === 'spliceText' && s.insert.includes('FORBIDDEN')
              )
            ) {
              return {
                allow: false,
                reason: 'policy-blocked',
                retryAfterMs: 500,
              };
            }
            return { allow: true };
          },
          lens: (grant: SyncGrant, _ctx: SyncLensContext) =>
            grant.access === 'read'
              ? defineLens({
                  blocks: (b) =>
                    (b as { restricted?: boolean }).restricted !== true,
                  name: 'reader-lens',
                  readOnly: true,
                })
              : declarativeWriterLens,
          room: 'tenant:t1:doc:d1',
        }
      );

      const viewerGrant: SyncGrant = { access: 'read', actor: 'viewer' };
      const aliceGrant: SyncGrant = { access: 'edit', actor: 'alice' };
      const bobGrant: SyncGrant = { access: 'edit', actor: 'bob' };
      const expiredGrant: SyncGrant = {
        access: 'edit',
        actor: 'expired',
        expiresAt: 100,
      };

      const viewerSnap = room.getSnapshot({ grant: viewerGrant });
      assert(
        viewerSnap.value.children.length === 1 &&
          textOf(viewerSnap.value) === 'public',
        `Scoped snapshot leaked restricted block: ${JSON.stringify(viewerSnap.value)}`
      );

      const aliceEnv = {
        actorId: 'alice',
        baseRevision: 0,
        clientSeq: 1,
        steps: [
          {
            insert: '!',
            kind: 'spliceText' as const,
            offset: 6,
            path: [0, 0],
            removed: '',
          },
        ],
        timestamp: 1,
        version: 4 as const,
      };

      // Alice commits revision 1 legitimately
      const ok = room.admit(aliceEnv, { grant: aliceGrant });
      assert(ok.accepted && ok.revision === 1, 'Alice edit failed');

      // Read-only peer 'eve' MUST NOT harvest alice's committed steps via dedup oracle
      const dedupHarvest = room.admit(aliceEnv, {
        grant: { access: 'read', actor: 'eve' },
      });
      assert(
        !dedupHarvest.accepted && dedupHarvest.committed === undefined,
        `Read-only peer harvested committed steps via dedup oracle: ${JSON.stringify(dedupHarvest)}`
      );

      // Editor 'bob' MUST NOT spoof actorId: 'alice'
      const spoofed = room.admit(
        { ...aliceEnv, baseRevision: 1, clientSeq: 2 },
        { grant: bobGrant }
      );
      assert(
        !spoofed.accepted && spoofed.reason === 'actor-mismatch',
        `Actor spoofing was not rejected: ${JSON.stringify(spoofed)}`
      );

      // Read-only grant denied with custom code
      const deniedRead = room.admit(
        { ...aliceEnv, actorId: 'viewer', baseRevision: 1, clientSeq: 1 },
        { grant: viewerGrant }
      );
      assert(
        !deniedRead.accepted &&
          deniedRead.reason === 'read-only-grant' &&
          deniedRead.code === 'E_RO',
        `Read grant not rejected cleanly: ${JSON.stringify(deniedRead)}`
      );

      // Expired grant denied
      const deniedExpired = room.admit(
        { ...aliceEnv, actorId: 'expired', baseRevision: 1, clientSeq: 1 },
        { grant: expiredGrant, now: 200 }
      );
      assert(
        !deniedExpired.accepted && deniedExpired.reason === 'grant-expired',
        `Expired grant not rejected: ${JSON.stringify(deniedExpired)}`
      );

      // Declarative non-readOnly server lens MUST reject denied recordOp and rootOp:create
      const deniedRec = room.admit(
        {
          actorId: 'alice',
          baseRevision: 1,
          clientSeq: 2,
          steps: [
            {
              collection: 'audit',
              id: 'a1',
              kind: 'recordOp',
              next: { forged: true },
              prev: undefined,
            },
          ],
          timestamp: 2,
          version: 4,
        },
        { grant: aliceGrant }
      );
      assert(
        !deniedRec.accepted && deniedRec.reason?.includes('lens-record-denied'),
        `Declarative server lens allowed denied recordOp: ${JSON.stringify(deniedRec)}`
      );

      const deniedRootCreate = room.admit(
        {
          actorId: 'alice',
          baseRevision: 1,
          clientSeq: 3,
          steps: [
            {
              kind: 'rootOp',
              next: [p('rogue')],
              op: 'create',
              root: 'rogue',
            },
          ],
          timestamp: 3,
          version: 4,
        },
        { grant: aliceGrant }
      );
      assert(
        !deniedRootCreate.accepted &&
          deniedRootCreate.reason?.includes('lens-root-create-denied'),
        `Declarative server lens allowed rootOp:create: ${JSON.stringify(deniedRootCreate)}`
      );
      assert(calls.length >= 2, 'Admit hook did not fire as expected');
    },
  ],
  [
    'Sensitivity lattice join/dominates and Tarjan SCC taint propagation fail closed on cycles',
    () => {
      const lattice = defineSensitivityLattice({
        compartments: ['finance', 'hr'],
        levels: ['public', 'internal', 'confidential'] as const,
      });
      assert(
        lattice.dominates(
          { compartments: ['finance', 'hr'], level: 'confidential' },
          { compartments: ['finance'], level: 'internal' }
        ),
        'Higher clearance should dominate lower label'
      );
      assert(
        !lattice.dominates(
          { compartments: ['hr'], level: 'confidential' },
          { compartments: ['finance'], level: 'public' }
        ),
        'Missing compartment must fail dominance check'
      );
      const taint = propagateTaint({
        dependencies: (n) => (n === 'a' ? ['b'] : n === 'b' ? ['a'] : ['a']),
        lattice,
        nodes: ['a', 'b', 'c'],
        seedLabel: () => ({ level: 'public' }),
      });
      const cLabel = taint.labels.get('c');
      assert(
        taint.cycles.length === 1 &&
          cLabel !== undefined &&
          lattice.equals(cLabel, lattice.top),
        'Cycle must escalate fail-closed to lattice.top'
      );
    },
  ],
  [
    'Third-eye security regressions: cross-root moveNode, record where/fields hijack, inline/mark/$& masking, async admit, seenByActor bound, and core port/anchor/nodeKey invariants',
    async () => {
      // Cross-root moveNode exfiltration blocked for BOTH object and function roots
      for (const rootsPolicy of [
        { allow: (r: string) => r === 'public' },
        (r: string) => r === 'public',
      ]) {
        const rootLens = defineLens({ name: 'root-guard', roots: rootsPolicy });
        const ed = createEditor(createKit([ParagraphPlugin, rootLens.plugin]), {
          children: [p('main')],
          roots: { public: [p('pub')], secret: [p('TOP_SECRET')] },
        });
        const moved = ed.tx((tx) => tx.moveNode([0], [1], 'secret', 'public'));
        assert(moved === null, 'Cross-root moveNode exfiltrated secret root');
      }

      // Writable record lens enforces where on EXISTING record and fails closed on defaultAccess
      const writableRecLens = defineLens({
        name: 'alice-comments',
        records: {
          sets: [
            defineRecordLens('comments', {
              fields: ['owner', 'body'],
              where: (r) => (r as { owner?: string } | null)?.owner === 'alice',
            }),
          ],
        },
      });
      const recEd = createEditor(
        createKit([ParagraphPlugin, writableRecLens.plugin]),
        {
          children: [p('doc')],
          records: {
            comments: { bob: { body: 'private', owner: 'bob' } },
            secret: { s1: { x: 1 } },
          },
        }
      );
      assert(
        recEd.read.value().records?.secret === undefined,
        'Unlisted record collection leaked when defaultAccess omitted'
      );
      assert(
        recEd.tx((tx) =>
          tx.setRecord('comments', 'bob', { body: 'pwn', owner: 'alice' })
        ) === null,
        'Record where bypass allowed hijacking bob record'
      );
      assert(
        recEd.tx((tx) =>
          tx.setRecord('comments', 'alice-new', {
            body: 'ok',
            extra: 'blocked',
            owner: 'alice',
          })
        ) === null,
        'Record fields allowlist failed to block extra field on write'
      );

      // text.mask-only lens blocks writes; sensitivity lens resists $&, mark prop leak, and inline element split
      const maskOnly = defineLens({
        name: 'mask-only',
        text: { mask: () => [{ end: 3, replacement: 'X', start: 0 }] },
      });
      const maskEd = createEditor(
        createKit([ParagraphPlugin, maskOnly.plugin]),
        {
          children: [p('abc')],
        }
      );
      assert(
        maskEd.tx((tx) => tx.insertText([0, 0], 0, 'Z')) === null,
        'text.mask-only lens allowed direct write'
      );

      const sens = createSensitivityLens({
        name: 'sens-hardened',
        pattern: /SECRET-\d{2}/,
        replacement: '$&',
      });
      const sensProj = sens.projectValue({
        children: [
          {
            children: [
              { text: 'SEC', tip: 'SECRET-99' },
              {
                children: [{ text: 'RET-12' }],
                type: 'a',
                url: 'https://x.test',
              },
            ],
            type: 'paragraph',
          },
        ],
      });
      const firstLeaf = (
        sensProj.children[0] as { children: Array<Record<string, unknown>> }
      ).children[0];
      assert(
        textOf(sensProj) === '$&' && firstLeaf.tip === '$&',
        `Sensitivity lens leaked via $&, inline boundary, or mark prop: text="${textOf(sensProj)}", tip="${String(firstLeaf.tip)}"`
      );

      // SyncServerRoom: getSnapshot fail-closed, suggest write block, wrong-room edit block, entryMeta, admitAsync, bounded seenByActor
      const asyncRoom = new SyncServerRoom(
        { children: [p('secret')] },
        {
          admit: async (ctx) => {
            await Promise.resolve();
            return { allow: true, entryMeta: { auditedBy: ctx.principal } };
          },
          lens: (grant) =>
            grant?.access === 'edit'
              ? null
              : defineLens({
                  blocks: () => true,
                  name: 'scoped',
                }),
          maxLogSize: 2,
          room: 'room-A',
        }
      );
      assert(
        asyncRoom.getSnapshot().value.children.length === 0 &&
          asyncRoom.getSnapshot({
            grant: {
              access: 'read',
              actor: 'eve',
              expiresAt: 1,
              room: 'room-B',
            },
            now: 999,
          }).value.children.length === 0,
        'getSnapshot failed open on missing/expired/wrong-room grant'
      );
      const baseEnv = {
        actorId: 'alice',
        baseRevision: 0,
        clientSeq: 1,
        steps: [
          {
            insert: '!',
            kind: 'spliceText' as const,
            offset: 6,
            path: [0, 0],
            removed: '',
          },
        ],
        timestamp: 1,
        version: 4 as const,
      };
      assert(
        !asyncRoom.admit(baseEnv, {
          grant: { access: 'edit', actor: 'alice', room: 'room-B' },
        }).accepted,
        'Wrong-room edit grant was accepted'
      );
      assert(
        !asyncRoom.admit(baseEnv, {
          grant: { access: 'suggest', actor: 'alice', room: 'room-A' },
        }).accepted,
        'Suggest grant allowed direct spliceText'
      );
      assert(
        asyncRoom.admit(baseEnv, {
          grant: { access: 'edit', actor: 'alice', room: 'room-A' },
        }).reason === 'async-admit-requires-admitAsync',
        'Sync admit did not detect Promise-returning admit hook'
      );
      const asyncOk = await asyncRoom.admitAsync(baseEnv, {
        grant: { access: 'edit', actor: 'alice', room: 'room-A' },
      });
      assert(
        asyncOk.accepted && asyncOk.committed?.entryMeta?.auditedBy === 'alice',
        `admitAsync failed or dropped entryMeta: ${JSON.stringify(asyncOk)}`
      );

      // Core regressions: port overwrite forbidden, workCounter out-of-order dispose, preserveProjectedNodeKeys
      const tok = createPortToken<{ readonly ok: boolean }>('test.port');
      let overwriteBlocked = false;
      const p1 = definePlugin({
        capabilities: [
          {
            createSessionState: (host) => {
              host.registerPort(tok, { ok: true });
              try {
                host.registerPort(tok, { ok: false });
              } catch {
                overwriteBlocked = true;
              }
              return { state: {} };
            },
            hookMask: 0,
            id: Symbol('p1'),
            priority: 1,
          },
        ],
        key: 'port-test',
      });
      createEditor(createKit([ParagraphPlugin, p1]), { children: [p('hi')] });
      assert(overwriteBlocked, 'registerPort allowed silent overwrite');

      const seenHooks: string[] = [];
      const dA = setWorkCounterHook(() => seenHooks.push('A'));
      const dB = setWorkCounterHook(() => seenHooks.push('B'));
      const dC = setWorkCounterHook(() => seenHooks.push('C'));
      dB();
      dC();
      const workEd = createEditor(createKit([ParagraphPlugin]), {
        children: [p('work')],
      });
      workEd.tx((tx) => tx.insertText([0, 0], 4, '!'));
      dA();
      assert(
        seenHooks.every((h) => h === 'A'),
        `Out-of-order setWorkCounterHook disposal resurrected B: ${JSON.stringify(seenHooks)}`
      );

      const hideFirst = defineLens({
        blocks: (_) => true,
        name: 'hide-0',
        projectNodes: (nodes) => nodes.slice(1),
      });
      const nkEd = createEditor(
        createKit([ParagraphPlugin, hideFirst.plugin]),
        {
          children: [p('hidden'), p('visible')],
        }
      );
      const rawVal = nkEd.getSession().value();
      const projVal = nkEd.read.value();
      assert(
        nkEd.read.key(projVal.children[0]) !==
          nkEd.read.key(rawVal.children[0]),
        'preserveProjectedNodeKeys copied hidden block 0 NodeKey onto block 1'
      );

      // Checkpoint #2 regressions: multi-step index-shift bypass, text.mask + writable, joinNodes, setMeta delete, admitAsync race & suggest decide gate
      const shiftLens = defineLens({
        blocks: {
          canRemove: (b) => (b as { locked?: boolean }).locked !== true,
          writable: (b) => (b as { locked?: boolean }).locked !== true,
        },
        name: 'shift-guard',
        stateFields: { allow: ['publicTag'] },
      });
      const shiftEd = createEditor(
        createKit([ParagraphPlugin, shiftLens.plugin]),
        {
          children: [p('removable'), p('LOCKED', { locked: true })],
          meta: { legalHold: true, publicTag: 'v1' },
        }
      );
      assert(
        shiftEd.tx((tx) => {
          tx.removeNodes([], 0, 1);
          tx.insertText([0, 0], 0, 'HACKED_');
        }) === null,
        'Multi-step index-shift bypassed locked block write guard'
      );
      assert(
        shiftEd.tx((tx) => tx.setMeta({ publicTag: 'v2' })) === null,
        'setMeta wiped protected legalHold stateField'
      );

      const maskAndWrite = defineLens({
        blocks: { writable: () => true },
        name: 'mask-plus-writable',
        text: { mask: () => [{ end: 6, replacement: '[X]', start: 0 }] },
      });
      const mwEd = createEditor(
        createKit([ParagraphPlugin, maskAndWrite.plugin]),
        { children: [p('SECRET')] }
      );
      assert(
        mwEd.tx((tx) => tx.insertText([0, 0], 0, 'Z')) === null,
        'Explicit blocks.writable disabled text.mask write confinement'
      );

      // SyncServerRoom: lensResolver fails closed without grant, admitAsync serializes without erasing rev 1, suggest enforces decide
      const gatedRoom = new SyncServerRoom(
        { children: [p('Original')] },
        {
          admit: async () => {
            await Promise.resolve();
            return { allow: true };
          },
          lens: () => defineLens({ name: 'open' }),
          room: 'room-gated',
        }
      );
      const noGrantAdmit = await gatedRoom.admitAsync(
        {
          actorId: 'anon',
          baseRevision: 0,
          clientSeq: 1,
          steps: [
            {
              insert: ' PWN',
              kind: 'spliceText',
              offset: 8,
              path: [0, 0],
              removed: '',
            },
          ],
          timestamp: 1,
          version: 4,
        },
        {}
      );
      assert(
        !noGrantAdmit.accepted && noGrantAdmit.reason === 'grant-required',
        `admitAsync failed open without grant: ${JSON.stringify(noGrantAdmit)}`
      );

      const [r1, r2] = await Promise.all([
        gatedRoom.admitAsync(
          {
            actorId: 'alice',
            baseRevision: 0,
            clientSeq: 1,
            steps: [
              {
                insert: ' IMPORTANT',
                kind: 'spliceText',
                offset: 8,
                path: [0, 0],
                removed: '',
              },
            ],
            timestamp: 2,
            version: 4,
          },
          { grant: { access: 'edit', actor: 'alice', room: 'room-gated' } }
        ),
        gatedRoom.admitAsync(
          {
            actorId: 'bob',
            baseRevision: 0,
            clientSeq: 1,
            steps: [],
            timestamp: 3,
            version: 4,
          },
          { grant: { access: 'edit', actor: 'bob', room: 'room-gated' } }
        ),
      ]);
      assert(
        r1.accepted &&
          r2.accepted &&
          textOf(
            gatedRoom.getSnapshot({
              grant: { access: 'read', actor: 'alice', room: 'room-gated' },
            }).value
          ) === 'Original IMPORTANT',
        'Concurrent empty admitAsync erased revision 1!'
      );

      const suggestVerdictBlocked = await gatedRoom.admitAsync(
        {
          actorId: 'mallory',
          baseRevision: 2,
          clientSeq: 1,
          steps: [
            {
              collection: 'authored-verdicts',
              id: 'v1',
              kind: 'recordOp',
              next: { decision: 'accept' },
              prev: undefined,
            },
          ],
          timestamp: 4,
          version: 4,
        },
        {
          grant: {
            access: 'suggest',
            actor: 'mallory',
            decide: false,
            room: 'room-gated',
          },
        }
      );
      assert(
        !suggestVerdictBlocked.accepted,
        'Suggest grant with decide:false wrote authored-verdicts'
      );
    },
  ],
];
