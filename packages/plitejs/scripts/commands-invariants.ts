import assert from 'node:assert/strict';

import {
  createEditor,
  createEditorView,
  defineCommand,
  defineEditorSchema,
  defineEffect,
  defineLens,
  definePlugin,
  defineRecordSet,
  defineStateField,
  defineUpdateAnnotation,
  editorCommands,
  property,
  schema,
  SelectionApi,
  type Descendant,
  type EditorDocumentValue,
  type EditorUpdateTag,
  type NodeSelection,
} from '../src';
import { authored } from '../src/authored';
import { V4_REGISTER_SET } from '../src/core/change/v4/types';
import {
  defineLiveCommand,
  registerImplicitTargetCommand,
} from '../src/core/command-definition';
import { dispatchCommand } from '../src/core/command-dispatch';
import { probeCommandNativeEquivalent } from '../src/core/command-registry';
import {
  isBuildingTransactionSpec,
  isInCommandFrame,
} from '../src/core/owner-store';
import { registerEditorAdmissionCheck } from '../src/core/record-commit-enforcement';
import { EditorRecordConstraintError } from '../src/core/record-constraints';
import {
  EditorReadOnlyError,
  EditorRefusalError,
  subscribeEditorRefusals,
} from '../src/core/refusal';
import { setTargetRuntime } from '../src/core/target-runtime';
import { assertCalibration, assertReached } from './oracle-assertions';

const args = process.argv.slice(2);
const isLight = args.includes('--light');
const seedFlag = args.find((arg) => arg.startsWith('--seed='));
const caseFlag = args.find((arg) => arg.startsWith('--case='));
const selectedSeed = seedFlag ? Number(seedFlag.slice('--seed='.length)) : null;
const selectedCase = caseFlag ? caseFlag.slice('--case='.length) : null;

const createRng = (initialSeed: number) => {
  let state = initialSeed >>> 0 || 0x9e_37_79_b9;

  return {
    int(max: number) {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;

      return (state >>> 0) % max;
    },
    pick<T>(items: readonly T[]): T {
      return items[this.int(items.length)];
    },
  };
};

const p = (text: string, extra: Record<string, unknown> = {}): Descendant => ({
  ...extra,
  children: [{ text }],
  type: 'p',
});

const textOf = (value: EditorDocumentValue, index: number): string => {
  const block = value.children[index] as
    | { children?: Array<{ text?: string }> }
    | undefined;

  return (block?.children ?? []).map((leaf) => leaf.text ?? '').join('');
};

const assertOutcome = (
  label: string,
  actual: boolean | undefined,
  expected: 'applied' | 'cancelled' | 'refused'
) => {
  const wanted =
    expected === 'applied'
      ? true
      : expected === 'cancelled'
        ? false
        : undefined;

  if (actual !== wanted) {
    throw new Error(
      `[CMD-OUTCOME-001] ${label}: expected ${expected} (${String(wanted)}), got ${String(actual)}`
    );
  }
};

const stripIds = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(stripIds);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};

    for (const [k, v] of Object.entries(value)) {
      if (k === 'id') continue;
      out[k] = stripIds(v);
    }

    return out;
  }

  return value;
};

const assertLiveSpecParity = (
  label: string,
  live: {
    commits: number;
    marks: unknown;
    result: boolean | undefined;
    selection: unknown;
    value: unknown;
  },
  spec: {
    commits: number;
    marks: unknown;
    result: boolean | undefined;
    selection: unknown;
    value: unknown;
  }
) => {
  if (live.result !== spec.result) {
    throw new Error(
      `[CMD-PARITY-001] ${label}: result diverged (live=${String(live.result)}, spec=${String(spec.result)})`
    );
  }
  if (live.commits !== spec.commits) {
    throw new Error(
      `[CMD-PARITY-001] ${label}: commit count diverged (live=${live.commits}, spec=${spec.commits})`
    );
  }
  assert.deepEqual(
    stripIds(live.value),
    stripIds(spec.value),
    `[CMD-PARITY-001] ${label}: value diverged`
  );
  assert.deepEqual(
    live.selection,
    spec.selection,
    `[CMD-PARITY-001] ${label}: selection diverged`
  );
  assert.deepEqual(
    live.marks,
    spec.marks,
    `[CMD-PARITY-001] ${label}: marks diverged`
  );
};

let passedCases = 0;

const runCase = (name: string, fn: () => void) => {
  if (selectedCase && selectedCase !== name) return;
  fn();
  passedCases += 1;
};

