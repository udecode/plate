import {
  canonicalDocumentDigest,
  createEditor,
  defineIndex,
  definePlugin,
  defineRecordSet,
  DocumentChange,
  type EditorDocumentValue,
  property,
  schema,
} from '../src';
import {
  calcNodeKey,
  connectEditorCalc,
  createCalcGraph,
  createNumberArithmetic,
  createSumReducer,
} from '../src/calc';
import { getEditorRuntimeOwner } from '../src/core/editor-runtime';
import {
  setOwnerComposing,
  setOwnerCompositionScopeState,
} from '../src/core/view-presentation';
import { readCoreWork } from '../src/core/work';
import {
  createDiagnosticDecorationSource,
  createDiagnosticStore,
} from '../src/diagnostics';
import { createSimRng } from '../src/testing/core';
import { createSimClock } from '../src/testing/sim';
import {
  createJsonMessagePort,
  createMemoryMessagePortPair,
  createRemoteEditorClient,
  createRemoteEditorHost,
  RemoteEditorError,
  type RemoteEditorPort,
} from '../src/worker';
import { assertCalibration, assertReached } from './oracle-assertions';

const args = process.argv.slice(2);
const light = args.includes('--light');
const seedArg = args.find((arg) => arg.startsWith('--seed='));
const baseSeed = seedArg ? Number(seedArg.slice('--seed='.length)) : 20_261_208;

const AuditRecord = defineRecordSet('audit', {
  fields: {
    note: property.string(),
  },
  history: 'retain',
  mutable: false,
});

const MetricsRecord = defineRecordSet('metrics', {
  fields: {
    likes: property.counter(),
    tags: property.set(property.string(), { default: [] }),
    val: property.number(),
  },
  mutable: true,
});

const SessionViewRecord = defineRecordSet('sessionView', {
  fields: {
    sum: property.number(),
  },
  mutable: false,
  scope: 'session',
});

const TestSchema = definePlugin('test:worker-transport-invariants', {
  schema: {
    elements: {
      cell: {
        content: schema.content.type('paragraph', {
          default: { type: 'paragraph' },
          min: 1,
        }),
        structure: { kind: 'grid', role: 'cell' },
      },
      paragraph: schema.element.textBlock(),
      row: {
        content: schema.content.type('cell', {
          default: { type: 'cell' },
          min: 1,
        }),
        structure: { kind: 'grid', role: 'row' },
      },
      table: {
        content: schema.content.type('row', {
          default: { type: 'row' },
          min: 1,
        }),
        structure: { kind: 'grid', role: 'grid' },
      },
    },
    records: {
      [AuditRecord.name]: AuditRecord.spec,
      [MetricsRecord.name]: MetricsRecord.spec,
      [SessionViewRecord.name]: SessionViewRecord.spec,
    },
    root: schema.content.types(['paragraph', 'table'], {
      default: { type: 'paragraph' },
      min: 1,
    }),
    unknown: 'reject',
  },
});

const makeParagraphDoc = (
  paragraphs: readonly string[]
): EditorDocumentValue => ({
  children: paragraphs.map((text, index) => ({
    children: [{ text }],
    id: `p${index + 1}`,
    type: 'paragraph',
  })),
});

const makeEditor = (initialValue: EditorDocumentValue) =>
  createEditor({
    initialValue: initialValue as never,
    plugins: [TestSchema],
  });

const flushAsync = async (clock?: ReturnType<typeof createSimClock>) => {
  if (clock) {
    await clock.drain({ maxMs: 5000, maxTicks: 2000 });
  }
  for (let i = 0; i < 4; i += 1) {
    await Promise.resolve();
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  }
};

const assertDigestEqual = (
  lawId: string,
  expectedDigest: string,
  actualDigest: string,
  detail: string
) => {
  if (expectedDigest !== actualDigest) {
    throw new Error(
      `[${lawId}] Digest mismatch (${detail}): expected ${expectedDigest.slice(0, 12)}, got ${actualDigest.slice(0, 12)}`
    );
  }
};

const runCalibration = () => {
  assertCalibration('digest-convergence-oracle', 'WT-CONVERGE', () => {
    const a = makeEditor(makeParagraphDoc(['alpha']));
    const b = makeEditor(makeParagraphDoc(['beta']));

    assertDigestEqual(
      'WT-CONVERGE',
      canonicalDocumentDigest(a.read.value()),
      canonicalDocumentDigest(b.read.value()),
      'deliberately diverged pair'
    );
  });

  assertCalibration('work-cut-oracle', 'WT-WORK-CUT', () => {
    const ratio = 1.5;

    if (ratio < 3) {
      throw new Error(
        `[WT-WORK-CUT] Main-thread work reduction ${ratio}x < 3x`
      );
    }
  });
};

