import assert from 'node:assert/strict';

import {
  hasEditorHistorySessionFlushOwners,
  withPreFlushedEditorHistorySession,
} from '../src/core/public-state';
import { History, history } from '../src/history/index';
import {
  createEditor,
  createEditorView,
  createSensitivityLens,
  defineEffect,
  defineLens,
  definePlugin,
  defineStateField,
  type EditorEffectHistoryReplayResult,
  EditorLensError,
  type HistorySettlement,
} from '../src/index';
import { assertCalibration, assertReached } from './oracle-assertions';

const args = process.argv.slice(2);
const light = args.includes('--light');
const caseArg = args.find((arg) => arg.startsWith('--case='))?.slice(7);

const reached = new Set<string>();
const markReached = (id: string) => {
  reached.add(id);
};

const paragraph = (text: string, extra: Record<string, unknown> = {}) => ({
  children: [{ text }],
  type: 'paragraph',
  ...extra,
});

const readBlockText = (editor: ReturnType<typeof createEditor>, index = 0) => {
  const block = editor.read.children()[index] as
    | { children?: Array<{ text?: string }> }
    | undefined;

  return block?.children?.[0]?.text ?? '';
};

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });

  return { promise, reject, resolve };
};

const settleResult = async (
  result: ReturnType<ReturnType<typeof createEditor>['api']['history']['undo']>
) => (result.status === 'pending' ? await result.settled : result);

type CaseEntry = Readonly<{
  id: string;
  run: () => Promise<void> | void;
}>;