// 1. Tri-state outcome contract across live, spec, nested, implicit-target, framed, and lens paths
runCase('tri-state-outcome-matrix', () => {
  assertCalibration(
    'outcome-coercion-undef-to-false',
    'CMD-OUTCOME-001',
    () => {
      assertOutcome('calibration-undef-false', false, 'refused');
    }
  );
  assertCalibration('outcome-coercion-undef-to-true', 'CMD-OUTCOME-001', () => {
    assertOutcome('calibration-undef-true', true, 'refused');
  });

  const liveApply = defineLiveCommand('inv.live.apply', {
    plan: () => (tx) => {
      tx.text.insert('+', { at: { offset: 0, path: [0, 0] } });
    },
  });
  const liveCancel = defineLiveCommand('inv.live.cancel', {
    plan: () => (tx) => {
      tx.text.insert('SHOULD_ROLLBACK', { at: { offset: 0, path: [0, 0] } });

      return false;
    },
  });
  const liveRefuse = defineLiveCommand('inv.live.refuse', {
    plan: () => () => {
      throw new EditorRefusalError('blocked', 'live refusal');
    },
  });
  const liveRecordConstraint = defineLiveCommand('inv.live.recordConstraint', {
    plan: () => () => {
      throw new EditorRecordConstraintError('record-constraint', 'bad record');
    },
  });
  const specApply = defineCommand('inv.spec.apply', {
    build: ({ state }) =>
      state.transaction((tx) => {
        tx.text.insert('!', { at: { offset: 0, path: [0, 0] } });
      }),
  });
  const specCancel = defineCommand('inv.spec.cancel', {
    build: () => false,
  });
  const specRefuse = defineCommand('inv.spec.refuse', {
    build: () => {
      throw new EditorRefusalError('blocked', 'spec refusal');
    },
  });

  const editor = createEditor({
    initialValue: { children: [p('hello')] },
  });
  const refusals: string[] = [];
  const unsubRefusal = subscribeEditorRefusals(editor, (refusal) => {
    refusals.push(refusal.message);
  });

  // Top-level live path via dispatchCommand: applied / cancelled (rolls back!) / refused / record constraint rethrow
  assertOutcome(
    'top-level live apply',
    dispatchCommand(editor, liveApply),
    'applied'
  );
  assert.equal(textOf(editor.read.value(), 0), '+hello');

  assertOutcome(
    'top-level live cancel',
    dispatchCommand(editor, liveCancel),
    'cancelled'
  );
  assert.equal(
    textOf(editor.read.value(), 0),
    '+hello',
    'cancelled live command must roll back partial writes'
  );

  assertOutcome(
    'top-level live refuse',
    dispatchCommand(editor, liveRefuse),
    'refused'
  );
  assert.equal(refusals.length, 1);

  assert.throws(
    () => dispatchCommand(editor, liveRecordConstraint),
    EditorRecordConstraintError
  );
  assert.equal(refusals.length, 2);

  // Top-level spec applied / cancelled / refused (both dispatchCommand and editor.update.command)
  assertOutcome(
    'top-level spec apply',
    dispatchCommand(editor, specApply),
    'applied'
  );
  assert.equal(textOf(editor.read.value(), 0), '!+hello');
  assertOutcome(
    'top-level spec cancel',
    dispatchCommand(editor, specCancel),
    'cancelled'
  );
  assertOutcome(
    'top-level spec refuse',
    dispatchCommand(editor, specRefuse),
    'refused'
  );
  assert.equal(refusals.length, 3);
  assertOutcome(
    'editor.update.command spec refuse',
    editor.update.command(specRefuse),
    'refused'
  );
  assert.equal(refusals.length, 4);

  // Nested refusal inside a top-level command (via editor.update) must remain refused (undefined), never true
  const outerNestedRefusal = editor.update((tx) => {
    tx.text.insert('TEMP_', { at: { offset: 0, path: [0, 0] } });

    return tx.command(specRefuse);
  });

  assertOutcome(
    'top-level outer update with nested refusal',
    outerNestedRefusal,
    'refused'
  );
  assert.equal(
    textOf(editor.read.value(), 0),
    '!+hello',
    'nested refusal must roll back outer update writes'
  );

  // Nested tx.command outcomes inside editor.update
  const nestedResults: Array<boolean | undefined> = [];

  editor.update((tx) => {
    nestedResults.push(tx.command(liveApply));
    nestedResults.push(tx.command(liveCancel));
    nestedResults.push(tx.command(specCancel));
  });
  assertOutcome('nested live apply', nestedResults[0], 'applied');
  assertOutcome('nested live cancel', nestedResults[1], 'cancelled');
  assertOutcome('nested spec cancel', nestedResults[2], 'cancelled');
  assert.equal(textOf(editor.read.value(), 0), '+!+hello');

  // Top-level implicit-target refusal inside runTopLevelCommandUpdate returns undefined
  const implicitRefuseCmd = defineLiveCommand('inv.implicit.refuse', {
    plan: () => () => {
      throw new EditorRefusalError('blocked', 'implicit refusal');
    },
  });

  registerImplicitTargetCommand(implicitRefuseCmd, () => true, {
    crossingPolicy: 'refuse',
  });
  setTargetRuntime(editor, {
    resolveImplicitTarget: () => ({
      anchor: { offset: 0, path: [0, 0] },
      focus: { offset: 0, path: [0, 0] },
      kind: 'text',
    }),
  });
  assertOutcome(
    'top-level implicit-target refusal',
    dispatchCommand(editor, implicitRefuseCmd),
    'refused'
  );
  setTargetRuntime(editor, null);

  // Read-only view throws EditorReadOnlyError on content commands,
  // and must not eagerly fail non-implicit commands via target-runtime pre-check
  const roView = createEditorView(editor, { readOnly: true });

  assert.throws(
    () => roView.update.command(editorCommands.insertText, { text: 'x' }),
    EditorReadOnlyError
  );
  let targetRuntimeCalls = 0;

  setTargetRuntime(editor, {
    resolveImplicitTarget: () => {
      targetRuntimeCalls += 1;

      return {
        anchor: { offset: 0, path: [0, 0] },
        focus: { offset: 0, path: [0, 0] },
        kind: 'text',
      };
    },
  });
  assertOutcome(
    'non-implicit command skips target runtime',
    dispatchCommand(editor, specCancel),
    'cancelled'
  );
  assert.equal(targetRuntimeCalls, 0);
  setTargetRuntime(editor, null);

  // Framed (Suggesting) command outcomes: applied, unplaced cancel (locate -> null), refused
  const framedEditor = createEditor({
    initialValue: {
      children: [p('alpha', { id: 'p0' }), p('beta', { id: 'p1' })],
    },
    plugins: [authored({ authorId: 'alice' })],
  });

  framedEditor.api.authored.setView({ intent: 'propose' });
  const locatedNullCmd = defineCommand<{ at: [number] }>('inv.framed.null', {
    build: ({ input, state }) =>
      state.transaction((tx) => {
        tx.text.insert('X', { at: { offset: 0, path: [...input.at, 0] } });
      }),
    locate: () => null,
  });

  assertOutcome(
    'framed locate null cancels',
    framedEditor.update.command(locatedNullCmd, { at: [0] }),
    'cancelled'
  );
  assert.equal(textOf(framedEditor.read.value(), 0), 'alpha');

  framedEditor.update.command(editorCommands.select, {
    target: {
      anchor: { offset: 0, path: [0, 0] },
      focus: { offset: 0, path: [0, 0] },
    },
  });
  assertOutcome(
    'framed insertText applies',
    framedEditor.update.command(editorCommands.insertText, { text: 'S_' }),
    'applied'
  );
  assert.equal(textOf(framedEditor.read.value(), 0), 'S_alpha');
  assertOutcome(
    'framed specCancel returns cancelled',
    framedEditor.update.command(specCancel),
    'cancelled'
  );
  assertOutcome(
    'framed spec refuse returns refused',
    framedEditor.update.command(specRefuse),
    'refused'
  );

  unsubRefusal();
  editor.destroy();
  framedEditor.destroy();
  assertReached(
    'tri-state-outcome-matrix',
    refusals.length >= 4 && targetRuntimeCalls === 0
  );
});