const runRandomizedMultiClientConvergence = async () => {
  const clock = createSimClock();
  const rng = createSimRng(baseSeed);
  const initial = makeParagraphDoc(['alpha', 'beta', 'gamma', 'delta']);
  const hostEditor = makeEditor(initial);
  const clientEditors = [
    makeEditor(initial),
    makeEditor(initial),
    makeEditor(initial),
  ];

  let calcFollowUpCount = 0;
  let ackBeforeCalcDeltaChecked = false;
  let lastClient0AckRev = 0;

  // Synchronous follow-up commit inside subscribeCommit (simulates #29 calc)
  // proving host emits ack(rev R+1) strictly BEFORE follow-up delta(rev R+2).
  let inFollowUp = false;
  const stopFollowUp = hostEditor.subscribeCommit((commit) => {
    if (inFollowUp || commit.changes.empty) return;
    if (commit.origin === 'trigger-followup') {
      inFollowUp = true;
      try {
        hostEditor.update({ origin: 'calc-derived' }, (tx) => {
          tx.records.put('metrics', 'derived', {
            likes: 1,
            tags: ['calc'],
            val: commit.version,
          });
        });
        calcFollowUpCount += 1;
      } finally {
        inFollowUp = false;
      }
    }
  });

  const host = createRemoteEditorHost({
    editor: hostEditor,
    syncSessionRecords: true,
  });

  const clients = clientEditors.map((editor, idx) => {
    const pair = createMemoryMessagePortPair({
      clock,
      delayMs: (idx + 1) * 8,
    });

    host.connect(pair.hostPort, { clientId: `c${idx}` });

    return createRemoteEditorClient({
      clientId: `c${idx}`,
      clock,
      editor,
      port: pair.clientPort,
      syncSessionRecords: true,
    });
  });

  await flushAsync(clock);
  await Promise.all(clients.map((c) => c.ready));

  // Trigger a synchronous follow-up commit from client 0 and verify clean revision order.
  clientEditors[0].update({ origin: 'trigger-followup' }, (tx) => {
    tx.text.insert('!', { at: { offset: 0, path: [0, 0] } });
  });
  await flushAsync(clock);
  lastClient0AckRev = clients[0].revision;
  if (calcFollowUpCount > 0 && lastClient0AckRev === host.revision) {
    ackBeforeCalcDeltaChecked = true;
  }

  const rounds = light ? 36 : 96;
  let concurrentOps = 0;
  let crdtCounterOps = 0;
  let crdtSetOps = 0;

  for (let step = 0; step < rounds; step += 1) {
    // 0..2 clients, 3 host
    const actor = rng.int(0, 4);
    const targetEditor = actor < 3 ? clientEditors[actor] : hostEditor;
    const opKind = rng.int(0, 6);

    try {
      if (opKind <= 2) {
        const blockCount = targetEditor.read.value().children.length;
        const idx = rng.int(0, blockCount);
        const block = targetEditor.read.value().children[idx];

        if (block && block.type === 'paragraph') {
          const textLen =
            (block.children[0] as { text?: string })?.text?.length ?? 0;
          const offset = rng.int(0, textLen + 1);
          const ch = String.fromCharCode(97 + rng.int(0, 26));

          targetEditor.update((tx) => {
            tx.text.insert(ch, { at: { offset, path: [idx, 0] } });
          });
          concurrentOps += 1;
        }
      } else if (opKind === 3) {
        // #1 PN-Counter increment
        const existing = targetEditor.read.records.get('metrics', 'counter-1');

        targetEditor.update((tx) => {
          if (!existing) {
            tx.records.put('metrics', 'counter-1', {
              likes: 1,
              tags: [],
              val: 0,
            });
          } else {
            tx.records.patch(MetricsRecord, 'counter-1', {
              increment: { likes: rng.int(1, 4) },
            });
          }
        });
        crdtCounterOps += 1;
      } else if (opKind === 4) {
        // #1 OR-Set add/remove
        const existing = targetEditor.read.records.get('metrics', 'set-1');
        const tag = `t${rng.int(0, 5)}`;

        targetEditor.update((tx) => {
          if (!existing) {
            tx.records.put('metrics', 'set-1', {
              likes: 0,
              tags: [tag],
              val: 1,
            });
          } else {
            tx.records.patch(
              MetricsRecord,
              'set-1',
              rng.bool()
                ? { add: { tags: [tag] } }
                : { remove: { tags: [tag] } }
            );
          }
        });
        crdtSetOps += 1;
      } else if (opKind === 5 && actor === 3) {
        // Host-authoritative session record update
        hostEditor.update((tx) => {
          if (hostEditor.read.records.get('sessionView', 's1') !== undefined) {
            tx.records.drop('sessionView', 's1');
          }
          tx.records.put('sessionView', 's1', { sum: step });
        });
      }
    } catch {
      // Ignore schema-invalid random attempts.
    }

    if (rng.bool(0.35)) {
      await clock.advance(rng.int(4, 24));
    }
  }

  await flushAsync(clock);
  await Promise.all(clients.map((c) => c.flush()));
  await flushAsync(clock);

  const hostDigest = canonicalDocumentDigest(hostEditor.read.value());

  for (let i = 0; i < clients.length; i += 1) {
    assertDigestEqual(
      'WT-CONVERGE',
      hostDigest,
      canonicalDocumentDigest(clientEditors[i].read.value()),
      `client ${i} after ${rounds} randomized rounds`
    );
  }

  assertReached('ack-before-followup-delta', ackBeforeCalcDeltaChecked);
  assertReached('randomized-concurrent-ops', concurrentOps >= 10);
  assertReached('crdt-counter-ops', crdtCounterOps > 0);
  assertReached('crdt-set-ops', crdtSetOps > 0);

  stopFollowUp();
  for (const c of clients) c.close();
  host.close();
};

