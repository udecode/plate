import assert from 'node:assert/strict';

import {
  createEditor,
  createEditorView,
  createSpeculativeDecorationSource,
  defineLens,
  DocumentChange,
  getSpeculativeLane,
  getSpeculativeLanes,
  NodeApi,
  openSpeculativeLane,
  speculativePromotion,
} from '../src';
import { authored } from '../src/authored';
import { setEditorLifecycleErrorSink } from '../src/core/lifecycle-error';
import { registerEditorTransactionGuard } from '../src/core/record-commit-enforcement';
import { EditorRefusalError } from '../src/core/refusal';
import { getSnapshot } from '../src/core/state-snapshots';
import { setEditorComposing } from '../src/core/view-state';
import { history } from '../src/history';
import { createPliteDecorationManager } from '../src/react/decoration-source';
import { assertCalibration, assertReached } from './oracle-assertions';

const args = process.argv.slice(2);
const isLight = args.includes('--light');
const seedFlag = args.find((arg) => arg.startsWith('--seed='));
const caseFlag = args.find((arg) => arg.startsWith('--case='));
const selectedSeed = seedFlag ? Number(seedFlag.slice('--seed='.length)) : null;
const selectedCase = caseFlag ? caseFlag.slice('--case='.length) : null;

const createRng = (initialSeed: number) => {
  let state = initialSeed >>> 0 || 1;

  return {
    int: (maxExclusive: number) => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;

      return (state >>> 0) % maxExclusive;
    },
  };
};

const paragraph = (text: string) => ({
  children: [{ text }],
  type: 'paragraph',
});

let casesRun = 0;

const runCase = (name: string, fn: () => void) => {
  if (selectedCase && !name.includes(selectedCase)) return;
  casesRun += 1;
  fn();
};

const assertZeroPollution = (obs: {
  commits: number;
  versionAfter: number;
  versionBefore: number;
}) => {
  assert.equal(
    obs.commits,
    0,
    `[zero-pollution] expected 0 commits during speculative revisions/abort, got ${obs.commits}`
  );
  assert.equal(
    obs.versionAfter,
    obs.versionBefore,
    `[zero-pollution] expected version ${obs.versionBefore}, got ${obs.versionAfter}`
  );
};

const assertReferenceText = (actual: string, expected: string) => {
  assert.equal(
    actual,
    expected,
    `[reference-text] expected "${expected}", got "${actual}"`
  );
};

const assertConflictStatus = (
  actualStatus: string,
  expectedStatus: string,
  context: string
) => {
  assert.equal(
    actualStatus,
    expectedStatus,
    `[conflict-detection] ${context}: expected "${expectedStatus}", got "${actualStatus}"`
  );
};

const assertO1DirtyKeys = (dirtyKeyCount: number, readCount: number) => {
  assert.ok(
    dirtyKeyCount >= 1 && dirtyKeyCount <= 2,
    `[o1-work-count] expected 1..2 dirty NodeKeys for 1 revised lane among 50, got ${dirtyKeyCount}`
  );
  assert.ok(
    readCount >= 1 && readCount <= 2,
    `[o1-work-count] expected 1..2 source.read calls for 1 revised lane among 50, got ${readCount}`
  );
};

const reached = {
  adjacentRangeRemap: false,
  blocksForeignInsertStale: false,
  crdtWireRoundTrip: false,
  dryRunNoLeak: false,
  imeDeferredAndFlushed: false,
  lensConfinementBlocked: false,
  lensStableAndTxStaging: false,
  markOnlyRangeConflict: false,
  namedRootPointAndBlocks: false,
  postPublishThrowKeptSettlement: false,
  proposeOnlyPromoted: false,
  proposeOnlyStable: false,
  rangeInteriorStale: false,
  refusedLeftLaneIntact: false,
  stableIncrementalPromote: false,
  staleIdReused: false,
  throwingListenerIsolated: false,
  undoDidNotResurrectStale: false,
  zeroFlickerAtCommit: false,
};