// 2. Live-writer vs TransactionSpec semantic parity + unified selection: true mutation guard
runCase('live-vs-spec-parity', () => {
  assertCalibration('parity-catches-value-drift', 'CMD-PARITY-001', () => {
    assertLiveSpecParity(
      'calibration',
      { commits: 1, marks: {}, result: true, selection: null, value: [1] },
      { commits: 1, marks: {}, result: true, selection: null, value: [2] }
    );
  });

  const passthroughAround = definePlugin('inv-force-spec-path', {
    commands: ({ around }) => [
      around(editorCommands.insertText, ({ next }) => next()),
      around(editorCommands.insertBreak, ({ next }) => next()),
      around(editorCommands.insertSoftBreak, ({ next }) => next()),
      around(editorCommands.delete, ({ next }) => next()),
      around(editorCommands.deleteSlice, ({ next }) => next()),
      around(editorCommands.toggleMark, ({ next }) => next()),
      around(editorCommands.addMark, ({ next }) => next()),
      around(editorCommands.removeMark, ({ next }) => next()),
      around(editorCommands.toggleBlock, ({ next }) => next()),
      around(editorCommands.select, ({ next }) => next()),
      around(editorCommands.collapse, ({ next }) => next()),
      around(editorCommands.move, ({ next }) => next()),
      around(editorCommands.transposeCharacter, ({ next }) => next()),
    ],
  });

  const initial: EditorDocumentValue = {
    children: [p('hello world'), p('second line'), p('third block')],
  };
  // Track transactionChange coalescing on live editor via plugin on.transactionChange
  let liveChangeEvents = 0;
  const liveChangePlugin = definePlugin('inv-live-tx-change', {
    on: {
      transactionChange: () => {
        liveChangeEvents += 1;
      },
    },
  });
  const liveEd = createEditor({
    initialValue: initial,
    plugins: [liveChangePlugin],
  });
  const specEd = createEditor({
    initialValue: initial,
    plugins: [passthroughAround],
  });

  const liveTags: Array<readonly EditorUpdateTag[]> = [];
  const specTags: Array<readonly EditorUpdateTag[]> = [];
  let liveCommits = 0;
  let specCommits = 0;

  liveEd.subscribeCommit((commit) => {
    liveCommits += 1;
    liveTags.push(commit.tags);
  });
  specEd.subscribeCommit((commit) => {
    specCommits += 1;
    specTags.push(commit.tags);
  });

  const initSel = {
    anchor: { offset: 5, path: [0, 0] },
    focus: { offset: 5, path: [0, 0] },
  };

  dispatchCommand(liveEd, editorCommands.select, { target: initSel });
  dispatchCommand(specEd, editorCommands.select, { target: initSel });

  const seed = selectedSeed ?? 20_261_215;
  const rng = createRng(seed);
  const rounds = isLight ? 48 : 100;
  const visitedOps = new Set<number>();
  let observedCoalescedNotifications = 0;

  // Prove the live writer path actually executes outside spec building (kills canRunLive = false)
  let liveWriterBypassedSpecBuilder = false;
  const livePathProbe = defineLiveCommand('inv.live.probe', {
    plan: () => (tx) => {
      liveWriterBypassedSpecBuilder = !isBuildingTransactionSpec(liveEd);
      tx.tags.add('inv-live-probe');
    },
  });

  assertOutcome(
    'live path probe runs outside spec builder',
    dispatchCommand(liveEd, livePathProbe),
    'applied'
  );
  assertReached(
    'live-writer-bypassed-spec-builder',
    liveWriterBypassedSpecBuilder
  );

  // Regression: transposing a whole non-first formatted leaf must not crash or steal neighbor marks
  const transposeEd = createEditor({
    initialValue: {
      children: [
        {
          children: [{ bold: true, text: 'ab' }, { text: 'cd' }],
          type: 'p',
        },
      ],
    },
  });

  dispatchCommand(transposeEd, editorCommands.select, {
    target: {
      anchor: { offset: 1, path: [0, 1] },
      focus: { offset: 1, path: [0, 1] },
    },
  });
  assertOutcome(
    'transpose whole non-first leaf preserves marks and caret',
    dispatchCommand(transposeEd, editorCommands.transposeCharacter),
    'applied'
  );
  assert.deepEqual(stripIds(transposeEd.read.value()), {
    children: [
      {
        children: [{ bold: true, text: 'ab' }, { text: 'dc' }],
        type: 'p',
      },
    ],
  });
  assert.deepEqual(transposeEd.read.selection(), {
    anchor: { offset: 2, path: [0, 1] },
    focus: { offset: 2, path: [0, 1] },
  });
  transposeEd.destroy();

  for (let i = 0; i < rounds; i += 1) {
    const prevLiveChanges = liveChangeEvents;
    const prevLiveValue = stripIds(liveEd.read.value());
    const op = rng.int(8);
    visitedOps.add(op);
    let liveRes: boolean | undefined;
    let specRes: boolean | undefined;

    if (op === 0) {
      const ch = rng.pick(['a', 'b', ' ', 'Z']);

      liveRes = dispatchCommand(liveEd, editorCommands.insertText, {
        text: ch,
      });
      specRes = dispatchCommand(specEd, editorCommands.insertText, {
        text: ch,
      });
    } else if (op === 1) {
      liveRes = dispatchCommand(liveEd, editorCommands.insertBreak);
      specRes = dispatchCommand(specEd, editorCommands.insertBreak);
    } else if (op === 2) {
      liveRes = dispatchCommand(liveEd, editorCommands.insertSoftBreak);
      specRes = dispatchCommand(specEd, editorCommands.insertSoftBreak);
    } else if (op === 3) {
      const direction = rng.int(2) === 0 ? 'backward' : 'forward';

      liveRes = dispatchCommand(liveEd, editorCommands.delete, {
        direction,
        unit: 'character',
      });
      specRes = dispatchCommand(specEd, editorCommands.delete, {
        direction,
        unit: 'character',
      });
    } else if (op === 4) {
      const key = rng.pick(['bold', 'italic']);

      liveRes = dispatchCommand(liveEd, editorCommands.toggleMark, { key });
      specRes = dispatchCommand(specEd, editorCommands.toggleMark, { key });
    } else if (op === 5) {
      const reverse = rng.int(2) === 0;

      liveRes = dispatchCommand(liveEd, editorCommands.move, {
        distance: 1,
        reverse,
        unit: 'character',
      });
      specRes = dispatchCommand(specEd, editorCommands.move, {
        distance: 1,
        reverse,
        unit: 'character',
      });
    } else if (op === 6) {
      liveRes = dispatchCommand(liveEd, editorCommands.transposeCharacter);
      specRes = dispatchCommand(specEd, editorCommands.transposeCharacter);
    } else {
      const blocks = liveEd.read.value().children;
      const idx = rng.int(blocks.length);
      const block = blocks[idx] as { children?: Array<{ text?: string }> };
      const leaves = block.children ?? [];
      const leafIdx = leaves.length > 0 ? rng.int(leaves.length) : 0;
      const len = leaves[leafIdx]?.text?.length ?? 0;
      const a = rng.int(len + 1);
      const b = rng.int(len + 1);
      const target = {
        anchor: { offset: a, path: [idx, leafIdx] },
        focus: { offset: b, path: [idx, leafIdx] },
      };

      liveRes = dispatchCommand(liveEd, editorCommands.select, { target });
      specRes = dispatchCommand(specEd, editorCommands.select, { target });
    }

    assertLiveSpecParity(
      `round-${i}-op-${op}`,
      {
        commits: liveCommits,
        marks: liveEd.read.marks(),
        result: liveRes,
        selection: liveEd.read.selection(),
        value: liveEd.read.value(),
      },
      {
        commits: specCommits,
        marks: specEd.read.marks(),
        result: specRes,
        selection: specEd.read.selection(),
        value: specEd.read.value(),
      }
    );
    const deltaChanges = liveChangeEvents - prevLiveChanges;
    const docMutated =
      JSON.stringify(stripIds(liveEd.read.value())) !==
      JSON.stringify(prevLiveValue);

    if (docMutated) {
      assert.ok(
        deltaChanges >= 1,
        `mutating live command in round ${i} (op=${op}) must emit a transactionChange notification`
      );
      observedCoalescedNotifications += 1;
    }
  }

  for (const tags of liveTags) {
    assert.ok(
      tags.includes('semantic-command'),
      'live command commit must carry semantic-command tag'
    );
  }
  for (const tags of specTags) {
    assert.ok(
      tags.includes('semantic-command'),
      'spec command commit must carry semantic-command tag'
    );
  }

  // Multi-step live command must coalesce 3 writes into exactly 1 transactionChange notification,
  // and cancelled multi-step live commands must emit ZERO transactionChange events.
  let multiStepChanges = 0;
  const multiStepEd = createEditor({
    initialValue: { children: [p('base')] },
    plugins: [
      definePlugin('inv-multi-step-tx-change', {
        on: {
          transactionChange: () => {
            multiStepChanges += 1;
          },
        },
      }),
    ],
  });
  const multiStepApply = defineLiveCommand('inv.live.multiStepApply', {
    plan: () => (tx) => {
      tx.text.insert('1', { at: { offset: 0, path: [0, 0] } });
      tx.text.insert('2', { at: { offset: 1, path: [0, 0] } });
      tx.text.insert('3', { at: { offset: 2, path: [0, 0] } });
    },
  });

  assertOutcome(
    'multi-step live apply',
    dispatchCommand(multiStepEd, multiStepApply),
    'applied'
  );
  assert.equal(
    multiStepChanges,
    1,
    'multi-step live command must coalesce 3 writes into exactly 1 transactionChange notification'
  );
  assert.equal(textOf(multiStepEd.read.value(), 0), '123base');

  const multiStepCancel = defineLiveCommand('inv.live.multiStepCancel', {
    plan: () => (tx) => {
      tx.text.insert('X', { at: { offset: 0, path: [0, 0] } });
      tx.text.insert('Y', { at: { offset: 1, path: [0, 0] } });

      return false;
    },
  });
  const changesBeforeCancel = multiStepChanges;
  const docBeforeCancel = multiStepEd.read.value();

  assertOutcome(
    'multi-step live cancel',
    dispatchCommand(multiStepEd, multiStepCancel),
    'cancelled'
  );
  assert.equal(multiStepChanges, changesBeforeCancel);
  assert.deepEqual(multiStepEd.read.value(), docBeforeCancel);
  multiStepEd.destroy();

  // Unified selection: true mutation guard parity across text, records, roots, and shared fields
  const Items = defineRecordSet('inv_items', {
    fields: { label: property.string({ required: true }) },
    mutable: true,
  });
  const SharedCounter = defineStateField<number>({
    collab: 'shared',
    initial: 0,
    key: 'inv-shared-counter',
    persist: {
      decode: Number,
      encode: (value) => value,
      version: 1,
    },
  });
  const selMutatesText = defineLiveCommand('inv.sel.text', {
    plan: () => (tx) => {
      tx.text.insert('BAD', { at: { offset: 0, path: [0, 0] } });
    },
    selection: true,
  });
  const selMutatesRecord = defineLiveCommand('inv.sel.record', {
    plan: () => (tx) => {
      tx.records.put(Items, 'r1', { label: 'illegal' });
    },
    selection: true,
  });
  const selMutatesRoot = defineLiveCommand('inv.sel.root', {
    plan: () => (tx) => {
      tx.roots.create('extra', [p('illegal')]);
    },
    selection: true,
  });
  const selMutatesShared = defineLiveCommand('inv.sel.shared', {
    plan: () => (tx) => {
      tx.setField(SharedCounter, 42);
    },
    selection: true,
  });
  const selMutatesRawShared = defineLiveCommand('inv.sel.rawShared', {
    plan: ({ state }) => {
      const current = state.value();

      return (tx) => {
        tx.value.replace({
          children: current.children,
          records: {
            ...current.records,
            [V4_REGISTER_SET]: {
              'inv-uninstalled-raw-register': {
                value: { value: 99, version: 1 },
                writeId: 'inv-w1',
              },
            },
          },
        });
      };
    },
    selection: true,
  });
  const guardPlugin = definePlugin('inv-selection-guard-plugin', {
    schema: {
      elements: {
        p: schema.element.textBlock(),
      },
      records: {
        [Items.name]: Items.spec,
      },
      root: schema.content.openBlocks({ default: { type: 'p' } }),
      roots: {
        extra: schema.content.openBlocks({ default: { type: 'p' } }),
      },
    },
    stateFields: [SharedCounter],
  });
  const guardLiveEd = createEditor({
    initialValue: { children: [p('guard')] },
    plugins: [guardPlugin],
  });
  const guardSpecEd = createEditor({
    initialValue: { children: [p('guard')] },
    plugins: [
      guardPlugin,
      definePlugin('inv-guard-spec-wrapper', {
        commands: ({ around }) => [
          around(selMutatesText, ({ next }) => next()),
          around(selMutatesRecord, ({ next }) => next()),
          around(selMutatesRoot, ({ next }) => next()),
          around(selMutatesShared, ({ next }) => next()),
          around(selMutatesRawShared, ({ next }) => next()),
        ],
      }),
    ],
  });

  let selectionGuardRejections = 0;

  for (const [label, cmd] of [
    ['text', selMutatesText],
    ['record', selMutatesRecord],
    ['root', selMutatesRoot],
    ['shared-field', selMutatesShared],
    ['raw-shared-field', selMutatesRawShared],
  ] as const) {
    assert.throws(
      () => dispatchCommand(guardLiveEd, cmd),
      /declares selection: true, so it cannot change content/,
      `live selection: true must reject ${label} mutation`
    );
    assert.throws(
      () => dispatchCommand(guardSpecEd, cmd),
      /declares selection: true, so it cannot change content/,
      `spec selection: true must reject ${label} mutation`
    );
    selectionGuardRejections += 1;
  }
  assert.equal(textOf(guardLiveEd.read.value(), 0), 'guard');
  assert.equal(guardLiveEd.read.records.get(Items, 'r1'), undefined);
  assert.equal(guardLiveEd.read.value().roots?.extra, undefined);
  assert.equal(guardLiveEd.read.getField(SharedCounter), 0);
  assert.equal(
    (
      guardLiveEd.read.value().records?.[V4_REGISTER_SET] as
        | Record<string, unknown>
        | undefined
    )?.['inv-uninstalled-raw-register'],
    undefined
  );

  liveEd.destroy();
  specEd.destroy();
  guardLiveEd.destroy();
  guardSpecEd.destroy();
  assertReached(
    'live-vs-spec-parity-all-ops',
    visitedOps.size === 8 && observedCoalescedNotifications > 0
  );
  assertReached(
    'live-vs-spec-selection-guards',
    selectionGuardRejections === 5
  );
});