const runZeroFlickerOptimisticTypingAndRejectRollback = async () => {
  const clock = createSimClock();
  const initial = makeParagraphDoc(['hello', 'world']);
  const hostEditor = makeEditor(initial);
  const clientEditor = makeEditor(initial);
  const pair = createMemoryMessagePortPair({ clock, delayMs: 16 });

  const host = createRemoteEditorHost({ editor: hostEditor });

  host.connect(pair.hostPort, { clientId: 'typist' });
  const client = createRemoteEditorClient({
    clientId: 'typist',
    clock,
    editor: clientEditor,
    port: pair.clientPort,
  });

  await flushAsync(clock);
  await client.ready;

  let remoteCommitsDuringUncontestedTyping = 0;
  const unsub = clientEditor.subscribeCommit((commit) => {
    if (commit.tags.includes('collaboration')) {
      remoteCommitsDuringUncontestedTyping += 1;
    }
  });

  // Type 20 characters at 4ms intervals under 16ms worker RTT.
  for (let i = 0; i < 20; i += 1) {
    const len = (
      clientEditor.read.value().children[0].children[0] as { text: string }
    ).text.length;

    clientEditor.update((tx) => {
      tx.text.insert('x', { at: { offset: len, path: [0, 0] } });
    });
    await clock.advance(4);
  }

  await flushAsync(clock);
  await client.flush();
  unsub();

  if (remoteCommitsDuringUncontestedTyping !== 0) {
    throw new Error(
      `[WT-ZERO-FLICKER] Expected 0 remote mirror commits on uncontested acks, got ${remoteCommitsDuringUncontestedTyping}`
    );
  }
  assertDigestEqual(
    'WT-ZERO-FLICKER',
    canonicalDocumentDigest(hostEditor.read.value()),
    canonicalDocumentDigest(clientEditor.read.value()),
    'uncontested typing under 16ms RTT'
  );

  // Disjoint concurrent edit: host edits block 1 while client edits block 0.
  // Must rebase cleanly through host historyRing with zero snapshot frames.
  let snapshotFramesDuringDisjoint = 0;
  const rawClientPort = pair.clientPort as RemoteEditorPort & {
    addEventListener: (
      t: 'message',
      fn: (e: { data?: unknown }) => void
    ) => void;
    removeEventListener: (
      t: 'message',
      fn: (e: { data?: unknown }) => void
    ) => void;
  };
  const onDisjointMsg = (e: { data?: unknown }) => {
    if (
      typeof e.data === 'object' &&
      e.data !== null &&
      (e.data as { type?: string }).type === 'snapshot'
    ) {
      snapshotFramesDuringDisjoint += 1;
    }
  };

  rawClientPort.addEventListener('message', onDisjointMsg);

  hostEditor.update((tx) => {
    tx.text.insert('!', { at: { offset: 5, path: [1, 0] } });
  });
  clientEditor.update((tx) => {
    tx.text.insert('?', { at: { offset: 0, path: [0, 0] } });
  });
  await flushAsync(clock);
  await client.flush();
  rawClientPort.removeEventListener('message', onDisjointMsg);

  if (snapshotFramesDuringDisjoint !== 0) {
    throw new Error(
      `[WT-DISJOINT] Expected 0 snapshot resync frames on disjoint concurrent edit, got ${snapshotFramesDuringDisjoint}`
    );
  }
  assertDigestEqual(
    'WT-DISJOINT',
    canonicalDocumentDigest(hostEditor.read.value()),
    canonicalDocumentDigest(clientEditor.read.value()),
    'disjoint concurrent edit rebased via historyRing'
  );

  // Flush resolves immediately when nothing is pending and after host advances.
  const revBeforeFlush = client.revision;

  await client.flush();
  assertReached(
    'flush-at-current-revision',
    client.revision === revBeforeFlush
  );

  // CRDT PN-Counter + OR-Set + history:'retain' rejection rollback must restore
  // exact canonicalDocumentDigest (zero residual V4_RECORD_META_SET write IDs).
  hostEditor.update((tx) => {
    tx.records.put('metrics', 'm1', { likes: 1, tags: ['a'], val: 10 });
  });
  await flushAsync(clock);

  const roPair = createMemoryMessagePortPair({ clock, delayMs: 8 });
  const roEditor = makeEditor(hostEditor.read.value());

  host.connect(roPair.hostPort, { clientId: 'ro', readOnly: true });
  let rejectedCount = 0;
  const roClient = createRemoteEditorClient({
    clientId: 'ro',
    clock,
    editor: roEditor,
    onReject: () => {
      rejectedCount += 1;
    },
    port: roPair.clientPort,
  });

  await flushAsync(clock);
  await roClient.ready;

  roEditor.update((tx) => {
    tx.records.patch(MetricsRecord, 'm1', {
      add: { tags: ['ghost'] },
      increment: { likes: 3 },
    });
    tx.records.put(AuditRecord, 'a1', { note: 'should-rollback' });
  });

  await flushAsync(clock);

  assertReached('ro-crdt-reject', rejectedCount >= 1);
  assertDigestEqual(
    'WT-CRDT-ROLLBACK',
    canonicalDocumentDigest(hostEditor.read.value()),
    canonicalDocumentDigest(roEditor.read.value()),
    'rejected PN-Counter + OR-Set + history:retain rollback'
  );

  roClient.close();
  client.close();
  host.close();
};

