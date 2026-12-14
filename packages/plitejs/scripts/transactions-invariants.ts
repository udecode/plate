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
import { defineLiveCommand } from '../src/core/command-definition';
import { runInEditorCommandFrame } from '../src/core/command-frame';
import { getEditorCommitRest } from '../src/core/commit';
import { runEditorCan } from '../src/core/editor-can';
import {
  getRuntimeActiveTransaction,
  getRuntimeActiveUpdateView,
} from '../src/core/editor-runtime';
import {
  registerEditorHistoryCoordinator,
  subscribeEditorHistoryCoordinator,
} from '../src/core/history-coordinator';
import { setEditorLifecycleErrorSink } from '../src/core/lifecycle-error';
import { isInCommandFrame } from '../src/core/owner-store';
import {
  subscribeEditorNodeChange,
  subscribeEditorTextChange,
} from '../src/core/plugin-registry';
import { registerEditorTransactionGuard } from '../src/core/record-commit-enforcement';
import { EditorRecordConstraintError } from '../src/core/record-constraints';
import {
  EditorRefusalError,
  subscribeEditorRefusals,
} from '../src/core/refusal';
import { setTargetRuntime } from '../src/core/target-runtime';
import { withTransactionDocumentChangeObserver } from '../src/core/transaction-step';
import {
  getActiveEditorTransaction,
  getActiveUpdateView,
} from '../src/core/transaction-view';
import { hasBookmarksIn, mapBookThroughStep } from '../src/core/view-carets';
import { mountViewPeer } from '../src/core/view-mount';
import {
  setEditorReadOnly,
  subscribeOwnViewReadOnlyChange,
} from '../src/core/view-state';
import {
  listenEditorDOMScope,
  notifyEditorDOMScopeListeners,
} from '../src/dom/plugin/dom-root-runtime';
import {
  publishDropIndicator,
  subscribeDropIndicator,
} from '../src/dom/utils/drop-indicator';
import { linearHistory } from '../src/history';
import { history } from '../src/history/history-plugin';
import {
  createEditor,
  createEditorView,
  defineCommand,
  defineEffect,
  defineIndex,
  defineLens,
  definePlugin,
  definePluginCompartment,
  defineStateField,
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

const measureMultiBlockSetWork = (
  blockCount: number,
  withCorePlugin = false
) => {
  let composeCalls = 0;
  let composeSections = 0;
  let bareCopyWork = 0;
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

  const telemetrySym = Symbol.for('editor.activeTelemetryWorkCounter');
  const prevCounter = (globalThis as Record<PropertyKey, unknown>)[
    telemetrySym
  ];

  (globalThis as Record<PropertyKey, unknown>)[telemetrySym] = (
    index: number,
    amount = 1
  ) => {
    if (index === 0) bareCopyWork += amount;
  };

  try {
    const initialValue = Array.from({ length: blockCount }, (_, index) =>
      p(`block ${index}`)
    );
    const editor = withCorePlugin
      ? createEditor({ initialValue })
      : createEditor({
          initialValue,
          plugins: [linearHistory()],
        });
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

    return { bareCopyWork, composeCalls, composeSections };
  } finally {
    if (prevCounter === undefined) {
      delete (globalThis as Record<PropertyKey, unknown>)[telemetrySym];
    } else {
      (globalThis as Record<PropertyKey, unknown>)[telemetrySym] = prevCounter;
    }
    Object.defineProperty(RootChange.prototype, 'compose', composeDescriptor);
  }
};

const cases: readonly CaseEntry[] = [
  {
    id: 'multi-step-subquadratic-composition',
    light: true,
    run: () => {
      // Bare kernel createEditor({ initialValue }) must stay O(N), not O(N^2).
      const smallBare = measureMultiBlockSetWork(200, false);
      const mediumBare = measureMultiBlockSetWork(1000, false);

      assertReached(
        'multi-step-subquadratic-composition:bare-work-measured',
        smallBare.bareCopyWork > 0 && mediumBare.bareCopyWork > 0
      );
      assertSubquadraticComposeWork(
        smallBare.bareCopyWork,
        mediumBare.bareCopyWork
      );

      // Core RootChange composition must also stay sub-quadratic.
      const small = measureMultiBlockSetWork(200, true);
      const medium = measureMultiBlockSetWork(1000, true);

      assertReached(
        'multi-step-subquadratic-composition:compose-ran',
        small.composeCalls > 0 && medium.composeCalls > 0
      );
      assertSubquadraticComposeWork(
        small.composeSections,
        medium.composeSections
      );

      if (!isLight) {
        const largeBare = measureMultiBlockSetWork(2000, false);
        const largeBareRatio =
          largeBare.bareCopyWork / Math.max(1, mediumBare.bareCopyWork);

        assert.ok(
          largeBareRatio < 2.6,
          `LAW[TX-SCALE-001]: Expected O(N) bare kernel scaling from 1000 to 2000 writes (<2.6x), got ${largeBareRatio.toFixed(2)}x (${mediumBare.bareCopyWork} -> ${largeBare.bareCopyWork})`
        );

        const large = measureMultiBlockSetWork(2000, true);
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
    id: 'nested-live-command-rollback-and-coalesced-isolation',
    light: true,
    run: () => {
      const probeEffect = defineEffect<string>({ key: 'probe.cancel' });
      const cancellingLiveCmd = defineLiveCommand('test.cancelLive', {
        plan: () => (tx) => {
          tx.text.insert('CANCELLED', { at: { offset: 0, path: [0, 0] } });
          tx.tags.add('history-skip');
          tx.effects.emit(probeEffect, 'should-rollback');
          return false;
        },
      });
      const pluginChanges: string[] = [];
      const observerChanges: string[] = [];
      const watcherPlugin = definePlugin('watcher', {
        effectTypes: [probeEffect],
        on: {
          transactionChange: ({ after }) => {
            pluginChanges.push(
              after.children[0].children
                .map((c) => ('text' in c ? c.text : ''))
                .join('')
            );
          },
        },
      });
      const editor = createEditor({
        initialValue: [p('hello')],
        plugins: [watcherPlugin],
      });

      // Top-level cancelling live command leaves doc untouched and emits zero listeners
      const topResult = editor.update.command(cancellingLiveCmd);

      assert.equal(topResult, false);
      assert.equal(editor.read.text.string([0]), 'hello');
      assert.deepEqual(pluginChanges, []);

      // Nested cancelling live command rolls back its partial writes and never leaks observers
      let nestedResult: boolean | undefined;
      let sawHistorySkipAfterRollback = false;
      let effectsAfterRollback = -1;

      editor.update((tx) => {
        withTransactionDocumentChangeObserver(
          editor,
          ({ after }) => {
            observerChanges.push(
              after.children[0].children
                .map((c) => ('text' in c ? c.text : ''))
                .join('')
            );
          },
          () => {
            tx.text.insert('!', { at: { offset: 5, path: [0, 0] } });
            nestedResult = tx.command(cancellingLiveCmd);
            sawHistorySkipAfterRollback = tx.tags.has('history-skip');
            effectsAfterRollback = tx.effects.all().length;
          }
        );
      });

      assert.equal(nestedResult, false);
      assert.equal(editor.read.text.string([0]), 'hello!');
      assert.equal(sawHistorySkipAfterRollback, false);
      assert.equal(effectsAfterRollback, 0);
      assert.ok(
        !pluginChanges.some((text) => text.includes('CANCELLED')),
        `LAW[TX-LIVE-ROLLBACK]: plugin transactionChange saw cancelled text: ${pluginChanges.join(', ')}`
      );
      assert.ok(
        !observerChanges.some((text) => text.includes('CANCELLED')),
        `LAW[TX-LIVE-ROLLBACK]: transactionChangeObserver saw cancelled text: ${observerChanges.join(', ')}`
      );
    },
  },
  {
    id: 'command-registry-refusal-and-record-constraint-parity',
    light: true,
    run: () => {
      const refusalCmd = defineCommand('test.refuse', {
        build: () => {
          throw new EditorRefusalError({ kind: 'denied' }, 'refused');
        },
      });
      const constraintCmd = defineCommand('test.constraint', {
        build: () => {
          throw new EditorRecordConstraintError([
            {
              kind: 'required-field',
              message: 'missing field',
              recordId: 'r1',
              recordSet: 'items',
            },
          ]);
        },
      });

      const verifyPath = (
        label: string,
        editor: ReturnType<typeof createEditor>
      ) => {
        const refusals: unknown[] = [];
        const off = subscribeEditorRefusals(editor, (refusal) => {
          refusals.push(refusal);
        });

        try {
          const refusedAnswer = editor.update.command(refusalCmd);

          assert.equal(
            refusedAnswer,
            undefined,
            `LAW[TX-CMD-REFUSAL]: ${label} must return undefined on EditorRefusalError`
          );
          assert.equal(
            refusals.length,
            1,
            `LAW[TX-CMD-REFUSAL]: ${label} must publish refusal`
          );

          assert.throws(
            () => editor.update.command(constraintCmd),
            EditorRecordConstraintError,
            `LAW[TX-CMD-CONSTRAINT]: ${label} must rethrow EditorRecordConstraintError`
          );
        } finally {
          off();
        }
      };

      // 1. Unframed without implicit target
      verifyPath(
        'unframed-no-implicit-target',
        createEditor({ initialValue: [p('hello')] })
      );

      // 2. Unframed with implicit target runtime
      const implicitEditor = createEditor({ initialValue: [p('hello')] });

      setTargetRuntime(implicitEditor, {
        read: () => ({
          kind: 'text',
          anchor: { offset: 0, path: [0, 0] },
          focus: { offset: 0, path: [0, 0] },
        }),
      } as unknown as Parameters<typeof setTargetRuntime>[1]);
      verifyPath('unframed-with-implicit-target', implicitEditor);

      // 3. Framed with authored command document
      const authored = createAuthoredPlugin({
        author: 'alice',
        mode: 'suggesting',
      });

      verifyPath(
        'framed-authored',
        createEditor({ initialValue: [p('hello')], plugins: [authored] })
      );
    },
  },
  {
    id: 'defer-spec-bookmarks-empty-root-bucket',
    light: true,
    run: () => {
      const emptyBucketBook = {
        marks: new Map(),
        nodes: new Map([['main', new Map()]]),
      };

      assert.equal(
        hasBookmarksIn(emptyBucketBook, 'main'),
        false,
        'LAW[TX-BOOK-EMPTY]: empty root bucket in CaretBook.nodes must report no bookmarks'
      );

      let keysCalled = false;
      const mapped = mapBookThroughStep(emptyBucketBook, {
        before: () => {
          throw new Error('should not read before index for empty root bucket');
        },
        deletedRoots: [],
        keys: () => {
          keysCalled = true;
          throw new Error(
            'should not demand deferred runtimeIndexes for empty root bucket'
          );
        },
        map: (selection) => selection,
        roots: [['main', RootChange.empty(0)]],
      });

      assert.equal(keysCalled, false);
      assert.equal(mapped, emptyBucketBook);
    },
  },
  {
    id: 'active-transaction-view-scoping',
    light: true,
    run: () => {
      const editor = createEditor({
        initialValue: {
          children: [
            p('main-keep', { secret: false }),
            p('main-hide', { secret: true }),
          ],
          roots: {
            aside: [p('aside-initial')],
          },
        },
      });
      const asideView = createEditorView(editor, { root: 'aside' });
      const lens = defineLens({
        blocks: {
          where: (block) => !(block as Record<string, unknown>).secret,
        },
      });
      const lensView = createEditorView(editor, { lens });

      let asideRootFromActiveTx: unknown;
      let asideRootFromRuntimeTx: unknown;
      let asideChildrenFromActiveUpdateView = '';
      let lensBlockCountInOwnerUpdate = -1;
      let lensBlockCountInLensUpdate = -1;

      editor.update(() => {
        const activeAside = getActiveEditorTransaction(asideView);
        const runtimeAside = getRuntimeActiveTransaction(asideView);
        const runtimeAsideUpdate = getRuntimeActiveUpdateView(asideView);
        const activeLens = getActiveEditorTransaction(lensView);

        assert.ok(
          activeAside,
          'LAW[TX-VIEW-SCOPE]: active tx for root view must exist'
        );
        assert.ok(
          runtimeAside,
          'LAW[TX-VIEW-SCOPE]: runtime active tx for root view must exist'
        );
        assert.ok(
          runtimeAsideUpdate,
          'LAW[TX-VIEW-SCOPE]: runtime active update view must exist'
        );
        assert.ok(
          activeLens,
          'LAW[TX-VIEW-SCOPE]: active tx for lens view must exist'
        );

        asideRootFromActiveTx = activeAside.view.root();
        asideRootFromRuntimeTx = runtimeAside.view.root();
        asideChildrenFromActiveUpdateView = runtimeAsideUpdate.text.string([0]);
        lensBlockCountInOwnerUpdate = activeLens.children().length;

        activeAside.text.insert('!', { at: { offset: 13, path: [0, 0] } });
      });

      assert.equal(asideRootFromActiveTx, 'aside');
      assert.equal(asideRootFromRuntimeTx, 'aside');
      assert.equal(asideChildrenFromActiveUpdateView, 'aside-initial');
      assert.equal(lensBlockCountInOwnerUpdate, 1);
      assert.equal(editor.read.text.string([0]), 'main-keep');
      assert.equal(asideView.read.text.string([0]), 'aside-initial!');

      lensView.update(() => {
        const activeLens = getActiveUpdateView(lensView);
        const runtimeLens = getRuntimeActiveTransaction(lensView);

        assert.ok(activeLens);
        assert.ok(runtimeLens);
        lensBlockCountInLensUpdate = activeLens.children().length;
        assert.equal(runtimeLens.children().length, 1);
      });

      assert.equal(lensBlockCountInLensUpdate, 1);
    },
  },
  {
    id: 'live-set-listener-isolation',
    light: true,
    run: () => {
      const editor = createEditor({ initialValue: [p('hello')] });
      const errors: EditorLifecycleError[] = [];

      setEditorLifecycleErrorSink(editor, (err) => {
        errors.push(err);
      });

      // 1. mountViewPeer isolates throwing listener and respects re-entrant unsubscribe
      const peerViewA = createEditorView(editor);
      const peerViewB = createEditorView(editor);
      const peerCalls: string[] = [];
      let releaseB: (() => void) | null = null;
      const releaseA = mountViewPeer(peerViewA, () => {
        peerCalls.push('A-throw');
        throw new Error('peer-boom');
      });
      const releaseC = mountViewPeer(peerViewA, (hasPeers) => {
        peerCalls.push(`C:${hasPeers}`);
        releaseB?.();
      });

      releaseB = mountViewPeer(peerViewB, (hasPeers) => {
        peerCalls.push(`B:${hasPeers}`);
      });

      assert.ok(
        peerCalls.includes('A-throw') && peerCalls.includes('C:true'),
        'LAW[TX-OBS-002]: mountViewPeer must isolate throwing listeners and notify remaining listeners'
      );
      releaseA();
      releaseB();
      releaseC();

      // 2. DOM scope listener isolation + re-entrant unsubscribe
      const domCalls: string[] = [];
      let offDom3: (() => void) | null = null;
      const offDom1 = listenEditorDOMScope(editor, () => {
        domCalls.push('dom1');
        offDom3?.();
        throw new Error('dom-scope-boom');
      });
      const offDom2 = listenEditorDOMScope(editor, () => {
        domCalls.push('dom2');
      });

      offDom3 = listenEditorDOMScope(editor, () => {
        domCalls.push('dom3');
      });
      notifyEditorDOMScopeListeners(editor);
      assert.deepEqual(
        domCalls,
        ['dom1', 'dom2'],
        'LAW[TX-OBS-002]: notifyEditorDOMScopeListeners must isolate throws and skip unsubscribed listeners'
      );
      offDom1();
      offDom2();

      // 3. Drop indicator listener isolation + re-entrant unsubscribe
      const dropCalls: string[] = [];
      let offDrop3: (() => void) | null = null;
      const offDrop1 = subscribeDropIndicator(editor, () => {
        dropCalls.push('drop1');
        offDrop3?.();
        throw new Error('drop-boom');
      });
      const offDrop2 = subscribeDropIndicator(editor, () => {
        dropCalls.push('drop2');
      });

      offDrop3 = subscribeDropIndicator(editor, () => {
        dropCalls.push('drop3');
      });
      publishDropIndicator(editor, {
        line: { height: 2, left: 0, top: 0, width: 10 },
        placement: 'before',
        target: [0],
      });
      assert.deepEqual(
        dropCalls,
        ['drop1', 'drop2'],
        'LAW[TX-OBS-002]: publishDropIndicator must isolate throws and skip unsubscribed listeners'
      );
      publishDropIndicator(editor, null);
      offDrop1();
      offDrop2();

      // 4. History coordinator listener isolation
      const coordCalls: string[] = [];
      const offCoord1 = subscribeEditorHistoryCoordinator(editor, () => {
        coordCalls.push('coord1');
        throw new Error('coord-boom');
      });
      const offCoord2 = subscribeEditorHistoryCoordinator(editor, () => {
        coordCalls.push('coord2');
      });
      const unbindCoord = registerEditorHistoryCoordinator(editor, {
        canRun: () => false,
        dispatchControl: () => false,
        dispatchFromEditable: () => false,
        isBusy: () => false,
        subscribe: () => () => {},
      });

      assert.deepEqual(
        coordCalls,
        ['coord1', 'coord2'],
        'LAW[TX-OBS-002]: history coordinator listener fanout must isolate throws'
      );
      unbindCoord();
      offCoord1();
      offCoord2();

      assert.ok(
        errors.length >= 4,
        `LAW[TX-OBS-002]: expected >= 4 routed lifecycle errors, got ${errors.length}`
      );
    },
  },
  {
    id: 'nested-live-rollback-and-view-root-routing',
    light: true,
    run: () => {
      // 1. Cancelled nested live command rolls back coalesced stateField effects,
      //    preserves enclosing tx.anchor, and invalidates tx.index draftCache.
      const labelField = defineStateField<string>({
        apply: (value) => value,
        create: () => 'init',
        key: 'txInv.labelField',
      });
      const totalCharsIndex = defineIndex('txInv.totalChars', {
        compute: (ctx) =>
          ctx.nodes
            .byType('paragraph')
            .map((entry) =>
              entry.node.children
                .map((c) => ('text' in c ? c.text : ''))
                .join('')
            )
            .join('').length,
      });
      const mutatingCancelCmd = defineLiveCommand('txInv.mutatingCancel', {
        plan: () => (tx) => {
          tx.setField(labelField, 'inner-cancelled');
          tx.text.insert('PREFIX_', { at: { offset: 0, path: [0, 0] } });
          const innerAnchor = tx.anchor({ offset: 1, path: [0, 0] });

          assert.ok(innerAnchor.resolve());
          assert.equal(tx.index(totalCharsIndex), 'PREFIX_hello'.length);

          return false;
        },
      });
      const editor = createEditor({
        initialValue: [p('hello')],
        plugins: [
          definePlugin('txInv.rollbackPlugin', {
            stateFields: [labelField],
          }),
        ],
      });

      let outerAnchor: ReturnType<
        NonNullable<ReturnType<typeof getActiveEditorTransaction>>['anchor']
      > | null = null;
      let indexAfterCancel = -1;

      editor.update((tx) => {
        tx.setField(labelField, 'outer-kept');
        outerAnchor = tx.anchor({ offset: 2, path: [0, 0] });
        const applied = tx.command(mutatingCancelCmd);

        assert.equal(applied, false);
        assert.equal(
          tx.text.string([]),
          'hello',
          'LAW[TX-LIVE-001]: cancelled nested live command must roll back document text'
        );
        indexAfterCancel = tx.index(totalCharsIndex);
        assert.deepEqual(
          outerAnchor.resolve(),
          { offset: 2, path: [0, 0] },
          'LAW[TX-LIVE-002]: cancelled nested live command must preserve enclosing tx.anchor'
        );
        // Subsequent outer edit must still map the preserved enclosing anchor.
        tx.text.insert('X', { at: { offset: 0, path: [0, 0] } });
        assert.deepEqual(
          outerAnchor.resolve(),
          { offset: 3, path: [0, 0] },
          'LAW[TX-LIVE-002]: preserved enclosing anchor must keep mapping subsequent outer edits'
        );
      });

      assert.equal(
        indexAfterCancel,
        'hello'.length,
        'LAW[TX-LIVE-003]: rollbackDraft must bump draftEpoch/mutationVersion so tx.index never returns stale cancelled cache'
      );
      assert.equal(
        editor.read.getField(labelField),
        'outer-kept',
        'LAW[TX-LIVE-004]: cancelled nested live command must restore coalesced stateField effects instead of leaking or truncating outer effects'
      );
      assert.equal(editor.read.text.string([]), 'Xhello');

      // 2. EditorRecordConstraintError from top-level command publishes refusal exactly once.
      const constraintCmd = defineCommand('txInv.constraintBoom', {
        build: () => {
          throw new EditorRecordConstraintError([
            {
              kind: 'required-field',
              message: 'missing field',
              recordId: 'r1',
              recordSet: 'items',
            },
          ]);
        },
      });
      const editorWithConstraint = createEditor({
        initialValue: [p('hello')],
      });
      let constraintRefusals = 0;
      const offConstraintRefusal = subscribeEditorRefusals(
        editorWithConstraint,
        () => {
          constraintRefusals += 1;
        }
      );

      assert.throws(() => {
        editorWithConstraint.update.command(constraintCmd);
      }, EditorRecordConstraintError);
      assert.equal(
        constraintRefusals,
        1,
        'LAW[TX-REFUSAL-001]: EditorRecordConstraintError must publish refusal exactly once'
      );
      offConstraintRefusal();

      // 3. Key-routed write from a named-root view preserves the routed root (main)
      //    instead of re-pinning scope.root (aside).
      const multiEditor = createEditor({
        initialValue: {
          children: [p('main-block', { id: 'm-0' })],
          roots: {
            aside: [p('aside-block', { id: 'a-0' })],
          },
        },
      });
      const asideView = createEditorView(multiEditor, { root: 'aside' });
      const mainKey = multiEditor.read.key([0]);

      assert.ok(mainKey);
      asideView.update((tx) => {
        tx.blocks.set({ align: 'right' }, { at: mainKey });
      });
      assert.equal(
        (multiEditor.read.children()[0] as Record<string, unknown>).align,
        'right',
        'LAW[TX-VIEW-ROOT-001]: key-routed write from named-root view must target routed root'
      );
      assert.equal(
        (asideView.read.children()[0] as Record<string, unknown>).align,
        undefined,
        'LAW[TX-VIEW-ROOT-001]: key-routed write to main must not mutate aside'
      );

      assertReached('nested-live-rollback-and-view-root-routing', true);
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