// 3. Implicit target resolution, crossing policies, speculative caret rollback, and moved/node-selection whole-block landing
runCase('implicit-target-and-crossing-policy', () => {
  const ed = createEditor({
    initialValue: { children: [p('alpha'), p('beta'), p('gamma')] },
  });

  ed.update.command(editorCommands.select, {
    target: {
      anchor: { offset: 1, path: [0, 0] },
      focus: { offset: 1, path: [0, 0] },
    },
  });

  // Speculative caret rollback when an implicit-target command cancels
  const cancelImplicit = defineLiveCommand('inv.implicit.cancel', {
    plan: () => () => false,
  });

  registerImplicitTargetCommand(cancelImplicit, () => true, {
    crossingPolicy: 'clamp',
  });
  setTargetRuntime(ed, {
    resolveImplicitTarget: () => ({
      anchor: { offset: 2, path: [1, 0] },
      focus: { offset: 2, path: [1, 0] },
      kind: 'text',
    }),
  });
  const selBeforeCancel = ed.read.selection();

  assertOutcome(
    'implicit-target cancel rolls back speculative caret',
    dispatchCommand(ed, cancelImplicit),
    'cancelled'
  );
  assert.deepEqual(ed.read.selection(), selBeforeCancel);

  // Moved-target whole-block delete & typing landing
  setTargetRuntime(ed, {
    resolveImplicitTarget: () => ({
      anchor: { offset: 0, path: [0, 0] },
      focus: { offset: 0, path: [2, 0] },
      kind: 'text',
    }),
  });
  assertOutcome(
    'moved-target whole-block insertText',
    ed.update.command(editorCommands.insertText, { text: 'X' }),
    'applied'
  );
  assert.deepEqual(
    ed.read.value().children.map((_, i) => textOf(ed.read.value(), i)),
    ['X', 'gamma']
  );

  // Block NodeSelection whole-block delete keeps one empty block
  setTargetRuntime(ed, null);
  const nodeSelEd = createEditor({
    initialValue: { children: [p('first'), p('second'), p('third')] },
  });
  const blockSel: NodeSelection = SelectionApi.nodes([[0], [1]], {
    mode: 'block',
  });

  nodeSelEd.update.command(editorCommands.select, { target: blockSel });
  assertOutcome(
    'block node-selection deleteSlice',
    nodeSelEd.update.command(editorCommands.deleteSlice, {}),
    'applied'
  );
  assert.deepEqual(
    nodeSelEd.read
      .value()
      .children.map((_, i) => textOf(nodeSelEd.read.value(), i)),
    ['third']
  );

  // Around handler stripping explicit `at` in next() triggers implicit target resolution
  const stripAtPlugin = definePlugin('inv-strip-at', {
    commands: ({ around }) => [
      around(editorCommands.insertText, ({ input, next }) => {
        if (input.options?.at) {
          return next({ text: input.text });
        }

        return next();
      }),
    ],
  });
  const stripEd = createEditor({
    initialValue: { children: [p('one'), p('two')] },
    plugins: [stripAtPlugin],
  });

  stripEd.update.command(editorCommands.select, {
    target: {
      anchor: { offset: 0, path: [0, 0] },
      focus: { offset: 0, path: [0, 0] },
    },
  });
  setTargetRuntime(stripEd, {
    resolveImplicitTarget: () => ({
      anchor: { offset: 3, path: [1, 0] },
      focus: { offset: 3, path: [1, 0] },
      kind: 'text',
    }),
  });
  assertOutcome(
    'around strips explicit at -> implicit target resolves',
    stripEd.update.command(editorCommands.insertText, {
      options: { at: { offset: 0, path: [0, 0] } },
      text: '!',
    }),
    'applied'
  );
  assert.equal(textOf(stripEd.read.value(), 0), 'one');
  assert.equal(textOf(stripEd.read.value(), 1), 'two!');

  // Real set-root crossing policies: refuse, cancel, and clamp
  const SET_ROOT = 'shapes:1';
  const SetSchema = defineEditorSchema('inv-implicit-set-root', {
    elements: {
      board: {
        contentRoots: {
          shapes: {
            content: schema.content.types(['note'], {
              default: { type: 'note' },
              min: 0,
            }),
            ownership: 'exclusive',
            structure: { kind: 'set' },
          },
        },
        void: 'block',
      },
      note: {
        content: schema.content.type('p', {
          default: { type: 'p' },
          min: 1,
        }),
        object: true,
      },
      p: schema.element.textBlock(),
    },
    id: 'inv-implicit-set-root',
    root: schema.content.types(['p', 'board'], {
      default: { type: 'p' },
      min: 1,
    }),
    unknown: 'reject',
    version: 1,
  });
  const setEd = createEditor({
    initialSelection: {
      anchor: { offset: 0, path: [0, 0, 0], root: SET_ROOT },
      focus: { offset: 0, path: [0, 0, 0], root: SET_ROOT },
      kind: 'text',
    },
    initialValue: {
      children: [
        p('main'),
        {
          childRoots: { shapes: SET_ROOT },
          children: [{ text: '' }],
          type: 'board',
        },
      ],
      roots: {
        [SET_ROOT]: [
          { children: [p('noteA')], type: 'note' },
          { children: [p('noteB')], type: 'note' },
        ],
      },
    },
    plugins: [SetSchema],
  });
  let setRefusals = 0;
  const unsubSetRefusal = subscribeEditorRefusals(setEd, () => {
    setRefusals += 1;
  });

  setTargetRuntime(setEd, {
    resolveImplicitTarget: () => ({
      anchor: { offset: 1, path: [0, 0, 0], root: SET_ROOT },
      focus: { offset: 2, path: [1, 0, 0], root: SET_ROOT },
      kind: 'text',
    }),
  });
  const clampCrossCmd = defineLiveCommand('inv.cross.clamp', {
    plan: () => (tx) => {
      tx.text.insert('C', {
        at: { offset: 0, path: [0, 0, 0], root: SET_ROOT },
      });
    },
  });
  const cancelCrossCmd = defineLiveCommand('inv.cross.cancel', {
    plan: () => (tx) => {
      tx.text.insert('NEVER', {
        at: { offset: 0, path: [0, 0, 0], root: SET_ROOT },
      });
    },
  });

  registerImplicitTargetCommand(clampCrossCmd, () => true, {
    crossingPolicy: 'clamp',
  });
  registerImplicitTargetCommand(cancelCrossCmd, () => true, {
    crossingPolicy: 'cancel',
  });

  // 1) refuse policy (editorCommands.insertText) -> undefined + refusal published
  assertOutcome(
    'set-root crossing refuse policy',
    dispatchCommand(setEd, editorCommands.insertText, { text: 'X' }),
    'refused'
  );
  assert.equal(setRefusals, 1);

  // 2) cancel policy -> false + 0 new refusals
  assertOutcome(
    'set-root crossing cancel policy',
    dispatchCommand(setEd, cancelCrossCmd),
    'cancelled'
  );
  assert.equal(setRefusals, 1);

  // 3) clamp policy -> applied
  assertOutcome(
    'set-root crossing clamp policy',
    dispatchCommand(setEd, clampCrossCmd),
    'applied'
  );

  const shapeNotes = setEd.read.value().roots?.[SET_ROOT] as Array<{
    children: Array<{ children: Array<{ text: string }> }>;
  }>;

  assert.equal(shapeNotes[0].children[0].children[0].text, 'CnoteA');

  // 4) Framed (Suggesting) set-root crossing cancel policy returns false without mutating
  const framedSetEd = createEditor({
    initialSelection: {
      anchor: { offset: 0, path: [0, 0, 0], root: SET_ROOT },
      focus: { offset: 0, path: [0, 0, 0], root: SET_ROOT },
      kind: 'text',
    },
    initialValue: {
      children: [
        p('main'),
        {
          childRoots: { shapes: SET_ROOT },
          children: [{ text: '' }],
          type: 'board',
        },
      ],
      roots: {
        [SET_ROOT]: [
          { children: [p('noteA')], type: 'note' },
          { children: [p('noteB')], type: 'note' },
        ],
      },
    },
    plugins: [SetSchema, authored({ authorId: 'alice' })],
  });

  framedSetEd.api.authored.setView({ intent: 'propose' });
  setTargetRuntime(framedSetEd, {
    resolveImplicitTarget: () => ({
      anchor: { offset: 1, path: [0, 0, 0], root: SET_ROOT },
      focus: { offset: 2, path: [1, 0, 0], root: SET_ROOT },
      kind: 'text',
    }),
  });
  const framedCancelResult = dispatchCommand(framedSetEd, cancelCrossCmd);

  assertOutcome(
    'framed set-root crossing cancel policy',
    framedCancelResult,
    'cancelled'
  );
  const framedNotes = framedSetEd.read.value().roots?.[SET_ROOT] as Array<{
    children: Array<{ children: Array<{ text: string }> }>;
  }>;

  assert.equal(framedNotes[0].children[0].children[0].text, 'noteA');
  framedSetEd.destroy();

  unsubSetRefusal();
  setEd.destroy();
  ed.destroy();
  nodeSelEd.destroy();
  stripEd.destroy();
  assertReached(
    'implicit-target-and-crossing-policy',
    setRefusals === 1 &&
      shapeNotes[0].children[0].children[0].text === 'CnoteA' &&
      framedCancelResult === false
  );
});

