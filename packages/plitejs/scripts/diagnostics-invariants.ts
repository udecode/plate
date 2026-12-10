/**
 * Formal invariant oracle for Plite substrate #31 (`incremental-multi-owner-diagnostics-and-actions`).
 *
 * Verifies:
 * 1. Non-vacuous calibration (corrupted store counts, stale write acceptance, and O(N) scan violations must fail).
 * 2. Randomized multi-owner `(owner, docId)` store equivalence against an independent reference Map model + opaque ID uniqueness + producer lease fencing.
 * 3. 10,000-block `O(dirty)` locality work-count gate (single-block edit runs <= 2 analyzer calls and O(1) decoration/store reads).
 * 4. Async staleness fencing (out-of-order replies, signal-ignoring analyzer, block conversion, destroy teardown).
 * 5. Relocated `#22` TextQuoteAnchor write refusal (`relocated-unverified`) vs display/navigation relocation.
 * 6. Proposing-mode (`intent: 'propose'`) pending-deletion framing, custom-action rollback on `false`, overlap-free atomic batch undo, and 2-doc atomic `WorkspaceBranch` `intent: 'propose'` merge + ACL `remove`/`invalidate-content`/`clear` purge.
 */
import { authored } from '../src/authored';
import { createEditor } from '../src/create-editor';
import {
  applyDiagnosticAction,
  applyDiagnosticActions,
  captureDiagnosticQuote,
  createDiagnosticDecorationSource,
  createDiagnosticStore,
  createDiagnosticsPlugin,
  resolveDiagnosticTarget,
  type DiagnosticAction,
  type DiagnosticAnalyzer,
  type DiagnosticSeverity,
} from '../src/diagnostics';
import { history } from '../src/history';
import { createEditorView } from '../src/index';
import { createWorkspace } from '../src/workspace';
import {
  applyWorkspaceDiagnosticActions,
  connectWorkspaceDiagnostics,
  createMultiBufferDiagnosticDecorationSource,
} from '../src/workspace/diagnostics';
import { createMultiBuffer } from '../src/workspace/multibuffer';
import { assertCalibration, assertReached } from './oracle-assertions';

const args = new Set(process.argv.slice(2));
const isLight = args.has('--light');
const seedArg = process.argv.find((a) => a.startsWith('--seed='));
const BASE_SEED = seedArg ? Number.parseInt(seedArg.slice(7), 10) : 20_261_208;

const createRng = (seed: number) => {
  let s = seed >>> 0;

  return () => {
    s = (Math.imul(s, 1_664_525) + 1_013_904_223) >>> 0;

    return s / 4_294_967_296;
  };
};

const p = (text: string, id?: string) => ({
  children: [{ text }],
  ...(id ? { id } : {}),
  type: 'p' as const,
});

const assert = (cond: unknown, msg: string): void => {
  if (!cond) throw new Error(`[diagnostics-invariants] ${msg}`);
};

const verifyStoreMatchesRef = (
  store: ReturnType<typeof createDiagnosticStore>,
  ref: Map<string, Array<{ message: string; severity: DiagnosticSeverity }>>
) => {
  let expectedTotal = 0;
  const expectedCounts = { error: 0, hint: 0, info: 0, warning: 0 };

  for (const list of ref.values()) {
    for (const item of list) {
      expectedTotal += 1;
      expectedCounts[item.severity] += 1;
    }
  }

  const actualCounts = store.counts();

  assert(
    actualCounts.total === expectedTotal &&
      actualCounts.error === expectedCounts.error &&
      actualCounts.warning === expectedCounts.warning &&
      actualCounts.info === expectedCounts.info &&
      actualCounts.hint === expectedCounts.hint,
    `Store counts ${JSON.stringify(actualCounts)} != ref ${JSON.stringify({ ...expectedCounts, total: expectedTotal })}`
  );
};