// Matrix 1: Streaming zero-pollution + concurrent disjoint edits + incremental stable/all promotion
const runStreamIsolationFuzz = (seed: number) => {
  const rng = createRng(seed);
  const initialPrefix = `p${seed}_`;
  const initialSuffix = `_end`;
  let refLeft = initialPrefix;
  let refRight = initialSuffix;
  let refStable = '';
  let refTail = '';

  const editor = createEditor({
    initialValue: [paragraph(`${refLeft}${refRight}`)],
    plugins: [history()],
  });

  const lane = openSpeculativeLane(editor, {
    anchor: {
      association: 'backward',
      at: { offset: refLeft.length, path: [0, 0] },
      kind: 'point',
    },
    scheduler: 'sync',
  });

  const steps = isLight ? 16 : 36;

  for (let step = 0; step < steps; step += 1) {
    const action = rng.int(5);

    if (action <= 1) {
      // Streaming revision: must produce zero commits and zero version bumps.
      let commits = 0;
      const versionBefore = getSnapshot(editor).version;
      assert.equal(typeof versionBefore, 'number');
      const unsub = editor.subscribeCommit(() => {
        commits += 1;
      });
      const addStable = rng.int(2) === 1 ? `s${step}` : undefined;
      const nextTail = `t${step}`;

      lane.revise({
        ...(addStable ? { appendStable: addStable } : {}),
        hypothesisTail: nextTail,
      });
      unsub();

      if (addStable) refStable += addStable;
      refTail = nextTail;

      assertZeroPollution({
        commits,
        versionAfter: getSnapshot(editor).version,
        versionBefore,
      });
      assert.equal(lane.snapshot().stablePrefix, refStable);
      assert.equal(lane.snapshot().hypothesisTail, refTail);
    } else if (action === 2) {
      // Disjoint edit strictly before anchor (offset 0).
      const token = `L${step}`;
      editor.update((tx) => {
        tx.text.insert(token, { at: { offset: 0, path: [0, 0] } });
      });
      refLeft = token + refLeft;
      assertReferenceText(
        NodeApi.string(editor.read.children()[0]),
        `${refLeft}${refRight}`
      );
    } else if (action === 3) {
      // Disjoint edit strictly after anchor (at end of text).
      const token = `R${step}`;
      const len = NodeApi.string(editor.read.children()[0]).length;
      editor.update((tx) => {
        tx.text.insert(token, { at: { offset: len, path: [0, 0] } });
      });
      refRight += token;
      assertReferenceText(
        NodeApi.string(editor.read.children()[0]),
        `${refLeft}${refRight}`
      );
    } else if (refStable.length > 0) {
      // Incremental promote({ scope: 'stable' }).
      const res = lane.promote({ scope: 'stable' });
      assert.equal(res.status, 'promoted');
      refLeft += refStable;
      refStable = '';
      reached.stableIncrementalPromote = true;
      assertReferenceText(
        NodeApi.string(editor.read.children()[0]),
        `${refLeft}${refRight}`
      );
      assert.equal(lane.snapshot().status, 'active');
      assert.equal(lane.snapshot().stablePrefix, '');
      assert.equal(lane.snapshot().hypothesisTail, refTail);
    }
  }

  // Final promotion commits remaining stable + tail in one isolated undo stop.
  const expectedBeforeFinal = `${refLeft}${refRight}`;
  const remaining = `${refStable}${refTail}`;

  if (remaining.length > 0) {
    const finalRes = lane.promote();
    assert.equal(finalRes.status, 'promoted');
    assertReferenceText(
      NodeApi.string(editor.read.children()[0]),
      `${refLeft}${remaining}${refRight}`
    );
    assert.equal(lane.snapshot().status, 'promoted');
    assert.equal(getSpeculativeLane(editor, lane.id), null);

    // Single undo removes only the final promotion.
    editor.api.history.undo();
    assertReferenceText(
      NodeApi.string(editor.read.children()[0]),
      expectedBeforeFinal
    );
  } else {
    lane.abort();
  }

  editor.destroy();
};