// 4. editor.can purity & decision parity with editor.update.command
runCase('editor-can-purity-and-parity', () => {
  let blockEdits = false;
  let txChangeCount = 0;
  const txChangePlugin = definePlugin('inv-can-tx-change', {
    on: {
      transactionChange: () => {
        txChangeCount += 1;
      },
    },
  });

  const ed = createEditor({
    initialValue: { children: [p('pure')] },
    plugins: [txChangePlugin],
  });
  const offAdmission = registerEditorAdmissionCheck(ed, () => {
    if (blockEdits) {
      throw new EditorRefusalError('blocked', 'admission denied');
    }
  });

  ed.update.command(editorCommands.select, {
    target: {
      anchor: { offset: 4, path: [0, 0] },
      focus: { offset: 4, path: [0, 0] },
    },
  });

  let commitCount = 0;
  let refusalCount = 0;

  ed.subscribeCommit(() => {
    commitCount += 1;
  });
  const unsubCanRefusal = subscribeEditorRefusals(ed, () => {
    refusalCount += 1;
  });

  const snapBefore = ed.read.value();
  const txChangesBeforeCan = txChangeCount;

  assert.equal(
    ed.can.command(editorCommands.insertText, { text: '!' }),
    true,
    'editor.can.command must allow unblocked insertText'
  );
  blockEdits = true;
  assert.equal(
    ed.can.command(editorCommands.insertText, { text: '!' }),
    false,
    'editor.can.command must return false when admission refuses'
  );

  // Zero side effects from dry runs
  assert.deepEqual(ed.read.value(), snapBefore);
  assert.equal(commitCount, 0);
  assert.equal(txChangeCount, txChangesBeforeCan);
  assert.equal(refusalCount, 0);

  // Parity with real update
  assertOutcome(
    'blocked update matches can === false',
    ed.update.command(editorCommands.insertText, { text: '!' }),
    'refused'
  );
  assert.equal(refusalCount, 1);

  blockEdits = false;
  assert.equal(ed.can.command(editorCommands.insertText, { text: '!' }), true);
  assertOutcome(
    'unblocked update matches can === true',
    ed.update.command(editorCommands.insertText, { text: '!' }),
    'applied'
  );
  assert.equal(textOf(ed.read.value(), 0), 'pure!');
  assert.equal(commitCount, 1);

  // Read-only view: editor.can returns false without throwing
  const roView = createEditorView(ed, { readOnly: true });

  assert.equal(
    roView.can.command(editorCommands.insertText, { text: '?' }),
    false
  );

  offAdmission();
  unsubCanRefusal();
  ed.destroy();
  assertReached(
    'editor-can-purity-and-parity',
    commitCount === 1 && refusalCount === 1
  );
});