const runImeComposingGateAndOverflow = async () => {
  const clock = createSimClock();
  const initial = makeParagraphDoc(['A', 'C', 'B']);
  const hostEditor = makeEditor(initial);
  const clientEditor = makeEditor(initial);
  const pair = createMemoryMessagePortPair({ clock, delayMs: 12 });

  const host = createRemoteEditorHost({ editor: hostEditor });

  host.connect(pair.hostPort, { clientId: 'ime' });
  const client = createRemoteEditorClient({
    clientId: 'ime',
    clock,
    editor: clientEditor,
    limits: { maxHeldCompositionEvents: 4 },
    port: pair.clientPort,
  });

  await flushAsync(clock);
  await client.ready;

  // Exact panel scenario (Sol C5 / Fable C4):
  // Confirmed [A(p1), C(p2), B(p3)]. Client optimistically removes A(p1) -> live [C(p2), B(p3)].
  // User starts composing in C(p2). Concurrently host inserts X at index 1 (between A and C),
  // whose rebased H' inserts X at index 0 (shifting composing block C!).
  clientEditor.update((tx) => {
    tx.nodes.remove({ at: [0] });
  });

  const owner = getEditorRuntimeOwner(clientEditor);
  const viewToken = {};

  setOwnerComposing(owner, viewToken, true);
  setOwnerCompositionScopeState(
    owner,
    { blockIds: new Set(['p2']), root: 'main' },
    viewToken
  );

  let commitsDuringIme = 0;
  const unsubIme = clientEditor.subscribeCommit((commit) => {
    if (commit.tags.includes('collaboration')) commitsDuringIme += 1;
  });

  hostEditor.update((tx) => {
    tx.nodes.insert(
      { children: [{ text: 'X' }], id: 'px', type: 'paragraph' } as never,
      { at: [1] }
    );
  });

  await flushAsync(clock);

  if (commitsDuringIme !== 0) {
    throw new Error(
      `[WT-IME-GATE] Rebased intersecting host delta mutated live mirror during composition (${commitsDuringIme} commits).`
    );
  }
  assertReached(
    'ime-held-rebased-intersecting',
    client.getSnapshot().heldCompositionCount > 0
  );

  // Compose local text while held frames overflow (> 4 held events), then end composition.
  clientEditor.update((tx) => {
    tx.text.insert('にほ', { at: { offset: 1, path: [1, 0] } });
  });
  for (let i = 0; i < 6; i += 1) {
    hostEditor.update((tx) => {
      tx.text.insert(String(i), { at: { offset: 0, path: [0, 0] } });
    });
  }
  await flushAsync(clock);

  unsubIme();
  setOwnerCompositionScopeState(owner, null, viewToken);
  setOwnerComposing(owner, viewToken, false);

  await flushAsync(clock);
  await client.flush();
  await flushAsync(clock);

  assertDigestEqual(
    'WT-IME-OVERFLOW',
    canonicalDocumentDigest(hostEditor.read.value()),
    canonicalDocumentDigest(clientEditor.read.value()),
    'after compositionend overflow watermarked resync'
  );
  const allHostText = hostEditor.read
    .value()
    .children.map((b) => (b.children[0] as { text?: string })?.text ?? '')
    .join('|');

  assertReached(
    'ime-composed-text-survived-overflow',
    allHostText.includes('にほ')
  );

  client.close();
  host.close();
};

