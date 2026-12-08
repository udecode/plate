/**
 * Zero-baseline formal invariant checker for the `transactions` scope:
 *   1. Sub-quadratic multi-step `ChangeDraft` composition work-count law
 *      (`tx.blocks.set`, `tx.blocks.toggle`, `tx.nodes.replace` inside one
 *      `editor.update` compose lazily via balanced reduction instead of O(N^2)
 *      per-step accumulation).
 *   2. Post-commit observer isolation (`subscribeNodeChange`,
 *      `subscribeTextChange`, plugin `on.nodeChange`/`on.textChange` set
 *      snapshots, lens change subscribers, and `subscribeOwnViewReadOnlyChange`
 *      isolate throws to `lifecycleErrorSink` without skipping remaining
 *      observers).
 *   3. Post-publication observer durability when a post-publish guard throws
 *      after commit (caller still receives the throw while `subscribeCommit`,
 *      `afterCommit`, and `subscribeEditorTextChange` drain for the committed
 *      revision), plus `ChangeDraft.changeRevision` continuity across
 *      `commitRecordedDraft` builder replacement and `changeBeforeLastStep()`
 *      settlement-split preservation.
 *   4. `editor.can` dry-run boundary sealing (returns `false` on `DocumentView`
 *      both via `docView.can` and direct `runEditorCan`, rejects
 *      `tx.plugins.reconfigure` while keeping `tx.plugins.has`, rejects live
 *      un-staged `openSpeculativeLane` / `revise` / `abort` / `flush` while
 *      keeping `{ tx }`-staged calls isolated, and emits zero commits or
 *      listener notifications).
 *   5. `EditorCorrectionTransaction` surface sealing (`tx.value` is read-only
 *      with no `.replace`, and `plugins`/`records`/`roots`/`afterCommit` are
 *      absent at runtime).
 *   6. Nested command-frame `inCommandFrame` integrity and `allowTxOnly`
 *      propagation in live frames vs stripping in pure `state.transaction`.
 *   7. Named-root `EditorView` `tx.value.replace` 4-arm selection root
 *      normalization parity (`text`, `node`, `grid`, `multi-range`, and plain
 *      `Range`) via shared `normalizeSelectionRoot`.
 *
 * Run:
 *   pnpm check:transactions-invariants
 *   pnpm check:transactions-invariants --light
 *   pnpm check:transactions-invariants --case='<id>'
 */
import assert from 'node:assert/strict';

import { createAuthoredPlugin } from '../src/authored/authored';
import { RootChange } from '../src/core/change/root-change';
import {
  isInCommandFrame,
  runInEditorCommandFrame,
} from '../src/core/command-frame';
import { getEditorCommitRest } from '../src/core/commit';
import { setEditorLifecycleErrorSink } from '../src/core/lifecycle-error';
import {
  subscribeEditorNodeChange,
  subscribeEditorTextChange,
} from '../src/core/plugin-registry';
import {
  registerEditorTransactionGuard,
  runEditorCan,
} from '../src/core/transaction-runner';
import { getActiveUpdateView } from '../src/core/transaction-view';
import {
  setEditorReadOnly,
  subscribeOwnViewReadOnlyChange,
} from '../src/core/view-state';
import { history } from '../src/history/history-plugin';
import {
  createEditor,
  createEditorView,
  defineCommand,
  defineLens,
  definePlugin,
  definePluginCompartment,
  openSpeculativeLane,
  schema,
  SelectionApi,
} from '../src/index';
import type { EditorLifecycleError } from '../src/interfaces/editor';
import type { Element } from '../src/interfaces/element';
import { assertCalibration, assertReached } from './oracle-assertions';

const args = process.argv.slice(2);
const isLight = args.includes('--light');
const caseArg = args.find((arg) => arg.startsWith('--case='));
const selectedCase = caseArg ? caseArg.slice('--case='.length) : null;

const p = (text: string, extra: Record<string, unknown> = {}): Element => ({
  ...extra,
  children: [{ text }],
  type: 'paragraph',
});

type CaseEntry = Readonly<{
  id: string;
  light: boolean;
  run: () => void;
}>;