// 5. Framed (Suggesting) metadata preservation & non-zero-start lens commands (normal + Suggesting)
runCase('framed-and-lens-command-parity', () => {
  const NoteEffect = defineEffect<string>({ key: 'inv-frame-effect' });
  const NoteAnnotation = defineUpdateAnnotation<string>({
    combine: (a, b) => `${a}+${b}`,
    key: 'inv-frame-annotation',
  });
  const NoteField = defineStateField<string>({
    collab: 'shared',
    initial: 'init',
    key: 'inv-frame-shared',
    persist: {
      decode: String,
      encode: (value) => value,
      version: 1,
    },
  });
  const metaPlugin = definePlugin('inv-frame-meta', {
    effectTypes: [NoteEffect],
    stateFields: [NoteField],
  });

  const ed = createEditor({
    initialValue: {
      children: [
        p('secret0', { id: 'b0', vis: 'secret' }),
        p('secret1', { id: 'b1', vis: 'secret' }),
        p('public2', { id: 'b2', vis: 'public' }),
      ],
    },
    plugins: [authored({ authorId: 'alice' }), metaPlugin],
  });

  ed.api.authored.setView({ intent: 'propose' });

  // Seed a pending authored deletion so document.project(stored) returns a live projection
  // and framedMetaCmd executes inside runInEditorCommandFrame + mergeFrameSnapshotMetadata.
  ed.update.command(editorCommands.select, {
    target: {
      anchor: { offset: 0, path: [2, 0] },
      focus: { offset: 3, path: [2, 0] },
    },
  });
  ed.update.command(editorCommands.deleteSlice, {});

  const capturedCommits: Array<{
    annotation: string | undefined;
    effects: readonly string[];
    tags: readonly EditorUpdateTag[];
  }> = [];

  ed.subscribeCommit((commit) => {
    capturedCommits.push({
      annotation: commit.annotations[NoteAnnotation.key] as string | undefined,
      effects: commit.effects
        .filter((e) => e.type === NoteEffect)
        .map((e) => e.value as string),
      tags: commit.tags,
    });
  });

  let enteredCommandFrame = false;
  const framedMetaCmd = defineCommand('inv.framed.meta', {
    build: ({ state }) => {
      enteredCommandFrame = isInCommandFrame(ed);

      return state.transaction((tx) => {
        tx.text.insert('A', { at: { offset: 0, path: [2, 0] } });
        tx.effects.emit(NoteEffect, 'ping');
        tx.annotations.set(NoteAnnotation, 'a1');
        tx.tags.add('inv-custom-tag');
        tx.setField(NoteField, 'updated');
      });
    },
  });

  assertOutcome(
    'framed metadata command applies',
    ed.update.command(framedMetaCmd),
    'applied'
  );
  assertReached('framed-meta-entered-command-frame', enteredCommandFrame);
  assert.equal(isInCommandFrame(ed), false);
  assert.equal(ed.read.getField(NoteField), 'updated');
  const last = capturedCommits.at(-1);

  assert.ok(last);
  assert.equal(last.annotation, 'a1');
  assert.deepEqual(last.effects, ['ping']);
  assert.ok(last.tags.includes('inv-custom-tag'));
  assert.ok(last.tags.includes('semantic-command'));

  // Throwing inside a command frame must restore inCommandFrame to false
  const framedThrowCmd = defineCommand('inv.framed.throw', {
    build: () => {
      throw new Error('boom-in-frame');
    },
  });

  assert.throws(() => ed.update.command(framedThrowCmd), /boom-in-frame/);
  assert.equal(isInCommandFrame(ed), false);

  // Non-zero-start lens commands while owner is in Suggesting mode
  const publicLens = defineLens({
    blocks: { where: (block) => (block as { vis?: string }).vis === 'public' },
    name: 'inv-public-lens',
  });
  const view = createEditorView(ed, { lens: publicLens });

  view.update.command(editorCommands.select, {
    target: {
      anchor: { offset: 0, path: [0, 0] },
      focus: { offset: 0, path: [0, 0] },
    },
  });
  assert.equal(
    view.can.command(editorCommands.insertText, { text: 'L_' }),
    true
  );
  assertOutcome(
    'lens command in Suggesting mode applies',
    view.update.command(editorCommands.insertText, { text: 'L_' }),
    'applied'
  );
  assert.equal(textOf(ed.read.value(), 0), 'secret0');
  assert.equal(textOf(ed.read.value(), 1), 'secret1');
  assert.ok(textOf(ed.read.value(), 2).startsWith('L_'));
  const lensBlock = ed.read.value().children[2] as {
    children: Array<{ authored?: unknown[]; text: string }>;
  };

  const recordedLensAuthored = lensBlock.children.some(
    (leaf) => leaf.text.includes('L_') && Array.isArray(leaf.authored)
  );

  assert.ok(
    recordedLensAuthored,
    'lens write in Suggesting mode must record authored marks on canonical block'
  );

  ed.destroy();
  assertReached(
    'framed-and-lens-command-parity',
    enteredCommandFrame && recordedLensAuthored
  );
});