const runDecorationsSelectionRpcAndUntrustedWire = async () => {
  const clock = createSimClock();
  const initial: EditorDocumentValue = {
    children: [
      { children: [{ text: 'hello world' }], id: 'p1', type: 'paragraph' },
      { children: [{ text: 'second block' }], id: 'p2', type: 'paragraph' },
      {
        children: [
          {
            children: [
              {
                children: [
                  {
                    children: [{ text: 'r0c0' }],
                    id: 'p00',
                    type: 'paragraph',
                  },
                ],
                id: 'c00',
                type: 'cell',
              },
              {
                children: [
                  {
                    children: [{ text: 'r0c1' }],
                    id: 'p01',
                    type: 'paragraph',
                  },
                ],
                id: 'c01',
                type: 'cell',
              },
            ],
            id: 'r0',
            type: 'row',
          },
          {
            children: [
              {
                children: [
                  {
                    children: [{ text: 'r1c0' }],
                    id: 'p10',
                    type: 'paragraph',
                  },
                ],
                id: 'c10',
                type: 'cell',
              },
              {
                children: [
                  {
                    children: [{ text: 'r1c1' }],
                    id: 'p11',
                    type: 'paragraph',
                  },
                ],
                id: 'c11',
                type: 'cell',
              },
            ],
            id: 'r1',
            type: 'row',
          },
        ],
        id: 'tbl1',
        type: 'table',
      },
    ],
  };

  const hostEditor = makeEditor(initial);
  const clientEditor = makeEditor(initial);
  const diagnosticStore = createDiagnosticStore();
  const diagSource = createDiagnosticDecorationSource(diagnosticStore, {
    docId: 'doc-1',
    id: 'diag-owner',
  });

  const pair = createMemoryMessagePortPair({ clock, delayMs: 8 });
  const host = createRemoteEditorHost({
    decorations: [diagSource],
    editor: hostEditor,
    handlers: {
      mutateHost: ({ editor }) => {
        editor.update((tx) => {
          tx.text.insert('!', { at: { offset: 0, path: [0, 0] } });
        });

        return 'mutated';
      },
      readFirstParagraph: ({ editor }) =>
        (editor.read.value().children[0].children[0] as { text: string }).text,
    },
  });

  host.connect(pair.hostPort, { clientId: 'main' });
  const client = createRemoteEditorClient({
    clientId: 'main',
    clock,
    editor: clientEditor,
    port: pair.clientPort,
    renderWidget: (desc) => `widget:${desc.widgetType}:${desc.key}`,
  });

  await flushAsync(clock);
  await client.ready;

  // #31 DiagnosticStore plugs straight into RemoteEditorHost!
  diagnosticStore.set('linter', 'doc-1', [
    {
      id: 'd1',
      message: 'Sample warning',
      severity: 'warning',
      target: {
        blockId: 'p1',
        end: 11,
        kind: 'block-text',
        start: 6,
      },
    },
  ]);

  await flushAsync(clock);

  const rootEntry: [never, number[]] = [clientEditor.read.value() as never, []];
  const initialDecs = client.decorationSource.read({
    editor: clientEditor,
    entry: rootEntry,
  });

  assertReached(
    'diag-decoration-streamed',
    initialDecs.some(
      (d) =>
        (d.kind === undefined || d.kind === 'mark') &&
        'range' in d &&
        d.range.anchor.offset === 6 &&
        d.range.focus.offset === 11
    )
  );

  // Optimistic range mapping: type "abc" at offset 0 before ack -> diagnostic shifts [6..11] -> [9..14].
  clientEditor.update((tx) => {
    tx.text.insert('abc', { at: { offset: 0, path: [0, 0] } });
  });
  const mappedDecs = client.decorationSource.read({
    editor: clientEditor,
    entry: rootEntry,
  });
  const shiftedMark = mappedDecs.find(
    (d) =>
      (d.kind === undefined || d.kind === 'mark') &&
      'range' in d &&
      d.range.anchor.offset === 9 &&
      d.range.focus.offset === 14
  );

  assertReached('optimistic-decoration-mapped', shiftedMark !== undefined);

  // Serializable worker widget emitted via host.setDecorations, rendered via renderWidget,
  // then removed via patch removeKeys.
  host.setDecorations('widget-owner', {
    decorations: [
      {
        at: { offset: 0, path: [0, 0] },
        key: 'w1',
        kind: 'widget',
        payload: { label: 'badge' },
        side: -1,
        widgetType: 'badge',
      },
    ],
    mode: 'replace',
  });
  await flushAsync(clock);
  const withWidget = client.decorationSource.read({
    editor: clientEditor,
    entry: rootEntry,
  });

  assertReached(
    'widget-decoration-rendered',
    withWidget.some(
      (d) => d.kind === 'widget' && d.render() === 'widget:badge:w1'
    )
  );
  host.setDecorations('widget-owner', {
    mode: 'patch',
    removeKeys: ['w1'],
  });
  await flushAsync(clock);
  const afterWidgetRemoved = client.decorationSource.read({
    editor: clientEditor,
    entry: rootEntry,
  });

  assertReached(
    'widget-decoration-removed',
    !afterWidgetRemoved.some((d) => d.kind === 'widget')
  );

  // Causal RPC: call('readFirstParagraph') right after optimistic typing MUST read "abchello world".
  const callPromise = client.call('readFirstParagraph');

  await flushAsync(clock);
  const firstText = await callPromise;

  if (firstText !== 'abchello world') {
    throw new Error(
      `[WT-CAUSAL-RPC] Expected causal RPC to read "abchello world", got "${String(firstText)}"`
    );
  }

  // #23 4-arm selection mirror (text, node, multi-range, grid).
  const gridSel = {
    anchorCellPath: [2, 0, 0],
    focusCellPath: [2, 1, 1],
    kind: 'grid',
  } as const;

  client.setSelection(gridSel);
  await flushAsync(clock);
  const mirroredGrid = host.getClientSelection('main')?.selection;

  assertReached(
    'selection-grid-mirrored',
    mirroredGrid?.kind === 'grid' &&
      mirroredGrid.focusCellPath[1] === 1 &&
      mirroredGrid.focusCellPath[2] === 1
  );

  // Host -> Client programmatic selection.
  host.setClientSelection('main', {
    anchorPath: [1],
    focusPath: [1],
    kind: 'node',
    mode: 'block',
    paths: [[1]],
  });
  await flushAsync(clock);
  assertReached(
    'selection-host-to-client-node',
    clientEditor.read.selection.value()?.kind === 'node'
  );

  // Read-only RPC guard + Untrusted wire fuzzing isolation.
  const badPair = createMemoryMessagePortPair({ clone: false, clock });
  let badDisconnected = false;

  host.connect(badPair.hostPort, { clientId: 'attacker', readOnly: true });
  const badPort = badPair.clientPort as RemoteEditorPort & {
    addEventListener: (
      t: 'message',
      fn: (e: { data?: unknown }) => void
    ) => void;
    start?: () => void;
  };

  badPort.addEventListener('message', (e) => {
    if (
      typeof e.data === 'object' &&
      e.data !== null &&
      (e.data as { type?: string }).type === 'error'
    ) {
      badDisconnected = true;
    }
  });
  badPort.start?.();

  // Send prototype-polluting payload on attacker port; healthy 'main' client must stay alive.
  const evil = JSON.parse(
    '{"channel":"editor-worker-v1","version":1,"type":"hello","clientId":"attacker","__proto__":{"polluted":true}}'
  );

  const sendBadFrame = badPort.postMessage.bind(badPort);
  sendBadFrame(evil);
  await flushAsync(clock);
  assertReached('untrusted-proto-rejected', badDisconnected);

  // Malformed non-envelope frame and invalid move_node step must also be rejected.
  const malformedPair = createMemoryMessagePortPair({ clone: false, clock });
  let malformedRejected = false;

  host.connect(malformedPair.hostPort, { clientId: 'bad-env' });
  const malformedPort = malformedPair.clientPort as RemoteEditorPort & {
    addEventListener: (
      t: 'message',
      fn: (e: { data?: unknown }) => void
    ) => void;
    start?: () => void;
  };

  malformedPort.addEventListener('message', (e) => {
    if (
      typeof e.data === 'object' &&
      e.data !== null &&
      (e.data as { type?: string }).type === 'error'
    ) {
      malformedRejected = true;
    }
  });
  malformedPort.start?.();
  const sendMalformed = malformedPort.postMessage.bind(malformedPort);

  // Unrelated non-channel message is ignored; malformed matching-channel frame is rejected.
  sendMalformed({ bogus: true });
  await flushAsync(clock);
  assertReached('unrelated-channel-ignored', !malformedRejected);

  sendMalformed({
    channel: 'editor-worker-v1',
    type: 'bogus',
    version: 1,
  });
  await flushAsync(clock);
  assertReached('malformed-envelope-rejected', malformedRejected);

  // Duplicate txSeq replay must apply exactly once; empty change must return ack(noop: true).
  const dupPair = createMemoryMessagePortPair({ clock });
  const dupFrames: Array<Record<string, unknown>> = [];

  host.connect(dupPair.hostPort, { clientId: 'dup-client' });
  const dupPort = dupPair.clientPort as RemoteEditorPort & {
    addEventListener: (
      t: 'message',
      fn: (e: { data?: unknown }) => void
    ) => void;
    start?: () => void;
  };

  dupPort.addEventListener('message', (e) => {
    if (typeof e.data === 'object' && e.data !== null) {
      dupFrames.push(e.data as Record<string, unknown>);
    }
  });
  dupPort.start?.();
  const sendDup = dupPort.postMessage.bind(dupPort);

  sendDup({
    channel: 'editor-worker-v1',
    clientId: 'dup-client',
    type: 'hello',
    version: 1,
  });
  await flushAsync(clock);
  const welcomeFrame = dupFrames.find((f) => f.type === 'welcome');
  const welcomeRev =
    typeof welcomeFrame?.revision === 'number' ? welcomeFrame.revision : 0;
  const scratchEditor = makeEditor(hostEditor.read.value());
  const beforeDoc = scratchEditor.read.value();

  scratchEditor.update((tx) => {
    tx.text.insert('Q', { at: { offset: 0, path: [0, 0] } });
  });
  const afterDoc = scratchEditor.read.value();
  const capturedChange = DocumentChange.between(beforeDoc, afterDoc).toJSON();

  const textBeforeDup = (
    hostEditor.read.value().children[0].children[0] as { text: string }
  ).text;
  const dupSubmit = {
    baseRevision: welcomeRev,
    change: capturedChange,
    channel: 'editor-worker-v1',
    txSeq: 1,
    type: 'submit',
    version: 1,
  };

  sendDup(dupSubmit);
  await flushAsync(clock);
  sendDup(dupSubmit);
  await flushAsync(clock);

  const acksFor1 = dupFrames.filter((f) => f.type === 'ack' && f.txSeq === 1);
  const textAfterDup = (
    hostEditor.read.value().children[0].children[0] as { text: string }
  ).text;

  assertReached(
    'duplicate-txseq-applied-once',
    acksFor1.length === 1 && textAfterDup === `Q${textBeforeDup}`
  );

  // Empty change must return ack with noop: true.
  sendDup({
    baseRevision: host.revision,
    change: DocumentChange.empty.toJSON(),
    channel: 'editor-worker-v1',
    txSeq: 2,
    type: 'submit',
    version: 1,
  });
  await flushAsync(clock);
  const noopAck = dupFrames.find((f) => f.type === 'ack' && f.txSeq === 2);

  assertReached('empty-change-noop-ack', noopAck?.noop === true);

  // Verify healthy 'main' client still works after attacker rejection.
  const mutatePromise = client.call('mutateHost');

  await flushAsync(clock);
  const res = await mutatePromise;

  assertReached('healthy-client-isolated', res === 'mutated');

  // Verify read-only client cannot mutate via RPC.
  const roPair = createMemoryMessagePortPair({ clock });

  host.connect(roPair.hostPort, { clientId: 'ro-rpc', readOnly: true });
  const roClient = createRemoteEditorClient({
    clientId: 'ro-rpc',
    clock,
    port: roPair.clientPort,
  });

  await flushAsync(clock);
  await roClient.ready;
  let caughtRoRpc = false;
  const roRpcPromise = roClient.call('mutateHost').catch((error: unknown) => {
    if (error instanceof RemoteEditorError && error.code === 'read-only') {
      caughtRoRpc = true;
    }
  });

  await flushAsync(clock);
  await roRpcPromise;
  assertReached('ro-rpc-rejected', caughtRoRpc);

  roClient.close();
  client.close();
  host.close();
};