// Matrix 2: Concurrent conflict oracle for range and blocks anchors + terminal stale
const runConflictOracle = (seed: number) => {
  const rng = createRng(seed);
  const editor = createEditor({
    initialValue: [paragraph('abcdef'), paragraph('b1'), paragraph('b2')],
    plugins: [history()],
  });

  const start = 1 + rng.int(2);
  const end = start + 2 + rng.int(2);
  const rangeLane = openSpeculativeLane(editor, {
    anchor: {
      at: {
        anchor: { offset: start, path: [0, 0] },
        focus: { offset: end, path: [0, 0] },
      },
      kind: 'range',
    },
    hypothesisTail: 'NEW',
    scheduler: 'sync',
  });

  // Adjacent edit strictly before start remaps cleanly.
  editor.update((tx) => {
    tx.text.insert('>', { at: { offset: 0, path: [0, 0] } });
  });
  assertConflictStatus(
    rangeLane.snapshot().status,
    'active',
    'adjacent-before'
  );
  reached.adjacentRangeRemap = true;

  // Strict interior edit marks stale.
  const shiftedStart = start + 1;
  editor.update((tx) => {
    tx.text.insert('X', { at: { offset: shiftedStart + 1, path: [0, 0] } });
  });
  assertConflictStatus(rangeLane.snapshot().status, 'stale', 'interior-insert');
  assert.equal(rangeLane.snapshot().staleReason, 'target-modified');
  reached.rangeInteriorStale = true;

  // Undo must NOT resurrect stale lane.
  editor.api.history.undo();
  assertConflictStatus(rangeLane.snapshot().status, 'stale', 'post-undo-stale');
  reached.undoDidNotResurrectStale = true;
  rangeLane.abort();

  // Blocks foreign insert inside [1..2] marks stale.
  const blocksLane = openSpeculativeLane(editor, {
    anchor: { from: [1], kind: 'blocks', to: [2] },
    hypothesisTail: [paragraph('replacement')],
    scheduler: 'sync',
  });
  editor.update((tx) => {
    tx.nodes.insert(paragraph('foreign'), { at: [2] });
  });
  assertConflictStatus(
    blocksLane.snapshot().status,
    'stale',
    'blocks-foreign-insert'
  );
  assert.equal(blocksLane.snapshot().staleReason, 'target-modified');
  reached.blocksForeignInsertStale = true;
  blocksLane.abort();

  editor.destroy();
};

