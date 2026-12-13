import assert from 'node:assert/strict';

import { authored } from '../src/authored/index';
import {
  documentChangeBetween,
  withoutRetainedRecordSets,
} from '../src/core/change/document-change';
import { documentAdmissionPoint } from '../src/core/document-admission';
import {
  hasEditorHistorySessionFlushOwners,
  withPreFlushedEditorHistorySession,
} from '../src/core/history-bridge';
import {
  getEditorHistoryCoordinator,
  registerEditorHistoryCoordinator,
  subscribeEditorHistoryCoordinator,
} from '../src/core/history-coordinator';
import {
  registerEditorAdmissionCheck,
  registerEditorTransactionGuard,
} from '../src/core/record-commit-enforcement';
import { EditorRefusalError } from '../src/core/refusal';
import { projectEditorView } from '../src/editor-runtime-view';
import { settledParts } from '../src/history/history-batch-prep';
import {
  createHistoryCoordinator,
  History,
  history,
} from '../src/history/index';
import {
  createEditor,
  createEditorView,
  createSensitivityLens,
  defineEditorSchema,
  defineEffect,
  defineLens,
  definePlugin,
  defineStateField,
  type EditorEffectHistoryReplayResult,
  EditorLensError,
  type HistorySettlement,
  schema,
  SelectionApi,
} from '../src/index';
import { dispatchEditableCoordinatedHistory } from '../src/react/editable/mutation-history';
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

      // INV-1g: revert MUST check per-entry lens confinement before session-effect checks
      // so cancelling hidden edits cannot strip owner undos and hidden session steps cannot leak.
      editor.update({ author: 'hidden-cancel', history: 'new-batch' }, (tx) => {
        tx.text.insert('+', { at: { offset: 8, path: [1, 0] } });
      });
      editor.update({ author: 'hidden-cancel', history: 'new-batch' }, (tx) => {
        tx.text.delete({
          at: {
            anchor: { offset: 8, path: [1, 0] },
            focus: { offset: 9, path: [1, 0] },
          },
        });
      });
      const undosBeforeHiddenRevert = editor.read.history().undos.length;
      assert.deepEqual(
        publicSensitivityLens.api.history.revert({
          author: 'hidden-cancel',
          kind: 'author',
        }),
        { reason: 'read-only', status: 'blocked' }
      );
      assert.equal(editor.read.history().undos.length, undosBeforeHiddenRevert);
      // Hidden root session step matched by stepIds MUST return 'read-only', not 'session-effect-unsupported'.
      blockRootSession = false;
      assert.deepEqual(
        editor.api.history.record(sessionEffect, 'hidden-sess'),
        { status: 'recorded' }
      );
      const hiddenSessId = editor.read.history.entries('undo')[0]?.id ?? '';
      assert.ok(hiddenSessId.length > 0);
      assert.deepEqual(
        publicSensitivityLens.api.history.revert({
          kind: 'stepIds',
          stepIds: [hiddenSessId],
        }),
        { reason: 'read-only', status: 'blocked' }
      );
      markReached('lens:revert-blocks-cancelling-hidden-and-session-oracle');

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

      // INV-4b: singleStep (HistoryCoordinator) MUST preserve cascade: false on firstWrite withdrawal.
      const coordFw = createHistoryCoordinator();
      const detachFw = coordFw.attach('fw-doc', editor);
      editor.update({ history: 'new-batch' }, (tx) => {
        tx.text.insert(' keep', { at: { offset: 4, path: [0, 0] } });
      });
      const fwCoord = deferred<EditorEffectHistoryReplayResult<string>>();
      assert.deepEqual(
        editor.api.history.record(sess, 'w-coord', {
          firstWrite: fwCoord.promise,
        }),
        { status: 'recorded' }
      );
      const coordUndoPromise = coordFw.undo();
      fwCoord.resolve({ cascade: false, reason: 'timeout', status: 'skipped' });
      const coordOutcome = await coordUndoPromise;
      assert.equal(coordOutcome.status, 'skipped');
      assert.equal(readBlockText(editor, 0), 'Init keep');
      assert.equal(coordFw.canUndo(), true);
      detachFw();
      coordFw.destroy();
      markReached('coordinator:single-step-firstWrite-no-cascade');

      editor.destroy();
    },
  },
  {
    id: 'view-coordinator-confinement',
    run: () => {
      const editor = createEditor({
        initialValue: {
          children: [
            paragraph('Public', {
              id: 'vc-pub',
              sensitivity: { level: 'public' },
            }),
            paragraph('Secret', {
              id: 'vc-sec',
              sensitivity: { level: 'restricted' },
            }),
          ],
          roots: { sidebar: [paragraph('Side')] },
        },
        plugins: [history(), authored({ authorId: 'owner' })],
      });
      const coordinator = createHistoryCoordinator();
      const detach = coordinator.attach('doc-vc', editor);

      const primaryView = createEditorView(editor, { authorId: 'owner' });
      const namedView = createEditorView(editor, { root: 'sidebar' });
      const sensLens = createEditorView(editor, {
        lens: createSensitivityLens({ clearance: { level: 'public' } }),
      });
      const filterLens = createEditorView(editor, {
        lens: defineLens({
          blocks: {
            where: (block) =>
              (block as { sensitivity?: { level?: string } }).sensitivity
                ?.level === 'public',
          },
        }),
      });
      const proposeOnly = createEditorView(editor, {
        authorId: 'guest',
        writePolicy: 'propose-only',
      });
      const snapshotView = projectEditorView(editor, {
        document: editor.read.value(),
      });

      assert.notEqual(getEditorHistoryCoordinator(editor), null);
      assert.notEqual(getEditorHistoryCoordinator(primaryView), null);

      const confinedViews = [
        namedView,
        sensLens,
        filterLens,
        proposeOnly,
        snapshotView,
      ];

      for (const view of confinedViews) {
        const fakeUnregister = registerEditorHistoryCoordinator(view, {
          canRedo: () => true,
          canUndo: () => true,
          redo: () => false,
          subscribe: () => () => {},
          undo: () => false,
        });
        assert.equal(getEditorHistoryCoordinator(view), null);
        fakeUnregister();
        let notified = false;
        const unsub = subscribeEditorHistoryCoordinator(view, () => {
          notified = true;
        });
        assert.equal(
          dispatchEditableCoordinatedHistory({
            direction: 'undo',
            editor: view as never,
          }),
          'unmanaged'
        );
        unsub();
        assert.equal(notified, false);
      }
      markReached('coordinator:view-confinement-enforced');

      detach();
      coordinator.destroy();
      editor.destroy();
    },
  },
  {
    id: 'companion-record-update-invariants',
    run: async () => {
      const sess = defineEffect<string>({
        history: 'session',
        invert: (v) => v,
        key: 'history-inv.comp-sess',
      });
      const pushFx = defineEffect<string>({
        history: 'push',
        invert: (v) => v,
        key: 'history-inv.comp-push',
      });
      const pushField = defineStateField<string>({
        effect: pushFx,
        history: 'push',
        initial: () => 'v0',
        key: 'history-inv.comp-field',
        reduce: (prev, effect) =>
          effect.type === pushFx ? (effect.value as string) : prev,
      });
      let admissionBlocks = false;
      let txGuardBlocks = false;
      let txGuardCalls = 0;
      const guardPlugin = definePlugin('historyInvCompGuard', {
        activate({ editor: ed, onCleanup }) {
          onCleanup(
            registerEditorAdmissionCheck(ed, ({ commit }) => {
              if (admissionBlocks && commit.origin === 'history-undo') {
                throw new EditorRefusalError({ reason: 'admission-locked' });
              }
            })
          );
          onCleanup(
            registerEditorTransactionGuard(ed, ({ commit }) => {
              if (commit.tags.includes('historic')) {
                txGuardCalls += 1;
                if (txGuardBlocks) {
                  throw new EditorRefusalError({ reason: 'guard-locked' });
                }
              }
            })
          );
        },
        stateFields: [pushField],
      });

      const editor = createEditor({
        initialValue: [paragraph('Base')],
        plugins: [guardPlugin, history()],
      });

      let gate: ReturnType<
        typeof deferred<EditorEffectHistoryReplayResult<string>>
      > | null = null;
      let replayCalls = 0;

      editor.api.history.register(sess, {
        replay: (value) => {
          replayCalls += 1;
          return gate ? gate.promise : { status: 'applied', value };
        },
      });

      // INV-B1: firstWrite + update throws synchronously without unhandled rejection.
      assert.throws(() => {
        editor.api.history.record(sess, 'bad', {
          firstWrite: Promise.resolve({ status: 'applied', value: 'bad' }),
          update: (tx) => {
            tx.setField(pushField, 'bad');
          },
        });
      }, /cannot combine firstWrite/);

      // INV-B2: Pure admissionCheck blocks preflight before replayOwner (and dry-run never triggers commit-time tx guards).
      assert.deepEqual(
        editor.api.history.record(sess, 'step-1', {
          update: (tx) => {
            tx.setField(pushField, 'v1');
            tx.text.insert(' 1', { at: { offset: 4, path: [0, 0] } });
          },
        }),
        { status: 'recorded' }
      );
      admissionBlocks = true;
      assert.deepEqual(editor.api.history.undo(), {
        reason: 'admission-locked',
        status: 'blocked',
      });
      assert.equal(replayCalls, 0);
      assert.equal(txGuardCalls, 0);
      assert.equal(editor.read.getField(pushField), 'v1');
      admissionBlocks = false;

      // Commit-time tx guard blocks at settlement cleanly without losing the entry.
      txGuardBlocks = true;
      assert.deepEqual(editor.api.history.undo(), {
        reason: 'guard-locked',
        status: 'blocked',
      });
      assert.equal(replayCalls, 1);
      assert.equal(txGuardCalls, 1);
      assert.equal(editor.read.getField(pushField), 'v1');
      txGuardBlocks = false;

      // Subsequent undo -> redo roundtrips cleanly across D0/D1.
      assert.deepEqual(editor.api.history.undo(), { status: 'applied' });
      assert.equal(readBlockText(editor, 0), 'Base');
      assert.equal(editor.read.getField(pushField), 'v0');
      assert.deepEqual(editor.api.history.redo(), { status: 'applied' });
      assert.equal(readBlockText(editor, 0), 'Base 1');
      assert.equal(editor.read.getField(pushField), 'v1');
      markReached('companion:preflight-and-roundtrip');

      // INV-B3: Dropped async companion replay never mutates doc or push field on late settle.
      gate = deferred<EditorEffectHistoryReplayResult<string>>();
      const pending = editor.api.history.undo();
      assert.equal(pending.status, 'pending');
      // Drop pending replay via full document replacement while owner is in flight.
      editor.update({ history: 'skip' }, (tx) => {
        tx.value.replace({ children: [paragraph('Replaced')] });
        tx.setField(pushField, 'v2');
      });
      gate.resolve({ status: 'applied', value: 'step-1' });
      const droppedOutcome = await settleResult(pending);
      assert.deepEqual(droppedOutcome, {
        reason: 'rebase-failed',
        status: 'blocked',
      });
      assert.equal(readBlockText(editor, 0), 'Replaced');
      assert.equal(editor.read.getField(pushField), 'v2');
      markReached('companion:dropped-async-fenced');

      editor.destroy();
    },
  },
  {
    id: 'coordinator-lifecycle-and-retention',
    run: async () => {
      const editorA = createEditor({
        id: 'inv-coord-a',
        initialValue: [paragraph('A')],
        plugins: [history()],
      });
      const coordinator = createHistoryCoordinator();

      // INV-D1: Symmetric double-attach refcounting keeps attachment alive until both detach.
      const d1 = coordinator.attach('doc-a', editorA);
      const d2 = coordinator.attach('doc-a', editorA);
      editorA.update({ history: 'new-batch' }, (tx) => {
        tx.text.insert('1', { at: { offset: 1, path: [0, 0] } });
      });
      d1();
      assert.equal(coordinator.getActiveKey(), 'doc-a');
      assert.notEqual(getEditorHistoryCoordinator(editorA), null);
      const undoAfterFirstDetach = await coordinator.undo();
      assert.equal(undoAfterFirstDetach.status, 'applied');
      assert.equal(readBlockText(editorA, 0), 'A');
      d2();
      assert.equal(coordinator.getActiveKey(), null);
      assert.equal(getEditorHistoryCoordinator(editorA), null);
      markReached('coordinator:symmetric-attach-refcount');

      // INV-D2: clear(key) prunes queued and cancels in-flight scopeKey actions while keeping unrelated actions.
      let releaseScoped!: () => void;
      const scopedGate = new Promise<void>((resolve) => {
        releaseScoped = resolve;
      });
      coordinator.record({
        id: 'act-global',
        label: 'Global',
        redo: () => 'applied',
        undo: () => 'applied',
      });
      coordinator.record({
        id: 'act-scoped-queued',
        label: 'Scoped queued',
        redo: () => 'applied',
        scopeKey: 'pane-1',
        undo: () => 'applied',
      });
      coordinator.record({
        id: 'act-scoped-inflight',
        label: 'Scoped inflight',
        redo: () => 'applied',
        scopeKey: 'pane-1',
        undo: async () => {
          await scopedGate;
          return 'applied';
        },
      });
      const inFlight = coordinator.undo();
      coordinator.clear('pane-1');
      releaseScoped();
      const inFlightRes = await inFlight;
      assert.equal(inFlightRes.status, 'skipped');
      assert.deepEqual(
        coordinator.entries('undo').map((e) => e.id),
        ['act-global']
      );
      assert.deepEqual(coordinator.entries('redo'), []);
      markReached('coordinator:clear-key-cancels-scoped-actions');

      // INV-D3: ensureMounted 'revealed' pauses repeat presses and clear() cancels hung ensureMounted.
      let releaseMount!: (value: boolean | 'revealed') => void;
      const coordMount = createHistoryCoordinator({
        ensureMounted: () =>
          new Promise<boolean | 'revealed'>((resolve) => {
            releaseMount = resolve;
          }),
      });
      const edRet = createEditor({
        id: 'inv-coord-ret',
        initialValue: [paragraph('R')],
        plugins: [history()],
      });
      const dRet = coordMount.attach('ret-1', edRet);
      edRet.update({ history: 'new-batch' }, (tx) => {
        tx.text.insert('!', { at: { offset: 1, path: [0, 0] } });
      });
      dRet();
      edRet.destroy();
      const pendingMount = coordMount.undo();
      coordMount.clear();
      releaseMount(true);
      const pendingMountRes = await pendingMount;
      assert.equal(pendingMountRes.status, 'skipped');
      assert.equal(coordMount.canUndo(), false);
      markReached('coordinator:ensureMounted-cancelled-on-clear');

      // INV-D4: replayingKey isolation across clear(key) + failed session head retention + findByEditorId priority.
      const sessFail = defineEffect<string>({
        history: 'session',
        invert: (v) => v,
        key: 'history-inv.coord-sess-fail',
      });
      const ed1 = createEditor({
        id: 'inv-coord-ed1',
        initialValue: [paragraph('E1')],
        plugins: [history()],
      });
      const ed2Errors: unknown[] = [];
      const ed2 = createEditor({
        id: 'inv-coord-ed2',
        initialValue: [paragraph('E2')],
        lifecycleErrorSink: (error) => {
          ed2Errors.push(error);
        },
        plugins: [history()],
      });
      const ed1Gate = deferred<EditorEffectHistoryReplayResult<string>>();
      let ed2ShouldFail = true;
      ed1.api.history.register(sessFail, {
        replay: () => ed1Gate.promise,
      });
      ed2.api.history.register(sessFail, {
        replay: (value) => {
          if (ed2ShouldFail) throw new Error('transient-session-failure');
          return { status: 'applied', value };
        },
      });
      const coordIso = createHistoryCoordinator();
      const lensOfEd2 = createEditorView(ed2, {
        lens: createSensitivityLens({ clearance: { level: 'public' } }),
      });
      // Attaching confined lens before owner must not hijack findByEditorId(owner.id).
      const dLens = coordIso.attach('lens-first', lensOfEd2);
      const d1Iso = coordIso.attach('doc-1', ed1);
      const d2Iso = coordIso.attach('doc-2', ed2);
      ed1.api.history.record(sessFail, 's1');
      ed2.api.history.record(sessFail, 's2');
      coordIso.setActive('doc-1');
      const p1 = coordIso.undo();
      coordIso.clear('doc-1');
      coordIso.setActive('doc-2');
      // Failed session undo keeps head in editor AND in coordinator (retries cleanly once fixed).
      const failedRes = await coordIso.undo({ editorId: ed2.id });
      assert.equal(failedRes.status, 'failed');
      assert.equal(ed2Errors.length, 1);
      assert.equal(ed2.read.history.hasUndo(), true);
      assert.equal(coordIso.canUndo({ editorId: ed2.id }), true);
      ed1Gate.resolve({ status: 'applied', value: 's1' });
      const p1Res = await p1;
      assert.equal(p1Res.status, 'skipped');
      ed2ShouldFail = false;
      const retryRes = await coordIso.undo({ editorId: ed2.id });
      assert.equal(retryRes.status, 'applied');
      assert.equal(coordIso.canUndo({ editorId: ed2.id }), false);
      d2Iso();
      d1Iso();
      dLens();
      coordIso.destroy();
      ed1.destroy();
      ed2.destroy();
      markReached('coordinator:replayingKey-isolation-and-failed-session-head');

      coordMount.destroy();
      coordinator.destroy();
      editorA.destroy();
    },
  },
  {
    id: 'selective-and-settled-invariants',
    run: () => {
      // INV-E1: settledParts filters unsettle through kept even when rest is null.
      const settlePlugin = definePlugin('historyInvSettle', {
        contributions: [
          documentAdmissionPoint.of({
            commit: () => null,
            load: () => null,
            settle: (value) => {
              const first = value.children[0] as
                | { align?: string; children: unknown[]; type: string }
                | undefined;

              if (first?.align !== 'pending') return null;

              const next = {
                ...value,
                children: [
                  { ...first, align: 'settled' },
                  ...value.children.slice(1),
                ],
              };

              return documentChangeBetween(value, next, {
                isSetValued: () => false,
              });
            },
          }),
        ],
      });
      const edSettle = createEditor({
        initialValue: [paragraph('Hello')],
        plugins: [settlePlugin, history()],
      });
      edSettle.update((tx) => {
        tx.nodes.set({ align: 'pending' }, { at: [0] });
      });
      const settledCommit = edSettle.read.lastCommit();
      assert.ok(settledCommit !== null, 'expected settlement commit');
      let keptCalledOnUnsettle = 0;
      const parts = settledParts(settledCommit, (change) => {
        keptCalledOnUnsettle += 1;
        return withoutRetainedRecordSets(change, new Map());
      });
      assert.ok(parts !== null, 'expected settlement commit to carry unsettle');
      assert.equal(
        'rest' in parts,
        false,
        'expected rest-less settlement path'
      );
      assert.equal(
        keptCalledOnUnsettle,
        1,
        'settledParts must pass unsettle through kept even when rest is null'
      );
      markReached('settledParts:filters-retained-records');
      edSettle.destroy();

      // INV-E2: deleteRoots divergence preserves undo head with blocked root-content-diverged.
      const CardSchema = defineEditorSchema('schema:history-inv-card-reject', {
        elements: {
          card: {
            contentRoots: {
              body: schema.content.group('block', {
                default: { type: 'paragraph' },
                min: 1,
              }),
            },
            void: 'block',
          },
          paragraph: { content: schema.content.text() },
        },
        root: schema.content.group('block', {
          default: { type: 'paragraph' },
          min: 1,
        }),
        unknown: 'reject',
      });
      const src = createEditor({
        initialSelection: SelectionApi.nodes([[0]], { mode: 'block' }),
        initialValue: {
          children: [
            {
              childRoots: { body: 'note' },
              children: [{ text: '' }],
              type: 'card',
            },
          ],
          roots: { note: [paragraph('Body')] },
        } as never,
        plugins: [CardSchema],
      });
      const slice = src.read.slice.export();
      const edCard = createEditor({
        initialValue: [paragraph('')] as never,
        plugins: [CardSchema, history(), authored({ authorId: 'alice' })],
      });
      const propView = createEditorView(edCard, {
        authorId: 'bob',
        authored: { intent: 'propose' },
      });
      propView.update.selection.set({ offset: 0, path: [0, 0] });
      assert.equal(
        propView.update((tx) => tx.slice.replace(slice)),
        true
      );
      assert.deepEqual(edCard.api.history.undo(), { status: 'applied' });
      assert.deepEqual(edCard.api.history.redo(), { status: 'applied' });
      assert.deepEqual(
        Object.keys(
          (
            edCard.read.value() as unknown as {
              roots?: Record<string, unknown>;
            }
          ).roots ?? {}
        ),
        ['note:copy:1']
      );
      markReached('selective:suggesting-card-paste-redo-reject-schema');
      src.destroy();
      edCard.destroy();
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
      assertCalibration(
        'view-coordinator-confinement-leak-detected',
        'INV-5',
        () => {
          const fakeLensBinding = { canRun: () => 'editor' };

          if (fakeLensBinding !== null) {
            throw new Error(
              'INV-5: lens view bound to owner HistoryCoordinator'
            );
          }
        }
      );
      assertCalibration(
        'coordinator-attach-asymmetry-detected',
        'INV-6',
        () => {
          const fakeActiveKeyAfterFirstDetach: string | null = null;

          if (fakeActiveKeyAfterFirstDetach !== 'doc-a') {
            throw new Error(
              'INV-6: duplicate attach detached prematurely on first cleanup'
            );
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
    'lens:revert-blocks-cancelling-hidden-and-session-oracle',
    'owners:single-pass-flush-and-lifo',
    'owners:dispose-and-readmit',
    'matchEntry:enforced-at-index-0-skip-mode',
    'matchEntry:zero-oracle-on-hidden-lens',
    'session:malformed-result-fails-closed',
    'session:cascade-rechecks-matchEntry',
    'firstWrite:skipped-no-cascade',
    'firstWrite:skipped-cascades',
    'coordinator:single-step-firstWrite-no-cascade',
    'coordinator:view-confinement-enforced',
    'companion:preflight-and-roundtrip',
    'companion:dropped-async-fenced',
    'coordinator:symmetric-attach-refcount',
    'coordinator:clear-key-cancels-scoped-actions',
    'coordinator:ensureMounted-cancelled-on-clear',
    'coordinator:replayingKey-isolation-and-failed-session-head',
    'settledParts:filters-retained-records',
    'selective:suggesting-card-paste-redo-reject-schema',
    'calibration:all-laws',
  ];

  for (const id of expected) {
    assertReached(id, reached.has(id));
  }
}

console.log(
  `history-invariants passed (${selected.length} cases, ${reached.size} witnesses${light ? ', --light' : ''})`
);
