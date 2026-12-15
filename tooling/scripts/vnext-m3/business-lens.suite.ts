import {
  createEditor,
  createKit,
  type Descendant,
  type DocumentValue,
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
    'Business structured EditorLens spec supports blocks.select, roots, text.mask across split leaves, and deny-all',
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
              { text: 'token=TOK' },
              { bold: true, text: 'EN-4242' },
              { text: ' ok' },
            ],
            type: 'paragraph',
          },
          p('restricted block', { classification: 'restricted' }),
        ],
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

      const businessLens: EditorLens = defineLens({
        blocks: {
          select: (blocks: readonly Descendant[]) => {
            const out: number[] = [];
            for (let i = 0; i < blocks.length; i += 1) {
              if (
                (blocks[i] as { classification?: string }).classification !==
                'restricted'
              ) {
                out.push(i);
              }
            }
            return out;
          },
        },
        name: 'business-redacted',
        roots: {
          allow: (root) => root === 'main' || root === 'publicRoot',
          allowCreate: false,
          allowDelete: false,
        },
        scopeTags: ['tenant:acme'],
        text: {
          mask: (text) => {
            const hits: Array<{
              end: number;
              replacement: string;
              start: number;
            }> = [];
            const re = /TOKEN-\d{4}/g;
            let match: RegExpExecArray | null;
            while ((match = re.exec(text)) !== null) {
              hits.push({
                end: match.index + match[0].length,
                replacement: '[MASK]',
                start: match.index,
              });
            }
            return hits;
          },
        },
      });

      const proj = businessLens.projectValue(base);
      assert(
        proj.children.length === 1,
        'blocks.select leaked restricted block'
      );
      assert(
        textOf(proj) === 'token=[MASK] ok',
        `text.mask failed across split leaves: "${textOf(proj)}"`
      );
      assert(
        proj.roots?.publicRoot?.length === 1 &&
          proj.roots?.footer === undefined,
        `Root allowlist leaked footer: ${JSON.stringify(proj.roots)}`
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
    'SyncServerRoom enforces SyncGrant, SyncAdmitContext hooks, expiry, and scoped SyncLensContext snapshots',
    () => {
      const calls: SyncAdmitContext[] = [];
      const room = new SyncServerRoom(
        {
          children: [p('public'), p('secret', { restricted: true })],
        },
        {
          admit: (ctx): SyncAdmitDecision => {
            calls.push(ctx);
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
              : null,
          room: 'tenant:t1:doc:d1',
        }
      );

      const viewerGrant: SyncGrant = { access: 'read', actor: 'viewer' };
      const editorGrant: SyncGrant = { access: 'edit', actor: 'editor' };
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

      const baseEnv = {
        actorId: 'viewer',
        baseRevision: 0,
        clientSeq: 1,
        steps: [
          {
            insert: 'X',
            kind: 'spliceText' as const,
            offset: 0,
            path: [0, 0],
            removed: '',
          },
        ],
        timestamp: 1,
        version: 4 as const,
      };

      const deniedRead = room.admit(baseEnv, { grant: viewerGrant });
      assert(
        !deniedRead.accepted &&
          deniedRead.reason === 'read-only-grant' &&
          deniedRead.code === 'E_RO',
        `Read grant not rejected cleanly: ${JSON.stringify(deniedRead)}`
      );

      const deniedExpired = room.admit(
        { ...baseEnv, actorId: 'expired' },
        { grant: expiredGrant, now: 200 }
      );
      assert(
        !deniedExpired.accepted && deniedExpired.reason === 'grant-expired',
        `Expired grant not rejected: ${JSON.stringify(deniedExpired)}`
      );

      const deniedPolicy = room.admit(
        {
          ...baseEnv,
          actorId: 'editor',
          steps: [
            {
              insert: 'FORBIDDEN',
              kind: 'spliceText' as const,
              offset: 0,
              path: [0, 0],
              removed: '',
            },
          ],
        },
        { grant: editorGrant }
      );
      assert(
        !deniedPolicy.accepted && deniedPolicy.retryAfterMs === 500,
        `Policy hook rejection metadata lost: ${JSON.stringify(deniedPolicy)}`
      );

      const ok = room.admit(
        { ...baseEnv, actorId: 'editor' },
        { grant: editorGrant }
      );
      assert(
        ok.accepted && ok.revision === 1 && calls.length === 3,
        `Edit grant admission failed: ${JSON.stringify(ok)}`
      );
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
];