const assertSubquadraticComposeWork = (
  smallSections: number,
  mediumSections: number
) => {
  const ratio = mediumSections / Math.max(1, smallSections);

  assert.ok(
    ratio < 8,
    `LAW[TX-SCALE-001]: Expected sub-quadratic section copy scaling from 200 to 1000 tx.blocks.set writes (<8x), got ${ratio.toFixed(2)}x (${smallSections} -> ${mediumSections})`
  );
  assert.ok(
    mediumSections < 100_000,
    `LAW[TX-SCALE-001]: Expected <100,000 compose sections for 1000 tx.blocks.set writes, got ${mediumSections}`
  );
};

const assertCorrectionTxSealed = (rawTx: object, rawValue: unknown) => {
  assert.equal(
    typeof rawValue,
    'function',
    'LAW[TX-CORR-001]: correction tx.value must remain callable'
  );
  assert.equal(
    'replace' in (rawValue as Record<string, unknown>),
    false,
    'LAW[TX-CORR-001]: correction tx.value must not expose .replace at runtime'
  );
  for (const forbidden of [
    'plugins',
    'records',
    'roots',
    'afterCommit',
    'effects',
    'annotations',
    'command',
  ]) {
    assert.equal(
      forbidden in rawTx,
      false,
      `LAW[TX-CORR-001]: correction tx must not expose "${forbidden}"`
    );
  }
};

const measureMultiBlockSetWork = (blockCount: number) => {
  let composeCalls = 0;
  let composeSections = 0;
  const composeDescriptor = Object.getOwnPropertyDescriptor(
    RootChange.prototype,
    'compose'
  );

  assert.ok(composeDescriptor && typeof composeDescriptor.value === 'function');
  const originalCompose = composeDescriptor.value as (
    this: RootChange,
    other: RootChange,
    source?: unknown
  ) => RootChange;

  Object.defineProperty(RootChange.prototype, 'compose', {
    ...composeDescriptor,
    value(this: RootChange, other: RootChange, source?: unknown) {
      composeCalls += 1;
      composeSections += this.sections.length + other.sections.length;

      return Reflect.apply(originalCompose, this, [other, source]);
    },
  });

  try {
    const initialValue = Array.from({ length: blockCount }, (_, index) =>
      p(`block ${index}`)
    );
    const editor = createEditor({ initialValue });
    let appliedCount = 0;
    let noopCount = 0;

    editor.update((tx) => {
      for (let index = 0; index < blockCount; index += 1) {
        if (tx.blocks.set({ align: 'center' }, { at: [index] })) {
          appliedCount += 1;
        }
      }
      if (!tx.blocks.set({ align: 'center' }, { at: [0] })) {
        noopCount += 1;
      }
    });

    assert.equal(appliedCount, blockCount);
    assert.equal(noopCount, 1);
    const children = editor.read.children();

    assert.equal(children.length, blockCount);
    assert.equal((children[0] as Record<string, unknown>).align, 'center');
    assert.equal(
      (children[blockCount - 1] as Record<string, unknown>).align,
      'center'
    );

    return { composeCalls, composeSections };
  } finally {
    Object.defineProperty(RootChange.prototype, 'compose', composeDescriptor);
  }
};