// 6. probeCommandNativeEquivalent & next.after() continuations
runCase('native-probe-and-continuation-parity', () => {
  const baseEd = createEditor({ initialValue: { children: [p('abc')] } });

  baseEd.update.command(editorCommands.select, {
    target: {
      anchor: { offset: 3, path: [0, 0] },
      focus: { offset: 3, path: [0, 0] },
    },
  });
  const baseProbe = probeCommandNativeEquivalent(
    baseEd,
    editorCommands.insertText,
    { text: 'd' }
  );

  assert.equal(baseProbe.nativeEquivalent, true);
  assert.deepEqual(baseProbe.materialHandlers, []);

  // Passthrough around stays nativeEquivalent
  const passEd = createEditor({
    initialValue: { children: [p('abc')] },
    plugins: [
      definePlugin('inv-pass', {
        commands: ({ around }) => [
          around(editorCommands.insertText, ({ next }) => next()),
        ],
      }),
    ],
  });

  passEd.update.command(editorCommands.select, {
    target: {
      anchor: { offset: 3, path: [0, 0] },
      focus: { offset: 3, path: [0, 0] },
    },
  });
  assert.equal(
    probeCommandNativeEquivalent(passEd, editorCommands.insertText, {
      text: 'd',
    }).nativeEquivalent,
    true
  );

  // Material around (input rewrite) is NOT nativeEquivalent and names the plugin
  const rewriteEd = createEditor({
    initialValue: { children: [p('abc')] },
    plugins: [
      definePlugin('inv-upper', {
        commands: ({ around }) => [
          around(editorCommands.insertText, ({ input, next }) =>
            next({ ...input, text: input.text.toUpperCase() })
          ),
        ],
      }),
    ],
  });

  rewriteEd.update.command(editorCommands.select, {
    target: {
      anchor: { offset: 3, path: [0, 0] },
      focus: { offset: 3, path: [0, 0] },
    },
  });
  const rewriteProbe = probeCommandNativeEquivalent(
    rewriteEd,
    editorCommands.insertText,
    { text: 'd' }
  );

  assert.equal(rewriteProbe.nativeEquivalent, false);
  assert.deepEqual(rewriteProbe.materialHandlers, ['inv-upper']);

  // next.after(prefix) exposes staged prefix to downstream and commits atomically; cancels cleanly if downstream returns false
  let downstreamSawPrefix = '';
  let rejectDownstream = false;
  const contEd = createEditor({
    initialValue: { children: [p('abc')] },
    plugins: [
      definePlugin('inv-prefix', {
        commands: ({ around }) => [
          around(editorCommands.insertText, ({ input, next, state }) => {
            const prefix = state.transaction((tx) => {
              tx.text.insert('[', { at: { offset: 3, path: [0, 0] } });
            });

            return next.after(prefix, input);
          }),
        ],
      }),
      definePlugin('inv-observer', {
        commands: ({ around }) => [
          around(editorCommands.insertText, ({ next, state }) => {
            downstreamSawPrefix = textOf(state.value(), 0);
            if (rejectDownstream) return false;

            return next();
          }),
        ],
      }),
    ],
  });

  contEd.update.command(editorCommands.select, {
    target: {
      anchor: { offset: 3, path: [0, 0] },
      focus: { offset: 3, path: [0, 0] },
    },
  });
  let contCommits = 0;

  contEd.subscribeCommit(() => {
    contCommits += 1;
  });

  rejectDownstream = true;
  assertOutcome(
    'next.after discards prefix when downstream declines',
    contEd.update.command(editorCommands.insertText, { text: 'Z' }),
    'cancelled'
  );
  assert.equal(downstreamSawPrefix, 'abc[');
  assert.equal(textOf(contEd.read.value(), 0), 'abc');
  assert.equal(contCommits, 0);

  rejectDownstream = false;
  assertOutcome(
    'next.after commits prefix + downstream in one commit',
    contEd.update.command(editorCommands.insertText, { text: 'Z' }),
    'applied'
  );
  assert.equal(textOf(contEd.read.value(), 0), 'abc[Z');
  assert.equal(contCommits, 1);

  // Double delegation throws
  const doubleDelegateEd = createEditor({
    initialValue: { children: [p('a')] },
    plugins: [
      definePlugin('inv-double-next', {
        commands: ({ around }) => [
          around(editorCommands.insertText, ({ next }) => {
            next();

            return next();
          }),
        ],
      }),
    ],
  });

  doubleDelegateEd.update.command(editorCommands.select, {
    target: {
      anchor: { offset: 0, path: [0, 0] },
      focus: { offset: 0, path: [0, 0] },
    },
  });
  assert.throws(
    () =>
      doubleDelegateEd.update.command(editorCommands.insertText, { text: 'x' }),
    /delegate only once/
  );

  baseEd.destroy();
  passEd.destroy();
  rewriteEd.destroy();
  contEd.destroy();
  doubleDelegateEd.destroy();
  assertReached(
    'native-probe-and-continuation-parity',
    downstreamSawPrefix === 'abc[' && contCommits === 1
  );
});

assert.ok(passedCases > 0, 'No commands-invariants cases matched.');
console.log(
  `commands-invariants passed (${passedCases} cases, mode=${isLight ? 'light' : 'full'})`
);