// Matrix 3: { tx } staging, refusals, post-publish throws, IME paint deferral, confinement & zero-flicker
runCase('tx-staging-ime-confinement-zero-flicker', () => {
  let refuseNext = false;
  let throwAfterPublish = false;

  const editor = createEditor({
    initialValue: [
      paragraph('hello'),
      { children: [{ text: 'secret' }], hidden: true, type: 'paragraph' },
      paragraph('tail'),
    ],
    plugins: [authored({ authorId: 'alice' }), history()],
  });
  const releaseGuard = registerEditorTransactionGuard(editor, () => {
    if (refuseNext) {
      refuseNext = false;
      throw new EditorRefusalError({ code: 'refused', message: 'refused' });
    }
    if (throwAfterPublish) {
      throwAfterPublish = false;
      return () => {
        throw new Error('guard-publish-throw');
      };
    }

    return undefined;
  });

  let pendingFlush: (() => void) | null = null;
  const lane = openSpeculativeLane(editor, {
    anchor: { at: { offset: 5, path: [0, 0] }, kind: 'point' },
    deferDuringComposition: true,
    hypothesisTail: ' ghost',
    scheduler: {
      schedule: (flush) => {
        pendingFlush = flush;
        return () => {
          if (pendingFlush === flush) pendingFlush = null;
        };
      },
    },
  });

  const source = createSpeculativeDecorationSource<string>({
    id: 'inv-ghost',
    render: (snap) =>
      `${typeof snap.stablePrefix === 'string' ? snap.stablePrefix : ''}${typeof snap.hypothesisTail === 'string' ? snap.hypothesisTail : ''}`,
  });
  const manager = createPliteDecorationManager(editor, [source]);
  manager.mount();

  try {
    // IME deferral holds paint snapshot until composition ends.
    setEditorComposing(editor, true);
    lane.revise({ hypothesisTail: ' ime-pending' });
    pendingFlush?.();
    const textKey = editor.key([0, 0]);
    assert.ok(textKey, 'Expected text node key at [0, 0]');
    const duringImeWidgets = manager.getTextStructuralSnapshot(textKey).widgets;
    assert.equal(duringImeWidgets.length, 1);
    assert.equal(duringImeWidgets[0]?.render(), ' ghost');

    setEditorComposing(editor, false);
    const afterImeWidgets = manager.getTextStructuralSnapshot(textKey).widgets;
    assert.equal(afterImeWidgets[0]?.render(), ' ime-pending');
    reached.imeDeferredAndFlushed = true;

    // Dry-run editor.can must not leak staged revise/abort.
    editor.can((tx) => {
      lane.revise({ hypothesisTail: ' leaked' }, { tx });
      lane.abort({ tx });
    });
    assert.equal(lane.snapshot().status, 'active');
    assert.equal(lane.snapshot().hypothesisTail, ' ime-pending');
    reached.dryRunNoLeak = true;

    // Refused promote leaves lane intact.
    refuseNext = true;
    const refused = lane.promote();
    assert.equal(refused.status, 'refused');
    assert.equal(lane.snapshot().status, 'active');
    reached.refusedLeftLaneIntact = true;

    // Zero-flicker check: inside subscribeCommit, PliteDecorationManager already cleared the ghost!
    let widgetsAtCommit = -1;
    let sawAnnotation = false;
    const unsubCommit = editor.subscribeCommit((commit) => {
      widgetsAtCommit =
        manager.getTextStructuralSnapshot(textKey).widgets.length;
      if (commit.annotations[speculativePromotion.key]) sawAnnotation = true;
    });

    const promoted = lane.promote();
    unsubCommit();
    assert.equal(promoted.status, 'promoted');
    assert.equal(widgetsAtCommit, 0);
    assert.equal(sawAnnotation, true);
    reached.zeroFlickerAtCommit = true;

    // Post-publish throw keeps lane settled.
    const lane2 = openSpeculativeLane(editor, {
      anchor: { at: { offset: 5, path: [0, 0] }, kind: 'point' },
      hypothesisTail: '!',
      scheduler: 'sync',
    });
    throwAfterPublish = true;
    assert.throws(() => lane2.promote(), /guard-publish-throw/);
    assert.equal(lane2.snapshot().status, 'promoted');
    reached.postPublishThrowKeptSettlement = true;

    // Lens confinement + propose-only promotion.
    const lens = defineLens({
      blocks: { where: (b) => !(b as { hidden?: boolean }).hidden },
      name: 'inv-lens',
    });
    const lensView = createEditorView(editor, { lens });
    const lensLane = openSpeculativeLane(lensView, {
      anchor: { at: { offset: 4, path: [1, 0] }, kind: 'point' },
      hypothesisTail: '!',
      scheduler: 'sync',
    });
    assert.equal(lensLane.promote({ target: editor }).status, 'blocked');
    reached.lensConfinementBlocked = true;
    lensLane.abort();

    const proposeOnly = createEditorView(editor, {
      authorId: 'voice-bot',
      writePolicy: 'propose-only',
    });
    const proposeLane = openSpeculativeLane(proposeOnly, {
      anchor: { at: { offset: 0, path: [2, 0] }, kind: 'point' },
      hypothesisTail: 'say ',
      scheduler: 'sync',
    });
    assert.equal(proposeLane.promote({ target: editor }).status, 'blocked');
    assert.equal(proposeLane.promote().status, 'promoted');
    assert.ok(editor.read.authored.changes().items.length > 0);
    reached.proposeOnlyPromoted = true;
  } finally {
    releaseGuard();
    manager.destroy();
    editor.destroy();
  }
});