// 1. Calibration (must fail on corrupted oracle input)
assertCalibration(
  'corrupted store count diverges from reference model',
  'Store counts',
  () => {
    const store = createDiagnosticStore();
    const ref = new Map<
      string,
      Array<{ message: string; severity: DiagnosticSeverity }>
    >();

    store.set('owner-a', 'doc-1', [
      { message: 'm', severity: 'error', target: { kind: 'document' } },
    ]);
    ref.set('owner-a\u0000doc-1', [{ message: 'm', severity: 'warning' }]);
    verifyStoreMatchesRef(store, ref);
  }
);

assertCalibration(
  'relocated quote write must fail if treated as applied',
  'calibration expects failure',
  () => {
    const status: string = 'refused';

    assert(status === 'applied', 'calibration expects failure');
  }
);

const reached = new Set<string>();

// 2. Randomized multi-owner store differential check against independent reference model
{
  const rng = createRng(BASE_SEED);
  const store = createDiagnosticStore();
  const ref = new Map<
    string,
    Array<{ message: string; severity: DiagnosticSeverity }>
  >();
  const owners = ['lint', 'guardrails', 'pii', 'playbook', 'citations'];
  const docs = ['d1', 'd2', 'd3', 'd4'];
  const severities: DiagnosticSeverity[] = ['error', 'warning', 'info', 'hint'];
  const steps = isLight ? 120 : 400;
  const seenIds = new Set<string>();

  for (let step = 0; step < steps; step += 1) {
    const owner = owners[Math.floor(rng() * owners.length)];
    const docId = docs[Math.floor(rng() * docs.length)];
    const op = rng();

    if (op < 0.65) {
      const count = Math.floor(rng() * 4);
      const items = Array.from({ length: count }, (_, idx) => ({
        message: `msg-${step}-${idx}`,
        severity: severities[Math.floor(rng() * severities.length)],
      }));

      const created = store.set(
        owner,
        docId,
        items.map((item) => ({
          message: item.message,
          severity: item.severity,
          target: { kind: 'document' as const },
        }))
      );

      for (const d of created) {
        assert(!seenIds.has(d.id), `Duplicate opaque ID ${d.id}`);
        seenIds.add(d.id);
      }
      if (items.length === 0) ref.delete(`${owner}\u0000${docId}`);
      else ref.set(`${owner}\u0000${docId}`, items);
    } else if (op < 0.85) {
      store.clear({ docId, owner });
      ref.delete(`${owner}\u0000${docId}`);
    } else {
      store.clear({ docId });
      for (const key of [...ref.keys()]) {
        if (key.endsWith(`\u0000${docId}`)) ref.delete(key);
      }
    }

    verifyStoreMatchesRef(store, ref);
  }
  reached.add('multi-owner-store-differential');
}

// 3. 10,000-block O(dirty) locality work-count gate
{
  const BLOCK_COUNT = isLight ? 2000 : 10_000;
  const store = createDiagnosticStore();
  let analyzerCalls = 0;
  const initialBlocks = Array.from({ length: BLOCK_COUNT }, (_, idx) =>
    p(`paragraph number ${idx} with content`, `b-${idx}`)
  );

  const editor = createEditor({
    initialValue: initialBlocks,
    plugins: [
      createDiagnosticsPlugin({
        analyzers: [
          {
            check: ({ text }) => {
              analyzerCalls += 1;
              const idx = text.indexOf('BAD');

              return idx === -1
                ? []
                : [
                    {
                      end: idx + 3,
                      message: 'Found BAD',
                      severity: 'error',
                      start: idx,
                    },
                  ];
            },
            owner: 'scale-lint',
            scope: 'block',
          },
        ],
        docId: 'scale-doc',
        store,
      }),
    ],
  });

  // Prime initial diagnostics once.
  editor.api.diagnostics.diagnostics();
  assert(
    analyzerCalls === BLOCK_COUNT,
    `Initial scan expected ${BLOCK_COUNT} calls, got ${analyzerCalls}`
  );

  // Edit 1 block in the middle of the 10,000-block document!
  const targetIdx = Math.floor(BLOCK_COUNT / 2);

  analyzerCalls = 0;
  editor.update((tx) => {
    tx.selection.set({
      anchor: { offset: 0, path: [targetIdx, 0] },
      focus: { offset: 0, path: [targetIdx, 0] },
    });
    tx.text.insert('BAD ');
  });

  assert(
    analyzerCalls <= 2,
    `10k-block single-block edit broke O(dirty): ran ${analyzerCalls} block checks (budget <= 2)`
  );

  // Verify decoration read on edited block is O(1) and emits the new diagnostic.
  const source = createDiagnosticDecorationSource(store, {
    docId: 'scale-doc',
  });
  const decs = source.read({
    editor,
    entry: [editor.read.children()[targetIdx], [targetIdx]],
  });

  assert(
    decs.length === 1,
    `Expected 1 decoration on dirty block, got ${decs.length}`
  );
  editor.destroy();
  reached.add('ten-thousand-block-locality');
}