const cases: CaseEntry[] = [
  {
    id: 'lens-confinement-oracle',
    run: async () => {
      const pushEffect = defineEffect<string>({
        history: 'push',
        invert: (v) => v,
        key: 'history-inv.push',
      });
      const pushField = defineStateField<string>({
        effect: pushEffect,
        history: 'push',
        initial: () => '',
        key: 'history-inv.push-field',
        reduce: (prev, effect) =>
          effect.type === pushEffect ? (effect.value as string) : prev,
      });
      const pushPlugin = definePlugin('historyInvPush', {
        stateFields: [pushField],
      });
      const sessionEffect = defineEffect<string>({
        history: 'session',
        invert: (v) => v,
        key: 'history-inv.session',
      });

      const editor = createEditor({
        initialValue: [
          paragraph('Public', {
            id: 'blk-pub',
            sensitivity: { level: 'public' },
          }),
          paragraph('Secret', {
            id: 'blk-sec',
            sensitivity: { level: 'restricted' },
          }),
        ],
        plugins: [pushPlugin, history()],
      });

      const denyLens = createEditorView(editor, {
        lens: defineLens({
          blocks: {
            where: (block) =>
              (block as { sensitivity?: { level?: string } }).sensitivity
                ?.level === 'public',
          },
          stateFields: 'deny',
        }),
      });
      const publicSensitivityLens = createEditorView(editor, {
        lens: createSensitivityLens({ clearance: { level: 'public' } }),
      });

      // 1. Root records public edit, secret edit, push-effect edit, and root session step.
      const pendingRootGate =
        deferred<EditorEffectHistoryReplayResult<string>>();
      let blockRootSession = false;

      editor.api.history.register(sessionEffect, {
        replay: (value) =>
          blockRootSession
            ? pendingRootGate.promise
            : { status: 'applied', value },
      });

      // Reference oracle tracks exact visible entries for publicSensitivityLens.
      const oracleVisibleIds: string[] = [];

      // Public edit by viewer (visible).
      publicSensitivityLens.update(
        { author: 'viewer', history: 'new-batch', origin: 'viewer-ui' },
        (tx) => {
          tx.text.insert(' 1', { at: { offset: 6, path: [0, 0] } });
        }
      );
      oracleVisibleIds.unshift(
        editor.read.history.entries('undo')[0]?.id ?? ''
      );

      // Secret edit by viewer on restricted block (hidden, same author!).
      editor.update(
        { author: 'viewer', history: 'new-batch', origin: 'admin-override' },
        (tx) => {
          tx.text.insert(' X', { at: { offset: 6, path: [1, 0] } });
        }
      );

      // Push-effect edit by agent on public block (blocked on stateFields: 'deny').
      editor.update(
        { author: 'agent', history: 'new-batch', origin: 'agent-meta' },
        (tx) => {
          tx.setField(pushField, 'v1');
          tx.text.insert('!', { at: { offset: 8, path: [0, 0] } });
        }
      );
      oracleVisibleIds.unshift(
        editor.read.history.entries('undo')[0]?.id ?? ''
      );

      // Root session step (hidden from lenses).
      assert.deepEqual(editor.api.history.record(sessionEffect, 'root-step'), {
        status: 'recorded',
      });

      // INV-1a: History.toJSON(lens) MUST stay empty and never exfiltrate or crash.
      const denyJson = History.toJSON(denyLens);
      const sensJson = History.toJSON(publicSensitivityLens);

      assert.equal(denyJson.undos.length, 0);
      assert.equal(denyJson.redos.length, 0);
      assert.equal(sensJson.undos.length, 0);
      assert.equal(sensJson.redos.length, 0);
      markReached('lens:toJSON-confined');

      // INV-1b: tx.history.restore through a lens MUST throw EditorLensError and never wipe root history.
      const emptyDecoded = History.fromJSON(editor, denyJson);
      const rootCountBefore = editor.read.history().undos.length;

      assert.throws(() => {
        denyLens.update((tx) => {
          tx.history.restore(emptyDecoded);
        });
      }, EditorLensError);
      assert.equal(editor.read.history().undos.length, rootCountBefore);
      markReached('lens:restore-rejected');

      // INV-1c: revert on stateFields: 'deny' lens MUST block push-effect batches.
      assert.deepEqual(
        denyLens.api.history.revert(
          { author: 'agent', kind: 'author' },
          { revertAuthor: 'lens-revert' }
        ),
        { reason: 'read-only', status: 'blocked' }
      );
      assert.equal(editor.read.getField(pushField), 'v1');
      markReached('lens:revert-blocks-push-effects');

      // INV-1d: read.history.entries / hasUndo(filter) MUST agree with lens.api.history.undo(filter).
      // 'viewer' has 1 hidden edit at index 2 and 1 visible edit at index 3.
      assert.equal(
        publicSensitivityLens.read.history.hasUndo({ authors: ['viewer'] }),
        true
      );
      const visibleViewerEntries = publicSensitivityLens.read.history.entries(
        'undo',
        { authors: ['viewer'] }
      );

      assert.equal(visibleViewerEntries.length, 1);
      assert.equal(visibleViewerEntries[0]?.id, oracleVisibleIds.at(-1));
      assert.deepEqual(
        publicSensitivityLens.api.history.undo({ authors: ['viewer'] }),
        { status: 'applied' }
      );
      assert.equal(readBlockText(editor, 0), 'Public!');
      assert.equal(readBlockText(editor, 1), 'Secret X');
      // After undoing the sole visible viewer edit, hasUndo and undo(filter) both report empty.
      assert.equal(
        publicSensitivityLens.read.history.hasUndo({ authors: ['viewer'] }),
        false
      );
      assert.deepEqual(
        publicSensitivityLens.api.history.undo({ authors: ['viewer'] }),
        { status: 'empty' }
      );
      markReached('lens:read-replay-parity');

      // INV-1e: Post-record reclassification (public -> restricted) MUST hide deeper entries.
      publicSensitivityLens.update(
        { author: 'reclass', history: 'new-batch' },
        (tx) => {
          tx.text.insert(' Z', { at: { offset: 7, path: [0, 0] } });
        }
      );
      assert.equal(
        publicSensitivityLens.read.history.hasUndo({ authors: ['reclass'] }),
        true
      );
      // Owner reclassifies blk-pub to restricted in a newer edit, pushing reclass deeper.
      editor.update({ author: 'admin', history: 'new-batch' }, (tx) => {
        tx.nodes.set({ sensitivity: { level: 'restricted' } }, { at: [0] });
      });
      assert.equal(
        publicSensitivityLens.read.history.hasUndo({ authors: ['reclass'] }),
        false
      );
      assert.deepEqual(
        publicSensitivityLens.read.history.entries('undo', {
          authors: ['reclass'],
        }),
        []
      );
      assert.deepEqual(
        publicSensitivityLens.api.history.undo({ authors: ['reclass'] }),
        { status: 'empty' }
      );
      // Restore blk-pub sensitivity so root session step is testable next.
      editor.update({ history: 'skip' }, (tx) => {
        tx.nodes.set({ sensitivity: { level: 'public' } }, { at: [0] });
      });
      markReached('lens:reclassification-hides-deeper-entries');

      // INV-1f: lens.read.history.pending() MUST NOT leak root's pending session replay.
      blockRootSession = true;
      assert.deepEqual(editor.api.history.record(sessionEffect, 'root-pend'), {
        status: 'recorded',
      });
      const pendingRes = editor.api.history.undo();

      assert.equal(pendingRes.status, 'pending');
      assert.equal(editor.read.history.pending(), 'undo');
      assert.equal(publicSensitivityLens.read.history.pending(), null);
      pendingRootGate.resolve({ status: 'applied', value: 'root-pend' });
      await settleResult(pendingRes);
      assert.equal(editor.read.history.pending(), null);
      markReached('lens:pending-confined');

      editor.destroy();
    },
  },
  {
    id: 'session-owners-and-flush',
    run: () => {
      const effectA = defineEffect<string>({
        history: 'session',
        invert: (v) => v,
        key: 'history-inv.owner-a',
      });
      const effectB = defineEffect<string>({
        history: 'session',
        invert: (v) => v,
        key: 'history-inv.owner-b',
      });
      const errors: unknown[] = [];
      const editor = createEditor({
        initialValue: [paragraph('Base')],
        lifecycleErrorSink: (event) => {
          errors.push(event.cause);
        },
        plugins: [history()],
      });

      const order: string[] = [];
      let flushCount = 0;

      const d1 = editor.api.history.register(effectA, {
        replay: (v) => {
          order.push(`first:${v}`);
          return { status: 'applied', value: v };
        },
      });
      const d2 = editor.api.history.register(effectA, {
        flush: () => {
          flushCount += 1;
          // Re-entrant undo during flush must return busy.
          assert.deepEqual(editor.api.history.undo(), { status: 'busy' });
        },
        replay: (v) => {
          order.push(`second:${v}`);
          return { status: 'applied', value: v };
        },
      });
      const dErr = editor.api.history.register(effectB, {
        flush: () => {
          throw new Error('flush-boom');
        },
      });

      assert.equal(hasEditorHistorySessionFlushOwners(editor), true);
      assert.deepEqual(editor.api.history.record(effectA, 'x'), {
        status: 'recorded',
      });

      // Single-pass pre-flush runs flush() exactly once even when nested undo runs.
      const res = withPreFlushedEditorHistorySession(editor, 'undo', () =>
        editor.api.history.undo()
      );

      assert.deepEqual(res, { status: 'applied' });
      assert.equal(flushCount, 1);
      assert.deepEqual(order, ['second:x']);
      assert.equal(errors.length, 1);
      markReached('owners:single-pass-flush-and-lifo');

      // Disposing second token falls back to first token; idempotent dispose is safe.
      d2();
      d2();
      dErr();
      assert.equal(hasEditorHistorySessionFlushOwners(editor), false);
      assert.deepEqual(editor.api.history.redo(), { status: 'applied' });
      assert.deepEqual(order, ['second:x', 'first:x']);

      // Collision check rejects distinct descriptor with same key.
      const duplicateKeyEffect = defineEffect<string>({
        history: 'session',
        invert: (v) => v,
        key: 'history-inv.owner-a',
      });

      assert.throws(() => {
        editor.api.history.register(duplicateKeyEffect, {
          replay: (v) => ({ status: 'applied', value: v }),
        });
      }, /already registered/);

      d1();
      // Once all tokens dispose, replacement descriptor with the same key is admitted.
      const dDup = editor.api.history.register(duplicateKeyEffect, {
        replay: (v) => ({ status: 'applied', value: v }),
      });

      dDup();
      markReached('owners:dispose-and-readmit');
      editor.destroy();
    },
  },
  {
    id: 'skip-cascade-match-entry',
    run: () => {
      const sess = defineEffect<string>({
        history: 'session',
        invert: (v) => v,
        key: 'history-inv.skip-sess',
      });
      const errors: unknown[] = [];
      const editor = createEditor({
        initialValue: [
          paragraph('Public', {
            id: 'p-pub',
            sensitivity: { level: 'public' },
          }),
          paragraph('Secret', {
            id: 'p-sec',
            sensitivity: { level: 'restricted' },
          }),
        ],
        lifecycleErrorSink: (event) => {
          errors.push(event.cause);
        },
        plugins: [history()],
      });

      // INV-3a: matchEntry MUST be evaluated at index === 0 even with onMissingParent: 'skip'.
      editor.update({ author: 'alice', history: 'new-batch' }, (tx) => {
        tx.text.insert(' A', { at: { offset: 6, path: [0, 0] } });
      });

      let matchCalls = 0;
      const blockedAtZero = editor.api.history.undo({
        authors: ['alice'],
        matchEntry: () => {
          matchCalls += 1;
          return false;
        },
        onMissingParent: 'skip',
      });

      assert.deepEqual(blockedAtZero, {
        reason: 'outside-scope',
        status: 'blocked',
      });
      assert.equal(matchCalls, 1);
      assert.equal(readBlockText(editor, 0), 'Public A');
      markReached('matchEntry:enforced-at-index-0-skip-mode');

      // INV-3b: matchEntry MUST NOT be called on lens-hidden head entries (zero side-channel oracle).
      const publicLens = createEditorView(editor, {
        lens: createSensitivityLens({ clearance: { level: 'public' } }),
      });

      editor.update({ author: 'admin', history: 'new-batch' }, (tx) => {
        tx.text.insert(' S', { at: { offset: 6, path: [1, 0] } });
      });

      let lensMatchCalls = 0;

      assert.deepEqual(
        publicLens.api.history.undo({
          matchEntry: () => {
            lensMatchCalls += 1;
            return true;
          },
        }),
        { reason: 'read-only', status: 'blocked' }
      );
      assert.equal(lensMatchCalls, 0);
      markReached('matchEntry:zero-oracle-on-hidden-lens');

      // INV-3c: Malformed ownerResult MUST fail closed via lifecycleErrorSink (never push undefined batch).
      let mode: 'malformed' | 'skip-cascade' | 'skip-stop' = 'malformed';
      const dispose = editor.api.history.register(sess, {
        replay: () => {
          if (mode === 'malformed') {
            return {
              status: 'bogus',
            } as unknown as EditorEffectHistoryReplayResult<string>;
          }
          if (mode === 'skip-stop') {
            return { cascade: false, reason: 'timeout', status: 'skipped' };
          }
          return { reason: 'stale', status: 'skipped' };
        },
      });

      assert.deepEqual(editor.api.history.record(sess, 'bad-step'), {
        status: 'recorded',
      });
      assert.deepEqual(editor.api.history.undo(), { status: 'failed' });
      assert.equal(errors.length, 1);
      assert.equal(editor.read.history().redos.length, 0);
      markReached('session:malformed-result-fails-closed');

      // INV-3d: skipped with cascade: false drops the step without cascading; cascade: true re-checks matchEntry.
      mode = 'skip-stop';
      assert.deepEqual(editor.api.history.undo(), { status: 'empty' });
      assert.equal(readBlockText(editor, 1), 'Secret S');

      mode = 'skip-cascade';
      assert.deepEqual(editor.api.history.record(sess, 's1'), {
        status: 'recorded',
      });
      assert.deepEqual(editor.api.history.record(sess, 's2'), {
        status: 'recorded',
      });

      const seenEffects: number[] = [];
      const stoppedOnCascade = editor.api.history.undo({
        matchEntry: (entry) => {
          seenEffects.push(entry.effects.length);
          // Allow session steps (effects.length > 0), block underlying document step.
          return entry.effects.length > 0;
        },
      });

      assert.deepEqual(stoppedOnCascade, {
        reason: 'outside-scope',
        status: 'blocked',
      });
      // Evaluated s2 (skip), s1 (skip), then blocked on doc step underneath.
      assert.deepEqual(seenEffects, [1, 1, 0]);
      assert.equal(readBlockText(editor, 1), 'Secret S');
      markReached('session:cascade-rechecks-matchEntry');

      dispose();
      editor.destroy();
    },
  },
  {
    id: 'first-write-state-machine',
    run: async () => {
      const sess = defineEffect<string>({
        history: 'session',
        invert: (v) => v,
        key: 'history-inv.fw',
      });
      const editor = createEditor({
        initialValue: [paragraph('Init')],
        plugins: [history()],
      });

      const replayGate = deferred<EditorEffectHistoryReplayResult<string>>();

      editor.api.history.register(sess, {
        replay: async (value, ctx) => {
          const fw = await ctx.firstWrite?.catch(() => null);

          if (fw?.status === 'skipped') return { status: 'skipped' };
          return replayGate.promise;
        },
      });

      // Push two document steps, undo one so redos has 1 entry.
      editor.update({ history: 'new-batch' }, (tx) => {
        tx.text.insert(' 1', { at: { offset: 4, path: [0, 0] } });
      });
      editor.update({ history: 'new-batch' }, (tx) => {
        tx.text.insert(' 2', { at: { offset: 6, path: [0, 0] } });
      });
      assert.deepEqual(editor.api.history.undo(), { status: 'applied' });
      assert.equal(editor.read.history.hasRedo(), true);

      // Record with firstWrite that will settle `{ status: 'skipped', cascade: false }` while undo waits.
      const fw1 = deferred<EditorEffectHistoryReplayResult<string>>();

      assert.deepEqual(
        editor.api.history.record(sess, 'w1', { firstWrite: fw1.promise }),
        { status: 'recorded' }
      );
      // Frozen redo: hasRedo() is false, redo() is busy, History.toJSON omits frozen redo.
      assert.equal(editor.read.history.hasRedo(), false);
      assert.deepEqual(editor.api.history.redo(), { status: 'busy' });
      assert.equal(History.toJSON(editor).redos.length, 0);

      const waitingUndo1 = editor.api.history.undo();

      assert.equal(waitingUndo1.status, 'pending');
      fw1.resolve({ cascade: false, reason: 'stale', status: 'skipped' });
      const outcome1 = await settleResult(waitingUndo1);

      assert.deepEqual(outcome1, { status: 'empty' });
      // Underlying 'Init 1' was NOT cascaded because cascade: false!
      assert.equal(readBlockText(editor, 0), 'Init 1');
      // Redo thawed after withdrawal!
      assert.equal(editor.read.history.hasRedo(), true);
      markReached('firstWrite:skipped-no-cascade');

      // Now record with firstWrite settling `{ status: 'skipped' }` (default cascade: true) while undo waits.
      const fw2 = deferred<EditorEffectHistoryReplayResult<string>>();

      assert.deepEqual(
        editor.api.history.record(sess, 'w2', { firstWrite: fw2.promise }),
        { status: 'recorded' }
      );
      const waitingUndo2 = editor.api.history.undo();

      assert.equal(waitingUndo2.status, 'pending');
      fw2.resolve({ reason: 'stale', status: 'skipped' });
      const outcome2 = await settleResult(waitingUndo2);

      // Withdrew w2 AND cascaded to undo 'Init 1' -> 'Init'!
      assert.deepEqual(outcome2, { status: 'applied' });
      assert.equal(readBlockText(editor, 0), 'Init');
      markReached('firstWrite:skipped-cascades');

      editor.destroy();
    },
  },
  {
    id: 'calibration',
    run: () => {
      // Prove our oracle catches corrupted observations.
      assertCalibration('lens-toJSON-leak-detected', 'INV-1a', () => {
        const fakeToJsonUndos = 2;

        if (fakeToJsonUndos !== 0) {
          throw new Error('INV-1a: lens History.toJSON leaked root undos');
        }
      });
      assertCalibration('matchEntry-bypass-detected', 'INV-3a', () => {
        const fakeMatchCalls = 0;

        if (fakeMatchCalls !== 1) {
          throw new Error('INV-3a: matchEntry bypassed at index 0');
        }
      });
      assertCalibration(
        'firstWrite-skipped-conflation-detected',
        'INV-4',
        () => {
          const fakeOutcome: HistorySettlement = {
            reason: 'stale',
            status: 'blocked',
          };

          if (fakeOutcome.status !== 'applied') {
            throw new Error('INV-4: firstWrite skipped conflated with blocked');
          }
        }
      );
      markReached('calibration:all-laws');
    },
  },
];

const selected = caseArg ? cases.filter((c) => c.id === caseArg) : cases;

if (selected.length === 0) {
  throw new Error(`Unknown history-invariants case: ${caseArg}`);
}

for (const entry of selected) {
  await entry.run();
}

if (!caseArg) {
  const expected = [
    'lens:toJSON-confined',
    'lens:restore-rejected',
    'lens:revert-blocks-push-effects',
    'lens:read-replay-parity',
    'lens:reclassification-hides-deeper-entries',
    'lens:pending-confined',
    'owners:single-pass-flush-and-lifo',
    'owners:dispose-and-readmit',
    'matchEntry:enforced-at-index-0-skip-mode',
    'matchEntry:zero-oracle-on-hidden-lens',
    'session:malformed-result-fails-closed',
    'session:cascade-rechecks-matchEntry',
    'firstWrite:skipped-no-cascade',
    'firstWrite:skipped-cascades',
    'calibration:all-laws',
  ];

  for (const id of expected) {
    assertReached(id, reached.has(id));
  }
}

console.log(
  `history-invariants passed (${selected.length} cases, ${reached.size} witnesses${light ? ', --light' : ''})`
);