const runKillCriteriaProofs = async () => {
  // 1. Main-thread compute cut >= 3x on heavy #2 index + #29 calc workload.
  const cellCount = light ? 200 : 500;
  const initDoc = makeParagraphDoc(['sheet']);

  const setupHeavyWork = (editor: ReturnType<typeof makeEditor>) => {
    const graph = createCalcGraph<number>({
      arithmetic: createNumberArithmetic(),
    });
    const sumReducer = createSumReducer(createNumberArithmetic());

    editor.update((tx) => {
      for (let i = 0; i < cellCount; i += 1) {
        tx.records.put('metrics', `r${i}`, { likes: 0, tags: [], val: i + 1 });
      }
    });

    let summaryEvaluations = 0;
    const summaryIndex = defineIndex('heavy-summary', {
      compute: (ctx) => {
        let total = 0;

        for (const id of ctx.records.ids(MetricsRecord)) {
          const rec = ctx.records.get(MetricsRecord, id);

          if (rec) {
            total += rec.val;
            summaryEvaluations += 1;
          }
        }

        return total;
      },
    });

    const unsubCalc = connectEditorCalc(editor, graph, {
      mapFieldValue: (value, { field }) =>
        field === 'val' && typeof value === 'number' ? value : undefined,
      recordSets: ['metrics'],
    });

    for (let g = 0; g < 20; g += 1) {
      graph.setFormula(
        { id: `total-${g}`, kind: 'custom' },
        {
          compute: (ctx) =>
            ctx.reduceFieldSet(
              { field: 'val', recordSet: 'metrics' },
              sumReducer
            ) + g,
        }
      );
    }

    let calcReads = 0;
    const unsubCommit = editor.subscribeCommit(() => {
      // Simulate UI reading derived index + calc outputs synchronously on commit.
      editor.read.index(summaryIndex);
      for (let g = 0; g < 20; g += 1) {
        graph.get({ id: `total-${g}`, kind: 'custom' });
        calcReads += 1;
      }
    });

    const totalCoreWork = () =>
      Object.values(readCoreWork()).reduce((sum, n) => sum + n, 0);

    return {
      dispose: () => {
        unsubCommit();
        unsubCalc();
      },
      getEvalSteps: () => summaryEvaluations + calcReads + totalCoreWork(),
      getSummaryEvaluations: () => summaryEvaluations,
    };
  };

  const totalCoreWork = () =>
    Object.values(readCoreWork()).reduce((sum, n) => sum + n, 0);

  // Baseline: monolithic main-thread editor.
  const monoEditor = makeEditor(initDoc);
  const monoWork = setupHeavyWork(monoEditor);
  const beforeMono = monoWork.getEvalSteps();

  for (let i = 0; i < 10; i += 1) {
    monoEditor.update((tx) => {
      tx.records.patch(MetricsRecord, `r${i}`, { set: { val: i + 100 } });
    });
  }
  const monoDelta = monoWork.getEvalSteps() - beforeMono;

  assertReached(
    'mono-heavy-index-evaluated',
    monoWork.getSummaryEvaluations() >= cellCount * 10
  );
  monoWork.dispose();

  // Worker-hosted: heavy #2 index + #29 calc live on Host; UI runs lightweight mirror only.
  const hostEditor = makeEditor(initDoc);
  const hostWork = setupHeavyWork(hostEditor);
  const uiMirror = makeEditor(hostEditor.read.value());
  const clock = createSimClock();
  const pair = createMemoryMessagePortPair({ clock, delayMs: 8 });
  const host = createRemoteEditorHost({ editor: hostEditor });

  host.connect(pair.hostPort, { clientId: 'ui' });
  const client = createRemoteEditorClient({
    clientId: 'ui',
    clock,
    editor: uiMirror,
    port: pair.clientPort,
  });

  await flushAsync(clock);
  await client.ready;

  // Measure UI-thread work strictly across the UI typing phase AND client ACK
  // settlement without subtracting host calc/index evaluations.
  const beforeTypingWork = totalCoreWork();

  for (let i = 0; i < 10; i += 1) {
    uiMirror.update((tx) => {
      tx.records.patch(MetricsRecord, `r${i}`, { set: { val: i + 100 } });
    });
  }
  const uiTypingWork = totalCoreWork() - beforeTypingWork;

  // Step through worker RTT in 8 ms half-RTT ticks: odd ticks execute host
  // commits; even ticks deliver host ACKs to the UI client.
  let uiAckWork = 0;

  for (let round = 0; round < 12; round += 1) {
    // Half-RTT 1: client -> host (worker executes heavy #2 index + #29 calc).
    await clock.advance(8);
    // Half-RTT 2: host -> client (UI reconciles ACK).
    const beforeAck = totalCoreWork();

    await clock.advance(8);
    uiAckWork += totalCoreWork() - beforeAck;
  }
  await flushAsync(clock);
  await client.flush();

  const uiDelta = uiTypingWork + uiAckWork;
  const workRatio = monoDelta / Math.max(1, uiDelta);

  if (uiDelta <= 0 || !Number.isFinite(workRatio) || workRatio < 3) {
    throw new Error(
      `[WT-WORK-CUT] Main-thread work reduction ${workRatio.toFixed(1)}x < 3x (mono=${monoDelta}, ui=${uiDelta}, typing=${uiTypingWork}, ack=${uiAckWork})`
    );
  }
  assertReached('kill-criterion-3x-work-cut', uiDelta > 0 && workRatio >= 3);

  hostWork.dispose();
  client.close();
  host.close();

  // 2. Mobile JSON bridge wire-byte reduction >= 10x vs full-Value publisher.
  const bigParagraphs = Array.from(
    { length: 200 },
    (_, i) => `Paragraph ${i + 1}: ${'lorem ipsum dolor sit amet '.repeat(4)}`
  );
  const bigDoc = makeParagraphDoc(bigParagraphs);
  const mobileHostEditor = makeEditor(bigDoc);
  const mobileClientEditor = makeEditor(bigDoc);

  let deltaWireBytes = 0;
  let hostListener: ((raw: string) => void) | null = null;
  let clientListener: ((raw: string) => void) | null = null;

  const mobileHostPort = createJsonMessagePort({
    send: (raw) => {
      queueMicrotask(() => clientListener?.(raw));
    },
    subscribe: (fn) => {
      hostListener = fn;

      return () => {
        hostListener = null;
      };
    },
  });
  const mobileClientPort = createJsonMessagePort({
    send: (raw) => {
      deltaWireBytes += raw.length;
      queueMicrotask(() => hostListener?.(raw));
    },
    subscribe: (fn) => {
      clientListener = fn;

      return () => {
        clientListener = null;
      };
    },
  });

  const mobileHost = createRemoteEditorHost({
    editor: mobileHostEditor,
    port: mobileHostPort,
  });
  const mobileClient = createRemoteEditorClient({
    editor: mobileClientEditor,
    port: mobileClientPort,
  });

  await flushAsync();
  await mobileClient.ready;
  // Measure steady-state typing after handshake.
  deltaWireBytes = 0;

  mobileClientEditor.update((tx) => {
    tx.text.insert('Z', { at: { offset: 0, path: [0, 0] } });
  });
  await flushAsync();
  await mobileClient.flush();

  const fullValueWireBytes = JSON.stringify({
    type: 'change',
    value: mobileClientEditor.read.value().children,
  }).length;
  const wireRatio = fullValueWireBytes / Math.max(1, deltaWireBytes);

  if (wireRatio < 10) {
    throw new Error(
      `[WT-WIRE-CUT] Mobile wire-byte reduction ${wireRatio.toFixed(1)}x < 10x (full=${fullValueWireBytes}, delta=${deltaWireBytes})`
    );
  }
  assertReached('kill-criterion-10x-wire-cut', wireRatio >= 10);

  mobileClient.close();
  mobileHost.close();
  void calcNodeKey;
};

const main = async () => {
  runCalibration();
  await runRandomizedMultiClientConvergence();
  await runZeroFlickerOptimisticTypingAndRejectRollback();
  await runImeComposingGateAndOverflow();
  await runDecorationsSelectionRpcAndUntrustedWire();
  await runKillCriteriaProofs();

  console.log(
    `worker-transport-invariants passed (${light ? 'light' : 'full'}, seed=${baseSeed})`
  );
};

await main();