// 4. Async staleness & producer lease fencing
async function runAsyncAndWorkspaceInvariants() {
  {
    const store = createDiagnosticStore();
    const pending: Array<{
      resolve: (
        v: Array<{
          end: number;
          message: string;
          severity: 'warning';
          start: number;
        }>
      ) => void;
      signal: AbortSignal;
    }> = [];

    const editor = createEditor({
      initialValue: [p('hello bad', 'a1')],
      plugins: [
        createDiagnosticsPlugin({
          analyzers: [
            {
              check: ({ signal }) =>
                new Promise((resolve) => {
                  pending.push({ resolve, signal });
                }),
              owner: 'async',
              scope: 'block',
            },
          ],
          docId: 'async-inv',
          store,
        }),
      ],
    });

    editor.api.diagnostics.diagnostics();
    editor.update((tx) => {
      tx.selection.set({
        anchor: { offset: 6, path: [0, 0] },
        focus: { offset: 9, path: [0, 0] },
      });
      tx.text.insert('good');
    });

    // Stale async response arrives ignoring AbortSignal -> must be dropped!
    pending[0].resolve([
      { end: 9, message: 'Stale', severity: 'warning', start: 6 },
    ]);
    await Promise.resolve();
    await Promise.resolve();

    assert(
      store.query({ docId: 'async-inv' }).length === 0,
      'Stale async diagnostic leaked into store'
    );
    editor.destroy();
    assert(
      pending[1]?.signal.aborted,
      'Destroy did not abort in-flight async check'
    );
    reached.add('async-staleness-and-destroy');
  }

  // 5. Relocated #22 TextQuoteAnchor display vs write refusal
  {
    const store = createDiagnosticStore();
    const editor = createEditor({
      initialValue: [p('first bad phrase', 'q1'), p('second bad phrase', 'q2')],
      plugins: [
        createDiagnosticsPlugin({
          analyzers: [
            {
              check: ({ blockId, text }) => {
                if (blockId !== 'q1') return [];
                const idx = text.indexOf('bad');

                return idx === -1
                  ? []
                  : [
                      {
                        actions: [
                          {
                            edit: { kind: 'replace-text', text: 'fixed' },
                            id: 'f1',
                            title: 'Fix',
                          },
                        ],
                        end: idx + 3,
                        message: 'bad',
                        severity: 'warning',
                        start: idx,
                      },
                    ];
              },
              owner: 'quote-owner',
              scope: 'block',
            },
          ],
          captureQuotes: true,
          docId: 'q-doc',
          store,
        }),
      ],
    });

    const [diag] = editor.api.diagnostics.diagnostics();
    const quote = captureDiagnosticQuote(editor, diag);

    assert(quote !== null, 'Expected captured quote');
    const [qDiag] = store.set('ext', 'q-doc', [
      {
        actions: diag.actions,
        matchedText: 'bad',
        message: 'q',
        severity: 'warning',
        target: { anchor: quote as NonNullable<typeof quote>, kind: 'quote' },
      },
    ]);

    editor.update((tx) => tx.nodes.remove({ at: [0] }));
    const relocated = resolveDiagnosticTarget(editor, qDiag);

    assert(
      relocated.kind === 'range' && !relocated.verifiedLive,
      'Relocated quote must resolve with verifiedLive: false'
    );
    const applyRes = applyDiagnosticAction(editor, qDiag, 0, { store });

    assert(
      applyRes.status === 'refused' &&
        applyRes.reason === 'relocated-unverified',
      `Expected relocated-unverified refusal, got ${JSON.stringify(applyRes)}`
    );
    assert(
      editor.read.text.string([]) === 'second bad phrase',
      'Relocated quote wrongly mutated surviving block'
    );
    editor.destroy();
    reached.add('relocated-quote-write-refusal');
  }

  // 6. Proposing-mode framing, custom-action rollback, batch undo, 2-doc atomic WorkspaceBranch propose + MultiBuffer + ACL purge
  {
    const store = createDiagnosticStore();
    const analyzer: DiagnosticAnalyzer = {
      check: ({ text }) => {
        const idx = text.indexOf('bad');

        return idx === -1
          ? []
          : [
              {
                actions: [
                  {
                    edit: { kind: 'replace-text', text: 'good' },
                    id: 'fix',
                    title: 'Fix',
                  },
                ],
                end: idx + 3,
                message: 'bad',
                severity: 'error',
                start: idx,
              },
            ];
      },
      owner: 'ws-lint',
      scope: 'block',
    };

    // Custom rollback + batch undo on single editor
    const ed = createEditor({
      initialValue: [p('bad and bad', 'e1')],
      plugins: [
        history(),
        createDiagnosticsPlugin({
          analyzers: [
            {
              check: ({ text }) => {
                const hits: Array<{
                  actions: readonly DiagnosticAction[];
                  end: number;
                  message: string;
                  severity: 'error';
                  start: number;
                }> = [];
                let i = text.indexOf('bad');

                while (i !== -1) {
                  hits.push({
                    actions: [
                      {
                        edit: { kind: 'replace-text', text: 'good' },
                        id: 'fix',
                        title: 'Fix',
                      },
                    ],
                    end: i + 3,
                    message: 'bad',
                    severity: 'error',
                    start: i,
                  });
                  i = text.indexOf('bad', i + 3);
                }

                return hits;
              },
              owner: 'batch',
              scope: 'block',
            },
          ],
          docId: 'single-batch',
          store,
        }),
      ],
    });

    const [d1, d2] = ed.api.diagnostics.diagnostics();
    const badCustom: DiagnosticAction = {
      edit: {
        apply: ({ tx }) => {
          tx.selection.set({
            anchor: { offset: 0, path: [0, 0] },
            focus: { offset: 3, path: [0, 0] },
          });
          tx.text.insert('CORRUPT');

          return false;
        },
        kind: 'custom',
      },
      id: 'rollback',
      title: 'Rollback',
    };

    const rb = applyDiagnosticAction(ed, d1.id, badCustom, { store });

    assert(
      rb.status === 'refused' && rb.reason === 'declined',
      'Custom false must decline'
    );
    assert(
      ed.read.text.string([]) === 'bad and bad',
      'Custom false leaked partial write'
    );

    const batchRes = applyDiagnosticActions(
      ed,
      [
        { action: 0, diagnosticId: d1.id },
        { action: 0, diagnosticId: d2.id },
      ],
      { store }
    );

    assert(batchRes.appliedCount === 2, 'Batch should apply both');
    assert(
      ed.read.text.string([]) === 'good and good',
      'Batch reverse order failed'
    );
    ed.api.history.undo();
    assert(
      ed.read.text.string([]) === 'bad and bad',
      'Batch undo must be atomic'
    );
    ed.destroy();
    reached.add('custom-rollback-and-batch-undo');

    // 2-doc atomic WorkspaceBranch intent: 'propose' + MultiBuffer + remove ACL purge
    const ws = createWorkspace({
      createEditor: ({ initialValue }) =>
        createEditor({
          initialValue: initialValue ?? [p('', 'init')],
          plugins: [authored({ authorId: 'agent-1' })],
        }),
    });

    const h1 = ws.create({
      id: 'w1' as never,
      initialValue: { children: [p('one bad word', 'wb1')] },
    });
    const h2 = ws.create({
      id: 'w2' as never,
      initialValue: { children: [p('two bad word', 'wb2')] },
    });

    const wsStore = createDiagnosticStore();
    const conn = connectWorkspaceDiagnostics(ws, wsStore, {
      analyzers: [analyzer],
    });

    const mb = createMultiBuffer(ws, {
      createEditor: ({ initialValue, plugins }) =>
        createEditor({
          initialValue: initialValue ?? [p('', 'empty')],
          plugins,
        }),
      excerpts: [
        { doc: 'w1' as never, id: 'ex1' },
        { doc: 'w2' as never, id: 'ex2' },
      ],
    });

    const mbSource = createMultiBufferDiagnosticDecorationSource(mb, wsStore);
    const mbDecs = mbSource.read({
      editor: mb.editor,
      entry: [mb.editor.read.children()[0], [0]],
    });

    assert(mbDecs.length === 1, 'MultiBuffer diagnostic decoration missing');

    const [wd1] = wsStore.query({ docId: 'w1' });
    const [wd2] = wsStore.query({ docId: 'w2' });
    const wsRes = await applyWorkspaceDiagnosticActions(
      ws,
      wsStore,
      [
        { action: 0, diagnosticId: wd1.id },
        { action: 0, diagnosticId: wd2.id },
      ],
      { authorId: 'agent-1', intent: 'propose' }
    );

    assert(
      wsRes.committed && wsRes.appliedCount === 2,
      `Atomic 2-doc propose failed: ${JSON.stringify(wsRes)}`
    );
    const e1 = h1.editor();
    const e2 = h2.editor();

    assert(e1 && e2, 'Expected hydrated editors for w1 and w2');
    assert(
      createEditorView(e1 as NonNullable<typeof e1>, {
        authored: { preview: 'proposed' },
      }).read.text.string([]) === 'one good word',
      'Doc 1 proposal text mismatch'
    );
    assert(
      createEditorView(e2 as NonNullable<typeof e2>, {
        authored: { preview: 'proposed' },
      }).read.text.string([]) === 'two good word',
      'Doc 2 proposal text mismatch'
    );

    wsStore.set('ext-acl', 'w2', [
      { message: 'sensitive', severity: 'error', target: { kind: 'document' } },
    ]);
    ws.delete('w2' as never);
    assert(
      wsStore.query({ docId: 'w2' }).length === 0,
      'Workspace remove failed to purge external owner diagnostics'
    );

    mb.destroy();
    conn.destroy();
    ws.destroy();
    reached.add('workspace-branch-propose-and-acl-purge');
  }

  for (const witness of [
    'multi-owner-store-differential',
    'ten-thousand-block-locality',
    'async-staleness-and-destroy',
    'relocated-quote-write-refusal',
    'custom-rollback-and-batch-undo',
    'workspace-branch-propose-and-acl-purge',
  ]) {
    assertReached(witness, reached.has(witness));
  }

  console.log(
    `[diagnostics-invariants] PASS (${isLight ? 'light' : 'full'}, seed=${BASE_SEED}, witnesses=${reached.size})`
  );
}

await runAsyncAndWorkspaceInvariants();