// Matrix 4: O(1) dirty NodeKey & source.read work counts across 50 concurrent lanes
runCase('o1-work-count-50-lanes', () => {
  const editor = createEditor({
    initialValue: Array.from({ length: 50 }, (_, i) => paragraph(`para-${i}`)),
  });
  const lanes = Array.from({ length: 50 }, (_, i) =>
    openSpeculativeLane(editor, {
      anchor: { at: { offset: 5, path: [i, 0] }, kind: 'point' },
      hypothesisTail: ` init-${i}`,
      scheduler: 'sync',
    })
  );

  let readCalls = 0;
  let lastDirtyCount = 0;
  const baseSource = createSpeculativeDecorationSource<string>({
    id: 'o1-lanes',
    render: (snap) =>
      typeof snap.hypothesisTail === 'string' ? snap.hypothesisTail : '',
  });
  const instrumentedSource = {
    id: baseSource.id,
    observe: (ctx: {
      editor: typeof editor;
      refresh: (input: { nodeKeys: 'all' | readonly string[] }) => void;
    }) =>
      baseSource.observe?.({
        editor: ctx.editor,
        refresh: (input) => {
          lastDirtyCount =
            input.nodeKeys === 'all' ? 999 : input.nodeKeys.length;
          ctx.refresh(input);
        },
      }) ?? (() => {}),
    read: (ctx: Parameters<typeof baseSource.read>[0]) => {
      readCalls += 1;
      return baseSource.read(ctx);
    },
  };

  const manager = createPliteDecorationManager(editor, [instrumentedSource]);
  manager.mount();
  try {
    assert.equal(getSpeculativeLanes(editor).length, 50);
    readCalls = 0;
    lastDirtyCount = 0;
    lanes[25].revise({ hypothesisTail: ' revised-25' });
    assertO1DirtyKeys(lastDirtyCount, readCalls);
  } finally {
    for (const lane of lanes) lane.abort();
    manager.destroy();
    editor.destroy();
  }
});