const cases: readonly CaseEntry[] = [
  {
    id: 'multi-step-subquadratic-composition',
    light: true,
    run: () => {
      const small = measureMultiBlockSetWork(200);
      const medium = measureMultiBlockSetWork(1000);

      assertReached(
        'multi-step-subquadratic-composition:compose-ran',
        small.composeCalls > 0 && medium.composeCalls > 0
      );
      assertSubquadraticComposeWork(
        small.composeSections,
        medium.composeSections
      );

      if (!isLight) {
        const large = measureMultiBlockSetWork(2000);
        const largeRatio =
          large.composeSections / Math.max(1, medium.composeSections);

        assert.ok(
          largeRatio < 2.6,
          `LAW[TX-SCALE-001]: Expected O(N log N) scaling from 1000 to 2000 writes (<2.6x), got ${largeRatio.toFixed(2)}x (${medium.composeSections} -> ${large.composeSections})`
        );
      }

      // Verify boolean change reporting for tx.blocks.toggle and tx.nodes.replace
      const editor = createEditor({ initialValue: [p('alpha'), p('beta')] });
      let toggledOn = false;
      let replaced = false;

      editor.update((tx) => {
        toggledOn = tx.blocks.toggle({ type: 'quote' }, { at: [0] });
        replaced = tx.nodes.replace(p('gamma'), { at: [1] });
      });

      assert.equal(toggledOn, true);
      assert.equal(replaced, true);
      assert.equal((editor.read.children()[0] as Element).type, 'quote');
      assert.equal(editor.read.text.string([1]), 'gamma');
    },
  },
  {
    id: 'post-commit-observer-isolation',
    light: true,
    run: () => {
      const errors: EditorLifecycleError[] = [];
      let secondPluginNodeSaw = 0;
      let secondPluginTextSaw = 0;

      const pluginA = definePlugin('observerA', {
        on: {
          nodeChange: () => {
            throw new Error('plugin-node-boom');
          },
          textChange: () => {
            throw new Error('plugin-text-boom');
          },
        },
      });
      const pluginB = definePlugin('observerB', {
        on: {
          nodeChange: () => {
            secondPluginNodeSaw += 1;
          },
          textChange: () => {
            secondPluginTextSaw += 1;
          },
        },
      });

      const editor = createEditor({
        initialValue: [p('hello'), p('world')],
        plugins: [pluginA, pluginB],
      });

      setEditorLifecycleErrorSink(editor, (err) => {
        errors.push(err);
      });

      let secondSubNodeSaw = 0;
      let secondSubTextSaw = 0;

      const offNode1 = subscribeEditorNodeChange(editor, () => {
        throw new Error('sub-node-boom');
      });
      const offNode2 = subscribeEditorNodeChange(editor, () => {
        secondSubNodeSaw += 1;
      });
      const offText1 = subscribeEditorTextChange(editor, () => {
        throw new Error('sub-text-boom');
      });
      const offText2 = subscribeEditorTextChange(editor, () => {
        secondSubTextSaw += 1;
      });

      // Lens subscriber isolation across multi-node changes
      const lens = defineLens({
        blocks: {
          where: () => true,
        },
      });
      const lensView = createEditorView(editor, { lens });
      let lensNodeCalls = 0;
      const offLensNode = subscribeEditorNodeChange(lensView, () => {
        lensNodeCalls += 1;
        if (lensNodeCalls === 1) {
          throw new Error('lens-node-boom');
        }
      });
      let lensTextCalls = 0;
      const offLensText = subscribeEditorTextChange(lensView, () => {
        lensTextCalls += 1;
        if (lensTextCalls === 1) {
          throw new Error('lens-text-boom');
        }
      });

      let secondReadOnlySubSaw = 0;
      const offRo1 = subscribeOwnViewReadOnlyChange(editor, () => {
        throw new Error('readonly-sub-boom');
      });
      const offRo2 = subscribeOwnViewReadOnlyChange(editor, () => {
        secondReadOnlySubSaw += 1;
      });

      try {
        editor.update((tx) => {
          tx.blocks.set({ align: 'right' }, { at: [0] });
          tx.blocks.set({ align: 'right' }, { at: [1] });
          tx.text.insert('!', { at: { offset: 5, path: [0, 0] } });
          tx.text.insert('?', { at: { offset: 5, path: [1, 0] } });
        });

        setEditorReadOnly(editor, true);
        setEditorReadOnly(editor, false);

        assert.ok(
          secondPluginNodeSaw > 0,
          'LAW[TX-OBS-001]: Second plugin nodeChange listener must still run'
        );
        assert.ok(
          secondPluginTextSaw > 0,
          'LAW[TX-OBS-001]: Second plugin textChange listener must still run'
        );
        assert.ok(
          secondSubNodeSaw > 0,
          'LAW[TX-OBS-001]: Second subscribeNodeChange callback must still run after first throws'
        );
        assert.ok(
          secondSubTextSaw > 0,
          'LAW[TX-OBS-001]: Second subscribeTextChange callback must still run after first throws'
        );
        assert.ok(
          lensNodeCalls >= 2,
          `LAW[TX-OBS-001]: Lens subscribeNodeChange must continue across changed nodes after throwing on first (got ${lensNodeCalls})`
        );
        assert.ok(
          lensTextCalls >= 2,
          `LAW[TX-OBS-001]: Lens subscribeTextChange must continue across changed text nodes after throwing on first (got ${lensTextCalls})`
        );
        assert.equal(
          secondReadOnlySubSaw,
          2,
          'LAW[TX-OBS-001]: Second own-readOnly subscriber must still run after first throws'
        );

        const phases = new Set(
          errors.map((err) => ('source' in err ? err.source : err.phase))
        );

        assert.ok(
          phases.has('node-change-listener'),
          'LAW[TX-OBS-001]: node-change-listener error must reach lifecycleErrorSink'
        );
        assert.ok(
          phases.has('text-change-listener'),
          'LAW[TX-OBS-001]: text-change-listener error must reach lifecycleErrorSink'
        );
        assert.ok(
          phases.has('commit-listener'),
          'LAW[TX-OBS-001]: readOnly subscriber error must reach lifecycleErrorSink'
        );
      } finally {
        offNode1();
        offNode2();
        offText1();
        offText2();
        offLensNode();
        offLensText();
        offRo1();
        offRo2();
      }
    },
  },
  {
    id: 'post-publication-observer-durability',
    light: true,
    run: () => {
      const editor = createEditor({
        initialValue: [p('start')],
      });

      const observedCommits: number[] = [];
      let observedAfterCommit = 0;
      let observedTextChange = 0;
      const offCommit = editor.subscribeCommit((commit) => {
        observedCommits.push(commit.version);
      });
      const offText = subscribeEditorTextChange(editor, () => {
        observedTextChange += 1;
      });
      const releaseGuard = registerEditorTransactionGuard(editor, () => () => {
        throw new Error('post-publish-guard-boom');
      });

      try {
        assert.throws(() => {
          editor.update((tx, ctx) => {
            tx.text.insert('+', { at: { offset: 5, path: [0, 0] } });
            ctx.afterCommit(() => {
              observedAfterCommit += 1;
            });
          });
        }, /post-publish-guard-boom/);

        // Document committed; observers must still drain for the committed revision
        assert.equal(editor.read.text.string([0]), 'start+');
        assert.equal(
          observedCommits.length,
          1,
          'LAW[TX-COMMIT-001]: subscribeCommit must drain even when post-publish guard throws'
        );
        assert.equal(
          observedAfterCommit,
          1,
          'LAW[TX-COMMIT-001]: afterCommit must drain for committed revision'
        );
        assert.ok(
          observedTextChange > 0,
          'LAW[TX-COMMIT-001]: subscribeEditorTextChange must drain for committed revision'
        );
      } finally {
        releaseGuard();
        offText();
        offCommit();
      }

      // Verify changeRevision continuity across commitRecordedDraft builder replacement
      const sideCmd = defineCommand('sideInsert');
      let firedSide = false;
      const sidePlugin = definePlugin('sideInsertPlugin', {
        commands: ({ handle }) => [
          handle(sideCmd, ({ state }) =>
            state.transaction((tx) => {
              tx.text.insert('!', { at: { offset: 2, path: [0, 0] } });
            })
          ),
        ],
        on: {
          transactionChange: ({ tx }) => {
            if (!firedSide) {
              firedSide = true;
              tx.command(sideCmd);
            }
          },
        },
      });
      const authored = createAuthoredPlugin({ authorId: 'alice' });
      const revEditor = createEditor({
        initialValue: [p('alpha'), p('beta'), p('gamma')],
        plugins: [authored, sidePlugin],
      });
      const proposing = createEditorView(revEditor, {
        authored: { intent: 'propose' },
        authorId: 'alice',
      });

      // Seed a pending deletion so proposing command frames replace snapshot.builder
      proposing.update((tx) => {
        tx.text.delete({
          at: {
            anchor: { offset: 0, path: [1, 0] },
            focus: { offset: 1, path: [1, 0] },
          },
        });
      });

      let setReturned = false;

      proposing.update((tx) => {
        tx.blocks.set({ align: 'left' }, { at: [1] });
        tx.blocks.set({ align: 'right' }, { at: [2] });
        firedSide = false;
        setReturned = tx.blocks.set({ align: 'center' }, { at: [0] });
      });

      assert.equal(
        firedSide,
        true,
        'LAW[TX-REV-001]: transactionChange side command must have fired during tx.blocks.set'
      );
      assert.equal(
        setReturned,
        true,
        'LAW[TX-REV-001]: tx.blocks.set must return true even when commitRecordedDraft replaces snapshot.builder mid-call'
      );
      assert.ok(
        revEditor.read.text.string([0]).includes('!'),
        'LAW[TX-REV-001]: side command insertion must have landed'
      );

      // Verify empty commitRecordedDraft with !resumes preserves baseline changeRevision (no false true)
      const selOnlyCmd = defineCommand('sideSelectOnly');
      let selCmdRan = false;
      const selOnlyPlugin = definePlugin('sideSelectOnlyPlugin', {
        commands: ({ handle }) => [
          handle(selOnlyCmd, ({ state }) =>
            state.transaction((tx) => {
              tx.selection.set({ offset: 0, path: [0, 0] });
            })
          ),
        ],
        on: {
          transactionChange: ({ tx }) => {
            if (!selCmdRan) {
              selCmdRan = true;
              tx.command(selOnlyCmd);
            }
          },
        },
      });
      const emptyFrameEditor = createEditor({
        initialValue: [p('alpha'), p('beta')],
        plugins: [createAuthoredPlugin({ authorId: 'alice' }), selOnlyPlugin],
      });
      const emptyProposing = createEditorView(emptyFrameEditor, {
        authored: { intent: 'propose' },
        authorId: 'alice',
      });

      emptyProposing.update((tx) => {
        tx.text.delete({
          at: {
            anchor: { offset: 0, path: [1, 0] },
            focus: { offset: 1, path: [1, 0] },
          },
        });
      });

      let replaceReturned = true;

      emptyProposing.update((tx) => {
        selCmdRan = true;
        tx.text.insert('X', { at: { offset: 0, path: [0, 0] } });
        tx.text.delete({
          at: {
            anchor: { offset: 0, path: [0, 0] },
            focus: { offset: 1, path: [0, 0] },
          },
        });
        const currentNode = tx.nodes.get([0])?.[0];

        assert.ok(currentNode);
        selCmdRan = false;
        replaceReturned = tx.nodes.replace(currentNode as Element, { at: [0] });
      });

      assert.equal(
        selCmdRan,
        true,
        'LAW[TX-REV-002]: selection-only command must have run inside empty recorded frame'
      );
      assert.equal(
        replaceReturned,
        false,
        'LAW[TX-REV-002]: empty commitRecordedDraft must preserve baseline changeRevision and return false on no-op replace'
      );

      // Verify changeBeforeLastStep preserves settlement split when followed by a plain mutation
      const splitEditor = createEditor({
        initialValue: [
          {
            children: [
              { text: 'AA' },
              {
                authored: [
                  { at: 1, author: 'erin', change: 'erin:1', kind: 'delete' },
                ],
                text: 'B',
              },
            ],
            type: 'paragraph',
          },
          p('remove-me'),
        ],
        plugins: [createAuthoredPlugin({ authorId: 'dan', intent: 'edit' })],
      });

      splitEditor.update((tx) => {
        (
          tx as unknown as {
            authored: { decide: (decision: unknown) => void };
          }
        ).authored.decide({
          action: 'accept',
          changes: (
            splitEditor.read as unknown as {
              authored: { changes: () => { items: unknown[] } };
            }
          ).authored.changes().items,
        });
        tx.nodes.remove({ at: [1] });
      });
      const splitCommit = splitEditor.read.lastCommit();

      assert.ok(
        splitCommit && getEditorCommitRest(splitCommit) !== null,
        'LAW[TX-SPLIT-001]: changeBeforeLastStep must preserve settlement split across subsequent writes'
      );
    },
  },
  {
    id: 'editor-can-dry-run-isolation',
    light: true,
    run: () => {
      const slot = definePluginCompartment('canSlot');
      const pluginV1 = definePlugin('canV1', {});
      const pluginV2 = definePlugin('canV2', {});
      const editor = createEditor({
        initialValue: [p('hello')],
        plugins: [slot.of(pluginV1)],
      });

      let commits = 0;
      const offCommit = editor.subscribeCommit(() => {
        commits += 1;
      });

      try {
        // DocumentView returns false
        const docView = createEditorView(editor, {
          document: { children: [p('doc')] },
        });

        assert.equal(
          docView.can((tx) => {
            tx.text.insert('!', { at: { offset: 0, path: [0, 0] } });
          }),
          false,
          'LAW[TX-CAN-001]: DocumentView editor.can must return false'
        );
        assert.equal(
          runEditorCan(docView, (tx) => {
            tx.text.insert('!', { at: { offset: 0, path: [0, 0] } });
          }),
          false,
          'LAW[TX-CAN-001]: direct runEditorCan(docView) must return false'
        );

        // tx.plugins.has works, tx.plugins.reconfigure throws inside editor.can
        let sawHas = false;

        assert.throws(
          () => {
            editor.can((tx) => {
              const rawTx = tx as unknown as {
                plugins: {
                  has: (name: string) => boolean;
                  reconfigure: (c: unknown, p: unknown) => void;
                };
              };

              sawHas = rawTx.plugins.has('canV1');
              rawTx.plugins.reconfigure(slot, pluginV2);
            });
          },
          /Cannot reconfigure plugins inside editor\.can/,
          'LAW[TX-CAN-002]: tx.plugins.reconfigure must throw inside editor.can'
        );
        assert.equal(sawHas, true);

        // Live un-staged speculative mutations throw inside editor.can
        const lane = openSpeculativeLane(editor, {
          anchor: { at: { offset: 5, path: [0, 0] }, kind: 'point' },
          hypothesisTail: ' world',
          scheduler: 'sync',
        });

        assert.throws(
          () => {
            editor.can(() => {
              openSpeculativeLane(editor, {
                anchor: { at: { offset: 0, path: [0, 0] }, kind: 'point' },
                hypothesisTail: 'leak',
              });
            });
          },
          /Cannot open a live speculative lane inside editor\.can without \{ tx \}/,
          'LAW[TX-CAN-003]: un-staged openSpeculativeLane must throw inside editor.can'
        );

        assert.throws(
          () => {
            editor.can(() => {
              lane.revise({ hypothesisTail: 'leak' });
            });
          },
          /Cannot revise a live speculative lane inside editor\.can without \{ tx \}/,
          'LAW[TX-CAN-003]: un-staged lane.revise must throw inside editor.can'
        );

        assert.throws(
          () => {
            editor.can(() => {
              lane.abort();
            });
          },
          /Cannot abort a live speculative lane inside editor\.can without \{ tx \}/,
          'LAW[TX-CAN-003]: un-staged lane.abort must throw inside editor.can'
        );

        assert.throws(
          () => {
            editor.can(() => {
              lane.flush();
            });
          },
          /Cannot flush a live speculative lane inside editor\.can/,
          'LAW[TX-CAN-003]: lane.flush must throw inside editor.can'
        );

        // { tx }-staged speculative calls inside editor.can stay isolated & discarded
        const canStaged = editor.can((tx) => {
          lane.revise({ hypothesisTail: ' dry' }, { tx });
          lane.abort({ tx });
          tx.text.insert('!', { at: { offset: 5, path: [0, 0] } });
        });

        assert.equal(canStaged, true);
        assert.equal(lane.snapshot().status, 'active');
        assert.equal(lane.snapshot().hypothesisTail, ' world');
        assert.equal(editor.read.text.string([0]), 'hello');
        assert.equal(commits, 0);
        lane.abort();
      } finally {
        offCommit();
      }
    },
  },
  {
    id: 'correction-view-surface-sealing',
    light: true,
    run: () => {
      let checkedCorrection = false;
      const inspectorPlugin = definePlugin('correctionInspector', {
        corrections: [
          {
            event: 'content',
            query: { type: 'paragraph' },
            correct: ({ tx }) => {
              checkedCorrection = true;
              assertCorrectionTxSealed(tx, tx.value);
              assert.ok(
                Array.isArray(tx.value().children),
                'LAW[TX-CORR-001]: correction tx.value() must read draft value'
              );
            },
          },
        ],
      });

      const editor = createEditor({
        initialValue: [p('hello')],
        plugins: [inspectorPlugin],
      });

      editor.update((tx) => {
        tx.text.insert('!', { at: { offset: 5, path: [0, 0] } });
      });

      assertReached('correction-view-surface-sealing:ran', checkedCorrection);
    },
  },
  {
    id: 'nested-command-frame-flag-integrity',
    light: true,
    run: () => {
      const outerCmd = defineCommand('nestedOuter');
      let sawInFrameInsideOuter = false;
      let nestedReturn: boolean | null = true;
      let sawInFrameAfterInner = false;
      let sawInFrameInsideCommand = false;
      let sawHistoryTxOnlyInsideFrame = false;

      const cmdPlugin = definePlugin('nestedFrameTest', {
        commands: ({ handle }) => [
          handle(outerCmd, ({ state }) => {
            sawInFrameInsideCommand = isInCommandFrame(editor);

            return state.transaction((tx) => {
              tx.text.insert('A', { at: { offset: 0, path: [0, 0] } });
              const historyGroup = (
                tx as unknown as { history?: { newBatch?: unknown } }
              ).history;

              sawHistoryTxOnlyInsideFrame =
                typeof historyGroup?.newBatch === 'function';
            });
          }),
        ],
      });

      const authored = createAuthoredPlugin({ authorId: 'alice' });
      const editor = createEditor({
        initialValue: [p('hello')],
        plugins: [history(), authored, cmdPlugin],
      });

      // Pure state.transaction strips txOnly history controls
      const specSawNewBatch = editor.read((state) => {
        let hasNewBatch = false;

        state.transaction((tx) => {
          const historyGroup = (
            tx as unknown as { history?: { newBatch?: unknown } }
          ).history;

          hasNewBatch = typeof historyGroup?.newBatch === 'function';
        });

        return hasNewBatch;
      });

      assert.equal(
        specSawNewBatch,
        false,
        'LAW[TX-FRAME-001]: pure state.transaction must strip txOnly methods'
      );

      // Seed a pending authored deletion so projected != stored and suggesting commands enter a command frame
      const suggesting = createEditorView(editor, {
        authored: { intent: 'propose' },
        authorId: 'alice',
      });

      suggesting.update((tx) => {
        tx.text.delete({
          at: {
            anchor: { offset: 0, path: [0, 0] },
            focus: { offset: 1, path: [0, 0] },
          },
        });
      });

      // Verify nested runInEditorCommandFrame skips re-framing cleanly, propagates allowTxOnly, and restores outer inCommandFrame
      suggesting.update(() => {
        runInEditorCommandFrame(editor, () => () => {
          sawInFrameInsideOuter = isInCommandFrame(editor);
          const frameTx = getActiveUpdateView(editor) as unknown as {
            history?: { newBatch?: unknown };
          };

          sawHistoryTxOnlyInsideFrame =
            typeof frameTx.history?.newBatch === 'function';
          nestedReturn = runInEditorCommandFrame(editor, () => () => true);
          sawInFrameAfterInner = isInCommandFrame(editor);

          return true;
        });
      });

      assert.equal(
        sawInFrameInsideOuter,
        true,
        'LAW[TX-FRAME-002]: outer suggesting frame sets inCommandFrame=true'
      );
      assert.equal(
        sawHistoryTxOnlyInsideFrame,
        true,
        'LAW[TX-FRAME-001]: live command frame must retain txOnly methods like tx.history.newBatch'
      );
      assert.equal(
        nestedReturn,
        null,
        'LAW[TX-FRAME-002]: nested runInEditorCommandFrame returns null without clobbering outer frame'
      );
      assert.equal(
        sawInFrameAfterInner,
        true,
        'LAW[TX-FRAME-002]: inCommandFrame must stay true after nested attempt'
      );
      assert.equal(
        isInCommandFrame(editor),
        false,
        'LAW[TX-FRAME-002]: inCommandFrame must be false after outer update exits'
      );

      // Verify pure state.transaction inside a suggesting command still strips txOnly
      sawHistoryTxOnlyInsideFrame = true;
      suggesting.update((tx) => {
        tx.command(outerCmd);
      });
      assert.equal(
        sawInFrameInsideCommand,
        true,
        'LAW[TX-FRAME-002]: command handler inside suggesting update runs in command frame'
      );
      assert.equal(
        sawHistoryTxOnlyInsideFrame,
        false,
        'LAW[TX-FRAME-001]: pure state.transaction inside command handler must still strip txOnly methods'
      );
    },
  },
  {
    id: 'view-replace-value-four-arm-selection',
    light: true,
    run: () => {
      const gridSchemaPlugin = definePlugin('sidebarGridSchema', {
        schema: {
          elements: {
            paragraph: schema.element.textBlock(),
            table: {
              content: schema.content.types(['row'], {
                default: { type: 'row' },
                min: 1,
              }),
              structure: { kind: 'grid', role: 'grid' },
            },
            row: {
              content: schema.content.types(['cell'], {
                default: { type: 'cell' },
                min: 1,
              }),
              structure: { kind: 'grid', role: 'row' },
            },
            cell: {
              content: schema.content.types(['paragraph'], {
                default: { type: 'paragraph' },
                min: 1,
              }),
              structure: { kind: 'grid', role: 'cell' },
            },
          },
          root: schema.content.types(['paragraph', 'table'], {
            default: { type: 'paragraph' },
            min: 1,
          }),
          roots: {
            sidebar: schema.content.types(['paragraph', 'table'], {
              default: { type: 'paragraph' },
              min: 1,
            }),
          },
        },
      });
      const tableNode: Element = {
        type: 'table',
        children: [
          {
            type: 'row',
            children: [
              { type: 'cell', children: [p('c00')] },
              { type: 'cell', children: [p('c01')] },
            ],
          },
        ],
      };
      const editor = createEditor({
        initialValue: {
          children: [p('main')],
          roots: { sidebar: [p('side'), tableNode] },
        },
        plugins: [gridSchemaPlugin],
      });
      const sidebar = createEditorView(editor, { root: 'sidebar' });

      // 1. TextSelection
      sidebar.update((tx) => {
        tx.value.replace({
          children: [p('side1'), tableNode],
          selection: SelectionApi.text({
            anchor: { offset: 1, path: [0, 0] },
            focus: { offset: 3, path: [0, 0] },
          }),
        });
      });
      const textSel = sidebar.read.selection.value();

      assert.ok(textSel && SelectionApi.isText(textSel));
      assert.equal(textSel.anchor.root, 'sidebar');
      assert.equal(textSel.focus.root, 'sidebar');

      // 2. NodeSelection
      sidebar.update((tx) => {
        tx.value.replace({
          children: [p('side2'), tableNode],
          selection: SelectionApi.nodes([[0]], { mode: 'block' }),
        });
      });
      const nodeSel = sidebar.read.selection.value();

      assert.ok(nodeSel && SelectionApi.isNode(nodeSel));
      assert.equal(nodeSel.root, 'sidebar');

      // 3. GridCellSelection
      sidebar.update((tx) => {
        tx.value.replace({
          children: [p('side3'), tableNode],
          selection: SelectionApi.grid({
            anchorCellPath: [1, 0, 0],
            focusCellPath: [1, 0, 1],
          }),
        });
      });
      const gridSel = sidebar.read.selection.value();

      assert.ok(gridSel && SelectionApi.isGrid(gridSel));
      assert.equal(gridSel.root, 'sidebar');

      // 4. MultiRangeSelection (including overwriting a foreign explicit root)
      sidebar.update((tx) => {
        tx.value.replace({
          children: [p('side4'), tableNode],
          selection: SelectionApi.multiRange([
            {
              anchor: { offset: 0, path: [0, 0], root: 'otherRoot' },
              focus: { offset: 2, path: [0, 0], root: 'otherRoot' },
            },
            {
              anchor: { offset: 0, path: [1, 0, 0, 0, 0], root: 'otherRoot' },
              focus: { offset: 1, path: [1, 0, 0, 0, 0], root: 'otherRoot' },
            },
          ]),
        });
      });
      const multiSel = sidebar.read.selection.value();

      assert.ok(multiSel && SelectionApi.isMultiRange(multiSel));
      assert.equal(multiSel.ranges[0].anchor.root, 'sidebar');
      assert.equal(multiSel.ranges[1].focus.root, 'sidebar');

      // 5. Plain Range (no `kind` discriminant)
      sidebar.update((tx) => {
        tx.value.replace({
          children: [p('side5'), tableNode],
          selection: {
            anchor: { offset: 0, path: [0, 0] },
            focus: { offset: 4, path: [0, 0] },
          } as unknown as ReturnType<typeof SelectionApi.text>,
        });
      });
      const plainSel = sidebar.read.selection.value();

      assert.ok(plainSel && SelectionApi.isText(plainSel));
      assert.equal(plainSel.anchor.root, 'sidebar');
      assert.equal(plainSel.focus.root, 'sidebar');
    },
  },
  {
    id: 'calibration',
    light: true,
    run: () => {
      assertCalibration('tx-scale-threshold', 'TX-SCALE-001', () => {
        assertSubquadraticComposeWork(80_794, 2_003_994);
      });
      assertCalibration('tx-corr-replace-ban', 'TX-CORR-001', () => {
        const leakyValue = Object.assign(() => ({ children: [] }), {
          replace: () => {},
        });

        assertCorrectionTxSealed({ value: leakyValue }, leakyValue);
      });
    },
  },
];

const selected = cases.filter(
  (entry) =>
    (selectedCase ? entry.id === selectedCase : true) &&
    (!isLight || entry.light)
);

if (selected.length === 0) {
  throw new Error(
    `No transactions-invariants cases matched${selectedCase ? ` --case=${selectedCase}` : ''}.`
  );
}

let passed = 0;

for (const entry of selected) {
  entry.run();
  passed += 1;
}

console.log(
  `transactions-invariants: ${passed}/${selected.length} passed (${isLight ? 'light' : 'full'})`
);