// Matrix 5: Secondary roots, lens/propose-only stable & { tx }, mark-only conflict, stale id reuse, throwing listener, CRDT wire sync
runCase('secondary-roots-view-tx-conflicts-crdt', () => {
  // 5a. Named-root point + blocks promotion must target 'header', never 'main'.
  const multiRoot = createEditor({
    initialValue: {
      children: [paragraph('Main')],
      roots: {
        header: [paragraph('Header'), paragraph('Sub')],
      },
    },
  });
  try {
    const headerPointLane = openSpeculativeLane(multiRoot, {
      anchor: {
        at: { offset: 6, path: [0, 0], root: 'header' },
        kind: 'point',
      },
      hypothesisTail: '!',
      scheduler: 'sync',
    });
    assert.equal(headerPointLane.promote().status, 'promoted');
    assertReferenceText(NodeApi.string(multiRoot.read.children()[0]), 'Main');
    const headerView = createEditorView(multiRoot, { root: 'header' });
    assertReferenceText(
      NodeApi.string(headerView.read.children()[0]),
      'Header!'
    );

    const headerBlocksLane = openSpeculativeLane(headerView, {
      anchor: { from: [0], kind: 'blocks', to: [1] },
      hypothesisTail: [paragraph('ReplacedHeader')],
      scheduler: 'sync',
    });
    assert.equal(headerBlocksLane.promote().status, 'promoted');
    assertReferenceText(NodeApi.string(multiRoot.read.children()[0]), 'Main');
    assertReferenceText(
      NodeApi.string(headerView.read.children()[0]),
      'ReplacedHeader'
    );
    reached.namedRootPointAndBlocks = true;
  } finally {
    multiRoot.destroy();
  }

  // 5b. Lens view & propose-only scope: 'stable' + { tx } staging.
  const viewEditor = createEditor({
    initialValue: [
      paragraph('A'),
      { children: [{ text: 'secret' }], hidden: true, type: 'paragraph' },
      paragraph('C'),
    ],
    plugins: [authored({ authorId: 'alice' }), history()],
  });
  try {
    const lens = defineLens({
      blocks: { where: (b) => !(b as { hidden?: boolean }).hidden },
      name: 'hide-secret-5b',
    });
    const lensView = createEditorView(viewEditor, { lens });
    const lensLane = openSpeculativeLane(lensView, {
      anchor: { at: { offset: 1, path: [1, 0] }, kind: 'point' },
      hypothesisTail: 'Y',
      scheduler: 'sync',
      stablePrefix: 'X',
    });
    assert.equal(lensLane.promote({ scope: 'stable' }).status, 'promoted');
    assertReferenceText(
      NodeApi.string(viewEditor.read.children()[1]),
      'secret'
    );
    assertReferenceText(NodeApi.string(viewEditor.read.children()[2]), 'CX');
    // Tail must stay anchored on 'CX' (owner [2]), NOT 'secret' (owner [1]).
    lensView.update((tx) => {
      assert.equal(lensLane.promote({ tx }).status, 'staged');
    });
    assertReferenceText(
      NodeApi.string(viewEditor.read.children()[1]),
      'secret'
    );
    assertReferenceText(NodeApi.string(viewEditor.read.children()[2]), 'CXY');
    reached.lensStableAndTxStaging = true;

    const proposeOnly = createEditorView(viewEditor, {
      authorId: 'bot',
      writePolicy: 'propose-only',
    });
    const propLane = openSpeculativeLane(proposeOnly, {
      anchor: { at: { offset: 1, path: [0, 0] }, kind: 'point' },
      hypothesisTail: '2',
      scheduler: 'sync',
      stablePrefix: '1',
    });
    assert.equal(propLane.promote({ scope: 'stable' }).status, 'promoted');
    proposeOnly.update((tx) => {
      assert.equal(propLane.promote({ tx }).status, 'staged');
    });
    assert.equal(propLane.snapshot().status, 'promoted');
    reached.proposeOnlyStable = true;
  } finally {
    viewEditor.destroy();
  }

  // 5c. Mark-only edit triggers range target-modified; stale ID can be reopened; throwing listener isolated.
  const capturedErrors: unknown[] = [];
  const conflictEditor = createEditor({
    initialValue: [paragraph('abcdef'), paragraph('drop-me')],
  });
  setEditorLifecycleErrorSink(conflictEditor, (err) => {
    capturedErrors.push(err);
  });
  try {
    const markRange = openSpeculativeLane(conflictEditor, {
      anchor: {
        at: {
          anchor: { offset: 1, path: [0, 0] },
          focus: { offset: 4, path: [0, 0] },
        },
        kind: 'range',
      },
      hypothesisTail: 'Z',
      scheduler: 'sync',
    });
    conflictEditor.update((tx) => {
      tx.selection.set({
        anchor: { offset: 2, path: [0, 0] },
        focus: { offset: 3, path: [0, 0] },
      });
      tx.marks.add('bold', true);
    });
    assertConflictStatus(
      markRange.snapshot().status,
      'stale',
      'mark-only-range-edit'
    );
    assert.equal(markRange.snapshot().staleReason, 'target-modified');
    reached.markOnlyRangeConflict = true;
    markRange.abort();

    // Stale lane ID reuse without manual abort.
    const staleByDelete = openSpeculativeLane(conflictEditor, {
      anchor: { at: { offset: 1, path: [1, 0] }, kind: 'point' },
      hypothesisTail: 'bye',
      id: 'reusable-id',
      scheduler: 'sync',
    });
    conflictEditor.update((tx) => {
      tx.nodes.remove({ at: [1] });
    });
    assert.equal(staleByDelete.snapshot().status, 'stale');
    const reopened = openSpeculativeLane(conflictEditor, {
      anchor: { at: { offset: 0, path: [0, 0] }, kind: 'point' },
      hypothesisTail: 'fresh',
      id: 'reusable-id',
      scheduler: 'sync',
    });
    assert.equal(reopened.snapshot().status, 'active');
    assert.equal(
      getSpeculativeLane(conflictEditor, 'reusable-id')?.hypothesisTail,
      'fresh'
    );
    reached.staleIdReused = true;

    // Throwing listener must not block sibling listeners.
    let siblingSaw = 0;
    reopened.subscribe(() => {
      throw new Error('listener-boom');
    });
    reopened.subscribe(() => {
      siblingSaw += 1;
    });
    reopened.revise({ hypothesisTail: 'still-ok' });
    assert.equal(siblingSaw, 1);
    assert.ok(capturedErrors.length >= 1);
    reopened.abort();
    reached.throwingListenerIsolated = true;
  } finally {
    conflictEditor.destroy();
  }

  // 5d. 2-editor CRDT wire sync round-trip: zero wire payloads during stream, exact match on promote.
  const peerA = createEditor({ initialValue: [paragraph('sync')] });
  const peerB = createEditor({ initialValue: [paragraph('sync')] });
  const wireLog: unknown[] = [];
  const unsubWire = peerA.subscribeCommit((commit) => {
    if (!commit.changes.empty) {
      const json = commit.changes.toJSON();
      wireLog.push(json);
      const change = DocumentChange.fromJSON(json);
      peerB.update((tx) => {
        tx.changes.apply(change);
      });
    }
  });
  try {
    const syncLane = openSpeculativeLane(peerA, {
      anchor: { at: { offset: 4, path: [0, 0] }, kind: 'point' },
      hypothesisTail: ' draft',
      scheduler: 'sync',
    });
    for (let i = 0; i < 10; i += 1) {
      syncLane.revise({ hypothesisTail: ` token-${i}` });
    }
    assert.equal(wireLog.length, 0);
    assertReferenceText(NodeApi.string(peerB.read.children()[0]), 'sync');

    assert.equal(syncLane.promote().status, 'promoted');
    assert.equal(wireLog.length, 1);
    assertReferenceText(
      NodeApi.string(peerB.read.children()[0]),
      NodeApi.string(peerA.read.children()[0])
    );
    reached.crdtWireRoundTrip = true;
  } finally {
    unsubWire();
    peerA.destroy();
    peerB.destroy();
  }
});

const streamSeeds =
  selectedSeed !== null
    ? [selectedSeed]
    : Array.from({ length: isLight ? 12 : 48 }, (_, i) => 2001 + i * 29);
const conflictSeeds =
  selectedSeed !== null
    ? [selectedSeed]
    : Array.from({ length: isLight ? 10 : 32 }, (_, i) => 6007 + i * 41);

for (const seed of streamSeeds) {
  runCase(`stream-isolation-seed:${seed}`, () => runStreamIsolationFuzz(seed));
}
for (const seed of conflictSeeds) {
  runCase(`conflict-oracle-seed:${seed}`, () => runConflictOracle(seed));
}

if (!selectedCase && selectedSeed === null) {
  for (const [key, value] of Object.entries(reached)) {
    assertReached(`speculative-${key}`, value);
  }
  assertCalibration('speculative-zero-pollution', 'zero-pollution', () => {
    assertZeroPollution({ commits: 1, versionAfter: 2, versionBefore: 1 });
  });
  assertCalibration('speculative-reference-text', 'reference-text', () => {
    assertReferenceText('wrong', 'expected');
  });
  assertCalibration(
    'speculative-conflict-detection',
    'conflict-detection',
    () => {
      assertConflictStatus('active', 'stale', 'corrupted-conflict');
    }
  );
  assertCalibration('speculative-o1-work-count', 'o1-work-count', () => {
    assertO1DirtyKeys(50, 50);
  });
}

console.log(
  `speculative-invariants ok (${casesRun} cases, mode=${isLight ? 'light' : 'full'})`
);
